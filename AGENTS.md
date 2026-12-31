# AGENTS.md — tractor-poker 协作规则

本文件是本仓库唯一的 AI/协作者规则正本。`CLAUDE.md` 仅通过 `@AGENTS.md` 引入本文件，不得单独维护内容或复制规则。

## 项目快照

- 双升扑克 Web 应用：单机（1 真人 + 3 机器人，或双人同屏）与在线多人共用同一套规则引擎。
- 前端是纯静态 HTML/CSS/JS：**无构建、无打包、无 ES Modules**，由 `index.html` 直接加载经典 `<script>`。
- 共享领域模块（`js/engine.js`、`js/bots.js`、`js/naming.js`）为 UMD，可在浏览器与 Node.js 共用，并暴露全局 `ShuangShengEngine` / `ShuangShengBots` / `ShuangShengNaming`。
- 服务端 `server.js` / `js/table.js` / `js/ws.js` 为 CommonJS，只使用 Node.js 内置模块；**零运行时 npm 依赖**。根目录 `package.json` 仅提供开发/测试脚本与 `devDependencies`（`jsdom`、`@playwright/test`），站点与服务端运行时不使用 `node_modules`。
- 在线模式由服务端权威驱动，手写 RFC 6455 WebSocket；每局记录落盘到 `SS_DATA/<房间名>/round-NNN.json`。
- 部署脚本在 `dep/`，所有模式共用唯一模板 `dep/nginx.conf.tmpl` 与 `dep/lib/*.sh`；配置维度为 `DEPLOY_ENV` × `RUNTIME_MODE` × `SITE_MODE` × `TLS_MODE`。源码准备与部署已解耦：先 `dep/local-user-source.sh` 按环境/版本策略生成六包与 `source-manifest.env`，再 `dep/local-user-deploy.sh` 强制校验清单环境与 SHA-256 并传到目标机锁定同一版本（ADR-0009）。部署测试在 `test/deploy/`。
- 真实浏览器端到端测试在 `e2e/`（Playwright，`playwright.config.js`）；项目级 Playwright MCP 配置在 `opencode.json`，专用 Skill 在 `.opencode/skills/tractor-poker/SKILL.md`。
- 文档与界面默认中文；Node.js 建议 20 LTS 或更高（开发实测 24）。

## 仓库地图与模块边界

| 路径 | 职责 | 修改约束 |
| --- | --- | --- |
| `index.html`、`css/`、`js/app.js`、`js/net.js` | 页面骨架、样式、渲染/交互、单机流程、在线前端编排与通信 | 保持经典脚本与现有 DOM id/契约；改 UI 时兼顾桌面/移动端与无障碍属性 |
| `js/engine.js`、`js/bots.js`、`js/naming.js` | 纯领域逻辑（规则、机器人/托管、取名） | 不依赖 DOM 或 Node 专属 API；不破坏性重命名 UMD 全局名；浏览器与 Node 行为一致 |
| `js/table.js` | 在线房间状态机、阶段推进、快照裁剪、记录落盘 | 单机 `app.js` 与在线 `table.js` 的规则/阶段行为必须一致；隐藏信息只留在服务端 |
| `js/ws.js`、`server.js` | 零依赖 WebSocket、HTTP/REST、静态资源服务与安全边界 | 只用 Node 内置模块；不得放松路径校验、body 限制、静态暴露面与鉴权 |
| `js/health-notice.js`、`css/health-notice.css` | 首屏 2 秒健康游戏忠告公共组件 | 不访问 cookie/Storage 做抑制、不延迟 `init()`；保留 BFCache/可见性/输入拦截行为 |
| `dep/` | 操作机源码准备/ECS 部署驱动、Nginx 模板、证书维护、HTTP/HTTPS 验收 | 公共逻辑放 `dep/lib/`；源码准备与版本锁定按 ADR-0009（先 `local-user-source.sh` 再 `local-user-deploy.sh`）；不得写入真实 IP/密码/私钥/凭据；改动需 `bash -n`、`bash test/deploy/run.sh` 与目标机验收 |
| `test/`、`test/deploy/` | Node/jsdom 测试、文档链接检查、部署脚本测试（源码准备 fixture / 模板渲染 smoke / dry-run 矩阵 / 证书桩测试）与测试入口 `test/run.js` | 新行为/修复必须补测试；缺 `jsdom` 时 `dom/online` 会 `SKIP` 且退出码 0，不能当作通过；Node 测试不依赖 `node_modules`，`e2e` 除外 |
| `e2e/`、`playwright.config.js` | Playwright Chromium 真实页面端到端测试（健康忠告、弹窗/单机、在线双页、移动端） | 依赖仅限 `devDependencies`；测试数据放临时目录，不污染 `data/`；保持无需构建即可对 `node server.js` 运行 |
| `doc/` | 需求、架构/概要设计、用户指南、详细设计、ADR、测试、运维文档 | 行为/接口/命令/配置/部署变化必须同步更新；与代码冲突时以代码与测试为准并修正文档；ADR 记录长期决策 |
| `opencode.json`、`.opencode/skills/` | 项目级 Playwright MCP 与项目专用 Skill | 仅辅助开发，不进入运行时/CI 门槛；MCP/Skill 不可用时不得阻塞任务；不得写真实凭据 |
| `.claude/skills/gitnexus-*` | GitNexus 生成的标准技能说明 | 不手改，由 GitNexus 维护 |
| `.github/` | PR 模板与 CI（Node 20/24/26 核心+部署测试、jsdom、Playwright E2E） | CI 必须实际运行测试并检查成功标记/SKIP；详见 `CONTRIBUTING.md` |

## 常用命令

```bash
# 单机静态预览
python3 -m http.server 8000

# 在线服务端（默认 http://localhost:8080；环境变量见 doc/USER_GUIDE.md）
node server.js

# 默认门禁（无需 npm install：Node 核心 + 文档链接 + 部署脚本测试）
npm test
npm run test:unit
npm run test:deploy
npm run test:docs

# 需要 jsdom / Playwright 的测试（先 npm install；首次 npx playwright install chromium）
npm run test:jsdom       # dom + online，禁止 SKIP
npm run test:e2e
npm run test:all         # core + jsdom + e2e

# 也可以直接运行单套
node test/rules.js
node test/smoke.js
node test/auto.js
node test/health-notice.js
node test/server.js
node test/docs-links.js
node test/dom.js
node test/online.js

# 静态检查
bash -n dep/*.sh dep/lib/*.sh test/deploy/*.sh
git diff --check
```

## 测试门禁（按改动类型）

所有改动至少运行相关无依赖套件、`node test/docs-links.js` 与 `git diff --check`。

- 规则/牌型/评分/机器人/托管：`test/rules.js`、`test/smoke.js`、`test/auto.js`。
- 在线协议/房间/服务端/静态服务：`test/server.js`；有 jsdom 环境时补 `test/online.js`。
- 页面/弹窗/布局/交互/健康忠告：`test/health-notice.js`；有 jsdom 环境时补 `test/dom.js`；真实浏览器布局/交互用 `npm run test:e2e`（或经 Playwright MCP 验证并固化为 E2E）。
- 部署脚本/模板/证书：`bash -n dep/*.sh dep/lib/*.sh test/deploy/*.sh`、`bash test/deploy/run.sh`（`local-user-source.sh` 本地 git/`file://` fixture 环境×版本策略与 manifest/SHA-256、模板渲染 smoke、`local-user-deploy.sh --dry-run` 正反例含清单缺失/坏哈希/环境不一致、`tls-cert.sh` 参数/校验/证书函数桩测试）；真实上游下载/证书签发/Nginx/服务切换或目标机验收仍需另行执行。GitNexus 不解析 Shell/Nginx 模板，不能替代这些检查。
- 文档：`node test/docs-links.js`，并核对命令、环境变量、路径、文件引用与代码一致；ADR/README/用户指南/架构/详细设计/测试/运维同步。

**通过标准**：退出码 0，且日志出现对应成功标记（如 `failed=0`、`ALL ... PASSED`、`deploy: passed=<N> failed=0`、Playwright `N passed`），日志无 `SKIP`、无 `FAIL`、无 `FAILED`。`test/dom.js` 与 `test/online.js` 缺 `jsdom` 时会打印 `SKIP` 并正常退出，**不能只看退出码**；`test/run.js`、`npm run test:jsdom` 与 CI 都会拒绝 `SKIP`。CI 工作流 `.github/workflows/ci.yml` 在 Node 20/24/26 上运行核心 Node + 文档链接 + 部署测试，在 Node 24 上安装 `jsdom`/Playwright 依赖并运行 DOM/在线与 Chromium E2E。

## 编码与安全约定

- 保持零运行时依赖、无构建、无打包；不新增运行时 npm 依赖，不引入框架、编译器或打包器。
- 前端维持 ES5 兼容写法（`var`/`function`/IIFE），不要改为 ES Modules 或依赖新语法。
- 服务端/在线房间仅用 Node 内置模块；优先把可复用逻辑写成纯函数，便于 Node 直接测试。
- 默认中文文案与中文注释；交互控件保留既有 `aria-*`、键盘与移动端触控行为。
- **不得提交真实内网/公网 IP、密码、私钥、token、DNS 凭据或玩家记录**。文档、脚本与示例统一使用 `<TEST_HOST>`、`<PROD_HOST>`、`203.0.113.x`、`example.com` 等占位。
- **源码准备与版本锁定**：遵循 ADR-0009，先运行 `dep/local-user-source.sh` 生成 `source-manifest.env` 再运行 `dep/local-user-deploy.sh`；禁止直接 `source` 解析清单，禁止跨环境混用清单或手工篡改哈希；`latest-stable` 不把易过期的版本号写死为测试/文档门禁。
- 不输出或记录私钥、密码或含 token 的查询串；部署与验收日志需脱敏。`data/` 为运行时目录，不入库。

## 文档约定

- `README.md`：项目入口（功能摘要、快速开始、项目结构、测试/部署摘要、文档导航），详细玩法与操作放 `doc/USER_GUIDE.md`。
- `CONTRIBUTING.md`：贡献流程与本地门禁；`SECURITY.md`：漏洞私下报告渠道与范围。
- `doc/USER_GUIDE.md` 玩家指南；`doc/REQUIREMENTS.md` 需求；`doc/ARCHITECTURE.md` 架构/概要设计/协议/数据/交互界面/部署与需求追踪（原 `HIGH_LEVEL_DESIGN.md` 已合并入内并删除）；`doc/DETAILED_DESIGN.md` 详细设计；`doc/TEST_PLAN.md` 测试方案；`doc/OPERATIONS.md` 运维与部署操作；`doc/adr/` 架构决策记录（ADR）。
- 任一行为、接口、环境变量、部署参数、测试命令变化，必须同步更新对应文档，不能只改代码。
- 不在文档中硬编码易过期的测试计数作为门禁；以 `failed=0` / `ALL ... PASSED` / `broken=0` / `deploy: passed=<N> failed=0` / Playwright `N passed` 且无 `SKIP`、`FAIL` 为准（若记录具体数字，必须注明日期与环境）。
- 文档间使用相对链接并由 `node test/docs-links.js` 校验；文档头部日期/基线保持一致。
- 长期架构/工程决策写入 `doc/adr/` 并在索引登记；不要恢复已合并的 `HIGH_LEVEL_DESIGN.md` 双份正本。

## Git、提交与 PR 规则

- **不要自动 `git commit` 或 `git push`**，除非用户明确要求；不要覆盖、回退或清理用户未提交的改动。
- 提交前运行对应门禁与 `git diff --check`；保持提交聚焦，一个提交只做一类改动。
- 提交信息沿用 Conventional Commits 风格（如 `fix(nginx): ...`、`docs: ...`、`feat(deploy): ...`），说明可用中文。
- 不提交生成物、临时文件、日志、`data/` 或密钥；不重写已发布历史。
- PR 使用 `.github/PULL_REQUEST_TEMPLATE.md`，必须写清改动、实际执行的测试命令与结果、文档更新和安全清单；不要只写“已测试”。
- 发现安全问题按 `SECURITY.md` 私下报告，不要在公开 issue 中贴利用细节或真实凭据。

## 工具使用策略

### Playwright、Playwright MCP 与项目专用 Skill

- 真实浏览器回归使用 `e2e/` 与 `npm run test:e2e`（Playwright Chromium，webServer 启动 `node server.js` 于测试端口与临时 `SS_DATA`）；测试前等待 `#healthGameNotice` 隐藏，不绕过健康忠告；测试产物只进 `test-results/`/`playwright-report/`（已忽略）或 `/tmp/opencode/`。
- 项目级 MCP 配置在 `opencode.json`（`@playwright/mcp` headless + isolated）。它只用于本地交互探索/复现；MCP 不可用或未安装浏览器时直接运行 Playwright 测试/文本搜索，不得阻塞任务。
- 项目专用 Skill 为 `.opencode/skills/tractor-poker/SKILL.md`，汇总项目结构、门禁、部署与 MCP 使用方法；修改流程/命令时同步该 Skill 与 `README.md`/`CONTRIBUTING.md`。
- 这些工具均不属于站点/服务端运行时依赖，不得写入 `dependencies` 或让 `server.js` 依赖它们。

### GitNexus（可选增强，不是贡献门槛）

- GitNexus 是本地代码分析辅助工具，用于理解符号调用、影响面和执行流；未安装、未索引或不可用时，直接使用 `rg`/源码阅读 + 测试，**不得因 GitNexus 阻塞任务或降低门禁**。
- **GitNexus 不得再产生或改写 `CLAUDE.md`，也不得改写 `AGENTS.md`。** 唯一规则正本是 `AGENTS.md`；`CLAUDE.md` 只是单行 `@AGENTS.md` 指针。
- 根目录 `.gitnexusrc` 已设置 `"skipAgentsMd": true`。`gitnexus analyze` 会默认读取它并跳过对 `AGENTS.md` / `CLAUDE.md` 的写入（仍可更新 `.claude/skills/gitnexus-*` 等技能文件）。**不要删除或关闭该配置**。
- 需要建索引时优先运行 `gitnexus analyze --index-only`（仅索引，不写规则/技能文件），或保留 `.gitnexusrc` 的 `skipAgentsMd: true` 后运行 `gitnexus analyze`。**禁止**删除该配置或以其他方式让 GitNexus 重新生成/改写 `CLAUDE.md` 或 `AGENTS.md`；若发现 `CLAUDE.md` 被改写、出现 `<!-- gitnexus:start -->` 块或被重新创建，立即还原 `CLAUDE.md` 为 `@AGENTS.md`、检查 `.gitnexusrc` 并还原 `AGENTS.md` 的手写内容。
- 若 MCP/CLI 可用：改公共符号前先做影响分析（`impact` / `context`），遇到 HIGH/CRITICAL 风险需在回复中提示；`risk: UNKNOWN` 不等于安全，必须用文本搜索确认。不要用纯文本 find/replace 重命名符号。
- GitNexus 不解析 Bash/Nginx 模板/CSS/Markdown，不能替代 `bash -n`、模板 smoke、dry-run 与目标机验收。
- GitNexus 自身许可为 PolyForm Noncommercial 1.0.0，本项目为 Apache-2.0；它不是构建/运行依赖，不要把它加入 CI 或贡献前置条件。
- `.claude/skills/gitnexus-*` 下的技能文件由 GitNexus 生成/维护，不要手改；需要参考时阅读对应 `SKILL.md`。
