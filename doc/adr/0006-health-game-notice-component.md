# ADR-0006：健康游戏忠告作为首屏公共组件

- 状态：Accepted
- 日期：2026-12-29
- 相关文档：[`ARCHITECTURE.md`](../ARCHITECTURE.md)、[`REQUIREMENTS.md`](../REQUIREMENTS.md)、[`DETAILED_DESIGN.md`](../DETAILED_DESIGN.md)

## 背景

游戏首屏需要展示健康游戏忠告，并确保每次打开/刷新都能看到、期间不能误操作牌局。若用 cookie/Storage 记录“已读”会可被清除或绕过；若放到 Nginx/Lua 注入会割裂前端结构与部署模式；若阻塞游戏 `init()` 会延迟初始化且难以测试。

## 决策

- 在 `index.html` 的 `body` 最前静态放置 `#healthGameNotice` 全屏遮罩，独立加载 `css/health-notice.css` 与 `js/health-notice.js`，位于 `engine.js` 之前。
- 每次打开、刷新或 `pageshow.persisted`（BFCache 恢复）展示约 2 秒，随后加 `is-leaving` 并在 180ms 后隐藏；`visibilitychange` 隐藏时暂停、可见时恢复。
- 遮罩期间以 `ev.isTrusted` 拦截真实点击/键盘/指针事件，程序化测试事件放行；不使用 cookie/localStorage/sessionStorage 抑制，不延迟 `init()`。
- 支持 `role="alertdialog"`、`aria-modal`、焦点管理与 `prefers-reduced-motion`；不在 Nginx/Lua 注入或延迟响应。
- 通过无依赖假 DOM/假时钟测试与 jsdom/Playwright 真实页面测试共同覆盖计时、拦截、BFCache 与隐藏/恢复行为。

## 影响

### 正面

- 所有部署拓扑共享同一前端实现，行为一致。
- 不依赖持久化状态，清 Storage 无法绕过；不阻塞游戏初始化。
- 纯前端组件可独立测试，不影响 Nginx 模板与 Node API。

### 代价与约束

- 每次打开都必须等待约 2 秒，属于有意的产品行为。
- 修改遮罩时序、输入拦截或 DOM id 时必须同步更新 `test/health-notice.js`、`test/dom.js` 与 `e2e/`，并保持首屏静态内容可访问。

## 关联

- `index.html`、`css/health-notice.css`、`js/health-notice.js`
- `test/health-notice.js`、`test/dom.js`、`e2e/`
- `REQUIREMENTS.md` FR-24、NFR-04
