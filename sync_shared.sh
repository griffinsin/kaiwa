#!/usr/bin/env bash
# 从网页版「日语会话打字」更新 shared/ 里的 4 个文件：训练内容 content.json，以及规则 match.js、romaji.js、records.js。
# 之后运行 ./build.sh --install 生效。content.json 是打包进程序的初始内容。
# 网页版不在默认位置时：KAIWA_WEB_DIR=/路径/site/games/nihongo ./sync_shared.sh
set -euo pipefail
cd "$(dirname "$0")"
WEB="${KAIWA_WEB_DIR:-$HOME/dev/kid-game-project/site/games/nihongo}"
[[ -f "$WEB/content.json" ]] || { echo "找不到网页版：$WEB"; exit 1; }
for f in content.json match.js romaji.js records.js; do
  if cmp -s "$WEB/$f" "shared/$f"; then
    echo "没有变化：$f"
  else
    cp "$WEB/$f" "shared/$f"
    echo "已更新：$f"
  fi
done
