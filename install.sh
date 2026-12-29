#!/bin/sh
set -eu
work=$(mktemp -d)
pack=$(mktemp -d)
trap 'rm -rf "$work" "$pack"' EXIT
cd "$work"
curl -fsSL https://codeload.github.com/spidercam/yoinks/tar.gz/refs/heads/master -o source.tar.gz
tar -xzf source.tar.gz --strip-components=1
pnpm install --frozen-lockfile
pnpm run build
pnpm pack --pack-destination "$pack" >/dev/null
set -- "$pack"/*.tgz
if [ "$#" -ne 1 ] || [ ! -f "$1" ]; then
  echo "yoinks: expected packed archive in $pack" >&2
  exit 1
fi
archive=$1
if [ -n "${YOINKS_PREFIX:-}" ]; then
  npm install -g --prefix "$YOINKS_PREFIX" "$archive"
  "$YOINKS_PREFIX/bin/yoinks" --version
else
  pnpm add -g "$archive"
  "$(pnpm bin -g)/yoinks" --version
fi
