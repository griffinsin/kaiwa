#!/usr/bin/env bash
# 编译 Kaiwa.app；加 --install 则装到 ~/Applications 并重新启动
set -euo pipefail
cd "$(dirname "$0")"
APP=build/Kaiwa.app
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp kaiwa.html kaiwa.js shared/*.js shared/content.json icon/Kaiwa.icns "$APP/Contents/Resources/"
cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>io.github.griffinsin.kaiwa</string>
  <key>CFBundleName</key><string>Kaiwa</string>
  <key>CFBundleExecutable</key><string>Kaiwa</string>
  <key>CFBundleIconFile</key><string>Kaiwa</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.3.0</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
</dict></plist>
PLIST
swiftc -O -swift-version 5 main.swift -o "$APP/Contents/MacOS/Kaiwa"
codesign --force --sign - "$APP"
echo "完成：$PWD/$APP"

# --install：装到 ~/Applications 并重新启动
if [[ "${1:-}" == "--install" ]]; then
  DEST="$HOME/Applications/Kaiwa.app"
  pkill -x Kaiwa || true
  mkdir -p "$HOME/Applications"
  rm -rf "$DEST"
  cp -R "$APP" "$DEST"
  open "$DEST"
  echo "已安装并启动：$DEST"
fi
