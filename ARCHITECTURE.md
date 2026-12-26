# 双升（Shuang Sheng）应用架构报告

> 生成日期：2026-12-17 · 代码基线：commit `f1ed4a4` · 索引工具：GitNexus v1.6.12
> 报告范围：① GitNexus 架构分析 ② 微信小程序迁移的架构优化建议 ③ 「六七个真人后新玩家打不开页面」的根因推断 ④ 2000 人同时在线的容量测算与阿里云/腾讯云最低配置及费用

---

## 目录

1. [摘要](#1-摘要)
2. [GitNexus 架构分析](#2-gitnexus-架构分析)
3. [分层模块地图](#3-分层模块地图)
4. [核心架构特征与设计决策](#4-核心架构特征与设计决策)
5. [数据流与控制流](#5-数据流与控制流)
6. [微信小程序迁移：架构优化建议](#6-微信小程序迁移架构优化建议)
7. [「六七个真人后新玩家页面卡死」根因推断](#7-六七个真人后新玩家页面卡死根因推断)
8. [2000 人同时在线：容量测算与云配置](#8-2000-人同时在线容量测算与云配置)
9. [风险与技术债清单](#9-风险与技术债清单)
10. [附录：实测数据与复现命令](#10-附录实测数据与复现命令)

---

## 1. 摘要

| 维度 | 结论 |
| --- | --- |
| **总体形态** | 零构建静态站 + 单文件 Node 原生 HTTP 服务端。**无框架、无路由表、无 ORM、无 npm 运行时依赖**；浏览器端 5 个 UMD 脚本 + 1 张 CSS，服务端 `server.js`（468 行）+ `js/ws.js`（275 行，手写 RFC 6455）+ `js/table.js`（1180 行）。 |
| **架构风格** | **服务端权威（server-authoritative）**：客户端只发「意图」，收「按自己视角脱敏过的快照」。单机模式与在线模式**并存**，共享同一套引擎代码。 |
| **图谱健康度** | 1,694 节点 / 7,295 边 / 144 条执行流，**循环依赖 0、孤立组件 0**（`check` = `clean`）。 |
| **小程序迁移可行性** | **高**。领域层（`engine.js` / `bots.js` / `naming.js`）近乎零改动可复用；**传输层已经从 SSE 换成 WebSocket**，正好一一对应小程序的 `wx.connectSocket`，迁移成本从「重写」降为「换 API 名」；剩下的主要工作量只有表现层（innerHTML 字符串拼接 → WXML 数据绑定）。 |
| **页面卡死根因** | 服务端**实测不是瓶颈**（7–8 条连接时 p50 = 7 ms、事件循环抖动 p95 = 4 ms）。排名最高的根因是**客户端：纯 HTTP/1.1 + 常驻长连接把浏览器「每主机 6 条连接」的池子占满**，新标签页的 7 个静态请求排队 → 状态栏停在「正在传输数据」。**SSE→WebSocket 已消除其中的反代缓冲、双触发 onClose、闲置房间泄漏连接三个子问题，但「1 页 1 条同源长连接」仍在 —— 根治要靠 HTTP/2 或独立静态域名。**详见第 7 章。 |
| **2000 并发** | 单进程**单核是硬顶**（SSE 时代实测 720 条连接已用约 30% 单核；WebSocket 每条连接的开销相当，结论不变）。最低可用配置 = **4 vCPU / 8 GB / gzip 后 30–50 Mbps**；阿里云与腾讯云的具体档位与价格见第 8 章。带宽是**成本主项**，不开 gzip 会让流量费翻 6 倍。 |

---

## 2. GitNexus 架构分析

### 2.1 索引概况

| 项 | 值 |
| --- | --- |
| 仓库 / 分支 | `shuangsheng` @ `master` |
| 索引 commit | `f1ed4a4`（与当前工作区一致，**索引最新**） |
| 覆盖文件 | 16 个（`index.html`、`css/style.css`、`js/*.js` ×6、`server.js`、`test/*.js` ×6、`README.md`） |
| 节点 / 边 | **1,694 节点 / 7,295 边** |
| 执行流（Process） | **144 条** |
| 聚类 | analyze 报告 **78 clusters**；图中 `Community` 实体 **39 个**（覆盖 338 个可聚类符号；两者为不同粒度口径） |
| 结构检查 `check` | `status: clean`、**`cycleCount: 0`**、**`componentCount: 0`** |
| 路由形状 `shape_check` | 0 条 —— 服务端是原生 `http.createServer` 的 if/else 链，GitNexus 的框架路由识别不适用 |
| 工具图 `tool_map` | 0 条 —— 本仓库无 MCP/RPC 工具定义 |

### 2.2 节点类型分布

| 类型 | 数量 | 说明 |
| --- | ---: | --- |
| Property | 681 | 对象属性（`G.*`、`Table.prototype.*` 等） |
| Function | 400 | 顶层函数 |
| Variable | 264 | 模块级变量 / `var` |
| Process | 144 | 执行流 |
| Method | 73 | 原型方法 |
| Const | 57 | 常量（`BOT_DELAY_MS`、`DIRS`、`WENYA_WORDS` …） |
| Section | 17 | 注释分节块 |
| File | 16 | 文件 |
| Community | 39 | 聚类 |
| Folder | 3 | `js/` `css/` `test/` |
| **合计** | **1,694** | |

### 2.3 文件级关联度（图中的耦合中心）

按 `filePath` 统计每个文件在图中的关联数（`OPTION MATCH (f)-[]-(s)`）：

| 文件 | 关联数 | 行数 | 解读 |
| --- | ---: | ---: | --- |
| `test/rules.js` | 881 | 1,120 | 规则测试几乎覆盖引擎每一个函数 —— **规则层是全项目被验证最充分的部分** |
| `js/engine.js` | 494 | 2,005 | 领域核心，被 `app.js` / `bots.js` / `table.js` / 测试三方依赖 |
| `js/table.js` | 487 | 1,180 | 在线对局驱动，与 `server.js`、`naming.js`、`engine.js` 强耦合 |
| `test/dom.js` | 484 | 1,408 | 渲染层测试（jsdom） |
| `js/app.js` | 304 | **3,166** | **最大的 God file**：状态机 + 渲染 + 交互 + 在线编排全在一个文件 |
| `test/auto.js` | 161 | 169 | 托管 / 自动打牌测试 |
| `test/online.js` | 158 | 615 | 在线协议测试 |
| `js/net.js` | 144 | 292 | 传输层，只被 `app.js` 依赖 —— **边界干净** |
| `js/bots.js` | 95 | 557 | 机器人决策 |
| `server.js` | 67 | 468 | 入口 + HTTP + WebSocket 扇出 + 心跳 |
| `js/ws.js` | — | 275 | **新增**：零依赖 RFC 6455 握手与帧编解码（仅服务端用） |
| `test/smoke.js` | 60 | 319 | 端到端冒烟 |
| `test/server.js` | 36 | 824 | HTTP/WebSocket 协议测试（含心跳僵尸回收） |
| `js/naming.js` | 27 | 138 | 纯函数命名库（UMD），**零上行依赖** |
| `README.md` | 3 | 378 | 文档 |
| `css/style.css` | 1 | 1,054 | 样式（图中无符号级依赖） |
| `index.html` | 0 | 359 | 骨架 |

**结构结论**：依赖方向是清晰的单向金字塔 ——

```
index.html → css/style.css
index.html → js/{engine,bots,naming,net,app}.js
js/app.js  → js/net.js → (HTTP/WebSocket) → server.js → js/table.js → js/{engine,naming,bots}.js
test/*     → 全部生产代码
```

`naming.js` 与 `engine.js` 是**纯领域层**（可双端运行）；`net.js` 是**唯一传输边界**；`app.js` 是**唯一的表现层聚合点**（也是最大的重构风险点）。**0 循环依赖**说明分层是被遵守的，没有「为了省事互相 require 回去」的腐化。

### 2.4 聚类（Communities）

| 聚类 | 符号数 | 内聚度 |
| --- | ---: | ---: |
| `comm_0` | 43 | 0.711 |
| `comm_2` | 28 | 0.681 |
| `comm_10` | 24 | 0.703 |
| `comm_4` | 22 | 0.618 |
| `comm_22` | 18 | 0.710 |
| `comm_12` | 13 | 0.643 |
| `comm_6` | 12 | 0.667 |
| `comm_21` | 12 | 0.607 |
| `comm_5` | 9 | 0.611 |
| `comm_13` | 9 | 0.710 |

> ⚠️ **说明**：当前分析环境**离线且 FTS 扩展不可用**，聚类只能做结构启发式（`enrichedBy: heuristic`、`keywords: []`），**没有语义命名**。要做「这块叫什么」的语义聚类，需要联网后执行 `gitnexus analyze --repair-fts` 再重跑。

### 2.5 执行流（144 条）

按入口函数统计的流量分布（Top 15）：

| 入口 | 流数量 |
| --- | ---: |
| `app.js:hintPlay` | 7 |
| `app.js:renderSidePanel` | 7 |
| `app.js:init` | 7 |
| `app.js:recommendKitty` | 7 |
| `server.js:server` | 6 |
| `app.js:toggleAuto` | 6 |
| `app.js:confirmKitty` | 6 |
| `app.js:renderDock` | 5 |
| `app.js:confirmHumanPlay` | 5 |
| `app.js:scoringPhase` | 5 |
| `app.js:kittyPhase` | 5 |
| `app.js:resumeAuto` | 5 |
| `app.js:startRound` | 5 |
| `app.js:moveGroup` | 5 |
| `app.js:playingPhase` | 5 |

服务端入口的 6 条流：

```
Server → Broadcast     （HTTP 请求 → 广播）
Server → RoomSummary   （HTTP 请求 → 房间列表）
Server → MakeCode      （开桌 → 生成二字吉庆房名）
Server → ReadBody      （读请求体）
Server → SendJSON      （回包）
Server → EnvInt        （读 SS_* 环境变量）
```

**观察**：
- 执行流高度集中在 `app.js`（约 60% 的入口），印证了它是**表现层 + 编排层的单点**。
- 跨社区流（`cross_community`）占绝大多数，说明**层与层之间是「窄接口、多调用」**而不是各自为政 —— 这对迁移是好事：边界已经存在，只需要把边界两侧的实现换掉。
- `hintPlay → isLevelCard`、`recommendKitty` 这类 8 步的跨层流，是**领域规则被 UI 直接调用**的典型路径；小程序化时这些必须下沉到 `view-model`，不能让 WXML 事件处理器直接摸引擎。

---

## 3. 分层模块地图

| 层 | 文件 | 行数 | 体积 | 职责 | 依赖 |
| --- | --- | ---: | ---: | --- | --- |
| **L0 骨架** | `index.html` | 359 | 16 KB | DOM 结构、弹窗、脚本装载（7 个请求） | — |
| | `css/style.css` | 1,054 | 56 KB | 三栏布局、`clamp()` 自适应、方位徽章、媒体查询 | — |
| **L1 领域核心（双端同源）** | `js/engine.js` | 2,005 | 79 KB | 规则：发牌/定主资格/牌型判定/胜负升级/记牌/评分 | 无 |
| | `js/bots.js` | 557 | 23 KB | 三档难度机器人 + 6 种托管策略 | `engine` |
| | `js/naming.js` | 138 | 5.5 KB | 108 吉庆房名、28 字 → 378 文雅词（UMD） | 无 |
| **L2 对局驱动** | `js/table.js` | 1,180 | 43 KB | **服务端权威驱动**：落座大厅、阶段机、机器人与托管、按视角脱敏快照、落盘 | `engine` `naming` `fs` `path` |
| **L3 传输边界** | `js/net.js` | 292 | 10 KB | `fetch` + **`WebSocket`**、指数退避重连、心跳应答、`sessionStorage`、快照 → Round 门面 | `engine` |
| **L4 表现与编排** | `js/app.js` | 3,166 | 144 KB | 全部 UI：理牌/弹窗/三栏/记牌器/回顾/落座大厅/在线编排 | `engine` `bots` `net` `naming` |
| **L5 服务端入口** | `server.js` | 468 | — | 原生 HTTP、静态服务、`/api/*`、**WebSocket 升级与扇出**、心跳、房间注册表、清理定时器 | `table` `ws` |
| | `js/ws.js` | 275 | 8 KB | **零依赖 RFC 6455**：握手、帧编解码、掩码、分片、ping/pong、close | `crypto`（Node 内置） |
| **L6 测试** | `test/*.js` ×6 | 4,421 | — | rules 1120 / dom 1408 / server 824 / online 581 / smoke 319 / auto 169 | 全部 |
| **文档** | `README.md` | 380 | — | 用户手册 + 变更记录 | — |
| | **合计** | **14,295** | | | |

**测试规模**：`rules`（规则全量）、`dom`（482 断言）、`server`（**199 断言**）、`online`（148 断言）、`smoke`、`auto` —— **6 套全绿**，是重构与迁移的安全网。

---

## 4. 核心架构特征与设计决策

### 4.1 零构建 + UMD 双端同源

`engine.js` / `bots.js` / `naming.js` 用 UMD 包裹，**同一份代码**在浏览器（`window.ShuangShengEngine`）和 Node（`require()`）里跑。
→ **这是全项目最有价值的架构资产**：迁移小程序时领域层可以原样复用（只需把 UMD 改成 CommonJS/ESM）。

### 4.2 双驱动并存

| | 单机模式 | 在线模式 |
| --- | --- | --- |
| 阶段机在哪 | **浏览器内**（`app.js` 的 `startRound` / `declaringPhase` / `kittyPhase` / `playingPhase` / `scoringPhase`） | **服务端**（`js/table.js`） |
| 定主阶段 | `startRound` → `await declaringPhase(token)`，内部包含**定主思考 → 定主中**两子阶段（本地 `declareThinkMs`） | `_startRound` 进入 `declare` → `_advanceDeclare` 驱动**定主思考 → 定主中**两子阶段（`declareThinkMs` 房间设置；0 跳过思考） |
| 机器人在哪 | 浏览器（`js/bots.js`） | 服务端（同一份 `bots.js`） |
| 数据来源 | 本地 `Round` 对象 | 服务端脱敏快照 → `Net.buildFacade()` 伪装成 Round |
| 切换 | `body.online-mode` 类名 + `G.online` 标志 | 同左 |

**决策**：刻意**不重构 `app.js` 的本地驱动**，而是另起 `js/table.js`。代价是阶段机逻辑存在两份实现（需靠测试保持行为一致），收益是单机模式 0 回归风险、400+ 测试持续绿灯。

**定主两阶段（本地 / 在线同语义）**：
- **定主思考**：倒计时固定走满 `declareThinkMs`；不自动弹窗、机器人不动；合规真人可按「立即开始定主」提前定主/过（本地打开本人弹窗，`G.declareQueue` 串行；在线随时可提交 `declare` / `declarePass`，每家每局一次，仅影响本人）。在线倒计时由客户端按快照 `declareRemainingMs` 本地重锚递减，服务端不逐秒广播。
- **定主中**：机器人 / 托管优先行动（可用更强组合「改定主」压过真人形式一，形式二锁主除外）；走完后按固定顺序给未行动真人自动弹窗；`declareActed[4]` 标记每家已行动，已提前行动者不再二次弹窗。在线仅 `pendingSeat` 本人可提交 `declare` / `declarePass`，重复行动 / 坐庄人 / 非 pending 一律拒绝。
- **房间设置**：在线 `Table._setSettings` 接受 `declareThinkMs`（0–60000，仅东家可改），快照顶层广播 `declareThinkMs`，客户端同步设置输入框与本地倒计时。

### 4.3 服务端权威 + 按观看者脱敏

```
客户端 ──POST /api/action──▶ Table.act(token, action)
                                  │ 阶段机推进
                                  ├─▶ _changed() ──▶ onStateChange ──▶ broadcast(code)
                                  └─▶ 落盘 data/<房名>/round-NNN.json
broadcast: 对每条 WebSocket 连接 send('{"t":"state","data":' + JSON.stringify(t.snapshot(s.token)) + '}')
                                  │
                                  ▼
        每个观看者拿到**只属于自己视角**的快照
        （坐定者只看到自己的手牌；看客看到四家手牌 + 底牌）
```

安全边界清晰：**别人的手牌永远不下发**（`snapshot()` 里 `i === mySeat ? h : null`）。

### 4.4 视角旋转

- `d(seat) = (seat - G.mySeat + 4) % 4` —— 屏幕位置 ← 座位
- `a(pos) = (pos + G.mySeat) % 4` —— 座位 ← 屏幕位置
- **自己的座位恒在下方，下一家恒在右边**；座位固定映射 `0=东 1=北 2=西 3=南`；出牌逆时针。
- 看客 `G.mySeat` 强制为 0，`G.isSpectator` 打标。

### 4.5 传输与持久化

| 关注点 | 方案 |
| --- | --- |
| 下行 | **WebSocket**（`GET /api/stream` 升级，握手后首帧 `hello` + `state`），协议级 ping + 业务级 `{"t":"ping"}` 双心跳 25 s，两轮无 pong 即回收 |
| 上行 | `POST /api/{room,join,action}`（JSON body）；心跳应答 `{"t":"pong"}` 走 WS |
| 兜底 | `GET /api/state?code&token`（2 s 节流，推送没到时主动拉；非升级请求对 `/api/stream` 返回 **426**） |
| 断线 | 指数退避 `min(15000, 1000·2^retry)` 挂在 `onclose` 上，令牌存 `sessionStorage['ss-room']` |
| 持久化 | 每局一个 `data/<房名>/round-NNN.json`（约 **12.6 KB/局**），`/api/records` 全量读回 |
| 清理 | 10 分钟 sweep：无人在线 + 大厅阶段 + 120 s 无动静 → 回收（连带 close 1001 关掉残留连接） |
| 掉线接管 | `ABSENT_GRACE_MS = 8000` 宽限期 → 超时机器人接管 → 同名回房坐回原位；**同一令牌重连会把「掉线」改回「在线」** |

---

## 5. 数据流与控制流

### 5.1 一次出牌的端到端时序

```mermaid
sequenceDiagram
    participant C as 客户端 app.js
    participant N as net.js
    participant S as server.js
    participant T as table.js (服务端权威)
    participant B as 其他 3+ 条 WebSocket 连接

    C->>N: confirmHumanPlay() → Net.act({type:'play', cards})
    N->>S: POST /api/action
    S->>T: t.act(token, action)
    T->>T: 阶段机校验 → 出牌 → _changed()
    T-->>S: onStateChange → broadcast(code)   ← 第 1 次
    S->>B: '{"t":"state","data":…}' × N 条连接（每条按自己视角裁剪）
    S->>S: broadcast(code)                     ← 第 2 次（server.js 的 action 处理里，重复）
    S-->>C: 200 {ok:true}
    B-->>N: WebSocket 消息 {t:'state', data:snapshot}
    N->>C: onState(snapshot) → 门控 seq → render()
```

### 5.2 快照契约（`Table.prototype.snapshot(token)`）

| 字段 | 内容 | 说明 |
| --- | --- | --- |
| `seq` / `code` / `phase` / `ts` | 序号、房名、阶段、时间戳 | `seq` 单调递增，客户端用它丢弃乱序/陈旧快照 |
| `me` / `names` / `bots` / `dirs` / `dirLabels` | 我的座位、四家名字、是否机器人、方位 | `bots: [bool×4]` 供 🤖 徽章 |
| `stats` / `record` / `recordCount` | 统计、当前局记录、历史局数 | `recordCount` 变化才触发 `/api/records` 重取 |
| `round` | **按观看者裁剪的对局** | `hands[]`：坐定者只有自己那手，其余 `null`；**看客拿全部 4 手 + `kitty` + `kittyOriginal`** |
| `roundLog` / `lastTrick` / `played` | 全部轮次、上一轮、已出牌 | **体积随局长增长** |
| `absent` / `auto` / `difficulty` | 掉线接管、托管、难度 | |
| `declareThinkMs` | 房间定主思考时长（0–60000，0 跳过） | 东家通过 `settings` 动作修改，快照广播 |
| `round.declareThinking` / `declareEndsAt` / `declareRemainingMs` / `declareActed` | 定主子阶段状态、倒计时锚点/剩余毫秒、各座位是否已行动 | 客户端据此重锚本地倒计时、决定是否可提前行动/自动弹窗 |
| `lobby` | **任何阶段都带** | `seats[]`（`dir/label/empty/isBot/name/connected/absent/auto/isMe`）+ `spectators[]`（`name/isMe/connected/left`）+ `hostSeat/isHost/canStart/ready/running` |

**实测体积**：坐定者 4.9–10.3 KB，中位 **5.9 KB**；含看客时中位 **8.9 KB**、最大 **11.4 KB**。

### 5.3 主要执行流入口（GitNexus）

- **UI 驱动**：`init` → `renderSidePanel` → `renderDock` → `renderSeats` / `handCardsHTML`
- **对局驱动**：`startRound` → `declaringPhase`（定主思考 → 定主中）→ `kittyPhase` → `playingPhase` → `scoringPhase`
- **在线定主驱动**：`_startRound` → `_advanceDeclare`（思考倒计时 → 机器人优先 → 未行动真人 pending）→ `_doDeclare` / `_finishDeclare` → `kitty`
- **推荐/评估**：`hintPlay`、`recommendKitty`、`confirmHumanPlay`（均为 5–8 步跨社区流）
- **在线驱动**：`openOnlineModal` → `wireOnline` → `Net.connect` → `onNetState` → `render`

---

## 6. 微信小程序迁移：架构优化建议

### 6.1 迁移可行性总评

| 层 | 可迁移性 | 工作量 | 说明 |
| --- | --- | --- | --- |
| L1 领域核心（`engine`/`bots`/`naming`） | ★★★★★ | **极低** | UMD → CommonJS，逻辑零改动；400+ 规则测试可原样搬到 Node 侧跑 CI |
| L2 对局驱动（`table.js`） | ★★★★☆ | **低** | 它本来就在 Node 上跑，**小程序只是换一个客户端**，服务端基本不动 |
| L3 传输（`net.js`） | ★★★★☆ | **低** | 传输层**已经从 SSE 换成 WebSocket**，与小程序 `wx.connectSocket` 一一对应；只需换 API 名，退避与心跳逻辑原样移植 |
| L4 表现层（`app.js` + `style.css`） | ★☆☆☆☆ | **很高** | 3,166 行 HTML 字符串拼接 + `innerHTML` 必须改造成 WXML 数据绑定；`clamp()`/`vh`/媒体查询要改 rpx |

**结论**：**领域层几乎白送，表现层等于重写**。建议按下面的分层重构先行，否则 WXML 化会非常痛苦。

### 6.2 必须改的六件事

#### ① 传输：SSE → WebSocket（**已改造完成**，小程序只需换 API 名）

Web 版已经用 `js/ws.js`（手写 RFC 6455）把 SSE 换成了 WebSocket，协议、信封、退避、心跳都是现成的：

| 现在（Web 版，已就位） | 迁移后 |
| --- | --- |
| `new WebSocket('wss://…/api/stream?code=&token=')` | `wx.connectSocket({ url: 'wss://…/api/stream?code=&token=' })` |
| 文本帧信封 `{t:'hello'\|'state'\|'ping'\|'pong'}` | **完全相同**（`wx.onSocketMessage` 收到的就是同一串 JSON） |
| `onclose` + 指数退避（`net.js` 已实现） | **逻辑可直接移植**，改成 `wx.onSocketClose` / `wx.onSocketError` 触发 |
| 双心跳 25 s：协议级 ping + 业务级 `{"t":"ping"}` | 小程序**不透出协议级 ping**，只留业务级 `{"t":"ping"}` → 回 `{"t":"pong"}`（服务端两种都认，可直接删掉协议级那半） |
| nginx 反代 | 需 `proxy_http_version 1.1` + 透传 `Upgrade` / `Connection`，`proxy_read_timeout` 调到大于心跳间隔 |

> **架构红利**：一个页面只占 **1 条** socket，心跳与死活判定都由服务端掌握（SSE 只能干等 TCP 超时）。**但注意这没有消除第 7 章的「6 连接占满」** —— WS 升级连接同样从同源 HTTP/1.1 池子里扣配额，根治仍要靠 HTTP/2 或独立静态域名。

#### ② 域名与协议白名单

- 小程序要求 **HTTPS + WSS**，且在微信公众平台配置 **request 合法域名** 与 **socket 合法域名**。
- 现在的 `http://` / `ws://` 明文直连在小程序里**一律不可用**（必须 HTTPS + WSS）。
- 本地调试用「不校验合法域名」，但真机必须上证书（Let's Encrypt 免费即可）。

#### ③ 存储：`sessionStorage` → `wx.setStorageSync`

| 现在 | 迁移后 |
| --- | --- |
| `sessionStorage['ss-room']`（房间令牌） | `wx.setStorageSync('ss-room', …)`（**同步 API 更省事**） |
| `localStorage['ss-settings']`（设置） | `wx.getStorageSync('ss-settings')` |
| 无 | ~~建议加 `wx.getStorageSync('ss-cache')` 做快照本地缓存，弱网时先渲染旧快照~~ **Web 版已实现**，见下 |

**注意**：小程序的 storage 是**异步落盘**且有 10 MB 上限；`round-NNN.json` 这类历史记录**不要存本地**，继续走服务端 `/api/records`。

**③ 已在 Web 版落地**（`js/net.js` + `js/app.js`，验证 12/12）：

- **写**：每收到一帧 `state` 就把整份快照写进 `localStorage['ss-cache:last']`（服务端已做去重广播，帧数很少，落盘开销可忽略）。
- **读**：`enterOnline()` 在 `Net.connect()` 之后**立刻**把这份旧快照喂给 `onNetState()` —— 握手还没开始就把牌桌画出来，`render()` 拿到的已经是真房间，而不是 `startGame()` 撞出来的空局；弱网时省下的是一整个「握手 + 首帧」的往返。
- **画完必须把 `G.snapSeq` 清零**：缓存里的 seq 是**上一次会话**的计数，服务端重启后会从 0 重数，不清零首帧就会被 `onNetState` 当成迟到的旧包丢掉，页面永远停在旧快照上。清零后任何一帧都进得来，最坏也只是被更新的那份覆盖。
- **只存一条**，key = `(房间码, 令牌)`：缓存只为「刷新页面」这一次续命，历史会话留着既没用又会慢慢吃掉 5 MB 配额；而 localStorage 是**全浏览器共享**的，只按房间码存的话，同一台手机换个人加入同一间房会**先闪出上一个人的手牌**（本地串号）。
- 整段包在 `try/catch` 里，缓存坏了就当没有，**绝不影响进房**。

> 实测（`/tmp/opencode/cache-test.js`，12 项全过）：把 **WebSocket 和 `/api/state` 的 HTTP 兜底同时掐死** —— 有缓存 → 大厅弹窗与房间药丸照常出现；清掉缓存 → 两者都出不来（对照组）。换令牌 / 换房间都不命中。
>
> 小程序侧把 `localStorage` 换成 `wx.setStorageSync('ss-cache', …)` 即可，**读写与清 seq 的逻辑一字不改**。

#### ④ 渲染：`innerHTML` 字符串拼接 → WXML 数据绑定

这是**工作量最大的一块**。现状：

- `app.js` 3,166 行里大量 `el.innerHTML = '...' + esc(name) + '...'`；
- `seatInfoHTML` / `handCardsHTML` / `renderTrick` / `renderDock` 都是模板字符串。

迁移方案（按侵入度从低到高）：

1. **先抽 ViewModel**：把 `G` 拆成 `state`（纯数据）+ `selectors`（从 state 算出渲染所需的扁平结构）。**这一步不改渲染，只改数据来源**，可以先在 Web 版做完并跑通 828 条测试。
2. **再拆组件**：`seat-info`、`hand-dock`、`trick-area`、`side-panel`、`lobby`、`declare-modal`、`kitty-modal`、`replay-modal`、`counter-modal` —— 每个组件 `properties` 只吃 ViewModel。
3. **WXML 化**：`wx:for` 渲染手牌 / 回顾 / 本房人员；`bindtap` 替代事件委托。

> **具体坑**：`css/style.css` 用了 `clamp(250px, calc(var(--table-w) - 480px), 480px)`、`vh`、CSS 变量、`@media` —— 小程序 WXSS **不支持 CSS 变量的动态计算与部分 `clamp()`**，需要：
> - 尺寸全部改 **rpx**（750rpx = 屏宽），用 `wx.getSystemInfoSync().windowWidth` 换算 px；
> - `vh` 改成 `wx.getSystemInfoSync().windowHeight` 计算后写进 data；
> - 三栏布局改 `<view class="board">` + flex，堆叠断点用 `wx.onWindowResize` 切换。

#### ⑤ 构建与分包

现在是「零构建」，小程序**必须有工程结构**（`app.json` / `app.js` / 页面目录）。建议：

```
miniprogram/
├── app.js / app.json / app.wxss          ← 主包（≤2 MB）
├── pages/
│   ├── lobby/       落座大厅
│   ├── table/       牌桌（核心）
│   └── result/      结算 / 回顾
├── subpackages/
│   ├── engine/      js/engine.js + js/bots.js + js/naming.js   （约 110 KB）
│   ├── replay/      本局回顾 / 前几轮出牌 / 记牌器
│   └── stats/       统计与历史
└── utils/
    ├── net.js       WebSocket 封装（由 net.js 改造）
    └── viewmodel.js 从快照到渲染数据的选择器
```

- **主包放牌桌与核心交互**（用户点「开始」最先用到）；
- **规则引擎/机器人进分包**（`require` 惰性加载）—— 它们只在开局后才需要；
- **回顾 / 记牌 / 统计单独分包**（体积大、使用频率低）；
- 总包体 **≤ 20 MB**（主包 ≤ 2 MB，单个分包 ≤ 2 MB 是硬红线，需按需压缩）。

> 现在的「牌面」是字符/emoji 渲染，**不需要图片资源**，这是个巨大的包体优势 —— 迁移时**千万不要**改成整副 108 张图片，会直接撑爆分包。

#### ⑥ 服务端：单进程 → 可横向扩展

小程序的用户量增长会比网页快，且**必须上 HTTPS/WSS**（反向代理）。建议：

| 现状 | 目标 | 状态 |
| --- | --- | --- |
| 单 Node 进程 + 进程内 `Map<code, Table>` | **多进程 + 房间分片**：按房名做一致性哈希（`hash(code) % N`）路由到固定进程 | 未做 |
| 广播只在进程内 | 需要跨进程广播时引入 **Redis pub/sub**（`broadcast` 改成 `publish('room:'+code)`） | 未做 |
| 一次出牌连着触发好几处 `_changed()` → 同一帧被推好几遍 | **`broadcastSoon()` 合并**：同一个宏任务里只推一次 | ✅ **已做** |
| `broadcast()` 对每条连接单独 `JSON.stringify` | **按 `seq + 令牌` 缓存序列化结果**（`snapshotJSON`），同帧同观看者只序列化一次 | ✅ **已做** |
| 静态资源 `Cache-Control: no-store` | `no-cache` + **强 ETag** → 二次请求 **304**。零构建下文件没有版本号哈希，`max-age` 会让改版不生效，所以选「必须回源校验、但命中 304 零字节」 | ✅ **已做** |
| 无压缩 | Node 侧按 `Accept-Encoding: gzip` 直接压，带 `Vary: Accept-Encoding` | ✅ **已做** |
| `recordList()` 同步读盘 | 改异步 + 后台预热 + `/api/records` 分页 | 未做（**用户明确延后**） |

**⑥ 已落地部分的实测**（2026-12，`curl` + `test/server.js`）：

| 指标 | 数值 |
| --- | --- |
| 全站静态资源 gzip | **428,137 → 134,365 字节（31.4%，省 69% / 3.2×）** |
| `index.html` | 17,209 → 5,379（31.3%） |
| `css/style.css` | 73,873 → 21,137（28.6%） |
| `js/app.js` | 161,123 → 51,394（31.9%） |
| 二次请求 | 带 `If-None-Match` → **304**（回源零字节） |
| 去重复广播 | `test/server.js` 断言：真人与看客一整局收到的快照 **seq 严格递增 —— 重复 0 份 / 倒退 0 份**（212 项之一） |
| 单次出牌 | **1 帧**：`broadcastSoon()` 合并同宏任务内的多次变更 + `lastSeq` 挡重复 + `snapshotJSON` 只序列化一次 |

### 6.3 建议的迁移路线图

| 阶段 | 内容 | 验收 |
| --- | --- | --- |
| **P0 分层重构（Web 版先行）** | 把 `app.js` 拆成 `state` / `selectors` / `views`；把「HTML 字符串」抽成纯函数 | 6 套测试全绿，**字节级 UI 不变** |
| **P1 传输抽象** | ~~把 `net.js` 收敛成 `Transport` 接口，SSE 与 WebSocket 各一个实现~~ **已完成**：直接换成 WebSocket（未再保留 SSE 实现）。消除了反代缓冲首帧、`onClose` 双触发、闲置房间泄漏连接三件事；**6 连接配额问题仍需 HTTP/2 或独立静态域名** | 6 套测试全绿（server 212/0、online 148/0） |
| **P2 服务端加固** | ~~gzip、去重复广播、快照序列化缓存、缓存头~~ **已完成**（实测见 6.2⑥）；剩 HTTP/2（部署侧）、`recordList` 异步（**用户明确延后**） | 第 8 章的压测指标达标 |
| **P3 小程序骨架** | `app.json` + 分包 + WebSocket 传输 + 登录态（`wx.login` → 服务端发 token） | 真机能开桌、落座、打完一局 |
| **P4 表现层 WXML 化** | 按 6.1 的组件清单逐个替换 | 与 Web 版功能对齐 |
| **P5 上线** | HTTPS/WSS、域名白名单、灰度 | 2000 并发压测通过 |

**已在 Web 版先行落地（不等小程序）** —— 这些改造**移动端网页与小程序两边通用**，是 P3/P4 的地基：

| 改造 | 说明 |
| --- | --- |
| ① 传输 SSE → WebSocket | 见 6.2①，小程序只需换 `wx.connectSocket` |
| ③ 快照本地缓存 | 见 6.2③，`localStorage` → `wx.setStorageSync` 即可，逻辑不改 |
| ⑥ gzip / 缓存头 / 去重复广播 / 快照序列化缓存 | 见 6.2⑥ 实测表 |
| **响应式手机布局（同页，不另建 `mobile.html`）** | ≤760px 自动切手机布局：顶栏「⚙ 更多」收纳、**字号三档**、**全屏按钮**、**手牌 grid 叠放（重叠量按真实字形自适应）**、出牌栏 `sticky` 且不被挤压、短屏上下预算写死。**P4 做 WXML 化时，断点、控件优先级与折叠顺序可以照这份抄** |

**仍明确不做（本轮）**：④ ViewModel 抽取（P0，风险高、需单独一轮，验收是「字节级 UI 不变」）、`recordList()` 异步（用户明确延后）、HTTP/2 与域名白名单（属部署侧，见 6.2② 与第 8 章）。

---

## 7. 「六七个真人后新玩家页面卡死」根因推断

### 7.1 现象拆解

> **症状**：房间里大约 6–7 个真人开始游戏后，再有新真人打开本游戏网页 → **页面显示不全、卡死**，浏览器**状态栏提示「正在传输数据」**。

三个关键线索：

1. **「状态栏提示在传输数据」不在应用代码里** —— 全量 grep `js/*.js` 只有「正在等待房间状态…」「正在读取服务器上的房间…」「连接中断，正在重连…」，**没有「传输」二字**。所以这是 **Chrome 底部状态栏**，即**页面的某个子资源还在下载**。
2. **「显示不全」** = HTML 部分渲染了，但 **CSS/JS 没到**（`<link>` 和 5 个 `<script>` 都是渲染阻塞的）。
3. **触发阈值 ≈ 6–7**，正好卡在某个**整数常量**上。

### 7.2 先排除服务端：实测数据

**单房间 9 条长连接（4 坐 + 5 看客），托管满速打 10 秒：**
（该组数据采自 **SSE 版本**；WebSocket 每条连接的帧开销与 TCP 特性相当，量级结论不变，第 8 章的容量测算沿用它。）

| 指标 | 实测值 |
| --- | ---: |
| 服务端广播 | **13 帧/s**（= 1.40 帧/s/连接） |
| 单帧中位 / 最大 | **8,895 B** / 10,295 B |
| 单连接下行 | **10.72 KB/s = 85.8 Kbit/s** |
| 整房下行 | 96.5 KB/s |

**负载阶梯（每房 4 真人全托管 + N 看客）：**

| 档位 | 房间数 | 长连接 | `/index.html` p50 / p95 | `/api/join` p50 / p95 | 事件循环抖动 p95 / max | 服务端 RSS |
| --- | ---: | ---: | --- | --- | --- | ---: |
| 空载 | 0 | 0 | 7.3 / 16.7 ms | 5.6 / 12.6 ms | 3 / 6 ms | 54 MB |
| 5 房 | 5 | 30 | 4.0 / 11.5 ms | 1.4 / 3.7 ms | 4 / 16 ms | 66 MB |
| 15 房 | 15 | 105 | 8.0 / 27.3 ms | 2.9 / 11.3 ms | 4 / 28 ms | 73 MB |
| 40 房 | 40 | 320 | 6.4 / 14.1 ms | 4.8 / 14.0 ms | 3 / 14 ms | 86 MB |
| 80 房 | 80 | **720** | 9.5 / **73.0 ms** | 1.4 / 17.2 ms | 6 / 31 ms | **109 MB** |

**结论：在「6–7 个真人」这个量级（对应 1–2 条房间、7–9 条长连接），服务端完全健康** —— p50 7 ms、事件循环抖动 p95 4 ms、内存 54 MB。**服务端饱和不是本次卡死的原因**（它会在第 8 章的 2000 并发场景里出现，但不在这里）。

### 7.3 排名第一的根因（P0）：浏览器 HTTP/1.1「每主机 6 条连接」被常驻长连接占满（原为 SSE，现为 WebSocket）

> ⚠️ **状态更新（改造后复核）**：把 SSE 换成 WebSocket **并不能单独消除本条** —— 每个已打开的页面依旧挂着 **1 条不释放的同源 HTTP/1.1 长连接**（WS 升级连接同样从「每主机 6 条」的池子里扣），静态资源的 7 个请求仍然和它抢配额。
> **真正消除它的是 7.6 的第 2 项（上 TLS + HTTP/2 多路复用）或给静态资源开独立域名/端口（origin 隔离）。**
> 本次 SSE→WebSocket 改造实打实解决的是另外几件事：
> - **7.4 第 4 条**：反代「缓冲 SSE 首帧」这一失败模式消失（WS 帧不经 `proxy_buffering`；代价是反代必须透传 `Upgrade`/`Connection`）；
> - **7.4 第 7 条**：`onClose` 挂在 `req` + `res` 两个事件上跑两遍 → 收敛成单个幂等回调；
> - **闲置房间回收不再泄漏连接**：旧 sweep 只 `streams.delete(code)`，把 SSE 响应晾在那里永远占配额；现在会主动 `close(1001)`；
> - **死连接由服务端主动心跳判定**（25 s 一轮，两轮无 pong 即回收），掉线 / 重连 / 机器人接管的状态不再依赖 TCP 超时；
> - **刷新页面后恢复「在线」**：`Table.connect(token)` 此前从未被服务端调用，重连的人会一直挂着「掉线 / 🤖接管中」。

**证据链：**

1. **服务端是纯 HTTP/1.1**：`http.createServer()` + 明文 HTTP，**没有 TLS、没有 ALPN**，因此**不可能协商 HTTP/2**（h2c 浏览器基本不支持）。→ 浏览器对 `host:port` 施加**每主机 6 条并发连接**的硬上限。
2. **每个页面的首屏要下载 7 个资源**：

   | 资源 | 体积 |
   | --- | ---: |
   | `/` (index.html) | 16 KB |
   | `css/style.css` | 56 KB |
   | `js/engine.js` | 79 KB |
   | `js/bots.js` | 23 KB |
   | `js/naming.js` | 5.5 KB |
   | `js/net.js` | 9 KB |
   | `js/app.js` | 144 KB |
   | **合计** | **332 KB**（gzip 后 100 KB） |

   （`js/table.js` 虽然会被静态服务，但 **`index.html` 并不引用它**，浏览器不会下载。）

3. **每个已打开的页面还会挂 1 条「永不关闭」的 SSE 连接**：心跳 25 s 一次、`retry: 3000` 断了自动重连。它**永久占用 1 条连接配额**。

**于是：**

```
浏览器 profile 内对 host:port 的连接池 = 6 条
已开 N 个标签页，每个占 1 条 SSE   → 剩余 6 − N 条
N = 6  →  剩 0 条  →  第 7 个标签页的 7 个静态请求全部排队
       →  HTML 可能先到了一半，CSS/JS 永远不到
       →  页面「显示不全」，状态栏一直「正在传输数据」
```

**「六七个」这个数字和 Chrome 的 6 连接上限严丝合缝** —— 这是最强的解释。
而且这解释了为什么**服务端一切正常、换个人的电脑/手机就没事**：因为瓶颈在**打开页面的那台机器的浏览器**里，不在服务器上。

> **典型复现方式**：在**同一台机器、同一个浏览器**里用多个标签页 / 多个窗口模拟多个玩家（本地联机测试最常见的做法）。第 7 个标签页必然打不开。
> 若 6–7 个真人分布在**不同设备**上，本条不成立，需转向 7.4 的 P1/P2 项。

**旁证**：即使不占满 6 条，剩余连接变少时，`fetch('/api/join')`、`fetch('/api/state')`、`fetch('/api/rooms')` 都会和静态资源抢同一个池子，表现为**整个应用变钝**（不只是新玩家）。

### 7.4 其它候选根因（按可能性排序）

| 排序 | 等级 | 根因 | 机制 | 触发条件 |
| ---: | --- | --- | --- | --- |
| 1 | **P0** | **HTTP/1.1 每主机 6 连接被常驻长连接占满** | 见 7.3。**改造后仍未根治**：WS 升级连接同样占配额 | 同一浏览器/同一 profile 打开 ≥6 个页面 |
| 2 | **P1** | **无压缩 + `no-store` + 7 个请求** | 每次开页全量重下 332 KB；`server.js` 三处都写 `Cache-Control: no-store`，**浏览器一个字节都缓存不了**；无 `Content-Encoding` → 不 gzip。在 1–2 核小实例上、多人同时开页时首屏显著拉长 | 小规格云主机 + 并发开页 |
| 3 | **P1** | **一次动作广播两次** | `t.onStateChange(() => broadcast(code))` 与 action 处理里的 `broadcast(code)` 在**成功动作**时各跑一次 → **CPU 与下行流量 ×2**（这也解释了实测 13 帧/s ≈ 6.5 次动作/s × 2） | 全时存在，随房间数线性放大 |
| 4 | ~~P1~~ ✅ | ~~部署在反向代理后漏配 SSE 参数~~ | **已随 WebSocket 改造消失**：WS 帧不走 `proxy_buffering`，「首帧被缓冲 → 永远收不到」的失败模式不再存在。**新的前置条件**是反代必须 `proxy_http_version 1.1` 并透传 `Upgrade` / `Connection`，且 `proxy_read_timeout` > 心跳间隔 | 上了 HTTPS/反代之后 |
| 5 | **P2** | **每次广播为每条连接单独 `JSON.stringify(snapshot)`** | 无缓存、无共享；**看客快照完全相同却重复序列化**；快照含 `roundLog`、`record`（整局 log）、`played`，体积随局长单调增长 | 长局 + 多看客 |
| 6 | **P2** | **`recordList()` 冷启动同步读盘** | `table.js` 用 `fs.readdirSync` + 每文件 `fs.readFileSync`；每局结束 `_saveRecord` 把 `_records` 置 `null` → **下一次广播同步阻塞事件循环**读全部记录（每局 ~12.6 KB，100 局 ≈ 1.3 MB） | 一局刚结束的那几帧 |
| 7 | ~~P2~~ ✅ | ~~`onClose` 挂在 `req` 和 `res` 两个事件上~~ | **已修**：WebSocket 路径只有一个 `onClose`，且用 `closed` 标志做幂等，关闭回调**必定只跑一次** | 每次断连 |
| 8 | **P2** | **闲置房间回收会泄漏连接** | ~~旧 sweep 只 `streams.delete(code)`，把 SSE 响应晾着~~ **已修**：现在对残留连接 `close(1001, 'room gone')` | 房间被回收时 |

### 7.5 如何 5 分钟内确认（DevTools 步骤）

1. **复现**：同一 Chrome 里开 6 个标签，各自进同一个房间（每个标签各挂 1 条 `/api/stream` 的 WebSocket），再开第 7 个标签访问 `/`。
2. F12 → **Network** → 勾选 **Preserve log** → 看 `index.html` / `css/style.css` / `js/*.js`：
   - 若状态是 **`(pending)` / STALLED** 且长时间不动 → **坐实 7.3**；
   - 若是 **FAILED / ERR_CONNECTION_REFUSED** → 转向 7.4 第 4 条（反代没透传 `Upgrade` 头）；
   - 若瞬间完成但仍白屏 → 是 JS 报错，看 **Console**。
3. 看 **Protocol** 列：若全部是 **`h2`** → 说明前置代理开了 HTTP/2，7.3 不成立（转查 7.4 第 2 条）；若是 **`http/1.1`** → 7.3 成立。
4. 服务端侧确认首帧是否秒到（WebSocket 不能用 `curl` 直连，得发升级请求）：

   ```bash
   node -e 'const w=new WebSocket("ws://host:8080/api/stream?code=X&token=Y");
     w.onmessage=e=>{console.log("首帧:",JSON.parse(e.data).t);process.exit(0)};'
   ```

### 7.6 修复清单（按性价比排序）

| # | 修复 | 解决 | 成本 |
| --- | --- | --- | --- |
| 1 | ~~**SSE 改 WebSocket**~~ **已完成**；根治 6 连接仍需**给静态资源开独立端口/域名**（origin 隔离）或上 HTTP/2 | P0 根因 | 已完成（`js/ws.js` + `server.js` + `js/net.js`）；剩余项 = 低 |
| 2 | **上 TLS + HTTP/2**（`http2.createSecureServer` 或 Nginx `http2 on;`）→ 7 个资源在 1 条连接上多路复用 | P0 根因 + P1 第 2 条 | 低（证书 + 反代配置） |
| 3 | **开启 gzip**（`zlib.createGzip`，约 10 行；或 Nginx `gzip on`）+ 静态资源改 `Cache-Control: public, max-age=300` + ETag/304 | P1 第 2 条；**带宽直接降 6 倍**（第 8 章的成本关键） | 极低 |
| 4 | **去掉 `server.js:313` 的重复广播**（改为仅当 `act()` 内部未触发 `_changed()` 时兜底） | P1 第 3 条 | 极低（几行） |
| 5 | **快照序列化缓存**：按 `seq + 观看者类型` 缓存 `JSON.stringify` 结果，看客共享一份 | P2 第 5 条 | 低 |
| 6 | `recordList()` 改异步 / 进程启动时预热；`/api/records` 分页 | P2 第 6 条 | 低 |
| 7 | ~~`onClose` 只挂一个事件源~~ **已完成**（WS 路径单回调 + `closed` 幂等标志） | P2 第 7 条 | 已完成 |
| 8 | 反代配置核对：`proxy_buffering off`、`proxy_read_timeout 1h`、`Connection ""` | P1 第 4 条 | 极低 |

---

## 8. 2000 人同时在线：容量测算与云配置

### 8.1 负载模型（全部来自实测）

| 参数 | 托管满速（上限） | 真人节奏（每手 4–8 s） |
| --- | ---: | ---: |
| 每房广播帧率 | 13 帧/s | ≈ 2–3 帧/s |
| 单帧体积（中位） | 8,895 B | 8,895 B |
| 单连接下行 | **85.8 Kbit/s** | **≈ 12–20 Kbit/s** |
| gzip 后单连接 | ≈ **14 Kbit/s**（JSON 压缩率约 6×） | ≈ **2–3 Kbit/s** |

**2000 并发的换算**（按 4 坐 + 1 看 ≈ 5 人/房 → **约 400 房**）：

| 项 | 托管满速·无压缩 | 真人·无压缩 | 托管满速·**gzip** | 真人·**gzip** |
| --- | ---: | ---: | ---: | ---: |
| **总下行带宽** | **172 Mbps** | 30 Mbps | **≈ 30 Mbps** | **≈ 5 Mbps** |
| 月流量（7×24 峰值） | 55 TB | 9.7 TB | 9.7 TB | 1.6 TB |
| 按流量费（0.8 元/GB） | 44,000 元/月 | 7,760 元/月 | 7,760 元/月 | **1,300 元/月** |

> 🔑 **带宽是绝对的成本主项，gzip 是决定性杠杆**（省 6 倍）。第 3 章的修复清单 #3 必须做。

**计算 / 内存（来自负载阶梯外推）：**

| 指标 | 720 连接实测 | 2000 连接外推 |
| --- | ---: | ---: |
| 事件循环占用 | p95 6 ms / 20 ms 间隔 ≈ **30% 单核** | ≈ **80–90% 单核** ⚠️ |
| `/index.html` p95 | 73 ms | 150–300 ms ⚠️ |
| RSS | 109 MB | ≈ **250–350 MB**（含 400 房间状态 + 记录缓存） |
| 每局记录 | 12.6 KB | 400 房 × 50 局/天 ≈ **2.5 GB/天** |

**结论：单进程在 2000 并发下接近单核饱和 —— 单核是硬顶，必须扩容或多进程分片。**

### 8.2 最低配置推导

| 维度 | 最低要求 | 推荐 | 理由 |
| --- | --- | --- | --- |
| **CPU** | **4 vCPU** | 4–8 vCPU | 单核跑 2000 条长连接已 80–90%，必须留出静态服务、gzip、落盘、GC 的余量 |
| **内存** | **8 GB** | 8–16 GB | 实测 720 连接 109 MB；2000 连接 ≈ 300 MB + Node 默认堆 + 记录缓存 + 压缩缓冲 |
| **带宽** | **gzip 后 30 Mbps**（固定）或按流量限速 100 Mbps | 50 Mbps 固定 | 见 8.1；**不开 gzip 就要 170 Mbps，成本不可接受** |
| **磁盘** | 100 GB ESSD | 100–200 GB | 记录 ~2.5 GB/天，需留 1–2 个月 |
| **系统** | Alibaba Cloud Linux / Tencent Linux | 同左 | 内核网络栈调优（`somaxconn`、`net.ipv4.tcp_tw_reuse`） |
| **前置** | Nginx/Caddy：TLS + **HTTP/2** + gzip + `proxy_buffering off` | 同左 | 见第 7 章修复 #2/#3/#8 |

### 8.3 阿里云：最低配置与费用

> 价格为 **2026 年 11–12 月官网公开活动价/目录价**，新用户/企业实名条件不同，**下单前以官网实时价为准**。

| 方案 | 规格 | 带宽 / 盘 | 价格 | 能撑多少 | 评价 |
| --- | --- | --- | --- | --- | --- |
| **A. 最低可跑（试运行）** | 轻量应用服务器 **2 核 4 G** | 200 Mbps **峰值** / 50 GB SSD | **379 元/年**（新用户首单）；常价 **70 元/月** | **500–700 并发** | 便宜，但**峰值带宽不等于保底**、有月流量包上限；**撑不住 2000** |
| **B. 2000 并发·最低生产** | ECS 通用算力型 **u1 4 核 8 G**（`ecs.u1-c1m2.2xlarge` 级） | 按流量 **0.8 元/GB**（限速 100 Mbps）/ 100 GB ESSD | 目录价约 **337 元/月**（4核8G 级别）；活动价视促销 **约 199–449 元/月** + 流量费 | **2000 并发（gzip 后）** | ✅ **推荐的最低生产档** |
| **C. 2000 并发·稳妥** | **2 × ECS u1 2 核 4 G** + 负载均衡 SLB | 按流量 / 80 GB × 2 | 2 × **199 元/年**（u1 活动价，企业实名）+ SLB 约 **1,000 元/年** 量级 | 2000 并发，**可水平扩展** | 需按房名做一致性哈希分片（见 6.2-⑥） |
| D. 参考·单核档 | ECS 经济型 e **2 核 2 G** | 5 M 固定 / 40 GB | **99 元/年** | < 300 并发 | 只够开发联调 |

**阿里云带宽计费参考（决定成本）：**

| 计费方式 | 价格 |
| --- | --- |
| 固定带宽包月 | 1 M = 23 元/月、2 M = 46、3 M = 71、5 M = 125、**≥6 M 每 M = 80 元/月**（→ 50 M = **4,000 元/月**，太贵，不推荐） |
| 按量·固定带宽 | 1–5 M：0.0625 元/小时/M；≥6 M：0.25 元/小时/M |
| **按使用流量** | **0.8 元/GB**（中国大陆）✅ **本应用选这个** |

> **阿里云建议组合**：**ECS u1 4 核 8 G + 按使用流量计费（限速 100 Mbps）+ 100 GB ESSD + Nginx(gzip + HTTP/2)**
> → **约 337 元/月（计算）+ 1,300–7,800 元/月（流量，取决于真人/托管比例与是否 gzip）**。
> 若只按「真人节奏 + gzip」估，**总成本约 1,700 元/月**。

### 8.4 腾讯云：最低配置与费用

> 同样为 2026 年 11–12 月公开价，以官网为准。

| 方案 | 规格 | 带宽 / 盘 / 流量 | 价格 | 能撑多少 | 评价 |
| --- | --- | --- | --- | --- | --- |
| **A. 最低可跑（试运行）** | 轻量应用服务器 **2 核 4 G** | 5 M / 60 GB SSD / **500 GB 月流量** | **188 元/年** | **300–500 并发** | 500 GB 流量对 2000 并发远远不够（见 8.1） |
| **A′. 性价比锁价** | 轻量 **2 核 4 G** | 6 M / 70 GB / 600 GB | **528 元/3 年**（年均 176 元） | 同上 | 3 年锁价，适合长期低负载 |
| **B. 2000 并发·最低生产** | CVM 标准型 **S6 / 4 核 8 G** | 按使用流量 **0.8 元/GB**（限速 100 Mbps）/ 100 GB SSD | 包月参考：2 核 4 G `S6.MEDIUM4` = **174 元/月**（包年 1,336 元、3 年 2,443 元）；**4 核 8 G 约 300–350 元/月** | **2000 并发（gzip 后）** | ✅ **推荐的最低生产档**；CVM 有 **1 年 6.4 折 / 3 年 3.9 折** |
| **C. 2000 并发·稳妥** | **2 × CVM 2 核 4 G** + CLB 负载均衡 | 按流量 / 60 GB × 2 | 2 × **174 元/月** + CLB 约 **400–800 元/年** | 2000 并发，可扩展 | 同样需要房间分片 |
| D. 轻量大档（介于两者之间） | 轻量通用型进阶 **2 核 4 G** | 7 M / 100 GB / **1,000 GB 月流量** | **100 元/月**（1,020 元/年） | 500–700 并发 | 仍是流量包，撑不住 2000 |

**腾讯云计费参考：**

| 计费方式 | 价格 |
| --- | --- |
| 轻量超额流量 | **0.8 元/GB** |
| CVM 按使用流量 | **0.8 元/GB**（国内） |
| CVM 按量（小时） | `S6.MEDIUM4` 2 核 4 G = **0.31 元/小时** |
| CVM 折扣 | 包年 6.4 折、3 年 3.9 折 |

> **腾讯云建议组合**：**CVM 标准型 S6 4 核 8 G + 按使用流量（限速 100 Mbps）+ 100 GB SSD + Nginx(gzip + HTTP/2)**
> → **约 300–350 元/月（计算）+ 1,300–7,800 元/月（流量）**，**真人节奏 + gzip ≈ 1,650 元/月**。

### 8.5 两家横向对比与选型建议

| 维度 | 阿里云 | 腾讯云 |
| --- | --- | --- |
| 最低「跑得动」 | 轻量 2 核 4 G **379 元/年** | 轻量 2 核 4 G **188 元/年**（或 528 元/3 年） |
| 2000 并发最低生产 | ECS u1 **4 核 8 G** ≈ **337 元/月** + 流量 | CVM S6 **4 核 8 G** ≈ **300–350 元/月** + 流量 |
| 按流量单价 | 0.8 元/GB | 0.8 元/GB（**持平**） |
| 固定带宽 | ≥6 M 后 **80 元/月/M**（贵） | 类似量级 |
| 轻量流量包 | 200 M 峰值但有月流量额度 | 500–2,000 GB 月流量，超额 0.8 元/GB |
| 长期锁价 | u1 5 年付月均可低至 ~39 元/月（2 核 4 G） | 3 年 3.9 折 |

**选型建议**：

1. **预算敏感 / 先上线**：任一云的 **轻量 2 核 4 G（188–379 元/年）** —— 但**明确告知只能撑 500–700 并发**，且月流量包会先于 CPU 见底。
2. **真正要满足 2000 并发**：**4 核 8 G + 按使用流量 + 必须开 gzip**，两家**计算价格几乎一样**（300–340 元/月），**按生态/已有账号选**即可。
3. **要留扩展余地**：**2 × 2 核 4 G + 负载均衡 + 房间码一致性哈希分片**（服务端改造见 6.2-⑥），比单台 8 核更抗故障。
4. **无论选谁，都要先做**：gzip（省 6 倍流量费）、HTTP/2（解掉第 7 章的卡死）、去掉重复广播（省 2 倍 CPU 与流量）—— 这三项是**免费的**，做完之后 2000 并发的配置要求还能再降一档（**2 核 4 G 单机可能就够**）。

### 8.6 成本优化杠杆（做完能省多少）

| 杠杆 | 效果 | 成本 |
| --- | --- | --- |
| **gzip/br 压缩** | 下行 **÷6**（172 → 30 Mbps；流量费 44,000 → 7,760 元/月） | 免费（~10 行或 Nginx 配置） |
| **去掉重复广播** | CPU 与下行 **÷2** | 免费（几行） |
| **快照序列化缓存 + 看客共享** | CPU **÷1.5–2**（多看客时更明显） | 免费（低） |
| **HTTP/2 + 静态缓存** | 首屏 7 请求 → 1 连接多路复用；重复访问 0 下载 | 免费（证书 + 配置） |
| **房间分片多进程** | 单核硬顶解除，2 核即可扛 2000 | 低（一次性改造） |
| **`recordList` 异步 + 分页** | 消除周期性事件循环阻塞 | 免费 |

---

## 9. 风险与技术债清单

| 优先级 | 项 | 位置 | 影响 | 建议 |
| --- | --- | --- | --- | --- |
| **P0** | HTTP/1.1 无压缩、无缓存、7 请求 + **常驻长连接** | `server.js` | 同浏览器多开时**新页面打不开** | 上 TLS/HTTP/2 + gzip + `max-age`（**WebSocket 改造已完成，但 6 连接配额问题仍在**） |
| **P0** | 单进程单核硬顶 | 全局 | 2000 并发时事件循环饱和 | 房间分片多进程 + Redis pub/sub |
| **P1** | 一次动作广播两次 | `server.js` 的 `onStateChange` 注册处 + action 处理 | CPU、带宽 **×2** | 只保留 `_changed()` 一处，`act` 兜底 |
| **P1** | `Cache-Control: no-store` 全静态资源 | `server.js` 静态服务 | 每次开页 332 KB 全量重下 | 改 `public, max-age=300` + ETag/304 |
| **P1** | `app.js` 3,166 行 God file | `js/app.js` | 迁移与维护的最大风险点 | 按 `state / selectors / views` 三层拆分 |
| **P1** | 双驱动两份阶段机实现 | `app.js` vs `table.js` | 行为漂移风险（靠测试兜底） | 保留，但把「阶段机」抽成共享的纯函数模块 |
| **P2** | 每连接单独 `JSON.stringify` | `server.js` 的 `broadcast()` | CPU 随连接数线性放大 | 按 `seq + 观看者类型` 缓存 |
| **P2** | `recordList()` 同步读盘 | `table.js` | 一局结束瞬间阻塞事件循环 | 改异步 / 预热 / 分页 |
| ~~P2~~ ✅ | ~~`onClose` 双事件源~~ | ~~`server.js`~~ | **已修**：WS 单回调 + `closed` 幂等 | — |
| **P2** | `/api/records` 全量返回 | `server.js` | 局数多时响应膨胀（12.6 KB/局） | 分页或按 `since=` 增量 |
| **P2** | 快照含 `record`（整局 log）与 `roundLog` | `table.js` | 快照体积随局长单调增长 | 拆成「高频小快照 + 低频详情」两段 |
| **P2** | **反代必须透传 WebSocket 升级头** | 部署配置 | 缺 `proxy_http_version 1.1` + `Upgrade`/`Connection` → 握手直接失败 | nginx 见 6.2-① 的表格 |
| **P3** | 离线 FTS 不可用，聚类无语义命名 | GitNexus | 只能做结构分析 | 联网后 `gitnexus analyze --repair-fts` 重跑 |

---

## 10. 附录：实测数据与复现命令

### 10.1 环境

- Node v24.22.0 · Linux x86_64 · 本机回环（127.0.0.1）
- 服务端启动：`PORT=<p> node shuangsheng/server.js`
- 默认延迟：`BOT_DELAY_MS=420`、`PLAY_DELAY_MS=300`、`TRICK=2000`、`ABSENT_GRACE=8000`、`HEARTBEAT=25000`

### 10.2 压测脚本

| 脚本 | 用途 |
| --- | --- |
| `/tmp/opencode/bench.js` | 单房间 4 → 7 条长连接的静态接口延迟与首帧快照（**采自 SSE 版本**） |
| `/tmp/opencode/bench2.js` | 房间数阶梯（5/15/40/80 房）的延迟、事件循环抖动、RSS |
| `/tmp/opencode/bench3.js` | **单房间广播帧率与单连接下行字节数**（带宽测算的来源；**采自 SSE 版本**，WebSocket 换帧头后需重测） |

复现：

```bash
cd /home/c/deep/work/shuangsheng

# 广播速率与带宽（SSE 时代的数据；改 WebSocket 后要重跑一次核对帧头开销）
PORT=8151 node server.js & sleep 1.2
node /tmp/opencode/bench3.js 8151 9

# 负载阶梯
PORT=8143 node server.js & sleep 1.2
node /tmp/opencode/bench2.js 8143 40 4

# WebSocket 首帧与心跳（改造后新增的最小验证）
PORT=8152 node server.js & sleep 1.2
node -e 'const B="http://127.0.0.1:8152";
  (async()=>{const r=await (await fetch(B+"/api/room",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"})).json();
    const j=await (await fetch(B+"/api/join",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({code:r.code,name:"阿东"})})).json();
    const w=new WebSocket("ws://127.0.0.1:8152/api/stream?code="+encodeURIComponent(r.code)+"&token="+j.token);
    w.onmessage=e=>{console.log("首帧:",JSON.parse(e.data).t);process.exit(0)};})()'
```

### 10.3 GitNexus 复现

```bash
cd /home/c/deep/work/shuangsheng
node .gitnexus/run.cjs status                 # 索引是否最新
node .gitnexus/run.cjs check --repo .         # 循环依赖 / 孤立组件
node .gitnexus/run.cjs cypher \
  "MATCH (f:File) OPTIONAL MATCH (f)-[]-(s) \
   RETURN f.filePath AS p, count(s) AS links ORDER BY links DESC"
node .gitnexus/run.cjs impact "<symbol>" --direction upstream --repo .   # 改动前必做
node .gitnexus/run.cjs detect-changes --scope all --repo .              # 提交前必做
```

### 10.4 测试基线

```bash
cd /home/c/deep/work/shuangsheng
node test/rules.js && node test/smoke.js && node test/auto.js && node test/server.js
NODE_PATH=/tmp/opencode/jt/node_modules node test/dom.js
NODE_PATH=/tmp/opencode/jt/node_modules node test/online.js
# SSE 时代基线：rules / smoke / auto PASSED · server 193/0 · dom 482/0 · online 148/0
# WebSocket 改造后：rules / smoke / auto PASSED · server 199/0 · dom 482/0 · online 148/0
#   （dom 偶尔报 481 是 test/dom.js:1083 的条件断言「抠底时显示倍数 ×N」按牌局结果跳过，非回归）
```

**改造后新增的覆盖**：`server` 多出 6 条断言 —— 普通 GET `/api/stream` → **426**、错误令牌 / 不存在房间的 **WS 握手被拒**、`hello` 带房间名与令牌、**僵尸连接（不回 pong）在 2~3 个心跳周期内被掐**、**老实回 pong 的连接扛过 4 个心跳周期**。

> 索引提示：本次改动新增了 `js/ws.js` 并改写了 `server.js` / `js/net.js` / `test/*`，GitNexus 索引**需要重跑** `node .gitnexus/run.cjs analyze --index-only` 才能反映最新依赖图。

---

*报告完。第 7 章的根因推断标注为「推断」：服务端已被实测排除，客户端连接池假设**需按 7.5 的 DevTools 步骤在真实复现环境里做最后确认**。*
*交付后已完成 **SSE → WebSocket** 改造（`js/ws.js` 手写 RFC 6455 + `server.js` 升级/心跳 + `js/net.js` 客户端），本报告的传输层相关章节已同步更新；改造**没有**消除第 7 章的 6 连接配额问题，根治仍需 HTTP/2 或独立静态域名。*
