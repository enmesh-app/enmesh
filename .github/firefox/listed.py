"""Produce the public Firefox package from the verified self-hosted release."""
import json
from pathlib import Path
import re
import sys
from zipfile import ZipFile, ZIP_DEFLATED

BASE = "Enmesh-Capture-Firefox"
PACKAGE = Path(BASE + "-listed.zip")
SOURCES = Path(BASE + "-listed-source.zip")


def manifest(data, version):
    value = json.loads(data)
    gecko = value["browser_specific_settings"]["gecko"]
    if (not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version)
            or value["version"] != version or gecko["id"] != "capture@enmesh.app"
            or gecko.pop("update_url") != "https://enmesh.app/capture/updates.json"):
        raise ValueError("Unexpected self-hosted Firefox package")
    # Mozilla requires a unique version across distribution channels.
    value["version"] = version + ".1"
    return json.dumps(value, indent=2).encode()


def prepare(version):
    with ZipFile(BASE + "-unsigned.zip") as original, ZipFile(PACKAGE, "w", ZIP_DEFLATED) as result:
        if original.namelist().count("manifest.json") != 1:
            raise ValueError("Missing or duplicate manifest")
        for name in original.namelist():
            data = original.read(name)
            result.writestr(name, manifest(data, version) if name == "manifest.json" else data)
    with ZipFile(BASE + "-source.zip") as original, ZipFile(SOURCES, "w", ZIP_DEFLATED) as result:
        for name in original.namelist():
            data = original.read(name)
            if name == "BUILD.md":
                data += (f"\n## Public listing\n\nAfter the build, run "
                         f"`python3 listed.py {version} apps/extension/dist/firefox/manifest.json`.\n"
                         "This removes the custom update URL and sets the fourth version number to 1.\n"
                         "Then compare the files with the listed ZIP.\n").encode()
            result.writestr(name, data)
        result.write(__file__, "listed.py")


if __name__ == "__main__":
    if len(sys.argv) == 3:
        path = Path(sys.argv[2])
        path.write_bytes(manifest(path.read_bytes(), sys.argv[1]))
    else:
        prepare(sys.argv[1])
