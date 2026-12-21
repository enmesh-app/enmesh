#!/bin/bash
# Run only against the isolated CI project created below.
set -euo pipefail
mode=${1:?Supply enmesh-app, enmesh-geometry-worker or release}
root=$(pwd)
work=$(mktemp -d)
cd "$work"
export COMPOSE_PROJECT_NAME="enmesh-test-${RANDOM}-$$"
unzip -q "$root/Enmesh-Compose.zip"
sh setup.sh
cp .env initial
sh setup.sh
cmp .env initial
python3 -c 'import os; assert os.stat(".env").st_mode & 0o777 == 0o600; assert os.stat("tools").st_mode & 0o001'
docker compose --profile studio config -q
ENMESH_NAS_UID=$(id -u)
ENMESH_NAS_GID=$(id -g)
export ENMESH_NAS_UID ENMESH_NAS_GID
export ENMESH_NAS_HUB_ORIGIN=http://127.0.0.1:3000 ENMESH_HOST_LIBRARY_DIR="$work/library"
docker compose -f nas.compose.yaml config -q
if [[ "$mode" == enmesh-app || "$mode" == enmesh-geometry-worker ]]; then
  # Exercise the archive tools in the final image with no network or host files.
  docker run --rm -i --network none --entrypoint sh "ghcr.io/enmesh-app/$mode:0.0.0" -eu <<'CHECK'
cd /tmp
printf 'sample mesh' > part.stl
bsdtar -cf sample.tar part.stl
test "$(bsdtar -xOf sample.tar part.stl)" = "sample mesh"
7z a -bd sample.7z part.stl >/dev/null
test "$(7z x -so sample.7z part.stl)" = "sample mesh"
enmesh-geometry-worker convert-3mf 2>&1 | grep -q 'Usage: enmesh-geometry-worker'
if command -v node >/dev/null; then
  cd /app/apps/api
  test -f dist/index.js
  test -f drizzle/0040_plate_plans.sql
  test -z "$(find node_modules -name esbuild -print -quit)"
  for tool in npm npx corepack yarn; do
    if command -v "$tool" >/dev/null; then exit 1; fi
  done
  pdftotext -v
else
  solidcraft-cli --version
fi
CHECK
fi
if [[ "$mode" == enmesh-geometry-worker ]]; then
  trap 'docker compose -f nas.compose.yaml down' EXIT
  docker compose -f nas.compose.yaml run --rm --entrypoint sh nas -c 'test -x /usr/local/bin/enmesh-nas-service' 2>missing.log && exit 1
  grep -q 'nas-key' missing.log
  touch nas-key
  chmod 600 nas-key
  docker compose -f nas.compose.yaml run --rm --entrypoint sh nas -c 'test -x /usr/local/bin/enmesh-nas-service && test -r /run/secrets/nas-key && ! touch /library/forbidden'
  exit 0
fi
trap 'docker compose --profile studio down -v' EXIT
if [[ "$mode" == release ]]; then
  docker compose --profile studio up -d --wait --wait-timeout 120
else
  docker compose up -d --wait --wait-timeout 120 app
fi
curl -fsS http://localhost:3000/ | grep -q 'id="root"'
curl -fsS http://localhost:3000/api/v1/health | jq -e '.database == "connected"'
curl -fsS http://localhost:3000/api/v1/setup/status | jq -e '.initialized == false'
docker compose exec -T app sh -c '! touch /library/forbidden'
if [[ "$mode" == release ]]; then
  curl -fsS http://127.0.0.1:8765/health | jq -e '.status == "ok"'
  umask 077
  cat > setup.json <<JSON
{"adminName":"Test","adminEmail":"maker@example.test","adminPassword":"$(openssl rand -hex 24)","organizationName":"Test workshop"}
JSON
  api=http://localhost:3000/api/v1
  curl -fsS -c session -H 'Content-Type: application/json' -d @setup.json "$api/setup/init" >/dev/null
  id=$(curl -fsS -b session -F "file=@$root/docs/assets/enmesh-gear.stl" "$api/storage-sources/upload" | jq -er .fileEntry.id)
  curl -fsS -b session --retry 15 --retry-delay 3 --retry-all-errors "$api/files/$id/thumbnail" -o preview
  test -s preview
  docker compose --profile studio down
  docker compose --profile studio up -d --wait --wait-timeout 120
  curl -fsS -b session "$api/files/$id/download" | cmp "$root/docs/assets/enmesh-gear.stl" -
fi
