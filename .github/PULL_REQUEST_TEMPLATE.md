## 改动说明

<!-- 改了什么、为什么、涉及哪些模块/文档 -->

- 关联 issue：
- 改动类型：<!-- feat / fix / docs / refactor / test / deploy / chore -->

## 测试与验证

<!-- 写出实际执行的命令与关键输出；不要只写“已测试” -->

```bash
node test/rules.js
node test/smoke.js
node test/auto.js
node test/health-notice.js
node test/server.js
node test/docs-links.js
# 有 jsdom 时：
node test/dom.js
node test/online.js
bash -n dep/*.sh dep/lib/*.sh
git diff --check
```

- 执行环境（Node 版本 / 是否 jsdom）：
- 结果摘要（通过/失败数、是否有 `SKIP`）：
- 人工/部署验收（如适用）：

## 文档与兼容性

- [ ] 已同步更新相关文档（`README.md` / `doc/*.md`）或说明无需更新
- [ ] 未引入运行时 npm 依赖、构建步骤或 ES Modules
- [ ] 未破坏 UMD 全局名与现有 DOM/接口契约（如有变更已在说明中列出）
- [ ] 涉及部署脚本/模板时已执行 `bash -n` 与相应 dry-run/模板 smoke/目标机验收

## 安全清单

- [ ] 未提交真实 IP、密码、私钥、token、DNS 凭据、玩家记录或含敏感信息的日志
- [ ] 示例/文档使用占位符（`<TEST_HOST>`、`203.0.113.x`、`example.com`）
- [ ] 未改动 `.gitnexusrc` 的 `skipAgentsMd: true`，未让 GitNexus 重新生成 `CLAUDE.md`
- [ ] 未手改 `.claude/skills/gitnexus-*`
