# 双升扑克（tractor-poker）应用架构与部署指南

| 项目 | 内容 |
| --- | --- |
| 文档编号 | SS-ARCH-001 |
| 版本 | v3.1 |
| 编制日期 | 2026-12-30 |
| 对应代码基线 | `tractor-poker` 仓库 `main` 分支当前实现（2026-12-30） |
| 技术形态 | 零构建静态前端 + 零 npm 运行时依赖的 Node.js 服务端 |
| 对应需求 | [`REQUIREMENTS.md`](./REQUIREMENTS.md) |
| 相关文档 | [`README.md`](../README.md)、[`USER_GUIDE.md`](./USER_GUIDE.md)、[`REQUIREMENTS.md`](./REQUIREMENTS.md)、[`DETAILED_DESIGN.md`](./DETAILED_DESIGN.md)、[`ADR 索引`](./adr/README.md)、[`TEST_PLAN.md`](./TEST_PLAN.md)、[`OPERATIONS.md`](./OPERATIONS.md) |

本文档是当前架构与概要设计的统一基线，描述项目的设计目标、系统上下文、模块边界、运行流程、在线协议、数据模型、前端交互与界面约束、质量属性，以及在阿里云上使用 **Nginx（HTTPS）反向代理 Node.js `server.js`** 的部署架构。原 `HIGH_LEVEL_DESIGN.md` 已合并入本文档；字段级算法、数据结构与协议示例见 [`DETAILED_DESIGN.md`](./DETAILED_DESIGN.md)，玩家操作说明见 [`USER_GUIDE.md`](./USER_GUIDE.md)。

---

## 目录

1. [系统概览](#1-系统概览)
2. [模块与分层](#2-模块与分层)
3. [运行模型与状态机](#3-运行模型与状态机)
4. [在线协议与数据模型](#4-在线协议与数据模型)
5. [前端架构、交互与界面设计](#5-前端架构交互与界面设计)
6. [领域核心：规则、机器人与评估](#6-领域核心规则机器人与评估)
7. [持久化、安全边界、质量属性与已知限制](#7-持久化安全边界质量属性与已知限制)
8. [部署架构：阿里云 + Nginx HTTPS 反向代理](#8-部署架构阿里云--nginx-https-反向代理)
9. [测试与质量保障](#9-测试与质量保障)
10. [关键架构演进摘要](#10-关键架构演进摘要)
11. [需求到设计追踪](#11-需求到设计追踪)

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

### 1.4 设计目标与原则

设计目标：

1. **规则一致**：单机、双人同屏与在线多人共用同一套规则引擎，避免规则分叉。
2. **零构建零依赖**：前端无需打包、无需运行时 npm 包；服务端仅使用 Node.js 内置模块；降低部署和长期维护成本。
3. **在线服务端权威**：在线牌局的阶段推进、隐藏信息、机器人与托管全部由服务端负责，客户端只发送动作意图。
4. **稳定联网体验**：使用单条 WebSocket 长连接推送状态，具备心跳保活、自动重连、掉线接管与同名回座。
5. **同页多端适配**：同一 HTML/CSS/JS 页面覆盖桌面与手机，通过响应式布局、字号、叠放、全屏和触控交互适配。
6. **可部署可运维**：提供 Nginx HTTPS/WSS 模板、主题欢迎页、环境变量开关与文件化记录，支持小规模生产部署。

设计约束：

- 零构建、零运行时 npm 依赖（`test/dom.js`、`test/online.js` 可选依赖 `jsdom`；仓库根的 `package.json` 仅用于测试/开发工具，不进入运行时）。
- 现有 UMD 全局命名（`ShuangShengEngine`、`ShuangShengBots`、`ShuangShengNaming`）保持不变，兼容浏览器与 Node 双环境。
- 在线房间仅驻留单 Node 进程内存；不引入数据库。
- 规则为简化但忠实的双升变体（不支持甩牌、严格拖拉机逐对匹配等）。
- 当前无账号体系；安全边界依赖令牌、快照脱敏与部署层屏蔽。
- 默认使用中文界面；兼容现代浏览器，服务端要求 Node.js 20 LTS+（开发实测 Node 26）。

关键设计原则：

| 原则 | 落地方式 |
| --- | --- |
| 单一事实源 | 规则集中在 `js/engine.js`；机器人/评估集中在 `js/bots.js`；在线房间状态只在 `Table`；快照只在 `Table.snapshot(token)` 裁剪。 |
| 显式边界 | 领域模块纯逻辑、无 DOM 依赖；`net.js` 只负责搬运与门面；`app.js` 负责渲染与本地/在线编排；`table.js` 不直接操作 HTTP/WS。 |
| 推送与动作分离 | 下行用 WebSocket 推送状态；上行统一用 HTTP JSON 动作；避免在 WS 上实现复杂双向业务协议。 |
| 渐进降级 | 推送失败有手动拉取 `/api/state`；自动重连失败可手动重连；刷新时先渲染本地缓存快照；无 `dvh`/全屏时回退。 |
| 纵深防御 | 服务端鉴权 + 动作校验 + 快照脱敏；静态路径规范化防穿越；Nginx 再屏蔽源码/数据/测试目录并避免日志记录 token。 |

### 1.5 系统上下文与边界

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

| 边界 | 说明 |
| --- | --- |
| 浏览器 ↔ 服务端 | JSON over HTTP 与 RFC 6455 WebSocket；令牌作为身份凭证；房间名公开可分享。 |
| 服务端 ↔ 磁盘 | 同步写入单局记录 JSON；活跃房间不落盘；启动时创建数据目录。 |
| 浏览器 ↔ 本地存储 | `localStorage` 保存设置/快照缓存，`sessionStorage` 保存房间会话。 |
| Nginx ↔ Node | 仅反向代理本机 `127.0.0.1:8080`（或 `NODE_HOST:NODE_PORT`）；静态欢迎页由 Nginx 直接返回；屏蔽敏感路径。 |

### 1.6 关键架构决策记录（ADR）

关键架构决策以 ADR 形式记录在 [`doc/adr/`](./adr/README.md)，本文档描述现状，ADR 记录决策背景与权衡：

| ADR | 决策 |
| --- | --- |
| [ADR-0001](./adr/0001-zero-build-static-frontend.md) | 零构建静态前端与零运行时 npm 依赖 |
| [ADR-0002](./adr/0002-shared-umd-domain.md) | 共享领域层采用 UMD，单机与在线共用规则引擎 |
| [ADR-0003](./adr/0003-server-authoritative-ws-http.md) | 服务端权威 + 零依赖 WebSocket 推送 + HTTP 动作上行 |
| [ADR-0004](./adr/0004-in-memory-rooms-json-records.md) | 内存房间 + JSON 文件记录，不引入数据库 |
| [ADR-0005](./adr/0005-orthogonal-deploy-unified-nginx.md) | 四维正交部署配置与统一 Nginx 模板 |
| [ADR-0006](./adr/0006-health-game-notice-component.md) | 健康游戏忠告作为首屏公共组件 |
| [ADR-0007](./adr/0007-gitnexus-optional-and-agents-policy.md) | GitNexus 作为可选本地工具，禁止改写 `AGENTS.md` / `CLAUDE.md` |
| [ADR-0008](./adr/0008-documentation-structure.md) | 文档分层与单一正本：架构合并概要设计、README 只做入口 |
| [ADR-0009](./adr/0009-source-preparation-and-manifest.md) | 源码准备与部署解耦、环境×版本策略矩阵、`source-manifest.env` 锁定与 GitHub 镜像兜底 |

---

## 2. 模块与分层

### 2.1 目录与职责

| 层 | 文件 | 职责 | 主要依赖 |
| --- | --- | --- | --- |
| 页面骨架 | `index.html` | DOM 结构、弹窗、图标元信息、首屏健康忠告静态遮罩与脚本装载 | `css/style.css`、`css/health-notice.css`、`js/*.js` |
| 样式 | `css/style.css` | 三栏布局、响应式断点、手机适配、牌面/叠牌/弹窗样式 | — |
| 健康忠告 | `js/health-notice.js`、`css/health-notice.css` | 每次打开/刷新/BFCache 恢复展示 2 秒全屏忠告、真实输入拦截、可见性暂停/恢复、焦点管理；不使用持久化 | 浏览器 DOM |
| 领域层（双端同源） | `js/engine.js` | 牌堆、发牌、定主资格与组合、牌型判定、跟牌、计分、升级、记牌、评估、发牌牌风、理牌、`Round` | 无 |
| 领域层 | `js/bots.js` | 三档难度的定主/扣牌/出牌决策，6 种托管策略与出牌评估 | `engine.js` |
| 领域层 | `js/naming.js` | 房名吉庆字、玩家文雅词取名（纯函数，UMD） | 无 |
| 客户端传输 | `js/net.js` | REST 请求、WebSocket 连接、指数退避重连、快照缓存、快照→`Round` 只读门面 | `engine.js` |
| 服务端对局 | `js/table.js` | 房间状态机（大厅→定主→扣底→出牌→结算→下一局）、座位/看客、机器人/托管、定时器、落盘、快照脱敏 | `engine.js`、`bots.js`、`naming.js`、Node `fs`/`path` |
| 服务端 WebSocket | `js/ws.js` | 零依赖 RFC 6455：握手、帧编解码、掩码、分片、ping/pong、close、1MB 消息上限 | Node `crypto` |
| 服务端入口 | `server.js` | HTTP 静态服务、REST API、WS 升级与广播、心跳、房间清理定时器、gzip/ETag/缓存头 | `table.js`、`ws.js`、`naming.js` |
| 客户端应用 | `js/app.js` | 单机流程驱动、在线编排、所有 UI 渲染与交互、布局测量、本地设置、全屏/字号/移动端逻辑 | 浏览器 DOM、`engine.js`、`bots.js`、`naming.js`、`net.js` |
| 欢迎页 | `dep/welcome.html` | 主题/topic 品牌欢迎页、链接滑动框、双升扑克 `/play/poker` 入口与备案占位 | 无（纯静态） |
| 部署模板与库 | `dep/nginx.conf.tmpl`、`dep/lib/*.sh`、`dep/*.sh`、`dep/tls-cert.sh` | 唯一模板渲染 single/split、公共校验/渲染/源码清单/验收库、操作机源码准备与部署驱动、system 分权初始化与发布、user 全流程、证书维护 | Bash、Nginx、Git/curl、OpenSSL/Certbot（部署机） |
| 测试与开发工具 | `test/`、`test/deploy/`、`e2e/`、`package.json`、`playwright.config.js` | 规则/冒烟/托管/健康忠告/服务端/DOM/在线测试、文档链接、部署脚本测试、Playwright 浏览器端到端与开发脚本 | Node.js、Bash、`jsdom`、`@playwright/test`（仅开发/CI） |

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
- `table.js` 不感知 HTTP/WS；它只暴露 `Table` 方法、快照与记录接口，由 `server.js` 编排传输层。
- `net.js` 不负责渲染；`app.js` 通过 `Net.buildFacade(snap)` 使用与 `Round` 同形的只读对象，渲染路径单机/在线复用。
- `server.js` 被 `require` 用于测试时不自动监听端口（仅在 `require.main === module` 时 `listen`），便于测试注入。

### 2.3 分层视图

```text
┌─────────────────────────────────────────────────────────────────────┐
│ 表现层（浏览器）                                                      │
│   index.html + css/style.css + js/app.js                             │
│   顶栏 / 状态条 / 三栏牌桌 / 手牌区 / 弹窗 / 响应式与交互编排             │
├─────────────────────────────────────────────────────────────────────┤
│ 客户端通信层（浏览器）                                                │
│   js/net.js：fetch REST、WebSocket 连接与重连、会话/快照缓存、只读门面    │
├─────────────────────────────────────────────────────────────────────┤
│ 首屏公共组件（浏览器）                                                │
│   css/health-notice.css + js/health-notice.js：健康游戏忠告遮罩与计时    │
├─────────────────────────────────────────────────────────────────────┤
│ 共享领域层（浏览器 & Node 共用，UMD）                                  │
│   js/engine.js（规则引擎/Round） js/bots.js（机器人与评估）              │
│   js/naming.js（房名/玩家文雅词取名）                                   │
├─────────────────────────────────────────────────────────────────────┤
│ 在线运行时层（Node）                                                  │
│   js/table.js（房间状态机/托管/落盘/快照脱敏）                           │
│   js/ws.js（零依赖 RFC 6455 握手、帧编解码、心跳）                       │
├─────────────────────────────────────────────────────────────────────┤
│ 宿主服务层（Node）                                                    │
│   server.js：静态资源服务 + REST API + WS 升级/广播 + 房间回收 + 配置     │
├─────────────────────────────────────────────────────────────────────┤
│ 数据层                                                               │
│   进程内存 rooms/streams + SS_DATA/<房间名>/round-NNN.json             │
│   浏览器 localStorage / sessionStorage                               │
└─────────────────────────────────────────────────────────────────────┘
```

部署与交付资产：`dep/nginx.conf.tmpl`（唯一统一模板，渲染 single/split）、`dep/lib/{common.sh,nginx-render.sh,source.sh,verify.sh}`、`dep/local-user-source.sh`（源码准备与 manifest 生成）、`dep/local-user-deploy.sh`（校验/上传/分派）、`dep/ecs-root-setup.sh`、`dep/ecs-user-deploy.sh`、`dep/ecs-only-user-deploy.sh`、`dep/tls-cert.sh`、`dep/welcome.html`（品牌欢迎页）、`css/health-notice.css` + `js/health-notice.js`（首屏健康忠告公共组件）。质量资产：`test/`（Node/jsdom/部署脚本/文档链接）、`e2e/`（Playwright 真实浏览器）与 `doc/`。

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

### 3.5 关键流程概览

**单机 / 双人同屏**：

1. `app.js` 读取 `localStorage['ss-settings']`、绑定事件并创建本地 `Round`（洗牌、发牌、应用牌风）。
2. 定主阶段由 `app.js` 驱动两阶段：定主思考倒计时与提前行动；思考结束后机器人/托管优先，真人按序弹窗；结束后确定庄家与底牌是否暗置。
3. 扣底阶段：有人定主则庄家取 8 张并扣 8 张（真人弹窗或机器人策略）；无人定主则底牌全程暗置，跳过取/扣。
4. 出牌循环：机器人/托管延迟后自动选择合法牌；真人在操作栏选牌提交；`Round.play` 校验合法性并推进，轮次完成后按展示时长停留并收分。
5. 结算：`scoringResult` + `advanceRound` + `checkGameOver`；显示结算/统计并支持回顾、下一局或新比赛。全过程牌局状态只在页面内存，设置与统计通过本地存储持久化。

**在线开桌、落座与对局**：

1. 玩家通过 `POST /api/room` 或 `POST /api/join` 获取 `{code, token, seat, spectator, phase}` 并保存到 `sessionStorage['ss-room']`。
2. 客户端连接 `GET /api/stream?code=&token=`（HTTPS 下自动 `wss://`），服务端鉴权后推送 `hello` 与首帧 `state`；客户端缓存快照并渲染。
3. 落座、换位、转看客、房主设置、开始、定主、扣底、出牌、托管与下一局统一经 `POST /api/action` 提交，由 `Table.act()` 校验阶段/权限/牌权并推进状态机。
4. 每次变更 `_changed()` 递增 `seq`，`broadcastSoon()` 合并广播；每条连接按自身 `token` 裁剪并序列化快照，同一 `seq` 不重复推送。
5. 每局结束服务端同步写入 `SS_DATA/<房间名>/round-NNN.json`，结算快照仍经 WebSocket 推送；客户端通过 `/api/records`、`/api/record` 读取回顾。

**断线、宽限与同名回座**：

1. WebSocket 断开或牌局中主动离开时，服务端只标记 `connected=false`、记录 `lastSeen` 并保留座位，安排 `absentGraceMs + 100ms` 后重新 `_pump()`。
2. 客户端按 `1000 * 2^retry`（上限 15 秒）自动重试最多 5 次；失败后状态条显示“点击重连”，点击触发 `Net.reconnect()`。
3. 宽限期内重连成功则恢复连接并继续；超过 `SS_ABSENT_GRACE_MS`（默认 8000ms）后该座位由机器人/托管接管，牌局不中断。
4. 以同名再次加入时，服务端查找“非机器人、`connected=false`、同名”的座位，作废旧令牌、签发新令牌并交还座位，随后 `_pump()` 恢复其出牌权。
5. 页面刷新先读取 `sessionStorage` 会话与 `localStorage['ss-cache:last']` 缓存快照首屏渲染，再重建 WebSocket 并以 `/api/state` 兜底。看客掉线超过 5 分钟由服务端清理；大厅阶段主动退出会释放座位并删除令牌。

完整的 Table 生命周期、房间回收与记录持久化见 [§7.1](#71-持久化与房间生命周期)。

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

## 5. 前端架构、交互与界面设计

### 5.1 应用状态与渲染

`js/app.js` 负责：

- 本地 `G` 状态（设置、当前局、统计、托管、在线会话、布局测量状态）；
- 所有 DOM 渲染与事件绑定：牌桌、手牌、状态条、顶栏、设置、规则、统计、定主、扣底、回顾、记牌、前几轮出牌、在线弹窗与落座大厅；
- 单机阶段机与双人同屏流程；
- 在线模式适配：将 `net.js` 的快照门面接入同一套渲染逻辑；
- 响应式测量与布局契约（统一布局判定 `computeLayout` / `detectLayout` / `layoutInfo` / `refreshLayoutMode`、`layoutStatusbar`、`layoutPevBar`、`layoutHands`、`layoutSpecHands`、`layoutMobilePortrait`、`layoutPhoneLandscape`、`syncRailToggle`、`syncEvalToggle` 等），以及键鼠交互（全局 `Esc` 关闭抽屉/非阻断弹窗、`F` 切换全屏）。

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
- **PC（`body[data-layout="pc"]`）**：`body` 使用 CSS Grid 三行（应用栏 / 主体 / 手牌带），顶栏与状态条以 `grid-template-areas: "topbar status"` 合并为单行应用栏，不改 DOM；`.board` 恢复左栏 + 牌桌 + 右栏三列，左右信息栏各自可滚；L0 完整档保留完整出牌评估，L1 紧凑档（`w ≤1199` 或 `h <700`）手牌 52×74、面板与间距收紧但三栏与完整评估仍在。
- **PAD 横屏（`pad-landscape`）**：`.board` 两列网格（可收起左侧「对局信息」窄栏 + 三乘三牌桌），`.side-right` 隐藏；body 级 `#btnRailToggle`（固定定位在状态带下沿左侧）切换 `body.rail-collapsed`；评估复用「推荐▾」+ `body.eval-open` 展开为贴底横条（限高内部可滚）。
- **PAD 竖屏（`pad-portrait`）**：无左右侧栏；`.board` 纵向排布，三乘三牌桌约 `52dvh`，底部手牌 58×83；`.hand-dock` 相对定位，`.actionbar` 绝对定位悬浮在牌桌右下角。
- 弹窗使用 `--topbar-h` 从顶栏下方开始覆盖，顶栏保持可见可点。

### 5.3 状态条与出牌评估栏

- 状态条药丸顺序固定为：
  `chipRound → chipTrump → chipLevel → chipDefending → chipPhase → chipRoom → chipTurn → chipAuto → chipCounter → chipRecentTop → chipScore`。
- 宽度不足时自动切换缩减版，如 `第 3 局 → 局3`、`主牌 ♠ 黑桃 → 主♠`、`记牌 · 已出 18/108 → 记18/108`、`前几轮出牌 · 2 轮 → 前2轮`、`得分 0 : 5 → 分0:5`。
- 出牌评估与操作栏共用 `.pev-bar`，按空间做三级缩减：
  1. 第 1 级：隐藏提示性标题/文案，两块并排且等高；
  2. 第 2 级：出法文案缩短、按钮收紧，列表保持单行不折；
  3. 第 3 级：整块隐藏出牌评估，保留“推荐 / 清空 / 出牌”操作栏；推荐按钮可多次点击轮换候选。
- 手机（统一按短边判定，横竖屏都算，见 5.4）从第 2 级起量，永不显示完整版；出法列表全端 `nowrap`，量测期间禁用过渡动画避免等级抖动。
- 状态条在手机标准 / 极限档（L2 / L3）强制使用单行缩减文案；其余档位按实测折行自动切换。

### 5.4 统一布局模式与降级分级

UI 采用“一套组件系统、五种布局形态、四级降级”的统一方案，不再按单一宽度阈值分别判断：

- **五类形态**（`body[data-layout]`）：`pc`、`pad-landscape`、`pad-portrait`、`phone-landscape`、`phone-portrait`。
  - 短边 ≤ 500px 判为手机（横屏宽 844 / 932px 也仍是手机，修正旧 `width ≤ 760` 漏判）；
  - 短边 > 500px 时按指针类型区分：粗指针 / 触屏为 PAD，鼠标 / 触控板细指针为 PC；
  - 同时写 `data-device`（`pc|pad|phone`）、`data-orient`（`portrait|landscape`）与 `layout-*` class。
- **四级降级**（`body[data-tier]` 与 `tier-l0..l3` class）：
  - L0 完整：大屏 PC / 大 PAD（短边 ≥700 且长边 ≥1000）；
  - L1 紧凑：小笔记本 / 小 PAD（PC 宽 ≤1199 或高 <700）；
  - L2 手机标准：手机横竖屏；单行状态带、评估只走缩减版；
  - L3 极限：手机横屏可视高 <340px、特大字号或窄屏（短边 ≤360）双人同屏。
- **共用组件**：顶部状态带（`status-band`）、牌桌、手牌带（`hand-band`）、辅助行 / 提示条（`aux-row`）、操作簇（`action-cluster`）、评估层（`eval-layer`）与抽屉 / 弹窗；`index.html` 以 `data-component` 标记语义，既有 DOM id 与渲染逻辑全部保留。
- **设计令牌**：`css/style.css` 的 `:root` 统一提供间距（`--sp-1..4`）、触控下限（`--touch-min: 44px` / `--touch-min-sm: 40px`）、安全区（`--safe-top/right/bottom/left`，基于 `env(safe-area-inset-*)`）、壳层尺寸与抽屉 / 遮罩色；各布局只覆盖排布，不复制组件样式。
- **基础壳适配**：手机安全区写入顶栏 / 状态带 / 手牌带内边距；手机状态带单行不折（可横向滚动，隐藏滚动条）；手机横屏辅助行单行且分组提示省略；触摸设备操作按钮保底触控高度；`visualViewport` 尺寸变化也触发重排。
- **第 2 步（手机全屏牌桌、抽屉与看客/双人适配）**：
  - **手机横屏**：毛毡牌桌铺满顶栏下方全屏（去白边圆角），状态带以顶部渐变条 `position:fixed` 叠加，手牌带以底部渐变条叠加；JS 通过 `layoutPhoneLandscape()` 把两条叠层实测高度写入 `--land-status-h` / `--land-dock-h`，让牌桌内容区上下让位；页面 `height:100dvh; overflow:hidden`，不可整页滚动。四家名牌、手牌与操作簇始终在视口内；极短屏（L3，可视高 <340px）进一步压缩状态带、手牌高度、出牌牌面与徽章。
  - **手机横屏出牌评估**：出牌评估折叠为操作簇旁的「推荐▾」按钮（`#btnEvalToggle`），点击切 `body.eval-open` 让 `#playEval` 作为覆盖层浮在操作栏上方（限高、可内部滚动、不撑高页面）；无评估或已降为第 3 级时按钮隐藏。
  - **手机竖屏**：状态带 + 牌桌 + 底部手牌带单屏壳；牌多（>6 张）单行按档位放不下时 `layoutHand()` 自动按 `ceil(n/2)` 列折两行（`.hand-two-row`）；操作簇右下悬浮胶囊；手牌区仍不内部纵向滚动。
  - **统一「本局信息」抽屉**：状态条主牌药丸 `#chipTrump` 改为可点按钮，打开 `#infoDrawer`（横屏从右侧滑出、竖屏从底部上推；内容自身可滚，带遮罩与关闭按钮）。抽屉复用 `renderTrumpCard` 与 `buildLiveScore` 展示当前定主、本局得分，并列出局数/坐庄/主牌/级牌/阶段/房间、本房人员，以及记牌器 / 前几轮出牌 / 本局得分三个入口（切到原弹窗）；PC 左栏仍常驻，`renderSidePanel()` 会同步刷新打开中的抽屉。
  - **触摸端双人同屏**：手机与 PAD 上以 `#handTabs` 的 P1/P2 标签切换当前单手牌与工具栏（`handTabMode()` / `syncHandTabs()`），待出牌座位变化时自动切到对应手牌，同回合仍可手动切换；PC 细指针端仍同时显示上下两行。
  - **看客适配**：看客隐藏自己的手牌行与双人标签，显示 `#specBar` 入口条（标题 + `#btnSpecToggle` 收起/展开明牌）与 `#specPanel` 四家明牌；`G.specOpen` 跨渲染保留折叠状态；看客不显示操作簇，可通过四家明牌与信息抽屉查看牌局。
  - **横屏紧凑弹窗**：手机横屏下 `.modal-card` 限高在 `100dvh - --topbar-h` 内，标题/正文/按钮间距收紧，弹窗 body 内部滚动；长内容不撑破可视区。
- **第 3 步（PC 应用栏与紧凑档 / PAD 横竖屏 / 键鼠交互）**：
  - **PC 单行应用栏**：`body[data-layout="pc"]` 用 CSS Grid 将 `.topbar` 与 `.statusbar` 排到同一行（状态带 `flex-wrap:nowrap` 且可横向滚动，隐藏滚动条），DOM 顺序不变；`.board` 以 `var(--panel-l) minmax(0,1fr) var(--panel-r)` 恢复三栏并覆盖旧 `≤1200px` 堆叠与 `≤1000px` 隐藏规则；`.side-left/.side-right` 纵向 flex 可独立滚动；L1 紧凑档收窄 `--panel-l/--panel-r`、手牌 52×74、压缩顶栏/状态带/评估/操作栏间距，同时保留完整三栏与完整出牌评估。
  - **PAD 横屏**：`--rail-w: clamp(190px, 20vw, 232px)` 的左侧窄栏展示「对局信息」（当前定主 + 本局得分，顶部预留开关位置，自身可滚）；`#btnRailToggle` 位于 `.board` 外（保持 `.board` 三子元素契约），同步 `G.railCollapsed`、`body.rail-collapsed` 与 `aria-expanded`，收起时牌桌占满整行；右侧栏隐藏；`.hand-dock` 用网格摆放 P1/P2 标签、工具栏与操作簇（右上）、手牌整行（58×83）；出牌评估默认收起，点「推荐▾」展开为贴在手牌带上方、横跨宽度的横条覆盖层（`max-height:46dvh; overflow-y:auto`）；触控按钮高度不低于 `--touch-min-sm` / `--touch-min`（`--touch-min-sm`），弹窗关闭等目标不低于 44px。
  - **PAD 竖屏**：隐藏全部侧栏，`.table-wrap` 高约 `52dvh` 并恢复三乘三牌桌，手牌保持 58×83；`.hand-dock` 相对定位，有出牌操作时 `.actionbar` 以绝对定位悬浮在牌桌右下角（无操作时回到正常行内显示提示），不压缩手牌；`overflow-y:auto` 仅作极端空间兜底。
  - **键鼠与触控**：新增全局 `keydown`——`Esc` 依次关闭「本局信息」抽屉与按 computed z-index 判定的顶层带 `[data-close]` 非阻断弹窗（输入控件聚焦时不抢键；无 `[data-close]` 的定主/扣底/结算/结束流程弹窗不受影响；全屏下 `Esc` 先放行关闭可关闭层，无可关闭层才阻止退出）；`F`（无修饰键、非输入焦点、支持 Fullscreen API 时）调用 `toggleFullscreen()`；PC 手牌 hover 上浮/描边与 `:focus-visible` 焦点环，触控按钮提供 `:active` 按下反馈，不依赖 hover 作为唯一反馈。
- **调试钩子**：`window.ShuangShengApp` 暴露 `computeLayout(w,h,opts)`（纯函数）、`detectLayout`、`refreshLayoutMode`、`layoutInfo`、`pevNarrow`、`openInfoDrawer/closeInfoDrawer/buildInfoDrawer`、`handTabMode/syncHandTabs`、`syncEvalToggle`、`syncRailToggle`、`layoutPhoneLandscape`，便于测试与多端排查。

### 5.4.1 媒体查询与测量契约

- 同一份页面通过媒体查询与 JS 测量适配：
  - `≤1200px` 宽或 `≤700px` 高：三栏改为上下堆叠；
  - `≤1000px` 宽：左右两栏整块隐藏，信息由状态条“主牌”和“得分”入口承担；
  - `≤760px`：缩小牌面与名牌，牌桌网格改为顶行三家名牌 + 底行自己；
  - 手机竖屏：只显示牌桌 + 手牌区，按可视高度在两者之间分配空间，牌桌保底高度 260（≤360 宽为 240），不足时整页滚动。
- 手机横屏：由 `body[data-layout="phone-landscape"]` 接管全屏叠层壳（见 5.4）；关键弹窗与信息抽屉限高在可视区内并内部滚动。
- **第 3 步属性选择器覆盖**：`body[data-layout="pc"]`、`body[data-layout="pad-landscape"]`、`body[data-layout="pad-portrait"]` 的规则追加在 `css/style.css` 末尾，以属性选择器覆盖上述旧宽度媒体查询（如 PC 覆盖 ≤1200 堆叠/≤1000 隐藏侧栏；PAD 覆盖 ≤1000 隐藏侧栏、≤760 手机牌桌与 46×66 手牌），旧媒体查询保留作为无 JS 时的基础回退；PAD/PC 不再依赖 `≤760px` 分支。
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

### 5.6 页面区域与信息层级

```text
┌─ topbar：字号 / 全屏 / 规则 / 统计 / 设置 / 联网（≤760px 收进 ☰ 菜单） ─┐
├─ statusbar：局数 主牌 级牌 坐庄 阶段 房间 轮到谁 托管 记牌 前几轮 得分 ┤
│  （PC 用 CSS Grid 把 topbar + statusbar 合并为同一行应用栏，不改 DOM）      │
├─ #btnRailToggle：PAD 横屏左栏展开/收起（body 级，不占 .board 子元素）       │
├─ board（三栏 / PAD 适配）                                                │
│  ├─ side-left：主牌大图标、本局得分与分牌明细（PAD 横屏可收起窄栏）          │
│  ├─ table-wrap：3×3 网格，四方名牌 + 中央出牌区/轮次提示（PAD 竖屏约 52dvh） │
│  └─ side-right：本房人员（在线）/ 欢迎图（PAD/手机隐藏，PC 常驻）            │
├─ hand-dock：P1/P2 标签（触摸双人） + 玩家/对家工具栏 + 手牌（双人同屏两行，
│             手机竖屏牌多折两行；线上看客入口条 + 四家明牌面板）              │
│  └─ pev-bar：「推荐▾」切换（手机横屏 / PAD 横屏） + 出牌评估条 + 操作簇     │
├─ infoDrawer：统一「本局信息」抽屉（主牌药丸打开；横屏右侧 / 竖屏底部上推）    │
└─ modals：规则/统计/实时得分/设置/定主/扣牌/结算/游戏结束/记牌/前几轮/回顾/联网/大厅 ┘
```

| 区域 | 主要元素 | 信息层级/职责 |
| --- | --- | --- |
| 顶栏 `.topbar` | 品牌、字号、全屏、规则、统计、设置、联网；≤760px 收拢为“☰ 菜单” | 全局入口；`z-index: 60`，始终高于弹窗遮罩 |
| 状态条 `#statusbar` | 局数、主牌、级牌、坐庄、阶段、房间、轮到、托管、记牌、前几轮、得分 | 牌局摘要与快捷入口；PC 与顶栏同行、PAD 横屏单行可横滚；空间不足时由 `layoutStatusbar()` 切缩减文案 |
| 左栏开关 `#btnRailToggle` | `‹ 信息` / `› 信息` 按钮 | 仅 PAD 横屏显示（`hidden` 其余布局），切换 `G.railCollapsed` / `body.rail-collapsed` 与 `aria-expanded`，控制 `.side-left` 显隐 |
| 左栏 `.side-left` | 当前定主大图标 `#trumpCard`、本局得分 `#scoreCard` | PC 常驻可滚；PAD 横屏可收起窄栏；PAD 竖屏/手机隐藏后由状态条主牌药丸与信息抽屉承接 |
| 中央牌桌 `#table` | 3×3 网格：四方名牌 `#seat0..3`、出牌槽 `#slot0..3`、`#trickInfo`、`#centerMsg` | 核心交互区；名牌与出牌区各占网格单元，互不遮挡 |
| 右栏 `.side-right` | 本房人员 `#memberCard`（在线）、欢迎卡（`img/welcome.png`） | 在线房间人员状态与品牌展示；≤1000px 隐藏 |
| 手牌区 `#handDock` | 触摸端 P1/P2 标签 `#handTabs`、工具栏、玩家 1/2 手牌行、看客入口条 `#specBar`/明牌面板 `#specPanel`、`#pevBar` | 选牌/理牌/托管与出牌操作；手牌区不内部滚动；双人触摸端单标签切换，看客可折叠明牌 |
| 本局信息抽屉 `#infoDrawer` | 当前定主、本局得分、对局概况、本房人员、记牌/前几轮/得分入口 | 状态条主牌药丸打开；横屏右侧滑出 / 竖屏底部上推；内容内部可滚；PC 左栏仍常驻 |
| 出牌评估与操作栏 | `#playEval`、`#pevBar`、`#actionbar`、`#btnEvalToggle` | 策略候选、推荐、清空、出牌；PC 分级缩减且完整档保留评估；手机横屏/PAD 横屏由「推荐▾」展开覆盖层（横条）；PAD 竖屏操作簇悬浮牌桌右下 |
| 弹窗层 `.modal` | 规则、统计、实时得分、设置、定主、扣牌、结算、结束、记牌、前几轮、回顾、联网、大厅 | 集中决策与只读查看；遮罩从顶栏下沿开始，顶栏常显；带 `[data-close]` 的非阻断弹窗支持 `Esc` 关闭，流程弹窗仅由按钮/快照推进 |

渲染与状态流：事件/定时器/网络回调更新 `G` 或 `Round` → 统一 `render()` 或局部 `render*` 重绘状态条、牌桌、手牌、侧栏、操作栏与弹窗 → 布局函数按可用尺寸调整叠放、状态条文案、PEV 层级与移动端布局 → 单机与在线共享渲染逻辑，在线通过 `Net.buildFacade(snap)` 提供同形 `Round` 数据。

### 5.7 交互设计与反馈降级

角色与典型场景：

| 角色 | 使用场景 | 关键诉求 | 对应需求 |
| --- | --- | --- | --- |
| 单机玩家（座位 0） | 单机 1 真人 + 3 机器人；完整进行定主、扣底、出牌、结算 | 规则透明、操作按钮就近、可看评估和推荐、可随时托管 | FR-01–FR-11 |
| 同屏对家（座位 2） | 双人同屏：2 真人 + 2 机器人，玩家 2 拥有独立手牌与工具栏 | 两手牌不串操作，托管与分组顺序互相独立 | FR-07 |
| 在线在座真人 | 开桌/加入、落座/换位、对局动作、断线重连、同名回座 | 状态实时同步、非法动作有明确反馈、弱网可恢复 | FR-16–FR-20 |
| 在线房主（坐东真人） | 落座大厅管理空位/机器人、修改房间设置、开始牌局、结算后重开 | 主持入口清晰、设置对所有在座者同步 | FR-08、FR-17、FR-18 |
| 在线看客 | 房间满员或牌局开始后加入，观看四家明牌与完整底牌数据 | 只读、不误触发出牌动作、可查看记录 | FR-17、FR-19 |
| 部署/运维人员 | 通过脚本部署、校验、查看日志与回滚 | 权限最小化、步骤可重复、失败可定位 | FR-22、NFR-07/08 |

交互设计原则：

1. **当前回合优先**：牌桌中央出牌区与底部手牌/操作栏始终是视觉重心；轮到真人时出牌评估与操作按钮在拇指/鼠标易达区域出现。
2. **局部反馈，减少打断**：选牌、切换策略、设置变更、托管开关以局部高亮和 toast 反馈；仅规则、统计、设置、定主、扣底、结算等需要集中决策的场景使用模态弹窗。
3. **同源动作语义**：单机与在线共用按钮文案和入口；在线动作只提交意图（`POST /api/action`），以服务端快照为准，前端不本地推进牌局。
4. **合法性与前置条件可见**：压不过的定主组合置灰并说明原因；不足 8 张不能确认扣底；非本家回合不显示可出牌按钮；非法动作或服务端拒绝用 toast/状态提示说明。
5. **渐进披露与三级降级**：屏幕变窄时先缩减状态条药丸与出牌评估，再减少装饰与提示，不隐藏关键操作；触控屏保留足够大的按钮和弹窗关闭目标。
6. **不丢失进度**：设置、字号、叠放、分组顺序持久化到 `localStorage['ss-settings']`；在线会话写入 `sessionStorage['ss-room']`；刷新页面先渲染最近快照再重连。
7. **可恢复可解释**：断线时状态条显示“N 秒后重连”；自动重连失败后提供可点击的“点击重连”；掉线超过宽限期由机器人接管，同名回座后恢复座位与出牌权。

反馈、异常与降级：

| 场景 | 交互反馈 | 降级/恢复策略 |
| --- | --- | --- |
| 非法选牌/出牌 | 操作栏提示或本地拦截，非法牌组不提交；在线收到 409 时 toast 展示 `error` | 保留选中状态，可清空或点“推荐出牌”；客户端重新拉取状态校正 |
| 定主组合被压制 | `#modalDeclare` 中置灰并标注原因；已用形式二锁主后不可改 | 可点“过”或选择其他可用组合；服务端拒绝后 `Net.fetchState()` 校正 |
| 扣底未满 8 张 | “确认扣牌”不可用或提示需选 8 张 | 点击策略一键套用推荐 8 张，再手动调整 |
| 状态条空间不足 | 自动切换缩减文案，仍放不下才按固定顺序折行 | 主牌/得分切到状态条药丸，人员/欢迎卡在窄屏隐藏 |
| 出牌评估放不下 | 按完整→省提示→缩出法→隐藏出牌评估逐级下降 | 始终保留“推荐出牌”按钮逐次轮换候选；手机端仅允许第 2/3 级 |
| 弹窗与顶栏 | 弹窗遮罩从顶栏下沿开始，顶栏始终可点 | 带 `[data-close]` 的弹窗可点 × 或按 `Esc` 关闭，关闭按钮手机 ≥44px；定主/扣底/结算按流程按钮或服务端快照推进（Esc 不关闭）；输入控件聚焦时 Esc 不抢键 |
| 断线 | 状态条显示重连倒计时；失败显示“自动重连失败，点击重连” | 指数退避自动重连、点击手动重连、宽限后机器人接管、同名回座 |
| 在线会话失效 | 401/404 提示重新加入；大厅等待态提供“离开房间/重新获取” | 清空缓存会话或重新加入；房间被回收时提示重新开桌 |

> **实现口径**：NFR-04 按当前实现描述——`js/app.js` 已注册全局 `Esc`：先关闭「本局信息」抽屉，再按 computed z-index 关闭顶层带 `[data-close]` 的非阻断弹窗；输入控件聚焦时不抢键；`#modalDeclare/#modalKitty/#modalResult/#modalGameOver` 等流程弹窗无 `[data-close]`，不被 Esc 关闭，仍由按钮或服务端快照推进。全屏下 `onFsKeydown` 在存在可关闭层时放行 `Esc` 给全局处理器、无可关闭层时阻止误退全屏；`F` 键（无修饰键、非输入焦点）切换全屏。后续修改需保持实现、测试与本文档同步。

### 5.8 界面设计、布局图与视觉规范

界面目标：一屏看清牌局（桌面在同一视口呈现顶栏、状态条、三栏与手牌/操作栏）；同页适配 PC/PAD/手机，不维护多套页面；重要操作不隐藏；视觉服务牌局（深绿毛毡、白色牌面、蓝/琥珀强调、字号三档、清晰当前回合）；无构建静态资产与本地图片，避免外部 CDN 依赖。

#### 5.8.1 关键布局图

**PC 端（单行应用栏 + 三栏 + L1 紧凑档）**

![PC 端关键布局：单行应用栏、三栏牌桌、手牌区、完整出牌评估与 L1 紧凑档](./images/ui-layout-pc.svg)

> 图 5-1 PC 端关键布局（L0 示例 1440×900）。`body[data-layout="pc"]` 用 CSS Grid 把 `.topbar` 与 `#statusbar` 合并到同一行应用栏（状态带不折行、可横向滚动）；`.board` 为左栏 + 牌桌 + 右栏三列网格，左右信息栏常驻可独立滚动；底部为手牌带 + 完整出牌评估 + 操作栏。`w ≤1199px` 或 `h <700px` 进入 L1 紧凑档：手牌 52×74、面板宽 180–250 / 200–280、间距与顶栏/评估收紧，但三栏与完整评估保留；≥1800px 整体字号/牌面放大一档。PC 支持鼠标 hover/拖拽换组、`Esc` 关闭抽屉/非阻断弹窗、`F` 切换全屏。

**PAD 端（横屏 + 竖屏）**

![PAD 端关键布局：横屏可收起左栏与评估横条、竖屏 52dvh 牌桌与悬浮操作簇](./images/ui-layout-pad.svg)

> 图 5-2 PAD 端关键布局（左：820×1180 竖屏；右：1180×820 横屏）。PAD 由粗指针/触屏判定（`shortSide > 500 && touch`），不再套用旧宽度媒体查询。横屏：`.board` 两列网格，左侧可收起「对局信息」窄栏（`--rail-w: clamp(190px,20vw,232px)`，body 级 `#btnRailToggle` 切换 `body.rail-collapsed`），右栏隐藏；牌桌恢复三乘三，手牌 58×83，操作簇位于手牌带右上，出牌评估默认收起为「推荐▾」、展开为贴底横条覆盖层（`max-height:46dvh` 内部可滚）；页面单屏不纵向滚动。竖屏：无左右侧栏，三乘三牌桌约 `52dvh`，底部 58×83 大手牌，`.actionbar` 绝对定位悬浮在牌桌右下角，页面滚动仅作极端兜底。触控目标保持 ≥40–44px，弹窗关闭目标 ≥44px。

**手机端（竖屏单屏壳）**

![手机端关键布局：竖屏单屏壳与横屏全屏叠层牌桌](./images/ui-layout-mobile.svg)

> 图 5-3 手机端关键布局（左：390×844 竖屏；右：844×390 横屏）。竖屏采用单屏壳：顶栏 6 个按钮收进“☰ 菜单”，状态条切换单行缩减文案，牌桌三行网格，手牌 46×66 自适应叠放、牌多自动折两行，操作簇右下悬浮，抽屉从底部上推；横屏（短边 ≤500）毛毡牌桌撑满全屏并去掉白边圆角，状态带与手牌带以 fixed 叠层覆盖在牌桌上，操作簇位于牌桌右下、手牌上方，出牌评估折叠为「推荐▾」覆盖层，信息抽屉从右侧滑出，关键弹窗限高并内部滚动；`<340px` 高或特大字号等进入 L3 极限档进一步压缩。

> 布局图为根据当前 CSS 变量、媒体查询与 `index.html` 区域结构绘制的 SVG 示意图，用于表达区域关系、断点与关键尺寸；像素级细节以实际浏览器渲染和 `css/style.css` 为准，DOM/尺寸契约见 [`DETAILED_DESIGN.md`](./DETAILED_DESIGN.md) 6.6 节。

#### 5.8.2 响应式断点与降级策略

| 断点/条件 | 布局变化 | 主要目的 |
| --- | --- | --- |
| `min-width: 1800px` | 牌面/字号整体放大，`--seat-info` 最大宽度增大 | 高分屏/超宽屏可读性 |
| `max-width: 1400px` | 名牌最大宽度收窄，给中央出牌区让位 | 中等桌面宽度不互相挤压 |
| `max-width: 1200px` 或 `max-height: 700px` | `.board` 改纵向 flex；牌桌 `order:-1` 置顶并伸展；两侧栏成自适应网格排在下方；页面可滚动 | 窄屏/矮屏保持牌桌完整 |
| `max-width: 1000px` | 左右侧栏整体隐藏，牌桌与手牌占满宽度 | 平板竖屏/横屏手机避免牌桌被压扁 |
| `min-width: 761px` 且 `max-width: 1023px` | 顶栏 6 按钮隐藏文字（`.tb-tx` 视觉隐藏但保留可访问名称），仅图标 | 防止平板竖屏顶栏折成多行 |
| `max-width: 760px` | 牌面 44×63、手牌 46×66；顶栏 6 按钮收进“☰ 菜单”；牌桌改 3 行网格；按钮/输入触控目标放大；弹窗尺寸收紧 | 手机触屏操作与拇指可达 |
| `max-width: 760px` 且 `min-height: 500px` | 单屏应用壳：`.board` 保底 296px，手牌区不压缩，装不下整页滚动 | 正常手机一屏完成牌局，不出现手牌内滚 |
| `max-width: 760px` 且竖屏 | 隐藏两侧栏；由 `layoutMobilePortrait()` 分配牌桌与手牌区高度；`.pev-bar` sticky；牌多时手牌折两行 | 竖屏专注牌桌与手牌 |
| `body[data-layout="pc"]` / `data-tier="L1"` | 顶栏 + 状态条同一行应用栏；三栏常驻；L1 手牌 52×74、面板/间距收紧但保留完整评估 | PC 桌面与 1024–1199px / 矮屏紧凑档 |
| `body[data-layout="pad-landscape"]` | 单屏不纵滚；左栏可收起（`.rail-collapsed`）；右栏隐藏；牌桌 3×3；评估「推荐▾」展开横条；58×83 手牌 | PAD 横屏双手触控，牌桌与手牌最大化 |
| `body[data-layout="pad-portrait"]` | 隐藏侧栏；三乘三牌桌约 52dvh；底部 58×83 手牌；操作簇悬浮牌桌右下；兜底整页滚动 | PAD 竖屏专注牌桌、手牌与主操作 |
| `body[data-layout="phone-landscape"]` | 全屏毛毡牌桌；状态带/手牌带 fixed 叠加；「推荐▾」评估覆盖层；信息抽屉右侧滑出；弹窗限高内滚 | 手机横屏（含 844/932 宽）不整页滚动，四家名牌/手牌/操作簇常驻视口 |
| `body[data-layout="phone-portrait"]` | 单屏壳；手牌可折两行；操作簇右下胶囊；信息抽屉底部上推 | 手机竖屏拇指可达、单屏完成操作 |
| `max-width: 420px` / `max-width: 360px` | 顶栏间距压缩；≤360px 隐藏品牌标题、`.my-info`、重置分组按钮；“前几轮”缩为 ⏱ 图标 | 320–360px 极小屏仍保持一屏 |
| `prefers-reduced-motion: reduce` | 关闭动画与过渡 | 降低动效敏感用户不适 |

#### 5.8.3 视觉与组件规范

| 维度 | 设计规范 |
| --- | --- |
| 色彩 | 背景浅灰蓝 `--bg:#eef2f8`；卡片白 `--surface`；主操作蓝 `--brand:#2563eb`；强调/警示琥珀 `--accent:#f59e0b`；牌桌深绿 `--felt/#0f766e`；我方蓝色/对方琥珀色，红桃方块用红色 |
| 字体与字号 | 系统中文无衬线字体栈；标准/大/特大三档由 `body.fs-large`、`body.fs-xl` 控制，可通过顶栏“Aa”切换并持久化 |
| 牌与叠放 | 手牌 PC L0 58×83 / PC L1 52×74、PAD 58×83、手机 46×66（横屏 L3 42×60）；主牌在牌桌按 `--trick-scale` 放大（1×–3×）；五个区域叠放档位独立：强 30% / 中 50% / 弱 80% / 不 100% |
| 状态表达 | 当前轮到 `badge-turn` 高亮；定主/庄/我方对方/机器人（紫）/掉线接管（琥珀）徽章；选中牌上浮 + 琥珀描边；托管/连接状态使用专属药丸 |
| 弹窗层级 | `.modal` z-index 50，`#modalSettings` 55，顶栏 60；弹窗从 `inset: var(--topbar-h) 0 0 0` 开始，顶栏永不被遮罩压暗；关闭按钮手机 ≥44px；信息抽屉遮罩 78、抽屉 80，位于弹窗与顶栏之上（打开抽屉时先收起其他层） |
| 移动触控 | ≤760px 普通按钮最小高度 42px、操作栏按钮 ≥48px、策略按钮 ≥44px；手牌支持长按 400ms 拖动换组；`touch-action: manipulation` 防误双击缩放 |
| 反馈组件 | toast 短提示；按钮禁用态 `opacity:0.45`；状态药丸可点击（主牌/记牌/前几轮/得分/房间重连）；PC 手牌 hover 上浮描边、键盘 `:focus-visible` 焦点环、触控 `:active` 反馈（不依赖 hover 作为唯一反馈）；带 `[data-close]` 的弹窗头提供 × 关闭按钮并支持 `Esc`，流程弹窗由操作按钮推进；`F` 切换全屏 |

#### 5.8.4 欢迎页与游戏首屏健康忠告

- **欢迎页 `dep/welcome.html`**：与主应用共用“主题/topic”品牌语言；桌面主框居中并约占 `80vw × 80vh`，含品牌区、链接滑动框与 ICP/公安备案页脚；手机与矮屏使用专用媒体查询。滑动框支持按钮、圆点、方向键、Home/End、指针滑动和循环切换，并维护 `aria-hidden`、`tabindex` 与 `inert`，降动效偏好下关闭过渡。双升扑克卡片 CTA 使用域名无关路径 `/play/poker`，由 Nginx 按拓扑跳转；未来更多游戏通过新增 `.slide` 卡片扩展。
- **健康游戏忠告**：`index.html` 的 `body` 最前静态放置 `#healthGameNotice` 全屏遮罩（`role="alertdialog"`、`aria-modal="true"`），独立加载 `css/health-notice.css` 与 `js/health-notice.js`（位于 `engine.js` 之前）。每次页面打开、刷新或 `pageshow.persisted`（BFCache 恢复）先显示约 2 秒并阻止真实操作（`ev.isTrusted` 拦截真实点击/键盘/指针，程序化测试事件放行），随后加 `is-leaving` 并在 180ms 后隐藏；`visibilitychange` 隐藏时暂停、可见时恢复。组件不使用 cookie/localStorage/sessionStorage 抑制，也不延迟游戏 `init()`；支持 `prefers-reduced-motion`、ARIA 与焦点管理；完全在前端实现，不在 Nginx/Lua 注入。

### 5.9 可访问性与性能约束

- 顶栏按钮同时包含内联 SVG 图标与 `.tb-tx` 文字，窄屏隐藏文字时读屏仍能读取可访问名称。
- 规则/设置/统计/记牌等非阻断弹窗提供可点击的关闭按钮并保留语义标题与按钮，并支持全局 `Esc` 关闭（输入控件聚焦时不抢键）；定主/扣底/结算/结束等流程弹窗不被 Esc 跳过；「本局信息」抽屉的触发按钮 `#chipTrump` 同步 `aria-expanded`；全屏模式提供顶栏退出入口，`F` 可切换全屏，`Esc` 先关闭可关闭层、无可关闭层时拦截浏览器默认退出以防误触。
- 图片、牌面与字体全部本地提供；Nginx 对静态资源启用 gzip 与 `ETag/304`，入口页 `no-store`，避免手机端缓存旧版本入口。
- 布局不依赖外部字体/图标库；SVG 图标内联，缺字时不会出现“豆腐块”图标。
- 布局计算遵循“手牌区与牌桌永不内滚；只有侧栏可独立滚动；物理装不下时整页滚动兜底”，避免滚动吞掉手牌或被 sticky 操作栏遮挡。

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

玩家向完整规则与计分分档见 [`USER_GUIDE.md`](./USER_GUIDE.md#游戏规则)，字段级算法与评估策略见 [`DETAILED_DESIGN.md`](./DETAILED_DESIGN.md)。

---

## 7. 持久化、安全边界、质量属性与已知限制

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
- 全局 `Esc` 仅关闭统一「本局信息」抽屉与带 `[data-close]` 的非阻断弹窗；定主/扣底/结算/结束等流程弹窗不提供 Esc 关闭（避免误跳过必须决策），需由按钮或服务端快照推进；`F` 全屏快捷键在输入控件聚焦或带修饰键时不触发；口径见 [`REQUIREMENTS.md`](./REQUIREMENTS.md) NFR-04。
- `app.js` 仍是较大的表现层/编排层单文件，后续可按 `state` / `selectors` / `views` 拆分；单机与在线两套阶段机需通过行为测试保持一致。
- `/api/records`、`/api/record` 仅凭房间名即可读取，没有账号体系；房间名为短词，生产部署应限制敏感数据写入，并可在 Nginx 层限制访问频率/记录日志。
- WebSocket 令牌当前在查询参数中；统一 Nginx 模板通过 `main_no_query` 仅记录 `$uri`、不记录 `$args` 避免令牌进入访问日志；如改用其他代理/接入层，仍需保证不记录完整查询串，或后续改为首帧/子协议传递令牌。
- 没有账号登录/权限系统、没有内置 TLS；HTTPS/WSS 由前置 Nginx 或负载均衡提供。
- 房间名仅与内存活跃房间去重，进程重启后同名房间会与磁盘历史目录合并；如需严格唯一需外部存储/持久化分配。
- 规则复杂度可继续增强（甩牌、严格拖拉机逐对匹配等），但需同步更新规则说明、评估与测试。
- 未实现异步 `recordList`、记录分页、快照高频/低频拆分等延迟优化项。

### 7.4 质量属性设计与权衡

| 质量属性 | 设计手段 |
| --- | --- |
| 性能 | 零构建静态资源；gzip + ETag/304；广播合并与 seq 去重；快照序列化 1 秒缓存；单页无框架开销；WebSocket 单连接替代 SSE。 |
| 可靠性 | 协议/业务双心跳；重连退避；断线宽限与机器人接管；同名回座；记录落盘；坏记录容错；房间回收关闭残留连接；定时器 `unref`。 |
| 安全 | 服务端权威；快照裁剪；动作/令牌校验；路径规范化；body 与 WS 帧上限；Nginx 屏蔽敏感路径与日志去查询串；HTTPS/WSS。 |
| 可维护性 | 领域/运行时/传输/表现分层；UMD 共享模块；健康忠告独立公共组件；中文注释；Node/jsdom/部署/端到端自动化测试；文档与 ADR 按决策配套。 |
| 可用性 | 中文界面与提示；字号/全屏/叠放/触控拖拽；响应式媒体查询；欢迎页键盘与 ARIA 支持；健康忠告 `role="alertdialog"`/焦点管理/输入拦截；reduced-motion。 |
| 可部署性 | 单 Node 进程零 npm 运行时依赖；环境变量配置；四维正交部署（测试/生产、system/user、single/split、自签/LE/manual）；统一模板与公共验收；system 分权最小提权与 user 全用户态；`tls-cert.sh` 稳定部署/回滚；欢迎页由主域名 Nginx 直接托管。 |
| 可扩展性 | 协议信封化、动作 type 分发；领域模块可被未来客户端复用；但房间状态在单进程内存，水平扩展需架构改造。 |

关键权衡：

| 决策 | 收益 | 代价/限制 |
| --- | --- | --- |
| 零构建原生前端 | 部署简单、改完刷新即生效、无供应链依赖 | `app.js`/`style.css` 体积较大且集中；缺少打包期类型检查；测试依赖 jsdom 与真实浏览器互补。 |
| 自研 RFC 6455 `ws.js` | 零 npm 运行时依赖、可控、支持心跳/上限 | 仅实现项目所需子集；复杂 WebSocket 扩展/压缩未实现；需自行保证协议正确性。 |
| WebSocket 下行 + HTTP 动作上行 | 单条长连接推送、动作请求响应明确、实现简单 | 上行仍走短 HTTP 请求；每次动作有 HTTP 开销；需处理 HTTP 与 WS 的时序/重复广播。 |
| 内存房间 + JSON 文件记录 | 无数据库运维、简单可控、记录可读可备份 | 单进程/单机限制；重启丢失活跃牌局；记录按房间名弱权限访问；并发写入靠同步写与事件循环单线程。 |
| 服务端裁剪快照 | 防作弊、隐藏信息边界清晰 | 每连接单独序列化，连接多时 CPU 开销上升；用 seq/缓存/合并优化。 |
| 单页多端响应式 | 维护一份页面、桌面/手机功能一致 | 布局逻辑复杂（CSS + JS 测量协同）；jsdom 无法测量真实尺寸，需要 Playwright 真实浏览器补充验证。 |
| 无账号体系 | 开桌即玩、低门槛 | 令牌在 URL 查询参数中；记录仅凭房间名可读；依赖短房名和部署层限流/屏蔽，不适合敏感数据。 |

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

**源码准备与版本锁定（ADR-0009）**：部署前先在操作机运行 `dep/local-user-source.sh --env <production|test> --version <initial|latest-stable>` 生成六个源码包与 `source-manifest.env`，再由 `dep/local-user-deploy.sh` 读取并校验同一清单。`test/initial` 使用本地 `../source/` 现有工具链基线并现场打包最新工作区；`test/latest-stable` 现场打包工作区并联网获取最新稳定工具链；`production/initial` 从 GitHub 获取业务 tag `v1.1.0` 与固定基线工具链；`production/latest-stable` 联网解析最新稳定业务 tag 与工具链。`production` 默认写独立 `../source-production/`，不污染测试基线；清单通过白名单安全解析（禁止直接 `source`），操作机校验环境一致性与六包 SHA-256，目标机按上传后的同一清单版本构建。GitHub tags 读取优先官方 API，失败后回退镜像 `git ls-remote`；源码 clone 与 PCRE2 子模块按“官方 → 国内镜像”逐个探测、单次失败即切换（默认 `gh-proxy.com`、`ghproxy.net`，`TP_SOURCE_GITHUB_MIRRORS` 可覆盖或置空关闭），避免官方网络不通时长时间阻塞。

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
   - 初始源码基线：Nginx `1.30.9`（静态 OpenSSL `4.1.1`、PCRE2 `10.50` JIT、zlib `1.4`）；Node `v26.15.1` 官方 tar（需 >=20）；实际版本由 `source-manifest.env` 锁定，`latest-stable` 实时解析最新稳定版。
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
- **游戏与 single 敏感路径**：屏蔽 `server.js`、`data/dep/test/doc/e2e/.git/.gitnexus/.claude/.opencode`、说明文档、开发配置（`package.json`/`package-lock.json`/`opencode.json`/`playwright.config.js`）与隐藏目录；游戏屏蔽欢迎页；页面、健康忠告资源、`/api/*` 与 `/api/stream` 正常反代。
- **日志去查询串**：`main_no_query` 仅记录 `$uri`，不记录 `$args`，防止 `/api/stream?code=&token=` 令牌进入访问日志。
- **WebSocket**：`proxy_http_version 1.1`、`Upgrade`/`Connection` 透传、`proxy_read_timeout 3600s` 大于默认心跳 25s；`proxy_buffering off` 保证快照/WS 及时。
- **gzip/缓存/安全头**：Nginx 统一压缩并清空上游 `Accept-Encoding`；`server_tokens off`；`X-Content-Type-Options`/`X-Frame-Options`/`Referrer-Policy`；HSTS 默认注释，全站 HTTPS 稳定后再启用；`client_max_body_size 128k`。
- **证书**：single 用独立证书目录；split 默认共享 SAN 证书，`PORTAL_CERT_DIR != GAME_CERT_DIR` 时门户/游戏分别使用各自证书；私钥 600/目录 700。
- **健康忠告不进入 Nginx/Lua**：遮罩与计时属于游戏前端公共组件，Nginx 不做 HTML 注入或延迟响应。
- **TLS/WSS**：客户端 `net.js` 在 `https:` 页面下自动生成 `wss://.../api/stream?...`，无需修改前端或 Node 代码。

### 8.5 上线、证书与验收

推荐在操作机分两步执行：先 `dep/local-user-source.sh` 准备源码与 `source-manifest.env`，再 `dep/local-user-deploy.sh` 读取清单完成校验/上传/分派/验收（参数与矩阵见 `OPERATIONS.md` 第 14 章）；目标机脚本分别为 system 的 `ecs-root-setup.sh` + `ecs-user-deploy.sh` 与 user 的 `ecs-only-user-deploy.sh`，它们会从上传后的清单读取同一组工具链/Node 版本。

```bash
# 操作机：先准备源码（test 默认 ../source/，production 默认 ../source-production/）
bash dep/local-user-source.sh --env test --version initial
bash dep/local-user-source.sh --env production --version latest-stable

# 操作机：测试单域名 IP + user 自签（默认 8080/8443/18080，读取 ../source/）
bash dep/local-user-deploy.sh --host 203.0.113.10 \
  --env test --priv-mode user --site-mode single --public-host 203.0.113.10

# 操作机：生产 split + system + Let's Encrypt（读取 ../source-production/）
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

npm test                 # 核心 Node 5 套 + docs-links + deploy，无需 npm install
npm run test:jsdom       # dom + online（需要 jsdom，禁止 SKIP）
npm run test:e2e         # Playwright Chromium（先 npm install + npx playwright install chromium）
npm run test:all         # core + jsdom + e2e

# 也可以直接单跑
node test/rules.js
node test/smoke.js
node test/auto.js
node test/health-notice.js   # 健康忠告 2 秒/输入拦截/BFCache，无依赖
node test/server.js
node test/dom.js             # 需要 jsdom；否则打印 SKIP
node test/online.js          # 需要 jsdom；真实 server.js + jsdom 页面，耗时较长
node test/docs-links.js      # 文档相对链接检查，无额外依赖
bash test/deploy/run.sh      # 模板 smoke + 源码准备 fixture + dry-run 矩阵 + tls-cert.sh 桩测试
```

根 `package.json` 不声明运行时 `dependencies`，仅提供脚本与 `devDependencies`（`jsdom@26.1.0`、`@playwright/test@1.66.1`）；`test/run.js` 包装检查成功标记并拒绝 `FAIL`/`SKIP`/`skipped`。CI（`.github/workflows/ci.yml`）在 Node 20/24/26 上运行核心 Node + 文档链接 + 部署测试，在 Node 24 上 `npm ci` 后运行 `dom`/`online`，并安装 Chromium 运行 Playwright E2E。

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
| `deploy` | Nginx 模板 single/split 渲染 smoke（路由/敏感路径/日志/占位）、`local-user-source.sh` 离线 fixture 矩阵（环境×版本策略、manifest/SHA-256、tar 排除项）、`local-user-deploy.sh --dry-run` 正反例矩阵（含 manifest 缺失/坏哈希/环境不一致）、`tls-cert.sh` CLI/配置/登记/认证/证书 SAN 与部署前检查桩测试 |
| `e2e` | Chromium 真实页面：健康忠告展示/拦截/刷新/无持久化、规则/设置/双人同屏、在线双页开桌落座、手机菜单与无横向溢出 |
| `docs-links` | 文档相对链接目标存在性（零依赖） |

### 9.2 开发注意事项

- 修改规则/状态机时同时检查 `app.js`（单机）与 `table.js`（在线）两条路径，避免行为漂移。
- 修改 UI 布局时关注 jsdom 与真实浏览器差异：jsdom 中尺寸多为 0，布局测试通过显式调用布局函数/类名契约，Playwright E2E 与人工多视口检查补充。
- 文档与界面默认使用中文，代码注释也以中文为主；交互控件需保留 `aria`/键盘可用性相关的既有行为。
- 提交前运行全部可用测试，并确保 `git status` 干净；生产变更建议先在 Nginx 后验证 WSS 握手与心跳。
- 项目级 Playwright MCP 配置（`opencode.json`）与项目 Skill（`.opencode/skills/tractor-poker/SKILL.md`）仅辅助本地开发，不进入 CI/运行时门槛；真实部署测试通过后仍需目标机 Nginx/证书/服务验收。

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
| 文档与工程门禁 | 概要设计合并入架构文档，新增用户指南与 ADR；部署脚本测试入库并接入 CI；新增开发脚本、Playwright 端到端与项目专用 Skill/MCP 配置 |

---

## 11. 需求到设计追踪

| 需求编号 | 架构/概要设计对应位置 | 主要承载模块 |
| --- | --- | --- |
| FR-01/02/03/05/06/08 | 3.1、3.3、3.5、6.1、6.2、5.6–5.8 | `engine.js`、`bots.js`、`app.js`、`table.js` |
| FR-04 | 3.2、3.3、3.5、4.1、4.2、5.7 | `app.js`、`table.js`、`server.js` |
| FR-07/12/13/14/15 | 5.1–5.9、6.2 | `app.js`、`index.html`、`css/style.css`、`net.js` |
| FR-09/10/11 | 5.3、5.7、5.8、6.1、6.2 | `bots.js`、`engine.js`、`table.js`、`app.js` |
| FR-16/17/18/19/20/21 | 3.2、3.5、4.1–4.3、5.7、6.3、7.1 | `server.js`、`table.js`、`net.js`、`ws.js`、`naming.js` |
| FR-22/23/25 | 5.8.4、7.4、8、9 | `server.js`、`dep/nginx.conf.tmpl`、`dep/lib/*.sh`、`dep/welcome.html`、`dep/ecs-root-setup.sh`、`dep/ecs-user-deploy.sh`、`dep/ecs-only-user-deploy.sh`、`dep/local-user-source.sh`、`dep/local-user-deploy.sh`、`dep/tls-cert.sh` |
| FR-24 | 5.8.4、7.4、8.1、9.1 | `index.html`、`css/health-notice.css`、`js/health-notice.js`、`test/dom.js`、`test/health-notice.js`、`e2e/` |
| NFR-01–09 | 1.4、1.5、5–9 | 全系统与部署配置 |

---

*本文档描述当前 `tractor-poker` 实现；如代码与文档不一致，以代码和测试为准。字段级定义、具体算法与接口 JSON 示例见 [`DETAILED_DESIGN.md`](./DETAILED_DESIGN.md)。*
