# 双升扑克（tractor-poker）详细设计

| 项目 | 内容 |
| --- | --- |
| 文档编号 | SS-DD-001 |
| 版本 | v1.0 |
| 编制日期 | 2026-12-27 |
| 对应代码基线 | `js/engine.js`、`js/bots.js`、`js/naming.js`、`js/table.js`、`js/ws.js`、`server.js`、`js/net.js`、`js/app.js`、`index.html`、`css/style.css`、`dep/welcome.html` |
| 相关文档 | [`REQUIREMENTS.md`](./REQUIREMENTS.md)、[`HIGH_LEVEL_DESIGN.md`](./HIGH_LEVEL_DESIGN.md)、[`ARCHITECTURE.md`](./ARCHITECTURE.md)、[`TEST_PLAN.md`](./TEST_PLAN.md)、[`OPERATIONS.md`](./OPERATIONS.md) |

> 本文档面向开发、测试与维护人员，描述当前实现中的模块字段、状态机、接口格式、算法、脱敏与持久化细节。文档以源码为准；若调整实现，应同步更新本文件与测试。

---

## 目录

1. [约定与基线](#1-约定与基线)
2. [领域层详细设计：规则引擎](#2-领域层详细设计规则引擎)
3. [机器人与托管设计](#3-机器人与托管设计)
4. [在线房间服务详细设计：table.js](#4-在线房间服务详细设计tablejs)
5. [服务端、WebSocket 与客户端通信](#5-服务端websocket-与客户端通信)
6. [前端应用与欢迎页详细设计](#6-前端应用与欢迎页详细设计)
7. [接口与数据格式](#7-接口与数据格式)
8. [安全、异常与并发控制](#8-安全异常与并发控制)
9. [配置项与测试钩子](#9-配置项与测试钩子)

---

## 1. 约定与基线

### 1.1 运行环境与全局命名

| 模块 | 模块化方式 | Node 导出 | 浏览器全局 | 纯逻辑 |
| --- | --- | --- | --- | --- |
| `js/engine.js` | UMD | `module.exports = factory()` | `window.ShuangShengEngine` | 是 |
| `js/bots.js` | UMD，依赖 engine | `module.exports = factory(require('./engine.js'))` | `window.ShuangShengBots` | 是 |
| `js/naming.js` | UMD | `module.exports = factory()` | `window.ShuangShengNaming` | 是 |
| `js/net.js` | IIFE 挂 `window.Net`（浏览器） | 不导出 | `Net`（由 app 使用） | 否 |
| `js/table.js` | CommonJS（Node） | `module.exports = Table` | 不加载 | 仅依赖 fs/path/crypto |
| `js/ws.js` | CommonJS（Node） | `module.exports = {upgrade, fail, encode, acceptKey, MAX_MESSAGE}` | 不加载 | 否 |
| `server.js` | CommonJS（Node） | 导出 server/rooms/常量/函数 | 不加载 | 否 |
| `js/app.js` | IIFE 浏览器脚本 | — | 内部 `G`，不暴露全局 | 否 |

- 页面按顺序加载 `engine.js`、`bots.js`、`naming.js`、`net.js`、`app.js`（以 `index.html` 实际顺序为准）。
- 领域层使用 ES5 风格函数/原型，无构建、无 ES Modules，可直接浏览器打开或用任意静态服务器访问。
- 代码注释与用户界面主要使用中文。

### 1.2 坐标与术语

- 座位索引 `0/1/2/3` 固定对应 `东/北/西/南`（`E/N/W/S`）；队伍：0、2 为 `N/S`（队 0），1、3 为 `E/W`（队 1）。
- 出牌顺序 `turn = (turn + 1) % 4`。
- 牌对象：`{ id, suit, rank, joker, deck }`：
  - 普通牌：`suit ∈ {'S','H','D','C'}`，`rank ∈ {2..14}`（11=J、12=Q、13=K、14=A），`joker: null`，`deck ∈ {0,1}`。
  - 王：`suit: null, rank: null, joker: 'SJ' | 'BJ'`。
  - 牌 ID 为 `'c0'..'c107'`，双副牌唯一。
- 轮次上下文 `ctx = { trumpRank: number, trumpSuit: 'S'|'H'|'D'|'C'|null }`；`trumpSuit=null` 表示无主（NT）。接口里的 `noTrump` 是结果字段/展示字段，引擎判定实际看 `trumpSuit`。

---

## 2. 领域层详细设计：规则引擎

文件：`js/engine.js`。所有函数无 DOM 依赖。

### 2.1 常量

| 常量 | 值 | 说明 |
| --- | --- | --- |
| `SUITS` | `['S','H','D','C']` | 黑桃、红桃、方块、梅花 |
| `NATURAL_RANKS` | `2..14` | 洗牌/生成牌组用 |
| `ORDER_RANKS` | `3..14` | 移除 2（常主）后的自然序；拖拉机相邻判定使用 |
| `TRUMP` | `'TRUMP'` | 有效花色为主牌时的内部标识 |
| `MIN_LEVEL` / `MAX_LEVEL` | `3` / `14` | 级数从 3 到 A |
| `TOTAL_POINTS` | `200` | 双副总分 |
| `POINT_THRESHOLD` | `80` | 闲家上台阈值 |
| `TEAMS` | `{0:'N/S', 1:'E/W'}` | 队伍展示名 |
| `DEFAULT_GROUP_ORDER` | `['const','main','C','D','S','H']` | 默认理牌分组顺序 |
| `DEAL_STYLE_ITERATIONS` / `STREAK` / `SINGLE_PAIR_BUDGET` | `800` / `250` / `1` | 发牌牌风爬山参数；单牌为主每家最多保留 1 对 |

### 2.2 牌力与主牌判定

- `isLevelCard(card, trumpRank)`：非王且 `rank === trumpRank`。
- `effectiveSuit(card, ctx)`：
  - 王 → `TRUMP`；
  - `rank === 2` → `TRUMP`（常主）；
  - 级牌 → `TRUMP`；
  - 若 `ctx.trumpSuit` 且花色相同 → `TRUMP`；
  - 否则返回原花色。
- `isTrump(card, ctx)`：`effectiveSuit === TRUMP`。
- `strength(card, ctx)` 数值阶梯（越大越强）：

| 牌 | 强度值 |
| --- | --- |
| 大王 `BJ` | 100000 |
| 小王 `SJ` | 90000 |
| 主花色级牌 | 80000 |
| 其他花色级牌 | 70000 |
| 主花色 2 | 60000 |
| 其他花色 2 | 59000 |
| 主花色普通牌 | `50000 + natRankIndex(rank, trumpRank)` |
| 副牌普通牌 | `natRankIndex(rank, trumpRank)`（0..10） |

- `natRankIndex(rank, trumpRank)`：在移除级牌后的 `3..14` 序列中的下标；同理级牌与 2 不参与。
- `identical(a,b)`：普通牌同花色同点数；王同类型（双副中每张最多两份）。
- `trumpLadder(card, ctx)`：给主牌拖拉机排序的梯队下标（越大越强）：
  - 有主花色：BJ=16、SJ=15、主花色级牌=14、其他级牌=13、主2=12、副2=11、主花色普通牌=`natRankIndex`(0..10)；
  - 无主（NT）：BJ=14、SJ=13、级牌=12、主2=11、副2=10（无主花色普通牌）。
- `pairLadderKey(oneCard, ctx)`：主牌用 `trumpLadder`，副牌用自然序下标，用于判断连对相邻。

### 2.3 牌型、跟牌与轮次结算

- `playType(cards, ctx)`：
  - 1 张 → `'single'`；
  - 2 张且 `identical` → `'pair'`；
  - 至少 2 对且同属一“花色序列”（主牌看 `trumpLadder`，副牌同花色看自然序），各对连续相邻 → `'tractor'`；
  - 其他合法分组返回 `null`（`isValidGrouping` 用于辅助判断）。
- `playSuit(playCards, ctx)` / `playStrength(playCards, ctx)`：提取领出/跟牌的花色序列与强度，用于合法性与胜负比较。
- `isLegalPlay(handBefore, played, trickPlays, ctx)`：
  - 必须至少 1 张且是 `handBefore` 的子集；
  - 领出时 `playType` 必须合法（单/对/拖拉机）；
  - 跟牌时须跟当前轮领出牌型/花色/张数；领出对子时若手中有该花色对子必须跟对子；无同花色牌时允许主牌毙牌或垫牌；
  - 具体实现为简化规则：同花色、同张数、有对跟对，不实现甩牌与严格拖拉机逐对匹配。
- `getLegalPlays(hand, trickPlays, ctx)`：枚举当前合法出牌集合，供真人提示、机器人与评估使用；这是所有自动策略的合法性底线。
- `resolveTrick(plays, ctx)`：在已出牌组中按牌型与主牌强度判定赢家；同强度先出者胜。
- `trickPoints(plays)`：汇总本轮所有牌的分值（5=5、10=10、K=10，其他 0）。
- `pointValue(card)`：王与普通牌非分牌为 0；`rank` 5/10/13 分别为 5/10/10。
- `kittyMultiplierForTrick(trickPlays, ctx)`：
  - 取本轮出现的最大张数合法牌型；`multiplier = 张数`；
  - 单张 1、对子 2、2 连对 4、3 连对 6、4 连对 8……；
  - 无有效牌型时返回 `{multiplier:1,type:null}`。

### 2.4 理牌与分组

- `sortGroupOf(card, ctx)` 只返回 6 个分组键：
  - `'const'`：王、级牌、常主 2；
  - `'main'`：已定主时的主花色普通牌；
  - `'C'/'D'/'S'/'H'`：各花色辅牌。
- `sortHand(hand, ctx)`：按 `effectiveSuit` 分组（顺序 C、D、S、H、TRUMP），组内按 `strength` 升序，并用 `typeKey` 兜底保证同对牌相邻。
- 应用层的显示顺序由 `G.groupOrder` / `G.groupOrder2` 与 `G.sortDir` 控制；`DEFAULT_GROUP_ORDER` 定义了默认展示分组顺序。拖拽只改整组顺序，不破坏组内对子相邻。

### 2.5 定主（亮主）设计

- `declarationRequirement(hand, trumpRank)`：统计王/2/级牌张数，返回 `{joker, two, level, ok}`，`ok = joker>0 && two>0 && level>0`。
- `possibleDeclarations(hand, trumpRank)`：
  - 不满足资格返回 `[]`；
  - 选取 `useJoker`（优先大王）与 `useTwo`（按 `SUITS` 序取第一张 2，仅作实际用牌展示）；
  - 对每个有至少 1 张级牌的花色生成形式一对象 `{trumpSuit, noTrump:false, strength:1, label, cards:[lv0], useJoker, useTwo}`；
  - 若该花色有至少 2 张级牌再生成形式二对象 `{strength:2, cards:[lv0,lv1], ...}`；
  - 按 `strength` 升序返回。
- `Round.canDeclare(seat)`：
  - 第一局（`determineZhuang=true` 且 `_zhuangSeat==null`）四人均可；
  - 其余情况坐庄人不能定主，其余三人可。
- `Round.declare(seat, declaration)`：
  - 必须处于 `declaring`、可定主，且 `declarationRequirement` 为 `ok`；
  - 若已有 `bestDeclaration`，新 `strength` 必须严格大于当前值（形式二可压形式一；同为形式一不能互改；形式二一旦出现无更高强度可压）；
  - 更新 `trumpSuit`（无主时 `null`）、`noTrump`、`declarerSeat`、`bestDeclaration`（深拷贝）；传 `null` 表示过。
- `declarationScore(hand, trumpRank, decl)`：
  - 无有效花色（`!decl || !decl.trumpSuit`）返回 0 分与说明；
  - 评分维度与权重：主花色张数（上限 9）×26、主花色大牌 A/K/Q/J（上限 4）×15、主花色级牌（上限 2）×10、王（上限 2）×14、常主 2（上限 4）×8、缺门（上限 2）×16、形式二锁主 +6、长而无大牌的弱副牌分牌敞口（上限 50）扣 12；
  - `raw` 经 `(raw - 15) / 65 * 100` 线性校准并夹到 0–100；返回 `{score, verdict:'high'|'mid'|'low', pros[], cons[]}`；
  - `verdict` 阈值：≥62 `high`，45–61 `mid`，<45 `low`。
- `Round.endDeclaring()`：
  - 第一局确定庄位：若有人定主，取定主者对家 `partnerOf(declarerSeat)` 挂庄并令 `defendingTeam = teamOf(zhuangSeat)`；无人定主则用 `rng` 随机取 0..3；
  - 无人定主则 `trumpSuit=null, noTrump=true, declarerSeat=null`；
  - 计算 `kittyFaceDown = (declarerSeat == null)`（测试可用 `opts.kittyFaceDown` 强制）；暗置时 `kittyPoints = sumPoints(kittyOriginal)`，否则 0；
  - 重新排序所有手牌，进入 `phase='kitty'`。

### 2.6 发牌牌风设计

- 5 种牌风（`DEAL_STYLES`）：

| id | 名称 | 目标 |
| --- | --- | --- |
| `balanced` | 均衡 | 完全随机（默认），不做调整 |
| `tractor` | 拖拉机多 | 增加成对与连对密度/长度 |
| `points` | 分数集中 | 5/10/K 向少数人集中（评分用平方和） |
| `trump` | 常主集中 | 大小王、级牌、常主 2 向少数人集中（平方和） |
| `single` | 单牌为主 | 降低成对概率，每家最多保留 1 对 |

- `Round._deal()`：洗牌 → 前 100 张分给四家各 25 张 → 剩余 8 张为 `kitty` 并复制到 `kittyOriginal` → 若是非均衡牌风调用 `applyDealStyle(hands, ctx(), style, rng)` → 排序 → 进入 `declaring`。
- `applyDealStyle` 算法概要：
  - 评分 `dealStyleScore(hand, ctx, style)` 对单家计算目标符合度；`points/trump` 使用平方和以鼓励集中，`tractor/single` 按成对/连对/单牌比例计分；
  - 从当前发牌出发进行贪心爬山交换：随机选两家各一张牌互换，只有总分提高才保留；最多 `DEAL_STYLE_ITERATIONS = 800` 次尝试，连续 `DEAL_STYLE_STREAK = 250` 次无收益提前结束；
  - 交换在定主前进行，统一使用 `trumpSuit=null` 的“未知主花色”视角；保持 108 张总数与底牌不变；`single` 风格限制每家最多保留 1 对；
  - `balanced` 直接返回，不执行交换，与未启用牌风一致。
- 应用层单机设置持久化 `G.dealStyle`；在线由房间 `Table.dealStyle` 控制并传到 `Round`。

### 2.7 `Round` 状态机与字段

`new E.Round(opts)` 接受：`defendingTeam`、`trumpRank`、`dealer`、`rng`、`dealStyle`、`determineZhuang`、`kittyFaceDown`（测试强制值）。

| 字段 | 类型/初值 | 说明 |
| --- | --- | --- |
| `defendingTeam` | 0/1 | 坐庄队 |
| `trumpRank` | number | 本局级牌等级（= 坐庄队等级） |
| `dealer` | 0..3 | 当前庄位/候选庄位 |
| `rng` | function | 可注入确定性随机源 |
| `dealStyle` / `dealStyleApplied` | string / 对象 | 牌风及实际应用结果 |
| `determineZhuang` / `_zhuangSeat` | bool / null / seat | 第一局选庄标记与结果 |
| `trumpSuit` / `noTrump` | null / true | 主花色；初始无主 |
| `declarerSeat` / `bestDeclaration` | null | 定主者与当前最优定主 |
| `hands` / `kitty` / `kittyOriginal` / `discarded` | 数组 | 四家手牌、底牌、原始底牌、扣底 |
| `kittyFaceDown` / `kittyPoints` | bool / number | 暗置标记与底牌原始分 |
| `kittyMultiplier` / `kittyAwarded` / `kouDi` / `lastTrickType` | 1/0/false/null | 抠底结果 |
| `phase` | `'declaring'` 起 | `dealing → declaring → kitty → playing → scoring` |
| `trickPlays` / `trickIndex` / `leadSeat` / `turn` | — | 当前轮、轮次索引、领出与当前行动座位 |
| `points` / `captured` | `{0:0,1:0}` / `{0:[],1:[]}` | 双方得分与分牌明细 |
| `order` | `[]` | 出完顺序（头游→末游） |
| `events` | `[]` | 牌局事件日志（`deal/declare/.../kittyScored`） |

**Round 关键方法：**

- `declarationOptions(seat)` / `declarationRequirement(seat)`：委托给引擎函数。
- `zhuangSeat()`：若 `_zhuangSeat` 已定返回之；否则若 `determineZhuang` 返回 `null`；否则取 `dealer` 并在不属于 `defendingTeam` 时顺延一位。
- `canDeclare(seat)`、`declare(seat, decl)`：见 2.5。
- `endDeclaring()`：见 2.5，随后可进入底牌阶段。
- `kittySeat()`：恒为 `zhuangSeat()`（底牌归坐庄人取，与谁定主无关）。
- `pickupKitty()`：非暗置时把 8 张底牌并入手牌并排序，返回 bool；暗置时拒绝。
- `skipKitty()`：暗置时清空 `discarded`、置 `kittyMultiplier=1/kittyAwarded=0/kouDi=false`，直接 `beginPlaying()`。
- `beginPlaying()`：`phase='playing'`，`turn = zhuangSeat()`（坐庄人首出），重置 `trickPlays` 与 `trickIndex`。
- `discardKitty(seat, cards)`：非暗置、指定为 `kittySeat()`、恰好 8 张且在手；移除 8 张、记录 `discarded` 与 `kittyPoints`、排序后进入出牌。
- `legalPlays(seat)` / `play(seat, cards)`：
  - `play` 校验阶段、轮次、合法性后从手牌移除；
  - 手牌为空时记录 `order` 并发出 `finished`；
  - 记录当前 `trickPlays`；第 4 家出完时 `resolveTrick` + `trickPoints`，分数计入赢家队伍、分牌加入 `captured`，清空本轮并设置下轮 `turn/leadSeat = winner`；
  - 当 `order.length === 4`（四家均出完）：计算末轮赢家与底牌归属：`lastTeam = teamOf(lastTrickWinner)`，`kou = !kittyFaceDown && lastTeam !== defendingTeam`，`km = kittyMultiplierForTrick(lastPlays, ctx)`，`kittyMultiplier = kou ? km.multiplier : 1`，`kittyAwarded = kittyFaceDown ? 0 : kittyPoints * kittyMultiplier`，加到 `points[lastTeam]`；若 `kittyAwarded>0` 把底牌中的分牌加入 `captured[lastTeam]`；发出 `kittyScored`；进入 `scoring`，返回 `{ok:true, trickDone:true, roundDone:true, ...}`。
- `scoringResult(teamLevels)`：组装对局结果并调用 `advanceRound`，附带 `kittyMultiplier/kittyAwarded/kouDi`。
- 注意：`score` 与 `upgrade` 判定由 `advanceRound` 统一处理，规则表见 2.8。

### 2.8 升级与庄位轮转

`advanceRound(teamLevels, result)`：

- 入参含 `defendingTeam`、`points`、`order`（头游→末游顺序）；
- 令闲家得分 `O = points[1 - defendingTeam]`；
- 判定 `winnerTeam`、`advance`、`reason`：
  - `O < 80`：坐庄方守庄；若坐庄方双上（`order[0]` 与 `order[1]` 同队）→ +3；否则 `O===0` 大光 +3；`O<40` 小光 +2；其余（40–79）+1；
  - `O >= 80`：闲家夺庄；若闲家双上 → +3；否则 `O<120` 上台不升级 +0；否则 `advance = 1 + floor((O - 120) / 40)`；
- `levels[winnerTeam] = min(MAX_LEVEL, levels[winnerTeam] + advance)`；返回 `{winnerTeam, defendingTeamNext:winnerTeam, advance, reason, oppPoints, levels, detail}`。
- `checkGameOver(levelsBefore, advResult)`：若升级前 `levelsBefore[winnerTeam] >= MAX_LEVEL`（即已达 A）且本局获胜，返回 `{over:true,winnerTeam}`；否则 `{over:false,winnerTeam:null}`。
- `nextDealerSeat(prevDealer, prevDefendingTeam, winnerTeam)`：
  - 坐庄方获胜（`winnerTeam === prevDefendingTeam`）→ 原庄位不变（连任）；
  - 闲家夺庄 → `(prevDealer + 1) % 4`，若不属于新坐庄队再前进一步（保证落在新坐庄队成员上）。

### 2.9 评估辅助

- **定主评分**：见 2.5。
- **扣牌评估**：`evaluateKeptHand(hand, ctx)` 对留下 25 张评分（0–100）并换算胜率估计；`discardStrategies(hand33, ctx, opts)` 生成四种策略（留主控场、造缺门、保分避险、均衡不拆对）的扣牌候选、评分与胜率；策略评分综合留牌强度与底牌分风险。
- **出牌评估**：`evaluatePlay(play, ctx, info)`、`playTier`、`cardTier`、`breaksPair`、`countUnseenBeaters`、`typeKey`、`combinations` 等；评估在 `bots.js` 中组合成 `playStrategies`，返回候选、评分、胜率与推荐。
- **计分结果展示**：`points/captured` 支撑“本局得分 · 分牌明细”，暗置底牌不记入 `captured`。

---

## 3. 机器人与托管设计

文件：`js/bots.js`，依赖 `engine.js`。

### 3.1 难度与机器人决策

| 难度 | 定主 | 扣底 | 出牌 |
| --- | --- | --- | --- |
| `easy` 简单 | 评分门限 45，且仅 30% 概率定主 | 简单避分 | 在 6 个候选策略中随机选一手合法牌，不用记牌 |
| `medium` 中等 | 评分门限 50，选最高分组合；不覆盖队友 | 避分、不拆对、保主 | 用 `playStrategies`（不传记牌记忆）取评分最高 |
| `hard` 困难 | 评分门限 50，选最高分组合；不覆盖队友 | 强化避分、保主、不拆对 | 同上并注入 `memoryFor('hard', memory)` 记牌分析 |

- `botDeclare(hand, trumpRank, currentBest, difficulty, seat, defendingTeam)`：
  - 取 `possibleDeclarations`，过滤必须严格强于 `currentBest` 的选项；
  - 用 `declarationScore` 评分并取最高；
  - 低于对应门限返回 `null`（不定主）；简单难度额外概率限制；
  - `currentBest` 来自队友时不会尝试覆盖（通过强度过滤）。
- `botDiscardKitty(hand33, ctx, difficulty)`：从 33 张中选择 8 张扣底，困难更强调避分、保主、不拆对。
- `botChoosePlay(hand, trickPlays, ctx, seat, difficulty, memory)`：
  - 调用 `playStrategies(hand, trickPlays, ctx, seat, {memory: memoryFor(...)})`；
  - 返回的候选均已通过 `getLegalPlays` 校验；
  - `easy` 随机选择一个候选；`medium/hard` 用 `bestStrategy` 取得分最高者。

### 3.2 六种托管/评估策略

`AUTO_STRATEGIES` 是唯一数据源（设置下拉框与评估共用）：

| id | 名称 | 设计意图 |
| --- | --- | --- |
| `follow` | 跟牌省牌 | 能不赢就不赢，先不动主、再按 tier/分牌权重/强度选最省的一手；领出优先最低的非主非分单张。 |
| `grab` | 抢分激进 | 有便宜赢法就赢，尽量收 5/10/K；领出用高张立牌；作为队友领先时的例外仍可抢。 |
| `defend` | 避分防守 | 有把握才抢，否则垫最小分且不拆主；队友领先时不压。 |
| `team` | 配合队友 | 队友领先时不压队友，末手优先喂分（且不把赢家翻给对手）；领出优先对子/低非主非分。 |
| `control` | 控主稳打 | 主牌多时优先消耗对手主（领主对），否则垫最长副牌；尽量保留主牌控场。 |
| `random` | 随机动手 | 随机选一个合法候选（娱乐/测试）。 |

- `pickCandidate(strategy, legal, hand, trickPlays, ctx, seat, memory)`：
  - 领出时走 `autoLead(strategy,...)`；
  - 跟牌时用 `wouldWin`/`isPartnerWinning`/`trickPoints` 判断是否值得抢；
  - 队友领先：除 `grab` 外不压，末手非 `follow` 策略通过 `feedPartnerPlay` 尝试喂分且不翻给对手；
  - 通用兜底：`cheapestSafe` 优先少送分、不拆主、强度最小；`cheapestSafeNoTrump` 优先不垫主。
- `playStrategies(hand, trickPlays, ctx, seat, opts)`：
  - 对每个策略生成候选并去重/补齐，保证至少 `need`（3）种不同出法（候选不足时用其他策略补位，详见源码 `guard < 8` 循环）；
  - 每项包含策略信息、`play`、`score`、`winRate` 等评估字段；`bestStrategy` 取评分最高项。
- `autoChoosePlay(strategy, hand, trickPlays, ctx, seat, memory)`：供托管直接调用，先取 `getLegalPlays`，再 `pickCandidate`，无结果回退 `legal[0]`。
- 底线：所有自动策略只从 `getLegalPlays` 的合法集合中选牌；队友在赢时不压（`grab` 为策略特性例外）；赢不了时优先少送分、不拆主。
- 导出：`DIFFICULTIES`、`AUTO_STRATEGIES`、`autoStrategyName`、`botDeclare`、`botDiscardKitty`、`botChoosePlay`、`autoChoosePlay`、`playStrategies`、`bestStrategy`、`pickCandidate`、`memoryFor`、`_internals`。

---

## 4. 在线房间服务详细设计：table.js

文件：`js/table.js`，CommonJS 导出 `Table`。

### 4.1 常量与工具

| 名称 | 值 | 说明 |
| --- | --- | --- |
| `DIRS` / `DIR_LABEL` | `['E','N','W','S']` / `{E:'东',N:'北',W:'西',S:'南'}` | 座位方位 |
| `PLACE_NAMES` | `['头游','二游','三游','末游']` | 名次展示 |
| `BOT_DELAY_MS` | 420ms | 机器人定主/扣底停顿默认值（可被 `opts.botDelayMs` 覆盖） |
| `PLAY_DELAY_MS` | 300ms | 机器人出牌停顿默认值 |
| `KITTY_FACE_DOWN_MS` / `MS2` | 900ms / 1400ms | 底牌暗置提示两段延时 |
| `NEXT_ROUND_AUTO_MS` | 120000ms | 结算后自动开始下一局的等待时间 |
| `ABSENT_GRACE_MS` | 8000ms | 掉线/离开宽限默认值 |
| `DECLARE_THINK_MS` | 15000ms | 定主思考默认值；`clampThink(v)` 限制 0–60000 并四舍五入 |
| `newToken()` | `'t' + 递增序号 + 12 位随机十六进制` | 房间身份令牌 |
| `makeName(used)` | `Naming.randomName(used)`，失败回退 `'玩家'` | 自动取名 |
| `declUseLabel(decl)` | 王 → 级牌 → 2 的完整用牌展示 | 兼容旧快照缺少 `useJoker/useTwo` |

### 4.2 `Table` 构造与字段

构造参数（均可选，便于服务端与测试注入）：`code`、`dataDir`、`rng`、`trickDisplayMs`（默认 2000）、`botDelayMs`、`playDelayMs`、`difficulty`（默认 medium）、`dealStyle`（默认 balanced）、`declareThinkMs`、`absentGraceMs`。

| 字段 | 含义 |
| --- | --- |
| `code` | 房间名（二字吉庆） |
| `dataDir` | 该房间记录目录（`SS_DATA/<code>`），无则为 null（测试/不落盘） |
| `phase` | `lobby` / `declare` / `kitty` / `playing` / `roundEnd` / `gameOver` |
| `seats` | 长度 4：`null` 或真人/机器人条目 |
| `spectators` | 看客条目数组 |
| `tokens` | `Map<token, entry>`，entry 字段：`{token, name, seat, isBot, connected, lastSeen}`；机器人条目为 `{isBot:true,name,seat,connected:true}`（无 token） |
| `auto` | `{seat: {on, strategy, intervalMs}}` 按座位托管配置 |
| `seq` | 状态版本号；每次 `_changed()` 递增 |
| `round` | 当前 `E.Round`（大厅时为 null 或上一局对象处理见流程） |
| `roundNo` | 当前局号（从 1 开始） |
| `levels` | `{0:级牌,1:级牌}`，初始 3/3 |
| `defendingTeam` / `prevDefendingTeam` | 当前坐庄队 / 上一局坐庄队 |
| `dealer` | 庄位（用于 `nextDealerSeat`） |
| `stats` | `{rounds, teamWins:{0,1}, totalPoints:{0,1}, bestAdvance:{0,1}}` |
| `record` | 最近一局记录（大厅/开局前为 null） |
| `gameOver` / `winnerTeam` | 比赛结束状态与冠军队 |
| `difficulty` / `dealStyle` / `declareThinkMs` | 房间设置（东家可在大厅修改） |
| `declareThinking` / `declareEndsAt` | 定主思考标志与截止时间戳 |
| `declareOrder` / `declareIdx` / `declareActed` | 定主固定次序（从 `dealer+1` 起循环 4 人）、索引、每座位是否已行动 |
| `pendingType` / `pendingSeat` | 当前等待动作 `'declare'` / `'kitty'` / `'play'` / `null` 与座位 |
| `memory` / `roundLog` | 记牌器已出牌列表、逐轮日志 |
| `showingTrick` / `lastTrick` / `centerMsg` | 轮次展示状态、最近轮、中央提示文案 |
| `_pumping` / `_pumpWanted` / `_runToken` | 异步排空循环防重入/补跑标记与取消令牌 |
| `_roundEndTimer` / `_absentTimer` | 结算自动下一局与缺席接管定时器 |
| `_listeners` / `lastSeen` | 状态监听器与最后活动时间 |

### 4.3 订阅与状态变更

- `onStateChange(fn)` 注册监听器；`server.js` 在房间创建时注册广播回调。
- `_changed()`：`seq++`、`lastSeen = Date.now()`，依次调用所有监听器（异常仅打印 `[table] listener error`）。

### 4.4 身份、落座与房间主持

#### `join(name)`

1. `name` 去空格并截断 16 字符；空则用 `makeName(this.usedNames())` 生成二字文雅词。
2. `_pruneSpectators()` 清理掉线超过 5 分钟的看客并删除其令牌；同时清理同名且 `connected=false` 的旧看客幽灵条目。
3. 创建新 token 与 entry（`connected=true`, `seat=null`）。
4. **同名回座优先**：扫描四座，若存在 `!isBot && !connected && name === name` 的座位，删除旧令牌，把新 entry 放到该座位。
5. 否则若在大厅：取第一个空位落座；无空位进入 `spectators`。
6. 否则（牌局已开始且非回座）：加入 `spectators`。
7. `_changed()`；若已落座则 `_pump()`（可能正等待该玩家）；返回 `{token, seat, spectator}`。

#### 其他动作

| 方法 | 条件与行为 |
| --- | --- |
| `_sit(token, dir)` | 仅 `phase==='lobby'`；`dir` 必须在 `DIRS` 中且该位为空或已是自己；移动时清空原座位并移出看客；返回 `{ok:true,seat}` 或错误。 |
| `_watch(token)` | 若已看客直接成功；牌局中（非 lobby）拒绝“牌局进行中不能转看客”；大厅中释放座位并加入看客。 |
| `_leave(token)` | 牌局进行中：不释放座位，只把 `connected=false`、更新 `lastSeen`、安排缺席泵并 `_changed()`，返回 `{ok:true,seat,handoff:true}`；大厅中真正释放座位、移出看客、删除令牌，返回 `{ok:true,left:true}`。 |
| `hostSeat()` | 若东家（座位 0）为在线真人返回 0；否则返回第一个在线真人座位；无则 -1。 |
| `_isHost(token)` | 需在座；若东家为在线真人只允许座位 0；若东家为机器人/空位/掉线则任意在座真人可为房主（返回 true）。 |
| `_anyHumanSeated()` | 四座中是否存在非机器人座位。 |
| `_canStart()` | `phase==='lobby'`、四座均非空、且至少一名真人。 |
| `_setBot(token, dir, on)` | 仅大厅且房主；`on=true`：若已有真人，须 `_otherHumanSeated(idx)` 为真（至少留 1 真人），把原真人移入看客；生成机器人条目（文雅名）。`on=false`：清空机器人或真人座位，真人入看客。 |
| `_setSettings(token, s)` | 仅大厅且房主；校验 `difficulty ∈ {easy,medium,hard}`、`dealStyle ∈ {balanced,tractor,points,trump,single}`、`declareThinkMs` 有限数并 `clampThink`。 |
| `_start(token)` | 需房主且 `_canStart()`；`_resetMatch()` 后 `_startRound()`。 |
| `_resetMatch()` | 重置轮次/等级/庄位/统计/记录/定主状态等为初始值（`roundNo=0`，随后 `_startRound` 自增为 1）。 |

#### 动作分发 `act(token, action)`

先校验令牌存在并更新 `lastSeen`，再按 `action.type` 分发：

| type | 参数 | 调用 | 关键校验/说明 |
| --- | --- | --- | --- |
| `sit` | `dir` | `_sit` | 大厅、空位/自己 |
| `watch` | — | `_watch` | 牌局中拒绝 |
| `leave` | — | `_leave` | 牌局中保留座位转缺席；大厅真正退出 |
| `bot` | `dir, on` | `_setBot` | 房主、大厅 |
| `settings` | `difficulty?, dealStyle?, declareThinkMs?` | `_setSettings` | 房主、大厅 |
| `start` | — | `_start` | 房主、四座齐且 ≥1 真人 |
| `declare` | `index` | `_doDeclare(token, Number(index))` | 见 4.6 |
| `declarePass` | — | `_doDeclare(token, -1)` | 同上 |
| `kittyDiscard` | `ids: string[]` | `_doKittyDiscard` | 等 `kitty`、恰好 8 张且全在手 |
| `play` | `ids: string[]` | `_doPlay` | 等 `play`、当前轮次、合法牌型 |
| `auto` | `on, strategy?, intervalMs?` | `_doAuto` | 仅非看客；间隔限制 50–6000ms；关托管释放被占 pending |
| `nextRound` | — | `_doNextRound` | `phase==='roundEnd'` 且在座 |
| `restart` | — | `_doRestart` | `phase==='gameOver'` 且在座；清空本轮并回到 lobby |

成功时（`out.ok !== false`）执行 `_changed()` 与 `_pump()`。失败返回 `{ok:false,error}`，服务端映射为 HTTP 409；未知动作返回错误。

### 4.5 异步驱动循环

- `_pump()`：
  - 置 `_pumpWanted = true`；若已在 `_pumping` 直接返回；
  - 记录当前 `_runToken`，循环执行 `_advance(tk)`，直到返回 false 且无新请求或被取消（令牌变化）。
  - 捕获异常打印 `[table] 驱动异常:`。
- `_advance(tk)`：
  - 校验 `tk === _runToken`；大厅/`roundEnd`/`gameOver` 直接返回 false；
  - 若 `showingTrick`：等待 `trickDisplayMs` 后清空展示并 `_changed()`，继续；若 `trickDisplayMs<=0` 立即清空；
  - 按 `phase` 分派 `_advanceDeclare` / `_advanceKitty` / `_advancePlay`。
- 所有异步 `delay` 之后都校验 `tk === _runToken` 与阶段/对象未被重置；`restart` 会 `_runToken++` 取消旧循环。

#### 定主：`_advanceDeclare(tk)`

1. **定主思考阶段**（`declareThinking` 为真）：
   - 清空任何 `pendingType/pendingSeat`；
   - 计算剩余毫秒 `declareEndsAt - now`；未到则 `await delay(min(left, 100))` 后返回 true 循环等待（可被取消令牌中断）；
   - 到点：`declareThinking=false`、`declareEndsAt=0`、`_changed()`，继续。
2. 若 `_allDeclareActed(r)`（所有有资格的座位均已行动）→ `_finishDeclare()`。
3. **机器人/托管/缺席优先**：按 `declareOrder` 找第一个未行动且有资格的 `_botLikeDeclareSeat`（机器人、托管开启、或缺席超宽限）：
   - 清 pending，`await delay(botDelayMs)`；
   - 校验取消/阶段/思考状态/是否仍为 bot-like；
   - 调 `Bots.botDeclare(...)`，若成功 `r.declare(botSeat, decl)` 并更新 `centerMsg`；标记 `declareActed[botSeat]=true`，`_changed()`，返回 true（继续循环）。
4. 否则按 `declareOrder` 找第一个未行动的真人：设置 `pendingType='declare', pendingSeat=humanSeat`，`_changed()` 后返回 false 等待真人动作。
5. `_finishDeclare()`：`r.endDeclaring()`，`phase='kitty'`，清 pending/思考状态/底牌标志，`_changed()` 返回 true。

**`_doDeclare(token,index)` 细节：**

- 校验：令牌存在、牌局已开始、`phase==='declare'`、非看客、`round.phase==='declaring'`、该座位 `declareActed` 为 false、`r.canDeclare(seat)` 为真；
- 允许行动时机：定主思考期间任意合规真人均可提前行动；定主中仅当 `pendingType==='declare' && pendingSeat===seat`；
- `index < 0`：`r.declare(seat, null)`（过）；否则从 `r.declarationOptions(seat)[index]` 取选项，要求比 `bestDeclaration` 更强，再 `r.declare(seat, o)`；
- 记录中心提示（`定主/改定主 + declUseLabel`）、`declareActed[seat]=true`、`declareIdx++`，若当前 pending 是该座位则清空 pending；返回 `{ok:true}`。

#### 底牌：`_advanceKitty(tk)`

- 若 `r.kittyFaceDown`（无人定主）：
  - 首次：置 `_kittyFaceDownDone`，显示“无人定主 · 底牌暗置，本局不取不扣”，等待 `KITTY_FACE_DOWN_MS`（900ms）；
  - 调 `r.skipKitty()` 或 `r.beginPlaying()`，显示“底牌暗置 · 共 N 分不入局（局末翻开展示）”，再等待 `KITTY_FACE_DOWN_MS2`（1400ms）；
  - 清提示，`phase='playing'`，`_changed()` 返回 true。
- 非暗置：
  - 首次（`!_kittyPicked`）：置位并 `r.pickupKitty()`；确定 `ks = r.kittySeat()`；
    - 若 `ks` 是真人且未托管、未缺席：设置 `pendingType='kitty', pendingSeat=ks`，`_changed()` 返回 false 等待真人扣牌；
    - 否则 `await delay(botDelayMs)` 后校验取消/阶段，调 `Bots.botDiscardKitty(r.hands[ks], r.ctx(), difficulty)` 并 `r.discardKitty`；失败则 `r.beginPlaying()`；清 pending，`phase='playing'`，`_changed()` 返回 true。
  - 后续进入 `_doKittyDiscard` 校验并 `r.discardKitty(seat,picked)`，清 pending，`phase='playing'`。

#### 出牌：`_advancePlay(tk)` 与 `_applyPlay`

- 若 `r.phase==='scoring'` → `_finishRound()` 返回 true；若 `r.phase!=='playing'` 返回 false。
- 当前座位 `seat=r.turn`；判断 `isBot` / `auto` / `absent`：
  - 都不是：若 pending 不是该座位，设 `pendingType='play', pendingSeat=seat`、`_changed()`；返回 false 等真人。
  - 是：清 pending；等待时间 `ms = (isBot||absent) ? playDelayMs : auto[seat].intervalMs || 600`；
  - 延迟后重新校验取消/阶段/轮次；若等待期间本人回来（不再是 bot/auto/absent）则把 pending 交还本人并返回 false；
  - 选择出牌：`isBot||absent` 用 `Bots.botChoosePlay(hands, trickPlays, ctx, seat, difficulty, memory)`；否则用 `Bots.autoChoosePlay(strategy, ..., memory)`；无结果时回退 `r.legalPlays(seat)[0]`；无合法牌返回 false；
  - `_applyPlay(seat, cards)` 并 `_changed()` 返回 true。
- `_applyPlay(seat, cards)`：
  - 校验合法并调用 `r.play(seat, cards)`；
  - 将出的牌追加到 `memory.played`；
  - 若 `res.trickDone`：构造 `lastTrick = {plays, winner, points, index}`；将本轮摘要（index、plays、winner、points、scoreAfter）追加到 `roundLog`；当 `trickDisplayMs>0` 设置 `lastTrick/showingTrick=true` 和中心提示“X 收本轮 +N 分”；等待展示由 `_advance` 处理。
- `_doPlay(token, ids)`：
  - 校验 `phase==='playing'`、非看客、`round.phase==='playing'`、`r.turn===seat`、pending 是 `play` 且为本人；
  - `ids` 非空、全部在手中且无重复（用 `used` 去重）；`E.isLegalPlay(hand, cards, r.trickPlays, r.ctx())`；
  - `_applyPlay`，清 pending，返回 `{ok:true}`。

### 4.6 开局、结算与下一局

- `_start(token)` → `_resetMatch()` + `_startRound()`。
- `_startRound()`：
  - 清除 `_roundEndTimer`；
  - `roundNo++`；`dealer = E.nextDealerSeat(dealer, prevDefendingTeam, defendingTeam)`；
  - 新建 `E.Round({defendingTeam, trumpRank: levels[defendingTeam], dealer, dealStyle, determineZhuang: roundNo===1, rng})`；
  - 重置 `memory/roundLog/pending/showingTrick/lastTrick/centerMsg/_kittyPicked/_kittyFaceDownDone`；
  - `declareOrder = [ (dealer+1)%4, ... ]` 共 4 个座位；`declareIdx=0`、`declareActed=[false×4]`；
  - `declareThinking = declareThinkMs > 0`，`declareEndsAt = now + declareThinkMs`（若开启）；
  - `phase='declare'`；`_changed()`；`_pump()`。
- `_finishRound()`（由 `_advancePlay` 在 `r.phase==='scoring'` 时调用）：
  - `scoring = r.scoringResult(levels)`；`over = E.checkGameOver(before, scoring)`（`before` 为升级前等级副本）；
  - 更新统计：`rounds++`、`teamWins[winnerTeam]++`、`totalPoints[team] += r.points[team]`、`bestAdvance[winner] = max(...)`；
  - 构造 `record`（字段见第 7 节），`this.record = record`，`_saveRecord(record)`；
  - 更新 `levels = scoring.levels`、`defendingTeam = scoring.defendingTeamNext`；若 `r.zhuangSeat()!=null` 更新 `dealer = r.zhuangSeat()`；`prevDefendingTeam = r.defendingTeam`；
  - 清 pending；`gameOver = over.over`、`winnerTeam`；`phase = over ? 'gameOver' : 'roundEnd'`；
  - 若未结束，设置 `_roundEndTimer`（`NEXT_ROUND_AUTO_MS=120000ms`）到点若仍为 `roundEnd` 自动 `_startRound()`；`_changed()`。
- `_doNextRound(token)`：需在座且 `phase==='roundEnd'`，调用 `_startRound()`。
- `_doRestart(token)`：需在座且 `phase==='gameOver'`；`_runToken++` 取消旧循环与结算定时器；`_resetMatch()`，清空 `round/roundLog/memory`，`phase='lobby'`，清 pending/思考/展示状态，保留座位、看客、设置与记录。

### 4.7 断线与缺席接管

- `connect(token)`：存在则将 `connected=true`，若原为离线则 `_changed()`，否则刷新 `lastSeen`。
- `disconnect(token)`：置 `connected=false`、刷新 `lastSeen`、`_changed()`；若该条目在座（`seat!=null`）调用 `_scheduleAbsentPump()`。
- `_absentSeat(s)`：`!s || s.isBot || s.connected !== false` 返回 false；否则 `now - (s.lastSeen||0) > absentGraceMs` 为真即缺席。
- `_scheduleAbsentPump()`：清旧定时器，设置 `absentGraceMs + 100ms` 后调用 `_pump()`；定时器 `unref()`。
  - 设计原因：牌局在等待真人时会停止推进，宽限到期需主动“推一把”让机器人接管。
- `_pruneSpectators()`：清理 `connected===false && now-lastSeen > 5*60*1000` 的看客并删令牌。
- 同名回座只匹配 `!isBot && !connected && name`，换发新 token 并作废旧 token；客户端需用同名重新加入（刷新页面因 sessionStorage 保存的 token 可直接重连原 token；WS 重连调用 `connect` 恢复在线）。
- 离开房间与断线区别：大厅 `leave` 真正退出；牌局中 `leave` 等同离席保留座位，超过宽限由机器人接管；看客在牌局中 `leave` 只是标记离线，大厅看客 `leave` 会从名单移除。

### 4.8 快照裁剪：`snapshot(token)`

`snapshot(token)` 是唯一向客户端暴露房间状态的入口；未知 token 视为看客（`isSpec=true`, `mySeat=-1`）。返回对象字段：

| 字段 | 说明 |
| --- | --- |
| `seq`、`code`、`phase`、`ts` | 版本号、房间名、Table 阶段、时间戳 |
| `me` | `{seat, spectator, name}` |
| `names` | 四座名字或 null |
| `bots` | 四座是否机器人布尔数组 |
| `absent` | 四座真人是否缺席超宽限 |
| `dirs`、`dirLabels` | 方位数组与标签表 |
| `stats`、`record`、`recordCount`、`gameOver`、`winnerTeam` | 比赛统计、最近记录、记录数、终局状态 |
| `auto`、`difficulty`、`dealStyle`、`declareThinkMs` | 托管与房间设置 |
| `lobby` | 所有阶段均携带：`seats`（方位、标签、empty、isBot、name、connected、absent、auto、isMe）、`spectators`（name、isMe、connected、left）、`hostSeat`、`isHost`、`canStart`、`ready`、`running` |
| `round` | 当前局详情或 `null` |

`round` 段字段：

- 基础：`roundNo`、`dealer`、`defendingTeam`、`levels`、`trumpRank`、`trumpSuit`、`noTrump`、`dealStyle`、`enginePhase`、`turn`、`leadSeat`、`trickIndex`、`trickPlays`、`points`、`captured`、`order`、`bestDeclaration`、`declarerSeat`、`zhuangSeat`、`kittySeat`、`kittyFaceDown`、`kittyPoints`、`kittyMultiplier`、`kittyAwarded`、`kouDi`、`lastTrickType`。
- 手牌/底牌裁剪：
  - `handCounts`：四家手牌张数（公开）；
  - `hands`：**看客**返回四家完整手牌；**非看客**仅 `hands[mySeat]` 返回完整手牌，其余为 `null`；
  - `kitty`、`kittyOriginal`：**仅看客**返回完整数组，否则 `null`；
  - `discarded`：仅看客、扣牌座位本人、或 `enginePhase==='scoring'` 时返回，否则 `null`；
  - `mine`：非看客返回 `{seat, hand, canDeclare, declareOptions, declareReq}`；看客为 `null`。`declareOptions/declareReq` 仅在 `myDeclareOpen`（本机在思考期可提前定主，或定主中轮到本人 pending）时下发，否则为 null。
- 过程信息：`lastTrick`、`showingTrick`、`centerMsg`、`roundLog`、`played`（公开记牌数据）、pending 与定主倒计时字段（`pendingSeat`、`pendingType`、`declareIdx`、`declareCount`、`declareThinking`、`declareEndsAt`、`declareRemainingMs`、`declareActed`）。
- 说明：源码中定义了 `revealKitty` 变量但最终未在快照构造中使用；实际裁剪以 `kitty/kittyOriginal`（仅看客）与 `discarded` 条件为准；任何非看客不会在 `round.hands` 之外获得他人手牌。

### 4.9 记录持久化

- `_saveRecord(rec)`：
  - 清空 `_records` 缓存；无 `fs/path/dataDir` 时直接返回；
  - `fs.mkdirSync(dataDir, {recursive:true})`；
  - 文件名 `round-` + 局号补零到至少 3 位 + `.json`（`round-001.json`）；局号超过 3 位按原样（如 `round-1000.json`）；
  - `fs.writeFileSync(path.join(dataDir,name), JSON.stringify(rec), 'utf8')`；异常打印 `[table] 保存回顾失败:`，不抛出、不回滚。
- `recordList()`：
  - 优先返回缓存；否则合并当前内存 `record` 与目录中匹配 `/^round-\d+\.json$/` 的文件；
  - 文件按名称排序；逐个 `JSON.parse`，坏文件跳过；若与当前内存 `record` 同局号则避免重复；
  - 最终按 `round` 数字升序排序并缓存到 `_records`。
- `getRecord(n)`：遍历 `recordList()` 查找 `round === n`；找不到返回 null。

---

## 5. 服务端、WebSocket 与客户端通信

### 5.1 `server.js`

#### 配置

- `PORT = Number(process.env.PORT) || 8080`
- `ROOT = __dirname`
- `DATA_DIR = process.env.SS_DATA || path.join(ROOT, 'data')`
- `envInt(name, dflt)`：读取环境变量，非有限数或 `<0` 时使用默认值。
- `HEARTBEAT_MS = Math.max(200, envInt('SS_HEARTBEAT_MS', 25000) || 25000)`（0 或非法回退 25000）。
- 房间默认参数通过 `getOrCreateRoom` 传入 `Table`：`botDelayMs: envInt('SS_BOT_DELAY_MS')`、`playDelayMs: envInt('SS_PLAY_DELAY_MS')`、`absentGraceMs: envInt('SS_ABSENT_GRACE_MS')`、`trickDisplayMs: envInt('SS_TRICK_MS')`、`declareThinkMs: envInt('SS_DECLARE_THINK_MS')`；未设置/非法由 `Table` 内置默认处理（注意 `SS_TRICK_MS=0` 有效，可关闭展示延时）。
- 启动时 `fs.mkdirSync(DATA_DIR, {recursive:true})`。
- 仅 `require.main === module` 时 `server.listen(PORT)` 并打印本机地址、数据目录。

#### 房间与命名

- `AUSPICIOUS_CHARS`：108 个吉庆字；`makeCode()` 用 `crypto.randomInt` 随机取两个不同字，尝试 500 次避开现有 `rooms` 重名；失败抛出异常（极小概率/耗尽）。
- `getOrCreateRoom(codeOrNull)`：若给定 code 且已存在则返回；否则生成/确定 code，创建 `Table` 并注册 `onStateChange` 回调 `broadcastSoon(code)`，加入 `rooms`。
- `roomSummary(t)`：`{code, phase, roundNo, seats, humans, bots, spectators, openSeats, live}`；`live` 表示是否存在 `connected` 令牌。
- `listRooms()`：过滤“无人在线、仍在大厅、且 `now-lastSeen >= 120000`”的冷房间；按 `live` 降序、阶段权重（playing/declare/kitty=0, roundEnd=1, gameOver=2, lobby=3）升序、房名中文排序。

#### 静态资源服务 `serveStatic(req,res,pathname)`

- `decodeURIComponent(pathname)`；`/` 映射为 `/index.html`。
- 通过 `path.normalize(path.join(ROOT, rel))` 并校验 `abs === ROOT || abs.startsWith(ROOT + path.sep)` 防目录穿越，越界返回 403 JSON。
- 仅当目标存在且是普通文件才服务，否则 404 JSON。
- MIME 映射覆盖 `.html/.css/.js/.json/.svg/.png/.jpg/.ico/.txt/.md/.woff2`，未知为 `application/octet-stream`。
- 缓存与校验：
  - 入口 `index.html`：`Cache-Control: no-store`；
  - 其他静态：`no-cache` + 弱 ETag `W/"<mtimeMs hex>-<size hex>"`；
  - `If-None-Match` 命中（剥离可能的 `:g` 编码后缀）或 `*` 返回 304，带 `Cache-Control` 与 `Vary: Accept-Encoding`。
- 统一出站 `sendPayload`：
  - 体积 >1024B、`Accept-Encoding` 含 gzip、类型匹配 `COMPRESSIBLE`（text/*、application/javascript、application/json、image/svg、application/xml）时 gzip；响应带 `Vary: Accept-Encoding`、`Content-Encoding: gzip`，gzip 时 ETag 末尾加 `:g`；
  - gzip 失败回退未压缩。
- 非 GET/HEAD 的静态请求返回 405 JSON。

#### REST API 处理

`handleAPI(req,res,url)` 按路径和方法分发，返回统一 JSON；顶层 `http.createServer` 捕获异常：未发送响应头则 500 JSON，否则尝试 `res.end()`。

- `readBody(req)`：累计 body 字节，超过 `64*1024` 时 reject 并 `req.destroy()`；空 body 返回 `{}`；JSON 解析失败 reject。
- 各路由详见 7.1。

#### WebSocket 升级与推送

`server.on('upgrade', (req,socket,head))`：

1. 解析 URL；非 `/api/stream` → `ws.fail(socket,404,...)`；解析 `code`（大写）与 `token`；房间不存在 404；令牌无效 401（均在升级前以普通 HTTP 响应返回）。
2. 创建 `entry = {token, alive:true, conn:null, hb:null, lastSeq:null}` 与一次性 `finish()`（`closed` 幂等）：
   - 清心跳、`removeStream(code, entry)`、`t.disconnect(token)`、销毁连接、`broadcastSoon(code)`。
3. `ws.upgrade(req, socket, head, {onPong, onMessage, onClose})`：
   - `onPong`：`entry.alive = true`；
   - `onMessage(text)`：解析 JSON，若 `t === 'pong'` 置 `alive=true`；
   - `onClose`：`finish()`。
4. 升级成功后保存 `entry.conn`；先 `t.connect(token)`（恢复在线并触发变更，但此时还没加入 streams 以免抢在 hello 前广播），再 `addStream`；发送：
   - `{"t":"hello","code":<code>,"token":<token>}`
   - `{"t":"state","data":<snapshotJSON(t, token)>}`
   - 记录 `entry.lastSeq = t.seq`。
5. 心跳定时器每 `HEARTBEAT_MS`：
   - 若 `!entry.alive`：尝试 `conn.close(4001,'heartbeat timeout')` 并 `finish()`，结束；
   - 否则置 `entry.alive=false`，发送业务 `{"t":"ping"}` 与协议级 `conn.ping()`；
   - 定时器 `unref()`。
6. 退出清理由 `finish` 幂等完成。

**广播优化：**

- `broadcastSoon(code)`：`dirtyRooms.add(code)`，用单个 `setImmediate` 合并同一同步段内的多次变更。
- `broadcast(code)`：遍历 `streams.get(code)`，跳过死连接（`!conn.isAlive()`）和 `lastSeq === t.seq` 的连接；发送 `{"t":"state","data":<snapshotJSON>}` 并更新 `lastSeq`；发送异常将 `lastSeq=null`。
- `snapshotJSON(t, token)`：
  - `snapCache: Map<code, {seq, map: Map<token,{json,at}>}>`；
  - `seq` 变化则重建缓存；同一 token 命中且 `now-at < 1000ms` 直接返回字符串；否则 `JSON.stringify(t.snapshot(token))` 并缓存；`map.size >= 32` 时清空防膨胀。
  - 快照含 `Date.now()`（`ts/absent/left`）故缓存 TTL 1 秒，确保宽限状态翻转最迟约 1 秒推下。

#### 房间回收

- `SWEEP_MS = 10 * 60 * 1000`（10 分钟）；每轮扫描 `rooms`：
  - 存在任一 `connected` 令牌则 `live=true`；
  - `!live && now - (t.lastSeen||0) > 30 * 60 * 1000`：关闭该房间所有 stream 连接（`1001, 'room gone'`），`rooms.delete`、`streams.delete`；
  - 定时器 `unref()`。
- 磁盘记录不删除。

#### 导出

`module.exports = {server, rooms, DATA_DIR, makeCode, AUSPICIOUS_CHARS, listRooms, roomSummary, WENYA_GROUPS, WENYA_CHARS, WENYA_WORDS, randomName, isWenyaName}`，供测试与控制脚本引用。

### 5.2 `js/ws.js`（零依赖 WebSocket）

- 常量：`WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"`，opcode `0x0/0x1/0x2/0x8/0x9/0xa`，`MAX_MESSAGE = 1024*1024`（1MB），`STATUS_TEXT` 覆盖 400/401/404/405/426/500。
- `acceptKey(key) = base64(sha1(key + GUID))`。
- `encode(payload, opcode)`：服务端帧不带掩码；FIN=1；长度 <126 用 7 位，<65536 用 16 位（126），否则 64 位（127，BigInt）。
- `fail(socket,status,message)`：写普通 HTTP JSON 响应并销毁 socket，返回 null。
- `Conn`：
  - 构造函数挂接 `data/close/end/error`；`_emit(name,arg)` 仅查找 handlers 的 `onMessage/onPong/onClose`，回调异常被吞掉不拖垮连接；
  - `send(str)` 写文本帧；`ping()` 写空 ping；`close(code,reason)` 写 close 帧载荷后 `destroy()`；`destroy()` 幂等、置 `_dead`、销毁 socket 并触发一次 `onClose`；`isAlive()` 返回 `!_dead`；
  - `_onData(chunk)`：累积缓冲、解析帧头：校验客户端掩码、RSV/opcode、分片控制帧限制；按 126/127 解析长度（使用 BigInt 检查上限）；超过 1MB 直接销毁；解掩码后按文本/二进制/close/ping/pong/continuation 处理并回调；
  - 解析剩余不足的帧保留在 `_buf` 等待下次数据。
- `upgrade(req, socket, head, handlers)`：
  - 仅 GET；校验 `Upgrade: websocket`、`Connection` 含 `upgrade`、`Sec-WebSocket-Key`、`Sec-WebSocket-Version: 13`，失败 `fail(400)`；
  - 写 101 响应并 `socket.setNoDelay(true)`；
  - 构造 `Conn`，若 `head` 有预读数据立即注入 `_onData(head)`；
  - 返回 `Conn` 或失败时 null（已响应并销毁）。

### 5.3 `js/net.js`（浏览器在线客户端）

- 全局对象 `Net`；由 `app.js` 注入 `Net.onState(snap)`、`Net.onStatus(text, isErr)`。
- 状态：`online`、`state:{code,token,name}`、`_ws`、`_retryTimer`、`_retry`、`_leaving`、`RECONNECT_MAX:5`、`_reconnectFailed`。
- HTTP 封装 `http(method,path,body)`：使用 `fetch`；JSON body 带 `Content-Type: application/json`；读取 `res.text()` 尝试 JSON 解析；非 2xx 抛出带 `status/json` 的 Error（优先取 `json.error`，否则 `HTTP <status>`）。
- 方法：`createRoom(name)`、`joinRoom(code,name)`、`act(action)`（需 `online`，POST `/api/action` 带 code/token/action）、`records()`、`record(n)`、`rooms()`、`fetchState()`。
- 会话与缓存键：
  - `SESSION_KEY = 'ss-room'`（sessionStorage）；`saveSession/loadSession/clearSession`；
  - `CACHE_KEY = 'ss-cache:last'`（localStorage）；
  - `cacheState(snap)` 写入 `{code, token, snap}`；
  - `loadCachedState(code,token)` 仅当缓存 `code` 与 `token` 都匹配时返回 `snap`，否则 null（避免同设备换人串号）。
- WebSocket：
  - `wsURL()`：`location.protocol === 'https:'` 时用 `wss://`，否则 `ws://`；host 取 `location.host || hostname`；路径 `/api/stream?code=&token=`。
  - `connect()`：先 `_closeStream()`；设置 `_leaving=false`；创建 WebSocket；`onopen` 重置 `_retry/_reconnectFailed` 并回调状态“已连接房间 X”；`onmessage` 解析信封：`ping` → 回 `{"t":"pong"}`，`hello` 忽略（握手回执），`state` → `cacheState(msg.data)` 且 `onState`；`onclose` 若未主动离开则关闭流并安排重连；`onerror` 不做重连（统一在 close 处理，避免双定时器）。
  - `_scheduleReconnect()`：`_leaving` 或非 online 返回；`_retry >= RECONNECT_MAX` 则 `_reconnectFailed=true`，状态回调“自动重连失败，点击重连”；否则等待 `min(15000, 1000*2^retry)`（1s、2s、4s、8s、15s ≈ 合计 30s），状态回调“连接中断，N 秒后重连…”，安排 `connect()`。
  - `Net.reconnect()`：用保留的 `state` 立即重连，重置 `_retry/_reconnectFailed`，清重试定时器，状态“重连中…”。
  - `_closeStream()`：先摘除回调再 `close()`，防止触发额外 `onclose`。
  - `disconnect()`：`_leaving=true`，关流/定时器，重置计数，`online=false`，清 session。
- `buildFacade(snap)`：
  - 若 `snap.round` 为空返回 null；
  - 返回形似 `Round` 的对象：复制 `hands/handCounts/phase/turn/leadSeat/trickPlays/trickIndex/trumpRank/trumpSuit/noTrump/bestDeclaration/declarerSeat/...` 等数据字段，并按快照裁剪规则暴露 `hands`、`mine`、`settled` 等；
  - 所有会修改牌局的方法列入 `MUTATORS = ['declare','play','discardKitty','pickupKitty','skipKitty','endDeclaring','beginPlaying']`，调用即抛出错误，强制在线动作必须走 `Net.act` 提交服务端；
  - 其余只读查询方法按本地 `Round` 语义实现（例如 `ctx()`、`legalPlays()`、`zhuangSeat()` 等只读派生），供 `app.js` 渲染与评估复用。

---

## 6. 前端应用与欢迎页详细设计

### 6.1 `js/app.js` 状态与主要流程

- 全局状态对象 `G`（IIFE 内部），关键字段：
  - 牌局：`round`、`phaseName`、`mySeat`、`selected`、`selSeat`、`recommendText/recommendCards`、`thinking/thinkingSec`、`declareActed/declareQueue/declareModalSeat`、`earlyDeclareOpen/declareDeadline`、`showingTrick/lastTrick/centerMsg`；
  - 在线：`online`、`isSpectator`、`room`、`netNames/netBots/netAbsent/netLobby/netSpectators/netRoomCode/netIsHost`、`lobbyWaitErr`、`snapSeq`、`declareSig`、`playInitSeat`、`shownResultRound`、`netStatus`；
  - 设置：`difficulty`（默认 medium）、`sortDir`（默认 desc）、`groupOrder/groupOrder2`、`dealStyle`（默认 balanced）、`trickDisplayMs`（2000）、`declareThinkMs`（15000）、`recentTricks`（2）、`fontSize`（std）、`stack` 五区域（均 medium）、`auto:{on,on2,intervalMs:1200,strategy:'follow'}`、`partnerHuman`；
  - 历史/统计：`history`、`stats`（`freshStats` 初始 rounds 0 等）。
- 初始化 `init()`：`loadSettings()` → `wireOnline()` → `startGame()` → `resumeOnline()`（刷新恢复在线会话；`?room=` 深链打开加入框并预填）。
- 单机流程关键函数：`startGame`、`openLocalDeclareModal`、`requestEarlyDeclare`、`humanDeclare`、`humanKitty`、`buildKittyModal`、`applyKittyStrategy`、`recommendKitty`、`confirmKitty`、`humanPlay`、`confirmHumanPlay`、`applyPlay`、`showCompletedTrick`、`renderPlayEval`、`applyPlayEval`、`hintPlay`、`nextRound`、`showResult`、`showGameOver`、`openReplay`、`buildReplay`、`buildCounter`、`buildRecent`、`buildScoreModal`、`buildRules`。
- 在线流程关键函数：`openOnlineModal`、`renderRoomList`、`enterOnline`、`leaveOnline`、`onNetState`、`requestLobbyState`、`scheduleLobbyRetry`、`renderLobby`、`wireOnline`、`resumeOnline`、`onlineDeclare`；动作通过 `act(action)` → `Net.act`。
- 设置读写：
  - `loadSettings()` 读取 `ss-settings`，逐项做类型/范围校验（`sortDir`、`dealStyle`、`recentTricks`、`declareThinkMs`、`fontSize`、`stack`/旧 `stackLevel`、`groupOrder` 等）；
  - `persistSettings()` 写回对象：`difficulty, sortDir, groupOrder, groupOrder2, dealStyle, trickDisplayMs, partnerHuman, autoIntervalMs, autoStrategy, recentTricks, declareThinkMs, fontSize, stack`；
  - `applyFontTier` 设置 `body` 的字号类（std/large/xl）；`applyStackLevel` 将五区域映射为 `body` 上的 `--stack-<区域>` 变量（强 30%/中 50%/弱 80%/不 100%）。
- 历史与统计：单机内存中 `history` 保存每局记录并弹窗回顾；在线用服务端 `recordList` / `/api/records`、`/api/record` 读取，支持换浏览器/刷新回看。

### 6.2 布局与响应式实现

- **CSS 断点（`css/style.css`）**：
  - `@media (min-width: 1800px)` 扩展大屏牌桌缩放；`@media (max-width:1400px)` 收缩；
  - 牌桌缩放 `--trick-scale` 按 `min-width/min-height` 多档放大（1400×840=1.25、1700×960=1.75、2100×1150=2.25、2500×1350=3）；
  - `@media (max-width:1200px), (max-height:700px)` 紧凑；
  - `@media (max-width:760px)` 移动端：单栏/上下布局，隐藏左右侧栏与部分装饰，顶栏控制收进“☰ 菜单”；
  - `@media (min-width:761px) and (max-width:1023px)` 顶栏按钮仅图标；
  - `@media (max-width:420px)`、`(max-width:360px)` 进一步缩小；`max-width:760px` 且不同高度/竖屏子查询调整牌桌与弹窗；
  - `@media (max-width:1000px)` 辅助布局；`@media (prefers-reduced-motion: reduce)` 降动效。
- **JS 布局函数**：`layoutHands/layoutHand/layoutHands`（手牌自适应叠放）、`layoutTrickStacks`、`layoutRpStacks`、`layoutSpecHand(s)`（看客明牌）、`layoutStatusbar`/`statusbarWraps`（完整/缩减药丸自动切换，`G.sbCompact`）、`layoutMobilePortrait`、`dockBudget`、`setPevLevel`/`layoutPevBar`/`pevFits`（出牌评估三级缩减，移动端仅缩减版）、`applyStackLevel`、`stackExpose`。
- **全屏**：`fsSupported/fsOn/toggleFullscreen/onFullscreenChange/renderFullscreenBtn`；进入全屏时绑定键盘/触摸处理（`fsBindTouch`、`fsLockKeys`、`fsUnlockKeys`、`fsReenter`），Esc 退出并恢复。
- **拖拽分组**：桌面鼠标拖拽与触屏长按 400ms 拖动（`wireHandDrag`、`wireTouchGroupDrag`）；`moveGroup`/`markGroup`/`clearDragMarks`/`resetGroupOrder`；玩家 2 使用独立 `groupOrder2`。
- **弹窗**：`openModal/closeModal/closeAllModals`；Esc 关闭；顶栏固定在弹窗之上；联网/大厅弹窗与其他弹窗互斥管理。
- **测试契约**：`test/dom.js` 使用 jsdom 显式检查 DOM 结构、CSS 类、状态条/PEV 缩减类名、移动端类名与文本；实际尺寸相关布局需真实浏览器补充验证。

### 6.3 `dep/welcome.html` 详细设计

- **目标**：主题品牌欢迎/导航页，单屏精简显示，预留未来作品/链接。
- **品牌信息**：中文名“主题”、英文“topic”、中文寓意“中文寓意”；页面标题 `主题 · topic`；页脚 `© 2026 主题 · topic`；SVG 标志 aria-label 为“主题标志：晨光与花”。品牌占位为字面值，后续替换时可直接修改 HTML 对应位置与 CSS 文案。
- **结构与样式**：
  - `body` 渐变背景 + 网格纹理；`.frame` 使用 Grid 居中：桌面 `width:80vw; height:80vh`（`height:80dvh` 优先），`max-width:1440px; max-height:860px`；
  - 左侧 `.brand`（标志、标题、latin、分隔线、tagline），右侧 `.links`（标题、滑动框、圆点与前后按钮），底部 `.foot`（版权与备案占位）；
  - `.track` 为 flex，`.slide` 各占 `flex:0 0 100%`；`.track` 通过 `translateX(-index*100%)` 平移并带过渡动画；
  - 装饰 `.cards` 牌扇与 `.bloom` 花环仅视觉，`aria-hidden="true"`。
- **响应式媒体查询**：
  - `max-width:900px`：隐藏 `.slide-art`，单列内容；
  - `max-width:720px`（手机竖屏/窄屏）：主框宽 `min(92vw,560px)`、高 `min(88dvh,820px)`（回退 88vh）；`.frame` 单列，品牌区横向紧凑、tagline 右对齐、隐藏 `.brand-line` 与 `.hint`；字号与按钮按比例缩小；
  - `max-width:900px and (orientation:landscape) and (max-height:600px)`（手机横屏/矮屏）：主框 `calc(100vw - 16px) × calc(100dvh - 16px)`，恢复左右双列（`.64fr/.1.36fr`），字号用 `vh` 比例压缩；
  - `min-width:901px and (max-height:600px)`（矮屏桌面/平板横屏）：压缩留白、隐藏装饰；`max-height:320px` 极端矮屏允许 `.frame` 纵向滚动兜底；
  - `prefers-reduced-motion: reduce` 将动画/过渡缩短到 0.001ms。
- **滑动交互脚本**：
  - 动态为每个 `.slide` 生成 `.dots button`（`role=tab`、`aria-label` 取自 slide 的 `aria-label`）；
  - `go(nextIndex)` 对 index 取模循环；`update()` 更新 `track` 平移、`is-active`、`aria-hidden`、`inert`（若支持）、slide 内 a/button 的 `tabindex`（非当前禁用）、指示点 `aria-selected`、计数器 `NN / NN`；
  - 按钮 `prevBtn/nextBtn` 点击；滑动框 `keydown` 支持 `ArrowLeft/ArrowRight/Home/End`；`pointerdown/up/cancel` 实现指针滑动阈值 `|dx|>42 && |dx|>|dy|`；滑动后 300ms 内抑制 click 穿透；
  - 初始 `update()` 渲染。新增链接只需复制 `<article class="slide">` 并更新内容/装饰，自动生成指示点与计数。
- **备案占位**：页脚含“京ICP备XXXXXXXX号-1”与“京公网安备 XXXXXXXXXXXXXX 号”占位链接，分别指向 `https://beian.miit.gov.cn/` 与 `https://beian.mps.gov.cn/`；上线前必须替换为真实备案号（并在 Nginx 中按需处理图标/链接）。
- **验证契约**：jsdom 检查标题/品牌/文案/2 个 slide/2 个指示点/循环计数/无脚本错误；人工截图检查桌面、手机竖屏、横屏、小屏布局及无横向溢出。

### 6.4 数据/辅助展示

- **记牌器** `buildCounter`：按花色与牌面展示 108 张状态；`seesKitty(r)` 仅当本家实际取/扣过底牌时标注底牌，否则按未见；看客可看全部。
- **前几轮出牌** `buildRecent/recentCtx`：默认回看 `G.recentTricks=2`，可选 1/2/3/5/全部（0）；按两行×两家与①②③④标顺序。
- **回顾** `buildReplay`：逐轮展示四家出牌、赢家、得分、分牌明细、底牌原牌与扣牌后；在线回顾从 `/api/record` 读取服务端落盘。
- **结算/统计** `showResult`、`buildScoreModal`、`showGameOver`：展示升级、抠底、得分明细、历史列表；在线记录数与列表来自快照/服务端。
- **规则说明** `buildRules`：按当前规则口径动态生成，不实现规则在页面明确说明。

---

## 7. 接口与数据格式

### 7.1 HTTP API 详细

所有 API 响应为 JSON，`Content-Type: application/json; charset=utf-8`，`Cache-Control: no-store`（gzip 若客户端支持）。

| 接口 | 请求 | 成功响应 | 失败 |
| --- | --- | --- | --- |
| `GET /api/rooms` | 无 | `200 {"rooms":[{"code":"吉祥","phase":"lobby","roundNo":0,"seats":[seatSummary,...],"humans":1,"bots":0,"spectators":0,"openSeats":3,"live":true}]}` | — |
| `POST /api/room` | `{"name":"..."?}` | `200 {"code","token","seat":0..3\|null,"spectator":bool,"phase":"lobby"}` | 400/500 非法请求；房间生成失败 500 |
| `POST /api/join` | `{"code":"吉祥","name":"..."?}`；code 转大写去空格；name 截 16 字符 | 同上（`code` 为房间名） | `404 {"error":"房间不存在：X"}`；400/500 |
| `GET /api/state?code=&token=` | query | `200 <snapshot>`（与 WS state 的 data 同结构） | 404 房间不存在；401 令牌无效 |
| `POST /api/action` | `{"code","token","action":{"type":...}}` | `200 <act 返回对象>`（通常含 `ok:true`） | 404 房间不存在；401 令牌无效；`400 {"error":...}` act 抛异常；`409 <out>`（`ok:false` 含 error） |
| `GET /api/records?code=` | query | `200 {"records":[record,...]}` 按 round 升序 | 404 房间不存在 |
| `GET /api/record?code=&round=N` | query | `200 {"record":record}` | 404 房间不存在 / `{"error":"没有这一局的记录"}` |
| `GET /api/stream?code=&token=` | 普通 HTTP（无 Upgrade） | — | 404/401；鉴权通过返回 `426 {"error":"状态推送需要 WebSocket 连接（Upgrade: websocket）"}` |
| 其他 `/api/*` | 任意 | — | 404 `{"error":"unknown api ..."}` |

`seatSummary` 由 `roomSummary` 生成：包含 `dir`、`label`、`empty`、`isBot`、`name`、`connected`/`absent`/`auto`（具体字段与大厅/摘要一致，客户端按需读取）。

### 7.2 WebSocket 信封

- 服务端 → 客户端：
  - `hello`：`{"t":"hello","code":"吉祥","token":"t1ab..."}`
  - `state`：`{"t":"state","data":{...snapshot...}}`
  - `ping`：`{"t":"ping"}`
- 客户端 → 服务端：`pong`：`{"t":"pong"}`（客户端忽略其他入站消息类型）。
- 协议级 ping/pong 与业务 ping/pong 同时使用；心跳间隔默认 25s，连续两轮未收到任一 pong 则服务端主动关闭连接。

### 7.3 业务动作载荷

```json
{ "type": "sit",          "dir": "W" }
{ "type": "watch" }
{ "type": "leave" }
{ "type": "bot",          "dir": "N", "on": true }
{ "type": "settings",     "difficulty": "hard", "dealStyle": "tractor", "declareThinkMs": 12000 }
{ "type": "start" }
{ "type": "declare",      "index": 0 }
{ "type": "declarePass" }
{ "type": "kittyDiscard", "ids": ["c12","c37", "...8 个"] }
{ "type": "play",         "ids": ["c5","c77"] }
{ "type": "auto",         "on": true, "strategy": "team", "intervalMs": 1200 }
{ "type": "nextRound" }
{ "type": "restart" }
```

请求外层由客户端自动带 `code`、`token`；`act` 返回 `{ok:false,error}` 时 HTTP 状态 409，客户端 `http()` 抛错并在界面提示。

### 7.4 单局记录 JSON 结构

文件路径：`SS_DATA/<code>/round-NNN.json`，UTF-8，无缩进紧凑 JSON。字段示例：

```json
{
  "round": 1,
  "defendingTeam": 0,
  "trumpSuit": "S",
  "noTrump": false,
  "trumpRank": 3,
  "points": { "0": 45, "1": 155 },
  "captured": { "0": [/* 分牌 card 对象 */], "1": [/* ... */] },
  "order": [2, 0, 1, 3],
  "kittyPoints": 15,
  "kittyMultiplier": 2,
  "kittyAwarded": 30,
  "kouDi": true,
  "lastTrickType": "pair",
  "winnerTeam": 1,
  "advance": 1,
  "reason": "闲家得分 120 · 每 40 分 +1",
  "levels": { "0": 3, "1": 4 },
  "declarerSeat": 1,
  "declarerCards": "大王 ♠3 ♥2",
  "zhuangSeat": 0,
  "kittyFaceDown": false,
  "kittyOriginal": [/* 8 张原始底牌 */],
  "kittyDiscard": [/* 8 张扣底牌 */],
  "log": [
    {
      "index": 0,
      "plays": [ { "seat": 0, "cards": [/* ... */], "type": "single" } ],
      "winner": 2,
      "points": 10,
      "scoreAfter": { "0": 10, "1": 0 }
    }
  ]
}
```

说明：

- `points` 含底牌实际计入分，可能使总分超过 200；`kittyOriginal`/`kittyDiscard` 在暗置局中分别为整副底牌与空数组，`kittyPoints` 为暗置底牌原始分，`kittyAwarded=0`、`kouDi=false`。
- 记录不含玩家手牌历史与令牌；`log` 仅公开出牌过程。
- `recordList` 按数字 `round` 排序；文件名至少 3 位补零，测试与服务端以此查找。

### 7.5 浏览器本地存储格式

| 键 | 位置 | 值结构 |
| --- | --- | --- |
| `ss-settings` | localStorage | `{difficulty, sortDir, groupOrder, groupOrder2, dealStyle, trickDisplayMs, partnerHuman, autoIntervalMs, autoStrategy, recentTricks, declareThinkMs, fontSize, stack:{table,hand,replay,recent,score}}` |
| `ss-room` | sessionStorage | `{code, token, name}` |
| `ss-cache:last` | localStorage | `{code, token, snap}`（仅最近一份，按 code+token 匹配） |

---

## 8. 安全、异常与并发控制

### 8.1 信任边界与校验

| 风险 | 当前控制 | 残余风险/建议 |
| --- | --- | --- |
| 原生客户端伪造动作 | 服务端 `Table.act` 校验令牌、阶段、轮次、pending、牌权与合法性；在线 `facade` 禁止本地修改方法 | 无账号，令牌泄露即代表该玩家会话；WS 查询参数带 token，需 HTTPS 与日志脱敏。 |
| 手牌/底牌泄露 | `snapshot(token)` 按观看者裁剪：他人手牌为 null，底牌/扣牌仅看客/结算/对应座位可见 | 看客可看全部牌为设计选择；`/api/records` 无鉴权，勿放敏感信息。 |
| 路径穿越/任意文件读取 | `serveStatic` 规范化并校验根目录前缀；Nginx 额外屏蔽 `data/dep/test/.git/...` | `server.js` 直接访问时仍可读取项目内 `server.js`、文档等，生产必须经由 Nginx 屏蔽。 |
| 请求体/WS 帧过大 | body ≤64KB；WS 单消息 ≤1MB，超大销毁；Nginx `client_max_body_size 128k` | 未做速率限制；可在 Nginx/云层增加限流。 |
| 响应缓存错误 | 入口 `index.html` no-store；其余 no-cache+ETag；ETag 区分 gzip 编码；gzip 失败回退 | 无构建哈希，静态资源每次需回源校验（304 节省传输）。 |
| XSS/HTML 注入 | 前端使用 `esc()` 转义玩家名等动态文本；服务端 JSON 序列化 | 新增渲染逻辑需保持转义；玩家名长度限制 16（输入框 maxlength 12 另有限制）。 |
| 信息暴露 | Nginx `server_tokens off`、安全响应头、日志不记 `$args`；错误响应避免泄露堆栈 | `/api/rooms` 暴露房间名/人数；Nginx 日志不记查询串需按模板配置。 |
| 默认监听全网卡 | 生产由安全组/防火墙禁止访问 8080，仅 Nginx 访问本机 | 建议后续代码支持 `HOST=127.0.0.1` 默认绑定。 |

### 8.2 异常与并发控制

- **异步驱动取消**：`_runToken` 在 `_doRestart` 时递增；所有 `_advance*` 的 `await delay` 后校验 token、阶段与 `round` 引用，避免旧定时器污染新局。
- **排空防重入**：`_pump` 通过 `_pumping` 与 `_pumpWanted` 保证一次只跑一个异步循环且不丢新请求；动作完成后再次 `_pump`。
- **timer 清理与 unref**：`_roundEndTimer`、`_absentTimer`、心跳与房间扫描定时器均 `unref()`；重启/结算时清理对应 timer；`gameOver` 后不再自动下一局。
- **WS 关闭幂等**：升级处理里的 `closed` 标记 + `finish()` 保证只执行一次 disconnect/广播；`Conn.destroy` 幂等并只触发一次 `onClose`；`_closeStream` 先摘回调再关闭避免双重重连定时器。
- **广播一致性**：同一同步段多次 `_changed` 合并为一次 `broadcast`；`lastSeq` 防止重复推送；`snapshotJSON` 缓存按 `seq` 失效且 1s TTL 处理时间敏感字段；`seq` 旧包在客户端 `G.snapSeq` 处理时丢弃迟到快照。
- **连接与掉线**：`t.connect` 先于 `addStream`，确保 `connect` 触发的广播不会先于 `hello` 发给新连接；`disconnect` 只标记离线并安排缺席泵；同名回座旧 token 作废。
- **记录写入失败**：同步写失败只记录控制台错误，不阻塞/回滚牌局；`recordList` 跳过损坏 JSON；`_records` 缓存在 `_saveRecord` 时清空。
- **客户端重连**：仅在 `onclose` 安排重连，`onerror` 不重复安排；`_leaving` 阻止主动离开后自动重连；重试计数在 `onopen` 归零；手动 `reconnect` 重置计数。

---

## 9. 配置项与测试钩子

### 9.1 环境变量汇总

| 变量 | 默认 | 解析/范围 | 生效位置 |
| --- | --- | --- | --- |
| `PORT` | 8080 | `Number(...) \|\| 8080` | `server.js` 监听端口 |
| `SS_DATA` | `<repo>/data` | 字符串 | 记录根目录；每房间 `<DATA>/<code>` |
| `SS_BOT_DELAY_MS` | 420 | `envInt` 非负有限数；Table 默认 420 | 机器人定主/扣底延时 |
| `SS_DECLARE_THINK_MS` | 15000 | `envInt` 非负有限数；Table `clampThink` 0–60000 | 新房间定主思考默认 |
| `SS_PLAY_DELAY_MS` | 300 | `envInt` 非负有限数；Table 默认 300 | 机器人出牌延时 |
| `SS_TRICK_MS` | 2000 | `envInt` 非负有限数；0 合法 | 每轮展示延时 |
| `SS_ABSENT_GRACE_MS` | 8000 | `envInt` 非负有限数；Table 默认 8000 | 掉线/离开宽限 |
| `SS_HEARTBEAT_MS` | 25000 | 最小 200；0/非法回退 25000 | WS 心跳周期 |

### 9.2 测试可注入项

- `Table(opts)` 可直接注入 `dataDir`（临时目录）、`rng`（确定性随机）、`trickDisplayMs`、`botDelayMs`、`playDelayMs`、`declareThinkMs`、`absentGraceMs` 等，避免真实等待与污染 `data/`。
- `server.js` 被 `require` 时不监听端口；测试可设置 `process.env.SS_DATA`、`SS_BOT_DELAY_MS`、`SS_PLAY_DELAY_MS`、`SS_TRICK_MS`、`SS_HEARTBEAT_MS` 后引入并自行在测试端口监听/关闭。
- `E.Round` 接受 `rng`、`dealStyle`、`determineZhuang`、`kittyFaceDown` 强制值，用于确定性测试。
- `server.js` 导出 `makeCode`、`roomSummary`、`listRooms`、`WENYA_*` 等供断言；`ws.js` 导出 `encode/acceptKey/upgrade/MAX_MESSAGE` 供协议测试。

### 9.3 关键常量速查

| 常量 | 值 | 位置 |
| --- | --- | --- |
| 总分 / 上台分 | 200 / 80 | `engine.js` |
| 级数范围 | 3–14 | `engine.js` |
| 牌风爬山迭代/连续无收益停止 | 800 / 250 | `engine.js` |
| 首页快照缓存 TTL | 1000ms | `server.js` |
| 房间回收扫描/闲置阈值 | 10 分钟 / 30 分钟 | `server.js` |
| 空冷大厅列表隐藏阈值 | 120000ms | `server.js` |
| 默认 `SS_DATA` | `<repo>/data` | `server.js` |
| `NEXT_ROUND_AUTO_MS` | 120000ms | `table.js` |
| 底牌暗置提示延时 | 900ms + 1400ms | `table.js` |
| 看客离线清理阈值 | 5 分钟 | `table.js` |
| WS 单帧上限 | 1MB | `ws.js` |
| HTTP body 上限 | 64KB | `server.js` |
| 客户端自动重连 | 5 次，1/2/4/8/15s | `net.js` |

---

*本文档与当前源码一致；实现发生变更时，请同步更新对应章节与 [`TEST_PLAN.md`](./TEST_PLAN.md)。*
