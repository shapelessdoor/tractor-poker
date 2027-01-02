# 双升扑克（tractor-poker）测试方案

| 项目 | 内容 |
| --- | --- |
| 文档编号 | SS-TP-001 |
| 版本 | v1.5 |
| 编制日期 | 2027-01-02 |
| 对应需求 | [`REQUIREMENTS.md`](./REQUIREMENTS.md) |
| 相关文档 | [`USER_GUIDE.md`](./USER_GUIDE.md)、[`DETAILED_DESIGN.md`](./DETAILED_DESIGN.md)、[`ARCHITECTURE.md`](./ARCHITECTURE.md)、[`ADR 索引`](./adr/README.md)、[`OPERATIONS.md`](./OPERATIONS.md) |
| 测试对象 | `main` 分支当前实现（静态前端、Node 服务端、共享领域模块、欢迎页、部署配置模板与源码准备/清单锁定，2027-01-02） |

> 本文档定义测试范围、测试策略、环境、用例矩阵、通过标准与回归机制，并记录当前可复现的测试基线。具体断言实现以 `test/*.js`、`test/deploy/*.test.sh` 与 `e2e/*.spec.js` 为准；新增或修改功能时应同步补充测试用例并更新本文件。

---

## 目录

1. [测试目标与原则](#1-测试目标与原则)
2. [测试范围](#2-测试范围)
3. [测试环境与工具](#3-测试环境与工具)
4. [测试策略与套件清单](#4-测试策略与套件清单)
5. [当前测试基线](#5-当前测试基线)
6. [测试用例矩阵](#6-测试用例矩阵)
7. [人工与部署验收测试](#7-人工与部署验收测试)
8. [进入准则、退出准则与缺陷管理](#8-进入准则退出准则与缺陷管理)
9. [风险与应对](#9-风险与应对)
10. [需求追踪矩阵](#10-需求追踪矩阵)
11. [测试报告模板与回归清单](#11-测试报告模板与回归清单)

---

## 1. 测试目标与原则

### 1.1 目标

1. 验证 `REQUIREMENTS.md` 中 FR-01 至 FR-25 的规则、交互、在线协议、持久化、部署支持、欢迎页、门户/游戏双域名与健康游戏忠告需求。
2. 验证单机、双人同屏、在线多人三条业务流程在相同规则引擎下行为一致。
3. 验证在线服务的权威性、快照脱敏、动作校验、WebSocket 心跳与重连、断线接管、同名回座与记录落盘。
4. 验证每次游戏打开/刷新/BFCache 恢复的健康忠告 2 秒展示、真实输入拦截、无持久化抑制与 BFCache/可见性重放。
5. 验证响应式布局、无障碍基础与重复进入房间等易回归路径。
6. 提供可重复执行的自动化基线与上线前人工验收清单。

### 1.2 原则

- **规则优先**：规则引擎是单机/在线共用核心，必须先通过 `rules`/`smoke`，再验证 UI 与在线层。
- **分层测试**：单元规则 → 整局冒烟 → 策略/托管 → 健康忠告时序/输入（无依赖） → 服务端集成 → DOM 契约 → 真实服务 + jsdom 端到端 → 人工/部署验收。
- **确定性优先**：规则测试使用固定输入或注入 `rng`；整局测试使用受控随机源；在线/心跳测试使用缩短延时与必要的等待窗口。
- **安全属性显式验证**：快照脱敏、动作轮次/权限校验、路径穿越、body 大小、WS 鉴权必须由服务端测试直接断言，而不是仅靠界面表现推断。
- **零依赖底线**：站点与服务端运行/测试（除可选 jsdom）不引入 npm 包或构建步骤；测试脚本直接由 Node 执行。

---

## 2. 测试范围

### 2.1 范围内

| 范围 | 说明 |
| --- | --- |
| 规则引擎 | `js/engine.js`：牌组、主牌判定、牌型/合法性、拖拉机、定主资格与形式、牌风、扣底、计分/抠底/升级、庄位轮转、牌局结束、评估函数、理牌排序。 |
| 机器人/托管 | `js/bots.js`：三档机器人、六种策略、候选生成、合法性与整局完成。 |
| 在线房间状态机 | `js/table.js`：大厅、落座/看客/换位、房主/机器人/设置、定主两阶段、扣底、出牌、结算、下一局/重开、断线宽限/接管/同名回座、记录读写、快照裁剪。 |
| 服务端与协议 | `server.js`、`js/ws.js`：REST 接口、静态资源缓存/压缩/路径安全、房间列表、命名、鉴权、WS 握手/推送/心跳/清理、房间回收与记录落盘。 |
| 客户端通信 | `js/net.js`：会话/缓存、WS 重连、快照门面只读保护（与其他套件共同覆盖）。 |
| 页面与交互 | `js/app.js`、`index.html`、`css/style.css`：渲染、弹窗、状态条、三栏/移动端布局契约、字号、叠放、拖拽分组、托管、评估、回顾、前几轮、双人同屏、定主思考。 |
| 端到端在线流程 | 真实 `server.js` + 两个/多个 jsdom 页面：开桌、加入、大厅、转桌、看客、托管、退出接管、回顾、反复进出、定主两阶段。 |
| 健康游戏忠告 | `index.html` 静态遮罩、`css/health-notice.css`、`js/health-notice.js`：2 秒展示 + 180ms 淡出、真实输入拦截与程序化事件放行、BFCache/可见性重放、无 cookie/Storage 抑制、不延迟 `init()`、ARIA/降动效。 |
| 欢迎页与部署资产 | `dep/welcome.html` 的交互/可访问性/响应式布局与 `/play/poker` 跳转；统一模板 `dep/nginx.conf.tmpl` 渲染 single/split、`dep/lib/*.sh` 公共库、`local-user-source.sh` 的源码准备/环境×版本策略与 `source-manifest.env` 生成、`local-user-deploy.sh`/`ecs-root-setup.sh`/`ecs-user-deploy.sh`/`ecs-only-user-deploy.sh`/`tls-cert.sh` 的参数校验、配置/证书/权限模式与验收。 |
| 文档一致性 | 需求/概设/详设/测试/运维文档与代码、命令、环境变量、链接一致。 |

### 2.2 范围外/人工补充

- 真实手机/桌面浏览器的视觉与手势体验、系统全屏、软键盘、横竖屏切换：jsdom 不能执行布局和真实触摸，需人工补充。
- Nginx TLS 证书签发/续期、阿里云安全组、systemd 实际部署：属于部署验收与运维演练，自动化测试不覆盖外部云资源。
- 超出容量参考模型的压力/长时间浸泡测试：当前仅有历史压测参考（见 [`ARCHITECTURE.md` §8.7](./ARCHITECTURE.md#87-容量参考历史压测)），正式上线前按实际规格补充压测。
- 第三方浏览器差异（Safari/iOS/微信内置等）不纳入自动化，需发布前抽查。

---

## 3. 测试环境与工具

### 3.1 软件环境

| 项 | 要求 | 当前验证环境 |
| --- | --- | --- |
| 操作系统 | Linux/macOS/Windows 均可运行 Node 脚本 | Linux |
| Node.js | 建议 20 LTS 或更高 | Node.js 26.15.1（开发环境实测）；CI 矩阵 Node 20/24/26 |
| 浏览器 | 支持 HTML5、CSS Grid、ES5+、现代 WebSocket | Playwright 1.66.1 Chromium（E2E）；发布前仍以 Chrome/Edge/Safari/移动端浏览器抽查 |
| 可选测试依赖 | `devDependencies`：`jsdom@26.1.0`、`@playwright/test@1.66.1`（`package.json`，仅开发/CI） | `npm install` / `npm ci` 安装；未安装时 `npm test` 仍可运行核心 + 文档 + 部署测试 |
| 运行时依赖 | 无（站点和 `server.js` 零 npm 依赖，`package.json` 无 `dependencies`） | 满足，CI 静态检查守卫 |
| 部署相关 | Bash、OpenSSL（部署脚本测试）；真实 Nginx、systemd、TLS 证书仅目标机验收 | 部署测试在 CI Ubuntu 执行；目标机按运维方案检查 |

### 3.2 测试数据与环境变量

- 测试临时目录：`server`/`online` 使用系统临时目录下的独立目录（`online` 日志可见 `/tmp/ss-online-*/<房间名>/round-001.json`），不污染仓库 `data/`。
- 缩短延时（测试脚本会设置或通过 `Table` 注入）：`SS_BOT_DELAY_MS=1`、`SS_PLAY_DELAY_MS=1`、`SS_TRICK_MS=0`、`SS_HEARTBEAT_MS=500` 等；具体以测试代码为准。
- 随机与时间：`Round`/`Table` 支持注入 `rng`；`smoke` 使用确定性伪随机源；`online`/`server` 对定时事件留出合理等待窗口，避免依赖机器速度的硬编码过短超时。
- 数据清理：测试结束关闭服务器/WS，临时目录可安全删除；测试不应向真实 `SS_DATA` 或仓库 `data/` 写入。

### 3.3 工具与断言方式

- 使用 Node 内置 `assert` / 自定义 `ok`/`eq` 断言与测试驱动函数；`test/run.js` 作为统一包装，检查退出码、各套成功标记并拒绝 `FAIL`/`SKIP`/`FAILED`。
- `test/server.js` 通过 `require('../server.js')` 启动内存/本地测试服务器，使用 HTTP 请求与原生/Node WebSocket 客户端验证 REST/WS 行为。
- `test/dom.js` 使用 `jsdom` 加载 `index.html`/脚本/样式，检查 DOM 结构、类名、状态变化与关键文本。
- `test/online.js` 使用真实 `server.js` + jsdom 页面模拟多个真人玩家、机器人、看客，验证端到端流程。
- `test/deploy/*.test.sh` 使用 Bash/OpenSSL 断言与临时目录：用本地 git/`file://` fixture 验证 `local-user-source.sh` 的环境×版本策略、manifest 生成与 GitHub 镜像候选生成，source `dep/lib/*.sh` 验证模板渲染与白名单清单解析，执行 `local-user-deploy.sh --dry-run` 正反例矩阵（含清单缺失/坏哈希/环境不一致），source `dep/tls-cert.sh`（入口加 `BASH_SOURCE` 守卫）验证参数/配置/登记/认证解析/证书 SAN/部署前检查；不调用真实 certbot/Nginx、不写系统目录。
- `e2e/game.spec.js` 使用 Playwright Chromium，`playwright.config.js` 的 `webServer` 启动真实 `node server.js`（测试端口与临时 `SS_DATA`），覆盖健康忠告、设置/规则弹窗、双人同屏、在线双页开桌落座、移动端菜单与无横向溢出、手机横屏全屏叠层/抽屉/紧凑弹窗/「推荐▾」评估覆盖层、手机竖屏单屏两行手牌与双人标签、PC 单行应用栏/紧凑档/Esc/F/hover、PAD 横屏左栏收起/评估横条、PAD 竖屏 52dvh 牌桌与悬浮操作簇；首次安装需 `npx playwright install chromium`。
- 欢迎页与真实部署仍通过人工检查清单、截图、`curl`、浏览器 DevTools 完成。

---

## 4. 测试策略与套件清单

### 4.1 测试层级

```text
          人工/目标机验收（真实 Nginx / TLS / systemd / 多设备）
        ┌─────────────────────────────────────────────┐
        │ e2e：Playwright Chromium 真实页面与双页在线   │
        ├─────────────────────────────────────────────┤
        │ online：真实 server + jsdom 多玩家端到端      │
        ├─────────────────────────────────────────────┤
        │ dom：DOM / CSS 契约 / 交互与设置持久化         │
        ├─────────────────────────────────────────────┤
        │ deploy：源码 fixture / 模板 smoke / dry-run / 证书桩 │
        ├─────────────────────────────────────────────┤
        │ server：REST / WS / 心跳 / 静态 / 落盘         │
        ├─────────────────────────────────────────────┤
        │ health-notice：2 秒时序/输入/BFCache（无依赖） │
        ├─────────────────────────────────────────────┤
        │ auto：机器人/托管策略合法性与整局             │
        ├─────────────────────────────────────────────┤
        │ smoke：整场比赛与规则守恒冒烟                 │
        ├─────────────────────────────────────────────┤
        │ rules：规则引擎单元测试（最基础、最快）        │
        └─────────────────────────────────────────────┘
```

### 4.2 套件清单与运行命令

运行目录：仓库根目录 `tractor-poker/`。默认门禁无需 `npm install`：

```bash
npm test                # node test/run.js core：5 套 Node + docs-links + deploy
npm run test:unit       # rules / smoke / auto / health-notice / server
npm run test:docs       # node test/docs-links.js
npm run test:deploy     # bash test/deploy/run.sh
bash -n dep/*.sh dep/lib/*.sh test/deploy/*.sh
```

需要开发依赖（先 `npm install`；首次 E2E 前 `npx playwright install chromium`）：

```bash
npm run test:jsdom      # dom + online（缺 jsdom 会失败，不接受 SKIP）
npm run test:e2e        # node test/run.js e2e → playwright test
npm run test:all        # core + jsdom + e2e
```

| 套件 ID | 文件 | 类型 | 依赖 | 主要目标 | 运行命令 |
| --- | --- | --- | --- | --- | --- |
| T-RULES | `test/rules.js` | 规则单元测试 | 无 | 牌组/牌力/主牌/牌型/拖拉机/跟牌/定主资格与形式/牌风/扣底/升级/评估/理牌/牌风统计/庄位轮转 | `node test/rules.js` |
| T-SMOKE | `test/smoke.js` | 整局冒烟 | 无 | 确定性整场比赛、分数守恒、底牌暗置/抠底、坐庄轮转、游戏结束、结算说明 | `node test/smoke.js` |
| T-AUTO | `test/auto.js` | 策略与托管 | 无 | 六种策略出牌多样性/合法性、整局四家出完、分数守恒、候选评估 | `node test/auto.js` |
| T-SERVER | `test/server.js` | 服务端/协议集成 | 无 | 房间大厅、动作校验、定主两阶段、快照脱敏、静态/缓存/gzip、WS/鉴权/心跳、记录持久化、命名 | `node test/server.js` |
| T-HEALTH | `test/health-notice.js` | 健康忠告组件时序/输入 | 无 | 假 DOM/假时钟：首屏 2 秒、180ms 淡出、真实输入拦截、程序化事件放行、BFCache 重放、可见性暂停/恢复、无持久化访问 | `node test/health-notice.js` |
| T-DOM | `test/dom.js` | DOM/CSS/交互契约 | `jsdom`（缺失打印 SKIP） | 页面结构、统一布局模式（五类形态 + L0–L3 分级）、三栏/响应式契约、PC 单行应用栏/紧凑档、PAD 横竖屏、左栏开关、状态条、评估、前几轮、规则/结算/托管、双人同屏与触摸 P1/P2 标签、通知抽屉、横屏「推荐▾」、竖屏两行手牌、Esc/F 键鼠交互、思考流程、健康忠告静态契约、无 JS 错误 | `node test/dom.js` 或 `npm run test:dom`（包装拒绝 SKIP） |
| T-ONLINE | `test/online.js` | 端到端在线 | `jsdom`（缺失打印 SKIP） | 真实服务 + 多页面：开桌/落座/转桌、看客、托管与接管、回顾落盘、离开回单机、反复进出、定主两阶段 | `node test/online.js` 或 `npm run test:online`（包装拒绝 SKIP） |
| T-DEPLOY | `test/deploy/nginx-render.test.sh`、`local-source.test.sh`、`local-dryrun.test.sh`、`tls-cert.test.sh`、`run.sh` | 部署脚本/源码准备/模板/证书工具测试 | Bash、Git、OpenSSL（无 npm） | `local-user-source.sh` 离线 fixture 矩阵（环境×版本策略、manifest/SHA-256、tar 排除项）；模板渲染 smoke（single/split/端口/证书目录/路由/敏感路径/残留占位失败）；`local-user-deploy.sh --dry-run` 正反例矩阵（含清单缺失/坏哈希/环境不一致）；`tls-cert.sh` CLI/root 守卫/配置/登记/认证解析/证书配对与 SAN/部署前检查 | `npm run test:deploy` 或 `bash test/deploy/run.sh` |
| T-E2E | `e2e/game.spec.js`、`playwright.config.js` | 真实浏览器端到端 | `@playwright/test` + Chromium | 健康忠告展示/拦截/刷新重放/无存储抑制；规则与设置弹窗、双人同屏与字号；在线开桌/房间列表加入/双页落座开局；手机菜单开合、弹窗、无横向溢出；手机横屏全屏叠层/信息抽屉/紧凑弹窗/「推荐▾」评估覆盖层；手机竖屏单屏两行手牌/底部抽屉/双人 P1-P2 标签；PC 1440×900 单行应用栏/三栏/Esc/F/hover 与 1024×768 L1 紧凑档；PAD 横屏 1180×820 左栏收起/评估横条/58×83 手牌；PAD 竖屏 820×1180 无侧栏/52dvh 三乘三牌桌/悬浮操作簇 | `npm run test:e2e` |
| T-DOCS | `test/docs-links.js` | 文档链接检查 | 无 | README/AGENTS/CONTRIBUTING/SECURITY/`doc/**/*.md`/`.github/**/*.md` 相对链接目标存在性 | `node test/docs-links.js` 或 `npm run test:docs` |

> 注意：`dom`、`online` 在找不到 `jsdom` 时会打印 `SKIP` 并以退出码 0 结束。因此 CI/发布门禁必须通过 `test/run.js`/`npm run test:jsdom` 检查日志中确实出现成功标记且无 `SKIP`/`FAIL`，不能只看裸 `node` 命令的退出码。

---

## 5. 测试基线判定

**最近核对**：2027-01-02。**环境**：Linux、Node.js v26.15.1、npm 11.21.3、`jsdom@26.1.0`、`@playwright/test@1.66.1`（Chromium）。具体通过数随用例增删变化，本文档不把固定计数作为门禁。

| 套件 | 命令 | 通过标准 | 覆盖说明 |
| --- | --- | --- | --- |
| T-RULES | `node test/rules.js` | 退出码 0，输出 `ALL RULE UNIT TESTS PASSED` | 规则引擎、定主/评估、理牌分组、发牌牌风等。 |
| T-SMOKE | `node test/smoke.js` | 退出码 0，输出 `ALL SMOKE TESTS PASSED` | 机器人整局自对弈、分数守恒、抠底/升级/牌风。 |
| T-AUTO | `node test/auto.js` | 退出码 0，输出 `ALL AUTO STRATEGY TESTS PASSED` | 6 种托管策略合法性、评估多样性、整局运行。 |
| T-HEALTH | `node test/health-notice.js` | 退出码 0，输出 `health-notice: passed=<N> failed=0` | 纯 Node 假 DOM/假时钟：2 秒/180ms 时序、输入拦截、BFCache、可见性、无持久化。 |
| T-SERVER | `node test/server.js` | 退出码 0，输出 `server: passed=<N> failed=0` | 大厅/裁剪/动作/定主两阶段/落盘/静态缓存压缩/房间 API/鉴权/WS 推送与心跳。 |
| T-DOM | `npm run test:dom`（需 jsdom） | 退出码 0，输出 `ALL DOM TESTS PASSED` 且无 `SKIP`/`FAIL` | 18 个章节：DOM/CSS 契约、弹窗、布局、移动端、双人同屏、规则文案、无 JS 运行时错误；含第 3 步 PC/PAD 静态与交互断言。 |
| T-ONLINE | `npm run test:online`（需 jsdom） | 退出码 0，输出 `online: passed=<N> failed=0` 且无 `SKIP`/`FAIL` | 11 个端到端章节：真实 `server.js` + jsdom 页面。 |
| T-DEPLOY | `npm run test:deploy` | 退出码 0，输出 `deploy: passed=<N> failed=0` 且无 `FAIL`/`SKIP` | 源码准备离线 fixture 矩阵、模板渲染 smoke、dry-run 正反例（含 manifest 校验）、证书脚本 CLI/配置/证书函数桩测试（不执行真实签发/部署）。 |
| T-E2E | `npm run test:e2e` | 退出码 0，输出 `N passed`，无 `skipped`/`failed` | Chromium 真实页面：健康忠告、规则/设置/双人同屏、在线双页、移动端菜单、手机横屏叠层/抽屉/紧凑弹窗/评估覆盖层、手机竖屏两行手牌/底部抽屉/双人标签、PC 应用栏/Esc/F/hover、PC L1 紧凑档、PAD 横屏左栏/评估横条、PAD 竖屏 52dvh 牌桌/悬浮操作簇。 |
| T-DOCS | `node test/docs-links.js` | 退出码 0，输出 `broken=0` | 文档相对链接目标存在性。 |

**判定规则**：退出码 0 + 对应成功标记 + 日志无 `FAIL`/`FAILED`；`dom`/`online` 必须确认不是 `SKIP`（缺 jsdom 时裸命令仍以 0 退出，包装脚本会失败）。`node test/run.js core`/`jsdom`/`e2e`/`all` 统一执行这些检查。若通过数明显变化，应在提交说明/测试报告中记录新增或调整的用例，但不要把固定数字写死为门禁。

---

## 6. 测试用例矩阵

### 6.1 T-RULES：规则引擎单元测试

| 用例组 | 关键验证点 | 对应需求 |
| --- | --- | --- |
| 牌组与洗牌 | 双副 108 张、每副 52 普通 + 大小王、ID 唯一、花色与点数分布、洗牌是排列而非增删。 | FR-01 |
| 牌力与主牌 | 王/级牌/主 2/副 2/主花色普通牌/副牌强度顺序；2 与级牌移出自然序；NT 主牌判定；主牌梯队连续性。 | FR-02 |
| 牌型与跟牌 | 单张、对子、双王对、拖拉机（主牌/副牌、NT）；非连续/不同花色不构成拖拉机；`isLegalPlay` 在领出/跟花色/必须跟对/无花色毙牌或垫牌各分支；`getLegalPlays` 与 `isLegalPlay` 一致。 | FR-02 |
| 轮次结算 | `resolveTrick` 牌型与强度比较、同强度先出胜；`trickPoints` 分值汇总；`kittyMultiplierForTrick` 单/对/2–4 连对倍数。 | FR-02/06 |
| 定主资格与形式 | 必须同时有王/2/级牌；无资格返回空；形式一（单级牌）与形式二（同花色级牌对）生成、强度与压制/锁定；无“王定无主”。 | FR-03 |
| 定主评分 | 不同手牌/主花色/形式二/无主评分单调性与 0–100 边界、verdict 阈值、pros/cons 生成。 | FR-03/09 |
| 扣底评估 | 四种扣牌策略返回恰好 8 张、合法不重复、评分/胜率范围、策略差异。 | FR-05/09 |
| 出牌评估 | `evaluatePlay` 评分范围、`playTier/cardTier/breaksPair/countUnseenBeaters` 行为、候选生成。 | FR-09 |
| 计分与升级 | `advanceRound` 全部分档：大光/小光/双上/守庄/上台不升级/120–199/200+；等级封顶 A；`checkGameOver` 仅“赛前已达 A 且本局获胜”结束；`nextDealerSeat` 连任或顺延到新坐庄队。 | FR-06 |
| 底牌暗置 | 无人定主 `endDeclaring` 置 `kittyFaceDown/kittyPoints`，`skipKitty` 计分计入 0，`kittyAwarded=0/kouDi=false`；暗置底牌不进入 `captured`。 | FR-05/06 |
| 发牌牌风 | 5 种牌风均保持 108 张与每家 25+底 8 守恒；牌风统计目标方向（拖拉机/对子/分数集中/常主集中/单牌）；`balanced` 不调整；`single` 单对限制。 | FR-08 |
| 理牌分组 | 分组键（const/main/四花色）、组内对子相邻、4 种组序×2 方向排序后每张牌仍唯一且排序正确。 | FR-02/12 |

### 6.2 T-SMOKE：整局冒烟

| 用例组 | 关键验证点 | 对应需求 |
| --- | --- | --- |
| 完整比赛 | 按规则自动进行多局直至终局；每局总分 = 200 或暗置调整；升级/庄位轮转符合规则；最终级牌与冠军产生。 | FR-06/07/10 |
| 定主/底牌/扣底 | 定主后用 33 张扣 8 张、`kittyOriginal` 保持 8 张；无人定主时底牌暗置不取不扣；抠底/保底在末轮正确计入。 | FR-03/05/06 |
| 出牌与收分 | 四家出完顺序、轮次赢家、分牌捕获与 `scoreAfter` 一致；整场不出现非法出牌/卡死。 | FR-02/07/10 |
| 座次与结果 | 坐庄人首出、收轮后赢家领出；结算原因文案与升级档位匹配。 | FR-06/12 |

### 6.3 T-AUTO：机器人与托管策略

| 用例组 | 关键验证点 | 对应需求 |
| --- | --- | --- |
| 候选生成与多样性 | `playStrategies` 至少返回 3 种不同候选（候选不足时补齐）、每项含策略/评分/胜率；候选均合法。 | FR-09/11 |
| 六种策略 | `follow/grab/defend/team/control/random` 各自行为特征：省牌、抢分、避分、不压队友/喂分、保留主牌/控场、随机合法；同一手牌不同策略可产生不同选择。 | FR-09/11 |
| 整局托管 | 每种策略驱动完整一局，四家手牌全部出完、无非法牌、得分与总分守恒、抠底状态一致。 | FR-11 |
| 难度行为 | 机器人定主门槛/概率（easy 更保守）、中等/困难合法性；困难记忆注入。 | FR-10 |

### 6.4 T-SERVER：服务端与协议集成（25 个章节）

| 章节/用例组 | 关键验证点 | 对应需求 |
| --- | --- | --- |
| 落座阶段 | 创建房间首人坐东；大厅四方位；加入/落座/看客与计数；房主标识。 | FR-16/17/18 |
| 东家指定机器人 | 三缺一/二缺二/空位设机器人；至少保留 1 真人限制；机器人文雅名唯一。 | FR-17/18 |
| 开局与隐藏信息裁剪 | 四座齐+至少 1 真人可开始；非房主/缺人/缺真人拒绝；开局后快照中他人手牌 `null`、本人可见；底牌/扣牌仅看客或对应条件可见。 | FR-18/19 |
| 动作必须轮到自己 | 非当前出牌人、未到 pending 的定主/扣底/出牌被拒；重复动作/非法牌被拒；令牌/房间/阶段校验。 | FR-19/20 |
| 定主思考·在线房间设置 | 默认定主思考时长、设置校验与广播、非东家设置拒绝、0 值跳过思考。 | FR-04/18 |
| 定主思考·提前行动/重复/非 pending 拒绝 | 合规真人思考期可提前定主或过且只一次；不结束他人思考；重复/非合规/非 pending 拒绝。 | FR-04 |
| 定主·坐庄人服务端拒绝 | 非首局坐庄人提交定主被服务端拒绝（不依赖 UI 隐藏）。 | FR-03/04/19 |
| 定主中·机器人优先且形式二改定 | 思考结束后机器人先行动；机器人/后手可用形式二压过形式一；形式二后不可再改；pending 顺序正确。 | FR-03/04 |
| 完整一局 + 回顾持久化 | 自动/手动完成整局；结束时写入 `round-001.json`；`/api/records`/`/api/record` 可读且字段完整；`recordCount` 更新。 | FR-06/21 |
| 下一局 | `nextRound` 进入下一局，局号递增、庄位/等级/牌风延续、记录列表累加；非 `roundEnd` 拒绝。 | FR-06/18 |
| 真人退出→机器人接管·同名回来 | 牌局中 `leave` 保留座位、宽限后托管/机器人接管；同名再次 join 回原座位并恢复 pending；旧令牌失效。 | FR-20 |
| 大厅进出不留幽灵看客 | 多次进出/转看客/离房后看客名单无重复、无同名幽灵、令牌清理正确。 | FR-17/20 |
| 快照任何阶段都带 lobby | 牌局各阶段快照均含 `lobby` 座位/看客/房主信息，供大厅弹窗展示。 | FR-17/19 |
| 静态服务 | `/` 返回 `index.html`；CSS/JS/图片 MIME 正确；不存在 404；路径穿越 403；非 GET/HEAD 405；HEAD 行为。 | FR-22 |
| 静态资源缓存与压缩 | `index.html` no-store；其他带 ETag/304；gzip 协商与 `Vary`、ETag `:g` 变化；压缩阈值与不可压缩类型；`Accept-Encoding` 缺省回退。 | FR-22、NFR-01/03 |
| 房间接口 | `/api/room` 创建返回房间名/令牌/座位；`/api/join` 加入与 404；`/api/rooms` 列表摘要/冷房间过滤/排序；`/api/state` 404/401/200；`/api/action` 404/401/400/409/200；`/api/stream` 非升级 426。 | FR-16/19/21 |
| 玩家取名策略 | 文雅池 28 字/378 词；二字不重复/顺序合法；自动避开已用名；`isWenyaName` 校验；重复取名回退。 | FR-16/17 |
| 鉴权 | 无令牌/伪造令牌访问 state/action/stream 返回 404/401；看客令牌可见看客快照但不能执行真人动作。 | FR-19/20 |
| 主动拉快照 `/api/state` | 推送未到或重连时按 code+token 返回与 WS `state` 一致的裁剪快照（含 seq）。 | FR-19/20 |
| WS 推送 | 升级成功先 `hello` 后 `state`；动作后收到 `state`；`lastSeq` 去重；广播合并与快照缓存（多连接视角隔离）。 | FR-19/20 |
| WS 鉴权 | 坏路径 404、缺失/错误 token 401、非升级请求 426；握手头校验。 | FR-20 |
| 东家指定机器人并开局 | 通过 HTTP 流程设置机器人、开始、阶段转换；非房主拒绝。 | FR-17/18 |
| 对局中的快照裁剪（WS） | 两个玩家连接各自收到的 `state`：手牌只含自己、他人为 null；看客全明；底牌/扣牌规则符合详设；不泄露令牌/他人隐藏信息。 | FR-17/19 |
| 回顾持久化（HTTP） | 打完一局后 `/api/records` 列表与 `/api/record?round=` 字段与磁盘 JSON 一致；未知局 404。 | FR-21 |
| WebSocket 心跳 | 不回 pong 的连接在 2–3 个心跳周期内被回收（4001）；正常回 pong/协议 pong 的连接可跨越多个周期保持在线；清理后连接表/房间状态广播正常。 | FR-20 |

### 6.5 T-DOM：DOM/CSS/交互契约（18 个章节，含无 JS 运行时错误）

| 章节/用例组 | 关键验证点 | 对应需求 |
| --- | --- | --- |
| CSS 类定义 | 关键类（分组高亮、对子/拖拉机/牌型标签、庄/定主徽章、倒计时、评估、前几轮、得分、结算等）在 `style.css` 中存在或旧死规则已删除。 | FR-12/13/14 |
| 起手牌分组高亮 + 徽章 | 初始手牌分组高亮、定主徽章文案分段与顺序（王→级牌→2）、庄徽章、没有旧“主牌…”错误文案。 | FR-03/12 |
| 理牌分组/发牌牌风 | 六组排序、拖拽整组（含触屏 400ms）契约、默认/重置顺序、牌风选项与设置持久化。 | FR-02/08/14/15 |
| 侧栏/回顾空态/大图标 | 左栏主牌大图标、得分与分牌明细；右栏回顾/欢迎图/人员卡；空态正确。 | FR-12/13 |
| 三栏布局 | `.board` 三列网格；桌面 ≥1000px 不整块隐藏侧栏；窄屏/矮屏上下堆叠与媒体查询；牌桌 3×3 网格、四方名牌与中央出牌区。 | FR-14 |
| 统一布局模式 / 降级分级 | `computeLayout` 纯函数覆盖 5 类形态（pc / pad 横竖屏 / phone 横竖屏）与 L0–L3（PC 紧凑、手机 L2、横屏 <340 / 特大字号 / 窄屏双人 L3）；932px 宽横屏识别为 phone；body 写 `data-layout/data-device/data-orient/data-tier` 与 `layout-*/tier-l*` class；手机状态带强制单行缩减；横屏宽 844 仍走 pev 缩减版；设计令牌与 `data-component` 语义标记齐全；第 2/3 步静态 CSS/HTML/JS 契约齐备。 | FR-14 |
| 第 2 步手机/抽屉/双人/看客 | 主牌药丸按钮打开/关闭统一「本局信息」抽屉，内容含当前定主/本局得分/对局概况/本房人员，抽屉内入口切到原 `#modalCounter/#modalRecent/#modalLiveScore`；手机横屏「推荐▾」默认收起、点击切 `body.eval-open` 与 `aria-expanded`；手机竖屏 25 张手牌自动 `hand-two-row` 且列数 `ceil(n/2)`；触摸端双人 `handTabMode/syncHandTabs` 与点击 `#handTab0/#handTab2` 只显隐当前手牌/工具栏，PC 恢复两行；恢复 PC 后覆盖层复位。 | FR-07/12/14 |
| 第 3 步 PC / PAD / 键鼠 | PC `body[data-layout="pc"]` CSS Grid 单行应用栏（topbar+statusbar 同行）、三栏恢复与完整出牌评估；PC L1 紧凑档 52×74 手牌与窄面板；PAD 横屏左栏与 `#btnRailToggle`/`syncRailToggle`、`body.rail-collapsed`、评估横条 `body.eval-open`；PAD 竖屏无侧栏、52dvh 三乘三牌桌与悬浮 `.actionbar`；`Esc` 先关抽屉再关带 `[data-close]` 的顶层非阻断弹窗（不关 `#modalDeclare/#modalKitty/#modalResult/#modalGameOver`、输入聚焦不抢键）；`F` 全屏（输入焦点/修饰键忽略）；`chipTrump` 的 `aria-expanded` 同步；跨转屏保留 `G.railCollapsed`。 | FR-12/14 |
| 玩家取名策略 | 浏览器端 `naming.js` 生成与校验与 Node 一致。 | FR-16 |
| 庄/定主徽章 | 桌面/手牌/侧栏徽章展示与定主信息一致。 | FR-03/12 |
| 推荐出牌/牌型标签 | 选牌牌型标签、推荐出牌轮换、评估候选显示。 | FR-09/12 |
| 状态条药丸缩减 + 重连 | 状态条完整/缩减文案与 `sb-compact` 类；在线重连药丸 `.reconnect` 光标/点击重连语义；`chipRoom` 显隐。 | FR-12/14/20 |
| 出牌评估 | 六策略列表、最佳标记、推荐轮换、PEV 三级缩减、移动端仅缩减版、量测期间关闭过渡。 | FR-09/14 |
| 前几轮出牌 | 默认/切换 1/2/3/5/全部；两行×两家布局；①②③④顺序；无记录空态。 | FR-13 |
| 规则弹窗 | 规则文案包含定主、牌型、计分、升级、简化边界；弹窗可通过关闭按钮/× 或全局 `Esc` 开关；流程弹窗不受 Esc 影响。 | FR-12 |
| 托管整局 + 结算 | 托管开/关、进度、整局运行至结算；结算/统计弹窗内容与得分明细。 | FR-07/11/13 |
| 本局得分分牌明细 + 侧栏回顾 | 得分卡与分牌列表、回顾入口、暗置/抠底分支显示正确。 | FR-05/06/13 |
| 定主弹窗/抠底分支 | 资格不足/可定主/被压选项/形式二锁定提示；扣底弹窗/策略评估/一键套用；底牌暗置分支不取不扣。 | FR-03/04/05/09 |
| 双人同屏·玩家2 | 对家切真人后玩家 2 独立手牌/工具栏/分组顺序/托管开关/操作流转；双方轮转正确。 | FR-07/12/15 |
| 本地定主思考 | 思考倒计时显示、立即开始定主只影响本人、思考走满后机器人优先、无残留按钮/无未捕获错误；本地测试页错误捕获。 | FR-04 |
| 无 JS 运行时错误 | 加载、交互、切页/弹窗全过程 `window.onerror` 无异常。 | NFR-04/05/06 |
| 健康忠告静态契约（无 jsdom 时随 dom 套件 SKIP） | 公共 CSS/JS 已接入；遮罩位于 `body` 首屏顶栏前；标题与四句标准文案齐全；`role=alertdialog`/`aria-modal`/标题关联/`tabindex=-1`；`DURATION_MS=2000`、`pageshow.persisted`、`ev.isTrusted === false`、`visibilitychange`；无 cookie/localStorage/sessionStorage；全屏 fixed、z-index 100000、reduced-motion。 | FR-24 |

### 6.6 T-ONLINE：端到端在线流程（11 个章节）

| 章节/用例组 | 关键验证点 | 对应需求 |
| --- | --- | --- |
| 开桌/落座大厅 | 顶栏联网弹窗、开桌表单与房间列表、吉庆房间名、首人自动坐东、四方位徽章/“你”标识、在线徽章、房间列表人员/空位/阶段、点击房间填入、分享/状态条。 | FR-16/17 |
| 真人自选方位 | 第 2 人自动坐北；转看客；看客自选西落座；原座位空出；座位状态实时同步。 | FR-17 |
| 坐东指定机器人 | 空位设机器人、两台机器人文雅名不重复、`bots[]` 标记、坐下真人恢复为真人；三缺一/二缺二适配。 | FR-17/18 |
| 开局·屏幕转桌 | 四座齐开局进入定主；机器人徽章；进入在线后本地思考复位；A（东）视角座位位置（自己下方、下一家右、对家上、上一家左）；B（西）视角转桌；`d()/a()` 换算；无重复牌背。 | FR-18/19 |
| 第 5 个真人→看客 | 满员第 5 人自动看客；看客 `spec-mode`、无自己的手牌、看客入口条 `#specBar` 显示且 `#btnSpecToggle` 折叠/展开 `#specPanel`（文案与 `aria-expanded` 同步）、看客面板四家明牌各 25 张；无旧底牌弹窗/旧说明；牌桌仍四人名牌；看客点主牌药丸打开本局信息抽屉（含房间号）并可关闭。 | FR-17/19 |
| 看客记牌器/本房人员 | 看客记牌器可开关且底牌计数 0/未标注；在座真人/看客都能在右栏“本房人员”看到四方座位、真人/机器人/看客计数与在线/掉线/接管/托管徽章；自己标识正确；不把在座真人误列看客。 | FR-13/17 |
| 第一轮出牌 | 托管由服务端执行；真人 pending 时显示“出牌”按钮且不被定主按钮覆盖；看客/非当前玩家无操作。 | FR-11/19/20 |
| 真人退出→机器人接管 | 牌局中离开保留座位，他人看到“🤖接管中”；本房人员标“掉线 + 接管中”，仍计真人席；机器人接管打完整局。 | FR-20 |
| 回顾·服务端持久化 | 结算/统计历史来自服务端记录；`/api/records` 返回记录且含完整逐轮日志；磁盘 `SS_DATA/<code>/round-001.json` 存在且内容一致。 | FR-13/21 |
| 离开→单机/反复进出 | 离开后摘除 `online-mode/spec-mode`，本地单机牌局恢复；反复进出 4 轮大厅始终有内容、看客名单无重复/无同名幽灵、真正看客保留、右栏人员准确。 | FR-15/20 |
| 在线定主两阶段 | 东家改思考时间=4000ms 同步；非东家修改被拒并回滚；开局双方进入思考倒计时但不自动弹窗；P1/P2 各自“立即开始定主”只开本人；P1 提前过后双方继续倒计时；思考结束后机器人先行动；P2 成为 pending 自动弹窗；提交后关闭且无残留按钮。 | FR-04/18/20 |

### 6.7 T-HEALTH：健康忠告组件测试（`test/health-notice.js`，无需 jsdom）

| 用例组 | 关键验证点 | 对应需求 |
| --- | --- | --- |
| 首屏展示与 2 秒时序 | 脚本加载即 active、遮罩可见、`is-counting`、移除 `aria-hidden`、遮罩获焦；1999ms 仍完整显示；2000ms 进入 `is-leaving`；再 180ms 隐藏并设 `aria-hidden=true`/释放焦点/无残留计时器。 | FR-24 |
| 输入拦截与测试放行 | active 时真实 click/keydown/wheel 被 `preventDefault` + 传播阻断；`isTrusted === false` 程序化事件不被拦截；隐藏后不再拦截真实输入。 | FR-24 |
| BFCache 重放 | 首次结束后 `pageshow.persisted=false` 不重放；`pageshow.persisted=true` 立即重新展示、恢复输入拦截并从 0 重新计满 2 秒 + 180ms。 | FR-24 |
| 可见性暂停/恢复 | 计时 500ms 后切后台暂停并清除 timer；后台停留 5 秒不消失；恢复可见后按剩余约 1500ms 继续，到点淡出隐藏；后台调 `show()` 先显示不计时，前台恢复后计满 2 秒。 | FR-24 |
| 重复 show/dismiss 与无持久化 | `show()` 重置完整 2 秒；`dismiss()` 立即隐藏并清计时器；源码（去注释）不访问 localStorage/sessionStorage/document.cookie，且常量 `DURATION_MS=2000`/`FADE_MS=180`。 | FR-24 |

### 6.8 T-DEPLOY：部署脚本、模板与证书工具（`test/deploy/`，CI 自动运行）

`test/deploy/run.sh` 依次执行四个测试脚本，输出统一 `deploy: passed=<N> failed=0`；`test/run.js core` 与 CI `core` job 会运行它。测试只校验本地参数/模板/函数与本地 git/`file://` fixture，不连接目标机、不调用真实 certbot/Nginx、不写系统目录；不依赖真实网络下载。

| 验证项 | 关键验证点 | 对应需求 |
| --- | --- | --- |
| 脚本语法与静态检查 | `bash -n dep/*.sh dep/lib/*.sh test/deploy/*.sh` 全部通过；旧 `dep/nginx.conf`/`dep/nginx.single.conf` 不存在；CI 守卫 `package.json` 保持 `private` 且无运行时 `dependencies`。 | FR-22/25 |
| 源码准备 fixture 矩阵（`local-source.test.sh`） | 用本地 git 仓库与 `file://` dist/index/下载页 fixture：test+initial 读取本地基线包、仅更新 app tar 与 manifest、不覆盖基线；test+latest-stable 解析最新稳定工具链且保留旧基线、删除输出目录后自动创建；production+initial 取业务 tag `v1.1.0` 与固定基线工具链；production+latest-stable 取最高正式 semver 业务 tag 与最新稳定工具链；Node `SHASUMS256` 不符、production+initial 缺 tag、缺基线包、非法 `--env`/`--version` 拒绝；app tar 顶层 `tractor-poker/` 与排除 `.git`/`node_modules`/`data`/`test`/`e2e`/`doc`；manifest 字段、旧基线哈希、新包内容与 app/包 SHA-256；GitHub 镜像候选顺序/逗号分隔/空字符串关闭/非 GitHub URL 不追加（不访问真实网络）。 | FR-22/25 |
| 模板渲染 smoke（`nginx-render.test.sh`） | 调用 `tp_render_nginx` 渲染：single/system（`user` 指令、HTTP/HTTPS、`http2 on`、HTTP→HTTPS 301、`/` 内部重写欢迎页、`/welcome` 302、`/play/poker` 302 `/poker/`、`/poker/` 反代 Node 根、根 `/api/` 反代、敏感目录/说明文档/`package.json`/欢迎页 404、WebSocket Upgrade/超时、`$uri` 日志格式、安全头、TLS 协议、请求体上限、不含 split 域名/健康忠告注入）；split/自定义端口与证书目录（门户 apex+www 与游戏 server、`/play/poker` 302 游戏子域名并带端口、分离证书目录、游戏反代、欢迎页 404、不含 single 挂载/主机）；single/user（无 `user` 指令、8080/8443/18080、跳转保留端口、运行时目录）；legacy HTTP/2 语法；残留 `@@UNKNOWN@@` 与缺少模板必须失败。 | FR-22/25 |
| 操作机 `--dry-run` 矩阵（`local-dryrun.test.sh`） | fixture 先运行 `local-user-source.sh` 生成 app tar 与 `source-manifest.env`，覆盖 test/system/single/selfsigned+IP、production/user/single/manual、production/system/split/letsencrypt、production/user/split/manual、production/system/selfsigned+`--allow-selfsigned`、自定义端口/路径/Node 主机与 `--runtime-mode` 别名、system 自定义目录/服务名/root 方法、`--help` 与 `--rollback/--reconfigure/--skip-verify/--insecure` 等选项；断言输出正交配置、拓扑、端口、路径、证书目录、TLS 校验、root 策略、源码清单环境/版本与 app commit；反例拒绝缺 `--host`/`--site-mode`、旧 `--domain`、production IP、production 自签未显式允许、user `letsencrypt`、user 低端口、user 自定义系统路径、single 传 `--portal-domain`、split 缺域名/游戏域名是 IP、root SSH 用户、缺 manifest、缺源码包、源码包 SHA-256 与清单不一致、非法清单字段、清单环境与 `--env` 不一致、非法 `--env/--site-mode/--game-base-path`、保留 `/api/`、端口冲突与未知参数。 | FR-22/25 |
| `tls-cert.sh` 桩测试（`tls-cert.test.sh`） | 入口通过 `BASH_SOURCE` 守卫使函数可 source 测试：CLI `--help`/无参数/未知命令/命令顺序/认证方式互斥/`--dns-credentials`/`--manual-cleanup-hook`/manual challenge/renew/status 位置参数/deploy-hook 参数/未知选项；非 root 执行拒绝（root 环境跳过该断言）；`build_lineages` single/split 共享/分离；`sanitize_name`；system `deploy.conf` 加载、user 配置与旧 schema/缺失配置拒绝；`validate_registry_values` 合法与非法 lineage/目录/域名/认证方式/DNS/manual 字段；`resolve_auth_settings` webroot/DNS 插件前缀/manual hooks/非法 email/相对 webroot；`build_certbot_auth_args`；OpenSSL 生成测试证书验证 `cert_pair_valid`/`cert_covers_domains`（不匹配私钥、缺 SAN、通配符只覆盖单层）；`deploy_certificate_from_live` 缺 live 证书时安全失败；deploy-hook 缺 lineage 报错与未知 lineage 忽略返回 0。未覆盖真实 certbot 签发/续期/nginx reload/原子回滚，需目标机验收。 | FR-25 |
| 验收库静态/目标机检查 | HTTP→HTTPS `Location` 精确目标、多主机名 `--resolve`/`--connect-to`、`--verify-tls`/`--insecure`、`--skip-verify` 跳过全部验收、single/split 与高端口 URL 生成由 `verify.sh` 实现并在目标机验收（7.2 节）。 | FR-22/25 |

### 6.9 T-E2E：真实浏览器端到端（`e2e/game.spec.js`，Chromium）

`playwright.config.js` 以 `webServer` 启动真实 `node server.js`（固定测试端口 `18129`，可被 `E2E_PORT` 覆盖；临时 `SS_DATA`，`SS_DECLARE_THINK_MS=0`、`SS_BOT_DELAY_MS=1`、`SS_PLAY_DELAY_MS=5`、`SS_TRICK_MS=5`、`SS_ABSENT_GRACE_MS=500`），每个用例收集 `pageerror` 并要求为空；`test/run.js e2e` 检查 `N passed` 且无 `skipped/failed`。

| 用例 | 关键验证点 | 对应需求 |
| --- | --- | --- |
| 健康忠告 | 首屏可见、标准标题与正文；真实鼠标点击被遮罩拦截、设置弹窗保持隐藏；localStorage/sessionStorage 无 health/notice 抑制键；约 2 秒后隐藏且 25 张手牌可见；刷新后再次显示并再次拦截。 | FR-24 |
| 规则/设置/双人同屏 | 规则弹窗打开/关闭与正文；设置弹窗打开/关闭；切换对家为真人对局重开并出现玩家 2 工具栏与 25 张手牌；字号按钮切换 `fs-large/fs-xl`；无页面错误。 | FR-07/09/12/14/15 |
| 在线双页 | A 开桌获得二字房名并落座东；B 通过房间列表点选房名、填昵称加入并落座北；A 将西/南设为机器人并开始；双方大厅关闭、进入在线牌局、成员卡展示“东家/北家”、状态条显示房名。 | FR-16/17/18/19 |
| 手机视口 | 390×844 下菜单按钮可见、初始 `aria-expanded=false`、展开后顶栏 `.open` 且规则按钮可见、规则弹窗可开/关；收起后页面/body/手牌区 `scrollWidth` 不超过视口/容器宽度。 | FR-12/14 |
| 手机横屏（第 2 步） | 844×390 下 `data-layout=phone-landscape`、`L2`；无整页滚动/横向溢出；牌桌去白边圆角并占满顶栏下方，状态带与手牌带 fixed 叠加；主牌药丸打开右侧本局信息抽屉；抽屉内记牌入口切到原弹窗且紧凑限高、内部可滚；设置弹窗限高且 body 内部滚动。 | FR-12/14/21 |
| 手机横屏评估覆盖层（第 2 步） | 844×390 进入出牌回合后 `#btnEvalToggle` 可见、`aria-expanded=false`、`#playEval` 隐藏；点击后 `body.eval-open`、`aria-expanded=true`、评估覆盖层在视口内且位于操作栏上方、不撑高页面；再点收起。 | FR-09/14 |
| 手机竖屏双人（第 2 步） | 390×844 双人同屏显示 P1/P2 标签并只显示当前手牌/工具栏，点 P2 切到玩家 2 且 25 张牌仍在 DOM；单屏无滚动/横向溢出；手牌 `hand-two-row` 且列数 `ceil(n/2)`；主牌药丸打开底部上推抽屉（宽铺满、贴底）。 | FR-07/12/14 |
| PC 桌面（第 3 步） | 1440×900 下 `data-layout=pc`、`L0`；顶栏与状态条同一行应用栏（同高、无横向溢出）；左右信息栏常驻、牌桌 3×3 与三栏可见；悬停选牌有 hover/选中反馈；`Esc` 先关本局信息抽屉再关规则弹窗（设置/流程弹窗不被误关）；`F` 通过 stub `requestFullscreen` 切换全屏。 | FR-12/14 |
| PC 紧凑档（第 3 步） | 1024×768 下 `data-layout=pc`、`L1`；单行应用栏不挤爆、状态带无横向溢出；手牌 52×74；左右栏与完整出牌评估仍可见。 | FR-09/12/14 |
| PAD 横屏（第 3 步） | 1180×820 粗指针下 `data-layout=pad-landscape`、`L0`；左栏「对局信息」可收起（`body.rail-collapsed`/`aria-expanded`）且牌桌随之铺满；三乘三牌桌与底部 58×83 手牌；`#btnEvalToggle` 展开评估横条且限高内滚；无整页滚动/横向溢出。 | FR-12/14 |
| PAD 竖屏（第 3 步） | 820×1180 粗指针下 `data-layout=pad-portrait`、`L0`；无侧栏；三乘三牌桌高度约 52dvh；底部 58×83 大手牌；有出牌操作时 `.actionbar` 悬浮牌桌右下（隐藏时回流行内）；无横向溢出。 | FR-12/14 |

---

## 7. 人工与部署验收测试

### 7.1 浏览器界面人工检查

| 检查项 | 步骤 | 期望 |
| --- | --- | --- |
| 单机整局 | 桌面 Chrome 打开 `index.html`（或静态服务器），完成定主/扣底/多轮出牌至结算 | 无卡顿/错位/控制台错误；得分、抠底、升级正确；下一局与回顾可用。 |
| 双人同屏 | 设置中开启对家真人，完成两个真人轮流出牌与托管 | 两套工具栏/手牌/分组独立；操作权不串；设置恢复。 |
| 手机竖屏 | 360×640、390×844、430×932 等视口 | 侧栏隐藏/单屏壳；顶栏收进菜单；牌多自动两行；手牌永不内部滚动且无横向溢出；信息抽屉底部上推；双人同屏 P1/P2 标签切换；按钮可点。 |
| 手机横屏 | 844×390、667×375、568×320（L3） | 牌桌毛毡铺满全屏、状态带/手牌带叠加、四家名牌与操作簇在视口内、无整页滚动；「推荐▾」覆盖层可展开；信息抽屉右侧滑出；关键弹窗限高内滚；568×320 进入 L3 仍保留核心要素。 |
| 平板 | 768×1024、820×1180、1180×820、1024×768 | PAD 横屏（1180×820）左栏可收起/展开、三乘三牌桌、58×83 手牌、推荐评估横条可展开收起；PAD 竖屏（820×1180）无侧栏、牌桌约 52dvh、操作簇悬浮牌桌右下；顶栏图标模式；无整页滚动/横向溢出/重叠遮挡。 |
| PC | 1440×900、1024×768、1920×1080 | 顶栏+状态药丸同一行应用栏、左右信息栏常驻、完整出牌评估；1024×768 进入 L1（手牌 52×74、间距收紧、三栏与评估仍在）；鼠标 hover/选中/拖拽反馈、`Esc` 关闭抽屉/非阻断弹窗、`F` 全屏。 |
| 大屏/高分辨率 | 1920×1080、2560×1440 | 牌桌 `--trick-scale` 放大合适；三栏对齐；不溢出。 |
| 字号/全屏/快捷键 | 切换 `Aa` 三档、进入/退出全屏、`Esc`、`F` | 字号与牌面等比；全屏滚动/触摸处理正常，退出恢复布局；`Esc` 先关抽屉/带 `[data-close]` 弹窗（输入框聚焦不抢键、流程弹窗不关），无可关闭层才拦截退出；`F` 切换全屏（输入焦点/修饰键不触发）。 |
| 叠放/拖拽 | 设置五个区域四档；鼠标拖拽整组；触屏长按 400ms 拖动 | 各区叠放变化且可读；分组顺序持久化；对子不拆散。 |
| 欢迎页 `dep/welcome.html` | 桌面/平板/手机竖屏/横屏/矮屏打开；按钮/圆点/方向键/Home/End/滑动 | 主框 80% 居中；2 个 slide 循环；指示点/计数/ARIA 正确；无横向溢出；无脚本错误；备案占位存在；双升扑克卡片链接为 `/play/poker` 且指向正确（split 到游戏子域名、single 到 `GAME_BASE_PATH` 默认 `/poker/`；所有模式主域名 `/` 展示欢迎页）。 |
| 健康忠告（首次打开） | 打开游戏页（或经部署后 `https://poker.example.com/`），观察首屏并尝试点击/键盘操作 | 全屏“健康游戏忠告”约 2 秒（再 180ms 淡出），显示清晰标准文案/进度；期间真实点击、键盘、滚轮、触摸不产生游戏操作；`init()` 不被阻塞；结束后正常操作。 |
| 健康忠告（刷新与 BFCache） | 刷新页面；在游戏页跳转/返回或使用浏览器前进后退触发 BFCache；清除 cookie/localStorage/sessionStorage 后再次打开 | 刷新与 BFCache 返回均重新显示完整 2 秒且拦截真实输入；清 Storage 后不消失/不被抑制；普通返回非 BFCache 仍正常展示。 |
| 健康忠告（可见性/无障碍） | 页面切到后台数秒再切回；开启系统“减少动态效果”；用 Tab/读屏检查遮罩 | 后台暂停计时、切回继续剩余时间；reduced-motion 下无动画但仍显示约 2 秒；`role=alertdialog`/标题描述关联/焦点在遮罩内且结束后释放。 |
| 在线浏览器实测 | 两个浏览器/隐身窗口经 HTTPS 开桌/加入/转看客/断线刷新/同名回座 | 转桌视角正确；刷新先显示健康忠告再缓存渲染并连上；断线后接管、同名回来恢复；WSS 101；回顾可读。 |

### 7.2 部署验收

| 检查项 | 命令/方法 | 期望 |
| --- | --- | --- |
| 源码清单与版本锁定 | 检查操作机 `source-manifest.env` 与目标机上传目录同名清单；核对清单环境/版本策略/业务 commit/六包 SHA-256，确认目标机 Nginx/Node 实际版本与清单一致 | `local-user-deploy.sh` 通过清单校验并上传同一清单；目标机脚本按清单版本编译/安装，不出现本地校验 A、远端构建 B；禁止直接 `source` 清单或跨环境混用。 |
| system Node 服务 | `systemctl status tractor-poker`；`curl -i http://127.0.0.1:8080/api/rooms` | active (running)；HTTP 200 JSON；日志无启动错误；部署目录含 `js/health-notice.js`、`css/health-notice.css`、`dep/nginx.conf.tmpl`。 |
| user 运行时 | `bash ~/tractor-poker-runtime/bin/status.sh`；`curl -i http://127.0.0.1:18080/api/rooms` | 普通用户态 Node/Nginx 运行；Node 仅监听 127.0.0.1:18080（或配置端口）；不调用 root/sudo/apt/系统 systemd；`crontab @reboot` 幂等回退已安装。 |
| Nginx 配置与模板 | system：`nginx -t`、`systemctl reload nginx`、检查 `/etc/nginx/nginx.conf`；user：`runtime/bin/reload-nginx.sh`、检查 `runtime/conf/nginx.conf` 与 `run/nginx.conf.applied.sha256` | 语法通过、重载成功；配置由 `nginx.conf.tmpl` 渲染且无残留占位；single 一个主 HTTPS server，split 门户 portal_hosts（含 apex+www）与游戏两个 HTTPS server；证书目录/Node 上游/日志路径与 `deploy.conf` 一致；配置 hash stamp 与当前一致。 |
| HTTP→HTTPS | `curl -I http://<门户 apex>/`、`http://www.<门户 apex>/`、`http://<游戏子域名>/`（single 对 `<PUBLIC_HOST>`；user 带 `:<HTTP_PORT>`） | 301/302 到 HTTPS，且 `Location` 精确等于 `https://<host><HTTPS端口后缀>/`；ACME 校验目录保留。 |
| 主域名/门户欢迎页 | `curl -I https://<门户 apex>/`、`/welcome.html`、`/welcome`、`/img/favicon.png`（single 对 `<PUBLIC_HOST>`；www 同样检查；user 用 `:8443`） | `/`、`/welcome.html` 200 且含主题文案/双升扑克 `/play/poker`；`/welcome` 302 到 `/welcome.html`；split 门户 favicon 200；证书链有效（test 自签可用 `-k` + `--resolve`；production 严格校验）。 |
| single 路由 | `curl -I https://<PUBLIC_HOST>/play/poker`、`/poker`、`/poker/`、`/api/rooms`、`/server.js`、`/data/`、`/test/server.js`、`/poker/server.js`、`/poker/dep/welcome.html`、`/unknown` | `/play/poker`、`/poker` 302 到 `GAME_BASE_PATH`（默认 `/poker/`）；`/poker/` 200 游戏且含健康忠告标记；根 `/api/rooms` 200；根与 `/poker/` 前缀敏感路径及 `/unknown` 均 404，不暴露源码/数据。 |
| split 入口与门户最小暴露面 | `curl -I https://<门户 apex>/play/poker`（www 相同）、`/server.js`、`/dep/welcome.html`、`/test/server.js`、`/api/rooms` | `/play/poker` 302 到 `https://<游戏子域名>/`；门户非白名单路径（含 `/api/`）均 404。 |
| split 游戏子域名与健康标记 | `curl -s https://<游戏子域名>/`、`/css/health-notice.css`、`/js/health-notice.js`、`/css/style.css`、`/api/rooms` | `/` 200 且含 `id="healthGameNotice"` 与“健康游戏忠告”；公共 CSS/JS 200；`/api/rooms` 200 JSON；浏览器首次打开/刷新/BFCache 均展示约 2 秒。 |
| 证书 SAN 与权限 | `openssl x509 -in <证书目录>/fullchain.pem -noout -subject -ext subjectAltName`；`openssl s_client -servername <主机名> -connect <主机名>:<HTTPS端口>`；`sudo bash dep/tls-cert.sh status --conf /etc/tractor-poker/deploy.conf`（system） | single 证书覆盖 `<PUBLIC_HOST>`（测试含 IP SAN）；split 共享证书覆盖 apex/www/游戏子域名（或通配符），分目录时分别覆盖门户/游戏；目录 700、私钥 600；`status` 无 live 缺失/域名不一致/SAN 不覆盖/配对错误。 |
| 敏感路径屏蔽 | `curl -I https://<游戏子域名>/welcome.html`、`/welcome`、`/server.js`、`/server.js/`、`/README.md`、`/test/server.js`、`/.git/config`、`/data/`、`/dep/welcome.html` | 均 404（Nginx 层），不泄露文件内容；单域名根与游戏前缀重复核对。 |
| WSS 长连接与真实对局 | 浏览器 DevTools → Network → WS `/api/stream?...`；两个浏览器/窗口开桌设机器人并完成一局 | 状态 101、`wss://`、心跳期间不断线；牌局推进、`SS_DATA/<房间名>/round-001.json` 落盘、`/api/records` 可读；重启服务后记录仍可读。 |
| Token 不入访问日志 | 触发 `/api/stream` 后查看 Nginx access log | 日志中不出现 `token=` 查询串（模板使用 `$uri` 且不含 `$args`）。 |
| 旧配置/旧模式不兼容 | 尝试旧 `--domain` 参数或缺少 `SITE_MODE` 等新字段的旧 `deploy.conf` | local 脚本明确拒绝旧参数/缺字段；远端旧配置判断不匹配并触发 root 重配（system）；`dep/nginx.conf`/`nginx.single.conf` 不存在。 |
| 权限边界与防火墙 | system：核对受限 sudoers、配置匹配重复部署不执行 root；user：重复部署不调用 root/sudo/apt/systemd，外网访问 Node 端口（system 8080 / user 18080） | system 日常发布无需 root 密码；user 全程普通用户且端口 >=1024；Node 端口公网超时/拒绝，仅对外 HTTPS/HTTP 端口可访问（system 默认 80/443，user 默认 8080/8443）。 |
| 备份/恢复与回滚 | 按运维方案备份 `SS_DATA` 并恢复；分别演练 `ecs-user-deploy.sh --rollback` 与 `ecs-only-user-deploy.sh --rollback` | `/api/records` 读取恢复记录无权限错误；回滚包校验 `server.js`，回滚前默认再备份当前代码，回滚后语法检查/重启/探活通过；`--skip-verify` 仅跳过验收不跳过部署。 |

---

## 8. 进入准则、退出准则与缺陷管理

### 8.1 进入测试准则

- 需求/设计已更新，代码通过基本语法检查（如 `node --check server.js`、`node --check js/engine.js` 等）。
- 测试环境具备 Node.js；运行 DOM/在线套件时 `jsdom` 可解析，运行 E2E 时 Playwright Chromium 可用（不得以 `SKIP` 作为发布依据）。
- 测试不依赖真实生产数据；临时目录可写；端口可用或由测试自行选择。
- 变更点对应的测试已补充或明确回归范围。

### 8.2 退出/发布准则

1. 自动化门禁全部通过：`npm test`（5 套 Node 核心 + 文档链接 + 部署脚本测试）无失败；`npm run test:jsdom`（`dom`/`online`）无 `SKIP`/失败；`npm run test:e2e`（Chromium 真实页面）无 `skipped`/失败；`bash -n dep/*.sh dep/lib/*.sh test/deploy/*.sh` 与 `git diff --check` 通过。
2. 新增/修改功能有对应测试或人工验收记录；无 S1/S2 级未关闭缺陷。
3. 人工界面检查与目标机部署验收清单通过；健康忠告首屏/刷新/BFCache 2 秒与输入拦截实测通过；single 主域名 `/` 欢迎页与 `/play/poker`→`/poker/`、split 门户 apex/www `/play/poker`→游戏子域名、游戏入口、single 根 `/api/` 与证书 SAN 实测通过；欢迎页占位备案号在正式上线前已替换。部署自动化测试通过不能替代真实证书签发/Nginx/systemd 目标机演练。
4. 文档与代码/配置一致（环境变量、接口、路径、链接、测试命令、双/单域名行为）；README/用户指南/架构/ADR/Skill/CI 描述同步。
5. 发布包含 `js/health-notice.js`/`css/health-notice.css` 且不含 `node_modules/`、测试临时数据/敏感令牌/证书私钥；备份已完成。

### 8.3 缺陷分级

| 级别 | 定义 | 示例 | 处理要求 |
| --- | --- | --- | --- |
| S1 致命 | 数据安全、服务不可用、规则严重错误、无法开局/整局卡死 | 泄露他人手牌、分数不守恒、服务启动失败、房间动作导致进程崩溃 | 立即阻断发布，修复并补回归测试。 |
| S2 严重 | 核心流程不可用但有绕行、在线断线不恢复、记录丢失 | 无法加入房间、托管不出牌、落盘失败、心跳误杀正常连接 | 发布前必须修复。 |
| S3 一般 | 非核心界面/交互/展示错误、边界规则偏差 | 弹窗文案错、布局轻微错位、某档叠放不理想 | 评估修复或列入已知问题。 |
| S4 轻微 | 错别字、样式小瑕疵、优化建议 | 文案标点、非关键样式 | 可排期处理。 |

### 8.4 缺陷处理流程

1. 记录复现步骤、环境、预期/实际、日志与截图；优先保留最小复现与失败断言。
2. 定位所属层：规则（engine）、策略（bots）、房间（table）、传输（server/ws/net）、表现（app/css/health-notice）、部署（nginx/scripts）。
3. 修复后补充/调整自动化测试，确保先失败后通过；按改动范围运行 `npm test`，涉及 DOM/在线运行 `npm run test:jsdom`，涉及页面/交互运行 `npm run test:e2e`（不得以 `SKIP` 代替执行）。
4. 涉及协议/数据格式/部署路径变更同步更新详细设计、运维方案与测试矩阵；S1/S2 需复盘根因。

---

## 9. 风险与应对

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| `jsdom` 缺失导致 `dom`/`online` SKIP | 裸命令退出码仍为 0，误判通过 | 统一使用 `npm run test:jsdom`/`test/run.js`，检查成功标记并拒绝 `SKIP`/`FAIL`，CI 使用 `npm ci` 安装锁定开发依赖。 |
| 真实浏览器/移动端问题在 jsdom 中不可见 | 响应式、遮罩拦截或 Playwright MCP 探索问题漏测 | 运行 `npm run test:e2e`（Chromium），保留 7.1 节多视口人工检查；MCP 仅辅助探索，回归需固化为 E2E。 |
| 在线/心跳测试依赖定时器与机器负载 | 偶发超时/抖动 | 使用缩短的测试延时、合理等待窗口；避免并行运行多个占用端口的套件；失败先区分真实回归与环境抖动。 |
| 随机牌局偶发边界 | 冒烟/自动测试不稳定 | 规则/策略断言用固定输入或确定性 `rng`；整局测试保留足够不变量断言（守恒、合法、四家出完）。 |
| jsdom 无法验证真实布局/触摸 | 响应式或手势缺陷漏测 | 保留 DOM/CSS 契约测试与 Playwright E2E，并在发布前进行 7.1 多视口人工检查；必要时补充截图对比。 |
| 测试污染数据/端口冲突 | 干扰开发或真实记录 | 使用临时目录与测试注入；测试前后清理；不把默认 `data/` 当测试目录。 |
| 仅测单机未测在线差异 | 在线状态机/脱敏/重连回归 | `server` 与 `online` 作为发布必跑；任何 `table.js`/`server.js`/`net.js` 改动必须同时跑两套。 |
| 部署配置未实测 | HTTPS/WSS/屏蔽路径失效；模板/dry-run 自动化通过但目标机仍异常 | `npm run test:deploy` 持续覆盖模板渲染、dry-run 正反例与证书参数/函数；按 7.2 在预发或生产低峰完整验收真实证书、Nginx、systemd/service 与 WSS；证书到期前续期演练；核对 single/split 主域名 `/` 欢迎页、`/play/poker` 精确跳转、根 `/api/`、证书 SAN 与 system/user 权限边界。 |
| 发布包过旧缺少健康忠告/新部署资产 | 游戏首屏无遮罩、部署脚本关键文件检查失败或仍为旧模板配置 | 部署前运行 `dep/local-user-source.sh` 重新准备源码与 `source-manifest.env`，确认业务包含 `js/health-notice.js`/`css/health-notice.css`/`dep/nginx.conf.tmpl`/`dep/lib/`（含 `source.sh`）/`dep/local-user-source.sh`/`dep/ecs-only-user-deploy.sh`/`dep/tls-cert.sh`；`--check-public`/人工验证健康忠告与 single/split 路由。 |
| 健康忠告计时/BFCache/输入拦截回归 | 遮罩过早点消失、刷新不重放或真实操作穿透 | `T-HEALTH` 无依赖时序测试 + `T-DOM` 静态断言必须运行；真实浏览器验证打开/刷新/BFCache、可见性切换、reduced-motion 与清 Storage；禁止用持久化存储抑制。 |
| 证书 SAN 漏域名或续期遗漏 | 门户 apex/www、游戏子域名或 single 主机名证书告警/不可用 | 上线前用 `tls-cert.sh status`/`openssl` 核对 SAN/有效期/私钥配对；多游戏子域名优先 DNS-01 通配符；续期/部署失败自动回滚 `.prev`，复验入口。 |
| 欢迎页/备案信息占位遗漏 | 合规问题 | 上线检查清单逐项核对备案号、`/play/poker` 链接与品牌文案。 |

---

## 10. 需求追踪矩阵

| 需求 | 主要测试套件/章节 | 人工/部署检查 |
| --- | --- | --- |
| FR-01 | T-RULES 牌组/发牌；T-SMOKE 整局；T-SERVER 开局后手牌数量 | — |
| FR-02 | T-RULES 牌力/牌型/跟牌/拖拉机/结算/理牌；T-DOM 分组/排序 | 实际手感抽查 |
| FR-03 | T-RULES 定主资格/形式/评分；T-DOM 定主徽章/弹窗；T-SERVER 坐庄人拒绝/机器人形式二；T-ONLINE 定主阶段 | 弹窗交互检查 |
| FR-04 | T-SERVER 定主思考章节；T-DOM 本地定主思考；T-ONLINE 在线定主两阶段 | 在线两人实测 |
| FR-05 | T-RULES 底牌暗置/扣底评估；T-SMOKE；T-DOM 抠底分支；T-SERVER 底牌裁剪 | 暗置局展示检查 |
| FR-06 | T-RULES 计分/升级/游戏结束；T-SMOKE 整场；T-SERVER 完整一局/下一局；T-DOM 结算 | 一局人工核算 |
| FR-07 | T-DOM 双人同屏；T-ONLINE 单机恢复 | 双人同屏实测 |
| FR-08 | T-RULES 发牌牌风；T-SMOKE；T-DOM 牌风设置；T-SERVER/ONLINE 房间设置同步 | 牌风统计抽查 |
| FR-09 | T-RULES 扣牌/出牌评估；T-AUTO 六策略候选；T-DOM 评估/推荐；T-ONLINE 评估可用 | 界面评估可读性 |
| FR-10 | T-RULES 机器人相关；T-SMOKE；T-AUTO 难度/策略行为 | 难度体感抽查 |
| FR-11 | T-AUTO 六策略整局；T-DOM 托管整局；T-SERVER 托管动作；T-ONLINE 服务端托管/接管 | 在线托管实测 |
| FR-12 | T-DOM 主界面/弹窗/规则/状态条；T-ONLINE 大厅/多人面板 | 多视口布局 |
| FR-13 | T-DOM 记牌/前几轮/回顾/得分；T-ONLINE 服务端回顾 | 换浏览器回看 |
| FR-14 | T-DOM 三栏/移动端/PEV/叠放/字号；CSS 媒体查询契约 | 7.1 多尺寸人工检查 |
| FR-15 | T-DOM 设置持久化/分组；T-ONLINE 反复进出/刷新 | 刷新/重启浏览器验证 |
| FR-16 | T-SERVER 房间接口/命名；T-ONLINE 开桌/房间列表 | 深链 `?room=` 实测 |
| FR-17 | T-SERVER 落座/看客/大厅/幽灵；T-ONLINE 大厅/看客/人员 | 多浏览器实测 |
| FR-18 | T-SERVER 房主/机器人/设置/开局；T-ONLINE 东家设置与开始 | 非东家尝试操作 |
| FR-19 | T-SERVER 动作校验/裁剪/鉴权/WS 裁剪；T-ONLINE 转桌/看客/出牌；`net` 只读门面 | DevTools 检查快照 |
| FR-20 | T-SERVER 心跳/同名回来/WS 鉴权/主动拉快照；T-ONLINE 退出接管/反复进出 | 断网/刷新/代理超时实测 |
| FR-21 | T-SERVER 完整一局记录/HTTP 记录/下一局；T-ONLINE 磁盘记录 | 重启后记录检查、备份恢复 |
| FR-22 | T-SERVER 静态/缓存压缩/路径穿越/body 限制；T-SERVER 环境变量；T-DEPLOY 源码准备 fixture、清单/SHA-256 校验、模板渲染 smoke 与 dry-run 矩阵 | 7.2 部署验收全部项（含源码清单与版本锁定） |
| FR-23 | T-E2E 页面加载/健康忠告与单机入口；欢迎页 jsdom 交互检查（人工/脚本）、占位备案检查、`/play/poker` 入口静态与 T-DEPLOY 模板渲染 smoke | 7.1 欢迎页多尺寸；7.2 门户欢迎页与双升扑克跳转 |
| FR-24 | T-HEALTH 全部用例组；T-DOM 健康忠告静态契约；T-E2E 健康忠告真实点击拦截/刷新重放/无存储抑制 | 7.1 健康忠告打开/刷新/BFCache/可见性/无障碍；7.2 游戏健康标记与公共资产 |
| FR-25 | T-SERVER 静态/路径安全；T-DEPLOY 源码准备 fixture、清单/SHA-256/环境一致性校验、模板渲染 smoke、dry-run 矩阵、`tls-cert.sh` 参数/配置/证书函数桩测试；脚本/模板审查 | 7.2 single/split 主域名欢迎页、`/play/poker` 跳转、根 `/api/`、证书 SAN、敏感路径 404、旧模式拒绝与 `--check-public` |
| NFR-01 | T-SERVER 缓存压缩/广播去重/快照缓存；性能参考 | 上线前压测按需 |
| NFR-02 | T-SERVER 心跳/落盘/坏文件；T-ONLINE 断线/接管/刷新 | 断网恢复演练 |
| NFR-03 | T-SERVER 路径穿越/鉴权/裁剪/body 限制 | 7.2 屏蔽路径/日志/TLS 检查 |
| NFR-04 | T-DOM 弹窗关闭按钮/字号/叠放、全局 Esc 关闭抽屉与非阻断弹窗（不关流程弹窗/输入焦点不抢键）、`F` 全屏、`aria-expanded`；T-E2E PC 键盘实测；欢迎页键盘/ARIA；全屏 Esc 协同拦截 | 7.1 人工检查键盘可见焦点环、Esc/F 行为与欢迎页减少动效 |
| NFR-05 | T-DOM 无 JS 错误；T-ONLINE jsdom | 主流浏览器抽查 |
| NFR-06 | 全部套件；代码结构审查 | 文档链接/目录检查 |
| NFR-07/08 | T-SERVER 静态与记录；启动控制 | 7.2 systemd/Nginx/探活/备份 |
| NFR-09 | 仓库 LICENSE；欢迎页占位 | 上线前替换真实备案号 |

---

## 11. 测试报告模板与回归清单

### 11.1 测试报告模板

```markdown
# 测试报告（YYYY-MM-DD）

- 代码版本/提交：<git rev-parse HEAD 或工作区说明>
- 环境：<OS / Node 版本 / jsdom 版本>
- 执行范围：<core（rules/smoke/auto/health-notice/server/docs-links/deploy） / jsdom（dom/online） / e2e / 人工 / 目标机部署>

| 套件 | 退出码 | 通过数 | 失败数 | 备注 |
| --- | --- | --- | --- | --- |
| rules |  |  |  |  |
| smoke |  |  |  |  |
| auto |  |  |  |  |
| health-notice |  |  |  | 无额外依赖 |
| server |  |  |  |  |
| dom |  |  |  | 需 jsdom，确认无 SKIP |
| online |  |  |  | 需 jsdom，确认无 SKIP |
| deploy |  |  |  | 源码准备 fixture / 模板 smoke / dry-run 矩阵（manifest 校验）/ 证书桩测试 |
| e2e |  |  |  | Playwright Chromium，确认无 skipped |
| docs-links |  |  |  | 无额外依赖 |

- 失败/跳过明细：<用例、日志、关联缺陷>
- 人工/部署验收：<通过项、异常项>
- 结论：<通过 / 有条件通过 / 不通过>
- 附件：<日志路径、截图、部署检查记录>
```

### 11.2 最小回归清单

- [ ] `npm test` 退出码 0，输出包含各套成功标记与 `deploy: passed=<N> failed=0`、`test-run(core): ... failed=0 suites`
- [ ] `npm run test:jsdom` 退出码 0，`dom`/`online` 均实际执行（非 `SKIP`）
- [ ] `npm run test:e2e` 退出码 0，Playwright 输出 `N passed` 且无 `skipped/failed`
- [ ] `bash -n dep/*.sh dep/lib/*.sh test/deploy/*.sh` 与 `git diff --check` 通过
- [ ] 检查日志无 `SKIP`、无未捕获异常、无端口/临时目录残留
- [ ] 修改涉及界面时完成多视口人工检查（E2E 覆盖健康忠告、设置/规则、双人同屏、在线双页、手机无横向溢出、手机横屏叠层/抽屉/紧凑弹窗/评估覆盖层、手机竖屏两行手牌/双人标签、PC 单行应用栏/L1 紧凑档/Esc/F/hover、PAD 横屏左栏/评估横条与 PAD 竖屏 52dvh 牌桌/悬浮操作簇）
- [ ] 修改涉及健康忠告时实测打开、刷新、BFCache 重放与真实输入拦截
- [ ] 修改涉及服务端/协议时完成 HTTPS/WSS、single/split 路由、根 `/api/` 与敏感路径屏蔽检查
- [ ] 修改涉及源码准备/部署脚本/模板/证书工具时运行 `npm run test:deploy`（含 `local-user-source.sh` fixture 与 dry-run manifest 校验），并按改动范围执行目标机/实机 `--check-public`、证书签发/续期与 Nginx reload 验收
- [ ] 文档链接、环境变量、接口字段与代码一致（`npm run test:docs`）

---

*最近一次核对：2027-01-02，Linux + Node.js v26.15.1、npm 11.21.3，开发依赖 `jsdom@26.1.0`、`@playwright/test@1.66.1`（Chromium）。`npm test`（核心 Node 5 套 + 文档链接 + 部署脚本测试）、`npm run test:jsdom` 与 `npm run test:e2e`（含 PC 1440×900 / 1024×768、PAD 横屏 1180×820、PAD 竖屏 820×1180 四个第 3 步用例）均实际执行并通过；判定以成功标记 + 无 `SKIP`/`FAIL`/`skipped` 为准，不记录固定计数作为门禁。`test/deploy/` 已入库并由 CI `core` job 执行，覆盖 `local-user-source.sh` 离线 fixture 矩阵（环境×版本策略、manifest/SHA-256）、模板渲染 smoke、dry-run 矩阵（含清单/坏哈希/环境不一致）与证书工具参数/校验/证书函数桩测试；真实 Nginx/HTTPS/证书签发/实机部署与浏览器人工验收仍需在目标环境完成。*
"})
