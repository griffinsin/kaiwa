// 小窗版：第一行例句，第二行输入。对话数据和比对规则与网页版共用（match.js）
// 外壳（main.swift）启动时把上次的状态放进 window.SAVED，状态一变就通过 post 存回去
const $ = (id) => document.getElementById(id);
const input = $("in");
const post = (msg) => window.webkit?.messageHandlers.app.postMessage(msg);

const saved = window.SAVED || {};
let di = Math.max(0, ALL.findIndex((d) => d.id === saved.id)); // 第几段对话
let li = Math.min(saved.li || 0, ALL[di].lines.length - 1);    // 第几句
let p, state, locked = false;
let hintOn = false, hintWord = -1, zhOn = false;

function save() {
  const d = ALL[di];
  post({ type: "state", id: d.id, li, text: input.value,
    title: `${d.scene.name} · ${d.title}（${li + 1}/${d.lines.length}）` });
}

function load(text = "") {
  p = prepare(ALL[di].lines[li][1]);
  input.value = text;
  state = check(p, text);
  locked = false;
  hintOn = zhOn = false;
  render();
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
  const [who, , zh] = ALL[di].lines[li];
  const wi = state.matched < p.content.length ? p.wordOf[p.content[state.matched]] : -1;
  if (hintOn && wi !== hintWord) hintOn = false; // 这个词打完，提示自动收起
  $("who").textContent = (who === "me" ? "我" : who) + "：";
  $("ja").innerHTML = renderJa(p, state);
  input.classList.toggle("bad", state.bad >= 0);
  const w = hintOn ? p.words[wi] : null;
  $("hint").textContent = zhOn ? zh : w ? w.romaji : "";
  const cur = document.querySelector("#ja .word-cur");
  const line = $("line");
  line.scrollLeft = cur && state.matched ? cur.offsetLeft - line.offsetLeft - line.clientWidth / 3 : 0;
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
  if (e.key === "Escape") return done(() => post({ type: "hide" }));
  if (e.key === "Tab" && e.shiftKey) return done(() => { zhOn = !zhOn; hintOn = false; render(); });
  if (e.key === "Tab") return done(() => {
    if (state.matched >= p.content.length) return;
    hintWord = p.wordOf[p.content[state.matched]];
    hintOn = !hintOn; zhOn = false; render();
  });
  if (e.altKey && e.code === "ArrowDown") return done(() => move(1));
  if (e.altKey && e.code === "ArrowUp") return done(() => move(-1));
  if (e.altKey && e.code === "ArrowRight") return done(() => moveDialogue(1));
  if (e.altKey && e.code === "ArrowLeft") return done(() => moveDialogue(-1));
});

// ---------- 给外壳调用 ----------
window.kaiwa = {
  focus: () => input.focus(),
  open: (id) => { di = Math.max(0, ALL.findIndex((d) => d.id === id)); li = 0; load(); },
  flip: (on) => document.body.classList.toggle("flip", on), // 例句换到输入行下面
  fontSize: (px) => { document.documentElement.style.setProperty("--fs", `${px}px`); render(); },
};
window.addEventListener("resize", render);

post({ type: "menu", groups: GROUPS.map((g) => ({ name: g, scenes: ORDERED.filter((s) => s.group === g)
  .map((s) => ({ name: s.name, dialogues: s.dialogues.map((d) => ({ id: d.id, title: d.title })) })) })) });
load(saved.text || "");
input.focus();
