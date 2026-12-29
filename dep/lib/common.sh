#!/usr/bin/env bash
# ============================================================
# tractor-poker 部署公共库
# 提供日志、参数校验、配置加载、主机/路径归一化、自签证书等公共函数。
# 仅由 dep/ 下脚本 source，不单独执行。
# ============================================================
if [ -n "${TP_COMMON_SH_LOADED:-}" ]; then
    return 0
fi
TP_COMMON_SH_LOADED=1

TP_LOG_NAME="${TP_LOG_NAME:-tractor-poker}"

log()  { printf '\n[%s] %s\n' "$TP_LOG_NAME" "$*"; }
warn() { printf '[%s] 警告：%s\n' "$TP_LOG_NAME" "$*" >&2; }
die()  { printf '[%s] 错误：%s\n' "$TP_LOG_NAME" "$*" >&2; exit 1; }

tp_is_root() { [ "${EUID:-$(id -u)}" -eq 0 ]; }
tp_require_root() {
    tp_is_root || die "必须使用 root 执行本脚本"
}
tp_require_not_root() {
    ! tp_is_root || die "禁止使用 root 执行本脚本；请切换到普通部署用户"
}
tp_die() { die "$@"; }

tp_is_ipv4() {
    local ip="$1" octet
    [[ "$ip" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || return 1
    local IFS=.
    for octet in $ip; do
        [[ "$octet" =~ ^[0-9]{1,3}$ ]] || return 1
        [ "$((10#$octet))" -le 255 ] || return 1
    done
    return 0
}

tp_is_hostname() {
    local host="$1" label
    [ -n "$host" ] && [ "${#host}" -le 253 ] || return 1
    case "$host" in
        .*|*.|*..*) return 1 ;;
    esac
    local IFS=.
    for label in $host; do
        [ -n "$label" ] && [ "${#label}" -le 63 ] || return 1
        [[ "$label" =~ ^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?$ ]] || return 1
    done
    return 0
}

tp_is_host() {
    local host="$1"
    tp_is_ipv4 "$host" || tp_is_hostname "$host"
}

# 校验对外主机；production 禁止 IP，并把结果小写写入全局 TP_VALIDATED_HOST。
tp_validate_public_host() {
    local host="$1" context="${2:-主机}"
    local lower
    lower="$(printf '%s' "$host" | tr '[:upper:]' '[:lower:]')"
    if tp_is_ipv4 "$host"; then
        if [ "${DEPLOY_ENV:-production}" = "production" ]; then
            die "${context}不能使用 IP（production）：${host}"
        fi
        TP_VALIDATED_HOST="$host"
        return 0
    fi
    tp_is_hostname "$host" || die "${context}格式非法：${host}"
    if [ "${DEPLOY_ENV:-production}" = "production" ]; then
        case "$lower" in
            *.*) ;;
            *) die "${context}必须是完整域名（production）：${host}" ;;
        esac
    fi
    TP_VALIDATED_HOST="$lower"
}

tp_valid_port() {
    local port="$1"
    [[ "$port" =~ ^[0-9]+$ ]] && [ "$port" -ge 1 ] && [ "$port" -le 65535 ]
}

tp_normalize_game_base_path() {
    local p="${1:-/poker/}"
    [ -n "$p" ] || p="/poker/"
    case "$p" in
        /*) ;;
        *) p="/$p" ;;
    esac
    case "$p" in
        */) ;;
        *) p="${p}/" ;;
    esac
    [[ "$p" =~ ^/[A-Za-z0-9._~/-]+/$ ]] || die "GAME_BASE_PATH 格式非法：$1（仅允许 /、字母数字与 ._~-，且必须以 / 结尾）"
    case "$p" in
        */../*|*/./*|*//*) die "GAME_BASE_PATH 不能包含 ..、. 或重复斜杠：$p" ;;
        /api/|/play/|/welcome/) die "GAME_BASE_PATH 不能使用保留前缀：$p" ;;
        /img/|/css/|/js/|/dep/) die "GAME_BASE_PATH 不能占用静态资源目录：$p" ;;
    esac
    TP_NORMALIZED_BASE_PATH="$p"
}

tp_https_port_suffix() {
    local port="${1:-443}"
    if [ "$port" = "443" ]; then
        printf ''
    else
        printf ':%s' "$port"
    fi
}

tp_http_port_suffix() {
    local port="${1:-80}"
    if [ "$port" = "80" ]; then
        printf ''
    else
        printf ':%s' "$port"
    fi
}

tp_connect_host_for_bind() {
    local bind_host="${1:-127.0.0.1}"
    case "$bind_host" in
        0.0.0.0|::|'') printf '127.0.0.1' ;;
        *) printf '%s' "$bind_host" ;;
    esac
}

tp_require_dir_writable() {
    local dir="$1" desc="${2:-目录}"
    [ -d "$dir" ] || die "${desc}不存在：$dir"
    [ -w "$dir" ] || die "${desc}不可写：$dir"
}

tp_same_path() {
    local a b
    a="$(cd "$1" 2>/dev/null && pwd -P)" || return 1
    b="$(cd "$2" 2>/dev/null && pwd -P)" || return 1
    [ "$a" = "$b" ]
}

tp_normalize_domain_list() {
    local raw="$1" out="" d lower seen existing
    for d in $raw; do
        tp_is_ipv4 "$d" && die "Let's Encrypt 证书不支持 IP 地址：$d"
        tp_is_hostname "$d" || die "域名格式非法：$d"
        lower="$(printf '%s' "$d" | tr '[:upper:]' '[:lower:]')"
        seen=0
        for existing in $out; do
            [ "$existing" = "$lower" ] && seen=1 && break
        done
        if [ "$seen" -eq 0 ]; then
            out="${out:+$out }$lower"
        fi
    done
    [ -n "$out" ] || die "域名集合不能为空"
    TP_NORMALIZED_DOMAINS="$out"
}

tp_sorted_words() {
    printf '%s\n' $1 | sort -u | tr '\n' ' ' | sed 's/[[:space:]]*$//'
}

tp_same_domain_set() {
    local a b
    a="$(tp_sorted_words "$1")"
    b="$(tp_sorted_words "$2")"
    [ -n "$a" ] && [ "$a" = "$b" ]
}

# 校验并加载一份新 schema 的 deploy.conf；不兼容旧配置。
tp_load_deploy_conf() {
    local conf="${1:?缺少配置文件路径}"
    [ -r "$conf" ] || die "缺少或不可读配置文件：$conf"
    # shellcheck disable=SC1090
    . "$conf"
    local key
    for key in DEPLOY_ENV RUNTIME_MODE SITE_MODE TLS_MODE HTTP_PORT HTTPS_PORT NODE_HOST NODE_PORT APP_DIR DATA_DIR SERVICE_NAME BACKUP_DIR SSL_DIR GAME_BASE_PATH; do
        [ -n "${!key:-}" ] || die "deploy.conf 缺少字段 ${key}（旧版配置不兼容，请使用新脚本重新初始化）：$conf"
    done
    case "${SITE_MODE}" in
        single)
            : "${PUBLIC_HOST:?deploy.conf 缺少 PUBLIC_HOST}"
            : "${PORTAL_DOMAIN:?deploy.conf 缺少 PORTAL_DOMAIN}"
            : "${PORTAL_HOSTS:?deploy.conf 缺少 PORTAL_HOSTS}"
            : "${PUBLIC_HOSTS:?deploy.conf 缺少 PUBLIC_HOSTS}"
            ;;
        split)
            : "${PORTAL_DOMAIN:?deploy.conf 缺少 PORTAL_DOMAIN}"
            : "${PORTAL_HOSTS:?deploy.conf 缺少 PORTAL_HOSTS}"
            : "${GAME_DOMAIN:?deploy.conf 缺少 GAME_DOMAIN}"
            : "${PUBLIC_HOSTS:?deploy.conf 缺少 PUBLIC_HOSTS}"
            ;;
        *) die "deploy.conf 的 SITE_MODE 非法：${SITE_MODE}" ;;
    esac
    : "${PORTAL_CERT_DIR:=$SSL_DIR}"
    : "${GAME_CERT_DIR:=$SSL_DIR}"
    : "${GAME_DOMAIN:=}"
    : "${PUBLIC_HOST:=}"
    : "${EMAIL:=}"
}

# 校验当前全局配置语义；调用前需已设置全部字段。
# 允许通过 TP_ALLOW_SELFSIGNED=1 在生产临时接受自签证书（仅显式开关）。
tp_validate_profile() {
    case "${DEPLOY_ENV:-}" in production|test) ;; *) die "DEPLOY_ENV 仅支持 production 或 test：${DEPLOY_ENV:-}" ;; esac
    case "${RUNTIME_MODE:-}" in system|user) ;; *) die "RUNTIME_MODE 仅支持 system 或 user：${RUNTIME_MODE:-}" ;; esac
    case "${SITE_MODE:-}" in single|split) ;; *) die "SITE_MODE 仅支持 single 或 split：${SITE_MODE:-}" ;; esac
    case "${TLS_MODE:-}" in selfsigned|letsencrypt|manual) ;; *) die "TLS_MODE 仅支持 selfsigned/letsencrypt/manual：${TLS_MODE:-}" ;; esac

    tp_valid_port "$HTTP_PORT" || die "HTTP_PORT 非法：$HTTP_PORT"
    tp_valid_port "$HTTPS_PORT" || die "HTTPS_PORT 非法：$HTTPS_PORT"
    tp_valid_port "$NODE_PORT" || die "NODE_PORT 非法：$NODE_PORT"
    [ "$HTTP_PORT" != "$HTTPS_PORT" ] || die "HTTP_PORT 与 HTTPS_PORT 不能相同"
    [ "$HTTP_PORT" != "$NODE_PORT" ] || die "HTTP_PORT 与 NODE_PORT 不能相同"
    [ "$HTTPS_PORT" != "$NODE_PORT" ] || die "HTTPS_PORT 与 NODE_PORT 不能相同"
    tp_is_host "$NODE_HOST" || die "NODE_HOST 非法：$NODE_HOST"

    local h
    if [ "$SITE_MODE" = "single" ]; then
        tp_validate_public_host "$PUBLIC_HOST" "PUBLIC_HOST"
        h="$TP_VALIDATED_HOST"
        [ "$h" = "$(printf '%s' "$PUBLIC_HOST" | tr '[:upper:]' '[:lower:]')" ] || die "PUBLIC_HOST 应使用小写归一化主机：$PUBLIC_HOST"
        [ "$PORTAL_DOMAIN" = "$PUBLIC_HOST" ] || die "single 模式 PORTAL_DOMAIN 必须等于 PUBLIC_HOST"
        [ "$PORTAL_HOSTS" = "$PUBLIC_HOST" ] || die "single 模式 PORTAL_HOSTS 必须等于 PUBLIC_HOST"
        [ "$PUBLIC_HOSTS" = "$PUBLIC_HOST" ] || die "single 模式 PUBLIC_HOSTS 必须等于 PUBLIC_HOST"
        [ -z "${GAME_DOMAIN:-}" ] || die "single 模式 GAME_DOMAIN 必须为空（游戏由 GAME_BASE_PATH 挂载）"
        tp_normalize_game_base_path "$GAME_BASE_PATH"
        [ "$TP_NORMALIZED_BASE_PATH" = "$GAME_BASE_PATH" ] || die "GAME_BASE_PATH 必须归一化为 ${TP_NORMALIZED_BASE_PATH}：$GAME_BASE_PATH"
    else
        tp_validate_public_host "$PORTAL_DOMAIN" "PORTAL_DOMAIN"
        [ "$TP_VALIDATED_HOST" = "$PORTAL_DOMAIN" ] || die "PORTAL_DOMAIN 必须是归一化门户 apex：$PORTAL_DOMAIN"
        tp_is_ipv4 "$PORTAL_DOMAIN" && die "split 模式 PORTAL_DOMAIN 不能是 IP：$PORTAL_DOMAIN"
        for h in $PORTAL_HOSTS; do
            tp_is_hostname "$h" || die "PORTAL_HOSTS 含非法域名：$h"
        done
        local has_apex=0 has_www=0
        for h in $PORTAL_HOSTS; do
            [ "$h" = "$PORTAL_DOMAIN" ] && has_apex=1
            [ "$h" = "www.${PORTAL_DOMAIN}" ] && has_www=1
        done
        [ "$has_apex" -eq 1 ] || die "PORTAL_HOSTS 必须包含门户 apex：$PORTAL_DOMAIN"
        [ "$has_www" -eq 1 ] || die "split 模式 PORTAL_HOSTS 必须包含 www.${PORTAL_DOMAIN}"
        tp_is_hostname "${GAME_DOMAIN:-}" || die "GAME_DOMAIN 非法：${GAME_DOMAIN:-}"
        tp_is_ipv4 "$GAME_DOMAIN" && die "split 模式 GAME_DOMAIN 不能是 IP：$GAME_DOMAIN"
        [ "$GAME_DOMAIN" = "$(printf '%s' "$GAME_DOMAIN" | tr '[:upper:]' '[:lower:]')" ] || die "GAME_DOMAIN 应使用小写归一化域名：$GAME_DOMAIN"
        [ "$GAME_DOMAIN" != "$PORTAL_DOMAIN" ] || die "GAME_DOMAIN 不能与门户 apex 相同：$GAME_DOMAIN"
        [ "$GAME_DOMAIN" != "www.${PORTAL_DOMAIN}" ] || die "GAME_DOMAIN 不能是门户 www 域名：$GAME_DOMAIN"
        local expected_hosts
        expected_hosts="$(tp_sorted_words "$PORTAL_HOSTS $GAME_DOMAIN")"
        [ "$(tp_sorted_words "$PUBLIC_HOSTS")" = "$expected_hosts" ] || die "PUBLIC_HOSTS 应等于门户主机与游戏域名之和：$PUBLIC_HOSTS"
        [ -z "${PUBLIC_HOST:-}" ] || die "split 模式 PUBLIC_HOST 必须为空"
        tp_normalize_game_base_path "$GAME_BASE_PATH"
        [ "$TP_NORMALIZED_BASE_PATH" = "$GAME_BASE_PATH" ] || die "GAME_BASE_PATH 必须归一化为 ${TP_NORMALIZED_BASE_PATH}：$GAME_BASE_PATH"
    fi

    if [ "$DEPLOY_ENV" = "production" ] && [ "$TLS_MODE" = "selfsigned" ] && [ "${TP_ALLOW_SELFSIGNED:-0}" != "1" ]; then
        die "production 禁止自签证书（TLS_MODE=selfsigned）；请使用 letsencrypt 或 manual，仅调试时可显式传 --allow-selfsigned"
    fi
    if [ "$RUNTIME_MODE" = "user" ]; then
        for h in "$HTTP_PORT" "$HTTPS_PORT" "$NODE_PORT"; do
            [ "$h" -ge 1024 ] || die "user 模式必须使用非特权高端口（>=1024），当前：${HTTP_PORT}/${HTTPS_PORT}/${NODE_PORT}"
        done
    fi
    if [ "$RUNTIME_MODE" = "user" ] && [ "$TLS_MODE" = "letsencrypt" ]; then
        die "user 模式无法承担公网 80 端口的 Let's Encrypt HTTP-01；请使用 selfsigned（test）或 manual 证书（production，可配合 DNS-01 在外部签发）"
    fi
    if [ -n "${EMAIL:-}" ]; then
        case "$EMAIL" in
            *[[:space:]]*|*"'"*|*'"'*|*\\*|@*|*@|*@*@*) die "EMAIL 格式非法：$EMAIL" ;;
        esac
    fi
    if [ "$TLS_MODE" = "letsencrypt" ] && [ -z "${EMAIL:-}" ]; then
        warn "TLS_MODE=letsencrypt 但 EMAIL 为空；后续 tls-cert.sh issue 需要 --email 或自行提供 --register-unsafely-without-email"
    fi
}

# 生成自签证书：tp_ensure_selfsigned_cert <ssl_dir> <cn> <sans_csv>
# SAN 例子：DNS:example.com,DNS:www.example.com,IP:127.0.0.1
tp_ensure_selfsigned_cert() {
    local ssl_dir="$1" cn="$2" sans="$3"
    if [ "$(id -u)" -eq 0 ]; then
        install -d -m 0700 -o root -g root "$ssl_dir"
    else
        install -d -m 0700 "$ssl_dir"
    fi
    if [ -s "$ssl_dir/fullchain.pem" ] && [ -s "$ssl_dir/privkey.pem" ]; then
        chmod 0700 "$ssl_dir"
        chmod 0600 "$ssl_dir/privkey.pem" 2>/dev/null || true
        chmod 0644 "$ssl_dir/fullchain.pem" 2>/dev/null || true
        return 0
    fi
    if [ -e "$ssl_dir/fullchain.pem" ] || [ -e "$ssl_dir/privkey.pem" ]; then
        die "TLS 证书文件不完整（${ssl_dir} 下 fullchain.pem/privkey.pem 仅存在其一或为空）；为避免覆盖已有证书，请先补齐或删除后重跑"
    fi
    command -v openssl >/dev/null 2>&1 || die "缺少 openssl，无法生成自签证书"
    openssl req -x509 -nodes -newkey rsa:2048 -days 30 \
        -keyout "$ssl_dir/privkey.pem" -out "$ssl_dir/fullchain.pem" \
        -subj "/CN=${cn}" -addext "subjectAltName=${sans}" >/dev/null 2>&1 \
        || die "生成自签证书失败：$ssl_dir"
    chmod 0600 "$ssl_dir/privkey.pem"
    chmod 0644 "$ssl_dir/fullchain.pem"
}

# 打印自签证书 SAN 列表；输入主机列表（空格分隔）与模式。
tp_selfsigned_san() {
    local mode="$1" hosts="$2" h san="" seen=""
    for h in $hosts; do
        case " $seen " in *" $h "*) continue ;; esac
        seen="$seen $h"
        if tp_is_ipv4 "$h"; then
            san="${san:+$san,}IP:$h"
        else
            san="${san:+$san,}DNS:$h"
        fi
    done
    case " $seen " in
        *" localhost "*) ;;
        *) san="${san:+$san,}DNS:localhost" ;;
    esac
    case " $seen " in
        *" 127.0.0.1 "*) ;;
        *) san="${san:+$san,}IP:127.0.0.1" ;;
    esac
    printf '%s' "$san"
}
