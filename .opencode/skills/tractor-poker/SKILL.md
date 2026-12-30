---
name: tractor-poker
description: "Use when working in the tractor-poker repository: changing rules/UI/online server/deploy scripts/docs, running local gates, or driving the real app with Playwright MCP. Covers project boundaries, zero-runtime-dependency constraints, test markers, deployment safety, and GitNexus/AGENTS.md rules."
---

# tractor-poker 项目专用工作流

先读仓库根 [`AGENTS.md`](../../../AGENTS.md)（唯一规则正本）与相关文档；本 Skill 是执行清单，不替代 `AGENTS.md`。默认不自动 `git commit` / `git push`。

## 项目速览

- 纯静态前端：`index.html` + `css/` + `js/app.js`（ES5 风格、经典脚本、无构建/无打包）。
- 共享领域层 UMD：`js/engine.js`（规则/`Round`）、`js/bots.js`（机器人/6 托管策略/评估）、`js/naming.js`（取名）；浏览器与 Node 共用，不依赖 DOM/Node 专属 API。
- 在线：`server.js`（静态 + REST + WS 升级/广播）、`js/table.js`（服务端权威房间状态机/脱敏/落盘）、`js/ws.js`（手写 RFC 6455 子集）、`js/net.js`（前端 WS/fetch/只读快照门面）。
- 健康忠告公共组件：`index.html` 首屏静态遮罩 + `css/health-notice.css` + `js/health-notice.js`；不要在 Nginx 或存储层实现抑制。
- 部署资产统一在 `dep/`：唯一 Nginx 模板 `dep/nginx.conf.tmpl` 与 `dep/lib/{common,nginx-render,source,verify}.sh`；四维配置 `DEPLOY_ENV × RUNTIME_MODE × SITE_MODE × TLS_MODE`。源码准备与部署已解耦（ADR-0009）：先 `dep/local-user-source.sh` 按环境/版本策略准备六包并生成 `source-manifest.env`，再 `dep/local-user-deploy.sh` 校验清单环境与 SHA-256 并把同一版本传给目标机。

## 文档入口

| 需要了解 | 文档 |
| --- | --- |
| 玩家规则/操作/在线流程 | [`doc/USER_GUIDE.md`](../../../doc/USER_GUIDE.md) |
| 架构/概要设计/交互界面/协议/部署 | [`doc/ARCHITECTURE.md`](../../../doc/ARCHITECTURE.md) |
| 字段与算法细节 | [`doc/DETAILED_DESIGN.md`](../../../doc/DETAILED_DESIGN.md) |
| 需求验收口径 | [`doc/REQUIREMENTS.md`](../../../doc/REQUIREMENTS.md) |
| 测试矩阵与门禁 | [`doc/TEST_PLAN.md`](../../../doc/TEST_PLAN.md) |
| 部署/证书/回滚/排障 | [`doc/OPERATIONS.md`](../../../doc/OPERATIONS.md) |
| 长期架构决策 | [`doc/adr/README.md`](../../../doc/adr/README.md) |

行为、接口、环境变量、命令、部署参数或测试变化必须同步文档与测试；不要在新文档中写真实 IP/密码/私钥/token/DNS 凭据/玩家记录，使用 `<TEST_HOST>`、`203.0.113.x`、`example.com` 占位。

## 本地开发与门禁

```bash
# 预览（无需安装依赖）
python3 -m http.server 8000     # 单机静态
node server.js                  # 在线 http://localhost:8080

# 默认门禁（无需 npm install；含 Node 核心 + 文档链接 + 部署脚本测试）
npm test
npm run test:unit
npm run test:deploy
npm run test:docs
bash -n dep/*.sh dep/lib/*.sh test/deploy/*.sh

# 需要 devDependencies（jsdom / Playwright）
npm install
npm run test:jsdom              # dom + online
npx playwright install chromium # 首次安装浏览器
npm run test:e2e
npm run test:all                # core + jsdom + e2e
```

通过标准：退出码 0 + 对应成功标记（`ALL ... PASSED`、`passed=<N> failed=0`、`broken=0`、`deploy: passed=<N> failed=0`、Playwright `N passed`）+ 无 `FAIL`/`SKIP`/`FAILED`。`test/dom.js` 与 `test/online.js` 缺 `jsdom` 会打印 `SKIP` 并退出 0，`test/run.js` / CI 会拒绝；不能只看退出码。测试临时数据放系统临时目录，不写入仓库 `data/`。

部署时两步固定顺序：先 `bash dep/local-user-source.sh --env <production|test> --version <initial|latest-stable>` 生成六包与 `source-manifest.env`，再 `bash dep/local-user-deploy.sh ...`（默认按环境读取 `../source/` 或 `../source-production/`）；清单环境必须与 `--env` 一致，SHA-256 不符会直接失败。

### 按改动选择最小门禁

- 规则/牌型/评分/机器人/托管：`rules`、`smoke`、`auto`；修改单机与在线共用语义时同步检查 `js/app.js` 与 `js/table.js`。
- 在线协议/房间/服务端：`server`；有 jsdom 时补 `online`；涉及 HTTP/WS/静态安全时加 `e2e`。
- 页面/弹窗/布局/健康忠告：`health-notice`；jsdom 环境补 `dom`；真实浏览器用 Playwright E2E 或 MCP 验证（jsdom 不测布局）。
- 部署脚本/模板/证书：`bash -n`、`npm run test:deploy`（`local-user-source.sh` 离线环境×版本 fixture + 模板 smoke + 含 manifest 校验的 `--dry-run` 矩阵 + 证书脚本桩测试）；真实上游下载/证书签发/Nginx/服务切换仍需目标机验收。GitNexus 不解析 Bash/Nginx 模板，不能替代这些检查。
- 文档/链接：`npm run test:docs`，核对命令、路径、环境变量与代码一致。

## 代码与安全约束

- **零运行时 npm 依赖**：`package.json` 仅 `devDependencies`（`jsdom`、`@playwright/test`）与测试脚本；`server.js`/前端运行时不得 `require`/读取 `node_modules`，不引入打包器、框架或编译器。
- 前端保持 ES5 兼容写法（`var`/`function`/IIFE），不改为 ES Modules；不要破坏性重命名 UMD 全局 `ShuangSheng*`。
- 隐藏信息只在服务端：`Table.snapshot(token)` 裁剪；客户端只提交动作意图；不要放松鉴权、路径校验、body 大小限制、静态暴露面或 Nginx 敏感路径屏蔽。
- 部署脚本不写死真实主机/凭据；不输出私钥；`tls-cert.sh` 仅 system；user 模式全程普通用户、高端口，不探测/调用 root/sudo/apt/系统 systemd；旧 `--domain`/旧 Nginx 配置不兼容。
- 源码准备与版本锁定：先 `local-user-source.sh` 再 `local-user-deploy.sh`；test 默认 `../source/`，production 默认 `../source-production/`；不得跨环境复用或直接 `source` `source-manifest.env`；`latest-stable` 不硬编码最新版本号门禁；`production + initial` 需远端仓库存在 `v1.1.0` tag。
- 健康忠告不访问 cookie/Storage、不延迟 `init()`、不在 Nginx 注入；每轮打开/刷新/BFCache 均重放。

## 使用 Playwright MCP（可选）

项目级配置在根 [`opencode.json`](../../../opencode.json)，以 stdio 启动 `@playwright/mcp`（headless + isolated）。首次使用需可联网 `npx`（或预装包），并确保 Playwright 浏览器可用。

典型流程：

1. 启动本地服务：单机用 `python3 -m http.server 8000`；在线用 `node server.js`（默认 `http://localhost:8080`）。
2. 通过 MCP 打开页面后，**先等待健康忠告结束**（`#healthGameNotice` 隐藏，约 2 秒 + 180ms），否则真实点击会被遮罩拦截。
3. 只操作公开 UI 与 `/api/`：单机检查手牌 `.card`、弹窗 `[data-close]`、设置/规则；在线用两个浏览器上下文开桌/加入/落座，避免污染真实 `SS_DATA`（可设 `SS_DATA` 到临时目录）。
4. 截图/下载放 `/tmp/opencode/` 或 Playwright 已忽略的 `test-results/`，不要提交；不要通过页面注入绕过健康忠告或直接改服务端内存。
5. 需要回归时优先把验证固化为 `e2e/game.spec.js` 并运行 `npm run test:e2e`，不要只留手工对话记录。

MCP 仅辅助探索；最终门禁仍是可重复的命令与测试。若 MCP 不可用，直接使用 Playwright 测试或文本搜索/源码阅读，不得阻塞交付。

## GitNexus 与规则文件

- GitNexus 是可选本地分析工具，不加入 CI/贡献门槛；不可用时直接 `rg`/读代码 + 测试。
- `AGENTS.md` 是唯一规则正本；`CLAUDE.md` 只能是单行 `@AGENTS.md`；`.gitnexusrc` 必须保留 `"skipAgentsMd": true`。
- 不手改 `.claude/skills/gitnexus-*`；若 GitNexus 改写 `CLAUDE.md`/`AGENTS.md`，立即还原并检查 `.gitnexusrc`。需要索引优先 `gitnexus analyze --index-only`。
- 发现安全漏洞按 `SECURITY.md` 私下报告；PR 使用 `.github/PULL_REQUEST_TEMPLATE.md` 并写明实际执行的命令、结果与文档/部署影响。
