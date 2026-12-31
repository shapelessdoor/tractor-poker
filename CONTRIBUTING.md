# 参与贡献（CONTRIBUTING）

欢迎提交问题、文档改进与代码贡献。提交前请阅读 `AGENTS.md`（项目规则正本）与本文档；玩家玩法与操作说明见 [`doc/USER_GUIDE.md`](doc/USER_GUIDE.md)，长期架构决策见 [`doc/adr/`](doc/adr/README.md)。

## 行为准则

- 尊重不同经验背景的参与者，讨论聚焦问题与代码本身。
- 不提交真实内网/公网 IP、密码、私钥、token、DNS 凭据或真实玩家数据；示例请使用 `<TEST_HOST>`、`203.0.113.x`、`example.com` 等占位。
- 发现安全漏洞请按 [`SECURITY.md`](SECURITY.md) 私下报告，不要公开提交利用细节。

## 开发环境

- Node.js 20 LTS 或更高版本（开发环境实测 Node.js 26）。
- 运行站点、在线服务端与默认测试不需要 `npm install`：仓库刻意保持**零运行时 npm 依赖、无构建、无打包**。
- 可选：运行 `test/dom.js` / `test/online.js` 与 Playwright E2E 需要开发依赖（`jsdom`、`@playwright/test`），仓库根 `package.json` 的 `devDependencies` 仅用于此：

```bash
# 默认门禁（无需 npm install）
npm test                 # Node 核心 + 文档链接 + 部署脚本测试，检查成功标记/禁止 SKIP
npm run test:unit
npm run test:deploy      # bash test/deploy/run.sh
npm run test:docs
bash -n dep/*.sh dep/lib/*.sh test/deploy/*.sh
git diff --check

# 浏览器/DOM 测试（先安装开发依赖）
npm install
npm run test:jsdom       # dom + online（需要 jsdom，禁止 SKIP）
npx playwright install chromium
npm run test:e2e         # Playwright 真实页面端到端
npm run test:all         # core + jsdom + e2e
```

也可以直接预览：

```bash
python3 -m http.server 8000   # 单机静态预览
node server.js                # 在线服务端（默认 http://localhost:8080）
```

> `test/dom.js` / `test/online.js` 找不到 `jsdom` 时会打印 `SKIP` 并以退出码 0 结束。请不要把 `SKIP` 当作通过；`npm run test:jsdom` 与 CI 会检查成功标记并拒绝 `SKIP` / `FAIL`。部署测试（`npm run test:deploy`）覆盖 `local-user-source.sh` 离线 fixture 矩阵（环境×版本策略、manifest/SHA-256、tar 排除项、GitHub 镜像候选生成）、Nginx 模板渲染 smoke、`local-user-deploy.sh --dry-run` 正反例（含清单缺失/坏哈希/环境不一致）与 `tls-cert.sh` 参数/校验/证书函数桩测试；真实上游下载/证书签发/目标机部署仍需按 `doc/OPERATIONS.md` 验收。

## 修改约定

- 保持零运行时依赖、无构建、无打包与经典 `<script>` 加载方式；不引入框架、编译器或打包器；`package.json` 新增包只能进 `devDependencies`。
- 前端沿用 ES5 兼容写法（`var` / `function` / IIFE），不要改成 ES Modules；不要破坏性重命名 UMD 全局名 `ShuangSheng*`。
- 服务端只使用 Node.js 内置模块；优先把可复用逻辑写成纯函数并从 Node 直接测试。
- 单机 `js/app.js` 与在线 `js/table.js` 共用同一套规则语义，改动规则/阶段时两边都要检查。
- 行为、接口、环境变量、部署参数或测试命令变化时，同步更新 `doc/` 下对应文档、`README.md` 与项目专用 Skill（如涉及工作流/命令）；长期决策新增 ADR。
- 部署与源码准备遵循 ADR-0009：先 `bash dep/local-user-source.sh --env <production|test> --version <initial|latest-stable>` 生成源码包与 `source-manifest.env`，再 `bash dep/local-user-deploy.sh` 读取清单校验并部署；test 默认写 `../source/`，production 默认写独立 `../source-production/`，不得跨环境复用清单或直接 `source` 清单；`latest-stable` 不将具体最新版本号写死为门禁。
- 不手改 `.claude/skills/gitnexus-*`；GitNexus 是可选本地工具（配置见 `AGENTS.md`，`.gitnexusrc` 已禁止其改写 `AGENTS.md` / `CLAUDE.md`）。
- 项目级 Playwright MCP 配置在 `opencode.json`，项目 Skill 在 `.opencode/skills/tractor-poker/SKILL.md`；它们不是运行时或 CI 前置依赖。
- 详见 [`AGENTS.md`](AGENTS.md) 的模块边界、测试门禁与安全约定。

## 提交与 PR

- 推荐 Conventional Commits 风格，例如 `fix(nginx): ...`、`feat(deploy): ...`、`docs: ...`；提交保持聚焦。
- PR 请使用 `.github/PULL_REQUEST_TEMPLATE.md`，写明：改动目的、涉及的模块、实际运行的测试命令与结果、文档更新、部署/安全影响。
- 涉及源码准备/部署脚本或 Nginx 模板的改动，请说明已执行的 `bash -n`、`npm run test:deploy`（源码 fixture / 模板 smoke / 清单与 `--dry-run` 矩阵 / 证书桩测试）与目标机验收情况；GitNexus 不覆盖 Shell/Nginx 模板。
- 不要在 PR 或日志中粘贴真实主机地址、密码、私钥或 token。
- 合并前需通过 CI：Node 20/24/26 核心 Node + 文档链接 + 部署测试、Node 24 jsdom 套件与 Chromium Playwright E2E。

## 许可

提交贡献即表示你同意以本项目的 [Apache License 2.0](LICENSE) 许可发布你的贡献。
