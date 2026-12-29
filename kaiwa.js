// 界面有两种模式，共用一份练习状态：
//   mini   小窗：第一行例句，第二行输入
//   window 普通窗口：左边目录，右边整段对话，输入行在底部
// 对话数据和比对规则与网页版共用（match.js）
// 外壳（main.swift）启动时把上次的状态放进 window.SAVED、模式放进 window.MODE，状态一变就通过 post 存回去
const $ = (id) => document.getElementById(id);
const input = $("in");
const post = (msg) => window.webkit?.messageHandlers.app.postMessage(msg);
const speaker = (who) => (who === "me" ? "我" : who) + "：";

const saved = window.SAVED || {};
let mode = "mini";
let di = Math.max(0, ALL.findIndex((d) => d.id === saved.id)); // 第几段对话
let li = Math.min(saved.li || 0, ALL[di].lines.length - 1);    // 第几句
let preps, p, state, locked = false; // preps：这一段每句的结构；p：当前句
let hintOn = false, hintWord = -1, zhOn = false;

function save() {
  const d = ALL[di];
  post({ type: "state", id: d.id, li, text: input.value,
    title: `${d.scene.name} · ${d.title}（${li + 1}/${d.lines.length}）` });
}

function load(text = "") {
  preps = ALL[di].lines.map((l) => prepare(l[1]));
  p = preps[li];
  input.value = text;
  state = check(p, text);
  locked = false;
  hintOn = false;
  if (mode === "mini") zhOn = false; // 普通窗口里「全部显示中文」是一直开着的开关，换句不关
  render();
  reveal();
  save();
}

function move(step) { // 换句，走到头就进相邻的一段
  li += step;
  if (li >= ALL[di].lines.length) { di = (di + 1) % ALL.length; li = 0; }
  if (li < 0) { di = (di - 1 + ALL.length) % ALL.length; li = ALL[di].lines.length - 1; }
  load();
}
function moveDialogue(step) { di = (di + step + ALL.length) % ALL.length; li = 0; load(); }

function render() {
  const d = ALL[di];
  const [who, , zh] = d.lines[li];
  const wi = state.matched < p.content.length ? p.wordOf[p.content[state.matched]] : -1;
  if (hintOn && wi !== hintWord) hintOn = false; // 这个词打完，提示自动收起
  input.classList.toggle("bad", state.bad >= 0);
  const w = hintOn ? p.words[wi] : null;
  // 中文意思：小窗里显示在输入行右边；普通窗口里当前句一直显示，zhOn 时整段都显示
  $("hint").textContent = zhOn && mode === "mini" ? zh : w ? w.romaji : "";
  document.body.classList.toggle("zh-all", zhOn);

  // 小窗的例句行
  $("who").textContent = speaker(who);
  $("ja").innerHTML = renderJa(p, state);
  const cur = document.querySelector("#ja .word-cur");
  const line = $("line");
  line.scrollLeft = cur && state.matched ? cur.offsetLeft - line.offsetLeft - line.clientWidth / 3 : 0;

  // 普通窗口的整段对话
  $("head").textContent = `${d.scene.name} · ${d.title}`;
  $("list").innerHTML = d.lines.map(([w2, , z], i) =>
    `<div class="ln${i === li ? " cur" : i < li ? " done" : ""}" data-i="${i}"><span class="who">${esc(speaker(w2))}</span>` +
    `${renderJa(preps[i], i === li ? state : null)}<div class="zh">${esc(z)}</div></div>`).join("");
}

// 目录里标出当前这段，并把当前句和目录项滚到看得见的地方
function reveal() {
  document.querySelector("#side a.on")?.classList.remove("on");
  const a = document.querySelector(`#side a[data-id="${ALL[di].id}"]`);
  a.classList.add("on");
  a.parentElement.open = true;
  a.scrollIntoView({ block: "nearest" });
  document.querySelector("#list .cur")?.scrollIntoView({ block: "nearest" });
}

function evaluate() {
  if (locked) return;
  state = check(p, input.value);
  render();
  save();
  if (state.complete) { locked = true; setTimeout(() => move(1), 250); }
}
// 输入法变换中不比对，确定后再比对
input.addEventListener("input", (e) => { if (!e.isComposing) evaluate(); });
input.addEventListener("compositionend", () => setTimeout(evaluate, 0));

document.addEventListener("keydown", (e) => {
  if (e.isComposing || e.keyCode === 229) return; // 变换中的按键归输入法
  const done = (fn) => { e.preventDefault(); fn(); };
  if (e.metaKey && e.key === "Enter") return done(() => post({ type: "toggle" }));
  if (e.key === "Escape" && mode === "mini") return done(() => post({ type: "hide" }));
  if (e.key === "Tab" && e.shiftKey) return done(() => { zhOn = !zhOn; hintOn = false; render(); });
  if (e.key === "Tab") return done(() => {
    if (state.matched >= p.content.length) return;
    hintWord = p.wordOf[p.content[state.matched]];
    hintOn = !hintOn;
    if (mode === "mini") zhOn = false; // 小窗里罗马字和中文共用一个位置
    render();
  });
  if (e.altKey && e.code === "ArrowDown") return done(() => move(1));
  if (e.altKey && e.code === "ArrowUp") return done(() => move(-1));
  if (e.altKey && e.code === "ArrowRight") return done(() => moveDialogue(1));
  if (e.altKey && e.code === "ArrowLeft") return done(() => moveDialogue(-1));
});

// ---------- 普通窗口里用鼠标：点目录换段，点句子换句 ----------
function open(id) { di = Math.max(0, ALL.findIndex((d) => d.id === id)); li = 0; load(); }
$("side").innerHTML = GROUPS.map((g) => `<div class="grp">${esc(g)}</div>` +
  ORDERED.filter((s) => s.group === g).map((s) => `<details><summary>${s.icon} ${esc(s.name)}</summary>` +
    s.dialogues.map((d) => `<a data-id="${d.id}">${esc(d.title)}</a>`).join("") + `</details>`).join("")).join("");
$("side").addEventListener("click", (e) => { const a = e.target.closest("a"); if (a) open(a.dataset.id); });
$("list").addEventListener("click", (e) => {
  const el = e.target.closest(".ln");
  if (el && +el.dataset.i !== li) { li = +el.dataset.i; load(); }
});
document.addEventListener("click", () => input.focus()); // 点哪里都回到输入行

function setMode(m) {
  mode = m === "window" ? "window" : "mini";
  document.body.classList.toggle("window", mode === "window");
  document.body.classList.toggle("mini", mode === "mini");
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

post({ type: "menu", groups: GROUPS.map((g) => ({ name: g, scenes: ORDERED.filter((s) => s.group === g)
  .map((s) => ({ name: s.name, dialogues: s.dialogues.map((d) => ({ id: d.id, title: d.title })) })) })) });
load(saved.text || "");
setMode(window.MODE);
input.focus();
