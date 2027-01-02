/* jsdom DOM 测试：成对/拖拉机理牌提示、出牌评估（六策略 + 评分/胜率 + 一键选牌）、
 * 推荐出牌牌型标签、规则/结算文案
 *
 *   npm i jsdom      # 仅本测试需要，站点本身无任何构建/依赖
 *   node test/dom.js
 */
const fs = require('fs');
const path = require('path');

let JSDOM;
try {
  JSDOM = require('jsdom').JSDOM;
} catch (e) {
  console.log('SKIP：未安装 jsdom（npm i jsdom 后再运行本测试）');
  process.exit(0);
}

const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
function ok(c, m) {
  if (c) { pass++; console.log('  ok    ' + m); }
  else { fail++; console.log('  FAIL  ' + m); }
}
function section(t) { console.log('\n== ' + t + ' =='); }

/* ---------- 静态检查：CSS 类是否定义 ---------- */
section('CSS 类定义');
const css = fs.readFileSync(path.join(ROOT, 'css/style.css'), 'utf8');
['.grp-hint', '.card.is-pair', '.card.is-tractor', '.grp-tag',
 '.type-tag', '.tt-single', '.tt-pair', '.tt-tractor', '.tt-none',
 '.lg-pair', '.lg-tractor', '.kou-di',
 '.recent-tools', '.recent-label', '.recent-tip',
 '.trump-card', '.trump-main', '.trump-icon', '.big-ic',
 '.score-cards', '.sc-list', '.sc-cap',
 '.trump-chips', '.tchip',
 '.replay-score', '.rp-order', '.trick-order',
 '.tb-btn', '.tb-ic', '.tb-tx',
 '.side-left', '.side-right', '.bot-tag',
 '.decl-score', '.decl-score-num', '.decl-score-bar', '.decl-score-tag',
 '.think-num',
 '.kitty-strats', '.kstrat', '.kstrat .krec',
 '.settings-card select',
 '.card.grp-start', '.hand .card.dragging', '.hand .card.drop-target',
 '.hand .card[draggable="true"]',
 '.play-eval', '.pev-head', '.pev-mem', '.pev-list',
 '.pstrat', '.pstrat.best', '.pstrat.on', '.pstrat .prec'].forEach((sel) => {
  ok(css.indexOf(sel) !== -1, 'style.css 含 ' + sel);
});

/* 已删的死样式必须**真的**从 style.css 里消失（不然是「留着指向不存在 DOM 的死规则」）。
   .trump-chain = 上一轮误加的「主牌梯队」说明块，已按需求回退 —— 说清楚定主用牌
   靠的是 trump-who 里点名「王 → 级牌 → 2」，不是另起一段规则科普。 */
['.trump-chain', '.tc-title', '.tc-row'].forEach((sel) => {
  ok(css.indexOf(sel) === -1, 'style.css 已移除死规则 ' + sel);
});

/* ---------- 三栏布局 / 响应式 / 看客展开 / 回顾两行 —— 静态 CSS 契约 ---------- */
ok(/grid-template-columns:\s*var\(--panel-l\)\s*minmax\(0,\s*1fr\)\s*var\(--panel-r\)/.test(css),
  '.board 是三列网格：左栏 + 中间 1fr 牌桌 + 右栏');
ok(!/\.side-panel \{[^}]*display: none/.test(css),
  '基础档（>1000px）侧栏不被整块 display:none 藏掉 —— 藏只允许发生在媒体查询里');
ok(/@media \(max-width: 1200px\), \(max-height: 700px\)/.test(css),
  '窄屏 / 矮屏 → 上下堆叠的响应式分档');
ok(/@media \(min-width: 1800px\)/.test(css), '高分屏 / 超宽屏 → 整体放大一档');
ok(/\.table \{[\s\S]*?display: grid;[\s\S]*?"\.\s+top\s+\."[\s\S]*?"left trick\s+right"[\s\S]*?"\.\s+bottom\s+\."/.test(css),
  '牌桌是 3×3 网格：四方名牌各占一格（上 / 左 / 右 / 下），中央 trick 格给出牌区');
ok(/\.trick-area \{ position: absolute; inset: 0; \}/.test(css),
  '出牌区铺满中央格（不再是一个限宽限高的小盒子挤在正中心）');
ok(/\.trick-slot \{ flex-direction: row; \}/.test(css) &&
   /\.trick-slot \.card \+ \.card \{[^}]*margin-left: calc\(var\(--trick-step-x, calc\(var\(--trick-w\) \* var\(--stack-table\)\)\) - var\(--trick-w\)\)/.test(css) &&
   !/--trick-step-y/.test(css) && !/\.slot-left[^{]*\.card \+ \.card/.test(css),
  '出牌叠放：**四家统一左右叠放**（flex-direction:row + 负 margin-left；步长默认按桌面区域档位 --stack-table，layoutTrickStacks 放不下时写 --trick-step-x 压小）');
ok(/--hand-card-w: 58px;[\s\S]*?--trick-scale: 1;[\s\S]*?--trick-w: calc\(var\(--hand-card-w\) \* var\(--trick-scale\)\)/.test(css),
  '出牌大小 = 手牌大小 × --trick-scale（1 ~ 3 倍，按分辨率分档）');
ok(/@media \(min-width: 1400px\) and \(min-height: 840px\)\s*\{ :root \{ --trick-scale: 1\.25/.test(css) &&
   /@media \(min-width: 2500px\) and \(min-height: 1350px\) \{ :root \{ --trick-scale: 3/.test(css),
  '出牌大小档位：分辨率够就放大一档，封顶 3 倍');
ok(/\.card\.trick-card \{[\s\S]*?width: var\(--trick-w\); height: var\(--trick-h\)/.test(css) &&
   !/\.trick-card \{ transform: scale/.test(css),
  '桌上打出的牌按 --trick-w / --trick-h 渲染（旧的 transform: scale 小牌已移除）');
/* 字号三档 × 出牌放大倍数：**牌桌上打出的牌**（.trick-slot 里的牌）在 fs-large / fs-xl 下的
   档位字号必须再乘 --trick-scale —— 否则 body.fs-large/xl 的 `.card .rank` 按特异性
   盖掉 calc(var(--trick-w) * …)，大屏 1.25× ~ 3× 的出牌字号被压回固定 19/22px。
   只限 .trick-slot 里的牌：回顾 / 前几轮出牌 / 底牌的小牌（.rp-cards，固定 38×54）也带
   .trick-card 类，但不能被 --trick-scale 乘大（38px 小牌会被撑破） */
ok(/body\.fs-large \.trick-slot \.card \.rank \{ font-size: calc\(19px \* var\(--trick-scale\)\); \}/.test(css) &&
   /body\.fs-large \.trick-slot \.card \.suit \{ font-size: calc\(23px \* var\(--trick-scale\)\); \}/.test(css) &&
   /body\.fs-xl \.trick-slot \.card \.rank \{ font-size: calc\(22px \* var\(--trick-scale\)\); \}/.test(css) &&
   /body\.fs-xl \.trick-slot \.card \.suit \{ font-size: calc\(26px \* var\(--trick-scale\)\); \}/.test(css),
  '字号档位（fs-large / fs-xl）下牌桌出牌字号 = 档位字号 × --trick-scale（1× 时与档位一致，大屏等比放大）');
ok(/body\.fs-large \.trick-slot \.card\.joker \.rank, body\.fs-xl \.trick-slot \.card\.joker \.rank \{ font-size: calc\(15px \* var\(--trick-scale\)\); \}/.test(css) &&
   /body\.fs-large \.trick-slot \.card\.joker \.suit, body\.fs-xl \.trick-slot \.card\.joker \.suit \{ font-size: calc\(28px \* var\(--trick-scale\)\); \}/.test(css),
  '王牌（joker）在牌桌上的封顶字号同样乘 --trick-scale');
ok(!/body\.fs-(large|xl) \.card[^,{]*\.trick-card/.test(css),
  '字号档位乘 --trick-scale 的规则只作用于牌桌 .trick-slot，不再用 .card.trick-card 误伤 rp-cards 小牌');
/* 字号档位下，牌框也跟着放大一档（牌桌出牌区 .trick-slot 除外）：把放大后的字包住 */
ok(/body\.fs-large \.rp-cards \.card \{ width: 42px; height: 56px; \}/.test(css) &&
   /body\.fs-xl \.rp-cards \.card \{ width: 42px; height: 60px; \}/.test(css) &&
   /body\.fs-large \.trick-plays \.rp-cards, body\.fs-xl \.trick-plays \.rp-cards \{ --rp-card-w: 42px; \}/.test(css),
  '字号档位下回顾 / 前几轮出牌 / 底牌小牌 .rp-cards 牌框放大（38×54 → 42×56 / 42×60），叠牌步长跟着牌宽走');
ok(/body\.fs-large \.sc-list \{ --sc-w: 38px; \}/.test(css) &&
   /body\.fs-xl \.sc-list \{ --sc-w: 42px; \}/.test(css) &&
   /body\.fs-large \.sc-list \.card \{ height: 52px; \}/.test(css) &&
   /body\.fs-xl \.sc-list \.card \{ height: 58px; \}/.test(css),
  '字号档位下分牌明细小牌 .sc-list 牌框放大（27×38 / 33×46 → 38×52 / 42×58）');
/* 回顾弹窗里的分牌明细（.rs-body .sc-list）：牌框放大的同时**点数 / 花色字号也必须跟着放大** ——
   它的固定字号（0,4,0）压得住 body.fs-large .card .rank（0,3,1），不显式补档位规则就会「框变大字没变」 */
ok(/body\.fs-large \.rs-body \.sc-list \.card \.rank \{ font-size: 19px; \}/.test(css) &&
   /body\.fs-large \.rs-body \.sc-list \.card \.suit \{ font-size: 23px; \}/.test(css) &&
   /body\.fs-xl \.rs-body \.sc-list \.card \.rank \{ font-size: 22px; \}/.test(css) &&
   /body\.fs-xl \.rs-body \.sc-list \.card \.suit \{ font-size: 26px; \}/.test(css) &&
   /body\.fs-xl \.rs-body \.sc-list \.card\.joker \.rank \{ font-size: 15px; \}/.test(css),
  '回顾分牌明细（.rs-body .sc-list）点数 / 花色字号跟着字号三档走（12/14 → 19/23 → 22/26），王牌单独封顶 15px 不撑破牌框');
/* 回顾 / 前几轮出牌：每轮出牌改成叠牌形式（与牌桌出牌同一套读法，负 margin 互相压住） */
ok(/\.trick-plays \.rp-cards \{[\s\S]*?--rp-step-x: calc\(var\(--rp-card-w\) \* var\(--stack-replay\)\);[\s\S]*?gap: 0; flex-wrap: nowrap;/.test(css) &&
   /\.trick-plays \.rp-cards \.card \+ \.card \{ margin-left: calc\(var\(--rp-step-x\) - var\(--rp-card-w\)\); \}/.test(css),
  '回顾 / 前几轮出牌的每轮出牌叠牌展示（.trick-plays .rp-cards：gap 0、不折行、步长按叠放档位）');
/* 卡牌叠放四档（设置 →「卡牌叠放」）：强 30% / 中 50% / 弱 80% / 不 100%，五个区域各自一档 */
ok(/--stack-table: 0\.5;[\s\S]{0,200}?--stack-hand: 0\.5;[\s\S]{0,200}?--stack-replay: 0\.5;[\s\S]{0,200}?--stack-recent: 0\.5;[\s\S]{0,200}?--stack-score: 0\.5;/.test(css),
  '五个区域各有一个叠放比例变量（--stack-table / -hand / -replay / -recent / -score，默认 0.5）');
ok(/#modalRecent \.trick-plays \.rp-cards \{ --rp-step-x: calc\(var\(--rp-card-w\) \* var\(--stack-recent\)\); \}/.test(css) &&
   /#modalReplay \.trick-plays \.rp-cards \{ --rp-step-x: calc\(var\(--rp-card-w\) \* var\(--stack-replay\)\); \}/.test(css),
  '回顾每轮 / 前轮出牌 共用 .trick-plays 但按弹窗分档（#modalReplay → --stack-replay、#modalRecent → --stack-recent）');
{
  const idxHtml2 = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  ok(['table', 'hand', 'replay', 'recent', 'score'].every((a) =>
       new RegExp('data-stack-area="' + a + '"[\\s\\S]{0,600}?value="strong"[\\s\\S]{0,200}?value="medium"[\\s\\S]{0,200}?value="weak"[\\s\\S]{0,200}?value="none"').test(idxHtml2)),
    '设置弹窗「卡牌叠放」里有五个区域下拉（桌面 / 手牌 / 回顾每轮 / 前轮出牌 / 本局得分），各带强 / 中 / 弱 / 不 四档');
}
ok(/\.sc-list \{[\s\S]{0,160}?--sc-w: 27px;[\s\S]{0,200}?gap: 0; row-gap: 3px;[\s\S]{0,120}?padding-right: calc\(var\(--sc-w\) \* \(1 - var\(--stack-score\)\)\);/.test(css) &&
   /\.sc-list \.card \{[\s\S]{0,200}?margin-right: calc\(var\(--sc-w\) \* \(var\(--stack-score\) - 1\)\);/.test(css),
  '本局得分 / 回顾分牌明细（.sc-list）也按本局得分档位（--stack-score）：负右外边距压叠 + 自动折行 + 右侧留位防末张顶出');
/* 右侧栏顶部与牌桌对齐：本房人员卡现在是右栏第一张卡，不再有遗留的 margin-top */
ok(!/\.member-card \{[^}]*margin-top/.test(css),
  '#memberCard 不再带 margin-top（原在左栏第二张卡时的遗留）→ 联网时右栏顶部与桌面区域对齐');
/* 落座大厅房间名 .room-code 的字体：中文不能走 monospace 缺字兜底（Windows 火狐没有
   ui-monospace → Consolas 不含中文 → 落到新宋体、生僻吉庆字再换字体、还缺粗体），
   显式把中文字体排在等宽字体后面兜底，并单独放开 weight 合成 */
ok(/\.room-code \{[\s\S]*?font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Microsoft YaHei", "微软雅黑",\s+"PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", sans-serif;[\s\S]*?font-synthesis: weight;/.test(css) &&
   !/\.room-code \{[\s\S]*?Consolas, monospace;/.test(css),
  '房间名 .room-code：等宽字体后显式兜底中文字体（微软雅黑 / 苹方 / 思源黑体）+ font-synthesis: weight');
ok(/@media \(max-width: 760px\)[\s\S]*?\.seat-info \{[^}]*max-width: 90px/.test(css),
  '手机上名牌收窄到 90px');
ok(!/\.card-back|\.seat-hand-back/.test(css),
  '牌桌不再画「手牌牌背」：.card-back / .seat-hand-back 样式已移除');
/* 手牌区 / 牌桌 高度协同（README「table ↔ handDock 高度协同」）：
   手牌区永远 = 内容高、全档不设 max-height（flex:0 0 auto 不收缩），
   牌桌保底收缩吸收；装不下时整页滚动兜底 —— 唯一允许纵向内滚的只有左右两栏 */
const cssNC = css.replace(/\/\*[\s\S]*?\*\//g, '');   // 去注释再断言（注释里会提到旧值）
ok(/\.hand-dock \{[\s\S]*?flex: 0 0 auto;/.test(cssNC) &&
   !/\.hand-dock \{[^}]*max-height:/.test(cssNC) &&
   /\.board \{[\s\S]*?flex: 1 1 auto; min-height: 300px;/.test(cssNC),
  '高度协同：手牌区 flex:0 0 auto 不收缩、全档无 max-height（永不内滚），牌桌保底 300 收缩吸收');
ok(/body \{[\s\S]{0,160}?overflow-y: auto;\s*overflow-x: hidden;/.test(cssNC),
  '装不下的唯一兜底 = 整页滚动（基础 body overflow-y:auto；装得下时不出滚动条）');
ok(/\.table-wrap \{ order: -1; overflow: visible; flex: 1 1 auto; \}/.test(cssNC) &&
   /\.table \{ height: auto; min-height: max\(52vh, 280px\); \}/.test(cssNC) &&
   /\.table \{ height: auto; min-height: max\(52vh, 260px\); \}/.test(cssNC),
  '③ / ≤760 档牌桌吃掉全部剩余高度（.table-wrap flex-grow + .table height:auto）→ 两区之间无空档');
ok(/@media \(max-width: 360px\)[\s\S]*?\.hand-toolbar \.my-info \{ display: none; \}/.test(cssNC) &&
   /#btnSortHand, #btnSortHand2 \{ display: none; \}/.test(cssNC),
  '极小屏「压缩内容硬塞一屏」：≤360 藏信息行与重置分组（手牌工具栏 2 行收 1 行）');
ok(/\.trick-plays \{[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/.test(css),
  '回顾里每轮出牌改成「两行 × 每行两家」的两列网格');
ok(/\.seat-hand-face \{[^}]*max-width: none/.test(css),
  '看客明牌整行铺开（去掉旧的 190px 限宽）');
ok(!/body\.spec-mode \.hand-dock \{[^}]*(max-height|overflow)/.test(cssNC),
  '看客手牌区 = 四家明牌自然内容高（62vh 上限与内部滚动已移除，同「只有侧栏可滚」契约）');
ok(/body\.spec-mode \.hand-dock \{[\s\S]{0,200}?padding: var\(--board-pad\);[\s\S]{0,40}?gap: 0;/.test(css) &&
   /#specHands \{[^}]*gap: var\(--board-gap\);/.test(css),
  '看客模式四周留白 / 块间距与 .board 同源（.hand-dock padding = --board-pad、#specHands gap = --board-gap）：不再贴着容器边');
ok(/body\.spec-mode \.hand-dock \.hand-toolbar[^{]*\{[^}]*display: none/.test(css),
  '看客模式 #handToolbar1 整条不显示（.my-info 与里面的 .hand-tools 一起藏）');
ok(!/\.spec-head\s*\{/.test(css) &&
   !/id="specRoom"/.test(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')),
  '看客面板顶部说明行 .spec-head / #specRoom 已从 HTML 与样式表里一并删除');
/* 网站图标：<head> 的 <link rel="icon"> 指向 img/favicon.png（PNG 随仓库提交，
   替换掉旧的 🃏 内联 SVG data URI） */
{
  const idxHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const iconPath = path.join(ROOT, 'img/favicon.png');
  ok(/<link rel="icon" href="img\/favicon\.png" type="image\/png" \/>/.test(idxHtml) &&
     !/rel="icon"[^>]*data:image\/svg/.test(idxHtml),
    'index.html 的网站图标 <link rel="icon"> 指向 img/favicon.png（旧的 🃏 内联 SVG 已替换）');
  ok(fs.existsSync(iconPath) && fs.statSync(iconPath).size > 0,
    'img/favicon.png 文件存在且非空（' + fs.statSync(iconPath).size + ' 字节）');
  /* 移动端「保存到主屏幕」：图标（主屏幕专用图 img/appleicon.png）+ 主屏幕名字 + standalone 启动 */
  const appleIconPath = path.join(ROOT, 'img/appleicon.png');
  ok(/<link rel="apple-touch-icon" href="img\/appleicon\.png" \/>/.test(idxHtml),
    '「添加到主屏幕」图标 <link rel="apple-touch-icon"> 指向主屏幕专用图 img/appleicon.png（不再复用 favicon.png）');
  ok(fs.existsSync(appleIconPath) && fs.statSync(appleIconPath).size > 0,
    'img/appleicon.png 文件存在且非空（' + fs.statSync(appleIconPath).size + ' 字节）');
  ok(/<meta name="apple-mobile-web-app-title" content="双升扑克" \/>/.test(idxHtml) &&
     /<meta name="apple-mobile-web-app-capable" content="yes" \/>/.test(idxHtml) &&
     /<meta name="mobile-web-app-capable" content="yes" \/>/.test(idxHtml),
    '主屏幕名称 apple-mobile-web-app-title=双升扑克 + standalone 启动（apple-mobile-web-app-capable / mobile-web-app-capable）齐全');
}
/* 健康游戏忠告：公共首屏遮罩组件 + 每次打开 2 秒；不使用持久化抑制 */
{
  const idxHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const healthJs = fs.readFileSync(path.join(ROOT, 'js/health-notice.js'), 'utf8');
  const healthCss = fs.readFileSync(path.join(ROOT, 'css/health-notice.css'), 'utf8');
  const healthJsCode = healthJs.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  ok(/<link rel="stylesheet" href="css\/health-notice\.css" \/>/.test(idxHtml) &&
     /<script src="js\/health-notice\.js"><\/script>/.test(idxHtml),
    '健康忠告公共样式/脚本已接入 index.html');
  ok(idxHtml.indexOf('id="healthGameNotice"') > idxHtml.indexOf('<body>') &&
     idxHtml.indexOf('id="healthGameNotice"') < idxHtml.indexOf('<header class="topbar">'),
    '健康忠告静态遮罩位于 body 首屏、顶栏之前（避免游戏界面先闪现）');
  ok(/<h2[^>]*id="healthGameNoticeTitle"[^>]*>健康游戏忠告<\/h2>/.test(idxHtml) &&
     /抵制不良游戏，拒绝盗版游戏。/.test(idxHtml) &&
     /注意自我保护，谨防受骗上当。/.test(idxHtml) &&
     /适度游戏益脑，沉迷游戏伤身。/.test(idxHtml) &&
     /合理安排时间，享受健康生活。/.test(idxHtml),
    '健康游戏忠告标题与四句标准文案齐全');
  ok(/role="alertdialog"/.test(idxHtml) && /aria-modal="true"/.test(idxHtml) &&
     /aria-labelledby="healthGameNoticeTitle"/.test(idxHtml) &&
     /tabindex="-1"/.test(idxHtml),
    '健康忠告遮罩具备 alertdialog / aria-modal / 标题关联 / 可聚焦等可访问性属性');
  ok(/var DURATION_MS = 2000;/.test(healthJsCode) &&
     /addEventListener\('pageshow'/.test(healthJsCode) && /ev\.persisted/.test(healthJsCode) &&
     /isTrusted === false/.test(healthJsCode) && /visibilitychange/.test(healthJsCode),
    '健康忠告每次加载展示 2 秒、BFCache pageshow.persisted 重放、拦截真实输入且支持可见性暂停');
  ok(!/localStorage|sessionStorage|document\.cookie/.test(healthJsCode),
    '健康忠告不读写 cookie / localStorage / sessionStorage');
  ok(/position:\s*fixed/.test(healthCss) && /z-index:\s*100000/.test(healthCss) &&
     /prefers-reduced-motion:\s*reduce/.test(healthCss),
    '健康忠告全屏固定高 z-index，支持降低动效偏好');
}
ok(!/\.seat-hand-face \.card \{[^}]*22px/.test(css),
  '看客明牌不再是 22×32 的小牌');
/* 手牌 / 看客明牌：叠放、一方一行（不折行）；看客最多折两行 */
const appSrc0 = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
ok(/\.hand\.hand-stack \{[\s\S]*?display: grid;/.test(css) &&
   /\.hand\.hand-stack \.card \{ margin-left: 0; \}/.test(css),
  '手牌叠放是 grid 列（一列一张牌）');
ok(/for \(var k = 0; k < n; k\+\+\) tmpl\.push\(\(k === n - 1 \? cw : step\) \+ 'px'\)/.test(appSrc0) &&
   !/Math\.ceil\(n \/ rows\)/.test(appSrc0),
  'layoutHand 按 n 列排成**一行**（不再按行数折行）');
ok(/var step = Math\.floor\(cw \* stackExpose\('hand'\)\);[\s\S]{0,200}?if \(step > fit\) step = fit;/.test(appSrc0),
  '手牌叠放：档位直接定步长（牌宽 × 露出比例：强 30% / 中 50% / 弱 80% / 不 100%），超出可用宽再自动压小');
ok(/var STACK_EXPOSE = \{ strong: 0\.30, medium: 0\.50, weak: 0\.80, none: 1\.00 \};/.test(appSrc0) &&
   /var STACK_AREAS = \['table', 'hand', 'replay', 'recent', 'score'\];/.test(appSrc0) &&
   /function stackExpose\(area\)/.test(appSrc0) && /function applyStackLevel\(\)/.test(appSrc0) &&
   /stack: G\.stack/.test(appSrc0) && /if \(s\.stack && typeof s\.stack === 'object'\)/.test(appSrc0) &&
   /applyStackLevel\(\);/.test(appSrc0) &&
   /document\.querySelectorAll\('#modalSettings \[data-stack-area\]'\)/.test(appSrc0),
  '卡牌叠放四档：JS 与 CSS 同一套比例（强 30 / 中 50 / 弱 80 / 不 100），五区各自存取（ss-settings.stack），兼容旧单档存档，下拉一改立刻重排');
ok(/var desired = Math\.floor\(cw \* stackExpose\('table'\)\);/.test(appSrc0) &&
   /box\.closest\('#modalRecent'\)\) \? 'recent' : 'replay'/.test(appSrc0) &&
   /stackExpose\(area\)/.test(appSrc0),
  '各区重排读自己那一档：桌面 table / 手牌与看客 hand / 回顾 replay / 前轮 recent');
ok(/function layoutTrickStacks\(\)/.test(appSrc0) && /function layoutRpStacks\(\)/.test(appSrc0) &&
   /layoutTrickStacks\(\);/.test(appSrc0) && /layoutRpStacks\(\);/.test(appSrc0),
  '牌桌出牌区 / 回顾每格出牌有按可用宽自动压小的叠放重排（layoutTrickStacks / layoutRpStacks）')
ok(/\.seat-hand-face \{[\s\S]*?display: grid;[\s\S]*?column-gap: 0;/.test(css) &&
   !/\.seat-hand-face \{[^}]*flex-wrap: wrap/.test(css),
  '看客明牌改成叠放网格（不再 flex-wrap 折行）');
/* 手机竖屏（orientation: portrait）：隐藏左右两栏 + 单屏不滚；横屏清行内高度回原布局 */
ok(/@media \(max-width: 760px\) and \(orientation: portrait\)[\s\S]*?\.side-panel, \.side-left, \.side-right \{ display: none; \}/.test(css) &&
   /@media \(max-width: 760px\) and \(orientation: portrait\)[\s\S]*?body \{ height: 100dvh; overflow-y: auto; overflow-x: hidden; \}/.test(css) &&
   /@media \(max-width: 760px\) and \(orientation: portrait\)[\s\S]*?flex: 1 0 auto; min-height: 0;/.test(css) &&
   /@media \(max-width: 760px\) and \(orientation: portrait\)[\s\S]*?\.hand-dock \{ padding: 0 8px 8px; \}/.test(css),
  '手机竖屏（≤760 宽 + orientation:portrait）隐藏左右两栏、单屏壳 body 整页滚兜底、手牌区不设上限不内滚');
/* 低宽档（≤1000，**不分横竖屏**）：左右两栏整块隐藏 —— 横屏手机 568/667/844/932 与
   1000×700 小窗口宽度不够，两栏只会挤小牌桌；信息由状态条「主牌」药丸 + 顶栏「得分」
   药丸（点开同款明细）接住。1024 起恢复三栏。 */
ok(/@media \(max-width: 1000px\) \{\s*\.side-panel, \.side-left, \.side-right \{ display: none; \}/.test(css),
  '低宽档（≤1000px，不分横竖屏）左右两栏整块隐藏；1024 起恢复三栏');
ok(/function layoutMobilePortrait\(\)/.test(appSrc0) &&
   /var L = layoutInfo\(\);/.test(appSrc0) &&
   /var on = L\.phone && L\.portrait && w > 0 && h > 0;/.test(appSrc0) &&
   /board\.style\.height = ''; board\.style\.minHeight = '';/.test(appSrc0) &&
   /PORTRAIT_MIN_TABLE = 260;/.test(appSrc0) &&
   /PORTRAIT_MIN_TABLE_TINY = 240;/.test(appSrc0) &&
   /var floor = w <= 360 \? PORTRAIT_MIN_TABLE_TINY : PORTRAIT_MIN_TABLE;/.test(appSrc0),
  'layoutMobilePortrait：按统一布局判定仅手机竖屏套一屏壳（牌桌保底 260，≤360 让到 240），其余形态清行内高度');
ok(/var dockH = Math\.max\(0, dockContent\);/.test(appSrc0) &&
   /var boardH = Math\.max\(padV \+ floor, avail - dockH\);/.test(appSrc0) &&
   /function dockBudget\(\)/.test(appSrc0) &&
   /if \(dock\.scrollHeight > dockBudget\(\) \+ 1\) return false;/.test(appSrc0),
  '手牌区拿满内容高不夹断（永不内滚）、牌桌压到保底；pevFits 按 dockBudget 一屏预算定级（堆叠档 Infinity）');
ok(/dock\.style\.height = dockH \+ 'px'/.test(appSrc0) && /手牌区高度定了[\s\S]{0,140}?layoutHands\(\);/.test(appSrc0),
  '竖屏重排后按手牌区最新宽度再叠放一次手牌 → 永不横向滚动');

/* 出牌评估 + 操作栏 三级缩减：CSS 契约（等级挂在 body 上，由 layoutPevBar 实测定级） */
ok(/\.pev-bar \{ display: flex; flex-direction: column; gap: 4px; \}/.test(css) &&
   /body\.pev-l1 \.pev-bar, body\.pev-l2 \.pev-bar \{ flex-direction: row; align-items: stretch; \}/.test(css) &&
   /body\.pev-l1 \.pev-bar \.play-eval, body\.pev-l2 \.pev-bar \.play-eval \{\s*flex: 1 1 auto; justify-content: center;/s.test(css),
  '.pev-bar 默认竖排、第 1 级起把出牌评估与操作栏并成一行，且两块等高（stretch）');
/* 出牌评估没在显示时同行里只剩操作栏 → 它得顶满整行，否则会缩成一小坨贴在左边 */
ok(/body\.pev-l1 \.pev-bar \.play-eval\[hidden\] \+ \.actionbar,\s*body\.pev-l2 \.pev-bar \.play-eval\[hidden\] \+ \.actionbar \{ flex: 1 1 auto; \}/.test(css),
  '出牌评估 [hidden] 时操作栏顶满整行（按钮仍被 .spacer 顶到右端）');
ok(/body\.pev-l1 \.pev-head, body\.pev-l2 \.pev-head, body\.pev-l3 \.pev-head \{ display: none; \}/.test(css) &&
   /body\.pev-l1 \.actionbar \.hint, body\.pev-l1 \.actionbar \.recommend,/.test(css),
  '第 1 级省掉提示性标识：.pev-head + 操作栏三个按钮之外的 .hint / .recommend');
ok(/body\.pev-l1 \.pev-list \{ flex-wrap: nowrap; overflow: visible; \}/.test(css) &&
   /body\.pev-l1 \.pstrat, body\.pev-l2 \.pstrat \{ flex: 0 0 auto; max-width: none; \}/.test(css) &&
   !/body\.pev-l1 \.pev-list, body\.pev-l2 \.pev-list/.test(css),
  '第 1 级出法列表单行不折、按钮不压扁 → 溢出才量得到（不自己横滑）');
/* 出法列表 / 出法按钮**全端单行**：列表基础就是 nowrap、按钮自身不折行；
   第 2 级不再把列表改回折行（放不下就往第 3 级降，绝不折行）。 */
ok(/\.pev-list \{ display: flex; flex-wrap: nowrap; gap: 6px; \}/.test(css) &&
   /\.pstrat \{[^}]*white-space: nowrap;[^}]*\}/.test(css) &&
   !/\.pstrat \{[^}]*max-width: 100%/.test(css) &&
   !/body\.pev-l2 \.pev-list/.test(css),
  '出法列表全端单行不折（基础 nowrap + 按钮 white-space:nowrap、无 max-width:100%），第 2 级不改回折行');
ok(/body\.pev-l2 \.actionbar \.btn \{ padding: 4px 7px; font-size: 12px; \}/.test(css),
  '第 2 级：操作栏按钮收紧（手机上「按钮 + 出法」才拼得进一行）');
ok(/body\.pev-l2 \.pstrat small\.pev-full, body\.pev-l3 \.pstrat small\.pev-full \{ display: none; \}/.test(css) &&
   /body\.pev-l2 \.pstrat small\.pev-short, body\.pev-l3 \.pstrat small\.pev-short \{ display: block; \}/.test(css) &&
   /body\.pev-l2 #btnHint \.lbl-full, body\.pev-l3 #btnHint \.lbl-full \{ display: none; \}/.test(css) &&
   /body\.pev-l2 #btnHint \.lbl-short, body\.pev-l3 #btnHint \.lbl-short \{ display: inline; \}/.test(css),
  '第 2 级换缩减文案（牌面 · 胜NN）并把「推荐出牌」缩成「推荐」');
ok(/body\.pev-l3 \.play-eval \{ display: none; \}/.test(css),
  '第 3 级整块隐藏出牌评估（操作栏仍在）');
ok(/function layoutPevBar\(\)/.test(appSrc0) && /function pevFits\(\)/.test(appSrc0) &&
   /if \(pevFits\(\) \|\| lv >= 3\) break;/.test(appSrc0) &&
   /setPevLevel\(lv\);\s*layoutMobilePortrait\(\);/.test(appSrc0),
  'layoutPevBar：逐级「定级 → 按新高度定手牌区 → 量」，量不过就往下降一级');
/* 移动端只许缩减版：pevNarrow() 统一走 layoutInfo()（短边 ≤500 的手机，横屏也含），
   layoutPevBar 在手机上的量测起点、以及「评估没在显示」时的落点都是第 2 级。 */
ok(/function pevNarrow\(\)/.test(appSrc0) &&
   /var L = layoutInfo\(\);[\s\S]{0,40}?return L\.phone;/.test(appSrc0) &&
   /setPevLevel\(narrow \? 2 : 0\)/.test(appSrc0) &&
   /for \(var lv = narrow \? 2 : 0; lv <= 3; lv\+\+\)/.test(appSrc0),
  '手机（横竖屏统一按短边判定）只许缩减版：量测起点与「评估未显示」都直接停在第 2 级');

/* 统一布局模式 / 降级分级 + 设计令牌 + 组件语义标记（第一步基础壳） */
ok(/function computeLayout\(w, h, opts\)/.test(appSrc0) &&
   /function detectLayout\(\)/.test(appSrc0) &&
   /function refreshLayoutMode\(\)/.test(appSrc0) &&
   /function layoutInfo\(\)/.test(appSrc0) &&
   /data-layout/.test(appSrc0) && /data-tier/.test(appSrc0) &&
   /LAYOUT_TIER_CLASSES = \['tier-l0', 'tier-l1', 'tier-l2', 'tier-l3'\]/.test(appSrc0),
  '统一布局模式：computeLayout 纯函数 + detect/refresh/layoutInfo，写 data-layout / data-tier 与 tier-l0..l3 类');
ok(/if \(shortSide <= 500\) \{[\s\S]{0,120}?device = 'phone';/.test(appSrc0) &&
   /device = 'pad';[\s\S]{0,120}?mode = 'pad-' \+ orient;/.test(appSrc0) &&
   /tier = 2;[\s\S]{0,200}?orient === 'landscape' && h < 340/.test(appSrc0) &&
   /tier = \(w <= 1199 \|\| h < 700\) \? 1 : 0;/.test(appSrc0),
  '布局判定：短边 ≤500 为手机（含 932px 宽横屏）；粗指针为 PAD；手机 L2 起、横屏可视高 <340 进 L3；PC ≤1199 宽或 <700 高进 L1');
ok(/--sp-1: 4px;[\s\S]{0,400}?--touch-min: 44px;[\s\S]{0,200}?--safe-top: env\(safe-area-inset-top, 0px\);/.test(css) &&
   /body\[data-device="phone"\] \.statusbar \{[\s\S]{0,200}?flex-wrap: nowrap;/.test(css) &&
   /body\[data-layout="phone-landscape"\] \.hand-toolbar \{[\s\S]{0,120}?flex-wrap: nowrap;/.test(css) &&
   /body\[data-tier="L3"\] \.actionbar \.btn \{[\s\S]{0,120}?min-height: var\(--touch-min-sm\);/.test(css),
  '设计令牌（间距 / 触控下限 / 安全区）+ 状态带单行 + 横屏辅助行 + 操作簇触控下限已入样式');
{
  const idxHtml3 = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  ok(/data-component="status-band"/.test(idxHtml3) &&
     /data-component="aux-row"/.test(idxHtml3) &&
     /data-component="eval-layer"/.test(idxHtml3) &&
     /data-component="action-cluster"/.test(idxHtml3) &&
     /data-component="hand-band"/.test(idxHtml3),
    'index.html 为统一组件加上 data-component 语义标记（状态带 / 辅助行 / 评估层 / 操作簇 / 手牌带），既有 id 全部保留');
}
/* 第 2 步：手机全屏牌桌 / 触摸端双人标签 / 看客入口 / 统一抽屉 / 横屏评估覆盖层 */
ok(/\.hand-tabs \{[\s\S]{0,120}?display: flex;/.test(css) &&
   /\.hand-tab\.active \{/.test(css) &&
   /\.spec-bar \{[\s\S]{0,160}?display: flex;/.test(css) &&
   /\.hand\.hand-two-row \{ row-gap: 4px; \}/.test(css),
  '第 2 步样式：触摸端双人 P1/P2 标签、看客入口条、手机竖屏手牌两行');
ok(/\.drawer-backdrop \{[\s\S]{0,160}?position: fixed;/.test(css) &&
   /\.info-drawer \{[\s\S]{0,180}?position: fixed;/.test(css) &&
   /\.drawer-body \{[\s\S]{0,200}?overflow-y: auto;/.test(css) &&
   /body\[data-layout="phone-portrait"\] \.info-drawer \{[\s\S]{0,180}?top: auto; left: 0; right: 0; bottom: 0;/.test(css) &&
   /body\[data-layout="phone-landscape"\] \.info-drawer \{ width: min\(360px, 88vw\); \}/.test(css),
  '统一「本局信息」抽屉：固定遮罩 + 自身可滚；横屏从右侧滑出、竖屏从底部上推');
ok(/body\[data-layout="phone-landscape"\] \{[\s\S]{0,520}?height: 100dvh; min-height: 0; overflow: hidden;/.test(css) &&
   /body\[data-layout="phone-landscape"\] \.table \{[\s\S]{0,260}?border: 0; border-radius: 0;/.test(css) &&
   /body\[data-layout="phone-landscape"\] \.statusbar \{[\s\S]{0,160}?position: fixed;/.test(css) &&
   /body\[data-layout="phone-landscape"\] \.hand-dock \{[\s\S]{0,200}?position: fixed;/.test(css) &&
   /body\[data-layout="phone-landscape"\] \.hand-tabs \{[\s\S]{0,80}?grid-column: 1 \/ -1; grid-row: 1;/.test(css),
  '手机横屏：牌桌撑满全屏（去白边圆角）、状态带 / 手牌带 fixed 叠加在牌桌内、整页不滚');
ok(/body\[data-layout="phone-landscape"\] #playEval \{[\s\S]{0,200}?position: absolute;[\s\S]{0,260}?overflow-y: auto;/.test(css) &&
   /body\[data-layout="phone-landscape"\]\.eval-open #playEval \{ display: flex; \}/.test(css) &&
   /body\[data-layout="phone-landscape"\] \.eval-toggle \{/.test(css),
  '手机横屏出牌评估折叠为「推荐▾」覆盖层（默认隐藏、body.eval-open 展开、内部可滚）');
ok(/body\[data-layout="phone-landscape"\] \.modal-card \{[\s\S]{0,200}?max-height: calc\(100dvh - var\(--topbar-h\) - 8px\);/.test(css) &&
   /body\[data-layout="phone-landscape"\] \.modal-body \{/.test(css),
  '手机横屏关键弹窗紧凑：限高在可视区内、弹窗体内滚动');
{
  const idxHtml4 = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  ok(/<button[^>]*class="chip chip-btn chip-info"[^>]*id="chipTrump"/.test(idxHtml4) &&
     /id="handTabs"/.test(idxHtml4) && /id="handTab0"/.test(idxHtml4) && /id="handTab2"/.test(idxHtml4) &&
     /id="specBar"/.test(idxHtml4) && /id="btnSpecToggle"/.test(idxHtml4) &&
     /id="btnEvalToggle"/.test(idxHtml4) &&
     /id="infoDrawerBackdrop"/.test(idxHtml4) && /id="infoDrawer"/.test(idxHtml4) &&
     /id="infoDrawerBody"/.test(idxHtml4) && /id="btnInfoDrawerClose"/.test(idxHtml4),
    'index.html：主牌药丸改为按钮；P1/P2 标签、看客入口条、推荐▾ 切换、统一信息抽屉节点齐备');
}
ok(/function handTabMode\(\)/.test(appSrc0) && /function syncHandTabs\(\)/.test(appSrc0) &&
   /function buildInfoDrawer\(\)/.test(appSrc0) && /function openInfoDrawer\(\)/.test(appSrc0) &&
   /function closeInfoDrawer\(\)/.test(appSrc0) && /function syncEvalToggle\(\)/.test(appSrc0) &&
   /function layoutPhoneLandscape\(\)/.test(appSrc0),
  '第 2 步 JS：触摸双人标签 / 统一信息抽屉 / 横屏评估覆盖层 / 横屏叠层测量函数齐备');
/* 第 3 步：PC 单行应用栏 / 紧凑档 / PAD 横竖屏 / 键鼠 Esc·F */
ok(/body\[data-layout="pc"\] \{[\s\S]{0,260}?grid-template-areas:[\s\S]{0,120}?"topbar status"[\s\S]{0,120}?"board  board"[\s\S]{0,120}?"hand   hand"/.test(css) &&
   /body\[data-layout="pc"\] \.statusbar \{[\s\S]{0,240}?flex-wrap: nowrap;/.test(css) &&
   /body\[data-layout="pc"\] \.board \{[\s\S]{0,260}?grid-template-columns: var\(--panel-l\) minmax\(0, 1fr\) var\(--panel-r\);/.test(css) &&
   /body\[data-layout="pc"\] \.side-left,\s*body\[data-layout="pc"\] \.side-right \{[\s\S]{0,120}?display: flex;/.test(css),
  '第 3 步 PC：CSS grid 把顶栏 + 状态条合并为单行应用栏；主体恢复三栏、左右信息栏常驻');
ok(/body\[data-layout="pc"\]\[data-tier="L1"\] \{[\s\S]{0,240}?--hand-card-w: 52px;[\s\S]{0,160}?--hand-card-h: 74px;/.test(css) &&
   /body\[data-layout="pc"\]\[data-tier="L1"\] \.statusbar \{[\s\S]{0,120}?gap: 4px;/.test(css),
  '第 3 步 PC 紧凑档（L1）：手牌 52×74、面板 / 间距 / 状态带同步收紧');
ok(/body\[data-layout="pad-landscape"\] \{[\s\S]{0,220}?--rail-w: clamp\(190px, 20vw, 232px\);/.test(css) &&
   /body\[data-layout="pad-landscape"\] \.board \{[\s\S]{0,260}?grid-template-columns: var\(--rail-w\) minmax\(0, 1fr\);/.test(css) &&
   /body\[data-layout="pad-landscape"\] \.side-right \{ display: none; \}/.test(css) &&
   /body\[data-layout="pad-landscape"\]\.rail-collapsed \.side-left \{ display: none; \}/.test(css) &&
   /body\[data-layout="pad-landscape"\]\.rail-collapsed \.table-wrap \{ grid-column: 1; \}/.test(css),
  '第 3 步 PAD 横屏：可收起左侧「对局信息」窄栏（.rail-collapsed 隐藏左栏、牌桌铺满）');
ok(/body\[data-layout="pad-landscape"\] #playEval \{[\s\S]{0,260}?position: absolute;[\s\S]{0,360}?max-height: 46dvh; overflow-y: auto;/.test(css) &&
   /body\[data-layout="pad-landscape"\]\.eval-open #playEval \{ display: flex; \}/.test(css) &&
   /body\[data-layout="pad-landscape"\] \.hand-dock \{[\s\S]{0,240}?grid-template-columns: minmax\(0, 1fr\) auto;/.test(css),
  '第 3 步 PAD 横屏：评估折叠为可展开横条（底贴牌桌 / 内部可滚），手牌带网格摆放操作簇在右');
ok(/body\[data-layout="pad-portrait"\] \.board \{[\s\S]{0,260}?display: flex; flex-direction: column;/.test(css) &&
   /body\[data-layout="pad-portrait"\] \.table-wrap \{[\s\S]{0,220}?height: 52dvh;/.test(css) &&
   /body\[data-layout="pad-portrait"\] \.actionbar \{[\s\S]{0,240}?position: absolute;[\s\S]{0,200}?bottom: calc\(100% \+ 10px\);/.test(css) &&
   /body\[data-layout="pad-portrait"\] \.side-panel,\s*body\[data-layout="pad-portrait"\] \.side-left,\s*body\[data-layout="pad-portrait"\] \.side-right \{ display: none; \}/.test(css),
  '第 3 步 PAD 竖屏：无左右常驻栏、三乘三牌桌 52dvh、操作簇悬浮右下');
{
  const idxHtml5 = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  ok(/<button[^>]*id="btnRailToggle"[^>]*aria-controls="sidePanel"[^>]*aria-expanded="true"[^>]*hidden/.test(idxHtml5) &&
     idxHtml5.indexOf('id="btnRailToggle"') < idxHtml5.indexOf('<main class="board"'),
    'index.html：body 级 #btnRailToggle（不放进 .board，保持三栏子元素契约）');
}
ok(/function keyTargetIsEditable\(/.test(appSrc0) && /function topDismissibleModal\(/.test(appSrc0) &&
   /function handleEscClose\(/.test(appSrc0) && /function syncRailToggle\(/.test(appSrc0) &&
   /k === 'Escape' \|\| k === 'Esc' \|\| e\.keyCode === 27/.test(appSrc0) &&
   /\(k === 'f' \|\| k === 'F'\)/.test(appSrc0) && /toggleFullscreen\(\);/.test(appSrc0),
  '第 3 步 JS：全局 Esc 关闭抽屉 / 非阻断弹窗；F 切换全屏；syncRailToggle 同步左栏开关');
/* 量测必须在「过渡动画关掉」的状态下做：.btn 挂着 transition:all .15s，
   setPevLevel 之后立刻量会量到字号/内边距渐变的中间值（L2 按钮 240 vs 稳态 144）
   → 判据忽宽忽窄，390×844 的等级会随机在 L2 / L3 之间跳。 */
ok(/classList\.add\('pev-measure'\)/.test(appSrc0) &&
   /classList\.remove\('pev-measure'\)/.test(appSrc0) &&
   /body\.pev-measure, body\.pev-measure \* \{ transition: none !important; \}/.test(css),
  'layoutPevBar 量测期间挂 body.pev-measure 关掉过渡（否则量到中间值、等级随机跳）');
ok(/var next = \(cur < 0 \|\| cur >= groups\.length - 1\) \? 0 : cur \+ 1;/.test(appSrc0) &&
   /applyPlayEval\(next\);/.test(appSrc0),
  'hintPlay：多次点击「推荐出牌」在不同「出法」之间轮换（换完一圈回头）');
/* 手牌横向溢出会让 pevFits() 的「不横滚」判据永远为假 → 一路降到第 3 级，
   而根因是 layoutHand 量到了自己上一次算出的宽列（横屏 874px 卡死不缩）。
   既有 bug（HEAD 同样 hand0=842 / dockSW=850），本轮一并修掉。 */
ok(/handEl\.style\.gridTemplateColumns = '';[\s\S]{0,200}?var avail = handEl\.clientWidth - padX;/.test(appSrc0),
  'layoutHand 量可用宽前先清掉上次写入的列宽（否则 min-width:auto 被固定列宽顶死、缩不回来）');
ok(/<small class="pev-full">/.test(appSrc0) && /<small class="pev-short">/.test(appSrc0) &&
   /<span class="lbl-full">推荐出牌<\/span>/.test(appSrc0) &&
   /<span class="lbl-short">推荐<\/span>/.test(appSrc0),
  '完整 / 缩减两套文案都写进 DOM（牌面 · 胜NN、按钮「推荐」），靠等级类切换');

/* 状态条药丸：不靠 CSS order 重排（保持 DOM 顺序），宽度不够时换缩减版文案 */ok(!/\.chip-turn \{[^}]*order:/.test(css) && !/\.chip-btn \{[^}]*order:/.test(css) &&
   !/#recentNTop \{[^}]*display:\s*none/.test(css),
  '状态条药丸不再用 CSS order 重排、不再整段藏掉 #recentNTop（保持 DOM 顺序 + 缩减版文案）');
ok(/\.net-chip\.reconnect \{[^}]*cursor: pointer/.test(css),
  'chipRoom 可重连时带 .reconnect 光标样式');
ok(/function layoutSpecHand\(face\)[\s\S]{0,1800}?Math\.ceil\(n \/ 2\)/.test(appSrc0) &&
   /function layoutSpecHand\(face\)[\s\S]{0,1500}?var desired = Math\.max\(1, Math\.floor\(cw \* stackExpose\('hand'\)\)\);/.test(appSrc0),
  '看客一家明牌：档位定步长（desired = 牌宽 × 露出比例），一行放不下才折两行（列数 = ceil(n/2)，最多两行）');
ok(/function layoutSpecHand\(face\) \{[\s\S]{0,400}?face\.style\.gridTemplateColumns = '';[\s\S]{0,200}?var avail = face\.clientWidth;/.test(appSrc0),
  'layoutSpecHand 量可用宽前先清掉上次写入的列宽（转屏后不会被旧列宽钉住、缩不回来）');
ok(/function layoutSpecHands\(\) \{[\s\S]{0,200}?querySelectorAll\('#specHands \.seat-hand-face'\)[\s\S]{0,120}?for \(var i = 0; i < faces\.length; i\+\+\) layoutSpecHand\(faces\[i\]\);/.test(appSrc0),
  'layoutSpecHands 对看客四家明牌逐家重排（四方都做，不是只排第一家）');
ok(/var relayoutSoon = function \(\) \{[\s\S]{0,400}?setTimeout\(function \(\) \{ layoutLater = 0; relayoutAll\(\); \}, 250\);/.test(appSrc0) &&
   /window\.addEventListener\('resize', relayoutSoon\);/.test(appSrc0) &&
   /window\.addEventListener\('orientationchange', relayoutSoon\);/.test(appSrc0),
  '转屏 / 缩放后 rAF 那一遍之外再补一遍延后重排（尺寸晚一两帧才定下来时四家明牌仍按最终宽度重叠）');
/* 大 / 小王的牌面标志：大王 ★、小王 ☆（不再用 🃏 / 🂿 / 😊） */
ok(/inner = '<span class="rank">大王<\/span><span class="suit">★<\/span>'/.test(appSrc0) &&
   /inner = '<span class="rank">小王<\/span><span class="suit">☆<\/span>'/.test(appSrc0) &&
   !/<span class="suit">🃏<\/span>/.test(appSrc0) && appSrc0.indexOf('🂿') < 0 &&
   appSrc0.indexOf('😊') < 0,
  '大王 / 小王牌面标志 = ★ / ☆（rank 仍是 大王 / 小王，旧的 🃏 / 🂿 / 😊 不再出现在牌面）');
/* 手牌区（手牌 / 双人同屏 / 看客明牌）的王牌字号：按**墨迹高度**与普通牌对齐 ——
   汉字 / 星形几乎占满字身框（≈0.96 / 0.74em），数字与花色符号只有 ≈0.71 / 0.60em，
   同 font-size 会比普通牌大一圈、行也对不齐。系数：王点数 = 档位 ×0.75、
   ★ = 档位 ×0.875（墨迹高先按 ♠♥♦♣ 四符号均值对齐 —— 但 ★ 是五角星、同高下墨迹
   面积只有花色均值的 76%、显得偏小，再整体放大 7.7% 补到约 88%）；行高写普通牌行高（花色行位置不变），
   position 微调（rank 0.03em、left −0.03em 不变；星 top 按档写死 px：手牌 3.1 / 看客 2.15 /\n   手机 2 / fs-large 2.3 / fs-xl 3.25 —— 行盒基线差随字号非线性，em 跟不住，逐档解析求解）；
   手机档普通牌 13/15 → 王 9.75 / 13.125（@media 内特异性 (0,4,0) 高于基础规则、
   低于文末 body.fs-* 的 (0,5,1)，大 / 特大档不受影响）。 */
ok(/\.hand \.card\.joker \.rank \{\s*font-size: 12px; line-height: 16px; white-space: nowrap;\s*position: relative; top: 0\.03em;\s*\}/.test(css) &&
   /\.hand \.card\.joker \.suit \{\s*font-size: 17\.5px;\s*position: relative; top: 3\.1px; left: -0\.03em;\s*\}/.test(css) &&
   /body\.fs-large \.hand \.card\.joker \.rank \{ font-size: 14\.25px; line-height: 19px; \}/.test(css) &&
   /body\.fs-xl \.hand \.card\.joker \.rank \{ font-size: 16\.5px; line-height: 22px; \}/.test(css) &&
   /body\.fs-large \.hand \.card\.joker \.suit \{ font-size: 20\.125px; top: 2\.3px; \}/.test(css) &&
   /body\.fs-xl \.hand \.card\.joker \.suit \{ font-size: 22\.75px; top: 3\.25px; \}/.test(css) &&
   /\.seat-hand-face \.card\.joker \.rank \{\s*font-size: 10\.5px; line-height: 14px; white-space: nowrap;\s*position: relative; top: 0\.03em;\s*\}/.test(css) &&
   /\.seat-hand-face \.card\.joker \.suit \{\s*font-size: 14\.875px;\s*position: relative; top: 2\.15px; left: -0\.03em;\s*\}/.test(css) &&
   /body\.fs-large \.seat-hand-face \.card\.joker \.rank \{ font-size: 14\.25px; line-height: 19px; \}/.test(css) &&
   /body\.fs-xl \.seat-hand-face \.card\.joker \.rank \{ font-size: 16\.5px; line-height: 22px; \}/.test(css) &&
   /body\.fs-large \.seat-hand-face \.card\.joker \.suit \{ font-size: 20\.125px; top: 2\.3px; \}/.test(css) &&
   /body\.fs-xl \.seat-hand-face \.card\.joker \.suit \{ font-size: 22\.75px; top: 3\.25px; \}/.test(css) &&
   /\.hand \.card\.joker \.rank \{ font-size: 9\.75px; line-height: 13px; \}/.test(css) &&
   /\.hand \.card\.joker \.suit \{ font-size: 13\.125px; top: 2px; }/.test(css) &&
   !/\.hand\.hand-stack \.card\.joker/.test(css),
  '手牌区王牌按墨迹高度对齐三档（王点数=档位×0.75、★=档位×0.875（面积 76%→88%）、行高=普通牌行高、position 微调；手机档 9.75/13.125），叠放态不写死字号');
ok(/\.lobby-wait \{/.test(css),
  '落座大厅兜底面板 .lobby-wait 有样式（不再是一句干等的「正在等待房间状态」）');
ok(/\.lobby-wait \.modal-foot \{[^}]*justify-content: center/.test(css),
  '兜底面板把「离开房间 / 重新获取」居中摆出来');
ok(/\.modal-foot \{[^}]*align-items: center/.test(css),
  '.modal-foot 里 align-items:center —— 「牌局进行中」这类 .hint 不再贴在拉伸盒顶上');
ok(/\.controls-toggle \{[^}]*align-items: center[^}]*gap: 6px/.test(css),
  '「菜单 / 收起」按 .tb-btn 的方式对齐（inline-flex + align-items:center + gap:6px）');
ok(/\.seat-info \.pname \{[^}]*flex-wrap: wrap/.test(css),
  '座位名字行允许换行 —— 定主徽章变长后不会顶出 .seat-info（206px 面板）');
ok(/\.badge-liang \{[^}]*white-space: normal/.test(css) && /\.badge \{[^}]*white-space: nowrap/.test(css),
  '只有定主徽章放开折行，「庄 / 出 / 我方」这些短徽章仍 nowrap');
ok(/\.member-card \.score-title \{[^}]*display: flex/.test(css) &&
   /\.member-card \.sb-count \{[^}]*margin-left: auto/.test(css),
  '右栏「本房人员」卡片 .member-card 有样式（标题行 / 计数子规则齐全，卡片外观借用 .counter-card）');
ok(/\.member-list \{[^}]*flex-direction: column/.test(css),
  '本房人员名单 .member-list 竖排成行（不是一排会挤爆侧栏的 chip）');
ok(/\.mem-row \{[^}]*flex-wrap: wrap/.test(css),
  '名单行 .mem-row 允许换行（右栏最窄 226px，徽章多了不会溢出）');
ok(/\.mem-row\.free\s*\{/.test(css) && /\.mem-row\.spec\s*\{/.test(css),
  '空位行 / 看客行各有各的样子');
for (const st of ['on', 'off', 'left', 'auto', 'takeover', 'bot', 'me']) {
  ok(new RegExp('\\.mem-tag\\.' + st + '\\s*\\{').test(css),
    '状态徽章 .mem-tag.' + st + ' 有样式（在线 / 掉线 / 已离开 / 托管 / 接管中 / 机器人 / 你）');
}

/* ---------- 把 <script src> 内联，便于 jsdom 直接执行 ---------- */
const html0 = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const inlinedScripts = html0.replace(/<script src="([^"]+)"><\/script>/g, (m, src) =>
  '<script>\n' + fs.readFileSync(path.join(ROOT, src), 'utf8').replace(/<\/script>/gi, '<\\/script>') + '\n</script>');
// 测试注入：只要有定主资格就定主，便于稳定验证「定主」徽章（在 init() 之前执行）。
// 必须替换页面末尾的 </body>；健康忠告脚本注释中也出现过 "</body>" 字样。
const bodyCloseIdx = inlinedScripts.lastIndexOf('</body>');
if (bodyCloseIdx === -1) {
  console.error('注入定主补丁失败（index.html 缺少 </body>）');
  process.exit(1);
}
const injected = '<script>\n' +
  '(function () {\n' +
  '  var E = window.ShuangShengEngine;\n' +
  '  window.ShuangShengBots.botDeclare = function (hand, trumpRank, currentBest) {\n' +
  '    var o = E.possibleDeclarations(hand, trumpRank);\n' +
  '    var u = o.filter(function (x) { return !currentBest || x.strength > currentBest.strength; });\n' +
  '    return u.length ? u[0] : null;\n' +
  '  };\n' +
  '})();\n' +
  '</script>\n';
const inlined = inlinedScripts.slice(0, bodyCloseIdx) + injected + inlinedScripts.slice(bodyCloseIdx);
if (inlined.indexOf('ShuangShengBots.botDeclare') === -1) {
  console.error('注入定主补丁失败（index.html 缺少 </body>）');
  process.exit(1);
}

function lcg(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

function createDom(seed, extraSettings) {
  return new JSDOM(inlined, {
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    url: 'http://localhost:8000/',
    beforeParse(window) {
      window.Math.random = lcg(seed);
      try {
        window.localStorage.setItem('ss-settings', JSON.stringify(Object.assign({
          difficulty: 'easy', trickDisplayMs: 0,
          partnerHuman: false, autoIntervalMs: 200, autoStrategy: 'follow',
          declareThinkMs: 0 // 跳过「定主思考」阶段，测试不必等倒计时
        }, extraSettings || {})));
      } catch (e) {}
      window.__errs = [];
      window.addEventListener('error', (e) => window.__errs.push(String(e.message || e.error)));
    }
  });
}

function groupSnapshot(doc) {
  const pairCards = doc.querySelectorAll('#hand0 .card.is-pair');
  const tracCards = doc.querySelectorAll('#hand0 .card.is-tractor');
  const pairTags = doc.querySelectorAll('#hand0 .card.is-pair .grp-tag');
  const tracTags = doc.querySelectorAll('#hand0 .card.is-tractor .grp-tag');
  const hint = (doc.getElementById('grpHint') || {}).textContent || '';
  const mp = /成对\s*(\d+)/.exec(hint);
  const mt = /拖拉机\s*(\d+)/.exec(hint);
  const ml = /最长\s*(\d+)\s*连对/.exec(hint);
  const tagLens = [...tracTags].map((t) => parseInt(/拖(\d+)/.exec(t.textContent)[1], 10));
  return {
    handCount: doc.querySelectorAll('#hand0 .card').length,
    pairCards: pairCards.length, tracCards: tracCards.length,
    pairTags: pairTags.length, tracTags: tracTags.length,
    hint, hintPairs: mp ? +mp[1] : null, hintTractors: mt ? +mt[1] : null,
    hintLongest: ml ? +ml[1] : null,
    maxTagLen: tagLens.length ? Math.max(...tagLens) : null,
    pairTagTexts: [...pairTags].map((t) => t.textContent),
    tracTagTexts: [...tracTags].map((t) => t.textContent)
  };
}

(async function main() {
  /* ---------- 找一个同时含“成对”和“拖拉机”、且有人完成定主的起手牌 ---------- */
  section('起手牌分组高亮 + 定主/庄 徽章');
  let dom = null, seedUsed = 0, snap = null;
  let barHintChecked = false;
  for (let s = 1; s <= 400; s++) {
    const d = createDom(s);
    const doc2 = d.window.document;
    await sleep(15);
    // 定主阶段**还没轮到你**（弹窗尚未弹出）时，状态条必须写明原因 ——
    // 否则状态条只显示「定主」两个字，看起来就像「定主功能坏了、窗口不弹」。
    if (!barHintChecked) {
      barHintChecked = true;
      const b0 = (doc2.getElementById('actionbar') || {}).textContent || '';
      ok(/排到你时会自动弹窗|不能定主/.test(b0),
        '定主进行中、还没轮到你时，状态条写明原因：' + b0.replace(/\s+/g, ' ').trim());
    }
    const sn = groupSnapshot(doc2);
    if (sn.handCount === 25 && sn.pairCards > 0 && sn.tracCards > 0) {
      // 分组要等主牌确定后才稳定（定主前是无主），故定主阶段结束后再取最终快照。
      // 第一局由定主结果选庄：**定主者的对家挂庄**，只有挂庄者是你时才会取到底牌。
      const t0 = Date.now();
      while (Date.now() - t0 < 8000) {
        // 第一局四人都可定主 → 你会被问；这里一律「过」（不影响最终定主者）
        const md = doc2.getElementById('modalDeclare');
        if (md && !md.classList.contains('hidden')) {
          const pb = doc2.getElementById('btnPassDeclare');
          if (pb) { pb.click(); await sleep(10); continue; }
        }
        const mk = doc2.getElementById('modalKitty');
        if (mk && !mk.classList.contains('hidden')) break;
        if (doc2.querySelectorAll('#hand0 .card').length !== 25) break; // 已取底牌
        const ph = (doc2.getElementById('chipPhase') || {}).textContent || '';
        if (ph === '出牌') break;
        // 庄已经产生、但不是你 → 立刻换 seed（不用等整局开始）
        // 牌桌上 #seat0 名牌也有「庄」徽章 → 只数 .seat 里的那一枚（每位庄家恰好 1 枚）
        const zAll = doc2.querySelectorAll('.seat .badge-zhuang').length;
        if (zAll === 1 && !doc2.querySelector('#myInfo .badge-zhuang')) break;
        // 底牌暗置（无人定主 → 无人取牌）→ 不弹扣底窗，直接进入出牌：换下一个 seed
        await sleep(30);
      }
      const fin = groupSnapshot(doc2);
      const liang = doc2.querySelectorAll('.badge-liang').length;
      const zhuangN = doc2.querySelectorAll('.seat .badge-zhuang').length;
      const zhuangIsMe = !!doc2.querySelector('#myInfo .badge-zhuang');
      if (fin.handCount === 33 && fin.pairCards > 0 && fin.tracCards > 0 &&
          liang >= 1 && zhuangN === 1 && zhuangIsMe) {
        dom = d; seedUsed = s; snap = fin; break;
      }
    }
    d.window.close();
  }
  ok(!!dom, '找到 含成对+拖拉机、有人定主、且「庄」是你的起手牌（seed=' + seedUsed + '）');
  if (!dom) { console.log('\nFAILED ' + fail + '/' + (pass + fail)); process.exit(1); }

  const win = dom.window, doc = win.document;
  const $ = (id) => doc.getElementById(id);
  const visible = (id) => { const e = $(id); return !!e && !e.classList.contains('hidden'); };

  // 让扣下去的底牌尽量含分，以便在结算弹窗里看到「抠底翻倍 / 保底」文案
  win.ShuangShengBots.botDiscardKitty = function (hand) {
    const pts = hand.filter((c) => !c.joker && (c.rank === 5 || c.rank === 10 || c.rank === 14));
    const rest = hand.filter((c) => pts.indexOf(c) === -1);
    const out = pts.slice(0, 8);
    let i = 0;
    while (out.length < 8 && i < rest.length) out.push(rest[i++]);
    return out;
  };

  // 快照取在「定主结束、坐庄人已取底牌」之后 —— 此时主牌已定，成对/拖拉机分组才稳定
  ok(snap.handCount === 33, '取底牌后手牌 33 张，实际 ' + snap.handCount);
  ok(snap.pairCards > 0, '存在 .card.is-pair（' + snap.pairCards + ' 张）');
  ok(snap.tracCards > 0, '存在 .card.is-tractor（' + snap.tracCards + ' 张）');
  ok(snap.pairCards % 2 === 0, 'is-pair 张数为偶数');
  ok(snap.tracCards % 2 === 0 && snap.tracCards >= 4, 'is-tractor 张数 >=4 且为偶数');
  ok(snap.pairCards === snap.hintPairs * 2,
    'is-pair 张数(' + snap.pairCards + ') === 工具栏成对数×2(' + snap.hintPairs + ')');
  ok(snap.pairTags === snap.hintPairs,
    '成对组标签数(' + snap.pairTags + ') === 工具栏成对数(' + snap.hintPairs + ')');
  ok(snap.tracTags === snap.hintTractors,
    '拖拉机组标签数(' + snap.tracTags + ') === 工具栏拖拉机数(' + snap.hintTractors + ')');
  ok(snap.maxTagLen === snap.hintLongest,
    '最长连对：标签最大值(' + snap.maxTagLen + ') === 工具栏(' + snap.hintLongest + ')');
  ok(snap.pairTagTexts.every((t) => t === '对'), '成对组标签文本为「对」');
  ok(snap.tracTagTexts.every((t) => /^拖\d+$/.test(t)), '拖拉机组标签文本为「拖N」');
  ok(doc.querySelectorAll('#hand0 .grp-tag').length === snap.pairTags + snap.tracTags,
    '每组恰好一个标签');
  ok(snap.hint.indexOf('成对') !== -1 && snap.hint.indexOf('拖拉机') !== -1,
    '工具栏提示：' + snap.hint.trim());

  /* ---------- 理牌分组（常主 / 花色主 / 各花色辅牌）+ 发牌牌风 ---------- */
  section('理牌分组 / 发牌牌风');

  // —— 发牌牌风设置 ——
  const dsSel = $('dealStyle');
  ok(!!dsSel, '顶栏「设置」弹窗里有 #dealStyle 下拉');
  ok(!!dsSel && !!$('modalSettings') && !!$('modalSettings').contains(dsSel),
    '#dealStyle 确实挂在 #modalSettings 里（不再是右栏）');
  const dsOpts = dsSel ? [...dsSel.options].map((o) => o.value) : [];
  ok(dsOpts.join(',') === 'balanced,tractor,points,trump,single',
    '发牌牌风 5 个选项：' + dsOpts.join(','));
  ok(dsSel && dsSel.value === 'balanced', '默认牌风 = 均衡（纯随机）');
  ok(/四家机会均等/.test(($('dealStyleTip') || {}).textContent || ''),
    '牌风说明已渲染：' + ($('dealStyleTip') || {}).textContent);

  dsSel.value = 'tractor';
  dsSel.dispatchEvent(new win.Event('change', { bubbles: true }));
  await sleep(20);
  const savedStyle = JSON.parse(win.localStorage.getItem('ss-settings') || '{}');
  ok(savedStyle.dealStyle === 'tractor', '切换牌风写入 localStorage：' + savedStyle.dealStyle);
  ok(/拖拉机多/.test(($('dealStyleTip') || {}).textContent || ''), '牌风说明随选择更新');
  const styleToasts = [...doc.querySelectorAll('.toast')].map((t) => t.textContent).join(' | ');
  ok(/发牌牌风：拖拉机多/.test(styleToasts) && /下一局生效/.test(styleToasts),
    '牌风提示文案：' + styleToasts);

  // 同一 seed、只差 dealStyle：起手牌必须不同 —— 证明 G.dealStyle 真的传进了 new E.Round
  async function waitMinHand(d, n) {
    const dd = d.window.document;
    for (let i = 0; i < 200; i++) {
      if (dd.querySelectorAll('#hand0 .card').length >= n) return true;
      await sleep(10);
    }
    return false;
  }
  const dA = createDom(77, { dealStyle: 'balanced' });
  const dB = createDom(77, { dealStyle: 'tractor' });
  const gotA = await waitMinHand(dA, 25), gotB = await waitMinHand(dB, 25);
  const handOf = (d) => [...d.window.document.querySelectorAll('#hand0 .card')];
  const keysOf = (cards) => cards.map((c) => c.dataset.cardId).join(',');
  const pairCountOf = (cards) => cards.filter(
    (c) => c.classList.contains('is-pair') || c.classList.contains('is-tractor')).length;
  const cardsA = handOf(dA), cardsB = handOf(dB);
  ok(gotA && gotB, '两个对照页面都发到了起手牌（' + cardsA.length + ' / ' + cardsB.length + ' 张）');
  ok(keysOf(cardsA) !== keysOf(cardsB),
    '同一 seed 下「拖拉机多」与「均衡」起手牌不同 → 牌风确实生效');
  ok(pairCountOf(cardsB) >= pairCountOf(cardsA),
    '拖拉机多的成对数(' + pairCountOf(cardsB) + ') >= 均衡(' + pairCountOf(cardsA) + ')');
  ok(dA.window.__errs.length === 0 && dB.window.__errs.length === 0,
    '牌风页面无运行时错误：' + JSON.stringify(dA.window.__errs.concat(dB.window.__errs)));
  dA.window.close(); dB.window.close();

  // 改回默认牌风，后续用例不受影响
  dsSel.value = 'balanced';
  dsSel.dispatchEvent(new win.Event('change', { bubbles: true }));
  await sleep(10);
  ok(JSON.parse(win.localStorage.getItem('ss-settings') || '{}').dealStyle === 'balanced',
    '牌风可改回「均衡」');

  // —— 理牌分组：常主组 → 花色主组 → 各花色辅牌组 ——
  const DEFAULT_GROUPS = ['const', 'main', 'C', 'D', 'S', 'H'];
  const sdSel = $('sortDir');
  ok(!$('sortMode'), '旧的 #sortMode（4 种理牌方式）已移除');
  ok(!!sdSel, '顶栏「设置」弹窗里有 #sortDir（组内顺序）下拉');
  ok(!!sdSel && !!$('modalSettings') && !!$('modalSettings').contains(sdSel),
    '#sortDir 确实挂在 #modalSettings 里（不再是右栏）');
  const sdOpts = sdSel ? [...sdSel.options].map((o) => o.value) : [];
  ok(sdOpts.join(',') === 'desc,asc', '组内顺序只有 2 个选项：' + sdOpts.join(','));
  ok(sdSel && [...sdSel.options].map((o) => o.textContent).join(',') === '从大到小,从小到大',
    '设置里只提示「从大到小 / 从小到大」：' +
    (sdSel ? [...sdSel.options].map((o) => o.textContent).join(' / ') : ''));
  ok(sdSel && sdSel.value === 'desc', '默认组内顺序 = 从大到小');
  ok(/常主组.*花色主组.*各花色辅牌组/.test(($('sortDir') || {}).parentElement.parentElement.textContent),
    '设置里写明分组结构：常主组 → 花色主组 → 各花色辅牌组');

  const handCards = () => [...doc.querySelectorAll('#hand0 .card')];
  const grpSeq = () => handCards().map((c) => c.dataset.grp);
  const blk = (a) => a.filter((g, i) => i === 0 || g !== a[i - 1]);

  // 同一花色点数的两张牌（= 一副里仅有的两张）必须相邻
  function splitPairs(d) {
    const cards = [...d.window.document.querySelectorAll('#hand0 .card')];
    const keyOf = (c) => c.querySelector('.rank').textContent + '|' + c.querySelector('.suit').textContent;
    const pos = {};
    cards.forEach((c, i) => { const k = keyOf(c); (pos[k] = pos[k] || []).push(i); });
    const bad = [];
    Object.keys(pos).forEach((k) => {
      if (pos[k].length === 2 && Math.abs(pos[k][0] - pos[k][1]) !== 1) bad.push(k);
    });
    return { n: cards.length, bad };
  }

  // 每张手牌都挂了分组键 + 可拖拽
  ok(handCards().length > 0 && handCards().every((c) => c.dataset.grp && c.getAttribute('draggable') === 'true'),
    '手牌每张都带 data-grp 且 draggable（共 ' + handCards().length + ' 张）');

  // 默认分组顺序：常主 → 花色主 → ♣ ♦ ♠ ♥（按实际出现的组过滤）
  const blocksDefault = blk(grpSeq());
  const gi = (g) => DEFAULT_GROUPS.indexOf(g);
  ok(blocksDefault[0] === 'const' &&
     blocksDefault.every((g, i) => i === 0 || gi(g) > gi(blocksDefault[i - 1])),
    '默认分组顺序 = ' + blocksDefault.join(' → '));
  ok(blocksDefault.length >= 3, '本手至少分出 3 组（实际 ' + blocksDefault.length + ' 组）');

  // 组首标记
  const firstOfBlk = handCards().filter((c, i, a) => i === 0 || a[i - 1].dataset.grp !== c.dataset.grp);
  const marked = handCards().filter((c) => c.classList.contains('grp-start'));
  ok(marked.map((c) => c.dataset.cardId).join(',') === firstOfBlk.map((c) => c.dataset.cardId).join(','),
    '每组第一张牌带 .grp-start（' + marked.length + ' / ' + firstOfBlk.length + '）');

  // 组内方向：非「常主组」的组，点数必须单调
  const RANK_V = { J: 11, Q: 12, K: 13, A: 14 };
  const rankVal = (t) => (RANK_V[t] != null ? RANK_V[t] : parseInt(t, 10));
  function dirOK(dir) {
    const cs = handCards();
    let good = true, checked = 0, i = 0;
    while (i < cs.length) {
      const g = cs[i].dataset.grp;
      let j = i;
      while (j < cs.length && cs[j].dataset.grp === g) j++;
      if (g !== 'const') {
        const v = cs.slice(i, j).map((c) => rankVal(c.querySelector('.rank').textContent));
        for (let k = 1; k < v.length; k++) {
          if (dir === 'desc' ? v[k] > v[k - 1] : v[k] < v[k - 1]) good = false;
        }
        checked++;
      }
      i = j;
    }
    return { good, checked };
  }
  ok(dirOK('desc').good, '默认「从大到小」：花色主组 / 各辅牌组内点数递减');

  async function setDir(v) {
    sdSel.value = v;
    sdSel.dispatchEvent(new win.Event('change', { bubbles: true }));
    await sleep(20);
  }

  await setDir('asc');
  const ascR = dirOK('asc');
  ok(ascR.good && ascR.checked > 0,
    '切到「从小到大」后组内点数递增（检查了 ' + ascR.checked + ' 组）');
  ok(sdSel.value === 'asc', '设置控件显示 = 从小到大');
  ok(JSON.parse(win.localStorage.getItem('ss-settings') || '{}').sortDir === 'asc',
    '组内顺序写入 localStorage');
  const dirToasts = [...doc.querySelectorAll('.toast')].map((t) => t.textContent).join(' | ');
  ok(/组内顺序：从小到大/.test(dirToasts), '方向提示文案：' + dirToasts);
  {
    const r = splitPairs(dom);
    ok(r.n > 0 && r.bad.length === 0,
      '「从小到大」下同一对的两张始终相邻（共 ' + r.n + ' 张，散开的对：' + (r.bad.join(',') || '无') + '）');
  }
  // 组的先后不随方向改变
  ok(blk(grpSeq()).join(',') === blocksDefault.join(','), '切换方向不改变分组先后');

  await setDir('desc');
  ok(sdSel.value === 'desc' && dirOK('desc').good, '可切回「从大到小」');

  /* —— 鼠标拖动调换「组与组」的先后 —— */
  const dragEv = (type) => new win.Event(type, { bubbles: true, cancelable: true });
  function doDrag(srcId, dstId) {
    const src = doc.querySelector('#hand0 .card[data-card-id="' + srcId + '"]');
    const dst = doc.querySelector('#hand0 .card[data-card-id="' + dstId + '"]');
    if (!src || !dst) return false;
    src.dispatchEvent(dragEv('dragstart'));
    dst.dispatchEvent(dragEv('dragover'));
    dst.dispatchEvent(dragEv('drop'));
    // 真实浏览器在 drop 之后才在源元素上派发 dragend（这里源节点已被重渲染替换）
    $('handDock').dispatchEvent(dragEv('dragend'));
    return true;
  }

  const beforeOrder = blk(grpSeq());
  if (beforeOrder.length >= 2) {
    const srcGrp = beforeOrder[0];
    const dstGrp = beforeOrder[beforeOrder.length - 1];
    const srcEl = handCards().find((c) => c.dataset.grp === srcGrp);
    const dstEl = handCards().find((c) => c.dataset.grp === dstGrp);
    ok(doDrag(srcEl.dataset.cardId, dstEl.dataset.cardId), '派发 dragstart → dragover → drop');

    // 拖拽过程中要能看到「正在拖」和「落点」高亮，结束后必须清干净
    const draggingN = doc.querySelectorAll('#handDock .card.dragging').length;
    const targetN = doc.querySelectorAll('#handDock .card.drop-target').length;
    ok(draggingN === 0 && targetN === 0,
      '拖拽结束高亮已清理（dragging=' + draggingN + ', drop-target=' + targetN + '）');

    const afterOrder = blk(grpSeq());
    const expectOrder = (() => {
      const o = beforeOrder.filter((g) => g !== srcGrp);
      o.splice(o.indexOf(dstGrp), 0, srcGrp);
      return o;
    })();
    ok(afterOrder.join(',') === expectOrder.join(','),
      '把「' + srcGrp + '」拖到「' + dstGrp + '」→ 分组顺序 ' + afterOrder.join(' → ') +
      '（期望 ' + expectOrder.join(' → ') + '）');
    ok(afterOrder.indexOf(srcGrp) === afterOrder.indexOf(dstGrp) - 1,
      '被拖的组现在紧挨在落点组之前');

    const savedOrder = JSON.parse(win.localStorage.getItem('ss-settings') || '{}').groupOrder;
    ok(Array.isArray(savedOrder) && savedOrder.length === 6 &&
       savedOrder.slice().sort().join(',') === DEFAULT_GROUPS.slice().sort().join(','),
      '拖动后仍是六组的完整排列：' + (Array.isArray(savedOrder) ? savedOrder.join(',') : savedOrder));
    const dragToasts = [...doc.querySelectorAll('.toast')].map((t) => t.textContent).join(' | ');
    ok(/分组顺序：/.test(dragToasts), '拖动提示新顺序：' + dragToasts);
    {
      const r = splitPairs(dom);
      ok(r.bad.length === 0, '拖动分组后同一对的两张仍相邻（散开的对：' + (r.bad.join(',') || '无') + '）');
    }
    ok(dirOK('desc').good, '拖动分组后组内仍是「从大到小」');

    // 在同一组内部拖动 → 分组顺序不变
    const g0 = afterOrder[0];
    const g0cards = handCards().filter((c) => c.dataset.grp === g0);
    if (g0cards.length >= 2) {
      doDrag(g0cards[0].dataset.cardId, g0cards[1].dataset.cardId);
      await sleep(20);
      ok(blk(grpSeq()).join(',') === afterOrder.join(','),
        '在同一组内拖动不会改变分组顺序');
    }

    // 把最后一组拖到最前 → 顺序整体前移
    const lastG = afterOrder[afterOrder.length - 1];
    const firstG = afterOrder[0];
    const lastEl = handCards().find((c) => c.dataset.grp === lastG);
    const firstEl = handCards().find((c) => c.dataset.grp === firstG);
    doDrag(lastEl.dataset.cardId, firstEl.dataset.cardId);
    await sleep(20);
    const moved = blk(grpSeq());
    ok(moved[0] === lastG && moved.join(',') !== afterOrder.join(','),
      '把最后一组「' + lastG + '」拖到最前：' + moved.join(' → '));
  } else {
    ok(false, '手牌至少分成 2 组才能测拖拽，实际 ' + beforeOrder.length);
  }

  // —— 重置分组 ——
  ok(!!$('btnSortHand'), '工具栏有「重置分组」按钮');
  ok(($('btnSortHand') || {}).textContent === '重置分组', '按钮文案 = 重置分组');
  $('btnSortHand').click();
  await sleep(30);
  ok(blk(grpSeq()).join(',') === blocksDefault.join(','),
    '点「重置分组」恢复默认顺序：' + blk(grpSeq()).join(' → '));
  ok(JSON.parse(win.localStorage.getItem('ss-settings') || '{}').groupOrder.join(',') ===
     DEFAULT_GROUPS.join(','),
    '重置后 localStorage 组序 = 默认 ' + DEFAULT_GROUPS.join(','));
  const resetToasts = [...doc.querySelectorAll('.toast')].map((t) => t.textContent).join(' | ');
  ok(/已重置分组顺序/.test(resetToasts), '重置提示文案：' + resetToasts);
  {
    const r = splitPairs(dom);
    ok(r.bad.length === 0, '重置分组后同一对的两张仍相邻');
  }

  // 用新设置重新开一页：组内顺序要能从 localStorage 读回来
  const dAsc = createDom(31, { sortDir: 'asc' });
  await waitMinHand(dAsc, 25);
  const ascSel = dAsc.window.document.getElementById('sortDir');
  ok(!!ascSel && ascSel.value === 'asc', '重开页面后组内顺序恢复为「从小到大」');
  ok(dAsc.window.__errs.length === 0,
    '新页面无运行时错误：' + JSON.stringify(dAsc.window.__errs));
  dAsc.window.close();


  /* ---------- 侧栏：出完顺序块已删除 + 回顾空态 + 定主大图标（定主已确定） ---------- */
  section('侧栏改造：删出完顺序 / 回顾空态 / 定主大图标');
  ok(!$('orderCard'), '侧栏「出完顺序」展示块已删除（#orderCard 不存在）');
  ok(!$('sidePanel').textContent.includes('出完顺序'), '侧栏不再出现「出完顺序」字样');
  ok(!$('replayCard'), '「回顾 · 已结束的局」块已删（#replayCard 元素不存在）');
  ok(!$('modalScore').querySelector('.replay-card, .rp-rounds, .rp-round'),
    '统计弹窗里也不再有回顾块（逐局回顾改走每行的「回顾」按钮 [data-review]）');
  ok(!$('sidePanel').textContent.includes('回顾'),
    '右栏（已清空）不出现「回顾」字样');

  const tcEl = $('trumpCard');
  ok(!!tcEl, '左栏有「当前定主」展示块 #trumpCard');
  if (tcEl) {
    const tTxt = tcEl.textContent;
    ok(/当前定主/.test(tTxt), '定主块标题为「当前定主」');
    const bigIc = tcEl.querySelector('svg.big-ic');
    ok(!!bigIc, '定主块内有大图标 <svg class="big-ic">');
    ok(!!bigIc && !!bigIc.querySelector('path[d^="M"]'), '大图标是真实矢量 path 图形');
    ok(!!bigIc && bigIc.getAttribute('viewBox') === '0 0 16 16', '大图标 viewBox = 0 0 16 16');
    ok(!/<img|src=|https?:/i.test(tcEl.innerHTML), '定主块不引用外部图片/网络资源（离线可用）');
    ok(/级牌/.test(tTxt), '定主块显示级牌');
    ok(/王 恒为主/.test(tTxt) && /常主 2/.test(tTxt), '定主块标注主牌梯队：王恒为主 / 常主2');
    /* 「当前定主」要说清楚**定主用的牌** —— 不是另起一段梯队科普，
       而是让 trump-who 直接点名「某某 定主 大王 ♦6♦6 ♥2」（定主生效后再验） */
    ok(!tcEl.querySelector('.trump-chain'),
      '上一轮误加的「主牌梯队」块已回退（.trump-chain 不存在）');
    const nm = ((tcEl.querySelector('.trump-name') || {}).textContent || '').trim();
    ok(/^(定主中|无主|(黑桃|红桃|方块|梅花)主)$/.test(nm), '主名合法：「' + nm + '」');
    ok(!!tcEl.querySelector('.trump-rank b'), '定主块有级牌徽章');
    ok(/定主/.test((tcEl.querySelector('.trump-who') || {}).textContent || ''),
      '写明定主者：' + ((tcEl.querySelector('.trump-who') || {}).textContent || '').trim());
    console.log('    定主块：' + tTxt.replace(/\s+/g, ' ').trim());
  }

  /* ---------- 三栏布局：左（状态）· 中（牌桌）· 右（设置 / 回顾 / 记牌） ---------- */
  section('三栏布局（左状态 · 中牌桌 · 右设置/回顾/记牌）');
  const boardEl = doc.querySelector('main.board');
  ok(!!boardEl, '主体是 <main class="board">');
  const cols = boardEl ? [...boardEl.children] : [];
  ok(cols.length === 3, '主体正好三栏，实际 ' + cols.length + ' 栏');
  ok(!!cols[0] && cols[0].id === 'sidePanel' && cols[0].classList.contains('side-left'),
    '第一栏 = 状态类（#sidePanel.side-left）');
  ok(!!cols[1] && cols[1].classList.contains('table-wrap') && !!cols[1].querySelector('#table'),
    '第二栏 = 牌桌（.table-wrap > #table）');
  ok(!!cols[2] && cols[2].id === 'sidePanelRight' && cols[2].classList.contains('side-right'),
    '第三栏 = 本房人员（#sidePanelRight.side-right，设置 / 回顾 / 记牌已全部清空）');
  ok(!!$('trumpCard') && !!cols[0].contains($('trumpCard')), '定主块挂在左栏');
  ok(!!$('scoreCardsA') && !!$('scoreCardsB') && !!cols[0].contains($('scoreCardsA')),
    '本局得分挂在左栏');

  /* ---------- 牌桌：四方 seat-info 都有（含真人自己这一方）+ 不再有 card-back mini ---------- */
  const seatInfos = [...doc.querySelectorAll('#table .seat > .seat-info')];
  ok(seatInfos.length === 4, '牌桌四方都挂着 seat-info（含你这一方），实际 ' + seatInfos.length);
  ok(seatInfos.every((e) => e.textContent.trim().length > 0), '四方 seat-info 都有内容（名字 / 我方对方 / 张数）');
  ok(/张/.test(($('seat0') || {}).textContent || '') && /你/.test(($('seat0') || {}).textContent || ''),
    'seat0（真人玩家这一方）显示了名牌：' + (($('seat0') || {}).textContent || '').replace(/\s+/g, ' ').trim());
  ok(doc.querySelectorAll('.card-back').length === 0 && doc.querySelectorAll('.seat-hand-back').length === 0,
    '桌面区域不再显示 card-back mini 牌背');
  ok(!/seat-hand-back/.test(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')) &&
     !/backHTML/.test(fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8')),
    'index.html 没有 seat-hand-back 占位、app.js 没有 backHTML 渲染');

  /* ---------- 右栏清空：**只搬展示位置，功能逻辑一行未改** ----------
     设置 → 顶栏「设置」弹窗；记牌 / 前几轮出牌 → 状态条药丸；
     「回顾 · 已结束的局」块已**整个删除**（逐局回顾改走统计表每行的「回顾」按钮）。 */
  ok(!cols[2].querySelector('.settings-card, .replay-card, #btnCounter, #chipRecent, #replayCard'),
    '右栏已无设置块 / 回顾块 / 记牌 / 前几轮出牌 / 回顾列表');
  ok(!$('btnCounter') && !$('chipRecent') && !$('counterSub') && !$('recentN'),
    '右栏旧元素 #btnCounter / #chipRecent / #counterSub / #recentN 已删除');
  ok(!!$('modalSettings') && !!$('modalSettings').querySelector('.settings-card'),
    '设置块搬进顶栏「设置」弹窗 #modalSettings');
  ['difficulty', 'partnerBot', 'trickDelay', 'declareThink', 'dealStyle', 'sortDir',
    'autoInterval', 'autoStrategy'].forEach((id) => {
    ok(!!$('modalSettings') && !!$('modalSettings').querySelector('#' + id),
      '设置弹窗里有 #' + id);
  });
  ok(!!$('btnSettings') && !!doc.querySelector('.topbar').contains($('btnSettings')),
    '顶栏有「设置」入口按钮');
  ok(!!$('modalScore') && !$('modalScore').querySelector('#replayCard, .replay-card'),
    '「回顾 · 已结束的局」块已从「统计」弹窗删除');

  /* ---- 顶栏重排：字号 → 全屏 → 规则 → 统计 → 设置 → 联网，各带表意图标 ---- */
  const TB_ORDER = ['btnFontSize', 'btnFullscreen', 'btnRules', 'btnScore', 'btnSettings', 'btnOnline'];
  const tbEl = doc.querySelector('.topbar');
  ok(TB_ORDER.every((id) => !!$(id) && tbEl.contains($(id))), '顶栏 6 颗按钮都在 .topbar 里');
  ok(!$('btnRestart'), '顶栏「重新开始」按钮已删除');
  ok(!doc.querySelector('.brand .subtitle'), '顶栏左侧「4 人两队 · 双扣」已删除');
  let tbOrdered = true;
  for (let i = 1; i < TB_ORDER.length; i++) {
    const pa = $(TB_ORDER[i - 1]), pb = $(TB_ORDER[i]);
    if (!pa || !pb || (pa.compareDocumentPosition(pb) & 4) !== 4) { tbOrdered = false; break; }
  }
  ok(tbOrdered, '顶栏按钮顺序 = 字号 / 全屏 / 规则 / 统计 / 设置 / 联网');
  TB_ORDER.forEach((id) => {
    const b = $(id);
    ok(!!b && !!b.querySelector('.tb-ic > svg'), id + ' 带表意图标 .tb-ic > svg');
    const tx = b ? b.querySelector('.tb-tx') : null;
    ok(!!tx && !!tx.textContent.trim(), id + ' 有文字层 .tb-tx：' + (tx ? tx.textContent.trim() : '无'));
  });
  ok(!!$('btnControls') && !!$('btnControls').querySelector('.tb-ic > svg.ic-menu') &&
    !!$('btnControls').querySelector('.tb-ic > svg.ic-close'),
    '低像素入口「菜单」按钮带 ☰ / ✕ 双图标');
  const ctbTx = $('btnControls') ? (($('btnControls').querySelector('.tb-tx') || {}).textContent || '').trim() : '';
  ok(['菜单', '收起'].indexOf(ctbTx) !== -1, '菜单按钮文字为「菜单 / 收起」，实际「' + ctbTx + '」');

  /* ---- 状态条「得分」药丸 + 其弹窗 ---- */
  ok(!!$('chipScore') && $('statusbar').contains($('chipScore')),
    '状态条有「得分」药丸 #chipScore');
  ok(!!$('chipScore') && !!$('chipRecentTop') &&
    (($('chipRecentTop').compareDocumentPosition($('chipScore')) & 4) === 4),
    '「得分」药丸紧跟在「前几轮出牌」后面');
  ok(!!$('chipScore') && !!$('scoreTopA') && !!$('scoreTopB') &&
    $('chipScore').contains($('scoreTopA')) && $('chipScore').contains($('scoreTopB')),
    '「得分」药丸内含双方比分 #scoreTopA / #scoreTopB');
  ok(!!$('modalLiveScore') && !!$('modalLiveScore').querySelector('#liveScoreBody'),
    '「得分」药丸点开的 #modalLiveScore 存在');
  ok(!!$('modalLiveScore') && !$('modalLiveScore').querySelector('#scoreA, #scoreCardsA, #scoreSub'),
    '本局得分弹窗不带 id（避免与左栏重复 id）');

  ok(!!$('statusbar') && $('statusbar').contains($('chipRecentTop')),
    '状态条是「前几轮出牌」的入口（原右栏那颗已删）');
  /* 顺序：状态条里「前几轮出牌」必须**紧跟在「记牌」之后** ——
     chipCounter.compareDocumentPosition(chipRecentTop) 的 bit4 = 后者跟在前者后面。 */
  ok(!!$('chipCounter') && !!$('chipRecentTop') &&
    (($('chipCounter').compareDocumentPosition($('chipRecentTop')) & 4) === 4),
    '状态条里「前几轮出牌」排在「记牌」后方');
  ok(!!$('chipRecentTop') && $('chipRecentTop').classList.contains('chip-btn') &&
    !!$('chipCounter') && $('chipCounter').classList.contains('chip-btn'),
    '状态条「前几轮出牌」与「记牌」同款 .chip-btn 药丸');
  ok(!$('chipRecent'),
    '#chipRecent 已随右栏删除（状态条上的是另一个元素 #chipRecentTop）');
  ok(!!$('statusbar') && $('statusbar').contains($('chipCounter')),
    '状态条仍保留「记牌」快捷按钮');
  ok(!!$('sidePanel') && !$('sidePanel').textContent.includes('出完顺序'),
    '左栏同样不出现「出完顺序」');
  ok(!!$('sidePanelRight'), '右栏 #sidePanelRight 存在');

  /* ---------- 本房人员：**已从左栏搬到右栏**，右栏 = 本房人员 + 欢迎来玩 ----------
     真人 / 看客 / 机器人都列得出；左栏只剩状态类（定主 + 本局得分）。 */
  ok(!cols[0].contains($('memberCard')), '本房人员已搬离左栏');
  ok(!!$('memberCard') && !!cols[2].contains($('memberCard')),
    '「👥 本房人员」卡片挂在右栏（**在座真人**也看得到）');
  ok(!!$('memberList') && !!$('memberCount') && !!cols[2].contains($('memberList')) &&
    !!cols[2].contains($('memberCount')),
    '本房人员的名单与计数在右栏 #memberList / #memberCount');
  ok(/👥 本房人员/.test($('memberCard').textContent),
    '卡片标题改成「本房人员」，不再是只列看客的「同房看客」');
  ok(!!$('specPanel') && !$('specPanel').contains($('memberCard')),
    '看客面板里不再重复放一份本房人员（两份会不同步）');
  ok($('memberCard').hidden === true, '单机牌局里「本房人员」卡片是隐藏的');
  console.log('    三栏子块：左[' + (cols[0] ? [...cols[0].children].map((e) => e.className.split(' ')[0]).join(' / ') : '-') +
    '] 中[.table-wrap] 右[' + (cols[2] ? [...cols[2].children].map((e) => e.className.split(' ')[0]).join(' / ') : '-') + ']');

  /* ---------- 欢迎来玩：右栏欢迎位，只放一张扑克牌图 ----------
     原图 770×1027 四周没剪切干净 → 牌形盒子裁切，圆角交给盒子。 */
  const wc = cols[2] && cols[2].querySelector('.welcome-card');
  ok(!!wc, '右栏有「欢迎来玩」模块 .welcome-card');
  ok(!!wc && wc.querySelector('.score-title') && /欢迎来玩/.test(wc.textContent),
    '模块标题为「欢迎来玩」');
  const wImg = wc && wc.querySelector('.welcome-art img');
  ok(!!wImg && /(^|\/)img\/welcome\.png$/.test(wImg.getAttribute('src') || ''),
    '模块里只有一张扑克牌图 img[src=img/welcome.png]');
  ok(!!wImg && (wImg.getAttribute('alt') || '').length > 0, '图片有非空 alt（读屏可用）');
  ok(!!wImg && wc.querySelectorAll('img').length === 1,
    '模块里有且只有一张图（「只显示一张扑克牌图片」）');
  ok(/\.welcome-card \.welcome-art \{[^}]*aspect-ratio: 5 \/ 7/.test(css) &&
    /\.welcome-card \.welcome-art \{[^}]*border-radius/.test(css) &&
    /\.welcome-card \.welcome-art \{[^}]*overflow: hidden/.test(css),
    '牌形盒子：aspect-ratio:5/7 + 圆角 + overflow:hidden（把没剪干净的毛边裁掉）');
  ok(/\.welcome-card \.welcome-art img \{[^}]*object-fit: cover/.test(css),
    '图片 object-fit:cover —— 铺满牌形盒子并裁掉多余边');
  ok(/\.welcome-card \.welcome-art \{[^}]*width: min\(160px, 100%\)/.test(css),
    '图片宽度封顶 160px（右栏最宽 392px，铺满会有 500px 高，会顶出可视区）');

  /* ---------- 玩家取名策略：7 组 × 每组 4 字 = 28 个文雅字，任取两字成词（跨组也行） ---------- */
  section('玩家取名策略（二字文雅词）');
  const NM = doc.defaultView.ShuangShengNaming;
  ok(!!NM, 'js/naming.js 已随 index.html 加载（window.ShuangShengNaming）');
  if (NM) {
    ok(NM.WENYA_GROUPS.length === 7, '预置 7 组文雅字，实际 ' + NM.WENYA_GROUPS.length + ' 组');
    ok(NM.WENYA_GROUPS.every((g) => Array.from(g.chars).length === 4),
      '每组正好 4 个字：' + NM.WENYA_GROUPS.map((g) => g.chars).join(' / '));
    ok(NM.WENYA_CHARS.length === 28 && new Set(NM.WENYA_CHARS).size === 28,
      '28 个文雅字互不重复，实际 ' + NM.WENYA_CHARS.length + ' 个');
    ok(NM.WENYA_WORDS.length === 378 && new Set(NM.WENYA_WORDS).size === 378,
      '28 字任取两个不同的字（跨组也行、按固有次序）共 378 个，实际 ' +
      NM.WENYA_WORDS.length + ' 个');
    ok(NM.WENYA_WORDS.every((w) => NM.isWenyaName(w)), '378 个词全部通过文雅词校验');
    ok(NM.WENYA_WORDS.every((w) => !NM.isWenyaName(w[1] + w[0])),
      '每个词都是 28 字固有正序（出「梅兰」不出「兰梅」）');
    ok(NM.WENYA_WORDS.every((w) => Array.from(w).length === 2 && w[0] !== w[1]),
      '每个词都是两个不同的字（不出「梅梅」这种叠字）');
    ok(['梅书', '兰笔', '棋砚'].every((w) => NM.isWenyaName(w) && NM.WENYA_WORDS.indexOf(w) >= 0),
      '跨组两字既通过校验、也进了词库：' + ['梅书', '兰笔', '棋砚'].join(' / '));
    const sixN = [];
    for (let i = 0; i < 6; i++) sixN.push(NM.randomName(sixN));
    ok(new Set(sixN).size === 6 && sixN.every((w) => NM.isWenyaName(w)),
      '连续取 6 个互不重复的文雅词：' + sixN.join(' '));
    ok(NM.isWenyaName('梅兰') && NM.isWenyaName('梅书') && !NM.isWenyaName('梅梅') &&
       !NM.isWenyaName('兰梅') && !NM.isWenyaName('玩家'),
      '校验器只认「28 字里任取两个不同的字、且是固有正序」');
    ok(String((doc.getElementById('myName') || {}).placeholder || '').indexOf('文雅名') >= 0,
      '开桌/加入的昵称框提示「留空自动取个文雅名」');
    console.log('    文雅字池：' + NM.describe());
  }

  /* ---------- 「庄」只挂在坐庄人一方；定主挂在定主者一边 ---------- */
  section('庄 / 定主 徽章');
  const zhuangEls = [...doc.querySelectorAll('.badge-zhuang')];
  const liangEls = [...doc.querySelectorAll('.badge-liang')];
  /* 你这一方的 seat-info 现在**牌桌 #seat0 和手牌区 #myInfo 各挂一处**（同一座位），
     所以「庄」徽章是 2 枚（各 1 次）；别的座位仍然只有 1 枚。 */
  ok(zhuangEls.length === 2 &&
     zhuangEls.filter((e) => e.closest('#seat0')).length === 1 &&
     zhuangEls.filter((e) => e.closest('#myInfo')).length === 1,
    '「庄」徽章只挂坐庄人（本局 = 你）：牌桌 #seat0 + 手牌区 #myInfo 各 1 枚，实际 ' + zhuangEls.length);
  ok(liangEls.length === 1, '「定主」徽章只有 1 个（只显示最终定主者），实际 ' + liangEls.length);
  ok(liangEls.every((e) => !e.closest('#myInfo') && !e.closest('#seat0')),
    '定主者不是坐庄人（定主徽章不在「庄」那一边）');
  if (liangEls.length) {
    const lt = liangEls[0].textContent;
    ok(/^定主\s*\S/.test(lt), '定主徽章文案：「' + lt + '」');
    const used = lt.replace(/^定主\s*/, '').replace(/\s*·\s*无主\s*$/, '').trim();
    ok(used.length > 0, '徽章显示了用哪几张牌：「' + used + '」');
    ok(/[0-9JQKA]|王/.test(used), '所用牌面可读：「' + used + '」');
    ok(/无主/.test(lt) || /[♥♠♦♣]/.test(used),
      '无主定主标「无主」、花色定主标出花色：「' + lt + '」');
    // 定主者所在面板
    const owner = liangEls[0].closest('[id^="seat"]');
    ok(!!owner, '定主徽章挂在某个玩家面板上（' + (owner ? owner.id : '?') + '）');
  }
  console.log('    庄=' + (zhuangEls.some((e) => e.closest('#myInfo')) ? '你' : '其他座位') +
    '，定主=' + (liangEls.length ? liangEls[0].textContent.trim() : '无'));

  /* ---------- 走到人类出牌回合 ---------- */
  section('推荐出牌 / 牌型标签');
  const deadline = Date.now() + 60000;
  let gotHint = false;
  let declareSeen = false, declareText = '';
  let kittyEvalDone = false;

  // 扣牌评估：4 种策略、每种带「评分 + 胜率估计」、一键套用
  const stratsNow = () => Array.from(($('kittyStrats') || { querySelectorAll: () => [] })
    .querySelectorAll('.kstrat'));
  const smallOf = (b) => ((b.querySelector('small') || {}).textContent || '');
  const selectedKittyIds = () =>
    Array.from($('kittyHand').querySelectorAll('.card.selected'))
      .map((c) => c.getAttribute('data-card-id')).sort();

  async function checkKittyEval() {
    const box = $('kittyStrats');
    ok(!!box, '扣底弹窗里有「扣牌评估」区');
    const btns = stratsNow();
    ok(btns.length === 4, '扣牌评估给出 4 种策略，实际 ' + btns.length);
    if (!btns.length) return;

    const names = btns.map((b) => ((b.querySelector('b') || {}).textContent || '').trim());
    ok(names.every((n) => n.length >= 3),
      '每种策略都有名字，实际：' + names.join(' / '));

    const okShape = btns.every((b) => /评分\s*\d+/.test(smallOf(b)) && /胜率估\s*\d+%/.test(smallOf(b)));
    ok(okShape, '每种策略都显示「评分 N · 胜率估 N%」，实际：' +
      btns.map((b) => smallOf(b).trim()).join(' | '));

    const scores = btns.map((b) => +((/评分\s*(\d+)/.exec(smallOf(b)) || [])[1]));
    const wins = btns.map((b) => +((/胜率估\s*(\d+)%/.exec(smallOf(b)) || [])[1]));
    ok(scores.every((n) => n >= 0 && n <= 100),
      '评分都落在 0~100，实际 ' + scores.join(', '));
    ok(wins.every((n) => n >= 10 && n <= 88),
      '胜率估计都落在 10%~88%，实际 ' + wins.join('% '));
    ok(new Set(scores).size >= 2,
      '同一手牌下不同策略的评分有区分度，实际 ' + scores.join(' / '));

    ok(btns.filter((b) => b.querySelector('.krec')).length === 1,
      '恰好一个策略挂「推荐」标，实际 ' + btns.filter((b) => b.querySelector('.krec')).length);

    // 点第 1 个策略 → 一次性选中 8 张、确认按钮可用、按钮高亮
    stratsNow()[0].click();
    await sleep(25);
    const sel1 = selectedKittyIds();
    ok(sel1.length === 8, '点策略按钮 → 选中 8 张牌，实际 ' + sel1.length);
    ok($('btnKittyConfirm').disabled === false, '选满 8 张后「确认扣牌」按钮可用');
    ok(/评分\s*\d+/.test($('kittyHint').textContent),
      '提示行回显该策略的评分与胜率，实际：' + $('kittyHint').textContent);
    ok(stratsNow().some((b) => b.classList.contains('on')),
      '被套用的策略按钮高亮为当前选择');

    // 换第 2 个策略 → 高亮跟着走，仍是 8 张
    stratsNow()[1].click();
    await sleep(25);
    const sel2 = selectedKittyIds();
    ok(sel2.length === 8, '换一个策略后仍选中 8 张，实际 ' + sel2.length);
    const onIdx = stratsNow().map((b) => (b.classList.contains('on') ? b.getAttribute('data-kstrat') : null))
      .filter((v) => v !== null);
    ok(onIdx.includes('1'), '高亮跟随当前套用的策略，实际高亮 index=' + onIdx.join(','));
    const same = sel1.join(',') === sel2.join(',');
    console.log('    扣牌评估：' + names.join(' / ') + ' → 评分 ' + scores.join(' / ') +
      ' · 胜率估 ' + wins.join('% / ') + '%；前两种策略扣的牌' + (same ? '相同' : '不同'));

    // 交给「推荐扣牌」，保持后续断言（底牌含分）不受影响
    const a = $('btnKittyAuto'); if (a) a.click();
    await sleep(20);
  }

  while (Date.now() < deadline && !gotHint) {
    if (visible('modalDeclare')) {
      if (!declareSeen) { declareSeen = true; declareText = $('declareBody').textContent; }
      const b = $('btnPassDeclare'); if (b) b.click(); await sleep(40); continue;
    }
    if (visible('modalKitty')) {
      if (!kittyEvalDone) { kittyEvalDone = true; await checkKittyEval(); }
      const a = $('btnKittyAuto'); if (a) a.click();
      await sleep(20);
      const c = $('btnKittyConfirm'); if (c) c.click();
      await sleep(40); continue;
    }
    if (visible('modalResult')) { const n = $('btnNextRound'); if (n) n.click(); await sleep(60); continue; }
    if ($('btnHint')) { gotHint = true; break; }
    await sleep(60);
  }
  ok(gotHint, '已进入人类出牌回合（出现“推荐出牌”按钮）');
  ok(kittyEvalDone, '扣底弹窗出现过，扣牌评估已实际检验');

  /* ---------- 每局第一个出牌的必须是坐庄人 ---------- */
  const slotsEmpty = ['slot0', 'slot1', 'slot2', 'slot3'].every((id) => {
    const e = $(id); return !e || e.children.length === 0;
  });
  ok(slotsEmpty, '首出 = 坐庄人：轮到你出牌时桌面还一张牌都没有（你是本局第一个出牌的）');

  /* ---------- 状态条药丸：完整版 / 缩减版 + chipRoom 点击重连 ---------- */
  section('状态条药丸缩减版 + chipRoom 点击重连');
  {
    const S = win.ShuangShengApp;
    const g = (id) => (($(id) || {}).textContent || '').replace(/\s+/g, ' ').trim();
    ok(!!S && typeof S.setStatusCompact === 'function',
      '暴露了 setStatusCompact（状态条完整 / 缩减切换）');
    ok(typeof S.layoutMobilePortrait === 'function' && typeof S.layoutStatusbar === 'function',
      '暴露 layoutStatusbar / layoutMobilePortrait（状态条换行 + 手机竖屏铺满）');
    // jsdom 量不到宽度 → 默认完整版
    ok(S.G.sbCompact === false && g('chipRound') === '第 ' + S.G.roundNo + ' 局',
      '默认完整版：chipRound = 「' + g('chipRound') + '」');
    S.setStatusCompact(true);
    ok(g('chipRound') === '局' + S.G.roundNo, '缩减：chipRound → ' + g('chipRound'));
    ok(/^(主[♠♥♦♣]|无主)$/.test(g('chipTrump')), '缩减：chipTrump → ' + g('chipTrump'));
    ok(/^级/.test(g('chipLevel')), '缩减：chipLevel → ' + g('chipLevel'));
    ok(/^庄/.test(g('chipDefending')), '缩减：chipDefending → ' + g('chipDefending'));
    ok(g('chipPhase') === '出', '缩减：chipPhase 出牌 → ' + g('chipPhase'));
    ok(g('chipTurn') === '到你', '缩减：chipTurn 轮到：你 → ' + g('chipTurn'));
    ok($('chipRoom').hidden === true, '单机模式（G.online=false）chipRoom 药丸不显示');
    ok(/^记\d+\/108$/.test(g('chipCounter')), '缩减：chipCounter → ' + g('chipCounter'));
    ok(/^(前\d+轮|全部)$/.test(g('chipRecentTop')), '缩减：chipRecentTop → ' + g('chipRecentTop'));
    ok(/^分\d+:\d+$/.test(g('chipScore')), '缩减：chipScore → ' + g('chipScore'));

    // 房间药丸：断线缩减 / 自动重连失败 / 已连接
    S.onNetStatus('连接中断，15 秒后重连…', true); S.setStatusCompact(true);
    ok(g('chipRoom') === '断·15秒重连' && $('chipRoom').classList.contains('off'),
      '缩减：chipRoom 断线 → ' + g('chipRoom'));
    S.onNetStatus('自动重连失败，点击重连', true); S.setStatusCompact(true);
    ok(g('chipRoom') === '断·点击重连', '缩减：chipRoom 重连失败 → ' + g('chipRoom'));
    S.G.netRoomCode = '吉祥';
    S.onNetStatus('已连接房间 吉祥', false); S.setStatusCompact(true);
    ok(g('chipRoom') === '🌐吉祥', '缩减：chipRoom 已连接 → ' + g('chipRoom'));

    /* 房间药丸缩减版 = **房名 · 当前玩家名**（看客也用自己的名字，与完整版一致）：
       完整版是「🌐 房名 · 身份/座位 · 名字」三段 → 缩减版取首段房名 + 末段名字。 */
    S.G.netRoomCode = '禄晨';
    S.onNetStatus('🌐 禄晨 · 你坐东方 · 画冬', false); S.setStatusCompact(true);
    ok(g('chipRoom') === '禄晨·画冬', '缩减：chipRoom 玩家 → 房名·玩家名 = ' + g('chipRoom'));
    S.onNetStatus('🌐 禄晨 · 👁 看客 · 画冬', false); S.setStatusCompact(true);
    ok(g('chipRoom') === '禄晨·画冬', '缩减：chipRoom 看客 → 房名·看客自己的名字 = ' + g('chipRoom'));
    S.onNetStatus('🌐 禄晨 · 👁 看客', false); S.setStatusCompact(true);
    ok(g('chipRoom') === '禄晨', '缩减：chipRoom 只有两段（还没拿到名字）→ 只留房名 = ' + g('chipRoom'));
    S.G.netRoomCode = '吉祥';
    ok(/var myName = \(snap\.me && snap\.me\.name\) \|\| '';/.test(appSrc0) &&
       /'👁 看客' \+ \(myName \? ' · ' \+ myName : ''\)/.test(appSrc0),
      '完整版房间药丸：看客也带上自己的名字 → 「🌐 房名 · 👁 看客 · 名字」（与玩家版同构）');

    // 切回完整版
    S.setStatusCompact(false);
    ok(g('chipRound') === '第 ' + S.G.roundNo + ' 局' && g('chipPhase') === '出牌' &&
       /^记牌 · 已出 \d+\/108$/.test(g('chipCounter')) && /^得分 \d+ : \d+$/.test(g('chipScore')) &&
       (/^主牌 /.test(g('chipTrump')) || /^主牌/.test(g('chipTrump'))) &&
       (($('recentNTop') || {}).textContent || '').trim() === '· 2 轮',
      '切回完整版：' + g('chipRound') + ' / ' + g('chipPhase') + ' / ' + g('chipCounter') + ' / ' + g('chipScore'));

    // 点击 chipRoom：自动重连失败 → 按原房间重新连接（Net.reconnect）
    {
      const Net = win.ShuangShengNet;
      let called = 0;
      const orig = Net.reconnect;
      Net.reconnect = function () { called++; return true; };
      S.onNetStatus('已连接房间 吉祥', false);
      $('chipRoom').click();
      const c0 = called;
      S.G.online = true; Net.online = true;
      Net.state = { code: '吉祥', token: 't', name: 'x' };
      Net._reconnectFailed = true;
      S.onNetStatus('自动重连失败，点击重连', true); S.setStatusCompact(false);
      const onlineShown = $('chipRoom').hidden === false;
      const hasCls = $('chipRoom').classList.contains('reconnect');
      $('chipRoom').click();
      const c1 = called;
      // 清理
      S.G.online = false; Net.online = false; Net._reconnectFailed = false;
      Net.state = { code: null, token: null, name: null };
      S.onNetStatus('', false); S.setStatusCompact(false);
      Net.reconnect = orig;
      ok(c0 === 0, '离线 / 正常状态点 chipRoom 不触发重连');
      ok(onlineShown, '在线模式（G.online=true）chipRoom 药丸显示出来');
      ok(hasCls && c1 === 1, '自动重连失败时 chipRoom 可点，点它 → 按原房间重新连接');
    }

    // net.js：自动重连试满次数 → 判失败并停自动重试；Net.reconnect() 清零重来
    {
      const Net = win.ShuangShengNet;
      const oOnStatus = Net.onStatus, oConnect = Net.connect, oOnline = Net.online, oState = Net.state;
      const log = [];
      let connects = 0;
      Net.onStatus = function (t, e) { log.push(t + '|' + !!e); };
      Net.connect = function () { connects++; };
      Net.online = true; Net.state = { code: '吉祥', token: 't' };
      if (Net._retryTimer) { win.clearTimeout(Net._retryTimer); Net._retryTimer = null; }
      Net._retry = Net.RECONNECT_MAX; Net._reconnectFailed = false;
      Net._scheduleReconnect();
      ok(Net._reconnectFailed === true && !Net._retryTimer &&
         /自动重连失败/.test(log[log.length - 1] || ''),
        '自动重连试满 ' + Net.RECONNECT_MAX + ' 次 → 判定失败、停止自动重试：' + (log[log.length - 1] || ''));
      const okRc = Net.reconnect();
      ok(okRc === true && Net._reconnectFailed === false && Net._retry === 0 && connects === 1 &&
         /重连中/.test(log[log.length - 1] || ''),
        'Net.reconnect() 用原房间（code+token）立刻重连、重连计数清零：' + (log[log.length - 1] || ''));
      Net.onStatus = oOnStatus; Net.connect = oConnect; Net.online = oOnline; Net.state = oState;
      Net._reconnectFailed = false; Net._retry = 0;
    }
  }

  /* ---------- 记牌：只有你作为庄家真的拿到底牌时才标注 ----------
     入口已从右栏 #btnCounter 改成状态条 #chipCounter（打开的仍是同一个 #modalCounter） */
  {
    const cb = $('chipCounter');
    if (cb) cb.click();
    await sleep(30);
    const sumEl = $('counterBody') && $('counterBody').querySelector('.cnt-summary');
    const mm = /底牌\s*(\d+)/.exec((sumEl || {}).textContent || '');
    ok(!!mm && +mm[1] === 8,
      '你作为庄家拿到底牌 → 记牌器把 8 张底牌标成「底牌」，实际 ' + (mm ? mm[1] : '无'));
    if (visible('modalCounter')) {
      const c = doc.querySelector('[data-close="modalCounter"]'); if (c) c.click(); await sleep(20);
    }
  }

  /* ---------- 记牌底牌标注：标注与说明文字**必须同源** ----------
     原来这里和说明文字各写一份判定，说明那份漏了「看客」和 discarded 检查 →
     看客会「格子标着底牌、下面却写着不标注」自相矛盾。 */
  {
    const appSrc = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
    ok(/if \(seesKitty\(r\)\)/.test(appSrc) && /var sawKitty = seesKitty\(r\)/.test(appSrc),
      '记牌器的底牌标注与说明文字共用 seesKitty()，不再各写一份判定');
    ok(/function seesKitty\(r\) \{[\s\S]{0,220}?humanSeats\(\)\.indexOf\(r\.kittySeat\(\)\)/.test(appSrc),
      'seesKitty 以庄家座位为准 —— 只有庄家才标注（看客按你的口径保留）');
    /* 「看底牌」按钮 + #modalSpecKitty 底牌弹窗已按需求隐藏下线：
       页面里不再有这两个节点，样式规则也一并删掉（不是留着 display:none） */
    const idxSrc = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    ok(!/id="btnSpecKitty"/.test(idxSrc) && !/id="modalSpecKitty"/.test(idxSrc),
      '「看底牌」按钮 #btnSpecKitty 与底牌弹窗 #modalSpecKitty 已从页面移除');
    ok(!/id="specKitty"/.test(idxSrc) && !/id="specKittyCount"/.test(idxSrc),
      '弹窗里的 #specKitty 与张数提示 #specKittyCount 一并移除');
    ok(!/\.spec-actions\s*\{/.test(css) && !/\.spec-kitty\s*\{/.test(css),
      '「看底牌」按钮行 .spec-actions 与底牌块 .spec-kitty 的样式规则已移除');
    ok(!/is-trump[^}]*var\(--accent\)/.test(css) && /\.card\.is-trump::after[^}]*var\(--red\)/.test(css),
      '主牌（is-trump）边框用红色 var(--red)，不再是琥珀色 var(--accent)');
    /* 叠放时成对/拖拉机卡（.card.grp）必须不透明 ——
       原来把背景写成全透明渐变，.hand.hand-stack 叠放时后一张牌会透出底下的牌框与文字（“透视”） */
    const grpRule = (css.match(/\.card\.grp\s*\{[^}]*\}/) || [''])[0];
    ok(/background:\s*var\(--surface\)/.test(grpRule) &&
       !/rgba\([^)]*,\s*0\)/.test(grpRule),
      '.card.grp 保持不透明底色 var(--surface)（叠放时不透出底下的牌框/文字）');
    ok(!/\.hand\.hand-stack[^{]*\{[^}]*background:\s*transparent/.test(css),
      '叠放模式没有再给牌加透明底色');
  }
  if (!gotHint) { console.log('\nFAILED ' + fail + '/' + (pass + fail)); process.exit(1); }

  /* ---------- 出牌评估：六个托管策略 + 评分/胜率 + 一键选牌 ---------- */
  section('出牌评估');
  {
    const panel = $('playEval');
    ok(!!panel, '操作栏上方有出牌评估面板 #playEval');
    ok(!!panel && !panel.hidden, '轮到你出牌时面板可见');
    const head = panel ? ((panel.querySelector('.pev-head') || {}).textContent || '') : '';
    ok(/出牌评估/.test(head), '面板标题含「出牌评估」，实际：' + head);
    ok(/6 种策略/.test(head), '面板标题标明「6 种策略」（与托管的六个策略一致），实际：' + head);
    ok(/记牌分析/.test(head), '真人玩家 → 面板标出「记牌分析」，实际：' + head);

    const chips = panel ? [...panel.querySelectorAll('.pstrat')] : [];
    ok(chips.length >= 3, '首出局面至少给出 3 个出牌策略按钮，实际 ' + chips.length);
    ok(chips.every((b) => /评分\s*\d+/.test(b.textContent) && /胜率\s*\d+%/.test(b.textContent)),
      '每个策略按钮都带「评分」与「胜率估计」');
    ok(chips.every((b) => !!b.querySelector('.type-tag')), '每个策略按钮都带牌型标签');
    ok(panel.querySelectorAll('.pstrat.best').length === 1, '恰好一个最高分档（.best）');
    ok(panel.querySelectorAll('.pstrat .prec').length === 1, '恰好一个「推荐」徽标');
    ok(chips[0] && /推荐/.test(chips[0].textContent), '「推荐」徽标挂在评分最高的那一组上');
    ok(panel.querySelectorAll('.pstrat.on').length === 0, '刚进入回合时还没点选任何策略');

    // 点第 2 个策略 → 自动选好那手牌并高亮
    if (chips.length >= 2) {
      chips[1].click();
      await sleep(25);
      const panel2 = $('playEval');
      const onEl = panel2 ? panel2.querySelector('.pstrat.on') : null;
      ok(!!onEl, '点策略按钮后该按钮高亮（.pstrat.on）');
      const selN = doc.querySelectorAll('#hand0 .card.selected').length;
      ok(selN >= 1, '点策略按钮 → 手牌里自动选中那手牌，实际选中 ' + selN + ' 张');
      const onTxt = onEl ? (onEl.querySelector('small') || {}).textContent || '' : '';
      ok(/评分\s*\d+/.test(onTxt) && /胜率\s*\d+%/.test(onTxt),
        '被点中的按钮仍显示评分与胜率：' + onTxt);
    }

    // 「推荐出牌」= 直接选中评分最高的那一组
    ok(clickId('btnClear'), '点“清空”');
    await sleep(25);
    const pCleared = $('playEval');
    ok(!!pCleared && pCleared.querySelectorAll('.pstrat.on').length === 0, '清空后策略高亮也一并清掉');
    ok(clickId('btnHint'), '点「推荐出牌」');
    await sleep(30);
    const p3 = $('playEval');
    const best3 = p3 ? p3.querySelector('.pstrat.best') : null;
    ok(!!best3 && best3.classList.contains('on'), '「推荐出牌」= 选中评分最高的那一组');
    const nSel3 = doc.querySelectorAll('#hand0 .card.selected').length;
    ok(nSel3 >= 1, '「推荐出牌」后手牌已选中 ' + nSel3 + ' 张');
  }

  // 1) 推荐出牌（先清空，把「出法轮换」归零到评分最高那一手，再点一次）
  ok(clickId('btnClear'), '点“清空”（把出法轮换归零）');
  await sleep(25);
  $('btnHint').click();
  await sleep(30);
  const rec = doc.querySelector('#actionbar .recommend');
  ok(!!rec, '操作栏出现推荐说明');
  const recText = rec ? rec.textContent : '';
  ok(/^推荐：/.test(recText), '推荐文案以「推荐：」开头：' + recText);
  ok(/单张|对子|拖拉机/.test(recText), '推荐文案含牌型：' + recText);
  ok(doc.querySelectorAll('#actionbar .type-tag').length >= 1, '操作栏出现牌型标签 .type-tag');
  ok(!!doc.querySelector('#actionbar .type-tag.tt-single, #actionbar .type-tag.tt-pair, #actionbar .type-tag.tt-tractor'),
    '牌型标签为有效类型之一');
  const selTag = doc.querySelector('#actionbar .hint .type-tag');
  ok(!!selTag && /已选/.test(selTag.parentNode.textContent), '已选牌处也显示牌型标签');

  /* ---- 多次点「推荐出牌」→ 在不同「出法」之间轮换（评估面板被隐藏时的唯一入口） ---- */
  {
    const nG = doc.querySelectorAll('#playEval .pstrat').length;
    ok(nG >= 2, '出牌评估至少给出 2 种「出法」可轮换，实际 ' + nG);
    const Sv = win.ShuangShengApp;
    ok(Sv.G.playEvalSel === 0, '第一次点「推荐出牌」= 评分最高的第 0 种出法');
    const seen = [Sv.G.playEvalSel];
    for (let k = 1; k < nG; k++) {
      ok(clickId('btnHint'), '再点一次「推荐出牌」（第 ' + (k + 1) + ' 下）');
      await sleep(20);
      seen.push(Sv.G.playEvalSel);
    }
    ok(seen.join(',') === Array.from({ length: nG }, (_, i) => String(i)).join(','),
      '逐次点「推荐出牌」在各「出法」间依次轮换：' + seen.join(' → '));
    ok(clickId('btnHint'), '点满一圈再点一下');
    await sleep(20);
    ok(Sv.G.playEvalSel === 0, '换完一圈回到评分最高的出法');
    ok(doc.querySelectorAll('#playEval .pstrat.on').length === 1,
      '每次轮换后仍恰好一个出法高亮');

    /* ---- 三级缩减：完整 / 缩减两套文案都在 DOM 里，靠 body 上的等级类切 ---- */
    const first = doc.querySelector('#playEval .pstrat');
    ok(!!first && !!first.querySelector('small.pev-full') && !!first.querySelector('small.pev-short'),
      '每个出法按钮同时带完整版 .pev-full 与缩减版 .pev-short 文案');
    ok(!!first && /评分\s*\d+/.test((first.querySelector('small.pev-full') || {}).textContent || '') &&
      /·胜\d+$/.test(((first.querySelector('small.pev-short') || {}).textContent || '').trim()),
      '缩减版只剩「牌面 · 胜NN」：' + ((first && first.querySelector('small.pev-short') || {}).textContent || ''));
    const hintBtn = $('btnHint');
    ok(!!hintBtn && !!hintBtn.querySelector('.lbl-full') && !!hintBtn.querySelector('.lbl-short') &&
      (hintBtn.querySelector('.lbl-short') || {}).textContent === '推荐',
      '「推荐出牌」按钮同时带完整 .lbl-full 与缩减 .lbl-short（「推荐」）');

    // 强制定级 / 实测
    ok(typeof Sv.setPevLevel === 'function' && typeof Sv.layoutPevBar === 'function' &&
      typeof Sv.pevFits === 'function',
      '暴露 setPevLevel / layoutPevBar / pevFits');
    Sv.setPevLevel(2);
    ok(win.document.body.classList.contains('pev-l2') && Sv.G.pevLevel === 2,
      'setPevLevel(2) → body 挂 pev-l2（CSS 换成缩减版）');
    Sv.setPevLevel(0);
    ok(!win.document.body.classList.contains('pev-l2') && Sv.G.pevLevel === 0,
      'setPevLevel(0) → 摘掉等级类，回到完整版');
    // jsdom 量不出溢出（clientWidth / scrollHeight 全是 0）→ layoutPevBar 判为放得下
    Sv.layoutPevBar();
    ok(Sv.G.pevLevel === 0 && !win.document.body.classList.contains('pev-l1') &&
      !win.document.body.classList.contains('pev-l2') && !win.document.body.classList.contains('pev-l3'),
      'layoutPevBar 在量不出溢出时停在第 0 级完整版，实际 pevLevel=' + Sv.G.pevLevel);
    /* 移动端只许缩减版：把窗口改窄（≤760px）→ 起点就是第 2 级、永不回到 0 / 1；
       改回宽屏 → 又是完整版。innerHeight 一并调小，避免 layoutMobilePortrait
       误进竖屏模式去写手牌区行内高度（改回去后会清掉，但没必要绕这一圈）。 */
    const oldIW = win.innerWidth, oldIH = win.innerHeight;
    win.innerWidth = 400; win.innerHeight = 300;
    Sv.layoutPevBar();
    ok(Sv.G.pevLevel === 2 && win.document.body.classList.contains('pev-l2'),
      '窄屏（innerWidth 400 ≤ 760）layoutPevBar 直接停在第 2 级缩减版，实际 pevLevel=' + Sv.G.pevLevel);
    win.innerWidth = oldIW; win.innerHeight = oldIH;
    Sv.layoutPevBar();
    ok(Sv.G.pevLevel === 0,
      '改回宽屏后回到第 0 级完整版，实际 pevLevel=' + Sv.G.pevLevel);

    /* ---- 统一布局模式 × 降级分级：五类形态 + L0–L3（纯函数 + body 属性） ---- */
    section('统一布局模式与 L0–L3 分级');
    ok(typeof Sv.computeLayout === 'function' && typeof Sv.refreshLayoutMode === 'function' &&
      typeof Sv.layoutInfo === 'function' && typeof Sv.detectLayout === 'function',
      '暴露 computeLayout / detectLayout / refreshLayoutMode / layoutInfo 调试钩子');
    {
      const pcBig = Sv.computeLayout(1440, 900, { touch: false });
      const pcSmallW = Sv.computeLayout(1024, 768, { touch: false });
      const pcSmallH = Sv.computeLayout(1440, 650, { touch: false });
      ok(pcBig.mode === 'pc' && pcBig.tier === 0 && pcBig.tierName === 'L0',
        'PC 大屏 1440×900 → pc / L0 完整');
      ok(pcSmallW.mode === 'pc' && pcSmallW.tier === 1 &&
         pcSmallH.mode === 'pc' && pcSmallH.tier === 1,
        'PC 紧凑档：1024×768（宽 ≤1199）与 1440×650（高 <700）→ L1');
      const padBig = Sv.computeLayout(1280, 800, { touch: true });
      const padPortrait = Sv.computeLayout(768, 1024, { touch: true });
      const padSmall = Sv.computeLayout(600, 800, { touch: true });
      ok(padBig.mode === 'pad-landscape' && padBig.tier === 0 &&
         padPortrait.mode === 'pad-portrait' && padPortrait.tier === 0,
        '粗指针大 PAD：1280×800 → pad-landscape/L0，768×1024 → pad-portrait/L0');
      ok(padSmall.mode === 'pad-portrait' && padSmall.tier === 1,
        '小 PAD 600×800 → pad-portrait/L1 紧凑');
      const phP = Sv.computeLayout(390, 844, { touch: true });
      const phL = Sv.computeLayout(844, 390, { touch: true });
      const phWideL = Sv.computeLayout(932, 430, { touch: true });
      ok(phP.mode === 'phone-portrait' && phP.tier === 2 && phP.tierName === 'L2' &&
         phL.mode === 'phone-landscape' && phL.tier === 2,
        '手机横竖屏按短边 ≤500 识别：390×844 → phone-portrait/L2，844×390 → phone-landscape/L2');
      ok(phWideL.mode === 'phone-landscape' && phWideL.device === 'phone',
        '932px 宽横屏手机（旧 w≤760 会漏判）→ phone-landscape，短边 430 ≤500');
      const phShort = Sv.computeLayout(844, 320, { touch: true });
      const phXl = Sv.computeLayout(390, 844, { touch: true, fontSize: 'xl' });
      const phTwo = Sv.computeLayout(350, 760, { touch: true, partnerHuman: true });
      ok(phShort.tier === 3 && phXl.tier === 3 && phTwo.tier === 3,
        'L3 极限档：横屏可视高 <340 / 特大字号 / 窄屏双人同屏');
    }
    {
      const bd = win.document.body;
      win.innerWidth = 390; win.innerHeight = 844;
      Sv.refreshLayoutMode();
      ok(bd.getAttribute('data-layout') === 'phone-portrait' && bd.getAttribute('data-tier') === 'L2' &&
         bd.classList.contains('layout-phone-portrait') && bd.classList.contains('tier-l2'),
        'body 写入 data-layout=phone-portrait / data-tier=L2 与对应 class');
      win.innerWidth = 844; win.innerHeight = 320;
      Sv.refreshLayoutMode();
      ok(bd.getAttribute('data-layout') === 'phone-landscape' && bd.getAttribute('data-tier') === 'L3' &&
         bd.classList.contains('tier-l3') && Sv.G.layout.landscape && Sv.G.layout.phone,
        '844×320 → body data-layout=phone-landscape / data-tier=L3');
      Sv.layoutPevBar();
      ok(Sv.G.pevLevel === 2, '手机横屏宽 844 >760 仍走缩减版：pevNarrow() 统一按 phone 判定，pevLevel=' + Sv.G.pevLevel);
      /* 状态带强制单行缩减：模拟 statusbar 有宽度（jsdom 默认 clientWidth=0 会直接 return） */
      win.innerWidth = 390; win.innerHeight = 844;
      Sv.refreshLayoutMode();
      const sbEl = $('statusbar');
      Object.defineProperty(sbEl, 'clientWidth', { configurable: true, value: 360 });
      Sv.setStatusCompact(false);
      Sv.layoutStatusbar();
      ok(Sv.G.sbCompact === true && /^局\d+$/.test((($('chipRound') || {}).textContent || '')),
        '手机 L2 状态带强制切换为单行缩减文案（第 N 局 → 局N）');
      delete sbEl.clientWidth;
      win.innerWidth = oldIW; win.innerHeight = oldIH;
      Sv.refreshLayoutMode();
      Sv.setStatusCompact(false);
      Sv.layoutPevBar();
      ok(Sv.G.sbCompact === false && bd.getAttribute('data-layout') === 'pc' &&
         bd.getAttribute('data-tier') === Sv.computeLayout(oldIW, oldIH, { touch: false }).tierName,
        '改回原视口后恢复 pc 与非强制缩减的状态带（tier 按当前尺寸重算）');
    }
  }

  // 每次点击后 DOM 会重绘，必须按 id / data-card-id 重新取元素
  function clickId(id) {
    const e = doc.getElementById(id);
    if (!e) return false;
    e.click();
    return true;
  }
  function clickCard(id) {
    const el = doc.querySelector('#hand0 .card[data-card-id="' + String(id).replace(/"/g, '\\"') + '"]');
    if (!el) return false;
    el.click();
    return true;
  }
  const ids = (sel) => [...doc.querySelectorAll(sel)].map((e) => e.getAttribute('data-card-id'));

  // 2) 手动选中一副对子 → 应显示「对子」标签
  ok(clickId('btnClear'), '点“清空”');
  await sleep(20);
  ok(doc.querySelectorAll('#actionbar .type-tag').length === 0, '清空后无牌型标签');

  const pairIds = ids('#hand0 .card.is-pair').slice(0, 2);
  ok(pairIds.length === 2, '取到 2 张成对牌');
  ok(clickCard(pairIds[0]), '点选第 1 张成对牌');
  await sleep(20);
  ok(clickCard(pairIds[1]), '点选第 2 张成对牌');
  await sleep(20);
  let tag = doc.querySelector('#actionbar .hint .type-tag');
  ok(!!tag && tag.classList.contains('tt-pair') && tag.textContent.indexOf('对子') === 0,
    '选中一对 → 标签「对子」，实际 ' + (tag ? tag.className + ' ' + tag.textContent : '无'));

  // 3) 手动选中一副拖拉机 → 应显示「拖拉机 2连对」标签
  ok(clickId('btnClear'), '点“清空”');
  await sleep(20);
  const tracIds = ids('#hand0 .card.is-tractor').slice(0, 4);
  if (tracIds.length === 4) {
    for (const id of tracIds) { clickCard(id); await sleep(15); }
    tag = doc.querySelector('#actionbar .hint .type-tag');
    ok(!!tag && tag.classList.contains('tt-tractor') && tag.textContent.indexOf('拖拉机') === 0,
      '选中 4 张连对 → 标签「拖拉机 2连对」，实际 ' +
      (tag ? tag.className + ' ' + tag.textContent : '无'));
  } else {
    ok(false, '未找到 4 张拖拉机牌');
  }

  // 4) 不成牌型（或恰好凑成对）
  ok(clickId('btnClear'), '点“清空”');
  await sleep(20);
  const oddIds = ids('#hand0 .card').slice(0, 2);
  for (const id of oddIds) { clickCard(id); await sleep(15); }
  tag = doc.querySelector('#actionbar .hint .type-tag');
  const isOdd = !!tag && tag.classList.contains('tt-none');
  const isPairOrTrac = !!tag && (tag.classList.contains('tt-pair') || tag.classList.contains('tt-tractor'));
  ok(isOdd || isPairOrTrac, '两张随机牌 → 要么「不成牌型」要么恰好成对，实际 ' +
    (tag ? tag.className + ' ' + tag.textContent : '无'));

  /* ---------- 第 2 步：统一信息抽屉 / 横屏评估覆盖层 / 手机竖屏两行手牌 ---------- */
  section('第 2 步：信息抽屉 / 横屏推荐▾ / 竖屏手牌两行');
  {
    const Sv2 = win.ShuangShengApp;
    const oldIW = win.innerWidth, oldIH = win.innerHeight;

    // ① 状态条「主牌」按钮 → 统一「本局信息」抽屉
    ok(!!$('chipTrump') && $('chipTrump').tagName === 'BUTTON' &&
       $('chipTrump').classList.contains('chip-btn') && $('chipTrump').classList.contains('chip-info'),
      '状态条主牌药丸改为可点的 <button>（.chip-btn.chip-info）');
    $('chipTrump').click();
    await sleep(20);
    ok(!$('infoDrawer').classList.contains('hidden') &&
       !$('infoDrawerBackdrop').classList.contains('hidden') &&
       Sv2.G.infoOpen === true,
      '点主牌药丸 → 统一「本局信息」抽屉与遮罩打开');
    const infoTxt = ($('infoDrawerBody') || {}).textContent || '';
    ok(/当前定主/.test(infoTxt) && /本局得分/.test(infoTxt) &&
       /对局概况/.test(infoTxt) && /本房人员/.test(infoTxt),
      '抽屉内容含：当前定主 / 本局得分 / 对局概况 / 本房人员');
    ok(/第\s*\d+\s*局/.test(infoTxt) && /单机模式/.test(infoTxt) && /级牌/.test(infoTxt),
      '对局概况列出局数 / 主牌 / 级牌 / 房间（单机模式）');
    ok(!!$('infoBtnCounter') && !!$('infoBtnRecent') && !!$('infoBtnScore'),
      '抽屉内保留记牌器 / 前几轮出牌 / 本局得分三个入口');
    $('btnInfoDrawerClose').click();
    ok($('infoDrawer').classList.contains('hidden') && Sv2.G.infoOpen === false,
      '点关闭按钮收起抽屉并复位 G.infoOpen');
    $('chipTrump').click();
    $('infoDrawerBackdrop').click();
    ok($('infoDrawer').classList.contains('hidden') &&
       $('infoDrawerBackdrop').classList.contains('hidden'),
      '点遮罩也能收起抽屉');
    $('chipTrump').click(); $('infoBtnCounter').click();
    ok($('infoDrawer').classList.contains('hidden') && !$('modalCounter').classList.contains('hidden'),
      '抽屉内「记牌器」→ 关抽屉并打开原 #modalCounter');
    doc.querySelector('[data-close="modalCounter"]').click();
    $('chipTrump').click(); $('infoBtnRecent').click();
    ok($('infoDrawer').classList.contains('hidden') && !$('modalRecent').classList.contains('hidden'),
      '抽屉内「前几轮出牌」→ 关抽屉并打开原 #modalRecent');
    doc.querySelector('[data-close="modalRecent"]').click();
    $('chipTrump').click(); $('infoBtnScore').click();
    ok($('infoDrawer').classList.contains('hidden') && !$('modalLiveScore').classList.contains('hidden'),
      '抽屉内「本局得分」→ 关抽屉并打开原 #modalLiveScore');
    doc.querySelector('[data-close="modalLiveScore"]').click();

    // ② 手机横屏「推荐▾」出牌评估覆盖层
    win.innerWidth = 844; win.innerHeight = 390;
    Sv2.refreshLayoutMode();
    ok(doc.body.getAttribute('data-layout') === 'phone-landscape',
      '视口改到 844×390 → body data-layout=phone-landscape');
    Sv2.layoutPevBar();
    const evBtn = $('btnEvalToggle');
    ok(!!evBtn && !!$('playEval') && !$('playEval').hidden && !evBtn.hidden,
      '横屏有出牌评估时显示「推荐▾」切换按钮');
    ok(evBtn.getAttribute('aria-expanded') === 'false' &&
       !doc.body.classList.contains('eval-open') && Sv2.G.evalOpen === false,
      '评估覆盖层默认收起：aria-expanded=false、body 无 eval-open');
    evBtn.click();
    ok(Sv2.G.evalOpen === true && doc.body.classList.contains('eval-open') &&
       evBtn.getAttribute('aria-expanded') === 'true',
      '点「推荐▾」→ body.eval-open 展开覆盖层并更新 aria-expanded');
    evBtn.click();
    ok(Sv2.G.evalOpen === false && !doc.body.classList.contains('eval-open') &&
       evBtn.getAttribute('aria-expanded') === 'false',
      '再点「推荐▾」→ 收起覆盖层');

    // ③ 手机竖屏：牌多时手牌自动折两行（单行放不下 desired 步长）
    win.innerWidth = 390; win.innerHeight = 844;
    Sv2.refreshLayoutMode();
    ok(doc.body.getAttribute('data-layout') === 'phone-portrait',
      '视口改到 390×844 → body data-layout=phone-portrait');
    const h0 = $('hand0');
    const h0Cards = [...h0.querySelectorAll('.card')];
    ok(h0Cards.length > 6, '当前手牌张数 > 6（' + h0Cards.length + ' 张）');
    Object.defineProperty(h0, 'clientWidth', { configurable: true, value: 374 });
    const origRect = h0Cards[0].getBoundingClientRect;
    h0Cards[0].getBoundingClientRect = () => ({ width: 46, height: 66, top: 0, left: 0, right: 46, bottom: 66 });
    Sv2.layoutMobilePortrait();
    ok(h0.classList.contains('hand-two-row') && h0.classList.contains('hand-stack'),
      '手机竖屏牌多单行放不下 → 手牌挂 hand-two-row（自动折两行）');
    const twoCols = h0.style.gridTemplateColumns.trim().split(/\s+/).length;
    ok(twoCols === Math.ceil(h0Cards.length / 2),
      '两行列数 = ceil(n/2)：' + twoCols + ' 列（' + h0Cards.length + ' 张）');
    delete h0.clientWidth;
    h0Cards[0].getBoundingClientRect = origRect;
    h0.classList.remove('hand-two-row', 'hand-stack');
    h0.style.gridTemplateColumns = '';
    h0Cards.forEach((c) => { c.style.zIndex = ''; });

    // 恢复 PC 视口与本局评估等级
    win.innerWidth = oldIW; win.innerHeight = oldIH;
    Sv2.refreshLayoutMode();
    Sv2.layoutMobilePortrait();
    Sv2.layoutPevBar();
    ok(doc.body.getAttribute('data-layout') === 'pc' &&
       evBtn.hidden && !doc.body.classList.contains('eval-open'),
      '恢复 PC 视口后：「推荐▾」隐藏、eval-open 清除、布局回 pc');
  }

  /* ---------- 第 3 步：PAD 横竖屏 / 左栏开关 / Esc·F 键鼠交互 ---------- */
  section('第 3 步：PAD 布局 / 左栏开关 / Esc·F 键盘');
  {
    const Sv3 = win.ShuangShengApp;
    const oldIW3 = win.innerWidth, oldIH3 = win.innerHeight;
    const descTouch = Object.getOwnPropertyDescriptor(win.navigator, 'maxTouchPoints');
    const key = (k, opts) => {
      const ev = new win.KeyboardEvent('keydown', Object.assign({ key: k, bubbles: true, cancelable: true }, opts || {}));
      doc.body.dispatchEvent(ev);
      return ev;
    };

    // ① Esc：开信息抽屉 → Esc 关闭并同步 aria-expanded
    $('chipTrump').click();
    ok(!$('infoDrawer').classList.contains('hidden') && $('chipTrump').getAttribute('aria-expanded') === 'true',
      '打开信息抽屉：G.infoOpen=true、#chipTrump aria-expanded=true');
    key('Escape');
    ok($('infoDrawer').classList.contains('hidden') && Sv3.G.infoOpen === false &&
       $('chipTrump').getAttribute('aria-expanded') === 'false',
      'Esc 关闭信息抽屉，并复位 G.infoOpen 与 aria-expanded=false');

    // ② Esc：关闭非阻断弹窗（规则），且输入控件聚焦时不抢键
    $('btnRules').click();
    ok(!$('modalRules').classList.contains('hidden'), '打开规则弹窗（带 [data-close] 的非阻断弹窗）');
    key('Escape');
    ok($('modalRules').classList.contains('hidden'), 'Esc 关闭规则弹窗');
    $('btnSettings').click();
    const sel = $('partnerBot');
    const evIn = new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    sel.dispatchEvent(evIn);
    ok(!$('modalSettings').classList.contains('hidden') && evIn.defaultPrevented === false,
      '焦点在 <select>/<input> 里按 Esc 不抢键、不关设置弹窗');
    key('Escape');
    ok($('modalSettings').classList.contains('hidden'), '焦点不在输入控件时 Esc 关闭设置弹窗');

    // ③ Esc 不关闭阻断型流程弹窗（无 [data-close]）
    $('modalDeclare').classList.remove('hidden');
    key('Escape');
    ok(!$('modalDeclare').classList.contains('hidden'),
      '流程弹窗 #modalDeclare（无 [data-close]）不被 Esc 关闭');
    $('modalDeclare').classList.add('hidden');
    $('modalResult').classList.remove('hidden');
    key('Escape');
    ok(!$('modalResult').classList.contains('hidden'),
      '结算弹窗 #modalResult（无 [data-close]）不被 Esc 关闭');
    $('modalResult').classList.add('hidden');

    // ④ F 切换全屏（stub requestFullscreen），输入控件聚焦 / 带修饰键不触发
    const de = doc.documentElement;
    const oldReq = de.requestFullscreen;
    let fsCalls = 0;
    de.requestFullscreen = function () { fsCalls++; return Promise.resolve(); };
    Sv3.renderFullscreenBtn && Sv3.renderFullscreenBtn();
    key('f');
    ok(fsCalls === 1, '按 F 调用 requestFullscreen（全屏快捷键）');
    key('f', { ctrlKey: true });
    ok(fsCalls === 1, 'Ctrl+F 不触发全屏切换');
    sel.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'f', bubbles: true, cancelable: true }));
    ok(fsCalls === 1, '输入控件聚焦时按 F 不触发全屏');
    if (oldReq) de.requestFullscreen = oldReq; else delete de.requestFullscreen;

    // ⑤ PAD 横屏：左栏开关可收起 / 展开；评估「推荐▾」横条可开合
    if (!descTouch || Object.prototype.hasOwnProperty.call(descTouch, 'value')) {
      Object.defineProperty(win.navigator, 'maxTouchPoints', { configurable: true, value: 5 });
    } else {
      Object.defineProperty(win.navigator, 'maxTouchPoints', { configurable: true, get: () => 5 });
    }
    win.innerWidth = 1180; win.innerHeight = 820;
    Sv3.refreshLayoutMode();
    ok(doc.body.getAttribute('data-layout') === 'pad-landscape' &&
       doc.body.getAttribute('data-tier') === 'L0',
      '1180×820 粗指针 → pad-landscape / L0');
    const rail = $('btnRailToggle');
    ok(!!rail && !rail.hidden && rail.getAttribute('aria-expanded') === 'true' &&
       !doc.body.classList.contains('rail-collapsed'),
      'PAD 横屏显示左栏开关，默认展开（aria-expanded=true）');
    rail.click();
    ok(Sv3.G.railCollapsed === true && doc.body.classList.contains('rail-collapsed') &&
       rail.getAttribute('aria-expanded') === 'false' && /›/.test(rail.textContent),
      '点左栏开关 → body.rail-collapsed、aria-expanded=false、按钮文案切「› 信息」');
    rail.click();
    ok(Sv3.G.railCollapsed === false && !doc.body.classList.contains('rail-collapsed') &&
       rail.getAttribute('aria-expanded') === 'true',
      '再点左栏开关 → 恢复展开');
    Sv3.layoutPevBar();
    ok(!$('btnEvalToggle').hidden, 'PAD 横屏有出牌评估时也显示「推荐▾」切换按钮');
    $('btnEvalToggle').click();
    ok(Sv3.G.evalOpen === true && doc.body.classList.contains('eval-open'),
      'PAD 横屏点「推荐▾」→ body.eval-open 展开横条评估');
    $('btnEvalToggle').click();
    ok(Sv3.G.evalOpen === false && !doc.body.classList.contains('eval-open'),
      'PAD 横屏再点「推荐▾」→ 收起横条评估');

    // ⑥ PAD 竖屏：左栏开关隐藏、评估切换隐藏（走牌桌悬浮操作簇）
    win.innerWidth = 820; win.innerHeight = 1180;
    Sv3.refreshLayoutMode();
    Sv3.layoutPevBar();
    ok(doc.body.getAttribute('data-layout') === 'pad-portrait' &&
       rail.hidden && !doc.body.classList.contains('rail-collapsed'),
      '820×1180 粗指针 → pad-portrait；左栏开关隐藏、rail-collapsed 清除');
    ok($('btnEvalToggle').hidden && !doc.body.classList.contains('eval-open'),
      'PAD 竖屏不显示「推荐▾」覆盖层切换（评估留在手牌带内）');

    // ⑦ 转屏 / 回 PC 后左栏开关状态保留但只作用于 PAD 横屏
    win.innerWidth = 1180; win.innerHeight = 820;
    Sv3.refreshLayoutMode();
    rail.click();
    ok(Sv3.G.railCollapsed === true, 'PAD 横屏收起左栏（G.railCollapsed=true）');
    if (descTouch) Object.defineProperty(win.navigator, 'maxTouchPoints', descTouch);
    else Object.defineProperty(win.navigator, 'maxTouchPoints', { configurable: true, value: 0 });
    win.innerWidth = oldIW3; win.innerHeight = oldIH3;
    Sv3.refreshLayoutMode();
    Sv3.layoutMobilePortrait();
    Sv3.layoutPevBar();
    ok(doc.body.getAttribute('data-layout') === 'pc' &&
       rail.hidden && !doc.body.classList.contains('rail-collapsed') &&
       Sv3.G.railCollapsed === true,
      '回 PC：左栏开关隐藏、rail-collapsed 不作用于 PC；G.railCollapsed 跨转屏保留');
    Sv3.G.railCollapsed = false;
    Sv3.refreshLayoutMode();
  }

  /* ---------- 前几轮出牌：随时回看前面若干轮（默认 2 轮） ---------- */
  section('前几轮出牌');
  ok(!$('chipRecent'), '右栏原「回顾」区的 #chipRecent 已随右栏清空删除');
  ok(!!$('statusbar') && !!$('statusbar').contains($('chipRecentTop')),
    '「前几轮出牌」入口搬进状态条 #chipRecentTop（右栏那颗已删，这是唯一入口）');
  ok(!$('recentN') && !!$('recentNTop') && $('recentNTop').textContent.trim() === '· 2 轮',
    '默认回看 2 轮，实际「' + (($('recentNTop') || {}).textContent || '无') + '」');
  ok(!!$('modalRecent') && $('modalRecent').classList.contains('hidden'), '前几轮弹窗初始隐藏');
  ok(!!doc.querySelector('[data-close="modalRecent"]'), '前几轮弹窗带关闭按钮');

  // 打完至少 2 轮再查看。
  // 注意：一手可以出对子 / 拖拉机（一次出 2~8 张），所以**不能只数张牌**，
  // 必须直接数「本局已打完几轮」（开一次「前几轮出牌」弹窗读标题即可）。
  ok(clickId('btnClear'), '清空当前选牌');
  await sleep(20);
  const prd = Date.now() + 60000;
  let roundsDone = 0;
  const closeRecent = () => {
    const x = doc.querySelector('[data-close="modalRecent"]');
    if (x && visible('modalRecent')) { x.click(); return true; }
    return false;
  };
  while (Date.now() < prd && roundsDone < 2) {
    if (visible('modalDeclare')) { const b = $('btnPassDeclare'); if (b) b.click(); await sleep(30); continue; }
    if (visible('modalKitty')) {
      const a = $('btnKittyAuto'); if (a) a.click(); await sleep(20);
      const c = $('btnKittyConfirm'); if (c) c.click(); await sleep(30); continue;
    }
    if (visible('modalResult')) break;

    const h = $('btnHint');
    if (h) {
      h.click(); await sleep(20);
      const p = $('btnPlay'); if (p && !p.disabled) p.click();
      await sleep(60);
    } else {
      await sleep(40);
    }

    closeRecent();
    $('chipRecentTop').click();                       // 打开即重新统计已完成轮数
    await sleep(10);
    const mm = /已打完 (\d+) 轮/.exec(($('recentTitle') || {}).textContent || '');
    roundsDone = mm ? +mm[1] : 0;
    closeRecent();
  }
  ok(roundsDone >= 2, '已打完至少 2 轮，实际 ' + roundsDone + ' 轮');

  $('chipRecentTop').click();
  await sleep(40);
  ok(visible('modalRecent'), '点「前几轮出牌」打开弹窗');

  // 弹窗必须**真的能滚**：.trick-block 自带 overflow:hidden，作为弹性子项时
  // min-height:auto 会退化成 0，超出的轮次块会被压扁裁掉而不是溢出，
  // 于是 scrollHeight == clientHeight —— 滚动条永不出现、滚轮也无从滚起。
  ok(/\.replay-list > \* \{ flex: none; \}/.test(css),
    '轮次块 flex:none → 列表真正溢出，滚轮 / 滚动条可用');
  ok(/#recentBody \.replay-list \{[^}]*max-height:[^;]+;[^}]*overflow: auto/.test(css),
    '「前几轮出牌」轮次列表限高且 overflow: auto（可滚动）');
  ok(/\.modal-card > \.modal-body \{[^}]*min-height: 0/.test(css),
    '弹窗内容区 flex:1 + min-height:0 → 内容超高时在弹窗内滚，不顶走标题');
  ok(/scrollbar-color:/.test(css) && /::-webkit-scrollbar-thumb/.test(css),
    '滚动条有可见样式（部分系统默认隐藏滚动条，会让人以为弹窗滚不动）');

  let recentBody = $('recentBody');
  const recentTitle = $('recentTitle').textContent;
  ok(/本局已打完 \d+ 轮/.test(recentTitle), '标题写明本局已打完几轮：' + recentTitle);
  ok(!!recentBody && recentBody.querySelectorAll('.trick-block').length === 2,
    '默认只展示最近 2 轮，实际 ' + (recentBody ? recentBody.querySelectorAll('.trick-block').length : '无') + ' 个轮次块');
  const rbt = recentBody ? recentBody.textContent : '';
  ok(/第 \d+ 轮/.test(rbt), '每轮标注「第 N 轮」');
  ok(/获胜/.test(rbt), '每轮标出赢家');
  ok(/本轮 \d+ 分/.test(rbt), '每轮标出本轮得分');
  ok(/累计 我方 \d+ : \d+ 对方/.test(rbt), '每轮标出累计比分');
  const rpRows = recentBody ? recentBody.querySelectorAll('.replay-play') : [];
  ok(rpRows.length === 8, '2 轮 × 4 家 = 8 行出牌，实际 ' + rpRows.length + ' 行');
  ok([...rpRows].every((r) => r.querySelectorAll('.card').length > 0), '每行都展示具体牌面');
  ok([...rpRows].some((r) => r.classList.contains('win')), '赢家那行高亮 .win');
  const seatNames = [...recentBody.querySelectorAll('.rp-seat')].map((e) => e.textContent);
  ok(seatNames.length === 8 && seatNames.every((s) => /你|下家|对家|上家/.test(s)),
    '每行标出是哪一家：' + seatNames.join('/'));

  // 每轮改成「两行 × 每行两家」，并用 ①②③④ 标清四家出牌顺序
  const trickBlocks = recentBody ? [...recentBody.querySelectorAll('.trick-block')] : [];
  ok(trickBlocks.length === 2 && trickBlocks.every((b) => {
    const gp = b.querySelector('.trick-plays');
    return !!gp && gp.children.length === 4 && gp.classList.contains('trick-plays');
  }), '每轮 4 格、装在两列网格 .trick-plays 里（两行 × 每行两家）');
  const orderBadges = [...(recentBody ? recentBody.querySelectorAll('.rp-order') : [])].map((e) => e.textContent);
  ok(orderBadges.length === 8 && orderBadges.slice(0, 4).join('') === '①②③④' &&
     orderBadges.slice(4, 8).join('') === '①②③④',
    '每格挂出牌顺序徽章，第一轮 = ①②③④，实际 ' + orderBadges.slice(0, 8).join(''));
  ok(trickBlocks.every((b) => /出牌顺序 ①→②→③→④/.test(b.textContent)),
    '轮次头部写明「出牌顺序 ①→②→③→④」');
  ok(trickBlocks.every((b) => /^第 \d+ 轮/.test((b.querySelector('.trick-head') || {}).textContent || '')),
    '轮次头部仍以「第 N 轮」开头');
  // 出牌顺序徽章必须排在座位名前面（先读顺序、再读是谁出的）
  ok(trickBlocks.every((b) => [...b.querySelectorAll('.replay-play')].every((p) => {
    const kids = [...p.children];
    return kids[0] && kids[0].classList.contains('rp-order') && kids[1] && kids[1].classList.contains('rp-seat');
  })), '每格结构是「顺序徽章 → 座位名 → 牌面」');

  // 轮数切换
  const rbtns = [...recentBody.querySelectorAll('[data-recent]')];
  ok(rbtns.length === 5, '提供 5 档回看轮数，实际 ' + rbtns.length);
  ok(rbtns.map((b) => b.textContent).join('|') === '1 轮|2 轮|3 轮|5 轮|全部',
    '档位文案：' + rbtns.map((b) => b.textContent).join('|'));
  ok(rbtns.some((b) => b.classList.contains('btn-accent') && b.textContent === '2 轮'),
    '当前档「2 轮」高亮为 btn-accent');
  ok(!!recentBody.querySelector('.recent-tools .recent-label'), '有「回看轮数」标签');
  ok(/默认 2 轮/.test((recentBody.querySelector('.recent-tip') || {}).textContent || ''),
    '提示默认 2 轮');

  // 切到 1 轮 → 只剩 1 个轮次块，状态条同步
  const b1 = rbtns.find((b) => b.textContent === '1 轮');
  if (b1) b1.click();
  await sleep(40);
  recentBody = $('recentBody');
  ok(recentBody.querySelectorAll('.trick-block').length === 1,
    '切到「1 轮」后只剩 1 个轮次块，实际 ' + recentBody.querySelectorAll('.trick-block').length);
  ok($('recentNTop').textContent.trim().replace(/^·\s*/, '') === '1 轮',
    '状态条按钮同步显示「1 轮」，实际「' + $('recentNTop').textContent + '」');
  ok([...$('recentBody').querySelectorAll('[data-recent]')]
    .some((b) => b.textContent === '1 轮' && b.classList.contains('btn-accent')),
    '切到「1 轮」后该档高亮为 btn-accent');

  // 切到全部
  const bAll = [...$('recentBody').querySelectorAll('[data-recent]')].find((b) => b.textContent === '全部');
  if (bAll) bAll.click();
  await sleep(40);
  recentBody = $('recentBody');
  const allN = recentBody.querySelectorAll('.trick-block').length;
  ok(allN >= 2, '切到「全部」展示所有已打完的轮次（' + allN + ' 个）');
  const firstHead = (recentBody.querySelector('.trick-head') || {}).textContent || '';
  ok(/^第 1 轮/.test(firstHead.trim()), '「全部」从第 1 轮开始展示：' + firstHead.trim().slice(0, 30));
  ok($('recentNTop').textContent.trim().replace(/^·\s*/, '') === '全部', '状态条按钮显示「全部」');

  // 恢复默认 2 轮（同时验证设置已本地记忆）
  const b2 = [...$('recentBody').querySelectorAll('[data-recent]')].find((b) => b.textContent === '2 轮');
  if (b2) b2.click();
  await sleep(40);
  ok($('recentNTop').textContent.trim().replace(/^·\s*/, '') === '2 轮', '可切回默认「2 轮」');
  ok($('recentBody').querySelectorAll('.trick-block').length === 2, '恢复后仍只展示 2 轮');
  try {
    const saved = JSON.parse(win.localStorage.getItem('ss-settings') || '{}');
    ok(saved.recentTricks === 2, '回看轮数已写入本地设置，实际 ' + saved.recentTricks);
  } catch (e) { ok(false, '读取本地设置失败：' + e.message); }

  const rcRecent = doc.querySelector('[data-close="modalRecent"]');
  if (rcRecent) rcRecent.click();
  await sleep(20);
  ok(!visible('modalRecent'), '前几轮弹窗可关闭');

  /* ---------- 规则弹窗文案 ---------- */
  section('规则弹窗');
  $('btnRules').click();
  await sleep(30);
  const rules = $('rulesBody').textContent;
  ok(visible('modalRules'), '规则弹窗已打开');
  ['抠底（底牌按末轮张数计分）', '单张 ×1', '对子 ×2', '2连对 ×4', '3连对 ×6', '4连对 ×8',
   '拖拉机有几张就算几倍',
   '保底', '升级分档', '80~119', '只上台不升级', '每 40 分 +1',
   '拖拉机构成', '大王对+小王对', '小王对+主级牌对', '副2对+主花色A对',
   '成对 · 拖拉机提示', '常主2',
   '理牌方式', '常主组', '花色主组', '各花色辅牌组', '组内顺序',
   '从大到小', '从小到大', '重置分组', '同一对的两张牌都始终相邻', '每一对都不会被拆开',
   '发牌牌风', '下一局生效', '不偏袒任何一家',
   '均衡（完全随机发牌（默认））', '拖拉机多（成对与连对更多、更长）',
   '单牌为主（成对概率低、单张更多）',
   '定主', '坐庄人不能定主，其余三人都可以', '王 / 2 / 级数牌', '缺一不可',
   '谁定主、用了哪几张牌', '坐庄人',
   '亮主', '推荐定主', '所有可以定主的组合', '置灰',
   '定主只有两种形式', '形式一 = 王 + 2 + 一张级数牌', '形式二 = 王 + 2 + 同花色两张级数牌',
   '形式二可以压过形式一', '他人无法再改定主', '不再有“用王定无主”',
   '定主思考（定主前阶段）', '默认 15 秒', '立即开始定主', '房间设置',
   '机器人 / 托管优先行动', '改定主', '每家每局只决定一次',
   '定主评估（定主评分 0~100）', '≥62 适合定主', '简要定主优势分析', '机器人评分 ≥50 才定主',
   '出牌评估（出牌策略评分 0~100 + 胜率估计）',
   '跟牌省牌 / 抢分激进 / 避分防守 / 配合队友 / 控主稳打 / 随机动手',
   '优先推荐成对与拖拉机', '不要拆对',
   '最高分挂「推荐」', '记牌器分析只对真人玩家与困难机器人开放',
   '第一局坐庄', '四个人都可以定主', '谁成功定主（如有改定，以改定为准），谁的对家挂', '如果无人定主，则随机选一人挂',
   '扣牌前的底牌', '扣牌后的底牌', '无人取牌、无人扣牌',
   '底牌暗置', '无人定主', '庄家一定拿得到底牌', '不再看坐庄人的对家有没有定主资格',
   '不计入本局',
   '每局第一个出牌的必须是坐庄人', '必须由挂「庄」徽章的坐庄人第一个出牌',
   '记牌', '只有当你作为庄家真的拿到底牌时', '一律不标注',
   '前几轮出牌', '默认回看 2 轮', '1 / 2 / 3 / 5 / 全部', '已经打完的轮次',
   '坐庄轮转', '连任', '坐庄轮转方向与出牌轮转方向一致，都是逆时针',
   '列出具体是哪些分牌', '当前定主展示', '大图标',
   '回顾 · 已结束的局', '所有已经结束的局', '出牌情况、得分情况'].forEach((t) => {
    ok(rules.indexOf(t) !== -1, '规则含「' + t + '」');
  });

  /* ---------- 托管打完整局 → 结算弹窗（抠底翻倍 / 升级分档文案） ---------- */
  section('托管整局 + 结算弹窗');
  if (visible('modalRules')) { const c = doc.querySelector('[data-close="modalRules"]'); if (c) c.click(); await sleep(20); }
  ok(clickId('btnAuto'), '打开自动托管');
  await sleep(50);
  ok(/托管中/.test($('actionbar').textContent), '操作栏显示托管状态');

  let gotResult = false;
  const rd = Date.now() + 120000;
  while (Date.now() < rd) {
    if (visible('modalDeclare')) { const b = $('btnPassDeclare'); if (b) b.click(); }
    if (visible('modalKitty')) { const a = $('btnKittyAuto'); if (a) a.click(); await sleep(10); const c = $('btnKittyConfirm'); if (c) c.click(); }
    if (visible('modalResult')) { gotResult = true; break; }
    await sleep(100);
  }
  ok(gotResult, '托管打完一局，弹出结算窗口');
  if (gotResult) {
    const body = $('resultBody').textContent;
    ok(/本局得分/.test(body), '结算含「本局得分」');
    ok(/底牌分/.test(body), '结算含「底牌分」');
    ok(/升级/.test(body), '结算含「升级」');
    const noKitty = /底牌没有分/.test(body);
    ok(!noKitty, '强制扣分后底牌分 > 0：' + (/底牌分[^升]*/.exec(body) || [])[0]);
    ok(/抠底|保底/.test(body), '结算说明抠底或保底：' + ((/(抠底|保底)/.exec(body) || [])[0] || '无'));
    ok(/[+]\d+ 级|上台 · 不升级/.test(body), '结算含升级档位：' +
      ((/[+]\d+ 级|上台 · 不升级/.exec(body) || [])[0] || '无'));
    if (/抠底/.test(body)) ok(/×\s*\d+/.test(body), '抠底时显示倍数 ×N');
    ok(/出完顺序|头游/.test(body), '结算含出完顺序');
    ok(/本局扣下的底牌|本局底牌/.test(body), '牌局结束时展示本局底牌');
    console.log('    结算摘要：' + body.replace(/\s+/g, ' ').slice(0, 220));

    // 回顾：同时展示「扣牌前」与「扣牌后」的底牌
    const rvBtn = $('btnReview');
    ok(!!rvBtn, '结算弹窗提供「回顾本局」按钮');
    if (rvBtn) {
      rvBtn.click();
      await sleep(40);
      ok(visible('modalReplay'), '点「回顾本局」打开回顾视图');
      const rb = $('replayBody');
      const rbt = rb ? rb.textContent : '';
      ok(/扣牌前的底牌（原始 8 张/.test(rbt), '回顾展示「扣牌前的底牌」（原始 8 张）：' +
        ((/扣牌前的底牌[^）]*/.exec(rbt) || [])[0] || '无'));
      ok(/扣牌后的底牌（实际扣下 8 张/.test(rbt), '回顾展示「扣牌后的底牌」（实际扣下的 8 张）：' +
        ((/扣牌后的底牌[^）]*/.exec(rbt) || [])[0] || '无'));
      const kb = rb ? rb.querySelectorAll('.replay-kitty') : [];
      ok(kb.length === 2, '回顾里有 2 个底牌区块（扣牌前 + 扣牌后），实际 ' + kb.length);
      ok(/第 1 轮/.test(rbt), '回顾逐轮展示本局出牌');
      const rc = doc.querySelector('[data-close="modalReplay"]');
      if (rc) { rc.click(); await sleep(20); }
      ok(!visible('modalReplay'), '回顾弹窗可关闭');
    }
  }

  /* ---------- 第 1 局结束：分牌明细 + 侧栏回顾所有已结束的局 ---------- */
  section('本局得分分牌明细 + 侧栏回顾');
  if (gotResult) {
    const sA = $('scoreCardsA'), sB = $('scoreCardsB');
    ok(!!sA && !!sB, '本局得分块有分牌明细容器 #scoreCardsA / #scoreCardsB');
    const totA = +$('scoreA').textContent, totB = +$('scoreB').textContent;
    const ptOf = (el) => {
      const r = ((el.querySelector('.rank') || {}).textContent || '').trim();
      return r === '5' ? 5 : (r === '10' ? 10 : (r === 'K' ? 10 : -1));
    };
    const capOf = (box) => {
      const c = ((box.querySelector('.sc-cap') || {}).textContent || '');
      const m = /牌面 (\d+) 分/.exec(c);
      const b = /底牌 ×\d+ \+(\d+) 分/.exec(c);
      return { face: m ? +m[1] : null, bonus: b ? +b[1] : 0, text: c.trim() };
    };
    [['我方', sA, totA], ['对方', sB, totB]].forEach(([label, box, tot]) => {
      const cards = box.querySelectorAll('.sc-list .card');
      ok(cards.length >= 0, label + '明细容器可渲染，实际 ' + cards.length + ' 张分牌');
      if (!cards.length) {
        ok(/尚无分牌/.test(box.textContent), label + '无分牌时给出占位提示');
        return;
      }
      let sum = 0, allPt = true;
      cards.forEach((c) => { const v = ptOf(c); if (v < 0) allPt = false; else sum += v; });
      ok(allPt, label + '列出的全是分牌 5/10/K，共 ' + cards.length + ' 张');
      const cap = capOf(box);
      ok(cap.face === sum,
        label + '明细「牌面 N 分」= 各张分牌面值之和（' + sum + '），实际 ' + cap.face);
      ok(tot === cap.face + cap.bonus,
        label + '总分 ' + tot + ' = 牌面 ' + cap.face + ' + 底牌计入 ' + cap.bonus);
      console.log('    ' + label + '得分 ' + tot + ' 分：' + cap.text + ' → ' +
        cards.length + ' 张分牌 [' +
        [...cards].map((c) => ((c.querySelector('.rank') || {}).textContent || '') +
          ((c.querySelector('.suit') || {}).textContent || '')).join(' ') + ']');
    });

    // 「回顾 · 已结束的局」块已删 → 逐局回顾改由**统计弹窗每行的「回顾」按钮**进入
    ok(!$('replayCard'), '回顾块已删：#replayCard 元素不存在');
    $('btnScore').click();
    await sleep(40);
    ok(visible('modalScore'), '点顶栏「统计」打开得分统计弹窗');
    const scRows = $('scoreBody') ? [...$('scoreBody').querySelectorAll('[data-review]')] : [];
    ok(scRows.length === 1, '统计表列出 1 局，实际 ' + scRows.length);
    const scTxt = ($('scoreBody') || {}).textContent || '';
    const scNo = $('scoreBody') ? [...$('scoreBody').querySelectorAll('.score-table tbody tr td:first-child')]
      .map((e) => e.textContent.trim()) : [];
    ok(scNo.indexOf('1') !== -1, '统计表列出第 1 局，局号列 = ' + JSON.stringify(scNo));
    console.log('    统计表：' + scTxt.replace(/\s+/g, ' ').trim().slice(0, 160));

    if (scRows.length) {
      scRows[0].click();
      await sleep(40);
      ok(visible('modalReplay'), '点统计表「回顾」打开回顾视图');
      const rb2 = ($('replayBody') || {}).textContent || '';
      ok(/分牌明细/.test(rb2), '回顾含「分牌明细」（得分情况）');
      ok(/第 1 轮/.test(rb2), '回顾含逐轮出牌（出牌情况）');
      ok(/扣牌前的底牌/.test(rb2) && /扣牌后的底牌/.test(rb2), '回顾含扣牌前 / 扣牌后底牌（扣牌情况）');
      ok(/升级/.test(rb2) && /最终比分/.test(rb2), '回顾含升级与最终比分');
      const rc2 = doc.querySelector('[data-close="modalReplay"]');
      if (rc2) { rc2.click(); await sleep(20); }
      ok(!visible('modalReplay'), '打开的回顾视图可关闭');
      ok(visible('modalResult'), '关闭回顾后仍回到结算弹窗');
    }
    const scClose = doc.querySelector('[data-close="modalScore"]');
    if (scClose) { scClose.click(); await sleep(20); }
    ok(!visible('modalScore'), '统计弹窗可关闭');
  }

  /* ---------- 第 2 局：定主弹窗（你不是坐庄人）+ 抠底渲染分支 ---------- */
  section('定主弹窗 / 抠底渲染分支');
  if (gotResult) {
    // 第 1 局是保底分支；第 2 局在 scoringResult 里强制成一条抠底记录，
    // 只为验证 showResult 的「+N × M（牌型抠底 · 按末轮出牌 M 张）= +X」渲染。
    // 新规则下 M = 末轮出牌张数，故 ×8 对应「8 张 = 4 连对拖拉机」。
    const origSR = win.ShuangShengEngine.Round.prototype.scoringResult;
    win.ShuangShengEngine.Round.prototype.scoringResult = function (teamLevels) {
      if (this.kittyPoints > 0) {
        // 强制走「取了底牌 + 抠底按末轮张数计分」这条渲染分支（含底牌暗置的局）
        this.kittyFaceDown = false;
        if (!this.discarded.length) this.discarded = this.kittyOriginal.slice();
        this.kouDi = true;
        this.kittyMultiplier = 8;              // 末轮 8 张（4 连对拖拉机）
        this.kittyAwarded = this.kittyPoints * 8;
        this.lastTrickType = 'tractor';
      }
      return origSR.call(this, teamLevels);
    };

    // 第 2 局：重新发牌，保证
    //   ① 「你」有定主资格、且手里有一对级牌（形式二，可以压过形式一）
    //   ② 排在你之前的机器人至少有一家有资格（会先用「形式一」定主）
    // 这样定主弹窗必然同时出现「可点的组合」和被置灰「已被压过」的组合。
    const E2 = win.ShuangShengEngine;
    const origDeal = E2.Round.prototype._deal;
    let redealSeed = 77000;
    E2.Round.prototype._deal = function () {
      E2.Round.prototype._deal = origDeal; // 只对第 2 局生效
      const order = [];
      for (let i = 1; i <= 4; i++) order.push((this.dealer + i) % 4);
      const before = order.slice(0, order.indexOf(0)); // 排在你之前的座位
      for (let i = 0; i < 20000; i++) {
        this.rng = lcg(redealSeed++);
        origDeal.call(this);
        const mine = E2.possibleDeclarations(this.hands[0], this.trumpRank);
        const okMine = mine.some((o) => o.strength === 2);        // 你有「形式二」可压
        const okBot = !before.length ||
          before.some((s) => E2.declarationRequirement(this.hands[s], this.trumpRank).ok);
        if (okMine && okBot) break;
      }
    };
    // 第 2 局机器人只用「形式一」定主 —— 形式二锁死的场景已在 test/rules.js 覆盖
    win.ShuangShengBots.botDeclare = function (hand, trumpRank, currentBest) {
      const u = E2.possibleDeclarations(hand, trumpRank)
        .filter((x) => x.strength === 1 && (!currentBest || x.strength > currentBest.strength));
      return u.length ? u[0] : null;
    };

    // 关闭托管 → 第 2 局人工定主（第 1 局坐庄人是你，第 2 局不是）
    ok(clickId('btnAuto'), '关闭自动托管，准备第 2 局人工定主');
    await sleep(60);
    ok(!/托管中/.test($('actionbar').textContent), '托管已关闭');

    // ---- 「定主思考」阶段：界面参数可设 + 倒计时 + 跳过按钮 ----
    const dkEl = $('declareThink');
    ok(!!dkEl, '设置卡里有「定主思考」时长输入框');
    if (dkEl) {
      dkEl.value = '1200';
      dkEl.dispatchEvent(new win.Event('change'));
      await sleep(20);
      ok(/1200/.test(dkEl.value), '「定主思考」可设为 1200 毫秒');
    }
    ok(clickId('btnNextRound'), '点“下一局”');

    let thinkSeen = false, thinkSkipBtn = false, thinkAutoModal = false;
    const thD = Date.now() + 4000;
    while (Date.now() < thD && !thinkSeen) {
      const barT = $('actionbar').textContent;
      if (/定主思考/.test(barT)) {
        thinkSeen = true;
        thinkSkipBtn = !!$('btnThinkSkip');
        thinkAutoModal = visible('modalDeclare');
        ok(/\d+\s*秒/.test(barT), '定主思考阶段显示倒计时秒数');
        ok(/你的定主评分\s*\d+/.test(barT), '定主思考阶段给出你自己的定主评分');
        break;
      }
      if (visible('modalDeclare') || visible('modalKitty') || visible('modalResult')) break;
      await sleep(30);
    }
    ok(thinkSeen, '点“下一局”后先进入「定主思考」阶段');
    ok(thinkSkipBtn, '定主思考阶段提供「立即开始定主」按钮');
    ok(!thinkAutoModal, '定主思考期间不自动弹窗，等待倒计时结束');
    // 不点「立即开始定主」：走满 1200ms 思考 → 机器人优先行动 → 未行动真人自动弹窗

    let declareSeen2 = false;
    const rdD = Date.now() + 30000;
    while (Date.now() < rdD && !declareSeen2) {
      if (visible('modalDeclare')) {
        declareSeen2 = true;
        declareText = $('declareBody').textContent;
        break;
      }
      if (visible('modalKitty') || visible('modalResult')) break; // 没弹定主窗
      await sleep(60);
    }
    ok(declareSeen2, '第 2 局弹出定主弹窗（坐庄人不是你，轮到你定主）');
    if (dkEl) { dkEl.value = '0'; dkEl.dispatchEvent(new win.Event('change')); await sleep(20); }
    if (declareSeen2) {
      ok(/坐庄人不能定主/.test(declareText), '弹窗写明「坐庄人不能定主」');
      ok(/你可以定主/.test(declareText), '弹窗写明其余三人可以定主');
      ok(/王 \/ 2 \/ 级数牌/.test(declareText), '弹窗列出定主条件：王 / 2 / 级数牌');
      ok(/本局坐庄人是/.test(declareText), '弹窗点名本局坐庄人是谁');
      ok(/当前最强定主/.test(declareText), '弹窗显示当前最强定主');
      ok(/王 <\w+>\d|王 \d|级牌 <\w+>\d|级牌 \d/.test(declareText) || /王\s*\d/.test(declareText),
        '弹窗显示手里的王/2/级牌张数');
      const declBtns = [...$('declareBody').querySelectorAll('[data-decl]')];
      const cnt = /你共有\s*(\d+)\s*种可定主组合/.exec(declareText);
      ok(!!cnt && declBtns.length === +cnt[1],
        '定主弹窗列出全部可定主组合：标称 ' + (cnt ? cnt[1] : '?') +
        ' 种，实际按钮 ' + declBtns.length + ' 个');
      ok(declBtns.length > 0, '定主弹窗确实列出了可点的组合');
      // ---- 定主评估：评分分值 + 简要定主优势分析 ----
      ok(/定主评分/.test(declareText), '定主弹窗给出「定主评分」');
      const scEl = $('declareBody').querySelector('.decl-score-num');
      const scVal = scEl ? parseInt((scEl.textContent || '').trim(), 10) : NaN;
      ok(!isNaN(scVal) && scVal >= 0 && scVal <= 100,
        '定主评分分值落在 0~100，实际 ' + (isNaN(scVal) ? '无' : scVal));
      ok(/定主优势分析/.test(declareText), '定主弹窗给出简要「定主优势分析」');
      ok(($('declareBody').querySelectorAll('.decl-score-why li').length || 0) > 0,
        '优势分析至少列出一条优势或短板');
      ok(declBtns.every((b) => /评分\s*\d+/.test(b.textContent)),
        '每个可定主组合按钮都标了各自的评分');
      ok(declBtns.every((b) => ((b.querySelector('small') || {}).textContent || '').trim().length > 0),
        '每个可定主组合都写明用了哪几张牌');
      ok(!!$('btnRecDeclare'), '定主弹窗提供「推荐定主」按钮');
      const disBtns = declBtns.filter((b) => b.disabled);
      ok(disBtns.length > 0, '机器人已用「形式一」定主 → 你的单张组合被置灰，实际置灰 ' + disBtns.length + ' 个');
      ok(disBtns.every((b) => /已被压过/.test(b.textContent)),
        '压不过当前定主的组合一律置灰并标注「已被压过」（本窗置灰 ' + disBtns.length + ' 个）');
      ok(declBtns.filter((b) => !b.disabled).length > 0,
        '你有「形式二」（对级牌）可以压过 → 至少有一个可点组合');
      ok(declBtns.filter((b) => !b.disabled).every((b) => !/已被压过/.test(b.textContent)),
        '可点的组合不会带「已被压过」标记');
      console.log('    定主组合：共 ' + declBtns.length + ' 种，置灰 ' + disBtns.length +
        ' 种，推荐「' + (($('btnRecDeclare') || {}).textContent || '无') + '」');
      console.log('    定主弹窗：' + declareText.replace(/\s+/g, ' ').slice(0, 240));

      // ---- 真的点一次「定主」组合：必须真正生效（不是只把弹窗关掉）----
      const realBtn = declBtns.find((b) => !b.disabled);
      ok(!!realBtn, '存在可真实点击的定主组合');
      if (realBtn) {
        const picked = (realBtn.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40);
        realBtn.click();
        await sleep(60);
        ok(!visible('modalDeclare'), '点定主组合后弹窗关闭');
        ok(win.__errs.length === 0,
          '点定主按钮后无未捕获错误：' + JSON.stringify(win.__errs));
        // 等定主阶段真正走完（其余机器人亮完 → endDeclaring）
        const tEnd = Date.now() + 8000;
        while (Date.now() < tEnd && ($('chipPhase') || {}).textContent === '定主') await sleep(40);
        const liang2 = [...doc.querySelectorAll('.badge-liang')];
        /* 定主者是你 → 你这一方的 seat-info 在牌桌 #seat0 与手牌区 #myInfo 各挂一处（2 枚，文案相同） */
        ok(liang2.length === 2 && liang2.every((e) => /定主/.test(e.textContent)) &&
           liang2.some((e) => e.closest('#seat0')) && liang2.some((e) => e.closest('#myInfo')),
          '你点的定主生效，「定主」徽章挂在你这一方（牌桌名牌 + 手牌信息共 2 枚）：' +
          (liang2.length ? liang2.map((e) => e.textContent).join(' / ') : '无'));
        ok(win.__errs.length === 0,
          '定主结束后仍无未捕获错误：' + JSON.stringify(win.__errs));
        console.log('    真实点击定主：' + picked + ' → 徽章 ' +
          (liang2.length ? liang2.map((e) => e.textContent).join(' / ') : '无'));

        /* 「当前定主」必须点名**实际用到的那几张牌**：
           「某某 定主 大王 ♦6♦6 ♥2」= 王大小 + 级数花色 + 2 花色 三段都在，且顺序固定。 */
        const wEl = $('trumpCard') && $('trumpCard').querySelector('.trump-who');
        const wTxt = wEl ? wEl.textContent.replace(/\s+/g, ' ').trim() : '';
        const wJ = wTxt.search(/(大王|小王)/);
        const wL = wTxt.search(/[♠♥♦♣]/);
        const w2 = wTxt.search(/[♠♥♦♣]2/);
        ok(/定主/.test(wTxt) && wJ >= 0 && wL >= 0 && w2 >= 0,
          'trump-who 点名「王 / 级牌 / 2」三段，实际：' + wTxt);
        ok(wJ >= 0 && wL > wJ && w2 > wL,
          'trump-who 顺序 = 王 → 级牌 → 2，实际：' + wTxt);
        ok(!/trump-chain|tc-row|tc-title/.test($('trumpCard').innerHTML),
          '定主块没有「主牌梯队」残留');
        console.log('    trump-who：' + wTxt);
      }

      // 用托管接管 → 继续把第 2 局打完
      clickId('btnAuto');
      await sleep(120);
    }

    let got2 = false;
    const rd2 = Date.now() + 120000;
    while (Date.now() < rd2) {
      if (visible('modalDeclare')) { const b = $('btnPassDeclare'); if (b) b.click(); }
      if (visible('modalKitty')) { const a = $('btnKittyAuto'); if (a) a.click(); await sleep(10); const c = $('btnKittyConfirm'); if (c) c.click(); }
      if (visible('modalResult')) { got2 = true; break; }
      await sleep(100);
    }
    ok(got2, '第二局打完并弹出结算窗口');
    if (got2) {
      const b2 = $('resultBody').textContent;
      const kd = $('resultBody').querySelector('.kou-di');
      ok(/抠底/.test(b2), '结算含「抠底」');
      ok(/× 8/.test(b2), '结算显示倍数「× 8」');
      ok(/拖拉机抠底/.test(b2), '结算显示末轮牌型「拖拉机抠底」');
      ok(/按末轮出牌 8 张/.test(b2), '抠底倍数写明「按末轮出牌张数」，实际：' +
        (/[^（]*抠底[^）]*）/.exec(b2) || ['无'])[0]);
      ok(!/保底/.test(b2), '抠底分支不再显示「保底」');
      ok(!!kd, '存在 .kou-di 高亮元素');
      ok(!!kd && /^\+\d+$/.test(kd.textContent.trim()), '抠底加分文案 = +N，实际 ' + (kd ? kd.textContent : '无'));
      console.log('    抠底摘要：' + b2.replace(/\s+/g, ' ').slice(0, 220));

      // 你不是本局庄家（坐庄人是下家）→ 记牌不标注底牌
      const cb2 = $('chipCounter');
      if (cb2) cb2.click();
      await sleep(30);
      const sumEl2 = $('counterBody') && $('counterBody').querySelector('.cnt-summary');
      const mm2 = /底牌\s*(\d+)/.exec((sumEl2 || {}).textContent || '');
      ok(!!mm2 && +mm2[1] === 0,
        '你不是本局庄家 → 记牌器不标注底牌，实际 ' + (mm2 ? mm2[1] : '无'));
      if (visible('modalCounter')) {
        const c2 = doc.querySelector('[data-close="modalCounter"]'); if (c2) c2.click();
      }

      // 统计表应累积列出所有已结束的局（最新在最上）
      ok(!$('replayCard'), '回顾块已删（第 2 局结束后依然不存在）');
      $('btnScore').click();
      await sleep(40);
      const scRows3 = $('scoreBody') ? [...$('scoreBody').querySelectorAll('[data-review]')] : [];
      const rt3 = ($('scoreBody') || {}).textContent || '';
      const scNo3 = $('scoreBody') ? [...$('scoreBody').querySelectorAll('.score-table tbody tr td:first-child')]
        .map((e) => e.textContent.trim()) : [];
      ok(scRows3.length === 2, '第 2 局结束后统计表列出 2 局，实际 ' + scRows3.length);
      ok(scNo3.indexOf('1') !== -1 && scNo3.indexOf('2') !== -1,
        '统计表同时列出第 1 局与第 2 局，局号列 = ' + JSON.stringify(scNo3));
      console.log('    统计表：' + rt3.replace(/\s+/g, ' ').trim().slice(0, 160));
      if (scRows3.length === 2) {
        scRows3[0].click();                        // 倒序：第一行 = 最新的一局
        await sleep(40);
        ok(visible('modalReplay'), '点统计表「回顾」可打开任意一局的回顾');
        const ttl = (($('replayTitle') || {}).textContent || '');
        ok(/第 2 局/.test(ttl), '回顾标题为最新一局：' + ttl);
        const t3 = ($('replayBody') || {}).textContent || '';
        ok(/分牌明细/.test(t3), '第 2 局回顾含分牌明细');
        ok(/扣牌前的底牌/.test(t3) && /扣牌后的底牌/.test(t3), '第 2 局回顾含扣牌前 / 扣牌后底牌');
        const rc4 = doc.querySelector('[data-close="modalReplay"]');
        if (rc4) { rc4.click(); await sleep(20); }
      }
      const scClose3 = doc.querySelector('[data-close="modalScore"]');
      if (scClose3) { scClose3.click(); await sleep(20); }
      ok(!visible('modalScore'), '统计弹窗可关闭');
    }
  }

  /* ---------- 双人同屏：玩家2 的独立工具栏（成对 / 重置分组 / 托管） ---------- */
  section('双人同屏 · 玩家2 独立工具栏');
  {
    const h2Cards = () => [...doc.querySelectorAll('#hand2 .card')];
    const grpSeq2 = () => h2Cards().map((c) => c.dataset.grp);
    const tb1 = $('handToolbar1');
    const tb2El = $('handToolbar2');

    // 与 doDrag 同款的拖拽，但落点限定在指定那只手牌里
    function doDragIn(root, srcId, dstId) {
      const src = doc.querySelector(root + ' .card[data-card-id="' + srcId + '"]');
      const dst = doc.querySelector(root + ' .card[data-card-id="' + dstId + '"]');
      if (!src || !dst) return false;
      src.dispatchEvent(dragEv('dragstart'));
      dst.dispatchEvent(dragEv('dragover'));
      dst.dispatchEvent(dragEv('drop'));
      $('handDock').dispatchEvent(dragEv('dragend'));
      return true;
    }
    // 把「最后一组」拖到「最前」—— 无论几组都必定改变顺序（首→尾在两组时是空操作）
    function dragLastToFront(root, cards, order) {
      if (!order || order.length < 2) return false;
      const last = cards.find((c) => c.dataset.grp === order[order.length - 1]);
      const first = cards.find((c) => c.dataset.grp === order[0]);
      return !!(last && first && doDragIn(root, last.dataset.cardId, first.dataset.cardId));
    }

    ok(!!tb1 && !tb1.hidden, '玩家1 的第一条工具栏 #handToolbar1 始终可见');
    ok(!!tb2El, '页面里有玩家2 的第二条工具栏 #handToolbar2');
    ok(!!tb2El && tb2El.hidden, '单人模式下第二条工具栏是隐藏的');
    ok(!!$('btnSortHand2') && !!$('btnAuto2') && !!$('grpHint2') && !!$('myInfo2'),
      '第二条工具栏带齐玩家2 的四件套：成对提示 / 重置分组 / 托管 / 座位信息');

    // ① 切到「对家 = 真人」→ 新开一局
    const pb = $('partnerBot');
    const waitFor = async (fn, ms) => {
      const t0 = Date.now();
      while (Date.now() - t0 < (ms || 3000)) { if (fn()) return true; await sleep(20); }
      return !!fn();
    };
    if (pb) {
      pb.value = 'human';
      pb.dispatchEvent(new win.Event('change', { bubbles: true }));
      await waitFor(() => !!$('handToolbar2') && !$('handToolbar2').hidden, 3000);
      await sleep(60);
    }
    ok(!!tb2El && !tb2El.hidden, '双人同屏 → 玩家2 的工具栏显示出来');
    ok(!$('handRow2').hidden, '双人同屏 → 玩家2 的手牌行显示出来');
    const gh2Txt = ((($('grpHint2') || {}).textContent) || '');
    ok(gh2Txt.length > 0, '玩家2 的成对提示按**他那手牌**算出内容：' + gh2Txt);
    const gh1Txt = ((($('grpHint') || {}).textContent) || '');
    ok(gh1Txt.length > 0,
      '玩家1 的成对提示也独立存在（当前：玩家1「' + gh1Txt + '」 / 玩家2「' + gh2Txt + '」）');
    ok((($('myInfo2') || {}).textContent || '').length > 0,
      '玩家2 的座位信息有内容：' +
      (($('myInfo2') || {}).textContent || '').replace(/\s+/g, ' ').trim().slice(0, 70));
    {
      const s0t = (() => { const e = $('seat0') && $('seat0').querySelector('.seat-info'); return e ? e.textContent.replace(/\s+/g, ' ').trim() : ''; })();
      const s2t = (() => { const e = $('seat2') && $('seat2').querySelector('.seat-info'); return e ? e.textContent.replace(/\s+/g, ' ').trim() : ''; })();
      ok(/玩家1/.test(s0t) && /玩家2/.test(s2t),
        '双人同屏：牌桌上两位真人的 seat-info 都显示（seat0=玩家1「' + s0t + '」 / seat2=玩家2「' + s2t + '」）');
    }

    // ② 托管开关互相独立（这是本次需求的核心）
    const on1 = () => $('btnAuto').classList.contains('on');
    const on2 = () => $('btnAuto2').classList.contains('on');
    // 归零：前面的场景可能把玩家1 的托管留着开着（startGame 并不重置托管开关）
    if (on1()) { $('btnAuto').click(); await sleep(40); }
    if (on2()) { $('btnAuto2').click(); await sleep(40); }
    ok(!on1() && !on2(), '进入本节时两颗托管开关都已归零关掉');
    $('btnAuto').click(); await sleep(30);
    ok(on1() && !on2(), '只开玩家1 的托管 → 玩家2 不受影响');
    ok(($('btnAuto').textContent || '').indexOf('托管中') !== -1, '玩家1 按钮文案变成「🤖 托管中」');
    ok(($('btnAuto2').textContent || '').trim() === '🤖 托管', '玩家2 按钮仍是「🤖 托管」');
    $('btnAuto2').click(); await sleep(30);
    ok(on1() && on2(), '两个托管可以同时开着，互不干扰');
    $('btnAuto').click(); await sleep(30);
    ok(!on1() && on2(), '**关掉玩家1 的托管，玩家2 的托管仍然开着**（需求核心）');
    $('btnAuto2').click(); await sleep(30);
    ok(!on1() && !on2(), '两颗开关都能各自单独关掉');

    // ②b **回归**：玩家1 托管期间，玩家2 必须照常拿到「出牌」按钮。
    //    操作条不能被「🤖 托管中」那一段整段吃掉 —— 否则玩家2 选了牌也没有出牌键。
    //    此时只有座位2 是人工（座位0 托管、1/3 是机器人），所以 #btnPlay 一出现
    //    就必然是「等玩家2 出牌」，断言是精确的。
    $('btnAuto').click();                    // 只开玩家1 的托管，玩家2 保持人工
    await sleep(40);
    ok(on1() && !on2(), '玩家1 托管中、玩家2 仍为人工');
    let barTxt = '', gotPlay = false;
    const rp = Date.now() + 40000;
    while (Date.now() < rp && !gotPlay) {
      const ts = $('btnThinkSkip'); if (ts) ts.click();           // 跳过「定主思考」
      if (visible('modalDeclare')) { const b = $('btnPassDeclare'); if (b) b.click(); }
      if (visible('modalKitty')) {
        const a = $('btnKittyAuto'); if (a) { a.click(); await sleep(20); }
        const c = $('btnKittyConfirm'); if (c) c.click();
      }
      if (visible('modalResult')) { const n = $('btnNextRound'); if (n) n.click(); }
      barTxt = ($('actionbar') || {}).textContent || '';
      if ($('btnPlay') && $('btnHint') && $('btnClear')) { gotPlay = true; break; }
      await sleep(60);
    }
    const barOne = barTxt.replace(/\s+/g, ' ').trim().slice(0, 100);
    ok(gotPlay,
      '玩家1 托管期间，操作条仍给出牌三件套（出牌 / 推荐出牌 / 清空）：' + barOne);
    ok(!/托管中/.test(barTxt),
      '操作条没被「🤖 托管中」整段吃掉：' + barOne);
    ok(!!$('btnPlay') && !!$('btnHint') && !!$('btnClear'),
      '三颗按钮真实存在于 DOM 中');
    // 收尾：关掉玩家1 的托管，交还人工（游戏停在玩家2 的出牌等待上，便于后续断言）
    if (on1()) { $('btnAuto').click(); await sleep(40); }
    ok(!on1() && !on2(), '收尾把托管全关掉，交还人工');

    // ③ 分组顺序各自独立
    const order1 = blk(grpSeq());
    const order2 = blk(grpSeq2());
    ok(order1.length >= 2 && order2.length >= 2,
      '两手牌都至少分成 2 组（玩家1 ' + order1.length + ' 组 / 玩家2 ' + order2.length + ' 组）');
    if (order1.length >= 2 && order2.length >= 2) {
      ok(dragLastToFront('#hand2', h2Cards(), order2), '在**玩家2** 的手牌里拖动换组');
      await sleep(30);
      const after2 = blk(grpSeq2());
      ok(after2.join(',') !== order2.join(','), '玩家2 的分组顺序被改了：' + after2.join(' → '));
      ok(blk(grpSeq()).join(',') === order1.join(','),
        '**玩家1 的分组顺序没被带跑**：' + blk(grpSeq()).join(' → '));

      ok(dragLastToFront('#hand0', handCards(), order1), '在**玩家1** 的手牌里拖动换组');
      await sleep(30);
      const after1 = blk(grpSeq());
      ok(after1.join(',') !== order1.join(','), '玩家1 的分组顺序被改了：' + after1.join(' → '));
      ok(blk(grpSeq2()).join(',') === after2.join(','),
        '**玩家2 的分组顺序没被带跑**：' + blk(grpSeq2()).join(' → '));

      $('btnSortHand2').click(); await sleep(30);
      ok(blk(grpSeq2()).join(',') === order2.join(','),
        '点**玩家2** 的「重置分组」→ 玩家2 回到默认：' + blk(grpSeq2()).join(' → '));
      ok(blk(grpSeq()).join(',') === after1.join(','),
        '**玩家1 仍保持被拖乱的顺序**，没被一起重置：' + blk(grpSeq()).join(' → '));
      const saved2 = JSON.parse(win.localStorage.getItem('ss-settings') || '{}');
      ok(Array.isArray(saved2.groupOrder2) && saved2.groupOrder2.join(',') === DEFAULT_GROUPS.join(','),
        'localStorage 存了玩家2 自己的 groupOrder2 = 默认：' +
        (Array.isArray(saved2.groupOrder2) ? saved2.groupOrder2.join(',') : typeof saved2.groupOrder2));
      ok(Array.isArray(saved2.groupOrder) && saved2.groupOrder.join(',') !== DEFAULT_GROUPS.join(','),
        'localStorage.groupOrder（玩家1）仍是拖乱的那份，两份**各存各的**： ' +
        (Array.isArray(saved2.groupOrder) ? saved2.groupOrder.join(',') : '-'));

      $('btnSortHand').click(); await sleep(30);
      ok(blk(grpSeq()).join(',') === order1.join(','),
        '点**玩家1** 的「重置分组」→ 玩家1 回到默认：' + blk(grpSeq()).join(' → '));
      ok(blk(grpSeq2()).join(',') === order2.join(','),
        '**玩家2 的顺序没被玩家1 的重置影响**：' + blk(grpSeq2()).join(' → '));
    }

    // ③b 触摸端双人同屏：P1 / P2 标签切换当前单手牌（PC 仍上下两行同时显示）
    {
      const SvD = win.ShuangShengApp;
      const oldIW2 = win.innerWidth, oldIH2 = win.innerHeight;
      win.innerWidth = 390; win.innerHeight = 844;
      SvD.refreshLayoutMode();
      SvD.syncHandTabs();
      ok(SvD.handTabMode() === true, '手机布局下双人同屏进入 P1/P2 标签模式');
      ok(!$('handTabs').hidden, '触摸端双人同屏显示 P1/P2 标签');
      ok($('handTab0').classList.contains('active') && !$('handTab2').classList.contains('active'),
        '默认激活 P1 标签');
      ok(!$('handRow0').hidden && $('handRow2').hidden &&
         !$('handToolbar1').hidden && $('handToolbar2').hidden,
        '默认只显示 P1 的手牌行与工具栏');
      $('handTab2').click();
      await sleep(30);
      ok(!$('handRow2').hidden && $('handRow0').hidden &&
         !$('handToolbar2').hidden && $('handToolbar1').hidden,
        '点 P2 标签 → 只显示玩家2 的手牌行与工具栏');
      ok($('handTab2').classList.contains('active') && SvD.G.handTab === 2,
        'P2 标签高亮且 G.handTab=2');
      ok(doc.querySelectorAll('#hand2 .card').length > 0,
        '玩家2 手牌仍在 DOM 中（切换只是显隐，不丢牌）');
      $('handTab0').click();
      await sleep(30);
      ok(!$('handRow0').hidden && $('handRow2').hidden &&
         $('handTab0').classList.contains('active') && SvD.G.handTab === 0,
        '点回 P1 标签 → 切回玩家1 手牌');
      win.innerWidth = oldIW2; win.innerHeight = oldIH2;
      SvD.refreshLayoutMode();
      SvD.syncHandTabs();
      ok($('handTabs').hidden, '回到 PC 视口：P1/P2 标签隐藏');
      ok(!$('handRow0').hidden && !$('handRow2').hidden &&
         !$('handToolbar1').hidden && !$('handToolbar2').hidden,
        '回到 PC 视口：双人同屏恢复上下两行同时显示');
      SvD.G.handTab = 0; SvD.G.tabPending = null;
    }

    // ④ 切回机器人 → 第二条工具栏收起来
    if (pb) {
      pb.value = 'bot';
      pb.dispatchEvent(new win.Event('change', { bubbles: true }));
      await waitFor(() => !!$('handToolbar2') && $('handToolbar2').hidden, 3000);
      await sleep(60);
    }
    ok(!!$('handToolbar2') && $('handToolbar2').hidden && $('handRow2').hidden,
      '切回「对家 = 机器人」→ 玩家2 的工具栏与手牌行一起隐藏');
    ok(!!$('btnAuto') && !$('btnAuto').hidden && !!$('btnSortHand'),
      '单人模式下玩家1 的工具栏四件套仍在（托管 / 重置分组）');
    ok(!!$('btnAuto2') && $('btnAuto2').closest('#handToolbar2').hidden,
      '玩家2 的托管按钮随第二条工具栏一起被藏起来（不是单独露着）');
  }

  /* ---------- 本地定主思考：立即开始定主 / 双人同屏 / 机器人优先 / 不二次弹窗 ---------- */
  section('本地定主思考 · 立即开始定主只影响本人，思考走满后机器人优先');
  {
    const d2 = createDom(321, { partnerHuman: true, declareThinkMs: 4000 });
    const w2 = d2.window, doc2 = w2.document;
    const $2 = (id) => doc2.getElementById(id);
    const vis2 = (id) => { const e = $2(id); return !!e && !e.classList.contains('hidden'); };
    const wait2 = async (fn, ms) => {
      const t0 = Date.now();
      while (Date.now() - t0 < (ms || 5000)) { if (fn()) return true; await sleep(20); }
      return !!fn();
    };
    await wait2(() => w2.ShuangShengApp && w2.ShuangShengApp.G.round, 5000);
    const G2 = w2.ShuangShengApp.G;
    ok(await wait2(() => G2.thinking && G2.phaseName === '定主思考', 3000),
      '本地牌局发牌后先进入「定主思考」阶段');
    ok(G2.declareThinkMs === 4000, '本地定主思考时长按设置生效（4000 毫秒）');
    ok(!vis2('modalDeclare'), '定主思考期间不会自动弹出定主窗口');
    const b1 = $2('btnThinkSkip'), b2Init = $2('btnThinkSkip2');
    ok(!!b1 && !!b2Init, '双人同屏：思考期为两位真人各提供一颗「立即开始定主」按钮');
    ok(b1 && b1.getAttribute('data-early-seat') === '0' &&
       b2Init && b2Init.getAttribute('data-early-seat') === '2',
      '两颗按钮各自绑定 data-early-seat=0 / 2');
    b1.click();
    ok(await wait2(() => vis2('modalDeclare'), 1000),
      '玩家1 点「立即开始定主」→ 立刻弹出自己的定主窗');
    ok(G2.thinking && G2.declareModalSeat === 0,
      '弹窗打开后定主思考倒计时仍继续（不提前结束思考）');
    ok(G2.round.bestDeclaration === null &&
       G2.declareActed[1] === false && G2.declareActed[3] === false,
      '思考期机器人尚未行动，当前没有最强定主');
    $2('btnPassDeclare').click();
    ok(await wait2(() => !vis2('modalDeclare') && G2.declareActed[0] === true, 1000),
      '玩家1 点「过」立即生效并关闭弹窗');
    ok(G2.thinking && /定主思考/.test($2('actionbar').textContent),
      '玩家1 行动后倒计时继续进行');
    ok(/你已完成定主 \/ 过/.test($2('actionbar').textContent),
      '操作栏提示玩家1 已完成定主/过，等待倒计时');
    const b2 = $2('btnThinkSkip');
    ok(!!b2 && b2.getAttribute('data-early-seat') === '2',
      '玩家1 已行动后，仅剩玩家2 的「立即开始定主」按钮');
    if (b2) b2.click();
    ok(await wait2(() => vis2('modalDeclare') && G2.declareModalSeat === 2, 1000),
      '玩家2 点自己的「立即开始定主」→ 弹出玩家2 的定主窗');
    $2('btnPassDeclare').click();
    ok(await wait2(() => !vis2('modalDeclare') && G2.declareActed[2] === true, 1000),
      '玩家2 点「过」立即生效并关闭弹窗');
    ok(G2.thinking, '两位真人都提前行动后，思考阶段仍走满配置的倒计时');

    let reopened = false;
    const tWait = Date.now();
    while (Date.now() - tWait < 12000 && G2.round && G2.round.phase === 'declaring') {
      if (vis2('modalDeclare')) reopened = true;
      await sleep(20);
    }
    ok(G2.round && G2.round.phase !== 'declaring',
      '倒计时结束 → 机器人优先行动 → 定主阶段正常结束');
    ok(!reopened, '已提前定主/过的真人在定主中不会二次弹窗');
    ok(G2.declareActed.every(Boolean), '四家本局都已行动一次（机器人优先走完）');
    ok(!G2.thinking, '进入后续阶段后思考状态已复位');
    ok(w2.__errs.length === 0, '本地定主思考测试页无未捕获错误：' + JSON.stringify(w2.__errs));
    try { w2.close(); } catch (e) {}
  }

  /* ---------- 结算弹窗（抠底翻倍 / 升级文案）---------- */
  section('无 JS 运行时错误');
  ok(win.__errs.length === 0, '页面无未捕获错误：' + JSON.stringify(win.__errs));

  console.log('\n' + (fail === 0 ? 'ALL DOM TESTS PASSED' : 'DOM TESTS FAILED') +
    '  (' + pass + ' passed, ' + fail + ' failed)');
  win.close();
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
