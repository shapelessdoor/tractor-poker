# ADR-0005：四维正交部署配置与统一 Nginx 模板

- 状态：Accepted
- 日期：2026-12-29
- 相关文档：[`ARCHITECTURE.md`](../ARCHITECTURE.md)、[`OPERATIONS.md`](../OPERATIONS.md)、[`TEST_PLAN.md`](../TEST_PLAN.md)

## 背景

项目需要覆盖测试/生产、root 初始化 + 普通用户发布（system）与全用户态（user）、单域名（single）与门户/游戏双域名（split）、自签/Let's Encrypt/手动证书等组合。若为每种组合维护独立 Nginx 配置与脚本，容易出现路由、证书与敏感路径屏蔽漂移。

## 决策

- 部署配置由四个正交维度组成：`DEPLOY_ENV`（production/test）× `RUNTIME_MODE`（system/user）× `SITE_MODE`（single/split）× `TLS_MODE`（selfsigned/letsencrypt/manual）。
- 所有模式共用唯一模板 `dep/nginx.conf.tmpl`、渲染库 `dep/lib/nginx-render.sh`、验收库 `dep/lib/verify.sh` 与业务代码；模板条件块渲染 single/split，渲染后校验无残留 `@@KEY@@`。
- 路由不变量：主域名/门户 `/` 直接内部重写返回 `dep/welcome.html`（200）；`/welcome` 302 `/welcome.html`；欢迎页 CTA 固定 `/play/poker`，由 Nginx 按拓扑跳转（single → `GAME_BASE_PATH`，split → 游戏子域名）。游戏/根 `/api/` 反代 Node，敏感路径与说明文档 404，访问日志仅记录 `$uri` 不记录查询串。
- system 模式 root 仅首次/配置/模板/证书目录变化时运行 `ecs-root-setup.sh`，日常由 `ecs-user` 低权发布；user 模式由 `ecs-only-user-deploy.sh` 全程普通用户运行，禁止 root/sudo/apt/系统 systemd，默认高端口 8080/8443/18080。
- 证书由 `dep/tls-cert.sh` 统一维护（system/Let's Encrypt），不使用 `certbot --nginx` 自动改配置；部署原子替换并保留 `.prev`，`nginx -t`/reload 失败回滚。
- 旧 `--domain`、旧配置推断与独立 Nginx 配置文件不保留兼容；部署前校验与 dry-run 矩阵纳入 `test/deploy/` 自动化门禁。

## 影响

### 正面

- 正交组合共享同一套安全路由与验收语义，修复一次多处生效。
- 明确 system/user 权限边界，避免 user 模式误触系统配置。
- 模板 smoke、dry-run 矩阵与证书参数测试可在 CI 无目标机验证。

### 代价与约束

- 模板与部署脚本逻辑复杂，需要 Bash 语法检查、渲染 smoke、dry-run 正反例与证书桩测试持续覆盖；GitNexus 不解析 Shell/Nginx 模板。
- 真实 TLS 签发、源码编译、服务切换仍需在目标机/预发环境验收，不能用静态测试替代。
- 生产自签必须显式 `--allow-selfsigned`；user 模式禁止 `letsencrypt`，production 使用 `manual`。

## 关联

- `dep/nginx.conf.tmpl`、`dep/lib/`、`dep/local-user-deploy.sh`、`dep/ecs-*.sh`、`dep/tls-cert.sh`
- `test/deploy/`
- [`OPERATIONS.md`](../OPERATIONS.md) 第 14 章
