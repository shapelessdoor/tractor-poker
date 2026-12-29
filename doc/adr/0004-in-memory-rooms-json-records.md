# ADR-0004：内存房间 + JSON 文件记录，不引入数据库

- 状态：Accepted
- 日期：2026-12-29
- 相关文档：[`ARCHITECTURE.md`](../ARCHITECTURE.md)、[`OPERATIONS.md`](../OPERATIONS.md)

## 背景

小规模在线牌局需要低运维成本，记录要求可读、可备份、每局独立；同时项目强调零运行时依赖与单 Node 进程部署。引入数据库会带来安装、迁移、备份与连接管理成本。

## 决策

- 活跃房间与 WebSocket 连接仅保存在 `server.js` 进程内存（`rooms` / `streams` Map）；进程重启或房间被回收后活跃牌局丢失。
- 每局结束由 `Table` 同步写入 `SS_DATA/<房间名>/round-NNN.json`；`/api/records` 与 `/api/record` 从磁盘读取，跳过损坏 JSON。
- 房间闲置回收：定时扫描无在线连接且最后活动超过 30 分钟的房间，关闭残留连接并清理内存；磁盘记录保留。
- 网页访问范围由 Nginx 屏蔽 `data/`；生产备份针对 `SS_DATA` 目录，不把玩家记录提交到仓库。

## 影响

### 正面

- 无需数据库依赖与运维；记录为独立 JSON 文件，可直接查看、复制、备份与迁移。
- 内存房间逻辑简单，同步落盘在单线程事件循环下顺序明确。

### 代价与约束

- 不支持多进程/多实例水平扩展；重启会丢失进行中的房间与牌局。
- `/api/records`、`/api/record` 仅凭房间名读取，无账号权限体系，不适合存放敏感数据。
- 长期运行需监控 `SS_DATA` 磁盘占用并配置备份/清理策略。
- 房间名仅与内存活跃房间去重，重启后同名房间可能与磁盘历史目录合并（当前按同房间历史读取，需运维知悉）。

## 关联

- `js/table.js`、`server.js`
- `test/server.js`、`test/online.js`
- [`OPERATIONS.md`](../OPERATIONS.md) 第 14 章
