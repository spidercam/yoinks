#!/bin/sh
set -eu
prefix=${YOINKS_PREFIX:-$(npm prefix -g)}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
curl -fsSL https://codeload.github.com/spidercam/yoinks/tar.gz/refs/heads/master -o source.tar.gz
tar -xzf source.tar.gz --strip-components=1
npm ci --no-fund --no-audit
npm run build
archive=$(npm pack --silent)
npm install -g --prefix "$prefix" --no-fund --no-audit "$work/$archive"
"$prefix/bin/yoinks" --version
