#!/usr/bin/env bash
# 从网页版「日语会话打字」更新 shared/ 里的 4 个文件，之后运行 ./build.sh --install 生效。
# 网页版不在默认位置时：KAIWA_WEB_DIR=/路径/site/games/nihongo ./sync_shared.sh
set -euo pipefail
cd "$(dirname "$0")"
WEB="${KAIWA_WEB_DIR:-$HOME/dev/kid-game-project/site/games/nihongo}"
[[ -f "$WEB/match.js" ]] || { echo "找不到网页版：$WEB"; exit 1; }
for f in romaji dialogues variants match; do
  if cmp -s "$WEB/$f.js" "shared/$f.js"; then
    echo "没有变化：$f.js"
  else
    cp "$WEB/$f.js" "shared/$f.js"
    echo "已更新：$f.js"
  fi
done
