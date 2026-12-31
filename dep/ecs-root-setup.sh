#!/usr/bin/env bash
# ============================================================
# tractor-poker 系统模式 root 初始化（Ubuntu 22.04 64 位）
# 执行身份：root（仅首次初始化或配置/模板变更时执行；幂等）
# 负责：系统基线、Node 安装、swap、账号与目录权限、systemd、
#       Nginx（默认源码编译基线）、自签占位证书、journald、受限 sudoers、
#       统一模板渲染 /etc/nginx/nginx.conf 与 /etc/tractor-poker/deploy.conf
# 不负责：同步业务代码、日常发布/重启/探活（由 ecs-user 执行 ecs-user-deploy.sh）
# 注意：脚本不启用 ufw，避免误断 SSH；公网访问控制请在云安全组完成。
# ============================================================
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TP_LOG_NAME="ecs-root-setup"
# shellcheck source=lib/common.sh
. "$SCRIPT_DIR/lib/common.sh"
# shellcheck source=lib/source.sh
. "$SCRIPT_DIR/lib/source.sh"
# shellcheck source=lib/nginx-render.sh
. "$SCRIPT_DIR/lib/nginx-render.sh"
TP_NGINX_TEMPLATE="$SCRIPT_DIR/nginx.conf.tmpl"

DEPLOY_ENV="production"
RUNTIME_MODE="system"
SITE_MODE=""
TLS_MODE=""
PUBLIC_HOST=""
PORTAL_DOMAIN=""
GAME_DOMAIN=""
PORTAL_HOSTS=""
PUBLIC_HOSTS=""
GAME_BASE_PATH="/poker/"
EMAIL=""
DEPLOY_USER="ecs-user"
REPO_DIR="/opt/tractor-poker"
DATA_DIR="/var/lib/tractor-poker/data"
SERVICE_NAME="tractor-poker"
BACKUP_DIR=""
SSL_DIR=""
PORTAL_CERT_DIR=""
GAME_CERT_DIR=""
HTTP_PORT=""
HTTPS_PORT=""
NODE_HOST="127.0.0.1"
NODE_PORT=""
SWAP_FILE="/swapfile"
SWAP_SIZE="2G"
SWAP_MB=2048
NODE_TARBALL=""
SOURCE_DIR=""
FORCE_NGINX_BUILD=0
ALLOW_SELFSIGNED=0
NODE_MIN_MAJOR="${NODE_MIN_MAJOR:-20}"
NODE_LTS_MAJOR="${NODE_LTS_MAJOR:-24}"
NGINX_VERSION="${NGINX_VERSION:-$TP_SOURCE_DEFAULT_NGINX_VERSION}"
OPENSSL_VERSION="${OPENSSL_VERSION:-$TP_SOURCE_DEFAULT_OPENSSL_VERSION}"
PCRE2_VERSION="${PCRE2_VERSION:-$TP_SOURCE_DEFAULT_PCRE2_VERSION}"
ZLIB_VERSION="${ZLIB_VERSION:-$TP_SOURCE_DEFAULT_ZLIB_VERSION}"
STAMP="$(date +%Y%m%d-%H%M%S)"
TMP_FILES=()
TMP_DIRS=()
CERT_GENERATED=0
NGINX_CHANGED=0
NGINX_BINARY_CHANGED=0
NGINX_BUILT_FROM_SOURCE=0
NGINX_BACKUP_PATH=""
UNIT_CHANGED=0

cleanup() {
    local f d
    for f in "${TMP_FILES[@]:-}"; do
        [ -n "$f" ] && rm -f "$f" 2>/dev/null || true
    done
    for d in "${TMP_DIRS[@]:-}"; do
        [ -n "$d" ] && rm -rf "$d" 2>/dev/null || true
    done
}
trap cleanup EXIT

usage() {
    cat <<'EOF'
用法（root）：
  sudo bash dep/ecs-root-setup.sh --env production|test --site-mode single --public-host <主机或测试IP> [选项]
  sudo bash dep/ecs-root-setup.sh --env production|test --site-mode split \
       --portal-domain <门户域名> --game-domain <游戏子域名> [选项]

必需参数：
  --env <production|test>          环境；默认 production
  --site-mode <single|split>       站点拓扑（必须显式指定）
  --public-host <主机>             single 模式唯一公开主机（production 必须域名；test 可用 IP）
  --portal-domain <域名>           split 门户主域名（自动包含 apex 与 www.apex）
  --game-domain <域名>             split 游戏子域名

证书/测试参数：
  --tls-mode <selfsigned|letsencrypt|manual>
                                   默认：test=selfsigned，production=letsencrypt
  --allow-selfsigned               production 调试时显式允许 selfsigned（正式验收禁止）
  --email <邮箱>                   后续 dep/tls-cert.sh 申请 Let's Encrypt 使用
  --ssl-dir <目录>                 主证书稳定目录，默认 /etc/nginx/ssl/<门户 apex 或 single 主机>
  --portal-cert-dir <目录>         split 门户证书目录（默认等于 --ssl-dir）
  --game-cert-dir <目录>           split 游戏证书目录（默认等于 --ssl-dir，即共享 SAN 证书）

运行参数：
  --game-base-path <路径>          single 游戏挂载路径，默认 /poker/
  --http-port <端口>               默认 80
  --https-port <端口>              默认 443
  --node-host <主机>               Node 监听地址，默认 127.0.0.1
  --node-port <端口>               Node 端口，默认 8080
  --deploy-user <用户>             普通发布账号，默认 ecs-user
  --repo-dir <绝对路径>            代码目录，默认 /opt/tractor-poker
  --data-dir <绝对路径>            数据目录，默认 /var/lib/tractor-poker/data
  --service-name <名称>            systemd 服务名，默认 tractor-poker
  --backup-dir <绝对路径>          备份目录，默认 <部署用户 home>/tractor-poker-backups
  --swap-size <大小>               swap 大小，如 2G/512M，默认 2G
  --source-dir <目录>              源码包目录（提供时源码编译 Nginx 基线）
  --node-tarball <文件>            本地 node-v*.tar.xz；缺省用已有 Node 或 NodeSource
  --force-nginx-build              强制重新编译 Nginx
  --help, -h                       显示帮助

说明：旧 --domain 兼容分支已移除；单域名请使用 --site-mode single --public-host。
日常代码发布由普通用户执行 dep/ecs-user-deploy.sh；证书由 root 执行 dep/tls-cert.sh 维护。
EOF
}

while [ $# -gt 0 ]; do
    case "$1" in
        --env|--deploy-env) [ $# -ge 2 ] || die "$1 缺少参数"; DEPLOY_ENV="$2"; shift 2 ;;
        --env=*|--deploy-env=*) DEPLOY_ENV="${1#*=}"; shift ;;
        --runtime-mode) [ $# -ge 2 ] || die "--runtime-mode 缺少参数"; RUNTIME_MODE="$2"; shift 2 ;;
        --runtime-mode=*) RUNTIME_MODE="${1#*=}"; shift ;;
        --site-mode) [ $# -ge 2 ] || die "--site-mode 缺少参数"; SITE_MODE="$2"; shift 2 ;;
        --site-mode=*) SITE_MODE="${1#*=}"; shift ;;
        --public-host) [ $# -ge 2 ] || die "--public-host 缺少参数"; PUBLIC_HOST="$2"; shift 2 ;;
        --public-host=*) PUBLIC_HOST="${1#*=}"; shift ;;
        --portal-domain) [ $# -ge 2 ] || die "--portal-domain 缺少参数"; PORTAL_DOMAIN="$2"; shift 2 ;;
        --portal-domain=*) PORTAL_DOMAIN="${1#*=}"; shift ;;
        --game-domain) [ $# -ge 2 ] || die "--game-domain 缺少参数"; GAME_DOMAIN="$2"; shift 2 ;;
        --game-domain=*) GAME_DOMAIN="${1#*=}"; shift ;;
        --game-base-path) [ $# -ge 2 ] || die "--game-base-path 缺少参数"; GAME_BASE_PATH="$2"; shift 2 ;;
        --game-base-path=*) GAME_BASE_PATH="${1#*=}"; shift ;;
        --tls-mode) [ $# -ge 2 ] || die "--tls-mode 缺少参数"; TLS_MODE="$2"; shift 2 ;;
        --tls-mode=*) TLS_MODE="${1#*=}"; shift ;;
        --allow-selfsigned) ALLOW_SELFSIGNED=1; shift ;;
        --email) [ $# -ge 2 ] || die "--email 缺少参数"; EMAIL="$2"; shift 2 ;;
        --email=*) EMAIL="${1#*=}"; shift ;;
        --http-port) [ $# -ge 2 ] || die "--http-port 缺少参数"; HTTP_PORT="$2"; shift 2 ;;
        --http-port=*) HTTP_PORT="${1#*=}"; shift ;;
        --https-port) [ $# -ge 2 ] || die "--https-port 缺少参数"; HTTPS_PORT="$2"; shift 2 ;;
        --https-port=*) HTTPS_PORT="${1#*=}"; shift ;;
        --node-host) [ $# -ge 2 ] || die "--node-host 缺少参数"; NODE_HOST="$2"; shift 2 ;;
        --node-host=*) NODE_HOST="${1#*=}"; shift ;;
        --node-port) [ $# -ge 2 ] || die "--node-port 缺少参数"; NODE_PORT="$2"; shift 2 ;;
        --node-port=*) NODE_PORT="${1#*=}"; shift ;;
        --deploy-user) [ $# -ge 2 ] || die "--deploy-user 缺少参数"; DEPLOY_USER="$2"; shift 2 ;;
        --deploy-user=*) DEPLOY_USER="${1#*=}"; shift ;;
        --repo-dir) [ $# -ge 2 ] || die "--repo-dir 缺少参数"; REPO_DIR="$2"; shift 2 ;;
        --repo-dir=*) REPO_DIR="${1#*=}"; shift ;;
        --data-dir) [ $# -ge 2 ] || die "--data-dir 缺少参数"; DATA_DIR="$2"; shift 2 ;;
        --data-dir=*) DATA_DIR="${1#*=}"; shift ;;
        --service-name) [ $# -ge 2 ] || die "--service-name 缺少参数"; SERVICE_NAME="$2"; shift 2 ;;
        --service-name=*) SERVICE_NAME="${1#*=}"; shift ;;
        --backup-dir) [ $# -ge 2 ] || die "--backup-dir 缺少参数"; BACKUP_DIR="$2"; shift 2 ;;
        --backup-dir=*) BACKUP_DIR="${1#*=}"; shift ;;
        --ssl-dir) [ $# -ge 2 ] || die "--ssl-dir 缺少参数"; SSL_DIR="$2"; shift 2 ;;
        --ssl-dir=*) SSL_DIR="${1#*=}"; shift ;;
        --portal-cert-dir) [ $# -ge 2 ] || die "--portal-cert-dir 缺少参数"; PORTAL_CERT_DIR="$2"; shift 2 ;;
        --portal-cert-dir=*) PORTAL_CERT_DIR="${1#*=}"; shift ;;
        --game-cert-dir) [ $# -ge 2 ] || die "--game-cert-dir 缺少参数"; GAME_CERT_DIR="$2"; shift 2 ;;
        --game-cert-dir=*) GAME_CERT_DIR="${1#*=}"; shift ;;
        --swap-size) [ $# -ge 2 ] || die "--swap-size 缺少参数"; SWAP_SIZE="$2"; shift 2 ;;
        --swap-size=*) SWAP_SIZE="${1#*=}"; shift ;;
        --source-dir) [ $# -ge 2 ] || die "--source-dir 缺少参数"; SOURCE_DIR="$2"; shift 2 ;;
        --source-dir=*) SOURCE_DIR="${1#*=}"; shift ;;
        --node-tarball) [ $# -ge 2 ] || die "--node-tarball 缺少参数"; NODE_TARBALL="$2"; shift 2 ;;
        --node-tarball=*) NODE_TARBALL="${1#*=}"; shift ;;
        --force-nginx-build) FORCE_NGINX_BUILD=1; shift ;;
        --domain|--domain=*) die "旧 --domain 兼容参数已移除；请改用 --site-mode single --public-host <主机> 或 split 的 --portal-domain/--game-domain" ;;
        --help|-h) usage; exit 0 ;;
        *) die "未知参数：$1（--help 查看用法）" ;;
    esac
done

tp_require_root
[ "$RUNTIME_MODE" = "system" ] || die "ecs-root-setup.sh 仅用于 RUNTIME_MODE=system；user 模式请使用 dep/ecs-only-user-deploy.sh"

normalize_abs_path() {
    local p="$1" desc="$2"
    while [ "${#p}" -gt 1 ] && [ "${p%/}" != "$p" ]; do p="${p%/}"; done
    [[ "$p" == /* ]] || die "${desc}必须是绝对路径：$1"
    [[ "$p" =~ ^/[A-Za-z0-9._/-]+$ ]] || die "${desc}只允许字母数字与 _./-：$1"
    case "$p" in
        *"/../"*|*"/.."|*"/./"*|*"/."|*"//"*) die "${desc}不能包含 ..、. 或重复斜杠：$1" ;;
    esac
    [ "$p" != "/" ] || die "${desc}不能是 /"
    TP_NORM_PATH="$p"
}

# ---------- 1. 参数归一化与校验 ----------
DEPLOY_ENV="$(printf '%s' "$DEPLOY_ENV" | tr '[:upper:]' '[:lower:]')"
SITE_MODE="$(printf '%s' "$SITE_MODE" | tr '[:upper:]' '[:lower:]')"
case "$DEPLOY_ENV" in production|test) ;; *) die "--env 仅支持 production 或 test：$DEPLOY_ENV" ;; esac
[ -n "$SITE_MODE" ] || die "必须显式指定 --site-mode single 或 split"
case "$SITE_MODE" in single|split) ;; *) die "--site-mode 仅支持 single 或 split：$SITE_MODE" ;; esac
[ -n "$TLS_MODE" ] || { if [ "$DEPLOY_ENV" = "test" ]; then TLS_MODE="selfsigned"; else TLS_MODE="letsencrypt"; fi; }
TLS_MODE="$(printf '%s' "$TLS_MODE" | tr '[:upper:]' '[:lower:]')"
[ -n "$HTTP_PORT" ] || HTTP_PORT=80
[ -n "$HTTPS_PORT" ] || HTTPS_PORT=443
[ -n "$NODE_PORT" ] || NODE_PORT=8080
[[ "$DEPLOY_USER" =~ ^[a-z_][a-z0-9_-]*$ ]] || die "--deploy-user 仅允许小写字母、数字、下划线与连字符"
[ "$DEPLOY_USER" != "root" ] || die "--deploy-user 不能是 root"
[[ "$SERVICE_NAME" =~ ^[A-Za-z0-9_.@-]+$ ]] || die "--service-name 非法：$SERVICE_NAME"
normalize_abs_path "$REPO_DIR" "--repo-dir"; REPO_DIR="$TP_NORM_PATH"
normalize_abs_path "$DATA_DIR" "--data-dir"; DATA_DIR="$TP_NORM_PATH"
case "$REPO_DIR" in
    /home|/home/*|/root|/root/*) die "--repo-dir 不能位于 /home 或 /root（systemd ProtectHome=true 会使服务不可读）" ;;
esac
if [ -n "$BACKUP_DIR" ]; then normalize_abs_path "$BACKUP_DIR" "--backup-dir"; BACKUP_DIR="$TP_NORM_PATH"; fi

# 归一化主机与拓扑字段
if [ "$SITE_MODE" = "single" ]; then
    [ -n "$PUBLIC_HOST" ] || die "single 模式必须指定 --public-host <域名或测试 IP>"
    [ -z "$PORTAL_DOMAIN" ] || die "single 模式不要指定 --portal-domain（请改用 --public-host）"
    [ -z "$GAME_DOMAIN" ] || die "single 模式不要指定 --game-domain（游戏由 --game-base-path 同域挂载）"
    tp_validate_public_host "$PUBLIC_HOST" "--public-host"
    PUBLIC_HOST="$TP_VALIDATED_HOST"
    PORTAL_DOMAIN="$PUBLIC_HOST"
    PORTAL_HOSTS="$PUBLIC_HOST"
    PUBLIC_HOSTS="$PUBLIC_HOST"
    GAME_DOMAIN=""
else
    [ -n "$PORTAL_DOMAIN" ] || die "split 模式必须指定 --portal-domain"
    [ -n "$GAME_DOMAIN" ] || die "split 模式必须指定 --game-domain"
    [ -z "$PUBLIC_HOST" ] || die "split 模式不要指定 --public-host"
    PORTAL_DOMAIN="$(printf '%s' "$PORTAL_DOMAIN" | tr '[:upper:]' '[:lower:]')"
    GAME_DOMAIN="$(printf '%s' "$GAME_DOMAIN" | tr '[:upper:]' '[:lower:]')"
    case "$PORTAL_DOMAIN" in www.*) PORTAL_DOMAIN="${PORTAL_DOMAIN#www.}" ;; esac
    tp_is_hostname "$PORTAL_DOMAIN" || die "--portal-domain 格式非法"
    tp_is_ipv4 "$PORTAL_DOMAIN" && die "--portal-domain 不能是 IP"
    tp_is_hostname "$GAME_DOMAIN" || die "--game-domain 格式非法"
    tp_is_ipv4 "$GAME_DOMAIN" && die "--game-domain 不能是 IP"
    PORTAL_HOSTS="${PORTAL_DOMAIN} www.${PORTAL_DOMAIN}"
    PUBLIC_HOSTS="${PORTAL_HOSTS} ${GAME_DOMAIN}"
    PUBLIC_HOST=""
fi
tp_normalize_game_base_path "$GAME_BASE_PATH"
GAME_BASE_PATH="$TP_NORMALIZED_BASE_PATH"

TP_ALLOW_SELFSIGNED="$ALLOW_SELFSIGNED"
tp_validate_profile

TARGET_HOST="${PUBLIC_HOST:-$PORTAL_DOMAIN}"
if [ -z "$SSL_DIR" ]; then SSL_DIR="/etc/nginx/ssl/${TARGET_HOST}"; fi
normalize_abs_path "$SSL_DIR" "--ssl-dir"; SSL_DIR="$TP_NORM_PATH"
if [ -z "$PORTAL_CERT_DIR" ]; then PORTAL_CERT_DIR="$SSL_DIR"; fi
normalize_abs_path "$PORTAL_CERT_DIR" "--portal-cert-dir"; PORTAL_CERT_DIR="$TP_NORM_PATH"
if [ -z "$GAME_CERT_DIR" ]; then GAME_CERT_DIR="$SSL_DIR"; fi
normalize_abs_path "$GAME_CERT_DIR" "--game-cert-dir"; GAME_CERT_DIR="$TP_NORM_PATH"

case "$SWAP_SIZE" in
    *G) SWAP_MB=$(( ${SWAP_SIZE%G} * 1024 )) ;;
    *M) SWAP_MB=${SWAP_SIZE%M} ;;
    *) die "--swap-size 仅支持 G 或 M，例如 2G 或 512M" ;;
esac
[[ "$SWAP_MB" =~ ^[0-9]+$ ]] || die "--swap-size 格式非法：$SWAP_SIZE"
[ "$SWAP_MB" -ge 512 ] && [ "$SWAP_MB" -le 8192 ] || die "--swap-size 需在 512M-8G 之间（2C2G 建议 2G）"

[ -s "$TP_NGINX_TEMPLATE" ] || die "找不到统一 Nginx 模板：$TP_NGINX_TEMPLATE"
if [ -n "$SOURCE_DIR" ]; then
    normalize_abs_path "$SOURCE_DIR" "--source-dir"; SOURCE_DIR="$TP_NORM_PATH"
    if [ -s "${SOURCE_DIR}/${TP_SOURCE_MANIFEST_NAME}" ]; then
        tp_source_manifest_load "${SOURCE_DIR}/${TP_SOURCE_MANIFEST_NAME}"
    fi
    for f in \
        "nginx-${NGINX_VERSION}.tar.gz" \
        "openssl-${OPENSSL_VERSION}.tar.gz" \
        "pcre2-${PCRE2_VERSION}.tar.gz" \
        "zlib-${ZLIB_VERSION}.tar.gz"; do
        [ -s "${SOURCE_DIR}/${f}" ] || die "缺少 Nginx 源码包：${SOURCE_DIR}/${f}"
    done
fi
if [ -n "$NODE_TARBALL" ]; then
    normalize_abs_path "$NODE_TARBALL" "--node-tarball"; NODE_TARBALL="$TP_NORM_PATH"
    [ -s "$NODE_TARBALL" ] || die "找不到 Node 源码包：$NODE_TARBALL"
fi

if [ -r /etc/os-release ]; then
    # shellcheck disable=SC1091
    . /etc/os-release
    if [ "${ID:-}" != "ubuntu" ] || [ "${VERSION_ID:-}" != "22.04" ]; then
        die "本脚本面向 Ubuntu 22.04 64 位；当前为 ${PRETTY_NAME:-未知系统}"
    fi
else
    die "无法读取 /etc/os-release，无法确认系统版本"
fi
ARCH="$(uname -m)"
case "$ARCH" in x86_64|aarch64) ;; *) die "仅支持 64 位 x86_64/aarch64，当前架构：$ARCH" ;; esac
MEM_MB="$(awk '/MemTotal:/ {printf "%d", $2/1024}' /proc/meminfo 2>/dev/null || echo 0)"
if [ "${MEM_MB:-0}" -lt 900 ]; then
    die "可用物理内存约 ${MEM_MB}MB，过低（建议至少 2GB）；无法安全部署"
elif [ "${MEM_MB:-0}" -lt 1800 ]; then
    warn "检测到物理内存约 ${MEM_MB}MB，低于 2GB 推荐值；将依赖 swap 兜底"
fi
command -v apt-get >/dev/null 2>&1 || die "缺少 apt-get，非 Ubuntu 环境"

log "开始初始化：env=$DEPLOY_ENV mode=$RUNTIME_MODE site=$SITE_MODE tls=$TLS_MODE"
if [ "$SITE_MODE" = "split" ]; then
    log "拓扑：门户 ${PORTAL_HOSTS} → 欢迎页；游戏 ${GAME_DOMAIN} → Node"
else
    log "拓扑：单域名 ${PUBLIC_HOST} → / 欢迎页，游戏挂载 ${GAME_BASE_PATH}，根 /api/ 也反代 Node"
fi
log "端口：HTTP=${HTTP_PORT} HTTPS=${HTTPS_PORT} Node=${NODE_HOST}:${NODE_PORT}；目录：app=${REPO_DIR} data=${DATA_DIR}"
if [ -n "$SOURCE_DIR" ]; then
    log "Nginx 源码基线：Nginx ${NGINX_VERSION} + OpenSSL ${OPENSSL_VERSION} + PCRE2 ${PCRE2_VERSION} + zlib ${ZLIB_VERSION}"
fi

# ---------- 2. 基础软件包 ----------
APT_PACKAGES=(
    nginx certbot rsync git curl ca-certificates gnupg
    chrony logrotate openssl sudo xz-utils
)
if [ -n "$SOURCE_DIR" ]; then
    APT_PACKAGES+=(build-essential perl)
fi
log "检查并安装最小系统包（nginx/certbot/rsync/git/curl/gnupg/chrony/logrotate/openssl/sudo 等）"
export DEBIAN_FRONTEND=noninteractive
APT_LOCK_OPT=(-o "DPkg::Lock::Timeout=300")
APT_MISSING=()
for pkg in "${APT_PACKAGES[@]}"; do
    PKG_STATUS="$(dpkg-query -W -f='${Status}' "$pkg" 2>/dev/null || true)"
    [ "$PKG_STATUS" = "install ok installed" ] || APT_MISSING+=("$pkg")
done
if [ "${#APT_MISSING[@]}" -eq 0 ]; then
    log "基础软件包均已安装，跳过 apt-get"
else
    log "需要安装/补齐软件包：${APT_MISSING[*]}"
    apt-get "${APT_LOCK_OPT[@]}" update -y
    apt-get "${APT_LOCK_OPT[@]}" install -y --no-install-recommends "${APT_MISSING[@]}"
fi
UNIT_FILES="$(systemctl list-unit-files 2>/dev/null || true)"
if grep -q '^chrony\.service' <<<"$UNIT_FILES"; then
    systemctl enable --now chrony >/dev/null 2>&1 || warn "chrony 启动失败，请手工检查时间同步"
elif grep -q '^chronyd\.service' <<<"$UNIT_FILES"; then
    systemctl enable --now chronyd >/dev/null 2>&1 || warn "chronyd 启动失败，请手工检查时间同步"
fi

# ---------- 3. Node.js LTS（官方预编译包） ----------
CURRENT_NODE=""
if command -v node >/dev/null 2>&1; then
    CURRENT_NODE="$(node -v 2>/dev/null || true)"
fi
NODE_MAJOR="$(printf '%s' "$CURRENT_NODE" | sed -E 's/^v([0-9]+).*/\1/' || true)"

install_node_tarball() {
    local tar_path="$1" top target expected
    top="$(basename "$tar_path")"
    top="${top%.tar.xz}"
    [[ "$top" =~ ^node-v[0-9]+\.[0-9]+\.[0-9]+-[A-Za-z0-9._-]+$ ]] \
        || die "无法识别 Node 源码包名称（应类似 node-v26.15.1-linux-x64.tar.xz）：$tar_path"
    target="/usr/local/lib/nodejs/${top}"
    expected="$(printf '%s' "$top" | sed -E 's/^node-(v[0-9]+\.[0-9]+\.[0-9]+).*/\1/')"
    if [ -x "${target}/bin/node" ] && [ "$("${target}/bin/node" -v 2>/dev/null || true)" = "$expected" ]; then
        log "本地 Node ${expected} 已安装（${target}），跳过解压"
    else
        install -d -m 0755 -o root -g root /usr/local/lib/nodejs
        rm -rf "$target"
        tar -xJf "$tar_path" -C /usr/local/lib/nodejs
        [ -x "${target}/bin/node" ] || die "Node 源码包解压后缺少 bin/node：${target}"
    fi
    install -d -m 0755 -o root -g root /usr/local/bin
    ln -sfn "$target" /usr/local/lib/nodejs/node
    ln -sfn "${target}/bin/node" /usr/local/bin/node
    ln -sfn "${target}/bin/npm" /usr/local/bin/npm
    ln -sfn "${target}/bin/npx" /usr/local/bin/npx
    [ -e "${target}/bin/corepack" ] && ln -sfn "${target}/bin/corepack" /usr/local/bin/corepack
    hash -r
    CURRENT_NODE="$(/usr/local/bin/node -v)"
    NODE_MAJOR="$(printf '%s' "$CURRENT_NODE" | sed -E 's/^v([0-9]+).*/\1/')"
}

if [ -n "$NODE_TARBALL" ]; then
    log "使用本地 Node 源码包：$NODE_TARBALL"
    install_node_tarball "$NODE_TARBALL"
elif [[ "$NODE_MAJOR" =~ ^[0-9]+$ ]] && [ "$NODE_MAJOR" -ge "$NODE_MIN_MAJOR" ]; then
    log "已存在 Node $CURRENT_NODE（>= ${NODE_MIN_MAJOR}），跳过 NodeSource 安装"
else
    log "安装 Node.js ${NODE_LTS_MAJOR} LTS（NodeSource 仓库）"
    install -d -m 0755 /etc/apt/keyrings
    NODESOURCE_KEY="$(mktemp)"; TMP_FILES+=("$NODESOURCE_KEY")
    curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key -o "$NODESOURCE_KEY"
    gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg "$NODESOURCE_KEY"
    chmod 0644 /etc/apt/keyrings/nodesource.gpg
    printf 'deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_%s.x nodistro main\n' \
        "$NODE_LTS_MAJOR" > /etc/apt/sources.list.d/nodesource.list
    chmod 0644 /etc/apt/sources.list.d/nodesource.list
    apt-get "${APT_LOCK_OPT[@]}" update -y
    apt-get "${APT_LOCK_OPT[@]}" install -y --no-install-recommends nodejs
    hash -r
    CURRENT_NODE="$(node -v)"
    NODE_MAJOR="$(printf '%s' "$CURRENT_NODE" | sed -E 's/^v([0-9]+).*/\1/')"
    [[ "$NODE_MAJOR" =~ ^[0-9]+$ ]] && [ "$NODE_MAJOR" -ge "$NODE_MIN_MAJOR" ] || die "Node 安装失败：当前 $CURRENT_NODE"
fi
if [ -n "$NODE_TARBALL" ]; then
    NODE_BIN="/usr/local/bin/node"
else
    NODE_BIN="$(command -v node)"
fi
[[ "$NODE_BIN" = /* ]] || die "无法定位 node 绝对路径"
[ -x "$NODE_BIN" ] || die "node 不可执行：$NODE_BIN"
log "Node 路径：$NODE_BIN（$("$NODE_BIN" -v)）"

# ---------- 4. 账号、组与目录权限 ----------
log "创建/确认系统组与服务用户 tractor、部署用户 $DEPLOY_USER"
getent group tractor >/dev/null 2>&1 || groupadd --system tractor
if ! id -u tractor >/dev/null 2>&1; then
    useradd --system --home-dir "$REPO_DIR" --no-create-home --shell /usr/sbin/nologin --gid tractor tractor
else
    usermod -g tractor -d "$REPO_DIR" -s /usr/sbin/nologin tractor || warn "更新 tractor 用户属性失败（继续）"
fi

if ! id -u "$DEPLOY_USER" >/dev/null 2>&1; then
    useradd --create-home --shell /bin/bash "$DEPLOY_USER"
    warn "已新建普通用户 $DEPLOY_USER；请为其配置 SSH 公钥或密码后使用"
fi
DEPLOY_HOME="$(getent passwd "$DEPLOY_USER" | awk -F: '{print $6}')"
[ -n "$DEPLOY_HOME" ] || DEPLOY_HOME="/home/$DEPLOY_USER"
install -d -m 0755 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$DEPLOY_HOME" 2>/dev/null || true
if [ -z "$BACKUP_DIR" ]; then
    BACKUP_DIR="${DEPLOY_HOME}/tractor-poker-backups"
fi
normalize_abs_path "$BACKUP_DIR" "--backup-dir"; BACKUP_DIR="$TP_NORM_PATH"

install -d -m 0755 -o "$DEPLOY_USER" -g tractor "$REPO_DIR"
chown -R "$DEPLOY_USER":tractor "$REPO_DIR"
chmod -R u=rwX,go=rX "$REPO_DIR"
install -d -m 0755 -o root -g root /var/lib/tractor-poker
install -d -m 0750 -o tractor -g tractor "$DATA_DIR"
chown -R tractor:tractor "$DATA_DIR"
chmod -R u=rwX,g=rX,o= "$DATA_DIR"
install -d -m 0750 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$BACKUP_DIR"
install -d -m 0755 -o root -g root /etc/tractor-poker

# ---------- 5. swap ----------
log "配置 swap：$SWAP_FILE（${SWAP_MB}MB）"
if ! swapon --show=NAME --noheadings 2>/dev/null | grep -Fxq "$SWAP_FILE"; then
    TARGET_BYTES=$(( SWAP_MB * 1024 * 1024 ))
    if [ -f "$SWAP_FILE" ]; then
        CUR_BYTES="$(stat -c%s "$SWAP_FILE" 2>/dev/null || echo 0)"
        if [ "$CUR_BYTES" != "$TARGET_BYTES" ]; then
            warn "$SWAP_FILE 已存在但大小不符（$CUR_BYTES != $TARGET_BYTES），重新创建"
            rm -f "$SWAP_FILE"
        fi
    fi
    if [ ! -f "$SWAP_FILE" ]; then
        if ! fallocate -l "${SWAP_MB}M" "$SWAP_FILE" 2>/dev/null; then
            dd if=/dev/zero of="$SWAP_FILE" bs=1M count="$SWAP_MB" status=none
        fi
        chmod 0600 "$SWAP_FILE"
        mkswap "$SWAP_FILE" >/dev/null
    fi
    swapon "$SWAP_FILE"
else
    log "swap 已启用，跳过创建"
fi
if ! grep -qE "^${SWAP_FILE}[[:space:]]" /etc/fstab; then
    printf '%s none swap sw 0 0\n' "$SWAP_FILE" >> /etc/fstab
fi
cat > /etc/sysctl.d/99-tractor-poker.conf <<'EOF'
# tractor-poker: 2C2G ECS 降低换出倾向（仍保留 2G swap 兜底）
vm.swappiness=10
vm.vfs_cache_pressure=50
EOF
chmod 0644 /etc/sysctl.d/99-tractor-poker.conf
sysctl --system >/dev/null 2>&1 || warn "sysctl 应用失败，请手工执行 sysctl --system"

# ---------- 6. systemd 服务单元 ----------
log "写入 systemd 单元 /etc/systemd/system/${SERVICE_NAME}.service"
UNIT_TMP="$(mktemp)"; TMP_FILES+=("$UNIT_TMP")
cat > "$UNIT_TMP" <<EOF
[Unit]
Description=tractor-poker Node.js game server (2C2G hardened unit)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=tractor
Group=tractor
WorkingDirectory=${REPO_DIR}
ExecStart=${NODE_BIN} ${REPO_DIR}/server.js
Environment=NODE_ENV=production
Environment=HOST=${NODE_HOST}
Environment=PORT=${NODE_PORT}
Environment=SS_DATA=${DATA_DIR}
Environment=SS_BOT_DELAY_MS=420
Environment=SS_DECLARE_THINK_MS=15000
Environment=SS_PLAY_DELAY_MS=300
Environment=SS_TRICK_MS=2000
Environment=SS_ABSENT_GRACE_MS=8000
Environment=SS_HEARTBEAT_MS=25000
Restart=always
RestartSec=3
TimeoutStopSec=15
KillSignal=SIGTERM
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
RestrictRealtime=true
LockPersonality=true
ReadWritePaths=${DATA_DIR}

[Install]
WantedBy=multi-user.target
EOF
if [ -f "/etc/systemd/system/${SERVICE_NAME}.service" ] && cmp -s "$UNIT_TMP" "/etc/systemd/system/${SERVICE_NAME}.service"; then
    log "systemd 单元未变化"
else
    install -m 0644 -o root -g root "$UNIT_TMP" "/etc/systemd/system/${SERVICE_NAME}.service"
    UNIT_CHANGED=1
    systemctl daemon-reload
fi
systemctl enable "$SERVICE_NAME" >/dev/null 2>&1 || warn "systemctl enable ${SERVICE_NAME} 失败"
if [ -f "$REPO_DIR/server.js" ]; then
    if [ "$UNIT_CHANGED" -eq 1 ] && systemctl is-active --quiet "$SERVICE_NAME" 2>/dev/null; then
        systemctl restart "$SERVICE_NAME" || warn "服务重启失败，请查看 journalctl -u ${SERVICE_NAME}"
    elif ! systemctl is-active --quiet "$SERVICE_NAME" 2>/dev/null; then
        systemctl start "$SERVICE_NAME" || warn "服务启动失败（可能代码尚未同步完整），请在业务部署后由 ${DEPLOY_USER} 执行 ecs-user-deploy.sh"
    fi
fi

# ---------- 7. TLS 稳定目录（缺失时生成 30 天自签占位；不覆盖已有正式证书） ----------
ensure_cert_dir() {
    local dir="$1" cn="$2" hosts="$3" label="$4"
    local san
    san="$(tp_selfsigned_san "$SITE_MODE" "$hosts")"
    install -d -m 0755 -o root -g root "$(dirname "$dir")" 2>/dev/null || true
    install -d -m 0700 -o root -g root "$dir"
    if [ -s "$dir/fullchain.pem" ] && [ -s "$dir/privkey.pem" ]; then
        chmod 0700 "$dir"
        chmod 0600 "$dir/privkey.pem" 2>/dev/null || true
        chmod 0644 "$dir/fullchain.pem" 2>/dev/null || true
        local covered=0 pair_ok=1
        if command -v openssl >/dev/null 2>&1; then
            local san_out cert_pub key_pub
            san_out="$(openssl x509 -in "$dir/fullchain.pem" -noout -ext subjectAltName 2>/dev/null || true)"
            cert_pub="$(openssl x509 -in "$dir/fullchain.pem" -noout -pubkey 2>/dev/null || true)"
            key_pub="$(openssl pkey -in "$dir/privkey.pem" -outform PEM -pubout 2>/dev/null || true)"
            [ -n "$cert_pub" ] && [ "$cert_pub" = "$key_pub" ] || pair_ok=0
            covered=1
            local h
            for h in $hosts; do
                if tp_is_ipv4 "$h"; then
                    printf '%s' "$san_out" | grep -Fq "IP Address:${h}" || covered=0
                else
                    printf '%s' "$san_out" | grep -Fq "DNS:${h}" || covered=0
                fi
            done
        fi
        if [ "$pair_ok" -eq 0 ]; then
            if [ "$TLS_MODE" = "selfsigned" ]; then
                warn "${label}已有自签证书与私钥不匹配，重新生成：$dir"
                rm -f "$dir/fullchain.pem" "$dir/privkey.pem"
            else
                die "${label}证书与私钥不匹配或无法解析：$dir（请用 tls-cert.sh 修复后重试）"
            fi
        elif [ "$TLS_MODE" = "selfsigned" ] && [ "$covered" -eq 0 ]; then
            warn "${label}已有自签证书但 SAN 未覆盖当前主机，重新生成自签证书：$dir"
            rm -f "$dir/fullchain.pem" "$dir/privkey.pem"
        else
            [ "$covered" -eq 1 ] || warn "${label}已有证书的 SAN 可能未覆盖当前主机（${hosts}），请用 tls-cert.sh 更新或替换：$dir"
            log "复用已有${label}证书：$dir（请确认 SAN/通配符覆盖 ${hosts}）"
            return 0
        fi
    fi
    if [ -e "$dir/fullchain.pem" ] || [ -e "$dir/privkey.pem" ]; then
        die "${label}证书文件不完整（${dir} 下 fullchain.pem/privkey.pem 仅存在其一或为空）；为避免覆盖已有证书，请先补齐或删除后重跑"
    fi
    log "生成${label} 30 天自签占位证书：${dir}（CN=${cn}, SAN=${san}）"
    tp_ensure_selfsigned_cert "$dir" "$cn" "$san"
    CERT_GENERATED=1
}

log "准备 TLS 证书稳定目录（目录权限 700，私钥 600）"
if [ "$SITE_MODE" = "single" ]; then
    ensure_cert_dir "$PORTAL_CERT_DIR" "$PUBLIC_HOST" "$PUBLIC_HOST" "站点"
else
    if [ "$PORTAL_CERT_DIR" = "$GAME_CERT_DIR" ]; then
        ensure_cert_dir "$PORTAL_CERT_DIR" "$PORTAL_DOMAIN" "$PORTAL_HOSTS $GAME_DOMAIN" "共享 SAN "
    else
        ensure_cert_dir "$PORTAL_CERT_DIR" "$PORTAL_DOMAIN" "$PORTAL_HOSTS" "门户"
        ensure_cert_dir "$GAME_CERT_DIR" "$GAME_DOMAIN" "$GAME_DOMAIN" "游戏"
    fi
fi
if [ "$CERT_GENERATED" -eq 1 ]; then
    warn "当前至少有一个证书目录使用 30 天自签占位证书；正式环境请按 TLS_MODE=${TLS_MODE} 使用 dep/tls-cert.sh 签发/安装并严格验收"
fi

# ---------- 8. Nginx（可选源码编译 + 统一模板渲染，先备份） ----------
build_nginx_from_source() {
    local build_dir src_root configure_script jobs cfg_log make_log
    log "源码编译 Nginx ${NGINX_VERSION}（OpenSSL ${OPENSSL_VERSION}, PCRE2 ${PCRE2_VERSION}, zlib ${ZLIB_VERSION}），耗时较长请耐心等待"
    build_dir="$(mktemp -d "${TMPDIR:-/tmp}/tractor-poker-nginx-build.XXXXXX")"
    TMP_DIRS+=("$build_dir")
    tar -xzf "${SOURCE_DIR}/nginx-${NGINX_VERSION}.tar.gz" -C "$build_dir" || die "解压 Nginx 源码失败"
    tar -xzf "${SOURCE_DIR}/openssl-${OPENSSL_VERSION}.tar.gz" -C "$build_dir" || die "解压 OpenSSL 源码失败"
    tar -xzf "${SOURCE_DIR}/pcre2-${PCRE2_VERSION}.tar.gz" -C "$build_dir" || die "解压 PCRE2 源码失败"
    tar -xzf "${SOURCE_DIR}/zlib-${ZLIB_VERSION}.tar.gz" -C "$build_dir" || die "解压 zlib 源码失败"
    src_root="${build_dir}/nginx-${NGINX_VERSION}"
    if [ -x "${src_root}/configure" ]; then
        configure_script="./configure"
    elif [ -x "${src_root}/auto/configure" ]; then
        configure_script="./auto/configure"
    else
        die "找不到 Nginx configure（configure 或 auto/configure）：${src_root}"
    fi
    cfg_log="${build_dir}/configure.log"
    make_log="${build_dir}/make.log"
    jobs="$(nproc 2>/dev/null || echo 2)"
    [ "$jobs" -le 4 ] || jobs=4
    if ! (cd "$src_root" && "$configure_script" \
        --prefix=/usr/local/nginx \
        --sbin-path=/usr/sbin/nginx \
        --conf-path=/etc/nginx/nginx.conf \
        --pid-path=/run/nginx.pid \
        --lock-path=/run/lock/nginx.lock \
        --error-log-path=/var/log/nginx/error.log \
        --http-log-path=/var/log/nginx/access.log \
        --http-client-body-temp-path=/var/lib/nginx/body \
        --http-proxy-temp-path=/var/lib/nginx/proxy \
        --http-fastcgi-temp-path=/var/lib/nginx/fastcgi \
        --http-uwsgi-temp-path=/var/lib/nginx/uwsgi \
        --http-scgi-temp-path=/var/lib/nginx/scgi \
        --user=www-data --group=www-data \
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
        die "Nginx 源码 configure 失败（日志：$cfg_log）"
    fi
    if ! (cd "$src_root" && make -j"$jobs" >"$make_log" 2>&1); then
        tail -n 120 "$make_log" >&2 || true
        die "Nginx 源码 make 失败（日志：$make_log）"
    fi
    [ -x "${src_root}/objs/nginx" ] || die "源码编译未生成 ${src_root}/objs/nginx"
    if [ -e /usr/sbin/nginx ] && [ ! -e /usr/sbin/nginx.upstream-backup ]; then
        cp -a /usr/sbin/nginx /usr/sbin/nginx.upstream-backup
    fi
    install -m 0755 -o root -g root "${src_root}/objs/nginx" /usr/sbin/nginx.new
    mv -f /usr/sbin/nginx.new /usr/sbin/nginx
    NGINX_BINARY_CHANGED=1
    log "Nginx 源码编译安装完成：/usr/sbin/nginx（原发行版二进制备份为 /usr/sbin/nginx.upstream-backup）"
}

if [ -n "$SOURCE_DIR" ]; then
    current_nginx_v=""
    [ -x /usr/sbin/nginx ] && current_nginx_v="$(/usr/sbin/nginx -V 2>&1 || true)"
    if [ "$FORCE_NGINX_BUILD" -eq 0 ] \
        && [[ "$current_nginx_v" == *"nginx/${NGINX_VERSION}"* ]] \
        && [[ "$current_nginx_v" == *"built with OpenSSL ${OPENSSL_VERSION}"* ]]; then
        NGINX_BUILT_FROM_SOURCE=1
        log "已检测到源码编译版本 Nginx ${NGINX_VERSION}（OpenSSL ${OPENSSL_VERSION}），跳过编译（如需重建加 --force-nginx-build）"
    else
        build_nginx_from_source
        NGINX_BUILT_FROM_SOURCE=1
    fi
fi

# 运行目录与临时目录（兼容发行版与源码二进制）
install -d -m 0755 -o root -g root /var/lib/nginx /var/log/nginx /run /run/lock \
    /var/www/html /var/www/html/.well-known /var/www/html/.well-known/acme-challenge
for d in body client_body proxy fastcgi uwsgi scgi; do
    install -d -m 0700 -o www-data -g www-data "/var/lib/nginx/${d}"
done
install -d -m 0755 -o root -g root /etc/nginx

NGINX_VER="$(/usr/sbin/nginx -v 2>&1 | sed -n 's#.*nginx/\([0-9][0-9.]*\).*#\1#p' | head -n1)"
NGINX_HTTP2_STYLE="legacy"
if [ "$NGINX_BUILT_FROM_SOURCE" -eq 1 ]; then
    NGINX_HTTP2_STYLE="modern"
elif [ -n "$NGINX_VER" ]; then
    if [ "$(printf '%s\n' '1.25.1' "$NGINX_VER" | sort -V | head -n1)" = "1.25.1" ]; then
        NGINX_HTTP2_STYLE="modern"
    fi
fi

log "渲染 /etc/nginx/nginx.conf（统一模板 dep/nginx.conf.tmpl，http2=${NGINX_HTTP2_STYLE}）"
APP_DIR="$REPO_DIR"
NGINX_USER_DIRECTIVE="user www-data;"
ERROR_LOG="/var/log/nginx/error.log"
ACCESS_LOG="/var/log/nginx/access.log"
PID_FILE="/run/nginx.pid"
MIME_TYPES="/etc/nginx/mime.types"
[ -s "$MIME_TYPES" ] || die "缺少 ${MIME_TYPES}（应由 nginx 软件包提供）"
TMP_DIR="/var/lib/nginx"
ACME_ROOT="/var/www/html"
NGINX_TMP="$(mktemp)"; TMP_FILES+=("$NGINX_TMP")
tp_render_nginx "$NGINX_TMP" "$TP_NGINX_TEMPLATE"

# 渲染后的关键值自检
grep -Fq "${PORTAL_CERT_DIR}/fullchain.pem" "$NGINX_TMP" || die "Nginx 配置缺少门户证书路径"
grep -Fq "${GAME_CERT_DIR}/fullchain.pem" "$NGINX_TMP" || die "Nginx 配置缺少游戏证书路径"
if [ "$SITE_MODE" = "split" ]; then
    grep -Fq "server_name ${PORTAL_HOSTS};" "$NGINX_TMP" || die "Nginx 配置缺少门户 server_name"
    grep -Fq "server_name ${GAME_DOMAIN};" "$NGINX_TMP" || die "Nginx 配置缺少游戏 server_name"
    grep -Fq "return 302 https://${GAME_DOMAIN}$(tp_https_port_suffix "$HTTPS_PORT")/;" "$NGINX_TMP" || die "Nginx 配置缺少游戏入口跳转"
else
    grep -Fq "server_name ${PUBLIC_HOST};" "$NGINX_TMP" || die "Nginx 配置缺少 single server_name"
    grep -Fq "return 302 ${GAME_BASE_PATH};" "$NGINX_TMP" || die "Nginx 配置缺少 single 游戏挂载跳转"
fi
grep -Fq "alias ${REPO_DIR}/dep/welcome.html;" "$NGINX_TMP" || die "Nginx 配置缺少欢迎页路径"

if [ -f /etc/nginx/nginx.conf ] && ! cmp -s "$NGINX_TMP" /etc/nginx/nginx.conf; then
    NGINX_BACKUP_PATH="/etc/nginx/nginx.conf.bak.${STAMP}"
    cp -a /etc/nginx/nginx.conf "$NGINX_BACKUP_PATH"
    log "已备份原配置：${NGINX_BACKUP_PATH}"
fi
if [ ! -f /etc/nginx/nginx.conf ] || ! cmp -s "$NGINX_TMP" /etc/nginx/nginx.conf; then
    install -m 0644 -o root -g root "$NGINX_TMP" /etc/nginx/nginx.conf
    NGINX_CHANGED=1
fi
if ! /usr/sbin/nginx -t; then
    if [ -n "$NGINX_BACKUP_PATH" ] && [ -f "$NGINX_BACKUP_PATH" ]; then
        cp -a "$NGINX_BACKUP_PATH" /etc/nginx/nginx.conf
        warn "Nginx 配置校验失败，已恢复上一份配置：${NGINX_BACKUP_PATH}"
    fi
    die "Nginx 配置校验失败，请检查模板与证书路径"
fi
systemctl enable nginx >/dev/null 2>&1 || warn "systemctl enable nginx 失败"
NGINX_NEEDS_RESTART=0
if [ "$NGINX_BINARY_CHANGED" -eq 1 ]; then
    NGINX_NEEDS_RESTART=1
elif systemctl is-active --quiet nginx; then
    NGINX_MAIN_PID="$(systemctl show -p MainPID --value nginx 2>/dev/null || true)"
    if [[ "$NGINX_MAIN_PID" =~ ^[0-9]+$ ]] && [ "$NGINX_MAIN_PID" -gt 0 ]; then
        NGINX_RUNNING_EXE="$(readlink -f "/proc/${NGINX_MAIN_PID}/exe" 2>/dev/null || true)"
        NGINX_INSTALLED_EXE="$(readlink -f /usr/sbin/nginx 2>/dev/null || true)"
        if [ -n "$NGINX_INSTALLED_EXE" ] && [ "$NGINX_RUNNING_EXE" != "$NGINX_INSTALLED_EXE" ]; then
            NGINX_NEEDS_RESTART=1
            log "检测到运行中的 Nginx 不是当前二进制（pid=${NGINX_MAIN_PID}，exe=${NGINX_RUNNING_EXE:-未知}），将重启加载"
        fi
    fi
fi
if [ "$NGINX_NEEDS_RESTART" -eq 1 ]; then
    log "重启 Nginx 以加载当前二进制与配置"
    systemctl restart nginx || die "Nginx 重启失败，请检查 nginx -t 与 journalctl -u nginx"
elif systemctl is-active --quiet nginx; then
    if [ "$NGINX_CHANGED" -eq 1 ]; then
        systemctl reload nginx || die "Nginx reload 失败，请检查 nginx -t 与 journalctl -u nginx"
    else
        log "Nginx 配置未变化，跳过 reload"
    fi
else
    systemctl start nginx || die "Nginx 启动失败，请检查 nginx -t 与 journalctl -u nginx"
fi

# ---------- 9. journald 日志上限 ----------
log "配置 journald 日志上限"
install -d -m 0755 /etc/systemd/journald.conf.d
cat > /etc/systemd/journald.conf.d/tractor-poker.conf <<'EOF'
[Journal]
SystemMaxUse=200M
SystemKeepFree=1G
MaxRetentionSec=14day
EOF
chmod 0644 /etc/systemd/journald.conf.d/tractor-poker.conf
systemctl restart systemd-journald || warn "systemd-journald 重启失败，请手工检查"

# ---------- 10. 受限 sudoers（仅允许部署用户控制指定服务） ----------
log "写入受限 sudoers：/etc/sudoers.d/tractor-poker-deploy"
SYSTEMCTL_BIN="$(command -v systemctl || echo /usr/bin/systemctl)"
SUDOERS_TMP="$(mktemp)"; TMP_FILES+=("$SUDOERS_TMP")
cat > "$SUDOERS_TMP" <<EOF
# 仅允许部署用户启停/查看 ${SERVICE_NAME} 服务；不授予 shell、编辑或其它服务权限
Cmnd_Alias TRACTOR_POKER_SVC = ${SYSTEMCTL_BIN} start ${SERVICE_NAME}, ${SYSTEMCTL_BIN} restart ${SERVICE_NAME}, ${SYSTEMCTL_BIN} stop ${SERVICE_NAME}, ${SYSTEMCTL_BIN} status ${SERVICE_NAME}, ${SYSTEMCTL_BIN} is-active ${SERVICE_NAME}
${DEPLOY_USER} ALL=(root) NOPASSWD: TRACTOR_POKER_SVC
EOF
if command -v visudo >/dev/null 2>&1; then
    visudo -cf "$SUDOERS_TMP" >/dev/null || die "sudoers 语法校验失败"
fi
install -m 0440 -o root -g root "$SUDOERS_TMP" /etc/sudoers.d/tractor-poker-deploy

# ---------- 11. deploy.conf（新 schema，唯一配置来源） ----------
log "写入 /etc/tractor-poker/deploy.conf"
CONF_TMP="$(mktemp)"; TMP_FILES+=("$CONF_TMP")
cat > "$CONF_TMP" <<EOF
# 由 dep/ecs-root-setup.sh 生成；部署/证书脚本唯一配置来源，不含任何密钥。
DEPLOY_ENV='${DEPLOY_ENV}'
RUNTIME_MODE='system'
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
APP_DIR='${REPO_DIR}'
DATA_DIR='${DATA_DIR}'
SERVICE_NAME='${SERVICE_NAME}'
BACKUP_DIR='${BACKUP_DIR}'
SSL_DIR='${SSL_DIR}'
PORTAL_CERT_DIR='${PORTAL_CERT_DIR}'
GAME_CERT_DIR='${GAME_CERT_DIR}'
EMAIL='${EMAIL}'
DEPLOY_USER='${DEPLOY_USER}'
NGINX_TEMPLATE_SHA256='$(sha256sum "$TP_NGINX_TEMPLATE" | awk '{print $1}')'
EOF
if [ -f /etc/tractor-poker/deploy.conf ] && ! cmp -s "$CONF_TMP" /etc/tractor-poker/deploy.conf; then
    cp -a /etc/tractor-poker/deploy.conf "/etc/tractor-poker/deploy.conf.bak.${STAMP}"
    log "已备份旧配置：/etc/tractor-poker/deploy.conf.bak.${STAMP}"
fi
install -m 0644 -o root -g root "$CONF_TMP" /etc/tractor-poker/deploy.conf

# ---------- 12. 汇总与下一步 ----------
log "初始化完成"
if [ "$SITE_MODE" = "split" ]; then
    echo "  模式：env=${DEPLOY_ENV} runtime=system site=split tls=${TLS_MODE}"
    echo "  门户：${PORTAL_HOSTS} -> / 欢迎页；/play/poker -> https://${GAME_DOMAIN}$(tp_https_port_suffix "$HTTPS_PORT")/"
    echo "  游戏：https://${GAME_DOMAIN}$(tp_https_port_suffix "$HTTPS_PORT")/"
else
    echo "  模式：env=${DEPLOY_ENV} runtime=system site=single tls=${TLS_MODE}"
    echo "  主机：https://${PUBLIC_HOST}$(tp_https_port_suffix "$HTTPS_PORT")/ -> 欢迎页；/play/poker -> ${GAME_BASE_PATH}（游戏）"
    echo "  根 /api/ 已反代 Node 以兼容客户端绝对 API/WS 路径"
fi
echo "  端口：HTTP=${HTTP_PORT} HTTPS=${HTTPS_PORT} Node=${NODE_HOST}:${NODE_PORT}"
echo "  部署用户：${DEPLOY_USER}    代码目录：${REPO_DIR}    备份目录：${BACKUP_DIR}"
echo "  证书目录：portal=${PORTAL_CERT_DIR} game=${GAME_CERT_DIR}（权限 700，私钥 600）"
echo "  数据目录：${DATA_DIR}（tractor:tractor 0750，仅服务可写）"
echo "  Node：${NODE_BIN} $("$NODE_BIN" -v)"
echo "  systemd：${SERVICE_NAME}.service（User=tractor, HOST=${NODE_HOST}, PORT=${NODE_PORT}, MemoryHigh=768M, MemoryMax=1024M）"
echo "  sudoers：${DEPLOY_USER} 仅可 systemctl start/restart/stop/status/is-active ${SERVICE_NAME}"
if [ "$NGINX_BUILT_FROM_SOURCE" -eq 1 ]; then
    echo "  Nginx：源码编译 ${NGINX_VERSION}（OpenSSL ${OPENSSL_VERSION}, PCRE2 ${PCRE2_VERSION}, zlib ${ZLIB_VERSION}），二进制 /usr/sbin/nginx"
else
    echo "  Nginx：$(/usr/sbin/nginx -v 2>&1)（发行版包；如需源码基线请传 --source-dir）"
fi
if [ -n "$NGINX_BACKUP_PATH" ]; then
    echo "  Nginx 配置备份：${NGINX_BACKUP_PATH}"
else
    echo "  Nginx 配置备份：无（配置未变化或首次生成）"
fi
if [ "$CERT_GENERATED" -eq 1 ] || [ "$TLS_MODE" != "selfsigned" ]; then
    echo "  证书管理（root 执行 dep/tls-cert.sh，不使用 certbot --nginx 自动改配置）："
    if [ "$SITE_MODE" = "split" ]; then
        if [ "$PORTAL_CERT_DIR" = "$GAME_CERT_DIR" ]; then
            echo "    共享 SAN 证书需一起维护域名：${PORTAL_HOSTS} ${GAME_DOMAIN}"
        else
            echo "    门户证书域名：${PORTAL_HOSTS} -> ${PORTAL_CERT_DIR}"
            echo "    游戏证书域名：${GAME_DOMAIN} -> ${GAME_CERT_DIR}"
        fi
    else
        echo "    站点证书域名：${PUBLIC_HOST} -> ${PORTAL_CERT_DIR}"
    fi
    echo "    签发示例（root，自动按 deploy.conf 处理全部证书目标）：sudo bash dep/tls-cert.sh issue --email <邮箱>"
    echo "    证书更新后 tls-cert.sh 会校验 SAN/私钥、原子更新稳定目录，并在 nginx -t 失败时回滚。"
fi
cat <<EOF

【云安全组 / 系统访问控制】
  - 入方向仅放行 TCP ${HTTP_PORT}、${HTTPS_PORT} 与受限来源 IP 的 SSH。
  - 禁止对公网放行 ${NODE_PORT}（Node 只监听 ${NODE_HOST}，由本机 Nginx 反向代理）。
  - 本脚本未启用 ufw，避免误断 SSH；如需系统防火墙请在确认 SSH 放行后手工配置。

【下一步（切换为普通用户 ${DEPLOY_USER} 发布，不要用 root 发布业务代码）】
  1) 上传/更新发布包到部署用户目录（例如 ~/tractor-poker-src）。
  2) 低权部署/备份/重启/探活（日常仅使用受限 sudo systemctl，不需要 root 密码）：
       sudo -iu ${DEPLOY_USER}
       bash ~/tractor-poker-src/dep/ecs-user-deploy.sh --source ~/tractor-poker-src
  3) 上线验收：
       bash ~/tractor-poker-src/dep/ecs-user-deploy.sh --check-public
EOF
