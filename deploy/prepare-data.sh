#!/bin/sh
# Run before Hub starts. Only the managed volume is mounted in this container.
set -eu
for dir in /data/inbox /data/derivatives; do
  if [ -L "$dir" ] || [ ! -d "$dir" ]; then
    echo "Expected a managed directory at $dir" >&2
    exit 1
  fi
done
for dir in /data/inbox /data/derivatives; do
  if [ "$(stat -c '%u:%g' "$dir")" != 65532:65532 ]; then
    # Update the top directory last so an interrupted migration can resume.
    find "$dir" -xdev -mindepth 1 ! -type l -exec chown -h 65532:65532 {} +
    chown -h 65532:65532 "$dir"
  fi
done
