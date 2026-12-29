# 双升扑克（tractor-poker）概要设计

| 项目 | 内容 |
| --- | --- |
| 文档编号 | SS-HLD-001 |
| 版本 | v1.2 |
| 编制日期 | 2026-12-29 |
| 对应代码基线 | `main` 分支当前实现（2026-12-29） |
| 对应需求 | [`REQUIREMENTS.md`](./REQUIREMENTS.md) |
| 相关文档 | [`ARCHITECTURE.md`](./ARCHITECTURE.md)、[`DETAILED_DESIGN.md`](./DETAILED_DESIGN.md)、[`TEST_PLAN.md`](./TEST_PLAN.md)、[`OPERATIONS.md`](./OPERATIONS.md) |

> 概要设计回答“系统由哪些部分组成、如何协作、关键技术路线是什么”。模块内部字段、算法细节、接口字段与状态细节见《详细设计》；现有 `ARCHITECTURE.md` 提供更详细的现状说明与部署参考，二者互为补充。

---

## 目录

1. [设计目标与原则](#1-设计目标与原则)
2. [系统上下文](#2-系统上下文)
3. [总体架构](#3-总体架构)
4. [运行架构与关键流程](#4-运行架构与关键流程)
5. [模块设计概览](#5-模块设计概览)
6. [数据架构概览](#6-数据架构概览)
7. [接口与协议概览](#7-接口与协议概览)
8. [前端架构概览](#8-前端架构概览)
9. [交互设计](#9-交互设计)
10. [界面设计](#10-界面设计)
11. [部署架构概览](#11-部署架构概览)
12. [质量属性设计与权衡](#12-质量属性设计与权衡)
13. [需求到设计的追踪](#13-需求到设计的追踪)

---

## 1. 设计目标与原则

### 1.1 设计目标

1. **规则一致**：单机、双人同屏与在线多人共用同一套规则引擎，避免规则分叉。
2. **零构建零依赖**：前端无需打包、无需运行时 npm 包；服务端仅使用 Node.js 内置模块；降低部署和长期维护成本。
3. **在线服务端权威**：在线牌局的阶段推进、隐藏信息、机器人与托管全部由服务端负责，客户端只发动作意图。
4. **稳定联网体验**：使用单条 WebSocket 长连接推送状态，具备心跳保活、自动重连、掉线接管与同名回座。
5. **同页多端适配**：同一 HTML/CSS/JS 页面覆盖桌面与手机，通过响应式布局、字号、叠放、全屏和触控交互适配。
6. **可部署可运维**：提供 Nginx HTTPS/WSS 模板、主题欢迎页、环境变量开关与文件化记录，支持小规模生产部署。

### 1.2 设计约束

- 零构建、零运行时 npm 依赖（`test/dom.js`、`test/online.js` 可选依赖 `jsdom`）。
- 现有 UMD 全局命名（`ShuangShengEngine`、`ShuangShengBots`、`ShuangShengNaming`）保持不变，兼容浏览器与 Node 双环境。
- 在线房间仅驻留单 Node 进程内存；不引入数据库。
- 规则为简化但忠实的双升变体（不支持甩牌、严格拖拉机逐对匹配等）。
- 当前无账号体系；安全边界依赖令牌、快照脱敏与部署层屏蔽。
- 默认使用中文界面；兼容现代浏览器，服务端要求 Node.js 20 LTS+（开发实测 Node 24）。

### 1.3 关键设计原则

| 原则 | 落地方式 |
| --- | --- |
| 单一事实源 | 规则集中在 `js/engine.js`；机器人/评估集中在 `js/bots.js`；在线房间状态只在 `Table`；快照只在 `Table.snapshot(token)` 裁剪。 |
| 显式边界 | 领域模块纯逻辑、无 DOM 依赖；`net.js` 只负责搬运与门面；`app.js` 负责渲染与本地/在线编排；`table.js` 不直接操作 HTTP/WS。 |
| 推送与动作分离 | 下行用 WebSocket 推送状态；上行统一用 HTTP JSON 动作；避免在 WS 上实现复杂双向业务协议。 |
| 渐进降级 | 推送失败有手动拉取 `/api/state`；自动重连失败可手动重连；刷新时先渲染本地缓存快照；无 `dvh`/全屏时回退。 |
| 纵深防御 | 服务端鉴权+动作校验+快照脱敏；静态路径规范化防穿越；Nginx 再屏蔽源码/数据/测试目录并避免日志记录 token。 |

---

## 2. 系统上下文

### 2.1 参与者与外部系统

```text
                        ┌──────────────────────────────┐
                        │  玩家 / 房主 / 看客（浏览器）  │
                        │  桌面浏览器 / 手机浏览器       │
                        └──────────────┬───────────────┘
                                       │ HTTPS / WSS
                        ┌──────────────▼───────────────┐
                        │      Nginx（生产反向代理）      │
                        │  TLS、HTTP/2、静态欢迎页、gzip │
                        └──────────────┬───────────────┘
                                       │ HTTP / WebSocket（本机）
                        ┌──────────────▼───────────────┐
                        │   Node.js server.js（单进程）  │
                        │ 静态服务 + REST API + WS 推送  │
                        │ 内存房间 Table 与连接表        │
                        └───────┬──────────────┬────────┘
                                │              │
                    ┌───────────▼───┐   ┌──────▼──────────────┐
                    │ 浏览器本地存储  │   │ SS_DATA 记录目录     │
                    │ ss-settings   │   │ <房间名>/round-NNN  │
                    │ ss-room       │   │ JSON（每局一份）      │
                    │ ss-cache:last │   └─────────────────────┘
                    └───────────────┘
```

- **单机模式**：浏览器直接加载静态页面与共享规则模块，全部状态在页面内存中，不依赖 Node 服务端。
- **在线模式**：浏览器经 Nginx 访问 Node；HTTP 负责建桌/加入/动作/记录查询，WebSocket 负责下行状态快照；记录落盘到 `SS_DATA`。
- **可选外部**：阿里云证书服务/Let's Encrypt 提供 TLS；云监控/OSS 用于监控与备份；浏览器不直接访问外部服务。

### 2.2 上下文边界

| 边界 | 说明 |
| --- | --- |
| 浏览器 ↔ 服务端 | JSON over HTTP 与 RFC 6455 WebSocket；令牌作为身份凭证；房间名公开可分享。 |
| 服务端 ↔ 磁盘 | 同步写入单局记录 JSON；活跃房间不落盘；启动时创建数据目录。 |
| 浏览器 ↔ 本地存储 | `localStorage` 保存设置/快照缓存，`sessionStorage` 保存房间会话。 |
| Nginx ↔ Node | 仅反向代理本机 `127.0.0.1:8080`；静态欢迎页由 Nginx 直接返回；屏蔽敏感路径。 |

---

## 3. 总体架构

### 3.1 分层视图

```text
┌─────────────────────────────────────────────────────────────────────┐
│ 表现层（浏览器）                                                      │
│   index.html  +  css/style.css  +  js/app.js                         │
│   顶栏 / 状态条 / 三栏牌桌 / 手牌区 / 弹窗 / 响应式与交互编排             │
├─────────────────────────────────────────────────────────────────────┤
│ 客户端通信层（浏览器）                                                │
│   js/net.js：fetch REST、WebSocket 连接与重连、会话/快照缓存、只读门面    │
├─────────────────────────────────────────────────────────────────────┤
│ 共享领域层（浏览器 & Node 共用，UMD）                                  │
│   js/engine.js（规则引擎/Round） js/bots.js（机器人与评估）              │
│   js/naming.js（房名外的玩家文雅词取名）                                │
├─────────────────────────────────────────────────────────────────────┤
│ 在线运行时层（Node）                                                  │
│   js/table.js（房间状态机/托管/落盘/快照脱敏）                           │
│   js/ws.js（零依赖 RFC 6455 握手、帧编解码、心跳）                       │
├─────────────────────────────────────────────────────────────────────┤
│ 宿主服务层（Node）                                                    │
│   server.js：静态资源服务 + REST API + WS 升级/广播 + 房间回收 + 配置     │
├─────────────────────────────────────────────────────────────────────┤
│ 数据层                                                               │
│   进程内存 rooms/streams  +  SS_DATA/<房间名>/round-NNN.json           │
│   浏览器 localStorage / sessionStorage                               │
└─────────────────────────────────────────────────────────────────────┘

部署与交付资产：dep/nginx.conf.tmpl（唯一统一模板，渲染 single/split）、dep/lib/{common.sh,nginx-render.sh,verify.sh}、dep/local-user-deploy.sh、dep/ecs-root-setup.sh、dep/ecs-user-deploy.sh、dep/ecs-only-user-deploy.sh、dep/tls-cert.sh、dep/welcome.html（品牌欢迎页）、css/health-notice.css + js/health-notice.js（游戏首屏健康忠告公共组件）
质量资产：test/*.js（7 套自动化测试）、doc/*.md（阶段文档）
```

### 3.2 模块职责总表

| 模块 | 运行环境 | 主要职责 | 依赖 |
| --- | --- | --- | --- |
| `js/engine.js` | 浏览器/Node | 牌组、主牌判定、牌型与跟牌、定主、底牌暗置、发牌牌风、计分/升级、评估、`Round` 状态机 | 无（纯逻辑） |
| `js/bots.js` | 浏览器/Node | 三档机器人定主/扣底/出牌；六种托管策略；出牌评估候选与评分/胜率 | `engine.js` |
| `js/naming.js` | 浏览器/Node | 28 字文雅池生成 378 个二字玩家名、查重、校验与描述 | 无 |
| `js/net.js` | 浏览器 | REST 封装、WS 连接/心跳应答/指数退避重连、会话持久化、快照缓存、快照→只读 `Round` 门面 | 浏览器 API、`ShuangShengEngine`（门面） |
| `js/table.js` | Node | 单房间权威状态机：落座/看客/东家/设置/阶段驱动、机器人/托管/缺席接管、快照裁剪、记录落盘与读取 | `engine.js`、`bots.js`、`naming.js`、Node `fs/path/crypto` |
| `js/ws.js` | Node | RFC 6455 握手校验、帧解析与编码、ping/pong/close、1MB 消息上限 | Node 内置模块 |
| `server.js` | Node | 静态文件与 gzip/ETag、REST API、WS 升级/心跳/广播去重/快照缓存、房间注册表与回收、环境变量 | `table.js`、`naming.js`、`ws.js`、Node 内置模块 |
| `js/app.js` | 浏览器 | 页面渲染、本地单机流程、在线编排、弹窗、评估交互、移动端布局、设置持久化、历史/回顾 | `engine.js`、`bots.js`、`net.js`、DOM API |
| `index.html` | 浏览器 | 页面骨架、弹窗、`body` 最前的静态健康忠告遮罩、健康样式与脚本入口，按序加载 UMD 模块和 `app.js` | 静态资源 |
| `css/style.css` | 浏览器 | 三栏/移动端/牌面/弹窗/叠放/字号样式与响应式媒体查询 | 无 |
| `css/health-notice.css` | 浏览器 | 健康忠告全屏遮罩、层级、进度与淡出、`prefers-reduced-motion` | 无 |
| `js/health-notice.js` | 浏览器 | 每次打开/刷新/BFCache 恢复展示 2 秒健康忠告、拦截真实输入、可见性暂停/恢复、焦点管理；不使用持久化、不延迟 `init()` | DOM API |
| `dep/welcome.html` | 浏览器（静态） | 主题/topic 品牌欢迎页、`.slide` 链接滑动框、双升扑克 `/play/poker` 入口与备案占位 | 无 |
| `dep/nginx.conf.tmpl` | Nginx | 统一模板：通过 `@@IF:SINGLE@@`/`@@IF:SPLIT@@` 条件块渲染 single/split；主域名/门户 `/` 始终返回 `welcome.html`，`/welcome` 302，`/play/poker` 按拓扑跳转，游戏与根 `/api/` 反代 Node，敏感路径 404，TLS/HTTP2/gzip/日志去查询串 | — |
| `dep/lib/*.sh` + `dep/*.sh` + `dep/tls-cert.sh` | Bash/部署机 | 配置/模板/验收公共库，操作机驱动，system 分权初始化/发布，user 全流程，证书签发/续期/部署/状态 | — |

### 3.3 依赖方向与约束

```text
app.js ──► engine.js / bots.js / net.js
net.js ──► engine.js（只读门面）
server.js ──► table.js ──► engine.js / bots.js / naming.js
server.js ──► ws.js
server.js ──► naming.js
bots.js ──► engine.js
```

- 依赖必须单向：领域模块不引用 `app.js`/`table.js`/`server.js`/`net.js`。
- `table.js` 不感知 HTTP/WS；它只暴露 `Table` 方法、快照与记录接口，由 `server.js` 编排传输层。
- `net.js` 不负责渲染；`app.js` 通过 `Net.buildFacade(snap)` 使用与 `Round` 同形的只读对象，渲染路径单机/在线复用。
- `server.js` 被 `require` 用于测试时不自动监听端口（仅在 `require.main === module` 时 `listen`），便于测试注入。

---

## 4. 运行架构与关键流程

### 4.1 单机模式流程

1. `app.js` 初始化设置、绑定事件、创建单机 `Round`（`startGame`）。
2. `Round` 构造时洗牌、发牌、应用牌风并进入 `declaring`。
3. 定主阶段由 `app.js` 驱动两阶段：本地思考倒计时与提前行动；思考结束后机器人/托管优先、真人按序操作；结束后调用 `endDeclaring` 决定庄家与底牌是否暗置。
4. 进入扣底：有人定主则庄家取 8 张并扣 8 张（真人弹窗或机器人策略）；无人定主则跳过扣底进入出牌。
5. 出牌循环：当前座位若为机器人/托管则延迟后自动选择合法牌；真人在操作栏选牌并提交；`Round.play` 校验合法性并推进，轮次完成时展示并收分。
6. 结算：`scoringResult` + `advanceRound` + `checkGameOver`；显示结算/统计并提供回顾、下一局或新比赛。
7. 全过程数据只在页面内存中；本地设置与历史通过 `localStorage` 持久化。

### 4.2 在线模式流程

```text
玩家A（房主）                      Node server.js                        玩家B
   │ POST /api/room {name}              │                                  │
   ├───────────────────────────────────►│ getOrCreateRoom → t.join(name)   │
   │◄── {code, token, seat, ...} ───────┤ rooms.set(code, Table)           │
   │ 打开 /api/stream?code&token (WS)    │                                  │
   ├───────────────────────────────────►│ ws.upgrade → t.connect(token)    │
   │◄── {"t":"hello"} / {"t":"state"} ──┤ addStream + snapshot(token)      │
   │                                     │                                  │
   │                                     │◄── POST /api/join {code,name} ───┤
   │                                     │──► {code, token, seat, ...} ────►│
   │                                     │◄── WS /api/stream?code&token ────┤
   │◄── state 广播（按各自 token 裁剪）───┤                                  │
   │ POST /api/action {type:"sit"...}    │                                  │
   ├───────────────────────────────────►│ t.act(token, action)             │
   │                                     │ 校验 → _changed() → _pump()      │
   │◄── HTTP 结果 + WS state 推送 ───────┤ broadcastSoon → snapshotJSON     │
   │                                     │                                  │
   │         牌局阶段推进（服务端定时器 / 机器人 / 真人动作）                 │
   │                                     │ 每局结束：_saveRecord → 磁盘      │
   │ GET /api/records?code=...           │                                  │
   ├───────────────────────────────────►│ recordList()                     │
   │◄── {records:[...]} ────────────────┤                                  │
```

关键点：

- `t.act` 返回 `{ok, error?, ...}`；失败动作返回 HTTP 409（异常/非法 JSON 等 400），并带 `error` 文案；成功后 `_changed()` 递增 `seq` 并触发监听器，`broadcastSoon` 在 `setImmediate` 合并同一同步段内的多次广播。
- 每条连接记住 `lastSeq`，`seq` 未变化不推同一帧；`snapshotJSON` 对同一 `(seq, token)` 缓存最多 1 秒，避免重连/兜底拉取重复序列化。
- 客户端通过 `sessionStorage['ss-room']` 刷新后恢复会话；重新连接 WS 时服务端 `t.connect(token)` 将 `connected` 置回 `true` 并先发 `hello`/`state`。

### 4.3 房间与对局状态机

**Table 级阶段**：`lobby | declare | kitty | playing | roundEnd | gameOver`

```text
lobby ──(host start, 四座齐且有真人)──► declare
declare ──(思考倒计时结束 + 所有合规座位行动完)──► kitty
kitty ──(取/扣完成 或 底牌暗置跳过)──► playing
playing ──(Round 完成结算)──► scoring(内部) ──► roundEnd 或 gameOver
roundEnd ──(自动定时 / 真人 nextRound)──► declare（下一局）
gameOver ──(restart)──► lobby
```

**Round 级阶段**（引擎）：`dealing → declaring → kitty（或直接 playing）→ playing → scoring`。

定主两阶段（`declare` 内部）：

```text
[定主思考 declareThinking=true]
   · 仅倒计时；机器人/托管不动
   · 合规真人可提前提交一次 declare/declarePass
   · 倒计时结束 → declareThinking=false
        │
        ▼
[定主中]
   · 机器人/托管/缺席席位按顺序优先决策（可改定主，form2 锁定）
   · 再按固定顺序（从 dealer+1 起）向未行动真人发 pending
   · 每家每局仅行动一次
   · 所有合规座位 acted → _finishDeclare() → 进入 kitty
```

### 4.4 房间生命周期与回收

```text
创建/加入 ──► 内存 rooms Map 中 Table
   │             │
   │             ├─ 令牌 tokens Map：每个真人/机器人/看客条目
   │             ├─ 连接 streams Map：code → Set<entry{conn,token,alive,hb,lastSeq}>
   │             └─ 每次 _changed 更新 lastSeen/seq
   │
   ├─ 每局结束：同步写入 SS_DATA/<code>/round-NNN.json
   │
   └─ 每 10 分钟扫描：无任何 connected 令牌 且 now-lastSeen > 30 分钟
         → 关闭残留 WS（1001 room gone）→ rooms.delete / streams.delete
```

单局记录在磁盘中独立于房间内存存在；房间被回收或进程重启后，新建同名房间仍可读取历史记录文件，但房间内当前牌局丢失。

### 4.5 断线、宽限与同名回座流程

1. WS 断开或真人主动“离开房间”时，在牌局中只把条目标记 `connected=false`、记录 `lastSeen`，保留座位；安排 `absentGraceMs + 100ms` 后重新 `_pump()`。
2. 超过 `SS_ABSENT_GRACE_MS`（默认 8000ms）后，该座位被视为 `absent`，由机器人/托管逻辑接管出牌；牌局不卡住。
3. 客户端以同名再次 `join`：服务端查找“同名、非机器人、`connected=false`”的座位，作废旧令牌、绑定新令牌并把座位交还，随后 `_pump()` 让出牌权回到本人。
4. 客户端刷新：`sessionStorage` 恢复 `code/token`，`localStorage['ss-cache:last']` 先渲染缓存快照，同时重建 WS 并拉取 `/api/state` 兜底。
5. 看客离开大厅/掉线超 5 分钟会被清理；大厅阶段主动退出会真正释放座位并删除令牌。

---

## 5. 模块设计概览

### 5.1 共享领域层

#### `js/engine.js`

- **牌组与牌力**：`buildDeck`、`shuffle`、`isLevelCard`、`effectiveSuit`、`isTrump`、`strength`、`trumpLadder`、`pairLadderKey`。
- **牌型与合法性**：`isPair`、`isTractor`、`playType`、`isValidGrouping`、`playSuit`、`playStrength`、`isLegalPlay`、`getLegalPlays`、`resolveTrick`、`trickPoints`。
- **定主**：`declarationRequirement`、`possibleDeclarations`、`declarationScore`。
- **底牌与计分**：`kittyMultiplierForTrick`、`kittyMultiplier`、`advanceRound`、`nextDealerSeat`、`checkGameOver`。
- **发牌牌风**：`dealStyles`、`applyDealStyle`、`dealStyleScore`、`dealStyleInfo`。
- **评估辅助**：`evaluateKeptHand`、`discardStrategies`、`evaluatePlay`、`countUnseenBeaters`、`playTier`、`cardTier`、`breaksPair`。
- **状态机**：`Round` 封装一局发牌、定主、取/扣底、出牌、结算；结果供 `app.js`/`table.js` 消费。
- **导出方式**：UMD；Node `module.exports`，浏览器挂 `window.ShuangShengEngine`。

#### `js/bots.js`

- 依赖 `engine.js`；UMD 挂 `window.ShuangShengBots`。
- 三档难度 `DIFFICULTIES`（easy/medium/hard）用于机器人决策。
- 决策入口：`botDeclare`、`botDiscardKitty`、`botChoosePlay`。
- 托管/评估：`AUTO_STRATEGIES`（6 种）、`autoChoosePlay`、`pickCandidate`、`playStrategies`、`bestStrategy`、`autoStrategyName`、`memoryFor`。
- 设计要点：所有策略最终返回 `getLegalPlays` 中的合法牌组；队友领先不压、赢不了少送分/不拆主；困难机器人启用记牌分析。

#### `js/naming.js`

- 7 组 × 4 字 = 28 字文雅池；按固定顺序取两个不同字组成 `C(28,2)=378` 个二字词；用于未填昵称的真人及机器人命名，自动避开房间已用名。
- 导出 `WENYA_GROUPS/WENYA_CHARS/WENYA_WORDS/randomName/randomNames/isWenyaName/describe`。

### 5.2 在线运行时层

#### `js/table.js`

- 单房间内存对象 `Table`；构造时可注入 `dataDir`、`rng`、`trickDisplayMs`、`botDelayMs`、`playDelayMs`、`direction`、`dealStyle`、`declareThinkMs`、`absentGraceMs`，便于测试。
- 维护座位/看客/令牌表、托管状态、比赛级状态（轮次、双方等级、坐庄方、庄位、统计）、当前 `Round`、记录、计时器与运行令牌 `_runToken`。
- 通过 `onStateChange` 注册监听器；每次状态变化 `_changed()` 增加 `seq`、刷新 `lastSeen` 并通知（`server.js` 据此广播）。
- 单人动作入口 `act(token, action)`；异步驱动 `_pump()` → `_advance()` 处理倒计时、机器人延迟、展示延时与真人等待。
- 提供 `snapshot(token)`、`recordList()`、`getRecord(n)` 给 `server.js`。

#### `js/ws.js`

- 零依赖实现 RFC 6455 服务端握手（校验 GET/Upgrade/Connection/Sec-WebSocket-Key/Version=13）、帧解析（含掩码、126/127 长度编码、分片/控制帧限制）、帧编码、close/ping/pong。
- 单条消息上限 `MAX_MESSAGE = 1MB`；超大直接销毁连接。
- 暴露 `upgrade(req, socket, head, handlers)`、`fail`、`encode`、`acceptKey`、`MAX_MESSAGE`；`Conn` 提供 `send`、`ping`、`close`、`destroy`、`isAlive`。

### 5.3 宿主服务层 `server.js`

| 子职责 | 设计要点 |
| --- | --- |
| 配置 | 常量 `PORT`、`ROOT`、`DATA_DIR` 与 7 个 `SS_*` 环境变量（含数值解析/下限限制）。 |
| 房间注册表 | `rooms: Map<code, Table>`；`makeCode()` 从 108 个吉庆字随机取两个不同字并与现有房间去重；`getOrCreateRoom` 组装 `dataDir` 与默认参数。 |
| 房间列表 | `roomSummary` 汇总四方座位、人数、阶段、局数、`live`；`listRooms` 过滤空置冷大厅、按“有人在线/进行中/阶段/房名”排序。 |
| 静态服务 | 仅 `GET/HEAD`；规范化路径并阻止逃逸出项目根；入口页 `no-store`，其他 `no-cache + ETag`；gzip 仅对可压缩且 >1KB 的内容；304 处理弱 ETag（含 `:g` 编码后缀）。 |
| REST API | 统一 `sendJSON`/`sendJSONRaw`；`readBody` 限制 64KB 并解析 JSON；API 调用 `Table` 并映射错误码。 |
| WS 升级 | 只接受 `/api/stream`；先鉴权（404/401 普通 HTTP 响应），再升级；建立 `entry`、`t.connect`、发送 `hello`+首帧 `state`、启动双心跳定时器；关闭回调幂等。 |
| 广播与缓存 | `broadcastSoon` 用 `setImmediate` 合并脏房间；`broadcast` 按 `seq` 去重；`snapshotJSON` 按 `(seq,token)` 缓存（1 秒 TTL）；每条连接各自裁剪序列化。 |
| 回收 | 每 10 分钟扫描无在线连接且闲置 >30 分钟的房间并关闭残留连接；定时器 `unref` 不阻止进程退出。 |
| 启动控制 | 仅直接运行时 `listen(PORT)`；导出 server/rooms/DATA_DIR/makeCode/listRooms/WENYA_* 等供测试使用。 |

### 5.4 客户端层

#### `js/net.js`

- 封装 `createRoom`、`joinRoom`、`act`、`records`、`record`、`rooms`、`fetchState`。
- `Net.state` 保存 `code/token/name`；`saveSession/loadSession/clearSession` 操作 `sessionStorage['ss-room']`。
- `cacheState/loadCachedState` 操作 `localStorage['ss-cache:last']`，按 `(code,token)` 校验命中。
- `connect()` 根据页面协议选择 `ws://` 或 `wss://`，路径 `/api/stream?code=&token=`；收到 `ping` 自动回 `pong`；收到 `state` 缓存并回调。
- `_scheduleReconnect` 指数退避 `min(15s, 1s*2^n)`，`RECONNECT_MAX=5`；失败置 `_reconnectFailed`，由状态条药丸触发 `Net.reconnect()`。
- `buildFacade(snap)` 将裁剪快照包装为与 `Round` 同名数据字段的只读门面，任何会修改牌局的方法直接抛错，防止在线模式误改本地状态。

#### `js/app.js` 与 `index.html`/`css/style.css`

- `G` 保存全局应用状态（模式、当前 Round、选择牌、设置、在线快照、历史、统计等）；大量 `render*`/`build*` 函数负责区域渲染；`layout*` 负责尺寸测量与响应式排布；`wire*` 绑定事件。
- 单机流程：`startGame` 创建 `Round`，本地驱动阶段；双人同屏通过 `partnerHuman` 切换，玩家 2 使用独立工具栏/托管/分组顺序。
- 在线流程：`openOnlineModal`/`renderRoomList` → `Net.createRoom/joinRoom` → `enterOnline` 缓存会话 → `onNetState` 更新快照 → `Net.act` 上报动作；`resumeOnline` 处理刷新恢复与 `?room=` 深链。
- 弹窗体系：规则、统计、实时得分、设置、定主、扣牌、结算、游戏结束、记牌、前几轮、回顾、联网、落座大厅；带 `[data-close]` 的弹窗点 × 关闭，流程弹窗由按钮或服务端快照推进，`closeAllModals` 用于重置流程。
- 响应式：使用 CSS 媒体查询（≤1400、≤1200/≤700 高、≤760、≤420/360 等）与 JS 测量函数（状态条换行、移动端布局、牌桌/手牌叠放、出牌评估三级缩减、牌组预算）协同。
- 设置持久化键 `ss-settings`；字号类/叠放变量作用于 `body`。

#### `dep/welcome.html`

- 独立静态页面，无构建依赖；主框居中，桌面 `80vw × 80vh`（并限制 `80dvh`、最大尺寸）；手机与矮屏专用媒体查询。
- 品牌区（主题/topic/中文寓意）、链接滑动框（当前 2 页：双升扑克、更多链接）、页脚（版权与 ICP/公安备案占位）。
- 原生 JS 动态生成指示点，支持按钮/圆点/方向键/Home/End/指针滑动，循环切换，维护 `aria-hidden`、`tabindex` 与 `inert`；`prefers-reduced-motion` 降动效。
- 新增链接只需复制 `.slide` 并更新内容，指示点与计数自动适配。

---

## 6. 数据架构概览

### 6.1 核心实体关系

```text
房间房间名 code (2 字吉庆) 1 ──── 1 Table（内存）
Table 1 ──── 0..4 Seat（东/北/西/南；真人或机器人）
Table 1 ──── 0..N Spectator（看客）
Table 1 ──── N TokenEntry（tokens Map：token -> {name,seat,isBot,connected,lastSeen}）
Table 1 ──── 1 当前 Round（内存；engine.Round）
Table 1 ──── N RoundRecord（磁盘 JSON：round-001 ...）

浏览器：
  localStorage['ss-settings'] 1 份
  sessionStorage['ss-room']    1 份当前会话（code/token/name）
  localStorage['ss-cache:last'] 1 份最近快照 {code, token, snap}
```

### 6.2 主要数据对象

| 对象 | 存储位置 | 关键内容 | 生命周期 |
| --- | --- | --- | --- |
| 牌 `card` | 内存 | `{id, suit, rank, joker, deck}` | 单局 |
| `Round` | 内存 | 手牌、底牌、主牌/级牌、阶段、当前轮出牌、分数、捕获分牌、出牌顺序、结算字段 | 单局 |
| `Table` | Node 内存 | 房间码、座位、看客、令牌、auto、阶段、比赛等级/统计、当前 Round、记录、计时器 | 房间存在期间 |
| `token` entry | Node 内存 | `{token, name, seat, isBot, connected, lastSeen}` | 加入至令牌失效/看客清理/房间回收 |
| `snapshot` | HTTP/WS 响应 | 公共信息 + `lobby` + 按视角裁剪的 `round` | 每次请求/推送生成（带缓存） |
| `record` | `SS_DATA/<code>/round-NNN.json` | 单局结果、双方分、抠底、升级、定主/坐庄、底牌前后、逐轮 `log` | 永久（直到运维清理/备份） |
| `ss-settings` | 浏览器 localStorage | 难度、对家模式、牌风、展示/思考时长、排序、分组顺序×2、托管、前几轮数、字号、叠放 | 跨会话 |
| `ss-room` | 浏览器 sessionStorage | 在线会话 `{code, token, name}` | 标签页会话/离开清除 |
| `ss-cache:last` | 浏览器 localStorage | 最近快照缓存及归属 `(code,token)` | 每次状态更新覆盖 |

### 6.3 一致性与生命周期

- **服务端权威**：在线状态以 `Table` 为准；浏览器缓存仅用于刷新首屏，随后由 WS/`api/state` 覆盖。
- **快照脱敏**：服务端按 token 裁剪后再序列化；客户端不保存也无权获得他人手牌。
- **记录写入**：`_finishRound` 中同步 `fs.writeFileSync`；失败仅记录错误日志，不回滚牌局；`recordList` 读取时跳过坏 JSON。
- **房间回收**：无在线连接且 30 分钟无活动才回收；磁盘记录保留。
- **重启语义**：活跃房间与令牌全部丢失；玩家需重新开桌/加入；历史记录可继续读取。

---

## 7. 接口与协议概览

### 7.1 REST API

| 方法 | 路径 | 鉴权 | 请求要点 | 成功响应要点 | 常见错误 |
| --- | --- | --- | --- | --- | --- |
| GET | `/api/rooms` | 无 | — | `{rooms:[roomSummary]}` | — |
| POST | `/api/room` | 无 | `{name?}` | `{code, token, seat, spectator, phase}` | 400 非法 JSON/过大 body |
| POST | `/api/join` | 无 | `{code, name?}` | 同上 | 404 房间不存在；400 |
| GET | `/api/state` | token | query `code, token` | 裁剪后的 snapshot JSON | 404 房间不存在；401 令牌无效 |
| POST | `/api/action` | token | `{code, token, action}` | `{ok:true,...}` | 404/401；400 异常；409 动作失败/非法 |
| GET | `/api/records` | 无（房间名） | query `code` | `{records:[record]}` | 404 房间不存在 |
| GET | `/api/record` | 无（房间名） | query `code, round` | `{record}` | 404 房间不存在/无该局 |
| GET | `/api/stream` | token | 非升级请求 | 426 提示使用 WebSocket | 404/401 |
| GET/HEAD | 静态路径 | 无 | `/`、`/index.html`、`/css/*`、`/js/*` 等 | 文件内容/304 | 403 越界；404 不存在；405 其他方法 |

### 7.2 WebSocket 协议

- 升级路径：`GET /api/stream?code=<房间名>&token=<令牌>`，HTTP/1.1 Upgrade。
- 服务端→客户端信封：
  - `{"t":"hello","code":"<房间名>","token":"<令牌>"}`
  - `{"t":"state","data":<snapshot>}`
  - `{"t":"ping"}`
- 客户端→服务端：`{"t":"pong"}`（业务级心跳应答；协议级 pong 由浏览器自动发送）。
- 心跳：每 `SS_HEARTBEAT_MS` 同时发协议 ping 与业务 ping；本轮未收到任一 pong 则下一轮判死并 `close(4001)`，随后清理连接并广播。
- 业务动作不通过 WS 发送，而是 `POST /api/action`。

### 7.3 业务动作一览

`POST /api/action` 的 `action.type`：

`sit`、`watch`、`leave`、`bot`、`settings`、`start`、`declare`、`declarePass`、`kittyDiscard`、`play`、`auto`、`nextRound`、`restart`。各动作参数与校验详见详细设计。

### 7.4 配置项

| 环境变量 | 默认值 | 概要作用 |
| --- | --- | --- |
| `PORT` | `8080` | Node HTTP/WS 监听端口 |
| `SS_DATA` | `<repo>/data` | 单局记录落盘根目录 |
| `SS_BOT_DELAY_MS` | `420` | 机器人定主/扣底思考停顿 |
| `SS_DECLARE_THINK_MS` | `15000` | 新房间默认定主思考时长（0–60000ms） |
| `SS_PLAY_DELAY_MS` | `300` | 机器人出牌停顿 |
| `SS_TRICK_MS` | `2000` | 每轮展示停留时长 |
| `SS_ABSENT_GRACE_MS` | `8000` | 掉线/离开后宽限期 |
| `SS_HEARTBEAT_MS` | `25000` | WS 心跳周期（最小限制 200ms） |

---

## 8. 前端架构概览

### 8.1 页面区域

```text
┌─ topbar：字号 / 全屏 / 规则 / 统计 / 设置 / 联网（≤760px 收进 ☰ 菜单） ─┐
├─ statusbar：局数 主牌 级牌 坐庄 阶段 房间 轮到谁 托管 记牌 前几轮 得分 ┤
├─ board（三栏）                                                          ┤
│  ├─ side-left：主牌大图标、本局得分与分牌明细                             │
│  ├─ table-wrap：3×3 网格，四方名牌 + 中央出牌区/轮次提示                   │
│  └─ side-right：本房人员（在线）/ 欢迎图（窄屏隐藏侧栏）                   │
├─ hand-dock：玩家/对家工具栏 + 手牌（双人同屏两行，线上看客明牌面板）        │
│  └─ pev-bar：出牌评估条 + 操作栏                                         │
└─ modals：规则/统计/实时得分/设置/定主/扣牌/结算/游戏结束/记牌/前几轮/回顾/联网/大厅 ┘
```

### 8.2 渲染与状态流

1. 事件/定时器/网络回调更新 `G` 或 `Round`。
2. 统一 `render()` 或局部 `render*` 重绘状态条、牌桌、手牌、侧栏、操作栏与弹窗。
3. 布局函数在渲染后按可用尺寸调整牌组叠放、状态条文案、PEV 层级与移动端布局。
4. 单机与在线共享渲染逻辑；在线通过 `Net.buildFacade(snap)` 提供同形 `Round` 数据，并用 `Net.act` 提交意图而非本地调用修改方法。

### 8.3 响应式与设置

| 维度 | 实现概要 |
| --- | --- |
| 断点 | `≥1800px` 放大布局；`≤1400px` 收缩；`≤1200px` 或 `max-height:700px` 紧凑模式；`≤760px` 移动端（菜单收拢、单栏/上下布局、隐藏侧栏与欢迎图）；`≤420px/≤360px` 进一步缩小；`≤760px && orientation:portrait` 竖屏专用；`prefers-reduced-motion` 降动效。 |
| 字号 | 顶栏 `Aa` 三档：标准/大/特大；持久化到 `ss-settings.fontSize`。 |
| 全屏 | 浏览器 Fullscreen API；不支持时隐藏按钮；全屏下锁定/处理键盘与触摸滚动，拦截浏览器 Esc/误触退出，仅顶栏“退出全屏”按钮可退出。 |
| 叠放 | 五个区域（牌桌、手牌、回顾、前几轮、得分）独立四档：强 30% / 中 50% / 弱 80% / 不 100%。 |
| 理牌 | 六组（常主、花色主、♣/♦/♠/♥）；组内升降序；拖拽整组换序（触屏长按 400ms）；重置默认。 |
| 设置项 | 难度、对家模式、每轮展示、定主思考、牌风、排序方向、两组分组顺序、托管间隔/策略、前几轮数量、字号、叠放。 |

---

## 9. 交互设计

本章从玩家视角描述“谁在什么场景下如何操作系统”。交互设计与规则引擎解耦：单机模式由浏览器内的 `Round` 驱动，在线模式由服务端 `Table` 驱动，但两端复用同一套页面区域、弹窗、按钮文案与反馈方式，保证单机/在线认知一致。

### 9.1 角色与交互场景

| 角色 | 使用场景 | 关键诉求 | 对应需求 |
| --- | --- | --- | --- |
| 单机玩家（座位 0） | 单机 1 真人 + 3 机器人；完整进行定主、扣底、出牌、结算 | 规则透明、操作按钮就近、可看评估和推荐、可随时托管 | FR-01–FR-11 |
| 同屏对家（座位 2） | 双人同屏：2 真人 + 2 机器人，玩家 2 拥有独立手牌与工具栏 | 两手牌不串操作，托管与分组顺序互相独立 | FR-07 |
| 在线在座真人 | 开桌/加入、落座/换位、对局动作、断线重连、同名回座 | 状态实时同步、非法动作有明确反馈、弱网可恢复 | FR-16–FR-20 |
| 在线房主（坐东真人） | 落座大厅管理空位/机器人、修改房间设置、开始牌局、结算后重开 | 主持入口清晰、设置对所有在座者同步 | FR-08、FR-17、FR-18 |
| 在线看客 | 房间满员或牌局开始后加入，观看四家明牌与完整底牌数据 | 只读、不误触发出牌动作、可查看记录 | FR-17、FR-19 |
| 部署/运维人员 | 通过脚本部署、校验、查看日志与回滚 | 权限最小化、步骤可重复、失败可定位 | FR-22、NFR-07/08 |

### 9.2 交互设计原则

1. **当前回合优先**：牌桌中央出牌区与底部手牌/操作栏始终是视觉重心；当轮到真人时，出牌评估与操作按钮在拇指/鼠标易达区域出现。
2. **局部反馈，减少打断**：选牌、切换策略、设置变更、托管开关等以局部高亮和 toast 反馈；仅规则、统计、设置、定主、扣底、结算等需要集中决策的场景使用模态弹窗。
3. **同源动作语义**：单机与在线共用按钮文案和入口；在线动作只提交意图（`POST /api/action`），以服务端快照为准，前端不本地推进牌局。
4. **合法性与前置条件可见**：压不过的定主组合置灰并说明原因；不足 8 张不能确认扣底；非本家回合不显示可出牌按钮；非法动作或服务端拒绝用 toast/状态提示说明。
5. **渐进披露与三级降级**：屏幕变窄时先缩减状态条药丸与出牌评估，再减少装饰与提示，不隐藏关键操作；触控屏保留足够大的按钮和弹窗关闭目标。
6. **不丢失进度**：设置、字号、叠放、分组顺序持久化到 `localStorage['ss-settings']`；在线会话写入 `sessionStorage['ss-room']`；刷新页面先渲染最近快照再重连。
7. **可恢复可解释**：断线时状态条显示“N 秒后重连”；自动重连失败后提供可点击的“点击重连”；掉线超过宽限期由机器人接管，同名回座后恢复座位与出牌权。

### 9.3 交互用例图

```mermaid
flowchart LR
  subgraph ACTORS["参与者"]
    direction TB
    P1["👤 单机玩家<br/>座位 0"]
    P2["👤 同屏对家<br/>座位 2（可选）"]
    PH["👤 在线在座真人"]
    HOST["👑 在线房主<br/>坐东真人"]
    SPEC["👁 在线看客"]
  end

  subgraph LOCAL["单机 / 双人同屏交互"]
    direction TB
    L1(["进入单机或双人同屏牌局"])
    L2(["定主思考 / 提前定主 / 定主 / 过"])
    L3(["扣底牌并确认 8 张"])
    L4(["选牌 / 出牌 / 清空 / 托管"])
    L5(["查看出牌评估 / 推荐出牌"])
    L6(["记牌 / 前几轮 / 本局回顾 / 结算"])
    L7(["字号 / 全屏 / 理牌分组 / 叠放"]);
  end

  subgraph ONLINE["在线多人交互"]
    direction TB
    O1(["开桌 / 加入房间 / 房间列表"])
    O2(["落座 / 换位 / 转看客"])
    O3(["房主管理空位与房间设置"])
    O4(["开始对局 / 在线定主 / 扣底 / 出牌"])
    O5(["断线重连 / 同名回座 / 宽限接管"])
    O6(["查看实时得分 / 历史记录 / 回顾"])
  end

  P1 --> L1
  P1 --> L2
  P1 --> L3
  P1 --> L4
  P1 --> L5
  P1 --> L6
  P1 --> L7
  P2 --> L1
  P2 --> L2
  P2 --> L3
  P2 --> L4
  P2 --> L5
  P2 --> L6
  P2 --> L7
  L4 -.->|«include»| L4A(["E.isLegalPlay 合法性校验"])
  L4 -.->|«extend»| L5
  L2 -.->|«extend»| L2A(["立即开始定主 / 推荐定主"])
  L3 -.->|«extend»| L3A(["四策略评估 / 推荐扣牌"])
  PH --> O1
  PH --> O2
  PH --> O4
  PH --> O5
  PH --> O6
  HOST --> O1
  HOST --> O3
  HOST --> O4
  HOST --> O5
  SPEC --> O1
  SPEC --> O6
  O3 -.->|«extend»| O3A(["指定机器人 / 改难度与牌风 / 定主思考"])
  O4 -.->|«include»| O4A(["服务端校验令牌、阶段、牌权与快照裁剪"])
  O5 -.->|«extend»| O5A(["自动重连 / 宽限机器人接管 / 同名回座"])
```

> 图 9-1 交互用例图（UML 用例图语义，Mermaid 绘制）。实线为参与者与用例关联，虚线 `«include»` 表示必含子流程，`«extend»` 表示可选增强流程。

### 9.4 关键交互时序

#### 9.4.1 单机 / 双人同屏关键流程

```mermaid
sequenceDiagram
    autonumber
    actor P as 玩家（单机 / 双人同屏）
    participant UI as app.js / DOM
    participant R as Round（engine.js）
    participant A as Bots / 评估模块
    participant LS as localStorage

    P->>UI: 打开页面 / 开始或下一局
    UI->>LS: loadSettings() 读取 ss-settings
    UI->>R: startRound() 发牌（25×4 + 底牌 8）
    R-->>UI: phase = declaring
    UI->>UI: render() 并启动定主思考倒计时
    alt 真人提前点「立即开始定主」
        P->>UI: requestEarlyDeclare(seat)
        UI-->>P: 打开 #modalDeclare（组合评分 / 优势 / 推荐）
        P->>UI: 选择组合 / 推荐定主 / 过
        UI->>R: declare(seat, decl 或 null)
    else 定主思考倒计时结束
        UI->>A: 机器人 / 托管决策
        A-->>UI: decl 或 null
        UI->>R: declare(seat, decl)
        UI-->>P: 未行动真人按次序弹 #modalDeclare（每人每局一次）
    end
    R-->>UI: bestDeclaration / declarerSeat / phase = kitty 或 playing
    alt 有人定主：庄家取 8 张并扣回 8 张
        UI-->>P: #modalKitty 展示四策略评估 / 推荐扣牌
        P->>UI: 点策略一键套用或手动选满 8 张
        UI->>A: 计算扣牌策略评分与胜率
        A-->>UI: 4 种策略 + 推荐
        UI->>R: discardKitty(seat, 8 张)
    else 无人定主
        UI->>R: 底牌暗置，不取不扣，进入出牌
    end
    loop 出牌阶段（直至 25 轮）
        UI->>P: 渲染牌桌 / 手牌 / 操作栏
        alt 轮到真人（含双人同屏各自座位）
            P->>UI: 点牌选中 / 推荐出牌 / 清空
            UI->>UI: confirmHumanPlay() → E.isLegalPlay()
            UI->>R: play(seat, cards)
        else 轮到机器人或托管
            UI->>A: 按难度或托管策略选择合法牌组
            A-->>UI: cards
            UI->>R: play(seat, cards)
        end
        R-->>UI: 一轮结果 / 收分 / trickDone
        UI->>UI: 一轮完成时展示 trickDisplayMs
    end
    R-->>UI: phase = scoring → roundEnd / gameOver
    UI-->>P: #modalResult / #modalGameOver（回顾 / 下一局）
    UI->>LS: persistSettings() 保存设置
```

> 图 9-2 单机关键交互时序。双人同屏复用同一流程，但按座位 0/2 分别维护 `selected`、工具栏、托管与分组顺序；任一时刻只允许当前牌权座位操作。

#### 9.4.2 在线开桌、落座与对局关键流程

```mermaid
sequenceDiagram
    autonumber
    actor P as 玩家 / 房主 / 看客
    participant C as 浏览器 app.js + net.js
    participant N as Nginx（HTTPS / WSS）
    participant S as server.js
    participant T as Table（table.js）
    participant D as SS_DATA 磁盘

    P->>C: 点击「联网」/ 开桌或加入房间
    C->>N: GET /api/rooms（房间列表）
    N->>S: 反向代理
    S-->>C: {rooms:[...]}
    C->>N: POST /api/room 或 POST /api/join
    N->>S: 反向代理
    S->>T: 创建/加入房间，分配 token 与座位
    T-->>S: 初始状态
    S-->>C: {code, token, seat, spectator, phase}
    C->>C: saveSession(ss-room) → enterOnline()
    C->>N: WS GET /api/stream?code=&token=
    N->>S: Upgrade 透传
    S->>T: hasToken() 鉴权 → t.connect(token)
    S->>T: addStream() 挂接连接
    S-->>C: {"t":"hello","code":...,"token":...}
    S-->>C: {"t":"state","data":snapshot}
    C->>C: cacheState(ss-cache:last) → onNetState() → render()

    P->>C: 落座 / 转看客 / 房主改设置 / 开始
    C->>N: POST /api/action {type, code, token}
    N->>S: 反向代理
    S->>T: act(token, action) 校验阶段/权限/轮次
    alt 动作合法
        T-->>S: {ok:true, ...}
        S-->>C: 200 {ok:true}
        T->>S: _changed() → seq++ → broadcastSoon()
        S-->>C: WS {"t":"state","data":...}（按 token 裁剪）
        C->>C: onNetState() 丢弃旧 seq → 刷新界面
    else 权限/阶段/参数非法
        T-->>S: {ok:false, error}
        S-->>C: 409 {ok:false, error}（或 400/401/404）
        C-->>P: toast 提示；必要时 Net.fetchState() 校正
    end

    loop 定主 / 扣底 / 出牌回合
        P->>C: 选择组合 / 选 8 张扣底 / 点牌出牌 / 开启托管
        C->>N: POST /api/action {type: declare|kittyDiscard|play|auto}
        N->>S: 反向代理
        S->>T: act() 校验并推进 _pump()
        T->>T: 机器人 / 托管按延迟与策略行动
        T-->>S: 新快照（seq 增加）
        S-->>C: WS state 推送（同一 seq 不重复）
        C-->>P: 刷新牌桌 / 手牌 / 操作栏；弹窗等待服务端快照
    end

    T->>D: _finishRound() 写 round-NNN.json
    S-->>C: WS state（roundEnd / gameOver）
    C-->>P: #modalResult 首次展示（shownResultRound 去重）
```

> 图 9-3 在线关键交互时序。房间设置（难度、牌风、定主思考时长）由房主提交并经服务端广播；在线模式下本机 `Round` 是只读门面，任何本地修改方法都会抛出异常。

#### 9.4.3 断线重连、宽限接管与同名回座

```mermaid
sequenceDiagram
    autonumber
    actor P as 玩家
    participant C as 浏览器 app.js + net.js
    participant N as Nginx
    participant S as server.js
    participant T as Table

    alt 刷新页面（会话仍在）
        P->>C: 刷新 / 重新打开页面
        C->>C: init() → resumeOnline() 读取 ss-room
        C->>C: loadCachedState(code, token) 先渲染缓存首屏
        C->>N: WS /api/stream?code=&token=（原 token）
    else 网络中断或关闭页面（WS 断开）
        S->>T: disconnect(token) → connected=false, lastSeen=now
        T->>T: _scheduleAbsentPump()：absentGraceMs + 100ms 后推进
        C->>C: onclose → _scheduleReconnect()：1/2/4/8/15s 退避，最多 5 次
        alt 宽限期内重连成功
            C->>N: WS 重连（原 token）
            N->>S: Upgrade
            S->>T: connect(token) → connected=true
            S-->>C: hello + state
            C-->>P: 状态条显示「已连接房间」，按服务端状态继续
        else 超过宽限期仍未重连
            T->>T: _absentSeat() = true → 机器人接管该座位并推进牌局
            C-->>P: 5 次失败后显示「自动重连失败，点击重连」
            P->>C: 点击 #chipRoom → Net.reconnect()
            C->>N: 立即重连（重置退避计数）
        end
    end

    opt 原 token 失效 / 更换设备：同名回座
        P->>C: 输入相同昵称重新加入房间
        C->>N: POST /api/join {code, name}
        N->>S: 反向代理
        S->>T: join(code, name)
        T->>T: 寻找「非机器人 && connected=false && 同名」座位
        T->>T: 作废旧 token，签发新 token，seat 回原座位
        T-->>S: {code, token, seat, spectator, phase}
        S-->>C: 新会话
        C->>C: saveSession() → enterOnline() → WS 新 token
        S-->>C: hello + state（含原座位与牌权）
        C-->>P: 回到原座位；若牌局已由机器人接管，按服务端快照继续
    end
```

> 图 9-4 断线恢复时序。`SS_ABSENT_GRACE_MS` 默认 8000ms；宽限期内刷新/重连不会触发出牌权被抢，超时后机器人接管可避免牌局卡死。看客掉线超过 5 分钟由服务端清理。

### 9.5 反馈、异常与降级交互

| 场景 | 交互反馈 | 降级/恢复策略 |
| --- | --- | --- |
| 非法选牌/出牌 | 操作栏提示或本地拦截，非法牌组不提交；在线收到 409 时 toast 展示 `error` | 保留选中状态，用户可清空或点“推荐出牌”；客户端重新拉取状态校正 |
| 定主组合被压制 | `#modalDeclare` 中置灰并标注原因；已用形式二锁主后不可改 | 可点“过”或选择其他可用组合；服务端拒绝后 `Net.fetchState()` 校正 |
| 扣底未满 8 张 | “确认扣牌”不可用或提示需选 8 张 | 点击策略一键套用推荐 8 张，再手动调整 |
| 状态条空间不足 | 自动切换为缩减文案，仍放不下才按固定顺序折行 | 关键信息不丢失：主牌/得分切到状态条药丸，人员/欢迎卡在窄屏隐藏 |
| 出牌评估放不下 | 按完整→省提示→缩出法→隐藏出牌评估逐级下降 | 始终保留“推荐出牌”按钮逐次轮换候选；手机端仅允许第 2/3 级 |
| 玩法弹窗与顶栏 | 弹窗遮罩从顶栏下沿开始，顶栏始终可点（规则/设置/联网等） | 带 `[data-close]` 的弹窗可点 × 关闭，关闭按钮在手机 ≥44px；定主/扣底/结算按流程按钮或服务端快照推进 |
| 断线 | 状态条显示重连倒计时；失败显示“自动重连失败，点击重连” | 指数退避自动重连、点击手动重连、宽限后机器人接管、同名回座 |
| 在线会话失效 | 401/404 提示重新加入；大厅等待态提供“离开房间/重新获取” | 清空缓存会话或重新加入；房间被回收时提示重新开桌 |

### 9.6 交互需求映射

| 需求 | 交互落点 |
| --- | --- |
| FR-03、FR-04 | 定主思考倒计时与“立即开始定主”；`#modalDeclare` 组合评分/优势/推荐/过；每人每局一次 |
| FR-05 | `#modalKitty` 选 8 张、四策略评估、推荐扣牌、确认；无人定主时底牌暗置提示 |
| FR-07 | 玩家 1/2 独立工具栏、手牌行、托管状态与分组；工具栏随 `partnerHuman` 显现 |
| FR-09、FR-10、FR-11 | 六种出牌策略、推荐轮换；扣牌/定主评分；托管按钮与“关闭托管”；评估栏三级缩减 |
| FR-12、FR-13、FR-14、FR-15 | 顶栏/状态条/三栏/手牌/PEV/弹窗；记牌、前几轮、回顾；响应式与设置持久化 |
| FR-16、FR-17、FR-18 | 联网弹窗、房间列表、落座/看客/机器人、房主设置与开始 |
| FR-19、FR-20、FR-21 | 服务端权威动作、快照刷新、断线重连与同名回座、结算记录与回顾 |

> **实现口径说明**：[`REQUIREMENTS.md`](./REQUIREMENTS.md) NFR-04 已按当前实现更新：当前 `js/app.js` 未注册全局 Esc 关闭弹窗（仅全屏模式拦截 Esc 防止误退），带 `[data-close]` 的弹窗通过 ×/按钮关闭，定主/扣底/结算等流程弹窗由按钮或服务端快照推进。本文与详细设计按当前实现描述；若未来验收要求全局 Esc 关闭，应补充实现、测试并同步更新需求与架构文档。

---

## 10. 界面设计

### 10.1 界面目标

- **一屏看清牌局**：桌面端在同一视口内同时呈现顶栏、状态条、三栏主体与手牌/操作栏；牌桌中央出牌区不被名牌或侧栏挤压。
- **同页适配多端**：PC、PAD、手机共用同一套 HTML/CSS/JS，通过 CSS 媒体查询、可变布局参数与 JS 测量函数实现布局切换，不维护多套页面。
- **重要操作不隐藏**：窄屏可隐藏侧栏与次要提示，但状态条核心药丸、牌桌、手牌区、出牌按钮与“菜单”入口始终可达。
- **视觉服务牌局**：牌桌采用深绿毛毡底色，白色牌面与蓝色/琥珀色操作强调；字号三档、高对比状态徽章与清晰的当前轮到提示。
- **无构建静态资产**：仅原生 HTML/CSS/JS 与本地图片，避免外部 CDN 依赖；部署后立即可用。

### 10.2 页面区域与信息层级

| 区域 | 主要元素 | 信息层级/职责 |
| --- | --- | --- |
| 顶栏 `.topbar` | 品牌、字号、全屏、规则、统计、设置、联网；≤760px 收拢为“☰ 菜单” | 全局入口；`z-index: 60`，始终高于弹窗遮罩 |
| 状态条 `#statusbar` | 局数、主牌、级牌、坐庄、阶段、房间、轮到、托管、记牌、前几轮、得分 | 牌局摘要与快捷入口；空间不足时由 `layoutStatusbar()` 切缩减文案 |
| 左栏 `.side-left` | 当前定主大图标 `#trumpCard`、本局得分 `#scoreCard` | 桌面常驻信息；窄屏隐藏后由状态条药丸承接 |
| 中央牌桌 `#table` | 3×3 网格：四方名牌 `#seat0..3`、出牌槽 `#slot0..3`、`#trickInfo`、`#centerMsg` | 核心交互区；名牌与出牌区各占网格单元，互不遮挡 |
| 右栏 `.side-right` | 本房人员 `#memberCard`（在线）、欢迎卡（`img/welcome.png`） | 在线房间人员状态与品牌展示；≤1000px 隐藏 |
| 手牌区 `#handDock` | 工具栏、玩家 1/2 手牌行、看客明牌面板、`#pevBar` | 选牌/理牌/托管与出牌操作；手牌区不内部滚动 |
| 出牌评估与操作栏 | `#playEval`、`#pevBar`、`#actionbar` | 策略候选、推荐、清空、出牌；桌面分级缩减，手机端始终贴近底部 |
| 弹窗层 `.modal` | 规则、统计、实时得分、设置、定主、扣牌、结算、结束、记牌、前几轮、回顾、联网、大厅 | 集中决策与只读查看；遮罩从顶栏下沿开始，顶栏常显 |

### 10.3 关键布局图

#### PC 端（桌面三栏）

![PC 端关键布局：三栏牌桌、状态条、手牌区与出牌评估栏](./images/ui-layout-pc.svg)

> 图 10-1 PC 端关键布局（示例视口 1440×900）。宽度 ≥1201px 时 `.board` 为左栏 + 牌桌 + 右栏三列网格；≥1800px 整体字号/牌面放大一档；761–1023px 顶栏文字视觉隐藏仅留图标；≤1200px 或高度 ≤700px 改为上下堆叠。

#### PAD 端（竖屏）

![PAD 端关键布局：全宽牌桌、隐藏侧栏、底部手牌与出牌栏](./images/ui-layout-pad.svg)

> 图 10-2 PAD 端关键布局（示例 820×1180 竖屏）。PAD 宽度通常落在 768–1023px：顶栏仅显示图标，不出现“☰ 菜单”；≤1000px 两侧栏隐藏，牌桌置顶并占满宽度，整页可滚动。横屏 1024px 时侧栏恢复显示，但宽度 ≤1200px 仍采用上下堆叠。

#### 手机端（竖屏单屏壳）

![手机端关键布局：菜单收拢、状态条缩减、三行牌桌网格与 sticky 出牌栏](./images/ui-layout-mobile.svg)

> 图 10-3 手机端关键布局（示例 390×844 竖屏）。≤760px 时顶栏 6 个按钮收进“☰ 菜单”；状态条自动切换缩减文案；牌桌改为三家名牌在上、出牌区居中、我在下的三行网格；手牌 46×66 自适应叠放，`.pev-bar` sticky 贴底；物理装不下时整页滚动兜底。

> 布局图为根据当前 CSS 变量、媒体查询与 `index.html` 区域结构绘制的 SVG 示意图，用于表达区域关系、断点与关键尺寸；像素级细节以实际浏览器渲染和 `css/style.css` 为准。

### 10.4 响应式断点与降级策略

| 断点/条件 | 布局变化 | 主要目的 |
| --- | --- | --- |
| `min-width: 1800px` | 牌面/字号整体放大，`--seat-info` 最大宽度增大 | 高分屏/超宽屏可读性 |
| `max-width: 1400px` | 名牌最大宽度收窄，给中央出牌区让位 | 中等桌面宽度不互相挤压 |
| `max-width: 1200px` 或 `max-height: 700px` | `.board` 改纵向 flex；牌桌 `order:-1` 置顶并伸展；两侧栏成自适应网格排在下方；页面可滚动 | 窄屏/矮屏保持牌桌完整 |
| `max-width: 1000px` | 左右侧栏整体隐藏，牌桌与手牌占满宽度 | 平板竖屏/横屏手机避免牌桌被压扁 |
| `min-width: 761px` 且 `max-width: 1023px` | 顶栏 6 按钮隐藏文字（`.tb-tx` 视觉隐藏但保留可访问名称），仅图标 | 防止平板竖屏顶栏折成多行 |
| `max-width: 760px` | 牌面 44×63、手牌 46×66；顶栏 6 按钮收进“☰ 菜单”；牌桌改 3 行网格；按钮/输入触控目标放大；弹窗尺寸收紧 | 手机触屏操作与拇指可达 |
| `max-width: 760px` 且 `min-height: 500px` | 单屏应用壳：`.board` 保底 296px，手牌区不压缩，装不下整页滚动 | 正常手机一屏完成牌局，不出现手牌内滚 |
| `max-width: 760px` 且竖屏 | 隐藏两侧栏；由 `layoutMobilePortrait()` 分配牌桌与手牌区高度；`.pev-bar` sticky | 竖屏专注牌桌与手牌 |
| `max-width: 420px` / `max-width: 360px` | 顶栏间距压缩；≤360px 隐藏品牌标题、`.my-info`、重置分组按钮；“前几轮”缩为 ⏱ 图标 | 320–360px 极小屏仍保持一屏 |
| `prefers-reduced-motion: reduce` | 关闭动画与过渡 | 降低动效敏感用户不适 |

### 10.5 视觉与组件规范

| 维度 | 设计规范 |
| --- | --- |
| 色彩 | 背景浅灰蓝 `--bg:#eef2f8`；卡片白 `--surface`；主操作蓝 `--brand:#2563eb`；强调/警示琥珀 `--accent:#f59e0b`；牌桌深绿 `--felt/#0f766e`；我方蓝色/对方琥珀色，红桃方块用红色 |
| 字体与字号 | 系统中文无衬线字体栈；标准/大/特大三档由 `body.fs-large`、`body.fs-xl` 控制，可通过顶栏“Aa”切换并持久化 |
| 牌与叠放 | 手牌桌面 58×83、手机 46×66；主牌在牌桌按 `--trick-scale` 放大（1×–3×）；五个区域叠放档位独立：强 30%/中 50%/弱 80%/不 100% |
| 状态表达 | 当前轮到 `badge-turn` 高亮；定主/庄/我方对方/机器人（紫）/掉线接管（琥珀）徽章；选中牌上浮 + 琥珀描边；托管/连接状态使用专属药丸 |
| 弹窗层级 | `.modal` z-index 50，`#modalSettings` 55，顶栏 60；弹窗从 `inset: var(--topbar-h) 0 0 0` 开始，顶栏永不被遮罩压暗；关闭按钮在手机 ≥44px |
| 移动触控 | ≤760px 普通按钮最小高度 42px、操作栏按钮 ≥48px、策略按钮 ≥44px；手牌支持长按 400ms 拖动换组；`touch-action: manipulation` 防误双击缩放 |
| 反馈组件 | toast 短提示；按钮禁用态 `opacity:0.45`；状态药丸可点击（记牌/前几轮/得分/房间重连）；带 `[data-close]` 的弹窗头提供 × 关闭按钮，流程弹窗由操作按钮推进 |

### 10.6 欢迎页界面

`dep/welcome.html` 作为门户欢迎/导航页，与主应用共用“主题/topic”品牌语言：桌面主框居中并约占 `80vw × 80vh`，含品牌区、链接滑动框与 ICP/公安备案页脚；手机与矮屏使用专用媒体查询。滑动框支持按钮、圆点、方向键、Home/End、指针滑动和循环切换，并维护 `aria-hidden`、`tabindex` 与 `inert`，降动效偏好下关闭过渡。双升扑克卡片 CTA 使用域名无关路径 `/play/poker`：双域名 split 由门户 Nginx 302 到游戏子域名，单域名 single 302 到 `GAME_BASE_PATH`（默认 `/poker/`）；未来更多游戏通过新增 `.slide` 卡片扩展，由 Nginx 按拓扑路由。部署脚本只读取该文件，不修改其品牌文案，上线前由运维替换占位备案号。

### 10.6.1 游戏首屏健康游戏忠告

`index.html` 的 `body` 最前静态放置 `#healthGameNotice` 全屏遮罩（`role="alertdialog"`、`aria-modal="true"`），独立加载 `css/health-notice.css` 与 `js/health-notice.js`（位于 `engine.js` 之前）。每次页面打开、刷新或 `pageshow.persisted`（BFCache 恢复）都先显示 2 秒并阻止真实操作（`ev.isTrusted` 拦截真实点击/键盘/指针，程序化测试事件放行），随后加 `is-leaving` 并在 180ms 后隐藏；`visibilitychange` 隐藏时暂停、可见时恢复。组件不使用 cookie/localStorage/sessionStorage 抑制，也不延迟游戏 `init()`；支持 `prefers-reduced-motion`、ARIA 与焦点管理，且完全在前端实现，不在 Nginx/Lua 注入。

### 10.7 可访问性与性能约束

- 顶栏按钮同时包含内联 SVG 图标与 `.tb-tx` 文字，窄屏隐藏文字时读屏仍能读取可访问名称。
- 规则/设置/统计/记牌等弹窗提供可点击的关闭按钮并保留语义标题与按钮；全屏模式提供顶栏退出入口并拦截浏览器默认 Esc 退出，防止误触。
- 图片、牌面与字体全部本地提供；Nginx 对静态资源启用 gzip 与 `ETag/304`，入口页 `no-store`，避免手机端缓存旧版本入口。
- 布局不依赖外部字体/图标库；SVG 图标内联，缺字时不会出现“豆腐块”图标。
- 布局计算遵循“手牌区与牌桌永不内滚；只有侧栏可独立滚动；物理装不下时整页滚动兜底”，避免滚动吞掉手牌或被 sticky 操作栏遮挡。

---

## 11. 部署架构概览

部署维度正交：`DEPLOY_ENV=production|test`、`RUNTIME_MODE=system|user`、`SITE_MODE=single|split`、`TLS_MODE=selfsigned|letsencrypt|manual`。生产/测试共享模板、业务代码、路由语义与部署/回滚/探活流程，仅默认值、端口、证书和验收严格度不同。

```text
所有模式：
主域名/门户 https://<host>/
  /、/welcome.html -> dep/welcome.html (200)；/welcome -> 302 /welcome.html；
  welcome 中 CTA 固定 /play/poker

split：
  门户 apex + www：/play/poker -> 302 https://<游戏子域名>/；/img/favicon.png 200；其余 404
  游戏子域名：/ 为游戏；/api/*、/api/stream WS 反代 Node；敏感路径 404

single：
  /play/poker 与 /poker -> 302 <GAME_BASE_PATH>（默认 /poker/）；
  <GAME_BASE_PATH> 反代 Node /；根 /api/ 反代 Node（兼容 js/net.js 绝对路径）；
  根与游戏前缀下敏感路径 404，根未知路径 404

Nginx（唯一模板 dep/nginx.conf.tmpl 渲染）
  system：80/443，系统 Nginx，root 仅首次/配置/模板变更初始化（NGINX_TEMPLATE_SHA256 纳入比对）
  user  ：8080/8443，用户态 Nginx，全部在 $HOME/tractor-poker-runtime，禁止 root/sudo/apt/系统 systemd
        ▼ proxy_pass http://<NODE_HOST>:<NODE_PORT>（默认 127.0.0.1:8080 或 user 18080）
Node.js server.js（system：tractor systemd；user：runtime/bin 进程脚本 + @reboot crontab 回退）
  └─ SS_DATA/<房间名>/round-NNN.json（Web 根外；system /var/lib/tractor-poker/data；user runtime/data）
```

- **主域名与路由不变量**：所有模式下主域名/门户 `/` 都直接返回 `welcome.html`（200），`/welcome` 302 `/welcome.html`；`welcome.html` 入口保持 `/play/poker`，由 Nginx 按站点拓扑决定目标。single 根 `/api/` 必须反代 Node 以兼容 `js/net.js` 固定路径。
- **证书**：`dep/tls-cert.sh`（root）统一维护 Let's Encrypt；single 独立证书；split 默认合并 SAN 证书（`SSL_DIR`），门户/游戏证书目录不同则分离（`portal-<apex>`/`game-<game>`）；登记用 `/etc/tractor-poker/tls/lineages/<name>.conf`，原子部署保留 `.prev`，`nginx -t`/reload 失败回滚，不使用 `certbot --nginx`。测试默认自签，production 禁止 IP、默认严格校验且自签需 `--allow-selfsigned`；system production 默认 `letsencrypt`，user production 默认 `manual` 且禁止 `letsencrypt`。
- **权限形态**：system 模式 root 只在首次/配置变更（含模板 hash、证书目录）执行，配置匹配自动跳过 root；日常 `ecs-user` 仅通过受限免密 sudo 控制服务。user 模式 `ecs-only-user-deploy.sh` 是唯一全流程脚本（首次初始化 + 后续部署），全程普通用户，使用用户态 Nginx/Node、默认高端口 8080/8443/18080（均须 >=1024）与 `$HOME/tractor-poker-runtime`，不探测/执行 root/sudo/apt/系统 systemd。
- **TLS/WSS**：Nginx 终止 TLS，透传 `Upgrade`/`Connection`，`proxy_read_timeout 3600s` 大于心跳；HTTPS 页面自动使用 `wss://`；SSE/WS 查询参数令牌不进入 Nginx 访问日志（`$uri` 格式）。
- **压缩与缓存**：Nginx 统一 gzip 并清空上游 `Accept-Encoding`，Node 保留兜底；入口页 `no-store`、静态资源 `no-cache+ETag`。
- **安全**：Node 支持 `HOST` 环境变量（默认 `127.0.0.1`），安全组禁止 Node 端口公网访问；门户/主域名最小暴露面；single 根除欢迎/跳转/根 `/api/` 与游戏前缀外默认 404，避免暴露 `server.js`；模板 `client_max_body_size 128k`。
- **健康忠告**：游戏前端公共组件每次打开/刷新/BFCache 恢复展示 2 秒（180ms 淡出），拦截真实输入；独立于 Nginx/Lua 与持久化存储，不延迟 `init()`。
- **脚本化部署**：操作机 `dep/local-user-deploy.sh` 校验六个源码包/源码目录、上传、按 `--env/--priv-mode|--runtime-mode/--site-mode/--tls-mode/--public-host/--portal-domain/--game-domain/--game-base-path` 分派远端流程与统一验收；新增 `--reconfigure/--force-nginx-build/--rollback/--verify-tls/--insecure/--skip-verify/--dry-run` 及端口/路径参数。system 远端 `ecs-root-setup.sh` + `ecs-user-deploy.sh`；user 远端 `ecs-only-user-deploy.sh`。`deploy.conf` 唯一配置来源，含 `DEPLOY_ENV/RUNTIME_MODE/SITE_MODE/TLS_MODE/PORTAL_DOMAIN/PORTAL_HOSTS/GAME_DOMAIN/PUBLIC_HOSTS/PUBLIC_HOST/GAME_BASE_PATH/HTTP_PORT/HTTPS_PORT/NODE_HOST/NODE_PORT/APP_DIR/DATA_DIR/SERVICE_NAME/BACKUP_DIR/SSL_DIR/PORTAL_CERT_DIR/GAME_CERT_DIR/EMAIL`，system 额外含 `DEPLOY_USER`、`NGINX_TEMPLATE_SHA256`。
- **旧模式不兼容**：旧 `--domain`、旧 `deploy.conf` 推断、`dep/nginx.conf`、`dep/nginx.single.conf` 已删除；不支持旧单域名兼容模式。
- **发布影响**：重启 Node 丢失活跃房间与当前牌局，不删除磁盘记录；低峰发布并提前通知。操作机/目标机时序、测试矩阵与故障处理见 [`OPERATIONS.md`](./OPERATIONS.md) 第 14 章。

---

## 12. 质量属性设计与权衡

### 12.1 质量属性实现映射

| 质量属性 | 设计手段 |
| --- | --- |
| 性能 | 零构建静态资源；gzip+ETag/304；广播合并与 seq 去重；快照序列化 1 秒缓存；单页无框架开销；WebSocket 单连接替代 SSE。 |
| 可靠性 | 协议/业务双心跳；重连退避；断线宽限与机器人接管；同名回座；记录落盘；坏记录容错；房间回收关闭残留连接；定时器 `unref`。 |
| 安全 | 服务端权威；快照裁剪；动作/令牌校验；路径规范化；body 与 WS 帧上限；Nginx 屏蔽敏感路径与日志去查询串；HTTPS/WSS。 |
| 可维护性 | 领域/运行时/传输/表现分层；UMD 共享模块；健康忠告独立公共组件；中文注释；7 套自动化测试；按阶段配套文档。 |
| 可用性 | 中文界面与提示；字号/全屏/叠放/触控拖拽；响应式媒体查询；欢迎页键盘与 ARIA 支持；健康忠告 `role="alertdialog"`/焦点管理/输入拦截；reduced-motion。 |
| 可部署性 | 单 Node 进程零 npm 依赖；环境变量配置；四维正交部署（测试/生产、system/user、single/split、自签/LE/manual）；统一模板与公共验收；system 分权最小提权与 user 全用户态；`tls-cert.sh` 稳定部署/回滚；欢迎页由主域名 Nginx 直接托管。 |
| 可扩展性 | 协议信封化、动作 type 分发；领域模块可被未来客户端复用；但房间状态在单进程内存，水平扩展需架构改造。 |

### 12.2 关键权衡

| 决策 | 收益 | 代价/限制 |
| --- | --- | --- |
| 零构建原生前端 | 部署简单、改完刷新即生效、无供应链依赖 | `app.js`/`style.css` 体积较大且集中；缺少打包期类型检查；测试依赖 jsdom 覆盖 DOM 契约。 |
| 自研 RFC 6455 `ws.js` | 零 npm 依赖、可控、支持心跳/上限 | 仅实现项目所需子集；复杂 WebSocket 扩展/压缩未实现；需自行保证协议正确性。 |
| WebSocket 下行 + HTTP 动作上行 | 单条长连接推送、动作请求响应明确、实现简单 | 上行仍走短 HTTP 请求；每次动作有 HTTP 开销；需处理 HTTP 与 WS 的时序/重复广播。 |
| 内存房间 + JSON 文件记录 | 无数据库运维、简单可控、记录可读可备份 | 单进程/单机限制；重启丢失活跃牌局；记录按房间名弱权限访问；并发写入靠同步写与事件循环单线程。 |
| 服务端裁剪快照 | 防作弊、隐藏信息边界清晰 | 每连接单独序列化，连接多时 CPU 开销上升；用 seq/缓存/合并优化。 |
| 单页多端响应式 | 维护一份页面、桌面/手机功能一致 | 布局逻辑复杂（CSS+JS 测量协同）；jsdom 无法测量真实尺寸，需要真实浏览器补充验证。 |
| 无账号体系 | 开桌即玩、低门槛 | 令牌在 URL 查询参数中；记录仅凭房间名可读；依赖短房名和部署层限流/屏蔽，不适合敏感数据。 |

### 12.3 已知限制与演进方向

- 单 Node 进程是 CPU 与房间容量上限；多实例不会共享内存房间，需先按房名分片并引入共享状态/广播。
- `/api/records`、`/api/record` 仅凭房间名即可读取；`/api/rooms` 暴露房间摘要；生产应限制敏感信息并评估 Nginx 限流/访问控制。
- 默认监听所有网卡；建议后续在代码层绑定 `127.0.0.1` 或由部署环境强约束。
- 房间名仅与内存活跃房间去重，重启后同名房间会与磁盘历史目录合并；如需严格唯一需外部存储/持久化分配。
- `app.js` 体量较大，后续可按状态管理、选择器、视图、布局拆分，同时保持单机/在线两套流程的行为测试一致。
- 规则复杂度可继续增强（甩牌、严格拖拉机匹配等），但需同步更新规则说明、评估与测试。

---

## 13. 需求到设计的追踪

| 需求编号 | 概要设计对应位置 | 主要承载模块 |
| --- | --- | --- |
| FR-01/02/03/05/06/08 | 3.2、4.1、5.1、9.4.1、10.2 | `engine.js`、`bots.js`、`app.js`、`table.js` |
| FR-04 | 4.1、4.2、4.3、9.4.1、9.4.2 | `app.js`、`table.js`、`server.js` |
| FR-07/12/13/14/15 | 5.4、8、9.2–9.6、10.2–10.5 | `app.js`、`index.html`、`css/style.css`、`net.js` |
| FR-09/10/11 | 5.1、5.2、9.4.1、10.5 | `bots.js`、`engine.js`、`table.js`、`app.js` |
| FR-16/17/18/19/20/21 | 3.2、4.2–4.5、5.2–5.3、6、7、9.4.2、9.4.3 | `server.js`、`table.js`、`net.js`、`ws.js`、`naming.js` |
| FR-22/23/25 | 11、5.4、10.6、14 | `server.js`、`dep/nginx.conf.tmpl`、`dep/lib/*.sh`、`dep/welcome.html`、`dep/ecs-root-setup.sh`、`dep/ecs-user-deploy.sh`、`dep/ecs-only-user-deploy.sh`、`dep/local-user-deploy.sh`、`dep/tls-cert.sh` |
| FR-24 | 3.2、10.6.1、11、12.1 | `index.html`、`css/health-notice.css`、`js/health-notice.js`、`test/dom.js`、`test/health-notice.js` |
| NFR-01–09 | 1.2、1.3、5–12 | 全系统与部署配置 |

---

*本文档为概要设计基线；字段级定义、具体算法与接口 JSON 示例见 [`DETAILED_DESIGN.md`](./DETAILED_DESIGN.md)。*
