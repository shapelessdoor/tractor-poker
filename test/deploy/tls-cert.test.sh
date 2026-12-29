#!/usr/bin/env bash
# tls-cert.sh 无 root/无真实证书签发桩测试：CLI 参数、root 守卫、配置/登记校验、
# 认证方式解析、证书 SAN/密钥匹配与部署前检查（不写入系统目录、不调用 certbot/nginx）。
set -Eeuo pipefail
TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=helpers.sh
. "$TEST_DIR/helpers.sh"

TLS_SCRIPT="${DEPLOY_REPO_ROOT}/dep/tls-cert.sh"
TMP_DIR_TEST="$(mktemp -d "${TMPDIR:-/tmp}/tp-tls-test.XXXXXX")"
export TMP_DIR_TEST
trap 'rm -rf "$TMP_DIR_TEST"' EXIT

RUN_OUT=""
RUN_RC=0

run_cli() {
    local out rc
    set +e
    out="$(bash "$TLS_SCRIPT" "$@" 2>&1)"
    rc=$?
    set -e
    RUN_OUT="$out"
    RUN_RC="$rc"
}

# 在隔离 bash 子进程中 source 脚本（不触发 main），用于验证纯函数/参数解析逻辑
run_sourced() {
    local code="$1" out rc
    set +e
    out="$(bash -c 'set -Eeuo pipefail; . "$1/dep/tls-cert.sh"; eval "$2"' _ "$DEPLOY_REPO_ROOT" "$code" 2>&1)"
    rc=$?
    set -e
    RUN_OUT="$out"
    RUN_RC="$rc"
}

out_contains() {
    local name="$1" needle="$2"
    if printf '%s\n' "$RUN_OUT" | grep -Fq -- "$needle"; then
        dt_pass "$name"
    else
        dt_fail "$name（输出缺少 [${needle}]）输出：${RUN_OUT}"
    fi
}

expect_cli_fail() {
    local name="$1" needle="$2"; shift 2
    run_cli "$@"
    if [ "$RUN_RC" -ne 0 ] && printf '%s\n' "$RUN_OUT" | grep -Fq -- "$needle"; then
        dt_pass "$name"
    else
        dt_fail "$name（rc=${RUN_RC}，期望错误含 [${needle}]）输出：${RUN_OUT}"
    fi
}

expect_sourced_ok() {
    local name="$1" needle="$2" code="$3"
    run_sourced "$code"
    if [ "$RUN_RC" -eq 0 ] && printf '%s\n' "$RUN_OUT" | grep -Fq -- "$needle"; then
        dt_pass "$name"
    else
        dt_fail "$name（rc=${RUN_RC}，期望输出含 [${needle}]）输出：${RUN_OUT}"
    fi
}

expect_sourced_fail() {
    local name="$1" needle="$2" code="$3"
    run_sourced "$code"
    if [ "$RUN_RC" -ne 0 ] && printf '%s\n' "$RUN_OUT" | grep -Fq -- "$needle"; then
        dt_pass "$name"
    else
        dt_fail "$name（rc=${RUN_RC}，期望错误含 [${needle}]）输出：${RUN_OUT}"
    fi
}

# ============================================================
# 1) CLI 用法 / root 守卫 / 参数解析
# ============================================================
run_cli --help
dt_assert_eq "--help 退出码" "$RUN_RC" "0"
out_contains "--help 输出用法" "用法（root 执行）"
out_contains "--help 列出子命令" "issue|renew|status|deploy-hook"

run_cli
dt_assert_eq "无参数返回 2" "$RUN_RC" "2"
out_contains "无参数打印用法" "用法（root 执行）"

expect_cli_fail "未知命令被拒绝" "未知命令" nope
expect_cli_fail "命令必须放最前" "命令必须放在最前面" --conf /tmp/x issue
expect_cli_fail "认证方式互斥（webroot/dns）" "认证方式选项互斥" issue --webroot /tmp --dns-plugin cloudflare
expect_cli_fail "认证方式互斥（webroot/manual）" "认证方式选项互斥" issue --webroot /tmp --manual-auth-hook /bin/true
expect_cli_fail "dns 凭据必须配合插件" "--dns-credentials 需配合 --dns-plugin 使用" issue --dns-credentials /tmp/creds.ini
expect_cli_fail "cleanup hook 必须配合 auth hook" "--manual-cleanup-hook 需配合 --manual-auth-hook 使用" issue --manual-cleanup-hook /bin/true
expect_cli_fail "manual challenge 取值校验" "--manual-challenge 仅支持" issue --manual-challenge bogus
expect_cli_fail "renew 不接受位置参数" "renew 不接受位置参数" renew example.com
expect_cli_fail "status 不接受位置参数" "status 不接受位置参数" status example.com
expect_cli_fail "deploy-hook 最多一个参数" "deploy-hook 最多接受一个" deploy-hook a b
expect_cli_fail "未知选项被拒绝" "未知选项" issue --not-an-option
run_cli issue --help
dt_assert_eq "issue --help 退出码" "$RUN_RC" "0"
out_contains "issue --help 输出用法" "用法（root 执行）"

if [ "$(id -u)" -ne 0 ]; then
    run_cli status --conf "${TMP_DIR_TEST}/no-such.conf"
    if [ "$RUN_RC" -ne 0 ] && printf '%s\n' "$RUN_OUT" | grep -Fq -- "必须使用 root 执行本脚本"; then
        dt_pass "非 root 调用被拒绝"
    else
        dt_fail "非 root 调用应要求 root（rc=${RUN_RC}）输出：${RUN_OUT}"
    fi
else
    dt_pass "当前为 root，跳过非 root 守卫断言（CLI 参数校验仍已覆盖）"
fi

# ============================================================
# 2) build_lineages / sanitize_name
# ============================================================
expect_sourced_ok "single lineage 生成" "single-poker.example.com|/ssl/single|poker.example.com|站点" \
    'SITE_MODE=single; PUBLIC_HOST=poker.example.com; PORTAL_CERT_DIR=/ssl/single; GAME_CERT_DIR=/ssl/single; build_lineages; printf "%s|%s|%s|%s\n" "${SPEC_NAMES[*]}" "${SPEC_DIRS[*]}" "${SPEC_DOMAINS[*]}" "${SPEC_LABELS[*]}"'

expect_sourced_ok "split 共享 SAN lineage 生成" "split-example.com|/ssl/shared|example.com poker.example.com www.example.com|共享 SAN" \
    'SITE_MODE=split; PORTAL_DOMAIN=example.com; PORTAL_HOSTS="example.com www.example.com"; GAME_DOMAIN=poker.example.com; PORTAL_CERT_DIR=/ssl/shared; GAME_CERT_DIR=/ssl/shared; build_lineages; printf "%s|%s|%s|%s\n" "${SPEC_NAMES[*]}" "${SPEC_DIRS[*]}" "${SPEC_DOMAINS[*]}" "${SPEC_LABELS[*]}"'

expect_sourced_ok "split 分离证书 lineage 生成" "portal-example.com game-poker.example.com|/ssl/portal /ssl/game|门户 游戏" \
    'SITE_MODE=split; PORTAL_DOMAIN=example.com; PORTAL_HOSTS="example.com www.example.com"; GAME_DOMAIN=poker.example.com; PORTAL_CERT_DIR=/ssl/portal; GAME_CERT_DIR=/ssl/game; build_lineages; printf "%s|%s|%s|%s\n" "${SPEC_NAMES[*]}" "${SPEC_DIRS[*]}" "${SPEC_LABELS[*]}"'

expect_sourced_ok "sanitize_name 归一化/小写/去非法字符" "www.example.com" \
    'printf "%s\n" "$(sanitize_name "WWW.Example.COM")"'
expect_sourced_ok "sanitize_name 空值回退 host" "host" \
    'printf "%s\n" "$(sanitize_name "///")"'

# ============================================================
# 3) deploy.conf 加载与配置校验（sourced）
# ============================================================
VALID_SYSTEM_CONF="${TMP_DIR_TEST}/system.conf"
cat > "$VALID_SYSTEM_CONF" <<'EOF'
DEPLOY_ENV=test
RUNTIME_MODE=system
SITE_MODE=single
TLS_MODE=selfsigned
HTTP_PORT=80
HTTPS_PORT=443
NODE_HOST=127.0.0.1
NODE_PORT=8080
APP_DIR=/opt/tractor-poker
DATA_DIR=/var/lib/tractor-poker/data
SERVICE_NAME=tractor-poker
BACKUP_DIR=/home/ecs-user/tractor-poker-backups
SSL_DIR=/etc/nginx/ssl/203.0.113.10
PORTAL_CERT_DIR=/etc/nginx/ssl/203.0.113.10
GAME_CERT_DIR=/etc/nginx/ssl/203.0.113.10
GAME_BASE_PATH=/poker/
PUBLIC_HOST=203.0.113.10
PORTAL_DOMAIN=203.0.113.10
PORTAL_HOSTS=203.0.113.10
PUBLIC_HOSTS=203.0.113.10
GAME_DOMAIN=
EOF
expect_sourced_ok "加载合法 system deploy.conf" "single selfsigned 203.0.113.10" \
    "CONF_FILE='${VALID_SYSTEM_CONF}'; load_deploy_config; printf '%s %s %s\n' \"\$SITE_MODE\" \"\$TLS_MODE\" \"\$PUBLIC_HOST\""

USER_CONF="${TMP_DIR_TEST}/user.conf"
sed -e 's/^RUNTIME_MODE=system$/RUNTIME_MODE=user/' \
    -e 's/^HTTP_PORT=80$/HTTP_PORT=8080/' \
    -e 's/^HTTPS_PORT=443$/HTTPS_PORT=8443/' \
    -e 's/^NODE_PORT=8080$/NODE_PORT=18080/' \
    -e 's#^APP_DIR=/opt/tractor-poker$#APP_DIR=/home/ecs-user/tractor-poker-runtime/app#' \
    -e 's#^DATA_DIR=/var/lib/tractor-poker/data$#DATA_DIR=/home/ecs-user/tractor-poker-runtime/data#' \
    -e 's#^SSL_DIR=/etc/nginx/ssl/203.0.113.10$#SSL_DIR=/home/ecs-user/tractor-poker-runtime/ssl/203.0.113.10#' \
    -e 's#^PORTAL_CERT_DIR=/etc/nginx/ssl/203.0.113.10$#PORTAL_CERT_DIR=/home/ecs-user/tractor-poker-runtime/ssl/203.0.113.10#' \
    -e 's#^GAME_CERT_DIR=/etc/nginx/ssl/203.0.113.10$#GAME_CERT_DIR=/home/ecs-user/tractor-poker-runtime/ssl/203.0.113.10#' \
    "$VALID_SYSTEM_CONF" > "$USER_CONF"
expect_sourced_fail "tls-cert 拒绝 user deploy.conf" "仅用于 system 模式" \
    "CONF_FILE='${USER_CONF}'; load_deploy_config"

OLD_CONF="${TMP_DIR_TEST}/old.conf"
cat > "$OLD_CONF" <<'EOF'
SITE_MODE=single
HTTPS_PORT=443
EOF
expect_sourced_fail "旧 schema deploy.conf 缺字段被拒绝" "deploy.conf 缺少字段" \
    "CONF_FILE='${OLD_CONF}'; load_deploy_config"

expect_sourced_fail "缺失 deploy.conf 被拒绝" "缺少或不可读配置文件" \
    "CONF_FILE='${TMP_DIR_TEST}/missing.conf'; load_deploy_config"

# ============================================================
# 4) 登记文件字段校验 validate_registry_values
# ============================================================
VALID_REG_CODE='
REG_LINEAGE="split-example.com"
REG_TARGET_DIR="/etc/nginx/ssl/example.com"
REG_DOMAINS="example.com poker.example.com www.example.com"
REG_CERTBOT_CERT_NAME="tp-split-example.com"
REG_WEBROOT="/var/www/html"
REG_EMAIL="ops@example.com"
REG_AUTH_METHOD="webroot"
REG_DNS_PLUGIN=""
REG_DNS_CREDENTIALS=""
REG_MANUAL_CHALLENGE="dns"
REG_MANUAL_AUTH_HOOK=""
REG_MANUAL_CLEANUP_HOOK=""
'
expect_sourced_ok "合法登记字段通过校验" "registry-ok" \
    "${VALID_REG_CODE} validate_registry_values; echo registry-ok"
expect_sourced_fail "登记 lineage 非法被拒绝" "lineage 名称非法" \
    "${VALID_REG_CODE} REG_LINEAGE='Bad Name'; validate_registry_values"
expect_sourced_fail "登记目标目录必须绝对路径" "证书目录必须是绝对路径" \
    "${VALID_REG_CODE} REG_TARGET_DIR='relative/dir'; validate_registry_values"
expect_sourced_fail "登记目标目录禁止 .." "证书目录非法" \
    "${VALID_REG_CODE} REG_TARGET_DIR='/etc/../ssl'; validate_registry_values"
expect_sourced_fail "登记域名集合必须规范化（小写去重）" "规范列表" \
    "${VALID_REG_CODE} REG_DOMAINS='Example.com'; validate_registry_values"
expect_sourced_fail "登记认证方式非法" "认证方式非法" \
    "${VALID_REG_CODE} REG_AUTH_METHOD='http'; validate_registry_values"
expect_sourced_fail "DNS 登记缺插件" "缺少 DNS 插件名" \
    "${VALID_REG_CODE} REG_AUTH_METHOD='dns'; validate_registry_values"
expect_sourced_fail "manual 登记缺 hook" "缺少 manual auth hook" \
    "${VALID_REG_CODE} REG_AUTH_METHOD='manual'; validate_registry_values"
expect_sourced_fail "manual challenge 非法" "manual challenge 非法" \
    "${VALID_REG_CODE} REG_AUTH_METHOD='manual'; REG_MANUAL_AUTH_HOOK='/bin/true'; REG_MANUAL_CHALLENGE='bogus'; validate_registry_values"

# ============================================================
# 5) resolve_auth_settings / build_certbot_auth_args
# ============================================================
AUTH_BASE='
AUTH_OPT=""; WEBROOT_OPT=""; DNS_PLUGIN_OPT=""; DNS_CREDENTIALS_OPT=""
MANUAL_AUTH_HOOK_OPT=""; MANUAL_CLEANUP_HOOK_OPT=""; EMAIL_OPT=""
MANUAL_CHALLENGE="dns"; HTTP_PORT=80
'
printf 'dummy\n' > "${TMP_DIR_TEST}/dns.ini"
expect_sourced_ok "默认 webroot 认证解析" "webroot|/var/www/html" \
    "${AUTH_BASE} resolve_auth_settings '${TMP_DIR_TEST}/none.conf' '/var/www/html' ''; printf '%s|%s\n' \"\$REG_AUTH_METHOD\" \"\$REG_WEBROOT\""

expect_sourced_ok "DNS 插件认证解析（去除 dns- 前缀）" "dns|cloudflare|${TMP_DIR_TEST}/dns.ini" \
    "${AUTH_BASE} AUTH_OPT='dns'; DNS_PLUGIN_OPT='dns-cloudflare'; DNS_CREDENTIALS_OPT='${TMP_DIR_TEST}/dns.ini'; resolve_auth_settings '${TMP_DIR_TEST}/none.conf' '/var/www/html' ''; printf '%s|%s|%s\n' \"\$REG_AUTH_METHOD\" \"\$REG_DNS_PLUGIN\" \"\$REG_DNS_CREDENTIALS\""

expect_sourced_ok "DNS certbot 参数构造" "--dns-cloudflare --dns-cloudflare-credentials ${TMP_DIR_TEST}/dns.ini" \
    "${AUTH_BASE} AUTH_OPT='dns'; DNS_PLUGIN_OPT='cloudflare'; DNS_CREDENTIALS_OPT='${TMP_DIR_TEST}/dns.ini'; resolve_auth_settings '${TMP_DIR_TEST}/none.conf' '/var/www/html' ''; build_certbot_auth_args; printf '%s\n' \"\${AUTH_ARGS[*]}\""

expect_sourced_ok "manual 认证与 hooks 参数构造" "--manual --preferred-challenges dns --manual-auth-hook /bin/true --manual-cleanup-hook /bin/false" \
    "${AUTH_BASE} AUTH_OPT='manual'; MANUAL_AUTH_HOOK_OPT='/bin/true'; MANUAL_CLEANUP_HOOK_OPT='/bin/false'; resolve_auth_settings '${TMP_DIR_TEST}/none.conf' '/var/www/html' ''; build_certbot_auth_args; printf '%s\n' \"\${AUTH_ARGS[*]}\""

expect_sourced_fail "manual 认证缺少 auth hook" "manual 认证必须提供 --manual-auth-hook" \
    "${AUTH_BASE} AUTH_OPT='manual'; resolve_auth_settings '${TMP_DIR_TEST}/none.conf' '/var/www/html' ''"

expect_sourced_fail "非法 EMAIL 被拒绝" "EMAIL 格式非法" \
    "${AUTH_BASE} EMAIL_OPT='bad@@example.com'; resolve_auth_settings '${TMP_DIR_TEST}/none.conf' '/var/www/html' ''"

expect_sourced_fail "相对 webroot 被拒绝" "webroot 必须是绝对路径" \
    "${AUTH_BASE} AUTH_OPT='webroot'; WEBROOT_OPT='relative/path'; resolve_auth_settings '${TMP_DIR_TEST}/none.conf' '/var/www/html' ''"

# ============================================================
# 6) 证书 SAN / 密钥匹配 / 部署前检查
# ============================================================
CERT_DIR_TEST="${TMP_DIR_TEST}/certs"
mkdir -p "$CERT_DIR_TEST"
if command -v openssl >/dev/null 2>&1; then
    openssl req -x509 -nodes -newkey rsa:2048 -days 2 \
        -keyout "${CERT_DIR_TEST}/key1.pem" -out "${CERT_DIR_TEST}/cert1.pem" \
        -subj "/CN=example.com" -addext "subjectAltName=DNS:example.com,DNS:www.example.com" >/dev/null 2>&1
    openssl req -x509 -nodes -newkey rsa:2048 -days 2 \
        -keyout "${CERT_DIR_TEST}/key2.pem" -out "${CERT_DIR_TEST}/cert2.pem" \
        -subj "/CN=wild.example.com" -addext "subjectAltName=DNS:*.example.com" >/dev/null 2>&1
    if [ -s "${CERT_DIR_TEST}/cert1.pem" ] && [ -s "${CERT_DIR_TEST}/key1.pem" ]; then
        dt_pass "测试证书生成"
        expect_sourced_ok "合法证书与私钥匹配" "pair-ok" \
            "if cert_pair_valid '${CERT_DIR_TEST}/cert1.pem' '${CERT_DIR_TEST}/key1.pem'; then echo pair-ok; else exit 1; fi"
        expect_sourced_fail "证书与不匹配私钥被拒绝" "pair-check-exit" \
            "if cert_pair_valid '${CERT_DIR_TEST}/cert1.pem' '${CERT_DIR_TEST}/key2.pem'; then echo pair-ok; else echo pair-check-exit; exit 1; fi"
        expect_sourced_ok "证书 SAN 覆盖所需域名" "san-ok" \
            "if cert_covers_domains '${CERT_DIR_TEST}/cert1.pem' 'example.com www.example.com'; then echo san-ok; else exit 1; fi"
        expect_sourced_fail "证书 SAN 缺域名被拒绝" "san-miss" \
            "if cert_covers_domains '${CERT_DIR_TEST}/cert1.pem' 'poker.example.com'; then echo san-ok; else echo san-miss; exit 1; fi"
        expect_sourced_ok "通配符证书覆盖单层子域" "wild-ok" \
            "if cert_covers_domains '${CERT_DIR_TEST}/cert2.pem' 'www.example.com'; then echo wild-ok; else exit 1; fi"
        expect_sourced_fail "通配符证书不覆盖 apex" "wild-apex-miss" \
            "if cert_covers_domains '${CERT_DIR_TEST}/cert2.pem' 'example.com'; then echo wild-ok; else echo wild-apex-miss; exit 1; fi"
    else
        dt_fail "测试证书生成失败（跳过证书函数断言）"
    fi
else
    dt_fail "缺少 openssl，无法测试证书函数"
fi

REG_MISSING_LIVE="${TMP_DIR_TEST}/reg-missing-live.conf"
cat > "$REG_MISSING_LIVE" <<EOF
REG_LINEAGE='single-example.com'
REG_TARGET_DIR='${TMP_DIR_TEST}/target'
REG_DOMAINS='example.com'
REG_CERTBOT_CERT_NAME='tp-single-example.com'
REG_WEBROOT='/var/www/html'
REG_EMAIL='ops@example.com'
REG_AUTH_METHOD='webroot'
REG_DNS_PLUGIN=''
REG_DNS_CREDENTIALS=''
REG_MANUAL_CHALLENGE='dns'
REG_MANUAL_AUTH_HOOK=''
REG_MANUAL_CLEANUP_HOOK=''
EOF
expect_sourced_fail "部署前发现 Let's Encrypt live 证书缺失" "证书文件缺失" \
    "LETSENCRYPT_LIVE_ROOT='${TMP_DIR_TEST}/live-empty'; deploy_certificate_from_live '${REG_MISSING_LIVE}'"

expect_sourced_ok "deploy-hook 忽略非本工具管理的证书" "忽略非 tractor-poker 管理的证书 lineage" \
    "REGISTRY_DIR='${TMP_DIR_TEST}/no-lineages'; POSITIONAL=('unknown-cert'); LINEAGE_FILTER=''; RENEWED_LINEAGE=''; cmd_deploy_hook"

expect_sourced_fail "deploy-hook 缺少 lineage 时报错" "deploy-hook 缺少 lineage" \
    "POSITIONAL=(); LINEAGE_FILTER=''; RENEWED_LINEAGE=''; cmd_deploy_hook"

dt_finish
