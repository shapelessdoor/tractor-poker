# 架构决策记录（ADR）

本目录记录 `tractor-poker` 的长期架构与工程决策，说明当时的背景、选择与代价。当前实现状态以 [`../ARCHITECTURE.md`](../ARCHITECTURE.md) 与代码/测试为准；需求见 [`../REQUIREMENTS.md`](../REQUIREMENTS.md)，运维细节见 [`../OPERATIONS.md`](../OPERATIONS.md)。

## 索引

| 编号 | 标题 | 状态 | 日期 |
| --- | --- | --- | --- |
| [ADR-0001](./0001-zero-build-static-frontend.md) | 零构建静态前端与零运行时 npm 依赖 | Accepted | 2026-12-29 |
| [ADR-0002](./0002-shared-umd-domain.md) | 共享领域层采用 UMD，单机与在线共用规则引擎 | Accepted | 2026-12-29 |
| [ADR-0003](./0003-server-authoritative-ws-http.md) | 服务端权威 + 零依赖 WebSocket 推送 + HTTP 动作上行 | Accepted | 2026-12-29 |
| [ADR-0004](./0004-in-memory-rooms-json-records.md) | 内存房间 + JSON 文件记录，不引入数据库 | Accepted | 2026-12-29 |
| [ADR-0005](./0005-orthogonal-deploy-unified-nginx.md) | 四维正交部署配置与统一 Nginx 模板 | Accepted | 2026-12-29 |
| [ADR-0006](./0006-health-game-notice-component.md) | 健康游戏忠告作为首屏公共组件 | Accepted | 2026-12-29 |
| [ADR-0007](./0007-gitnexus-optional-and-agents-policy.md) | GitNexus 作为可选本地工具，禁止改写 `AGENTS.md` / `CLAUDE.md` | Accepted | 2026-12-29 |
| [ADR-0008](./0008-documentation-structure.md) | 文档分层与单一正本：架构合并概要设计、README 只做入口 | Accepted | 2026-12-29 |
| [ADR-0009](./0009-source-preparation-and-manifest.md) | 源码准备与部署解耦、环境×版本策略矩阵与 `source-manifest.env` 锁定 | Accepted | 2026-12-30 |

## 如何新增 ADR

1. 复制以下模板为 `NNNN-short-kebab-title.md`（四位递增编号，例如 `0010-...md`）。
2. 写清背景、决策、后果（收益与代价/约束）及关联文档/代码。
3. 在本文索引表增加一行，并检查相对链接（`node test/docs-links.js`）。
4. 若决策改变既有行为，同步更新 `doc/ARCHITECTURE.md`、`doc/DETAILED_DESIGN.md`、`doc/USER_GUIDE.md`、`doc/TEST_PLAN.md`、`doc/OPERATIONS.md` 中受影响的内容；已接受的旧 ADR 不重写历史，可追加“后续状态”或新建 ADR 标记取代关系。

```markdown
# ADR-NNNN：标题

- 状态：Proposed / Accepted / Superseded by ADR-XXXX / Deprecated
- 日期：YYYY-MM-DD
- 相关文档：[`ARCHITECTURE.md`](../ARCHITECTURE.md)

## 背景

需要解决的问题、约束与现状。

## 决策

明确、可执行的选择。

## 影响

### 正面

- 收益。

### 代价与约束

- 代价、风险与后续触发条件。

## 关联

- 代码、测试、文档或其它 ADR。
```
