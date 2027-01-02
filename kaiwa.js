// 界面有两种模式，共用一份练习状态：
//   mini   小窗：第一行例句，第二行输入
//   window 普通窗口：左边目录，右边整段对话，输入行在底部
// 训练内容（content.json）和比对规则（match.js）与网页版共用；结算、徽标、收藏、「需要复习」的规则照网页版的 game.js
// 外壳（main.swift）启动时注入 window.CONTENT（内容库）、window.DATA（学习记录）、window.SAVED（练习现场）、
// window.MODE（模式），这边一有变化就通过 post 存回去
const $ = (id) => document.getElementById(id);
const input = $("in");
const post = (msg) => window.webkit?.messageHandlers.app.postMessage(msg);
const speaker = (who) => (who === "me" ? "我" : who) + "：";
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

setContent(window.CONTENT);

// ---------- 学习记录 ----------
// favs：句子 id → 收藏的时间。手动收藏的，只有自己取消才移出
// review：句子 id → 用提示的次数。用过提示的句子记进来，之后不用提示打对一次就移出
// progress：对话 id → { plays 练完几次, clean 有没有不用提示练完过 }
// 句子 id 是内容库里每句的 UUID。格式和网页版的一样，导入导出的就是这三样
const { favs = {}, review = {}, progress = {} } = window.DATA || {};
const data = { favs, review, progress };
const saveData = () => post({ type: "data", data });
// 收藏、需要复习这两组挑出来的句子。内容库里已经删掉的句子不算
const PICKED = { fav: { title: "收藏的句子", heading: "★ 收藏的句子", from: "favs" }, review: { title: "需要复习", heading: "需要复习", from: "review" } };
const pickedIds = (kind) => Object.keys(data[PICKED[kind].from]).filter((id) => FIND[id]);

function toggleFav(id) {
  if (id in data.favs) delete data.favs[id]; else data.favs[id] = Date.now();
  saveData();
  render();
  badges();
  postMenu();
}
const starHtml = (id) => `<button class="star${id in data.favs ? " on" : ""}" data-fav="${id}" title="${id in data.favs ? "取消收藏" : "收藏这句"}">${id in data.favs ? "★" : "☆"}</button>`;

// ---------- 一轮练习 ----------
// set：正在练的一组句子。一段对话（set.d 是那段对话），或者收藏的句子、需要复习（顺序打乱）
// 一轮里每句都打完才结算；跳过的句子不算打完
let mode = "mini";
let set, preps, li, p, state;    // preps：每句的结构；li、p、state：当前句
let done, hinted, errors;        // 这一轮打完的句子 id、用过提示的句子 id、出错次数
let finished = false;            // 普通窗口里正显示结算
let locked = false;
let back;                        // 进收藏、复习之前在练的那段对话的 id
let hintOn = false, hintWord = -1, zhOn = false;
let flash = "";                  // 输入行右边短暂显示的一行（小窗的结算、外壳的通知），开始打字就收起

function dialogueSet(d) {
  return { id: d.id, d, title: d.title, heading: `${d.scene.name} · ${d.title}`, lines: d.lines };
}
// 收藏、复习的句子是从各段对话里挑出来的：带上出处和上一句，不脱离语境
function pickedSet(kind, ids) {
  return { id: kind, title: PICKED[kind].title, heading: PICKED[kind].heading,
    lines: ids.map((id) => {
      const { d, i } = FIND[id];
      return { ...d.lines[i], where: `${d.scene.name} · ${d.title}`, prev: i ? d.lines[i - 1] : null };
    }) };
}

// 练习现场：只存本机，重开后接着打。句子一律用 id 指，和位置无关
function snapshot() {
  return { set: set.id, current: set.lines[li].id, text: input.value, done: [...done], hinted: [...hinted], errors,
    ...(set.d ? {} : { order: set.lines.map((l) => l.id), back }) };
}
function save() {
  post({ type: "state", state: snapshot(), title: `${set.heading}（${li + 1}/${set.lines.length}）` });
}

// 开始一轮。rec 是要接着的练习现场，没有就是从头
function begin(s, rec = {}) {
  set = s;
  preps = s.lines.map((l) => prepare(l.ja));
  const has = (id) => s.lines.some((l) => l.id === id);
  done = new Set((rec.done || []).filter(has));
  hinted = new Set((rec.hinted || []).filter(has));
  errors = rec.errors || 0;
  finished = false;
  if (s.d) back = s.id;
  const i = s.lines.findIndex((l) => l.id === rec.current);
  goLine(Math.max(i, 0), i < 0 ? "" : rec.text || "");
}
const startDialogue = (id) => begin(dialogueSet(ALL.find((d) => d.id === id) || ALL[0]));
function startPicked(kind) {
  const ids = shuffle(pickedIds(kind));
  if (ids.length) begin(pickedSet(kind, ids)); else startDialogue(back); // 空了就回到原来那段
}
function open(id) { applyContent(); PICKED[id] ? startPicked(id) : startDialogue(id); }
const sibling = (step) => ALL[(ALL.indexOf(set.d) + step + ALL.length) % ALL.length];

// 按一份练习现场把这一轮重新摆好。里面指到的对话或句子如果已经不在内容库里，就退一步：
// 收藏、复习里去掉不在的句子；那段对话不在了就从第一段开始
function restore(rec) {
  back = rec.back;
  if (PICKED[rec.set]) {
    const ids = (rec.order || []).filter((id) => FIND[id]);
    if (ids.length) begin(pickedSet(rec.set, ids), rec); else startDialogue(back);
  } else {
    const d = ALL.find((x) => x.id === rec.set);
    begin(dialogueSet(d || ALL[0]), d ? rec : {});
  }
}
const firstTodo = () => set.lines.findIndex((l) => !done.has(l.id));

// ---------- 换上新的训练内容 ----------
// 外壳在后台拿到更新的内容库后交过来。不打断正在打的这一句：
// 输入行空着就马上换；否则先放着，等这句打完或者换句换段的时候再换。
// 练习现场都是用 id 记的，换完能原样接上
let pending = null;
function receiveContent(content) {
  pending = content;
  if (!input.value && !finished && !locked) {
    applyContent();
    const todo = firstTodo();
    if (todo >= 0 && done.has(set.lines[li].id)) goLine(todo); // 原来那句被删了，落在了打完的句子上
  }
}
function applyContent() {
  if (!pending) return;
  const rec = snapshot();
  setContent(pending);
  pending = null;
  buildSide();
  restore(rec);
  postMenu();
}

function goLine(i, text = "") {
  li = i;
  p = preps[li];
  input.value = text;
  input.readOnly = false;
  state = check(p, text);
  locked = false;
  hintOn = false;
  if (mode === "mini") zhOn = false; // 普通窗口里「全部显示中文」是一直开着的开关，换句不关
  render();
  reveal();
  save();
}

// 手动换句：对话里走到头就进相邻的一段（这一轮没打完，不结算）；收藏、复习里首尾相接
function move(step) {
  if (finished) return;
  applyContent();
  const n = set.lines.length, i = li + step;
  if (!set.d) return goLine((i + n) % n);
  if (i >= n) return begin(dialogueSet(sibling(1)));
  if (i < 0) { const d = sibling(-1); return begin(dialogueSet(d), { current: d.lines[d.lines.length - 1].id }); }
  goLine(i);
}
// 换段。收藏、复习里没有「段」，改成跳到当前句所在的那段对话
function moveDialogue(step) {
  applyContent();
  if (!set.d) return startDialogue(FIND[set.lines[li].id].d.id);
  begin(dialogueSet(sibling(step)));
}

// 打完一句：往后找下一句没打完的，后面都打完了再从头找；整轮都打完就显示结算
function nextLine() {
  const n = set.lines.length;
  for (let k = 1; k <= n; k++) {
    const i = (li + k) % n;
    if (!done.has(set.lines[i].id)) return goLine(i);
  }
  // 小窗放不下结算，也不该停下来：显示一行，直接往下走
  if (mode === "mini") return carryOn();
  finished = true;
  input.value = "";
  input.readOnly = true;
  render();
  $("result").scrollIntoView({ block: "nearest" });
}

// ---------- 结算 ----------
// 最后一句打完的那一刻就记下来（不等结算显示出来）。
// 这样存下来的练习现场里「每句都打完了」一定表示「已经记过」，重开时不会重复记
function record() {
  if (set.d) {
    const r = data.progress[set.id] || { plays: 0, clean: false };
    r.plays++;
    r.clean = r.clean || hinted.size === 0;
    data.progress[set.id] = r;
  }
  set.lines.forEach(({ id }) => {
    if (hinted.has(id)) data.review[id] = (data.review[id] || 0) + 1;
    else delete data.review[id];
  });
  saveData();
  badges();
  postMenu();
}
function carryOn() {
  flash = `完成 · 错 ${errors} · 提示 ${hinted.size}`;
  primary();
}
// 结算后的两个去向。对话：下一段 / 再练一次；收藏、复习：再练一次（空了就回到对话）/ 回到对话
function primary() { applyContent(); set.d ? startDialogue(sibling(1).id) : startPicked(set.id); }
function again() { applyContent(); startDialogue(set.d ? set.id : back); }

function resultHtml() {
  const clean = hinted.size === 0, rev = !set.d, left = rev && pickedIds(set.id).length;
  const list = set.lines.map((l, i) => !hinted.has(l.id) ? "" :
    `<li>${starHtml(l.id)}${renderJa(preps[i], null)}<div class="zh">${esc(speaker(l.who) + l.zh)}</div></li>`).join("");
  return `<div id="result"><h2>${esc(set.title)}：${clean ? "全程没用提示 ✓" : "完成"}</h2>` +
    `<div class="stats"><div><b>${errors}</b>出错次数</div><div><b>${hinted.size}</b>用过提示的句子</div></div>` +
    (clean ? "" : `<h3>这几句再记一下，已放进「需要复习」</h3><ul>${list}</ul>`) +
    `<div class="btns"><button data-act="primary">${rev ? (left ? "再练一次" : "回到对话") : "下一段"} ↩</button>` +
    (rev && !left ? "" : `<button data-act="again">${rev ? "回到对话" : "再练一次"}</button>`) + `</div></div>`;
}

// ---------- 显示 ----------
function lineHtml(l, i) {
  const cur = i === li && !finished;
  const ctx = !l.where ? "" : `<div class="ctx">${esc(l.where)}</div>` +
    (cur && l.prev ? `<div class="ctx">上一句　${esc(speaker(l.prev.who))}${renderJa(prepare(l.prev.ja), null)}</div>` : "");
  // 注音默认不显示，按提示时只显示当前词的
  const ja = renderJa(preps[i], cur ? { ...state, hintWord: hintOn ? hintWord : -1 } : null);
  return `<div class="ln${cur ? " cur" : done.has(l.id) ? " done" : ""}" data-i="${i}">${starHtml(l.id)}${ctx}` +
    `<span class="who">${esc(speaker(l.who))}</span>${ja}<div class="zh">${esc(l.zh)}</div></div>`;
}

function render() {
  const { who, zh, id } = set.lines[li];
  $("star").outerHTML = starHtml(id).replace("<button", '<button id="star"'); // 小窗里当前句的 ☆
  const wi = state.matched < p.content.length ? p.wordOf[p.content[state.matched]] : -1;
  if (hintOn && wi !== hintWord) hintOn = false; // 这个词打完，提示自动收起
  input.classList.toggle("bad", state.bad >= 0);
  input.placeholder = finished ? "按回车继续" : "";
  const w = hintOn ? p.words[wi] : null;
  // 输入行右边：罗马字提示；小窗里还用来显示中文意思（普通窗口里中文在句子下面）；都没有时显示 flash
  $("hint").textContent = finished ? "" : zhOn && mode === "mini" ? zh : w ? w.romaji : flash;
  $("hint").title = $("hint").textContent;
  document.body.classList.toggle("zh-all", zhOn);

  // 小窗的例句行
  $("who").textContent = speaker(who);
  $("ja").innerHTML = renderJa(p, state);
  const cur = document.querySelector("#ja .word-cur");
  const line = $("line");
  line.scrollLeft = cur && state.matched ? cur.offsetLeft - line.offsetLeft - line.clientWidth / 3 : 0;

  // 普通窗口的整段对话
  $("head").textContent = `${set.heading} · 打完 ${done.size} / ${set.lines.length}`;
  $("list").innerHTML = set.lines.map(lineHtml).join("") + (finished ? resultHtml() : "");
}

// 目录里标出正在练的这一项，并把当前句和目录项滚到看得见的地方
function reveal() {
  document.querySelector("#side a.on")?.classList.remove("on");
  const a = document.querySelector(`#side a[data-id="${set.id}"]`);
  a.classList.add("on");
  const scene = a.closest("details");
  if (scene) scene.open = true;
  a.scrollIntoView({ block: "nearest" });
  document.querySelector("#list .cur")?.scrollIntoView({ block: "nearest" });
}

// 目录上的徽标：每段练完几次、有没有不用提示练完过；收藏、需要复习各有几句
function badges() {
  document.querySelectorAll("#side a").forEach((a) => {
    const b = a.lastChild;
    if (PICKED[a.dataset.id]) {
      const n = pickedIds(a.dataset.id).length;
      b.textContent = n ? `${n} 句` : "";
      a.classList.toggle("empty", !n);
      a.title = n ? "" : a.dataset.id === "fav" ? "点句子旁边的 ☆ 收藏" : "用过提示的句子会出现在这里";
      return;
    }
    const r = data.progress[a.dataset.id];
    b.textContent = !r ? "" : r.clean ? `✓ ${r.plays} 次` : `${r.plays} 次`;
  });
}
// 小窗的右键菜单是外壳画的，把同样的内容发过去
function postMenu() {
  const badge = (id) => { const r = data.progress[id]; return !r ? "" : r.clean ? `　✓ ${r.plays} 次` : `　${r.plays} 次`; };
  post({ type: "menu", fav: pickedIds("fav").length, review: pickedIds("review").length, groups: CONTENT.groups.map((g) => ({ name: g.name,
    scenes: g.scenes.map((s) => ({ name: s.name, dialogues: s.dialogues.map((d) => ({ id: d.id, title: d.title + badge(d.id) })) })) })) });
}

// ---------- 输入 ----------
function evaluate() {
  if (locked || finished) return;
  if (input.value) flash = ""; // 开始打下一句，结算那一行就收起
  const before = state;
  state = check(p, input.value);
  if (state.bad >= 0 && before.bad < 0) errors++; // 从对变成对不上，记一次
  if (state.complete) {
    locked = true;
    done.add(set.lines[li].id);
    if (done.size === set.lines.length) record();
  }
  render();
  save();
  if (state.complete) setTimeout(afterLine, 250);
}
// 一句打完之后：这一轮还没打完、又有新内容等着，就趁现在换上，再去下一句没打完的；否则照常往下
function afterLine() {
  if (!pending || done.size === set.lines.length) return nextLine();
  applyContent();
  const todo = firstTodo();
  if (todo >= 0) goLine(todo); else nextLine();
}
// 输入法变换中不比对，确定后再比对
input.addEventListener("input", (e) => { if (!e.isComposing) evaluate(); });
input.addEventListener("compositionend", () => setTimeout(evaluate, 0));

document.addEventListener("keydown", (e) => {
  if (e.isComposing || e.keyCode === 229) return; // 变换中的按键归输入法
  const run = (fn) => { e.preventDefault(); fn(); };
  if (e.metaKey && e.key === "Enter") return run(() => post({ type: "toggle" }));
  if (e.key === "Escape" && mode === "mini") return run(() => post({ type: "hide" }));
  if (e.altKey && e.code === "ArrowRight") return run(() => moveDialogue(1));
  if (e.altKey && e.code === "ArrowLeft") return run(() => moveDialogue(-1));
  // Option+S 收藏当前句；按 code 判断，不受输入法和 Option 出特殊字符影响
  if (e.altKey && e.code === "KeyS") return run(() => { if (!finished) toggleFav(set.lines[li].id); });
  if (finished) { if (e.key === "Enter") run(primary); return; }
  if (e.key === "Tab" && e.shiftKey) return run(() => { zhOn = !zhOn; hintOn = false; render(); });
  if (e.key === "Tab") return run(() => {
    if (state.matched >= p.content.length) return;
    hintWord = p.wordOf[p.content[state.matched]];
    hintOn = !hintOn;
    if (hintOn) hinted.add(set.lines[li].id); // 这句记作用过提示
    if (mode === "mini") zhOn = false; // 小窗里罗马字和中文共用一个位置
    render();
    save();
  });
  if (e.altKey && e.code === "ArrowDown") return run(() => move(1));
  if (e.altKey && e.code === "ArrowUp") return run(() => move(-1));
});

// ---------- 普通窗口里用鼠标：点目录换段，点句子换句，点结算的按钮 ----------
// 目录照内容库里的先后画
function buildSide() {
  $("side").innerHTML = `<div class="grp">复习</div><a class="top" data-id="fav"><span>★ 收藏的句子</span><span class="badge"></span></a>` +
    `<a class="top" data-id="review"><span>需要复习</span><span class="badge"></span></a>` +
    CONTENT.groups.map((g) => `<div class="grp">${esc(g.name)}</div>` +
      g.scenes.map((s) => `<details><summary>${esc(s.icon)} ${esc(s.name)}</summary>` +
        s.dialogues.map((d) => `<a data-id="${esc(d.id)}"><span>${esc(d.title)}</span><span class="badge"></span></a>`).join("") + `</details>`).join("")).join("");
  badges();
}
$("side").addEventListener("click", (e) => {
  const a = e.target.closest("a");
  if (a && !a.classList.contains("empty")) open(a.dataset.id);
});
// ☆：普通窗口里每句旁边都有，小窗里在输入行右边。按下时不抢输入行的焦点
document.addEventListener("mousedown", (e) => { if (e.target.closest("[data-fav]")) e.preventDefault(); });
$("row").addEventListener("click", (e) => { const f = e.target.closest("[data-fav]"); if (f) toggleFav(f.dataset.fav); });
$("list").addEventListener("click", (e) => {
  const f = e.target.closest("[data-fav]");
  if (f) return toggleFav(f.dataset.fav);
  const b = e.target.closest("[data-act]");
  if (b) return b.dataset.act === "primary" ? primary() : again();
  const el = e.target.closest(".ln");
  if (el && !finished && +el.dataset.i !== li) goLine(+el.dataset.i);
});
document.addEventListener("click", () => input.focus()); // 点哪里都回到输入行

function setMode(m) {
  mode = m === "window" ? "window" : "mini";
  document.body.classList.toggle("window", mode === "window");
  document.body.classList.toggle("mini", mode === "mini");
  if (finished && mode === "mini") return carryOn(); // 结算只在普通窗口里停着
  render();
  reveal();
}

// ---------- 学习记录的导出和导入 ----------
// 规则在 records.js，和网页版共用。选文件、读写文件由外壳做，这边只出内容、收内容
function recordsForExport() {
  const file = exportRecords(data);
  const n = (o) => Object.keys(o).length;
  return { name: recordsFileName(), text: JSON.stringify(file, null, 1),
    summary: `收藏 ${n(file.favs)} 句，需要复习 ${n(file.review)} 句，练过的对话 ${n(file.progress)} 段` };
}
// 返回 "newer" 表示文件是按更新的内容导出的：外壳会先去同步内容，再带着 last 调一次
function importRecords(text, last) {
  const say = (msg) => { flash = msg; render(); };
  let file;
  try { file = JSON.parse(text); } catch { return say("这不是学习记录的导出文件"); }
  const problem = recordsFileProblem(file);
  if (problem) return say(problem);
  applyContent(); // 刚同步到的新内容如果还等着，先换上再比版本
  if (recordsNeedNewerContent(file)) {
    if (!last) return "newer";
    return say(`这个文件是按更新的训练内容（版本 ${file.contentVersion}）导出的，现在同步不到那一版，稍后再导入`);
  }
  const result = mergeRecords(data, file);
  saveData();
  badges();
  postMenu();
  // 正在练收藏或复习时，这一轮的句子是进来那一刻定下的：把新导入的接在后面，已经打的不动
  if (!set.d && !finished) {
    const rec = snapshot();
    const added = pickedIds(set.id).filter((id) => !rec.order.includes(id));
    if (added.length) restore({ ...rec, order: [...rec.order, ...shuffle(added)] });
  }
  say(recordsSummary(result));
}

// ---------- 给外壳调用 ----------
// 切换模式时网页要离开原来的窗口，WebKit 会丢掉输入行的光标，回来后变成全选。
// 所以离开前由外壳调 keepCaret 记下光标，回来后 focus 时放回去
let caret = null;
window.kaiwa = {
  focus: () => {
    input.focus();
    if (caret) input.setSelectionRange(caret[0], caret[1]);
    caret = null;
  },
  keepCaret: () => { caret = [input.selectionStart, input.selectionEnd]; },
  open,
  content: receiveContent,                          // 外壳拿到了更新的内容库
  note: (text) => { flash = text; render(); },      // 外壳有一句话要告诉用户
  recordsForExport,
  importRecords,
  mode: setMode,
  flip: (on) => document.body.classList.toggle("flip", on), // 小窗：例句换到输入行下面
  fontSize: (px) => { document.documentElement.style.setProperty("--fs", `${px}px`); render(); }, // 小窗的字号
};
window.addEventListener("resize", render);

// ---------- 启动：接着上次的练习现场 ----------
buildSide();
restore(window.SAVED || {});
if (firstTodo() < 0) primary();                           // 上一轮已经打完并记过了：直接往下走
else if (done.has(set.lines[li].id)) goLine(firstTodo()); // 停在打完的句子上：去下一句没打完的
postMenu();
setMode(window.MODE);
input.focus();
