#!/usr/bin/env bash
# 重新生成图标 icon/Kaiwa.icns。改了 make_icon.swift 之后运行一次，再 ./build.sh --install
set -euo pipefail
cd "$(dirname "$0")"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
swift make_icon.swift "$TMP/1024.png"
SET="$TMP/Kaiwa.iconset"
mkdir "$SET"
for s in 16 32 128 256 512; do
  sips -z $s $s "$TMP/1024.png" --out "$SET/icon_${s}x${s}.png" >/dev/null
  sips -z $((s * 2)) $((s * 2)) "$TMP/1024.png" --out "$SET/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$SET" -o Kaiwa.icns
echo "完成：$PWD/Kaiwa.icns"
