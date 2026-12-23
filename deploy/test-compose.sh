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
  # The standard image has no external archive helper. Keep PDF and native
  # mesh paths available and exercise them through their production commands.
  docker run --rm -i --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
    --tmpfs /tmp:rw,noexec,nosuid,nodev,size=512m --entrypoint sh "ghcr.io/enmesh-app/$mode:0.0.0" -eu <<'CHECK'
test "$(id -u)" = 65532
test -s /lib/apk/db/installed
test -s /etc/ssl/certs/ca-certificates.crt
test -s /usr/share/doc/enmesh/LICENSE
for tool in apk bsdtar 7z 7zz; do
  if command -v "$tool" >/dev/null; then exit 1; fi
done
enmesh-geometry-worker self-test
if command -v node >/dev/null; then
  cd /app/apps/api
  test -f dist/index.js
  test -f drizzle/0040_plate_plans.sql
  test -z "$(find node_modules -name esbuild -print -quit)"
  for tool in npm npx corepack yarn; do
    if command -v "$tool" >/dev/null; then exit 1; fi
  done
  test -s /usr/share/doc/node/LICENSE
  pdftotext -v
  node scripts/verify-runtime.mjs
else
  test -s /usr/share/doc/solidcraft/NOTICE
  solidcraft-cli --version
  enmesh-geometry-worker self-test --cad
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
# Exercise an old, root-owned managed volume and a repeat run.
# The initialization service has no access to the library, database or network.
docker compose run --rm -T --no-deps prepare-data sh -eu <<'LEGACY'
mkdir -p /data/inbox/old
echo saved >/data/inbox/old/model.stl
touch /data/outside
ln -s /data/outside /data/inbox/link
chown 0:0 /data/inbox /data/derivatives
mv /data/derivatives /data/real
ln -s /data/real /data/derivatives
if sh /usr/local/bin/prepare-data; then exit 1; fi
rm /data/derivatives
mv /data/real /data/derivatives
LEGACY
docker compose run --rm -T --no-deps prepare-data
docker compose run --rm -T --no-deps app sh -eu <<'MIGRATED'
test "$(id -u)" = 65532
test "$(cat /data/inbox/old/model.stl)" = saved
test -w /data/inbox/old/model.stl
test -w /data/derivatives
test "$(stat -c %u /data/outside)" = 0
grep -q '^NoNewPrivs:[[:space:]]*1$' /proc/self/status
grep -q '^CapEff:[[:space:]]*0*$' /proc/self/status
grep -q ' / .* ro,' /proc/mounts
MIGRATED
if [[ "$mode" == release ]]; then
  docker compose --profile studio up -d --wait --wait-timeout 120
else
  docker compose up -d --wait --wait-timeout 120 app
fi
curl -fsS http://localhost:3000/ -o home.html
grep -q 'id="root"' home.html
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
