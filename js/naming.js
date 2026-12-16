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
 * 取名时**只在同一组里、按这一组的固有次序挑两个不同的字**拼成一个二字文雅词，
 * 例如「梅兰」「棋画」「纸砚」「歌赋」「楼阁」「雪月」「春秋」——
 * 这样无论怎么组合都通顺雅致；如果跨组硬拼会出「梅书」「兰笔」这类怪词，
 * 如果把组内次序倒过来又会出「兰梅」「棋琴」「画书」这种别扭的倒序词，
 * 所以**一律按组内次序取**，7 组各 C(4,2)=6 种，共 7 × 6 = **42 种**文雅词。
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
   * 所有 42 种二字文雅词 —— 同组两字、**只按组内固有次序**（i < j），
   * 这样每个词读起来都是顺的（「梅兰」而不是「兰梅」）。主要给测试与文档用。
   */
  var WENYA_WORDS = (function () {
    var out = [];
    WENYA_GROUPS.forEach(function (g) {
      var cs = Array.from(g.chars);
      for (var i = 0; i < cs.length; i++) {
        for (var j = i + 1; j < cs.length; j++) {
          out.push(cs[i] + cs[j]);
        }
      }
    });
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
   * @returns {string} 两个不同的文雅字拼成的词，如「梅兰」
   */
  function randomName(used) {
    var taken = toSet(used);
    var fallback = null;

    for (var t = 0; t < 500; t++) {
      var g = WENYA_GROUPS[randInt(WENYA_GROUPS.length)];
      var cs = Array.from(g.chars);
      var i = randInt(cs.length);
      var j = randInt(cs.length - 1);        // 0 .. len-2
      if (j >= i) j++;                        // 保证 j ≠ i（不同字，不要叠字）
      if (i > j) { var t = i; i = j; j = t; } // 一律按组内固有次序，读起来才顺（「梅兰」而不是「兰梅」）
      var word = cs[i] + cs[j];
      if (!taken[word]) return word;
      if (!fallback) fallback = word;         // 兜底：万一全都撞名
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
   * 这个名字是不是「二字文雅词」（同组两字、且按组内固有次序）——给测试 / 校验用。
   * 「梅兰」算，「梅书」（跨组）和「兰梅」（倒序）都不算。
   */
  function isWenyaName(name) {
    var s = String(name == null ? '' : name);
    if (Array.from(s).length !== 2) return false;
    for (var i = 0; i < WENYA_GROUPS.length; i++) {
      var chars = Array.from(WENYA_GROUPS[i].chars);
      var a = chars.indexOf(s[0]), b = chars.indexOf(s[1]);
      if (a >= 0 && b >= 0 && a < b) return true;
    }
    return false;
  }

  /** 人能读懂的一句话说明（放在线上开桌提示里） */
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
