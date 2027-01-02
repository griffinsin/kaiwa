// 日语会话打字的公共部分：内容库的索引、句子结构、比对、日文渲染。不碰页面元素。
// 网页版（game.js）直接用；Mac 小窗程序 Kaiwa（独立仓库）用脚本同步一份过去。改规则只改这里。
// 依赖：romaji.js。用之前先 setContent(内容库)
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// ---------- 内容库（content.json，格式见 docs/NIHONGO.md 第 6 节） ----------
// CONTENT：内容库原样；ALL：所有对话，按文件里的先后，「下一段」也按这个顺序走；
// FIND：句子 id → { d: 所在对话, i: 第几句 }。收藏、复习都只存句子 id
let CONTENT = null, ALL = [], FIND = {};
function setContent(content) {
  CONTENT = content;
  ALL = content.groups.flatMap((g) => g.scenes.flatMap((s) => s.dialogues.map((d) => ({ ...d, scene: s }))));
  FIND = {};
  ALL.forEach((d) => d.lines.forEach((l, i) => (FIND[l.id] = { d, i })));
}
const IGNORE = /[\s　。、，,．.？！?!「」『』（）()・…～〜]/;

// ---------- 一句的结构：词（提示用） ----------
const toRomaji = (kana) => Romaji.Line(kana).units.map((u) => u.opts[0]).join("");

// 把 token 分成「词组」：数据里用空格分好（按输入法变换的单位），标点也断开
function buildWords(tokens) {
  const words = [];
  let w = [];
  const close = () => { if (w.length) words.push(w); w = []; };
  tokens.forEach((t, i) => (!t.ruby && !t.kanaIdx.length ? close() : w.push(i)));
  close();
  return words.map((idx) => {
    const toks = idx.map((i) => tokens[i]);
    const reading = toks.map((t) => t.reading).join("");
    return { toks: idx, text: toks.map((t) => t.base).join(""), reading, romaji: toRomaji(reading) };
  });
}

// 汉字数字 → 数值：千二百 → 1200，四十万 → 400000
const KNUM = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const KUNIT = { 十: 10, 百: 100, 千: 1000 };
const isKanjiNum = (c) => c in KNUM || c in KUNIT || c === "万";
function kanjiNum(str) {
  let total = 0, sec = 0, d = 0;
  for (const c of str) {
    if (c in KNUM) d = KNUM[c];
    else if (c in KUNIT) { sec += (d || 1) * KUNIT[c]; d = 0; }
    else if (c === "万") { total += (sec + d || 1) * 10000; sec = 0; d = 0; }
  }
  return total + sec + d;
}

// 一个注音块所有算对的写法。标了逐字读音（{予約|よ.やく}）的，每个字可以单独打汉字或假名；
// 其中连着的汉字数字还可以整段打阿拉伯数字（十五分 → 15分）。没标点的（今日、一緒）只认整块。
function tokenAlts(t) {
  if (!t.ruby) return [t.base];
  const segs = t.segs || ([...t.base].every(isKanjiNum) ? [{ base: t.base, reading: t.reading }] : null);
  if (!segs) return [t.base, t.reading];
  const slots = [];
  for (let i = 0; i < segs.length; ) {
    if (!isKanjiNum(segs[i].base)) { slots.push([segs[i].base, segs[i].reading]); i++; continue; }
    let j = i;
    while (j < segs.length && isKanjiNum(segs[j].base)) j++;
    const run = segs.slice(i, j);
    let opts = [""];
    for (const g of run) opts = opts.flatMap((o) => [o + g.base, o + g.reading]);
    opts.push(String(kanjiNum(run.map((g) => g.base).join(""))));
    slots.push(opts);
    i = j;
  }
  let alts = [""];
  for (const opts of slots) alts = alts.flatMap((a) => opts.map((o) => a + o));
  return [...new Set(alts)].sort((a, b) => b.length - a.length);
}

function prepare(ja) {
  const line = Romaji.Line(ja);
  line.tokens.forEach((t) => (t.alts = tokenAlts(t)));
  const content = line.tokens.map((t, i) => i).filter((i) => line.tokens[i].ruby || line.tokens[i].kanaIdx.length);
  const words = buildWords(line.tokens);
  const wordOf = {};
  words.forEach((w, wi) => w.toks.forEach((i) => (wordOf[i] = wi)));
  return { tokens: line.tokens, content, words, wordOf };
}

// 从头比对：返回 { matched: 已对上的 token 数（content 下标）, bad: 原始输入里第一个错字的位置或 -1, complete, used }
//   汉字词打汉字或假名都算对；原句写假名的地方，打内容库 variants 里的常见汉字写法也算对（used 记下用了哪些）
//   variants 每行：[原句里的假名, 输入法常给的写法, 提示里显示的假名词, 提示里显示的汉字词]，后两项省略时用前两项
function check(p, raw) {
  // 去掉空格标点，同时记住每个字在原始输入里的位置
  const chars = [], at = [];
  [...raw].forEach((ch, i) => { if (!IGNORE.test(ch)) { chars.push(ch); at.push(i); } });
  // 全角数字按半角比
  const s = chars.join("").replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  const rawPos = (n) => (n < at.length ? [...raw].slice(0, at[n]).join("").length : raw.length);
  let pos = 0;
  const used = [];
  const out = (o) => ({ ...o, used });
  // 从第 k 个 token 起连续的假名（原句没标汉字的部分）
  const kanaAhead = (k) => {
    let a = "";
    for (let j = k; j < p.content.length && !p.tokens[p.content[j]].ruby; j++) a += p.tokens[p.content[j]].base;
    return a;
  };
  for (let k = 0; k < p.content.length; k++) {
    const t = p.tokens[p.content[k]];
    const alts = t.alts;
    const rest = s.slice(pos);
    if (!rest) return out({ matched: k, bad: -1, complete: false });
    const full = alts.find((a) => rest.startsWith(a));
    if (full) { pos += full.length; continue; }
    if (alts.some((a) => a.startsWith(rest))) return out({ matched: k, bad: -1, complete: false }); // 正在打这个词
    if (!t.ruby) {
      const ahead = kanaAhead(k);
      const cands = CONTENT.variants.filter(([kana]) => ahead.startsWith(kana));
      const v = cands.filter(([, form]) => rest.startsWith(form)).sort((a, b) => b[1].length - a[1].length)[0];
      if (v) {
        used.push(v);
        pos += v[1].length;
        k += [...v[0]].length - 1; // 原句里每个假名是一个 token
        continue;
      }
      if (cands.some(([, form]) => form.startsWith(rest))) return out({ matched: k, bad: -1, complete: false });
    }
    return out({ matched: k, bad: rawPos(pos), complete: false });
  }
  if (pos < s.length) return out({ matched: p.content.length, bad: rawPos(pos), complete: false });
  return out({ matched: p.content.length, bad: -1, complete: true });
}

// ---------- 日文渲染（注音 + 比对进度） ----------
// state 为空：整句按普通文字显示；否则对上的 token 变色、当前词加下划线
function renderJa(p, state) {
  const doneSet = new Set(state ? p.content.slice(0, state.matched) : []);
  const curWord = state && state.matched < p.content.length ? p.wordOf[p.content[state.matched]] : -1;
  return p.tokens.map((t, i) => {
    const cls = [
      doneSet.has(i) ? "ok" : "",
      p.wordOf[i] === curWord ? "word-cur" : "",
      state && state.hintWord >= 0 && p.wordOf[i] === state.hintWord ? "show-rt" : "",
    ].join(" ").trim();
    if (/^\s$/.test(t.base)) return ""; // 词组分隔的空格不显示
    if (t.ruby) return `<ruby class="${cls}"><span class="base">${esc(t.base)}</span><rt>${esc(t.reading)}</rt></ruby>`;
    return `<span class="${cls}">${esc(t.base)}</span>`;
  }).join("");
}

// 用了同义写法时的说明（不算错，只是告诉你原句怎么写）
function variantNote(used) {
  const seen = new Set();
  return (used || []).map((v) => `「${v[3] || v[1]}」原句写作「${v[2] || v[0]}」`)
    .filter((t) => !seen.has(t) && seen.add(t)).join("、");
}
