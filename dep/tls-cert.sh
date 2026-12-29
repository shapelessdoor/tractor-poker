#!/usr/bin/env bash
# ============================================================
# tractor-poker 证书维护工具（root 执行）
# 职责：
#   - 读取 /etc/tractor-poker/deploy.conf 的拓扑与证书目录映射
#   - issue：用 certbot certonly 签发（默认 webroot /var/www/html；支持 DNS 插件与 manual hooks）
#   - renew：按本工具登记的 lineage 执行 certbot renew，并同步/校验稳定证书目录
#   - deploy-hook：certbot deploy hook 调用入口，负责 SAN/私钥校验、原子部署、Nginx 测试/reload、失败回滚 .prev
#   - status：只读展示配置映射、登记信息、证书 SAN/有效期/指纹与 live/稳定目录一致性
# 约束：
#   - 不使用 certbot --nginx 自动修改 Nginx 配置；统一模板配置由部署脚本维护
#   - 单域名独立证书；多域名默认合并为一张 SAN 证书统一维护（portal/game 分目录时各自独立）
#   - 不输出私钥内容；不把私钥/凭据写入仓库或日志
# ============================================================
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TP_LOG_NAME="tls-cert"
# shellcheck source=lib/common.sh
. "$SCRIPT_DIR/lib/common.sh"

CONF_FILE="/etc/tractor-poker/deploy.conf"
REGISTRY_ROOT="${TP_TLS_REGISTRY_ROOT:-/etc/tractor-poker/tls}"
REGISTRY_DIR="${REGISTRY_ROOT}/lineages"
INSTALL_DIR="${TP_TLS_INSTALL_DIR:-/usr/local/lib/tractor-poker-tls}"
INSTALLED_SCRIPT="${INSTALL_DIR}/tls-cert.sh"
CERTBOT_BIN="${CERTBOT_BIN:-certbot}"
NGINX_BIN="${NGINX_BIN:-/usr/sbin/nginx}"
NGINX_CONF_OVERRIDE="${NGINX_CONF:-}"
SYSTEMCTL_BIN="${SYSTEMCTL_BIN:-systemctl}"
LETSENCRYPT_LIVE_ROOT="${LETSENCRYPT_LIVE_ROOT:-/etc/letsencrypt/live}"
CERTBOT_DEPLOY_HOOK_DIR="${TP_TLS_HOOK_DIR:-/etc/letsencrypt/renewal-hooks/deploy}"
WEBROOT_DEFAULT="/var/www/html"

COMMAND=""
EMAIL_OPT=""
LINEAGE_FILTER=""
STAGING=0
DRY_RUN=0
FORCE=0
UPDATE_DOMAINS=0
AUTH_OPT=""
WEBROOT_OPT=""
DNS_PLUGIN_OPT=""
DNS_CREDENTIALS_OPT=""
MANUAL_AUTH_HOOK_OPT=""
MANUAL_CLEANUP_HOOK_OPT=""
MANUAL_CHALLENGE="dns"
POSITIONAL=()

# registry fields (loaded from /etc/tractor-poker/tls/lineages/<name>.conf)
REG_LINEAGE=""
REG_TARGET_DIR=""
REG_DOMAINS=""
REG_CERTBOT_CERT_NAME=""
REG_WEBROOT=""
REG_EMAIL=""
REG_AUTH_METHOD=""
REG_DNS_PLUGIN=""
REG_DNS_CREDENTIALS=""
REG_MANUAL_CHALLENGE=""
REG_MANUAL_AUTH_HOOK=""
REG_MANUAL_CLEANUP_HOOK=""

SPEC_NAMES=()
SPEC_DIRS=()
SPEC_DOMAINS=()
SPEC_LABELS=()

usage() {
    cat <<'EOF'
用法（root 执行）：
  bash dep/tls-cert.sh <issue|renew|status|deploy-hook> [选项] [域名...]

命令：
  issue [域名...]          按 deploy.conf 签发 Let's Encrypt 证书。
                           不传域名：single 签发唯一主机；split 共享目录合并签发所有门户/游戏域名；
                           split 分离证书目录时依次签发门户与游戏两张证书。
                           传域名时：域名集合必须与某个已配置目标一致（例如 split 共享需一次传齐
                           portal apex/www 与 game 子域名）。
  renew                   对本工具登记的 lineage 执行 certbot renew，并校验/同步稳定证书目录。
  status                  只读检查配置映射、登记信息、已部署证书 SAN/有效期/指纹及与 live 一致性。
  deploy-hook [lineage]   certbot deploy hook 入口；通常由 /etc/letsencrypt/renewal-hooks/deploy/tractor-poker
                           自动调用（也读取 RENEWED_LINEAGE 环境变量）。

选项：
  --conf <文件>             deploy.conf 路径，默认 /etc/tractor-poker/deploy.conf
  --email <邮箱>            ACME 账户邮箱；缺省读取 deploy.conf 的 EMAIL
  --webroot <目录>          使用 HTTP-01 webroot（默认 /var/www/html）
  --dns-plugin <名称>       使用 Certbot DNS 插件（如 cloudflare -> --dns-cloudflare）
  --dns-credentials <文件>  DNS 插件凭据文件（只传递路径，不读取/打印内容）
  --manual-auth-hook <命令> 使用 manual 认证并指定 auth hook（默认 DNS-01）
  --manual-cleanup-hook <命令> manual cleanup hook
  --manual-challenge <类型> manual preferred-challenges：dns（默认）/http/tls-alpn-01
  --staging                 使用 Let's Encrypt staging 环境（--staging）
  --dry-run                 只测试签发/续期流程，不部署、不写登记、不改 Nginx
  --force                   强制续期（--force-renewal）
  --update-domains          已有登记域名与 deploy.conf 变化时允许更新域名集合（--expand）
  --lineage <名称>          只处理指定 lineage（issue/renew/status）
  --help, -h                显示本帮助

认证方式默认为 webroot。DNS 插件与 manual hooks 属于 Let's Encrypt 认证方式，不是 TLS_MODE=manual
（TLS_MODE=manual 表示由人工把正式证书放入 deploy.conf 的稳定证书目录，status 可对其做 SAN/私钥检查）。
旧版 certbot --nginx 自动改配置流程已被移除。

安全说明：
  - 部署前强制校验证书 SAN 覆盖登记域名、私钥与证书公钥匹配。
  - 目标目录权限 700，私钥 600；替换前保留 fullchain.pem.prev / privkey.pem.prev。
  - 执行 nginx -t 与 reload 失败时自动恢复 .prev；日志不写私钥内容。
  - issue/renew 会安装自身与公共库到 /usr/local/lib/tractor-poker-tls，写入 certbot deploy hook，
    并尝试启用 certbot.timer（系统服务管理器不可用时仅告警）。

示例：
  sudo bash dep/tls-cert.sh issue --email ops@example.com
  sudo bash dep/tls-cert.sh issue example.com www.example.com poker.example.com --email ops@example.com
  sudo bash dep/tls-cert.sh issue --dns-plugin cloudflare --dns-credentials /root/.secrets/cf.ini
  sudo bash dep/tls-cert.sh issue --manual-auth-hook /usr/local/bin/dns-add.sh \
       --manual-cleanup-hook /usr/local/bin/dns-del.sh
  sudo bash dep/tls-cert.sh renew --dry-run
  sudo bash dep/tls-cert.sh status
EOF
}

parse_args() {
    [ $# -gt 0 ] || { usage; exit 2; }
    case "$1" in
        --help|-h|help) usage; exit 0 ;;
        --*) die "命令必须放在最前面（issue|renew|status|deploy-hook）：$1" ;;
        *) COMMAND="$1"; shift ;;
    esac
    case "$COMMAND" in
        issue|renew|status|deploy-hook) ;;
        *) die "未知命令：${COMMAND}（可用：issue|renew|status|deploy-hook）" ;;
    esac
    while [ $# -gt 0 ]; do
        case "$1" in
            --conf) [ $# -ge 2 ] || die "--conf 缺少参数"; CONF_FILE="$2"; shift 2 ;;
            --conf=*) CONF_FILE="${1#*=}"; shift ;;
            --email) [ $# -ge 2 ] || die "--email 缺少参数"; EMAIL_OPT="$2"; shift 2 ;;
            --email=*) EMAIL_OPT="${1#*=}"; shift ;;
            --lineage) [ $# -ge 2 ] || die "--lineage 缺少参数"; LINEAGE_FILTER="$2"; shift 2 ;;
            --lineage=*) LINEAGE_FILTER="${1#*=}"; shift ;;
            --webroot)
                [ $# -ge 2 ] || die "--webroot 缺少目录参数"
                [ -z "$AUTH_OPT" ] || [ "$AUTH_OPT" = "webroot" ] || die "认证方式选项互斥：--webroot/--dns-plugin/--manual-auth-hook 只能选一种"
                AUTH_OPT="webroot"; WEBROOT_OPT="$2"; shift 2 ;;
            --webroot=*)
                [ -z "$AUTH_OPT" ] || [ "$AUTH_OPT" = "webroot" ] || die "认证方式选项互斥：--webroot/--dns-plugin/--manual-auth-hook 只能选一种"
                AUTH_OPT="webroot"; WEBROOT_OPT="${1#*=}"; shift ;;
            --dns-plugin)
                [ $# -ge 2 ] || die "--dns-plugin 缺少插件名"
                [ -z "$AUTH_OPT" ] || [ "$AUTH_OPT" = "dns" ] || die "认证方式选项互斥：--webroot/--dns-plugin/--manual-auth-hook 只能选一种"
                AUTH_OPT="dns"; DNS_PLUGIN_OPT="$2"; shift 2 ;;
            --dns-plugin=*)
                [ -z "$AUTH_OPT" ] || [ "$AUTH_OPT" = "dns" ] || die "认证方式选项互斥：--webroot/--dns-plugin/--manual-auth-hook 只能选一种"
                AUTH_OPT="dns"; DNS_PLUGIN_OPT="${1#*=}"; shift ;;
            --dns-credentials) [ $# -ge 2 ] || die "--dns-credentials 缺少文件路径"; DNS_CREDENTIALS_OPT="$2"; shift 2 ;;
            --dns-credentials=*) DNS_CREDENTIALS_OPT="${1#*=}"; shift ;;
            --manual-auth-hook)
                [ $# -ge 2 ] || die "--manual-auth-hook 缺少命令参数"
                [ -z "$AUTH_OPT" ] || [ "$AUTH_OPT" = "manual" ] || die "认证方式选项互斥：--webroot/--dns-plugin/--manual-auth-hook 只能选一种"
                AUTH_OPT="manual"; MANUAL_AUTH_HOOK_OPT="$2"; shift 2 ;;
            --manual-auth-hook=*)
                [ -z "$AUTH_OPT" ] || [ "$AUTH_OPT" = "manual" ] || die "认证方式选项互斥：--webroot/--dns-plugin/--manual-auth-hook 只能选一种"
                AUTH_OPT="manual"; MANUAL_AUTH_HOOK_OPT="${1#*=}"; shift ;;
            --manual-cleanup-hook) [ $# -ge 2 ] || die "--manual-cleanup-hook 缺少命令参数"; MANUAL_CLEANUP_HOOK_OPT="$2"; shift 2 ;;
            --manual-cleanup-hook=*) MANUAL_CLEANUP_HOOK_OPT="${1#*=}"; shift ;;
            --manual-challenge) [ $# -ge 2 ] || die "--manual-challenge 缺少参数"; MANUAL_CHALLENGE="$2"; shift 2 ;;
            --manual-challenge=*) MANUAL_CHALLENGE="${1#*=}"; shift ;;
            --staging) STAGING=1; shift ;;
            --dry-run) DRY_RUN=1; shift ;;
            --force) FORCE=1; shift ;;
            --update-domains) UPDATE_DOMAINS=1; shift ;;
            --help|-h) usage; exit 0 ;;
            --) shift; while [ $# -gt 0 ]; do POSITIONAL+=("$1"); shift; done ;;
            --*) die "未知选项：$1（--help 查看用法）" ;;
            *) POSITIONAL+=("$1"); shift ;;
        esac
    done
    case "$COMMAND" in
        issue) ;;
        renew|status)
            [ "${#POSITIONAL[@]}" -eq 0 ] || die "${COMMAND} 不接受位置参数；如需筛选请用 --lineage <名称>"
            ;;
        deploy-hook)
            [ "${#POSITIONAL[@]}" -le 1 ] || die "deploy-hook 最多接受一个 lineage/证书名参数"
            ;;
    esac
    if [ -n "$DNS_CREDENTIALS_OPT" ] && [ "$AUTH_OPT" != "dns" ]; then
        die "--dns-credentials 需配合 --dns-plugin 使用"
    fi
    if [ -n "$MANUAL_CLEANUP_HOOK_OPT" ] && [ "$AUTH_OPT" != "manual" ]; then
        die "--manual-cleanup-hook 需配合 --manual-auth-hook 使用"
    fi
    case "$MANUAL_CHALLENGE" in dns|http|tls-alpn-01) ;; *) die "--manual-challenge 仅支持 dns/http/tls-alpn-01：$MANUAL_CHALLENGE" ;; esac
    if [ -n "$DNS_CREDENTIALS_OPT" ]; then
        [ -r "$DNS_CREDENTIALS_OPT" ] || die "DNS 凭据文件不存在或不可读：$DNS_CREDENTIALS_OPT"
    fi
}

load_deploy_config() {
    [ -r "$CONF_FILE" ] || die "缺少或不可读配置文件：${CONF_FILE}（通常由 ecs-root-setup.sh 生成）"
    tp_load_deploy_conf "$CONF_FILE"
    TP_ALLOW_SELFSIGNED=1
    tp_validate_profile
    if [ "$RUNTIME_MODE" != "system" ]; then
        die "tls-cert.sh 仅用于 system 模式（deploy.conf RUNTIME_MODE=${RUNTIME_MODE}）；user 模式禁止 root/letsencrypt，manual 证书请直接放入运行时证书目录"
    fi
    if [ -n "$DNS_CREDENTIALS_OPT" ]; then
        local perm
        perm="$(stat -c '%a' "$DNS_CREDENTIALS_OPT" 2>/dev/null || true)"
        if [[ "$perm" =~ ^[0-7]+$ ]] && (( (8#$perm & 8#077) != 0 )); then
            warn "DNS 凭据文件权限较宽（${perm}）：建议 chmod 600 ${DNS_CREDENTIALS_OPT}"
        fi
    fi
}

sanitize_name() {
    local raw="$1" safe hash
    safe="$(printf '%s' "$raw" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9.-]+/-/g; s/^-+//; s/-+$//')"
    [ -n "$safe" ] || safe="host"
    if [ "${#safe}" -gt 110 ]; then
        hash="$(printf '%s' "$raw" | sha256sum | awk '{print substr($1,1,12)}')"
        safe="${safe:0:90}-${hash}"
    fi
    printf '%s' "$safe"
}

build_lineages() {
    SPEC_NAMES=()
    SPEC_DIRS=()
    SPEC_DOMAINS=()
    SPEC_LABELS=()
    local portal_name game_name domains
    if [ "$SITE_MODE" = "single" ]; then
        domains="$(tp_sorted_words "$PUBLIC_HOST")"
        SPEC_NAMES+=("single-$(sanitize_name "$PUBLIC_HOST")")
        SPEC_DIRS+=("$PORTAL_CERT_DIR")
        SPEC_DOMAINS+=("$domains")
        SPEC_LABELS+=("站点")
    elif [ "$PORTAL_CERT_DIR" = "$GAME_CERT_DIR" ]; then
        domains="$(tp_sorted_words "$PORTAL_HOSTS $GAME_DOMAIN")"
        SPEC_NAMES+=("split-$(sanitize_name "$PORTAL_DOMAIN")")
        SPEC_DIRS+=("$PORTAL_CERT_DIR")
        SPEC_DOMAINS+=("$domains")
        SPEC_LABELS+=("共享 SAN")
    else
        portal_name="portal-$(sanitize_name "$PORTAL_DOMAIN")"
        game_name="game-$(sanitize_name "$GAME_DOMAIN")"
        SPEC_NAMES+=("$portal_name")
        SPEC_DIRS+=("$PORTAL_CERT_DIR")
        SPEC_DOMAINS+=("$(tp_sorted_words "$PORTAL_HOSTS")")
        SPEC_LABELS+=("门户")
        SPEC_NAMES+=("$game_name")
        SPEC_DIRS+=("$GAME_CERT_DIR")
        SPEC_DOMAINS+=("$(tp_sorted_words "$GAME_DOMAIN")")
        SPEC_LABELS+=("游戏")
    fi
}

registry_file_for() {
    printf '%s/%s.conf' "$REGISTRY_DIR" "$1"
}

load_registry() {
    local file="$1"
    [ -r "$file" ] || return 1
    REG_LINEAGE=""
    REG_TARGET_DIR=""
    REG_DOMAINS=""
    REG_CERTBOT_CERT_NAME=""
    REG_WEBROOT=""
    REG_EMAIL=""
    REG_AUTH_METHOD=""
    REG_DNS_PLUGIN=""
    REG_DNS_CREDENTIALS=""
    REG_MANUAL_CHALLENGE=""
    REG_MANUAL_AUTH_HOOK=""
    REG_MANUAL_CLEANUP_HOOK=""
    # registry 由本脚本以 root:root 0600 原子写入
    # shellcheck disable=SC1090
    . "$file"
    [ -n "$REG_LINEAGE" ] || return 1
    [ -n "$REG_TARGET_DIR" ] || return 1
    [ -n "$REG_DOMAINS" ] || return 1
    [ -n "$REG_CERTBOT_CERT_NAME" ] || return 1
    return 0
}

validate_registry_values() {
    [[ "$REG_LINEAGE" =~ ^[a-z0-9][a-z0-9.-]*$ ]] || die "登记文件 lineage 名称非法：$REG_LINEAGE"
    [[ "$REG_CERTBOT_CERT_NAME" =~ ^[A-Za-z0-9._-]+$ ]] || die "登记文件 Certbot 名称非法：$REG_CERTBOT_CERT_NAME"
    case "$REG_TARGET_DIR" in
        /*) ;;
        *) die "登记文件证书目录必须是绝对路径：$REG_TARGET_DIR" ;;
    esac
    [[ "$REG_TARGET_DIR" =~ ^/[A-Za-z0-9._/-]+$ ]] || die "登记文件证书目录包含非法字符：$REG_TARGET_DIR"
    case "$REG_TARGET_DIR" in
        *"/../"*|*"/.."|*"/./"*|*"/."|*"//"*|"/") die "登记文件证书目录非法：$REG_TARGET_DIR" ;;
    esac
    tp_normalize_domain_list "$REG_DOMAINS"
    [ "$TP_NORMALIZED_DOMAINS" = "$REG_DOMAINS" ] || die "登记文件域名集合应为规范列表：$REG_DOMAINS"
    case "${REG_AUTH_METHOD:-}" in
        webroot|dns|manual) ;;
        *) die "登记文件认证方式非法：${REG_AUTH_METHOD:-}" ;;
    esac
    if [ -n "${REG_WEBROOT:-}" ]; then
        case "$REG_WEBROOT" in
            /*) ;;
            *) die "登记文件 webroot 必须是绝对路径：$REG_WEBROOT" ;;
        esac
        [[ "$REG_WEBROOT" =~ ^/[A-Za-z0-9._/-]+$ ]] || die "登记文件 webroot 含非法字符：$REG_WEBROOT"
    fi
    if [ "$REG_AUTH_METHOD" = "dns" ]; then
        [ -n "${REG_DNS_PLUGIN:-}" ] || die "登记文件缺少 DNS 插件名"
        [[ "$REG_DNS_PLUGIN" =~ ^[a-z0-9][a-z0-9-]*$ ]] || die "登记文件 DNS 插件名非法：$REG_DNS_PLUGIN"
    fi
    if [ "$REG_AUTH_METHOD" = "manual" ]; then
        [ -n "${REG_MANUAL_AUTH_HOOK:-}" ] || die "登记文件缺少 manual auth hook"
        case "${REG_MANUAL_CHALLENGE:-dns}" in dns|http|tls-alpn-01) ;; *) die "登记文件 manual challenge 非法" ;; esac
    fi
}

write_registry() {
    local file="$1" tmp
    install -d -m 0700 -o root -g root "$REGISTRY_ROOT" "$REGISTRY_DIR"
    tmp="$(mktemp "${REGISTRY_DIR}/.${REG_LINEAGE}.XXXXXX")"
    {
        printf '# tractor-poker tls-cert registry (root-only; no private keys or credentials contents)\n'
        printf 'REG_LINEAGE=%q\n' "$REG_LINEAGE"
        printf 'REG_TARGET_DIR=%q\n' "$REG_TARGET_DIR"
        printf 'REG_DOMAINS=%q\n' "$REG_DOMAINS"
        printf 'REG_CERTBOT_CERT_NAME=%q\n' "$REG_CERTBOT_CERT_NAME"
        printf 'REG_WEBROOT=%q\n' "$REG_WEBROOT"
        printf 'REG_EMAIL=%q\n' "$REG_EMAIL"
        printf 'REG_AUTH_METHOD=%q\n' "$REG_AUTH_METHOD"
        printf 'REG_DNS_PLUGIN=%q\n' "$REG_DNS_PLUGIN"
        printf 'REG_DNS_CREDENTIALS=%q\n' "$REG_DNS_CREDENTIALS"
        printf 'REG_MANUAL_CHALLENGE=%q\n' "$REG_MANUAL_CHALLENGE"
        printf 'REG_MANUAL_AUTH_HOOK=%q\n' "$REG_MANUAL_AUTH_HOOK"
        printf 'REG_MANUAL_CLEANUP_HOOK=%q\n' "$REG_MANUAL_CLEANUP_HOOK"
    } > "$tmp"
    chmod 0600 "$tmp"
    chown root:root "$tmp" 2>/dev/null || true
    mv -f "$tmp" "$file"
}

install_runtime_assets() {
    local self src_lib libfile dest hook_dir hook_tmp
    self="$(readlink -f "$0" 2>/dev/null || printf '%s' "$0")"
    src_lib="${SCRIPT_DIR}/lib"
    install -d -m 0755 -o root -g root "$INSTALL_DIR" "${INSTALL_DIR}/lib"
    if [ "$self" != "$INSTALLED_SCRIPT" ]; then
        install -m 0755 -o root -g root "$self" "$INSTALLED_SCRIPT"
    fi
    for libfile in common.sh nginx-render.sh; do
        dest="${INSTALL_DIR}/lib/${libfile}"
        if [ -s "${src_lib}/${libfile}" ]; then
            if [ "$(readlink -f "${src_lib}/${libfile}" 2>/dev/null || true)" != "$(readlink -f "$dest" 2>/dev/null || true)" ]; then
                install -m 0644 -o root -g root "${src_lib}/${libfile}" "$dest"
            fi
        elif [ ! -s "$dest" ]; then
            die "安装证书工具公共库失败：缺少 ${src_lib}/${libfile}"
        fi
    done
    hook_dir="$CERTBOT_DEPLOY_HOOK_DIR"
    install -d -m 0755 -o root -g root "$hook_dir"
    hook_tmp="$(mktemp "${hook_dir}/.tractor-poker.XXXXXX")"
    cat > "$hook_tmp" <<EOF
#!/bin/sh
# 由 dep/tls-cert.sh 安装；certbot renew 成功后同步稳定证书目录并严格校验
exec /bin/bash ${INSTALLED_SCRIPT} deploy-hook
EOF
    chmod 0755 "$hook_tmp"
    chown root:root "$hook_tmp" 2>/dev/null || true
    mv -f "$hook_tmp" "${hook_dir}/tractor-poker"
    log "已安装证书工具到 ${INSTALL_DIR} 并写入 certbot deploy hook：${hook_dir}/tractor-poker"
    if command -v "$SYSTEMCTL_BIN" >/dev/null 2>&1 || [ -x "$SYSTEMCTL_BIN" ]; then
        if "$SYSTEMCTL_BIN" list-unit-files certbot.timer >/dev/null 2>&1 && \
            "$SYSTEMCTL_BIN" list-unit-files certbot.timer 2>/dev/null | grep -q '^certbot\.timer'; then
            if "$SYSTEMCTL_BIN" enable --now certbot.timer >/dev/null 2>&1; then
                log "已启用 certbot.timer"
            else
                warn "启用 certbot.timer 失败；请手工检查 systemctl status certbot.timer"
            fi
        else
            warn "未找到 certbot.timer systemd 单元；请确认 certbot 安装完整（可由 cron 执行 renew）"
        fi
    else
        warn "未找到系统服务管理器（${SYSTEMCTL_BIN}），跳过启用 certbot.timer"
    fi
}

certbot_cmd_check() {
    if [[ "$CERTBOT_BIN" == */* ]]; then
        [ -x "$CERTBOT_BIN" ] || die "Certbot 不可执行：$CERTBOT_BIN"
    else
        command -v "$CERTBOT_BIN" >/dev/null 2>&1 || die "找不到 certbot 命令：$CERTBOT_BIN（请由系统管理员安装 certbot）"
    fi
}

cert_pair_valid() {
    local cert="$1" key="$2" cert_pub key_pub
    [ -s "$cert" ] && [ -s "$key" ] || return 1
    openssl x509 -in "$cert" -noout >/dev/null 2>&1 || return 1
    openssl pkey -in "$key" -noout >/dev/null 2>&1 || return 1
    cert_pub="$(openssl x509 -in "$cert" -noout -pubkey 2>/dev/null || true)"
    key_pub="$(openssl pkey -in "$key" -outform PEM -pubout 2>/dev/null || true)"
    [ -n "$cert_pub" ] && [ "$cert_pub" = "$key_pub" ]
}

cert_covers_domains() {
    local cert="$1" domains="$2" san_lines d entry suffix prefix
    san_lines="$(openssl x509 -in "$cert" -noout -ext subjectAltName 2>/dev/null | tail -n +2 | tr ',' '\n' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
    [ -n "$san_lines" ] || return 1
    for d in $domains; do
        if tp_is_ipv4 "$d"; then
            printf '%s\n' "$san_lines" | grep -Fxq "IP Address:${d}" || return 1
        else
            if printf '%s\n' "$san_lines" | grep -Fxq "DNS:${d}"; then
                continue
            fi
            # 支持单层通配符证书：*.example.com 覆盖 www.example.com，但不覆盖 apex 或多层
            case "$d" in
                *.*)
                    suffix="${d#*.}"
                    prefix="${d%."$suffix"}"
                    if [[ "$prefix" != *.* ]] && printf '%s\n' "$san_lines" | grep -Fxq "DNS:*.${suffix}"; then
                        continue
                    fi
                    ;;
            esac
            return 1
        fi
    done
    return 0
}

validate_cert_artifacts() {
    local cert="$1" key="$2" domains="$3" desc="${4:-证书}"
    cert_pair_valid "$cert" "$key" || die "${desc}无效或证书与私钥不匹配：${cert} / ${key}"
    cert_covers_domains "$cert" "$domains" || die "${desc}的 SAN 未覆盖所需域名（${domains}）：${cert}"
}

cert_fingerprint() {
    openssl x509 -in "$1" -noout -fingerprint -sha256 2>/dev/null | sed 's/^.*=//' || true
}

show_cert_summary() {
    local cert="$1"
    openssl x509 -in "$cert" -noout -subject -issuer -dates -ext subjectAltName 2>/dev/null || true
}

nginx_test() {
    if [ -n "$NGINX_CONF_OVERRIDE" ]; then
        "$NGINX_BIN" -t -c "$NGINX_CONF_OVERRIDE"
    else
        "$NGINX_BIN" -t
    fi
}

nginx_reload() {
    "$SYSTEMCTL_BIN" reload nginx
}

rollback_cert_files() {
    local target_dir="$1" had_fc="$2" had_key="$3"
    if [ "$had_fc" -eq 1 ] && [ -s "${target_dir}/fullchain.pem.prev" ]; then
        install -m 0644 -o root -g root "${target_dir}/fullchain.pem.prev" "${target_dir}/fullchain.pem"
    else
        rm -f "${target_dir}/fullchain.pem"
    fi
    if [ "$had_key" -eq 1 ] && [ -s "${target_dir}/privkey.pem.prev" ]; then
        install -m 0600 -o root -g root "${target_dir}/privkey.pem.prev" "${target_dir}/privkey.pem"
    else
        rm -f "${target_dir}/privkey.pem"
    fi
}

deploy_certificate_from_live() {
    local reg_file="$1" live_name="${2:-}" target_dir had_fc=0 had_key=0 tmpdir=""
    load_registry "$reg_file" || die "无法读取证书登记文件：$reg_file"
    validate_registry_values
    target_dir="$REG_TARGET_DIR"
    [ -n "$live_name" ] || live_name="$REG_CERTBOT_CERT_NAME"
    local live_dir="${LETSENCRYPT_LIVE_ROOT}/${live_name}"
    local src_fc="${live_dir}/fullchain.pem" src_key="${live_dir}/privkey.pem"
    if [ ! -s "$src_fc" ] || [ ! -s "$src_key" ]; then
        die "Let's Encrypt 证书文件缺失：${src_fc} / ${src_key}（请先执行 tls-cert.sh issue）"
    fi
    validate_cert_artifacts "$src_fc" "$src_key" "$REG_DOMAINS" "${REG_LINEAGE} 新证书"

    install -d -m 0700 -o root -g root "$(dirname "$target_dir")" 2>/dev/null || true
    install -d -m 0700 -o root -g root "$target_dir"
    tmpdir="$(mktemp -d "${target_dir}/.tls-new.XXXXXX")"
    # 复制后再校验，避免对 symlink 目标误操作
    install -m 0644 -o root -g root "$src_fc" "${tmpdir}/fullchain.pem"
    install -m 0600 -o root -g root "$src_key" "${tmpdir}/privkey.pem"
    validate_cert_artifacts "${tmpdir}/fullchain.pem" "${tmpdir}/privkey.pem" "$REG_DOMAINS" "${REG_LINEAGE} 待部署证书"

    if [ -s "${target_dir}/fullchain.pem" ]; then
        cp -p "${target_dir}/fullchain.pem" "${target_dir}/fullchain.pem.prev"
        had_fc=1
    fi
    if [ -s "${target_dir}/privkey.pem" ]; then
        cp -p "${target_dir}/privkey.pem" "${target_dir}/privkey.pem.prev"
        chmod 0600 "${target_dir}/privkey.pem.prev" || true
        had_key=1
    fi

    mv -f "${tmpdir}/fullchain.pem" "${target_dir}/fullchain.pem"
    mv -f "${tmpdir}/privkey.pem" "${target_dir}/privkey.pem"
    rmdir "$tmpdir" 2>/dev/null || rm -rf "$tmpdir"
    chmod 0700 "$target_dir"
    chmod 0644 "${target_dir}/fullchain.pem"
    chmod 0600 "${target_dir}/privkey.pem"

    if ! nginx_test; then
        warn "新证书部署后 nginx -t 失败，恢复 .prev 并保留错误信息"
        rollback_cert_files "$target_dir" "$had_fc" "$had_key"
        nginx_test >/dev/null 2>&1 || true
        die "证书部署失败：nginx -t 未通过（已回滚 ${target_dir}）"
    fi
    if ! nginx_reload; then
        warn "新证书部署后 Nginx reload 失败，恢复 .prev"
        rollback_cert_files "$target_dir" "$had_fc" "$had_key"
        nginx_test >/dev/null 2>&1 || true
        nginx_reload >/dev/null 2>&1 || true
        die "证书部署失败：Nginx reload 未通过（已回滚 ${target_dir}）"
    fi
    log "证书已原子部署：${REG_LINEAGE} -> ${target_dir}（SAN: ${REG_DOMAINS}；Nginx 已 reload）"
}

resolve_auth_settings() {
    local reg_file="$1" conf_webroot="${2:-$WEBROOT_DEFAULT}"
    local default_webroot="$conf_webroot" default_email="${3:-}"
    local old_auth="" old_webroot="" old_plugin="" old_creds="" old_challenge="" old_auth_hook="" old_cleanup_hook="" old_cert_name=""
    old_webroot="$WEBROOT_DEFAULT"
    old_auth="webroot"
    old_challenge="dns"
    # 先读取已有登记，保留其认证/证书名设置（除非本次显式传入认证选项）
    if [ -r "$reg_file" ]; then
        load_registry "$reg_file" || die "已有登记文件损坏：$reg_file"
        validate_registry_values
        old_auth="$REG_AUTH_METHOD"
        old_webroot="${REG_WEBROOT:-$WEBROOT_DEFAULT}"
        old_plugin="$REG_DNS_PLUGIN"
        old_creds="$REG_DNS_CREDENTIALS"
        old_challenge="${REG_MANUAL_CHALLENGE:-dns}"
        old_auth_hook="$REG_MANUAL_AUTH_HOOK"
        old_cleanup_hook="$REG_MANUAL_CLEANUP_HOOK"
        old_cert_name="$REG_CERTBOT_CERT_NAME"
        default_webroot="$old_webroot"
        default_email="${REG_EMAIL:-$default_email}"
    fi
    REG_CERTBOT_CERT_NAME="$old_cert_name"
    REG_WEBROOT="$old_webroot"
    REG_EMAIL="${default_email:-}"
    REG_AUTH_METHOD="$old_auth"
    REG_DNS_PLUGIN="$old_plugin"
    REG_DNS_CREDENTIALS="$old_creds"
    REG_MANUAL_CHALLENGE="$old_challenge"
    REG_MANUAL_AUTH_HOOK="$old_auth_hook"
    REG_MANUAL_CLEANUP_HOOK="$old_cleanup_hook"
    if [ -n "$AUTH_OPT" ]; then
        REG_AUTH_METHOD="$AUTH_OPT"
        if [ "$AUTH_OPT" = "webroot" ]; then
            REG_WEBROOT="${WEBROOT_OPT:-$WEBROOT_DEFAULT}"
            REG_DNS_PLUGIN=""; REG_DNS_CREDENTIALS=""; REG_MANUAL_AUTH_HOOK=""; REG_MANUAL_CLEANUP_HOOK=""
        elif [ "$AUTH_OPT" = "dns" ]; then
            REG_DNS_PLUGIN="$(printf '%s' "$DNS_PLUGIN_OPT" | tr '[:upper:]' '[:lower:]')"
            REG_DNS_PLUGIN="${REG_DNS_PLUGIN#dns-}"
            [ -n "$REG_DNS_PLUGIN" ] || die "--dns-plugin 不能为空"
            [[ "$REG_DNS_PLUGIN" =~ ^[a-z0-9][a-z0-9-]*$ ]] || die "--dns-plugin 名称非法：$REG_DNS_PLUGIN"
            REG_DNS_CREDENTIALS="${DNS_CREDENTIALS_OPT:-}"
            REG_WEBROOT="${WEBROOT_DEFAULT}"
            REG_MANUAL_AUTH_HOOK=""; REG_MANUAL_CLEANUP_HOOK=""
        elif [ "$AUTH_OPT" = "manual" ]; then
            REG_MANUAL_AUTH_HOOK="$MANUAL_AUTH_HOOK_OPT"
            REG_MANUAL_CLEANUP_HOOK="$MANUAL_CLEANUP_HOOK_OPT"
            REG_MANUAL_CHALLENGE="$MANUAL_CHALLENGE"
            REG_WEBROOT="${WEBROOT_DEFAULT}"
            REG_DNS_PLUGIN=""; REG_DNS_CREDENTIALS=""
        fi
    fi
    if [ -n "$EMAIL_OPT" ]; then
        REG_EMAIL="$EMAIL_OPT"
    fi
    if [ -n "$REG_EMAIL" ]; then
        case "$REG_EMAIL" in
            *[[:space:]]*|*"'"*|*'"'*|*\\*|@*|*@|*@*@*) die "EMAIL 格式非法：$REG_EMAIL" ;;
        esac
    fi
    case "$REG_AUTH_METHOD" in
        webroot|dns|manual) ;;
        *) die "认证方式仅支持 webroot/dns/manual：$REG_AUTH_METHOD" ;;
    esac
    case "$REG_WEBROOT" in
        /*) ;;
        *) die "webroot 必须是绝对路径：$REG_WEBROOT" ;;
    esac
    if [ "$REG_AUTH_METHOD" = "dns" ]; then
        [ -n "$REG_DNS_PLUGIN" ] || die "DNS 认证缺少插件名"
        [[ "$REG_DNS_PLUGIN" =~ ^[a-z0-9][a-z0-9-]*$ ]] || die "DNS 插件名非法：$REG_DNS_PLUGIN"
    fi
    if [ "$REG_AUTH_METHOD" = "webroot" ] && [ "$HTTP_PORT" != "80" ]; then
        warn "Let's Encrypt HTTP-01 校验固定访问公网 80 端口，但 deploy.conf HTTP_PORT=${HTTP_PORT}；请确认 80->${HTTP_PORT} 转发或改用 --dns-plugin/--manual-auth-hook"
    fi
    if [ "$REG_AUTH_METHOD" = "manual" ] && [ -z "$REG_MANUAL_AUTH_HOOK" ]; then
        die "manual 认证必须提供 --manual-auth-hook"
    fi
}

build_certbot_auth_args() {
    AUTH_ARGS=()
    case "$REG_AUTH_METHOD" in
        webroot)
            install -d -m 0755 -o root -g root "$REG_WEBROOT" "${REG_WEBROOT}/.well-known/acme-challenge"
            AUTH_ARGS=(--webroot -w "$REG_WEBROOT")
            ;;
        dns)
            [ -n "$REG_DNS_PLUGIN" ] || die "DNS 认证缺少插件名"
            AUTH_ARGS+=("--dns-${REG_DNS_PLUGIN}")
            if [ -n "$REG_DNS_CREDENTIALS" ]; then
                [ -r "$REG_DNS_CREDENTIALS" ] || die "DNS 凭据文件不可读：$REG_DNS_CREDENTIALS"
                AUTH_ARGS+=("--dns-${REG_DNS_PLUGIN}-credentials" "$REG_DNS_CREDENTIALS")
            fi
            ;;
        manual)
            [ -n "$REG_MANUAL_AUTH_HOOK" ] || die "manual 认证缺少 auth hook"
            AUTH_ARGS+=(--manual --preferred-challenges "$REG_MANUAL_CHALLENGE" --manual-auth-hook "$REG_MANUAL_AUTH_HOOK")
            if [ -n "$REG_MANUAL_CLEANUP_HOOK" ]; then
                AUTH_ARGS+=(--manual-cleanup-hook "$REG_MANUAL_CLEANUP_HOOK")
            fi
            ;;
    esac
}

lineage_selected() {
    local name="$1"
    [ -z "$LINEAGE_FILTER" ] || [ "$LINEAGE_FILTER" = "$name" ]
}

select_specs_for_issue() {
    local i matched domains_arg=""
    local -a selected=()
    if [ "${#POSITIONAL[@]}" -gt 0 ]; then
        domains_arg="$(printf '%s ' "${POSITIONAL[@]}")"
        domains_arg="${domains_arg% }"
        tp_normalize_domain_list "$domains_arg"
        domains_arg="$TP_NORMALIZED_DOMAINS"
        for i in "${!SPEC_NAMES[@]}"; do
            if tp_same_domain_set "${SPEC_DOMAINS[$i]}" "$domains_arg"; then
                selected+=("$i")
            fi
        done
        if [ "${#selected[@]}" -eq 0 ]; then
            die "传入域名集合（${domains_arg}）与 deploy.conf 中任一证书目标不一致；请检查 --site-mode/主机参数，或先用 root 初始化脚本更新 deploy.conf"
        fi
    else
        for i in "${!SPEC_NAMES[@]}"; do selected+=("$i"); done
    fi
    SELECTED_SPECS=()
    for i in "${selected[@]}"; do
        if lineage_selected "${SPEC_NAMES[$i]}"; then
            SELECTED_SPECS+=("$i")
        fi
    done
    if [ "${#SELECTED_SPECS[@]}" -eq 0 ]; then
        if [ -n "$LINEAGE_FILTER" ]; then
            die "找不到指定 lineage：${LINEAGE_FILTER}（已配置：${SPEC_NAMES[*]}）"
        fi
        die "没有可处理的证书目标"
    fi
}

check_domains_eligible_for_le() {
    local domains="$1" d
    for d in $domains; do
        if tp_is_ipv4 "$d"; then
            die "Let's Encrypt 不支持 IP 证书：${d}；test 单域名 IP 请使用 TLS_MODE=selfsigned，或 production 使用域名 + manual 证书"
        fi
        tp_is_hostname "$d" || die "域名格式非法：$d"
    done
}

issue_one_lineage() {
    local spec_idx="$1"
    local name="${SPEC_NAMES[$spec_idx]}" target_dir="${SPEC_DIRS[$spec_idx]}"
    local domains="${SPEC_DOMAINS[$spec_idx]}" label="${SPEC_LABELS[$spec_idx]}"
    local reg_file cert_name="" reg_existed=0 old_domains="" domains_changed=0
    local email_effective auth_args certbot_args=()
    local fresh_cert_name="tp-${name}"

    check_domains_eligible_for_le "$domains"
    reg_file="$(registry_file_for "$name")"
    if [ -r "$reg_file" ]; then
        reg_existed=1
        load_registry "$reg_file" || die "已有登记文件损坏：${reg_file}"
        validate_registry_values
        old_domains="$REG_DOMAINS"
        if ! tp_same_domain_set "$old_domains" "$domains"; then
            domains_changed=1
            if [ "$UPDATE_DOMAINS" -ne 1 ]; then
                die "lineage ${name} 的已登记域名（${old_domains}）与当前 deploy.conf（${domains}）不一致；确认要变更域名集合请加 --update-domains"
            fi
        fi
    fi

    resolve_auth_settings "$reg_file" "$WEBROOT_DEFAULT" "${EMAIL:-}"
    cert_name="${REG_CERTBOT_CERT_NAME:-}"
    if [ -z "$cert_name" ]; then cert_name="$fresh_cert_name"; fi
    REG_LINEAGE="$name"
    REG_TARGET_DIR="$target_dir"
    REG_DOMAINS="$domains"
    REG_CERTBOT_CERT_NAME="$cert_name"
    validate_registry_values

    build_certbot_auth_args
    auth_args=("${AUTH_ARGS[@]}")
    if [ -n "${REG_EMAIL:-}" ]; then
        email_effective="$REG_EMAIL"
    else
        email_effective=""
    fi

    certbot_args=(certonly --non-interactive --agree-tos --cert-name "$cert_name")
    if [ -n "$email_effective" ]; then
        certbot_args+=(--email "$email_effective")
    else
        certbot_args+=(--register-unsafely-without-email)
        warn "未配置 EMAIL 且未传 --email，将使用 --register-unsafely-without-email"
    fi
    local d
    for d in $domains; do certbot_args+=(-d "$d"); done
    certbot_args+=("${auth_args[@]}")
    if [ "$domains_changed" -eq 1 ] || [ "$UPDATE_DOMAINS" -eq 1 ]; then
        certbot_args+=(--expand)
    fi
    if [ "$STAGING" -eq 1 ]; then certbot_args+=(--staging); fi
    if [ "$DRY_RUN" -eq 1 ]; then
        certbot_args+=(--dry-run)
    elif [ "$FORCE" -eq 1 ]; then
        certbot_args+=(--force-renewal)
    fi

    log "签发${label}证书：lineage=${name} certbot_name=${cert_name} domains=${domains} auth=${REG_AUTH_METHOD}（certbot certonly，不使用 --nginx）"
    if [ "$DRY_RUN" -eq 1 ]; then
        log "dry-run：跳过登记写入、稳定目录部署与 Nginx reload"
    else
        install_runtime_assets
    fi
    "$CERTBOT_BIN" "${certbot_args[@]}" || die "certbot 签发失败：lineage=${name}（请检查域名解析、80 端口/ACME webroot 或 DNS 插件配置）"

    if [ "$DRY_RUN" -eq 1 ]; then
        log "dry-run 完成：${name} 未部署证书、未修改 Nginx"
        return 0
    fi

    write_registry "$reg_file"
    if [ "$STAGING" -eq 1 ]; then
        warn "已使用 staging 证书；证书不受公网信任，仅用于测试签发流程"
    fi
    deploy_certificate_from_live "$reg_file" "$cert_name"
}

cmd_issue() {
    build_lineages
    select_specs_for_issue
    local i
    for i in "${SELECTED_SPECS[@]}"; do
        check_domains_eligible_for_le "${SPEC_DOMAINS[$i]}"
    done
    certbot_cmd_check
    for i in "${SELECTED_SPECS[@]}"; do
        issue_one_lineage "$i"
    done
    log "issue 命令完成（共 ${#SELECTED_SPECS[@]} 个证书目标）"
}

selected_registry_files_for_renew() {
    local f name
    REGISTRY_FILES=()
    if [ ! -d "$REGISTRY_DIR" ]; then
        return 0
    fi
    while IFS= read -r f; do
        [ -n "$f" ] || continue
        if load_registry "$f"; then
            name="$REG_LINEAGE"
            if lineage_selected "$name"; then
                REGISTRY_FILES+=("$f")
            fi
        fi
    done < <(find "$REGISTRY_DIR" -maxdepth 1 -type f -name '*.conf' -print | sort)
    if [ -n "$LINEAGE_FILTER" ] && [ "${#REGISTRY_FILES[@]}" -eq 0 ]; then
        die "找不到指定 lineage 登记：${LINEAGE_FILTER}"
    fi
}

cmd_renew() {
    certbot_cmd_check
    selected_registry_files_for_renew
    if [ "${#REGISTRY_FILES[@]}" -eq 0 ]; then
        die "尚无 tls-cert 登记的证书 lineage（请先执行 tls-cert.sh issue）"
    fi
    if [ "$DRY_RUN" -eq 0 ]; then
        install_runtime_assets
    fi
    local f cert_name
    for f in "${REGISTRY_FILES[@]}"; do
        load_registry "$f" || die "无法读取登记文件：$f"
        validate_registry_values
        cert_name="$REG_CERTBOT_CERT_NAME"
        if [ ! -r "${LETSENCRYPT_LIVE_ROOT}/${cert_name}/fullchain.pem" ]; then
            warn "跳过续期检查：live 目录不存在 ${LETSENCRYPT_LIVE_ROOT}/${cert_name}（lineage=${REG_LINEAGE}，可重新 issue）"
            continue
        fi
        local renew_args=(renew --non-interactive --cert-name "$cert_name")
        if [ "$DRY_RUN" -eq 1 ]; then
            renew_args+=(--dry-run)
        elif [ "$FORCE" -eq 1 ]; then
            renew_args+=(--force-renewal)
        fi
        log "续期检查：lineage=${REG_LINEAGE} certbot_name=${cert_name}"
        "$CERTBOT_BIN" "${renew_args[@]}" || die "certbot renew 失败：lineage=${REG_LINEAGE}"
        if [ "$DRY_RUN" -eq 0 ]; then
            deploy_certificate_from_live "$f" "$cert_name"
        else
            log "dry-run：跳过 ${REG_LINEAGE} 的稳定目录同步与 Nginx reload"
        fi
    done
    log "renew 命令完成"
}

cmd_deploy_hook() {
    local arg="${POSITIONAL[0]:-${LINEAGE_FILTER:-}}" cert_name="" f found="" reg_name
    if [ -n "$arg" ]; then
        if [[ "$arg" == */* ]]; then
            cert_name="$(basename "$arg")"
        else
            cert_name="$arg"
        fi
    elif [ -n "${RENEWED_LINEAGE:-}" ]; then
        cert_name="$(basename "$RENEWED_LINEAGE")"
    fi
    [ -n "$cert_name" ] || die "deploy-hook 缺少 lineage：请设置 RENEWED_LINEAGE 或传入 certbot 证书名/路径"
    if [ -d "$REGISTRY_DIR" ]; then
        while IFS= read -r f; do
            [ -n "$f" ] || continue
            if load_registry "$f"; then
                reg_name="${REG_LINEAGE:-}"
                if [ "$REG_CERTBOT_CERT_NAME" = "$cert_name" ] || [ "$reg_name" = "$cert_name" ] || [ "$(basename "$f" .conf)" = "$cert_name" ]; then
                    found="$f"
                    break
                fi
            fi
        done < <(find "$REGISTRY_DIR" -maxdepth 1 -type f -name '*.conf' -print | sort)
    fi
    if [ -z "$found" ]; then
        # certbot 可能续期了不归本工具管理的其它证书；deploy hook 不应因此阻断其它证书续期
        log "忽略非 tractor-poker 管理的证书 lineage：${cert_name}"
        return 0
    fi
    load_registry "$found" || die "无法读取登记文件：${found}"
    log "deploy-hook：同步 ${REG_LINEAGE}（${REG_DOMAINS}）到 ${REG_TARGET_DIR}"
    deploy_certificate_from_live "$found" "$REG_CERTBOT_CERT_NAME"
}

cmd_status() {
    build_lineages
    if [ -n "$LINEAGE_FILTER" ]; then
        local filtered=() i
        for i in "${!SPEC_NAMES[@]}"; do
            if [ "${SPEC_NAMES[$i]}" = "$LINEAGE_FILTER" ]; then filtered+=("$i"); fi
        done
        if [ "${#filtered[@]}" -eq 0 ]; then
            echo "配置目标：${SPEC_NAMES[*]}" >&2
            die "找不到指定 lineage：${LINEAGE_FILTER}"
        fi
        SELECTED_SPECS=("${filtered[@]}")
    else
        SELECTED_SPECS=()
        for i in "${!SPEC_NAMES[@]}"; do SELECTED_SPECS+=("$i"); done
    fi

    local rc=0 idx name target_dir domains label reg_file cert key live_fc live_key target_fp live_fp
    echo "配置：$CONF_FILE；env=${DEPLOY_ENV} site=${SITE_MODE} tls=${TLS_MODE}"
    for idx in "${SELECTED_SPECS[@]}"; do
        name="${SPEC_NAMES[$idx]}"; target_dir="${SPEC_DIRS[$idx]}"
        domains="${SPEC_DOMAINS[$idx]}"; label="${SPEC_LABELS[$idx]}"
        reg_file="$(registry_file_for "$name")"
        echo "------------------------------------------------------------"
        echo "[${label}] lineage=${name}  目标目录=${target_dir}"
        echo "  期望域名：${domains}"
        if [ -r "$reg_file" ]; then
            if load_registry "$reg_file"; then
                echo "  登记：certbot_name=${REG_CERTBOT_CERT_NAME} auth=${REG_AUTH_METHOD} webroot=${REG_WEBROOT:-} email=${REG_EMAIL:-<空>}"
                echo "  登记日期/范围：${REG_DOMAINS}"
                if ! tp_same_domain_set "$REG_DOMAINS" "$domains"; then
                    warn "登记域名与当前配置不一致（可执行 issue --update-domains 更新）"
                    rc=1
                fi
            else
                echo "  登记文件损坏：${reg_file}"; rc=1
            fi
        else
            echo "  登记：尚未签发（无 ${reg_file}）"
            if [ "$TLS_MODE" = "letsencrypt" ]; then rc=1; fi
        fi
        cert="${target_dir}/fullchain.pem"
        key="${target_dir}/privkey.pem"
        if [ -s "$cert" ] && [ -s "$key" ]; then
            if cert_pair_valid "$cert" "$key"; then
                target_fp="$(cert_fingerprint "$cert")"
                echo "  已部署证书：${cert}"
                echo "  指纹(SHA256)：${target_fp}"
                show_cert_summary "$cert" | sed 's/^/  /'
                if ! cert_covers_domains "$cert" "$domains"; then
                    warn "已部署证书 SAN 未覆盖当前域名：${domains}"
                    rc=1
                fi
                if [ -r "$reg_file" ] && load_registry "$reg_file"; then
                    live_fc="${LETSENCRYPT_LIVE_ROOT}/${REG_CERTBOT_CERT_NAME}/fullchain.pem"
                    live_key="${LETSENCRYPT_LIVE_ROOT}/${REG_CERTBOT_CERT_NAME}/privkey.pem"
                    if [ -s "$live_fc" ] && [ -s "$live_key" ]; then
                        live_fp="$(cert_fingerprint "$live_fc")"
                        if [ "$target_fp" = "$live_fp" ]; then
                            echo "  与 Let's Encrypt live 一致：是"
                        else
                            warn "稳定目录证书与 Let's Encrypt live 不一致（live 指纹 ${live_fp}）；可执行 tls-cert.sh deploy-hook ${REG_CERTBOT_CERT_NAME} 或 renew"
                            rc=1
                        fi
                    else
                        warn "Let's Encrypt live 目录不存在：${LETSENCRYPT_LIVE_ROOT}/${REG_CERTBOT_CERT_NAME}"
                        rc=1
                    fi
                fi
            else
                echo "  已部署证书无效或私钥不匹配：${cert} / ${key}"; rc=1
            fi
        else
            echo "  稳定目录缺少证书文件（${cert} / ${key}）"
            rc=1
        fi
    done
    echo "------------------------------------------------------------"
    if command -v "$SYSTEMCTL_BIN" >/dev/null 2>&1 || [ -x "$SYSTEMCTL_BIN" ]; then
        local timer_state
        timer_state="$("$SYSTEMCTL_BIN" is-enabled certbot.timer 2>/dev/null || true)"
        echo "certbot.timer：${timer_state:-unknown}"
    fi
    if [ "$rc" -eq 0 ]; then
        log "证书状态检查通过"
    else
        warn "证书状态检查存在问题（rc=${rc}）"
    fi
    return "$rc"
}

main() {
    parse_args "$@"
    tp_require_root
    if [ "$COMMAND" = "deploy-hook" ]; then
        cmd_deploy_hook
        return 0
    fi
    load_deploy_config
    case "$COMMAND" in
        issue) cmd_issue ;;
        renew) cmd_renew ;;
        status) cmd_status ;;
        *) die "未知命令：$COMMAND" ;;
    esac
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
    main "$@"
fi
