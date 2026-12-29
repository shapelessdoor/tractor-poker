# 双升扑克（tractor-poker）应用架构与部署指南

| 项目 | 内容 |
| --- | --- |
| 文档编号 | SS-ARCH-001 |
| 版本 | v2.1 |
| 编制日期 | 2026-12-29 |
| 对应代码基线 | `tractor-poker` 仓库 `main` 分支当前实现（2026-12-29） |
| 技术形态 | 零构建静态前端 + 零 npm 运行时依赖的 Node.js 服务端 |
| 相关文档 | [`README.md`](../README.md)、[`REQUIREMENTS.md`](./REQUIREMENTS.md)、[`HIGH_LEVEL_DESIGN.md`](./HIGH_LEVEL_DESIGN.md)、[`DETAILED_DESIGN.md`](./DETAILED_DESIGN.md)、[`TEST_PLAN.md`](./TEST_PLAN.md)、[`OPERATIONS.md`](./OPERATIONS.md) |

本文档描述项目的当前架构、模块边界、在线协议、数据模型、前端布局约束，以及在阿里云上使用 **Nginx（HTTPS）反向代理 Node.js `server.js`** 的部署建议。

---

## 目录

1. [系统概览](#1-系统概览)
2. [模块与分层](#2-模块与分层)
3. [运行模型与状态机](#3-运行模型与状态机)
4. [在线协议与数据模型](#4-在线协议与数据模型)
5. [前端架构与响应式布局](#5-前端架构与响应式布局)
6. [领域核心：规则、机器人与评估](#6-领域核心规则机器人与评估)
7. [持久化、安全边界与已知限制](#7-持久化安全边界与已知限制)
8. [部署架构：阿里云 + Nginx HTTPS 反向代理](#8-部署架构阿里云--nginx-https-反向代理)
9. [测试与质量保障](#9-测试与质量保障)
10. [关键架构演进摘要](#10-关键架构演进摘要)

---

## 1. 系统概览

### 1.1 定位

`tractor-poker` 是一个可离线运行、也可联网多人对战的网页版双升扑克应用：

- **单机模式**：浏览器内完成全部阶段驱动，1 名真人 + 3 名机器人，或双人同屏。
- **在线模式**：Node.js 服务端权威驱动房间、阶段、机器人和托管；客户端只发送动作意图，接收按自身视角裁剪的状态快照。
- **共享领域层**：规则引擎、机器人、命名策略以 UMD 模块实现，同一份代码可在浏览器与 Node.js 中运行。
- **零构建、零运行时 npm 依赖**：静态资源直接由 `index.html` 加载；服务端只使用 Node.js 内置模块，WebSocket 的 RFC 6455 握手与帧编解码由 `js/ws.js` 手写完成。

### 1.2 关键设计决策

| 决策 | 说明 |
| --- | --- |
| 服务端权威 | 在线牌局的所有阶段推进、隐藏信息、机器人行动与托管由 `js/table.js` 在服务端执行；客户端不能本地修改牌局 |
| 单机/在线双驱动 | 单机保留浏览器内阶段机（`js/app.js`），在线由服务端 `Table` 驱动；两端共享 `engine.js`/`bots.js`/`naming.js` |
| 按观看者脱敏 | `Table.snapshot(token)` 只向坐定玩家下发自己的手牌；看客才收到四家明牌与底牌数据 |
| WebSocket 推送 | 用 `/api/stream` 双向长连接替代 SSE，配合心跳、seq 去重、同帧合并与序列化缓存 |
| 状态快照 | 客户端根据 `seq` 丢弃陈旧快照；在线牌局通过只读门面伪装成本地 `Round`，降低前端分支复杂度 |
| 本地优先体验 | 设置存 `localStorage`，房间会话存 `sessionStorage`，上一帧快照按房间+令牌缓存到 `localStorage`，弱网/刷新时先画旧牌桌 |
| 响应式单页 | 同一份 HTML/CSS/JS 适配桌面、横屏手机、竖屏手机与小窗口，不维护第二套 `mobile.html` |
| 渐进式持久化 | 在线回顾按局写入 `SS_DATA/<房间名>/round-NNN.json`；房间内活跃状态保存在进程内存中 |

### 1.3 总体拓扑

```text
┌───────────────────────── 浏览器 / 手机 ─────────────────────────┐
│ index.html + css/style.css + img/*                              │
│ js/engine.js  js/bots.js  js/naming.js                          │
│ js/net.js  js/app.js                                            │
│   ├─ fetch：/api/room /api/join /api/action /api/state ...      │
│   ├─ WebSocket：/api/stream?code=&token=                        │
│   └─ localStorage / sessionStorage                               │
└────────────────────────────┬────────────────────────────────────┘
                             │ HTTPS / WSS（生产经 Nginx 终止 TLS）
┌────────────────────────────▼────────────────────────────────────┐
│ Nginx（可选但推荐；443/TLS、HTTP/2、gzip、反向代理）              │
│   proxy_pass http://127.0.0.1:8080（透传 Upgrade/Connection）    │
└────────────────────────────┬────────────────────────────────────┘
                             │ HTTP / WebSocket（本机回环）
┌────────────────────────────▼────────────────────────────────────┐
│ Node.js  server.js                                              │
│   ├─ 静态资源：index.html / css / js / img（gzip + ETag/304）    │
│   ├─ REST API：rooms / room / join / action / state / records   │
│   ├─ WebSocket 升级：/api/stream（握手、心跳、房间连接表）         │
│   ├─ 房间注册表 Map<code, Table>  + 连接表 Map<code, Set>       │
│   └─ js/table.js → js/engine.js / js/bots.js / js/naming.js     │
│                                                                 │
│ SS_DATA=/var/lib/tractor-poker/data（或默认 <repo>/data）        │
│   └─ <房间名>/round-001.json、round-002.json …                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## 2. 模块与分层

### 2.1 目录与职责

| 层 | 文件 | 职责 | 主要依赖 |
| --- | --- | --- | --- |
| 页面骨架 | `index.html` | DOM 结构、弹窗、图标元信息、脚本装载 | `css/style.css`、`js/*.js` |
| 样式 | `css/style.css` | 三栏布局、响应式断点、手机适配、牌面/叠牌/弹窗样式 | — |
| 领域层（双端同源） | `js/engine.js` | 牌堆、发牌、定主资格与组合、牌型判定、跟牌、计分、升级、记牌、评估、发牌牌风、理牌 | 无 |
| 领域层 | `js/bots.js` | 三档难度的定主/扣牌/出牌决策，6 种托管策略与出牌评估 | `engine.js` |
| 领域层 | `js/naming.js` | 房名吉庆字、玩家文雅词取名（纯函数，UMD） | 无 |
| 客户端传输 | `js/net.js` | REST 请求、WebSocket 连接、指数退避重连、快照缓存、快照→`Round` 门面 | `engine.js` |
| 服务端对局 | `js/table.js` | 房间状态机（大厅→定主→扣底→出牌→结算→下一局）、座位/看客、机器人/托管、定时器、落盘、快照脱敏 | `engine.js`、`bots.js`、`naming.js`、Node `fs`/`path` |
| 服务端 WebSocket | `js/ws.js` | 零依赖 RFC 6455：握手、帧编解码、掩码、分片、ping/pong、close | Node `crypto` |
| 服务端入口 | `server.js` | HTTP 静态服务、REST API、WS 升级与广播、心跳、房间清理定时器、gzip/ETag/缓存头 | `table.js`、`ws.js`、`naming.js` |
| 客户端应用 | `js/app.js` | 单机流程驱动、在线编排、所有 UI 渲染与交互、布局测量、本地设置、全屏/字号/移动端逻辑 | 浏览器 DOM、`engine.js`、`bots.js`、`naming.js`、`net.js` |
| 测试 | `test/*.js` | 规则、自对弈冒烟、托管、健康忠告组件、服务端协议、DOM、在线端到端 | 生产代码、`jsdom`（仅 DOM/online） |

### 2.2 依赖方向

```text
index.html ──▶ css/style.css
index.html ──▶ js/engine.js → js/bots.js → js/naming.js → js/net.js → js/app.js
                                                        │
server.js ──▶ js/ws.js                                  │
    └──────▶ js/table.js ──▶ js/engine.js / js/bots.js / js/naming.js
                               ▲
test/* ────────────────────────┘
```

- `engine.js`、`bots.js`、`naming.js` 不依赖 DOM 或 Node 专有 API（`table.js` 仅在 Node 下使用 `fs`/`path`）。
- 浏览器端 UMD 暴露的全局对象供 `index.html` 按 `engine → bots → naming → net → app` 顺序加载；Node 通过 `require()` 加载。
- `server.js` 的 `Table` 与客户端 `app.js` 都依赖同一套规则与机器人模块，规则改动可同时影响单机和在线行为。

---

## 3. 运行模型与状态机

### 3.1 单机模式

- `js/app.js` 维护一个本地 `G` 状态对象和本地 `Round` 对象。
- 阶段推进顺序：
  `startRound()` → `declaringPhase()`（定主思考 → 定主中）→ `kittyPhase()` → `playingPhase()` → `scoringPhase()`。
- 机器人行动在浏览器中通过异步延时与 `bots.js` 驱动；双人同屏时玩家 2 使用座位 2 的独立工具栏、托管开关与分组顺序。
- 所有可交互控件围绕当前 `Round` 状态刷新；没有服务端时整站仍可独立运行。

### 3.2 在线模式

`js/table.js` 的 `Table` 是一个房间的服务端权威状态机：

```text
lobby ──开始──▶ declare ──定主完成──▶ kitty ──扣牌完成──▶ playing
                                                            │
                                                            ▼
                                                         roundEnd
                                                            │
                                          ┌──── 下一局 ────┴──── 游戏结束 ────▶ gameOver
                                          ▼
                                        declare …
```

- **lobby**：等待真人与机器人落座；东家可指定机器人/取消机器人、修改房间设置、开始游戏。
- **declare**：定主思考倒计时结束后进入定主中；机器人 / 托管 / 缺席席位优先，最后给未行动真人下发 `pending`。
- **kitty**：坐庄人取底牌并扣 8 张（无人定主时底牌暗置，不执行取/扣）；真人通过 `kittyDiscard` 动作提交扣牌。
- **playing**：服务端校验出牌合法性，推进轮次、计分与机器人行动；每轮出完后可展示 `trickDisplayMs` 再进入下一轮。
- **roundEnd**：展示结算、保存本局 JSON；等待真人 `nextRound` 或一段时间后自动继续。
- **gameOver**：达到 A 且获胜后结束，可 `restart` 重开。

### 3.3 定主两阶段

本地与在线保持同一套语义：

1. **定主思考**
   - 时长：本地设置为 `G.declareThinkMs`；在线由房间顶层 `declareThinkMs` 下发（东家可在 `settings` 动作中修改，0–60000ms，0 跳过思考）。
   - 思考期不自动弹窗，机器人、托管和掉线座位都不行动。
   - 符合条件的真人可点击“立即开始定主”提前提交本人定主/过；仅影响本人，倒计时继续走满，每家每局只决定一次。
   - 在线倒计时由客户端根据快照 `declareRemainingMs` 本地重锚，服务端不逐秒广播。
2. **定主中**
   - 思考倒计时结束后，先处理思考期已提前完成的人；随后机器人 / 托管 / 缺席席位优先行动，并可用形式二改定主压过真人的形式一（形式二一旦成立即锁主）。
   - 机器人走完后，服务端按固定顺序给未行动真人下发 `pending`，客户端自动弹出定主窗口。
   - 在线只允许 `pendingSeat` 对应玩家提交 `declare`/`declarePass`；坐庄人、重复行动、非 pending 玩家一律拒绝。

### 3.4 视角旋转与座位

- 固定座位编号：`0=东`、`1=北`、`2=西`、`3=南`；四家显示顺序为东 → 北 → 西 → 南。
- 客户端屏幕位置换算：
  - `d(seat) = (seat - G.mySeat + 4) % 4`：座位 → 屏幕位置；
  - `a(pos) = (pos + G.mySeat) % 4`：屏幕位置 → 座位。
- 自己的座位始终在屏幕下方；出牌按逆时针 0 → 1 → 2 → 3 轮转。
- 看客的 `mySeat` 固定为 `-1`（或视图占位），由 `isSpectator` 标记；看客的视图以东家为下方，不参与动作。

---

## 4. 在线协议与数据模型

### 4.1 HTTP API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/rooms` | 列出当前服务器内存中的房间摘要（人数、方位、阶段、局数等） |
| `POST` | `/api/room` | 创建房间并加入；body `{name?}`；返回 `{code, token, seat, spectator, phase}` |
| `POST` | `/api/join` | 加入已有房间；body `{code, name?}`；房间不存在返回 404 |
| `GET` | `/api/stream?code=&token=` | WebSocket 升级端点；非升级普通 GET 返回 426；房间/令牌无效返回 404/401 |
| `GET` | `/api/state?code=&token=` | 主动拉取按令牌裁剪的快照（推送兜底，2 秒节流由客户端控制） |
| `POST` | `/api/action` | 提交动作；body `{code, token, action}`；业务拒绝返回 409，参数异常返回 400 |
| `GET` | `/api/records?code=` | 读取房间所有已落盘回顾 |
| `GET` | `/api/record?code=&round=` | 读取指定局回顾；不存在返回 404 |

`action.type` 支持：

| 动作 | 参数 | 说明 |
| --- | --- | --- |
| `sit` | `dir` | 坐入/换到指定方位（需在大厅阶段） |
| `watch` | — | 转为看客 |
| `leave` | — | 离开房间（大厅阶段真正退出；进行中保留座位并进入掉线接管流程） |
| `bot` | `dir, on` | 东家指定/取消机器人补位 |
| `settings` | `difficulty / dealStyle / declareThinkMs` | 仅大厅阶段东家可修改 |
| `start` | — | 东家开始游戏 |
| `declare` | `index` | 提交某个合法定主组合（定主思考期可提前提交，定主中需为 pending 真人） |
| `declarePass` | — | 不定主/过 |
| `kittyDiscard` | `ids` | 坐庄人提交扣牌 8 张 |
| `play` | `ids` | 提交合法出牌 |
| `auto` | `on, strategy, intervalMs` | 开关托管及设置策略/间隔 |
| `nextRound` | — | 结算后进入下一局 |
| `restart` | — | 游戏结束后重新开始 |

### 4.2 WebSocket 协议

连接：`GET /api/stream?code=<房名>&token=<令牌>` 升级为 WebSocket（HTTPS 页面下 `net.js` 自动使用 `wss://`）。

服务端 → 客户端的 JSON 信封：

```json
{"t":"hello","code":"吉祥","token":"..."}
{"t":"state","data":{ "...按当前观看者裁剪的快照..." }}
{"t":"ping"}
```

客户端 → 服务端：

```json
{"t":"pong"}
```

- **首帧**：握手成功后先发 `hello`，再发当前状态 `${"t":"state","data":...}`；`entry.lastSeq` 记录首帧序号避免重复推送。
- **双心跳**：每 `SS_HEARTBEAT_MS`（默认 25000ms）服务端同时发送协议级 ping 和业务级 `{"t":"ping"}`；任一种 pong 都算存活，连续一轮无响应按死连接处理并回收（`close 4001`）。
- **去重广播**：`Table._changed()` 触发的广播通过 `broadcastSoon()` 用 `setImmediate` 合并同一宏任务中的多次变更；每条连接按 `lastSeq` 跳过相同 seq。
- **序列化缓存**：`snapshotJSON()` 按 `(房间, seq, token)` 缓存快照 JSON，TTL 1 秒（覆盖 `ts`/掉线时间等时间敏感字段）；`snapshot` 大小随局长增长（含 `roundLog`、`record` 等）。
- **连接清理**：WebSocket 关闭回调幂等，只执行一次清理；`t.disconnect(token)` 进入掉线宽限期；房间被回收时服务端以 `1001 room gone` 关闭残留连接。

客户端连接与缓存：

- 断线后按 `1000 * 2^retry` 退避，最大 15 秒；自动重试最多 5 次（约 30 秒），之后置为“自动重连失败”，点击状态条房间药丸调用 `Net.reconnect()` 按原房间+令牌重连。
- 令牌与房间名保存在 `sessionStorage['ss-room']`，刷新页面自动恢复。
- 每收到 `state` 帧写入 `localStorage['ss-cache:last']`，记录 `{code, token, snap}`；进入在线模式时只匹配同房间+同令牌，先渲染缓存快照，再把 `G.snapSeq` 清零，避免服务端重启后 seq 从 0 重数导致首帧被丢弃。

### 4.3 快照契约

`Table.prototype.snapshot(token)` 是服务端与前端之间的核心数据契约：

| 字段 | 内容 |
| --- | --- |
| `seq` / `code` / `phase` / `ts` | 单调递增序号、房间名、当前阶段、时间戳 |
| `me` | `{seat, spectator, name}`，看客 `seat = -1` |
| `names` / `bots` / `absent` / `dirs` / `dirLabels` | 四家名字、是否机器人、是否掉线接管、方位及标签 |
| `stats` / `record` / `recordCount` | 房间统计、当前局记录、已保存局数 |
| `lobby` | 任何阶段都携带：`seats[]`（含空位、机器人、连接、掉线、托管、是否自己）、`spectators[]`（在线、已离开）、`hostSeat`、`isHost`、`canStart`、`ready`、`running` |
| `auto` / `difficulty` / `dealStyle` / `declareThinkMs` | 房间级设置与托管状态 |
| `round` | 当前局：座位/回合/牌局阶段、主牌、级牌、得分、出牌、手牌、底牌、回顾日志、定主子阶段状态等 |
| `round.hands` | 坐定者仅自己座位有牌，其余为 `null`；看客拿到全部四家手牌 |
| `round.kitty` / `round.kittyOriginal` / `round.discarded` | 看客与结算/庄家可见；普通玩家仅在自己是庄家或结算时看到 `discarded` |
| `round.mine` | 当前玩家可用的手牌、`canDeclare`、`declareOptions`、`declareReq` |
| `round.declareThinking` / `declareEndsAt` / `declareRemainingMs` / `declareActed` | 定主思考状态、服务端截止时间、剩余毫秒、各座位是否已行动 |

安全边界：`Table.snapshot()` 对 `e.seat == null` 的看客下发四家手牌和底牌数据；其他观看者的非本人手牌恒为 `null`。客户端不能通过本地调用 `Round` 的修改方法改在线牌局，`net.js` 生成的只读门面会直接抛错。

---

## 5. 前端架构与响应式布局

### 5.1 应用状态与渲染

`js/app.js` 负责：

- 本地 `G` 状态（设置、当前局、统计、托管、在线会话、布局测量状态）；
- 所有 DOM 渲染与事件绑定：牌桌、手牌、状态条、顶栏、设置、规则、统计、定主、扣底、回顾、记牌、前几轮出牌、在线弹窗与落座大厅；
- 单机阶段机与双人同屏流程；
- 在线模式适配：将 `net.js` 的快照门面接入同一套渲染逻辑；
- 响应式测量与布局契约（`layoutStatusbar`、`layoutPevBar`、`layoutHands`、`layoutSpecHands`、`layoutMobilePortrait` 等）。

主要弹窗 ID：`modalRules`、`modalScore`、`modalLiveScore`、`modalSettings`、`modalDeclare`、`modalKitty`、`modalResult`、`modalGameOver`、`modalCounter`、`modalRecent`、`modalReplay`、`modalOnline`、`modalLobby`。

### 5.2 三栏布局

- **左栏**：`当前定主`（大图标、使用牌组、定主评分/说明）与 `本局得分`（分牌明细）。
- **中栏**：牌桌 3×3 网格：上/左/右/下名牌各占一格，中央 `trick` 格为出牌区；四家统一左右叠放，出牌大小按分辨率乘以 `--trick-scale`（1× ~ 3×）。
- **右栏**：在线时“👥 本房人员”，其余时候“🃏 欢迎来玩”牌形图片。
- 栏宽通过 `clamp()` 变量伸缩，左右栏各自独立滚动；栏内卡片不收缩，避免“当前定主”被裁切。
- 顶栏 6 键：字号 → 全屏 → 规则 → 统计 → 设置 → 联网；断点：
  - `≥1024px`：图标 + 文字；
  - `761–1023px`：仅图标；
  - `≤760px`：收入“☰ 菜单”。
- 弹窗使用 `--topbar-h` 从顶栏下方开始覆盖，顶栏保持可见可点。

### 5.3 状态条与出牌评估栏

- 状态条药丸顺序固定为：
  `chipRound → chipTrump → chipLevel → chipDefending → chipPhase → chipRoom → chipTurn → chipAuto → chipCounter → chipRecentTop → chipScore`。
- 宽度不足时自动切换缩减版，如 `第 3 局 → 局3`、`主牌 ♠ 黑桃 → 主♠`、`记牌 · 已出 18/108 → 记18/108`、`前几轮出牌 · 2 轮 → 前2轮`、`得分 0 : 5 → 分0:5`。
- 出牌评估与操作栏共用 `.pev-bar`，按空间做三级缩减：
  1. 第 1 级：隐藏提示性标题/文案，两块并排且等高；
  2. 第 2 级：出法文案缩短、按钮收紧，列表保持单行不折；
  3. 第 3 级：整块隐藏出牌评估，保留“推荐 / 清空 / 出牌”操作栏；推荐按钮可多次点击轮换候选。
- 移动端（`≤760px`）从第 2 级起量，永不显示完整版；出法列表全端 `nowrap`，量测期间禁用过渡动画避免等级抖动。

### 5.4 移动端与布局契约

- 同一份页面通过媒体查询与 JS 测量适配：
  - `≤1200px` 宽或 `≤700px` 高：三栏改为上下堆叠；
  - `≤1000px` 宽：左右两栏整块隐藏，信息由状态条“主牌”和“得分”入口承担；
  - `≤760px`：缩小牌面与名牌，牌桌网格改为顶行三家名牌 + 底行自己；
  - 手机竖屏：只显示牌桌 + 手牌区，按可视高度在两者之间分配空间，牌桌保底高度 260（≤360 宽为 240），不足时整页滚动。
- **手牌区永不内部纵向滚动**：`.hand-dock` 使用自然内容高度（无 `max-height`），空间不足由牌桌收缩或整页滚动兜底；看客明牌同契约。
- **手牌/明牌叠放**：`layoutHands()` / `layoutSpecHand()` 按可用宽度计算 `grid-template-columns` 步长；一方手牌始终一行不折行；看客一家明牌最多折两行；转屏后重新测量（含 250ms 延迟二次重排）。
- **卡牌叠放设置**：五个区域独立设置（桌面 / 手牌 / 回顾每轮 / 前轮出牌 / 本局得分），四档：
  `strong` 强露 30% / `medium` 中露 50%（默认）/ `weak` 弱露 80% / `none` 不露 100%；通过 CSS 变量写入 body 行内样式并持久化。
- **字号三档**：顶栏“Aa”在标准 / 大 / 特大之间切换 `body.fs-large` / `body.fs-xl`；牌桌出牌字号乘 `--trick-scale`；手牌与看客明牌的王牌按墨迹高度调整（王点数 × 0.75、★/☆ × 0.875），小牌框随档位放大。
- **全屏**：顶栏全屏按钮使用 Fullscreen API；退出仅允许按钮触发，capture 阶段拦截 ESC、阻止顶缘触摸下滑，并在 `fullscreenchange` 中尝试拉回（10 秒内最多 5 次）。
- **触控**：按钮触控高度约 40–48px；分组拖动支持 400ms 长按后触摸拖动。
- 使用 `100dvh` 适配移动端地址栏伸缩。

### 5.5 本地设置与持久化键

`localStorage['ss-settings']` 持久化：

- `difficulty`、`sortDir`、`groupOrder`、`groupOrder2`；
- `dealStyle`、`trickDisplayMs`、`partnerHuman`；
- `autoIntervalMs`、`autoStrategy`；
- `recentTricks`、`declareThinkMs`、`fontSize`；
- `stack`（五区域叠放档位，兼容旧版单档 `stackLevel`）。

其他键：

- `sessionStorage['ss-room']`：当前在线房间码、令牌与昵称；
- `localStorage['ss-cache:last']`：最近一次快照缓存（按 `code + token` 校验命中）。

---

## 6. 领域核心：规则、机器人与评估

### 6.1 `js/engine.js`

- 构造双副 108 张牌与洗牌、发牌（含 5 种发牌牌风的贪心改牌布局）；
- 级牌、常主 2、主牌排序、定主资格与 `possibleDeclarations()` / `declarationOptions()`；
- 定主评分与优势分析、形式一/形式二压制与锁主；
- 单张/对子/拖拉机判定、主牌拖拉机天梯、合法跟牌生成、轮次赢家与计分；
- 抠底按末轮张数计分、升级/封顶/胜负判定；
- 理牌分组（常主 / 花色主 / 各花色辅牌）与拖动组序下的对子相邻保证；
- 扣牌评估（4 策略）、出牌评估（6 策略）、记牌分析开关；
- 发牌牌风：`balanced` / `tractor` / `points` / `trump` / `single`。

### 6.2 `js/bots.js`

- 机器人难度：`easy` / `medium` / `hard`；
- 定主门槛：简单 ≥45 且 30% 概率，中等/困难 ≥50 并选择最高分；部分难度下选择不覆盖队友；
- 扣底：简单在接近最高分策略中随机，中等/困难选评分最高；
- 出牌：简单随机合法出法，中等/困难取评分最高，困难启用记牌分析；
- 托管策略：`follow` / `grab` / `defend` / `team` / `control` / `random`，与出牌评估共用候选。

### 6.3 `js/naming.js`

- 房名：108 个吉庆字两两组合，禁止叠字，约 11556 种组合，服务端保证不与现存房间重复；
- 玩家/机器人昵称：7 组 × 4 字 = 28 个文雅字，任取两个不同字按固定顺序组成正序词，共 378 种；自动避开本房已用名字。

### 6.4 规则边界

- 不实现甩牌/丢牌（throwing）与全截/全墩复杂赛事校验；
- 跟拖拉机采用“同花色 + 同张数 + 有对跟对”的简化匹配；
- 底牌分按坐庄人实际扣下的 8 张计算；底牌暗置局整副 8 张不计入本局；
- 达到 A 且本局获胜即夺冠。

完整规则与计分分档见 [README.md](../README.md#游戏规则)。

---

## 7. 持久化、安全边界与已知限制

### 7.1 持久化与房间生命周期

| 项 | 实现 |
| --- | --- |
| 单局落盘 | `Table` 每局结束写入 `SS_DATA/<房间名>/round-NNN.json` |
| 回顾读取 | `/api/records` 读取房间记录列表；`/api/record?code=&round=` 读取指定局；当前实现为同步读盘、返回全量列表 |
| 活跃房间 | 仅保存在 Node 进程内存的 `rooms` Map；进程重启后活跃房间丢失，磁盘记录仍在 |
| 闲置回收 | 每 10 分钟扫描一次，无在线连接且最后活动超过 30 分钟的房间被移除，并关闭残留 WebSocket |
| 掉线宽限 | `SS_ABSENT_GRACE_MS`（默认 8000ms）：真人掉线/离开后保留座位，超时由机器人接管；同名回来恢复 |
| 房间名/令牌 | 房名短二字便于分享；令牌为随机串，存于会话存储；线上以 URL 查询参数进行 WS 鉴权 |

### 7.2 安全与性能实现要点

- **静态服务**：解析路径后校验必须位于项目根目录内，拒绝路径穿越；入口页 `Cache-Control: no-store`，其他静态文件 `no-cache` + 弱 ETag/304；大于 1KB 的可压缩类型支持 gzip + `Vary: Accept-Encoding`。
- **请求体限制**：JSON body 上限 64KB。
- **WebSocket**：手写 RFC 6455，校验握手/掩码/帧类型；单条连接由心跳判定死活；断线回调幂等。
- **广播优化**：`broadcastSoon` 合并变化、`lastSeq` 去重、`snapshotJSON` 缓存同一 seq/令牌的序列化结果（1 秒 TTL）。
- **服务端权威**：隐藏信息只存在于服务端 `Round` 中，除看客外，快照只下发本人手牌。
- **文件落盘**：每局约十余 KB；长期运行需关注磁盘容量与备份。

### 7.3 已知限制与后续方向

- 在线房间状态在进程内存，**不支持多进程水平扩展**；如需更大并发需引入房间分片（如按房名一致性哈希）与跨进程广播（如 Redis pub/sub）。
- 单进程事件循环是 CPU 上限；详情见 [§8.7 容量参考](#87-容量参考历史压测)。
- 弹窗未注册全局 Esc 关闭（仅全屏模式拦截 Esc 防止误退），带 `[data-close]` 的弹窗通过 ×/按钮关闭；口径见 [`REQUIREMENTS.md`](./REQUIREMENTS.md) NFR-04。
- `app.js` 仍是较大的表现层/编排层单文件，后续可按 `state` / `selectors` / `views` 拆分；单机与在线两套阶段机需通过行为测试保持一致。
- `/api/records`、`/api/record` 仅凭房间名即可读取，没有账号体系；房间名为短词，生产部署应限制敏感数据写入，并可在 Nginx 层限制访问频率/记录日志。
- WebSocket 令牌当前在查询参数中，Nginx 默认访问日志可能记录完整 URL；生产建议自定义日志格式不记录查询串，或后续改为首帧/子协议传递令牌。
- 没有账号登录/权限系统、没有内置 TLS；HTTPS/WSS 由前置 Nginx 或负载均衡提供。
- 未实现异步 `recordList`、记录分页、快照高频/低频拆分等延迟优化项。

---

## 8. 部署架构：阿里云 + Nginx HTTPS 反向代理

### 8.1 推荐拓扑与正交配置

部署由四个正交维度组成，共享同一份 Nginx 模板（`dep/nginx.conf.tmpl`）、渲染逻辑（`dep/lib/nginx-render.sh`）、验收库（`dep/lib/verify.sh`）与业务代码：

| 维度 | 取值 | 差异 |
| --- | --- | --- |
| `DEPLOY_ENV` | `production` / `test` | 生产禁止 IP、默认严格 TLS 校验；测试默认自签 + `curl -k`，允许 single IP，split 测试可用测试域名 + `--resolve`/hosts |
| `RUNTIME_MODE` | `system` / `user` | system：root 初始化 + 普通用户 `ecs-user` 低权发布 + 系统 Nginx/systemd；user：普通用户全程运行用户态 Nginx/Node，高端口（默认 8080/8443/18080，均 >=1024），`$HOME/tractor-poker-runtime`，禁止 root/sudo/apt/系统 systemd |
| `SITE_MODE` | `single` / `split` | single：主域名 `/` 欢迎页、`/play/poker` → `/poker/`、`/poker/` 与根 `/api/` 反代 Node；split：门户 apex/www 欢迎页、`/play/poker` → 游戏子域名、游戏子域名 `/` 为游戏 |
| `TLS_MODE` | `selfsigned` / `letsencrypt` / `manual` | 单域名独立证书；多域名默认合并 SAN 证书（分目录时分离）；`tls-cert.sh` 仅用于 system/Let's Encrypt，禁止 `--nginx` 自动改配置；production 自签需显式 `--allow-selfsigned`，user 禁止 `letsencrypt` |

**路由不变量**：主域名/门户域名 `/` 永远直接内部重写返回 `dep/welcome.html`（200），`/welcome` 302 `/welcome.html`；欢迎页 CTA 固定 `/play/poker`，由 Nginx 按拓扑决定目标。

```text
split 拓扑（生产默认）
  ├─ https://example.com / https://www.example.com（门户 apex/www）
  │    /、/welcome.html -> welcome.html (200); /welcome -> 302 /welcome.html;
  │    /play/poker -> 302 https://poker.example.com/; /img/favicon.png 200；其余 404
  └─ https://poker.example.com（游戏子域名）
       / 进入游戏；/api/*、/api/stream WS 反代 Node；敏感路径 404
            │ Nginx（统一模板；system 80/443 或 user 8080/8443；TLS/HTTP2/gzip）
            ▼ proxy_pass http://<NODE_HOST>:<NODE_PORT>（默认 127.0.0.1:8080 / user 18080）
       Node.js server.js（system: tractor.systemd；user: 用户态进程脚本 + @reboot cron 回退）
            └─ SS_DATA/<房间名>/round-NNN.json

single 拓扑
  https://<PUBLIC_HOST>/
    /、/welcome.html -> welcome.html; /welcome -> 302 /welcome.html;
    /play/poker、<无尾斜杠前缀> -> 302 <GAME_BASE_PATH>（默认 /poker/）;
    <GAME_BASE_PATH> -> 反代 Node /；根 /api/ -> 反代 Node；根与游戏前缀敏感路径 404
```

- **Node 绑定地址**：`server.js` 支持 `HOST` 环境变量（默认 `127.0.0.1`），对应 `deploy.conf` 的 `NODE_HOST`；生产仅经 Nginx 暴露，不开放 Node 端口。
- **system 权限边界**：root 只在首次初始化/配置、模板 hash（`NGINX_TEMPLATE_SHA256`）或证书目录变化/重编译时执行 `dep/ecs-root-setup.sh`；配置匹配时操作机自动跳过 root。日常发布由 `ecs-user` 执行 `dep/ecs-user-deploy.sh`，仅通过受限免密 sudo 控制 `tractor-poker` 服务，无需 root 密码。
- **user 权限边界**：`dep/ecs-only-user-deploy.sh` 是唯一用户态全流程脚本（首次初始化 + 后续部署）；不探测/调用 root/sudo/apt/系统 systemd；运行时全部位于 `$HOME/tractor-poker-runtime`，以 `runtime/bin/*.sh` 管理进程，并通过幂等用户 `crontab @reboot` 回退开机。
- **健康忠告在游戏前端**：`index.html` 首屏静态遮罩 + `css/health-notice.css` + `js/health-notice.js`；每次打开/刷新/BFCache 恢复先展示 2 秒（180ms 淡出）并阻止真实操作，不持久化抑制、不延迟 `init()`；不在 Nginx/Lua 实现。

### 8.2 阿里云资源与前置准备

1. **ECS 与系统**
   - 试运行/小规模：通用型 2 核 2GB/4GB（Ubuntu 22.04 64 位为脚本基线）；目标约 2000 并发需 4 核 8GB 起并先完成架构分片改造（单进程内存状态不支持直接横向扩展）。
   - 源码基线：Nginx `1.31.11`（静态 OpenSSL `4.1.1`、PCRE2 `10.50` JIT、zlib `1.4`）；Node `v24.22.0` 官方 tar（需 >=20）。
2. **域名与备案**
   - split：门户 apex（`example.com`）、`www.example.com`、游戏子域名（`poker.example.com`）解析到 ECS 公网 IP；
   - single：主域名（或测试 IP）解析到服务器；中国大陆地域对外 Web 服务需 ICP 备案，海外/香港地域按业务合规选择。
3. **安全组/防火墙**
   - system 默认仅放行 80/443（或自定义 HTTP/HTTPS 端口）与受限来源 SSH；user 放行所选高端口（默认 8080/8443）；**禁止公网访问 Node 端口**（`ss -lntp` 确认为本机监听或由防火墙阻断）。脚本不启用 ufw 以免误断 SSH。
4. **目录与用户**
   - system：`/opt/tractor-poker`、`/var/lib/tractor-poker/data`、配置 `/etc/tractor-poker/deploy.conf`、受限 sudoers `/etc/sudoers.d/tractor-poker-deploy`（仅允许 `ecs-user` 控制 `tractor-poker` 服务）；Node 以 `tractor` 非 root 用户运行；
   - user：`$HOME/tractor-poker-runtime/{app,data,logs,run,tmp,conf,ssl,bin,...}`，全部普通用户所有，权限 700/600。
5. **证书**
   - `dep/tls-cert.sh` 为唯一证书维护工具：single 目标 `single-<host>` 独立证书；split 默认 `split-<portal-apex>` 合并 SAN 证书（门户 apex、www、游戏子域名）；`PORTAL_CERT_DIR != GAME_CERT_DIR` 时 `portal-<apex>`/`game-<game>` 分离；certbot 证书名 `tp-<lineage>`，登记 `/etc/tractor-poker/tls/lineages/<name>.conf`。
   - 支持 Webroot HTTP-01、DNS 插件（通配符 DNS-01）与 manual hooks；部署证书原子替换目标目录并保留 `.prev`，`nginx -t`/reload 失败自动回滚；不输出私钥/不把凭据写入日志；deploy hook 安装在 `/etc/letsencrypt/renewal-hooks/deploy/tractor-poker`（支持 `TP_TLS_HOOK_DIR` 覆盖），未知 lineage 调用忽略并返回 0。
   - 测试默认自签；production 默认严格验证，system production 默认 `letsencrypt`，user production 默认 `manual`，user 禁止 `letsencrypt`，production 自签需显式 `--allow-selfsigned`。

### 8.3 Node.js 服务与进程模型

system 模式 systemd 单元含 `User=tractor`、`WorkingDirectory=/opt/tractor-poker`、`Environment=HOST=127.0.0.1`、`Environment=PORT=8080`、`Environment=SS_DATA=/var/lib/tractor-poker/data`、`Restart=always`、内存保护（`MemoryHigh=768M`/`MemoryMax=1024M`）与 `ProtectSystem=strict` + `ReadWritePaths` 数据目录；日志走 journald。修改单元需 `daemon-reload`，重启使用受限 sudo `systemctl restart tractor-poker`。

user 模式不使用 systemd：`ecs-only-user-deploy.sh` 生成 `runtime-env.sh` 与 `start-node.sh`/`stop-node.sh`/`start-nginx.sh`/`stop-nginx.sh`/`reload-nginx.sh`/`start-all.sh`/`stop-all.sh`/`restart-all.sh`/`status.sh`，启动 Node 时传入 `HOST=$NODE_HOST PORT=$NODE_PORT SS_DATA=$DATA_DIR`，Nginx 使用 `-p $NGINX_PREFIX -c $NGINX_CONF` 与 runtime 内日志/临时目录；支持 `crontab @reboot` 回退且幂等去重。默认端口 `8080/8443/18080`。

### 8.4 Nginx 统一模板与渲染

- [`dep/nginx.conf.tmpl`](../dep/nginx.conf.tmpl)：唯一模板，使用 `# @@IF:SINGLE@@` / `# @@IF:SPLIT@@` / `# @@ENDIF@@` 条件块与 `@@KEY@@` 占位符；`dep/lib/nginx-render.sh` 渲染后校验无残留占位符。旧 `dep/nginx.conf` 与 `dep/nginx.single.conf` 已删除，不兼容；旧 `--domain` 与旧 `deploy.conf` 推断已移除。
- system 由 `ecs-root-setup.sh` 写入 `/etc/nginx/nginx.conf`（备份原文件 `.bak`，`nginx -t` 失败恢复）；user 由 `ecs-only-user-deploy.sh` 写入 `$HOME/tractor-poker-runtime/conf/nginx.conf`，并保存已应用配置 hash stamp（`run/nginx.conf.applied.sha256`）；语法检查失败不更新 stamp，修复后下次部署自动 reload。
- 模板按本机 Nginx 版本（>=1.25.1 使用 `http2 on;`，否则 `listen ... ssl http2`）选择 HTTP/2 语法，并替换 worker 用户（system）或省略（user）。

双域名 split 的关键渲染结构（完整以模板为准，示例 `example.com` / `poker.example.com`）：

```nginx
map $http_upgrade $connection_upgrade { default upgrade; '' close; }

# HTTP：ACME 校验保留，其余 301 到 https://<host><https端口后缀>$request_uri
server {
    listen 80;
    server_name example.com www.example.com poker.example.com;
    location /.well-known/acme-challenge/ { root /var/www/html; }
    location / { return 301 https://$host$request_uri; }
}

# 门户：主域名/门户 / 内部重写返回 welcome.html；其余默认 404
server {
    listen 443 ssl;
    http2 on;
    server_name example.com www.example.com;
    ssl_certificate     /etc/nginx/ssl/example.com/fullchain.pem;
    ssl_certificate_key /etc/nginx/ssl/example.com/privkey.pem;

    location = / { rewrite ^ /welcome.html last; }
    location = /welcome.html { alias /opt/tractor-poker/dep/welcome.html; }
    location = /welcome { return 302 /welcome.html; }
    location = /play/poker { return 302 https://poker.example.com/; }
    location = /img/favicon.png { alias /opt/tractor-poker/img/favicon.png; }
    location / { return 404; }
}

# 游戏子域名：/ 与 API/WS 反代 Node；敏感路径 404
server {
    listen 443 ssl;
    http2 on;
    server_name poker.example.com;
    ssl_certificate     /etc/nginx/ssl/example.com/fullchain.pem;
    ssl_certificate_key /etc/nginx/ssl/example.com/privkey.pem;

    location = /welcome.html { return 404; }
    location = /welcome { return 404; }
    location ~ ^/server\.js(/|$) { return 404; }
    location ~ ^/(data|dep|test|doc|\.git|\.gitnexus|\.claude)(/|$) { return 404; }
    location ~ ^/(README|ARCHITECTURE|AGENTS|CLAUDE)\.md$ { return 404; }

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_set_header Accept-Encoding "";
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_connect_timeout 5s;
        proxy_buffering off;
    }
}
```

single 渲染关键差异（同模板条件块）：

```nginx
# 主域名 server：/ 与 /welcome.html 欢迎页，/welcome 302，入口跳转与游戏/API 反代
location = / { rewrite ^ /welcome.html last; }
location = /welcome.html { alias /opt/tractor-poker/dep/welcome.html; }
location = /welcome { return 302 /welcome.html; }
location = /play/poker { return 302 /poker/; }
location = /poker { return 302 /poker/; }
# /poker/ -> proxy_pass http://127.0.0.1:8080/（挂载 Node /）
# /api/ -> proxy_pass http://127.0.0.1:8080;（兼容 js/net.js 固定绝对 API/WS 路径）
# 根与 <GAME_BASE_PATH> 前缀均屏蔽 server.js、data/dep/test/doc 等敏感路径及隐藏目录/说明文档；
# 根路径其余未知路径 404，不回退到 Node 静态根，避免暴露 server.js 等源码文件。
```

配置要点：

- **门户/主域名最小暴露面**：`/` 与 `/welcome.html` 欢迎页 200、`/welcome` 302、favicon 200（仅 split 门户显式）；split 门户其他路径默认 404；single 根仅开放欢迎/跳转、根 `/api/` 与游戏前缀，其余 404。
- **游戏与 single 敏感路径**：屏蔽 `server.js`、`data/dep/test/doc/.git/.gitnexus/.claude`、说明文档与隐藏目录；游戏屏蔽欢迎页；页面、健康忠告资源、`/api/*` 与 `/api/stream` 正常反代。
- **日志去查询串**：`main_no_query` 仅记录 `$uri`，不记录 `$args`，防止 `/api/stream?code=&token=` 令牌进入访问日志。
- **WebSocket**：`proxy_http_version 1.1`、`Upgrade`/`Connection` 透传、`proxy_read_timeout 3600s` 大于默认心跳 25s；`proxy_buffering off` 保证快照/WS 及时。
- **gzip/缓存/安全头**：Nginx 统一压缩并清空上游 `Accept-Encoding`；`server_tokens off`；`X-Content-Type-Options`/`X-Frame-Options`/`Referrer-Policy`；HSTS 默认注释，全站 HTTPS 稳定后再启用；`client_max_body_size 128k`。
- **证书**：single 用独立证书目录；split 默认共享 SAN 证书，`PORTAL_CERT_DIR != GAME_CERT_DIR` 时门户/游戏分别使用各自证书；私钥 600/目录 700。
- **健康忠告不进入 Nginx/Lua**：遮罩与计时属于游戏前端公共组件，Nginx 不做 HTML 注入或延迟响应。
- **TLS/WSS**：客户端 `net.js` 在 `https:` 页面下自动生成 `wss://.../api/stream?...`，无需修改前端或 Node 代码。

### 8.5 上线、证书与验收

推荐在操作机执行 `dep/local-user-deploy.sh` 完成校验/上传/分派/验收（参数与矩阵见 `OPERATIONS.md` 第 14 章）；目标机脚本分别为 system 的 `ecs-root-setup.sh` + `ecs-user-deploy.sh` 与 user 的 `ecs-only-user-deploy.sh`。

```bash
# 操作机：测试单域名 IP + user 自签（默认 8080/8443/18080）
bash dep/local-user-deploy.sh --host 203.0.113.10 \
  --env test --priv-mode user --site-mode single --public-host 203.0.113.10

# 操作机：生产 split + system + Let's Encrypt
bash dep/local-user-deploy.sh --host <PROD_HOST> \
  --env production --priv-mode system --site-mode split \
  --portal-domain example.com --game-domain poker.example.com --email ops@example.com

# system 证书维护（root）
sudo bash dep/tls-cert.sh issue --conf /etc/tractor-poker/deploy.conf --email ops@example.com
sudo bash dep/tls-cert.sh status --conf /etc/tractor-poker/deploy.conf
sudo bash dep/tls-cert.sh renew --conf /etc/tractor-poker/deploy.conf --dry-run
```

- **system 验收**：`ecs-user-deploy.sh --check-only` / `--check-public` 或操作机 `verify_target`；system 本机直接检查 `nginx -t`、服务状态与 `curl 127.0.0.1:<node_port>/api/rooms`。
- **user 验收**：`runtime/bin/status.sh`；`ecs-only-user-deploy.sh --check-only` / `--check-public`；操作机默认调用统一 `lib/verify.sh` 并支持高端口。
- **验收覆盖**：HTTP→HTTPS 跳转精确校验 `Location=https://<host><HTTPS端口后缀>/`；主域名/门户 `/` 与 `/welcome.html` 200 且含欢迎页标记与 `/play/poker`；`/welcome` 302 `/welcome.html`；single 的 `/play/poker`/`/poker` 302 到 `GAME_BASE_PATH`、游戏路径 200、根 `/api/rooms` 200；split 的门户 apex/www、游戏 `/` 健康忠告标记、`/api/rooms` 与敏感路径 404、`/img/favicon.png`；HTTP/2 探测（curl 支持时）；操作机 `--verify-tls` 强制严格校验、`--insecure` 仅用于测试/自签、`--skip-verify` 跳过操作机侧全部服务版本与 HTTP/API 验收。
- **SELinux/AppArmor**：Ubuntu 默认 AppArmor 对用户态高端口 Nginx 通常无额外限制；如启用 SELinux/自定义防火墙，需放行所选端口与用户态可写目录；user 模式不修改系统策略。

### 8.6 安全组、运维与备份建议

| 项目 | 建议 |
| --- | --- |
| 安全组/防火墙 | system 默认仅开放 80/443 与受限 SSH；user 按所选 HTTPS 端口（默认 8080/8443）开放并限制来源；**禁止公网访问 Node 端口**（system 8080 / user 18080） |
| 进程身份 | system systemd 使用 `tractor` 非 root 用户，数据目录仅该用户 750；`ecs-user` 仅受限 sudo 服务控制；user 模式全部普通用户进程，不使用 root/sudo |
| 配置与模板 | `deploy.conf` 为唯一配置来源（system 额外写入 `DEPLOY_USER`、`NGINX_TEMPLATE_SHA256`）；模板/配置变化触发重配；旧 schema 自动判不匹配并重跑 root |
| 数据备份 | system 备份 `/var/lib/tractor-poker/data`；user 备份 `$HOME/tractor-poker-runtime/data`；可打包上传 OSS；代码备份保留最近 5 份并支持 `--rollback` |
| 日志与脱敏 | system Node 走 journald、Nginx logrotate；user 日志在 runtime/logs 需自行轮转；访问日志不记录 `$args`/查询串，避免 token 入日志；`tls-cert.sh status` 不输出私钥 |
| 证书续期 | Let's Encrypt 由 `tls-cert.sh` 登记与 deploy hook 自动部署/reload/失败回滚 `.prev`；manual 证书替换后校验并重载；定期用 `status`/openssl 核对 SAN 与到期时间 |
| 发布包与仓库 | 不得提交真实内网 IP、密码、私钥、DNS 凭据或玩家记录；`tractor-poker.tar.gz` 发布前从仓库重建并包含新 `dep/` |

### 8.7 容量参考（历史压测）

以下为历史压测/运维观察（SSE 时代为主，WebSocket 改造后量级相同），供容量规划参考；实际容量受牌局活跃度、看客数量、机器人/托管速度、快照大小与网络影响，正式上线前应按实际规格实测确认。

| 场景 | 观察/估算 | 建议 |
| --- | --- | --- |
| gzip 开启 | 下行带宽约降为原来的 1/6 | 保持 Nginx gzip 开启并清空上游 `Accept-Encoding` 避免双重压缩 |
| 720 条长连接 | 单核事件循环约 30%，RSS 约 109MB | 小规模/试运行可用 2 vCPU / 4GB ECS 或轻量应用服务器 |
| 2 核 2GB（Ubuntu 22.04） | Node 单进程 + Nginx + 系统共享约 2GB 内存，建议 **约 200–400 条长连接** 作为保守起点并实测确认；超过 500–600 条应重点观察内存、Swap、事件循环延迟与 OOM | 启用 2G swap、`MemoryHigh=768M`/`MemoryMax=1024M`、关闭不必要服务、限制看客/房间规模；达到瓶颈后升级到 4 vCPU / 8GB |
| 约 2000 并发（外推） | 接近单核 80–90%，RSS 约 250–350MB | 建议 4 vCPU / 8GB、按流量计费、100GB 级 ESSD；上线前实测确认 |
| 更高并发/高可用 | 单进程内存房间限制 | 需架构改造分片/共享广播后再多实例 + SLB |

> 容量数据不是自动化测试门禁；超出容量参考模型的压力/长时间浸泡测试需在上线前按实际规格补充。

## 9. 测试与质量保障

### 9.1 测试套件

```bash
cd tractor-poker

node test/rules.js
node test/smoke.js
node test/auto.js
node test/health-notice.js   # 健康忠告 2 秒/输入拦截/BFCache，无依赖
node test/server.js
node test/dom.js      # 需要 jsdom；否则自动 SKIP
node test/online.js   # 需要 jsdom；真实 server.js + jsdom 页面，耗时较长
node test/docs-links.js  # 文档相对链接检查，无额外依赖
```

CI（`.github/workflows/ci.yml`）在 Node 20/24 上运行 5 套无依赖测试，并在临时安装 `jsdom` 后运行 `dom`/`online`；判定以成功标记 + 日志无 `SKIP`/`FAIL` 为准，不能只看退出码。

覆盖重点：

| 套件 | 关键断言 |
| --- | --- |
| `rules` | 主牌大小、常主 2、牌型/拖拉机、抠底、升级、定主资格/评分、扣牌评估、出牌评估、理牌、发牌牌风、底牌暗置、坐庄轮转 |
| `smoke` | 机器人整局自对弈、分数守恒、分牌明细、抠底按末轮张数、首出=坐庄人、升级、多种发牌牌风整局 |
| `auto` | 6 种托管策略合法性、出牌评估候选多样性、整局运行 |
| `health-notice` | 假 DOM/假时钟：2 秒展示 + 180ms 淡出、真实输入拦截与程序化事件放行、BFCache 重放、可见性暂停/恢复、无持久化抑制 |
| `server` | 房名/取名、开桌加入、房间列表、落座/机器人、动作校验、WebSocket 推送与心跳、静态/路径穿越、回顾落盘、大厅字段、定主两阶段拒绝/改定主 |
| `dom` | 真实 DOM 渲染与交互、弹窗、评估按钮、布局断点/状态条/PEV 缩减、移动端、回顾/记牌/统计、规则文案、健康忠告静态契约 |
| `online` | 真实服务端 + 两个/多个 jsdom 页面：大厅、看客、转桌、断线接管、房间列表、在线设置同步、定主两阶段、回顾持久化 |
| `docs-links` | 文档相对链接目标存在性（零依赖） |

### 9.2 开发注意事项

- 修改规则/状态机时同时检查 `app.js`（单机）与 `table.js`（在线）两条路径，避免行为漂移。
- 修改 UI 布局时关注 jsdom 与真实浏览器差异：jsdom 中尺寸多为 0，布局测试通过显式调用布局函数/类名契约与真实浏览器测量补充。
- 文档与界面默认使用中文，代码注释也以中文为主；交互控件需保留 `aria`/键盘可用性相关的既有行为。
- 提交前运行全部可用测试，并确保 `git status` 干净；生产变更建议先在 Nginx 后验证 WSS 握手与心跳。

---

## 10. 关键架构演进摘要

| 阶段 | 主要内容 |
| --- | --- |
| 早期 v0–v7 | 规则引擎、双副牌双升玩法、机器人三档难度、托管 6 策略、定主评估/扣牌评估/出牌评估、理牌分组与发牌牌风 |
| 在线雏形 v8–v10 | 吉庆房间名、落座大厅、东南西北、看客、服务端权威与脱敏快照、本房人员名单 |
| 传输与移动化 | SSE → 零依赖 WebSocket（`js/ws.js`）；同页响应式移动端布局；快照本地缓存；手机/触屏交互与全屏 |
| 在线体验完善 | 断线重连/接管/同名回座、房间列表、大厅兜底、回顾服务端落盘、吉庆房名与文雅词取名、协议/业务双心跳 |
| 定主与评估深化 | 定主评分、优势分析、形式一/形式二锁定、机器人评分门槛、扣牌四策略、出牌六策略与记牌分析 |
| 界面与移动端打磨 | 三栏重排、状态条缩减药丸、出牌评估三级缩减、桌面/手牌高度协同、叠放区域设置、字号三档、王牌字形对齐、图标与元信息 |
| 最新定主机制 | 定主两阶段：定主思考期真人优先提前行动，定主中机器人优先且可改定主，在线房间设置同步 |
| 统一部署与健康忠告 | 正交 `DEPLOY_ENV/RUNTIME_MODE/SITE_MODE/TLS_MODE`、统一模板 `nginx.conf.tmpl`、system 分权与 user 全用户态流程、`tls-cert.sh` 证书维护；主域名 `/` 始终展示欢迎页，single `/play/poker` 跳转 `/poker/`，split 跳转游戏子域名；游戏首屏独立健康忠告公共组件（2 秒遮挡、真实输入拦截、BFCache 重放、无持久化、不延迟 `init()`） |

---

*本文档描述当前 `tractor-poker` 实现；如代码与文档不一致，以代码和测试为准。*
