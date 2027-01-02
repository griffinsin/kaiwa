// 学习记录的导出和导入：网页版（game.js）和 Mac 小窗程序 Kaiwa 共用。不碰页面元素，也不管存在哪。
// 依赖：match.js（CONTENT、ALL、FIND）。用之前先 setContent(内容库)
//
// 学习记录 data：{ favs: 句子 id → 收藏时间, review: 句子 id → 用提示的次数,
//                 progress: 对话 id → { plays 练完几次, clean 有没有无提示练完过 } }
// 导出文件就是这三样，加上导出时的内容版本 contentVersion（格式见 docs/NIHONGO.md 第 5.6 节）

function exportRecords(data) {
  return { contentVersion: CONTENT.version, favs: data.favs || {}, review: data.review || {}, progress: data.progress || {} };
}
const recordsFileName = () => {
  const d = new Date(), two = (n) => String(n).padStart(2, "0");
  return `kaiwa-records-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}.json`;
};

// 检查一份导入的文件。有问题返回一句说明，没问题返回空字符串
function recordsFileProblem(file) {
  const isMap = (v) => v && typeof v === "object" && !Array.isArray(v);
  const isCount = (v) => Number.isFinite(v) && v >= 0;
  if (!isMap(file) || !Number.isInteger(file.contentVersion) || !isMap(file.favs) || !isMap(file.review) || !isMap(file.progress)) {
    return "这不是学习记录的导出文件";
  }
  const ok = Object.values(file.favs).every(isCount) && Object.values(file.review).every(isCount) &&
    Object.values(file.progress).every((p) => isMap(p) && isCount(p.plays) && typeof p.clean === "boolean");
  return ok ? "" : "文件里有看不懂的记录，没有导入";
}
// 文件是按更新的内容导出的：要先把内容更新到同一版，才分得清哪些句子是真的删了
const recordsNeedNewerContent = (file) => file.contentVersion > CONTENT.version;

// 把文件里的记录并进 data（直接改 data），返回各有多少条变化。
// 是合并不是覆盖，而且同一个文件导入几次结果都一样：
//   收藏、需要复习取并集（同一句两边都有：收藏时间留较早的，提示次数留较大的）；
//   练完的次数取较大的，不相加；无提示练完过，有一边是就算是。
// 内容库里没有的句子和对话（已经删掉的）不导入，数量记在 ignored 里。
// 「取消收藏」「从复习里移出」带不过来：文件里有的就会并进来
function mergeRecords(data, file) {
  const result = { favs: 0, review: 0, progress: 0, ignored: 0 };
  const dialogues = new Set(ALL.map((d) => d.id));
  for (const [id, t] of Object.entries(file.favs)) {
    if (!FIND[id]) result.ignored++;
    else if (!(id in data.favs)) { data.favs[id] = t; result.favs++; }
    else data.favs[id] = Math.min(data.favs[id], t);
  }
  for (const [id, n] of Object.entries(file.review)) {
    if (!FIND[id]) result.ignored++;
    else if (!(id in data.review)) { data.review[id] = n; result.review++; }
    else data.review[id] = Math.max(data.review[id], n);
  }
  for (const [id, p] of Object.entries(file.progress)) {
    if (!dialogues.has(id)) { result.ignored++; continue; }
    const mine = data.progress[id] || { plays: 0, clean: false };
    const merged = { plays: Math.max(mine.plays, p.plays), clean: mine.clean || p.clean };
    if (merged.plays !== mine.plays || merged.clean !== mine.clean) result.progress++;
    data.progress[id] = merged;
  }
  return result;
}

// 导入结果说成一句话
function recordsSummary(result) {
  const parts = [result.favs && `收藏新增 ${result.favs} 句`, result.review && `需要复习新增 ${result.review} 句`,
    result.progress && `练过的对话更新 ${result.progress} 段`].filter(Boolean);
  return "导入完成：" + (parts.length ? parts.join("，") : "没有新的记录") +
    (result.ignored ? `；忽略 ${result.ignored} 条（句子或对话已经不在内容库里）` : "");
}
