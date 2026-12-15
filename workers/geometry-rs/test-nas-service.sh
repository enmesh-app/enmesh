#!/bin/sh
set -eu
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin" "$tmp/library"
printf 'enm_fixture\n' > "$tmp/key"
cat > "$tmp/bin/enmesh-geometry-worker" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >> "$NAS_TEST_LOG"
test "$ENMESH_NAS_KEY_FILE" = "$NAS_TEST_KEY"
EOF
chmod +x "$tmp/bin/enmesh-geometry-worker"
export PATH="$tmp/bin:$PATH" NAS_TEST_LOG="$tmp/log" NAS_TEST_KEY="$tmp/key"
export ENMESH_NAS_HUB_ORIGIN='https://hub.example.org' ENMESH_NAS_KEY_FILE="$tmp/key"
export ENMESH_NAS_LIBRARY="$tmp/library" ENMESH_NAS_INTERVAL=once
sh workers/geometry-rs/nas-service.sh
test "$(cat "$tmp/log")" = 'sync-nas --hub https://hub.example.org '"$tmp/library"
if ENMESH_NAS_INTERVAL=invalid sh workers/geometry-rs/nas-service.sh 2>"$tmp/error"; then
  echo 'Invalid interval was accepted.' >&2
  exit 1
fi
grep -q 'ENMESH_NAS_INTERVAL' "$tmp/error"
if ENMESH_NAS_KEY_FILE="$tmp/missing" sh workers/geometry-rs/nas-service.sh 2>"$tmp/error"; then
  echo 'Missing key was accepted.' >&2
  exit 1
fi
grep -q 'Mount a readable NAS key' "$tmp/error"
cat > "$tmp/bin/enmesh-geometry-worker" <<'EOF'
#!/bin/sh
printf 'scan\n' >> "$NAS_TEST_LOG"
test "$ENMESH_NAS_KEY_FILE" = "$NAS_TEST_KEY"
if [ "$(grep -c '^scan$' "$NAS_TEST_LOG")" -eq 1 ]; then
  exit 1
fi
EOF
chmod +x "$tmp/bin/enmesh-geometry-worker"
cat > "$tmp/bin/sleep" <<'EOF'
#!/bin/sh
test "$1" = 3600
printf 'interval\n' >> "$NAS_TEST_LOG"
if [ "$(grep -c '^interval$' "$NAS_TEST_LOG")" -ge 2 ]; then
  kill "$PPID"
fi
EOF
chmod +x "$tmp/bin/sleep"
: > "$tmp/log"
ENMESH_NAS_INTERVAL=hourly sh workers/geometry-rs/nas-service.sh 2>/dev/null || true
test "$(grep -c '^scan$' "$tmp/log")" -eq 2
test "$(grep -c '^interval$' "$tmp/log")" -eq 2
