#!/usr/bin/env bash
# ============================================================
# 站点验收公共库：按当前 deploy.conf 字段校验 HTTP/HTTPS/路由/敏感路径
# 同时适用于 system/user、single/split 与高端口拓扑。
# 用法：tp_verify_site <连接目标主机|空> <tls_verify:0|1>
#   - 操作机：传入 SSH 目标机 --host（域名通过 --resolve、IP 通过 --connect-to）
#   - 目标机本机：传入 127.0.0.1
# ============================================================
if [ -n "${TP_VERIFY_SH_LOADED:-}" ]; then
    return 0
fi
TP_VERIFY_SH_LOADED=1

TPV_BODY_FILE=""
TPV_HDR_FILE=""
TPV_ERR_FILE=""
TPV_DIR=""
TPV_OPTS=()
TPV_MAP=()
TPV_STATUS=""
TPV_LOCATION=""

tp_verify_map_opts() {
    local host="$1" port="$2" target="$TP_VERIFY_RESOLVE_HOST"
    TPV_MAP=()
    [ -n "$target" ] || return 0
    [ "$host" = "$target" ] && return 0
    if tp_is_ipv4 "$host"; then
        TPV_MAP+=(--connect-to "${host}:${port}:${target}:${port}")
    elif tp_is_ipv4 "$target"; then
        TPV_MAP+=(--resolve "${host}:${port}:${target}")
    else
        TPV_MAP+=(--connect-to "${host}:${port}:${target}:${port}")
    fi
}

tp_verify_fetch() {
    local host="$1" scheme="$2" path="$3"
    local port suffix url
    if [ "$scheme" = "http" ]; then
        port="$HTTP_PORT"
        suffix="$(tp_http_port_suffix "$port")"
    else
        port="$HTTPS_PORT"
        suffix="$(tp_https_port_suffix "$port")"
    fi
    url="${scheme}://${host}${suffix}${path}"
    tp_verify_map_opts "$host" "$port"
    : > "$TPV_BODY_FILE"
    : > "$TPV_HDR_FILE"
    : > "$TPV_ERR_FILE"
    if ! TPV_STATUS="$(curl "${TPV_OPTS[@]}" "${TPV_MAP[@]}" \
        -D "$TPV_HDR_FILE" -o "$TPV_BODY_FILE" -w '%{http_code}' \
        "$url" 2>"$TPV_ERR_FILE")"; then
        die "访问失败：${url}（$(tr '\n' ' ' < "$TPV_ERR_FILE")）"
    fi
    TPV_LOCATION="$(awk 'tolower($0) ~ /^location:/ {sub(/\r$/,""); sub(/^[^:]*:[[:space:]]*/,""); print; exit}' "$TPV_HDR_FILE")"
}

tp_verify_expect_status() {
    local host="$1" scheme="$2" path="$3" expected="$4" desc="$5"
    tp_verify_fetch "$host" "$scheme" "$path"
    [ "$TPV_STATUS" = "$expected" ] || die "${desc}：${scheme}://${host}${path} 期望 ${expected}，实际 ${TPV_STATUS}"
}

tp_verify_expect_text() {
    local host="$1" scheme="$2" path="$3" marker="$4" desc="$5"
    tp_verify_fetch "$host" "$scheme" "$path"
    [ "$TPV_STATUS" = "200" ] || die "${desc}：${scheme}://${host}${path} 期望 200，实际 ${TPV_STATUS}"
    grep -Fq -- "$marker" "$TPV_BODY_FILE" || die "${desc}：${scheme}://${host}${path} 内容缺少标记：${marker}"
}

tp_verify_expect_not_text() {
    local host="$1" scheme="$2" path="$3" marker="$4" desc="$5"
    tp_verify_fetch "$host" "$scheme" "$path"
    [ "$TPV_STATUS" = "200" ] || die "${desc}：${scheme}://${host}${path} 期望 200，实际 ${TPV_STATUS}"
    if grep -Fq -- "$marker" "$TPV_BODY_FILE"; then
        die "${desc}：${scheme}://${host}${path} 不应包含标记：${marker}"
    fi
}

tp_verify_expect_redirect() {
    local host="$1" scheme="$2" path="$3" expected_location="$4" desc="$5"
    local actual_path expected_path
    tp_verify_fetch "$host" "$scheme" "$path"
    [ "$TPV_STATUS" = "302" ] || die "${desc}：${scheme}://${host}${path} 期望 302，实际 ${TPV_STATUS}"
    [ -n "$TPV_LOCATION" ] || die "${desc}：${scheme}://${host}${path} 缺少 Location"
    case "$expected_location" in
        /*)
            actual_path="$TPV_LOCATION"
            case "$actual_path" in
                http://*|https://*)
                    actual_path="$(printf '%s' "$actual_path" | sed -E 's#^[a-zA-Z][a-zA-Z0-9+.-]*://[^/]+##')"
                    [ -n "$actual_path" ] || actual_path="/"
                    ;;
            esac
            [ "$actual_path" = "$expected_location" ] \
                || die "${desc}：${scheme}://${host}${path} 期望 302 到 ${expected_location}，实际 Location=${TPV_LOCATION}"
            ;;
        *)
            [ "$TPV_LOCATION" = "$expected_location" ] \
                || die "${desc}：${scheme}://${host}${path} 期望 302 到 ${expected_location}，实际 Location=${TPV_LOCATION}"
            ;;
    esac
}

tp_verify_sensitive_list() {
    local host="$1" scheme="$2" desc="$3"
    shift 3
    local p
    for p in "$@"; do
        tp_verify_expect_status "$host" "$scheme" "$p" 404 "${desc}敏感路径"
        echo "  ${desc} ${p} -> 404"
    done
}

tp_verify_http2() {
    local host="$1" scheme="$2"
    local port suffix url version
    local curl_v
    curl_v="$(curl -V 2>/dev/null || true)"
    [[ "$curl_v" == *HTTP2* ]] || return 0
    if [ "$scheme" = "http" ]; then
        port="$HTTP_PORT"
        suffix="$(tp_http_port_suffix "$port")"
    else
        port="$HTTPS_PORT"
        suffix="$(tp_https_port_suffix "$port")"
    fi
    url="${scheme}://${host}${suffix}/"
    tp_verify_map_opts "$host" "$port"
    version="$(curl "${TPV_OPTS[@]}" "${TPV_MAP[@]}" --http2 -o /dev/null -w '%{http_version}' "$url" 2>/dev/null || true)"
    [ "$version" = "2" ] || die "HTTP/2 验收失败：${url} 期望 2，实际 HTTP/${version}"
}

# tp_verify_site <resolve_host|空> <tls_verify:0|1>
tp_verify_site() {
    TP_VERIFY_RESOLVE_HOST="${1:-}"
    local tls_verify="${2:-1}"
    local scheme_https_suffix game_suffix base
    base="${GAME_BASE_PATH:-/poker/}"
    scheme_https_suffix="$(tp_https_port_suffix "$HTTPS_PORT")"
    game_suffix="$(tp_https_port_suffix "$HTTPS_PORT")"

    TPV_DIR="$(mktemp -d "${TMPDIR:-/tmp}/tractor-verify.XXXXXX")"
    TPV_BODY_FILE="${TPV_DIR}/body"
    TPV_HDR_FILE="${TPV_DIR}/headers"
    TPV_ERR_FILE="${TPV_DIR}/error"
    TPV_OPTS=(-sS --max-time 20)
    if [ "$tls_verify" = "0" ]; then
        TPV_OPTS+=(-k)
        warn "当前跳过 TLS 证书校验（curl -k）；正式上线/生产验收请使用严格校验"
    fi

    log "HTTP 跳转与 HTTPS 路由验收：env=${DEPLOY_ENV} runtime=${RUNTIME_MODE} site=${SITE_MODE} tls=${TLS_MODE} port=${HTTP_PORT}/${HTTPS_PORT}"

    local -a http_hosts=()
    local h p
    if [ "$SITE_MODE" = "split" ]; then
        for h in $PORTAL_HOSTS; do http_hosts+=("$h"); done
        http_hosts+=("${GAME_DOMAIN}")
    else
        http_hosts+=("${PUBLIC_HOST}")
    fi

    for h in "${http_hosts[@]}"; do
        local expected_https_url
        expected_https_url="https://${h}${scheme_https_suffix}/"
        tp_verify_fetch "$h" http "/"
        case "$TPV_STATUS" in
            301|302|307|308) ;;
            *) die "HTTP→HTTPS 跳转失败：http://${h}/ 期望 301/302/307/308，实际 ${TPV_STATUS}" ;;
        esac
        [ "$TPV_LOCATION" = "$expected_https_url" ] \
            || die "HTTP→HTTPS 跳转目标不符：http://${h}/ 期望 Location=${expected_https_url}，实际 ${TPV_LOCATION:-<空>}"
    done
    log "HTTP→HTTPS 跳转正常（${#http_hosts[@]} 个主机）"

    if [ "$SITE_MODE" = "split" ]; then
        local portal_host play_target
        play_target="https://${GAME_DOMAIN}${game_suffix}/"
        for portal_host in $PORTAL_HOSTS; do
            tp_verify_expect_text "$portal_host" https "/" "主题 · topic" "门户欢迎页"
            tp_verify_expect_not_text "$portal_host" https "/" 'id="healthGameNotice"' "门户根路径不应是游戏页"
            tp_verify_expect_text "$portal_host" https "/welcome.html" "/play/poker" "门户欢迎页文件"
            tp_verify_expect_redirect "$portal_host" https "/welcome" "/welcome.html" "门户 /welcome"
            tp_verify_expect_redirect "$portal_host" https "/play/poker" "$play_target" "门户游戏入口"
            tp_verify_expect_status "$portal_host" https "/img/favicon.png" 200 "门户图标"
            tp_verify_sensitive_list "$portal_host" https "门户" \
                /server.js /dep/welcome.html /README.md /test/server.js /.git/config /data/ /api/rooms /doc/OPERATIONS.md
        done
        log "门户欢迎页正常：${PORTAL_HOSTS} 根路径 200，/play/poker -> ${play_target}，敏感路径 404"

        tp_verify_expect_text "$GAME_DOMAIN" https "/" 'id="healthGameNotice"' "游戏首页健康忠告遮罩"
        tp_verify_expect_text "$GAME_DOMAIN" https "/" "健康游戏忠告" "游戏首页健康忠告文案"
        tp_verify_expect_text "$GAME_DOMAIN" https "/api/rooms" '"rooms"' "游戏 API"
        tp_verify_expect_status "$GAME_DOMAIN" https "/css/style.css" 200 "游戏样式"
        tp_verify_expect_status "$GAME_DOMAIN" https "/css/health-notice.css" 200 "健康忠告样式"
        tp_verify_expect_status "$GAME_DOMAIN" https "/js/health-notice.js" 200 "健康忠告脚本"
        tp_verify_sensitive_list "$GAME_DOMAIN" https "游戏" \
            /server.js /welcome.html /welcome /dep/welcome.html /README.md /test/server.js /.git/config /data/ /doc/OPERATIONS.md
        log "游戏子域名正常：/ 与 /api/rooms、健康忠告资源可用，敏感路径 404"
    else
        local host="$PUBLIC_HOST"
        local play_path="$base"
        tp_verify_expect_text "$host" https "/" "主题 · topic" "单域名主路径欢迎页"
        tp_verify_expect_not_text "$host" https "/" 'id="healthGameNotice"' "单域名 / 不应是游戏页"
        tp_verify_expect_text "$host" https "/welcome.html" "/play/poker" "单域名欢迎页文件"
        tp_verify_expect_redirect "$host" https "/welcome" "/welcome.html" "单域名 /welcome"
        tp_verify_expect_redirect "$host" https "/play/poker" "$play_path" "单域名游戏入口"
        tp_verify_expect_redirect "$host" https "${base%/}" "$play_path" "单域名游戏挂载无尾斜杠"
        tp_verify_expect_status "$host" https "/img/favicon.png" 200 "单域名门户图标"
        tp_verify_expect_text "$host" https "$base" 'id="healthGameNotice"' "单域名游戏首页健康忠告遮罩"
        tp_verify_expect_text "$host" https "$base" "健康游戏忠告" "单域名游戏首页健康忠告文案"
        tp_verify_expect_text "$host" https "/api/rooms" '"rooms"' "单域名根 API"
        tp_verify_expect_status "$host" https "${base}css/style.css" 200 "单域名游戏样式"
        tp_verify_expect_status "$host" https "${base}css/health-notice.css" 200 "单域名健康忠告样式"
        tp_verify_expect_status "$host" https "${base}js/health-notice.js" 200 "单域名健康忠告脚本"
        tp_verify_sensitive_list "$host" https "单域名根" \
            /server.js /dep/welcome.html /README.md /test/server.js /.git/config /data/ /doc/OPERATIONS.md
        tp_verify_sensitive_list "$host" https "单域名游戏" \
            "${base}server.js" "${base}dep/welcome.html" "${base}data/" "${base}test/server.js" \
            "${base}.git/config" "${base}README.md" "${base}welcome.html"
        log "单域名正常：/ 永远欢迎页，/play/poker -> ${play_path}，游戏与根 /api、敏感路径 404"
    fi

    for h in "${http_hosts[@]}"; do
        tp_verify_http2 "$h" https
    done
    log "HTTPS 验收通过（${SITE_MODE}，${http_hosts[*]}）"

    rm -rf "$TPV_DIR"
    TPV_DIR=""
    return 0
}
