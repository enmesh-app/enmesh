"""Build the self-hosted update feed from stable, published Firefox releases."""
import json
from pathlib import Path
import re
import sys

NAME = "Enmesh-Capture-Firefox.xpi"


def latest(releases):
    candidates = {}
    for release in releases:
        tag = release["tag_name"]
        if release["draft"] or release["prerelease"] or not re.fullmatch(r"v\d+\.\d+\.\d+", tag):
            continue
        assets = {a["name"]: a for a in release["assets"] if a["state"] == "uploaded"}
        if NAME not in assets or NAME + ".sha256" not in assets:
            continue
        digest = assets[NAME]["digest"]
        if not re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
            raise ValueError("Invalid GitHub release digest")
        version = tag[1:]
        candidates[tuple(map(int, version.split(".")))] = {
            "version": version,
            "update_link": f"https://github.com/enmesh-app/enmesh/releases/download/{tag}/{NAME}",
            "update_hash": digest,
        }
    if not candidates:
        raise ValueError("No signed Firefox release found")
    return candidates[max(candidates)]


if __name__ == "__main__":
    path = Path("apps/site/public/capture/updates.json")
    feed = json.loads(path.read_text())
    updates = feed["addons"]["capture@enmesh.app"]["updates"]
    release = latest(json.load(sys.stdin))
    guide = Path("apps/site/src/content/docs/docs/capture/index.md")
    text = guide.read_text()
    if updates[0]["update_link"] not in text:
        raise ValueError("Firefox install link and update feed differ")
    guide.write_text(text.replace(updates[0]["update_link"], release["update_link"]))
    updates[:] = [release]
    path.write_text(json.dumps(feed, indent=2) + "\n")
