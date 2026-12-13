set -eu
out="$PWD/target/nas-desktop"
mkdir -p "$out"
python -m PyInstaller --noconfirm --onedir --name Enmesh-NAS --workpath "$out/work" \
  --distpath "$out/dist" --specpath "$out" --add-binary "$PWD/target/release/enmesh-geometry-worker:." \
  workers/nas-desktop/scanner.py
dest="$out/dist/Enmesh-NAS"
cp LICENSE "$dest/"
python - "$dest" <<'PY'
import importlib.metadata, pathlib, shutil, sysconfig, sys
dest = pathlib.Path(sys.argv[1])
shutil.copyfile(pathlib.Path(sysconfig.get_path('stdlib')) / 'LICENSE.txt', dest / 'Python-LICENSE.txt')
package = importlib.metadata.distribution('PyInstaller')
notice = next(entry for entry in package.files if entry.name == 'COPYING.txt')
shutil.copyfile(package.locate_file(notice), dest / 'PyInstaller-COPYING.txt')
PY
"$dest/Enmesh-NAS" --smoke-test
tar -C "$out/dist" -czf "$out/Enmesh-NAS-$(uname -s)-$(uname -m).tar.gz" Enmesh-NAS
