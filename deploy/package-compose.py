"""Build a release archive from a fixed list of files, never from an operator's .env."""
import hashlib
from pathlib import Path
import re
import sys
import zipfile


def version(tag):
    if not re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+", tag):
        raise SystemExit(f"Expected a release tag like v1.2.3, got {tag!r}")
    return tag[1:]


hub, studio = map(version, sys.argv[1:])
source = Path(__file__).parent / "bundle"
archive = Path("Enmesh-Compose.zip")
with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as bundle:
    for name in ("compose.yaml", "nas.compose.yaml", "setup.sh", "README.md"):
        content = (source / name).read_text()
        bundle.writestr(name, content.replace("@HUB@", hub).replace("@STUDIO@", studio))
digest = hashlib.sha256(archive.read_bytes()).hexdigest()
archive.with_suffix(".sha256").write_text(f"{digest}  {archive.name}\n")
