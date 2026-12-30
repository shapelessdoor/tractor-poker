#!/usr/bin/env bash
# ============================================================
# tractor-poker 操作机侧部署驱动（在操作机执行）
# 操作机：校验本地发布包/源码包、上传、按 env/runtime/site/tls 分派远端流程、验收
# 目标机：
#   RUNTIME_MODE=system：root 首次初始化/配置变更（ecs-root-setup.sh）
#                         + 普通用户日常发布（ecs-user-deploy.sh）
#   RUNTIME_MODE=user  ：普通用户全流程（ecs-only-user-deploy.sh），绝不触发 root/sudo
#
# 前置要求：先运行 dep/local-user-source.sh 准备源码目录与 source-manifest.env；
# 本脚本从清单读取并校验六个源码包的版本、文件名与 SHA-256，再把同一清单传到目标机，
# 由目标机脚本读取相同版本，避免“本地验证 A 版本、远端构建 B 版本”。
#
# 说明：
#   - 不要在仓库/脚本中硬编码真实内网 IP；通过 --host/--public-host/--portal-domain/--game-domain 传入。
#   - 默认 SSH 用户为 ecs-user；system 模式 root 初始化通过 SSH 用户登录后 su/sudo 提权。
#   - SSH 支持密钥（--ssh-key/-i/SSH_KEY），或交互输入私钥路径；非交互可用环境变量
#     REMOTE_PASS、REMOTE_ROOT_PASS（不要写入脚本/仓库/命令历史）。
#   - 旧 --domain 兼容分支已移除；必须显式选择 --site-mode single|split。
# ============================================================
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
TP_LOG_NAME="local-user-deploy"
# shellcheck source=lib/common.sh
. "$SCRIPT_DIR/lib/common.sh"
# shellcheck source=lib/source.sh
. "$SCRIPT_DIR/lib/source.sh"
# shellcheck source=lib/verify.sh
. "$SCRIPT_DIR/lib/verify.sh"
TP_NGINX_TEMPLATE="$SCRIPT_DIR/nginx.conf.tmpl"

NGINX_VERSION=""
OPENSSL_VERSION=""
PCRE2_VERSION=""
ZLIB_VERSION=""
NODE_VERSION=""
SOURCE_FILES=()
NODE_TARBALL_NAME=""

HOST="${REMOTE_HOST:-}"
REMOTE_USER="${REMOTE_USER:-ecs-user}"
REMOTE_HOME="${REMOTE_HOME:-}"
REMOTE_SOURCE_DIR="${REMOTE_SOURCE_DIR:-}"
REMOTE_APP_SRC_DIR="${REMOTE_APP_SRC_DIR:-}"
REMOTE_WORK_DIR="${REMOTE_WORK_DIR:-}"
SSH_PORT="${SSH_PORT:-22}"
SOURCE_DIR="${SOURCE_DIR:-}"

DEPLOY_ENV="${DEPLOY_ENV:-production}"
RUNTIME_MODE="${RUNTIME_MODE:-${PRIV_MODE:-system}}"
SITE_MODE="${SITE_MODE:-}"
TLS_MODE_IN="${TLS_MODE:-}"
PUBLIC_HOST_IN="${PUBLIC_HOST:-}"
PORTAL_DOMAIN_IN="${PORTAL_DOMAIN:-}"
GAME_DOMAIN_IN="${GAME_DOMAIN:-}"
GAME_BASE_PATH_IN="${GAME_BASE_PATH:-}"
EMAIL="${EMAIL:-}"
HTTP_PORT_IN="${HTTP_PORT:-}"
HTTPS_PORT_IN="${HTTPS_PORT:-}"
NODE_HOST_IN="${NODE_HOST:-}"
NODE_PORT_IN="${NODE_PORT:-}"
ALLOW_SELFSIGNED="${ALLOW_SELFSIGNED:-0}"

REMOTE_REPO_DIR="${REMOTE_REPO_DIR:-/opt/tractor-poker}"
REMOTE_DATA_DIR="${REMOTE_DATA_DIR:-/var/lib/tractor-poker/data}"
REMOTE_SERVICE_NAME="${REMOTE_SERVICE_NAME:-tractor-poker}"
REMOTE_BACKUP_DIR_IN="${REMOTE_BACKUP_DIR:-}"
REMOTE_SSL_DIR_IN="${REMOTE_SSL_DIR:-}"
REMOTE_PORTAL_CERT_DIR_IN="${REMOTE_PORTAL_CERT_DIR:-}"
REMOTE_GAME_CERT_DIR_IN="${REMOTE_GAME_CERT_DIR:-}"

if [ -n "${ROOT_METHOD:-}" ]; then
    ROOT_METHOD_EXPLICIT=1
else
    ROOT_METHOD_EXPLICIT=0
fi
ROOT_METHOD="${ROOT_METHOD:-su}"
ROOT_SUDO_NOPASSWD=0
SSH_KEY="${SSH_KEY:-}"
REMOTE_PASS="${REMOTE_PASS:-}"
REMOTE_ROOT_PASS="${REMOTE_ROOT_PASS:-}"
TLS_VERIFY="${TLS_VERIFY:-}"
FORCE_NGINX_BUILD=0
RECONFIGURE=0
DRY_RUN=0
SKIP_VERIFY=0
NO_BACKUP_FLAG=0
SKIP_RESTART_FLAG=0
ROLLBACK_ARG=""
ROOT_TIMEOUT="${ROOT_TIMEOUT:-5400}"
SSH_HOST_KEY_CHECKING="${SSH_HOST_KEY_CHECKING:-accept-new}"
OPT_REPO_DIR=0
OPT_DATA_DIR=0
OPT_BACKUP_DIR=0
OPT_SSL_DIR=0
OPT_CERT_DIR=0
OPT_SERVICE_NAME=0

TMP_DIR=""
SSH_CONTROL_PATH=""
ASKPASS_SCRIPT=""
SSH_COMMON_OPTS=()
CONFIG_LOADED=0
ROOT_SETUP_SKIPPED=0
EXPECTED_TEMPLATE_SHA256=""
CONF_KEYS=(
    DEPLOY_ENV RUNTIME_MODE SITE_MODE TLS_MODE
    PORTAL_DOMAIN PORTAL_HOSTS GAME_DOMAIN PUBLIC_HOSTS PUBLIC_HOST
    GAME_BASE_PATH HTTP_PORT HTTPS_PORT NODE_HOST NODE_PORT
    APP_DIR DATA_DIR SERVICE_NAME BACKUP_DIR SSL_DIR PORTAL_CERT_DIR GAME_CERT_DIR
    EMAIL DEPLOY_USER NGINX_TEMPLATE_SHA256
)

q() { printf '%q' "$1"; }

usage() {
    cat <<'EOF'
用法（在操作机执行）：
  前置：先运行 bash dep/local-user-source.sh --env <production|test> --version <initial|latest-stable>
  bash dep/local-user-deploy.sh --host <目标机> --env <production|test> \
       --priv-mode <system|user> --site-mode <single|split> --tls-mode <selfsigned|letsencrypt|manual> [选项]

必选：
  --host <IP或域名>              目标机地址（示例：<TEST_HOST>、203.0.113.10）
  --env <production|test>        环境，默认 production
  --priv-mode <system|user>      权限/运行形态（别名 --runtime-mode），默认 system
  --site-mode <single|split>     站点拓扑（必须显式指定）
  --tls-mode <selfsigned|letsencrypt|manual>
                                 默认：test=selfsigned；production-system=letsencrypt；production-user=manual
                                 （production 使用 selfsigned 必须显式 --allow-selfsigned；user 模式禁止 letsencrypt）

拓扑主机：
  --public-host <主机>           single 模式唯一公开主机（production 必须域名；test 可用 IP）
  --portal-domain <域名>         split 门户主域名（自动包含 apex 与 www.apex）
  --game-domain <域名>           split 游戏子域名
  --game-base-path <路径>        single 游戏挂载，默认 /poker/

常用选项：
  --user <SSH用户>               SSH/发布用户，默认 ecs-user（禁止 root）
  --ssh-port <端口>              SSH 端口，默认 22
  --ssh-key <私钥路径>           SSH 私钥（也可 -i 或环境变量 SSH_KEY）
  --source-dir <目录>            已由 local-user-source.sh 准备的源码目录（含 source-manifest.env）；
                                 默认 test=仓库上一级 source/，production=仓库上一级 source-production/
  --remote-home <目录>           目标机部署用户家目录，默认 /home/<user>
  --remote-source-dir <目录>     目标机源码包目录，默认 <家目录>/source
  --remote-app-src-dir <目录>    目标机代码源目录，默认 <家目录>/tractor-poker-src
  --repo-dir <绝对路径>          system 模式代码目录，默认 /opt/tractor-poker
  --data-dir <绝对路径>          system 模式数据目录，默认 /var/lib/tractor-poker/data
  --service-name <名称>          system 模式 systemd 服务名，默认 tractor-poker
  --backup-dir <绝对路径>        system 模式备份目录（默认 <家目录>/tractor-poker-backups；user 禁止自定义）
  --ssl-dir <绝对路径>           system 模式证书根目录（默认 /etc/nginx/ssl/<主机>；user 禁止自定义）
  --portal-cert-dir <绝对路径>   system 模式 split 门户证书目录（默认同 --ssl-dir）
  --game-cert-dir <绝对路径>     system 模式 split 游戏证书目录（默认同 --ssl-dir，即共享 SAN 证书）
  --email <邮箱>                 证书联系人（供 dep/tls-cert.sh 使用）
  --allow-selfsigned             production 调试时显式允许自签证书（正式验收禁止）
  --http-port/--https-port <端口>
  --node-host <主机> / --node-port <端口>
                                 端口默认：system 80/443/8080；user 8080/8443/18080
  --root-method <su|sudo>        system 模式 root 初始化提权方式，默认 su；
                                 未显式指定且检测到免密 sudo 时自动改用 sudo
  --reconfigure                 system 模式强制重跑 root 初始化（即使 deploy.conf 匹配）
  --force-nginx-build           强制源码重新编译 Nginx
  --rollback <远端备份包>        代码回滚（system 用 BACKUP_DIR/code-*.tar.gz；user 用运行时 backups/code-*.tar.gz）
  --no-backup                   传给目标脚本：本次不备份当前代码
  --skip-restart                传给目标脚本：仅同步与语法检查，不重启/不探活
  --verify-tls                  操作机验收严格校验证书（production 默认）
  --insecure                    操作机验收允许自签/不校验证书（test 默认；production 仅调试）
  --skip-verify                 跳过操作机侧服务版本/HTTP 验收
  --dry-run                     仅校验参数与本地文件、打印计划，不连接目标机
  --help, -h                    显示本帮助

环境变量：
  REMOTE_HOST / REMOTE_USER / REMOTE_HOME / SSH_PORT / SSH_KEY / SOURCE_DIR
  DEPLOY_ENV / RUNTIME_MODE / PRIV_MODE / SITE_MODE / TLS_MODE / PUBLIC_HOST / PORTAL_DOMAIN / GAME_DOMAIN
  HTTP_PORT / HTTPS_PORT / NODE_HOST / NODE_PORT / EMAIL / ALLOW_SELFSIGNED
  REMOTE_PASS / REMOTE_ROOT_PASS / TLS_VERIFY / ROOT_TIMEOUT / SSH_HOST_KEY_CHECKING

示例：
  # 测试机 system + single + 自签 IP（example RFC5737）
  bash dep/local-user-deploy.sh --host 203.0.113.10 --env test --priv-mode system \
    --site-mode single --public-host 203.0.113.10 --tls-mode selfsigned --ssh-key /path/test.pem

  # 测试机 user + split + 自签测试域名（操作机 curl --resolve 到 --host）
  bash dep/local-user-deploy.sh --host 203.0.113.10 --env test --priv-mode user \
    --site-mode split --portal-domain example.test --game-domain poker.example.test \
    --tls-mode selfsigned --ssh-key /path/test.pem

  # 生产机 system + split + Let's Encrypt（root 仅首次/配置变更执行；后续仅普通用户发布）
  bash dep/local-user-deploy.sh --host 203.0.113.20 --env production --priv-mode system \
    --site-mode split --portal-domain example.com --game-domain poker.example.com \
    --tls-mode letsencrypt --email ops@example.com --verify-tls

  # 生产机 user + single + manual 证书（全程普通用户）
  bash dep/local-user-deploy.sh --host 203.0.113.30 --env production --priv-mode user \
    --site-mode single --public-host poker.example.com --tls-mode manual --verify-tls
EOF
}

parse_args() {
    while [ $# -gt 0 ]; do
        case "$1" in
            --host)                 [ $# -ge 2 ] || die "--host 缺少参数"; HOST="$2"; shift 2 ;;
            --host=*)               HOST="${1#*=}"; shift ;;
            --env|--deploy-env)     [ $# -ge 2 ] || die "$1 缺少参数"; DEPLOY_ENV="$2"; shift 2 ;;
            --env=*|--deploy-env=*) DEPLOY_ENV="${1#*=}"; shift ;;
            --priv-mode|--runtime-mode) [ $# -ge 2 ] || die "$1 缺少参数"; RUNTIME_MODE="$2"; shift 2 ;;
            --priv-mode=*|--runtime-mode=*) RUNTIME_MODE="${1#*=}"; shift ;;
            --site-mode)            [ $# -ge 2 ] || die "--site-mode 缺少参数"; SITE_MODE="$2"; shift 2 ;;
            --site-mode=*)          SITE_MODE="${1#*=}"; shift ;;
            --tls-mode)             [ $# -ge 2 ] || die "--tls-mode 缺少参数"; TLS_MODE_IN="$2"; shift 2 ;;
            --tls-mode=*)           TLS_MODE_IN="${1#*=}"; shift ;;
            --public-host)          [ $# -ge 2 ] || die "--public-host 缺少参数"; PUBLIC_HOST_IN="$2"; shift 2 ;;
            --public-host=*)        PUBLIC_HOST_IN="${1#*=}"; shift ;;
            --portal-domain)        [ $# -ge 2 ] || die "--portal-domain 缺少参数"; PORTAL_DOMAIN_IN="$2"; shift 2 ;;
            --portal-domain=*)      PORTAL_DOMAIN_IN="${1#*=}"; shift ;;
            --game-domain)          [ $# -ge 2 ] || die "--game-domain 缺少参数"; GAME_DOMAIN_IN="$2"; shift 2 ;;
            --game-domain=*)        GAME_DOMAIN_IN="${1#*=}"; shift ;;
            --game-base-path)       [ $# -ge 2 ] || die "--game-base-path 缺少参数"; GAME_BASE_PATH_IN="$2"; shift 2 ;;
            --game-base-path=*)     GAME_BASE_PATH_IN="${1#*=}"; shift ;;
            --allow-selfsigned)     ALLOW_SELFSIGNED=1; shift ;;
            --email)                [ $# -ge 2 ] || die "--email 缺少参数"; EMAIL="$2"; shift 2 ;;
            --email=*)              EMAIL="${1#*=}"; shift ;;
            --http-port)            [ $# -ge 2 ] || die "--http-port 缺少参数"; HTTP_PORT_IN="$2"; shift 2 ;;
            --http-port=*)          HTTP_PORT_IN="${1#*=}"; shift ;;
            --https-port)           [ $# -ge 2 ] || die "--https-port 缺少参数"; HTTPS_PORT_IN="$2"; shift 2 ;;
            --https-port=*)         HTTPS_PORT_IN="${1#*=}"; shift ;;
            --node-host)            [ $# -ge 2 ] || die "--node-host 缺少参数"; NODE_HOST_IN="$2"; shift 2 ;;
            --node-host=*)          NODE_HOST_IN="${1#*=}"; shift ;;
            --node-port)            [ $# -ge 2 ] || die "--node-port 缺少参数"; NODE_PORT_IN="$2"; shift 2 ;;
            --node-port=*)          NODE_PORT_IN="${1#*=}"; shift ;;
            --user)                 [ $# -ge 2 ] || die "--user 缺少参数"; REMOTE_USER="$2"; shift 2 ;;
            --user=*)               REMOTE_USER="${1#*=}"; shift ;;
            --ssh-port)             [ $# -ge 2 ] || die "--ssh-port 缺少参数"; SSH_PORT="$2"; shift 2 ;;
            --ssh-port=*)           SSH_PORT="${1#*=}"; shift ;;
            --ssh-key)              [ $# -ge 2 ] || die "--ssh-key 缺少参数"; SSH_KEY="$2"; shift 2 ;;
            --ssh-key=*)            SSH_KEY="${1#*=}"; shift ;;
            -i)                     [ $# -ge 2 ] || die "-i 缺少私钥路径"; SSH_KEY="$2"; shift 2 ;;
            --source-dir)           [ $# -ge 2 ] || die "--source-dir 缺少参数"; SOURCE_DIR="$2"; shift 2 ;;
            --source-dir=*)         SOURCE_DIR="${1#*=}"; shift ;;
            --remote-home)          [ $# -ge 2 ] || die "--remote-home 缺少参数"; REMOTE_HOME="$2"; shift 2 ;;
            --remote-home=*)        REMOTE_HOME="${1#*=}"; shift ;;
            --remote-source-dir)    [ $# -ge 2 ] || die "--remote-source-dir 缺少参数"; REMOTE_SOURCE_DIR="$2"; shift 2 ;;
            --remote-source-dir=*)  REMOTE_SOURCE_DIR="${1#*=}"; shift ;;
            --remote-app-src-dir)   [ $# -ge 2 ] || die "--remote-app-src-dir 缺少参数"; REMOTE_APP_SRC_DIR="$2"; shift 2 ;;
            --remote-app-src-dir=*) REMOTE_APP_SRC_DIR="${1#*=}"; shift ;;
            --remote-work-dir)      [ $# -ge 2 ] || die "--remote-work-dir 缺少参数"; REMOTE_WORK_DIR="$2"; shift 2 ;;
            --remote-work-dir=*)    REMOTE_WORK_DIR="${1#*=}"; shift ;;
            --repo-dir)             [ $# -ge 2 ] || die "--repo-dir 缺少参数"; REMOTE_REPO_DIR="$2"; OPT_REPO_DIR=1; shift 2 ;;
            --repo-dir=*)           REMOTE_REPO_DIR="${1#*=}"; OPT_REPO_DIR=1; shift ;;
            --data-dir)             [ $# -ge 2 ] || die "--data-dir 缺少参数"; REMOTE_DATA_DIR="$2"; OPT_DATA_DIR=1; shift 2 ;;
            --data-dir=*)           REMOTE_DATA_DIR="${1#*=}"; OPT_DATA_DIR=1; shift ;;
            --service-name)         [ $# -ge 2 ] || die "--service-name 缺少参数"; REMOTE_SERVICE_NAME="$2"; OPT_SERVICE_NAME=1; shift 2 ;;
            --service-name=*)       REMOTE_SERVICE_NAME="${1#*=}"; OPT_SERVICE_NAME=1; shift ;;
            --backup-dir)           [ $# -ge 2 ] || die "--backup-dir 缺少参数"; REMOTE_BACKUP_DIR_IN="$2"; OPT_BACKUP_DIR=1; shift 2 ;;
            --backup-dir=*)         REMOTE_BACKUP_DIR_IN="${1#*=}"; OPT_BACKUP_DIR=1; shift ;;
            --ssl-dir)              [ $# -ge 2 ] || die "--ssl-dir 缺少参数"; REMOTE_SSL_DIR_IN="$2"; OPT_SSL_DIR=1; shift 2 ;;
            --ssl-dir=*)            REMOTE_SSL_DIR_IN="${1#*=}"; OPT_SSL_DIR=1; shift ;;
            --portal-cert-dir)      [ $# -ge 2 ] || die "--portal-cert-dir 缺少参数"; REMOTE_PORTAL_CERT_DIR_IN="$2"; OPT_CERT_DIR=1; shift 2 ;;
            --portal-cert-dir=*)    REMOTE_PORTAL_CERT_DIR_IN="${1#*=}"; OPT_CERT_DIR=1; shift ;;
            --game-cert-dir)        [ $# -ge 2 ] || die "--game-cert-dir 缺少参数"; REMOTE_GAME_CERT_DIR_IN="$2"; OPT_CERT_DIR=1; shift 2 ;;
            --game-cert-dir=*)      REMOTE_GAME_CERT_DIR_IN="${1#*=}"; OPT_CERT_DIR=1; shift ;;
            --root-method)          [ $# -ge 2 ] || die "--root-method 缺少参数"; ROOT_METHOD="$2"; ROOT_METHOD_EXPLICIT=1; shift 2 ;;
            --root-method=*)        ROOT_METHOD="${1#*=}"; ROOT_METHOD_EXPLICIT=1; shift ;;
            --reconfigure)          RECONFIGURE=1; shift ;;
            --force-nginx-build)    FORCE_NGINX_BUILD=1; shift ;;
            --rollback)             [ $# -ge 2 ] || die "--rollback 缺少参数"; ROLLBACK_ARG="$2"; shift 2 ;;
            --rollback=*)           ROLLBACK_ARG="${1#*=}"; shift ;;
            --no-backup)            NO_BACKUP_FLAG=1; shift ;;
            --skip-restart)         SKIP_RESTART_FLAG=1; shift ;;
            --verify-tls)           TLS_VERIFY=1; shift ;;
            --insecure|--no-verify-tls) TLS_VERIFY=0; shift ;;
            --skip-verify)          SKIP_VERIFY=1; shift ;;
            --dry-run)              DRY_RUN=1; shift ;;
            --domain|--domain=*)    die "旧 --domain 已移除；请使用 --site-mode single --public-host <主机>，或 split 的 --portal-domain/--game-domain" ;;
            --help|-h)              usage; exit 0 ;;
            *)                      die "未知参数：$1（--help 查看用法）" ;;
        esac
    done
}

resolve_ssh_key() {
    local input="$1" p dir base perm first last
    p="$input"
    p="${p%$'\r'}"
    p="${p#"${p%%[![:space:]]*}"}"
    p="${p%"${p##*[![:space:]]}"}"
    if [ "${#p}" -ge 2 ]; then
        first="${p:0:1}"
        last="${p: -1}"
        if { [ "$first" = '"' ] || [ "$first" = "'" ]; } && [ "$last" = "$first" ]; then
            p="${p:1:${#p}-2}"
        fi
    fi
    [ -n "$p" ] || die "SSH 私钥路径为空"
    case "$p" in
        "~") p="$HOME" ;;
        "~/"*) p="${HOME}/${p#\~/}" ;;
    esac
    [ -e "$p" ] || die "找不到 SSH 私钥：${input}（支持 ~/aliyunecs.pem 或绝对/相对路径）"
    [ -f "$p" ] || die "SSH 私钥路径不是普通文件：${p}"
    [ -r "$p" ] || die "SSH 私钥不可读：${p}"
    dir="$(cd -P "$(dirname "$p")" && pwd)" || die "无法解析 SSH 私钥目录：${p}"
    base="$(basename "$p")"
    p="${dir}/${base}"
    perm="$(stat -c '%a' "$p" 2>/dev/null || true)"
    if [[ "$perm" =~ ^[0-7]+$ ]] && (( (8#$perm & 8#077) != 0 )); then
        die "SSH 私钥权限过于宽松（当前 ${perm}）：请先执行 chmod 600 ${p} 后重试"
    fi
    SSH_KEY="$p"
}

prompt_for_ssh_key() {
    [ -z "$SSH_KEY" ] || return 0
    [ -z "$REMOTE_PASS" ] || return 0
    [ -t 0 ] || return 0
    local input
    printf '\n[%s] SSH 登录方式：\n' "$TP_LOG_NAME"
    printf '  - 输入私钥路径（如 aliyunecs.pem 或 ~/aliyunecs.pem），使用 ssh -i 免 SSH 密码登录\n'
    printf '  - 直接回车：使用默认 SSH 密钥/密码登录\n'
    printf 'SSH 私钥路径（可留空）：'
    IFS= read -r input || true
    input="${input%$'\r'}"
    input="${input#"${input%%[![:space:]]*}"}"
    input="${input%"${input##*[![:space:]]}"}"
    if [ -n "$input" ]; then
        resolve_ssh_key "$input"
        log "已选择 SSH 私钥登录：${SSH_KEY}"
    fi
}

remote_path_ok() {
    local p="$1" desc="$2"
    [[ "$p" == /* ]] || die "${desc}必须是绝对路径：$p"
    [[ "$p" =~ ^/[A-Za-z0-9._/-]+$ ]] || die "${desc}只允许字母数字与 _./-：$p"
    case "$p" in
        *"/../"*|*"/.."|*"/./"*|*"/."|*"//"*) die "${desc}不能包含 ..、. 或重复斜杠：$p" ;;
    esac
    [ "$p" != "/" ] || die "${desc}不能是 /"
}

compute_target_paths() {
    local target
    target="${PUBLIC_HOST:-$PORTAL_DOMAIN}"
    if [ "$RUNTIME_MODE" = "system" ]; then
        APP_DIR="$REMOTE_REPO_DIR"
        DATA_DIR="$REMOTE_DATA_DIR"
        SERVICE_NAME="$REMOTE_SERVICE_NAME"
        if [ -n "$REMOTE_BACKUP_DIR_IN" ]; then BACKUP_DIR="$REMOTE_BACKUP_DIR_IN"; else BACKUP_DIR="${REMOTE_HOME}/tractor-poker-backups"; fi
        if [ -n "$REMOTE_SSL_DIR_IN" ]; then SSL_DIR="$REMOTE_SSL_DIR_IN"; else SSL_DIR="/etc/nginx/ssl/${target}"; fi
        PORTAL_CERT_DIR="${REMOTE_PORTAL_CERT_DIR_IN:-$SSL_DIR}"
        GAME_CERT_DIR="${REMOTE_GAME_CERT_DIR_IN:-$SSL_DIR}"
    else
        RUNTIME_ROOT="${REMOTE_HOME}/tractor-poker-runtime"
        APP_DIR="${RUNTIME_ROOT}/app"
        DATA_DIR="${RUNTIME_ROOT}/data"
        SERVICE_NAME="tractor-poker"
        BACKUP_DIR="${RUNTIME_ROOT}/backups"
        SSL_DIR="${RUNTIME_ROOT}/ssl/${target}"
        PORTAL_CERT_DIR="$SSL_DIR"
        GAME_CERT_DIR="$SSL_DIR"
    fi
    DEPLOY_USER="$REMOTE_USER"
}

validate_inputs() {
    [ -n "$HOST" ] || die "必须指定 --host（示例 --host 203.0.113.10），不要把真实 IP 写死在脚本中"
    case "$HOST" in
        -*|*[!A-Za-z0-9.:-]*) die "--host 格式非法：$HOST" ;;
    esac
    DEPLOY_ENV="$(printf '%s' "$DEPLOY_ENV" | tr '[:upper:]' '[:lower:]')"
    RUNTIME_MODE="$(printf '%s' "$RUNTIME_MODE" | tr '[:upper:]' '[:lower:]')"
    SITE_MODE="$(printf '%s' "$SITE_MODE" | tr '[:upper:]' '[:lower:]')"
    case "$DEPLOY_ENV" in production|test) ;; *) die "--env 仅支持 production 或 test：$DEPLOY_ENV" ;; esac
    case "$RUNTIME_MODE" in system|user) ;; *) die "--priv-mode/--runtime-mode 仅支持 system 或 user：$RUNTIME_MODE" ;; esac
    if [ -z "$SOURCE_DIR" ]; then
        if [ "$DEPLOY_ENV" = "production" ]; then
            SOURCE_DIR="$(cd "$REPO_ROOT/.." && pwd)/source-production"
        else
            SOURCE_DIR="$(cd "$REPO_ROOT/.." && pwd)/source"
        fi
    fi
    [ -n "$SITE_MODE" ] || die "必须显式指定 --site-mode single 或 split"
    case "$SITE_MODE" in single|split) ;; *) die "--site-mode 仅支持 single 或 split：$SITE_MODE" ;; esac

    [[ "$REMOTE_USER" =~ ^[a-z_][a-z0-9_-]*$ ]] || die "--user 仅允许小写字母、数字、下划线与连字符"
    [ "$REMOTE_USER" != "root" ] || die "部署 SSH 用户不能是 root；请使用普通用户（默认 ecs-user）"
    [[ "$SSH_PORT" =~ ^[0-9]+$ ]] && [ "$SSH_PORT" -ge 1 ] && [ "$SSH_PORT" -le 65535 ] || die "--ssh-port 非法：$SSH_PORT"
    [ "$ALLOW_SELFSIGNED" = "0" ] || [ "$ALLOW_SELFSIGNED" = "1" ] || die "ALLOW_SELFSIGNED 仅支持 0 或 1"
    [ -n "$REMOTE_HOME" ] || REMOTE_HOME="/home/${REMOTE_USER}"
    [ -n "$REMOTE_SOURCE_DIR" ] || REMOTE_SOURCE_DIR="${REMOTE_HOME}/source"
    [ -n "$REMOTE_APP_SRC_DIR" ] || REMOTE_APP_SRC_DIR="${REMOTE_HOME}/tractor-poker-src"
    [ -n "$REMOTE_WORK_DIR" ] || REMOTE_WORK_DIR="${REMOTE_HOME}/.local-user-deploy"
    for p in "$REMOTE_HOME" "$REMOTE_SOURCE_DIR" "$REMOTE_APP_SRC_DIR" "$REMOTE_WORK_DIR"; do
        remote_path_ok "$p" "远端路径"
    done

    if [ -z "$TLS_MODE_IN" ]; then
        if [ "$DEPLOY_ENV" = "test" ]; then
            TLS_MODE_IN="selfsigned"
        elif [ "$RUNTIME_MODE" = "user" ]; then
            TLS_MODE_IN="manual"
        else
            TLS_MODE_IN="letsencrypt"
        fi
    fi
    TLS_MODE="$(printf '%s' "$TLS_MODE_IN" | tr '[:upper:]' '[:lower:]')"

    if [ "$SITE_MODE" = "single" ]; then
        [ -n "$PUBLIC_HOST_IN" ] || die "single 模式必须指定 --public-host"
        [ -z "$PORTAL_DOMAIN_IN" ] || die "single 模式不要指定 --portal-domain（请改用 --public-host）"
        [ -z "$GAME_DOMAIN_IN" ] || die "single 模式不要指定 --game-domain（游戏由 --game-base-path 挂载）"
        tp_validate_public_host "$PUBLIC_HOST_IN" "--public-host"
        PUBLIC_HOST="$TP_VALIDATED_HOST"
        PORTAL_DOMAIN="$PUBLIC_HOST"
        PORTAL_HOSTS="$PUBLIC_HOST"
        PUBLIC_HOSTS="$PUBLIC_HOST"
        GAME_DOMAIN=""
    else
        [ -n "$PORTAL_DOMAIN_IN" ] || die "split 模式必须指定 --portal-domain"
        [ -n "$GAME_DOMAIN_IN" ] || die "split 模式必须指定 --game-domain"
        [ -z "$PUBLIC_HOST_IN" ] || die "split 模式不要指定 --public-host"
        PORTAL_DOMAIN="$(printf '%s' "$PORTAL_DOMAIN_IN" | tr '[:upper:]' '[:lower:]')"
        GAME_DOMAIN="$(printf '%s' "$GAME_DOMAIN_IN" | tr '[:upper:]' '[:lower:]')"
        case "$PORTAL_DOMAIN" in www.*) PORTAL_DOMAIN="${PORTAL_DOMAIN#www.}" ;; esac
        tp_is_hostname "$PORTAL_DOMAIN" || die "--portal-domain 格式非法：$PORTAL_DOMAIN"
        tp_is_ipv4 "$PORTAL_DOMAIN" && die "--portal-domain 不能是 IP：$PORTAL_DOMAIN"
        tp_is_hostname "$GAME_DOMAIN" || die "--game-domain 格式非法：$GAME_DOMAIN"
        tp_is_ipv4 "$GAME_DOMAIN" && die "--game-domain 不能是 IP：$GAME_DOMAIN"
        PORTAL_HOSTS="${PORTAL_DOMAIN} www.${PORTAL_DOMAIN}"
        PUBLIC_HOSTS="${PORTAL_HOSTS} ${GAME_DOMAIN}"
        PUBLIC_HOST=""
    fi
    GAME_BASE_PATH="${GAME_BASE_PATH_IN:-/poker/}"
    tp_normalize_game_base_path "$GAME_BASE_PATH"
    GAME_BASE_PATH="$TP_NORMALIZED_BASE_PATH"

    if [ "$RUNTIME_MODE" = "system" ]; then
        HTTP_PORT="${HTTP_PORT_IN:-80}"
        HTTPS_PORT="${HTTPS_PORT_IN:-443}"
        NODE_PORT="${NODE_PORT_IN:-8080}"
    else
        HTTP_PORT="${HTTP_PORT_IN:-8080}"
        HTTPS_PORT="${HTTPS_PORT_IN:-8443}"
        NODE_PORT="${NODE_PORT_IN:-18080}"
        if [ "$OPT_REPO_DIR" -eq 1 ] || [ "$OPT_DATA_DIR" -eq 1 ] || [ "$OPT_BACKUP_DIR" -eq 1 ] || [ "$OPT_SSL_DIR" -eq 1 ] || [ "$OPT_CERT_DIR" -eq 1 ] || [ "$OPT_SERVICE_NAME" -eq 1 ]; then
            die "user 模式固定使用 \$HOME/tractor-poker-runtime 与用户态进程脚本，不支持自定义 --repo-dir/--data-dir/--backup-dir/--ssl-dir/--*-cert-dir/--service-name"
        fi
    fi
    NODE_HOST="${NODE_HOST_IN:-127.0.0.1}"

    compute_target_paths

    if [ "$RUNTIME_MODE" = "system" ]; then
        for p in "$REMOTE_REPO_DIR" "$REMOTE_DATA_DIR" "$BACKUP_DIR" "$SSL_DIR" "$PORTAL_CERT_DIR" "$GAME_CERT_DIR"; do
            remote_path_ok "$p" "system 远端路径"
        done
        case "$REMOTE_REPO_DIR" in
            /home|/home/*|/root|/root/*) die "--repo-dir 不能位于 /home 或 /root（systemd 服务启用 ProtectHome=true）" ;;
        esac
        [[ "$REMOTE_SERVICE_NAME" =~ ^[A-Za-z0-9_.@-]+$ ]] || die "--service-name 非法：$REMOTE_SERVICE_NAME"
        [ "$ROOT_METHOD" = "su" ] || [ "$ROOT_METHOD" = "sudo" ] || die "--root-method 仅支持 su 或 sudo"
    fi

    if [ "$RUNTIME_MODE" = "user" ]; then
        for p in "$HTTP_PORT" "$HTTPS_PORT" "$NODE_PORT"; do
            [ "$p" -ge 1024 ] || die "user 模式必须使用非特权高端口（>=1024），当前：${HTTP_PORT}/${HTTPS_PORT}/${NODE_PORT}"
        done
    fi

    TP_ALLOW_SELFSIGNED="$ALLOW_SELFSIGNED"
    tp_validate_profile

    [ -n "${TLS_VERIFY:-}" ] || { if [ "$DEPLOY_ENV" = "production" ]; then TLS_VERIFY=1; else TLS_VERIFY=0; fi; }
    [ "$TLS_VERIFY" = "0" ] || [ "$TLS_VERIFY" = "1" ] || die "TLS_VERIFY 仅支持 0 或 1：$TLS_VERIFY"
    [[ "$ROOT_TIMEOUT" =~ ^[0-9]+$ ]] && [ "$ROOT_TIMEOUT" -ge 60 ] || die "ROOT_TIMEOUT 必须是 >=60 的秒数：$ROOT_TIMEOUT"
    if [ -n "$ROLLBACK_ARG" ]; then
        remote_path_ok "$ROLLBACK_ARG" "--rollback"
    fi
    if [ -n "$SSH_KEY" ]; then resolve_ssh_key "$SSH_KEY"; fi

    [ -d "$SOURCE_DIR" ] || die "找不到本地源码目录：$SOURCE_DIR（可通过 --source-dir 指定）"
    [ -s "${SOURCE_DIR}/${TP_SOURCE_MANIFEST_NAME}" ] \
        || die "缺少源码清单：${SOURCE_DIR}/${TP_SOURCE_MANIFEST_NAME}（请先运行 dep/local-user-source.sh 准备源码）"
    tp_source_manifest_load "${SOURCE_DIR}/${TP_SOURCE_MANIFEST_NAME}"
    [ "$TP_SRC_ENV" = "$DEPLOY_ENV" ] \
        || die "源码清单环境（${TP_SRC_ENV}）与部署 --env（${DEPLOY_ENV}）不一致；请先运行 dep/local-user-source.sh --env ${DEPLOY_ENV} --version <initial|latest-stable> 准备对应源码"
    SOURCE_FILES=(
        "$TP_SRC_NGINX_TARBALL"
        "$TP_SRC_OPENSSL_TARBALL"
        "$TP_SRC_PCRE2_TARBALL"
        "$TP_SRC_ZLIB_TARBALL"
        "$TP_SRC_NODE_TARBALL"
        "$TP_SRC_APP_TARBALL"
    )
    NODE_TARBALL_NAME="$TP_SRC_NODE_TARBALL"
    for f in "${SOURCE_FILES[@]}"; do
        [ -s "${SOURCE_DIR}/${f}" ] || die "缺少源码包：${SOURCE_DIR}/${f}"
    done
    verify_source_sha256() {
        local desc="$1" file="$2" expected="$3" actual
        actual="$(sha256sum "$file" | awk '{print $1}')"
        [ "$actual" = "$expected" ] \
            || die "${desc}源码包 SHA-256 与清单不一致：${file}（期望 ${expected}，实际 ${actual}）；请重新运行 dep/local-user-source.sh"
    }
    verify_source_sha256 "Nginx" "${SOURCE_DIR}/${TP_SRC_NGINX_TARBALL}" "$TP_SRC_NGINX_SHA256"
    verify_source_sha256 "OpenSSL" "${SOURCE_DIR}/${TP_SRC_OPENSSL_TARBALL}" "$TP_SRC_OPENSSL_SHA256"
    verify_source_sha256 "PCRE2" "${SOURCE_DIR}/${TP_SRC_PCRE2_TARBALL}" "$TP_SRC_PCRE2_SHA256"
    verify_source_sha256 "zlib" "${SOURCE_DIR}/${TP_SRC_ZLIB_TARBALL}" "$TP_SRC_ZLIB_SHA256"
    verify_source_sha256 "Node" "${SOURCE_DIR}/${TP_SRC_NODE_TARBALL}" "$TP_SRC_NODE_SHA256"
    verify_source_sha256 "业务代码" "${SOURCE_DIR}/${TP_SRC_APP_TARBALL}" "$TP_SRC_APP_SHA256"
    for f in \
        lib/common.sh lib/nginx-render.sh lib/source.sh lib/verify.sh \
        nginx.conf.tmpl ecs-root-setup.sh ecs-user-deploy.sh ecs-only-user-deploy.sh \
        local-user-deploy.sh local-user-source.sh tls-cert.sh welcome.html; do
        [ -s "${REPO_ROOT}/dep/${f}" ] || die "当前仓库缺少 DEP 文件：${REPO_ROOT}/dep/${f}"
    done
    command -v ssh >/dev/null 2>&1 || die "操作机缺少 ssh"
    command -v scp >/dev/null 2>&1 || die "操作机缺少 scp"
    command -v tar >/dev/null 2>&1 || die "操作机缺少 tar"
    command -v sha256sum >/dev/null 2>&1 || die "操作机缺少 sha256sum"
    if [ "$SKIP_VERIFY" -eq 0 ]; then
        command -v curl >/dev/null 2>&1 || die "操作机缺少 curl（或使用 --skip-verify）"
    fi
    if [ -n "$REMOTE_PASS" ]; then
        local ssh_version
        ssh_version="$(ssh -V 2>&1 || true)"
        if [[ ! "$ssh_version" =~ OpenSSH_(8\.[4-9]|9\.|[1-9][0-9]\.) ]]; then
            warn "当前 ssh 版本较旧，REMOTE_PASS 自动应答依赖 SSH_ASKPASS_REQUIRE=force（OpenSSH 8.4+）"
        fi
    fi
    if [ "$RUNTIME_MODE" = "system" ] && [ -n "$REMOTE_ROOT_PASS" ]; then
        if ! command -v python3 >/dev/null 2>&1 || ! python3 -c 'import pexpect' >/dev/null 2>&1; then
            if [ ! -t 0 ]; then
                die "非交互提权需要本地 python3 与 pexpect（用于自动应答 su/sudo 密码）；或改用交互终端执行"
            fi
            warn "未检测到 python3 或 pexpect，将改用交互方式输入 root 密码（REMOTE_ROOT_PASS 被忽略）"
        fi
    fi
    EXPECTED_TEMPLATE_SHA256="$(sha256sum "$TP_NGINX_TEMPLATE" | awk '{print $1}')"
    CONFIG_LOADED=1
}

print_dry_run() {
    local ssh_mode target_desc plan_root
    if [ -n "$SSH_KEY" ]; then
        ssh_mode="ssh -i ${SSH_KEY}"
    elif [ -n "$REMOTE_PASS" ]; then
        ssh_mode="密码登录（REMOTE_PASS）"
    else
        ssh_mode="交互选择（可输入私钥路径；留空则默认密钥/密码）"
    fi
    if [ "$SITE_MODE" = "split" ]; then
        target_desc="split：门户 ${PORTAL_HOSTS}（/ 欢迎页，/play/poker -> https://${GAME_DOMAIN}$(tp_https_port_suffix "$HTTPS_PORT")/）；游戏 ${GAME_DOMAIN}"
    else
        target_desc="single：${PUBLIC_HOST}（/ 欢迎页，/play/poker -> ${GAME_BASE_PATH}，游戏挂载 ${GAME_BASE_PATH}，根 /api/ 反代 Node）"
    fi
    if [ "$RUNTIME_MODE" = "system" ]; then
        plan_root="system：配置/模板未变时自动跳过 root；变更时由 root 执行 ecs-root-setup.sh"
    else
        plan_root="user：全程普通用户，不执行任何 root/sudo 步骤"
    fi
    cat <<EOF
[dry-run] 操作机仓库：${REPO_ROOT}
[dry-run] 目标机：${REMOTE_USER}@${HOST}:${SSH_PORT}，SSH 登录：${ssh_mode}
[dry-run] 正交配置：env=${DEPLOY_ENV} runtime=${RUNTIME_MODE} site=${SITE_MODE} tls=${TLS_MODE}
[dry-run] 拓扑：${target_desc}
[dry-run] 端口：HTTP=${HTTP_PORT} HTTPS=${HTTPS_PORT} Node=${NODE_HOST}:${NODE_PORT}
[dry-run] 本地源码目录：${SOURCE_DIR}
[dry-run] 源码清单：${TP_SRC_MANIFEST_FILE}（env=${TP_SRC_ENV} version=${TP_SRC_VERSION_POLICY}；app=${TP_SRC_APP_ORIGIN}/${TP_SRC_APP_REF}@${TP_SRC_APP_COMMIT}）
[dry-run] 源码版本：Nginx ${NGINX_VERSION} + OpenSSL ${OPENSSL_VERSION} + PCRE2 ${PCRE2_VERSION} + zlib ${ZLIB_VERSION}；Node v${NODE_VERSION}
[dry-run] 目标机路径：源码包 ${REMOTE_SOURCE_DIR}；代码源 ${REMOTE_APP_SRC_DIR}；工作 ${REMOTE_WORK_DIR}
[dry-run] 目标机部署/运行时：APP_DIR=${APP_DIR} DATA_DIR=${DATA_DIR} BACKUP_DIR=${BACKUP_DIR}
[dry-run] 证书目录：SSL_DIR=${SSL_DIR} PORTAL_CERT_DIR=${PORTAL_CERT_DIR} GAME_CERT_DIR=${GAME_CERT_DIR}
[dry-run] 模板 SHA-256：${EXPECTED_TEMPLATE_SHA256}
[dry-run] root 策略：${plan_root}
[dry-run] 操作机验收：TLS_VERIFY=${TLS_VERIFY} SKIP_VERIFY=${SKIP_VERIFY}
[dry-run] 计划：
  1. 操作机按 source-manifest.env 校验 6 个源码包与 SHA-256，上传清单与包到目标机并校验 SHA-256
  2. 目标机解压 ${TP_SRC_APP_TARBALL}，删除旧 dep/ 后覆盖当前仓库 dep/（含 lib/ 与 nginx.conf.tmpl）
  3. ${plan_root}
  4. 目标机普通用户执行发布脚本（system=ecs-user-deploy.sh；user=ecs-only-user-deploy.sh），备份/同步/语法/重启/探活
  5. 操作机校验目标机服务与版本，并用 lib/verify.sh 验收 HTTPS/HTTP2/路由/敏感路径
EOF
    if [ "$RUNTIME_MODE" = "user" ]; then
        cat <<EOF
[dry-run] user 模式目标命令：
  bash ${REMOTE_APP_SRC_DIR}/dep/ecs-only-user-deploy.sh --env ${DEPLOY_ENV} --site-mode ${SITE_MODE} ... --source ${REMOTE_APP_SRC_DIR} --source-dir ${REMOTE_SOURCE_DIR} --node-tarball ${REMOTE_SOURCE_DIR}/${NODE_TARBALL_NAME}
EOF
    else
        cat <<EOF
[dry-run] system 模式 root 提权方式：${ROOT_METHOD}；强制重编译 Nginx：${FORCE_NGINX_BUILD}；强制重跑 root：${RECONFIGURE}
EOF
    fi
}

setup_local_env() {
    TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/local-user-deploy.XXXXXX")"
    chmod 700 "$TMP_DIR"
    SSH_CONTROL_PATH="${TMP_DIR}/ssh-control.sock"
    ASKPASS_SCRIPT="${TMP_DIR}/askpass.sh"
    if [ -n "$REMOTE_PASS" ]; then
        cat > "$ASKPASS_SCRIPT" <<'EOF'
#!/bin/sh
printf '%s\n' "${REMOTE_PASS:-}"
EOF
        chmod 700 "$ASKPASS_SCRIPT"
    fi
    SSH_COMMON_OPTS=(
        -o "ConnectTimeout=15"
        -o "ServerAliveInterval=30"
        -o "ServerAliveCountMax=6"
        -o "StrictHostKeyChecking=${SSH_HOST_KEY_CHECKING}"
        -o "ControlMaster=auto"
        -o "ControlPath=${SSH_CONTROL_PATH}"
        -o "ControlPersist=600"
    )
    if [ -n "$SSH_KEY" ]; then
        SSH_COMMON_OPTS+=(-i "$SSH_KEY")
    fi
    trap cleanup_local_env EXIT
}

cleanup_local_env() {
    if [ -n "$SSH_CONTROL_PATH" ] && [ -e "$SSH_CONTROL_PATH" ] && [ -n "$HOST" ]; then
        ssh -p "$SSH_PORT" -o "ControlPath=${SSH_CONTROL_PATH}" -O exit "${REMOTE_USER}@${HOST}" >/dev/null 2>&1 || true
    fi
    [ -n "$TMP_DIR" ] && rm -rf "$TMP_DIR" 2>/dev/null || true
}

ssh_cmd() {
    if [ -n "$REMOTE_PASS" ]; then
        SSH_ASKPASS="$ASKPASS_SCRIPT" SSH_ASKPASS_REQUIRE=force DISPLAY=:0 REMOTE_PASS="$REMOTE_PASS" \
            ssh "${SSH_COMMON_OPTS[@]}" -p "$SSH_PORT" "${REMOTE_USER}@${HOST}" "$@"
    else
        ssh "${SSH_COMMON_OPTS[@]}" -p "$SSH_PORT" "${REMOTE_USER}@${HOST}" "$@"
    fi
}

scp_put() {
    local local_path="$1" remote_path="$2"
    if [ -n "$REMOTE_PASS" ]; then
        SSH_ASKPASS="$ASKPASS_SCRIPT" SSH_ASKPASS_REQUIRE=force DISPLAY=:0 REMOTE_PASS="$REMOTE_PASS" \
            scp "${SSH_COMMON_OPTS[@]}" -P "$SSH_PORT" "$local_path" "${REMOTE_USER}@${HOST}:${remote_path}"
    else
        scp "${SSH_COMMON_OPTS[@]}" -P "$SSH_PORT" "$local_path" "${REMOTE_USER}@${HOST}:${remote_path}"
    fi
}

ssh_tty_cmd() {
    local remote_cmd="$1"
    if [ -n "$REMOTE_PASS" ]; then
        SSH_ASKPASS="$ASKPASS_SCRIPT" SSH_ASKPASS_REQUIRE=force DISPLAY=:0 REMOTE_PASS="$REMOTE_PASS" \
            ssh -tt "${SSH_COMMON_OPTS[@]}" -p "$SSH_PORT" "${REMOTE_USER}@${HOST}" "$remote_cmd"
    else
        ssh -tt "${SSH_COMMON_OPTS[@]}" -p "$SSH_PORT" "${REMOTE_USER}@${HOST}" "$remote_cmd"
    fi
}

ssh_run() {
    ssh_cmd "$1"
}

upload_and_prepare() {
    log "== 1/5 操作机：上传源码包与部署脚本到 ${REMOTE_USER}@${HOST} =="
    ssh_run "set -e; mkdir -p $(q "$REMOTE_SOURCE_DIR") $(q "$REMOTE_APP_SRC_DIR") $(q "$REMOTE_WORK_DIR"); chmod 700 $(q "$REMOTE_WORK_DIR")" \
        || die "创建目标机目录失败，请检查 SSH 登录、路径权限与 --host"
    local f local_sum remote_sum
    for f in "${SOURCE_FILES[@]}"; do
        log "上传 ${f}（$(du -h "${SOURCE_DIR}/${f}" | awk '{print $1}')）"
        scp_put "${SOURCE_DIR}/${f}" "${REMOTE_SOURCE_DIR}/${f}" || die "上传失败：${f}"
        local_sum="$(sha256sum "${SOURCE_DIR}/${f}" | awk '{print $1}')"
        remote_sum="$(ssh_run "sha256sum $(q "${REMOTE_SOURCE_DIR}/${f}")" | awk '{print $1}' | tr -d '[:space:]')" \
            || die "目标机计算 SHA-256 失败：${f}"
        [ "$local_sum" = "$remote_sum" ] || die "目标机校验和不一致：${f}"
    done
    log "上传源码清单 ${TP_SOURCE_MANIFEST_NAME}"
    scp_put "${SOURCE_DIR}/${TP_SOURCE_MANIFEST_NAME}" "${REMOTE_SOURCE_DIR}/${TP_SOURCE_MANIFEST_NAME}" \
        || die "上传失败：${TP_SOURCE_MANIFEST_NAME}"
    local_sum="$(sha256sum "${SOURCE_DIR}/${TP_SOURCE_MANIFEST_NAME}" | awk '{print $1}')"
    remote_sum="$(ssh_run "sha256sum $(q "${REMOTE_SOURCE_DIR}/${TP_SOURCE_MANIFEST_NAME}")" | awk '{print $1}' | tr -d '[:space:]')" \
        || die "目标机计算 SHA-256 失败：${TP_SOURCE_MANIFEST_NAME}"
    [ "$local_sum" = "$remote_sum" ] || die "目标机校验和不一致：${TP_SOURCE_MANIFEST_NAME}"
    log "目标机解压业务源码包，并覆盖当前仓库 dep/（含统一模板与 lib）"
    ssh_run "set -e; rm -rf $(q "$REMOTE_APP_SRC_DIR"); mkdir -p $(q "$REMOTE_APP_SRC_DIR"); tar -xzf $(q "${REMOTE_SOURCE_DIR}/${TP_SRC_APP_TARBALL}") --strip-components=1 -C $(q "$REMOTE_APP_SRC_DIR"); test -s $(q "${REMOTE_APP_SRC_DIR}/server.js"); test -s $(q "${REMOTE_APP_SRC_DIR}/index.html")" \
        || die "目标机解压 ${TP_SRC_APP_TARBALL} 失败"
    tar -C "$REPO_ROOT" -czf "${TMP_DIR}/dep-overlay.tar.gz" dep
    scp_put "${TMP_DIR}/dep-overlay.tar.gz" "${REMOTE_WORK_DIR}/dep-overlay.tar.gz" || die "上传 dep 覆盖包失败"
    ssh_run "set -e; rm -rf $(q "${REMOTE_APP_SRC_DIR}/dep"); tar -xzf $(q "${REMOTE_WORK_DIR}/dep-overlay.tar.gz") -C $(q "$REMOTE_APP_SRC_DIR"); chmod 755 $(q "${REMOTE_APP_SRC_DIR}/dep/ecs-root-setup.sh") $(q "${REMOTE_APP_SRC_DIR}/dep/ecs-user-deploy.sh") $(q "${REMOTE_APP_SRC_DIR}/dep/ecs-only-user-deploy.sh") $(q "${REMOTE_APP_SRC_DIR}/dep/local-user-deploy.sh") $(q "${REMOTE_APP_SRC_DIR}/dep/local-user-source.sh") $(q "${REMOTE_APP_SRC_DIR}/dep/tls-cert.sh"); chmod 644 $(q "${REMOTE_APP_SRC_DIR}/dep/nginx.conf.tmpl") $(q "${REMOTE_APP_SRC_DIR}/dep/welcome.html"); chmod 644 $(q "${REMOTE_APP_SRC_DIR}/dep/lib/common.sh") $(q "${REMOTE_APP_SRC_DIR}/dep/lib/nginx-render.sh") $(q "${REMOTE_APP_SRC_DIR}/dep/lib/source.sh") $(q "${REMOTE_APP_SRC_DIR}/dep/lib/verify.sh")" \
        || die "目标机覆盖 dep/ 脚本失败"
}

write_root_wrapper() {
    local name="$1" body_local="$2"
    scp_put "$body_local" "${REMOTE_WORK_DIR}/${name}.body.sh" || die "上传 root 作业脚本失败：${name}"
    cat > "${TMP_DIR}/${name}.wrap.sh" <<EOF
#!/usr/bin/env bash
umask 022
exec > $(q "${REMOTE_WORK_DIR}/${name}.log") 2>&1
set +e
bash $(q "${REMOTE_WORK_DIR}/${name}.body.sh")
rc=\$?
echo "=== ${name} EXIT CODE: \$rc \$(date -Is) ==="
echo "\$rc" > $(q "${REMOTE_WORK_DIR}/${name}.done")
exit "\$rc"
EOF
    scp_put "${TMP_DIR}/${name}.wrap.sh" "${REMOTE_WORK_DIR}/${name}.wrap.sh" || die "上传 root 作业包装脚本失败：${name}"
    ssh_run "chmod 700 $(q "${REMOTE_WORK_DIR}/${name}.body.sh") $(q "${REMOTE_WORK_DIR}/${name}.wrap.sh"); rm -f $(q "${REMOTE_WORK_DIR}/${name}.log") $(q "${REMOTE_WORK_DIR}/${name}.done")" \
        || die "准备 root 作业失败：${name}"
}

start_root_job() {
    local name="$1"
    local wrap_q inner root_line
    wrap_q="$(q "${REMOTE_WORK_DIR}/${name}.wrap.sh")"
    inner="nohup bash ${wrap_q} >/dev/null 2>&1 < /dev/null & sleep 2; printf '\\n%s\\n' 'ROOT''JOB_STARTED'"
    if [ "$ROOT_METHOD" = "su" ]; then
        root_line="su -c $(q "$inner")"
    else
        root_line="sudo -S -p 'SUDO_PASS:' bash -c $(q "$inner")"
    fi

    if [ "$ROOT_METHOD" = "sudo" ] && [ "$ROOT_SUDO_NOPASSWD" -eq 1 ] && [ -z "$REMOTE_ROOT_PASS" ]; then
        log "使用免密 sudo 启动 root 作业：${name}"
        ssh_run "sudo -n bash -c $(q "$inner")" || die "启动 root 作业失败：${name}"
        return 0
    fi

    if [ -n "$REMOTE_ROOT_PASS" ] && python3 -c 'import pexpect' >/dev/null 2>&1; then
        set +e
        ROOT_JOB_HOST="$HOST" ROOT_JOB_PORT="$SSH_PORT" ROOT_JOB_USER="$REMOTE_USER" \
        ROOT_JOB_USER_PASS="$REMOTE_PASS" ROOT_JOB_ROOT_PASS="$REMOTE_ROOT_PASS" ROOT_JOB_LINE="$root_line" \
        ROOT_JOB_METHOD="$ROOT_METHOD" ROOT_JOB_KEY="$SSH_KEY" ROOT_JOB_HOST_KEY_CHECKING="$SSH_HOST_KEY_CHECKING" \
        python3 - <<'PY'
import os, sys, pexpect

host = os.environ['ROOT_JOB_HOST']
port = os.environ['ROOT_JOB_PORT']
user = os.environ['ROOT_JOB_USER']
user_pass = os.environ.get('ROOT_JOB_USER_PASS', '')
root_pass = os.environ['ROOT_JOB_ROOT_PASS']
root_line = os.environ['ROOT_JOB_LINE']
method = os.environ.get('ROOT_JOB_METHOD', 'su')
key = os.environ.get('ROOT_JOB_KEY', '')
host_key_checking = os.environ.get('ROOT_JOB_HOST_KEY_CHECKING', 'accept-new')

ssh_args = ['-tt', '-p', port, '-o', f'StrictHostKeyChecking={host_key_checking}', '-o', 'ConnectTimeout=15']
if key:
    ssh_args.extend(['-i', key])
ssh_args.append(f'{user}@{host}')
child = pexpect.spawn('ssh', ssh_args, timeout=25, encoding='utf-8', echo=False)
password_re = r'(?i)(password|密码)[:：]'
try:
    i = child.expect([password_re, r'[$#] ', pexpect.TIMEOUT, pexpect.EOF])
    if i == 0:
        if not user_pass:
            print('SSH 登录需要密码，请设置 REMOTE_PASS（或改用 SSH 密钥登录）', file=sys.stderr)
            sys.exit(1)
        child.sendline(user_pass)
        j = child.expect([r'[$#] ', password_re, pexpect.TIMEOUT, pexpect.EOF])
        if j != 0:
            print('SSH 用户登录失败，请检查 REMOTE_USER/REMOTE_PASS 或主机可达性', file=sys.stderr)
            sys.exit(1)
    elif i in (2, 3):
        out = (child.before or '')[-600:].strip()
        print('SSH 连接或登录失败/超时' + (('：' + out) if out else ''), file=sys.stderr)
        sys.exit(1)

    child.sendline(root_line)
    prompt_pat = 'SUDO_PASS:' if method == 'sudo' else password_re
    i = child.expect([prompt_pat, password_re, 'ROOTJOB_STARTED', pexpect.TIMEOUT, pexpect.EOF], timeout=30)
    if i in (0, 1):
        child.sendline(root_pass)
        j = child.expect(['ROOTJOB_STARTED', prompt_pat, password_re, pexpect.TIMEOUT, pexpect.EOF], timeout=30)
        if j != 0:
            out = (child.before or '')[-600:].strip()
            print('root 权限校验/启动作业失败：' + out, file=sys.stderr)
            sys.exit(1)
    elif i == 2:
        pass
    else:
        out = (child.before or '')[-600:].strip()
        print('root 作业启动失败：' + out, file=sys.stderr)
        sys.exit(1)
    try:
        child.sendline('exit')
        child.expect([pexpect.EOF, pexpect.TIMEOUT], timeout=5)
    except Exception:
        pass
finally:
    try:
        child.close(force=True)
    except Exception:
        pass
PY
        py_rc=$?
        set -e
        if [ "$py_rc" -ne 0 ]; then
            die "启动 root 作业失败：${name}（可改用交互终端输入密码，或检查远端 su/sudo 配置）"
        fi
    else
        if [ -z "$REMOTE_ROOT_PASS" ] && [ ! -t 0 ]; then
            die "非交互环境无法提权：请设置 REMOTE_ROOT_PASS，或使用 --ssh-key 并确认目标机支持免密 sudo（sudo -n true），或改用交互终端输入 root/sudo 密码"
        fi
        ssh_tty_cmd "$root_line" || die "启动 root 作业失败：${name}"
    fi
}

wait_root_job() {
    local name="$1" timeout="${2:-$ROOT_TIMEOUT}"
    local elapsed=0 rc="" done_f log_f
    done_f="${REMOTE_WORK_DIR}/${name}.done"
    log_f="${REMOTE_WORK_DIR}/${name}.log"
    log "目标机 root 作业 ${name} 已启动；等待完成（最长 ${timeout}s，Nginx 源码编译可能较久）..."
    while [ "$elapsed" -lt "$timeout" ]; do
        if ssh_run "test -f $(q "$done_f")" >/dev/null 2>&1; then
            rc="$(ssh_run "cat $(q "$done_f")" | tr -d '[:space:]')" || die "读取 root 作业结果失败：${name}"
            break
        fi
        sleep 5
        elapsed=$((elapsed + 5))
        if [ $((elapsed % 30)) -eq 0 ]; then
            log "等待 root 作业 ${name} ...（已 ${elapsed}s）"
        fi
    done
    if [ -z "$rc" ]; then
        ssh_run "tail -n 60 $(q "$log_f")" || true
        die "root 作业 ${name} 超时（${timeout}s），完整日志留在目标机：${log_f}"
    fi
    log "root 作业 ${name} 结束（rc=${rc}），日志尾部："
    ssh_run "tail -n 80 $(q "$log_f")" || true
    [ "$rc" = "0" ] || die "root 作业 ${name} 失败（rc=${rc}），完整日志：${log_f}"
}

maybe_detect_passwordless_sudo() {
    [ -z "$REMOTE_ROOT_PASS" ] || return 0
    if [ "$ROOT_METHOD" = "su" ] && [ "$ROOT_METHOD_EXPLICIT" -eq 0 ]; then
        if ssh_run "sudo -n true" >/dev/null 2>&1; then
            ROOT_METHOD="sudo"
            ROOT_SUDO_NOPASSWD=1
            log "检测到 ${REMOTE_USER} 支持免密 sudo，root 初始化自动改用 sudo（无需 root 密码提示）"
        fi
    elif [ "$ROOT_METHOD" = "sudo" ]; then
        if ssh_run "sudo -n true" >/dev/null 2>&1; then
            ROOT_SUDO_NOPASSWD=1
            log "检测到 ${REMOTE_USER} 支持免密 sudo，root 初始化无需密码"
        fi
    fi
}

expected_conf_field() {
    case "$1" in
        DEPLOY_ENV) printf '%s' "$DEPLOY_ENV" ;;
        RUNTIME_MODE) printf '%s' "$RUNTIME_MODE" ;;
        SITE_MODE) printf '%s' "$SITE_MODE" ;;
        TLS_MODE) printf '%s' "$TLS_MODE" ;;
        PORTAL_DOMAIN) printf '%s' "$PORTAL_DOMAIN" ;;
        PORTAL_HOSTS) printf '%s' "$PORTAL_HOSTS" ;;
        GAME_DOMAIN) printf '%s' "$GAME_DOMAIN" ;;
        PUBLIC_HOSTS) printf '%s' "$PUBLIC_HOSTS" ;;
        PUBLIC_HOST) printf '%s' "$PUBLIC_HOST" ;;
        GAME_BASE_PATH) printf '%s' "$GAME_BASE_PATH" ;;
        HTTP_PORT) printf '%s' "$HTTP_PORT" ;;
        HTTPS_PORT) printf '%s' "$HTTPS_PORT" ;;
        NODE_HOST) printf '%s' "$NODE_HOST" ;;
        NODE_PORT) printf '%s' "$NODE_PORT" ;;
        APP_DIR) printf '%s' "$APP_DIR" ;;
        DATA_DIR) printf '%s' "$DATA_DIR" ;;
        SERVICE_NAME) printf '%s' "$SERVICE_NAME" ;;
        BACKUP_DIR) printf '%s' "$BACKUP_DIR" ;;
        SSL_DIR) printf '%s' "$SSL_DIR" ;;
        PORTAL_CERT_DIR) printf '%s' "$PORTAL_CERT_DIR" ;;
        GAME_CERT_DIR) printf '%s' "$GAME_CERT_DIR" ;;
        EMAIL) printf '%s' "$EMAIL" ;;
        DEPLOY_USER) printf '%s' "$REMOTE_USER" ;;
        NGINX_TEMPLATE_SHA256) printf '%s' "$EXPECTED_TEMPLATE_SHA256" ;;
        *) return 1 ;;
    esac
}

conf_text_field() {
    local text="$1" key="$2"
    printf '%s\n' "$text" | sed -n "s/^${key}='\\(.*\\)'\$/\\1/p" | head -n 1
}

system_conf_matches() {
    local text="$1" key expected got
    [ -n "$text" ] || return 1
    for key in "${CONF_KEYS[@]}"; do
        expected="$(expected_conf_field "$key")"
        got="$(conf_text_field "$text" "$key")"
        if [ "$got" != "$expected" ]; then
            log "远程 deploy.conf 字段不匹配：${key}（期望 ${expected:-<空>}，实际 ${got:-<空>}）"
            return 1
        fi
    done
    return 0
}

write_root_body() {
    local body="$1" node_tar="${REMOTE_SOURCE_DIR}/${NODE_TARBALL_NAME}"
    {
        printf '#!/usr/bin/env bash\nset -euo pipefail\n'
        printf 'bash %q --env %q --site-mode %q' \
            "${REMOTE_APP_SRC_DIR}/dep/ecs-root-setup.sh" "$DEPLOY_ENV" "$SITE_MODE"
        if [ "$SITE_MODE" = "split" ]; then
            printf ' --portal-domain %q --game-domain %q' "$PORTAL_DOMAIN" "$GAME_DOMAIN"
        else
            printf ' --public-host %q' "$PUBLIC_HOST"
        fi
        printf ' --tls-mode %q --game-base-path %q --http-port %q --https-port %q --node-host %q --node-port %q' \
            "$TLS_MODE" "$GAME_BASE_PATH" "$HTTP_PORT" "$HTTPS_PORT" "$NODE_HOST" "$NODE_PORT"
        printf ' --deploy-user %q --repo-dir %q --data-dir %q --service-name %q --backup-dir %q' \
            "$REMOTE_USER" "$REMOTE_REPO_DIR" "$REMOTE_DATA_DIR" "$REMOTE_SERVICE_NAME" "$BACKUP_DIR"
        printf ' --ssl-dir %q --portal-cert-dir %q --game-cert-dir %q' \
            "$SSL_DIR" "$PORTAL_CERT_DIR" "$GAME_CERT_DIR"
        printf ' --source-dir %q --node-tarball %q' "$REMOTE_SOURCE_DIR" "$node_tar"
        if [ -n "$EMAIL" ]; then printf ' --email %q' "$EMAIL"; fi
        if [ "$ALLOW_SELFSIGNED" -eq 1 ]; then printf ' --allow-selfsigned'; fi
        if [ "$FORCE_NGINX_BUILD" -eq 1 ]; then printf ' --force-nginx-build'; fi
        printf '\n'
    } > "$body"
}

run_root_setup() {
    log "== 2/5 目标机（root）：系统初始化与 Nginx 源码编译 =="
    local body="${TMP_DIR}/root-setup.body.sh"
    write_root_body "$body"
    write_root_wrapper "root-setup" "$body"
    start_root_job "root-setup"
    wait_root_job "root-setup" "$ROOT_TIMEOUT"
}

run_user_deploy_system() {
    log "== 3/5 目标机（${REMOTE_USER}）：同步代码、备份、重启与探活（system） =="
    local remote_cmd
    remote_cmd="set -e; cd $(q "$REMOTE_APP_SRC_DIR"); bash dep/ecs-user-deploy.sh --source $(q "$REMOTE_APP_SRC_DIR")"
    if [ -n "$ROLLBACK_ARG" ]; then remote_cmd+=" --rollback $(q "$ROLLBACK_ARG")"; fi
    if [ "$NO_BACKUP_FLAG" -eq 1 ]; then remote_cmd+=" --no-backup"; fi
    if [ "$SKIP_RESTART_FLAG" -eq 1 ]; then remote_cmd+=" --skip-restart"; fi
    ssh_run "$remote_cmd" || die "目标机 ecs-user-deploy.sh 执行失败"
}

run_user_deploy_user() {
    log "== 3/5 目标机（${REMOTE_USER}）：用户态初始化/部署（全程无 root/sudo） =="
    local remote_cmd node_tar="${REMOTE_SOURCE_DIR}/${NODE_TARBALL_NAME}"
    remote_cmd="set -e; cd $(q "$REMOTE_APP_SRC_DIR"); bash dep/ecs-only-user-deploy.sh --env $(q "$DEPLOY_ENV") --site-mode $(q "$SITE_MODE")"
    if [ "$SITE_MODE" = "split" ]; then
        remote_cmd+=" --portal-domain $(q "$PORTAL_DOMAIN") --game-domain $(q "$GAME_DOMAIN")"
    else
        remote_cmd+=" --public-host $(q "$PUBLIC_HOST")"
    fi
    remote_cmd+=" --tls-mode $(q "$TLS_MODE") --game-base-path $(q "$GAME_BASE_PATH") --http-port $(q "$HTTP_PORT") --https-port $(q "$HTTPS_PORT") --node-host $(q "$NODE_HOST") --node-port $(q "$NODE_PORT")"
    remote_cmd+=" --source $(q "$REMOTE_APP_SRC_DIR") --source-dir $(q "$REMOTE_SOURCE_DIR") --node-tarball $(q "$node_tar")"
    if [ -n "$EMAIL" ]; then remote_cmd+=" --email $(q "$EMAIL")"; fi
    if [ "$ALLOW_SELFSIGNED" -eq 1 ]; then remote_cmd+=" --allow-selfsigned"; fi
    if [ "$FORCE_NGINX_BUILD" -eq 1 ]; then remote_cmd+=" --force-nginx-build"; fi
    if [ -n "$ROLLBACK_ARG" ]; then remote_cmd+=" --rollback $(q "$ROLLBACK_ARG")"; fi
    if [ "$NO_BACKUP_FLAG" -eq 1 ]; then remote_cmd+=" --no-backup"; fi
    if [ "$SKIP_RESTART_FLAG" -eq 1 ]; then remote_cmd+=" --skip-restart"; fi
    ssh_run "$remote_cmd" || die "目标机 ecs-only-user-deploy.sh 执行失败（用户态全程不使用 root/sudo）"
}

verify_target() {
    if [ "$SKIP_VERIFY" -eq 1 ]; then
        log "== 4/5 操作机：已指定 --skip-verify，跳过服务版本与 HTTP 验收 =="
        return 0
    fi
    log "== 4/5 操作机：校验目标机服务与版本（${RUNTIME_MODE}/${SITE_MODE}） =="
    local nginx_v node_v systemctl_path
    if [ "$RUNTIME_MODE" = "system" ]; then
        nginx_v="$(ssh_run "/usr/sbin/nginx -V 2>&1 | head -n 4")" || die "读取目标机 Nginx 版本失败"
        printf '%s\n' "$nginx_v"
        [[ "$nginx_v" == *"nginx/${NGINX_VERSION}"* ]] || die "目标机 Nginx 不是源码包版本 ${NGINX_VERSION}"
        [[ "$nginx_v" == *"built with OpenSSL ${OPENSSL_VERSION}"* ]] || die "目标机 Nginx 未静态编入 OpenSSL ${OPENSSL_VERSION}"
        node_v="$(ssh_run "node -v" | tr -d '[:space:]')" || die "读取目标机 Node 版本失败"
        [ "$node_v" = "v${NODE_VERSION}" ] || die "目标机 Node 版本为 ${node_v}，期望 v${NODE_VERSION}（由 ${NODE_TARBALL_NAME} 安装）"
        systemctl_path="$(ssh_run "command -v systemctl" | tr -d '[:space:]')" || die "读取 systemctl 路径失败"
        ssh_run "set -e; for u in nginx $(q "$SERVICE_NAME"); do a=\$(systemctl is-active \"\$u\"); echo \"\$u active=\$a\"; [ \"\$a\" = active ]; e=\$(systemctl is-enabled \"\$u\"); echo \"\$u enabled=\$e\"; [ \"\$e\" = enabled ]; done" \
            || die "目标机 nginx/${SERVICE_NAME} 服务未处于 active/enabled"
        ssh_run "sudo -n $(q "$systemctl_path") is-active $(q "$SERVICE_NAME") >/dev/null" \
            || die "目标机受限 sudo（${REMOTE_USER} 控制 ${SERVICE_NAME}）校验失败"
        log "目标机版本与服务校验通过：Nginx ${NGINX_VERSION}/OpenSSL ${OPENSSL_VERSION}，Node ${node_v}"
    else
        local runtime_root="${REMOTE_HOME}/tractor-poker-runtime" status_out
        status_out="$(ssh_run "bash $(q "${runtime_root}/bin/status.sh")")" || die "目标机用户态进程状态异常：${status_out:-无输出}"
        printf '%s\n' "$status_out"
        node_v="$(ssh_run "$(q "${runtime_root}/node/bin/node") -v" | tr -d '[:space:]')" || die "读取目标机用户态 Node 版本失败"
        [ "$node_v" = "v${NODE_VERSION}" ] || die "目标机用户态 Node 版本为 ${node_v}，期望 v${NODE_VERSION}"
        ssh_run "test -x $(q "${runtime_root}/nginx/sbin/nginx")" || die "目标机缺少用户态 Nginx：${runtime_root}/nginx/sbin/nginx"
        nginx_v="$(ssh_run "$(q "${runtime_root}/nginx/sbin/nginx") -V 2>&1 | head -n 4")" || die "读取目标机用户态 Nginx 版本失败"
        printf '%s\n' "$nginx_v"
        [[ "$nginx_v" == *"nginx/${NGINX_VERSION}"* ]] || die "目标机用户态 Nginx 不是源码包版本 ${NGINX_VERSION}"
        [[ "$nginx_v" == *"built with OpenSSL ${OPENSSL_VERSION}"* ]] || die "目标机用户态 Nginx 未静态编入 OpenSSL ${OPENSSL_VERSION}"
        log "目标机用户态版本/进程校验通过：Nginx ${NGINX_VERSION}/OpenSSL ${OPENSSL_VERSION}，Node ${node_v}"
    fi

    log "== 5/5 操作机：验收 HTTP/HTTPS/HTTP2/路由/敏感路径 =="
    if [ "$RUNTIME_MODE" = "user" ]; then
        conffile="${REMOTE_HOME}/tractor-poker-runtime/conf/deploy.conf"
        local remote_conf
        remote_conf="$(ssh_run "cat $(q "$conffile")")" || die "读取目标机用户态配置失败：${conffile}"
        local key expected got
        for key in "${CONF_KEYS[@]}"; do
            [ "$key" = "NGINX_TEMPLATE_SHA256" ] && continue
            expected="$(expected_conf_field "$key")"
            got="$(conf_text_field "$remote_conf" "$key")"
            [ "$got" = "$expected" ] || die "目标机用户态 deploy.conf 与操作机配置不一致：${key}（期望 ${expected:-<空>}，实际 ${got:-<空>}）"
        done
    fi
    tp_verify_site "$HOST" "$TLS_VERIFY"
    log "操作机侧验收通过（env=${DEPLOY_ENV} runtime=${RUNTIME_MODE} site=${SITE_MODE} tls=${TLS_MODE}）"
}

print_summary() {
    printf '\n[%s] 部署完成\n' "$TP_LOG_NAME"
    echo "  目标机：${REMOTE_USER}@${HOST}:${SSH_PORT}；形态：env=${DEPLOY_ENV} runtime=${RUNTIME_MODE} site=${SITE_MODE} tls=${TLS_MODE}"
    if [ "$SITE_MODE" = "split" ]; then
        echo "  门户（欢迎页）：https://${PORTAL_DOMAIN}$(tp_https_port_suffix "$HTTPS_PORT")/（同时覆盖 https://www.${PORTAL_DOMAIN}$(tp_https_port_suffix "$HTTPS_PORT")/）"
        echo "  游戏（子域名）：https://${GAME_DOMAIN}$(tp_https_port_suffix "$HTTPS_PORT")/（每次打开先展示 2 秒健康游戏忠告）"
        echo "  门户入口 /play/poker -> https://${GAME_DOMAIN}$(tp_https_port_suffix "$HTTPS_PORT")/"
    else
        echo "  站点（单域名）：https://${PUBLIC_HOST}$(tp_https_port_suffix "$HTTPS_PORT")/ 永远直接展示欢迎页"
        echo "  游戏入口 /play/poker -> ${GAME_BASE_PATH}（游戏）；根 /api/ 反代 Node"
    fi
    cat <<EOF
  源码版本：Nginx ${NGINX_VERSION}（OpenSSL ${OPENSSL_VERSION} / PCRE2 ${PCRE2_VERSION} / zlib ${ZLIB_VERSION}），Node v${NODE_VERSION}
  源码清单：env=${TP_SRC_ENV} version=${TP_SRC_VERSION_POLICY}，业务代码 ${TP_SRC_APP_ORIGIN}/${TP_SRC_APP_REF}@${TP_SRC_APP_COMMIT}
  目标机源码目录：${REMOTE_APP_SRC_DIR}；源码包目录：${REMOTE_SOURCE_DIR}
EOF
    if [ "$RUNTIME_MODE" = "system" ]; then
        cat <<EOF
  目标机部署目录：${REMOTE_REPO_DIR}；配置：/etc/tractor-poker/deploy.conf；root 作业日志：${REMOTE_WORK_DIR}/root-setup.log
  证书管理（root）：bash dep/tls-cert.sh issue|renew|status|deploy-hook（不使用 certbot --nginx 改配置）
EOF
        if [ "$SITE_MODE" = "split" ]; then
            echo "  证书域名建议：${PORTAL_HOSTS} ${GAME_DOMAIN}（共享 SAN，或 portal/game 独立证书目录）"
        else
            echo "  证书域名：${PUBLIC_HOST} -> ${PORTAL_CERT_DIR}"
        fi
    else
        cat <<EOF
  用户态运行目录：${REMOTE_HOME}/tractor-poker-runtime（Node/Nginx/证书/日志/启停脚本均在用户态）
  启停/状态：${REMOTE_HOME}/tractor-poker-runtime/bin/{start-all.sh,stop-all.sh,restart-all.sh,status.sh}
  证书：user 模式禁止 letsencrypt；test 用自签，production 用 manual（把 fullchain.pem/privkey.pem 放入 ${SSL_DIR}）
EOF
    fi
    cat <<EOF
  后续：
    1) 测试自签浏览器会有告警；生产请按 TLS_MODE 准备/签发正式证书后重新验收。
    2) 严格证书验收：重新执行本命令并加 --verify-tls（测试默认 --insecure；production 默认严格）。
    3) 云安全组仅开放 HTTP=${HTTP_PORT}/HTTPS=${HTTPS_PORT} 与受限 SSH；NODE_PORT=${NODE_PORT} 仅本机 ${NODE_HOST} 监听。
EOF
}

main() {
    parse_args "$@"
    validate_inputs
    if [ "$DRY_RUN" -eq 1 ]; then
        print_dry_run
        exit 0
    fi
    [ "$CONFIG_LOADED" -eq 1 ] || die "内部错误：配置校验未完成"
    prompt_for_ssh_key
    setup_local_env
    local login_note=""
    if [ -n "$SSH_KEY" ]; then login_note="；SSH 登录：ssh -i ${SSH_KEY}"; fi
    log "操作机仓库：${REPO_ROOT}；目标机：${REMOTE_USER}@${HOST}:${SSH_PORT}${login_note}"
    upload_and_prepare

    if [ "$RUNTIME_MODE" = "system" ]; then
        local remote_conf=""
        remote_conf="$(ssh_run "if [ -r /etc/tractor-poker/deploy.conf ]; then cat /etc/tractor-poker/deploy.conf; fi")" \
            || die "读取目标机 /etc/tractor-poker/deploy.conf 失败"
        if [ "$RECONFIGURE" -eq 0 ] && [ "$FORCE_NGINX_BUILD" -eq 0 ] && system_conf_matches "$remote_conf"; then
            ROOT_SETUP_SKIPPED=1
            log "目标机 deploy.conf（含 NGINX_TEMPLATE_SHA256）与本次配置完全匹配，自动跳过 root 初始化步骤；仅以普通用户 ${REMOTE_USER} 发布"
        else
            if [ "$RECONFIGURE" -eq 1 ]; then
                log "已指定 --reconfigure：强制重新执行 root 初始化"
            elif [ "$FORCE_NGINX_BUILD" -eq 1 ]; then
                log "已指定 --force-nginx-build：需要 root 重新编译 Nginx"
            else
                log "目标机配置缺失/不匹配，需要 root 执行首次初始化或配置变更"
            fi
            maybe_detect_passwordless_sudo
            run_root_setup
        fi
        run_user_deploy_system
    else
        log "用户态模式：跳过 root/sudo 探测与 root 作业，仅调用目标机普通用户脚本"
        run_user_deploy_user
    fi

    verify_target
    print_summary
}

main "$@"
