// 界面有两种模式，共用一份练习状态：
//   mini   小窗：第一行例句，第二行输入
//   window 普通窗口：左边目录，右边整段对话，输入行在底部
// 对话数据和比对规则与网页版共用（match.js）；结算、徽标、「需要复习」的规则和数据格式照网页版的 game.js
// 外壳（main.swift）启动时注入 window.SAVED（上次练到哪）、window.DATA（练习记录）、window.MODE（模式），
// 这边一有变化就通过 post 存回去
const $ = (id) => document.getElementById(id);
const input = $("in");
const post = (msg) => window.webkit?.messageHandlers.app.postMessage(msg);
const speaker = (who) => (who === "me" ? "我" : who) + "：";
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

// ---------- 练习记录 ----------
// progress：对话编号 → { plays 练完几次, clean 有没有不用提示练完过 }
// review：句子编号 → 用提示的次数。用过提示的句子记进来，之后不用提示打对一次就移出
// favs：句子编号 → 收藏的时间。手动收藏的，只有自己取消才移出
// 句子编号是「对话编号:句子序号」，比如 r2:1
const saved = window.SAVED || {};
const data = { progress: {}, review: {}, favs: {}, ...(window.DATA || {}) };
const FIND = {};
ALL.forEach((d) => d.lines.forEach((l, i) => (FIND[`${d.id}:${i}`] = { d, i })));
// 收藏、需要复习这两组挑出来的句子。数据改过后对不上的编号不算
const PICKED = { fav: { title: "收藏的句子", heading: "★ 收藏的句子", from: "favs" }, review: { title: "需要复习", heading: "需要复习", from: "review" } };
const pickedKeys = (kind) => Object.keys(data[PICKED[kind].from]).filter((k) => FIND[k]);
const saveData = () => post({ type: "data", progress: data.progress, review: data.review, favs: data.favs });

function toggleFav(key) {
  if (key in data.favs) delete data.favs[key]; else data.favs[key] = Date.now();
  saveData();
  render();
  badges();
  postMenu();
}
const starHtml = (key) => `<button class="star${key in data.favs ? " on" : ""}" data-fav="${key}" title="${key in data.favs ? "取消收藏" : "收藏这句"}">${key in data.favs ? "★" : "☆"}</button>`;

// ---------- 一轮练习 ----------
// set：正在练的一组句子。kind 是 dialogue（一段对话），或者 fav（收藏的句子）、review（需要复习），后两种顺序打乱
// 一轮里每句都打完才结算；跳过的句子不算打完
let mode = "mini";
let set, preps, li, p, state;    // preps：每句的结构；li、p、state：当前句
let done, hinted, errors;        // 这一轮打完的句子、用过提示的句子、出错次数
let finished = false;            // 普通窗口里正显示结算
let locked = false;
let backId;                      // 进收藏、复习之前在练的那段对话
let hintOn = false, hintWord = -1, zhOn = false;
let flash = "";                  // 小窗里结算后短暂显示的一行

function dialogueSet(d) {
  return { kind: "dialogue", id: d.id, d, title: d.title, heading: `${d.scene.name} · ${d.title}`,
    lines: d.lines.map(([who, ja, zh], i) => ({ who, ja, zh, key: `${d.id}:${i}` })) };
}
// 收藏、复习的句子是从各段对话里挑出来的：带上出处和上一句，不脱离语境
function pickedSet(kind, keys) {
  return { kind, id: kind, keys, title: PICKED[kind].title, heading: PICKED[kind].heading,
    lines: keys.map((key) => {
      const { d, i } = FIND[key];
      const [who, ja, zh] = d.lines[i];
      return { who, ja, zh, key, where: `${d.scene.name} · ${d.title}`, prev: i ? d.lines[i - 1] : null };
    }) };
}

function begin(s, at = 0, rec = {}) {
  set = s;
  preps = s.lines.map((l) => prepare(l.ja));
  done = new Set(rec.done || []);
  hinted = new Set(rec.hinted || []);
  errors = rec.errors || 0;
  finished = false;
  if (s.kind === "dialogue") backId = s.id;
  goLine(Math.min(at, s.lines.length - 1), rec.text || "");
}
const startDialogue = (id) => begin(dialogueSet(ALL.find((d) => d.id === id) || ALL[0]));
function startPicked(kind) {
  const keys = shuffle(pickedKeys(kind));
  if (keys.length) begin(pickedSet(kind, keys)); else startDialogue(backId); // 空了就回到原来那段
}
const open = (id) => (PICKED[id] ? startPicked(id) : startDialogue(id));
const sibling = (step) => ALL[(ALL.indexOf(set.d) + step + ALL.length) % ALL.length];

function save() {
  post({ type: "state", kind: set.kind, id: set.id, keys: set.keys || null, backId, li, text: input.value,
    done: [...done], hinted: [...hinted], errors, finished,
    title: `${set.heading}（${li + 1}/${set.lines.length}）` });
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
  const n = set.lines.length, i = li + step;
  if (!set.d) return goLine((i + n) % n);
  if (i >= n) return begin(dialogueSet(sibling(1)));
  if (i < 0) return begin(dialogueSet(sibling(-1)), Infinity);
  goLine(i);
}
// 换段。收藏、复习里没有「段」，改成跳到当前句所在的那段对话
function moveDialogue(step) {
  if (!set.d) return startDialogue(FIND[set.lines[li].key].d.id);
  begin(dialogueSet(sibling(step)));
}

// 打完一句：往后找下一句没打完的，后面都打完了再从头找；整轮都打完才结算
function nextLine() {
  const n = set.lines.length;
  for (let k = 1; k <= n; k++) {
    const i = (li + k) % n;
    if (!done.has(i)) return goLine(i);
  }
  finish();
}

// ---------- 结算 ----------
function finish() {
  if (set.d) {
    const r = data.progress[set.id] || { plays: 0, clean: false };
    r.plays++;
    r.clean = r.clean || hinted.size === 0;
    data.progress[set.id] = r;
  }
  set.lines.forEach(({ key }, i) => {
    if (hinted.has(i)) data.review[key] = (data.review[key] || 0) + 1;
    else delete data.review[key];
  });
  saveData();
  badges();
  postMenu();
  // 小窗放不下结算，也不该停下来：显示一行，直接往下走
  if (mode === "mini") return carryOn();
  finished = true;
  input.value = "";
  input.readOnly = true;
  render();
  save();
  $("result").scrollIntoView({ block: "nearest" });
}
function carryOn() {
  flash = `完成 · 错 ${errors} · 提示 ${hinted.size}`;
  primary();
}
// 结算后的两个去向。对话：下一段 / 再练一次；收藏、复习：再练一次（空了就回到对话）/ 回到对话
function primary() { set.d ? startDialogue(sibling(1).id) : startPicked(set.kind); }
function again() { startDialogue(set.d ? set.id : backId); }

function resultHtml() {
  const clean = hinted.size === 0, rev = !set.d, left = rev && pickedKeys(set.kind).length;
  const list = [...hinted].sort((a, b) => a - b).map((i) =>
    `<li>${starHtml(set.lines[i].key)}${renderJa(preps[i], null)}<div class="zh">${esc(speaker(set.lines[i].who) + set.lines[i].zh)}</div></li>`).join("");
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
    (cur && l.prev ? `<div class="ctx">上一句　${esc(speaker(l.prev[0]))}${renderJa(prepare(l.prev[1]), null)}</div>` : "");
  // 注音默认不显示，按提示时只显示当前词的
  const ja = renderJa(preps[i], cur ? { ...state, hintWord: hintOn ? hintWord : -1 } : null);
  return `<div class="ln${cur ? " cur" : done.has(i) ? " done" : ""}" data-i="${i}">${starHtml(l.key)}${ctx}` +
    `<span class="who">${esc(speaker(l.who))}</span>${ja}<div class="zh">${esc(l.zh)}</div></div>`;
}

function render() {
  const { who, zh, key } = set.lines[li];
  $("star").outerHTML = starHtml(key).replace("<button", '<button id="star"'); // 小窗里当前句的 ☆
  const wi = state.matched < p.content.length ? p.wordOf[p.content[state.matched]] : -1;
  if (hintOn && wi !== hintWord) hintOn = false; // 这个词打完，提示自动收起
  input.classList.toggle("bad", state.bad >= 0);
  input.placeholder = finished ? "按回车继续" : "";
  const w = hintOn ? p.words[wi] : null;
  // 输入行右边：罗马字提示；小窗里还用来显示中文意思（普通窗口里中文在句子下面）和结算的那一行
  $("hint").textContent = finished ? "" : zhOn && mode === "mini" ? zh : w ? w.romaji : mode === "mini" ? flash : "";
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
      const n = pickedKeys(a.dataset.id).length;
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
  post({ type: "menu", fav: pickedKeys("fav").length, review: pickedKeys("review").length, groups: GROUPS.map((g) => ({ name: g, scenes: ORDERED.filter((s) => s.group === g)
    .map((s) => ({ name: s.name, dialogues: s.dialogues.map((d) => ({ id: d.id, title: d.title + badge(d.id) })) })) })) });
}

// ---------- 输入 ----------
function evaluate() {
  if (locked || finished) return;
  if (input.value) flash = ""; // 开始打下一句，结算那一行就收起
  const before = state;
  state = check(p, input.value);
  if (state.bad >= 0 && before.bad < 0) errors++; // 从对变成对不上，记一次
  if (state.complete) { locked = true; done.add(li); }
  render();
  save();
  if (state.complete) setTimeout(nextLine, 250);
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
  if (e.altKey && e.code === "KeyS") return run(() => { if (!finished) toggleFav(set.lines[li].key); });
  if (finished) { if (e.key === "Enter") run(primary); return; }
  if (e.key === "Tab" && e.shiftKey) return run(() => { zhOn = !zhOn; hintOn = false; render(); });
  if (e.key === "Tab") return run(() => {
    if (state.matched >= p.content.length) return;
    hintWord = p.wordOf[p.content[state.matched]];
    hintOn = !hintOn;
    if (hintOn) hinted.add(li); // 这句记作用过提示
    if (mode === "mini") zhOn = false; // 小窗里罗马字和中文共用一个位置
    render();
    save();
  });
  if (e.altKey && e.code === "ArrowDown") return run(() => move(1));
  if (e.altKey && e.code === "ArrowUp") return run(() => move(-1));
});

// ---------- 普通窗口里用鼠标：点目录换段，点句子换句，点结算的按钮 ----------
$("side").innerHTML = `<div class="grp">复习</div><a class="top" data-id="fav"><span>★ 收藏的句子</span><span class="badge"></span></a>` +
  `<a class="top" data-id="review"><span>需要复习</span><span class="badge"></span></a>` +
  GROUPS.map((g) => `<div class="grp">${esc(g)}</div>` +
    ORDERED.filter((s) => s.group === g).map((s) => `<details><summary>${s.icon} ${esc(s.name)}</summary>` +
      s.dialogues.map((d) => `<a data-id="${d.id}"><span>${esc(d.title)}</span><span class="badge"></span></a>`).join("") + `</details>`).join("")).join("");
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
  mode: setMode,
  flip: (on) => document.body.classList.toggle("flip", on), // 小窗：例句换到输入行下面
  fontSize: (px) => { document.documentElement.style.setProperty("--fs", `${px}px`); render(); }, // 小窗的字号
};
window.addEventListener("resize", render);

// ---------- 启动：接着上次的那一轮 ----------
(function restore() {
  backId = saved.backId;
  let s = null, rec = saved;
  const picked = !!PICKED[saved.kind];
  if (picked) {
    const keys = (saved.keys || []).filter((k) => FIND[k]);
    if (keys.length) s = pickedSet(saved.kind, keys);
    if (keys.length !== (saved.keys || []).length) rec = {}; // 句子对不上了，这一轮的记录作废
  }
  if (!s) {
    if (picked) rec = {};
    s = dialogueSet(ALL.find((d) => d.id === (picked ? backId : saved.id)) || ALL[0]);
  }
  begin(s, rec.li || 0, rec);
  if (rec.finished) primary();                                 // 上次停在结算：已经记过了，直接往下走
  else if (state.complete) { done.add(li); nextLine(); }        // 上次刚打完这句还没换句
})();
badges();
postMenu();
setMode(window.MODE);
input.focus();
