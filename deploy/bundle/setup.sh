#!/bin/sh
set -eu
cd "$(dirname "$0")"
umask 077
mkdir -p library
# UID 10001 needs to traverse this bind mount to run the operator-provided CLI.
if [ ! -d tools ]; then mkdir -m 755 tools; fi
if [ -e .env ] || [ -L .env ]; then
  echo "Kept the existing .env file."
  exit 0
fi
password=$(openssl rand -hex 32)
secret=$(openssl rand -hex 32)
set -C
cat > .env <<VARS
POSTGRES_PASSWORD=$password
BETTER_AUTH_SECRET=$secret
# ENMESH_HOST_LIBRARY_DIR=/mnt/models
# APP_ORIGIN=https://hub.example.org
# ENMESH_STUDIO_URL=https://studio.example.org
# STUDIO_PUBLIC_ORIGIN=https://studio.example.org
# STUDIO_ENMESH_HUB_PUBLIC_ORIGIN=https://hub.example.org
# STUDIO_TRUSTED_PROXY=127.0.0.1
VARS
