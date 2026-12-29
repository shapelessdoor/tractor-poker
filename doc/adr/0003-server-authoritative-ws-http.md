# ADR-0003：服务端权威 + 零依赖 WebSocket 推送 + HTTP 动作上行

- 状态：Accepted
- 日期：2026-12-29
- 相关文档：[`ARCHITECTURE.md`](../ARCHITECTURE.md)、[`DETAILED_DESIGN.md`](../DETAILED_DESIGN.md)、[`OPERATIONS.md`](../OPERATIONS.md)

## 背景

在线多人在浏览器中不能信任客户端牌局状态，必须由服务端裁决隐藏信息、动作合法性与阶段推进；客户端需要实时得到按视角裁剪的快照，并能在弱网/刷新后恢复。项目同时要求零运行时 npm 依赖。

## 决策

- 在线牌局状态由 Node.js `Table`（`js/table.js`）权威维护；所有阶段推进、机器人/托管与计时器在服务端执行。
- `GET /api/stream?code=&token=` 使用 `js/ws.js` 手写 RFC 6455 服务端实现下行推送 `hello` / `state` / `ping`；客户端在 HTTPS 下自动使用 `wss://`。
- 业务动作统一通过 `POST /api/action` 上行提交 `{code, token, action}`，由 `Table.act()` 校验并返回结果；动作失败返回 409 等 HTTP 状态，客户端通过 WS 新快照或 `/api/state` 校正。
- `Table.snapshot(token)` 按观看者裁剪：坐定玩家只收到自己的手牌与可见信息，看客收到四家明牌与完整底牌数据；客户端 `net.js` 用只读门面接入 `app.js` 渲染路径。
- 连接通过协议级 ping 与业务级 `{"t":"ping"}` 双心跳保活；客户端指数退避重连；断线/离开保留座位并进入宽限，超时机器人接管，同名加入可回原座位。
- 广播使用 `setImmediate` 合并、`seq` 去重与 `(seq, token)` 序列化短缓存。

## 影响

### 正面

- 隐藏信息与规则裁决留在服务端，客户端只发意图。
- WS 只承担下行推送，动作走普通 HTTP，请求/响应与错误码清晰，易于测试与代理。
- 零运行时依赖，Nginx 只需透传 `/api/` 与 Upgrade 头。

### 代价与约束

- 每个连接独立序列化快照，高并发时 CPU 成本上升，需要合并/缓存与容量实测。
- 上行动作仍有一次 HTTP 往返；HTTP 与 WS 时序需靠 `seq` 与 `lastSeq` 去重。
- 令牌当前位于 WS 查询参数，部署层必须在访问日志中隐藏查询串（统一 Nginx 模板使用 `$uri`）。
- 房间状态仅在单进程内存，水平扩展需先做房间分片与共享广播。

## 关联

- `js/ws.js`、`js/table.js`、`server.js`、`js/net.js`
- `test/server.js`、`test/online.js`
- [`ADR-0004`](./0004-in-memory-rooms-json-records.md)
