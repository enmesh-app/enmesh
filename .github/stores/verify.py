"""Bind the latest public Chromium ZIP to the successful build on main."""
import hashlib
import json
import os
import re
import subprocess
from pathlib import Path
from zipfile import ZipFile

REPO = "enmesh-app/enmesh"
ZIP = "Enmesh-Capture-Chromium.zip"
CHECKSUM = "maker-sha256.txt"


def gh(*args):
    return subprocess.check_output(["gh", *args], text=True)


def api(path):
    return json.loads(gh("api", f"repos/{REPO}/{path}"))


def verify(run_id, automatic):
    if not re.fullmatch(r"[1-9][0-9]*", run_id):
        raise ValueError("Expected a numeric release run ID")
    run = api(f"actions/runs/{run_id}")
    if not (run["path"] == ".github/workflows/release.yml"
            and run["event"] in {"push", "workflow_dispatch"}
            and run["head_repository"]["full_name"] == REPO
            and run["head_branch"] == "main" and run["conclusion"] == "success"):
        raise ValueError("Expected a successful release from main")
    release = api("releases/latest")
    tag = release["tag_name"]
    if (release["draft"] or release["prerelease"]
            or not re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+", tag)):
        raise ValueError("Expected a stable release")
    ref = api(f"git/ref/tags/{tag}")["object"]
    if ref["type"] != "commit" or ref["sha"] != run["head_sha"]:
        if automatic:
            print("This run did not produce the latest release.")
            return None
        raise ValueError("The run does not match the latest release tag")

    gh("run", "download", run_id, "-R", REPO, "-n", "maker-capture", "-D", "build")
    gh("release", "download", tag, "-R", REPO, "-p", ZIP, "-p", CHECKSUM)
    digest = hashlib.sha256(Path(ZIP).read_bytes()).hexdigest()
    asset = next(a for a in release["assets"] if a["name"] == ZIP)
    if (asset["digest"] != "sha256:" + digest
            or Path(CHECKSUM).read_text().split() != [digest, ZIP]
            or Path(ZIP).read_bytes() != (Path("build") / ZIP).read_bytes()):
        raise ValueError("Release, checksum and build artifact must match")
    with ZipFile(ZIP) as package:
        manifest = json.loads(package.read("manifest.json"))
        if (package.testzip() or package.namelist().count("manifest.json") != 1
                or manifest["manifest_version"] != 3 or manifest["name"] != "Enmesh Capture"
                or manifest["version"] != tag[1:] or "update_url" in manifest
                or manifest["background"].get("service_worker") != "background.js"
                or not {"background.js", "popup.html", "capture.js"} <= set(package.namelist())):
            raise ValueError("Expected the Chromium build for this tag")
    return tag[1:], digest


if __name__ == "__main__":
    result = verify(os.environ["RUN_ID"], os.environ["GITHUB_EVENT_NAME"] == "workflow_run")
    if result:
        version, checksum = result
        print(f"Verified Capture {version}, SHA-256 {checksum}")
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            print(f"version={version}\nsha256={checksum}", file=output)
