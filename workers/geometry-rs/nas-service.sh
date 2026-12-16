#!/bin/sh
set -eu

origin=${ENMESH_NAS_HUB_ORIGIN:?Set ENMESH_NAS_HUB_ORIGIN}
key_file=${ENMESH_NAS_KEY_FILE:-/run/secrets/nas-key}
library=${ENMESH_NAS_LIBRARY:-/library}
interval=${ENMESH_NAS_INTERVAL:-once}

case "$interval" in
  once) delay=0 ;;
  hourly) delay=3600 ;;
  daily) delay=86400 ;;
  *) echo 'Set ENMESH_NAS_INTERVAL to once, hourly or daily.' >&2; exit 2 ;;
esac

if [ ! -r "$key_file" ] || [ ! -d "$library" ]; then
  echo 'Mount a readable NAS key file and library folder.' >&2
  exit 2
fi

export ENMESH_NAS_KEY_FILE="$key_file"
if [ "$delay" -eq 0 ]; then
  exec enmesh-geometry-worker sync-nas --hub "$origin" "$library"
fi

while :; do
  enmesh-geometry-worker sync-nas --hub "$origin" "$library" ||
    echo 'Scan incomplete. The next interval will retry it.' >&2
  sleep "$delay" &
  wait "$!"
done
