#!/bin/sh
set -eu
if ! command -v xwininfo >/dev/null; then
    sudo apt-get update
    sudo apt-get install -y --no-install-recommends x11-utils
fi
exec xvfb-run -a python3 "$(dirname "$0")/restart.py" "$1"
