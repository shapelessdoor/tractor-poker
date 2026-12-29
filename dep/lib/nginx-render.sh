#!/usr/bin/env bash
# ============================================================
# 统一 Nginx 模板渲染库
# 输入：当前 shell 中已加载并校验的配置字段
# 输出：完整主配置（events/http 全量），供 system / user 两种运行模式复用
# ============================================================
if [ -n "${TP_NGINX_RENDER_SH_LOADED:-}" ]; then
    return 0
fi
TP_NGINX_RENDER_SH_LOADED=1

tp_nginx_escape_regex() {
    printf '%s' "$1" | sed -E 's/[][(){}.+*?^$|\\]/\\&/g'
}

# tp_render_nginx <output_file> [template_file]
# 依赖变量：
#   SITE_MODE APP_DIR HTTP_PORT HTTPS_PORT NODE_HOST NODE_PORT GAME_BASE_PATH
#   PUBLIC_HOST PORTAL_HOSTS GAME_DOMAIN GAME_DOMAIN(可为空) PORTAL_CERT_DIR GAME_CERT_DIR
#   ACME_ROOT ERROR_LOG ACCESS_LOG PID_FILE MIME_TYPES TMP_DIR
# 可选：
#   NGINX_USER_DIRECTIVE（如 "user www-data;"，user 模式留空）
#   NGINX_HTTP2_STYLE=modern|legacy（默认 modern：listen ... ssl; + http2 on;）
tp_render_nginx() {
    local out="$1"
    local template="${2:-${TP_NGINX_TEMPLATE:-}}"
    [ -n "$template" ] || die "缺少 Nginx 模板路径"
    [ -s "$template" ] || die "找不到 Nginx 模板：$template"
    [ -n "${SITE_MODE:-}" ] || die "渲染 Nginx 配置前未设置 SITE_MODE"

    local base="${GAME_BASE_PATH:-/poker/}"
    local base_no_slash="${base%/}"
    [ -n "$base_no_slash" ] || die "GAME_BASE_PATH 不能为 /"
    local base_re
    base_re="$(tp_nginx_escape_regex "$base_no_slash")"

    local http_server_names single_host game_entry_url redirect_authority
    local http2_style="${NGINX_HTTP2_STYLE:-modern}"
    local http2_suffix="" http2_directive="http2 on;"
    if [ "$http2_style" = "legacy" ]; then
        http2_suffix=" http2"
        http2_directive=""
    fi

    local https_suffix
    https_suffix="$(tp_https_port_suffix "${HTTPS_PORT}")"

    if [ "$SITE_MODE" = "single" ]; then
        single_host="${PUBLIC_HOST}"
        http_server_names="${PUBLIC_HOST}"
        game_entry_url="${base}"
    else
        single_host=""
        http_server_names="${PORTAL_HOSTS} ${GAME_DOMAIN}"
        game_entry_url="https://${GAME_DOMAIN}${https_suffix}/"
    fi
    redirect_authority="\$host${https_suffix}"

    local filtered
    filtered="$(mktemp)"
    awk -v mode="$SITE_MODE" '
        /^[[:space:]]*# @@IF:SINGLE@@/ { if (mode != "single") skip = 1; next }
        /^[[:space:]]*# @@IF:SPLIT@@/  { if (mode != "split")  skip = 1; next }
        /^[[:space:]]*# @@ENDIF@@/     { skip = 0; next }
        !skip { print }
    ' "$template" > "$filtered" || { rm -f "$filtered"; die "Nginx 模板条件块处理失败：$template"; }

    local content
    content="$(cat "$filtered")"
    rm -f "$filtered"

    # 避免 Bash 5.2 patsub_replacement 把 replacement 中的 & 当作匹配内容
    shopt -u patsub_replacement 2>/dev/null || true

    local key val
    local -a keys=(
        USER_DIRECTIVE ERROR_LOG PID_FILE MIME_TYPES TMP_DIR ACCESS_LOG
        HTTP_PORT HTTPS_PORT HTTP_SERVER_NAMES HTTPS_REDIRECT_AUTHORITY
        HTTPS2_LISTEN_SUFFIX HTTP2_DIRECTIVE HTTP2_LISTEN_SUFFIX
        ACME_ROOT NODE_HOST NODE_PORT APP_DIR
        SINGLE_HOST SINGLE_CERT_DIR
        PORTAL_HOSTS PORTAL_CERT_DIR GAME_DOMAIN GAME_CERT_DIR
        GAME_BASE_PATH GAME_BASE_NO_SLASH GAME_PREFIX_RE GAME_ENTRY_URL
    )
    USER_DIRECTIVE="${NGINX_USER_DIRECTIVE:-}"
    HTTPS_LISTEN_SUFFIX="$http2_suffix"
    HTTPS2_LISTEN_SUFFIX="$http2_suffix"
    HTTP2_LISTEN_SUFFIX="$http2_suffix"
    HTTP2_DIRECTIVE="$http2_directive"
    HTTP_SERVER_NAMES="$http_server_names"
    HTTPS_REDIRECT_AUTHORITY="$redirect_authority"
    SINGLE_HOST="$single_host"
    SINGLE_CERT_DIR="${PORTAL_CERT_DIR:-$SSL_DIR}"
    GAME_BASE_PATH="$base"
    GAME_BASE_NO_SLASH="$base_no_slash"
    GAME_PREFIX_RE="$base_re"
    GAME_ENTRY_URL="$game_entry_url"
    : "${ACME_ROOT:?缺少 ACME_ROOT}"
    : "${ERROR_LOG:?缺少 ERROR_LOG}"
    : "${ACCESS_LOG:?缺少 ACCESS_LOG}"
    : "${PID_FILE:?缺少 PID_FILE}"
    : "${MIME_TYPES:?缺少 MIME_TYPES}"
    : "${TMP_DIR:?缺少 TMP_DIR}"
    : "${PORTAL_CERT_DIR:?缺少 PORTAL_CERT_DIR}"
    : "${GAME_CERT_DIR:?缺少 GAME_CERT_DIR}"

    for key in "${keys[@]}"; do
        val="${!key-}"
        content="${content//@@${key}@@/$val}"
    done

    if [[ "$content" =~ @@[A-Z0-9_]+@@ ]]; then
        die "Nginx 模板仍有未替换占位符：${BASH_REMATCH[0]}"
    fi

    local out_tmp
    out_tmp="$(mktemp "${TMPDIR:-/tmp}/tractor-nginx.XXXXXX")"
    printf '%s\n' "$content" > "$out_tmp"
    if [ "$(id -u)" -eq 0 ]; then
        install -m 0644 -o root -g root "$out_tmp" "$out"
    else
        install -m 0600 "$out_tmp" "$out"
    fi
    rm -f "$out_tmp"
}
