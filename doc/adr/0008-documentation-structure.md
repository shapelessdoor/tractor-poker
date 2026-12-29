# ADR-0008：文档分层与单一正本

- 状态：Accepted
- 日期：2026-12-29
- 相关文档：[`README.md`](../../README.md)、[`ARCHITECTURE.md`](../ARCHITECTURE.md)、[`USER_GUIDE.md`](../USER_GUIDE.md)、[`DETAILED_DESIGN.md`](../DETAILED_DESIGN.md)

## 背景

项目原文档同时存在 `README.md`（包含玩法、操作、在线、部署等大量内容）、`HIGH_LEVEL_DESIGN.md`（概要设计）、`ARCHITECTURE.md`（现状架构与部署）、`DETAILED_DESIGN.md`、`REQUIREMENTS.md`、`TEST_PLAN.md` 与 `OPERATIONS.md`，内容重复且易漂移。用户入口过长，而概要设计与架构并列维护导致同一事实需要改两处。

## 决策

- `README.md` 只作为项目入口：功能摘要、快速开始、项目结构、测试门禁、部署摘要与文档导航；详细玩法/操作/在线流程移入 `doc/USER_GUIDE.md`。
- 原 `HIGH_LEVEL_DESIGN.md` 合并进 `doc/ARCHITECTURE.md`，由架构文档统一承载设计目标、上下文、分层、运行流程、交互/界面设计、质量属性、部署与需求追踪；删除独立概要设计文件并更新所有引用。
- `doc/DETAILED_DESIGN.md` 保留字段级算法、接口与 DOM 契约；`doc/REQUIREMENTS.md` 保留需求与验收口径；`doc/TEST_PLAN.md` 保留测试矩阵；`doc/OPERATIONS.md` 保留部署运维手册。
- 长期架构决策以 `doc/adr/` 记录背景、选择与代价；ADR 只追加历史，不重写已接受决策。
- 文档头部维护编号/版本/日期/基线/相关文档；所有相对链接由 `node test/docs-links.js` 校验；行为/接口/命令/配置变化必须同步文档，冲突时以代码与测试为准并修正文档。
- 文档、脚本与示例不得写入真实主机/凭据/玩家数据，使用保留示例地址占位。

## 影响

### 正面

- 每类信息有单一权威位置，减少重复与过期描述；README 更易读，玩家指南独立完整。
- 架构文档包含概要设计与当前实现，避免两份高层文档漂移。
- ADR 保留决策上下文与权衡，便于后续评估改变。

### 代价与约束

- 文档调整需同步多处引用并运行链接检查；新增行为文档仍需要协作者自律更新。
- 合并后架构文档较长，使用目录与章节引用导航；字段级细节仍下沉到详细设计，避免无限膨胀。
- 旧的 `HIGH_LEVEL_DESIGN.md` 链接不再保留兼容文件（避免双份正本），历史提交可追溯。

## 关联

- `README.md`、`doc/USER_GUIDE.md`、`doc/ARCHITECTURE.md`、`doc/DETAILED_DESIGN.md`、`doc/adr/`
- `test/docs-links.js`、`AGENTS.md`
