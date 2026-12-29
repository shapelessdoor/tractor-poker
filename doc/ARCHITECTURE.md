# 双升扑克（tractor-poker）应用架构与部署指南

> 更新时间：2026-12-26
>
> 代码基线：`tractor-poker` 仓库 `main`（当前功能实现）
>
> 技术形态：零构建静态前端 + 零 npm 运行时依赖的 Node.js 服务端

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
- 单进程事件循环是 CPU 上限；详情见部署容量估算。
- `app.js` 仍是较大的表现层/编排层单文件，后续可按 `state` / `selectors` / `views` 拆分；单机与在线两套阶段机需通过行为测试保持一致。
- `/api/records`、`/api/record` 仅凭房间名即可读取，没有账号体系；房间名为短词，生产部署应限制敏感数据写入，并可在 Nginx 层限制访问频率/记录日志。
- WebSocket 令牌当前在查询参数中，Nginx 默认访问日志可能记录完整 URL；生产建议自定义日志格式不记录查询串，或后续改为首帧/子协议传递令牌。
- 没有账号登录/权限系统、没有内置 TLS；HTTPS/WSS 由前置 Nginx 或负载均衡提供。
- 未实现异步 `recordList`、记录分页、快照高频/低频拆分等延迟优化项。

---

## 8. 部署架构：阿里云 + Nginx HTTPS 反向代理

### 8.1 推荐生产拓扑

```text
互联网用户（浏览器 / 手机）
  │
  ├─ https://example.com / https://www.example.com（门户主域名 443）
  │      └─ 直接返回 dep/welcome.html；/play/poker → 302 游戏子域名；其余默认 404
  │
  └─ https://poker.example.com（游戏子域名 443）
         │  https://poker.example.com/ 直接进入游戏
         │  wss://poker.example.com/api/stream（WebSocket over TLS）
         ▼
┌──────────────────────── 阿里云 ECS ────────────────────────┐
│ 安全组：仅入方向放行 80、443（及受限 SSH）；不要放行 8080    │
│                                                           │
│  Nginx（监听 80 → 301 HTTPS；443 TLS + HTTP/2 + gzip）      │
│     ├─ 门户 server：欢迎页、/welcome、/play/poker、favicon  │
│     └─ 游戏 server：/ 与 /api/* 反向代理，屏蔽敏感路径      │
│            │ proxy_pass http://127.0.0.1:8080             │
│            │ 透传 Host / X-Forwarded-* / Upgrade / Connection│
│            ▼                                              │
│  Node.js server.js（PORT=8080，后端仅本机访问）              │
│     ├─ 游戏前端（首屏静态健康忠告遮罩 + 2 秒公共组件）       │
│     ├─ 静态页面 + REST API                                 │
│     ├─ WebSocket /api/stream                              │
│     └─ SS_DATA=/var/lib/tractor-poker/data                │
│                                                           │
│  可选：云监控 + 日志轮转 + 快照备份磁盘数据                  │
└───────────────────────────────────────────────────────────┘
```

- **Nginx 在前**：按 Host 区分门户与游戏两个 HTTPS server，共享同一张证书（默认目录 `/etc/nginx/ssl/<门户 apex>/`）；负责 TLS 终止、HTTP→HTTPS 跳转、HTTP/2、可选压缩、敏感路径屏蔽与统一入口；对外只暴露 443（80 仅用于跳转/证书校验）。
- **门户与游戏分离**：门户 `example.com` / `www.example.com` 的 `/` 直接展示 `dep/welcome.html`，`/play/poker` 302 到 `https://poker.example.com/`；游戏 `poker.example.com` 的 `/` 直接进入游戏。旧单域名模式（`--domain`）使用 `dep/nginx.single.conf`，`/` 仍为游戏、`/welcome.html` 为欢迎页。
- **健康忠告在游戏前端**：`index.html` 首屏静态遮罩 + `css/health-notice.css` + `js/health-notice.js`。每次打开、刷新或 BFCache 恢复均先展示 2 秒（再 180ms 淡出）并阻止真实操作，不使用持久化抑制、不延迟 `init()`；不在 Nginx/Lua 实现。
- **Node 在后**：`server.js` 专注业务与 WebSocket，不直接暴露到公网；客户端 `net.js` 会依据页面协议自动把 `ws://` 改为 `wss://`，无需改代码。
- 如果以后使用阿里云 SLB/WAF 终止 TLS，需要确保转发到 Nginx 时保留 `Upgrade`/`Connection` 与超时配置；单机小规模部署直接使用 ECS 上的 Nginx 即可。

### 8.2 阿里云资源与前置准备

1. **ECS 与系统**
   - 试运行/小规模：通用型 2 核 4G（轻量应用服务器或 ECS 均可）；
   - 目标 2000 并发（按旧版压测外推）：建议 4 核 8G 起步，按流量计费并预留磁盘；若要多实例，需要先做房间分片改造（当前单进程内存状态不支持直接横向扩展）。
   - 系统可选 Alibaba Cloud Linux 3 或 Ubuntu 22.04/24.04（ECS 脚本基线为 Ubuntu 22.04 64 位）；安装 Node.js 20 LTS+ 与 Nginx。仓库 ECS 脚本的实际测试基线为 Node `v24.22.0` 官方 tar 包，以及源码编译的 Nginx `1.31.11`（静态 OpenSSL `4.1.1`、PCRE2 `10.50` JIT、zlib `1.4`）。
2. **域名与备案**
   - 为门户 apex（`example.com`）、`www.example.com` 与游戏子域名（`poker.example.com`）配置指向 ECS 公网 IP 的 A/AAAA 记录；
   - 中国大陆地域的 ECS 绑定域名对外提供 Web 服务，需要完成 **ICP 备案**；海外/中国香港地域无需备案（按业务合规要求选择）。
3. **安全组/防火墙**
   - 入方向至少放行 TCP 80（跳转/Let's Encrypt 校验）与 TCP 443；SSH 22 建议仅允许固定管理 IP；
   - **不要放行 TCP 8080**。当前 `server.js` 的 `listen(PORT)` 监听全部网卡，必须用安全组/本机防火墙阻止公网访问 8080；后续可在代码中改为 `server.listen(PORT, '127.0.0.1')` 进一步加固。
4. **目录与用户**
   - 代码目录：`/opt/tractor-poker`
   - 数据目录：`/var/lib/tractor-poker/data`（放在 Web 根目录之外，避免被静态服务直接读取）
   - 使用独立非 root 用户（如 `tractor`）运行 Node。
5. **SSL 证书**
   - 双域名共享 `/etc/nginx/ssl/<门户 apex>/fullchain.pem` 与 `privkey.pem`；证书需覆盖门户 apex、`www.<apex>`、游戏子域名（或使用 `example.com` + `*.example.com` 通配符）。
   - 初始化脚本在无正式证书时生成 30 天自签占位证书，SAN 覆盖门户 apex、www、游戏子域名、`localhost`、`127.0.0.1`；上线前在阿里云“数字证书管理服务”申请覆盖这些域名的免费 DV/SAN 证书（下载 **Nginx** 格式 `.pem`/`.key`），或使用 Let's Encrypt certbot DNS-01 通配符证书并配置自动续期。

### 8.3 Node.js 服务：systemd 示例

```ini
# /etc/systemd/system/tractor-poker.service
[Unit]
Description=tractor-poker Node.js game server
After=network.target

[Service]
Type=simple
User=tractor
Group=tractor
WorkingDirectory=/opt/tractor-poker
ExecStart=/usr/bin/node server.js
Environment=NODE_ENV=production
Environment=PORT=8080
Environment=SS_DATA=/var/lib/tractor-poker/data
Environment=SS_HEARTBEAT_MS=25000
Environment=SS_ABSENT_GRACE_MS=8000
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

```bash
# 首次部署示例（按实际路径与用户名调整；Ubuntu 22.04 2C2G 推荐在操作机执行
# dep/local-user-deploy.sh，由它驱动目标机的 dep/ecs-root-setup.sh 与 dep/ecs-user-deploy.sh；
# 支持交互输入或 --ssh-key/-i/SSH_KEY 指定 aliyunecs.pem 私钥（ssh -i）免 SSH 密码；
# 操作机→目标机按时序上线、源码版本与权限模型详见 doc/OPERATIONS.md 第 14 章）
sudo groupadd --system tractor || true
sudo useradd --system --home-dir /opt/tractor-poker --no-create-home --shell /usr/sbin/nologin --gid tractor tractor || true
sudo useradd --create-home --shell /bin/bash ecs-user || true
sudo install -d -m 0755 -o ecs-user -g tractor /opt/tractor-poker
sudo install -d -m 0750 -o tractor -g tractor /var/lib/tractor-poker/data
sudo rsync -a --delete --exclude='.git' --exclude='.gitnexus' --exclude='.claude' \
  --exclude='data' --exclude='test' --exclude='doc' ./ /opt/tractor-poker/
sudo chown -R ecs-user:tractor /opt/tractor-poker
sudo chmod -R u=rwX,go=rX /opt/tractor-poker
sudo chown -R tractor:tractor /var/lib/tractor-poker/data
sudo -u tractor test -r /opt/tractor-poker/server.js
sudo systemctl daemon-reload
sudo systemctl enable --now tractor-poker
sudo systemctl status tractor-poker
```

- `SS_DATA` 指定到 `/var/lib/tractor-poker/data` 后，默认不会写入 Web 目录 `data/`。
- 修改环境变量后使用 `sudo systemctl restart tractor-poker`；日志通过 `journalctl -u tractor-poker -f` 查看。
- 可用 `curl -i http://127.0.0.1:8080/api/rooms` 验证 Node 正常监听本机。

### 8.4 Nginx 配置：双域名门户 + 游戏反向代理

仓库提供两份模板：

- [`dep/nginx.conf`](../dep/nginx.conf)：**双域名默认模板**（门户 apex/www 欢迎页 + 游戏子域名反向代理，共享证书）。`dep/ecs-root-setup.sh` 会按 `--portal-domain`、`--game-domain` 替换占位域名、部署目录、证书目录并生成 `/etc/nginx/nginx.conf`。
- [`dep/nginx.single.conf`](../dep/nginx.single.conf)：**旧单域名兼容模板**（`/` 为游戏、`/welcome.html` 为欢迎页、`/play/poker` 302 到 `/`），供 `--domain <域名或IP>` 或旧 `deploy.conf` 使用。

双域名模板的关键结构如下（完整配置以模板为准，示例域名为 `example.com` / `poker.example.com`）：

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

# HTTP 80：三个主机名统一跳转 HTTPS；保留 ACME HTTP-01 校验目录
server {
    listen 80;
    listen [::]:80;
    server_name example.com www.example.com poker.example.com;
    location /.well-known/acme-challenge/ { root /var/www/html; }
    location / { return 301 https://$host$request_uri; }
}

# 门户：直接返回欢迎页，仅开放欢迎入口与图标，其余默认 404
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;  # 旧版本可写 listen 443 ssl http2; 初始化脚本会按源码版 Nginx 改写
    server_name example.com www.example.com;

    ssl_certificate     /etc/nginx/ssl/example.com/fullchain.pem;
    ssl_certificate_key /etc/nginx/ssl/example.com/privkey.pem;

    # 根路径内部重写到精确文件 location，避免 location = / 直接 alias 文件被 index 模块追加 index.html 导致 500
    location = / { rewrite ^ /welcome.html last; }
    location = /welcome.html { alias /opt/tractor-poker/dep/welcome.html; }
    location = /welcome { return 302 /welcome.html; }
    location = /play/poker { return 302 https://poker.example.com/; }
    location = /img/favicon.png { alias /opt/tractor-poker/img/favicon.png; }
    location / { return 404; }
}

# 游戏子域名：/、/api/* 与 /api/stream 反向代理 Node；敏感路径 404
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name poker.example.com;

    ssl_certificate     /etc/nginx/ssl/example.com/fullchain.pem;
    ssl_certificate_key /etc/nginx/ssl/example.com/privkey.pem;

    location = /welcome.html { return 404; }
    location = /welcome { return 404; }
    location ~ ^/(data|dep|test|\.git|\.gitnexus|\.claude)(/|$) { return 404; }
    location ~ ^/(README|ARCHITECTURE|AGENTS|CLAUDE)\.md$ { return 404; }
    location = /server.js { return 404; }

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

配置说明：

- **门户最小暴露面**：门户 server 只提供 `/`、`/welcome.html`、`/welcome`、`/play/poker`、`/img/favicon.png`，其余路径（含 `/server.js`、`/dep/*`）默认 404；欢迎页双升扑克 CTA 使用域名无关路径 `/play/poker`，由 Nginx 302 到游戏子域名，后续新增 `.slide` 卡片无需改 Nginx。
- **游戏路由**：游戏 server 额外屏蔽 `/welcome.html`、`/welcome`、`/server.js`、数据/测试/依赖/文档与隐藏目录；正常页面、`js/health-notice.js`、`css/health-notice.css`、`/api/*` 与 WebSocket `/api/stream` 均走反向代理。
- **共享证书目录**：双域名共用 `/etc/nginx/ssl/<门户 apex>/`；门户域名为 `www.<apex>` 时自动剥离 `www.` 得到 apex，并在 `server_name` 与自签 SAN 中同时覆盖 apex、`www.<apex>`、游戏子域名、`localhost`、`127.0.0.1`。
- **健康忠告不进入 Nginx/Lua**：遮罩与计时属于游戏前端公共组件，Nginx 不做 HTML 注入或延迟响应；避免破坏首屏静态遮罩与 BFCache 重放逻辑。
- **WebSocket 必需项**：`proxy_http_version 1.1`、`Upgrade`/`Connection` 透传、`proxy_read_timeout` > `SS_HEARTBEAT_MS`。缺任一可能导致握手失败或长局被断。
- **gzip 与缓存**：Nginx 统一压缩并清空上游 `Accept-Encoding`；Node 的动态 API 响应默认 `no-store`，静态资源由 Node 给出 `no-cache` + ETag/304。模板未启用 `proxy_cache`。
- **TLS / WSS**：客户端 `net.js` 在 `https:` 页面下自动生成 `wss://.../api/stream?...`，无需修改前端或 Node 代码。

### 8.5 上线与证书步骤

```bash
# 1. 安装并检查 Nginx 配置
sudo nginx -t
sudo systemctl reload nginx

# 2. 确认 Node 只在本机可访问，且 systemd 服务正常
sudo systemctl status tractor-poker
curl -i http://127.0.0.1:8080/api/rooms

# 3. 确认门户 apex/www 欢迎页、入口跳转与游戏子域名（自签占位证书阶段可临时加 -k）
curl -I http://example.com
curl -I https://example.com/
curl -s https://example.com/ | grep -F '主题 · topic'
curl -I https://example.com/play/poker          # 期望 302 → https://poker.example.com/
curl -I https://www.example.com/
curl -s https://poker.example.com/ | grep -F 'healthGameNotice'
curl -s https://poker.example.com/api/rooms
curl -o /dev/null -w '%{http_code}\n' https://poker.example.com/server.js   # 期望 404
```

- **证书替换**：阿里云证书下载 Nginx 格式后覆盖 `/etc/nginx/ssl/<门户 apex>/fullchain.pem` 与 `privkey.pem`（权限 `0644`/`0600`），`sudo nginx -t && sudo systemctl reload nginx`；证书到期前续期并 reload。
- **Let's Encrypt**：域名为多个主机名时优先用 DNS-01 申请覆盖 `example.com` + `*.example.com` 的通配符证书（自动续期），或为门户 apex、www、游戏子域名分别签发 SAN 证书后部署到共享目录；HTTP-01 需保留 80 端口的 `.well-known/acme-challenge/`。
- **浏览器验证**：打开 `https://example.com/` 查看欢迎页，点击“双升扑克”确认跳到 `https://poker.example.com/`；游戏首次打开、刷新及从 BFCache 返回时应先显示全屏“健康游戏忠告”约 2 秒并阻止点击，随后进入游戏。DevTools → Network → WS 查看 `/api/stream` 为 `wss://` 且状态 101；点击顶栏“联网”开桌即可。也可用 `bash dep/ecs-user-deploy.sh --check-public` 做自动验收。

### 8.6 安全组、运维与备份建议

| 项目 | 建议 |
| --- | --- |
| 安全组 | 入方向仅开放 80/443（及限制源 IP 的 SSH）；**禁止公网访问 8080**；出方向按需限制 |
| 进程身份 | systemd 使用 `tractor` 非 root 用户；`SS_DATA` 只给该用户读写权限 |
| 数据备份 | 定时备份 `/var/lib/tractor-poker/data`（可打包上传 OSS）；每局约 10KB 级，按业务量规划磁盘 |
| 日志 | Node 日志走 `journalctl -u tractor-poker`，Nginx 访问/错误日志做 logrotate；注意 WS URL 中带 token，建议自定义 Nginx log_format **不记录 `$args`/查询串**，避免令牌进入日志 |
| 监控 | 云监控关注 CPU、内存、带宽、磁盘；应用层可定期探测 `/api/rooms`；关注 WebSocket 连接数、事件循环延迟与房间数 |
| 重启影响 | 活跃房间在内存中，重启会丢失房间内当前牌局；已落盘回顾仍在磁盘；发布重启前尽量选择低峰或通知房间内玩家 |
| 安全边界 | 当前无账号系统；`/api/records` 凭房间名即可访问，房名为二字短词；不要在文件中存放敏感信息，必要时在 Nginx 对 API 增加限流/访问控制 |
| 防火墙 | 同时检查阿里云安全组与系统 firewalld/ufw，避免系统防火墙放行 8080；Node 默认监听全部网卡，建议后续代码层绑定 `127.0.0.1` |

### 8.7 容量与成本参考

以下数据来自项目历史压测（SSE 时代为主，WebSocket 改造后量级相同；上线前应以实际环境压测为准）：

- 单房间 4 真人 + 多看客、托管满速时，单个页面持续收到状态快照；开启 gzip 后下行带宽约降为原来的 1/6。
- 720 条长连接时事件循环占用约为单核 30%，RSS 约 109MB；外推 2000 并发接近单核 80–90%，RSS 约 250–350MB。
- 因此：
  - **小规模 / 试运行**：2 vCPU / 4GB ECS 或轻量应用服务器即可，建议先用固定小带宽或按流量计费并开启压缩。
  - **约 2000 并发的单进程目标**：建议 **4 vCPU / 8GB**，按使用流量计费（配合 gzip），100GB 级 ESSD；带宽按实时流量估算，**不开 gzip 会让流量成本与带宽需求大幅增加**。
  - **更高并发 / 高可用**：需要先把单进程内存房间状态改造成按房名分片的 services + 共享广播，再配合 SLB 多实例；当前代码直接多开进程不会共享房间。
- 阿里云具体机型、活动价与流量单价会变化，下单前以官网实时计费页为准；重点预算项是公网流量与公网带宽。

---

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
```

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
| 双域名与健康忠告 | 门户 apex/www 直接展示欢迎页、`/play/poker` 跳转游戏子域名、共享 SAN/通配符证书与旧单域名兼容；游戏首屏独立健康忠告公共组件（2 秒遮挡、真实输入拦截、BFCache 重放、无持久化、不延迟 `init()`） |

---

*本文档描述当前 `tractor-poker` 实现；如代码与文档不一致，以代码和测试为准。*
