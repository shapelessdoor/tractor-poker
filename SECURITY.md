# 安全策略（SECURITY）

## 支持范围

本项目为单主分支开源项目，仅对 `main` 分支最新代码提供安全修复，不维护旧版本回溯补丁。

## 私下报告漏洞

**请不要在公开 issue、讨论区或 PR 中披露漏洞细节或真实凭据。**

请通过 GitHub 仓库的私密漏洞报告渠道提交（仓库页面 **Security → Report a vulnerability** / Security Advisory）：

<https://github.com/shapelessdoor/tractor-poker/security/advisories/new>

报告中请尽量包含：

- 受影响的代码路径/文件、提交号或版本；
- 复现步骤与最小化验证（PoC），以及实际影响；
- 必要的环境说明（Node.js 版本、部署模式：单机静态 / 在线 / Nginx 部署）；
- 如涉及凭据或真实数据，请先脱敏，不要发送真实密码、私钥、token 或玩家记录。

维护者会尽量在 7 个工作日内确认收到并给出初步评估；修复发布后再与报告者协调公开披露。修复前请不要公开利用细节。

## 范围与已知边界

欢迎报告以下范围内的安全问题：

- `server.js`、`js/ws.js`、`js/table.js`：鉴权绕过、快照越权裁剪（泄露他人手牌/底牌/token）、路径穿越、静态敏感文件暴露、请求体/WebSocket 帧限制绕过、拒绝服务放大等；
- 前端 `index.html`、`css/`、`js/*.js`：XSS、DOM 注入、不安全的本地存储/消息处理、健康忠告输入拦截绕过等；
- `dep/` 部署脚本与 `dep/nginx.conf.tmpl`：命令注入、权限/路径校验缺失、凭据/私钥泄露、Nginx 敏感路径屏蔽或路由绕过、证书部署/回滚缺陷；
- 文档或示例中误写入真实凭据、内网地址等敏感信息。

以下属于已记录的设计边界或非本项目问题，通常不作为漏洞处理：

- 无账号/权限系统、房间名较短、房间记录可凭房名读取（见 `doc/ARCHITECTURE.md` §7.3）；
- WebSocket token 通过查询参数传递（生产建议使用不记录查询串的 Nginx 日志格式）；
- 本地单机静态页面通过 `http://` 或 `file://` 打开时无 TLS；
- 第三方依赖（Node.js、Nginx、OpenSSL、certbot 等）自身漏洞，请向对应上游报告；
- 未按 `doc/OPERATIONS.md` 部署导致的配置风险（如直接暴露 Node 端口、未启用 HTTPS、未替换欢迎页备案占位）。

## 部署加固提示

- 始终通过 Nginx 提供 HTTPS/WSS，禁止公网直接访问 Node 监听端口。
- 使用 `dep/nginx.conf.tmpl` 与部署脚本保持敏感路径（`server.js`、`data/`、`doc/`、`dep/`、`test/`、隐藏目录等）返回 404。
- 访问日志不要记录查询串，避免 WebSocket token 入日志；不要输出私钥或 DNS 凭据。
- 仓库与发布包中不得包含真实 IP、密码、私钥、token、DNS 凭据或玩家记录。
