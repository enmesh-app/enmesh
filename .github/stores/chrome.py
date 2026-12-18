"""Send one verified Chrome package to Google's normal review queue."""
import json
import os
import re
import time
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener

API = "https://chromewebstore.googleapis.com"


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def request(path, body=None):
    headers = {"Authorization": "Bearer " + os.environ["CHROME_TOKEN"]}
    if body is not None:
        headers["Content-Type"] = "application/zip" if path.endswith(":upload") else "application/json"
    req = Request(API + path, data=body, headers=headers)
    try:
        with build_opener(NoRedirects).open(req, timeout=60) as response:
            return json.load(response)
    except HTTPError as error:
        # Never print request headers, the response body or a redirect target.
        raise SystemExit(f"Store returned HTTP {error.code}. Check the dashboard before retrying.") from None


def numbers(version):
    if not re.fullmatch(r"[0-9]+(?:\.[0-9]+){0,3}", version):
        raise ValueError("Invalid extension version")
    parts = tuple(map(int, version.split(".")))
    return parts + (0,) * (4 - len(parts))


def current_version(revision):
    channels = revision.get("distributionChannels", [])
    if len(channels) != 1:
        raise ValueError("Check the release channels in the dashboard")
    return numbers(channels[0]["crxVersion"])


def submit(publisher, item, version, package):
    if not re.fullmatch(r"[A-Za-z0-9_-]+", publisher) or not re.fullmatch("[a-p]{32}", item):
        raise ValueError("Invalid Chrome Web Store identifiers")
    name = f"publishers/{publisher}/items/{item}"
    path = "/v2/" + name

    def call(method, body=None):
        prefix = "/upload" if method == "upload" else ""
        result = request(prefix + path + ":" + method, body)
        if result.get("name") != name or result.get("itemId", item) != item:
            raise ValueError("Unexpected Chrome Web Store item")
        if result.get("takenDown") or result.get("warned"):
            raise ValueError("Resolve the store policy notice before publishing")
        return result

    wanted = numbers(version)
    status = call("fetchStatus")
    submitted = status.get("submittedItemRevisionStatus")
    if submitted:
        if submitted["state"] == "PENDING_REVIEW" and current_version(submitted) == wanted:
            return "Already under review"
        raise ValueError("Inspect the existing submission before uploading another version")
    live = status.get("publishedItemRevisionStatus", {})
    if live.get("state") != "PUBLISHED":
        raise ValueError("Publish the first version in the dashboard")
    current = current_version(live)
    if current == wanted:
        return "Already published"
    if current > wanted or live["distributionChannels"][0].get("deployPercentage", 100) != 100:
        raise ValueError("Refusing a downgrade or a change to a partial rollout")
    if status.get("lastAsyncUploadState") not in (None, "NOT_FOUND", "SUCCEEDED"):
        raise ValueError("Inspect the previous upload in the dashboard")

    upload = call("upload", package)
    if "crxVersion" in upload and upload["crxVersion"] != version:
        raise ValueError("Unexpected uploaded version")
    if upload["uploadState"] == "IN_PROGRESS":
        for _ in range(24):
            time.sleep(10)
            status = call("fetchStatus")
            if (status.get("submittedItemRevisionStatus")
                    or status.get("publishedItemRevisionStatus") != live):
                raise ValueError("Store revision changed during upload")
            state = status.get("lastAsyncUploadState")
            if state == "SUCCEEDED":
                break
            if state != "IN_PROGRESS":
                raise ValueError("Upload did not succeed")
        else:
            raise TimeoutError("Upload pending. Inspect the dashboard before retrying.")
    elif upload["uploadState"] != "SUCCEEDED" or upload.get("crxVersion") != version:
        raise ValueError("Upload failed or version missing")

    result = call("publish", b'{"publishType":"DEFAULT_PUBLISH","blockOnWarnings":true}')
    if result["state"] not in ("PENDING_REVIEW", "PUBLISHED"):
        raise ValueError("Check the submission state in the dashboard")
    return "Submitted for review" if result["state"] == "PENDING_REVIEW" else "Store accepted publication"


if __name__ == "__main__":
    outcome = submit(os.environ["PUBLISHER"], os.environ["ITEM"], os.environ["VERSION"],
                     Path("Enmesh-Capture-Chromium.zip").read_bytes())
    message = f"Capture {os.environ['VERSION']}: {outcome}."
    print(message)
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as summary:
        print(message, file=summary)
