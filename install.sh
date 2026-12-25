#!/bin/sh
set -eu
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
curl -fsSL https://codeload.github.com/spidercam/yoinks/tar.gz/refs/heads/master -o source.tar.gz
tar -xzf source.tar.gz --strip-components=1
pnpm install --frozen-lockfile
pnpm run build
archive=$(pnpm pack | tail -n 1)
pnpm add -g "$work/$archive"
"$(pnpm bin -g)/yoinks" --version
