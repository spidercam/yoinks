#!/bin/sh
set -eu
work=$(mktemp -d)
pack=$(mktemp -d)
trap 'rm -rf "$work" "$pack"' EXIT
cd "$work"
ref=${YOINKS_REF:-refs/heads/master}
case "$ref" in
  *[!a-zA-Z0-9._/+-]*|/*|*..*) echo "yoinks: invalid YOINKS_REF" >&2; exit 1 ;;
esac
curl -fsSL "https://codeload.github.com/spidercam/yoinks/tar.gz/$ref" -o source.tar.gz
if [ "${YOINKS_SHA256+x}" = x ]; then
  node --input-type=commonjs -e '
    const expected = process.env.YOINKS_SHA256
    const hash = require("node:crypto").createHash("sha256")
    const source = require("node:fs").createReadStream("source.tar.gz")
    source.on("data", chunk => hash.update(chunk))
    source.on("end", () => {
      if (hash.digest("hex") !== expected.toLowerCase()) {
        console.error("yoinks: source archive SHA256 mismatch")
        process.exitCode = 1
      }
    })
  '
fi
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
