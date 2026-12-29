# 双升扑克（tractor-poker）

无需构建的网页版**双升扑克**：单机、本地双人同屏与在线多人共用同一套规则引擎。

- **单机**：1 名真人 + 3 名机器人，也可把对家切换为真人（双人同屏）。
- **在线多人**：二字吉庆房间名开桌、自选东南西北、东家指定机器人补位、第五人自动成为看客、断线/退出后机器人接管、同名回原座位、服务端保存每局回顾。
- **零运行时依赖**：前端是纯静态 HTML/CSS/JS；在线服务端只使用 Node.js 内置模块，不需要 `npm install` 即可运行。
- **同一套页面适配桌面与手机**：三栏自适应、状态条药丸缩减、手牌与出牌区叠放、字号三档、全屏模式、触屏分组拖动。

## 目录

1. [功能概览](#功能概览)
2. [快速开始](#快速开始)
3. [项目结构](#项目结构)
4. [测试](#测试)
5. [游戏规则](#游戏规则)
6. [操作与界面](#操作与界面)
7. [机器人与自动评估](#机器人与自动评估)
8. [在线多人](#在线多人)
9. [生产部署](#生产部署)
10. [参与贡献](#参与贡献)
11. [许可](#许可)

## 功能概览

| 方面 | 已实现能力 |
| --- | --- |
| 对局 | 双副牌 108 张、4 人 2 队、定主、扣底牌、出牌、记分、升级、结算、统计 |
| 定主 | 定主思考 → 定主中两阶段；王 + 2 + 级牌；形式一/形式二；机器人优先改定主；定主评分与优势分析 |
| 玩家辅助 | 推荐定主、扣牌评估（4 策略）、出牌评估（6 策略）、记牌器、前几轮出牌、逐局回顾 |
| 机器人 | 简单 / 中等 / 困难三档；托管 6 种出牌策略，可独立托管双人同屏的两位玩家 |
| 单人玩法 | 标准单机、对家改为真人、发牌牌风 5 种、理牌分组拖动与本地设置记忆 |
| 在线玩法 | 开桌/加入、房间列表、落座大厅、自选方位、东家设机器人、看客、本房人员名单 |
| 在线稳定性 | WebSocket 双向推送、业务/协议双心跳、指数退避重连、断线宽限、机器人接管、同名回座 |
| 数据与展示 | 在线回顾服务端 JSON 落盘；桌面/手机响应式布局；牌局自动缩放；字号与叠放设置持久化 |
| 门户与健康忠告 | 门户主域名展示 `welcome.html`，`/play/poker` 进入游戏子域名；每次打开/刷新/BFCache 恢复先展示 2 秒全屏“健康游戏忠告”，不使用 cookie/Storage 抑制、不延迟游戏初始化 |

## 快速开始

### 环境要求

- 浏览器：支持 HTML5、CSS Grid、ES5+ 与现代 WebSocket 的桌面或手机浏览器。
- Node.js：运行在线服务端与测试建议使用 **Node.js 20 LTS 或更高版本**（开发环境实测 Node.js 24；ECS 脚本部署基线为 `v24.22.0`）。
- 在线服务端**零 npm 依赖**；只有 `test/dom.js`、`test/online.js` 需要本地可解析 `jsdom`（未安装时会自动跳过）。

### 单机模式（纯静态）

在项目目录启动任意静态服务器，不需要安装依赖：

```bash
cd tractor-poker
python3 -m http.server 8000
# 打开 http://localhost:8000
```

也可以使用 Node：

```bash
cd tractor-poker
npx http-server . -p 8000
```

直接双击 `index.html` 通常也能玩（页面没有使用 ES Modules），但推荐通过本地静态服务器访问。

### 在线多人模式

```bash
cd tractor-poker
node server.js                # 默认 http://localhost:8080
PORT=3000 node server.js      # 指定端口
```

打开 `http://localhost:8080`，点击顶栏 **联网**：

1. 输入昵称（留空会自动生成二字文雅词），点 **开桌** 获得二字吉庆房间名；或输入已有房间名加入。
2. 加入窗口会列出服务器当前房间、四方座位、真人数/机器人数/看客数与当前阶段，点房间项可自动填入。
3. 房间可直接分享为 `http://localhost:8080/?room=吉祥`，对方打开后自动弹出入座窗口并预填房间名。
4. 落座后由坐东方的玩家开始游戏；房间中至少保留一位真人，四个方位都有人或机器人即可开局。

#### 服务端环境变量

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8080` | HTTP / WebSocket 监听端口 |
| `SS_DATA` | `<项目目录>/data` | 对局回顾 JSON 落盘目录，例如 `tractor-poker/data` |
| `SS_BOT_DELAY_MS` | `420` | 机器人定主 / 扣底前的思考停顿（毫秒） |
| `SS_DECLARE_THINK_MS` | `15000` | 新房间默认定主思考时长（0–60000 毫秒；0 表示跳过） |
| `SS_PLAY_DELAY_MS` | `300` | 机器人出牌停顿（毫秒） |
| `SS_TRICK_MS` | `2000` | 每轮出牌展示停留时长（毫秒） |
| `SS_ABSENT_GRACE_MS` | `8000` | 真人退出/掉线后的宽限期，超时由机器人接管 |
| `SS_HEARTBEAT_MS` | `25000` | WebSocket 心跳间隔（毫秒）；两轮无响应回收连接 |

每局结束后，服务端会在 `SS_DATA/<房间名>/round-001.json`、`round-002.json` … 落盘；统计弹窗里的“回顾”由 `/api/records` 读取这些记录。

## 项目结构

```text
tractor-poker/
├── index.html              页面骨架、弹窗、脚本装载
├── css/style.css           三栏响应式布局、移动端适配、牌面与弹窗样式
├── css/health-notice.css   首屏“健康游戏忠告”全屏遮罩样式（独立于主样式）
├── img/
│   ├── favicon.png         浏览器标签页图标
│   ├── appleicon.png       移动端“添加到主屏幕”图标
│   └── welcome.png         右栏“欢迎来玩”扑克牌图
├── js/
│   ├── engine.js           双升规则引擎（纯逻辑，UMD，可在浏览器/Node 运行）
│   ├── bots.js             三档机器人与托管策略（纯逻辑，UMD）
│   ├── naming.js           房名/玩家昵称取名策略（纯逻辑，UMD）
│   ├── net.js              在线客户端：fetch + WebSocket、重连、快照缓存、快照门面
│   ├── table.js            在线对局驱动：房间大厅、阶段机、服务端机器人/托管、快照脱敏、落盘
│   ├── ws.js               零依赖 WebSocket 服务端（RFC 6455 握手、帧编解码、心跳）
│   ├── health-notice.js    游戏公共组件：2 秒健康忠告计时、输入拦截、BFCache/可见性重放
│   └── app.js              前端应用层：渲染、交互、单机流程、在线编排、移动端布局
├── server.js               在线服务端：静态站 + REST API + WebSocket 推送
├── dep/
│   ├── local-user-deploy.sh 操作机侧部署驱动（校验/上传/分派 system|user 流程/验收）
│   ├── ecs-root-setup.sh  system 模式 root 初始化与配置变更（含 Node/Nginx 编译与证书目录）
│   ├── ecs-user-deploy.sh system 模式普通用户日常发布/备份/回滚/探活/验收
│   ├── ecs-only-user-deploy.sh user 模式全流程（普通用户首次初始化与后续部署，无需 root/sudo）
│   ├── tls-cert.sh        root 证书维护工具（Let's Encrypt 签发/续期/稳定目录部署/状态）
│   ├── nginx.conf.tmpl    唯一统一 Nginx 模板（按 single|split 渲染；主域名 / 始终 return welcome.html）
│   ├── lib/               common.sh（配置/环境/权限校验）、nginx-render.sh（模板渲染）、verify.sh（HTTP/HTTPS/路由验收）
│   └── welcome.html       主题（topic）品牌欢迎/导航页（含双升扑克 `/play/poker` 入口与备案信息占位）
├── test/                   规则、冒烟、托管、健康忠告、服务端、DOM、在线端到端与文档链接检查
├── doc/
│   ├── ARCHITECTURE.md     架构、协议、数据模型、容量参考与部署指南
│   ├── REQUIREMENTS.md     需求说明
│   ├── HIGH_LEVEL_DESIGN.md 概要设计
│   ├── DETAILED_DESIGN.md  详细设计
│   ├── TEST_PLAN.md        测试方案与验收清单
│   └── OPERATIONS.md       运维与部署操作手册
├── .github/
│   ├── PULL_REQUEST_TEMPLATE.md PR 检查清单
│   └── workflows/ci.yml    最小 CI（无依赖测试 + jsdom + 文档链接）
├── .claude/skills/         GitNexus 生成的标准技能说明（不手改）
├── AGENTS.md               项目/AI 协作规则正本
├── CLAUDE.md               单行指针 @AGENTS.md
├── .gitnexusrc             禁止 GitNexus 改写 AGENTS.md / CLAUDE.md
├── CONTRIBUTING.md         贡献流程与本地门禁
├── SECURITY.md             安全策略与漏洞报告
├── LICENSE                 Apache License 2.0
├── README.md               本文件
├── data/                   运行时默认落盘目录（已加入 .gitignore）
└── .gitignore
```

## 测试

```bash
cd tractor-poker

# 无额外依赖
node test/rules.js
node test/smoke.js
node test/auto.js
node test/health-notice.js
node test/server.js

# 文档相对链接检查（无额外依赖）
node test/docs-links.js

# 需要 jsdom：可本地安装，或通过 NODE_PATH 指向已有 node_modules
node test/dom.js
node test/online.js
```

| 测试 | 覆盖重点 |
| --- | --- |
| `test/rules.js` | 主牌大小、常主 2、牌型、拖拉机、抠底倍数、升级分档、定主资格与两种形式、定主/扣牌/出牌评估、理牌、发牌牌风、底牌暗置等 |
| `test/smoke.js` | 机器人整局自对弈、分数守恒、分牌明细、末轮抠底、首出坐庄人、升级与发牌牌风整局跑通 |
| `test/auto.js` | 6 种托管策略合法性、出牌评估多样性下限、整局运行 |
| `test/health-notice.js` | 无依赖假 DOM/假时钟：健康忠告 2 秒展示 + 180ms 淡出、真实输入拦截与程序化事件放行、BFCache 重放、可见性暂停/恢复、无持久化抑制 |
| `test/server.js` | 房名/取名策略、开桌加入、房间列表、落座、机器人、动作随机校验、WebSocket 推送/心跳/泄漏、静态资源与回顾落盘、大厅兜底、定主两阶段协议 |
| `test/dom.js` | jsdom 真实 DOM：界面渲染、弹窗、定主/扣牌/出牌评估、布局契约、移动端、规则文案、回顾与统计、健康忠告静态断言 |
| `test/online.js` | 真实 `server.js` + jsdom 页面端到端：大厅、看客、房间列表、转桌、断线接管、在线定主两阶段、回顾持久化等 |

> 站点与 `server.js` 不依赖任何 npm 包；`test/dom.js` 与 `test/online.js` 若找不到 `jsdom` 会打印 `SKIP` 并正常退出，**不能把 `SKIP` 当作通过**。`test/online.js` 耗时较长，偶发整局等待超时时可直接重跑。共 7 套 JS 测试（5 套无额外依赖 + 2 套需 jsdom）与 1 套文档链接检查；CI 会在 Node 20/24 上运行无依赖测试，并在仓库外临时安装 `jsdom` 运行完整套件，同时检查日志中的成功标记与 `SKIP`/`FAIL`。

## 游戏规则

### 基础设置

- **牌与队伍**：双副牌共 108 张（含小王 `SJ`、大王 `BJ`）；4 人 2 队，座位 0/1/2/3 固定对应 **东/北/西/南**。
  - 你（0）与对家（2）为一队；下家（1，屏幕右侧）与上家（3，屏幕左侧）为对方。
  - 出牌顺序为逆时针：0 → 1 → 2 → 3。
- **发牌**：每人 25 张，余 8 张为底牌。
- **级牌**：每队独立等级，起始 3，封顶 A；**2 永远是常主，不参与级数**。本局主牌等级 = 坐庄队级牌。
- **主牌大小**（高 → 低）：
  `大王 > 小王 > 主花色级牌 > 级牌（任意花色） > 主 2 > 副 2 > 主花色普通牌 > 副牌`。
  副牌内部按自然大小 3 < 4 < … < A；级牌与 2 从自然序列中移出。无主（NT）时只有王、级牌与 2 是主牌。
- **底牌暗置**：无人定主时，庄家不能取底牌、也不能扣牌；整副 8 张底牌全程暗置，其分牌不计入本局，直到结算/回顾才展示。**只要有人定主，庄家一定能取底牌并扣 8 张**。
- **首出**：每局第一个出牌的必须是坐庄人（挂 `庄` 徽章者）。

### 定主（亮主）

- **资格**：手牌必须同时有 **至少 1 张王 + 至少 1 张 2 + 至少 1 张本局级牌**。
- **谁可以定主**：坐庄人不能定主，其余三人可以；**第一局尚无庄家，四人皆可定主**。
  - 第一局结束后：若有人定主，定主者的对家成为坐庄人；若无人定主，随机选一人。
  - 后续：若坐庄方获胜，继续由同一位坐庄人；若闲家夺庄，坐庄位置顺延一位给新坐庄队成员。
- **两种定主形式**：
  1. **形式一**：王 + 2 + 一张级牌（确定级牌花色为主花色）。
  2. **形式二**：王 + 2 + 同花色一对级牌（锁主，不能再被改定主）。
- **压制关系**：形式二压过形式一；两个形式一之间不能互改；形式二一旦成立即锁定。没有“用王定无主”的选项，无主只在无人定主时自然产生。
- **定主两阶段**：
  1. **定主思考**：默认 15 秒（本地设置 / 在线房间设置，0–60000 毫秒）。此阶段不自动弹窗、机器人不动；合规真人可点“立即开始定主”提前完成本人定主或过，倒计时不提前结束。
  2. **定主中**：思考结束后，机器人、托管或掉线席位优先行动（可用形式二改定主压过真人的形式一）；随后按顺序给尚未行动的真人自动弹窗。每家每局只决定一次。
- **定主评分**：对每个可用组合给 0–100 分，综合主花色张数、大牌、王、常主 2、缺门、形式二锁主加成与副牌分牌敞口。中等/困难机器人评分 ≥50 才定主；简单机器人需 ≥45 且只有 30% 概率定主。低分时可能整局无人定主。

### 牌型与跟牌

- **合法牌型**：
  - **单张**；
  - **对子**：两张完全相同的牌（对大小王也算对子）；
  - **拖拉机**：至少 2 对同花色且大小相邻的对子。
    - 副牌拖拉机按“去掉级牌后的自然顺序”相邻（如 3344、KKAA）。
    - 主牌拖拉机按主牌梯队相邻：王对、级牌对、主 2 对、副 2 对、主花色大牌等相邻组合均可组成。
- **跟牌要求**：领出什么牌型，跟同花色、同张数；领出对子时，有对子必须跟对子；无同花色牌时可用主牌毙牌或垫任意牌。
- **简化**：未实现“甩牌/丢牌”以及严格拖拉机逐对匹配、全截/全墩等复杂赛事层级；跟牌校验以同花色、同张数与有对跟对为主。
- 同型比大小：主牌压副牌、高主压低主；同强度由先出者获胜。

### 分牌、抠底与升级

- **分牌**：5 = 5 分，10 = 10 分，K = 10 分；双副合计 200 分。
- **抠底**：底牌分 = 坐庄人扣下的 8 张中的分牌分，最后计入末轮赢家所在队。
  - 末轮赢家为闲家（非坐庄方）时抠底：倍数 = 末轮出牌张数（单张 ×1、对子 ×2、2 连对 ×4、3 连对 ×6、4 连对 ×8）。
  - 末轮赢家为坐庄方时保底：底牌分按 ×1 计入。
  - 底牌暗置的局不计算底牌分（计入 0）。
  - 一局总分 = `200 − 底牌原始分 + 底牌实际计入`，可能大于 200；底牌暗置时等于 `200 − 暗置的 8 张底牌分`。
- **升级**（设闲家最终得分 O）：
  - 坐庄方守住（O < 80）：双上 +3；O = 0 大光 +3；1–39 小光 +2；40–79 +1。
  - 闲家夺庄（O ≥ 80）：双上 +3；80–119 不升级；120–159 +1；160–199 +2；200 起每多 40 分再 +1（200–239 +3、240–279 +4……）。
  - 升级封顶 A；某队达到 A 且本局获胜即游戏结束。

## 操作与界面

### 顶栏与三栏布局

- 顶栏 6 颗按钮依次为：**字号 → 全屏 → 规则 → 统计 → 设置 → 联网**。
  - ≥1024px 显示图标 + 文字；
  - 761–1023px 只留图标；
  - ≤760px 收进“☰ 菜单”。
- 主界面三栏：
  - **左栏**：当前定主大图标与定主实际用牌；本局得分与分牌明细。
  - **中栏**：牌桌 3×3 网格（四方名牌 + 中央铺满的出牌区）。
  - **右栏**：在线时显示“本房人员”；“欢迎来玩”扑克牌图常驻（窄屏隐藏两侧栏）。
- 状态条：局数、主牌、级牌、坐庄、阶段、房间、轮到谁、托管，以及“记牌”“前几轮出牌”“得分”三个快捷入口。宽度不足时自动切换缩减文案。
- 弹窗从顶栏下沿开始覆盖，顶栏始终可见；牌局自动缩放以适配不同分辨率。

### 单机与双人同屏

- 顶栏 **设置** 弹窗集中管理：机器人难度、对家模式（机器人/真人对家）、每轮展示时长、定主思考时长、发牌牌风、组内顺序、五个区域的卡牌叠放、托管出牌间隔与出牌策略。
- 对家切换为真人即进入双人同屏：玩家 2 有独立工具栏、独立的托管开关与分组顺序，操作栏按当前等待谁来显示。
- 手牌固定分组成：常主组 → 花色主组 → 各花色辅牌组；组内可从大到小/从小到大；可拖动手牌调整整组顺序，或用“重置分组”恢复默认；任何顺序下同一对牌保持相邻。
- 发牌牌风 5 种：**均衡（默认）/ 拖拉机多 / 分数集中 / 常主集中 / 单牌为主**；只改变牌形分布，不改变总牌数、不偏袒某一方，下一局生效。
- 本地设置保存在 `localStorage['ss-settings']`。

### 辅助功能

- **定主**：弹窗列出全部合法组合、评分与优势分析，支持“推荐定主”；被压过的组合置灰。
- **扣牌评估**：四种策略——留主控场、造缺门、保分避险、均衡不拆对；给出 0–100 评分与胜率估算，一键套用推荐扣牌。
- **出牌评估**：六种策略按钮，给出候选牌、评分与胜率；推荐出牌可多次点击在候选间轮换。出牌区/操作栏会根据屏幕空间做三级缩减，移动端只保留缩减版。
- **记牌器**：按花色展示 108 张牌状态（已出 / 我有 / 底牌 / 未见）；只有实际拿到并扣过底牌的庄家会标注底牌，其余按未见处理。
- **前几轮出牌**：默认回看 2 轮，可切换 1 / 2 / 3 / 5 / 全部；按两行×两家 + ①②③④ 标出出牌顺序。
- **回顾**：统计弹窗的历史表每行都有“回顾”，逐轮展示出牌、赢家、得分、分牌明细、扣牌前/扣牌后底牌；在线回顾来自服务端。
- **移动端**：同页响应式，支持字号三档、全屏、卡牌叠放四档（五个区域独立设置）、触控长按拖动分组、手牌区不内部滚动（空间不足时整页滚动兜底）。
- **卡牌叠放**：桌面区域 / 手牌区域 / 回顾每轮 / 前轮出牌 / 本局得分分别可设 强 30% / 中 50% / 弱 80% / 不 100%。

## 机器人与自动评估

### 机器人难度

| 难度 | 定主 | 出牌 | 扣底 |
| --- | --- | --- | --- |
| 简单 | 有资格且评分 ≥45 时 30% 概率定主 | 随机合法出牌 | 简单避分 |
| 中等 | 评分 ≥50 才定主，选最高分组合 | 跟牌、省牌、保队友、避送分 | 避分、不拆对、保主 |
| 困难 | 评分 ≥50 才定主，选最高分组合，不覆盖队友 | 启用记牌分析，控分/抢分/保主 | 强化避分、保主、不拆对 |

### 托管出牌策略（同时用于出牌评估）

| 策略 | id | 核心思路 |
| --- | --- | --- |
| 跟牌省牌 | `follow` | 能不赢就不赢，出最省的牌，不主动抢小分 |
| 抢分激进 | `grab` | 能用便宜方式赢就赢，尽量收 5/10/K |
| 避分防守 | `defend` | 有把握才抢，否则垫最小分、不拆主 |
| 配合队友 | `team` | 队友领先时不压队友，末手喂分；对手领先才抢 |
| 控主稳打 | `control` | 优先用副牌获胜，把主牌留到关键处 |
| 随机动手 | `random` | 随机合法出牌（娱乐/测试） |

- 托管可按玩家独立开关（双人同屏），策略与出牌间隔全场共用，保存在本地设置。
- 所有策略遵循两条底线：队友在赢时不压；赢不了时优先少送分、不拆主。
- 出牌评估使用与托管同一套六策略候选并统一打分；机器人简单随机、中/困难取最高分，困难额外启用记牌分析。

## 在线多人

### 房间与身份

- **房间名**：服务端预置 108 个吉庆字，随机取两个不同字组成二字房名，共 108 × 107 = 11556 种组合，并与现有房间去重。
- **玩家名**：预置 7 组 × 4 字 = 28 个文雅字，任取两个不同字并按固有顺序排列，共 C(28,2) = 378 个二字词；真人与机器人共用，自动避开本房已有名字。
- **房间列表**：加入窗口列出当前服务器上的房间、四方落座与真人/机器人/看客数量、阶段和局数。

### 落座与开局

- 开桌后进入落座大厅。四个方位固定为东/北/西/南；每位真人可自选空位或换位，也可以转看客。
- 坐东方的玩家是房主，可指定空位为机器人/改回真人，并修改房间设置（机器人难度、发牌牌风、定主思考时长）。至少有 1 位真人，且四个方位都有人或机器人后才能开始。
- 第五个真人自动成为看客：不占座位、不能出牌，可看四家明牌；原“看底牌”按钮与底牌弹窗已下线，底牌数据仍包含在看客快照中。记牌、回顾、前几轮出牌、得分统计等照常可用。
- 本房人员卡片按东→北→西→南列出座位（真人/机器人/空位），另列看客；显示在线、掉线、🤖接管中、🤖托管、已离开等状态。

### 网络与异常处理

- 客户端使用 WebSocket 接收按自身视角裁剪的快照，通过 `POST /api/action` 提交动作；刷新页面会通过 `sessionStorage['ss-room']` 自动重连。
- 断线按指数退避自动重连（最多 5 次，约 30 秒），失败后点击状态条房间药丸可手动重连。
- 真人退出/掉线后有 8 秒宽限（`SS_ABSENT_GRACE_MS`）；超时后由机器人接管，牌局不中断；用同名再次加入可回到原座位并收回出牌权。
- 服务端推送快照前会按观看者脱敏：其他玩家只能看到自己的手牌；看客可以看到四家手牌与完整底牌数据。服务端权威驱动所有动作与阶段推进。
- 每局回顾落盘在 `SS_DATA/<房间名>/round-NNN.json`；`/api/records` 与 `/api/record` 从服务端读取，换浏览器/刷新后仍可回看。
- 无人在线超过 30 分钟的房间会被服务端回收（记录文件仍在磁盘）。在线房间的每轮展示时长由服务端 `SS_TRICK_MS` 控制。

### 在线设置

- 房间大厅中，东家可修改机器人难度、发牌牌风、定主思考时长（0–60000 毫秒），设置随快照广播给所有玩家；非东家提交会被拒绝并回滚。
- 在线模式下托管、定主/扣牌/出牌评估、记牌器、前几轮出牌等照常可用；进入在线房间会接管当前单机牌局，离开房间立即回到单机模式。

## 生产部署

推荐 Nginx（HTTPS/WSS、HTTP/2、反向代理）在前、Node.js `server.js` 在后，不要把 Node 端口直接暴露到公网。所有模式使用同一份 `dep/nginx.conf.tmpl` 与 `dep/lib/verify.sh` 验收语义，站点主域名 `/` 始终直接返回 `dep/welcome.html`（200），不区分单/双域名或 system/user。

### 正交配置

| 配置 | 取值 | 说明 |
| --- | --- | --- |
| `DEPLOY_ENV` | `production` / `test` | 生产禁止 IP，默认严格证书校验；测试默认自签 + `curl -k`，允许无域名（IP + single），双域名测试用测试域名 + `--resolve`/hosts |
| `RUNTIME_MODE` | `system` / `user` | system：root 仅首次/配置变更初始化，日常 `ecs-user` 低权发布；user：全程普通用户，无 root/sudo/apt/systemd，使用用户态 Nginx/Node 与 `$HOME/tractor-poker-runtime` |
| `SITE_MODE` | `single` / `split` | single：`/` 欢迎页、`/play/poker` 302 到 `/poker/`、游戏与根 `/api/` 反代 Node；split：门户 apex/www 欢迎页，`/play/poker` 302 到游戏子域名 |
| `TLS_MODE` | `selfsigned` / `letsencrypt` / `manual` | 证书来源；system production 默认 `letsencrypt`，user production 默认 `manual`；user 模式禁止 `letsencrypt`；production 自签需显式 `--allow-selfsigned` |

- **system 端口**：HTTP 80、HTTPS 443、Node 127.0.0.1:8080（可传参覆盖）；**user 默认端口**：HTTP 8080、HTTPS 8443、Node 18080，全部须 ≥1024。
- **单域名路由**：`/` 与 `/welcome.html` 展示欢迎页；`/welcome` 302 `/welcome.html`；`/play/poker` 与 `/poker` 302 到 `GAME_BASE_PATH`（默认 `/poker/`）；`/poker/` 反代 Node `/`；根 `/api/` 反代 Node 以兼容 `js/net.js` 固定绝对路径；根与游戏前缀下 `/server.js`、`/data`、`/test`、`/doc`、`/dep`、隐藏目录等均 404。
- **双域名路由**：门户 apex 与 `www.<apex>` 的 `/`、`/welcome.html` 返回欢迎页，`/welcome` 302 `/welcome.html`，`/play/poker` 302 到 `https://<游戏子域名>/`，其余路径（含 `/api/`）默认 404；游戏子域名 `/` 直接进入游戏，`/api/*` 与 `/api/stream` 反代 Node，敏感路径 404。
- **证书**：`dep/tls-cert.sh` 统一维护。单域名独立证书；多域名默认合并为一张 SAN 证书（`SSL_DIR`），若 `PORTAL_CERT_DIR` 与 `GAME_CERT_DIR` 不同则分别维护门户/游戏证书。不采用 `certbot --nginx` 自动改配置。system 模式默认 `/etc/nginx/ssl/<host 或 portal-apex>/`；user 模式位于 `$HOME/tractor-poker-runtime/ssl/`。占位自签证书仅用于测试/联调，生产证书可用 `manual` 放置正式 `fullchain.pem`/`privkey.pem` 或 system 模式 `letsencrypt` 由 `tls-cert.sh` 签发并续期。
- **健康游戏忠告**：游戏前端公共组件 `js/health-notice.js` + `css/health-notice.css`，每次打开/刷新/BFCache 恢复先展示 2 秒（再 180ms 淡出）并阻止真实操作；不使用持久化抑制、不延迟 `init()`，不在 Nginx/Lua 实现。欢迎页 `/play/poker` 入口保持域名无关，由 Nginx 决定目标。

### 脚本与流程

- 操作机：`dep/local-user-deploy.sh` 校验本地六个源码包/源码目录、上传、按 `DEPLOY_ENV/RUNTIME_MODE/SITE_MODE/TLS_MODE` 分派远端流程并验收。system 模式远端 `dep/ecs-root-setup.sh`（root，仅首次/配置/模板/证书目录变化或 `--reconfigure/--force-nginx-build` 时执行）与 `dep/ecs-user-deploy.sh`（`ecs-user`，受限免密 sudo 仅用于服务控制）；配置匹配时自动跳过 root 步骤，无需 root 密码。user 模式只上传并调用 `dep/ecs-only-user-deploy.sh`，绝不探测/执行 root 作业。
- 证书：`dep/tls-cert.sh issue [域名...] | renew | status | deploy-hook [lineage]`，读取 `/etc/tractor-poker/deploy.conf` 与 `/etc/tractor-poker/tls/lineages/*.conf` 登记；支持 `--conf/--email/--webroot/--dns-plugin/--dns-credentials/--manual-auth-hook/--manual-cleanup-hook/--manual-challenge/--staging/--dry-run/--force/--update-domains/--lineage`。部署证书原子替换目标目录并保留 `.prev`，`nginx -t`/reload 失败自动回滚；不输出私钥、不把凭据写入日志。
- 旧 `--domain`、旧 `nginx.conf`/`nginx.single.conf` 与旧 `deploy.conf` 自动推断已移除，不兼容；必须显式传 `--site-mode single|split` 与新配置字段（`deploy.conf` 为唯一配置来源，含 `DEPLOY_ENV/RUNTIME_MODE/SITE_MODE/TLS_MODE/PORTAL_DOMAIN/PORTAL_HOSTS/GAME_DOMAIN/PUBLIC_HOSTS/PUBLIC_HOST/GAME_BASE_PATH/HTTP_PORT/HTTPS_PORT/NODE_HOST/NODE_PORT/APP_DIR/DATA_DIR/SERVICE_NAME/BACKUP_DIR/SSL_DIR/PORTAL_CERT_DIR/GAME_CERT_DIR/EMAIL`；system 额外含 `DEPLOY_USER`、`NGINX_TEMPLATE_SHA256`）。
- 新人完整时序、命令参数、源码包基线、测试矩阵与故障处理见 [OPERATIONS.md 第 14 章](doc/OPERATIONS.md)；架构与路由细节见 [ARCHITECTURE.md 第 8 章](doc/ARCHITECTURE.md#8-部署架构阿里云--nginx-https-反向代理)。

ECS 脚本化部署示例（操作机执行；`<TEST_HOST>`、`203.0.113.x`、`example.com` 均为占位，真实 IP/密码/私钥不得写入仓库或命令历史）：

```bash
# 操作机：仓库上一级 ../source/ 放置六个源码包（nginx/openssl/pcre2/zlib/node/tractor-poker）
# 测试：单域名 IP + 自签 + user 模式（允许无域名，端口 8080/8443/18080）
bash dep/local-user-deploy.sh --host 203.0.113.10 \
  --env test --priv-mode user --site-mode single --public-host 203.0.113.10

# 测试：双域名 + system 模式 + 自签（主机映射可用 --resolve 或 hosts）
bash dep/local-user-deploy.sh --host <TEST_HOST> \
  --env test --priv-mode system --site-mode split \
  --portal-domain example.test --game-domain poker.example.test

# 生产：双域名 + system 模式 + Let's Encrypt（证书由 tls-cert.sh 维护）
bash dep/local-user-deploy.sh --host <PROD_HOST> \
  --env production --priv-mode system --site-mode split \
  --portal-domain example.com --game-domain poker.example.com --email ops@example.com

# 生产：单域名 + user 模式 + 手动证书（首次请先将证书放到目标机 $HOME/tractor-poker-runtime/ssl/<host>/，或先 --skip-verify 完成初始化）
bash dep/local-user-deploy.sh --host <PROD_HOST> \
  --env production --priv-mode user --site-mode single --public-host poker.example.com \
  --tls-mode manual
```


- 交互执行会提示输入 SSH 私钥路径（等价 `ssh -i`，权限 600/400，切勿放入仓库）；非交互可用 `--ssh-key/-i`、`SSH_KEY` 或环境变量 `REMOTE_PASS`/`REMOTE_ROOT_PASS`。目标机默认 Ubuntu 22.04 64 位 2 核 2GB ECS；源码基线 Nginx `1.31.11`（静态 OpenSSL `4.1.1`+PCRE2 `10.50` JIT+zlib `1.4`）、Node `v24.22.0`。
- `--dry-run` 仅检查本地并打印计划；`--rollback <备份包>`、`--reconfigure`、`--force-nginx-build`、`--verify-tls/--insecure/--skip-verify`、`--game-base-path`、自定义端口与 cert 目录等见 `--help` 与 OPERATIONS。
- 上线前替换 `dep/welcome.html` 页脚占位备案号；安全组/防火墙仅开放 80/443（user 模式按实际高端口）及受限 SSH，不要开放 Node 端口；HTTPS 下客户端自动使用 `wss://`；中国大陆地域域名需 ICP 备案并按要求续期证书。

## 参与贡献

- 贡献流程、本地门禁与提交约定见 [CONTRIBUTING.md](CONTRIBUTING.md)；行为、接口或部署改动需同步更新对应文档。
- 安全问题请按 [SECURITY.md](SECURITY.md) 私下报告，不要公开提交利用细节或真实凭据。
- AI/协作者请先阅读 [AGENTS.md](AGENTS.md)（唯一规则正本；`CLAUDE.md` 仅通过 `@AGENTS.md` 指向它）。
- GitNexus 是可选本地代码分析工具，不是贡献门槛；`.gitnexusrc` 已设置 `skipAgentsMd: true`，禁止 GitNexus 改写 `AGENTS.md` 或重新生成 `CLAUDE.md`。

## 许可

本项目采用 [Apache License 2.0](LICENSE)。
