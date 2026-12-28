# 双升扑克（tractor-poker）运维方案

| 项目 | 内容 |
| --- | --- |
| 文档编号 | SS-OPS-001 |
| 版本 | v1.1 |
| 编制日期 | 2026-12-27 |
| 适用系统 | `tractor-poker` Web 版双升扑克（静态前端 + 零依赖 Node.js 在线服务） |
| 相关文档 | [`REQUIREMENTS.md`](./REQUIREMENTS.md)、[`HIGH_LEVEL_DESIGN.md`](./HIGH_LEVEL_DESIGN.md)、[`DETAILED_DESIGN.md`](./DETAILED_DESIGN.md)、[`TEST_PLAN.md`](./TEST_PLAN.md)、[`ARCHITECTURE.md`](./ARCHITECTURE.md)、[`../README.md`](../README.md) |

> 本文档供部署、值守、发布与故障处理人员使用。系统默认以单 Node.js 进程运行在线房间，使用 Nginx 提供 HTTPS/WSS 与静态欢迎页；活跃房间只在内存中，单局记录以 JSON 文件落盘。所有路径、域名、证书、用户名为示例，执行前请按实际环境替换。

---

## 目录

1. [系统概况与运维边界](#1-系统概况与运维边界)
2. [部署拓扑与环境要求](#2-部署拓扑与环境要求)
3. [目录、账号与权限](#3-目录账号与权限)
4. [配置参数清单](#4-配置参数清单)
5. [首次部署步骤](#5-首次部署步骤)
6. [上线验证清单](#6-上线验证清单)
7. [日常运行与监控](#7-日常运行与监控)
8. [备份与恢复](#8-备份与恢复)
9. [发布、重启与回滚](#9-发布重启与回滚)
10. [安全运维](#10-安全运维)
11. [容量规划与性能](#11-容量规划与性能)
12. [故障处理手册](#12-故障处理手册)
13. [维护计划与上线检查表](#13-维护计划与上线检查表)
14. [阿里云 ECS（Ubuntu 22.04 64 位 2 核 2GB）部署优化与脚本](#14-阿里云-ecsubuntu-2204-64-位-2-核-2gb部署优化与脚本)

---

## 1. 系统概况与运维边界

### 1.1 组件构成

| 组件 | 运行位置 | 作用 | 运维关注点 |
| --- | --- | --- | --- |
| Nginx | 公网入口（80/443） | 按 Host 分门户/游戏两个 HTTPS server；TLS 终止、HTTP/2、HTTP→HTTPS、门户欢迎页与 `/play/poker` 跳转、游戏 `/api/stream` WebSocket 反向代理、敏感路径 404、访问日志 | 共享证书与 SAN、配置语法、Upgrade 头、超时、日志脱敏、限流 |
| Node.js `server.js` | 本机 `127.0.0.1:8080`（建议仅本机可达） | 游戏静态资源（含 gzip/ETag）、REST API、WebSocket 升级与广播、内存房间注册表、每 10 分钟回收闲置房间 | 进程存活、内存/CPU、事件循环、记录目录磁盘、日志 |
| `SS_DATA` 记录目录 | `/var/lib/tractor-poker/data`（建议 Web 根目录外） | 每房间每局落盘 `round-NNN.json` | 磁盘容量、权限、备份与恢复、损坏文件 |
| 浏览器客户端 | 用户设备 | 单机/双人同屏/在线对局、本地设置、会话与快照缓存、首屏健康游戏忠告 | 兼容性、HTTPS/WSS、移动端布局、缓存清理、健康遮罩是否按预期 2 秒消失 |
| `dep/welcome.html` | 门户 Nginx 静态返回 | 主题/品牌欢迎页与 `.slide` 卡片入口，双升扑克 CTA 为 `/play/poker` | 备案号占位替换、响应式、品牌文案、域名无关链接 |
| `js/health-notice.js` + `css/health-notice.css` | 游戏前端公共组件 | 静态遮罩位于 `body` 最前；每次打开/刷新/BFCache 恢复先展示 2 秒并拦截真实输入 | 独立于 Nginx/Lua；不使用 cookie/Storage；不延迟游戏 `init()` |

### 1.2 关键运行特性（运维必知）

- **零运行时 npm 依赖**：服务端仅用 Node.js 内置模块；不需要 `npm install`/构建步骤；测试中 `dom`/`online` 可选依赖 `jsdom`。
- **活跃房间仅内存**：`rooms` Map 与令牌/连接均在 Node 进程内。**重启 Node 会丢失所有在线房间与当前牌局**；磁盘历史记录保留，玩家需重新开桌/加入。
- **房间回收**：每 10 分钟扫描；房间无任何在线连接（`connected` 令牌）且最后活动超过 30 分钟时回收并关闭残留 WebSocket（close code 1001）。
- **单局落盘**：每局结束同步写 `SS_DATA/<房间名>/round-NNN.json`；写失败只记日志，不回滚牌局，不影响进程。
- **无账号体系**：令牌在客户端 `sessionStorage` 与 WS 查询参数中；`/api/records`、`/api/record` 仅凭房间名读取；`/api/rooms` 公开房间摘要。不要向记录写入敏感数据。
- **规则变体**：不支持甩牌、严格拖拉机逐对匹配等；变更规则需同步发版与回归测试。

### 1.3 运维范围

本文档覆盖：环境准备、首次部署、Nginx/systemd/证书、配置、上线验证、监控、备份恢复、发布回滚、安全加固、容量参考、常见故障处理与例行检查。

不覆盖：阿里云账号计费与安全组产品内部操作细节、企业统一监控平台接入、应用级账号/支付等未实现功能。

---

## 2. 部署拓扑与环境要求

### 2.1 生产拓扑

```text
用户浏览器（桌面/手机）
  ├─ https://example.com / https://www.example.com（门户主域名）
  │    └─ 门户 Nginx：/、/welcome.html、/welcome 直接返回 welcome.html；
  │       /play/poker → 302 https://poker.example.com/；/img/favicon.png；其余 404
  │
  └─ https://poker.example.com（游戏子域名，HTTPS 443 / WSS，HTTP/2 多路复用）
        ▼
阿里云安全组 / 系统防火墙
  · 入方向放行 80、443 与受限来源 SSH
  · 禁止公网访问 8080
        ▼
Nginx（双域名共享证书 /etc/nginx/ssl/<门户 apex>/）
  · 80：三个主机名除 ACME 校验外 301 跳转 HTTPS
  · 443 门户 server：TLS 终止、欢迎页与入口跳转（最小暴露面）
  · 443 游戏 server：/ 与 /api/*、/api/stream WS → proxy_pass http://127.0.0.1:8080
  · 游戏 server 屏蔽 /welcome.html、/welcome、/server.js、/(data|dep|test|\.git|\.gitnexus|\.claude)、说明文档
        ▼ 本机回环
Node.js server.js（systemd: tractor-poker.service，用户 tractor）
  · PORT=8080，SS_DATA=/var/lib/tractor-poker/data
  · 游戏首屏静态健康忠告遮罩 + js/health-notice.js 公共组件
  · 内存 rooms/streams；每局同步写 JSON 记录
        ▼
/var/lib/tractor-poker/data/<房间名>/round-NNN.json（持久化磁盘）
```

> 旧单域名兼容模式（`--domain <域名或IP>` 或旧 `deploy.conf`）使用 `dep/nginx.single.conf`：`/` 反向代理游戏，`/welcome.html`/`/welcome` 返回欢迎页，`/play/poker` 302 到 `/`。`server.js` 默认绑定所有网卡（未读取 `HOST`），生产必须由安全组和系统防火墙同时阻止 8080 公网访问；条件允许时只允许本机访问 8080（例如防火墙规则仅放行 `lo`）。

### 2.2 环境要求

| 项 | 要求/建议 |
| --- | --- |
| 操作系统 | 主流 Linux 发行版（Alibaba Cloud Linux / CentOS / Ubuntu / Debian） |
| Node.js | **20 LTS 或更高**（开发实测 Node 24）；`node -v` 可查 |
| Nginx | 支持多 `server_name` 与 WebSocket 反向代理；脚本源码基线 `1.31.11`（OpenSSL `4.1.1`、PCRE2 `10.50`、zlib `1.4`），使用 `http2 on;`（旧模板注释按版本改写） |
| 进程管理 | systemd（示例提供）；也可用其他守护方式但需等价重启与日志收集 |
| TLS 证书 | 双域名共享一张覆盖门户 apex、`www.<apex>`、游戏子域名的 SAN 证书，或 `example.com` + `*.example.com` DNS-01 通配符；自签占位证书由初始化脚本生成（30 天） |
| 域名/备案 | 门户 apex、www、游戏子域名解析到服务器；中国大陆地域需 ICP 备案；欢迎页备案号上线前替换；按需公安备案 |
| 服务器规格参考 | 2 核 2GB（Ubuntu 22.04 64 位）可用于小规模试运行/低并发，建议约 200–400 长连接并实测（见第 11、14 章）；保守试运行可选 2 vCPU / 4GB；约 2000 并发单进程目标：4 vCPU / 8GB、100GB 级 ESSD |
| 网络 | 公网安全组仅放行 80/443 与受限 SSH；Node 8080 不对公网开放；脚本不启用 ufw 以免误断 SSH |
| 时钟 | 建议启用 NTP/chrony，避免定主倒计时/心跳/备份时间漂移 |
| 磁盘 | `SS_DATA` 独立持久化并监控剩余空间；每局记录约十余 KB 量级 |

### 2.3 运行用户与目录约定

| 路径 | 用途 | 所有者/权限建议 |
| --- | --- | --- |
| `/opt/tractor-poker/` | 代码部署目录（静态资源、JS、server.js、dep） | `ecs-user:tractor`，目录 755 / 文件 644（`ecs-user` 免 sudo 同步；服务 `tractor` 与 Nginx `www-data` 只读） |
| `/var/lib/tractor-poker/data/` | `SS_DATA` 记录根目录 | `tractor:tractor`，750（仅服务用户可写；禁止被 Web 直接访问） |
| `/etc/tractor-poker/deploy.conf` | 部署脚本共享配置（`SITE_MODE`/`PORTAL_DOMAIN`/`PORTAL_APEX`/`GAME_DOMAIN`/`PORTAL_URL`/`GAME_URL`/目录/服务名，不含密钥；兼容旧字段） | `root:root` 644 |
| `/etc/sudoers.d/tractor-poker-deploy` | 受限 sudoers：允许 `ecs-user` 对 `tractor-poker` 执行 start/restart/stop/status/is-active | `root:root` 440 |
| `/home/ecs-user/tractor-poker-backups/` | `ecs-user` 的代码发布备份（保留最近 5 份） | `ecs-user:ecs-user` 750 |
| `/etc/systemd/system/tractor-poker.service` | systemd 单元 | `root:root` 644 |
| `/etc/nginx/nginx.conf` 或 `/etc/nginx/conf.d/tractor-poker.conf` | Nginx 配置 | `root:root` 644（脚本使用完整主配置并备份原文件） |
| `/etc/nginx/ssl/<门户 apex>/fullchain.pem`、`privkey.pem` | 双域名共享 TLS 证书/私钥（单域名模式目录为 `<域名>`） | 目录 700、私钥 600、证书 644，根可读；Nginx master 以 root 读取 |
| `/var/log/nginx/` | Nginx 日志 | 由 Nginx/logrotate 管理 |
| `/var/log/journal/` | Node systemd 日志 | 由 journald 管理（脚本限制约 200M） |

---

## 3. 目录、账号与权限

### 3.1 系统账号

推荐由 `dep/ecs-root-setup.sh` 一次创建（见第 14 章），等价的手工要点如下：

```bash
# 服务账号：不可登录、无家目录，只用于运行 Node
sudo groupadd --system tractor || true
sudo useradd --system --home-dir /opt/tractor-poker --no-create-home --shell /usr/sbin/nologin --gid tractor tractor || true

# 普通部署账号：允许 SSH/rsync，负责发布代码（首次由 root 创建）
sudo useradd --create-home --shell /bin/bash ecs-user || true

# 代码目录：部署用户可写，服务用户和 Nginx 只读
sudo install -d -m 0755 -o ecs-user -g tractor /opt/tractor-poker
sudo chown -R ecs-user:tractor /opt/tractor-poker
sudo chmod -R u=rwX,go=rX /opt/tractor-poker

# 数据目录：仅服务用户可写，位于 Web 根外
sudo install -d -m 0750 -o tractor -g tractor /var/lib/tractor-poker/data
sudo chown -R tractor:tractor /var/lib/tractor-poker/data
```

- 服务进程使用非 root 用户 `tractor`；禁止直接用 root 运行 `node server.js`。
- 代码目录属主为 `ecs-user:tractor`：`ecs-user` 免 sudo 执行 `rsync/chmod` 发布；`tractor` 与 Nginx `www-data` 只读。**不要**把 `/opt/tractor-poker` 整目录改回 `tractor:tractor`，否则普通用户无法同步。
- `tractor` 用户无登录 shell、无可用密码；`ecs-user` 为普通用户，仅通过受限 sudoers 控制 `tractor-poker` 服务启停/状态（不授予 root shell、编辑系统配置或操作其他服务）。
- Nginx 在 Ubuntu 22.04 以 `www-data` 运行（脚本由模板 `user nginx;` 自动替换为 `user www-data;`）。
- 门户 `welcome.html` 与 `/img/favicon.png` 通过门户 Nginx `alias` 读取，`/opt/tractor-poker/dep/welcome.html`、`/opt/tractor-poker/img/favicon.png` 对 Nginx 可遍历/可读（755/644 即可）；游戏子域名由 Node 读取前端文件与健康忠告静态资源。

### 3.2 代码部署内容

必须部署的内容：

- `index.html`、`css/`（含 `health-notice.css`）、`js/`（含 `health-notice.js`）、`img/`（前端静态资源）
- `server.js`（Node 服务）
- `dep/nginx.conf`（双域名模板）、`dep/nginx.single.conf`（单域名兼容模板，由 `ecs-root-setup.sh` 按模式选择）、`dep/welcome.html`（门户欢迎页）
- `dep/ecs-root-setup.sh`、`dep/ecs-user-deploy.sh`、`dep/local-user-deploy.sh`（部署脚本；Nginx 模板占位值由 root 初始化脚本替换）

可选：`README.md` 等文件可保留（Nginx 已屏蔽）。`dep/ecs-user-deploy.sh` 默认用 `rsync --delete` 同步并排除 `.git/`、`.gitnexus/`、`.claude/`、`data/`、`test/`、`doc/`，只保留运行所需代码与 `dep/`。**不要部署** `.git/`、真实证书私钥、备份文件、测试临时数据；`deploy.conf` 与证书不入库。

---

## 4. 配置参数清单

### 4.1 Node 环境变量

在 systemd 单元或启动环境中设置；修改后需 `systemctl restart tractor-poker`。

| 变量 | 默认值 | 说明 | 运维建议 |
| --- | --- | --- | --- |
| `PORT` | `8080` | HTTP/WS 监听端口 | 保持 8080，与 Nginx `proxy_pass` 一致；改端口需同步 Nginx |
| `SS_DATA` | `<部署目录>/data` | 单局记录根目录 | **生产必须设为 Web 根目录外**，如 `/var/lib/tractor-poker/data` |
| `SS_BOT_DELAY_MS` | `420` | 机器人定主/扣底思考停顿（ms） | 调试可调小；生产默认即可 |
| `SS_DECLARE_THINK_MS` | `15000` | 新房间默认定主思考时长（ms） | 新创建房间默认值，范围 0–60000；0 表示跳过思考；后续东家可在房间设置修改 |
| `SS_PLAY_DELAY_MS` | `300` | 机器人出牌停顿（ms） | 生产默认即可，过大影响节奏 |
| `SS_TRICK_MS` | `2000` | 每轮展示停留（ms） | 0 表示不展示延时；过小影响阅读 |
| `SS_ABSENT_GRACE_MS` | `8000` | 真人掉线/离开后保留座位的宽限（ms） | 结合移动网络情况可适当提高（如 10000–15000） |
| `SS_HEARTBEAT_MS` | `25000` | WebSocket 心跳周期（ms） | 服务端最小 200；须远小于 Nginx `proxy_read_timeout` |

补充说明：

- 服务端通过 `envInt` 读取数值型变量：非法或负数时回退默认值；`SS_HEARTBEAT_MS=0` 会回退 25000，且最小 200ms。
- `SS_DECLARE_THINK_MS` 在房间设置中会夹到 0–60000。
- 运行时没有写入配置文件；所有配置来自环境变量。
- 首页与欢迎页缓存策略、Nginx 参数见 4.2。

### 4.2 Nginx 关键配置（双域名模板 `dep/nginx.conf` 摘要）

`dep/ecs-root-setup.sh` 会替换模板中的占位域名（`portal.example.com`、`poker.example.com`）、部署目录 `/opt/tractor-poker`、证书目录 `/etc/nginx/ssl/<门户 apex>/` 与运行用户；手工部署时按同样原则替换。旧单域名兼容模板为 `dep/nginx.single.conf`。

| 配置项 | 双域名模板值/做法 | 作用/注意 |
| --- | --- | --- |
| `user` | 模板 `nginx`；Ubuntu 脚本自动改 `www-data` | 手工部署时须确认与本机 Nginx worker 用户一致 |
| `worker_processes` / `worker_connections` / `worker_rlimit_nofile` | `auto` / `4096` / `8192` | 长连接多时保证文件描述符与连接数足够，同时检查系统 `ulimit -n` |
| `server_tokens` | `off` | 不暴露 Nginx 版本 |
| `log_format main_no_query` | 只记录 `$request_method $uri $server_protocol`，不记 `$args` | **防止 `/api/stream?...&token=` 的令牌进入访问日志**；不要改回 `$request`/`$request_uri` 记录完整查询串 |
| `gzip` | `on`，`gzip_min_length 1024`，多种文本/JS/JSON/SVG 类型 | 由 Nginx 统一压缩；反代中 `proxy_set_header Accept-Encoding ""` 清空上游压缩以避免双重 gzip |
| `map $http_upgrade $connection_upgrade` | 默认 `upgrade`，空为 `close` | WebSocket 必需 |
| 80 server | `server_name` 包含门户 apex、www、游戏子域名；保留 `/.well-known/acme-challenge/`；其余 301 到 HTTPS | 支持 Let's Encrypt HTTP-01；HTTP 访问统一升级 HTTPS |
| 443 门户 server | `server_name <apex> www.<apex>`；`http2 on;`；共享证书 `/etc/nginx/ssl/<apex>/` | 仅提供 `/`、`/welcome.html`、`/welcome`、`/play/poker`、`/img/favicon.png`；`location /` 默认 404 |
| 443 游戏 server | `server_name <game-domain>`；同一张共享证书 | `/`、`/api/*`、`/api/stream` 反向代理到 Node；游戏健康忠告由前端组件实现，不在 Nginx 注入 |
| 欢迎页与入口 | 门户 `/` 与 `/welcome.html` alias `dep/welcome.html`；`/welcome` 302；`/play/poker` 302 `https://<game-domain>/`；favicon alias | 欢迎页 CTA 使用域名无关路径 `/play/poker`；单域名模板 `/play/poker` 302 到 `/` |
| 证书 | `/etc/nginx/ssl/<门户 apex>/fullchain.pem` / `privkey.pem` | 一张证书覆盖 apex、www、游戏子域名；自签 SAN 另含 `localhost`、`127.0.0.1`；私钥权限 600 |
| 安全头 | `X-Content-Type-Options: nosniff`、`X-Frame-Options: SAMEORIGIN`、`Referrer-Policy` | 确认全站 HTTPS 稳定后再启用 HSTS（模板默认注释） |
| `client_max_body_size` | `128k` | Node 自身限制 64KB，此处留余量 |
| 游戏屏蔽路径 | 精确 `= /welcome.html`、`= /welcome`、`= /server.js` 404；正则 `^/(data\|dep\|test\|\.git\|\.gitnexus\|\.claude)(/\|$)` 404；`^/(README\|ARCHITECTURE\|AGENTS\|CLAUDE)\.md$` 404 | 防止源码/数据/测试/文档/版本库泄露；门户 server 默认 404 已覆盖其余路径 |
| 反向代理 | `proxy_pass http://127.0.0.1:8080`；`proxy_http_version 1.1`；透传 `Host/X-Real-IP/X-Forwarded-For/X-Forwarded-Proto/Upgrade/Connection` | WebSocket 握手必需；缺 `Upgrade`/`Connection` 会导致 WSS 失败 |
| 超时 | `proxy_read_timeout 3600s`、`proxy_send_timeout 3600s`、`proxy_connect_timeout 5s` | 读超时必须大于心跳周期（默认 25s），避免长局被断开 |
| 缓冲 | `proxy_buffering off` | 保证 WS/快照及时透传 |
| 日志 | `access_log /var/log/nginx/access.log`、`error_log /var/log/nginx/error.log warn` | 配合 logrotate；排查时先查 error.log |

> `dep/nginx.conf` 是完整主配置模板（含 `events`/`http`），由 root 初始化脚本生成到 `/etc/nginx/nginx.conf` 并备份原文件；若手工改放 `/etc/nginx/conf.d/`，需按 Nginx 规则调整结构，避免重复主配置块。

### 4.3 systemd 单元模板

```ini
# /etc/systemd/system/tractor-poker.service
[Unit]
Description=tractor-poker Node.js game server
After=network.target

[Service]
Type=simple
User=tractor
Group=tractor
WorkingDirectory=/opt/tractor-poker
ExecStart=/usr/bin/node server.js
Environment=NODE_ENV=production
Environment=PORT=8080
Environment=SS_DATA=/var/lib/tractor-poker/data
Environment=SS_BOT_DELAY_MS=420
Environment=SS_DECLARE_THINK_MS=15000
Environment=SS_PLAY_DELAY_MS=300
Environment=SS_TRICK_MS=2000
Environment=SS_ABSENT_GRACE_MS=8000
Environment=SS_HEARTBEAT_MS=25000
Restart=always
RestartSec=3
TimeoutStopSec=15
LimitNOFILE=8192
MemoryHigh=768M
MemoryMax=1024M
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
LockPersonality=true
ReadWritePaths=/var/lib/tractor-poker/data

[Install]
WantedBy=multi-user.target
```

- 若 `node` 不在 `/usr/bin/node`，用 `command -v node` 查到绝对路径后修改 `ExecStart`；`ecs-root-setup.sh` 会自动写入实际绝对路径。
- `MemoryHigh=768M`/`MemoryMax=1024M` 是 2 核 2GB ECS 的内存保护线；`ProtectSystem=strict` 下仅 `ReadWritePaths` 数据目录可写（日志走 stdout/journal）。
- `PrivateTmp=true` 仅影响服务临时目录，不影响 `/var/lib/tractor-poker/data`。
- 修改单元后必须 `systemctl daemon-reload`。
- 日志通过 `journalctl -u tractor-poker` 查看；Node 的 console 输出由 systemd 收集。

---

## 5. 首次部署步骤

> **推荐路径（Ubuntu 22.04 2 核 2GB）**：先由 root 运行 `dep/ecs-root-setup.sh` 完成系统/账号/swap/Node/systemd/Nginx 初始化，再由 `ecs-user` 运行 `dep/ecs-user-deploy.sh` 同步代码、备份、重启与探活；完整命令、权限模型与参数见第 14 章。以下 5.1–5.5 为手工部署/排障参考，若手工执行请保持 `/opt/tractor-poker` 属主为 `ecs-user:tractor`（或与脚本一致）。

### 5.1 部署前准备

1. 完成域名解析：门户 apex（`example.com`）、`www.example.com`、游戏子域名（`poker.example.com`）的 A/AAAA 记录指向服务器公网 IP，确认 ICP 备案状态符合要求。
2. 阿里云安全组/系统防火墙仅开放 80/443 与受限来源 SSH；**不要放行 8080**。
3. 准备覆盖门户 apex、www、游戏子域名的共享 TLS 证书（阿里云 Nginx 格式 SAN 证书，或 `example.com` + `*.example.com` DNS-01 通配符证书）；无正式证书时可先由 root 脚本生成 30 天自签占位证书用于联调。
4. 准备代码包（推荐 `git clone` 或 `rsync` 排除 `.git/`、`data/`、测试临时文件）；确认 `node -v` 为 20 LTS+，并包含 `css/health-notice.css`、`js/health-notice.js`、`dep/nginx.conf`/`dep/nginx.single.conf`。
5. 规划 `SS_DATA` 目录与备份策略；确认磁盘容量。
6. 替换 `dep/welcome.html` 页脚 ICP 备案号与公安备案号为真实值（如已取得）；核对品牌文案“主题 / topic / 中文寓意”、双升扑克 CTA 路径 `/play/poker`，以及上线前是否保留占位。

### 5.2 安装与启动 Node 服务

```bash
# 1) 创建用户与目录（若未创建；推荐直接用 ecs-root-setup.sh）
sudo groupadd --system tractor || true
sudo useradd --system --home-dir /opt/tractor-poker --no-create-home --shell /usr/sbin/nologin --gid tractor tractor || true
sudo useradd --create-home --shell /bin/bash ecs-user || true
sudo install -d -m 0755 -o ecs-user -g tractor /opt/tractor-poker
sudo install -d -m 0750 -o tractor -g tractor /var/lib/tractor-poker/data

# 2) 同步代码（示例：从当前目录 rsync，排除了版本库与本地数据；保持部署用户可写）
sudo rsync -a --delete --exclude='.git' --exclude='.gitnexus' --exclude='.claude' \
  --exclude='data' --exclude='test' --exclude='doc' ./ /opt/tractor-poker/
sudo chown -R ecs-user:tractor /opt/tractor-poker
sudo chmod -R u=rwX,go=rX /opt/tractor-poker
sudo chown -R tractor:tractor /var/lib/tractor-poker/data

# 3) 校验服务账号可读入口与可写数据目录
sudo -u tractor test -r /opt/tractor-poker/server.js && echo 'server.js readable'
sudo -u tractor test -w /var/lib/tractor-poker/data && echo 'data writable'
sudo -u tractor node --check /opt/tractor-poker/server.js

# 4) 安装 systemd 单元（先按 4.3 写入文件）
sudo systemctl daemon-reload
sudo systemctl enable --now tractor-poker
sudo systemctl status tractor-poker --no-pager

# 5) 本机探活
curl -i http://127.0.0.1:8080/api/rooms
curl -I http://127.0.0.1:8080/
```

期望：`systemctl status` 为 `active (running)`；`/api/rooms` 返回 `200` 与 `{\"rooms\":[...]}`；无权限错误。

### 5.3 安装与配置 Nginx

推荐直接执行 `dep/ecs-root-setup.sh`（双域名使用 `--portal-domain` + `--game-domain`；旧单域名使用 `--domain`），脚本会选模板、替换域名/证书/部署目录并生成完整 `/etc/nginx/nginx.conf`。手工部署参考：

```bash
# 1) 备份现有配置；双域名默认模板为完整主配置，也可按发行版拆出 map+server
sudo cp /etc/nginx/nginx.conf /etc/nginx/nginx.conf.bak.$(date +%Y%m%d%H%M%S)
sudo cp dep/nginx.conf /tmp/nginx.dual.conf
# 旧单域名兼容模板为 dep/nginx.single.conf

# 2) 替换占位：portal.example.com → 门户 apex；poker.example.com → 游戏子域名
#    证书目录随 portal.example.com 一并替换为 /etc/nginx/ssl/<门户 apex>/
#    完整脚本还会改写注释头、按版本调整 http2 指令并替换 Nginx 运行用户
sed -i \
  -e 's/portal\.example\.com/example.com/g' \
  -e 's/poker\.example\.com/poker.example.com/g' \
  /tmp/nginx.dual.conf
# 手工核对 server_name、ssl_certificate、alias、proxy_pass、user 与部署目录
sudo nano /tmp/nginx.dual.conf
sudo install -m 0644 /tmp/nginx.dual.conf /etc/nginx/nginx.conf

# 3) 配置检查与重载
sudo nginx -t
sudo systemctl reload nginx
```

> 模板中的占位域名为 `portal.example.com`（门户，`www.` 会自动归并到 apex）与 `poker.example.com`（游戏）；实际生成值以 `ecs-root-setup.sh` 的替换结果为准。不要把真实生产密码/私钥或内部地址写入模板与仓库。

### 5.4 TLS 证书

- **共享目录**：双域名使用 `/etc/nginx/ssl/<门户 apex>/fullchain.pem` 与 `privkey.pem`；若输入门户域名为 `www.example.com`，apex 自动取 `example.com`，目录即 `/etc/nginx/ssl/example.com/`。单域名模式目录为 `/etc/nginx/ssl/<domain>/`。
- **自签占位证书**：root 脚本在无证书时生成 30 天自签证书；SAN 覆盖门户 apex、`www.<apex>`、游戏子域名、`localhost`、`127.0.0.1`（单域名含域名/IP、localhost、127.0.0.1）。仅用于联调，浏览器需临时信任/忽略告警，正式环境必须替换。
- **阿里云正式证书**：申请/下载覆盖门户 apex、www、游戏子域名的 SAN 证书（Nginx 格式 `fullchain.pem` + `privkey.pem`）；子域名较多时优先申请 `example.com` + `*.example.com` 通配符证书，覆盖未来新增的游戏子域名。覆盖到共享目录后 `nginx -t && systemctl reload nginx`。
- **Let's Encrypt**：多主机名推荐 DNS-01 通配符证书并配置自动续期；HTTP-01 需保留 80 端口 `/.well-known/acme-challenge/`。`ecs-root-setup.sh` 不会覆盖已同时存在且非空的 `fullchain.pem`/`privkey.pem`；若仅存在其一或为空会中止，需先补齐或清理。
- 证书续期后重载：`sudo nginx -t && sudo systemctl reload nginx`；定期检查到期时间与 SAN（见第 13 节）。

### 5.5 欢迎页、门户与游戏子域名

- **双域名模式（默认）**：`https://<门户 apex>/`、`https://www.<门户 apex>/`、`/welcome.html`、`/welcome` 直接展示 `dep/welcome.html`；`/play/poker` 302 到 `https://<游戏子域名>/`；`/img/favicon.png` 返回站点图标；门户其他路径默认 404。
- **游戏子域名**：`https://<游戏子域名>/` 反向代理 Node 直接进入游戏；`/api/*`、`/api/stream` 正常代理；`/welcome.html`、`/welcome`、源码/数据/文档路径返回 404。
- **健康游戏忠告**：由游戏前端 `index.html` 首屏静态遮罩 + `js/health-notice.js` 实现；每次打开、刷新、BFCache 恢复先展示 2 秒（180ms 淡出）并拦截真实操作，不延迟游戏 `init()`，不依赖 Nginx/Lua 或持久化存储。
- **旧单域名模式**：`https://<域名或IP>/` 为游戏，`/welcome.html` 为欢迎页，`/play/poker` 302 到 `/`。
- 正式上线前替换页脚占位备案号，确认欢迎页 `.slide` 卡片、双升扑克入口和跳转目标正确。

---

## 6. 上线验证清单

首次部署/重大发布后逐项执行并记录结果：

- [ ] `systemctl status tractor-poker` active；`journalctl -u tractor-poker -n 50` 无错误。
- [ ] `curl -i http://127.0.0.1:8080/api/rooms` 200 JSON。
- [ ] `nginx -t` 通过，reload 成功；`curl -I http://<门户域名>/` 与 `http://<游戏子域名>/` 均 301 到 HTTPS。
- [ ] 双域名：`https://<门户 apex>/`、`https://www.<门户 apex>/` 显示欢迎页；`/welcome` 302；`/play/poker` 302 到 `https://<游戏子域名>/`；`/img/favicon.png` 200；页脚备案号已替换。
- [ ] 双域名：门户 `/server.js`、`/dep/welcome.html` 等非白名单路径 404；游戏 `https://<游戏子域名>/` 200、`/css/style.css`、`/js/engine.js`、`/js/health-notice.js`、`/css/health-notice.css` 200。
- [ ] 单域名兼容：`https://<域名>/` 为游戏、`https://<域名>/welcome.html` 为欢迎页、`/play/poker` 302 到 `/`。
- [ ] `curl -I https://<游戏子域名>/server.js`、`/README.md`、`/test/server.js`、`/.git/config`、`/data/`、`/dep/welcome.html`、`/welcome.html` 全部 404（门户敏感路径同样 404）。
- [ ] 游戏首屏打开、刷新、从 BFCache 返回均先显示全屏“健康游戏忠告”约 2 秒（随后 180ms 淡出）并阻止真实点击/键盘；程序化测试事件不被阻塞、游戏 `init()` 不延迟、清除所有浏览器存储后仍显示。
- [ ] 外网访问 `http://<公网IP>:8080/api/rooms` 超时/拒绝（8080 未暴露）。
- [ ] 浏览器打开 HTTPS 游戏页，顶栏“联网”开桌；DevTools → Network → WS `/api/stream?...` 为 `wss://` 且 101。
- [ ] 两名真人/机器人开局完成一局；`SS_DATA/<房间名>/round-001.json` 生成；`/api/records?code=...` 可读；`/api/record` 字段完整。
- [ ] 断网/刷新页面：缓存首屏、自动重连、断线宽限后接管、同名回来恢复；无控制台错误。
- [ ] `systemctl restart tractor-poker` 后历史记录仍可查询；活跃房间丢失符合预期并告知测试用户。
- [ ] 查看 Nginx access.log 确认不包含 `token=` 查询串。
- [ ] 执行备份脚本/命令，确认备份文件可列出且恢复演练可用；磁盘剩余空间充足。
- [ ] 若使用 ECS 脚本：`ecs-user-deploy.sh --check-public` 校验门户 apex/www 欢迎页、游戏 `/` 健康忠告标记、`/api/rooms` 与敏感路径 404（旧单域名校验 `/welcome.html` 200、`/server.js` 404）；`systemctl show tractor-poker -p MemoryHigh -p MemoryMax` 为 768M/1024M；`swapon --show` 可见约 2G swap。
- [ ] 运行测试套件（发布前环境）：无依赖测试与 `test/health-notice.js` 全部通过；`dom`/`online` 在具备 jsdom 的环境未 SKIP。

---

## 7. 日常运行与监控

### 7.1 常用运维命令

```bash
# 服务状态与日志
sudo systemctl status tractor-poker --no-pager
sudo journalctl -u tractor-poker -n 100 --no-pager
sudo journalctl -u tractor-poker -f

# 重启与重载
sudo systemctl restart tractor-poker
sudo systemctl reload nginx

# 端口与连接
ss -lntp | grep -E ':80|:443|:8080'
sudo ss -tnp | grep 8080 | wc -l

# 应用探活
curl -fsS http://127.0.0.1:8080/api/rooms | head -c 500; echo
curl -fsS https://<域名>/api/rooms | head -c 500; echo

# 磁盘与数据目录
sudo du -sh /var/lib/tractor-poker/data
sudo find /var/lib/tractor-poker/data -type f -name 'round-*.json' | wc -l
df -h /var/lib/tractor-poker/data

# Nginx 日志
sudo tail -n 100 /var/log/nginx/error.log
sudo tail -n 100 /var/log/nginx/access.log
```

### 7.2 监控指标与告警建议

| 层级 | 指标 | 采集/检查方式 | 建议告警阈值（按实际调整） |
| --- | --- | --- | --- |
| 可用性 | Node 服务存活、`/api/rooms` 200 | systemd + 外部 HTTP 探活（HTTPS） | 连续 2–3 次失败告警 |
| 主机 | CPU、内存、磁盘使用率、磁盘 inode、网络带宽 | 云监控/Node Exporter 等 | CPU >80% 持续、内存 >85%、磁盘 >80%/85% |
| 进程 | Node RSS、重启次数、文件描述符 | `systemctl show -p NRestarts`、`ps`/监控 | 重启次数增加、FD 接近上限 |
| 网络 | Nginx 连接数、499/5xx 比例、WebSocket 101 比例、带宽 | Nginx 日志/云监控 | 5xx 持续上升；101 异常下降；带宽接近上限 |
| 应用 | 房间数、在线人数、WS 连接数、日志错误关键字 | `/api/rooms` 定期抓取/日志统计 | 房间/连接骤降、错误日志突增 |
| 存储 | `SS_DATA` 目录大小、文件数、写失败日志 | `du`/`find`/日志 | 磁盘余量不足、出现“保存回顾失败” |
| 证书 | TLS 证书到期时间 | 云证书管理/脚本 | 到期前 30/14/7 天提醒 |
| 日志 | journald/Nginx 日志轮转 | logrotate/journald 配置 | 日志占满磁盘 |

补充说明：
- 应用层健康探针建议使用 `GET https://<域名>/api/rooms`（返回 JSON，无敏感数据；注意其会暴露活跃房间摘要，探针来源可限本机/内网）。
- 不要在监控日志或告警中打印完整 WS URL（含 token）。
- 关注 `journalctl` 中的 `[table] 保存回顾失败`、`[table] 驱动异常`、`[table] listener error`、启动端口占用等关键字。

### 7.3 日志管理

- **Node 日志**：输出到 stdout/stderr，由 systemd journal 保存。2C2G 上建议限制在约 200M（`ecs-root-setup.sh` 写入 `/etc/systemd/journald.conf.d/tractor-poker.conf`：`SystemMaxUse=200M`、`SystemKeepFree=1G`、`MaxRetentionSec=14day`），并定期检查 `journalctl --disk-usage`；若手工配置可参考 `SystemMaxUse=500M` 或更小。
- **Nginx 日志**：使用 `logrotate`（发行版默认通常已配置）按日/按大小轮转并压缩；确保访问日志格式不记录查询串。
- **敏感信息**：不要记录玩家令牌、证书私钥内容或完整请求查询串；不要将 `/api/record` 中的记录内容视为敏感个人信息使用（当前无账号体系，房间名即访问入口）。
- 排查问题需保留时间戳、房间名、操作概要与 Nginx 错误日志；不要公开分享含玩家昵称/记录的原始文件。

---

## 8. 备份与恢复

### 8.1 备份对象

| 对象 | 位置 | 是否必须 | 说明 |
| --- | --- | --- | --- |
| 单局记录 | `/var/lib/tractor-poker/data/` | **必须** | 每房间每局 JSON；失去即无法回看历史 |
| 代码与配置 | `/opt/tractor-poker/`、systemd 单元、Nginx 配置 | 建议 | 建议用 Git 版本管理 + 记录变更；Nginx/unit 可纳入配置管理 |
| TLS 证书/私钥 | `/etc/nginx/ssl/` | 建议（或可重新签发） | 私钥备份需加密、限制访问 |
| 欢迎页 | `/opt/tractor-poker/dep/welcome.html` | 随代码 | 备案号/品牌文案变更需版本化 |
| 活跃房间/令牌 | Node 内存 | **无法备份** | 重启即丢失，不属于持久数据 |

### 8.2 备份策略

- **频率**：每日至少一次全量备份 `SS_DATA`；每次发布/大规模变更前额外备份一次。
- **方式**：可用 `tar` + 压缩、`rsync` 到备份机，或上传阿里云 OSS；建议保留本地最近 7–14 份 + 异地/OSS 副本。
- **一致性**：当前单局写入是同步 `writeFileSync` 写入新文件（每局新文件名）；直接打包/rsync 目录通常足够。若对一致性要求更高，可在低峰执行或对目录做快照。
- **保留**：根据业务量设置保留周期（如 30 天），定期检查备份文件可解压且包含最新局。
- **权限**：备份目录/对象仅运维账号可读；避免放入 Web 根目录或公网可读对象存储桶。

示例（按实际路径修改）：

```bash
# 本地按日打包
BACKUP_DIR=/var/backups/tractor-poker
sudo mkdir -p \"$BACKUP_DIR\"
STAMP=$(date +%F-%H%M)
sudo tar -C /var/lib/tractor-poker -czf \"$BACKUP_DIR/data-$STAMP.tar.gz\" data

# 可选：上传 OSS（需安装/配置 ossutil，按实际 bucket 路径修改）
# ossutil cp \"$BACKUP_DIR/data-$STAMP.tar.gz\" oss://<bucket>/tractor-poker-backups/ --update

# 清理 30 天前本地备份
sudo find \"$BACKUP_DIR\" -name 'data-*.tar.gz' -mtime +30 -delete
```

可放入 cron/systemd timer 每日低峰执行，并加失败通知。

### 8.3 恢复步骤

1. 确认是否需要停止服务：恢复全部数据建议先 `sudo systemctl stop tractor-poker`（会丢失当前活跃房间，提前通知）。
2. 备份当前损坏目录（如有）：`sudo mv /var/lib/tractor-poker/data /var/lib/tractor-poker/data.corrupt-$(date +%s)`。
3. 解压备份到临时目录并核对文件数量/最新局号：

```bash
TMP=$(mktemp -d)
tar -xzf /var/backups/tractor-poker/data-<STAMP>.tar.gz -C \"$TMP\"
# 检查 $TMP/data 下是否有 <房间名>/round-NNN.json 且可解析
sudo mkdir -p /var/lib/tractor-poker
sudo cp -a \"$TMP/data\" /var/lib/tractor-poker/data
sudo chown -R tractor:tractor /var/lib/tractor-poker/data
rm -rf \"$TMP\"
```

4. 启动服务：`sudo systemctl start tractor-poker`。
5. 验证：`curl -fsS https://<域名>/api/records?code=<已有房间名>` 返回记录；用 `/api/record?code=&round=` 抽查字段完整；日志无写权限错误。
6. 如只需恢复单个房间：停止服务或低峰操作，将备份中对应 `<房间名>/` 目录复制回 `SS_DATA` 并修正权限，再启动/验证。

**RPO/RTO 提示**：RPO 取决于最近一次备份间隔（如每日备份约 24 小时）；RTO 取决于备份下载与解压恢复速度（通常分钟级）。若业务要求更高，可缩短备份间隔并异地存放。

---

## 9. 发布、重启与回滚

### 9.1 发布前检查

1. 在测试/预发环境执行 `node test/rules.js`、`smoke.js`、`auto.js`、`server.js`、`dom.js`、`online.js`，要求全部通过且 `dom/online` 未 SKIP（见 `TEST_PLAN.md` 基线）。
2. 对本次变更做代码审查：涉及 `engine.js` 需核对规则/测试；涉及 `table.js`/`server.js`/`net.js` 需核对协议、脱敏、重连；涉及前端需多视口人工检查；涉及 `welcome.html` 检查备案与多尺寸。
3. 备份 `SS_DATA`、Nginx 配置与 systemd 单元；记录当前代码版本（Git commit / 包版本）。
4. 检查磁盘余量、证书有效期、当前在线房间数；若可能，选择低峰并通知玩家“发布期间当前在线牌局会中断”。

### 9.2 发布步骤

**推荐（脚本化，普通用户 `ecs-user`）**：

```bash
# 在代码源目录（示例 ~/tractor-poker-src）更新到目标版本后：
cd ~/tractor-poker-src
git fetch --all && git checkout <tag/commit> && git pull --ff-only
# 自动备份 /opt/tractor-poker（保留 5 份）、rsync、语法检查、重启、本机探活
bash dep/ecs-user-deploy.sh --source ~/tractor-poker-src
# 验证公网入口（DNS/证书已就绪时可选）
bash dep/ecs-user-deploy.sh --source ~/tractor-poker-src --skip-restart --check-public
```

**手工步骤（应急/排障）**：

```bash
# 1) 备份（见 8.2）
# 2) 取得新代码：上传/解压发布包或 git pull 到部署目录
#    若 /opt/tractor-poker 为 git 工作区，需先保证属主为 ecs-user：
#    sudo -u ecs-user git -C /opt/tractor-poker pull --ff-only
cd /opt/tractor-poker

# 3) 语法与权限检查（保持 ecs-user:tractor，避免服务/Nginx 不可读）
node --check /opt/tractor-poker/server.js
sudo chown -R ecs-user:tractor /opt/tractor-poker
sudo chmod -R u=rwX,go=rX /opt/tractor-poker
sudo -u tractor test -r /opt/tractor-poker/server.js

# 4) 重启服务（会丢失当前内存房间；root 或受限 sudo）
sudo systemctl restart tractor-poker
sudo systemctl status tractor-poker --no-pager

# 5) 若改动涉及 Nginx/欢迎页且不经过部署脚本
sudo nginx -t && sudo systemctl reload nginx
```

> 仅修改 `dep/welcome.html` 或 Nginx 配置且未改 Node 代码时，通常只需 reload Nginx（但若 `welcome.html` 通过 alias 直接读取，刷新即可生效）。任何修改 `server.js`/`js/` 静态资源/共享模块的发布，都需要考虑客户端缓存（静态带 ETag no-cache；入口 no-store，刷新可拿到新版）与 Node 重启。

### 9.3 发布后验证与回滚

**发布后验证**：执行第 6 节关键项：服务状态、`/api/rooms`、HTTPS、WSS 101、开桌/开局/落盘/记录读取、欢迎页、敏感路径 404、日志无异常。

**回滚触发**：核心对局不可用、快照/安全异常、记录损坏、WSS 大面积失败、严重性能回退。

**推荐脚本回滚（普通用户）**：脚本每次部署前会把当前代码打包到 `~/tractor-poker-backups/code-<UTC时间戳>.tar.gz`（保留最近 5 份）。

```bash
# 查看可用备份（最新在前）
ls -1t ~/tractor-poker-backups/code-*.tar.gz | head -n 5
# 回滚代码并自动做语法检查、重启、本机探活（回滚前默认再备份当前代码）
bash ~/tractor-poker-src/dep/ecs-user-deploy.sh \
  --rollback ~/tractor-poker-backups/code-YYYYMMDDTHHMMSSZ.tar.gz
```

**手工回滚（应急）**：

```bash
# 1) 切回上一版本代码（以 git 为例；目录属主保持 ecs-user:tractor）
sudo -u ecs-user git -C /opt/tractor-poker checkout <上一版本 commit/tag>
sudo -u tractor node --check /opt/tractor-poker/server.js
sudo chown -R ecs-user:tractor /opt/tractor-poker

# 2) 重启并验证
sudo systemctl restart tractor-poker
curl -fsS http://127.0.0.1:8080/api/rooms >/dev/null && echo OK
```

- **记录兼容性**：当前记录 JSON 字段由 `Table._finishRound` 生成；若新版本更改字段，请确保旧版本读取不崩溃（`recordList` 会跳过坏 JSON；字段缺失可能影响展示）。回滚代码不会删除已写入的新格式记录，重要变更前先备份。
- **欢迎页/Nginx 回滚**：还原备份的 `/etc/nginx` 配置或 `welcome.html`，`nginx -t && systemctl reload nginx`。
- 回滚同样会导致活跃房间丢失；提前通知并结合低峰操作。

---

## 10. 安全运维

### 10.1 网络与访问控制

- 安全组与系统防火墙（firewalld/ufw）双重限制：公网仅 80/443 与必要 SSH（限制源 IP）；**禁止 8080 公网可达**。
- 定期审计安全组规则与监听端口：`ss -lntp` 确认仅 Nginx 对公网监听，Node 仅本机/内网可达（必要时通过 iptables/nftables 限制 8080 仅来自本机 Nginx）。
- 限制 SSH 登录方式（密钥优先、禁用密码或限制来源）；系统补丁及时更新。
- 中国大陆环境按监管要求完成 ICP 备案与公安备案，并在欢迎页展示真实备案号。

### 10.2 TLS 与证书

- 仅启用 TLS 1.2/1.3；私钥权限 600、目录 700；双域名确认共享证书 SAN 覆盖门户 apex、www 与游戏子域名（新增游戏子域名时同步更新 SAN 或使用 `example.com` + `*.example.com` 通配符）。
- 证书到期前续期并 reload；全站 HTTPS 稳定后再考虑启用 HSTS，启用前确认所有子域/链接均支持 HTTPS。
- 客户端 `net.js` 在 HTTPS 页面自动使用 `wss://`；不要向用户提供 HTTP 游戏入口（Nginx 301 跳转）。

### 10.3 应用层安全要点

| 风险 | 运维措施 | 代码/配置现状 |
| --- | --- | --- |
| 源码/数据/测试文件泄露 | 门户 Nginx 仅白名单返回欢迎页/图标并默认 404；游戏 Nginx 屏蔽 `/welcome.html`、`/welcome`、`server.js`、`data/dep/test/.git/.gitnexus/.claude` 与说明文档；部署目录不放证书/备份；`SS_DATA` 放 Web 根外 | 已提供双域名/单域名 Nginx 模板；Node 自身仅做根目录路径穿越防护，直连 Node 时仍可访问项目内文件，因此生产务必经 Nginx 并隐藏 8080 |
| 健康忠告被绕过或永久消失 | 不把健康忠告实现放到 Nginx/Lua 或可被用户清空的持久化存储；每次加载/刷新/BFCache 重放均由前端静态遮罩与 `health-notice.js` 重放；真实输入由 `ev.isTrusted` 拦截 | 已实现；运维验收按第 6 节检查打开、刷新、BFCache 返回、清 Storage 后仍显示约 2 秒 |
| 令牌入日志 | 使用模板 `main_no_query` 格式（不记 `$args`）；排查时不要复制完整 WS URL 到工单/聊天 | 已提供 |
| 无账号/记录弱访问控制 | 不在记录/昵称中存敏感信息；必要时在 Nginx 对 `/api/records`、`/api/record`、`/api/rooms` 加限流或访问限制；对外宣传注意房间名可被猜测 | 当前设计限制 |
| 请求体/WS 消息过大 | 保持 Nginx `client_max_body_size 128k`；Node 64KB/1MB 限制生效；监控异常流量 | 已实现 |
| 恶意刷 `/api/rooms` 或开房 | 可选在 Nginx/云 WAF 增加 `limit_req`、连接数限制；监控房间/连接数异常；定期清理无主房间（已有 30 分钟回收） | 当前无内置限流 |
| XSS | 前端动态文本使用转义；不要直接拼接未转义玩家输入；发布前检查 | 已有 `esc()` 等 |
| 依赖/系统漏洞 | 定期升级 Node.js、Nginx 与系统；本项目无 npm 运行时依赖，风险面较小但仍需系统补丁 | — |
| 敏感信息 | 不在 Git 提交证书私钥、真实备份或含玩家数据的记录文件 | `.gitignore` 应排除 data、证书等 |

### 10.4 账号与文件权限检查

```bash
# 确认 8080 未对公网暴露（示例：仅本机监听/防火墙阻断）
ss -lntp | grep -E ':80|:443|:8080'
# 检查数据目录权限（应为 tractor:tractor 0750）
namei -l /var/lib/tractor-poker/data
# 检查部署目录属主（应为 ecs-user:tractor，目录 755/文件 644）
stat -c '%U:%G %a %n' /opt/tractor-poker /opt/tractor-poker/server.js /opt/tractor-poker/dep/welcome.html
# 检查共享证书私钥权限（目录 700、私钥 600）与 SAN
sudo ls -ld /etc/nginx/ssl/<门户 apex>/ && sudo ls -l /etc/nginx/ssl/<门户 apex>/
sudo openssl x509 -in /etc/nginx/ssl/<门户 apex>/fullchain.pem -noout -subject -ext subjectAltName
# 检查受限 sudoers 与部署配置
sudo visudo -cf /etc/sudoers.d/tractor-poker-deploy
sudo cat /etc/tractor-poker/deploy.conf
# 检查部署目录中是否误放版本库/私钥/备份
sudo find /opt/tractor-poker -maxdepth 2 \( -name '.git' -o -name '*.key' -o -name '*.pem' -o -name '*.tar.gz' \) -print
```

---

## 11. 容量规划与性能

### 11.1 架构容量边界

- **单 Node 进程**：所有房间、连接、机器人定时器、状态广播与快照序列化共享一个事件循环；CPU 单核是扩展瓶颈。
- **不能直接多开进程**：房间状态与 WebSocket 连接仅在单进程内存；多进程/多实例不会共享房间。若需更高并发/高可用，需先改造为按房名分片 + 共享状态/广播，再配合负载均衡。
- **每连接快照独立序列化**：服务端按观看者裁剪；已通过同一同步段广播合并、`seq` 去重、1 秒快照缓存与 gzip 降低消耗。

### 11.2 参考数据（来自 `ARCHITECTURE.md` 8.7 历史压测）

| 场景 | 观察/估算 | 建议 |
| --- | --- | --- |
| gzip 开启 | 下行带宽约降为原来的 1/6 | 保持 Nginx gzip 开启并清空上游 `Accept-Encoding` 避免双重压缩 |
| 720 条长连接 | 单核事件循环约 30%，RSS 约 109MB | 小规模/试运行可用 2 vCPU / 4GB ECS 或轻量应用服务器 |
| 2 核 2GB（Ubuntu 22.04） | Node 单进程 + Nginx + 系统共享约 2GB 内存，建议 **约 200–400 条长连接** 作为保守起点并实测确认；超过 500–600 条应重点观察内存、Swap、事件循环延迟与 OOM | 启用 2G swap、`MemoryHigh=768M`/`MemoryMax=1024M`、关闭不必要服务、限制看客/房间规模；达到瓶颈后升级到 4 vCPU / 8GB |
| 约 2000 并发（外推） | 接近单核 80–90%，RSS 约 250–350MB | 建议 4 vCPU / 8GB、按流量计费、100GB 级 ESSD；上线前实测确认 |
| 更高并发/高可用 | 单进程内存房间限制 | 需架构改造分片/共享广播后再多实例 + SLB |

> 以上为历史参考（SSE 时代为主，WebSocket 改造后量级相同）；实际容量受牌局活跃度、看客数量、托管/机器人速度、快照大小与网络影响。

### 11.3 容量与成本控制措施

- 保持 gzip 与静态缓存/304；避免关闭 gzip 导致带宽成本上升。
- 关注大房间看客数量与托管满速场景；可通过产品/运维限制或压测评估。
- 监控 `SS_DATA` 增长：每局十余 KB 级，按日活跃局数估算磁盘与备份时间；定期归档旧记录/备份。
- 调整 `SS_TRICK_MS`/`SS_PLAY_DELAY_MS`/`SS_BOT_DELAY_MS` 会影响节奏与状态广播频率，变更需评估体验与 CPU。
- 云上成本主要为公网流量/带宽；按业务选择固定带宽或按流量计费，下单前核对官网实时价格。

---

## 12. 故障处理手册

> 通用步骤：先保留现场（`journalctl` 最近日志、Nginx error.log、`systemctl status`、端口/磁盘状态），再按症状定位。不要泄露含 token 的 URL 或玩家记录文件。

### 12.1 服务无法启动 / 启动后立即退出

**现象**：`systemctl status tractor-poker` 为 failed 或反复重启。

**排查**：

```bash
sudo systemctl status tractor-poker --no-pager
sudo journalctl -u tractor-poker -n 100 --no-pager
sudo -u tractor node --check /opt/tractor-poker/server.js
sudo -u tractor env PORT=8080 SS_DATA=/var/lib/tractor-poker/data node /opt/tractor-poker/server.js   # 临时前台诊断，Ctrl+C 结束
ss -lntp | grep 8080
```

**常见原因与处理**：

| 原因 | 日志/现象 | 处理 |
| --- | --- | --- |
| 端口被占用 | `EADDRINUSE` | 查明占用进程：`ss -lntp \| grep :8080`；停止重复实例或改 `PORT` 并同步 Nginx |
| `SS_DATA` 权限/不存在 | `EACCES`/`ENOENT` | 创建目录并 `chown -R tractor:tractor`；检查磁盘挂载 |
| `node` 路径错误 | systemd `status=203/EXEC` | 用 `command -v node` 更新 `ExecStart`，`daemon-reload` |
| 代码错误/缺文件 | 语法/模块错误 | `node --check`；核对发布包完整性与版本；必要时回滚 |
| 磁盘满 | 启动创建目录/写入失败、系统日志 | 清理磁盘空间（见 12.6） |
| 单元配置错误 | 启动参数/环境变量语法问题 | 检查 unit 文件，修改后 `systemctl daemon-reload` |

### 12.2 502 Bad Gateway / 页面无法访问

**排查**：

```bash
sudo systemctl status tractor-poker --no-pager
curl -i http://127.0.0.1:8080/api/rooms
sudo tail -n 100 /var/log/nginx/error.log
sudo nginx -t
ss -lntp | grep -E ':80|:443|:8080'
```

- Node 未运行/端口不一致：按 12.1 修复；确认 systemd `PORT` 与 Nginx `proxy_pass` 一致。
- Nginx 配置/语法错误：用 `nginx -t` 定位并回滚最近配置；reload 后验证。
- 防火墙/安全组：确认 80/443 放行，云防火墙/系统防火墙未拦截。
- 证书错误导致 HTTPS 无法建立：检查 `ssl_certificate` 路径与证书域名，`openssl s_client -connect <域名>:443 -servername <域名>` 验证。

### 12.3 WebSocket 连接失败或反复断开

**现象**：页面显示连接中断/自动重连、状态“自动重连失败，点击重连”；DevTools WS 非 101 或很快关闭；Nginx 499/400。

**排查**：

1. 浏览器 DevTools → Network → WS：确认 URL 为 `wss://<域名>/api/stream?code=...&token=...`，状态 101。
2. 检查 Nginx 配置：`proxy_http_version 1.1`、`Upgrade $http_upgrade`、`Connection $connection_upgrade`、`map` 是否存在；`proxy_read_timeout` 是否大于 `SS_HEARTBEAT_MS`。
3. 本机直连测试服务：`curl -i http://127.0.0.1:8080/api/stream?code=...&token=...` 应返回 426（说明路由/鉴权正常）；404 为房间不存在，401 为令牌无效。
4. `journalctl`/Nginx error.log 查看是否有 upgrade/超时/心跳关闭；Node 心跳每 25s 发协议 ping 与业务 ping，连续两轮无 pong 会关闭（4001）。
5. 若仅部分用户：可能是代理/CDN/公司网络不支持 WS 或超时过短；确认 TLS 终结层与超时；客户端支持自动重连与手动点击药丸重连。

**常见原因**：

| 原因 | 处理 |
| --- | --- |
| Nginx 缺 Upgrade/Connection 映射或 `proxy_http_version` 非 1.1 | 按模板修正并 reload |
| 中间代理读超时 < 心跳/空闲时间 | 增大超时或保证心跳周期小于代理超时 |
| 房间已闲置 30 分钟被回收 / 进程重启 | 令牌/房间失效：重新开桌/加入；历史记录仍在磁盘 |
| 令牌被同名回座替换/离开房间 | 使用最新令牌重新加入；刷新页面由 sessionStorage 恢复当前会话 |
| 客户端/代理网络抖动 | 自动重连最多 5 次（约 30s）；点击状态条“自动重连失败，点击重连”手动重连 |
| 时钟严重漂移/心跳参数被误设为过小 | 检查 NTP 与 `SS_HEARTBEAT_MS`（建议 25000） |

### 12.4 房间操作失败、提示“房间不存在”或状态不更新

- **房间不存在**：可能从未创建、拼写不一致，或房间已被回收（无人在线且闲置>30 分钟）/服务重启。可重新开桌；磁盘历史记录仍可通过 `/api/records?code=` 查询（若知道原房间名）。
- **动作被拒（HTTP 409）**：正常业务校验（非当前轮次/非房主/阶段不符/非法牌/过期 pending）。让用户按最新画面操作；若持续出现需收集动作类型、阶段与日志中 `[table]` 异常。
- **状态不更新**：先确认 WS 是否 101 且心跳正常；可调用 `GET /api/state?code=&token=` 验证主动拉取快照；刷新页面使用缓存并重连；若 `/api/state` 401 说明令牌失效（离开/被同名回座替换/房间回收），需重新加入。
- **上线后大厅/转桌异常**：检查浏览器控制台错误与 `journalctl` 中 listener/驱动异常；必要时回滚版本。

### 12.5 对局卡住 / 托管或机器人不动

1. 查看 `journalctl -u tractor-poker` 是否有 `[table] 驱动异常` 或未捕获异常。
2. 检查当前阶段：定主思考可能等待倒计时；真人 pending 需本人操作；断线后需等 `SS_ABSENT_GRACE_MS`（默认 8s）后机器人接管。
3. 检查 `SS_DECLARE_THINK_MS` 是否被设为很大值（房间设置上限 60s），以及是否处于等待定主决定；东家可设置 0 跳过或玩家提前完成本人定主。
4. 若服务进程卡死/事件循环阻塞：查看 CPU/内存；单进程被阻塞会影响所有房间。低峰重启恢复（当前牌局丢失），并保留日志排查原因。
5. 不要通过直接修改磁盘记录文件修复在线牌局；记录仅用于回顾。

### 12.6 磁盘空间不足 / 记录写入失败

**现象**：`journalctl` 出现 `[table] 保存回顾失败:`；`df -h` 使用率高；系统/服务写入异常。

**处理**：

1. 定位占用：`sudo du -sh /var/lib/tractor-poker/data /var/log /var/lib/systemd/journal 2>/dev/null`。
2. 清理可回收日志：`sudo journalctl --vacuum-size=200M`；确认 logrotate 正常。
3. 扩容云盘/文件系统，或把旧记录归档/迁移到备份存储后清理（先备份！）。
4. 检查是否被异常文件（如测试/调试遗留）占满；不要删除当前活跃需要的记录文件。
5. 恢复空间后验证新一局能写 `SS_DATA`，`/api/records` 可读。

### 12.7 高 CPU / 高内存 / 延迟增大

- 查看主机监控与 Node 进程 RSS/CPU；确认是否达到容量参考区间（第 11 节）。
- 排查是否有大量房间/看客/长连接、异常频繁动作或外部扫描 `/api/rooms`；结合 Nginx 日志（不含查询串）与房间数统计。
- 可在 Nginx/云层增加限流；低峰重启可清空闲置内存但会丢失活跃房间，重启前评估影响。
- 检查是否有 `SS_PLAY_DELAY_MS`/`SS_TRICK_MS` 被设为 0 且大量房间机器人/托管满速运行，导致广播频繁；调整环境变量或房间节奏。
- 若需要长期支持更高并发，按第 11 节进行架构改造/扩容，而非简单多开进程。

### 12.8 证书过期/续期与安全告警

- 检查：`echo | openssl s_client -servername <域名> -connect <域名>:443 2>/dev/null | openssl x509 -noout -dates -ext subjectAltName`；双域名需分别核对门户 apex、www 与游戏子域名 SAN 覆盖。
- 续期：阿里云证书重新下载替换共享目录 `/etc/nginx/ssl/<门户 apex>/` 并 reload；或 `certbot renew --dry-run` 验证后 `certbot renew`（多个游戏子域名推荐 DNS-01 通配符证书）。
- 更换后 `sudo nginx -t && sudo systemctl reload nginx` 并用浏览器验证证书链与 WSS。
- 若收到备案/安全告警：核对欢迎页页脚占位是否已替换、Nginx 是否屏蔽敏感路径、8080 是否暴露、日志是否含 token。

### 12.9 记录文件损坏或丢失

- `recordList` 会跳过坏 JSON；单文件坏掉会影响该局查询，不影响服务启动。
- 从备份恢复对应 `<房间名>/round-NNN.json`（步骤见 8.3）；先停止服务或低峰操作，恢复后修正权限并验证。
- 若最近写入失败导致缺局，检查磁盘/权限日志并确保后续恢复；在线牌局不必停机，但如需回看缺失局需结合备份。

### 12.10 回滚

当发布引入严重问题且短时间无法修复时，按 9.3 切回上一版本并重启；同时恢复 Nginx/欢迎页备份（如有变更）；发布后再次执行第 6 节验证。

---

## 13. 维护计划与上线检查表

### 13.1 例行维护计划

| 周期 | 任务 |
| --- | --- |
| 每日 | 查看服务状态/错误日志/磁盘余量；确认定时备份成功；抽查 `/api/rooms` 与 HTTPS；查看证书剩余天数（临近到期时） |
| 每周 | 检查 journal/Nginx 日志轮转与占用；抽查 `/api/records` 新记录可读；检查安全组/防火墙无非预期变更；本地备份可列出 |
| 每月 | 恢复演练（抽取备份到临时目录验证可读）；系统/Node/Nginx 安全更新评估；检查 `SS_DATA` 增长与归档；复核欢迎页备案号/链接/品牌文案、门户/游戏子域名与共享证书 SAN；抽查健康忠告 2 秒遮罩与 BFCache 重放；运行一次完整测试或预发回归 |
| 每季度 | 容量与性能评估（必要时压测）；证书/域名/备案信息复核；安全加固检查（8080 暴露、敏感路径、日志脱敏）；备份保留策略复核 |
| 每次发布 | 执行第 9 节发布前检查、测试套件、备份、发布后第 6 节验证；记录版本与变更 |
| 故障后 | 保留日志、复盘根因、补充监控/测试/运维手册；S1/S2 缺陷跟踪闭环 |

### 13.2 上线前最终检查表

- [ ] 门户 apex、www、游戏子域名解析与 ICP/公安备案信息已确认；`dep/welcome.html` 占位备案号已替换，品牌文案为“主题 / topic / 中文寓意”，双升扑克卡片指向 `/play/poker`。
- [ ] 安全组/系统防火墙仅放行 80/443 与受限 SSH；8080 公网不可达。
- [ ] `node -v` ≥ 20 LTS；`server.js` 零 npm 依赖可直接运行；`SS_DATA` 在 Web 根外且 `tractor` 用户可写。
- [ ] systemd 单元已配置环境变量并启用开机自启；`systemctl status` 正常。
- [ ] Nginx 双域名模板（或单域名兼容模板）已按模式生成，域名/共享证书/路径/用户已替换；`nginx -t` 通过；模板中的敏感路径屏蔽、日志去查询串、Upgrade 头、超时、gzip 均保留。
- [ ] 共享证书覆盖门户 apex、www 与游戏子域名；自动续期（如使用 Let's Encrypt）已配置/演练；HTTP 自动跳转 HTTPS。
- [ ] 双域名：门户 apex/www `/` 与 `/welcome.html` 展示欢迎页，`/play/poker` 302 到游戏子域名，其余路径默认 404；游戏子域名 `/` 直接进入游戏且 `/welcome.html` 404。
- [ ] 游戏首屏健康游戏忠告在打开、刷新、BFCache 恢复时均显示约 2 秒并阻止真实操作，清 Storage 后不失效；`health-notice.js`/`health-notice.css` 已随包部署。
- [ ] 7 套自动化测试在发布前全部通过：无额外依赖 5 套（`rules`/`smoke`/`auto`/`health-notice`/`server`）直接执行；具备 jsdom 的环境 `dom`/`online` 未 SKIP；基线无失败。
- [ ] 上线验证清单（第 6 节）逐项通过并留存记录。
- [ ] 备份任务已启用并可恢复；日志轮转与监控告警已配置。
- [ ] 若使用 ECS 脚本：root 初始化脚本已完成，`ecs-user` 部署脚本与 `--rollback` 均演练通过；`deploy.conf`、受限 sudoers、2G swap、journald 200M 上限、systemd 内存限额与目录属主核对无误。
- [ ] 回滚版本/备份可用；发布窗口与玩家通知已完成（若涉及重启）。
- [ ] 工作区/发布包不含证书私钥、真实玩家数据、临时测试文件；仓库许可与文档链接正确。

---

## 14. 阿里云 ECS（Ubuntu 22.04 64 位 2 核 2GB）部署优化与脚本

本章面向阿里云 ECS **Ubuntu 22.04 64 位、2 核 2GB** 的典型入门规格（含 40GB 左右 ESSD 系统盘、固定带宽/按流量计费），给出保守容量预期、三份脚本的权限分工、**操作机 → 生产机/测试机**按时序执行的上线步骤与常见失败处理。所有脚本与命令均以仓库 `dep/` 下的实际文件为准；文档中的 `<TEST_HOST>`、`<PROD_HOST>` 与 `203.0.113.10` 等均为占位或 RFC 5737 文档示例地址，**不得把真实内网 IP 写入仓库**。

### 14.1 2C2G 容量预期与优化原则

| 项目 | 2 核 2GB 上的建议/实测基线 | 说明 |
| --- | --- | --- |
| 进程模型 | **单 Node 进程**（`tractor-poker.service`）+ Nginx + 系统基础服务 | 房间状态只在 Node 内存，**禁止多开 Node 进程或 PM2 cluster**；多进程会导致房间分裂与广播丢失 |
| 在线长连接 | **保守建议约 200–400 条 WebSocket 长连接**，以 300 左右作为压测起点 | 历史参考：单核 720 条长连接约 30% 事件循环占用、RSS 约 109MB；2C2G 还要容纳 Nginx、系统、页缓存，且房间内机器人/托管/看客会放大 CPU 与快照序列化开销；上线前用真实牌局与看客比例实测 |
| 2000 并发目标 | 不在 2C2G 能力范围内 | 2000 并发外推需 4 vCPU / 8GB、100GB 级 ESSD；2C2G 达到瓶颈后升级规格，而不是在机器上跑构建/测试或额外代理 |
| 内存保护 | systemd `MemoryHigh=768M`、`MemoryMax=1024M`；系统保留其余约 1GB 给内核/Nginx/SSH/云监控 | Node 触达 `MemoryHigh` 被节流、触达 `MemoryMax` 可能被 OOM；`Restart=always` 会拉起，但活动房间会丢失。需监控 RSS 与 OOM 日志 |
| Swap | `/swapfile` **2G**，`vm.swappiness=10`、`vm.vfs_cache_pressure=50` | 仅作突发/空闲页换出兜底，不替代内存；若频繁使用 swap（`si/so` 持续增长）说明连接数或房间规模超限 |
| CPU | 2 vCPU 由 Node（单线程事件循环）、Nginx、系统共享 | Nginx `worker_processes auto`（2 worker）与 `worker_connections 4096` 足够；关注单核跑满导致所有房间延迟上升 |
| 磁盘 | 代码 + 日志 + 每局约十余 KB 记录；journald 上限约 200M | 日志与回放记录按日/按增长监控；`/var/lib/tractor-poker/data` 独立于 Web 根目录并纳入备份与 OSS 异地保存 |
| 生产环境洁癖 | **不在 ECS 上运行前端构建、npm install、测试套件（尤其 jsdom dom/online 测试）或开发工具** | 本项目无运行时 npm 依赖，只需 Node 二进制；测试在 CI/本地执行，避免 2GB 内存被测试进程挤爆 |
| 进程/系统最小化 | 仅保留 Nginx、Node、chrony、journald、云监控所需服务 | 关闭不必要的大内存服务；不安装数据库、Redis、Docker；脚本只装最小包 |

> 当出现以下任一情况时，应升级到 4 vCPU / 8GB 或先做架构改造：持续 CPU > 80%、可用内存 < 15%、swap 持续换入换出、Node 频繁重启/OOM、WS 延迟/掉线明显、单房间看客过多。升级规格后 Node 单进程上限仍在单核，需结合第 11 节压测决定是否分片/多实例。

### 14.2 脚本分工与权限模型

| 脚本 | 执行身份 | 权限级别 | 负责 | 禁止/边界 |
| --- | --- | --- | --- | --- |
| `dep/local-user-deploy.sh` | **操作机**普通终端；SSH 登录目标机 `ecs-user`（支持 `ssh -i <私钥>` 免 SSH 密码或密码），再 `su`（默认）或 `sudo` 提权 | 操作机侧编排脚本；不持有目标机 root 私钥，不要求开启 root SSH 直连 | 校验本地 6 个源码包与当前仓库 `dep/` 文件；支持双域名 `--portal-domain <门户域名> --game-domain <游戏域名>`（或同名环境变量 `PORTAL_DOMAIN`/`GAME_DOMAIN`）以及旧单域名 `--domain <域名或IP>`；校验门户/游戏域名合法且不能相同；支持 `--ssh-key <私钥路径>`（`-i`/环境变量 `SSH_KEY`）或交互提示输入 `aliyunecs.pem` 路径，使用 `ssh -i` 登录并免 SSH 密码（留空回退默认密钥/密码）；校验私钥存在、可读且权限不宽于 600；上传到目标机 `~/source/` 并校验 SHA-256；解压 `tractor-poker.tar.gz` 到 `~/tractor-poker-src` 并覆盖当前仓库 `dep/` 脚本/模板（含 `nginx.single.conf`）；后台启动 root 初始化并轮询日志（未显式指定 `--root-method` 且无 `REMOTE_ROOT_PASS` 时，检测到免密 sudo 会自动改用 `sudo`）；以 `ecs-user` 运行部署脚本；校验目标机 Nginx/Node 版本、服务 `active/enabled`、受限 sudo，并从操作机 curl 验收（双域名：apex/www `/` 欢迎页、`/welcome.html`、`/play/poker` 302、favicon、游戏 `/` 健康忠告标记、`/api/rooms`、敏感路径 404、HTTP/2；旧单域名：`/`、`/welcome.html`、`/play/poker` 302、`/api/rooms`、敏感路径 404、HTTP/2）；支持 `--dry-run`、`--root-method su|sudo`、`--force-nginx-build`、`--verify-tls`、`--skip-verify`；支持环境变量 `SSH_KEY`/`REMOTE_PASS`/`REMOTE_ROOT_PASS` 非交互或终端交互 | 不把真实内网 IP、密码或私钥写入脚本/仓库；默认不改 `sshd`、不开启 root SSH 密码直连；不修改业务代码；不自动签发证书；不替代安全组/备案/正式证书步骤；`--skip-verify` 仅用于排障 |
| `dep/ecs-root-setup.sh` | `root`（`sudo bash ...`） | 高权限；仅在首次装机或系统基线变更时执行，可幂等重跑 | 校验 Ubuntu 22.04 64 位与内存/架构；安装最小包（nginx/certbot/rsync/git/curl/gnupg/chrony/logrotate/openssl/sudo/xz-utils；源码编译时加 `build-essential`/`perl`）；Node 优先用 `--node-tarball` 安装 `v24.22.0` 到 `/usr/local/lib/nodejs/` 并链接 `/usr/local/bin/node`；未传 tar 时已有 ≥20 跳过，否则回退 NodeSource `node_24.x`；创建/确认 `tractor` 系统用户与 `ecs-user`；配置目录属主与权限；创建 2G swap 并写 fstab/sysctl；写 systemd 单元（含内存限额/沙箱）；传 `--source-dir` 时源码编译 Nginx `1.31.11`（静态 OpenSSL `4.1.1` + PCRE2 `10.50` JIT + zlib `1.4`）安装到 `/usr/sbin/nginx`（原发行版二进制备份为 `/usr/sbin/nginx.upstream-backup`）；未传时保留 apt nginx 回退；支持双域名 `--portal-domain`/`--game-domain`（`PORTAL_DOMAIN` 为 `www.*` 时自动剥离得到 `PORTAL_APEX`）与旧单域名 `--domain`；按模式选择 `dep/nginx.conf` 或 `dep/nginx.single.conf` 生成 `/etc/nginx/nginx.conf` 并备份；源码版自动将 `listen 443 ssl http2;` 改写为 `listen 443 ssl;` + `http2 on;`；在 `/etc/nginx/ssl/<门户 apex>/` 生成共享自签占位证书（SAN 覆盖 apex、www、游戏、localhost、127.0.0.1；单域名覆盖域名/IP、localhost、127.0.0.1），不覆盖已有证书；journald 上限 200M；受限 sudoers；写 `/etc/tractor-poker/deploy.conf`（含 `SITE_MODE`/`PORTAL_DOMAIN`/`PORTAL_APEX`/`GAME_DOMAIN`/`PORTAL_URL`/`GAME_URL` 并兼容旧字段） | 不同步/发布业务代码；不自动签发 Let's Encrypt 证书；**不启用 ufw**（避免误断 SSH）；不开放 8080；不写敏感密钥到 `deploy.conf` |
| `dep/ecs-user-deploy.sh` | 普通用户 `ecs-user`（禁止 root） | 普通用户；仅通过受限 sudoers 启停/查看 `tractor-poker` 服务 | 校验源目录关键文件（含健康忠告 CSS/JS）、Node ≥20（源码部署基线 `v24.22.0`）、目标目录可写、`tractor` 用户与数据目录存在；读取 `deploy.conf` 并兼容未提供 `SITE_MODE` 的旧配置（默认单域名）；部署前备份到 `~/tractor-poker-backups/code-<UTC>.tar.gz`（保留最近 5 份）；`rsync -a --delete` 同步并排除 `.git/`、`.gitnexus/`、`.claude/`、`data/`、`test/`、`doc/`；`chmod -R u=rwX,go=rX`；`node --check server.js`；通过 `sudo -n` 或交互 `sudo` 调用 `systemctl start/restart tractor-poker`；轮询 `/api/rooms` 与 `/`；失败输出 `journalctl -u tractor-poker -n 80 --no-pager` 与返回码；`--check-public` 双域名校验门户 apex/www `/` 欢迎页标记、游戏 `/` 健康忠告标记、`/api/rooms` 与敏感路径 404，单域名校验 `/welcome.html` 200 与 `/server.js` 404；支持 `--skip-restart`、`--no-backup`、`--rollback <archive>`、`--check-public` | 不能写系统配置、不能改 Nginx、不能访问数据目录写权限；`restart/start` 会丢失活跃房间，需低峰执行并提前通知；不能绕过 `node --check` |

**关键路径与权限**：

| 路径 | 属主/权限 | 说明 |
| --- | --- | --- |
| `/opt/tractor-poker/` | `ecs-user:tractor`，目录 755 / 文件 644 | `ecs-user` 可写并同步；`tractor` 与 Nginx `www-data` 只读；**不要** `chown -R tractor:tractor` |
| `/var/lib/tractor-poker/data/` | `tractor:tractor`，750 | 仅服务用户可写；`ecs-user` 不可写，防止误改记录；位于 Web 根外 |
| `/etc/tractor-poker/deploy.conf` | `root:root`，644 | 双域名写入 `SITE_MODE/PORTAL_DOMAIN/PORTAL_APEX/GAME_DOMAIN/PORTAL_URL/GAME_URL` 及旧兼容字段 `DOMAIN/DEPLOY_USER/APP_DIR/DATA_DIR/SERVICE_NAME/BACKUP_DIR/PUBLIC_URL`；单域名写入 `SITE_MODE='single'` 与传统字段（无密钥） |
| `/etc/sudoers.d/tractor-poker-deploy` | `root:root`，440 | 仅允许 `ecs-user` 对 `tractor-poker` 执行 `systemctl start/restart/stop/status/is-active`；改后必须 `visudo -c` |
| `/home/ecs-user/tractor-poker-backups/` | `ecs-user:ecs-user`，750 | 普通用户可读写的代码备份；不存放数据目录全量备份/证书私钥 |
| `/etc/systemd/system/tractor-poker.service` | `root:root`，644 | 由 root 脚本生成；`ProtectSystem=strict`，仅 `ReadWritePaths=/var/lib/tractor-poker/data` 可写 |
| `/etc/nginx/nginx.conf` | `root:root`，644 | 内容变化时 root 脚本先备份为 `/etc/nginx/nginx.conf.bak.<时间戳>` 再覆盖；模板中 `user nginx;` 自动改为 `user www-data;`；源码版自动将 HTTP/2 指令升级为 `http2 on;`（旧包回退时保持兼容写法） |
| `/usr/sbin/nginx` | `root:root`，755 | 传 `--source-dir` 时由源码编译安装；原 apt 版备份为 `/usr/sbin/nginx.upstream-backup`；`nginx -V` 应包含 `nginx/1.31.11` 与 `built with OpenSSL 4.1.1` |
| `/usr/local/lib/nodejs/node-v24.22.0-linux-x64` | `root:root`，755 | 由 `--node-tarball` 解压安装；`/usr/local/bin/node` 等链接指向该目录，systemd 使用 `/usr/local/bin/node` |
| `/home/ecs-user/source/`、`/home/ecs-user/tractor-poker-src/`、`/home/ecs-user/.local-user-deploy/` | `ecs-user:ecs-user`，750/755 | 操作机上传的源码包、解压后的代码源、root 作业日志（root 写日志，`ecs-user` 可读）；不在 Web 根内 |
| `/etc/nginx/ssl/<门户 apex>/`（单域名 `<domain>/`） | 目录 700；`fullchain.pem` 644、`privkey.pem` 600 | 双域名共享；缺失时脚本生成 30 天自签占位（SAN 含门户 apex、www、游戏、localhost、127.0.0.1；单域名含域名/IP、localhost、127.0.0.1）；已有任一证书文件不完整时脚本中止，不覆盖已有证书 |

### 14.3 源码版本基线与操作机/目标机时序上线流程

#### 14.3.1 源码包版本基线（操作机 `../source/`）

仓库位于 `tractor-poker/` 时，默认源码包目录为其上一级 `source/`（脚本默认解析为仓库 `../source`，也可用 `--source-dir` 指定）。上线使用的 6 个包必须齐全：

| 源码包 | 版本 | 目标机用途 | 验收要点 |
| --- | --- | --- | --- |
| `nginx-1.31.11.tar.gz` | Nginx `1.31.11` | 源码编译 Nginx，安装到 `/usr/sbin/nginx` | `nginx -V` 首行含 `nginx/1.31.11`；不使用 apt 旧版 Nginx 作为最终二进制 |
| `openssl-4.1.1.tar.gz` | OpenSSL `4.1.1` | 静态编入 Nginx，不额外依赖系统 libssl | `nginx -V` 含 `built with OpenSSL 4.1.1`；`ldd /usr/sbin/nginx` 不应出现 `libssl`/`libcrypto` |
| `pcre2-10.50.tar.gz` | PCRE2 `10.50` | Nginx 正则编译，启用 `--with-pcre-jit` | `nginx -V` 的 configure arguments 含 `pcre2-10.50` 与 `--with-pcre-jit` |
| `zlib-1.4.tar.gz` | zlib `1.4` | Nginx gzip 静态模块依赖 | `nginx -V` 的 configure arguments 含 `zlib-1.4`；`gzip_static` 可用 |
| `node-v24.22.0-linux-x64.tar.xz` | Node `v24.22.0` | 解压到 `/usr/local/lib/nodejs/node-v24.22.0-linux-x64` 并链接 `/usr/local/bin/node` | `node -v` 输出 `v24.22.0`；`tractor-poker.service` 使用绝对路径 |
| `tractor-poker.tar.gz` | 当前业务发布包（含 `server.js`、`index.html`、前端静态文件（含 `health-notice.css/js`）与 `dep/`） | 作为代码源解压到 `~/tractor-poker-src`，再由 `ecs-user-deploy.sh` 同步到 `/opt/tractor-poker` | 包内根目录为 `tractor-poker/`；**注意**：若发布包内 `dep/` 脚本较旧，`local-user-deploy.sh` 会用当前仓库 `dep/` 覆盖；若业务包过旧会缺少健康忠告公共组件，必须重建或同步当前代码后再部署 |

> 版本基线以本次实际测试使用的源码为准：Nginx `1.31.11` + OpenSSL `4.1.1` + PCRE2 `10.50` + zlib `1.4`、Node `v24.22.0`。以后升级源码包时，需同步修改 `dep/ecs-root-setup.sh` 默认版本常量、`dep/local-user-deploy.sh` 包名清单与本文档。

#### 14.3.2 角色与前置条件

| 角色 | 职责 | 前置条件 |
| --- | --- | --- |
| **操作机**（运维人员本地终端/跳板机） | 保存仓库与 `../source/` 六个源码包；校验源码包、上传、发起目标机 root 初始化与普通用户部署、执行外部验收 | 可 SSH 登录目标机 `ecs-user`：推荐准备 `aliyunecs.pem` 等私钥（权限 `600`/`400`），交互执行时按提示输入私钥路径，或非交互通过 `--ssh-key <路径>`/`SSH_KEY` 指定，等价 `ssh -i aliyunecs.pem ecs-user@<目标机>`；无密钥时可回退默认 SSH 密钥/密码；有 `ssh/scp/tar/curl`；若使用 `REMOTE_ROOT_PASS` 非交互提权，还需本地 `python3` + `pexpect`（交互终端直接输入密码则不需要）；脚本不依赖本地 Python 业务包 |
| **生产机/测试机**（ECS Ubuntu 22.04 64 位 2C2G） | 接收源码与脚本；`root` 执行系统初装/源码编译；`ecs-user` 执行普通用户部署并运行服务 | 安全组入方向仅放行 TCP 80、443 与受限 SSH，**禁止放行 8080**；`ecs-user` 可 SSH 登录且能通过 `su`/`sudo` 提权；root SSH 密码直连认证不可用也不影响流程；磁盘至少预留约 1–2GB 给源码包解压与编译；双域名需规划门户 apex、www 与游戏子域名解析（测试机可用 `--resolve` 或占位域名 + 自签证书），生产机需完成 A 记录与 ICP 备案 |

> **IP 脱敏与地址变化**：文档与脚本不得写入真实内网地址；命令统一用 `<TEST_HOST>`、`<PROD_HOST>` 或 RFC 5737 示例 `203.0.113.10`。ECS 重置/DHCP 续租后地址可能变化，先确认当前可达地址，再通过 `--host` 传入；如用 NetworkManager 持久化固定地址，需同步检查 DNS、安全组和本机路由（示例：`nmcli` 配置 `<STATIC_IP>/24` 与 `<GATEWAY>`，不要写进仓库脚本）。

#### 14.3.3 按时序的上线步骤（操作机 ↔ 生产/测试机）

| 时序 | 操作机侧操作 | 目标机（生产/测试机）侧操作 | 产物/验收 |
| --- | --- | --- | --- |
| 0. 前置检查 | 在仓库根目录确认 `../source/` 六个包存在；执行双域名 `bash dep/local-user-deploy.sh --host <TEST_HOST> --portal-domain example.com --game-domain poker.example.com --dry-run`（或旧单域名 `--domain <TEST_HOST>`）检查脚本/参数；确认能 `ssh ecs-user@<TEST_HOST>` 或 `ssh -i aliyunecs.pem ecs-user@<TEST_HOST>` 登录 | 确认目标机为 Ubuntu 22.04 64 位、地址可达；生产机检查门户 apex/www/游戏子域名 DNS 与安全组；确认系统盘空间与内存（2 核 2GB 起步） | dry-run 无缺失源码包报错；SSH 可登录；生产域名解析与安全组就绪 |
| 1. 上传与解压 | 执行一键脚本（自动上传）或手工 `scp` 六个源码包到目标机 `~/source/`；脚本逐个比对 SHA-256 | `ecs-user` 接收 `~/source/` 下六个包；`local-user-deploy.sh` 自动创建 `~/source`、`~/tractor-poker-src`，解压 `tractor-poker.tar.gz`（`--strip-components=1`）并把当前仓库 `dep/` 覆盖到 `~/tractor-poker-src/dep/` | 目标机源码包校验和一致；`~/tractor-poker-src/server.js`、`index.html`、`js/health-notice.js`、`css/health-notice.css`、`dep/ecs-root-setup.sh`、`dep/ecs-user-deploy.sh`、`dep/nginx.conf`、`dep/nginx.single.conf` 存在且为最新版本 |
| 2. Root 初装与源码编译 | 脚本通过 `ecs-user` SSH 登录后用 `su`（默认）或 `--root-method sudo` 后台启动 root 作业，并轮询 `~/.local-user-deploy/root-setup.done` 与日志；若未显式指定 `--root-method`、未提供 `REMOTE_ROOT_PASS` 且检测到 `ecs-user` 可免密 `sudo -n true`，会自动改用 `sudo`，密钥登录时可全程无需输入 root 密码 | 目标机 `root` 执行 `ecs-root-setup.sh --portal-domain <门户域名> --game-domain <游戏子域名> --source-dir ~/source --node-tarball ~/source/node-v24.22.0-linux-x64.tar.xz ...`（旧单域名用 `--domain`）：安装 apt 基础包与编译依赖，优先安装本地 Node tar，创建/启用 2G swap，创建 `tractor`/`ecs-user`、目录、systemd；选择双/单域名模板生成 `/etc/nginx/nginx.conf`（源码版自动升级 `http2 on;`）；在 `/etc/nginx/ssl/<门户 apex>/` 生成共享自签占位证书（SAN 覆盖 apex/www/游戏/localhost/127.0.0.1）；源码编译 Nginx `1.31.11`（OpenSSL `4.1.1`、PCRE2 `10.50` JIT、zlib `1.4`）并替换 `/usr/sbin/nginx`；启动/重启 Nginx；写 `journald`、受限 `sudoers`、`deploy.conf`（含 `SITE_MODE`/`PORTAL_DOMAIN`/`PORTAL_APEX`/`GAME_DOMAIN`/`PORTAL_URL`/`GAME_URL`） | root 作业 rc=0；日志 `/home/ecs-user/.local-user-deploy/root-setup.log` 可见；`nginx -V` 显示源码版本；`node -v` 为 `v24.22.0`；`swapon --show` 有 2G；`/usr/sbin/nginx.upstream-backup` 保留 apt 原二进制；`nginx -t` 通过且无 HTTP/2 弃用告警；`openssl x509 ... -ext subjectAltName` 含门户 apex/www/游戏 |
| 3. ecs-user 部署服务 | 脚本继续在已登录 SSH 会话中以 `ecs-user` 调用 `ecs-user-deploy.sh`（无需 root） | 目标机 `ecs-user` 执行 `bash ~/tractor-poker-src/dep/ecs-user-deploy.sh --source ~/tractor-poker-src`：部署前备份当前代码（首次无旧代码则跳过；之后保留最近 5 份到 `~/tractor-poker-backups/`），`rsync` 同步到 `/opt/tractor-poker`（含健康忠告公共资产），修正只读权限，`node --check server.js`，通过 `sudo -n /usr/bin/systemctl start/restart tractor-poker` 启动/重启，轮询本机 `/api/rooms` 与 `/` | `tractor-poker.service` active (running) 且 enabled；运行用户 `tractor:tractor`；`/api/rooms` 本机探活通过；若为再次部署，`~/tractor-poker-backups/code-<UTC>.tar.gz` 新增备份 |
| 4. 目标机自检与操作机验收 | 脚本读取目标机 `/usr/sbin/nginx -V`、`node -v`、服务 active/enabled 与受限 sudo 状态；操作机执行 `curl` 验收（测试机自签证书默认 `-k`，并用 `--resolve` 将门户 apex/www/游戏域名解析到目标机；生产正式证书用 `--verify-tls`） | 目标机可手工复核：`systemctl status nginx tractor-poker --no-pager`、`ldd /usr/sbin/nginx`、`stat -c '%U:%G %a %n' /opt/tractor-poker /var/lib/tractor-poker/data`、`cat /etc/tractor-poker/deploy.conf` | 操作机验收：HTTP 80 对三个主机名均返回 301/302/307/308 跳转 HTTPS；门户 apex 与 www 的 `/`、`/welcome.html` 200 且中文欢迎页标记存在；`/play/poker` 302 到 `https://<游戏子域名>/`；`/img/favicon.png` 200；游戏 `/` 200 且包含 `id="healthGameNotice"` 与“健康游戏忠告”标记；`/api/rooms` JSON 含 `rooms`；门户与游戏的 `/server.js`、`/dep/welcome.html`、`/README.md`、`/test/server.js`、`/.git/config`、`/data/` 等敏感路径均 404；支持 HTTP/2；浏览器 DevTools 检查 `wss://` 101 与健康遮罩 2 秒行为；测试房间清理（重启服务即可清空内存房间） |
| 5. 正式证书与安全收尾（生产机） | 操作机从阿里云证书服务下载覆盖门户 apex/www/游戏子域名的 SAN 或通配符证书；替换完成后用 `--verify-tls` 或 `ecs-user-deploy.sh --check-public` 复验公网入口 | 目标机 `root` 替换 `/etc/nginx/ssl/<门户 apex>/fullchain.pem`（644）与 `privkey.pem`（600），属主 `root:root`，执行 `nginx -t && systemctl reload nginx`；或使用 `certbot` DNS-01 通配符证书并 `certbot renew --dry-run`（HTTP-01 需保留 `.well-known`）；云安全组仅保留 80/443 与受限 SSH | 浏览器/外部 `curl` 无证书告警且证书 SAN 覆盖门户 apex、www、游戏；门户 `/` 欢迎页、游戏 `/` 健康忠告标记、`/api/rooms` 正常、敏感路径 404；`:8080` 从公网不可达；上线检查表（13.2 与 14.6）勾选完成 |
| 6. 后续日常发布 | 操作机只更新代码包或源码目录后通知/触发发布；不重复执行 root 初始化 | 目标机 `ecs-user` 在低峰执行 `bash ~/tractor-poker-src/dep/ecs-user-deploy.sh --source ~/tractor-poker-src`；若涉及 Nginx 模板/证书变更再由 root 执行 `nginx -t && systemctl reload nginx` | 自动生成新代码备份；`node --check`/探活通过；在线房间已提前通知会短暂清空 |

#### 14.3.4 手工等价命令（与一键脚本对应，按两台机器分开）

```bash
# ===== 操作机：前置检查（仓库根目录） =====
cd <仓库目录>/tractor-poker
ls -lh ../source
# 双域名（推荐）：门户 example.com 同时覆盖 apex 与 www，游戏 poker.example.com
bash dep/local-user-deploy.sh --host <TEST_HOST> \
  --portal-domain example.com --game-domain poker.example.com --dry-run
# 旧单域名兼容模式：
# bash dep/local-user-deploy.sh --host <TEST_HOST> --domain <TEST_HOST> --dry-run

# ===== 操作机：一键部署（交互；主机地址使用占位） =====
# 未设置 REMOTE_PASS/--ssh-key 时，脚本会提示输入私钥路径：
#   输入 aliyunecs.pem 路径（支持 ~/aliyunecs.pem 或相对/绝对路径）即等价
#   ssh -i aliyunecs.pem ecs-user@<TEST_HOST>，免 SSH 密码；
#   直接回车则回退默认 SSH 密钥/密码登录。
bash dep/local-user-deploy.sh --host <TEST_HOST> \
  --portal-domain example.com --game-domain poker.example.com

# ===== 操作机：非交互指定私钥（无需 REMOTE_PASS） =====
# 私钥权限需 600/400；若 ecs-user 支持免密 sudo，root 初始化会自动改用 sudo；
# 否则 su/sudo 仍需交互输入密码，或通过 REMOTE_ROOT_PASS 临时提供（执行后 unset）。
bash dep/local-user-deploy.sh --host <TEST_HOST> \
  --portal-domain example.com --game-domain poker.example.com \
  --ssh-key /path/to/aliyunecs.pem
# 也可用 -i /path/to/aliyunecs.pem 或 export SSH_KEY=/path/to/aliyunecs.pem

# 生产机（先交互输入私钥路径）：正式证书替换前为自签占位证书，先不加 --verify-tls；替换证书后再加
bash dep/local-user-deploy.sh --host <PROD_HOST> \
  --portal-domain example.com --game-domain poker.example.com
bash dep/local-user-deploy.sh --host <PROD_HOST> \
  --portal-domain example.com --game-domain poker.example.com \
  --ssh-key /path/to/aliyunecs.pem --verify-tls

# 旧单域名兼容部署：
# bash dep/local-user-deploy.sh --host <PROD_HOST> --domain poker.example.com

# 自动化/非交互（密码只放环境变量，禁止写入脚本/文档/命令历史；执行后立即 unset）
# export REMOTE_PASS='<目标机 SSH 密码>' REMOTE_ROOT_PASS='<root 密码>'
# bash dep/local-user-deploy.sh --host 203.0.113.10 \
#   --portal-domain example.com --game-domain poker.example.com
# unset REMOTE_PASS REMOTE_ROOT_PASS
# 仅用私钥且需自动应答 root 密码时：
# export REMOTE_ROOT_PASS='<root 密码>'
# bash dep/local-user-deploy.sh --host 203.0.113.10 \
#   --portal-domain example.com --game-domain poker.example.com \
#   --ssh-key /path/to/aliyunecs.pem
# unset REMOTE_ROOT_PASS
```

不使用一键脚本时，手工上传步骤（操作机执行，六个包显式列出）：

```bash
# ===== 操作机：手工上传六个源码包到目标机 ~/source/ =====
ssh ecs-user@<TEST_HOST> 'mkdir -p ~/source ~/tractor-poker-src'
scp ../source/nginx-1.31.11.tar.gz ../source/openssl-4.1.1.tar.gz \
    ../source/pcre2-10.50.tar.gz ../source/zlib-1.4.tar.gz \
    ecs-user@<TEST_HOST>:~/source/
scp ../source/node-v24.22.0-linux-x64.tar.xz ../source/tractor-poker.tar.gz \
    ecs-user@<TEST_HOST>:~/source/
```

目标机与操作机按时间顺序交替执行（目标机 `ecs-user` 解压 → 操作机覆盖 `dep/` → 目标机 `root` 初装 → 目标机 `ecs-user` 部署；测试机同样传入门户/游戏占位域名，验收时用 `--resolve` 将三个主机名解析到测试地址，生产机使用已解析域名）：

```bash
# ===== 目标机（ecs-user）：解压业务包 =====
rm -rf ~/tractor-poker-src && mkdir -p ~/tractor-poker-src
tar -xzf ~/source/tractor-poker.tar.gz --strip-components=1 -C ~/tractor-poker-src
```

```bash
# ===== 操作机：手工覆盖当前仓库 dep/（local-user-deploy.sh 会自动完成） =====
# 确保 ecs-root-setup.sh、ecs-user-deploy.sh、nginx.conf、nginx.single.conf、welcome.html 为最新版本
scp -r dep ecs-user@<TEST_HOST>:~/tractor-poker-src/
```

```bash
# ===== 目标机（root，经 ecs-user 登录后 su；也可 sudo bash） =====
su -
# 双域名（推荐）：门户 example.com 含 apex/www，游戏 poker.example.com
bash /home/ecs-user/tractor-poker-src/dep/ecs-root-setup.sh \
  --portal-domain example.com \
  --game-domain poker.example.com \
  --source-dir /home/ecs-user/source \
  --node-tarball /home/ecs-user/source/node-v24.22.0-linux-x64.tar.xz \
  --deploy-user ecs-user \
  --repo-dir /opt/tractor-poker \
  --swap-size 2G
# 旧单域名兼容：把上面两行替换为 --domain <域名或IP>
# 如需同版本强制重编译：追加 --force-nginx-build
exit

# ===== 目标机（ecs-user）：普通用户部署、备份、重启、本机探活 =====
bash ~/tractor-poker-src/dep/ecs-user-deploy.sh --source ~/tractor-poker-src

# ===== 目标机自检（src/root 均可按权限执行） =====
/usr/sbin/nginx -V 2>&1 | head -n 4
ldd /usr/sbin/nginx
node -v
systemctl is-active nginx tractor-poker
systemctl is-enabled nginx tractor-poker
# 共享自签证书 SAN 应包含 example.com、www.example.com、poker.example.com 等
sudo openssl x509 -in /etc/nginx/ssl/example.com/fullchain.pem -noout -ext subjectAltName
```

```bash
# ===== 操作机：外部验收（测试机自签证书加 -k；生产正式证书去掉 -k） =====
# 测试机用 --resolve 将门户 apex/www/游戏子域名指向 <TEST_HOST>（未写端口即 443）
R_TEST="--resolve example.com:443:<TEST_HOST> --resolve www.example.com:443:<TEST_HOST> --resolve poker.example.com:443:<TEST_HOST>"
curl -kI $R_TEST https://example.com/
curl -k  $R_TEST https://example.com/ | grep -F '主题 · topic'
curl -kI $R_TEST https://example.com/play/poker          # 期望 302 → https://poker.example.com/
curl -kI $R_TEST https://www.example.com/
curl -kI $R_TEST https://example.com/img/favicon.png
curl -k  $R_TEST https://poker.example.com/ | grep -F 'healthGameNotice'
curl -k  $R_TEST https://poker.example.com/api/rooms
for host in example.com www.example.com poker.example.com; do
  for p in /server.js /dep/welcome.html /README.md /test/server.js /.git/config /data/; do
    curl -k $R_TEST -s -o /dev/null -w "$host$p %{http_code}\n" "https://$host$p"
  done
done
# HTTP/2 验收（curl 支持 HTTP2 时）：门户与游戏均应输出 2
curl -k $R_TEST -sS --http2 -o /dev/null -w '%{http_version}\n' https://example.com/
curl -k $R_TEST -sS --http2 -o /dev/null -w '%{http_version}\n' https://poker.example.com/
# 浏览器 DevTools：Network 中 /api/stream 应为 101 Switching Protocols，地址为 wss://
```

#### 14.3.5 两次测试机部署经验与注意事项

- **root SSH 直连不可用不影响部署**：测试中 root 密码直接 SSH 认证失败，流程改为 `ecs-user` SSH 登录后 `su` 提权，未改动 `sshd` 的 `PermitRootLogin`；`local-user-deploy.sh` 默认同样走 `su`，也可用 `--root-method sudo`。不要把“开启 root SSH 密码登录”作为部署前置条件。
- **SSH 私钥登录（`aliyunecs.pem`）**：脚本支持交互提示输入私钥路径，或命令行 `--ssh-key <路径>`/`-i <路径>`/环境变量 `SSH_KEY` 非交互指定；内部对 `ssh`、`scp`、ControlMaster 与 root 提权辅助 SSH 统一追加 `-i <私钥>`，等价手工 `ssh -i aliyunecs.pem ecs-user@<目标机>`，不再需要 `REMOTE_PASS`。脚本会校验私钥存在、可读且非目录；权限含 group/other 位（如 644/755）时直接提示先 `chmod 600`（OpenSSH 同样会拒绝）。私钥文件不要放进仓库或随源码包上传。密钥登录只替代 SSH 密码；若目标机 `ecs-user` 不支持免密 sudo 且未提供 `REMOTE_ROOT_PASS`，`su`/`sudo` 提权仍会提示输入 root/sudo 密码（可在目标机确认 `sudo -n true`）。
- **地址与域名漂移**：ECS 重置/DHCP 后测试地址可能变化；本流程把地址放在 `--host`，域名放在 `--portal-domain`/`--game-domain`（旧 `--domain`）参数，不在仓库中写死真实内网 IP；若保留了 DHCP 次地址与静态主地址，需分别验证 `nginx`/`sshd`/安全组，验收命令指向当前主地址。测试机未配置真实 DNS 时，可手工用 `curl --resolve example.com:443:<目标机> --resolve www.example.com:443:<目标机> --resolve poker.example.com:443:<目标机>`，`local-user-deploy.sh` 验收会自动加入这组解析。
- **Nginx 必须源码编译**：`ecs-root-setup.sh` 在 `--source-dir` 存在时先装 apt 包以满足 systemd/目录布局，再编译并替换 `/usr/sbin/nginx`，原包二进制备份为 `/usr/sbin/nginx.upstream-backup`；编译前脚本已配置 2G swap。重跑时检测到同版本/同 OpenSSL 会跳过编译，只有传 `--force-nginx-build` 才强制重编译。用 `ldd /usr/sbin/nginx` 与 `nginx -V` 确认编译结果，不能只看 `nginx -v`。
- **源码版 HTTP/2 语法**：双域名 `dep/nginx.conf` 与单域名 `dep/nginx.single.conf` 由 root 脚本生成配置时自动改为 `listen 443 ssl;` + `http2 on;`（旧包保持兼容写法），避免 Nginx 1.25+ 弃用告警。若手工替换模板，源码版请同步使用新语法。
- **Node 使用官方 tar 基线**：优先 `--node-tarball` 安装 `v24.22.0` 到 `/usr/local/lib/nodejs/` 并建立 `/usr/local/bin/node` 链接；无本地 tar 时才回退 NodeSource 24.x。部署脚本仍兼容 Node ≥20，但上线基线应验收 `node -v` 为 `v24.22.0`。
- **发布包与脚本版本可能不同步**：`source/tractor-poker.tar.gz` 若为旧包，缺少 `js/health-notice.js`、`css/health-notice.css` 或双域名脚本；`local-user-deploy.sh` 仅会用当前仓库 `dep/` 覆盖目标机代码源，不会把旧业务包升级为最新前端。因此部署前必须重建或同步当前代码到发布包（并确认 `ecs-user-deploy.sh` 关键文件检查通过）；手工部署也要检查 `~/tractor-poker-src/dep/` 与健康忠告公共资产是否为最新版本。
- **幂等与备份**：新版 root 脚本可重复执行（测试机连续执行 rc=0），仅在配置实际变化时备份 `/etc/nginx/nginx.conf` 并打印备份路径；`ecs-user-deploy.sh` 第二次发布起会生成 `~/tractor-poker-backups/code-<UTC>.tar.gz` 并只保留最近 5 份。重启会清空内存房间，测试房间/生产低峰窗口需提前安排。
- **自签证书与验收**：测试机默认 30 天自签名占位证书（双域名 SAN 包含门户 apex、www、游戏子域名、localhost、127.0.0.1；单域名包含域名/IP、localhost、127.0.0.1），浏览器告警与 `--check-public` 失败属于预期；先用 `curl -k` 和浏览器 WSS 验证链路，生产机替换阿里云 SAN/通配符证书或 certbot 证书后再用 `--verify-tls`/`--check-public` 做严格验收。替换证书不覆盖已有文件，脚本不会自动签发 Let's Encrypt 证书。
- **敏感信息**：`REMOTE_PASS`/`REMOTE_ROOT_PASS` 仅作为临时环境变量或交互输入，不能写入脚本、文档、仓库或 shell 历史；`aliyunecs.pem` 等私钥只保存在操作机安全目录（权限 600/400），不提交仓库、不写入脚本/文档、不上传目标机；`local-user-deploy.sh` 的 askpass 临时文件在 `/tmp` 下 700 权限并在退出时清理。验收日志中也不要输出密码、完整 token 或私钥内容。

### 14.4 Root 初始化实操（首次部署）

**前置条件**：ECS 已安装 Ubuntu 22.04 64 位（2 核 2GB）；安全组入方向只放行 TCP 80、443 与受限来源 SSH（22 或自定义端口），**不要放行 8080**；域名 A 记录解析到 ECS 公网 IP；中国大陆地域域名已完成 ICP 备案；准备好仓库访问方式（Git 或发布包）。使用源码基线时，先把操作机 `../source/` 六个源码包上传到目标机 `/home/ecs-user/source/`（或直接使用 14.3 的 `local-user-deploy.sh` 一键完成）。

```bash
# 1) 在目标机以 ecs-user 登录后提权（root SSH 密码直连不可用时不需要开启 root SSH）
ssh ecs-user@203.0.113.10
su -            # 或 sudo -i；输入 root 密码
# 若源码尚未上传：从操作机 scp 上传 ../source/ 六个包到 /home/ecs-user/source/

# 2) 目标机取得当前仓库脚本（示例：由操作机上传/解压到 /home/ecs-user/tractor-poker-src）
#    关键是目录内有最新 dep/ecs-root-setup.sh、dep/nginx.conf、dep/ecs-user-deploy.sh

# 3) 执行高权限初始化 + 源码编译 Nginx（双域名必填门户与游戏域名；旧单域名用 --domain）
bash /home/ecs-user/tractor-poker-src/dep/ecs-root-setup.sh \
  --portal-domain example.com \
  --game-domain poker.example.com \
  --email ops@example.com \
  --deploy-user ecs-user \
  --repo-dir /opt/tractor-poker \
  --source-dir /home/ecs-user/source \
  --node-tarball /home/ecs-user/source/node-v24.22.0-linux-x64.tar.xz \
  --swap-size 2G
# 旧单域名兼容：把上面两行替换为 --domain <域名或IP>
# 同版本需要强制重编译时追加：--force-nginx-build
# 未提供 --source-dir 时保留 apt nginx 回退路径，但生产/测试上线基线应使用源码版本
# 测试机无真实 DNS 时同样可传 example.com/poker.example.com，后续用 --resolve 验收
# 注意：门户域名传 www.example.com 时会自动剥离得到 PORTAL_APEX=example.com

# 4) 查看结果（脚本结束会打印摘要与下一步；编译较慢请耐心等待）
/usr/sbin/nginx -V 2>&1 | head -n 4
ldd /usr/sbin/nginx
node -v
systemctl status nginx --no-pager
swapon --show
free -h
stat -c '%U:%G %a %n' /opt/tractor-poker /var/lib/tractor-poker/data
cat /etc/tractor-poker/deploy.conf
```

**脚本执行内容与幂等说明**：

1. 校验 root、Ubuntu 22.04、`x86_64/aarch64` 与物理内存（低于约 900MB 直接拒绝；低于 1.8GB 警告并依赖 swap）；`--source-dir` 会校验 Nginx/OpenSSL/PCRE2/zlib 四个 tar.gz 存在，`--node-tarball` 会校验 Node tar.xz 存在且为绝对路径。
2. 检查并安装最小包（nginx/certbot/rsync/git/curl/gnupg/chrony/logrotate/openssl/sudo/xz-utils）；提供 `--source-dir` 时额外需要 `build-essential`/`perl` 用于源码编译；已全部安装时跳过 `apt-get`，需要安装时对 dpkg 锁最多等待 300s；chrony 启用时间同步。
3. Node.js 24 LTS：提供 `--node-tarball` 时解压官方包到 `/usr/local/lib/nodejs/node-v24.22.0-linux-x64` 并建立 `/usr/local/bin/{node,npm,npx}`（存在同版本安装时跳过解压，保持幂等）；未提供时已有 `node -v >= 20` 跳过，否则回退 NodeSource `node_24.x` 安装并检查版本。
4. 创建 `tractor` 系统组/用户（不可登录）与 `ecs-user`（若不存在则建普通用户，需另行配置 SSH 公钥或密码）；创建 `/opt/tractor-poker`（`ecs-user:tractor` 755）、数据目录（`tractor:tractor` 750）、备份目录与 `/etc/tractor-poker`。
5. 配置 `/swapfile` 为 2G（`fallocate` 失败回退 `dd`；写入 `/etc/fstab`，幂等不重复）；写 `/etc/sysctl.d/99-tractor-poker.conf`（`vm.swappiness=10`、`vm.vfs_cache_pressure=50`）。
6. 写入 systemd 单元（`User=tractor`/`Group=tractor`、绝对 Node 路径、`SS_DATA`、`Restart=always`、`MemoryHigh=768M`、`MemoryMax=1024M`、`LimitNOFILE=8192`、`NoNewPrivileges`、`ProtectSystem=strict`、`ReadWritePaths` 仅数据目录等）；仅当单元变化时 `daemon-reload`；若代码已存在则按需启动/重启。
7. 源码编译 Nginx（仅传 `--source-dir` 时）：用 `--with-openssl=<源码>/openssl-4.1.1`（`no-tests no-docs`）、`--with-pcre=<源码>/pcre2-10.50 --with-pcre-jit`、`--with-zlib=<源码>/zlib-1.4`、`--with-http_ssl_module --with-http_v2_module --with-http_realip_module --with-http_gzip_static_module` 等参数构建；确认 `nginx/1.31.11` 与 `built with OpenSSL 4.1.1` 后安装到 `/usr/sbin/nginx`，原 apt 二进制备份为 `/usr/sbin/nginx.upstream-backup`，创建 `/var/lib/nginx/{body,proxy,fastcgi,uwsgi,scgi}`；已检测到同版本源码版时跳过编译（`--force-nginx-build` 可强制）。
8. 准备 `/etc/nginx/ssl/<门户 apex>/`（单域名 `<domain>/`）：无证书时生成 30 天自签名占位（不覆盖已有证书；双域名 SAN 覆盖 apex、www、游戏、localhost、127.0.0.1）；按 `SITE_MODE` 选择 `dep/nginx.conf` 或 `dep/nginx.single.conf`，把域名、目录、证书路径与 `user www-data;` 替换后写入 `/etc/nginx/nginx.conf`（内容变化才先备份 `/etc/nginx/nginx.conf.bak.<时间戳>` 并输出路径）；源码版自动将 `listen 443 ssl http2;` 升级为 `listen 443 ssl;` + `http2 on;`；`nginx -t` 通过后：源码二进制变更时 `systemctl restart nginx`，仅配置变更时 `reload`，未变化则跳过。
9. 配置 journald 上限（`SystemMaxUse=200M`、`SystemKeepFree=1G`、`MaxRetentionSec=14day`）；写入受限 sudoers（`visudo -cf` 校验）与 `/etc/tractor-poker/deploy.conf`。
10. 脚本最后打印 ECS 安全组提醒（仅 80/443/受限 SSH，禁 8080）、Node/Nginx 版本摘要与普通用户部署下一步。

**替换临时证书（任选其一，建议在首次公网验收前完成）**：

- **阿里云数字证书**：在阿里云“数字证书管理服务”申请/下载覆盖门户 apex、www、游戏子域名的 Nginx 格式 SAN 证书（子域名多时用 `example.com` + `*.example.com` 通配符），将 `fullchain.pem` 与 `privkey.pem` 上传覆盖 `/etc/nginx/ssl/<门户 apex>/`（单域名 `/etc/nginx/ssl/<domain>/`）下同名文件，执行：
  ```bash
  sudo chown root:root /etc/nginx/ssl/example.com/*
  sudo chmod 600 /etc/nginx/ssl/example.com/privkey.pem
  sudo chmod 644 /etc/nginx/ssl/example.com/fullchain.pem
  sudo nginx -t && sudo systemctl reload nginx
  ```
- **Let's Encrypt（certbot）**：多主机名优先用 DNS-01 申请通配符/SAN 证书并配置自动续期（HTTP-01 需 80 端口可从公网访问且 DNS 已解析）：
  ```bash
  sudo certbot certonly --manual --preferred-challenges dns \
    -d example.com -d '*.example.com' --email ops@example.com --agree-tos
  # 将签发的 fullchain.pem/privkey.pem 复制到 /etc/nginx/ssl/example.com/ 并 nginx -t && systemctl reload nginx
  # 或使用 certbot 插件自动续期；单主机名可用 --nginx -d example.com -d www.example.com -d poker.example.com
  sudo certbot renew --dry-run
  ```
  若 `certbot --nginx` 修改了 `ssl_certificate` 路径，保持配置有效即可；之后可在 `/etc/nginx/nginx.conf` 中核对。**注意**：certbot 签发前自签名证书会让公网 HTTPS 校验（`--check-public`）失败，这是预期现象，替换正式证书后再校验。

### 14.5 `ecs-user` 常规部署、备份、回滚与探活

```bash
# 1) 切换到普通部署用户（不要用 root 发布）
sudo -iu ecs-user
whoami   # 应为 ecs-user

# 2) 准备独立的代码源目录（脚本默认源目录为其上一级；显式 --source 更清晰）
git clone <你的仓库地址> ~/tractor-poker-src
cd ~/tractor-poker-src

# 3) 首次部署（自动备份→同步→权限→语法检查→启动/重启→探活）
bash dep/ecs-user-deploy.sh --source ~/tractor-poker-src

# 4) 公网就绪（DNS/正式证书/备案）后可选校验：
#    双域名校验门户 apex/www 欢迎页、游戏 / 健康忠告标记、/api/rooms 与敏感路径 404
#    旧单域名校验 /welcome.html 200 与 /server.js 404
bash dep/ecs-user-deploy.sh --source ~/tractor-poker-src --skip-restart --check-public
```

**日常发布流程**：

```bash
# 在源目录拉取/切换到目标版本（示例）
cd ~/tractor-poker-src
git fetch --all
git checkout <tag/commit>    # 或 git pull --ff-only
# 部署：自动备份到 ~/tractor-poker-backups/code-<UTC>.tar.gz（保留最近 5 份）
# 并重启 tractor-poker（内存中在线房间丢失，低峰执行并提前通知）
bash dep/ecs-user-deploy.sh --source ~/tractor-poker-src

# 仅同步/检查、不重启（例如先看语法与权限，随后在维护窗口手工重启）
bash dep/ecs-user-deploy.sh --source ~/tractor-poker-src --skip-restart

# 跳过备份（仅限明确知道风险/磁盘紧张时；不推荐日常使用）
bash dep/ecs-user-deploy.sh --source ~/tractor-poker-src --no-backup
```

**回滚**：

```bash
# 查看备份（最新在前）
ls -1t ~/tractor-poker-backups/code-*.tar.gz | head -n 5

# 从指定备份回滚代码；脚本会先验证包内含 server.js，再同步、语法检查、
# 启动/重启并探活；如未加 --no-backup，回滚前会再备份当前代码
bash ~/tractor-poker-src/dep/ecs-user-deploy.sh \
  --rollback ~/tractor-poker-backups/code-YYYYMMDDTHHMMSSZ.tar.gz
```

**脚本行为细节**：

- 源目录与部署目录相同时（例如直接以 `ecs-user` 在 `/opt/tractor-poker` 执行 `git pull` 后运行本目录脚本），脚本会跳过 `rsync`，仍执行备份/权限/语法检查/重启/探活，便于原地更新。
- `rsync -a --delete` 会删除部署目录中源目录已不存在的代码文件，但排除项（`.git/`、`.gitnexus/`、`.claude/`、`data/`、`test/`、`doc/`）不会被同步或删除；`data/` 实际生产数据位于 `/var/lib/tractor-poker/data`，不在部署目录。
- 备份文件由 `umask 077` 生成，仅 `ecs-user` 可读；保留最近 5 份，清理更旧文件。代码备份不包含数据目录全量；数据备份/恢复仍按第 8 节单独的 `SS_DATA` 备份策略执行，建议定期同步到 OSS。
- 服务控制优先 `sudo -n /usr/bin/systemctl start/restart tractor-poker`（受限 sudoers 免密）；若不可用且当前为交互终端，会提示输入 sudo 密码；非交互且无权限时打印精确手工命令并失败（不会静默跳过）。
- 探活：最多约 25 秒轮询 `GET http://127.0.0.1:8080/api/rooms`（要求 JSON 含 `"rooms"`）与 `GET http://127.0.0.1:8080/`（200）；失败时输出最后 curl 返回码与 `journalctl -u tractor-poker -n 80 --no-pager`（无 journal 权限时会提示用 sudo 手工查看）。
- 脚本不修改 Nginx/证书，仅管理代码与 Node 服务；修改 `dep/nginx.conf` 或证书后由 root 手工 `nginx -t && systemctl reload nginx`。

### 14.6 2C2G 优化核对清单

| 检查项 | 期望结果 | 核对命令（root/有权限账号） |
| --- | --- | --- |
| 系统与架构 | Ubuntu 22.04 64 位（`x86_64` 或 `aarch64`） | `lsb_release -ds; uname -m` |
| 内存与 swap | 物理内存约 2GB；`/swapfile` 约 2G 且已挂载；swappiness=10 | `free -h; swapon --show; sysctl vm.swappiness vm.vfs_cache_pressure` |
| Node | 源码部署基线 `v24.22.0`，路径为绝对路径（tar 安装时通常 `/usr/local/bin/node`） | `node -v; systemctl cat tractor-poker \| grep ExecStart` |
| Nginx 源码版本 | 二进制 `/usr/sbin/nginx` 为 `1.31.11`；`OpenSSL 4.1.1`、`PCRE2 10.50` JIT、`zlib 1.4` 均来自源码；`ldd` 不依赖系统 `libssl/libcrypto`；apt 原包保留在 `/usr/sbin/nginx.upstream-backup` | `/usr/sbin/nginx -V 2>&1 \| head -n 4; ldd /usr/sbin/nginx; ls -l /usr/sbin/nginx.upstream-backup` |
| 服务单元 | `MemoryHigh=768M`、`MemoryMax=1024M`、`LimitNOFILE=8192`、`ProtectSystem=strict`、`ReadWritePaths=数据目录` | `systemctl show tractor-poker -p MemoryHigh -p MemoryMax -p LimitNOFILE -p User -p Group -p ProtectSystem -p ReadWritePaths` |
| 服务运行与探活 | active (running)；`/api/rooms` 含 `rooms`；`/` 200 | `systemctl status tractor-poker --no-pager; curl -fsS http://127.0.0.1:8080/api/rooms; curl -sI http://127.0.0.1:8080/ \| head -1` |
| Nginx | `user www-data;`；`worker_processes auto;`；`worker_connections 4096`；`worker_rlimit_nofile 8192`；双域名模板含门户（`<apex> www.<apex>`）与游戏两个 443 server、共享证书与默认 404 门户白名单；模板域名/证书/目录已替换；源码版使用 `listen 443 ssl;` + `http2 on;`；`nginx -t` 通过 | `/usr/sbin/nginx -t; grep -nE '^(user\|worker_processes\|worker_rlimit_nofile)' /etc/nginx/nginx.conf; grep -nE 'worker_connections\|server_name\|listen 443\|http2\|location = /' /etc/nginx/nginx.conf` |
| 静态资源与安全屏蔽 | 门户 apex/www `/`、`/welcome.html` 200、`/play/poker` 302 到游戏子域名、favicon 200、其余 404；游戏 `/` 200 且含 `healthGameNotice` 与“健康游戏忠告”，`/welcome.html` 与敏感路径 404 | 按 14.3.4 的 `R_TEST`/生产域名验收；`for p in /server.js /README.md /test/server.js /.git/config /data/; do curl -s -o /dev/null -w \"$p %{http_code}\\n\" https://poker.example.com$p; done` |
| WSS 与日志脱敏 | DevTools WS 为 `wss://` 101；access.log 不含 `token=` | 浏览器检查；`sudo grep -c 'token=' /var/log/nginx/access.log \|\| true` |
| TLS 与续期 | 共享证书有效且 SAN 覆盖门户 apex、www、游戏子域名（或通配符）；私钥 600；certbot 定时器/续期演练正常（如使用） | `echo \| openssl s_client -servername example.com -connect example.com:443 2>/dev/null \| openssl x509 -noout -dates -ext subjectAltName; ls -l /etc/nginx/ssl/example.com/; systemctl list-timers \| grep certbot; sudo certbot renew --dry-run` |
| 健康忠告 | `/opt/tractor-poker/js/health-notice.js`、`/opt/tractor-poker/css/health-notice.css` 存在且可读；首页首屏静态遮罩含 `#healthGameNotice`；打开/刷新/BFCache 均显示约 2 秒、真实输入被拦截、无 cookie/Storage 抑制 | `sudo -u tractor test -r /opt/tractor-poker/js/health-notice.js && sudo -u tractor test -r /opt/tractor-poker/css/health-notice.css && echo ok`；浏览器人工检查/无头测试 |
| 目录与账号权限 | `/opt/tractor-poker` 为 `ecs-user:tractor` 755/644；数据目录 `tractor:tractor` 750；`ecs-user` 不在 `tractor` 组；sudoers 校验通过 | `stat -c '%U:%G %a %n' /opt/tractor-poker /opt/tractor-poker/server.js /opt/tractor-poker/dep/welcome.html /var/lib/tractor-poker/data; id ecs-user; visudo -cf /etc/sudoers.d/tractor-poker-deploy` |
| 日志占用 | journal 配额约 200M 且使用量受控；Nginx 日志由 logrotate 轮转 | `journalctl --disk-usage; cat /etc/systemd/journald.conf.d/tractor-poker.conf; logrotate -d /etc/logrotate.d/nginx 2>/dev/null \| head` |
| 时间同步 | chrony 处于 active/waiting，时间无漂移 | `systemctl is-active chrony 2>/dev/null \|\| systemctl is-active chronyd; timedatectl status` |
| 网络暴露面 | 安全组仅 80/443/受限 SSH；公网访问 `:8080` 超时/拒绝；本机 `ss -lntp` 仅 80/443/127.0.0.1:8080（或 :::8080 但无公网可达） | 云控制台安全组；`ss -lntp \| grep -E ':80\|:443\|:8080'`；从外网 `curl -m 5 http://<公网IP>:8080/api/rooms` 应失败 |
| 资源监控阈值 | CPU < 80%、内存使用 < 85%、swap 无持续换入换出、磁盘 < 80%、无 OOM/重启 | 云监控；`free -h; vmstat 1 5; df -h; systemctl show tractor-poker -p NRestarts; dmesg -T \| grep -iE 'killed process\|out of memory' \|\| true` |
| 备份 | `SS_DATA` 每日备份可解压；代码备份保留最近 5 份；建议同步 OSS | `ls -1t ~/tractor-poker-backups/code-*.tar.gz \| head; sudo tar -tzf /var/backups/tractor-poker/data-<STAMP>.tar.gz \| head` |
| 运行卫生 | 未在 ECS 上跑 npm 构建/测试；单 Node 进程；无重复 torch/daemon | `pgrep -af 'node .*server.js'; free -h; df -h` |

**2C2G 额外建议**：

- `ProtectSystem=strict` 下 Node 只能写数据目录；不要在 `/opt/tractor-poker` 中写运行数据或日志，应用日志统一走 journal。
- 频繁使用 swap 时先降低在线并发/看客数量、确认没有遗留测试/构建进程，再考虑升级到 4 vCPU / 8GB；不要通过调大 `MemoryMax` 挤占系统与 Nginx。
- 保留至少 1–2GB 磁盘余量给日志轮转和记录写入；`SS_DATA` 归档/备份后清理旧记录前先确认备份可解压。
- 若手工启用 ufw，务必先放行 SSH 端口并确认当前连接不会断开；脚本默认不启用 ufw，公网访问控制以阿里云安全组为主。

### 14.7 常见失败处理（脚本场景）

| 现象 | 可能原因 | 处理 |
| --- | --- | --- |
| root 脚本报“本脚本面向 Ubuntu 22.04 64 位” | 实际系统版本/架构不符（如 Alibaba Cloud Linux、Ubuntu 24.04、32 位） | 换用 Ubuntu 22.04 64 位镜像；或按第 5 章手工适配，不要直接跳过检查 |
| root 脚本报内存过低 / 警告 | ECS 规格小于 2GB 或系统预留差异 | 低于 900MB 必须换规格；1.8GB 左右警告时确认 swap 2G 生效并限制在线人数 |
| NodeSource 安装失败 / 需要固定 Node 24.22.0 | 网络不通、DNS/代理、GPG key 拉取失败，或要求使用已验证的官方 tar 基线 | 优先在 `--node-tarball` 指定已上传的 `node-v24.22.0-linux-x64.tar.xz`；检查 `curl -I https://deb.nodesource.com` 与安全组出方向；重跑脚本（Node≥20 会跳过 NodeSource）；必要时手工按 NodeSource 文档安装后重跑 |
| 缺少 `--source-dir` 的 Nginx/OpenSSL/PCRE2/zlib 包，或 `--node-tarball` 路径不存在 | 源码包未上传到目标机、目录不是绝对路径、包名版本不匹配 | 确认目标机 `~/source/` 六个包齐全且路径为绝对路径（`/home/ecs-user/source/`）；从操作机重新上传或用 `local-user-deploy.sh` 自动上传并校验 SHA-256 |
| Nginx 源码 configure/make 失败或编译很慢 | 编译依赖缺失、内存不足/swap 未生效、源码包损坏、磁盘不足 | 检查 root 作业日志 `~/.local-user-deploy/root-setup.log` 或脚本输出；确认 `swapon --show` 有 2G、`df -h` 有余量与 `gcc/make/perl`；修复后重跑并用 `--force-nginx-build`；不要用 apt 旧版二进制冒充源码版 |
| `root` 直接 SSH 密码登录失败 | 云主机 `sshd` 禁止 root 密码认证（常见且不应强行开启） | 改为 `ecs-user` 登录后 `su`/`sudo`；`local-user-deploy.sh` 默认走 `ecs-user` + `su`，无需开启 `PermitRootLogin` |
| 云主机重置/DHCP 后地址变化，脚本连不上 | 当前 IP 与旧记录不一致，或安全组/DNS 未更新 | 先确认当前可达地址并用 `--host` 传入；若配置了静态地址/DHCP 次地址，核对主地址、路由、DNS 与安全组；仓库中不要写死真实内网 IP |
| `local-user-deploy.sh` 提示找不到/权限过宽私钥 | 私钥路径填写错误，或文件权限为 644/755 等（OpenSSH 会拒绝） | 确认路径（交互输入支持 `~/aliyunecs.pem` 与相对/绝对路径）；执行 `chmod 600 /path/to/aliyunecs.pem`；非交互用 `--ssh-key <路径>` 或 `SSH_KEY`，注意不要把私钥放进仓库 |
| `local-user-deploy.sh` 非交互提示需要密码或失败 | 未设置私钥、`REMOTE_PASS`/`REMOTE_ROOT_PASS`，或缺少 `python3`+`pexpect` | 使用 `--ssh-key <私钥路径>`（或交互输入私钥路径）免 SSH 密码；若 root 提权仍需密码，交互执行或自动化时临时设置 `REMOTE_ROOT_PASS`（执行后 `unset`），确认本地 `python3 -c 'import pexpect'`；无法提供 root 密码时确认目标机 `sudo -n true` 或显式使用 `--root-method sudo` |
| Nginx 配置出现 `listen ... http2` 弃用警告 | 目标机仍是旧模板配置，或源码编译未执行配置改写 | 重跑新版 `ecs-root-setup.sh --source-dir ...`，确认 `/etc/nginx/nginx.conf` 中为 `listen 443 ssl;` + `http2 on;` 并 `nginx -t && systemctl reload nginx`；源码二进制变更时应重启 Nginx |
| apt 报锁/中断 | 上次 apt 未完成或 cloud-init/unattended-upgrades 正在运行 | 新版 root 脚本对 apt 自带 `DPkg::Lock::Timeout=300` 等待锁（最长 5 分钟）；若仍失败，等待 cloud-init 完成，检查 `ps aux \| grep -E 'apt\|dpkg'`；必要时 `dpkg --configure -a` 后重跑 |
| 自签名证书导致浏览器/`--check-public` 失败 | 尚未替换临时证书或 DNS 未生效 | 按 14.4 替换覆盖门户 apex/www/游戏子域名的阿里云 SAN/通配符证书或 `certbot` 证书，`nginx -t && systemctl reload nginx` 后再验证；检查 80/443 安全组 |
| 证书不完整脚本中止 | `/etc/nginx/ssl/<门户 apex>/`（单域名 `<domain>/`）只有 fullchain 或只有 privkey/空文件 | 补齐匹配的一对证书或先备份后删除不完整文件再重跑；不要只替换其中一个 |
| 门户 apex/www 访问到旧欢迎页/游戏，或游戏子域名显示欢迎页 | `SITE_MODE`/域名未按双域名重新生成 Nginx，或 `deploy.conf` 为旧单域名配置 | 检查 `cat /etc/tractor-poker/deploy.conf` 的 `SITE_MODE`、`PORTAL_DOMAIN`、`PORTAL_APEX`、`GAME_DOMAIN`；用 root 重跑 `ecs-root-setup.sh --portal-domain ... --game-domain ... --source-dir ... --node-tarball ...` 生成双模板并 reload；确认 `server_name` 与共享证书路径 |
| 游戏 `/` 未出现健康忠告或只显示一瞬间 | 发布包缺少 `js/health-notice.js`/`css/health-notice.css`，或 `index.html` 未更新，或被 Nginx/代理缓存了旧入口 | 确认部署目录包含两个健康公共资产、`index.html` 含 `#healthGameNotice` 静态遮罩；重建业务发布包后重新 `ecs-user-deploy.sh` 发布；Nginx 不应对入口页做缓存注入；清除浏览器缓存复验打开/刷新/BFCache 2 秒行为 |
| 双域名 `--check-public` 失败但单域名或本机探活成功 | 门户 apex/www/游戏 DNS、SAN 证书、安全组未就绪，或 `PORTAL_URL`/`GAME_URL`/`PORTAL_APEX` 与 Nginx 不一致 | 核对 `deploy.conf` 与 `nginx -t` 输出；分别 `curl -I https://<门户 apex>/`、`https://www.<门户 apex>/`、`https://<游戏子域名>/`；确认共享证书 SAN 与 DNS；测试机阶段用 `--resolve`/`-k`，正式证书后去掉 |
| `sudo -n systemctl ...` 被拒绝 / 要求密码 | sudoers 未生效、用户名/路径不匹配、用户不在 sudo 组 | 以 root 检查 `visudo -cf /etc/sudoers.d/tractor-poker-deploy` 与 `systemctl` 路径；确认 `ecs-user` 与 `deploy.conf` 的 `DEPLOY_USER` 一致；交互终端会提示密码；仍失败按提示手工执行 `sudo systemctl restart tractor-poker` |
| 提示部署目录不可写 | `/opt/tractor-poker` 属主被改回 root/tractor 或权限被收窄 | root 执行：`chown -R ecs-user:tractor /opt/tractor-poker && chmod -R u=rwX,go=rX /opt/tractor-poker` |
| `node --check` 失败 | 代码语法错误/发布包不完整 | 不重启服务；修复源目录后重跑，或 `--rollback <上一份备份>` 回滚；查看脚本打印的回滚命令 |
| 部署后探活失败/502 | Node 未启动、端口/权限/代码错误、健康检查超时 | 脚本已输出 `journalctl -u tractor-poker -n 80 --no-pager` 与 curl 返回码；检查 `systemctl status tractor-poker`、`node --check`、数据目录权限、`ss -lntp \| grep 8080`；修复后重启或回滚 |
| `journalctl` 无权限 | 普通用户不在 `systemd-journal` 组 | 用 root：`sudo journalctl -u tractor-poker -n 80 --no-pager`；或按需由 root 将部署用户加入 `systemd-journal` 组（不影响服务权限） |
| 服务被 OOM/Killed | 在线连接/房间过多、内存超 `MemoryMax`、同机跑构建/测试 | `dmesg -T \| grep -iE 'killed process\|out of memory'` 与 `systemctl show tractor-poker -p NRestarts`；降低并发/看客、确保单 Node 进程、清除构建/测试进程，持续不足升级 4C8G |
| 门户欢迎页 404/500，或游戏 `/server.js`、`/welcome.html` 返回 200 | `dep/welcome.html` 未同步、`/img/favicon.png` 不可读、Nginx 配置未按双域名模板替换/未 reload、访问到了旧配置 | 检查 `/opt/tractor-poker/dep/welcome.html` 与 `/opt/tractor-poker/img/favicon.png` 存在且可读；`grep -n 'alias\|server_name\|server.js' /etc/nginx/nginx.conf`；root 执行 `nginx -t && systemctl reload nginx`；重跑部署脚本同步 `dep/` |
| 健康忠告遮罩遮挡后无法消失/一直不消失 | `health-notice.js` 未加载或版本过旧、被测试脚本篡改计时、浏览器标签页后台暂停导致计时冻结 | 检查浏览器 Console/Network 中 `js/health-notice.js` 返回 200 且无语法错误；切回标签页后 `visibilitychange` 恢复计时；确认游戏 `init()` 未被阻断；必要时清除缓存或用无痕窗口复验，不要通过 Nginx 注入/修改前端代码 |
| 8080 可从公网访问 | 安全组放行 8080 或系统防火墙未限制 | 立即在阿里云安全组删除 8080 入方向规则；`ss -lntp \| grep 8080` 核对；Node 当前绑定所有网卡，公网隔离依赖安全组/防火墙，后续可考虑代码绑定 `127.0.0.1` |
| `--check-public` 失败但本机探活成功 | DNS/证书/备案/安全组未就绪，或访问路径被代理拦截 | 按 14.4 完成门户 apex/www/游戏域名解析、覆盖 SAN/通配符的正式证书与安全组；先分别验证 `curl -I https://<门户 apex>/`、`https://www.<门户 apex>/`、`https://<游戏子域名>/` 与游戏健康忠告标记，再执行 `--check-public` |
| `rsync` 提示源目录不存在/关键文件缺失 | `--source` 指向错误目录、发布包过旧或仓库未完整克隆 | 在 `~/tractor-poker-src` 确认存在 `server.js/index.html/js/app.js/js/health-notice.js/css/style.css/css/health-notice.css/dep/welcome.html/dep/nginx.conf/dep/nginx.single.conf` 后重试；旧 `tractor-poker.tar.gz` 需先重建 |

---

*本文档中的主机路径、域名、证书与命令示例需按实际环境调整；若变更 `SS_*` 环境变量、部署结构、记录格式或 Nginx 模板，请同步更新本文档与 [`TEST_PLAN.md`](./TEST_PLAN.md) 的部署验收项。*
"})
