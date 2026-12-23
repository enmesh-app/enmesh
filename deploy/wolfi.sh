#!/bin/sh
# Assemble a fresh root from the public, signed Wolfi package repository.
# The bootstrap image and its package manager stay in the build stage.
set -eu
case "$1" in
  hub) set -- libstdc++ liblcms2-2 poppler-utils util-linux-misc ;;
  worker) set -- ;;
  *) exit 2 ;;
esac
case "${ENMESH_EXTERNAL_ARCHIVE_HELPERS:-0}" in
  0) ;;
  1) set -- "$@" libarchive-tools 7zip ;;
  *) echo "ENMESH_EXTERNAL_ARCHIVE_HELPERS must be 0 or 1" >&2; exit 2 ;;
esac

mkdir -p /wolfi/usr/lib /wolfi/etc/apk
ln -s usr/lib /wolfi/lib
cp -R /etc/apk/keys /wolfi/etc/apk/
echo https://apk.cgr.dev/chainguard >/wolfi/etc/apk/repositories
apk --root /wolfi --initdb --no-cache add wolfi-baselayout busybox ca-certificates-bundle libgcc "$@"
mkdir -p /wolfi/data/inbox /wolfi/data/derivatives /wolfi/library /wolfi/app
chown 65532:65532 /wolfi/data/inbox /wolfi/data/derivatives
