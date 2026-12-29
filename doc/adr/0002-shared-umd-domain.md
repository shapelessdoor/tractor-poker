# ADR-0002：共享领域层采用 UMD，单机与在线共用规则引擎

- 状态：Accepted
- 日期：2026-12-29
- 相关文档：[`ARCHITECTURE.md`](../ARCHITECTURE.md)、[`DETAILED_DESIGN.md`](../DETAILED_DESIGN.md)

## 背景

单机模式在浏览器内驱动牌局，在线模式由 Node.js 服务端权威驱动牌局。若两端各写一套规则，定主两阶段、跟牌校验、抠底、升级与评估结果会漂移，且测试难以覆盖。

## 决策

- `js/engine.js`（规则与 `Round`）、`js/bots.js`（机器人与评估）、`js/naming.js`（取名）采用 UMD，浏览器挂载 `ShuangShengEngine` / `ShuangShengBots` / `ShuangShengNaming`，Node 通过 `require()` 加载同一文件。
- 领域模块不依赖 DOM 或 Node 专属 API；随机源、参数通过构造/调用传入，便于测试注入。
- `js/app.js` 负责单机阶段机、渲染与本地交互；`js/table.js` 负责在线房间状态机、服务端机器人/托管、快照裁剪与记录落盘。两端共用规则/机器人/取名语义，但不共享传输与存储代码。
- 规则或阶段行为变化必须同时核对 `app.js`、`table.js` 与对应测试；不做破坏性 UMD 全局重命名。

## 影响

### 正面

- 同一规则在单机、双人同屏与在线模式生效，规则测试与整局自对弈可直接在 Node 运行。
- 浏览器无需构建即可按顺序加载模块；Node 无需转译。

### 代价与约束

- UMD 样板代码与全局命名是兼容契约，修改需保持向后兼容。
- 单机与在线仍有各自的阶段驱动循环，需要行为测试保持同步。
- 领域模块不能直接使用浏览器 DOM 或 Node `fs`；平台能力必须留在表现层/运行时层。

## 关联

- `js/engine.js`、`js/bots.js`、`js/naming.js`、`js/table.js`、`js/app.js`
- `test/rules.js`、`test/smoke.js`、`test/auto.js`、`test/online.js`
