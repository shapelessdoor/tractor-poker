# AGENTS.md — tractor-poker 协作规则

本文件是本仓库唯一的 AI/协作者规则正本。`CLAUDE.md` 仅通过 `@AGENTS.md` 引入本文件，不得单独维护内容或复制规则。

## 项目快照

- 双升扑克 Web 应用：单机（1 真人 + 3 机器人，或双人同屏）与在线多人共用同一套规则引擎。
- 前端是纯静态 HTML/CSS/JS：**无构建、无打包、无 ES Modules**，由 `index.html` 直接加载经典 `<script>`。
- 共享领域模块（`js/engine.js`、`js/bots.js`、`js/naming.js`）为 UMD，可在浏览器与 Node.js 共用，并暴露全局 `ShuangShengEngine` / `ShuangShengBots` / `ShuangShengNaming`。
- 服务端 `server.js` / `js/table.js` / `js/ws.js` 为 CommonJS，只使用 Node.js 内置模块；**零运行时 npm 依赖**（仓库无 `package.json`）。
- 在线模式由服务端权威驱动，手写 RFC 6455 WebSocket；每局记录落盘到 `SS_DATA/<房间名>/round-NNN.json`。
- 部署脚本在 `dep/`，所有模式共用唯一模板 `dep/nginx.conf.tmpl` 与 `dep/lib/*.sh`；配置维度为 `DEPLOY_ENV` × `RUNTIME_MODE` × `SITE_MODE` × `TLS_MODE`。
- 文档与界面默认中文；Node.js 建议 20 LTS 或更高（开发实测 24）。

## 仓库地图与模块边界

| 路径 | 职责 | 修改约束 |
| --- | --- | --- |
| `index.html`、`css/`、`js/app.js`、`js/net.js` | 页面骨架、样式、渲染/交互、单机流程、在线前端编排与通信 | 保持经典脚本与现有 DOM id/契约；改 UI 时兼顾桌面/移动端与无障碍属性 |
| `js/engine.js`、`js/bots.js`、`js/naming.js` | 纯领域逻辑（规则、机器人/托管、取名） | 不依赖 DOM 或 Node 专属 API；不破坏性重命名 UMD 全局名；浏览器与 Node 行为一致 |
| `js/table.js` | 在线房间状态机、阶段推进、快照裁剪、记录落盘 | 单机 `app.js` 与在线 `table.js` 的规则/阶段行为必须一致；隐藏信息只留在服务端 |
| `js/ws.js`、`server.js` | 零依赖 WebSocket、HTTP/REST、静态资源服务与安全边界 | 只用 Node 内置模块；不得放松路径校验、body 限制、静态暴露面与鉴权 |
| `js/health-notice.js`、`css/health-notice.css` | 首屏 2 秒健康游戏忠告公共组件 | 不访问 cookie/Storage 做抑制、不延迟 `init()`；保留 BFCache/可见性/输入拦截行为 |
| `dep/` | 操作机/ECS 部署驱动、Nginx 模板、证书维护、HTTP/HTTPS 验收 | 公共逻辑放 `dep/lib/`；不得写入真实 IP/密码/私钥/凭据；改动需 `bash -n`、模板 smoke、`--dry-run` 与目标机验收 |
| `test/` | 零依赖 Node 测试与文档链接检查 | 新行为/修复必须补测试；缺 `jsdom` 时 `dom/online` 会 `SKIP` 且退出码 0，不能当作通过 |
| `doc/` | 需求、架构、概要/详细设计、测试、运维文档 | 行为/接口/命令/配置/部署变化必须同步更新；与代码冲突时以代码与测试为准并修正文档 |
| `.claude/skills/gitnexus-*` | GitNexus 生成的标准技能说明 | 不手改，由 GitNexus 维护 |
| `.github/` | PR 模板与最小 CI | CI 必须实际运行测试并检查成功标记/SKIP；详见 `CONTRIBUTING.md` |

## 常用命令

```bash
# 单机静态预览
python3 -m http.server 8000

# 在线服务端（默认 http://localhost:8080；环境变量见 README）
node server.js

# 无额外依赖测试（默认门禁）
node test/rules.js
node test/smoke.js
node test/auto.js
node test/health-notice.js
node test/server.js
node test/docs-links.js

# 需要 jsdom 的测试（本地可 npm i jsdom，或让 NODE_PATH 指向已有 node_modules）
node test/dom.js
node test/online.js

# 静态检查
bash -n dep/*.sh dep/lib/*.sh
git diff --check
```

## 测试门禁（按改动类型）

所有改动至少运行相关无依赖套件、`node test/docs-links.js` 与 `git diff --check`。

- 规则/牌型/评分/机器人/托管：`test/rules.js`、`test/smoke.js`、`test/auto.js`。
- 在线协议/房间/服务端/静态服务：`test/server.js`；有 jsdom 环境时补 `test/online.js`。
- 页面/弹窗/布局/交互/健康忠告：`test/health-notice.js`；有 jsdom 环境时补 `test/dom.js`。
- 部署脚本/模板/证书：`bash -n dep/*.sh dep/lib/*.sh`；按改动范围执行模板渲染 smoke、`local-user-deploy.sh --dry-run` 正反例、证书相关桩测试或目标机验收。GitNexus 不解析 Shell/Nginx 模板，不能替代这些检查。
- 文档：`node test/docs-links.js`，并核对命令、环境变量、路径、文件引用与代码一致。

**通过标准**：退出码 0，且日志出现对应成功标记（如 `failed=0`、`ALL ... PASSED`），日志无 `SKIP`、无 `FAIL`。`test/dom.js` 与 `test/online.js` 缺 `jsdom` 时会打印 `SKIP` 并正常退出，**不能只看退出码**。CI 工作流 `.github/workflows/ci.yml` 在 Node 20/24 上运行无依赖套件，并临时安装 `jsdom` 运行完整套件。

## 编码与安全约定

- 保持零运行时依赖、无构建、无打包；不新增运行时 npm 依赖，不引入框架、编译器或打包器。
- 前端维持 ES5 兼容写法（`var`/`function`/IIFE），不要改为 ES Modules 或依赖新语法。
- 服务端/在线房间仅用 Node 内置模块；优先把可复用逻辑写成纯函数，便于 Node 直接测试。
- 默认中文文案与中文注释；交互控件保留既有 `aria-*`、键盘与移动端触控行为。
- **不得提交真实内网/公网 IP、密码、私钥、token、DNS 凭据或玩家记录**。文档、脚本与示例统一使用 `<TEST_HOST>`、`<PROD_HOST>`、`203.0.113.x`、`example.com` 等占位。
- 不输出或记录私钥、密码或含 token 的查询串；部署与验收日志需脱敏。`data/` 为运行时目录，不入库。

## 文档约定

- `README.md`：用户入口（玩法、运行、项目结构、测试、部署摘要）。
- `CONTRIBUTING.md`：贡献流程与本地门禁；`SECURITY.md`：漏洞私下报告渠道与范围。
- `doc/REQUIREMENTS.md` 需求；`doc/ARCHITECTURE.md` 架构/协议/数据/部署；`doc/HIGH_LEVEL_DESIGN.md` 概要设计；`doc/DETAILED_DESIGN.md` 详细设计；`doc/TEST_PLAN.md` 测试方案；`doc/OPERATIONS.md` 运维与部署操作。
- 任一行为、接口、环境变量、部署参数、测试命令变化，必须同步更新对应文档，不能只改代码。
- 不在文档中硬编码易过期的测试计数作为门禁；以 `failed=0` / `ALL ... PASSED` 且无 `SKIP` 为准（若记录具体数字，必须注明日期与环境）。
- 文档间使用相对链接并由 `node test/docs-links.js` 校验；文档头部日期/基线保持一致。
- 当前阶段不做大规模文档合并/裁剪；后续阶段再合并 `HIGH_LEVEL_DESIGN.md` 到 `ARCHITECTURE.md`、精简 README 等。

## Git、提交与 PR 规则

- **不要自动 `git commit` 或 `git push`**，除非用户明确要求；不要覆盖、回退或清理用户未提交的改动。
- 提交前运行对应门禁与 `git diff --check`；保持提交聚焦，一个提交只做一类改动。
- 提交信息沿用 Conventional Commits 风格（如 `fix(nginx): ...`、`docs: ...`、`feat(deploy): ...`），说明可用中文。
- 不提交生成物、临时文件、日志、`data/` 或密钥；不重写已发布历史。
- PR 使用 `.github/PULL_REQUEST_TEMPLATE.md`，必须写清改动、实际执行的测试命令与结果、文档更新和安全清单；不要只写“已测试”。
- 发现安全问题按 `SECURITY.md` 私下报告，不要在公开 issue 中贴利用细节或真实凭据。

## 工具使用策略

### GitNexus（可选增强，不是贡献门槛）

- GitNexus 是本地代码分析辅助工具，用于理解符号调用、影响面和执行流；未安装、未索引或不可用时，直接使用 `rg`/源码阅读 + 测试，**不得因 GitNexus 阻塞任务或降低门禁**。
- **GitNexus 不得再产生或改写 `CLAUDE.md`，也不得改写 `AGENTS.md`。** 唯一规则正本是 `AGENTS.md`；`CLAUDE.md` 只是单行 `@AGENTS.md` 指针。
- 根目录 `.gitnexusrc` 已设置 `"skipAgentsMd": true`。`gitnexus analyze` 会默认读取它并跳过对 `AGENTS.md` / `CLAUDE.md` 的写入（仍可更新 `.claude/skills/gitnexus-*` 等技能文件）。**不要删除或关闭该配置**。
- 需要建索引时优先运行 `gitnexus analyze --index-only`（仅索引，不写规则/技能文件），或保留 `.gitnexusrc` 的 `skipAgentsMd: true` 后运行 `gitnexus analyze`。**禁止**删除该配置或以其他方式让 GitNexus 重新生成/改写 `CLAUDE.md` 或 `AGENTS.md`；若发现 `CLAUDE.md` 被改写、出现 `<!-- gitnexus:start -->` 块或被重新创建，立即还原 `CLAUDE.md` 为 `@AGENTS.md`、检查 `.gitnexusrc` 并还原 `AGENTS.md` 的手写内容。
- 若 MCP/CLI 可用：改公共符号前先做影响分析（`impact` / `context`），遇到 HIGH/CRITICAL 风险需在回复中提示；`risk: UNKNOWN` 不等于安全，必须用文本搜索确认。不要用纯文本 find/replace 重命名符号。
- GitNexus 不解析 Bash/Nginx 模板/CSS/Markdown，不能替代 `bash -n`、模板 smoke、dry-run 与目标机验收。
- GitNexus 自身许可为 PolyForm Noncommercial 1.0.0，本项目为 Apache-2.0；它不是构建/运行依赖，不要把它加入 CI 或贡献前置条件。
- `.claude/skills/gitnexus-*` 下的技能文件由 GitNexus 生成/维护，不要手改；需要参考时阅读对应 `SKILL.md`。
