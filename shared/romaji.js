// 罗马字判定：把一行带注音的日文拆成「假名单位」，每个单位接受多种罗马字拼法。
// 拼法规则参照常见日语输入法：shi/si、tsu/tu、ji/zi、cha/tya、ん 需要时打 nn、っ 靠重复辅音等。
(function (root) {
  // ---------- 单个假名 ----------
  const BASE = {
    あ: ["a"], い: ["i", "yi"], う: ["u", "wu", "whu"], え: ["e"], お: ["o"],
    か: ["ka", "ca"], き: ["ki"], く: ["ku", "cu", "qu"], け: ["ke"], こ: ["ko", "co"],
    さ: ["sa"], し: ["shi", "si", "ci"], す: ["su"], せ: ["se", "ce"], そ: ["so"],
    た: ["ta"], ち: ["chi", "ti"], つ: ["tsu", "tu"], て: ["te"], と: ["to"],
    な: ["na"], に: ["ni"], ぬ: ["nu"], ね: ["ne"], の: ["no"],
    は: ["ha"], ひ: ["hi"], ふ: ["fu", "hu"], へ: ["he"], ほ: ["ho"],
    ま: ["ma"], み: ["mi"], む: ["mu"], め: ["me"], も: ["mo"],
    や: ["ya"], ゆ: ["yu"], よ: ["yo"],
    ら: ["ra"], り: ["ri"], る: ["ru"], れ: ["re"], ろ: ["ro"],
    わ: ["wa"], ゐ: ["wyi"], ゑ: ["wye"], を: ["wo"], ん: ["nn", "xn", "n'"],
    が: ["ga"], ぎ: ["gi"], ぐ: ["gu"], げ: ["ge"], ご: ["go"],
    ざ: ["za"], じ: ["ji", "zi"], ず: ["zu"], ぜ: ["ze"], ぞ: ["zo"],
    だ: ["da"], ぢ: ["di"], づ: ["du"], で: ["de"], ど: ["do"],
    ば: ["ba"], び: ["bi"], ぶ: ["bu"], べ: ["be"], ぼ: ["bo"],
    ぱ: ["pa"], ぴ: ["pi"], ぷ: ["pu"], ぺ: ["pe"], ぽ: ["po"],
    ゔ: ["vu"],
    ぁ: ["xa", "la"], ぃ: ["xi", "li"], ぅ: ["xu", "lu"], ぇ: ["xe", "le"], ぉ: ["xo", "lo"],
    ゃ: ["xya", "lya"], ゅ: ["xyu", "lyu"], ょ: ["xyo", "lyo"], ゎ: ["xwa", "lwa"],
    っ: ["xtu", "ltu", "xtsu", "ltsu"],
    ー: ["-"],
  };

  // ---------- 两个假名合成一个音（拗音等） ----------
  const COMBO = {
    きゃ: ["kya"], きゅ: ["kyu"], きょ: ["kyo"], きぇ: ["kye"],
    しゃ: ["sha", "sya"], しゅ: ["shu", "syu"], しょ: ["sho", "syo"], しぇ: ["she", "sye"],
    ちゃ: ["cha", "tya", "cya"], ちゅ: ["chu", "tyu", "cyu"], ちょ: ["cho", "tyo", "cyo"], ちぇ: ["che", "tye", "cye"],
    にゃ: ["nya"], にゅ: ["nyu"], にょ: ["nyo"],
    ひゃ: ["hya"], ひゅ: ["hyu"], ひょ: ["hyo"],
    みゃ: ["mya"], みゅ: ["myu"], みょ: ["myo"],
    りゃ: ["rya"], りゅ: ["ryu"], りょ: ["ryo"],
    ぎゃ: ["gya"], ぎゅ: ["gyu"], ぎょ: ["gyo"],
    じゃ: ["ja", "zya", "jya"], じゅ: ["ju", "zyu", "jyu"], じょ: ["jo", "zyo", "jyo"], じぇ: ["je", "zye", "jye"],
    ぢゃ: ["dya"], ぢゅ: ["dyu"], ぢょ: ["dyo"],
    びゃ: ["bya"], びゅ: ["byu"], びょ: ["byo"],
    ぴゃ: ["pya"], ぴゅ: ["pyu"], ぴょ: ["pyo"],
    ふぁ: ["fa"], ふぃ: ["fi"], ふぇ: ["fe"], ふぉ: ["fo"],
    てぃ: ["thi"], でぃ: ["dhi"], でゅ: ["dhu"], とぅ: ["twu"],
    うぃ: ["wi"], うぇ: ["we"], うぉ: ["who"],
    ゔぁ: ["va"], ゔぃ: ["vi"], ゔぇ: ["ve"], ゔぉ: ["vo"],
    つぁ: ["tsa"],
  };

  // 判定时跳过的标点和空白
  const SKIP = /[。、，．？！?!「」『』（）()\s・…～〜]/;

  const kataToHira = (s) =>
    s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

  const uniq = (a) => [...new Set(a)];

  // 解析 "{漢|かん.字|じ}です。" → tokens：[{base, reading, ruby:true}, {base:"で", reading:"で"} ...]
  function parseLine(ja) {
    const tokens = [];
    const re = /\{([^|}]+)\|([^}]+)\}/g;
    let last = 0, m;
    const pushPlain = (s) => { for (const ch of s) tokens.push({ base: ch, reading: ch, ruby: false }); };
    while ((m = re.exec(ja))) {
      pushPlain(ja.slice(last, m.index));
      // 读音里的点标出逐字读音：{予約|よ.やく} → segs [{base:"予",reading:"よ"},{base:"約",reading:"やく"}]
      const parts = m[2].split(".");
      const chars = [...m[1]];
      const segs = parts.length > 1 && parts.length === chars.length
        ? chars.map((c, i) => ({ base: c, reading: parts[i] }))
        : null;
      tokens.push({ base: m[1], reading: parts.join(""), ruby: true, segs });
      last = re.lastIndex;
    }
    pushPlain(ja.slice(last));
    return tokens;
  }

  // 把读音拆成单位。kana: [{ch, tok, seg}]，返回 units: [{kana, opts, idx:[kana下标], seg}]
  function buildUnits(kana) {
    const units = [];
    let i = 0;
    while (i < kana.length) {
      const a = kataToHira(kana[i].ch);
      const b = i + 1 < kana.length ? kataToHira(kana[i + 1].ch) : "";
      let opts, len;
      if (b && COMBO[a + b]) {
        const split = (BASE[a] || []).flatMap((x) => (BASE[b] || []).map((y) => x + y));
        opts = uniq([...COMBO[a + b], ...split]);
        len = 2;
      } else if (BASE[a]) {
        opts = BASE[a].slice();
        len = 1;
      } else {
        // 未知字符（字母、数字等）：原样输入
        opts = [a.toLowerCase()];
        len = 1;
      }
      units.push({ kana: kana.slice(i, i + len).map((k) => k.ch).join(""), opts, idx: [...Array(len)].map((_, j) => i + j), seg: kana[i].seg });
      i += len;
    }

    // っ：与后一个单位合并，辅音重复也可以（kka、tchi）
    for (let u = units.length - 2; u >= 0; u--) {
      if (kataToHira(units[u].kana) !== "っ") continue;
      const next = units[u + 1];
      const doubled = next.opts
        .filter((r) => /^[bcdfghjkmpqrstvwxyz]/.test(r))
        .flatMap((r) => (r.startsWith("ch") ? [r[0] + r, "t" + r] : [r[0] + r]));
      const spelled = units[u].opts.flatMap((x) => next.opts.map((y) => x + y));
      units.splice(u, 2, { kana: units[u].kana + next.kana, opts: uniq([...doubled, ...spelled]), idx: [...units[u].idx, ...next.idx], seg: units[u].seg });
    }

    // ん：后面不是元音、y、n 时，单打 n 也可以
    for (let u = 0; u < units.length; u++) {
      if (kataToHira(units[u].kana) !== "ん") continue;
      const next = units[u + 1];
      const ok = next && next.opts.every((r) => !/^[aiueoyn']/.test(r));
      if (ok) units[u].opts = ["n", ...units[u].opts];
    }
    return units;
  }

  // 一行的完整判定状态
  function Line(ja) {
    const tokens = parseLine(ja);
    const kana = []; // 需要打的假名，带所属 token 和段号
    let seg = 0;
    tokens.forEach((t, ti) => {
      t.kanaIdx = [];
      t.seg = seg;
      for (const ch of t.reading) {
        if (SKIP.test(ch)) continue;
        t.kanaIdx.push(kana.length);
        kana.push({ ch, tok: ti, seg });
      }
      if (!t.ruby && SKIP.test(t.base) && kana.length && kana[kana.length - 1].seg === seg) seg++;
    });
    const units = buildUnits(kana);
    const segCount = units.length ? units[units.length - 1].seg + 1 : 0;

    let u = 0;     // 当前单位
    let buf = "";  // 当前单位已打的字母
    let typed = ""; // 本行已打出的全部字母

    const done = () => u >= units.length;

    // 输入一个字母：返回 true 正确 / false 错误
    function input(c) {
      c = c.toLowerCase();
      if (done()) return false;
      const unit = units[u];
      const nb = buf + c;
      if (unit.opts.some((r) => r.startsWith(nb))) {
        buf = nb;
        typed += c;
        // 已完整且没有更长的拼法可延续，就结束本单位
        if (unit.opts.includes(buf) && !unit.opts.some((r) => r !== buf && r.startsWith(buf))) next();
        return true;
      }
      // 本单位已经是一个完整拼法（如 ん 打了 n），这个字母交给下一单位
      if (unit.opts.includes(buf)) {
        next();
        return input(c);
      }
      return false;
    }
    function next() { u++; buf = ""; }

    // 当前单位还要打的字母（按已打部分选一个拼法）
    function hintUnit() {
      if (done()) return "";
      const r = units[u].opts.find((x) => x.startsWith(buf)) || units[u].opts[0];
      return r.slice(buf.length);
    }
    // 当前段剩余的罗马字
    function hintSegment() {
      if (done()) return "";
      const s = units[u].seg;
      let out = hintUnit();
      for (let k = u + 1; k < units.length && units[k].seg === s; k++) out += units[k].opts[0];
      return out;
    }
    // 已打完的假名个数（当前单位未完成的不算）
    function kanaDone() {
      return u >= units.length ? kana.length : units[u].idx[0];
    }

    return {
      tokens, kana, units, segCount,
      input, done, hintUnit, hintSegment, kanaDone,
      get unit() { return u; },
      get seg() { return done() ? segCount : units[u].seg; },
      get typed() { return typed; },
      get buf() { return buf; },
    };
  }

  const api = { Line, parseLine };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Romaji = api;
})(this);
