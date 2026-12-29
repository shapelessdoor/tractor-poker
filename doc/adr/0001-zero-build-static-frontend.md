# ADR-0001：零构建静态前端与零运行时 npm 依赖

- 状态：Accepted
- 日期：2026-12-29
- 相关文档：[`ARCHITECTURE.md`](../ARCHITECTURE.md)、[`CONTRIBUTING.md`](../../CONTRIBUTING.md)、[`TEST_PLAN.md`](../TEST_PLAN.md)

## 背景

本项目是小型网页版双升扑克，需要单机离线可玩、在线服务端可独立部署，并尽量降低安装、构建、供应链和长期维护成本。界面使用原生 HTML/CSS/JS，服务端只需要 HTTP、文件系统与 WebSocket 能力。

## 决策

- 前端保持纯静态资产：`index.html` 直接加载经典 `<script>`，无 ES Modules、无打包器、无编译步骤、无运行时 npm 依赖。
- 服务端 `server.js`、`js/table.js`、`js/ws.js` 仅使用 Node.js 内置模块，WebSocket 由 `js/ws.js` 手写实现 RFC 6455 所需子集。
- 共享领域模块以 UMD 暴露浏览器全局与 CommonJS 导出，源码即运行产物。
- 仓库根 `package.json` 仅承载开发/测试脚本与 `devDependencies`（`jsdom`、`@playwright/test`），不声明运行时 `dependencies`；站点与服务器不读取 `node_modules`。
- 可选测试依赖缺失时不得影响站点运行；CI 与本地脚本必须显式检查测试成功标记与 `SKIP`，不能把 `SKIP` 当通过。

## 影响

### 正面

- 改完刷新即可生效，部署包只含源码；无需构建缓存或工具链升级。
- 无运行时第三方包，减少漏洞面与安装失败风险；Node 进程只需内置模块即可启动。
- 浏览器与 Node 共用领域源码，规则测试可直接运行。

### 代价与约束

- `js/app.js` 与 `css/style.css` 体积集中，缺少打包期类型检查与 tree-shaking。
- 前端需维持 ES5 兼容写法（`var`/`function`/IIFE），大型 UI 重构需自律拆分。
- 自研 WebSocket 只覆盖项目所需子集；复杂扩展、压缩等需另行评估。
- 新增 npm 包时只能进入 `devDependencies`，不得被 `server.js` / 前端运行时引用。

## 关联

- `.github/workflows/ci.yml`
- `test/rules.js`、`test/server.js`、`test/dom.js`、`test/online.js`、`e2e/`
- [`ADR-0002`](./0002-shared-umd-domain.md)、[`ADR-0003`](./0003-server-authoritative-ws-http.md)
