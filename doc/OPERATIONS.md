# 双升扑克（tractor-poker）运维方案

| 项目 | 内容 |
| --- | --- |
| 文档编号 | SS-OPS-001 |
| 版本 | v2.3 |
| 编制日期 | 2026-12-30 |
| 对应代码基线 | `main` 分支当前实现（2026-12-30） |
| 适用系统 | `tractor-poker` Web 版双升扑克（静态前端 + 零依赖 Node.js 在线服务） |
| 相关文档 | [`REQUIREMENTS.md`](./REQUIREMENTS.md)、[`USER_GUIDE.md`](./USER_GUIDE.md)、[`DETAILED_DESIGN.md`](./DETAILED_DESIGN.md)、[`TEST_PLAN.md`](./TEST_PLAN.md)、[`ARCHITECTURE.md`](./ARCHITECTURE.md)、[`ADR 索引`](./adr/README.md)、[`../README.md`](../README.md) |

> 本文档供部署、值守、发布与故障处理人员使用。系统默认以单 Node.js 进程运行在线房间，使用 Nginx 提供 HTTPS/WSS 与静态欢迎页；活跃房间只在内存中，单局记录以 JSON 文件落盘。部署配置正交拆分为 `DEPLOY_ENV` / `RUNTIME_MODE` / `SITE_MODE` / `TLS_MODE`，所有模式共享同一份 Nginx 模板与验收语义；所有路径、域名、IP、证书、用户名为示例（`<TEST_HOST>`、`203.0.113.x`、`example.com`），执行前请按实际环境替换。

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
| Nginx | 公网入口（system 默认 80/443；user 默认 8080/8443） | 统一模板渲染：single/split 均保证站点主域名 `/` 直接返回 `dep/welcome.html`；TLS 终止、HTTP/2、HTTP→HTTPS、`/play/poker` 跳转、游戏 `/api/*` 与 `/api/stream` WebSocket 反向代理、敏感路径 404、日志去查询串 | 证书与 SAN、配置语法与模板 hash、Upgrade 头、超时、日志脱敏、端口/权限模式 |
| Node.js `server.js` | system 默认 `127.0.0.1:8080`；user 默认 `127.0.0.1:18080`（`HOST` 环境变量可配，默认仅本机） | 游戏静态资源（含 gzip/ETag）、REST API、WebSocket 升级与广播、内存房间注册表、每 10 分钟回收闲置房间 | 进程存活、内存/CPU、事件循环、记录目录磁盘、日志 |
| `SS_DATA` 记录目录 | `/var/lib/tractor-poker/data`（建议 Web 根目录外） | 每房间每局落盘 `round-NNN.json` | 磁盘容量、权限、备份与恢复、损坏文件 |
| 浏览器客户端 | 用户设备 | 单机/双人同屏/在线对局、本地设置、会话与快照缓存、首屏健康游戏忠告 | 兼容性、HTTPS/WSS、移动端布局、缓存清理、健康遮罩是否按预期 2 秒消失 |
| `dep/welcome.html` | 门户 Nginx 静态返回 | 主题/品牌欢迎页与 `.slide` 卡片入口，双升扑克 CTA 为 `/play/poker` | 备案号占位替换、响应式、品牌文案、域名无关链接 |
| `js/health-notice.js` + `css/health-notice.css` | 游戏前端公共组件 | 静态遮罩位于 `body` 最前；每次打开/刷新/BFCache 恢复先展示 2 秒并拦截真实输入 | 独立于 Nginx/Lua；不使用 cookie/Storage；不延迟游戏 `init()` |

### 1.2 关键运行特性（运维必知）

- **零运行时 npm 依赖**：服务端仅用 Node.js 内置模块；不需要 `npm install`/构建步骤；根 `package.json` 仅用于开发/测试脚本与 `devDependencies`（`jsdom`、`@playwright/test`），不随运行时使用。
- **活跃房间仅内存**：`rooms` Map 与令牌/连接均在 Node 进程内。**重启 Node 会丢失所有在线房间与当前牌局**；磁盘历史记录保留，玩家需重新开桌/加入。
- **房间回收**：每 10 分钟扫描；房间无任何在线连接（`connected` 令牌）且最后活动超过 30 分钟时回收并关闭残留 WebSocket（close code 1001）。
- **单局落盘**：每局结束同步写 `SS_DATA/<房间名>/round-NNN.json`；写失败只记日志，不回滚牌局，不影响进程。
- **无账号体系**：令牌在客户端 `sessionStorage` 与 WS 查询参数中；`/api/records`、`/api/record` 仅凭房间名读取；`/api/rooms` 公开房间摘要。不要向记录写入敏感数据。
- **规则变体**：不支持甩牌、严格拖拉机逐对匹配等；变更规则需同步发版与回归测试。

### 1.3 运维范围

本文档覆盖四种正交配置组合：`DEPLOY_ENV=production|test`、`RUNTIME_MODE=system|user`、`SITE_MODE=single|split`、`TLS_MODE=selfsigned|letsencrypt|manual`。system 模式由 root 仅在首次初始化/配置或模板变更时提权（`dep/ecs-root-setup.sh`），日常由普通用户 `ecs-user` 通过受限免密 sudo 控制服务（`dep/ecs-user-deploy.sh`）；user 模式全程普通用户（`dep/ecs-only-user-deploy.sh`），用户态 Nginx/Node、高端口、`$HOME/tractor-poker-runtime`，禁止 root/sudo/apt/系统 systemd。本文档覆盖环境准备、首次部署、Nginx/systemd/用户态进程与证书、配置、上线验证、监控、备份恢复、发布回滚、安全加固、容量参考、常见故障处理与例行检查。

不覆盖：阿里云账号计费与安全组产品内部操作细节、企业统一监控平台接入、应用级账号/支付等未实现功能。

---

## 2. 部署拓扑与环境要求

### 2.1 生产拓扑

所有模式共享路由语义：**主域名/门户域名 `/` 永远直接内部重写返回 `welcome.html`（200）**，`/welcome` 302 到 `/welcome.html`；`welcome.html` 中双升扑克入口固定为域名无关路径 `/play/poker`，由 Nginx 按拓扑决定目标。

```text
用户浏览器（桌面/手机）
  ├─ 双域名 split：门户 apex + www.<apex>
  │    / -> /welcome.html (200); /welcome -> 302 /welcome.html;
  │    /play/poker -> 302 https://<GAME_DOMAIN>/; /img/favicon.png 200；其余 404
  └─ 双域名 split：游戏子域名 https://<GAME_DOMAIN>/
       / 游戏；/api/*、/api/stream WS 反代 Node；敏感路径 404
  或 单域名 single：https://<PUBLIC_HOST>/
       /、/welcome.html 欢迎页；/welcome -> 302 /welcome.html；
       /play/poker 与 /poker -> 302 <GAME_BASE_PATH>（默认 /poker/）；
       <GAME_BASE_PATH> 反代 Node /；根 /api/ 反代 Node（兼容 js/net.js 绝对 API/WS 路径）；
       根与游戏前缀下敏感路径 404
        ▼
安全组 / 防火墙
  · system：仅放行 80/443（或自定义 HTTP_PORT/HTTPS_PORT）与受限 SSH；Node 端口不对公网开放
  · user：放行所选高端口（默认 8080/8443，均须 >=1024）与受限 SSH；禁止 root/系统 systemd
        ▼
Nginx（唯一模板 dep/nginx.conf.tmpl，由 lib/nginx-render.sh 渲染为主配置）
  · system：系统 Nginx，/etc/nginx/nginx.conf，由 root 初始化；worker 用户按发行版调整
  · user：$HOME/tractor-poker-runtime/nginx 软件 + runtime/conf/nginx.conf，普通用户进程，日志/临时目录均在 $HOME/tractor-poker-runtime
  · TLS：single 独立证书；split 默认合并 SAN 证书（SSL_DIR），PORTAL_CERT_DIR != GAME_CERT_DIR 时分别维护门户/游戏证书
        ▼ 本机回环（NODE_HOST 默认 127.0.0.1）
Node.js server.js
  · system：systemd tractor-poker.service，用户 tractor；PORT 默认 8080；SS_DATA=/var/lib/tractor-poker/data
  · user：runtime/bin/start-all.sh 与 @reboot crontab 回退，普通用户进程；PORT 默认 18080；SS_DATA=$HOME/tractor-poker-runtime/data
  · 游戏首屏静态健康忠告遮罩 + js/health-notice.js 公共组件
  · 内存 rooms/streams；每局同步写 JSON 记录
        ▼
SS_DATA/<房间名>/round-NNN.json（持久化磁盘，位于 Web 根外）
```

> `GAME_BASE_PATH` 默认 `/poker/`，single 模式下可为自定义值（如 `/game/`），但不得占用保留前缀 `/api/`、`/welcome`、`/play` 或根 `/`；split 模式下该配置保留但不参与路由。Node 绑定地址由 `HOST` 环境变量（默认 `127.0.0.1`）控制，对应 `deploy.conf` 的 `NODE_HOST`。

### 2.2 环境要求

| 项 | 要求/建议 |
| --- | --- |
| 操作系统 | 主流 Linux 发行版（Alibaba Cloud Linux / CentOS / Ubuntu / Debian）；官方推荐 Ubuntu 22.04 64 位 2 核 2GB ECS |
| Node.js | **20 LTS 或更高**；初始基线 `v26.15.1`（官方 `node-v26.15.1-linux-x64.tar.xz`），`latest-stable` 由源码准备脚本解析最新 LTS；user 模式可使用运行时安装或已有的 >=20 Node |
| Nginx | 支持 WebSocket、HTTP/2；初始基线 `1.30.9`（静态 OpenSSL `4.1.1`、PCRE2 `10.50` JIT、zlib `1.4`），实际版本由 `source-manifest.env` 锁定；模板按版本自动选择 `http2 on;`（>=1.25.1）或 `listen ... http2` |
| 进程管理 | system 模式使用系统 systemd（`tractor-poker.service`、nginx）；user 模式绝不调用系统服务管理器/包管理器，使用用户态 Nginx/Node + `$HOME/tractor-poker-runtime/bin/{start,stop,restart,reload,status}-*.sh` 与用户 `crontab @reboot` 回退 |
| 证书 | `dep/tls-cert.sh` 统一签发/续期/部署/状态（root 执行）。单域名独立证书；多域名默认合并 SAN 证书，支持 Webroot/HTTP-01、DNS 插件（如通配符 DNS-01）与 manual hooks；不采用 `certbot --nginx` 自动改配置。测试默认自签；生产默认严格校验，system production 默认 `letsencrypt`，user production 默认 `manual`；production 自签需显式 `--allow-selfsigned` |
| 域名/备案 | production 禁止 IP 主机名；split 门户 apex/www 与游戏子域名解析到服务器；test 允许单域名 IP + 自签，split 测试用测试域名 + curl `--resolve`/hosts；中国大陆地域需 ICP 备案；欢迎页备案号上线前替换 |
| 服务器规格参考 | 2 核 2GB 可用于小规模试运行/低并发，建议约 200–400 长连接并实测（见第 11、14 章）；保守试运行可选 2 vCPU/4GB；约 2000 并发单进程目标 4 vCPU/8GB、100GB 级 ESSD |
| 网络 | system 默认仅放行 80/443 与受限 SSH；user 按 HTTPS 端口（默认 8080/8443）放行；Node 监听端口始终不对公网开放；脚本不启用 ufw 以免误断 SSH |
| 时钟 | 建议启用 NTP/chrony，避免定主倒计时/心跳/备份时间漂移 |
| 磁盘 | `SS_DATA` 独立持久化并监控剩余空间；每局记录约十余 KB 量级；user 模式全部运行数据在 `$HOME/tractor-poker-runtime` |

### 2.3 运行用户与目录约定

**system 模式**（root 初始化 + `ecs-user` 日常发布）：

| 路径 | 用途 | 所有者/权限建议 |
| --- | --- | --- |
| `/opt/tractor-poker/` | 代码部署目录（静态资源、JS、server.js、dep） | `ecs-user:tractor`，目录 755 / 文件 644 |
| `/var/lib/tractor-poker/data/` | `SS_DATA` 记录根目录 | `tractor:tractor`，750 |
| `/etc/tractor-poker/deploy.conf` | 唯一部署配置（不含密钥；新 schema 见 4.4） | `root:root` 644 |
| `/etc/tractor-poker/tls/lineages/*.conf` | `tls-cert.sh` 证书登记（域名、认证方式、路径等；DNS 凭据只存路径） | `root:root` 600/目录 700 |
| `/etc/sudoers.d/tractor-poker-deploy` | 受限 sudoers：允许 `ecs-user` 对 `tractor-poker` 执行 start/restart/stop/status/is-active | `root:root` 440 |
| `/home/ecs-user/tractor-poker-backups/` | `ecs-user` 代码发布备份（保留最近 5 份） | `ecs-user:ecs-user` 750 |
| `/etc/systemd/system/tractor-poker.service` | systemd 单元 | `root:root` 644 |
| `/etc/nginx/nginx.conf` | Nginx 完整主配置（由 `nginx.conf.tmpl` 渲染并备份原配置为 `.bak`） | `root:root` 644 |
| `/etc/nginx/ssl/<host 或 portal-apex>/fullchain.pem`、`privkey.pem` | single：`<PUBLIC_HOST>`；split 共享：`<portal-apex>`；split 分目录：自定义 `PORTAL_CERT_DIR`/`GAME_CERT_DIR` | 目录 700、私钥 600、证书 644（部署时原子替换并保留 `.prev`） |
| `/usr/local/lib/tractor-poker-tls/` | `tls-cert.sh` 安装的自身与公共库副本 | `root:root` |
| `/etc/letsencrypt/renewal-hooks/deploy/tractor-poker` | certbot 续期后调用 `tls-cert.sh deploy-hook` | root 可执行 |
| `/var/www/html/.well-known/acme-challenge/` | ACME HTTP-01 默认 webroot | 可写校验目录 |
| `/var/log/nginx/`、`journalctl` | Nginx 与 Node 日志 | Nginx/logrotate、journald 管理 |

**user 模式**（全程普通用户，禁止 root/sudo/apt/系统 systemd）：

| 路径 | 用途 | 权限建议 |
| --- | --- | --- |
| `$HOME/tractor-poker-runtime/` | 运行时根（`RUNTIME_ROOT`） | 普通用户所有，700 |
| `.../app/` | 应用代码部署目录（`APP_DIR`） | 普通用户可写，Nginx/Node 只读 |
| `.../data/` | `SS_DATA` 记录目录 | 普通用户 700，Web 根外 |
| `.../logs/`、`.../run/`、`.../tmp/` | 用户态 Nginx/Node 日志、PID/配置戳、临时目录 | 700 |
| `.../conf/nginx.conf`、`.../bin/runtime-env.sh` | 渲染后的 Nginx 主配置与运行环境脚本 | 600/700 |
| `.../conf/deploy.conf` | user 模式配置（字段与 system 相同，但不含 `NGINX_TEMPLATE_SHA256`，`DEPLOY_USER` 为当前用户） | 600 |
| `.../ssl/` | 自签/手动证书目录（默认 `.../ssl/<host 或 portal-apex>/`） | 目录 700、私钥 600 |
| `.../backups/`（固定） | 代码发布备份（保留最近 5 份） | 700 |
| `.../node/`、`.../nginx/`、`.../src/` | 用户态 Node/Nginx 软件与源码构建目录 | 700 |
| `.../bin/{start,stop,restart,reload,status}-*.sh` | 用户态进程控制脚本（不调用 systemctl/apt/sudo） | 700 |

> user 模式 CLI 明确拒绝自定义 `--repo-dir/--data-dir/--backup-dir/--ssl-dir/--portal-cert-dir/--game-cert-dir/--service-name`，固定使用 `$HOME/tractor-poker-runtime` 与用户态进程脚本。`deploy.conf` 与证书不入库。

## 3. 目录、账号与权限

### 3.1 系统账号

system 模式推荐由 `dep/ecs-root-setup.sh` 一次创建（见第 14 章），等价的手工要点如下（user 模式不创建任何系统账号/目录，全部在目标用户 `$HOME/tractor-poker-runtime` 下运行）：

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
- `tractor` 用户无登录 shell、无可用密码；`ecs-user` 为普通用户，仅通过受限免密 sudoers 控制 `tractor-poker` 服务启停/状态（不授予 root shell、编辑系统配置或操作其他服务）。root 仅首次初始化/配置或模板 hash 变化时执行，配置匹配时 local 脚本自动跳过 root 步骤，日常发布无需 root 密码。
- Nginx 在 Ubuntu 22.04 以 `www-data` 运行（脚本由模板 `user nginx;` 自动替换为 `user www-data;`）。
- `welcome.html` 与 `/img/favicon.png` 通过 Nginx `alias` 读取，主域名/门户域名 `/` 始终内部重写返回 `welcome.html`（200）；游戏路由由 Node 读取前端文件与健康忠告静态资源。user 模式同等路径改为 `$HOME/tractor-poker-runtime/app/dep/welcome.html` 等。

### 3.2 代码部署内容

必须部署的内容：

- `index.html`、`css/`（含 `health-notice.css`）、`js/`（含 `health-notice.js`）、`img/`（前端静态资源）
- `server.js`（Node 服务，支持 `HOST` 环境变量，默认 `127.0.0.1`）
- `dep/welcome.html`（主域名/门户欢迎页）
- `dep/nginx.conf.tmpl`（唯一统一模板，包含 `# @@IF:SINGLE@@`/`# @@IF:SPLIT@@` 条件块与 `@@KEY@@` 占位符）
- `dep/lib/{common.sh,nginx-render.sh,source.sh,verify.sh}`
- `dep/ecs-root-setup.sh`、`dep/ecs-user-deploy.sh`（system 分权初始化与发布）
- `dep/ecs-only-user-deploy.sh`（user 全流程）
- `dep/local-user-source.sh`（操作机源码准备与 `source-manifest.env` 生成）
- `dep/local-user-deploy.sh`（操作机校验/上传/分派驱动）
- `dep/tls-cert.sh`（root 证书工具）

可选：`README.md` 等文件可保留（Nginx 已屏蔽）。system 的 `dep/ecs-user-deploy.sh` 默认用 `rsync --delete` 同步并排除 `.git/`、`.gitnexus/`、`.claude/`、`.opencode/`、`data/`、`test/`、`doc/`、`e2e/`、`package.json`、`package-lock.json`、`playwright.config.js`、`opencode.json`，只保留运行所需代码与 `dep/`；user 模式同步策略相同并额外安装 Node/Nginx 运行时。**不要部署** `.git/`、真实证书私钥、备份文件、测试临时数据；`deploy.conf` 与证书不入库。旧 `dep/nginx.conf`、`dep/nginx.single.conf`、`--domain` 参数与旧 `deploy.conf` 自动推断已删除，不兼容。

---

## 4. 配置参数清单

### 4.1 Node 环境变量

在 systemd 单元或启动环境中设置；修改后需 `systemctl restart tractor-poker`。

| 变量 | 默认值 | 说明 | 运维建议 |
| --- | --- | --- | --- |
| `HOST` | `127.0.0.1` | HTTP/WS 监听地址（由部署配置 `NODE_HOST` 传入） | 默认仅本机；不要直接暴露公网 |
| `PORT` | `8080`（system）/ `18080`（user） | HTTP/WS 监听端口 | 与 `deploy.conf` 的 `NODE_PORT` 和 Nginx `proxy_pass` 一致；user 模式端口须 >=1024 |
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

### 4.2 Nginx 关键配置（统一模板 `dep/nginx.conf.tmpl`）

所有模式渲染同一模板，`dep/lib/nginx-render.sh` 根据配置替换占位符并展开 `# @@IF:SINGLE@@` / `# @@IF:SPLIT@@` 条件块，输出完整主配置。system 模式由 `ecs-root-setup.sh` 写入 `/etc/nginx/nginx.conf`（原配置备份 `.bak`）；user 模式由 `ecs-only-user-deploy.sh` 写入 `$HOME/tractor-poker-runtime/conf/nginx.conf` 并记录已应用配置 hash stamp（语法失败不更新 stamp，修复后下次部署自动 reload）。

| 配置项 | 统一模板值/做法 | 作用/注意 |
| --- | --- | --- |
| `user` | system 按本机 Nginx worker 用户替换（Ubuntu `www-data`）；user 模式空/不启用 root 指令 | user 模式完全以普通用户运行 |
| `worker_processes` / `worker_connections` / `worker_rlimit_nofile` | `auto` / `4096` / `8192` | 长连接多时检查系统 `ulimit -n` |
| `server_tokens` | `off` | 不暴露 Nginx 版本 |
| `log_format main_no_query` | 只记录 `$request_method $uri $server_protocol`，不记 `$args` | **防止 `/api/stream?...&token=` 令牌进入访问日志** |
| `gzip` | `on`，`gzip_min_length 1024`，文本/JS/JSON/SVG 等 | 由 Nginx 统一压缩；反代清空上游 `Accept-Encoding` 避免双重 gzip |
| `map $http_upgrade $connection_upgrade` | 默认 `upgrade`，空为 `close` | WebSocket 必需 |
| HTTP server（80 或 user 8080） | `server_name` 覆盖 `PUBLIC_HOSTS`（single 为 `PUBLIC_HOST`；split 为门户 apex/www + 游戏子域名）；保留 `/.well-known/acme-challenge/` 指向 `ACME_ROOT`；其余 301 到 `https://<host><https端口后缀>$request_uri` | 支持 HTTP-01；HTTPS 跳转验收精确检查 `Location` 为 `https://<host><端口后缀>/` |
| HTTPS 主域名/门户 server | single：`server_name PUBLIC_HOST`，主域名 `/`；split：`server_name PORTAL_HOSTS`（强制包含 apex 与 `www.<apex>`），共享或门户证书 | single：`/`、`/welcome.html` 展示欢迎页，`/welcome` 302 `/welcome.html`，`/play/poker` 与无尾斜杠 `<game-base>` 302 到 `GAME_BASE_PATH`，`<GAME_BASE_PATH>` 反代 Node `/`，根 `/api/` 反代 Node，根与游戏前缀敏感路径 404；split：主域名/门户 `/`、`/welcome.html` 欢迎页，`/welcome` 302，`/play/poker` 302 `https://<GAME_DOMAIN>/`，`/img/favicon.png` 200，其余路径（含 `/api/`）默认 404 |
| HTTPS 游戏 server（仅 split） | `server_name GAME_DOMAIN`；共享或游戏证书 | `/`、`/api/*`、`/api/stream` 反代 Node；敏感路径（`/welcome.html`、`/welcome`、`/server.js(/\|$)`、`/(data\|dep\|test\|doc\|\.git\|\.gitnexus\|\.claude)(/\|$)`、说明文档、隐藏目录等）404；健康忠告由前端组件实现，不在 Nginx 注入 |
| 欢迎页 | 主域名/门户 `/` 内部 `rewrite ^ /welcome.html last`，`= /welcome.html` alias `dep/welcome.html` | 所有模式 `/` 始终直接返回欢迎页 200；`/welcome` 302 `/welcome.html`；CTA 固定 `/play/poker` |
| 证书 | `ssl_certificate ${PORTAL_CERT_DIR 或 SINGLE 证书目录}/fullchain.pem`、`ssl_certificate_key .../privkey.pem`；split 游戏 server 用 `GAME_CERT_DIR`（默认同 `PORTAL_CERT_DIR`/`SSL_DIR`） | 单域名独立证书；多域名默认合并 SAN 证书；目录不同则分离证书；私钥 600 |
| 安全头 | `X-Content-Type-Options: nosniff`、`X-Frame-Options: SAMEORIGIN`、`Referrer-Policy` | 全站 HTTPS 稳定后再启用 HSTS（模板注释） |
| `client_max_body_size` | `128k` | Node 自身限制 64KB，留余量 |
| 反向代理 | `proxy_pass http://<NODE_HOST>:<NODE_PORT>`；HTTP/1.1；透传 `Host/X-Real-IP/X-Forwarded-For/X-Forwarded-Proto/Upgrade/Connection` | 缺 Upgrade/Connection 会导致 WSS 失败 |
| 超时/缓冲 | `proxy_read_timeout 3600s`、`proxy_send_timeout 3600s`、`proxy_connect_timeout 5s`；`proxy_buffering off` | 大于默认 25s 心跳，保证长连接/快照及时 |
| 日志 | system：`/var/log/nginx/*.log`；user：`$HOME/tractor-poker-runtime/logs/nginx-*.log` | 排查先看 error.log；配合 logrotate（user 需自行管理日志/轮转） |

> 模板渲染后视为完整主配置，不再复制到 `/etc/nginx/conf.d/`；手工修改模板后需通过部署脚本触发 root/user 重配，system 的 `NGINX_TEMPLATE_SHA256` 变化会自动纳入配置比对。禁止使用 `certbot --nginx` 自动改配置。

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
Environment=HOST=127.0.0.1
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
- user 模式不使用该 systemd 单元，而由 `$HOME/tractor-poker-runtime/bin/start-all.sh` 等用户态脚本启动 `HOST=127.0.0.1 PORT=18080` 的 Node 与用户态 Nginx，并通过幂等 `crontab @reboot` 回退开机；不调用 systemctl/apt/sudo。
- 新增配置字段见 4.4：`deploy.conf` 是唯一配置来源，所有脚本和 `tls-cert.sh` 均读取它。

### 4.4 `deploy.conf` 字段（唯一配置来源）

| 字段 | 说明 |
| --- | --- |
| `DEPLOY_ENV` | `production` / `test` |
| `RUNTIME_MODE` | `system` / `user` |
| `SITE_MODE` | `single` / `split` |
| `TLS_MODE` | `selfsigned` / `letsencrypt` / `manual` |
| `PORTAL_DOMAIN` | single 下等于 `PUBLIC_HOST`；split 为门户 apex（小写归一化） |
| `PORTAL_HOSTS` | single 下等于 `PUBLIC_HOST`；split 强制包含 apex 与 `www.<apex>` |
| `GAME_DOMAIN` | split 必填（小写归一化）；single 为空 |
| `PUBLIC_HOSTS` / `PUBLIC_HOST` | 所有对外主机名；single 下 `PUBLIC_HOST` 为主主机名，split 下为门户 apex |
| `GAME_BASE_PATH` | single 游戏挂载前缀，默认 `/poker/`，规范化为前导+尾随斜杠；split 保留但不参与路由 |
| `HTTP_PORT` / `HTTPS_PORT` / `NODE_HOST` / `NODE_PORT` | 监听端口与 Node 绑定地址；system 默认 80/443/127.0.0.1/8080；user 默认 8080/8443/127.0.0.1/18080，端口须 >=1024 |
| `APP_DIR` / `DATA_DIR` / `SERVICE_NAME` / `BACKUP_DIR` | 代码、数据、服务名、备份目录；user 模式固定运行时路径与服务名，不接受自定义 |
| `SSL_DIR` / `PORTAL_CERT_DIR` / `GAME_CERT_DIR` | 证书根与目标目录；默认两者同 `SSL_DIR`，不同时 split 分离维护门户/游戏证书 |
| `EMAIL` | Let's Encrypt 联系邮箱（可为空但签发前需提供） |
| `DEPLOY_USER`（仅 system） | 普通部署账号，默认 `ecs-user` |
| `NGINX_TEMPLATE_SHA256`（仅 system） | root 初始化写入的模板内容 hash；操作机/发布脚本纳入配置比对，模板变化自动触发 root 重配 |

---

## 5. 首次部署步骤

> **推荐路径**：在操作机先执行 `dep/local-user-source.sh --env <env> --version <initial|latest-stable>` 准备源码与 `source-manifest.env`，再执行 `dep/local-user-deploy.sh`（读取并校验同一清单），由脚本按四种正交配置分派目标机流程：system 模式由 root 运行 `dep/ecs-root-setup.sh` 完成系统/账号/swap/Node/systemd/Nginx/证书目录初始化，再由 `ecs-user` 运行 `dep/ecs-user-deploy.sh` 同步/备份/重启/探活；user 模式只由普通用户运行 `dep/ecs-only-user-deploy.sh` 完成首次初始化与后续部署，绝不触发 root/sudo。完整参数、时序与权限模型见第 14 章。以下 5.1–5.5 为手工部署/排障参考；若手工执行请保持与脚本一致的目录权限和统一模板渲染结果。

### 5.1 部署前准备

1. 选择配置：`DEPLOY_ENV`、`RUNTIME_MODE`、`SITE_MODE`、`TLS_MODE`；production 禁止 IP，test 单域名可用 IP；split 必须填门户域名与游戏子域名，门户 apex/www 会自动归一化覆盖。
2. 完成域名解析：split 将门户 apex（`example.com`）、`www.example.com`、游戏子域名（`poker.example.com`）解析到服务器；single 将主域名（或测试 IP）指向服务器；确认 ICP 备案状态符合要求。
3. 安全组/防火墙按模式放行：system 默认 80/443；user 默认 8080/8443（所有 user 端口须 >=1024）；**Node 监听端口始终不要对公网开放**。
4. 准备证书：测试默认自签；production system 默认 `letsencrypt`（可改用 `manual` 或显式 `--allow-selfsigned` 仅限临时联调）；user production 默认 `manual`（禁止 `letsencrypt`）。使用 `tls-cert.sh` 或手工放置正式 `fullchain.pem`/`privkey.pem`。
5. 准备源码与清单：运行 `dep/local-user-source.sh --env <production|test> --version <initial|latest-stable>`。test 默认使用 `../source/`（现有基线包 + 现场打包本地最新业务代码），production 默认输出独立目录 `../source-production/` 并从 GitHub/Node 官方站点获取；脚本生成统一的 `source-manifest.env`。确认业务包包含 `css/health-notice.css`、`js/health-notice.js`、`dep/nginx.conf.tmpl`、`dep/lib/` 与新部署脚本；旧模板与 `--domain` 不再可用。
6. 规划 `SS_DATA` 与备份：system 为 `/var/lib/tractor-poker/data` 与 `~/tractor-poker-backups`；user 为 `$HOME/tractor-poker-runtime/data` 与运行时备份目录；确认磁盘容量。
7. 替换 `dep/welcome.html` 页脚 ICP/公安备案号占位（如已取得）；核对双升扑克 CTA 固定为 `/play/poker`；所有模式主域名 `/` 均展示 `welcome.html`。

### 5.2 安装与启动 Node 服务

system 模式推荐直接使用 `ecs-root-setup.sh`；等价的 system 手工要点：

```bash
# 1) 创建用户与目录（user 模式不需要，全部在普通用户 HOME 下）
sudo groupadd --system tractor || true
sudo useradd --system --home-dir /opt/tractor-poker --no-create-home --shell /usr/sbin/nologin --gid tractor tractor || true
sudo useradd --create-home --shell /bin/bash ecs-user || true
sudo install -d -m 0755 -o ecs-user -g tractor /opt/tractor-poker
sudo install -d -m 0750 -o tractor -g tractor /var/lib/tractor-poker/data

# 2) 同步代码（排除版本库与本地数据；保持部署用户可写）
sudo rsync -a --delete --exclude='.git' --exclude='.gitnexus' --exclude='.claude' \
  --exclude='data' --exclude='test' --exclude='doc' ./ /opt/tractor-poker/
sudo chown -R ecs-user:tractor /opt/tractor-poker
sudo chmod -R u=rwX,go=rX /opt/tractor-poker
sudo chown -R tractor:tractor /var/lib/tractor-poker/data

# 3) 校验服务账号可读入口与可写数据目录
sudo -u tractor test -r /opt/tractor-poker/server.js && echo 'server.js readable'
sudo -u tractor test -w /var/lib/tractor-poker/data && echo 'data writable'
sudo -u tractor node --check /opt/tractor-poker/server.js

# 4) 安装 systemd 单元（先按 4.3 写入文件，含 HOST=127.0.0.1）
sudo systemctl daemon-reload
sudo systemctl enable --now tractor-poker
sudo systemctl status tractor-poker --no-pager

# 5) 本机探活
curl -i http://127.0.0.1:8080/api/rooms
```

期望：`systemctl status` 为 `active (running)`；`/api/rooms` 返回 `200` 与 `{\"rooms\":[...]}`；无权限错误。user 模式由 `ecs-only-user-deploy.sh` 生成 `$HOME/tractor-poker-runtime/bin/start-node.sh` 等脚本并启动用户态 Node（默认 `127.0.0.1:18080`），通过 `status.sh` 与 `curl -s http://127.0.0.1:18080/api/rooms` 探活，不使用 systemd/sudo。

### 5.3 安装与配置 Nginx

推荐通过 `dep/local-user-deploy.sh` 或目标机脚本自动渲染唯一模板 `dep/nginx.conf.tmpl`，不要手工 `sed` 旧占位模板；目标机源码目录应与六个包一起包含 `source-manifest.env`，远端脚本会优先按清单版本构建（无清单时才回退默认基线）：

```bash
# system 首次初始化/配置变更（root；由 local 脚本自动提权调用；--source-dir 下含 source-manifest.env）
bash dep/ecs-root-setup.sh --env production --site-mode split \
  --portal-domain example.com --game-domain poker.example.com \
  --source-dir /home/ecs-user/source \
  --node-tarball /home/ecs-user/source/node-v26.15.1-linux-x64.tar.xz

# 初始化后检查 Nginx 语法；配置或模板变更时重跑 root 初始化（由 local 脚本自动判断）
sudo nginx -t && sudo systemctl reload nginx
# Let's Encrypt 正式证书初始化完成后另行签发（root）
sudo bash dep/tls-cert.sh issue --conf /etc/tractor-poker/deploy.conf --email ops@example.com
```

- 脚本用 `lib/nginx-render.sh` 展开 `# @@IF:SINGLE@@`/`# @@IF:SPLIT@@` 并替换所有 `@@KEY@@`，生成完整主配置；自动备份原 `/etc/nginx/nginx.conf` 为 `.bak`，`nginx -t` 失败自动恢复。
- user 模式由 `ecs-only-user-deploy.sh` 渲染到 `$HOME/tractor-poker-runtime/conf/nginx.conf`，用 `runtime/bin/reload-nginx.sh` 检查/重载并维护已应用配置 hash stamp；不触碰系统 `/etc/nginx`。
- 手工核对渲染结果时重点检查：`server_name`、`ssl_certificate`/`key`、`alias <APP_DIR>/dep/welcome.html`、`proxy_pass http://<NODE_HOST>:<NODE_PORT>`、`access_log`/`error_log`、敏感路径 404、`Upgrade`/`Connection`、`client_max_body_size`。不要把真实生产密码/私钥或内部地址写入模板与仓库。

### 5.4 TLS 证书

- **目录**：single 使用 `<SSL_DIR>/<PUBLIC_HOST>/`；split 默认共享 `<SSL_DIR>/<portal-apex>/`（门户 apex、www、游戏子域名同证书）；若 `PORTAL_CERT_DIR != GAME_CERT_DIR`，门户与游戏分别使用各自目录的 `fullchain.pem`/`privkey.pem`。system 默认 `SSL_DIR=/etc/nginx/ssl`；user 默认 `$HOME/tractor-poker-runtime/ssl`。
- **自签**：测试环境默认自签，`ecs-root-setup.sh`/`ecs-only-user-deploy.sh` 在缺失时生成 30 天自签证书；system 自签 SAN 覆盖当前主机名 + `localhost`/`127.0.0.1`，single IP SAN 覆盖 IP。production 自签需显式 `--allow-selfsigned`，仅限临时联调。
- **手工证书（manual）**：用阿里云/其他 CA 下载 Nginx 格式证书，放到目标证书目录的 `fullchain.pem` 与 `privkey.pem`（目录 700、私钥 600、证书 644），然后重载 Nginx；也可用 `tls-cert.sh status` 检查 SAN/有效期/私钥匹配。
- **Let's Encrypt（仅 system）**：`tls-cert.sh` 管理签发/续期/稳定目录部署：

```bash
# root 执行；webroot 默认 /var/www/html，也可指定已登记的 DNS 插件/凭据路径或 manual hooks
sudo bash dep/tls-cert.sh issue --conf /etc/tractor-poker/deploy.conf --email ops@example.com
sudo bash dep/tls-cert.sh status --conf /etc/tractor-poker/deploy.conf
sudo bash dep/tls-cert.sh renew --conf /etc/tractor-poker/deploy.conf --dry-run
sudo bash dep/tls-cert.sh renew --conf /etc/tractor-poker/deploy.conf
```

  - 目标名规则：single 为 `single-<host>`；split 共享为 `split-<portal-apex>`；split 分目录为 `portal-<apex>` 与 `game-<game>`；certbot 证书名 `tp-<lineage>`。登记位于 `/etc/tractor-poker/tls/lineages/<name>.conf`，重复执行复用已登记认证配置。
  - 部署证书时原子替换目标目录并保留 `.prev`；`nginx -t` 或 reload 失败自动回滚；续期 hook 写入 `/etc/letsencrypt/renewal-hooks/deploy/tractor-poker`（支持 `TP_TLS_HOOK_DIR` 覆盖）。未知 certbot lineage 的 hook 调用会忽略并返回 0。
  - 不使用 `certbot --nginx` 自动改配置；DNS 凭据只传路径、不写入登记明文/日志；工具不输出私钥。
- 证书续期/替换后执行 `nginx -t && 重载`，定期用 `tls-cert.sh status` 与 `openssl x509` 核对 SAN/有效期/指纹（见第 13 节）。

### 5.5 欢迎页、门户与游戏子域名

- **所有模式**：站点主域名/门户域名 `/` 直接内部重写返回 `dep/welcome.html`（200，不跳转）；`/welcome.html` 直接返回 200；`/welcome` 302 到 `/welcome.html`。`welcome.html` 的 `/play/poker` 入口与拓扑无关。
- **split 门户 apex/www**：`/play/poker` 302 到 `https://<游戏子域名>/`；`/img/favicon.png` 200；其余路径（含 `/server.js`、`/dep/*`、`/api/*`）默认 404。
- **split 游戏子域名**：`/` 反向代理 Node 直接进入游戏；`/api/*`、`/api/stream` 正常代理；`/welcome.html`、`/welcome`、源码/数据/文档路径返回 404。
- **single**：`/play/poker` 与无尾斜杠游戏前缀（默认 `/poker`）302 到 `GAME_BASE_PATH`（默认 `/poker/`）；`/poker/` 反代 Node `/`；根 `/api/` 反代 Node；根与游戏前缀下敏感路径 404，其他未知路径 404。`/server.js`、`/data`、`/test`、`/doc`、`/dep`、隐藏目录均不可访问。
- **健康游戏忠告**：由游戏前端 `index.html` 首屏静态遮罩 + `js/health-notice.js` 实现；每次打开、刷新、BFCache 恢复先展示 2 秒（180ms 淡出）并拦截真实操作，不延迟游戏 `init()`，不依赖 Nginx/Lua 或持久化存储。
- 正式上线前替换页脚占位备案号，确认欢迎页 `.slide` 卡片、双升扑克入口和跳转目标正确。

---

## 6. 上线验证清单

首次部署/重大发布后逐项执行并记录结果（操作机 `local-user-deploy.sh` 验收由 `lib/verify.sh` 统一执行；`--verify-tls` 严格模式用于生产正式证书，测试自签默认 `-k`/`--insecure`，`--skip-verify` 会跳过操作机侧全部服务版本与 HTTP/API 验收）：

- [ ] system：`systemctl status tractor-poker` active、`journalctl -u tractor-poker -n 50` 无错误；user：`runtime/bin/status.sh` 显示 Node/Nginx 运行且无错误日志。
- [ ] Node 探活 `http://127.0.0.1:<NODE_PORT>/api/rooms` 200 JSON（system 8080；user 18080）。
- [ ] Nginx `-t` 通过并重载成功；HTTP 访问门户/游戏/主域名均 301 到精确 `https://<host><HTTPS 端口后缀>/`，ACME 校验目录保留。
- [ ] 所有模式：主域名/门户 `/` 与 `/welcome.html` 200 展示欢迎页（含主题文案与 `/play/poker`）；`/welcome` 302 `/welcome.html`；页脚备案号已替换。
- [ ] split：门户 apex 与 www 的 `/play/poker` 302 到 `https://<游戏子域名>/`；`/img/favicon.png` 200；门户 `/server.js`、`/dep/welcome.html`、`/api/rooms` 等非白名单路径 404。
- [ ] split 游戏：`https://<游戏子域名>/` 200、`/css/style.css`、`/js/engine.js`、`/js/health-notice.js`、`/css/health-notice.css` 200；`/api/rooms` 200；`/server.js`、`/README.md`、`/test/server.js`、`/.git/config`、`/data/`、`/dep/welcome.html`、`/welcome.html` 全部 404。
- [ ] single：`https://<PUBLIC_HOST>/` 与 `/welcome.html` 返回欢迎页 200；`/welcome` 302 `/welcome.html`；`/play/poker` 与 `/poker` 302 到 `GAME_BASE_PATH`（默认 `/poker/`）；`<GAME_BASE_PATH>` 游戏页 200；根 `/api/rooms` 200；根与 `<GAME_BASE_PATH>` 下 `/server.js`、`/data/`、`/test/`、`/dep/` 等敏感路径 404。
- [ ] 证书：`tls-cert.sh status` 无错误（或 `openssl` 核对 SAN/有效期/指纹）；系统/用户目录私钥 600/目录 700；HTTP/2 验收（curl 输出 2）通过；production 严格校验不得使用 `-k`。
- [ ] 游戏首屏打开、刷新、从 BFCache 返回均先显示全屏“健康游戏忠告”约 2 秒（随后 180ms 淡出）并阻止真实点击/键盘；程序化测试事件不被阻塞、游戏 `init()` 不延迟、清除所有浏览器存储后仍显示。
- [ ] 外网访问 Node 端口（system 8080；user 18080 或配置的 NODE_PORT）超时/拒绝（未暴露公网）。
- [ ] 浏览器打开 HTTPS 游戏页，顶栏“联网”开桌；DevTools → Network → WS `/api/stream?...` 为 `wss://` 且 101。
- [ ] 两名真人/机器人开局完成一局；`SS_DATA/<房间名>/round-001.json` 生成；`/api/records?code=...` 可读；`/api/record` 字段完整。
- [ ] 断网/刷新页面：缓存首屏、自动重连、断线宽限后接管、同名回来恢复；无控制台错误。
- [ ] 重启 Node（system `systemctl restart tractor-poker`；user `runtime/bin/restart-node.sh`）后历史记录仍可查询；活跃房间丢失符合预期并告知测试用户。
- [ ] 查看 Nginx access.log 确认不包含 `token=` 查询串。
- [ ] 执行备份脚本/命令，确认备份文件可列出且恢复演练可用；磁盘剩余空间充足。
- [ ] 若使用 ECS 脚本：system 验证 `ecs-user-deploy.sh --check-public`（或 local 默认验收）、受限 sudoers、2G swap、journald 200M 上限、systemd 内存限额；user 验证 `ecs-only-user-deploy.sh` 可幂等重跑且未调用 root/sudo/apt/systemctl。
- [ ] 运行测试套件（发布前环境）：`npm test`（核心 Node、文档链接、部署脚本测试）通过；`npm run test:jsdom`（`dom`/`online`）未 SKIP；`npm run test:e2e`（Chromium）无 skipped；部署目标机验收另行完成。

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

# user 模式等价命令（普通用户，端口默认 8080/8443/18080，路径在 $HOME/tractor-poker-runtime）
bash ~/tractor-poker-runtime/bin/status.sh
curl -fsS http://127.0.0.1:18080/api/rooms | head -c 500; echo
tail -n 100 ~/tractor-poker-runtime/logs/nginx-error.log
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
- **Nginx 日志**：system 模式使用 `logrotate`（发行版默认通常已配置）按日/按大小轮转并压缩；user 模式日志写入 `$HOME/tractor-poker-runtime/logs/`，需自行限制日志大小/轮转；确保访问日志格式不记录查询串。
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

1. 在测试/预发环境执行 `npm test`、`npm run test:jsdom` 与 `npm run test:e2e`（或按改动范围执行对应套件），要求全部通过且 `dom`/`online` 未 SKIP（见 `TEST_PLAN.md` 基线）；部署改动执行 `bash -n dep/*.sh dep/lib/*.sh test/deploy/*.sh` 与 `npm run test:deploy`，并在目标机验证模板 `nginx -t`、证书与验收路由。
2. 对本次变更做代码审查：涉及 `engine.js` 需核对规则/测试；涉及 `table.js`/`server.js`/`net.js` 需核对协议、脱敏、重连；涉及前端需多视口人工检查；涉及 `welcome.html` 检查备案与多尺寸。
3. 备份 `SS_DATA`、Nginx 配置与 systemd 单元；记录当前代码版本（Git commit / 包版本）。
4. 检查磁盘余量、证书有效期、当前在线房间数；若可能，选择低峰并通知玩家“发布期间当前在线牌局会中断”。

### 9.2 发布步骤

**推荐（操作机 `local-user-deploy.sh` 或目标机脚本）**：

```bash
# 操作机：先按环境/版本策略准备并锁定源码（production 默认写入 ../source-production/）
bash dep/local-user-source.sh --env production --version latest-stable
# 再按原配置发布（system 配置匹配且无模板/证书目录变化时自动跳过 root；user 绝不探测/执行 root）
# 若需自定义模板/配置变更：system 加 --reconfigure/--force-nginx-build 触发 root 重配
bash dep/local-user-deploy.sh --host <PROD_HOST> --env production --priv-mode system \
  --site-mode split --portal-domain example.com --game-domain poker.example.com \
  --tls-mode letsencrypt --email ops@example.com

# system 目标机普通用户日常发布（源码已更新到 ~/tractor-poker-src）
bash ~/tractor-poker-src/dep/ecs-user-deploy.sh --source ~/tractor-poker-src
bash ~/tractor-poker-src/dep/ecs-user-deploy.sh --source ~/tractor-poker-src --skip-restart --check-public

# user 目标机日常发布（普通用户全流程，重新部署并维护配置 hash stamp）
bash ~/tractor-poker-runtime/src/tractor-poker/dep/ecs-only-user-deploy.sh \
  --env production --site-mode split --portal-domain example.com --game-domain poker.example.com \
  --tls-mode manual --source ~/tractor-poker-runtime/src/tractor-poker
```

> system 模式的 `deploy.conf` 唯一来源包含 `NGINX_TEMPLATE_SHA256` 与证书目录字段；远端配置与期望不一致（含旧 schema/模板变化/证书目录变化）时 `local-user-deploy.sh` 会重新调用 root 初始化并自动跳过匹配场景，无需日常保存 root 密码。user 模式自定义运行时路径/服务名会被拒绝。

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

**推荐脚本回滚（普通用户）**：system 脚本每次部署前把当前代码打包到 `~/tractor-poker-backups/code-<UTC时间戳>.tar.gz`（保留最近 5 份）；user 脚本备份固定在 `$HOME/tractor-poker-runtime/backups/`（保留最近 5 份，不接受 `--backup-dir`）；操作机也可用 `local-user-deploy.sh --rollback <备份包>` 驱动。

```bash
# 查看可用备份（最新在前）
ls -1t ~/tractor-poker-backups/code-*.tar.gz | head -n 5
# 回滚代码并自动做语法检查、重启、本机探活（回滚前默认再备份当前代码）
bash ~/tractor-poker-src/dep/ecs-user-deploy.sh \
  --rollback ~/tractor-poker-backups/code-YYYYMMDDTHHMMSSZ.tar.gz

# user 模式回滚（普通用户）
bash ~/tractor-poker-runtime/src/tractor-poker/dep/ecs-only-user-deploy.sh \
  --rollback ~/tractor-poker-runtime/backups/code-YYYYMMDDTHHMMSSZ.tar.gz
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
- **欢迎页/Nginx 回滚**：system 还原备份的 `/etc/nginx` 配置或 `welcome.html` 后 `nginx -t && systemctl reload nginx`；user 还原 `$HOME/tractor-poker-runtime/conf/nginx.conf` 后执行 `runtime/bin/reload-nginx.sh`。模板变更也可通过重新运行部署脚本重渲染；证书部署失败由 `tls-cert.sh` 自动保留/恢复 `.prev`。
- 回滚同样会导致活跃房间丢失；提前通知并结合低峰操作。

---

## 10. 安全运维

### 10.1 网络与访问控制

- 安全组与系统防火墙（firewalld/ufw）双重限制：公网仅 80/443 与必要 SSH（限制源 IP）；**禁止 8080 公网可达**。
- 定期审计安全组规则与监听端口：`ss -lntp` 确认仅 Nginx 对公网监听，Node 仅本机/内网可达（必要时通过 iptables/nftables 限制 8080 仅来自本机 Nginx）。
- 限制 SSH 登录方式（密钥优先、禁用密码或限制来源）；系统补丁及时更新。
- 中国大陆环境按监管要求完成 ICP 备案与公安备案，并在欢迎页展示真实备案号。

### 10.2 TLS 与证书

- 仅启用 TLS 1.2/1.3；私钥权限 600、目录 700；单域名确认独立证书覆盖主域名/IP；双域名默认合并 SAN 证书覆盖门户 apex、www 与游戏子域名（分目录时分别核对两套证书）；新增游戏子域名时用 `tls-cert.sh issue --update-domains` 更新 SAN 或使用 `example.com` + `*.example.com` DNS-01 通配符。`tls-cert.sh` 不使用 `--nginx` 自动改配置，部署/续期后自动校验并 reload，失败回滚 `.prev`。
- 证书到期前续期并 reload；全站 HTTPS 稳定后再考虑启用 HSTS，启用前确认所有子域/链接均支持 HTTPS。
- 客户端 `net.js` 在 HTTPS 页面自动使用 `wss://`；不要向用户提供 HTTP 游戏入口（Nginx 301 跳转）。

### 10.3 应用层安全要点

| 风险 | 运维措施 | 代码/配置现状 |
| --- | --- | --- |
| 源码/数据/测试文件泄露 | split 门户仅白名单返回欢迎页/图标并默认 404；single 根路径除欢迎页/跳转/根 `/api/` 与游戏前缀外默认 404，根与游戏前缀均屏蔽 `server.js`、`data/dep/test/doc/e2e/.git/.gitnexus/.claude/.opencode` 与说明文档及 `package.json`/`opencode.json` 等开发配置；split 游戏同样屏蔽并额外屏蔽欢迎页；部署 rsync 排除开发/测试/文档与 `.opencode`、`e2e`、开发脚本配置；部署目录不放证书/备份；`SS_DATA` 放 Web 根外 | 已提供统一模板渲染的 single/split 配置；Node 自身仅做根目录路径穿越防护，直连 Node 时仍可访问项目内文件，因此生产务必经 Nginx 并只监听 `HOST=127.0.0.1`、隐藏 Node 端口 |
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
# 检查证书目录权限（目录 700、私钥 600）与 SAN（single 用 <host>；split 共享用 <portal-apex>；分目录用对应目录）
sudo ls -ld /etc/nginx/ssl/<证书目录>/ && sudo ls -l /etc/nginx/ssl/<证书目录>/
sudo openssl x509 -in /etc/nginx/ssl/<证书目录>/fullchain.pem -noout -subject -ext subjectAltName
# 或使用工具只读检查（需要 root；不输出私钥）
sudo bash dep/tls-cert.sh status --conf /etc/tractor-poker/deploy.conf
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

### 11.2 参考数据（来自 [`ARCHITECTURE.md` §8.7](./ARCHITECTURE.md#87-容量参考历史压测) 历史压测）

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

- 检查：`echo | openssl s_client -servername <域名> -connect <域名>:443 2>/dev/null | openssl x509 -noout -dates -ext subjectAltName`；或 `sudo bash dep/tls-cert.sh status --conf /etc/tractor-poker/deploy.conf`。双域名需分别核对门户 apex、www 与游戏子域名 SAN 覆盖；single 核对主域名/IP。
- 续期：manual 证书由 CA 重新下载并替换目标目录后重载；Let's Encrypt 使用 `tls-cert.sh renew --conf ... --dry-run` 验证后 `tls-cert.sh renew`（多个游戏子域名推荐 DNS-01 通配符证书；登记与 hook 见 5.4）。`deploy-hook` 会校验 SAN/私钥、原子替换目标目录并保留 `.prev`，`nginx -t`/reload 失败自动回滚。
- 工具部署后自动检查并 reload；手动更换后执行 `nginx -t && reload`（user 模式用 `runtime/bin/reload-nginx.sh`）并用浏览器验证证书链与 WSS。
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
| 每月 | 恢复演练（抽取备份到临时目录验证可读）；系统/Node/Nginx 安全更新评估；检查 `SS_DATA` 增长与归档；复核欢迎页备案号/链接/品牌文案、single/split 路由与证书 SAN；抽查健康忠告 2 秒遮罩与 BFCache 重放；运行一次完整测试或预发回归 |
| 每季度 | 容量与性能评估（必要时压测）；证书/域名/备案信息复核；安全加固检查（8080 暴露、敏感路径、日志脱敏）；备份保留策略复核 |
| 每次发布 | 执行第 9 节发布前检查、测试套件、备份、发布后第 6 节验证；记录版本与变更 |
| 故障后 | 保留日志、复盘根因、补充监控/测试/运维手册；S1/S2 缺陷跟踪闭环 |

### 13.2 上线前最终检查表

- [ ] 门户 apex、www、游戏子域名解析与 ICP/公安备案信息已确认；`dep/welcome.html` 占位备案号已替换，品牌文案为“主题 / topic / 中文寓意”，双升扑克卡片指向 `/play/poker`。
- [ ] 安全组/系统防火墙仅放行 80/443 与受限 SSH；8080 公网不可达。
- [ ] `node -v` ≥ 20 LTS；`server.js` 零 npm 依赖可直接运行；`SS_DATA` 在 Web 根外且 `tractor` 用户可写。
- [ ] systemd 单元已配置环境变量并启用开机自启；`systemctl status` 正常。
- [ ] Nginx 由唯一模板 `dep/nginx.conf.tmpl` 按 single/split 渲染（system 写入 `/etc/nginx/nginx.conf`；user 写入 runtime 配置）；`nginx -t` 通过；模板中的主域名 `/` 欢迎页、敏感路径屏蔽、日志去查询串、Upgrade 头、超时、gzip 均保留。
- [ ] 证书覆盖对应主机名（single 独立；split 共享或分目录）；system 的 `tls-cert.sh` 登记/续期 hook 已配置并演练（如使用 Let's Encrypt）；user production 手动证书已放置并校验；HTTP 自动跳转 HTTPS 目标精确。
- [ ] split：门户 apex/www `/` 与 `/welcome.html` 展示欢迎页，`/play/poker` 302 到游戏子域名，其余路径默认 404；游戏子域名 `/` 直接进入游戏且 `/welcome.html` 404。single：主域名 `/` 与 `/welcome.html` 展示欢迎页，`/play/poker` 与 `/poker` 302 到 `GAME_BASE_PATH`，游戏前缀与根 `/api/` 反代 Node，敏感路径 404。
- [ ] 游戏首屏健康游戏忠告在打开、刷新、BFCache 恢复时均显示约 2 秒并阻止真实操作，清 Storage 后不失效；`health-notice.js`/`health-notice.css` 已随包部署。
- [ ] 自动化门禁在发布前全部通过：`npm test`（5 套核心 Node + 文档链接 + 部署脚本测试）无失败；`npm run test:jsdom` 的 `dom`/`online` 未 SKIP；`npm run test:e2e` 无跳过/失败；部署自动化通过不替代目标机真实证书/Nginx/服务验收。
- [ ] 上线验证清单（第 6 节）逐项通过并留存记录。
- [ ] 备份任务已启用并可恢复；日志轮转与监控告警已配置。
- [ ] 若使用 ECS 脚本：system 模式 root 初始化脚本已完成，`ecs-user` 部署脚本与 `--rollback` 均演练通过，`deploy.conf`（含 `NGINX_TEMPLATE_SHA256`）、受限 sudoers、2G swap、journald 200M 上限、systemd 内存限额与目录属主核对无误；user 模式 `ecs-only-user-deploy.sh` 首次初始化与重复部署幂等、未调用 root/sudo/apt/系统 systemd，用户态进程与 @reboot 回退正常。
- [ ] 回滚版本/备份可用；发布窗口与玩家通知已完成（若涉及重启）。
- [ ] 工作区/发布包不含证书私钥、真实玩家数据、临时测试文件；仓库许可与文档链接正确。

---

## 14. 阿里云 ECS（Ubuntu 22.04 64 位 2 核 2GB）部署优化与脚本

### 14.1 2C2G 容量预期与优化原则

- 2C2G 适合小规模试运行/低并发：建议以约 200–400 条长连接作为保守起点并实测；超过 500–600 条重点观察内存、Swap、事件循环延迟；更高并发按第 11 章升级或改造架构。
- 脚本在 system 模式默认启用约 2G swap、journald 约 200M 上限、Node systemd 单元 `MemoryHigh=768M`/`MemoryMax=1024M`；user 模式不修改系统参数，遵循已有系统限制，必要时由管理员另行配置日志/swap。
- Nginx 统一 gzip 并清空上游 `Accept-Encoding` 避免双重压缩；日志不记录查询串；部署时排除 `.git`、测试/文档与数据目录。

### 14.2 脚本分工与权限模型

| 文件 | 执行者 | 职责 |
| --- | --- | --- |
| `dep/local-user-source.sh` | 操作机普通用户 | 按 `--env` × `--version` 准备六个源码包（本地打包/本地基线/上游 git/官方 Node tar），GitHub 上游单次不通自动切换国内镜像，生成 `source-manifest.env`；`test` 默认写回 `../source/`，`production` 默认写独立 `../source-production/` |
| `dep/local-user-deploy.sh` | 操作机普通用户 | 强制读取 `source-manifest.env` 并校验环境、文件名与六个包含 SHA-256；上传清单与包并复核远端哈希，按环境/权限形态/拓扑/证书方式分派远端流程、执行服务版本与 HTTP/HTTPS/路由验收、支持回滚与 dry-run |
| `dep/ecs-root-setup.sh` | system 模式 root（首次/配置/模板/证书目录变更） | 安装源码版 Nginx/Node（或复用满足版本 Node）、swap、journald、systemd 服务单元、系统账号与目录、受限免密 sudoers、证书目录与自签占位、渲染统一模板到 `/etc/nginx/nginx.conf`、写 `/etc/tractor-poker/deploy.conf`（含 `DEPLOY_USER`、`NGINX_TEMPLATE_SHA256`） |
| `dep/ecs-user-deploy.sh` | system 模式普通用户 `ecs-user` | 读取 `/etc/tractor-poker/deploy.conf` 新 schema，备份代码（保留 5 份）、rsync 同步、只读权限、`node --check`、仅通过受限免密 sudo 执行服务 start/restart/stop/status、本机探活与 `--check-public` 验收；不写系统配置/Nginx/证书、不读取数据写权限 |
| `dep/ecs-only-user-deploy.sh` | user 模式普通用户 | **唯一用户态全流程脚本**：首次初始化 Node/用户态 Nginx 软件与配置、证书准备/自签、同步代码、备份/回滚、生成 `runtime/bin/*` 进程脚本与幂等 `crontab @reboot` 回退、启动/重载、验活；绝不调用 root/sudo/apt/系统 systemd，固定使用 `$HOME/tractor-poker-runtime` |
| `dep/tls-cert.sh` | root（system 证书维护） | 读取 `deploy.conf` 与登记目录；`issue/renew/status/deploy-hook` 管理 Let's Encrypt 证书，原子部署到稳定目录并保留 `.prev`，`nginx -t`/reload 失败回滚；不采用 `--nginx`，不输出私钥 |
| `dep/lib/common.sh` | 所有脚本 | `deploy.conf` 读写、配置校验（`tp_validate_profile`）、域名/IP 归一化与校验、端口/路径校验、自签工具 |
| `dep/lib/source.sh` | 操作机与目标机脚本 | 默认基线版本与官方上游地址；`source-manifest.env` 白名单字段/格式校验与安全解析（禁止直接 `source`）；版本格式校验 |
| `dep/lib/nginx-render.sh` | 部署脚本 | 渲染唯一模板 `dep/nginx.conf.tmpl` 为完整主配置 |
| `dep/lib/verify.sh` | 部署/验收脚本 | 按当前配置校验 HTTP→HTTPS、欢迎页、入口跳转、健康忠告标记、API、敏感路径 404、HTTP/2；统一处理 `--resolve`/`--connect-to` 与证书严格/`-k` 策略 |

**权限边界要点**：

- system 模式 root **仅**在首次初始化或配置/模板/证书目录变化时执行；`local-user-deploy.sh` 会把远端 `deploy.conf` 全部字段（含 `NGINX_TEMPLATE_SHA256`、`PORTAL_CERT_DIR`、`GAME_CERT_DIR`、`DEPLOY_USER`）与期望比较，配置匹配且未指定 `--reconfigure`/`--force-nginx-build` 时自动跳过 root 步骤，日常发布只需受限制的 `sudo -n systemctl ... tractor-poker`，无需 root 密码。旧 schema（缺少新字段）会自动判不匹配并触发 root 重配。
- user 模式**绝不**探测或执行 root 作业；目标机不需要也不应授予 sudo/root，不调用 apt/systemctl，不使用 `/etc/nginx`、`/var/lib` 等系统路径。端口必须 >=1024（默认 HTTP 8080、HTTPS 8443、Node 18080）；运行时全部位于 `$HOME/tractor-poker-runtime`。
- 旧 `--domain` 兼容分支、旧 `deploy.conf` 推断、`dep/nginx.conf` 与 `dep/nginx.single.conf` 已移除，不兼容；不得写入真实内网 IP、密码或私钥，示例统一使用 `<TEST_HOST>`、`203.0.113.x`、`example.com`。

### 14.3 源码版本策略、基线与前置条件

源码准备与部署已解耦：先运行 `dep/local-user-source.sh` 生成源码包与 `source-manifest.env`，再运行 `dep/local-user-deploy.sh` 读取清单并校验部署。环境 × 版本策略矩阵：

| 环境 | `--version initial` | `--version latest-stable` |
| --- | --- | --- |
| `test` | 业务代码现场打包本地最新工作区；五个工具链包读取 `--source-dir`（默认 `../source/`）现有基线包，只更新 `tractor-poker.tar.gz` 与 manifest，不改写现有基线包 | 业务代码仍现场打包本地最新工作区；工具链联网解析并获取最新稳定版，最新包写入输出目录（不删除旧基线文件；输出目录不存在时自动创建），app 仍为本地工作区 |
| `production` | 业务代码从 GitHub 获取固定初始 tag `v1.1.0`（需仓库已创建该 tag）；Nginx/OpenSSL/PCRE2/zlib 从 GitHub git 获取固定基线，Node 使用官方预编译 tar 并校验 `SHASUMS256.txt` | 业务代码从 GitHub 获取最新正式 semver `vX.Y.Z` tag；工具链联网解析并获取最新稳定版，Node 使用官方最新 LTS 预编译 tar |

- 默认输出目录：`test` 使用 `--source-dir`（默认仓库上一级 `../source/`，可用 `--out-dir` 覆盖）；`production` 使用独立 `--out-dir`（默认仓库上一级 `../source-production/`），避免污染测试现有包。`local-user-deploy.sh` 的 `--source-dir` 默认值随 `--env` 自动选择同名目录。
- 初始固定版本基线集中在 `dep/lib/source.sh`：Nginx `1.30.9`、OpenSSL `4.1.1`、PCRE2 `10.50`、zlib `1.4`、Node `26.15.1`、业务 `v1.1.0`。初始基线是固定快照；`latest-stable` 每次运行实时解析，不在脚本、文档或测试中把易过期的“当前最新版本号”作为测试门禁。
- 上游来源与最新稳定版解析：业务 `https://github.com/shapelessdoor/tractor-poker.git`（最高正式 `vX.Y.Z`）；Nginx `https://github.com/nginx/nginx.git`（按 `https://nginx.org/en/download.html` 的 `Stable version` 取 `release-<ver>`）；OpenSSL `https://github.com/openssl/openssl.git`（最高正式非预发布 `openssl-<ver>`）；PCRE2 `https://github.com/PCRE2Project/pcre2.git`（最高正式非 RC `pcre2-<ver>`，有 `.gitmodules` 时递归初始化子模块并检查目录非空）；zlib `https://github.com/madler/zlib.git`（最高正式 `v<ver>`）；Node 从 `https://nodejs.org/dist/index.json` 取最新 LTS（`lts != false`），下载 `https://nodejs.org/dist/v<ver>/node-v<ver>-linux-x64.tar.xz`。
- GitHub 镜像与失败切换：GitHub tags 优先通过官方 API（`TP_SOURCE_GITHUB_API_URL`，默认 `https://api.github.com`；可用 `TP_SOURCE_GITHUB_TOKEN` 或 `GITHUB_TOKEN` 避免限流）读取；API 失败后按镜像顺序执行 `git ls-remote`（单次 20s 超时），最后再试官方 git。源码 clone 按“官方 → 各镜像”候选顺序逐个进行连接探测（`curl` 连接 3s/总计 8s）与单次克隆尝试（120s 超时），探测不通或失败立即切换下一个资源，官方 `github.com` 探测失败后在同进程内缓存跳过（镜像仍逐个尝试）；PCRE2 子模块通过 `url.<前缀>https://github.com/.insteadOf` 沿用父仓库镜像并在失败时切换前缀/直连。镜像规则为 `<镜像前缀>/<原始 GitHub URL>`，默认前缀为 `https://gh-proxy.com`、`https://ghproxy.net`；可用 `TP_SOURCE_GITHUB_MIRRORS`（空格/逗号/分号分隔）覆盖顺序，显式设为空字符串可关闭镜像；非 GitHub URL（含测试 `file://`）不追加镜像。第三方镜像可用性不作保证，必要时替换为自建或可用镜像。
- 产物约定：`nginx-<ver>.tar.gz`、`openssl-<ver>.tar.gz`、`pcre2-<ver>.tar.gz`、`zlib-<ver>.tar.gz`、`node-v<ver>-linux-x64.tar.xz`、`tractor-poker.tar.gz` 与 `source-manifest.env`。业务包固定顶层目录 `tractor-poker/`，排除 `.git`/`.gitnexus`/`.claude`/`.opencode`/`data`/`node_modules`/`test`/`doc`/`e2e`/`test-results`/`playwright-report`/`blob-report`/`package.json`/`package-lock.json`/`playwright.config.js`/`opencode.json`，与远端 rsync 排除保持一致。
- `source-manifest.env` 采用白名单 `KEY='value'` 格式，记录 `SOURCE_ENV`、`SOURCE_VERSION_POLICY`、`SOURCE_GENERATED_AT`、业务来源/ref/commit、五个工具链版本、六个包名与各自 SHA-256。`dep/lib/source.sh` 仅通过 `grep`/`sed` 读取并校验字段/枚举/版本格式/文件名 basename/64 位小写十六进制哈希，**禁止直接 `source` 解析**。
- 目标机基线 Ubuntu 22.04 64 位 2C2G；system 模式需要目标机可用的普通部署账号（默认 `ecs-user`）SSH 登录；root 初始化可通过 `su`/`sudo` 提权（或交互/环境变量提供 root 凭据），不要求开启 root SSH 登录。
- 操作机需有 `bash`、`ssh`、`scp`、`rsync`、`tar`、`curl`、`openssl`、`sha256sum`；`latest-stable` 或 `production` 还需 `git` 与网络访问。远端需对应基础工具。SSH 私钥权限 600/400，可用 `--ssh-key/-i`、`SSH_KEY` 或交互输入路径；非交互密码只通过环境变量 `REMOTE_PASS`/`REMOTE_ROOT_PASS` 临时提供，禁止写入脚本/文档/命令历史。
- 离线测试可覆盖上游地址：`local-user-source.sh` 支持 `TP_SOURCE_APP_GIT_URL`、`TP_SOURCE_NGINX_GIT_URL`、`TP_SOURCE_OPENSSL_GIT_URL`、`TP_SOURCE_PCRE2_GIT_URL`、`TP_SOURCE_ZLIB_GIT_URL`、`TP_SOURCE_NODE_DIST_URL`、`TP_SOURCE_NODE_INDEX_URL`、`TP_SOURCE_NGINX_DOWNLOAD_PAGE`、`TP_SOURCE_APP_INITIAL_REF`、`TP_SOURCE_GITHUB_API_URL` 与 `TP_SOURCE_GITHUB_MIRRORS`，仅供测试/镜像环境使用；生产默认官方地址与内置国内镜像前缀，置空 `TP_SOURCE_GITHUB_MIRRORS` 可关闭镜像。

### 14.4 操作机 `local-user-deploy.sh` 参数与行为

```bash
bash dep/local-user-deploy.sh --help
```

| 参数 | 说明 |
| --- | --- |
| `--host <host>` | 目标机地址/主机名（不可 `-` 开头；示例 `203.0.113.10` 或 `<TEST_HOST>`） |
| `--env production / test`（`--deploy-env`） | 部署环境；test 默认自签、允许单域名 IP、curl `-k`；production 禁止 IP、默认严格 TLS 校验；必须与 `source-manifest.env` 的 `SOURCE_ENV` 一致 |
| `--source-dir <目录>` | 已由 `local-user-source.sh` 准备的源码目录（强制包含 `source-manifest.env`）；默认 test=`../source/`，production=`../source-production/` |
| `--priv-mode system / user`（`--runtime-mode`） | 权限形态；system 分权 root/普通用户，user 全程普通用户且禁止 letsencrypt/自定义运行时路径/端口 <1024 |
| `--site-mode single / split` | 必填，无旧 `--domain` 兼容；single 需 `--public-host`；split 需 `--portal-domain` 与 `--game-domain`（门户 `www.` 自动归一化 apex，`PORTAL_HOSTS` 强制含 apex/www） |
| `--tls-mode selfsigned / letsencrypt / manual` | 证书方式；默认：test=selfsigned；production system=letsencrypt；production user=manual；production 自签需显式 `--allow-selfsigned`；user 禁止 letsencrypt |
| `--public-host` / `--portal-domain` / `--game-domain` / `--game-base-path` | 主机名前缀与 single 游戏前缀（默认 `/poker/`，禁止占用 `/api/` 或保留路径）；production 禁止 IP |
| `--http-port` / `--https-port` / `--node-host` / `--node-port` | 覆盖默认端口/绑定地址；user 模式全部端口 >=1024 且互不相同；默认 system 80/443/127.0.0.1/8080，user 8080/8443/127.0.0.1/18080 |
| `--repo-dir` / `--data-dir` / `--backup-dir` / `--ssl-dir` / `--portal-cert-dir` / `--game-cert-dir` / `--service-name` | system 模式可自定义部署路径/证书目录/服务名；user 模式固定运行时路径与服务名，传任一自定义项会直接拒绝 |
| `--email` | Let's Encrypt 联系邮箱（空时警告，后续 `tls-cert.sh issue` 需提供） |
| `--ssh-key/-i` / `--user` / `--remote-home` / `--ssh-port` | SSH 登录用户与远端普通用户家目录；默认 `ecs-user`、`/home/<REMOTE_USER>` |
| `--reconfigure` / `--force-nginx-build` | `--reconfigure`（仅操作机 local 脚本）强制 system 模式重跑 root 配置；`--force-nginx-build` 传给 root/user 脚本强制重新编译 Nginx；配置匹配时默认自动跳过 root；user 模式不产生 root 作业 |
| `--rollback <备份包>` | 校验备份包内 `server.js` 后交由远端发布/用户脚本回滚；回滚前默认再备份当前代码 |
| `--verify-tls` / `--insecure` | 操作机验收强制严格校验 / 强制接受自签（不用于生产正式验收）；默认 test 或自签用 `-k`，production 正式证书严格校验 |
| `--skip-verify` | 跳过操作机侧**全部**服务版本与 HTTP/API 验收（仅确认远端部署命令返回） |
| `--dry-run` | 校验 manifest、六个源码包存在与 SHA-256 及参数，并打印完整计划（含源码清单/版本/业务 commit），不建立 SSH 连接 |

本地校验顺序（任一步失败即停止，不得绕过）：

1. 源码目录存在且包含 `source-manifest.env`，清单白名单字段/格式合法；
2. 清单 `SOURCE_ENV` 与本次 `--env` 一致（test 清单不能直接用于 production 部署）；
3. 清单声明的六个包均存在，且每个文件的 SHA-256 与清单一致；
4. 上传六个包与清单到目标机源码目录，并逐个复核远端 SHA-256；目标机脚本读取同一清单版本执行编译/部署。

远端执行要点：

- 上传前先解压业务包到目标机代码源目录并覆盖当前仓库 `dep/`（含 `lib/source.sh` 与新脚本），再上传 `source-manifest.env` 与六个源码包。
- system 模式：配置不匹配时通过 root 作业调用 `dep/ecs-root-setup.sh`（固定 `umask 022`，日志与退出码落盘供普通用户读取），随后调用 `dep/ecs-user-deploy.sh` 完成低权发布；配置匹配时跳过 root 作业。root 作业参数带 `--source-dir`、`--node-tarball`（文件名来自 manifest）、profile 字段、部署路径/证书目录及 `--force-nginx-build`（如指定）；`ecs-root-setup.sh` 与 `ecs-only-user-deploy.sh` 会 source `dep/lib/source.sh`，在 `${SOURCE_DIR}/source-manifest.env` 存在时加载其中的工具链/Node 版本。`--reconfigure` 仅在操作机 local 脚本生效，会强制重跑 root 作业。
- user 模式：只校验并上传，调用 `dep/ecs-only-user-deploy.sh` 并传完整 profile 参数、`--source-dir`、`--source`、`--node-tarball`（文件名来自 manifest）；不创建 root/sudo 作业，不探测远端 sudo。
- 目标机脚本直接手工调用且源码目录没有 `source-manifest.env` 时保留默认基线兼容行为；常规部署应始终先运行 `local-user-source.sh` 并使用清单锁定版本。
- 共享验收调用 `tp_verify_site`：HTTP→HTTPS `Location` 精确等于 `https://<host><HTTPS端口后缀>/`；逐项验证主域名/门户 `/` 与 `/welcome.html` 欢迎页及 `/play/poker` 链接、`/welcome` 302、游戏页面与健康忠告标记、`/api/rooms`、HTTP/2（curl 支持时）、敏感路径 404；域名通过 curl `--resolve` 或 IP `--connect-to` 指向 `--host`。

### 14.5 典型部署矩阵示例

> 所有场景都先运行 `dep/local-user-source.sh`；`--source-dir` 默认按环境选择（test=`../source/`、production=`../source-production/`），只有自定义目录时才需要显式传参。

```bash
# 0) 先按环境与版本策略准备源码并生成 source-manifest.env
bash dep/local-user-source.sh --env test --version initial              # 本地工具链基线 + 本地最新业务代码，写 ../source/
bash dep/local-user-source.sh --env test --version latest-stable        # 最新稳定工具链 + 本地最新业务代码，写 ../source/
bash dep/local-user-source.sh --env production --version initial        # GitHub v1.1.0 + 固定基线工具链，写 ../source-production/
bash dep/local-user-source.sh --env production --version latest-stable  # GitHub 最新稳定 tag + 最新稳定工具链，写 ../source-production/

# 1) 测试：单域名 IP + user 模式 + 自签（默认端口 8080/8443/18080；允许无域名）
bash dep/local-user-deploy.sh --host 203.0.113.10 \
  --env test --priv-mode user --site-mode single --public-host 203.0.113.10

# 2) 测试：双域名 + system 模式 + 自签（测试域名可用 --resolve/hosts；也可用 --public-host 203.0.113.x 做 single）
bash dep/local-user-deploy.sh --host <TEST_HOST> \
  --env test --priv-mode system --site-mode split \
  --portal-domain example.test --game-domain poker.example.test

# 3) 测试：user 模式 split + 自签
bash dep/local-user-deploy.sh --host 203.0.113.31 \
  --env test --priv-mode user --site-mode split \
  --portal-domain example.test --game-domain poker.example.test

# 4) 生产：system + split + Let's Encrypt（默认严格验收；证书由 tls-cert.sh 维护）
bash dep/local-user-deploy.sh --host <PROD_HOST> \
  --env production --priv-mode system --site-mode split \
  --portal-domain example.com --game-domain poker.example.com --email ops@example.com

# 5) 生产：system + single + manual 证书（先将正式证书放到 /etc/nginx/ssl/<host>/）
bash dep/local-user-deploy.sh --host <PROD_HOST> \
  --env production --priv-mode system --site-mode single \
  --public-host poker.example.com --tls-mode manual

# 6) 生产：user + single + manual（首次先将 fullchain.pem/privkey.pem 放到目标机
#    $HOME/tractor-poker-runtime/ssl/<host>/；若需先完成初始化可用 --skip-verify 后补证书再正式验收）
bash dep/local-user-deploy.sh --host <PROD_HOST> \
  --env production --priv-mode user --site-mode single \
  --public-host poker.example.com --tls-mode manual

# 7) 自定义 single 游戏前缀与端口（system）
bash dep/local-user-deploy.sh --host <TEST_HOST> \
  --env test --priv-mode system --site-mode single --public-host 203.0.113.20 \
  --game-base-path /game/ --http-port 8088 --https-port 8443 --node-port 18081

# 8) 仅本地校验计划 / 非交互私钥 / system 重配
bash dep/local-user-deploy.sh --host <TEST_HOST> --env test --priv-mode system \
  --site-mode single --public-host 203.0.113.20 --dry-run
bash dep/local-user-deploy.sh --host <TEST_HOST> ... --ssh-key /path/to/key.pem
bash dep/local-user-deploy.sh --host <PROD_HOST> ... --reconfigure
```

> split 默认共享证书目录 `/etc/nginx/ssl/<portal-apex>/`；要分离门户/游戏证书，system 模式可传 `--portal-cert-dir` 与 `--game-cert-dir`，`tls-cert.sh` 会自动按 `portal-<apex>`/`game-<game>` 两条登记维护。user 模式不接受自定义证书目录，统一在 `$HOME/tractor-poker-runtime/ssl` 下按主机名/apex 目录管理。

### 14.6 目标机手工等价命令（按权限形态）

#### system 模式：root 初始化 + 普通用户发布

```bash
# 操作机先运行 local-user-source.sh，再把六个源码包、source-manifest.env 与当前仓库代码上传到目标机普通用户目录；
# 之后以 root 执行（经 ecs-user 登录后 su/sudo）。远端脚本自动读取 source-manifest.env 的版本；
# --node-tarball 文件名应与清单 NODE_TARBALL 一致（本例为初始基线占位）。
bash /home/ecs-user/tractor-poker-src/dep/ecs-root-setup.sh \
  --env production --runtime-mode system --site-mode split \
  --portal-domain example.com --game-domain poker.example.com \
  --tls-mode letsencrypt --email ops@example.com \
  --source-dir /home/ecs-user/source \
  --node-tarball /home/ecs-user/source/node-v26.15.1-linux-x64.tar.xz \
  [--force-nginx-build]

# 普通用户 ecs-user 日常发布（配置已就绪，仅受限 sudo 服务控制，无需 root 密码）
bash /home/ecs-user/tractor-poker-src/dep/ecs-user-deploy.sh \
  --source /home/ecs-user/tractor-poker-src
bash /home/ecs-user/tractor-poker-src/dep/ecs-user-deploy.sh --check-only
bash /home/ecs-user/tractor-poker-src/dep/ecs-user-deploy.sh --skip-restart --check-public
bash /home/ecs-user/tractor-poker-src/dep/ecs-user-deploy.sh \
  --rollback /home/ecs-user/tractor-poker-backups/code-YYYYMMDDTHHMMSSZ.tar.gz

# system 证书维护（root）
bash /home/ecs-user/tractor-poker-src/dep/tls-cert.sh issue --conf /etc/tractor-poker/deploy.conf --email ops@example.com
bash /home/ecs-user/tractor-poker-src/dep/tls-cert.sh renew --conf /etc/tractor-poker/deploy.conf --dry-run
bash /home/ecs-user/tractor-poker-src/dep/tls-cert.sh status --conf /etc/tractor-poker/deploy.conf
```

#### user 模式：普通用户全流程（无 root/sudo/apt/系统 systemd）

```bash
# 首次初始化 + 后续部署同一脚本；参数与 local 驱动对应；--source-dir 含 source-manifest.env
# --node-tarball 文件名应与清单 NODE_TARBALL 一致（本例为初始基线占位）
bash /home/ecs-user/tractor-poker-runtime/src/tractor-poker/dep/ecs-only-user-deploy.sh \
  --env test --site-mode single --public-host 203.0.113.10 \
  --tls-mode selfsigned --source /home/ecs-user/tractor-poker-runtime/src/tractor-poker \
  --source-dir /home/ecs-user/source \
  --node-tarball /home/ecs-user/source/node-v26.15.1-linux-x64.tar.xz

# 仅按已有运行时配置验收（不初始化、不发布、不重启）
bash /home/ecs-user/tractor-poker-runtime/src/tractor-poker/dep/ecs-only-user-deploy.sh --check-only
# 或显式验收公开入口
bash /home/ecs-user/tractor-poker-runtime/src/tractor-poker/dep/ecs-only-user-deploy.sh --check-public

# 进程控制（全部普通用户脚本；启动采用幂等 @reboot crontab 回退）
bash ~/tractor-poker-runtime/bin/start-all.sh
bash ~/tractor-poker-runtime/bin/status.sh
bash ~/tractor-poker-runtime/bin/reload-nginx.sh
bash ~/tractor-poker-runtime/bin/restart-all.sh
bash ~/tractor-poker-runtime/bin/stop-all.sh

# 回滚（备份包由脚本生成，位于运行时备份目录）
bash ~/tractor-poker-runtime/src/tractor-poker/dep/ecs-only-user-deploy.sh \
  --rollback ~/tractor-poker-runtime/backups/code-YYYYMMDDTHHMMSSZ.tar.gz
```

> `ecs-only-user-deploy.sh` 会自动校验普通源目录关键文件（`server.js` 等）与 `--rollback` 备份包；更新配置/模板后即使本次 `nginx -t` 失败，也不会更新已应用配置 hash stamp，下次部署会重新检查并 reload；旧配置/旧模板不兼容。

### 14.7 TLS 工具 `dep/tls-cert.sh` 详细用法

所有子命令要求 root；`deploy-hook` 不要求 `deploy.conf`，只依赖登记目录，未知 certbot lineage 会记录忽略并返回 0，避免阻断其他证书续期。

```bash
# 签发（默认 webroot；不传 --lineage 时按当前 deploy.conf 的全部目标签发）
sudo bash dep/tls-cert.sh issue --conf /etc/tractor-poker/deploy.conf --email ops@example.com
# 指定目标与认证方式
sudo bash dep/tls-cert.sh issue --lineage single-poker.example.com --conf /etc/tractor-poker/deploy.conf
sudo bash dep/tls-cert.sh issue --conf /etc/tractor-poker/deploy.conf \
  --dns-plugin dns_ali --dns-credentials /root/.secrets/ali.ini
sudo bash dep/tls-cert.sh issue --conf /etc/tractor-poker/deploy.conf \
  --manual-auth-hook /root/hooks/auth.sh --manual-cleanup-hook /root/hooks/cleanup.sh

# 续期/域名变更（复用登记认证配置；--update-domains 时传 --expand）
sudo bash dep/tls-cert.sh renew --conf /etc/tractor-poker/deploy.conf --dry-run
sudo bash dep/tls-cert.sh renew --conf /etc/tractor-poker/deploy.conf
sudo bash dep/tls-cert.sh status --conf /etc/tractor-poker/deploy.conf [--lineage <name>]

# certbot deploy hook 手工测试（可带 --lineage 过滤登记名或 certbot lineage）
sudo bash dep/tls-cert.sh deploy-hook --lineage split-example.com
```

- 登记文件：`/etc/tractor-poker/tls/lineages/<name>.conf`；支持 `TP_TLS_REGISTRY_ROOT`、`TP_TLS_INSTALL_DIR`、`TP_TLS_HOOK_DIR`、`LETSENCRYPT_LIVE_ROOT`、`CERTBOT_BIN`、`NGINX_BIN`、`SYSTEMCTL_BIN` 覆盖（用于测试/特殊环境）。
- 首次实际执行 `issue` 会安装自身与公共库到 `/usr/local/lib/tractor-poker-tls`，写入 deploy hook 并尝试 `systemctl enable --now certbot.timer`；部署到目标证书目录时保留 `.prev`，`nginx -t` 失败或 reload 失败自动恢复上一份证书并重新检查。`--dry-run` 跳过登记/部署/Nginx reload，仅验证/测试 certbot 参数。
- `status` 对 live 目录缺失、登记域名与当前配置不一致、已部署证书 SAN 不覆盖主机、证书/私钥不匹配等返回非零并告警；不输出私钥或 DNS 凭据内容。

### 14.8 版本验收与脚本测试现状

- 脚本语法：`bash -n dep/*.sh dep/lib/*.sh test/deploy/*.sh`。
- 部署自动化测试已入库：`npm run test:deploy`（`bash test/deploy/run.sh`）执行 `test/deploy/nginx-render.test.sh`、`local-source.test.sh`、`local-dryrun.test.sh`、`tls-cert.test.sh`，输出 `deploy: passed=<N> failed=0`，并由 CI `core` job 在 Node 20/24/26 上运行：
  - 模板渲染 smoke：`tp_render_nginx` 覆盖 single/split、system/user、默认/自定义端口与证书目录、HTTP/HTTPS 跳转、欢迎页/`/play/poker` 路由、`/api/` 与游戏反代、敏感路径 404、日志去查询串、legacy HTTP/2 语法、残留占位/缺模板失败。
  - `local-user-source.sh` 离线 fixture 矩阵：本地 git + `file://` 覆盖 test/initial、test/latest-stable、production/initial、production/latest-stable、Node `SHASUMS256` 校验失败、缺少 `v1.1.0` tag、缺基线包、参数校验、app tar 排除项、旧基线保留、manifest 字段与 SHA-256，以及 GitHub 镜像候选生成（官方优先、多镜像顺序、空字符串关闭、非 GitHub URL 不追加）。
  - `local-user-deploy.sh --dry-run` 正反例矩阵：基于 `local-user-source.sh` 生成的含 manifest 临时源码，覆盖 test/production、system/user、single/split、selfsigned/letsencrypt/manual、自定义端口/路径/服务名/root 方法，以及缺 manifest、缺包、坏哈希、非法清单字段、清单环境与 `--env` 不一致、参数/权限/端口/路径等拒绝用例。
  - `tls-cert.sh` 参数/校验/证书函数桩测试：CLI 用例、非 root 拒绝、`build_lineages`/`sanitize_name`、system/user/旧 `deploy.conf` 校验、登记字段校验、webroot/DNS/manual 认证解析与 certbot 参数、OpenSSL 证书-私钥匹配与 SAN 覆盖（含通配符边界）、live 证书缺失安全失败、deploy-hook 缺 lineage/未知 lineage 忽略。
- 仍未由自动化覆盖、需目标机演练的部分：真实 certbot 签发/续期与 DNS 插件凭据、`nginx -t`/reload 失败后的 `.prev` 回滚、systemd/user 运行时进程切换、真实 HTTPS/WSS 与安全组。上线前按第 6 节与本章步骤执行。
- JS/DOM/E2E 测试：`npm test` 运行核心 Node（`rules`/`smoke`/`auto`/`health-notice`/`server`）、`docs-links` 与部署测试，无需 `npm install`；`npm run test:jsdom` 运行 `dom`/`online`，`npm run test:e2e` 运行 Playwright Chromium。CI 使用 `npm ci` 安装锁定的开发依赖（`jsdom@26.1.0`、`@playwright/test@1.66.1`），检查成功标记并拒绝 `SKIP`/`FAIL`/`skipped`；真实目标机部署与浏览器人工检查仍需按清单完成。

### 14.9 常见失败处理（脚本场景）

| 现象 | 常见原因 | 处理 |
| --- | --- | --- |
| `--domain` 或旧 `deploy.conf` 报参数/配置错误 | 旧模式已移除 | 显式传 `--site-mode single / split` 与对应 `--public-host` 或 `--portal-domain`/`--game-domain`，重新部署；system 旧配置会自动触发 root 重配 |
| production 提示 IP 不允许/自签需确认 | production 禁止 IP 且默认严格证书；自签需 `--allow-selfsigned` | 使用正式域名；system 用 `letsencrypt` 或 `manual`，user 用 `manual` 放置证书；仅临时联调才显式 `--allow-selfsigned` |
| user 模式报 `letsencrypt` 不支持/端口 <1024/自定义路径不支持 | user 模式权限与端口约束 | 改用 `manual`/`selfsigned`，端口 >=1024（默认 8080/8443/18080），移除自定义 `--repo-dir/--data-dir/--backup-dir/--ssl-dir/--*-cert-dir`/`--service-name` |
| system 模式每次提示输入 root 密码或旧配置不匹配 | 远端 `deploy.conf` 缺少 `NGINX_TEMPLATE_SHA256`/新字段，或模板/证书目录变化 | 首次执行一次 root 初始化即可；确认配置匹配后 local 自动跳过 root；仅在明确要重配/重编译时用 `--reconfigure`/`--force-nginx-build` |
| `nginx -t` 失败/重载未生效 | 证书/私钥不匹配、模板占位、目录权限、配置 hash stamp | system 查看 `/etc/nginx/nginx.conf.bak` 与错误日志；user 查看 `$HOME/tractor-poker-runtime/logs/nginx-error.log` 与 `conf/nginx.conf`；`tls-cert.sh` 会回滚 `.prev`；修复后重跑部署（user 脚本以 hash stamp 检测未应用配置） |
| 生产 manual 首次部署验收失败 | 尚无正式证书或仍为自签占位 | 先把正式 `fullchain.pem`/`privkey.pem` 放到目标证书目录（权限 700/600/644）再重跑；首次初始化确需跳过验收可用 `--skip-verify`，但上线前必须严格验收 |
| `tls-cert.sh status` 非零 | live 目录缺失、登记域名不一致、SAN 不覆盖或与私钥不匹配 | 按提示运行 `issue`/`renew --update-domains`，或修正证书目录；确认 root 权限与 `deploy.conf` 拓扑一致 |
| 测试机无真实域名/IP 证书校验失败 | test 默认自签 `-k`；split 测试需测试域名 + `--resolve`/hosts | 使用 `--host <TEST_HOST>` + `--portal-domain example.test --game-domain poker.example.test`，验收通过 curl `--resolve`/`--connect-to` 指向目标；production 不得使用 `-k`/`--insecure` |
| 旧发布包缺少新模板/脚本 | `tractor-poker.tar.gz` 过旧 | 重新运行 `dep/local-user-source.sh`（默认 test 写回 `../source/`，production 写 `../source-production/`），确认包含 `dep/nginx.conf.tmpl`、`dep/lib/`（含 `source.sh`）、`dep/ecs-only-user-deploy.sh`、`dep/local-user-source.sh`、`dep/tls-cert.sh` |
| `缺少源码清单` / 提示先运行 `dep/local-user-source.sh` | `--source-dir` 下没有 `source-manifest.env` 或目录选错 | 先执行 `dep/local-user-source.sh --env <env> --version <initial|latest-stable>`；test 默认 `../source/`，production 默认 `../source-production/`，自定义目录传 `--source-dir` |
| `源码清单环境（...）与部署 --env（...）不一致` | 用 test 源码准备部署 production（或相反） | 重新按目标 `--env` 运行 `local-user-source.sh`，不要跨环境复用 `source-manifest.env` |
| `缺少源码包` 或 `SHA-256 与清单不一致` | 包被删除/替换、准备中断或目录混入旧文件 | 对同一 `--source-dir` 重新运行 `local-user-source.sh`；确认 `source-manifest.env` 与六包来自同一轮准备，禁止手工改清单哈希 |
| `production + initial` 提示获取业务代码失败 | 远端仓库尚未创建 `v1.1.0` tag、网络/镜像均不可达或 `--app-git-url` 错误 | 在发布仓库创建初始 tag 后重试；检查网络与 git 访问及 `TP_SOURCE_GITHUB_MIRRORS`（置空会关闭镜像）；不要改用本地代码冒充 production 初始包 |
| `latest-stable` 解析/下载失败 | GitHub/nginx.org/nodejs.org 不可达、GitHub API 限流、上游页面/tag 命名变化或 `SHASUMS256.txt` 不符 | 检查网络/代理与镜像配置；API 限流可设置 `TP_SOURCE_GITHUB_TOKEN` 或 `GITHUB_TOKEN`；日志会提示镜像跳过/切换，必要时替换 `TP_SOURCE_GITHUB_MIRRORS`；核对上游来源与解析规则（见 ADR-0009），确认 Node 官方校验文件完整后重试 |
