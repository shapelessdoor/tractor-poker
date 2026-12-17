/* ============================================================
 * 双升扑克 · 玩家取名策略（二字中文文雅词）
 *
 * 预置 **7 组 × 每组 4 字 = 28 个文雅字**（取自国学里成套的「四字」说法）：
 *
 *     梅兰竹菊   四君子
 *     琴棋书画   四艺（文人四友）
 *     笔墨纸砚   文房四宝
 *     诗词歌赋   文章四体
 *     亭台楼阁   园林四景
 *     风花雪月   四时之景
 *     春夏秋冬   四时之序
 *
 * 取名时**从这 28 个字里任取两个不同的字**拼成一个二字文雅词——**跨组也行**，
 * 例如「梅兰」「棋画」「梅书」「兰笔」「纸月」；
 * 拿到两个字后**一律按这 28 字的固有次序**（组序 × 组内次序）排一次，
 * 于是只出正序不出倒序（出「梅兰」不出「兰梅」），也**不出叠字**（不出「梅梅」）。
 * 28 个字两两组合，共 C(28,2) = **378 种**文雅词。
 *
 * 用在哪：
 *   · 真人玩家进房间没填昵称 → 自动发一个文雅词；
 *   · 坐「东」的玩家把空位设成机器人 → 机器人也叫文雅词。
 * （单机模式仍用「你 / 下家 / 对家 / 上家」，不参与取名。）
 *
 * UMD：Node 下 module.exports（table.js / server.js 用），
 *      浏览器挂 window.ShuangShengNaming（index.html 先加载它，再加载 app.js）。
 * ============================================================ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.ShuangShengNaming = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---- 7 组文雅字（每组 4 字，合计 28 字，互不重复） ---- */
  var WENYA_GROUPS = [
    { id: 'junzi',   name: '四君子',   chars: '梅兰竹菊' },
    { id: 'qinyi',   name: '四艺',     chars: '琴棋书画' },
    { id: 'wenfang', name: '文房四宝', chars: '笔墨纸砚' },
    { id: 'shige',   name: '文章四体', chars: '诗词歌赋' },
    { id: 'tingge',  name: '园林四景', chars: '亭台楼阁' },
    { id: 'fenghua', name: '四时之景', chars: '风花雪月' },
    { id: 'chunqiu', name: '四时之序', chars: '春夏秋冬' }
  ];

  var WENYA_CHARS = (function () {
    var out = [];
    WENYA_GROUPS.forEach(function (g) {
      Array.prototype.push.apply(out, Array.from(g.chars));
    });
    return out;
  })();

  /**
   * 所有 378 种二字文雅词 —— **28 字全池任取两个不同的字**（跨组也行）、
   * **只按这 28 字的固有次序**（i < j），所以每个词读起来都是顺的（「梅兰」而不是「兰梅」），
   * 也绝不会是叠字（「梅梅」）。主要给测试与文档用。
   */
  var WENYA_WORDS = (function () {
    var out = [];
    for (var i = 0; i < WENYA_CHARS.length; i++) {
      for (var j = i + 1; j < WENYA_CHARS.length; j++) {
        out.push(WENYA_CHARS[i] + WENYA_CHARS[j]);
      }
    }
    return out;
  })();

  function randInt(n) { return Math.floor(Math.random() * n); }

  /** 把「已用过的名字」规整成一个查重表（接受数组 / 逗号串 / null） */
  function toSet(used) {
    var set = Object.create(null);
    if (!used) return set;
    var arr = Array.isArray(used) ? used : String(used).split(/[,，\s]+/);
    arr.forEach(function (n) {
      n = String(n == null ? '' : n).trim();
      if (n) set[n] = true;
    });
    return set;
  }

  /**
   * 取一个二字文雅词。
   * @param {Array<string>|string} [used] 已经被占用的名字（同房间的真人 / 机器人），会自动避开
   * @returns {string} 两个不同的文雅字拼成的词，如「梅兰」「梅书」
   */
  function randomName(used) {
    var taken = toSet(used);
    var fallback = null;

    for (var n = 0; n < 500; n++) {
      var i = randInt(WENYA_CHARS.length);
      var j = randInt(WENYA_CHARS.length - 1);   // 0 .. 26
      if (j >= i) j++;                           // 保证 j ≠ i（不同字，不要叠字）
      if (i > j) { var tmp = i; i = j; j = tmp; } // 一律按 28 字固有次序，读起来才顺（「梅兰」而不是「兰梅」）
      var word = WENYA_CHARS[i] + WENYA_CHARS[j];
      if (!taken[word]) return word;
      if (!fallback) fallback = word;            // 兜底：万一全都撞名
    }
    return fallback || WENYA_WORDS[randInt(WENYA_WORDS.length)];
  }

  /** 一次性取 n 个互不重复的文雅词（开一桌 4 个机器人时用） */
  function randomNames(n) {
    var out = [];
    for (var i = 0; i < n; i++) out.push(randomName(out));
    return out;
  }

  /**
   * 这个名字是不是「二字文雅词」（28 字里任取两个**不同的**字、且按固有次序）—— 给测试 / 校验用。
   * 「梅兰」「梅书」算，「兰梅」（倒序）、「梅梅」（叠字）、「玩家」（不在字池里）都不算。
   */
  function isWenyaName(name) {
    var cs = Array.from(String(name == null ? '' : name));
    if (cs.length !== 2) return false;
    var a = WENYA_CHARS.indexOf(cs[0]), b = WENYA_CHARS.indexOf(cs[1]);
    return a >= 0 && b >= 0 && a < b;
  }

  /** 字池的一句话说明（7 组连读，放在线上开桌提示里） */
  function describe() {
    return WENYA_GROUPS.map(function (g) { return g.chars; }).join(' · ');
  }

  return {
    WENYA_GROUPS: WENYA_GROUPS,
    WENYA_CHARS: WENYA_CHARS,
    WENYA_WORDS: WENYA_WORDS,
    randomName: randomName,
    randomNames: randomNames,
    isWenyaName: isWenyaName,
    describe: describe
  };
});
