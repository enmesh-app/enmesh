"""Package Vite output without development files."""
import json
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

dist = Path(__file__).resolve().parent / "dist"
for browser in ("chromium", "firefox"):
    root = dist / browser
    manifest = json.loads((root / "manifest.json").read_text())
    assert manifest["version"] == json.loads((dist.parent / "package.json").read_text())["version"]
    target = "Enmesh-Capture-Chromium.zip" if browser == "chromium" else "Enmesh-Capture-Firefox-unsigned.zip"
    with ZipFile(dist / target, "w", compression=ZIP_DEFLATED) as package:
        for item in sorted(root.rglob("*")):
            if item.is_file():
                assert not item.is_symlink() and item.suffix in {".js", ".css", ".html", ".json", ".png", ".svg"}
                package.write(item, item.relative_to(root))
    with ZipFile(dist / target) as package:
        assert package.testzip() is None
        assert {"popup.html", "background.js", "capture.js", "manifest.json", "icon-128.png"} <= set(package.namelist())
        print(target, manifest["version"], len(package.namelist()), "files")

# Give Mozilla the build inputs without local configuration or installed packages.
repo = dist.parents[2]
extension = dist.parent
shared = repo / "packages/shared"
sources = [repo / name for name in (
    "LICENSE", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig.base.json",
)]
sources.extend(extension / name for name in (
    "manifest.json", "icon-128.png", "icon.svg", "popup.html", "vite.config.ts",
))
for project in (extension, shared):
    sources.extend([project / "package.json", project / "tsconfig.json"])
    sources.extend(path for path in (project / "src").rglob("*")
                   if path.suffix in {".ts", ".css"} and not path.name.endswith(".test.ts"))
target = "Enmesh-Capture-Firefox-source.zip"
with ZipFile(dist / target, "w", compression=ZIP_DEFLATED) as package:
    package.write(extension / "BUILD.md", "BUILD.md")
    for path in sorted(sources):
        if path.resolve() != path or not path.is_file():
            raise ValueError(f"Unexpected source path: {path}")
        package.write(path, path.relative_to(repo))
    print(target, len(package.namelist()), "files")
