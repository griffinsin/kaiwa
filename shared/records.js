// 学习记录：格式、改动、导出和合并。网页版（game.js）和 Mac 小窗程序 Kaiwa 共用。
// 不碰页面元素，也不管存在哪、怎么传。依赖：match.js（CONTENT、ALL、FIND），用之前先 setContent(内容库)
//
// 学习记录 data（格式见 docs/NIHONGO.md 第 5.6 节）：
//   favs     句子 id → { t 最后一次改动的时间, on 现在是不是收藏着 }
//   review   句子 id → { t, on 在不在「需要复习」里, n 累计用过几次提示 }
//   progress 对话 id → { plays 练完几次, clean 有没有无提示练完过 }
// 取消收藏、移出复习不删条目，而是记成 on: false。这样合并时别的设备才知道「这一句是后来取消的」，
// 不会把它再加回来。条目不清理：句子一共几百句，留着没有负担
const Records = {
  empty: () => ({ favs: {}, review: {}, progress: {} }),

  // ---------- 读 ----------
  isFav: (data, id) => !!(data.favs[id] && data.favs[id].on),
  // 「收藏的句子」「需要复习」里现在有哪些句子。kind 是 "favs" 或 "review"；内容库里已经删掉的不算
  ids: (data, kind) => Object.keys(data[kind]).filter((id) => data[kind][id].on && FIND[id]),

  // ---------- 改 ----------
  toggleFav(data, id) {
    data.favs[id] = { t: Date.now(), on: !Records.isFav(data, id) };
  },
  // 一轮练完时记下来。dialogueId：练的是哪段对话（收藏、复习那样挑出来的一轮传 null）；
  // ids：这一轮的句子；hinted：其中用过提示的句子 id 的集合。
  //   用过提示的句子进「需要复习」，次数加一；没用提示打对的，原来在里面就移出
  settle(data, dialogueId, ids, hinted) {
    const t = Date.now();
    if (dialogueId) {
      const p = data.progress[dialogueId] || { plays: 0, clean: false };
      data.progress[dialogueId] = { plays: p.plays + 1, clean: p.clean || hinted.size === 0 };
    }
    for (const id of ids) {
      const r = data.review[id];
      if (hinted.has(id)) data.review[id] = { t, on: true, n: ((r && r.n) || 0) + 1 };
      else if (r && r.on) data.review[id] = { t, on: false, n: r.n };
    }
  },

  // ---------- 导出 ----------
  // 导出文件就是学习记录，加上导出时的内容版本
  export: (data) => ({ contentVersion: CONTENT.version, favs: data.favs, review: data.review, progress: data.progress }),
  fileName() {
    const d = new Date(), two = (n) => String(n).padStart(2, "0");
    return `kaiwa-records-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}.json`;
  },
  // 现在各有多少，说成一句话
  counts: (data) => `收藏 ${Records.ids(data, "favs").length} 句，需要复习 ${Records.ids(data, "review").length} 句，` +
    `练过的对话 ${Object.keys(data.progress).length} 段`,

  // ---------- 导入、合并 ----------
  // 检查一份导入的文件。有问题返回一句说明，没问题返回空字符串
  problem(file) {
    const isMap = (v) => !!v && typeof v === "object" && !Array.isArray(v);
    const isCount = (v) => Number.isFinite(v) && v >= 0;
    const isMark = (v) => isMap(v) && isCount(v.t) && typeof v.on === "boolean";
    if (!isMap(file) || !Number.isInteger(file.contentVersion) || !isMap(file.favs) || !isMap(file.review) || !isMap(file.progress)) {
      return "这不是学习记录的导出文件";
    }
    const ok = Object.values(file.favs).every(isMark) && Object.values(file.review).every((r) => isMark(r) && isCount(r.n)) &&
      Object.values(file.progress).every((p) => isMap(p) && isCount(p.plays) && typeof p.clean === "boolean");
    return ok ? "" : "文件里有看不懂的记录（可能是旧格式的导出文件），没有导入";
  },
  // 文件是按更新的内容导出的：要先把内容更新到同一版，才分得清哪些句子是真的删了
  needNewerContent: (file) => file.contentVersion > CONTENT.version,

  // 把另一份记录 theirs 并进 data（直接改 data），返回有哪些变化。两份怎么合都是同一个结果，合几次也一样：
  //   收藏、需要复习：每句各看各的，t 大的那一份整个留下（所以取消收藏、移出复习也能带过来）；
  //   练完的次数取较大的，不相加；无提示练完过，有一边是就算是。
  // 内容库里没有的句子和对话（已经删掉的）不并进来，数量记在 ignored 里。
  // changed：data 有没有被改动（包括看不出来的改动，比如只是时间或次数变了）
  merge(data, theirs) {
    const result = { favOn: 0, favOff: 0, reviewOn: 0, reviewOff: 0, progress: 0, ignored: 0, changed: false };
    const dialogues = new Set(ALL.map((d) => d.id));
    for (const [kind, name] of [["favs", "fav"], ["review", "review"]]) {
      for (const [id, entry] of Object.entries(theirs[kind])) {
        const mine = data[kind][id];
        if (!FIND[id]) { result.ignored++; continue; }
        if (mine && mine.t >= entry.t) continue;
        if (!!(mine && mine.on) !== entry.on) result[name + (entry.on ? "On" : "Off")]++;
        data[kind][id] = entry;
        result.changed = true;
      }
    }
    for (const [id, p] of Object.entries(theirs.progress)) {
      if (!dialogues.has(id)) { result.ignored++; continue; }
      const mine = data.progress[id] || { plays: 0, clean: false };
      const merged = { plays: Math.max(mine.plays, p.plays), clean: mine.clean || p.clean };
      if (merged.plays === mine.plays && merged.clean === mine.clean) continue;
      data.progress[id] = merged;
      result.progress++;
      result.changed = true;
    }
    return result;
  },

  // 合并的结果说成一句话
  summary(result) {
    const parts = [result.favOn && `收藏新增 ${result.favOn} 句`, result.favOff && `取消收藏 ${result.favOff} 句`,
      result.reviewOn && `需要复习新增 ${result.reviewOn} 句`, result.reviewOff && `移出复习 ${result.reviewOff} 句`,
      result.progress && `练过的对话更新 ${result.progress} 段`].filter(Boolean);
    return "导入完成：" + (parts.length ? parts.join("，") : "没有新的记录") +
      (result.ignored ? `；忽略 ${result.ignored} 条（句子或对话已经不在内容库里）` : "");
  },
};
