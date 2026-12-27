# 双升扑克（tractor-poker）概要设计

| 项目 | 内容 |
| --- | --- |
| 文档编号 | SS-HLD-001 |
| 版本 | v1.0 |
| 编制日期 | 2026-12-27 |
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
9. [部署架构概览](#9-部署架构概览)
10. [质量属性设计与权衡](#10-质量属性设计与权衡)
11. [需求到设计的追踪](#11-需求到设计的追踪)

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

部署与交付资产：dep/nginx.conf（HTTPS/WSS 模板）、dep/welcome.html（品牌欢迎页）
质量资产：test/*.js（6 套自动化测试）、doc/*.md（阶段文档）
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
| `index.html` | 浏览器 | 页面骨架、弹窗与静态资源入口，按序加载 UMD 模块和 `app.js` | 静态资源 |
| `css/style.css` | 浏览器 | 三栏/移动端/牌面/弹窗/叠放/字号样式与响应式媒体查询 | 无 |
| `dep/welcome.html` | 浏览器（静态） | 主题/topic 品牌欢迎页与链接滑动框、备案占位 | 无 |
| `dep/nginx.conf` | Nginx | HTTPS/WSS、HTTP→HTTPS、静态欢迎页、屏蔽敏感路径、gzip、日志去查询串 | — |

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
- 弹窗体系：规则、统计、实时得分、设置、定主、扣牌、结算、游戏结束、记牌、前几轮、回顾、联网、落座大厅；`closeAllModals` 与 Esc 关闭。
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
| 全屏 | 浏览器 Fullscreen API；不支持时隐藏按钮；全屏下锁定/处理键盘与触摸滚动、Esc 退出。 |
| 叠放 | 五个区域（牌桌、手牌、回顾、前几轮、得分）独立四档：强 30% / 中 50% / 弱 80% / 不 100%。 |
| 理牌 | 六组（常主、花色主、♣/♦/♠/♥）；组内升降序；拖拽整组换序（触屏长按 400ms）；重置默认。 |
| 设置项 | 难度、对家模式、每轮展示、定主思考、牌风、排序方向、两组分组顺序、托管间隔/策略、前几轮数量、字号、叠放。 |

---

## 9. 部署架构概览

```text
Internet
   │ 80/443（安全组仅放行 80/443 与受限 SSH）
   ▼
Nginx（TLS 终止、HTTP/2、gzip、安全头）
   ├─ /welcome.html → alias /opt/tractor-poker/dep/welcome.html
   ├─ /、/api/*、/api/stream（WS） → proxy_pass http://127.0.0.1:8080
   └─ 屏蔽 /server.js、/(data|dep|test|.git|.gitnexus|.claude)、说明文档
   ▼
Node.js server.js（systemd: tractor-poker.service，用户 tractor）
   ├─ 静态资源 + REST + WS
   ├─ 内存 rooms/streams
   └─ SS_DATA=/var/lib/tractor-poker/data（Web 根目录外）
```

- **TLS/WSS**：Nginx 终止 TLS，透传 `Upgrade`/`Connection`，`proxy_read_timeout 3600s` 大于心跳周期；客户端页面为 HTTPS 时自动使用 `wss://`。
- **压缩与缓存**：Nginx 统一 gzip（反向代理时清空上游 `Accept-Encoding` 避免双重压缩），Node 保留 gzip 兜底；入口页 `no-store`、静态资源 `no-cache+ETag`。
- **安全**：安全组禁止 8080 公网访问；Nginx 不记录查询串以免 token 入日志；`client_max_body_size 128k`（Node 自身 64KB）；建议为静态资源/欢迎页配置合适的缓存与限流。
- **数据**：`SS_DATA` 指向持久化目录并定时备份；建议运行用户仅对该目录有读写权限。
- **发布影响**：重启 Node 会丢失内存中活跃房间与当前牌局，但不会删除磁盘记录；应低峰发布并提前通知。

---

## 10. 质量属性设计与权衡

### 10.1 质量属性实现映射

| 质量属性 | 设计手段 |
| --- | --- |
| 性能 | 零构建静态资源；gzip+ETag/304；广播合并与 seq 去重；快照序列化 1 秒缓存；单页无框架开销；WebSocket 单连接替代 SSE。 |
| 可靠性 | 协议/业务双心跳；重连退避；断线宽限与机器人接管；同名回座；记录落盘；坏记录容错；房间回收关闭残留连接；定时器 `unref`。 |
| 安全 | 服务端权威；快照裁剪；动作/令牌校验；路径规范化；body 与 WS 帧上限；Nginx 屏蔽敏感路径与日志去查询串；HTTPS/WSS。 |
| 可维护性 | 领域/运行时/传输/表现分层；UMD 共享模块；中文注释；6 套自动化测试；按阶段配套文档。 |
| 可用性 | 中文界面与提示；字号/全屏/叠放/触控拖拽；响应式媒体查询；欢迎页键盘与 ARIA 支持；reduced-motion。 |
| 可部署性 | 单 Node 进程零 npm 依赖；环境变量配置；systemd 示例；Nginx 模板；欢迎页直接由 Nginx 托管。 |
| 可扩展性 | 协议信封化、动作 type 分发；领域模块可被未来客户端复用；但房间状态在单进程内存，水平扩展需架构改造。 |

### 10.2 关键权衡

| 决策 | 收益 | 代价/限制 |
| --- | --- | --- |
| 零构建原生前端 | 部署简单、改完刷新即生效、无供应链依赖 | `app.js`/`style.css` 体积较大且集中；缺少打包期类型检查；测试依赖 jsdom 覆盖 DOM 契约。 |
| 自研 RFC 6455 `ws.js` | 零 npm 依赖、可控、支持心跳/上限 | 仅实现项目所需子集；复杂 WebSocket 扩展/压缩未实现；需自行保证协议正确性。 |
| WebSocket 下行 + HTTP 动作上行 | 单条长连接推送、动作请求响应明确、实现简单 | 上行仍走短 HTTP 请求；每次动作有 HTTP 开销；需处理 HTTP 与 WS 的时序/重复广播。 |
| 内存房间 + JSON 文件记录 | 无数据库运维、简单可控、记录可读可备份 | 单进程/单机限制；重启丢失活跃牌局；记录按房间名弱权限访问；并发写入靠同步写与事件循环单线程。 |
| 服务端裁剪快照 | 防作弊、隐藏信息边界清晰 | 每连接单独序列化，连接多时 CPU 开销上升；用 seq/缓存/合并优化。 |
| 单页多端响应式 | 维护一份页面、桌面/手机功能一致 | 布局逻辑复杂（CSS+JS 测量协同）；jsdom 无法测量真实尺寸，需要真实浏览器补充验证。 |
| 无账号体系 | 开桌即玩、低门槛 | 令牌在 URL 查询参数中；记录仅凭房间名可读；依赖短房名和部署层限流/屏蔽，不适合敏感数据。 |

### 10.3 已知限制与演进方向

- 单 Node 进程是 CPU 与房间容量上限；多实例不会共享内存房间，需先按房名分片并引入共享状态/广播。
- `/api/records`、`/api/record` 仅凭房间名即可读取；`/api/rooms` 暴露房间摘要；生产应限制敏感信息并评估 Nginx 限流/访问控制。
- 默认监听所有网卡；建议后续在代码层绑定 `127.0.0.1` 或由部署环境强约束。
- 房间名仅与内存活跃房间去重，重启后同名房间会与磁盘历史目录合并；如需严格唯一需外部存储/持久化分配。
- `app.js` 体量较大，后续可按状态管理、选择器、视图、布局拆分，同时保持单机/在线两套流程的行为测试一致。
- 规则复杂度可继续增强（甩牌、严格拖拉机匹配等），但需同步更新规则说明、评估与测试。

---

## 11. 需求到设计的追踪

| 需求编号 | 概要设计对应位置 | 主要承载模块 |
| --- | --- | --- |
| FR-01/02/03/05/06/08 | 3.2、4.1、5.1 | `engine.js`、`bots.js`、`app.js`、`table.js` |
| FR-04 | 4.1、4.2、4.3 | `app.js`、`table.js`、`server.js` |
| FR-07/12/13/14/15 | 5.4、8 | `app.js`、`index.html`、`css/style.css`、`net.js` |
| FR-09/10/11 | 5.1、5.2 | `bots.js`、`engine.js`、`table.js`、`app.js` |
| FR-16/17/18/19/20/21 | 3.2、4.2–4.5、5.2–5.3、6、7 | `server.js`、`table.js`、`net.js`、`ws.js`、`naming.js` |
| FR-22/23 | 9、5.4 | `server.js`、`dep/nginx.conf`、`dep/welcome.html` |
| NFR-01–09 | 1.2、1.3、5–10 | 全系统与部署配置 |

---

*本文档为概要设计基线；字段级定义、具体算法与接口 JSON 示例见 [`DETAILED_DESIGN.md`](./DETAILED_DESIGN.md)。*
