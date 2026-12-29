## 改动说明

<!-- 改了什么、为什么、涉及哪些模块/文档 -->

- 关联 issue：
- 改动类型：<!-- feat / fix / docs / refactor / test / deploy / chore -->

## 测试与验证

<!-- 写出实际执行的命令与关键输出；不要只写“已测试” -->

```bash
npm test                 # 核心 Node + 文档链接 + 部署脚本测试
npm run test:jsdom       # dom + online（需 jsdom，禁止 SKIP；先 npm install）
npm run test:e2e         # Playwright Chromium（按改动需要；先 npx playwright install chromium）
bash -n dep/*.sh dep/lib/*.sh test/deploy/*.sh
git diff --check
```

- 执行环境（Node 版本 / jsdom / Chromium 是否可用）：
- 结果摘要（通过/失败数、是否有 `SKIP`/`skipped`）：
- 人工/部署验收（如适用；部署自动化通过也请注明是否完成目标机验收）：

## 文档与兼容性

- [ ] 已同步更新相关文档（`README.md` / `doc/*.md` / `doc/adr/` / 项目 Skill）或说明无需更新
- [ ] 未引入运行时 npm 依赖、构建步骤或 ES Modules（`package.json` 仅 devDependencies/scripts）
- [ ] 未破坏 UMD 全局名与现有 DOM/接口契约（如有变更已在说明中列出）
- [ ] 涉及部署脚本/模板时已执行 `bash -n` 与 `npm run test:deploy`，并说明目标机验收情况

## 安全清单

- [ ] 未提交真实 IP、密码、私钥、token、DNS 凭据、玩家记录或含敏感信息的日志
- [ ] 示例/文档使用占位符（`<TEST_HOST>`、`203.0.113.x`、`example.com`）
- [ ] 未改动 `.gitnexusrc` 的 `skipAgentsMd: true`，未让 GitNexus 重新生成 `CLAUDE.md`
- [ ] 未手改 `.claude/skills/gitnexus-*`
