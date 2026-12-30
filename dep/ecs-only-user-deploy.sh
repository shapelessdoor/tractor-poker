#!/usr/bin/env bash
# ============================================================
# tractor-poker 纯用户态脚本（全程普通用户；首次初始化 + 后续部署）
# 固定运行目录：$HOME/tractor-poker-runtime
# 负责：用户态 Node（本地 tar）、用户态 Nginx（源码编译，高端口）、
#       运行目录/日志/PID/启停脚本、自签/manual 证书、统一模板渲染、
#       备份/同步/语法检查/重启/回滚/探活。
# 不调用任何系统提权、包管理或系统服务管理命令。
# 禁止 root 执行；默认端口 HTTP 8080 / HTTPS 8443 / Node 18080。
# ============================================================
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TP_LOG_NAME="ecs-only-user-deploy"
# shellcheck source=lib/common.sh
. "$SCRIPT_DIR/lib/common.sh"
# shellcheck source=lib/source.sh
. "$SCRIPT_DIR/lib/source.sh"
# shellcheck source=lib/nginx-render.sh
. "$SCRIPT_DIR/lib/nginx-render.sh"
# shellcheck source=lib/verify.sh
. "$SCRIPT_DIR/lib/verify.sh"
TP_NGINX_TEMPLATE="$SCRIPT_DIR/nginx.conf.tmpl"

NGINX_VERSION="${NGINX_VERSION:-$TP_SOURCE_DEFAULT_NGINX_VERSION}"
OPENSSL_VERSION="${OPENSSL_VERSION:-$TP_SOURCE_DEFAULT_OPENSSL_VERSION}"
PCRE2_VERSION="${PCRE2_VERSION:-$TP_SOURCE_DEFAULT_PCRE2_VERSION}"
ZLIB_VERSION="${ZLIB_VERSION:-$TP_SOURCE_DEFAULT_ZLIB_VERSION}"
NODE_VERSION="${NODE_VERSION:-$TP_SOURCE_DEFAULT_NODE_VERSION}"

# CLI raw values
ENV_ARG=""
SITE_MODE_ARG=""
TLS_MODE_ARG=""
PUBLIC_HOST_ARG=""
PORTAL_DOMAIN_ARG=""
GAME_DOMAIN_ARG=""
GAME_BASE_PATH_ARG=""
HTTP_PORT_ARG=""
HTTPS_PORT_ARG=""
NODE_HOST_ARG=""
NODE_PORT_ARG=""
EMAIL_ARG=""
SOURCE_PKG_DIR="${SOURCE_PKG_DIR:-}"
NODE_TARBALL="${NODE_TARBALL:-}"
SRC_DIR=""
SOURCE_EXPLICIT=0
PROFILE_ARGS=0
FORCE_NGINX_BUILD=0
ALLOW_SELFSIGNED=0
SKIP_RESTART=0
NO_BACKUP=0
CHECK_PUBLIC=0
CHECK_ONLY=0
ROLLBACK_ARCHIVE=""
TLS_VERIFY="${TLS_VERIFY:-}"
LAST_BACKUP=""
TMP_DIRS=()
CONFIG_LOADED=0
CERT_CHANGED=0
CONFIG_CHANGED=0

cleanup() {
    local d
    for d in "${TMP_DIRS[@]:-}"; do
        [ -n "$d" ] && rm -rf "$d" 2>/dev/null || true
    done
}
trap cleanup EXIT

usage() {
    cat <<'EOF'
用法（普通用户执行，禁止 root；首次初始化与后续部署共用本脚本）：
  bash dep/ecs-only-user-deploy.sh --site-mode single --public-host <主机或测试IP> ... [选项]
  bash dep/ecs-only-user-deploy.sh --source <代码目录> ...        # 已有配置时直接发布
  bash dep/ecs-only-user-deploy.sh --check-public                 # 仅按现有配置验收

正交配置：
  --env <production|test>          默认 production（已有配置时从 deploy.conf 读取）
  --site-mode <single|split>       首次初始化必须显式指定
  --public-host <主机>             single 模式唯一公开主机（production 必须域名，test 可用 IP）
  --portal-domain <域名>           split 门户 apex（自动包含 apex 与 www.apex）
  --game-domain <域名>             split 游戏子域名
  --tls-mode <selfsigned|manual>   默认 test=selfsigned，production=manual；禁止 letsencrypt
  --allow-selfsigned               production 调试时显式允许 selfsigned（正式验收禁止）
  --email <邮箱>                   记录到 deploy.conf 供参考
  --game-base-path <路径>          single 游戏挂载路径，默认 /poker/

端口/路径/运维选项：
  --http-port <端口>               默认 8080（非特权端口，必须 >=1024）
  --https-port <端口>              默认 8443（非特权端口，必须 >=1024）
  --node-host <主机>               Node 监听地址，默认 127.0.0.1
  --node-port <端口>               默认 18080（非特权端口，必须 >=1024）
  --source <目录>                  业务代码源目录（默认本脚本上一级仓库）
  --source-dir <目录>              源码包目录（首次/重编译 Nginx 需要 4 个源码包与 Node tar）
  --node-tarball <文件>            node-v<version>-linux-x64.tar.xz 路径（默认按源码清单/基线版本在源码包目录寻找）
  --force-nginx-build              强制重新源码编译用户态 Nginx
  --skip-restart                   仅同步并语法检查，不启停或重载进程、不探活
  --no-backup                      跳过部署前备份
  --rollback <备份包>              从运行时 backups/code-*.tar.gz 回滚代码
  --check-public                   部署后按 deploy.conf 验收 HTTP/HTTPS/路由/敏感路径
  --verify-tls                     验收时严格校验证书（production 默认）
  --insecure                       验收时允许自签/不校验证书（test 默认）
  --check-only                     仅验收，不初始化/不发布
  --help, -h                       显示帮助

运行时布局：$HOME/tractor-poker-runtime/{app,data,backups,ssl,nginx,node,conf,bin,logs,run,tmp,acme}
启动回退：优先使用运行时 bin/start-all.sh；若系统有 crontab，会幂等写入 @reboot 启动项。
无 root 权限时无法安装系统级自启动，请保持登录会话/通过平台支持的用户级启动方式拉起。
EOF
}

while [ $# -gt 0 ]; do
    case "$1" in
        --env|--deploy-env) [ $# -ge 2 ] || die "$1 缺少参数"; ENV_ARG="$2"; PROFILE_ARGS=1; shift 2 ;;
        --env=*|--deploy-env=*) ENV_ARG="${1#*=}"; PROFILE_ARGS=1; shift ;;
        --site-mode) [ $# -ge 2 ] || die "--site-mode 缺少参数"; SITE_MODE_ARG="$2"; PROFILE_ARGS=1; shift 2 ;;
        --site-mode=*) SITE_MODE_ARG="${1#*=}"; PROFILE_ARGS=1; shift ;;
        --public-host) [ $# -ge 2 ] || die "--public-host 缺少参数"; PUBLIC_HOST_ARG="$2"; PROFILE_ARGS=1; shift 2 ;;
        --public-host=*) PUBLIC_HOST_ARG="${1#*=}"; PROFILE_ARGS=1; shift ;;
        --portal-domain) [ $# -ge 2 ] || die "--portal-domain 缺少参数"; PORTAL_DOMAIN_ARG="$2"; PROFILE_ARGS=1; shift 2 ;;
        --portal-domain=*) PORTAL_DOMAIN_ARG="${1#*=}"; PROFILE_ARGS=1; shift ;;
        --game-domain) [ $# -ge 2 ] || die "--game-domain 缺少参数"; GAME_DOMAIN_ARG="$2"; PROFILE_ARGS=1; shift 2 ;;
        --game-domain=*) GAME_DOMAIN_ARG="${1#*=}"; PROFILE_ARGS=1; shift ;;
        --game-base-path) [ $# -ge 2 ] || die "--game-base-path 缺少参数"; GAME_BASE_PATH_ARG="$2"; PROFILE_ARGS=1; shift 2 ;;
        --game-base-path=*) GAME_BASE_PATH_ARG="${1#*=}"; PROFILE_ARGS=1; shift ;;
        --tls-mode) [ $# -ge 2 ] || die "--tls-mode 缺少参数"; TLS_MODE_ARG="$2"; PROFILE_ARGS=1; shift 2 ;;
        --tls-mode=*) TLS_MODE_ARG="${1#*=}"; PROFILE_ARGS=1; shift ;;
        --allow-selfsigned) ALLOW_SELFSIGNED=1; shift ;;
        --email) [ $# -ge 2 ] || die "--email 缺少参数"; EMAIL_ARG="$2"; PROFILE_ARGS=1; shift 2 ;;
        --email=*) EMAIL_ARG="${1#*=}"; PROFILE_ARGS=1; shift ;;
        --http-port) [ $# -ge 2 ] || die "--http-port 缺少参数"; HTTP_PORT_ARG="$2"; PROFILE_ARGS=1; shift 2 ;;
        --http-port=*) HTTP_PORT_ARG="${1#*=}"; PROFILE_ARGS=1; shift ;;
        --https-port) [ $# -ge 2 ] || die "--https-port 缺少参数"; HTTPS_PORT_ARG="$2"; PROFILE_ARGS=1; shift 2 ;;
        --https-port=*) HTTPS_PORT_ARG="${1#*=}"; PROFILE_ARGS=1; shift ;;
        --node-host) [ $# -ge 2 ] || die "--node-host 缺少参数"; NODE_HOST_ARG="$2"; PROFILE_ARGS=1; shift 2 ;;
        --node-host=*) NODE_HOST_ARG="${1#*=}"; PROFILE_ARGS=1; shift ;;
        --node-port) [ $# -ge 2 ] || die "--node-port 缺少参数"; NODE_PORT_ARG="$2"; PROFILE_ARGS=1; shift 2 ;;
        --node-port=*) NODE_PORT_ARG="${1#*=}"; PROFILE_ARGS=1; shift ;;
        --source) [ $# -ge 2 ] || die "--source 缺少参数"; SRC_DIR="$2"; SOURCE_EXPLICIT=1; shift 2 ;;
        --source=*) SRC_DIR="${1#*=}"; SOURCE_EXPLICIT=1; shift ;;
        --source-dir) [ $# -ge 2 ] || die "--source-dir 缺少参数"; SOURCE_PKG_DIR="$2"; shift 2 ;;
        --source-dir=*) SOURCE_PKG_DIR="${1#*=}"; shift ;;
        --node-tarball) [ $# -ge 2 ] || die "--node-tarball 缺少参数"; NODE_TARBALL="$2"; shift 2 ;;
        --node-tarball=*) NODE_TARBALL="${1#*=}"; shift ;;
        --force-nginx-build) FORCE_NGINX_BUILD=1; shift ;;
        --skip-restart) SKIP_RESTART=1; shift ;;
        --no-backup) NO_BACKUP=1; shift ;;
        --check-public) CHECK_PUBLIC=1; shift ;;
        --check-only) CHECK_ONLY=1; CHECK_PUBLIC=1; shift ;;
        --verify-tls) TLS_VERIFY=1; shift ;;
        --insecure|--no-verify-tls) TLS_VERIFY=0; shift ;;
        --rollback) [ $# -ge 2 ] || die "--rollback 缺少备份包路径"; ROLLBACK_ARCHIVE="$2"; shift 2 ;;
        --rollback=*) ROLLBACK_ARCHIVE="${1#*=}"; shift ;;
        --help|-h) usage; exit 0 ;;
        --domain|--domain=*) die "旧 --domain 兼容参数已移除；请使用 --site-mode 与 --public-host/--portal-domain/--game-domain" ;;
        *) die "未知参数：$1（--help 查看用法）" ;;
    esac
done

tp_require_not_root
[ -n "${HOME:-}" ] || die "HOME 未设置，无法确定用户态运行目录"
[[ "$HOME" =~ ^/[A-Za-z0-9._/-]+$ ]] || die "HOME 路径含不支持的字符：$HOME"
RUNTIME_ROOT="${HOME}/tractor-poker-runtime"
RUNTIME_ROOT="${RUNTIME_ROOT%/}"
CONF_FILE="${RUNTIME_ROOT}/conf/deploy.conf"

TP_ALLOW_SELFSIGNED="$ALLOW_SELFSIGNED"
if [ -r "$CONF_FILE" ] && [ "$PROFILE_ARGS" -eq 0 ]; then
    log "读取已有用户态配置：$CONF_FILE"
    tp_load_deploy_conf "$CONF_FILE"
    CONFIG_LOADED=1
    # deploy.conf 是初始化时校验过的唯一来源；production 调试自签不因后续发布再次阻断
    TP_ALLOW_SELFSIGNED=1
    [ "$RUNTIME_MODE" = "user" ] || die "现有配置 RUNTIME_MODE=${RUNTIME_MODE}，本脚本只处理 user 模式"
    tp_validate_profile
else
    [ -n "$SITE_MODE_ARG" ] || die "首次初始化或修改配置时必须显式指定 --site-mode single|split（已有配置直接发布无需传拓扑参数）"
    DEPLOY_ENV="$(printf '%s' "${ENV_ARG:-production}" | tr '[:upper:]' '[:lower:]')"
    RUNTIME_MODE="user"
    SITE_MODE="$(printf '%s' "$SITE_MODE_ARG" | tr '[:upper:]' '[:lower:]')"
    TLS_MODE="$(printf '%s' "${TLS_MODE_ARG:-$( [ "$DEPLOY_ENV" = "test" ] && echo selfsigned || echo manual )}" | tr '[:upper:]' '[:lower:]')"
    HTTP_PORT="${HTTP_PORT_ARG:-8080}"
    HTTPS_PORT="${HTTPS_PORT_ARG:-8443}"
    NODE_HOST="${NODE_HOST_ARG:-127.0.0.1}"
    NODE_PORT="${NODE_PORT_ARG:-18080}"
    GAME_BASE_PATH="${GAME_BASE_PATH_ARG:-/poker/}"
    EMAIL="$EMAIL_ARG"
    if [ "$SITE_MODE" = "single" ]; then
        [ -n "$PUBLIC_HOST_ARG" ] || die "single 模式必须指定 --public-host"
        [ -z "$PORTAL_DOMAIN_ARG" ] || die "single 模式不要指定 --portal-domain"
        [ -z "$GAME_DOMAIN_ARG" ] || die "single 模式不要指定 --game-domain"
        tp_validate_public_host "$PUBLIC_HOST_ARG" "--public-host"
        PUBLIC_HOST="$TP_VALIDATED_HOST"
        PORTAL_DOMAIN="$PUBLIC_HOST"
        PORTAL_HOSTS="$PUBLIC_HOST"
        PUBLIC_HOSTS="$PUBLIC_HOST"
        GAME_DOMAIN=""
    elif [ "$SITE_MODE" = "split" ]; then
        [ -n "$PORTAL_DOMAIN_ARG" ] || die "split 模式必须指定 --portal-domain"
        [ -n "$GAME_DOMAIN_ARG" ] || die "split 模式必须指定 --game-domain"
        [ -z "$PUBLIC_HOST_ARG" ] || die "split 模式不要指定 --public-host"
        PORTAL_DOMAIN="$(printf '%s' "$PORTAL_DOMAIN_ARG" | tr '[:upper:]' '[:lower:]')"
        GAME_DOMAIN="$(printf '%s' "$GAME_DOMAIN_ARG" | tr '[:upper:]' '[:lower:]')"
        case "$PORTAL_DOMAIN" in www.*) PORTAL_DOMAIN="${PORTAL_DOMAIN#www.}" ;; esac
        tp_is_hostname "$PORTAL_DOMAIN" || die "--portal-domain 格式非法"
        tp_is_ipv4 "$PORTAL_DOMAIN" && die "--portal-domain 不能是 IP"
        tp_is_hostname "$GAME_DOMAIN" || die "--game-domain 格式非法"
        tp_is_ipv4 "$GAME_DOMAIN" && die "--game-domain 不能是 IP"
        PORTAL_HOSTS="${PORTAL_DOMAIN} www.${PORTAL_DOMAIN}"
        PUBLIC_HOSTS="${PORTAL_HOSTS} ${GAME_DOMAIN}"
        PUBLIC_HOST=""
    else
        die "--site-mode 仅支持 single 或 split：$SITE_MODE"
    fi
    tp_normalize_game_base_path "$GAME_BASE_PATH"
    GAME_BASE_PATH="$TP_NORMALIZED_BASE_PATH"
    APP_DIR="${RUNTIME_ROOT}/app"
    DATA_DIR="${RUNTIME_ROOT}/data"
    BACKUP_DIR="${RUNTIME_ROOT}/backups"
    SERVICE_NAME="tractor-poker"
    TARGET_HOST="${PUBLIC_HOST:-$PORTAL_DOMAIN}"
    SSL_DIR="${RUNTIME_ROOT}/ssl/${TARGET_HOST}"
    PORTAL_CERT_DIR="$SSL_DIR"
    GAME_CERT_DIR="$SSL_DIR"
    tp_validate_profile
fi

[ "$RUNTIME_MODE" = "user" ] || die "本脚本仅用于 RUNTIME_MODE=user"
for p in "$HTTP_PORT" "$HTTPS_PORT" "$NODE_PORT"; do
    [ "$p" -ge 1024 ] || die "user 模式必须使用非特权高端口（>=1024），当前：${HTTP_PORT}/${HTTPS_PORT}/${NODE_PORT}"
done
[ -n "${TLS_VERIFY:-}" ] || { if [ "$DEPLOY_ENV" = "production" ]; then TLS_VERIFY=1; else TLS_VERIFY=0; fi; }
[ "$TLS_VERIFY" = "0" ] || [ "$TLS_VERIFY" = "1" ] || die "TLS_VERIFY 仅支持 0 或 1"

# 路径安全校验
for p in "$RUNTIME_ROOT" "$APP_DIR" "$DATA_DIR" "$BACKUP_DIR" "$SSL_DIR" "$PORTAL_CERT_DIR" "$GAME_CERT_DIR"; do
    [[ "$p" == /* ]] || die "运行时路径必须是绝对路径：$p"
    [[ "$p" =~ ^/[A-Za-z0-9._/-]+$ ]] || die "运行时路径包含不支持的字符：$p"
    case "$p" in
        *"/../"*|*"/.."|*"/./"*|*"/."|*"//"*) die "运行时路径不能包含 ..、. 或重复斜杠：$p" ;;
    esac
done
[ -s "$TP_NGINX_TEMPLATE" ] || die "找不到统一 Nginx 模板：$TP_NGINX_TEMPLATE"

if [ "$CHECK_ONLY" -eq 0 ] && [ "$CHECK_PUBLIC" -eq 1 ] && [ "$SOURCE_EXPLICIT" -eq 0 ] && [ -z "$ROLLBACK_ARCHIVE" ] && [ "$PROFILE_ARGS" -eq 0 ]; then
    CHECK_ONLY=1
fi
if [ "$CHECK_ONLY" -eq 1 ]; then
    [ "$CONFIG_LOADED" -eq 1 ] || die "仅验收模式需要已有运行时配置：$CONF_FILE"
    [ -s "$CONF_FILE" ] || die "缺少运行时配置：$CONF_FILE"
    log "仅执行用户态站点验收（不初始化、不发布、不重启）"
    tp_verify_site "127.0.0.1" "$TLS_VERIFY"
    log "用户态站点验收通过"
    exit 0
fi

if [ -n "$SOURCE_PKG_DIR" ]; then
    [[ "$SOURCE_PKG_DIR" =~ ^/[A-Za-z0-9._/-]+$ ]] || die "--source-dir 必须是绝对路径且只含字母数字与 _./-：$SOURCE_PKG_DIR"
    [ -d "$SOURCE_PKG_DIR" ] || die "源码包目录不存在：$SOURCE_PKG_DIR"
    if [ -s "${SOURCE_PKG_DIR}/${TP_SOURCE_MANIFEST_NAME}" ]; then
        tp_source_manifest_load "${SOURCE_PKG_DIR}/${TP_SOURCE_MANIFEST_NAME}"
    fi
fi
if [ -n "$NODE_TARBALL" ]; then
    [[ "$NODE_TARBALL" =~ ^/[A-Za-z0-9._/-]+$ ]] || die "--node-tarball 必须是绝对路径且只含字母数字与 _./-：$NODE_TARBALL"
    [ -s "$NODE_TARBALL" ] || die "找不到 Node 安装包：$NODE_TARBALL"
fi
if [ -z "$SRC_DIR" ]; then SRC_DIR="$(cd "$SCRIPT_DIR/.." && pwd -P)"; fi
if [ -n "$ROLLBACK_ARCHIVE" ]; then
    [ -f "$ROLLBACK_ARCHIVE" ] || die "备份包不存在：$ROLLBACK_ARCHIVE"
else
    [ -d "$SRC_DIR" ] || die "源目录不存在：$SRC_DIR"
    SRC_DIR="$(cd "$SRC_DIR" && pwd -P)"
    for f in server.js index.html js/app.js js/health-notice.js css/style.css css/health-notice.css dep/welcome.html; do
        [ -s "$SRC_DIR/$f" ] || die "源目录缺少关键文件：$SRC_DIR/$f"
    done
fi

log "用户态运行：user=$(id -un) runtime=${RUNTIME_ROOT} env=${DEPLOY_ENV} site=${SITE_MODE} tls=${TLS_MODE} http/https=${HTTP_PORT}/${HTTPS_PORT} node=${NODE_HOST}:${NODE_PORT}"

# ---------- 运行时目录 ----------
APP_DIR="${RUNTIME_ROOT}/app"
: "$APP_DIR"
NODE_PREFIX="${RUNTIME_ROOT}/node"
NODE_BIN="${NODE_PREFIX}/bin/node"
NGINX_PREFIX="${RUNTIME_ROOT}/nginx"
NGINX_BIN="${NGINX_PREFIX}/sbin/nginx"
NGINX_CONF="${NGINX_PREFIX}/nginx.conf"
NGINX_MIME="${NGINX_PREFIX}/mime.types"
RUNTIME_BIN="${RUNTIME_ROOT}/bin"
RUNTIME_LOGS="${RUNTIME_ROOT}/logs"
RUNTIME_RUN="${RUNTIME_ROOT}/run"
RUNTIME_TMP="${RUNTIME_ROOT}/tmp"
RUNTIME_ACME="${RUNTIME_ROOT}/acme"
RUNTIME_CONF_DIR="${RUNTIME_ROOT}/conf"

install -d -m 0750 "$RUNTIME_ROOT" "$BACKUP_DIR"
install -d -m 0700 "$DATA_DIR" "$RUNTIME_CONF_DIR" "$RUNTIME_LOGS" "$RUNTIME_RUN" "$RUNTIME_ACME" "$RUNTIME_BIN"
install -d -m 0700 "$RUNTIME_TMP"
for d in client_body proxy fastcgi uwsgi scgi; do install -d -m 0700 "${RUNTIME_TMP}/${d}"; done
install -d -m 0700 "$(dirname "$SSL_DIR")"
install -d -m 0700 "$NGINX_PREFIX" "${NGINX_PREFIX}/sbin"

# ---------- 工具检查 ----------
for c in tar rsync curl openssl; do
    command -v "$c" >/dev/null 2>&1 || die "缺少命令：$c（user 模式需由系统预先提供基础工具）"
done

# ---------- 用户态 Node ----------
resolve_node_tarball() {
    if [ -n "$NODE_TARBALL" ]; then return 0; fi
    if [ -n "$SOURCE_PKG_DIR" ] && [ -s "${SOURCE_PKG_DIR}/node-v${NODE_VERSION}-linux-x64.tar.xz" ]; then
        NODE_TARBALL="${SOURCE_PKG_DIR}/node-v${NODE_VERSION}-linux-x64.tar.xz"
        return 0
    fi
    return 0
}

install_node_runtime() {
    resolve_node_tarball
    local expected="" top target tmpdir src_top current
    if [ -n "$NODE_TARBALL" ]; then
        top="$(basename "$NODE_TARBALL")"
        [[ "$top" =~ ^node-v[0-9]+\.[0-9]+\.[0-9]+-[A-Za-z0-9._-]+\.tar\.xz$ ]] \
            || die "Node 安装包名称不符合预期：$NODE_TARBALL"
        expected="$(printf '%s' "$top" | sed -E 's/^node-(v[0-9]+\.[0-9]+\.[0-9]+).*/\1/')"
    fi
    if [ -x "$NODE_BIN" ]; then
        current="$("$NODE_BIN" -v 2>/dev/null || true)"
        if [ -n "$expected" ] && [ "$current" = "$expected" ]; then
            log "已检测到用户态 Node ${current}（${NODE_BIN}），跳过安装"
            NODE_VER="$current"
        elif [ -z "$expected" ] && [[ "$current" =~ ^v([0-9]+)\. ]] && [ "${BASH_REMATCH[1]}" -ge 20 ]; then
            log "复用已有用户态 Node ${current}（${NODE_BIN}）"
            NODE_VER="$current"
        elif [ -n "$expected" ]; then
            rm -rf "$NODE_PREFIX"
            install -d -m 0755 "$NODE_PREFIX"
            tmpdir="$(mktemp -d "${RUNTIME_ROOT}/.node-install.XXXXXX")"
            TMP_DIRS+=("$tmpdir")
            tar -xJf "$NODE_TARBALL" -C "$tmpdir" || die "解压 Node 失败：$NODE_TARBALL"
            src_top="$(find "$tmpdir" -maxdepth 3 -type f -path '*/bin/node' -printf '%h\n' | head -n1)"
            [ -n "$src_top" ] || die "Node 安装包内缺少 bin/node：$NODE_TARBALL"
            target="${src_top%/bin}"
            mv "$target"/* "$NODE_PREFIX"/
            NODE_VER="$("$NODE_BIN" -v)"
            [ "$NODE_VER" = "$expected" ] || die "Node 安装后版本不符：期望 ${expected}，实际 ${NODE_VER}"
            log "已安装用户态 Node ${NODE_VER} -> ${NODE_PREFIX}"
        else
            die "已有 Node 版本 ${current} 不符合要求且未提供 --node-tarball"
        fi
    else
        [ -n "$NODE_TARBALL" ] || die "未找到用户态 Node，且缺少 Node 安装包（请在 --source-dir 放置 node-v${NODE_VERSION}-linux-x64.tar.xz 或传 --node-tarball）"
        [ -s "$NODE_TARBALL" ] || die "找不到 Node 安装包：$NODE_TARBALL"
        tmpdir="$(mktemp -d "${RUNTIME_ROOT}/.node-install.XXXXXX")"
        TMP_DIRS+=("$tmpdir")
        tar -xJf "$NODE_TARBALL" -C "$tmpdir" || die "解压 Node 失败：$NODE_TARBALL"
        src_top="$(find "$tmpdir" -maxdepth 3 -type f -path '*/bin/node' -printf '%h\n' | head -n1)"
        [ -n "$src_top" ] || die "Node 安装包内缺少 bin/node：$NODE_TARBALL"
        target="${src_top%/bin}"
        rm -rf "$NODE_PREFIX"
        mv "$target" "$NODE_PREFIX"
        NODE_VER="$("$NODE_BIN" -v)"
        [ "$NODE_VER" = "$expected" ] || die "Node 安装后版本不符：期望 ${expected}，实际 ${NODE_VER}"
        log "已安装用户态 Node ${NODE_VER} -> ${NODE_PREFIX}"
    fi
    NODE_MAJOR="$(printf '%s' "$NODE_VER" | sed -E 's/^v([0-9]+).*/\1/')"
    [[ "$NODE_MAJOR" =~ ^[0-9]+$ ]] && [ "$NODE_MAJOR" -ge 20 ] || die "需要 Node.js >=20，当前：${NODE_VER}"
}

write_minimal_mime_types() {
    cat > "$1" <<'EOF'
types {
    text/html                             html htm;
    text/css                              css;
    text/plain                            txt;
    text/javascript                       js mjs;
    application/javascript                js;
    application/json                      json;
    application/xml                       xml;
    image/png                             png;
    image/jpeg                            jpg jpeg;
    image/gif                             gif;
    image/svg+xml                         svg svgz;
    image/x-icon                          ico;
    font/woff                             woff;
    font/woff2                            woff2;
}
EOF
}

ensure_nginx_mime() {
    [ -s "$NGINX_MIME" ] && return 0
    if [ -r /etc/nginx/mime.types ]; then
        install -m 0644 /etc/nginx/mime.types "$NGINX_MIME" 2>/dev/null || cp /etc/nginx/mime.types "$NGINX_MIME"
        return 0
    fi
    if [ -n "$SOURCE_PKG_DIR" ] && [ -s "${SOURCE_PKG_DIR}/nginx-${NGINX_VERSION}.tar.gz" ]; then
        tar -xzOf "${SOURCE_PKG_DIR}/nginx-${NGINX_VERSION}.tar.gz" \
            "nginx-${NGINX_VERSION}/conf/mime.types" > "$NGINX_MIME" 2>/dev/null && [ -s "$NGINX_MIME" ] && return 0
    fi
    write_minimal_mime_types "$NGINX_MIME"
}

build_user_nginx() {
    local missing=() f build_dir src_root jobs cfg_log make_log
    for f in \
        "nginx-${NGINX_VERSION}.tar.gz" \
        "openssl-${OPENSSL_VERSION}.tar.gz" \
        "pcre2-${PCRE2_VERSION}.tar.gz" \
        "zlib-${ZLIB_VERSION}.tar.gz"; do
        [ -n "$SOURCE_PKG_DIR" ] && [ -s "${SOURCE_PKG_DIR}/${f}" ] || missing+=("$f")
    done
    if [ "${#missing[@]}" -gt 0 ]; then
        die "缺少 Nginx 源码包（${missing[*]}）；请在 --source-dir 提供或确保用户态 Nginx 已安装"
    fi
    for c in make gcc perl; do
        command -v "$c" >/dev/null 2>&1 || die "源码编译需要命令 ${c}，普通用户无法自动安装；请先由系统管理员提供构建工具"
    done
    log "源码编译用户态 Nginx ${NGINX_VERSION}（OpenSSL ${OPENSSL_VERSION}, PCRE2 ${PCRE2_VERSION}, zlib ${ZLIB_VERSION}）..."
    build_dir="$(mktemp -d "${RUNTIME_ROOT}/.nginx-build.XXXXXX")"
    TMP_DIRS+=("$build_dir")
    tar -xzf "${SOURCE_PKG_DIR}/nginx-${NGINX_VERSION}.tar.gz" -C "$build_dir" || die "解压 Nginx 源码失败"
    tar -xzf "${SOURCE_PKG_DIR}/openssl-${OPENSSL_VERSION}.tar.gz" -C "$build_dir" || die "解压 OpenSSL 源码失败"
    tar -xzf "${SOURCE_PKG_DIR}/pcre2-${PCRE2_VERSION}.tar.gz" -C "$build_dir" || die "解压 PCRE2 源码失败"
    tar -xzf "${SOURCE_PKG_DIR}/zlib-${ZLIB_VERSION}.tar.gz" -C "$build_dir" || die "解压 zlib 源码失败"
    src_root="${build_dir}/nginx-${NGINX_VERSION}"
    local configure_script
    if [ -x "${src_root}/configure" ]; then
        configure_script="./configure"
    elif [ -x "${src_root}/auto/configure" ]; then
        configure_script="./auto/configure"
    else
        die "找不到 Nginx configure（configure 或 auto/configure）：${src_root}"
    fi
    jobs="$(nproc 2>/dev/null || echo 2)"
    [ "$jobs" -le 4 ] || jobs=4
    cfg_log="${build_dir}/configure.log"
    make_log="${build_dir}/make.log"
    if ! (cd "$src_root" && "$configure_script" \
        --prefix="${NGINX_PREFIX}" \
        --sbin-path="${NGINX_BIN}" \
        --conf-path="${NGINX_CONF}" \
        --pid-path="${RUNTIME_RUN}/nginx.pid" \
        --lock-path="${RUNTIME_RUN}/nginx.lock" \
        --error-log-path="${RUNTIME_LOGS}/nginx-error.log" \
        --http-log-path="${RUNTIME_LOGS}/nginx-access.log" \
        --http-client-body-temp-path="${RUNTIME_TMP}/client_body" \
        --http-proxy-temp-path="${RUNTIME_TMP}/proxy" \
        --http-fastcgi-temp-path="${RUNTIME_TMP}/fastcgi" \
        --http-uwsgi-temp-path="${RUNTIME_TMP}/uwsgi" \
        --http-scgi-temp-path="${RUNTIME_TMP}/scgi" \
        --with-threads \
        --with-http_ssl_module \
        --with-http_v2_module \
        --with-http_realip_module \
        --with-http_gzip_static_module \
        --with-openssl="${build_dir}/openssl-${OPENSSL_VERSION}" \
        --with-openssl-opt="no-tests no-docs" \
        --with-pcre="${build_dir}/pcre2-${PCRE2_VERSION}" \
        --with-pcre-jit \
        --with-zlib="${build_dir}/zlib-${ZLIB_VERSION}" \
        --with-cc-opt="-O2 -pipe" \
        --with-ld-opt="-Wl,-z,relro -Wl,-z,now" >"$cfg_log" 2>&1); then
        tail -n 80 "$cfg_log" >&2 || true
        die "用户态 Nginx configure 失败（日志：${cfg_log}）"
    fi
    if ! (cd "$src_root" && make -j"$jobs" >"$make_log" 2>&1); then
        tail -n 120 "$make_log" >&2 || true
        die "用户态 Nginx make 失败（日志：${make_log}）"
    fi
    [ -x "${src_root}/objs/nginx" ] || die "源码编译未生成 objs/nginx"
    install -d -m 0755 "${NGINX_PREFIX}/sbin"
    install -m 0755 "${src_root}/objs/nginx" "${NGINX_BIN}.new"
    mv -f "${NGINX_BIN}.new" "$NGINX_BIN"
    install -m 0644 "${src_root}/conf/mime.types" "$NGINX_MIME"
    local nv
    nv="$("$NGINX_BIN" -V 2>&1 || true)"
    [[ "$nv" == *"nginx/${NGINX_VERSION}"* ]] || die "用户态 Nginx 版本校验失败"
    [[ "$nv" == *"built with OpenSSL ${OPENSSL_VERSION}"* ]] || die "用户态 Nginx OpenSSL 版本校验失败"
    log "用户态 Nginx 编译完成：${NGINX_BIN}"
}

install_user_nginx() {
    local current_v="" valid=0
    if [ -x "$NGINX_BIN" ]; then
        current_v="$("$NGINX_BIN" -V 2>&1 || true)"
        if [[ "$current_v" == *"nginx/${NGINX_VERSION}"* ]] && [[ "$current_v" == *"built with OpenSSL ${OPENSSL_VERSION}"* ]]; then
            valid=1
        fi
    fi
    if [ "$FORCE_NGINX_BUILD" -eq 0 ] && [ "$valid" -eq 1 ]; then
        log "已检测到用户态 Nginx ${NGINX_VERSION}（OpenSSL ${OPENSSL_VERSION}），跳过编译（如需重建加 --force-nginx-build）"
    elif [ -n "$SOURCE_PKG_DIR" ] && [ -s "${SOURCE_PKG_DIR}/nginx-${NGINX_VERSION}.tar.gz" ] && [ -s "${SOURCE_PKG_DIR}/openssl-${OPENSSL_VERSION}.tar.gz" ] && [ -s "${SOURCE_PKG_DIR}/pcre2-${PCRE2_VERSION}.tar.gz" ] && [ -s "${SOURCE_PKG_DIR}/zlib-${ZLIB_VERSION}.tar.gz" ]; then
        build_user_nginx
    elif [ "$valid" -eq 1 ] && [ "$FORCE_NGINX_BUILD" -eq 0 ]; then
        log "复用已有用户态 Nginx（${NGINX_BIN}）"
    elif command -v nginx >/dev/null 2>&1 && [ "$FORCE_NGINX_BUILD" -eq 0 ]; then
        NGINX_BIN="$(command -v nginx)"
        warn "未提供完整 Nginx 源码包，回退使用系统已安装的 nginx 二进制：${NGINX_BIN}（非用户态源码基线，仅用于已有环境兼容）"
        current_v="$("$NGINX_BIN" -V 2>&1 || true)"
        [[ "$current_v" == *"http_ssl_module"* ]] || die "回退 nginx 不支持 SSL 模块"
    else
        die "缺少用户态 Nginx 且源码包不完整（需要 nginx-${NGINX_VERSION}.tar.gz、openssl-${OPENSSL_VERSION}.tar.gz、pcre2-${PCRE2_VERSION}.tar.gz、zlib-${ZLIB_VERSION}.tar.gz）"
    fi
    ensure_nginx_mime
}

# ---------- 证书 ----------
cert_pair_valid() {
    local dir="$1" cert_pub key_pub
    [ -s "$dir/fullchain.pem" ] && [ -s "$dir/privkey.pem" ] || return 1
    openssl x509 -in "$dir/fullchain.pem" -noout >/dev/null 2>&1 || return 1
    openssl pkey -in "$dir/privkey.pem" -noout >/dev/null 2>&1 || return 1
    cert_pub="$(openssl x509 -in "$dir/fullchain.pem" -noout -pubkey 2>/dev/null || true)"
    key_pub="$(openssl pkey -in "$dir/privkey.pem" -outform PEM -pubout 2>/dev/null || true)"
    [ -n "$cert_pub" ] && [ "$cert_pub" = "$key_pub" ]
}

cert_covers_hosts() {
    local dir="$1" hosts="$2" san_lines h suffix prefix
    san_lines="$(openssl x509 -in "$dir/fullchain.pem" -noout -ext subjectAltName 2>/dev/null \
        | tail -n +2 | tr ',' '\n' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
    [ -n "$san_lines" ] || return 1
    for h in $hosts; do
        if tp_is_ipv4 "$h"; then
            printf '%s\n' "$san_lines" | grep -Fxq "IP Address:${h}" || return 1
        else
            if printf '%s\n' "$san_lines" | grep -Fxq "DNS:${h}"; then
                continue
            fi
            # 支持单层通配符 SAN：*.example.com 覆盖 www.example.com，但不覆盖 apex 或多层
            case "$h" in
                *.*)
                    suffix="${h#*.}"
                    prefix="${h%."$suffix"}"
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

ensure_user_cert_dir() {
    local dir="$1" cn="$2" hosts="$3" label="$4" san
    install -d -m 0700 "$dir"
    if [ -s "$dir/fullchain.pem" ] && [ -s "$dir/privkey.pem" ]; then
        chmod 0600 "$dir/privkey.pem" 2>/dev/null || true
        chmod 0644 "$dir/fullchain.pem" 2>/dev/null || true
        if ! cert_pair_valid "$dir"; then
            if [ "$TLS_MODE" = "selfsigned" ]; then
                warn "${label}自签证书无效或不匹配，重新生成：$dir"
                rm -f "$dir/fullchain.pem" "$dir/privkey.pem"
                CERT_CHANGED=1
            else
                die "${label}证书无效或私钥不匹配：$dir（请修正 manual 证书后重试）"
            fi
        elif ! cert_covers_hosts "$dir" "$hosts"; then
            if [ "$TLS_MODE" = "selfsigned" ]; then
                warn "${label}自签证书 SAN 未覆盖当前主机，重新生成：$dir"
                rm -f "$dir/fullchain.pem" "$dir/privkey.pem"
                CERT_CHANGED=1
            else
                die "${label}manual 证书 SAN 未覆盖当前主机（${hosts}）：$dir（请更换证书后重试）"
            fi
        else
            log "复用已有${label}证书：$dir"
            # manual 证书可能已在外部被替换；每次部署都 reload Nginx，确保新证书生效
            if [ "$TLS_MODE" = "manual" ]; then
                CERT_CHANGED=1
            fi
            return 0
        fi
    elif [ -e "$dir/fullchain.pem" ] || [ -e "$dir/privkey.pem" ]; then
        if [ "$TLS_MODE" = "selfsigned" ]; then
            warn "${label}证书文件不完整，重新生成自签证书：$dir"
            rm -f "$dir/fullchain.pem" "$dir/privkey.pem"
            CERT_CHANGED=1
        else
            die "${label}证书文件不完整：$dir/fullchain.pem 与 privkey.pem 必须同时存在且非空"
        fi
    fi
    if [ ! -s "$dir/fullchain.pem" ] || [ ! -s "$dir/privkey.pem" ]; then
        if [ "$TLS_MODE" = "selfsigned" ]; then
            san="$(tp_selfsigned_san "$SITE_MODE" "$hosts")"
            log "生成${label}自签证书：${dir}（CN=${cn}, SAN=${san}）"
            tp_ensure_selfsigned_cert "$dir" "$cn" "$san"
            CERT_CHANGED=1
        else
            die "TLS_MODE=manual 但${label}证书缺失：请先将 fullchain.pem 与 privkey.pem 放入 ${dir}（目录 700，私钥 600），再重试"
        fi
    fi
    cert_pair_valid "$dir" || die "${label}证书与私钥校验失败：$dir"
}

prepare_certificates() {
    if [ "$SITE_MODE" = "single" ]; then
        ensure_user_cert_dir "$PORTAL_CERT_DIR" "$PUBLIC_HOST" "$PUBLIC_HOST" "站点"
    elif [ "$PORTAL_CERT_DIR" = "$GAME_CERT_DIR" ]; then
        ensure_user_cert_dir "$PORTAL_CERT_DIR" "$PORTAL_DOMAIN" "$PORTAL_HOSTS $GAME_DOMAIN" "共享 SAN "
    else
        ensure_user_cert_dir "$PORTAL_CERT_DIR" "$PORTAL_DOMAIN" "$PORTAL_HOSTS" "门户"
        ensure_user_cert_dir "$GAME_CERT_DIR" "$GAME_DOMAIN" "$GAME_DOMAIN" "游戏"
    fi
}

# ---------- 渲染配置并写入 deploy.conf/运行时脚本 ----------
write_deploy_conf() {
    local tmp="${CONF_FILE}.new.$$"
    cat > "$tmp" <<EOF
# 由 dep/ecs-only-user-deploy.sh 生成；用户态运行时唯一配置来源，不含任何密钥。
DEPLOY_ENV='${DEPLOY_ENV}'
RUNTIME_MODE='user'
SITE_MODE='${SITE_MODE}'
TLS_MODE='${TLS_MODE}'
PORTAL_DOMAIN='${PORTAL_DOMAIN}'
PORTAL_HOSTS='${PORTAL_HOSTS}'
GAME_DOMAIN='${GAME_DOMAIN}'
PUBLIC_HOSTS='${PUBLIC_HOSTS}'
PUBLIC_HOST='${PUBLIC_HOST}'
GAME_BASE_PATH='${GAME_BASE_PATH}'
HTTP_PORT='${HTTP_PORT}'
HTTPS_PORT='${HTTPS_PORT}'
NODE_HOST='${NODE_HOST}'
NODE_PORT='${NODE_PORT}'
APP_DIR='${APP_DIR}'
DATA_DIR='${DATA_DIR}'
SERVICE_NAME='${SERVICE_NAME}'
BACKUP_DIR='${BACKUP_DIR}'
SSL_DIR='${SSL_DIR}'
PORTAL_CERT_DIR='${PORTAL_CERT_DIR}'
GAME_CERT_DIR='${GAME_CERT_DIR}'
EMAIL='${EMAIL}'
DEPLOY_USER='$(id -un)'
EOF
    chmod 0600 "$tmp"
    mv -f "$tmp" "$CONF_FILE"
}

render_and_test_nginx() {
    local nv style="legacy" new_conf="${NGINX_CONF}.new.$$"
    nv="$("$NGINX_BIN" -v 2>&1 | sed -n 's#.*nginx/\([0-9][0-9.]*\).*#\1#p' | head -n1)"
    if [ -n "$nv" ] && [ "$(printf '%s\n' '1.25.1' "$nv" | sort -V | head -n1)" = "1.25.1" ]; then
        style="modern"
    fi
    NGINX_HTTP2_STYLE="$style"
    NGINX_USER_DIRECTIVE=""
    ERROR_LOG="${RUNTIME_LOGS}/nginx-error.log"
    ACCESS_LOG="${RUNTIME_LOGS}/nginx-access.log"
    PID_FILE="${RUNTIME_RUN}/nginx.pid"
    MIME_TYPES="$NGINX_MIME"
    TMP_DIR="$RUNTIME_TMP"
    ACME_ROOT="$RUNTIME_ACME"
    tp_render_nginx "$new_conf" "$TP_NGINX_TEMPLATE"
    if ! "$NGINX_BIN" -t -p "${NGINX_PREFIX}/" -c "$new_conf" >/dev/null 2>"${RUNTIME_LOGS}/nginx-test.log"; then
        cat "${RUNTIME_LOGS}/nginx-test.log" >&2 || true
        rm -f "$new_conf"
        die "用户态 Nginx 配置校验失败"
    fi
    if [ ! -f "$NGINX_CONF" ] || ! cmp -s "$new_conf" "$NGINX_CONF"; then
        if [ -f "$NGINX_CONF" ]; then cp -p "$NGINX_CONF" "${NGINX_CONF}.prev"; fi
        install -m 0600 "$new_conf" "$NGINX_CONF"
        CONFIG_CHANGED=1
        log "已更新用户态 Nginx 配置：$NGINX_CONF（http2=${style}）"
    else
        log "用户态 Nginx 配置未变化"
    fi
    rm -f "$new_conf"
}

write_runtime_scripts() {
    install -d -m 0700 "$RUNTIME_BIN"
    {
        printf 'RUNTIME_ROOT=%q\n' "$RUNTIME_ROOT"
        printf 'APP_DIR=%q\n' "$APP_DIR"
        printf 'CONF_FILE=%q\n' "$CONF_FILE"
        printf 'RUNTIME_BIN=%q\n' "$RUNTIME_BIN"
        printf 'RUNTIME_LOGS=%q\n' "$RUNTIME_LOGS"
        printf 'RUNTIME_RUN=%q\n' "$RUNTIME_RUN"
        printf 'NODE_BIN=%q\n' "$NODE_BIN"
        printf 'NGINX_BIN=%q\n' "$NGINX_BIN"
        printf 'NGINX_PREFIX=%q\n' "$NGINX_PREFIX"
        printf 'NGINX_CONF=%q\n' "$NGINX_CONF"
    } > "${RUNTIME_BIN}/runtime-env.sh"
    chmod 0600 "${RUNTIME_BIN}/runtime-env.sh"

    cat > "${RUNTIME_BIN}/start-node.sh" <<'EOS'
#!/usr/bin/env bash
set -Eeuo pipefail
. "$(dirname "$0")/runtime-env.sh"
. "$CONF_FILE"
mkdir -p "$RUNTIME_RUN" "$RUNTIME_LOGS" "$DATA_DIR"
pidf="${RUNTIME_RUN}/node.pid"
if [ -f "$pidf" ] && kill -0 "$(cat "$pidf")" 2>/dev/null; then exit 0; fi
rm -f "$pidf"
cd "$APP_DIR"
nohup env NODE_ENV=production HOST="$NODE_HOST" PORT="$NODE_PORT" SS_DATA="$DATA_DIR" \
    SS_BOT_DELAY_MS=420 SS_DECLARE_THINK_MS=15000 SS_PLAY_DELAY_MS=300 SS_TRICK_MS=2000 \
    SS_ABSENT_GRACE_MS=8000 SS_HEARTBEAT_MS=25000 \
    "$NODE_BIN" "${APP_DIR}/server.js" >> "${RUNTIME_LOGS}/node.log" 2>&1 < /dev/null &
echo $! > "$pidf"
EOS
    cat > "${RUNTIME_BIN}/stop-node.sh" <<'EOS'
#!/usr/bin/env bash
set -Eeuo pipefail
. "$(dirname "$0")/runtime-env.sh"
pidf="${RUNTIME_RUN}/node.pid"
[ -f "$pidf" ] || exit 0
pid="$(cat "$pidf" 2>/dev/null || true)"
if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    kill -TERM "$pid" 2>/dev/null || true
    for _ in $(seq 1 50); do
        kill -0 "$pid" 2>/dev/null || break
        sleep 0.2
    done
    if kill -0 "$pid" 2>/dev/null; then kill -KILL "$pid" 2>/dev/null || true; fi
fi
rm -f "$pidf"
EOS
    cat > "${RUNTIME_BIN}/start-nginx.sh" <<'EOS'
#!/usr/bin/env bash
set -Eeuo pipefail
. "$(dirname "$0")/runtime-env.sh"
mkdir -p "$RUNTIME_RUN" "$RUNTIME_LOGS"
pidf="${RUNTIME_RUN}/nginx.pid"
if [ -f "$pidf" ] && kill -0 "$(cat "$pidf")" 2>/dev/null; then exit 0; fi
rm -f "$pidf"
"$NGINX_BIN" -p "${NGINX_PREFIX}/" -c "$NGINX_CONF" -t
"$NGINX_BIN" -p "${NGINX_PREFIX}/" -c "$NGINX_CONF"
EOS
    cat > "${RUNTIME_BIN}/stop-nginx.sh" <<'EOS'
#!/usr/bin/env bash
set -Eeuo pipefail
. "$(dirname "$0")/runtime-env.sh"
pidf="${RUNTIME_RUN}/nginx.pid"
[ -f "$pidf" ] || exit 0
pid="$(cat "$pidf" 2>/dev/null || true)"
if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    "$NGINX_BIN" -p "${NGINX_PREFIX}/" -c "$NGINX_CONF" -s quit >/dev/null 2>&1 || kill -TERM "$pid" 2>/dev/null || true
    for _ in $(seq 1 50); do
        kill -0 "$pid" 2>/dev/null || break
        sleep 0.2
    done
    if kill -0 "$pid" 2>/dev/null; then kill -KILL "$pid" 2>/dev/null || true; fi
fi
rm -f "$pidf"
EOS
    cat > "${RUNTIME_BIN}/reload-nginx.sh" <<'EOS'
#!/usr/bin/env bash
set -Eeuo pipefail
. "$(dirname "$0")/runtime-env.sh"
pidf="${RUNTIME_RUN}/nginx.pid"
if [ ! -f "$pidf" ] || ! kill -0 "$(cat "$pidf")" 2>/dev/null; then
    exec bash "${RUNTIME_BIN}/start-nginx.sh"
fi
"$NGINX_BIN" -p "${NGINX_PREFIX}/" -c "$NGINX_CONF" -t
"$NGINX_BIN" -p "${NGINX_PREFIX}/" -c "$NGINX_CONF" -s reload
EOS
    cat > "${RUNTIME_BIN}/restart-node.sh" <<'EOS'
#!/usr/bin/env bash
set -Eeuo pipefail
. "$(dirname "$0")/runtime-env.sh"
bash "${RUNTIME_BIN}/stop-node.sh"
bash "${RUNTIME_BIN}/start-node.sh"
EOS
    cat > "${RUNTIME_BIN}/restart-all.sh" <<'EOS'
#!/usr/bin/env bash
set -Eeuo pipefail
. "$(dirname "$0")/runtime-env.sh"
bash "${RUNTIME_BIN}/stop-nginx.sh"
bash "${RUNTIME_BIN}/stop-node.sh"
bash "${RUNTIME_BIN}/start-node.sh"
bash "${RUNTIME_BIN}/start-nginx.sh"
EOS
    cat > "${RUNTIME_BIN}/start-all.sh" <<'EOS'
#!/usr/bin/env bash
set -Eeuo pipefail
. "$(dirname "$0")/runtime-env.sh"
bash "${RUNTIME_BIN}/start-node.sh"
bash "${RUNTIME_BIN}/start-nginx.sh"
EOS
    cat > "${RUNTIME_BIN}/stop-all.sh" <<'EOS'
#!/usr/bin/env bash
set -Eeuo pipefail
. "$(dirname "$0")/runtime-env.sh"
bash "${RUNTIME_BIN}/stop-nginx.sh"
bash "${RUNTIME_BIN}/stop-node.sh"
EOS
    cat > "${RUNTIME_BIN}/status.sh" <<'EOS'
#!/usr/bin/env bash
set -Eeuo pipefail
. "$(dirname "$0")/runtime-env.sh"
. "$CONF_FILE"
rc=0
np="${RUNTIME_RUN}/node.pid"
gp="${RUNTIME_RUN}/nginx.pid"
if [ -f "$np" ] && kill -0 "$(cat "$np")" 2>/dev/null; then
    echo "node: running pid=$(cat "$np") http://${NODE_HOST}:${NODE_PORT}"
else
    echo "node: stopped"; rc=1
fi
if [ -f "$gp" ] && kill -0 "$(cat "$gp")" 2>/dev/null; then
    echo "nginx: running pid=$(cat "$gp") https://${PUBLIC_HOST:-$PORTAL_DOMAIN}$( [ "$HTTPS_PORT" = 443 ] && true || echo ":${HTTPS_PORT}" )/"
else
    echo "nginx: stopped"; rc=1
fi
exit "$rc"
EOS
    chmod 0700 "${RUNTIME_BIN}"/*.sh
}

install_reboot_fallback() {
    command -v crontab >/dev/null 2>&1 || { warn "系统无 crontab，跳过 @reboot 启动项；重启主机后需手工执行 ${RUNTIME_BIN}/start-all.sh"; return 0; }
    local tmp current line
    line="@reboot /bin/bash ${RUNTIME_BIN}/start-all.sh >> ${RUNTIME_LOGS}/startup.log 2>&1"
    tmp="$(mktemp)"
    current="$(crontab -l 2>/dev/null || true)"
    printf '%s\n' "$current" | grep -Fv "${RUNTIME_BIN}/start-all.sh" | sed '/^[[:space:]]*$/d' > "$tmp" || true
    printf '%s\n' "$line" >> "$tmp"
    if crontab "$tmp" 2>/dev/null; then
        log "已写入用户 crontab @reboot 启动项（若需要开机后自动拉起，请确保 cron 服务运行）"
    else
        warn "写入 crontab 失败（可能无 cron 权限），请手工配置用户登录/平台启动项执行 ${RUNTIME_BIN}/start-all.sh"
    fi
    rm -f "$tmp"
}

# ---------- 代码备份/同步/语法/探活（与系统模式语义一致） ----------
backup_current_code() {
    if [ "$NO_BACKUP" -eq 1 ]; then
        log "已指定 --no-backup，跳过备份当前代码"
        return 0
    fi
    if [ ! -f "$APP_DIR/server.js" ] && [ -z "$(ls -A "$APP_DIR" 2>/dev/null || true)" ]; then
        log "部署目录为空，首次部署无需备份"
        return 0
    fi
    local stamp archive
    install -d -m 0750 "$BACKUP_DIR"
    stamp="$(date -u +%Y%m%dT%H%M%SZ)"
    archive="${BACKUP_DIR}/code-${stamp}.tar.gz"
    [ -e "$archive" ] && archive="${BACKUP_DIR}/code-${stamp}-$$.tar.gz"
    log "备份当前代码 -> $archive"
    (
        umask 077
        tar -C "$APP_DIR" \
            --exclude='./.git' --exclude='./.gitnexus' --exclude='./.claude' \
            --exclude='./data' --exclude='./node_modules' \
            -czf "$archive" .
    )
    LAST_BACKUP="$archive"
    ls -1t "$BACKUP_DIR"/code-*.tar.gz 2>/dev/null | tail -n +6 | while IFS= read -r old; do
        [ -n "$old" ] && rm -f "$old"
    done
    log "备份完成（保留最近 5 份）"
}

sync_from_dir() {
    local src="$1"
    install -d -m 0755 "$APP_DIR"
    if tp_same_path "$src" "$APP_DIR"; then
        log "源目录与运行时 app 目录相同（$APP_DIR），跳过 rsync，仅执行权限/语法/重启/探活"
    else
        log "同步代码：$src -> $APP_DIR（排除 .git/.gitnexus/.claude/.opencode/data/test/doc/e2e 与开发脚本配置）"
        rsync -a --delete \
            --exclude='.git/' \
            --exclude='.gitnexus/' \
            --exclude='.claude/' \
            --exclude='.opencode/' \
            --exclude='data/' \
            --exclude='test/' \
            --exclude='doc/' \
            --exclude='e2e/' \
            --exclude='package.json' \
            --exclude='package-lock.json' \
            --exclude='playwright.config.js' \
            --exclude='opencode.json' \
            "$src"/ "$APP_DIR"/
    fi
    chmod -R u=rwX,go=rX "$APP_DIR"
}

syntax_check() {
    log "语法检查：$NODE_BIN --check $APP_DIR/server.js"
    if ! "$NODE_BIN" --check "$APP_DIR/server.js"; then
        echo "server.js 语法检查失败，服务未重启。" >&2
        if [ -n "$LAST_BACKUP" ]; then
            echo "请修复后重跑，或回滚：bash \"${SCRIPT_DIR}/ecs-only-user-deploy.sh\" --rollback \"$LAST_BACKUP\"" >&2
        fi
        return 1
    fi
}

check_local_once() {
    local api h
    h="$(tp_connect_host_for_bind "$NODE_HOST")"
    api="$(curl -fsS --max-time 2 "http://${h}:${NODE_PORT}/api/rooms" 2>/dev/null)" || return $?
    printf '%s' "$api" | grep -q '"rooms"' || return 1
    curl -fsS --max-time 2 -o /dev/null "http://${h}:${NODE_PORT}/" 2>/dev/null || return $?
    return 0
}

local_health_check() {
    log "本机探活：http://$(tp_connect_host_for_bind "$NODE_HOST"):${NODE_PORT}/api/rooms 与 /（最多等待约 25 秒）"
    local i rc=1
    for i in $(seq 1 25); do
        if check_local_once; then
            echo "探活成功：GET /api/rooms 返回含 rooms 的 JSON，GET / 返回 200"
            return 0
        else
            rc=$?
        fi
        sleep 1
    done
    echo "Node 探活失败（rc=${rc}），最近日志 ${RUNTIME_LOGS}/node.log：" >&2
    tail -n 80 "${RUNTIME_LOGS}/node.log" 2>&1 || true
    return 1
}

start_or_reload_nginx() {
    local pidf="${RUNTIME_RUN}/nginx.pid" running=0 stamp="${RUNTIME_RUN}/nginx.conf.applied.sha256"
    local desired_sha applied_sha="" need_reload=0
    install -d -m 0700 "$RUNTIME_RUN"
    desired_sha="$(sha256sum "$NGINX_CONF" | awk '{print $1}')"
    if [ -f "$stamp" ]; then applied_sha="$(cat "$stamp" 2>/dev/null || true)"; fi
    if [ -f "$pidf" ] && kill -0 "$(cat "$pidf" 2>/dev/null || echo 0)" 2>/dev/null; then running=1; fi
    if [ "$running" -eq 0 ]; then
        log "启动用户态 Nginx（${HTTP_PORT}/${HTTPS_PORT}）"
        bash "${RUNTIME_BIN}/start-nginx.sh" || {
            tail -n 80 "${RUNTIME_LOGS}/nginx-error.log" 2>&1 || true
            die "用户态 Nginx 启动失败"
        }
        printf '%s\n' "$desired_sha" > "$stamp"
        return 0
    fi
    if [ "$CONFIG_CHANGED" -eq 1 ] || [ "$CERT_CHANGED" -eq 1 ] || [ -z "$applied_sha" ] || [ "$desired_sha" != "$applied_sha" ]; then
        need_reload=1
    fi
    if [ "$need_reload" -eq 1 ]; then
        log "重载用户态 Nginx 以应用配置/证书变化"
        if ! bash "${RUNTIME_BIN}/reload-nginx.sh"; then
            if [ -f "${NGINX_CONF}.prev" ]; then
                cp -p "${NGINX_CONF}.prev" "$NGINX_CONF"
                "$NGINX_BIN" -p "${NGINX_PREFIX}/" -c "$NGINX_CONF" -t >/dev/null 2>&1 || true
            fi
            tail -n 80 "${RUNTIME_LOGS}/nginx-error.log" 2>&1 || true
            die "用户态 Nginx reload 失败，已尝试恢复上一份配置"
        fi
        printf '%s\n' "$desired_sha" > "$stamp"
    fi
}

check_public_url() {
    [ "$CHECK_PUBLIC" -eq 1 ] || return 0
    log "执行用户态站点验收（env=${DEPLOY_ENV} site=${SITE_MODE} tls=${TLS_MODE}）"
    tp_verify_site "127.0.0.1" "$TLS_VERIFY"
    return 0
}

print_rollback_hint() {
    if [ -n "$LAST_BACKUP" ]; then
        echo "本次代码备份：$LAST_BACKUP"
        echo "回滚命令：bash \"${SCRIPT_DIR}/ecs-only-user-deploy.sh\" --rollback \"$LAST_BACKUP\""
    fi
}

# ---------- 初始化与配置落地 ----------
install_node_runtime
install_user_nginx
prepare_certificates
render_and_test_nginx
write_deploy_conf
write_runtime_scripts
install_reboot_fallback

# 运行脚本在完成初始化后读取最新配置（当前 shell 变量已一致）
log "运行时就绪：Node ${NODE_VER}（${NODE_BIN}），Nginx（${NGINX_BIN}），配置 ${CONF_FILE}"

# ---------- 回滚分支 ----------
if [ -n "$ROLLBACK_ARCHIVE" ]; then
    [ -f "$ROLLBACK_ARCHIVE" ] || die "备份包不存在：$ROLLBACK_ARCHIVE"
    log "开始回滚：$ROLLBACK_ARCHIVE"
    if [ "$NO_BACKUP" -eq 0 ] && [ -f "$APP_DIR/server.js" ]; then backup_current_code; fi
    TMP_DIR="$(mktemp -d)"; TMP_DIRS+=("$TMP_DIR")
    tar -xzf "$ROLLBACK_ARCHIVE" -C "$TMP_DIR"
    EXTRACT_ROOT="$(find "$TMP_DIR" -maxdepth 2 -type f -name server.js -printf '%h\n' 2>/dev/null | head -n 1 || true)"
    [ -n "$EXTRACT_ROOT" ] || die "备份包中找不到 server.js：$ROLLBACK_ARCHIVE"
    sync_from_dir "$EXTRACT_ROOT"
    syntax_check
    if [ "$SKIP_RESTART" -eq 1 ]; then
        log "已指定 --skip-restart：已回滚代码但未重启进程"
        print_rollback_hint
        exit 0
    fi
    bash "${RUNTIME_BIN}/restart-node.sh" || { local_health_check || true; die "Node 重启失败"; }
    start_or_reload_nginx
    local_health_check || die "回滚后本机探活失败"
    check_public_url || exit 1
    log "回滚部署完成（用户态）"
    print_rollback_hint
    exit 0
fi

# ---------- 常规发布 ----------
[ -d "$SRC_DIR" ] || die "源目录不存在：$SRC_DIR"
SRC_DIR="$(cd "$SRC_DIR" && pwd -P)"
for f in server.js index.html js/app.js js/health-notice.js css/style.css css/health-notice.css dep/welcome.html; do
    [ -s "$SRC_DIR/$f" ] || die "源目录缺少关键文件：$SRC_DIR/$f"
done
log "身份：$(id -un)；源目录：$SRC_DIR；部署目录：$APP_DIR；Node：${NODE_VER}"

backup_current_code
sync_from_dir "$SRC_DIR"
syntax_check

if [ "$SKIP_RESTART" -eq 1 ]; then
    log "已指定 --skip-restart：代码已同步并通过语法检查，未重启进程、未重载 Nginx、未探活"
    print_rollback_hint
    exit 0
fi

log "重启用户态 Node（会丢失内存中的在线房间）"
bash "${RUNTIME_BIN}/restart-node.sh" || { local_health_check || true; die "用户态 Node 重启失败"; }
start_or_reload_nginx
if ! local_health_check; then exit 1; fi
check_public_url || exit 1

log "用户态部署完成"
print_rollback_hint
cat <<EOF
运行时：${RUNTIME_ROOT}
配置：${CONF_FILE}
Node：${NODE_BIN}（${NODE_VER}），状态脚本：${RUNTIME_BIN}/status.sh
Nginx：${NGINX_BIN}，配置：${NGINX_CONF}
EOF
if [ "$SITE_MODE" = "split" ]; then
    cat <<EOF
访问：门户 https://${PORTAL_DOMAIN}:${HTTPS_PORT}/（欢迎页，同时覆盖 www.${PORTAL_DOMAIN}）；游戏 https://${GAME_DOMAIN}:${HTTPS_PORT}/
EOF
else
    cat <<EOF
访问：https://${PUBLIC_HOST}:${HTTPS_PORT}/（欢迎页）；/play/poker -> ${GAME_BASE_PATH}（游戏）；根 /api/ 反代 Node
EOF
fi
