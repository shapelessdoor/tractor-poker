# 参与贡献（CONTRIBUTING）

欢迎提交问题、文档改进与代码贡献。提交前请阅读 `AGENTS.md`（项目规则正本）与本文档。

## 行为准则

- 尊重不同经验背景的参与者，讨论聚焦问题与代码本身。
- 不提交真实内网/公网 IP、密码、私钥、token、DNS 凭据或真实玩家数据；示例请使用 `<TEST_HOST>`、`203.0.113.x`、`example.com` 等占位。
- 发现安全漏洞请按 [`SECURITY.md`](SECURITY.md) 私下报告，不要公开提交利用细节。

## 开发环境

- Node.js 20 LTS 或更高版本（开发环境实测 Node.js 24）。
- 不需要 `npm install` 即可运行站点、服务端与 5 套无依赖测试；仓库刻意保持**零运行时 npm 依赖、无构建、无打包**。
- 可选：需要运行 `test/dom.js` 与 `test/online.js` 时安装 `jsdom`（可放在仓库外并通过 `NODE_PATH` 指向）。

```bash
# 单机静态预览
python3 -m http.server 8000

# 在线服务端（默认 http://localhost:8080）
node server.js

# 无依赖测试（必需）
node test/rules.js
node test/smoke.js
node test/auto.js
node test/health-notice.js
node test/server.js
node test/docs-links.js

# 可选 jsdom 测试
node test/dom.js
node test/online.js

# 脚本与差异检查
bash -n dep/*.sh dep/lib/*.sh
git diff --check
```

> `test/dom.js` / `test/online.js` 找不到 `jsdom` 时会打印 `SKIP` 并以退出码 0 结束。请不要把 `SKIP` 当作通过；CI 会临时安装 `jsdom` 并检查日志中确实出现成功标记且没有 `SKIP` / `FAIL`。

## 修改约定

- 保持零运行时依赖、无构建、无打包与经典 `<script>` 加载方式；不引入框架、编译器或打包器。
- 前端沿用 ES5 兼容写法（`var` / `function` / IIFE），不要改成 ES Modules；不要破坏性重命名 UMD 全局名 `ShuangSheng*`。
- 服务端只使用 Node.js 内置模块；优先把可复用逻辑写成纯函数并从 Node 直接测试。
- 单机 `js/app.js` 与在线 `js/table.js` 共用同一套规则语义，改动规则/阶段时两边都要检查。
- 行为、接口、环境变量、部署参数或测试命令变化时，同步更新 `doc/` 下对应文档与 `README.md`。
- 不手改 `.claude/skills/gitnexus-*`；GitNexus 配置见 `AGENTS.md`（`.gitnexusrc` 已禁止其改写 `AGENTS.md` / `CLAUDE.md`）。
- 详见 [`AGENTS.md`](AGENTS.md) 的模块边界、测试门禁与安全约定。

## 提交与 PR

- 推荐 Conventional Commits 风格，例如 `fix(nginx): ...`、`feat(deploy): ...`、`docs: ...`；提交保持聚焦。
- PR 请使用 `.github/PULL_REQUEST_TEMPLATE.md`，写明：改动目的、涉及的模块、实际运行的测试命令与结果、文档更新、部署/安全影响。
- 涉及部署脚本或 Nginx 模板的改动，请说明已执行的 `bash -n`、模板 smoke / `--dry-run` 与目标机验收情况；GitNexus 不覆盖 Shell/Nginx 模板。
- 不要在 PR 或日志中粘贴真实主机地址、密码、私钥或 token。
- 合并前需通过 CI（无依赖套件 + 文档链接检查 + jsdom 套件）。

## 许可

提交贡献即表示你同意以本项目的 [Apache License 2.0](LICENSE) 许可发布你的贡献。
