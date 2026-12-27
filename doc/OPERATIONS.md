# 双升扑克（tractor-poker）运维方案

| 项目 | 内容 |
| --- | --- |
| 文档编号 | SS-OPS-001 |
| 版本 | v1.0 |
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

---

## 1. 系统概况与运维边界

### 1.1 组件构成

| 组件 | 运行位置 | 作用 | 运维关注点 |
| --- | --- | --- | --- |
| Nginx | 公网入口（80/443） | TLS 终止、HTTP/2、HTTP→HTTPS、反向代理 `/api/stream` WebSocket、直接返回欢迎页、屏蔽敏感路径、访问日志 | 证书、配置语法、Upgrade 头、超时、日志脱敏、限流 |
| Node.js `server.js` | 本机 `127.0.0.1:8080`（建议仅本机可达） | 静态资源（含 gzip/ETag）、REST API、WebSocket 升级与广播、内存房间注册表、每 10 分钟回收闲置房间 | 进程存活、内存/CPU、事件循环、记录目录磁盘、日志 |
| `SS_DATA` 记录目录 | `/var/lib/tractor-poker/data`（建议 Web 根目录外） | 每房间每局落盘 `round-NNN.json` | 磁盘容量、权限、备份与恢复、损坏文件 |
| 浏览器客户端 | 用户设备 | 单机/双人同屏/在线对局、本地设置、会话与快照缓存 | 兼容性、HTTPS/WSS、移动端布局、缓存清理 |
| `dep/welcome.html` | Nginx 直接静态返回 | 主题/品牌欢迎页与链接入口 | 备案号占位替换、响应式、品牌文案 |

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
        │  HTTPS 443 / WSS（HTTP/2 多路复用）
        ▼
阿里云安全组 / 系统防火墙
  · 入方向放行 80、443 与受限来源 SSH
  · 禁止公网访问 8080
        ▼
Nginx
  · 80：除 ACME 校验外 301 跳转 HTTPS
  · 443：TLS 终止、安全响应头、gzip、反向代理
  · /welcome.html → alias /opt/tractor-poker/dep/welcome.html
  · / → proxy_pass http://127.0.0.1:8080（含 /api/stream WS）
  · 屏蔽 /server.js、/(data|dep|test|\.git|\.gitnexus|\.claude)、说明文档
        ▼ 本机回环
Node.js server.js（systemd: tractor-poker.service，用户 tractor）
  · PORT=8080，SS_DATA=/var/lib/tractor-poker/data
  · 内存 rooms/streams；每局同步写 JSON 记录
        ▼
/var/lib/tractor-poker/data/<房间名>/round-NNN.json（持久化磁盘）
```

> 当前 `server.js` 默认绑定所有网卡（未读取 `HOST`）。生产必须由安全组和系统防火墙同时阻止 8080 公网访问；条件允许时只允许本机访问 8080（例如防火墙规则仅放行 `lo`）。代码后续可改为显式绑定 `127.0.0.1`。

### 2.2 环境要求

| 项 | 要求/建议 |
| --- | --- |
| 操作系统 | 主流 Linux 发行版（Alibaba Cloud Linux / CentOS / Ubuntu / Debian） |
| Node.js | **20 LTS 或更高**（开发实测 Node 24）；`node -v` 可查 |
| Nginx | 支持 WebSocket 反向代理与 `proxy_http_version 1.1`；1.25.1+ 可按注释使用 `http2 on;` |
| 进程管理 | systemd（示例提供）；也可用其他守护方式但需等价重启与日志收集 |
| TLS 证书 | 阿里云数字证书或 Let's Encrypt；与域名匹配的 fullchain + 私钥 |
| 域名/备案 | 中国大陆地域需 ICP 备案；欢迎页备案号上线前替换；按需公安备案 |
| 服务器规格参考 | 小规模/试运行：2 vCPU / 4GB；约 2000 并发单进程目标：4 vCPU / 8GB、100GB 级 ESSD；见第 11 节 |
| 网络 | 公网安全组仅放行 80/443 与受限 SSH；Node 8080 不对公网开放 |
| 时钟 | 建议启用 NTP/chrony，避免定主倒计时/心跳/备份时间漂移 |
| 磁盘 | `SS_DATA` 独立持久化并监控剩余空间；每局记录约十余 KB 量级 |

### 2.3 运行用户与目录约定

| 路径 | 用途 | 所有者/权限建议 |
| --- | --- | --- |
| `/opt/tractor-poker/` | 代码部署目录（静态资源、JS、server.js、dep） | `tractor:tractor`，目录 755 / 文件 644（`welcome.html` Nginx 可读） |
| `/var/lib/tractor-poker/data/` | `SS_DATA` 记录根目录 | `tractor:tractor`，750 或 755（仅本机服务读写；禁止被 Web 直接访问） |
| `/etc/systemd/system/tractor-poker.service` | systemd 单元 | `root:root` 644 |
| `/etc/nginx/nginx.conf` 或 `/etc/nginx/conf.d/tractor-poker.conf` | Nginx 配置 | `root:root` 644（按发行版） |
| `/etc/nginx/ssl/<域名>/fullchain.pem`、`privkey.pem` | TLS 证书/私钥 | 目录 700、私钥 600、根可读；Nginx master 以 root 读取 |
| `/var/log/nginx/` | Nginx 日志 | 由 Nginx/logrotate 管理 |
| `/var/log/journal/` | Node systemd 日志 | 由 journald 管理 |

---

## 3. 目录、账号与权限

### 3.1 系统账号

```bash
sudo useradd --system --home-dir /opt/tractor-poker --shell /usr/sbin/nologin tractor
sudo mkdir -p /opt/tractor-poker /var/lib/tractor-poker/data
sudo chown -R tractor:tractor /opt/tractor-poker /var/lib/tractor-poker
```

- 服务进程使用非 root 用户 `tractor`；禁止直接用 root 运行 `node server.js`。
- Nginx 以发行版默认 worker 用户运行（模板中 `user nginx;`；Ubuntu/Debian 通常需改为 `www-data`）。
- `welcome.html` 通过 Nginx `alias` 读取，需要 `tractor` 用户家目录路径对 Nginx worker 可遍历、文件可读（`/opt/tractor-poker/dep/welcome.html` 755/644 即可）。

### 3.2 代码部署内容

必须部署的内容：

- `index.html`、`css/`、`js/`、`img/`（前端静态资源）
- `server.js`（Node 服务）
- `dep/nginx.conf`（模板，上线前修改）、`dep/welcome.html`

可选：`README.md`、`doc/`、`test/` 等文档/测试文件可保留在部署目录（Nginx 已屏蔽），或用 rsync 排除以减少暴露面。**不要部署** `.git/`、真实证书私钥、备份文件、测试临时数据。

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

### 4.2 Nginx 关键配置（模板 `dep/nginx.conf` 摘要）

使用前必须替换：`poker.example.com`、证书路径、`/opt/tractor-poker` 项目目录、Nginx 运行用户。

| 配置项 | 模板值/做法 | 作用/注意 |
| --- | --- | --- |
| `user` | `nginx`（按发行版改） | 模板注释已提示 Ubuntu/Debian 常为 `www-data` |
| `worker_processes` / `worker_connections` / `worker_rlimit_nofile` | `auto` / `4096` / `8192` | 长连接多时保证文件描述符与连接数足够，同时检查系统 `ulimit -n` |
| `server_tokens` | `off` | 不暴露 Nginx 版本 |
| `log_format main_no_query` | 只记录 `$request_method $uri $server_protocol`，不记 `$args` | **防止 `/api/stream?...&token=` 的令牌进入访问日志**；不要改回 `$request`/`$request_uri` 记录完整查询串 |
| `gzip` | `on`，`gzip_min_length 1024`，多种文本/JS/JSON/SVG 类型 | 由 Nginx 统一压缩；反代中 `proxy_set_header Accept-Encoding ""` 清空上游压缩以避免双重 gzip |
| `map $http_upgrade $connection_upgrade` | 默认 `upgrade`，空为 `close` | WebSocket 必需 |
| 80 server | `/.well-known/acme-challenge/` 保留；其余 301 到 HTTPS | 支持 Let's Encrypt HTTP-01；若不用可保留 |
| 443 server | `listen 443 ssl http2`（新版按注释改 `http2 on;`）；TLS 1.2/1.3；安全套件；session cache | TLS 终止与 HTTP/2 |
| 证书 | `/etc/nginx/ssl/<域名>/fullchain.pem` / `privkey.pem` | 域名必须匹配；私钥权限 600 |
| 安全头 | `X-Content-Type-Options: nosniff`、`X-Frame-Options: SAMEORIGIN`、`Referrer-Policy` | 确认全站 HTTPS 稳定后再启用 HSTS（模板默认注释） |
| `client_max_body_size` | `128k` | Node 自身限制 64KB，此处留余量 |
| 欢迎页 | `location = /welcome.html` alias 到部署目录；`location = /welcome` 302 | 欢迎页由 Nginx 直接返回；根路径仍反代游戏入口 |
| 屏蔽路径 | 精确 `= /server.js` 404；正则 `^/(data\|dep\|test\|\.git\|\.gitnexus\|\.claude)(/\|$)` 404；`^/(README\|ARCHITECTURE\|AGENTS\|CLAUDE)\.md$` 404 | 防止源码/数据/测试/文档/版本库泄露；注意 `= /welcome.html` 优先于正则 `/dep` |
| 反向代理 | `proxy_pass http://127.0.0.1:8080`；`proxy_http_version 1.1`；透传 `Host/X-Real-IP/X-Forwarded-For/X-Forwarded-Proto/Upgrade/Connection` | WebSocket 握手必需；缺 `Upgrade`/`Connection` 会导致 WSS 失败 |
| 超时 | `proxy_read_timeout 3600s`、`proxy_send_timeout 3600s`、`proxy_connect_timeout 5s` | 读超时必须大于心跳周期（默认 25s），避免长局被断开 |
| 缓冲 | `proxy_buffering off` | 保证 WS/快照及时透传 |
| 日志 | `access_log /var/log/nginx/access.log`、`error_log /var/log/nginx/error.log warn` | 配合 logrotate；排查时先查 error.log |

> 若把配置放入 `/etc/nginx/conf.d/tractor-poker.conf`，按模板注释只保留 `map` 与 `server` 块，不要重复 `events/http` 等主配置结构。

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
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

- 若 `node` 不在 `/usr/bin/node`，用 `command -v node` 查到绝对路径后修改 `ExecStart`。
- 可按需追加 `LimitNOFILE=8192` 等；`PrivateTmp=true` 仅影响服务临时目录，不影响 `/var/lib/tractor-poker/data`。
- 修改单元后必须 `systemctl daemon-reload`。
- 日志通过 `journalctl -u tractor-poker` 查看；Node 的 console 输出由 systemd 收集。

---

## 5. 首次部署步骤

### 5.1 部署前准备

1. 完成域名解析（A/AAAA 记录指向服务器公网 IP），确认 ICP 备案状态符合要求。
2. 阿里云安全组/系统防火墙仅开放 80/443 与受限来源 SSH；**不要放行 8080**。
3. 准备 TLS 证书（阿里云下载 Nginx 格式，或准备 Let's Encrypt 流程）。
4. 准备代码包（推荐 `git clone` 或 `rsync` 排除 `.git/`、`data/`、测试临时文件）；确认 `node -v` 为 20 LTS+。
5. 规划 `SS_DATA` 目录与备份策略；确认磁盘容量。
6. 替换 `dep/welcome.html` 页脚 ICP 备案号与公安备案号为真实值（如已取得）；核对品牌文案“主题 / topic / 中文寓意”和双升扑克入口。

### 5.2 安装与启动 Node 服务

```bash
# 1) 创建用户与目录（若未创建）
sudo useradd --system --home-dir /opt/tractor-poker --shell /usr/sbin/nologin tractor || true
sudo mkdir -p /opt/tractor-poker /var/lib/tractor-poker/data

# 2) 同步代码（示例：从当前目录 rsync，排除了版本库与本地数据）
sudo rsync -a --delete --exclude='.git' --exclude='data' ./ /opt/tractor-poker/
sudo chown -R tractor:tractor /opt/tractor-poker /var/lib/tractor-poker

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

```bash
# 1) 备份现有配置后按需放置模板：
#    完整配置：/etc/nginx/nginx.conf（或按发行版主配置路径）
#    或只保留 map + server 块到 /etc/nginx/conf.d/tractor-poker.conf
sudo cp dep/nginx.conf /etc/nginx/conf.d/tractor-poker.conf   # 若主配置已 include conf.d
# 注意：conf.d 方式仅复制模板中 http {} 内的 map 与 server 块，并删除顶层 user/events/http 等指令

# 2) 替换占位（域名、证书路径、项目目录、Nginx 用户）
sudo sed -i 's/poker.example.com/你的域名/g' /etc/nginx/conf.d/tractor-poker.conf
# 手动确认 ssl_certificate / ssl_certificate_key / alias 路径
sudo nano /etc/nginx/conf.d/tractor-poker.conf

# 3) 配置检查与重载
sudo nginx -t
sudo systemctl reload nginx
```

> 直接使用完整模板时注意 `user nginx;` 与 `/etc/nginx/conf.d/` 主配置 include 是否冲突；不确定时优先按“保留主配置，添加 conf.d map+server 片段”的方式。

### 5.4 TLS 证书

- **阿里云证书**：在“数字证书管理服务”申请/下载 Nginx 格式（通常 `fullchain.pem` + `privkey.pem`），放到 `/etc/nginx/ssl/<域名>/`，目录 700、私钥 600；配置 `ssl_certificate` 与 `ssl_certificate_key` 后 `nginx -t && systemctl reload nginx`。
- **Let's Encrypt**：可用 `certbot --nginx -d <域名>` 自动签发并配置续期；模板已保留 80 端口 `/.well-known/acme-challenge/` 以便 webroot 验证。
- 证书续期后重载：`sudo nginx -t && sudo systemctl reload nginx`；定期检查到期时间（见第 13 节）。

### 5.5 欢迎页与域名根路径

- `https://<域名>/welcome.html` 由 Nginx 直接返回 `dep/welcome.html`；`/welcome` 302 到 `/welcome.html`。
- 游戏本体仍在 `https://<域名>/`（反代 Node）。如希望根路径先显示欢迎页，可按模板注释把 `location /` 改为跳转 `/welcome.html` 或 alias，但会影响游戏入口路径，需同步验证。
- 正式上线前替换页脚占位备案号，并确认页脚链接可访问。

---

## 6. 上线验证清单

首次部署/重大发布后逐项执行并记录结果：

- [ ] `systemctl status tractor-poker` active；`journalctl -u tractor-poker -n 50` 无错误。
- [ ] `curl -i http://127.0.0.1:8080/api/rooms` 200 JSON。
- [ ] `nginx -t` 通过，reload 成功；`curl -I http://<域名>/` 返回 301/302 到 HTTPS。
- [ ] `curl -I https://<域名>/` 200；`/css/style.css`、`/js/engine.js` 200 且缓存头正常。
- [ ] `https://<域名>/welcome.html` 显示主题页；`/welcome` 302；页脚备案号已替换。
- [ ] `curl -I https://<域名>/server.js`、`/README.md`、`/test/server.js`、`/.git/config`、`/data/` 全部 404。
- [ ] 外网访问 `http://<公网IP>:8080/api/rooms` 超时/拒绝（8080 未暴露）。
- [ ] 浏览器打开 HTTPS，顶栏“联网”开桌；DevTools → Network → WS `/api/stream?...` 为 `wss://` 且 101。
- [ ] 两名真人/机器人开局完成一局；`SS_DATA/<房间名>/round-001.json` 生成；`/api/records?code=...` 可读；`/api/record` 字段完整。
- [ ] 断网/刷新页面：缓存首屏、自动重连、断线宽限后接管、同名回来恢复；无控制台错误。
- [ ] `systemctl restart tractor-poker` 后历史记录仍可查询；活跃房间丢失符合预期并告知测试用户。
- [ ] 查看 Nginx access.log 确认不包含 `token=` 查询串。
- [ ] 执行备份脚本/命令，确认备份文件可列出且恢复演练可用；磁盘剩余空间充足。
- [ ] 运行测试套件（发布前环境）：6 套全部通过，`dom`/`online` 未 SKIP。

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

- **Node 日志**：输出到 stdout/stderr，由 systemd journal 保存。设置日志保留上限（如 `/etc/systemd/journald.conf` 的 `SystemMaxUse=500M`）并定期检查 `journalctl --disk-usage`。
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

```bash
# 1) 备份（见 8.2）
# 2) 取得新代码：git pull 或上传/解压发布包
cd /opt/tractor-poker
# 若使用 git：sudo -u tractor git fetch --all && sudo -u tractor git checkout <tag/commit> && sudo -u tractor git pull
# 若使用 rsync：将新版本 rsync 到 /opt/tractor-poker，排除 .git 与 data，并保持权限
git rev-parse HEAD > /tmp/tractor-poker-release-commit.txt   # 记录版本（按实际路径）

# 3) 语法与权限检查
sudo -u tractor node --check /opt/tractor-poker/server.js
sudo chown -R tractor:tractor /opt/tractor-poker
sudo -u tractor test -r /opt/tractor-poker/server.js

# 4) 重启服务（会丢失当前内存房间）
sudo systemctl restart tractor-poker
sudo systemctl status tractor-poker --no-pager

# 5) 若改动涉及 Nginx/欢迎页
sudo nginx -t && sudo systemctl reload nginx
```

> 仅修改 `dep/welcome.html` 或 Nginx 配置且未改 Node 代码时，通常只需 reload Nginx（但若 `welcome.html` 通过 alias 直接读取，刷新即可生效）。任何修改 `server.js`/`js/` 静态资源/共享模块的发布，都需要考虑客户端缓存（静态带 ETag no-cache；入口 no-store，刷新可拿到新版）与 Node 重启。

### 9.3 发布后验证与回滚

**发布后验证**：执行第 6 节关键项：服务状态、`/api/rooms`、HTTPS、WSS 101、开桌/开局/落盘/记录读取、欢迎页、敏感路径 404、日志无异常。

**回滚触发**：核心对局不可用、快照/安全异常、记录损坏、WSS 大面积失败、严重性能回退。

```bash
# 1) 切回上一版本代码（以 git 为例）
cd /opt/tractor-poker
sudo -u tractor git checkout <上一版本 commit/tag>
sudo -u tractor node --check server.js
sudo chown -R tractor:tractor /opt/tractor-poker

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

- 仅启用 TLS 1.2/1.3；私钥权限 600、目录 700；证书到期前续期并 reload。
- 全站 HTTPS 稳定后再考虑启用 HSTS；启用前确认所有子域/链接均支持 HTTPS。
- 客户端 `net.js` 在 HTTPS 页面自动使用 `wss://`；不要向用户提供 HTTP 游戏入口（Nginx 301 跳转）。

### 10.3 应用层安全要点

| 风险 | 运维措施 | 代码/配置现状 |
| --- | --- | --- |
| 源码/数据/测试文件泄露 | Nginx 屏蔽 `server.js`、`data/dep/test/.git/.gitnexus/.claude` 与说明文档；部署目录不放证书/备份；`SS_DATA` 放 Web 根外 | 已提供 Nginx 模板；Node 自身仅做根目录路径穿越防护，直连 Node 时仍可访问项目内文件，因此生产务必经 Nginx 并隐藏 8080 |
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
# 检查数据目录权限
namei -l /var/lib/tractor-poker/data
# 检查证书私钥权限
sudo ls -l /etc/nginx/ssl/<域名>/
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

- 检查：`echo | openssl s_client -servername <域名> -connect <域名>:443 2>/dev/null | openssl x509 -noout -dates`。
- 续期：阿里云证书重新下载替换并 reload；或 `certbot renew --dry-run` 验证后 `certbot renew`。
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
| 每月 | 恢复演练（抽取备份到临时目录验证可读）；系统/Node/Nginx 安全更新评估；检查 `SS_DATA` 增长与归档；复核欢迎页备案号/链接/品牌文案；运行一次完整测试或预发回归 |
| 每季度 | 容量与性能评估（必要时压测）；证书/域名/备案信息复核；安全加固检查（8080 暴露、敏感路径、日志脱敏）；备份保留策略复核 |
| 每次发布 | 执行第 9 节发布前检查、测试套件、备份、发布后第 6 节验证；记录版本与变更 |
| 故障后 | 保留日志、复盘根因、补充监控/测试/运维手册；S1/S2 缺陷跟踪闭环 |

### 13.2 上线前最终检查表

- [ ] 域名解析、ICP 备案/公安备案信息已确认；`dep/welcome.html` 占位备案号已替换，品牌文案为“主题 / topic / 中文寓意”。
- [ ] 安全组/系统防火墙仅放行 80/443 与受限 SSH；8080 公网不可达。
- [ ] `node -v` ≥ 20 LTS；`server.js` 零 npm 依赖可直接运行；`SS_DATA` 在 Web 根外且 `tractor` 用户可写。
- [ ] systemd 单元已配置环境变量并启用开机自启；`systemctl status` 正常。
- [ ] Nginx 配置已替换域名/证书/路径/用户；`nginx -t` 通过；模板中的敏感路径屏蔽、日志去查询串、Upgrade 头、超时、gzip 均保留。
- [ ] TLS 证书有效、自动续期（如使用 Let's Encrypt）已配置/演练；HTTP 自动跳转 HTTPS。
- [ ] 欢迎页 `/welcome.html` 与游戏入口 `/` 均可访问；`/welcome` 跳转正常。
- [ ] 6 套自动化测试在发布前全部通过（`dom`/`online` 未 SKIP）；基线无失败。
- [ ] 上线验证清单（第 6 节）逐项通过并留存记录。
- [ ] 备份任务已启用并可恢复；日志轮转与监控告警已配置。
- [ ] 回滚版本/备份可用；发布窗口与玩家通知已完成（若涉及重启）。
- [ ] 工作区/发布包不含证书私钥、真实玩家数据、临时测试文件；仓库许可与文档链接正确。

---

*本文档中的主机路径、域名、证书与命令示例需按实际环境调整；若变更 `SS_*` 环境变量、部署结构、记录格式或 Nginx 模板，请同步更新本文档与 [`TEST_PLAN.md`](./TEST_PLAN.md) 的部署验收项。*
"})
