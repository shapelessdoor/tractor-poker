# 双升扑克（tractor-poker）

无需构建的网页版**双升扑克**：单机、本地双人同屏与在线多人共用同一套规则引擎。

- **单机 / 双人同屏**：1 名真人 + 3 名机器人，或把对家切换为真人；支持定主评分、扣牌四策略、出牌六策略、记牌器、前几轮与逐局回顾。
- **在线多人**：二字吉庆房名开桌、自选东南西北、东家指定机器人补位、第五人自动看客、断线/退出机器人接管、同名回原座位、服务端保存每局回顾。
- **零运行时依赖**：前端为纯静态 HTML/CSS/JS（无构建、无打包、经典脚本）；服务端只用 Node.js 内置模块，手写 RFC 6455 WebSocket，不需要 `npm install` 即可运行。
- **同一页面适配桌面、平板与手机**：一套组件系统覆盖 PC / PAD 横竖屏 / 手机横竖屏五类布局与 L0–L3 四级降级（短边判定设备、指针区分触控），包含 PC 单行应用栏与 L1 紧凑档（顶栏 + 状态条同行、左右信息栏常驻）、PAD 横屏可收起「对局信息」窄栏与可展开评估横条、PAD 竖屏 52dvh 三乘三牌桌与悬浮操作簇、手机横屏全屏毛毡牌桌与「推荐▾」评估覆盖层、统一「本局信息」抽屉、触摸端双人 P1/P2 标签、看客明牌折叠入口、字号三档、全屏、`Esc` 关闭非阻断层 / `F` 切换全屏、触屏分组拖动。
- **健康游戏忠告**：每次打开、刷新或 BFCache 恢复先展示约 2 秒全屏忠告并拦截真实操作；不使用 cookie/Storage 抑制，不延迟游戏初始化。
- **可部署可运维**：统一 Nginx 模板、四维正交部署、system/user 权限隔离、证书维护与自动化验收。

## 快速开始

环境要求：Node.js 20 LTS 或更高（开发实测 24）；现代桌面/手机浏览器。站点与在线服务端零运行时 npm 依赖。

```bash
# 单机模式（纯静态）
python3 -m http.server 8000          # 打开 http://localhost:8000

# 在线多人模式（默认 http://localhost:8080）
node server.js
PORT=3000 node server.js
```

在线模式下打开页面点击顶栏 **联网**：输入昵称（留空自动生成文雅词）后 **开桌**，或加入已有房间/通过 `/?room=<房名>` 分享链接加入。玩法规则、操作界面、在线流程与服务端环境变量见 [`doc/USER_GUIDE.md`](doc/USER_GUIDE.md)。

## 项目结构

```text
tractor-poker/
├── index.html               页面骨架、弹窗、健康忠告遮罩、经典脚本装载
├── css/
│   ├── style.css            五类布局（PC 单行应用栏与紧凑档、PAD 横竖屏、手机横竖屏）、牌面与弹窗样式
│   └── health-notice.css    首屏健康游戏忠告全屏遮罩样式
├── img/                     favicon / appleicon / 欢迎图等本地静态资源
├── js/
│   ├── engine.js            双升规则引擎与 Round（UMD，浏览器/Node 共用）
│   ├── bots.js              三档机器人与六种托管/评估策略（UMD）
│   ├── naming.js            房名/玩家文雅词取名（UMD）
│   ├── net.js               在线客户端：fetch + WebSocket、重连、快照缓存/门面
│   ├── table.js             在线房间状态机、服务端机器人/托管、快照脱敏、落盘
│   ├── ws.js                零依赖 WebSocket 服务端（RFC 6455 子集）
│   ├── health-notice.js     首屏健康忠告计时、输入拦截、BFCache/可见性重放
│   └── app.js               前端应用层：渲染、交互、单机流程、在线编排、布局
├── server.js                静态站 + REST API + WebSocket 推送（仅内置模块）
├── dep/
│   ├── local-user-source.sh 操作机侧源码准备/版本解析/source-manifest.env 生成
│   ├── local-user-deploy.sh 操作机侧清单校验/上传/分派/验收驱动
│   ├── ecs-root-setup.sh    system 模式 root 初始化与配置变更
│   ├── ecs-user-deploy.sh   system 模式普通用户日常发布/回滚/探活
│   ├── ecs-only-user-deploy.sh user 模式全程普通用户部署
│   ├── tls-cert.sh          system/Let's Encrypt 证书签发/续期/部署/状态
│   ├── nginx.conf.tmpl      唯一 Nginx 模板（single/split 条件渲染）
│   ├── lib/                 common.sh / nginx-render.sh / source.sh / verify.sh
│   └── welcome.html         门户主题欢迎页（含 `/play/poker` 入口）
├── test/
│   ├── *.js                 规则/冒烟/托管/健康忠告/服务端/DOM/在线/文档链接
│   └── deploy/              源码准备 fixture、Nginx 渲染 smoke、部署 dry-run 矩阵、证书脚本测试
├── e2e/                     Playwright 真实浏览器端到端测试
├── doc/
│   ├── USER_GUIDE.md        玩家指南：规则、操作、在线、常见问题
│   ├── ARCHITECTURE.md      架构与概要设计：目标/上下文/分层/交互界面/协议/部署
│   ├── DETAILED_DESIGN.md   详细设计：字段、算法、接口与 DOM 契约
│   ├── REQUIREMENTS.md      需求与验收口径
│   ├── TEST_PLAN.md         测试方案与门禁
│   ├── OPERATIONS.md        部署与运维手册
│   ├── adr/                 架构决策记录（ADR 索引与 0001–0009）
│   └── images/              布局 SVG 示意图
├── .github/                 PR 模板与 CI 工作流
├── .opencode/skills/        项目专用 Skill（含 MCP/门禁/部署约定）
├── opencode.json            OpenCode 项目 MCP 配置（Playwright MCP）
├── package.json             仅开发/测试脚本与 devDependencies（无运行时依赖）
├── playwright.config.js     Playwright E2E 配置
├── AGENTS.md                唯一协作规则正本
├── CLAUDE.md                单行指针 `@AGENTS.md`
├── .gitnexusrc              禁止 GitNexus 改写 AGENTS.md / CLAUDE.md
├── CONTRIBUTING.md          贡献流程与本地门禁
├── SECURITY.md              安全策略与漏洞报告
├── LICENSE                  Apache License 2.0
└── data/                    运行时默认落盘目录（gitignored）
```

## 测试与质量门禁

不需要 `npm install` 即可运行默认门禁（Node 核心测试 + 文档链接 + 部署脚本测试）：

```bash
npm test                 # 等价于 node test/run.js core，检查成功标记且禁止 SKIP/FAIL
npm run test:unit        # rules/smoke/auto/health-notice/server
npm run test:docs        # 文档相对链接检查
npm run test:deploy      # bash test/deploy/run.sh（源码准备 fixture / 模板 smoke / dry-run 矩阵 / 证书桩测试）
bash -n dep/*.sh dep/lib/*.sh test/deploy/*.sh
git diff --check
```

需要开发依赖（`npm install`）的测试：

```bash
npm run test:jsdom       # test/dom.js + test/online.js（需要 jsdom，禁止 SKIP）
npx playwright install chromium   # 首次需要安装浏览器
npm run test:e2e         # Playwright 真实浏览器单机/在线/移动端流程
npm run test:all         # core + jsdom + e2e
```

| 测试 | 覆盖重点 |
| --- | --- |
| `test/rules.js` | 主牌大小、常主 2、牌型/拖拉机、抠底、升级、定主资格与形式、评估、理牌、发牌牌风、底牌暗置等 |
| `test/smoke.js` | 机器人整局自对弈、分数守恒、分牌明细、末轮抠底、首出坐庄人、升级与牌风整局 |
| `test/auto.js` | 六种托管策略合法性、出牌评估多样性下限、整局运行 |
| `test/health-notice.js` | 假 DOM/假时钟：2 秒展示 + 180ms 淡出、真实输入拦截、BFCache 重放、可见性暂停/恢复、无持久化抑制 |
| `test/server.js` | 取名、开桌/加入、房间列表、落座/机器人、动作校验、WebSocket 推送/心跳、静态安全、回顾落盘、定主两阶段 |
| `test/dom.js` | jsdom 真实 DOM：渲染、弹窗、评估、布局契约、PC 应用栏/紧凑档、PAD 横竖屏、左栏开关、Esc/F 键鼠交互、移动端、规则文案、回顾与统计、健康忠告静态断言 |
| `test/online.js` | 真实 `server.js` + jsdom 多页面：大厅、看客（含明牌折叠入口与信息抽屉）、转桌、断线接管、房间列表、在线设置、定主两阶段、回顾持久化 |
| `test/docs-links.js` | `doc/` 与 `.github/` 下 Markdown 相对链接目标存在性 |
| `test/deploy/*.test.sh` | `test/deploy/run.sh`：`local-user-source.sh` 离线 fixture 矩阵（环境×版本策略、manifest/SHA-256、tar 排除项）、Nginx 模板渲染 smoke、`local-user-deploy.sh --dry-run` 正反例（含清单缺失/坏哈希/环境不一致）、`tls-cert.sh` 参数/校验桩测试 |
| `e2e/game.spec.js` | Chromium：健康忠告展示/拦截/淡出、设置与规则弹窗、单机开局交互、在线开桌/落座双页、移动端菜单与无横向溢出、手机横屏全屏叠层/抽屉/紧凑弹窗/「推荐▾」覆盖层、手机竖屏单屏两行手牌与双人标签、PC 单行应用栏与 L1 紧凑档、Esc/F 快捷键、PAD 横屏左栏收起/评估横条、PAD 竖屏 52dvh 牌桌与悬浮操作簇 |

> `test/dom.js`、`test/online.js` 缺 `jsdom` 时会打印 `SKIP` 并退出 0，**不能把 `SKIP` 当作通过**；`npm run test:jsdom` 与 CI 会检查成功标记并拒绝 `SKIP`/`FAIL`。CI 在 Node 20/24/26 上运行无依赖套件、部署测试与文档检查，在 Node 24 上运行 jsdom 套件，并安装 Chromium 运行 Playwright E2E。测试细节与矩阵见 [`doc/TEST_PLAN.md`](doc/TEST_PLAN.md)。

## 生产部署

推荐 Nginx（HTTPS/WSS、HTTP/2、反向代理）在前、Node.js `server.js` 在后，不把 Node 端口暴露公网。四维正交配置为 `DEPLOY_ENV`（production/test）× `RUNTIME_MODE`（system/user）× `SITE_MODE`（single/split）× `TLS_MODE`（selfsigned/letsencrypt/manual），所有模式共用唯一模板 `dep/nginx.conf.tmpl` 与验收语义；主域名/门户 `/` 始终返回 `dep/welcome.html`，`/play/poker` 按拓扑跳转，敏感路径 404，访问日志不记录查询串。

```bash
# 第一步：按环境与版本策略准备六个源码包并生成 source-manifest.env（操作机执行）
# test 默认写回 ../source/；production 默认写独立目录 ../source-production/
bash dep/local-user-source.sh --env test --version initial              # 本地工具链基线 + 本地最新业务代码
bash dep/local-user-source.sh --env production --version latest-stable # GitHub 最新稳定 tag/工具链；也可用 --version initial 固定基线

# 第二步：部署（本地清单会随包上传并把同一版本传给目标机）
# 测试：单域名 IP + 自签 + user 模式（示例地址均为占位；默认读取 ../source/）
bash dep/local-user-deploy.sh --host 203.0.113.10 \
  --env test --priv-mode user --site-mode single --public-host 203.0.113.10

# 生产：双域名 + system + Let's Encrypt（证书由 tls-cert.sh 维护；默认读取 ../source-production/）
bash dep/local-user-deploy.sh --host <PROD_HOST> \
  --env production --priv-mode system --site-mode split \
  --portal-domain example.com --game-domain poker.example.com --email ops@example.com

# 生产：单域名 + user + 手动证书（证书先放入目标机运行目录）
bash dep/local-user-deploy.sh --host <PROD_HOST> \
  --env production --priv-mode user --site-mode single --public-host poker.example.com \
  --tls-mode manual
```

- 源码准备策略：`test + initial` 读取同级 `source/` 现有工具链基线并现场打包本地工作区（只更新 app tar 与 manifest）；`test + latest-stable` 现场打包本地代码并联网获取最新稳定工具链；`production + initial` 从 GitHub 获取业务 `v1.1.0` 与固定基线工具链；`production + latest-stable` 联网解析最新稳定业务 tag 与工具链。`production + initial` 需远端仓库已创建 `v1.1.0` tag。GitHub tags 读取（官方 API → 镜像 `git ls-remote`）与源码 clone（官方 → 国内镜像）单次不通即切换，镜像由 `TP_SOURCE_GITHUB_MIRRORS` 控制（默认内置 `gh-proxy.com`、`ghproxy.net`，显式置空可关闭）；详见 [`doc/OPERATIONS.md`](doc/OPERATIONS.md) 第 14.3 节。
- `local-user-deploy.sh` 强制校验 `source-manifest.env` 的环境一致性、六个包名与 SHA-256；`--dry-run` 仅做本地清单/包/参数校验并打印计划；自定义输出目录时用 `--source-dir` 指向已准备的目录。首次/配置变化时 system 模式由 root 执行初始化，日常由 `ecs-user` 低权发布；user 模式全程普通用户。
- 上线前替换 `dep/welcome.html` 页脚备案号占位；安全组仅开放所需 HTTP/HTTPS（user 高端口）与受限 SSH；HTTPS 页面自动使用 `wss://`。
- 完整参数、首次部署、证书、回滚、上线验证与故障处理见 [`doc/OPERATIONS.md`](doc/OPERATIONS.md)；部署架构与路由细节见 [`doc/ARCHITECTURE.md` 第 8 章](doc/ARCHITECTURE.md#8-部署架构阿里云--nginx-https-反向代理)。

## 文档导航

| 文档 | 内容 |
| --- | --- |
| [`doc/USER_GUIDE.md`](doc/USER_GUIDE.md) | 玩家指南：规则、操作界面、机器人/评估、在线多人、本地运行与常见问题 |
| [`doc/ARCHITECTURE.md`](doc/ARCHITECTURE.md) | 架构与概要设计：设计目标、上下文、模块、状态机、协议、交互/界面设计、质量属性、部署与需求追踪 |
| [`doc/DETAILED_DESIGN.md`](doc/DETAILED_DESIGN.md) | 详细设计：字段、算法、接口格式、脱敏与 DOM 契约 |
| [`doc/REQUIREMENTS.md`](doc/REQUIREMENTS.md) | 需求与验收口径 |
| [`doc/TEST_PLAN.md`](doc/TEST_PLAN.md) | 测试策略、套件矩阵、通过与回归标准 |
| [`doc/OPERATIONS.md`](doc/OPERATIONS.md) | 部署、证书、验收、监控、备份与故障处理 |
| [`doc/adr/`](doc/adr/README.md) | 架构决策记录（9 个已接受 ADR，含 ADR-0009 源码准备与 manifest 版本锁定） |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | 贡献流程、本地门禁与 PR 约定 |
| [`AGENTS.md`](AGENTS.md) | 唯一 AI/协作者规则正本、仓库地图与工具策略 |
| [`SECURITY.md`](SECURITY.md) | 安全边界与漏洞私下报告渠道 |

## 参与贡献

- 贡献流程与本地门禁见 [`CONTRIBUTING.md`](CONTRIBUTING.md)；行为、接口、命令或部署变化需同步更新对应文档与测试。
- 不要提交真实内网/公网 IP、密码、私钥、token、DNS 凭据或玩家记录；示例使用 `<TEST_HOST>`、`203.0.113.x`、`example.com` 等占位。
- 安全问题请按 [`SECURITY.md`](SECURITY.md) 私下报告，不要公开提交利用细节或真实凭据。
- AI/协作者请先阅读 [`AGENTS.md`](AGENTS.md)（唯一规则正本；`CLAUDE.md` 仅通过 `@AGENTS.md` 指向它）。GitNexus 是可选本地工具，不进入 CI/贡献门槛；`.gitnexusrc` 已设置 `skipAgentsMd: true`，禁止改写 `AGENTS.md` 或重新生成 `CLAUDE.md`。
- 项目专用 Skill 位于 `.opencode/skills/tractor-poker/SKILL.md`，项目级 Playwright MCP 配置位于 `opencode.json`；二者不改变站点/服务端零运行时依赖。

## 许可

本项目采用 [Apache License 2.0](LICENSE)。
