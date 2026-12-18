"""Submit a new self-hosted release or collect a version already at Mozilla."""
from hashlib import sha256
import io
import json
import os
from pathlib import Path
import re
import secrets
import sys
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from zipfile import ZipFile

import jwt

ORIGIN = "https://addons.mozilla.org"
API = ORIGIN + "/api/v5/addons/"
ADDON = "capture@enmesh.app"
VERSIONS = API + "addon/" + ADDON + "/versions/"
NAME = "Enmesh-Capture-Firefox"
UNSIGNED = Path(NAME + "-unsigned.zip")
SOURCE = Path(NAME + "-source.zip")
SIGNED = Path(NAME + ".xpi")


def token():
    if not os.environ.get("WEB_EXT_API_KEY") or not os.environ.get("WEB_EXT_API_SECRET"):
        raise ValueError("Check both Mozilla credentials in the firefox-signing environment and the release workflow.")
    now = int(time.time())
    claims = {"iss": os.environ["WEB_EXT_API_KEY"], "jti": secrets.token_hex(16),
              "iat": now, "exp": now + 60}
    return "JWT " + jwt.encode(claims, os.environ["WEB_EXT_API_SECRET"], algorithm="HS256")


def request(url, data=None, headers=None):
    if not url.startswith(ORIGIN + "/"):
        raise ValueError("Unexpected Mozilla URL")
    req = Request(url, data=data, headers=headers or {})
    # Do not forward the one-time credential to a download mirror.
    req.add_unredirected_header("Authorization", token())
    return urlopen(req, timeout=45)


def submit(url, fields):
    boundary = secrets.token_hex(24)
    body = bytearray()
    for name, value in fields.items():
        part = f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"'
        if isinstance(value, Path):
            part += f'; filename="{value.name}"\r\nContent-Type: application/zip'
            value = value.read_bytes()
        else:
            value = value.encode()
        body.extend((part + "\r\n\r\n").encode() + value + b"\r\n")
    body.extend(f"--{boundary}--\r\n".encode())
    return json.load(request(url, bytes(body), {"Content-Type": "multipart/form-data; boundary=" + boundary}))


def version_info(version, allow_new, *, channel="unlisted", package=UNSIGNED, source=SOURCE):
    url = VERSIONS + version + "/"
    try:
        info = json.load(request(url))
    except HTTPError as error:
        if error.code != 404 or not allow_new:
            raise
        upload = submit(API + "upload/", {"channel": channel, "upload": package})
        while not upload["processed"]:
            time.sleep(5)
            upload = json.load(request(API + "upload/" + upload["uuid"] + "/"))
        if not upload["valid"]:
            raise ValueError("Mozilla rejected the upload. See Developer Hub for details.")
        info = submit(VERSIONS, {"upload": upload["uuid"], "source": source})

    for _ in range(40):
        if info["channel"] != channel or info["version"] != version or info.get("is_disabled"):
            raise ValueError("Unexpected or disabled Mozilla version")
        file = info["file"]
        if file["status"] == "public":
            return file
        if file["status"] != "unreviewed":
            raise ValueError("Mozilla did not approve this version")
        if channel == "listed":
            return file
        time.sleep(15)
        info = json.load(request(url))
    raise TimeoutError("Review pending. Rerun the job after Mozilla approves the version.")


def verify(data, digest, original):
    if "sha256:" + sha256(data).hexdigest() != digest:
        raise ValueError("Mozilla checksum mismatch")
    with ZipFile(io.BytesIO(data)) as signed:
        names = signed.namelist()
        files = {name for name in names if not name.startswith("META-INF/")}
        if len(names) != len(set(names)) or files != set(original.namelist()):
            raise ValueError("Unexpected files in signed package")
        for name in files:
            if signed.getinfo(name).file_size != original.getinfo(name).file_size or signed.read(name) != original.read(name):
                raise ValueError("Mozilla package differs from the release build")


def main(tag, allow_new):
    if not re.fullmatch(r"v\d+\.\d+\.\d+", tag):
        raise ValueError("Expected a stable release tag")
    with ZipFile(UNSIGNED) as original:
        manifest = json.loads(original.read("manifest.json"))
        gecko = manifest["browser_specific_settings"]["gecko"]
        if gecko["id"] != ADDON or "v" + manifest["version"] != tag:
            raise ValueError("Release and Firefox manifest do not match")
        file = version_info(manifest["version"], allow_new)
        data = request(file["url"]).read(2 * 1024 * 1024)
        verify(data, file["hash"], original)
    SIGNED.write_bytes(data)
    print("Verified", tag, sha256(data).hexdigest())


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2:] == ["--submit"])
