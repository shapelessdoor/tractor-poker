#!/usr/bin/env bash
# 统一 Nginx 模板渲染 smoke：验证 single/split、端口/证书目录、路由与敏感路径屏蔽。
set -Eeuo pipefail
TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=helpers.sh
. "$TEST_DIR/helpers.sh"

TP_LOG_NAME="deploy-test"
# shellcheck source=../../dep/lib/common.sh
. "$DEPLOY_REPO_ROOT/dep/lib/common.sh"
# shellcheck source=../../dep/lib/nginx-render.sh
. "$DEPLOY_REPO_ROOT/dep/lib/nginx-render.sh"

TMP_DIR_TEST="$(mktemp -d "${TMPDIR:-/tmp}/tp-nginx-test.XXXXXX")"
trap 'rm -rf "$TMP_DIR_TEST"' EXIT

reset_render_vars() {
    SITE_MODE="single"
    APP_DIR="/opt/tractor-poker"
    HTTP_PORT="80"
    HTTPS_PORT="443"
    NODE_HOST="127.0.0.1"
    NODE_PORT="8080"
    GAME_BASE_PATH="/poker/"
    PUBLIC_HOST="example.test"
    PORTAL_HOSTS="example.test www.example.test"
    GAME_DOMAIN="poker.example.test"
    PORTAL_CERT_DIR="/etc/nginx/ssl/example.test"
    GAME_CERT_DIR="/etc/nginx/ssl/example.test"
    ACME_ROOT="/var/www/html"
    ERROR_LOG="/var/log/nginx/error.log"
    ACCESS_LOG="/var/log/nginx/access.log"
    PID_FILE="/run/nginx.pid"
    MIME_TYPES="/etc/nginx/mime.types"
    TMP_DIR="/var/lib/nginx"
    NGINX_USER_DIRECTIVE="user www-data;"
    NGINX_HTTP2_STYLE="modern"
}

render_ok() {
    local out="$1" name="$2"
    if tp_render_nginx "$out" "$DEPLOY_REPO_ROOT/dep/nginx.conf.tmpl" >/dev/null 2>&1; then
        dt_pass "渲染成功：${name}"
    else
        dt_fail "渲染失败：${name}"
    fi
    dt_assert_file_nonempty "渲染输出非空：${name}" "$out"
    if grep -Eq '@@[A-Z0-9_]+@@' "$out" 2>/dev/null; then
        dt_fail "无残留占位符：${name}"
    else
        dt_pass "无残留占位符：${name}"
    fi
}

# 1) single：测试 IP + system 默认端口
reset_render_vars
SITE_MODE="single"
PUBLIC_HOST="203.0.113.10"
PORTAL_HOSTS="203.0.113.10"
GAME_DOMAIN=""
PORTAL_CERT_DIR="/etc/nginx/ssl/203.0.113.10"
GAME_CERT_DIR="/etc/nginx/ssl/203.0.113.10"
SINGLE_OUT="${TMP_DIR_TEST}/single.conf"
render_ok "$SINGLE_OUT" "single/system"

dt_assert_contains "single: 写入 user 指令" "user www-data;" "$SINGLE_OUT"
dt_assert_contains "single: 主域名 server_name" "server_name 203.0.113.10;" "$SINGLE_OUT"
dt_assert_contains "single: 监听 HTTP 80" "listen 80;" "$SINGLE_OUT"
dt_assert_contains "single: 监听 HTTPS 443 并启用 http2 on" "http2 on;" "$SINGLE_OUT"
dt_assert_contains "single: HTTP 跳转 HTTPS" 'return 301 https://$host$request_uri;' "$SINGLE_OUT"
dt_assert_contains "single: 根路径内部重写欢迎页" "rewrite ^ /welcome.html last;" "$SINGLE_OUT"
dt_assert_contains "single: 欢迎页 alias" "alias /opt/tractor-poker/dep/welcome.html;" "$SINGLE_OUT"
dt_assert_contains "single: /welcome 跳转" "return 302 /welcome.html;" "$SINGLE_OUT"
dt_assert_contains "single: /play/poker 跳转游戏挂载" "return 302 /poker/;" "$SINGLE_OUT"
dt_assert_contains "single: /poker/ 反代 Node 根" "proxy_pass http://127.0.0.1:8080/;" "$SINGLE_OUT"
dt_assert_contains "single: 根 /api/ 反代 Node" "location /api/ {" "$SINGLE_OUT"
dt_assert_contains "single: 根 /api/ 保留绝对路径" "proxy_pass http://127.0.0.1:8080;" "$SINGLE_OUT"
dt_assert_contains "single: 屏蔽 server.js" 'location ~ ^(/poker)?/server\.js(/|$) {' "$SINGLE_OUT"
dt_assert_contains "single: 屏蔽数据/部署/测试/文档/开发目录" 'location ~ ^(/poker)?/(data|dep|doc|test|source|node_modules|backups|backup|e2e|\.git|\.gitnexus|\.claude|\.opencode)(/|$) {' "$SINGLE_OUT"
dt_assert_contains "single: 屏蔽说明文档" 'location ~ ^(/poker)?/(README|ARCHITECTURE|AGENTS|CLAUDE|CONTRIBUTING|SECURITY|LICENSE)(\.md|\.txt)?$ {' "$SINGLE_OUT"
dt_assert_contains "single: 屏蔽 package.json/开发配置等" 'location ~ ^(/poker)?/(package\.json|package-lock\.json|opencode\.json|playwright\.config\.js|\.gitignore|\.env)$ {' "$SINGLE_OUT"
dt_assert_contains "single: 游戏前缀屏蔽欢迎页" 'location ~ ^/poker/welcome(\.html)?$ {' "$SINGLE_OUT"
dt_assert_contains "single: 请求体上限" "client_max_body_size 128k;" "$SINGLE_OUT"
dt_assert_contains "single: WebSocket Upgrade 映射" "map \$http_upgrade \$connection_upgrade {" "$SINGLE_OUT"
dt_assert_contains "single: WebSocket 超时" "proxy_read_timeout 3600s;" "$SINGLE_OUT"
dt_assert_contains "single: 日志不记录查询串" '$request_method $uri $server_protocol' "$SINGLE_OUT"
dt_assert_contains "single: 安全头 nosniff" 'add_header X-Content-Type-Options "nosniff" always;' "$SINGLE_OUT"
dt_assert_contains "single: TLSv1.2/1.3" "ssl_protocols TLSv1.2 TLSv1.3;" "$SINGLE_OUT"
dt_assert_not_contains "single: 不含 split 游戏域名" "server_name poker.example.test;" "$SINGLE_OUT"
dt_assert_not_contains "single: 不注入健康忠告" "healthGameNotice" "$SINGLE_OUT"

# 2) split：门户 + 游戏子域名 + 自定义证书目录/端口
reset_render_vars
SITE_MODE="split"
PUBLIC_HOST=""
PORTAL_HOSTS="example.com www.example.com"
GAME_DOMAIN="poker.example.com"
PORTAL_CERT_DIR="/etc/nginx/ssl/portal"
GAME_CERT_DIR="/etc/nginx/ssl/game"
HTTP_PORT="8080"
HTTPS_PORT="8443"
NODE_PORT="18080"
GAME_BASE_PATH="/cards/"
SPLIT_OUT="${TMP_DIR_TEST}/split.conf"
render_ok "$SPLIT_OUT" "split/system-custom"

dt_assert_contains "split: 门户 server_name" "server_name example.com www.example.com;" "$SPLIT_OUT"
dt_assert_contains "split: 游戏 server_name" "server_name poker.example.com;" "$SPLIT_OUT"
dt_assert_contains "split: HTTP server_name 含门户与游戏" "server_name example.com www.example.com poker.example.com;" "$SPLIT_OUT"
dt_assert_contains "split: 门户 /play/poker 跳转游戏根" "return 302 https://poker.example.com:8443/;" "$SPLIT_OUT"
dt_assert_contains "split: 门户证书目录" "ssl_certificate     /etc/nginx/ssl/portal/fullchain.pem;" "$SPLIT_OUT"
dt_assert_contains "split: 游戏证书目录" "ssl_certificate     /etc/nginx/ssl/game/fullchain.pem;" "$SPLIT_OUT"
dt_assert_contains "split: HTTPS 自定义端口跳转" 'return 301 https://$host:8443$request_uri;' "$SPLIT_OUT"
dt_assert_contains "split: 游戏子域名反代 Node" "proxy_pass http://127.0.0.1:18080;" "$SPLIT_OUT"
dt_assert_contains "split: 游戏屏蔽欢迎页" "location = /welcome.html {" "$SPLIT_OUT"
dt_assert_contains "split: 游戏屏蔽开发/测试/文档目录" 'location ~ ^/(data|dep|doc|test|source|node_modules|backups|backup|e2e|\.git|\.gitnexus|\.claude|\.opencode)(/|$) {' "$SPLIT_OUT"
dt_assert_contains "split: 游戏屏蔽说明文档" 'location ~ ^/(README|ARCHITECTURE|AGENTS|CLAUDE|CONTRIBUTING|SECURITY|LICENSE)(\.md|\.txt)?$ {' "$SPLIT_OUT"
dt_assert_contains "split: 游戏屏蔽开发配置" 'location ~ ^/(package\.json|package-lock\.json|opencode\.json|playwright\.config\.js|\.gitignore|\.env)$ {' "$SPLIT_OUT"
dt_assert_contains "split: 游戏路径不挂载 single 前缀" "location / {" "$SPLIT_OUT"
dt_assert_not_contains "split: 不含 single 游戏挂载前缀" "location /cards/ {" "$SPLIT_OUT"
dt_assert_not_contains "split: 不含 single 主机" "server_name 203.0.113.10;" "$SPLIT_OUT"
dt_assert_contains "split: 根路径不额外反向代理门户" "location / {" "$SPLIT_OUT"

# 3) user 模式：无 user 指令 + 高端口 + 相对跳转保留端口
reset_render_vars
SITE_MODE="single"
PUBLIC_HOST="203.0.113.10"
PORTAL_HOSTS="203.0.113.10"
GAME_DOMAIN=""
PORTAL_CERT_DIR="/home/ecs-user/tractor-poker-runtime/ssl/203.0.113.10"
GAME_CERT_DIR="$PORTAL_CERT_DIR"
APP_DIR="/home/ecs-user/tractor-poker-runtime/app"
HTTP_PORT="8080"
HTTPS_PORT="8443"
NODE_PORT="18080"
NGINX_USER_DIRECTIVE=""
USER_OUT="${TMP_DIR_TEST}/user-single.conf"
render_ok "$USER_OUT" "single/user"

if grep -q '^user ' "$USER_OUT"; then
    dt_fail "user 模式应省略 user 指令"
else
    dt_pass "user 模式省略 user 指令"
fi
dt_assert_contains "user 模式监听 HTTP 8080" "listen 8080;" "$USER_OUT"
dt_assert_contains "user 模式监听 HTTPS 8443" "listen 8443 ssl;" "$USER_OUT"
dt_assert_contains "user 模式 HTTP 跳转保留 HTTPS 端口" 'return 301 https://$host:8443$request_uri;' "$USER_OUT"
dt_assert_contains "user 模式 /play/poker 保留相对跳转" "return 302 /poker/;" "$USER_OUT"
dt_assert_contains "user 模式反代高端口 Node" "proxy_pass http://127.0.0.1:18080/" "$USER_OUT"
dt_assert_contains "user 模式欢迎页位于运行时 app" "alias /home/ecs-user/tractor-poker-runtime/app/dep/welcome.html;" "$USER_OUT"
dt_assert_contains "user 模式证书位于运行时 ssl" "ssl_certificate     /home/ecs-user/tractor-poker-runtime/ssl/203.0.113.10/fullchain.pem;" "$USER_OUT"

# 4) legacy HTTP/2 语法兼容
reset_render_vars
SITE_MODE="single"
PUBLIC_HOST="203.0.113.10"
PORTAL_HOSTS="203.0.113.10"
GAME_DOMAIN=""
NGINX_HTTP2_STYLE="legacy"
LEGACY_OUT="${TMP_DIR_TEST}/legacy.conf"
render_ok "$LEGACY_OUT" "legacy-http2"
dt_assert_contains "legacy 模式 listen ssl http2" "listen 443 ssl http2;" "$LEGACY_OUT"
dt_assert_not_contains "legacy 模式不含 http2 on;" "http2 on;" "$LEGACY_OUT"

# 5) 未替换占位符应拒绝输出
BAD_TPL="${TMP_DIR_TEST}/bad.tmpl"
printf 'events {}\nhttp { server { listen @@HTTP_PORT@@; @@UNKNOWN_KEY@@ } }\n' > "$BAD_TPL"
if ( tp_render_nginx "${TMP_DIR_TEST}/bad.conf" "$BAD_TPL" ) >/dev/null 2>&1; then
    dt_fail "残留未知占位符应失败"
else
    dt_pass "残留未知占位符应失败"
fi

# 6) 缺少模板应失败
if ( tp_render_nginx "${TMP_DIR_TEST}/missing-template.conf" "${TMP_DIR_TEST}/not-found.tmpl" ) >/dev/null 2>&1; then
    dt_fail "缺少模板应失败"
else
    dt_pass "缺少模板应失败"
fi

dt_finish
