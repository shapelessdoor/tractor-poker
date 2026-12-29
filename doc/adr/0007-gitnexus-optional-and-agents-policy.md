# ADR-0007：GitNexus 作为可选本地工具，禁止改写 AGENTS.md / CLAUDE.md

- 状态：Accepted
- 日期：2026-12-29
- 相关文档：[`AGENTS.md`](../../AGENTS.md)、[`CONTRIBUTING.md`](../../CONTRIBUTING.md)、[`SECURITY.md`](../../SECURITY.md)

## 背景

GitNexus 可用于本地符号/影响面分析，但它会生成 `CLAUDE.md`/技能文件，且其自身许可是 PolyForm Noncommercial 1.0.0，而本项目为 Apache-2.0。团队需要唯一、稳定、可审阅的协作规则正本，不能让工具自动重写规则或成为贡献/CI 前置条件。

## 决策

- `AGENTS.md` 是本仓库唯一的 AI/协作者规则正本；`CLAUDE.md` 仅保留单行 `@AGENTS.md` 指针，不单独维护内容。
- 根目录 `.gitnexusrc` 设置 `"skipAgentsMd": true`，禁止 GitNexus 重新生成或改写 `AGENTS.md` / `CLAUDE.md`；`.claude/skills/gitnexus-*` 由 GitNexus 维护，不手改。
- GitNexus 仅作为可选本地分析工具，不加入 CI、构建或运行依赖，不要求贡献者安装；不可用时直接使用文本搜索/源码阅读与测试。
- GitNexus 不解析 Bash/Nginx 模板/CSS/Markdown，不能替代 `bash -n`、模板 smoke、dry-run、文档链接检查或目标机验收。
- CI 静态检查守卫 `.gitnexusrc`、`CLAUDE.md` 单行指针以及 `AGENTS.md` 不被注入生成块。

## 影响

### 正面

- 协作规则单点维护，避免多份 AI 指令漂移。
- 许可与供应链边界清晰，不把非商业许可工具引入运行/CI。
- 工具故障不会阻塞开发与发布。

### 代价与约束

- 使用 GitNexus 的协作者需知悉 `.gitnexusrc` 约束；若需重建索引优先 `gitnexus analyze --index-only`，或保留配置后运行。
- 发现 `CLAUDE.md` 被改写或 `AGENTS.md` 出现 `<!-- gitnexus:start -->` 时必须立即还原并排查。
- 符号重构不能只依赖图分析，仍需文本搜索、测试与人工审阅。

## 关联

- `AGENTS.md`、`CLAUDE.md`、`.gitnexusrc`、`.github/workflows/ci.yml`
