#!/usr/bin/env bash
# ============================================================
# tractor-poker 操作机侧部署脚本（在操作机执行，驱动生产/测试机上线）
# 操作机：仅负责校验源码包、上传、发起远端 root/普通用户脚本、验收
# 目标机：ecs-user 接收源码并部署；root 执行系统初始化与 Nginx 源码编译
#
# 源码版本基线（与 source/ 中六个包一致）：
#   nginx-1.31.11.tar.gz
#   openssl-4.1.1.tar.gz
#   pcre2-10.50.tar.gz
#   zlib-1.4.tar.gz
#   node-v24.22.0-linux-x64.tar.xz
#   tractor-poker.tar.gz
#
# 说明：
#   - 不要在仓库/脚本中硬编码真实内网 IP；通过 --host/--domain 传入。
#   - 默认 SSH 用户为 ecs-user；root 初始化默认通过 ecs-user 登录后 su 提权
#     （也可用 --root-method sudo）。远程 root SSH 直连不可用时不需要开启。
#   - SSH 登录支持密钥：交互执行时可输入 aliyunecs.pem 路径（等同
#     ssh -i aliyunecs.pem ecs-user@remoteip，免 SSH 密码）；非交互可用
#     --ssh-key <路径> 或环境变量 SSH_KEY 指定。留空则回退默认密钥/密码。
#   - 交互执行时由 ssh/su/sudo 自行提示输入密码；非交互/自动化执行可设置
#     环境变量 REMOTE_PASS、REMOTE_ROOT_PASS（不要把密码写入脚本或命令历史）。
#     使用密钥且无 REMOTE_ROOT_PASS 时，若目标机支持免密 sudo 会自动改用 sudo。
#   - 可选 --force-nginx-build 透传给 root 脚本，强制重编译 Nginx。
# ============================================================
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

NGINX_VERSION="1.31.11"
OPENSSL_VERSION="4.1.1"
PCRE2_VERSION="10.50"
ZLIB_VERSION="1.4"
NODE_VERSION="24.22.0"
SOURCE_FILES=(
    "nginx-${NGINX_VERSION}.tar.gz"
    "openssl-${OPENSSL_VERSION}.tar.gz"
    "pcre2-${PCRE2_VERSION}.tar.gz"
    "zlib-${ZLIB_VERSION}.tar.gz"
    "node-v${NODE_VERSION}-linux-x64.tar.xz"
    "tractor-poker.tar.gz"
)

HOST="${REMOTE_HOST:-}"
REMOTE_USER="${REMOTE_USER:-ecs-user}"
REMOTE_HOME="${REMOTE_HOME:-}"
DOMAIN="${DOMAIN:-}"
PORTAL_DOMAIN="${PORTAL_DOMAIN:-}"
GAME_DOMAIN="${GAME_DOMAIN:-}"
SITE_MODE=""
PORTAL_APEX=""
EMAIL="${EMAIL:-}"
SSH_PORT="${SSH_PORT:-22}"
SOURCE_DIR="${SOURCE_DIR:-$(cd "$REPO_ROOT/.." && pwd)/source}"
REMOTE_SOURCE_DIR=""
REMOTE_APP_SRC_DIR=""
REMOTE_WORK_DIR=""
REMOTE_REPO_DIR="/opt/tractor-poker"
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
TLS_VERIFY="${TLS_VERIFY:-0}"
FORCE_NGINX_BUILD=0
DRY_RUN=0
SKIP_VERIFY=0
ROOT_TIMEOUT="${ROOT_TIMEOUT:-5400}"
SSH_HOST_KEY_CHECKING="${SSH_HOST_KEY_CHECKING:-accept-new}"

TMP_DIR=""
SSH_CONTROL_PATH=""
ASKPASS_SCRIPT=""
SSH_COMMON_OPTS=()

log()  { printf '\n[local-user-deploy] %s\n' "$*"; }
warn() { printf '[local-user-deploy] 警告：%s\n' "$*" >&2; }
die()  { printf '[local-user-deploy] 错误：%s\n' "$*" >&2; exit 1; }
q()    { printf '%q' "$1"; }

usage() {
    cat <<'EOF'
用法（在操作机执行）：
  bash dep/local-user-deploy.sh --host <目标机地址> [选项]

必选：
  --host <IP或域名>          测试机/生产机地址（如 <TEST_HOST>、203.0.113.10）
                             示例使用 RFC 5737 文档地址，请勿写死真实内网 IP

域名选项（新部署推荐双域名；--domain 为旧单域名兼容）：
  --portal-domain <域名>     门户主域名（如 example.com 或 www.example.com），根路径展示欢迎页；
                             自动同时覆盖 apex 与 www
  --game-domain <域名>       游戏子域名（如 poker.example.com），根路径反代 Node 游戏
  --domain <域名或IP>        旧单域名兼容模式：根路径游戏、/welcome.html 欢迎页，默认等于 --host；
                             测试机可直接传 IP；不能与 --portal-domain/--game-domain 同时使用

常用选项：
  --email <邮箱>             可选，传给 root 脚本用于 certbot 提示（不自动签发）
  --user <SSH用户>           SSH 部署用户，默认 ecs-user
  --ssh-port <端口>          SSH 端口，默认 22
  --ssh-key <私钥路径>       SSH 私钥（如 aliyunecs.pem），等价 ssh -i，免 SSH 密码
                             也可用 -i <私钥路径> 或环境变量 SSH_KEY；支持 ~/ 与相对路径
  --source-dir <目录>        本地源码包目录，默认仓库上一级的 source/
  --repo-dir <绝对路径>      目标机代码部署目录，默认 /opt/tractor-poker
  --remote-home <目录>       目标机部署用户家目录，默认 /home/<user>
  --remote-source-dir <目录> 目标机源码包目录，默认 <家目录>/source
  --remote-app-src-dir <目录>目标机代码源目录，默认 <家目录>/tractor-poker-src
  --root-method <su|sudo>    root 初始化提权方式，默认 su（ecs-user 登录后 su）；
                             未显式指定且检测到免密 sudo 时自动改用 sudo
  --force-nginx-build        即使目标机已是同版本 Nginx 也重新源码编译
  --verify-tls               验收时校验证书（默认用 curl -k 兼容自签名占位证书）
  --skip-verify              跳过操作机侧的服务/HTTP 验收
  --dry-run                  仅检查本地源码包并打印计划，不连接目标机
  --help, -h                 显示本帮助

环境变量：
  REMOTE_HOST / REMOTE_USER / REMOTE_HOME / DOMAIN / PORTAL_DOMAIN / GAME_DOMAIN / EMAIL / SSH_PORT
  SSH_KEY / SOURCE_DIR / REMOTE_PASS / REMOTE_ROOT_PASS / TLS_VERIFY / ROOT_TIMEOUT
  SSH_HOST_KEY_CHECKING（默认 accept-new）

示例：
  # 交互测试机单域名兼容（自签名证书，验收自动加 -k）
  # 未设 REMOTE_PASS 时脚本会提示输入私钥路径；输入 aliyunecs.pem 路径即可免 SSH 密码
  bash dep/local-user-deploy.sh --host 203.0.113.10 --domain 203.0.113.10

  # 测试机非交互使用私钥（不再需要 REMOTE_PASS；su/sudo 密码按需另设 REMOTE_ROOT_PASS）
  bash dep/local-user-deploy.sh --host 203.0.113.10 --domain 203.0.113.10 \
    --ssh-key /path/to/aliyunecs.pem

  # 双域名部署：门户主域名 + 游戏子域名（推荐；示例域名为 RFC 文档占位）
  bash dep/local-user-deploy.sh --host <TEST_HOST> \
    --portal-domain example.com --game-domain poker.example.com \
    --ssh-key /path/to/aliyunecs.pem

  # 生产机（非交互密码示例；密码仅放环境变量，执行后立即 unset）
  # export REMOTE_PASS='***' REMOTE_ROOT_PASS='***'
  bash dep/local-user-deploy.sh --host 203.0.113.20 \
    --portal-domain example.com --game-domain poker.example.com \
    --verify-tls --source-dir ../source
  unset REMOTE_PASS REMOTE_ROOT_PASS

流程（操作机 => 目标机）：
  1) 操作机校验 6 个源码包，使用 SSH 密钥（ssh -i）或密码上传到目标机 ~/source/，
     解压业务包并覆盖当前 dep/ 脚本
  2) 目标机 root 执行 ecs-root-setup.sh：安装 Node v24.22.0（本地 tar），
     源码编译 Nginx 1.31.11（OpenSSL 4.1.1 / PCRE2 10.50 / zlib 1.4），
     初始化 systemd、Nginx、证书占位、受限 sudoers、deploy.conf
  3) 目标机 ecs-user 执行 ecs-user-deploy.sh：备份、同步、语法检查、重启、本机探活
  4) 操作机校验目标机服务/版本，并从操作机 curl 验收 HTTPS/HTTP2/敏感路径
EOF
}

parse_args() {
    while [ $# -gt 0 ]; do
        case "$1" in
            --host)             [ $# -ge 2 ] || die "--host 缺少参数"; HOST="$2"; shift 2 ;;
            --host=*)           HOST="${1#*=}"; shift ;;
            --domain)           [ $# -ge 2 ] || die "--domain 缺少参数"; DOMAIN="$2"; shift 2 ;;
            --domain=*)         DOMAIN="${1#*=}"; shift ;;
            --portal-domain)    [ $# -ge 2 ] || die "--portal-domain 缺少参数"; PORTAL_DOMAIN="$2"; shift 2 ;;
            --portal-domain=*)  PORTAL_DOMAIN="${1#*=}"; shift ;;
            --game-domain)      [ $# -ge 2 ] || die "--game-domain 缺少参数"; GAME_DOMAIN="$2"; shift 2 ;;
            --game-domain=*)    GAME_DOMAIN="${1#*=}"; shift ;;
            --email)            [ $# -ge 2 ] || die "--email 缺少参数"; EMAIL="$2"; shift 2 ;;
            --email=*)          EMAIL="${1#*=}"; shift ;;
            --user)             [ $# -ge 2 ] || die "--user 缺少参数"; REMOTE_USER="$2"; shift 2 ;;
            --user=*)           REMOTE_USER="${1#*=}"; shift ;;
            --ssh-port)         [ $# -ge 2 ] || die "--ssh-port 缺少参数"; SSH_PORT="$2"; shift 2 ;;
            --ssh-port=*)       SSH_PORT="${1#*=}"; shift ;;
            --ssh-key)          [ $# -ge 2 ] || die "--ssh-key 缺少参数"; SSH_KEY="$2"; shift 2 ;;
            --ssh-key=*)        SSH_KEY="${1#*=}"; shift ;;
            -i)                 [ $# -ge 2 ] || die "-i 缺少私钥路径"; SSH_KEY="$2"; shift 2 ;;
            --source-dir)       [ $# -ge 2 ] || die "--source-dir 缺少参数"; SOURCE_DIR="$2"; shift 2 ;;
            --source-dir=*)     SOURCE_DIR="${1#*=}"; shift ;;
            --repo-dir)         [ $# -ge 2 ] || die "--repo-dir 缺少参数"; REMOTE_REPO_DIR="$2"; shift 2 ;;
            --repo-dir=*)       REMOTE_REPO_DIR="${1#*=}"; shift ;;
            --remote-home)      [ $# -ge 2 ] || die "--remote-home 缺少参数"; REMOTE_HOME="$2"; shift 2 ;;
            --remote-home=*)    REMOTE_HOME="${1#*=}"; shift ;;
            --remote-source-dir) [ $# -ge 2 ] || die "--remote-source-dir 缺少参数"; REMOTE_SOURCE_DIR="$2"; shift 2 ;;
            --remote-source-dir=*) REMOTE_SOURCE_DIR="${1#*=}"; shift ;;
            --remote-app-src-dir) [ $# -ge 2 ] || die "--remote-app-src-dir 缺少参数"; REMOTE_APP_SRC_DIR="$2"; shift 2 ;;
            --remote-app-src-dir=*) REMOTE_APP_SRC_DIR="${1#*=}"; shift ;;
            --root-method)      [ $# -ge 2 ] || die "--root-method 缺少参数"; ROOT_METHOD="$2"; ROOT_METHOD_EXPLICIT=1; shift 2 ;;
            --root-method=*)    ROOT_METHOD="${1#*=}"; ROOT_METHOD_EXPLICIT=1; shift ;;
            --force-nginx-build) FORCE_NGINX_BUILD=1; shift ;;
            --verify-tls)       TLS_VERIFY=1; shift ;;
            --skip-verify)      SKIP_VERIFY=1; shift ;;
            --dry-run)          DRY_RUN=1; shift ;;
            --help|-h)          usage; exit 0 ;;
            *)                  die "未知参数：$1（--help 查看用法）" ;;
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
        die "SSH 私钥权限过于宽松（当前 ${perm}，OpenSSH 会拒绝使用）：请先执行 chmod 600 ${p} 后重试"
    fi
    SSH_KEY="$p"
}

prompt_for_ssh_key() {
    [ -z "$SSH_KEY" ] || return 0
    [ -z "$REMOTE_PASS" ] || return 0
    [ -t 0 ] || return 0
    local input
    printf '\n[local-user-deploy] SSH 登录方式：\n'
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

validate_inputs() {
    [ -n "$HOST" ] || die "必须指定 --host（例如 --host 203.0.113.10），不要把真实 IP 写死在脚本中"
    case "$HOST" in
        *[!A-Za-z0-9.:-]*) die "--host 格式非法：$HOST" ;;
    esac
    [[ "$REMOTE_USER" =~ ^[a-z_][a-z0-9_-]*$ ]] || die "--user 仅允许小写字母、数字、下划线与连字符"
    [[ "$SSH_PORT" =~ ^[0-9]+$ ]] && [ "$SSH_PORT" -ge 1 ] && [ "$SSH_PORT" -le 65535 ] || die "--ssh-port 非法：$SSH_PORT"
    if [ -n "$PORTAL_DOMAIN" ] || [ -n "$GAME_DOMAIN" ]; then
        [ -z "$DOMAIN" ] || die "不要同时指定 --domain 与 --portal-domain/--game-domain（--domain 为旧单域名兼容模式）"
        [ -n "$PORTAL_DOMAIN" ] && [ -n "$GAME_DOMAIN" ] || die "双域名模式需同时指定 --portal-domain 与 --game-domain"
        local _d
        for _d in "$PORTAL_DOMAIN" "$GAME_DOMAIN"; do
            case "$_d" in
                *[!A-Za-z0-9.-]*|.*|*.) die "域名格式非法：$_d" ;;
            esac
            [ "${#_d}" -le 253 ] || die "域名过长：$_d"
            if [[ "$_d" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]; then
                die "双域名模式需使用域名而非 IP：$_d（测试机单域名兼容请用 --domain IP）"
            fi
        done
        case "$PORTAL_DOMAIN" in
            www.*) PORTAL_APEX="${PORTAL_DOMAIN#www.}" ;;
            *)     PORTAL_APEX="$PORTAL_DOMAIN" ;;
        esac
        [ -n "$PORTAL_APEX" ] || die "--portal-domain 非法：$PORTAL_DOMAIN"
        [ "$GAME_DOMAIN" != "$PORTAL_APEX" ] || die "--game-domain 不能与门户主域名相同：$GAME_DOMAIN"
        [ "$GAME_DOMAIN" != "www.${PORTAL_APEX}" ] || die "--game-domain 不能是门户 www 域名：$GAME_DOMAIN"
        SITE_MODE="split"
    else
        if [ -z "$DOMAIN" ]; then
            DOMAIN="$HOST"
        fi
        case "$DOMAIN" in
            *[!A-Za-z0-9.-]*|.*|*.) die "--domain 格式非法：$DOMAIN" ;;
        esac
        [ "${#DOMAIN}" -le 253 ] || die "--domain 过长：$DOMAIN"
        SITE_MODE="single"
        PORTAL_DOMAIN="$DOMAIN"
        GAME_DOMAIN="$DOMAIN"
        PORTAL_APEX="$DOMAIN"
    fi
    if [ -n "$EMAIL" ]; then
        [[ "$EMAIL" =~ ^[^[:space:]]+@[^[:space:]]+$ ]] || die "--email 格式非法：$EMAIL"
    fi
    [ "$ROOT_METHOD" = "su" ] || [ "$ROOT_METHOD" = "sudo" ] || die "--root-method 仅支持 su 或 sudo"
    [[ "$ROOT_TIMEOUT" =~ ^[0-9]+$ ]] && [ "$ROOT_TIMEOUT" -ge 60 ] || die "ROOT_TIMEOUT 必须是 >=60 的秒数：$ROOT_TIMEOUT"
    [ "$TLS_VERIFY" = "0" ] || [ "$TLS_VERIFY" = "1" ] || die "TLS_VERIFY 仅支持 0 或 1：$TLS_VERIFY"
    [ -n "$REMOTE_HOME" ] || REMOTE_HOME="/home/${REMOTE_USER}"
    [ -n "$REMOTE_SOURCE_DIR" ] || REMOTE_SOURCE_DIR="${REMOTE_HOME}/source"
    [ -n "$REMOTE_APP_SRC_DIR" ] || REMOTE_APP_SRC_DIR="${REMOTE_HOME}/tractor-poker-src"
    [ -n "$REMOTE_WORK_DIR" ] || REMOTE_WORK_DIR="${REMOTE_HOME}/.local-user-deploy"
    for p in "$REMOTE_HOME" "$REMOTE_SOURCE_DIR" "$REMOTE_APP_SRC_DIR" "$REMOTE_WORK_DIR" "$REMOTE_REPO_DIR"; do
        [[ "$p" =~ ^/[A-Za-z0-9_./-]+$ ]] || die "远端路径必须是绝对路径且只含字母数字与 _./-：$p"
    done
    case "$REMOTE_REPO_DIR" in
        /home|/home/*|/root|/root/*) die "--repo-dir 不能位于 /home 或 /root（systemd 服务启用 ProtectHome=true）" ;;
    esac
    if [ -n "$SSH_KEY" ]; then
        resolve_ssh_key "$SSH_KEY"
    fi
    [ -d "$SOURCE_DIR" ] || die "找不到本地源码目录：$SOURCE_DIR（可通过 --source-dir 指定）"
    for f in "${SOURCE_FILES[@]}"; do
        [ -s "${SOURCE_DIR}/${f}" ] || die "缺少源码包：${SOURCE_DIR}/${f}"
    done
    for f in ecs-root-setup.sh ecs-user-deploy.sh nginx.conf nginx.single.conf welcome.html; do
        [ -s "${REPO_ROOT}/dep/${f}" ] || die "当前仓库缺少 DEP 文件：${REPO_ROOT}/dep/${f}"
    done
    command -v ssh >/dev/null 2>&1 || die "操作机缺少 ssh"
    command -v scp >/dev/null 2>&1 || die "操作机缺少 scp"
    command -v tar >/dev/null 2>&1 || die "操作机缺少 tar"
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
    if [ -n "$REMOTE_ROOT_PASS" ]; then
        if ! command -v python3 >/dev/null 2>&1 || ! python3 -c 'import pexpect' >/dev/null 2>&1; then
            if [ ! -t 0 ]; then
                die "非交互提权需要本地 python3 与 pexpect（用于自动应答 su/sudo 密码）；或改用交互终端执行"
            fi
            warn "未检测到 python3 或 pexpect，将改用交互方式输入 root 密码（REMOTE_ROOT_PASS 被忽略）"
        fi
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

print_dry_run() {
    local ssh_mode target_desc
    if [ -n "$SSH_KEY" ]; then
        ssh_mode="ssh -i ${SSH_KEY}"
    elif [ -n "$REMOTE_PASS" ]; then
        ssh_mode="密码登录（REMOTE_PASS）"
    else
        ssh_mode="交互选择（可输入私钥路径；留空则默认密钥/密码）"
    fi
    if [ "$SITE_MODE" = "split" ]; then
        target_desc="双域名：门户 ${PORTAL_DOMAIN}（apex=${PORTAL_APEX} + www.${PORTAL_APEX}）→ 欢迎页；游戏 ${GAME_DOMAIN} → 游戏"
    else
        target_desc="单域名兼容：${DOMAIN}（/ 游戏，/welcome.html 欢迎页）"
    fi
    cat <<EOF
[dry-run] 操作机仓库：${REPO_ROOT}
[dry-run] 目标机：${REMOTE_USER}@${HOST}:${SSH_PORT}（SSH 用户），SSH 登录：${ssh_mode}，${target_desc}
[dry-run] 本地源码目录：${SOURCE_DIR}
[dry-run] 源码版本：Nginx ${NGINX_VERSION} + OpenSSL ${OPENSSL_VERSION} + PCRE2 ${PCRE2_VERSION} + zlib ${ZLIB_VERSION}；Node v${NODE_VERSION}
[dry-run] 目标机路径：源码包 ${REMOTE_SOURCE_DIR}；代码源 ${REMOTE_APP_SRC_DIR}；部署 ${REMOTE_REPO_DIR}
[dry-run] root 提权方式：${ROOT_METHOD}；强制重编译 Nginx：${FORCE_NGINX_BUILD}
[dry-run] 计划：
  1. 操作机校验 6 个源码包，上传到目标机并校验 SHA-256
  2. 目标机解压 tractor-poker.tar.gz，覆盖当前仓库 dep/ 脚本与模板
  3. 目标机 root 执行 ecs-root-setup.sh（Node tar 安装、源码编译 Nginx、systemd/Nginx/sudoers/deploy.conf）
  4. 目标机 ecs-user 执行 ecs-user-deploy.sh（备份、rsync、语法检查、重启、本机探活）
  5. 操作机校验服务与源码版本，并从操作机验收 HTTP/HTTPS/敏感路径
EOF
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
    log "目标机解压业务源码包并覆盖当前仓库 dep/ 脚本（确保使用更新后的 ecs-root-setup.sh / ecs-user-deploy.sh / nginx.conf / nginx.single.conf）"
    ssh_run "set -e; rm -rf $(q "$REMOTE_APP_SRC_DIR"); mkdir -p $(q "$REMOTE_APP_SRC_DIR"); tar -xzf $(q "${REMOTE_SOURCE_DIR}/tractor-poker.tar.gz") --strip-components=1 -C $(q "$REMOTE_APP_SRC_DIR"); test -s $(q "${REMOTE_APP_SRC_DIR}/server.js"); test -s $(q "${REMOTE_APP_SRC_DIR}/index.html")" \
        || die "目标机解压 tractor-poker.tar.gz 失败"
    tar -C "$REPO_ROOT" -czf "${TMP_DIR}/dep-overlay.tar.gz" dep
    scp_put "${TMP_DIR}/dep-overlay.tar.gz" "${REMOTE_WORK_DIR}/dep-overlay.tar.gz" || die "上传 dep 覆盖包失败"
    ssh_run "set -e; tar -xzf $(q "${REMOTE_WORK_DIR}/dep-overlay.tar.gz") -C $(q "$REMOTE_APP_SRC_DIR"); chmod 755 $(q "${REMOTE_APP_SRC_DIR}/dep/ecs-root-setup.sh") $(q "${REMOTE_APP_SRC_DIR}/dep/ecs-user-deploy.sh"); chmod 644 $(q "${REMOTE_APP_SRC_DIR}/dep/nginx.conf") $(q "${REMOTE_APP_SRC_DIR}/dep/nginx.single.conf") $(q "${REMOTE_APP_SRC_DIR}/dep/welcome.html")" \
        || die "目标机覆盖 dep/ 脚本失败"
}

write_root_wrapper() {
    local name="$1" body_local="$2"
    scp_put "$body_local" "${REMOTE_WORK_DIR}/${name}.body.sh" || die "上传 root 作业脚本失败：${name}"
    cat > "${TMP_DIR}/${name}.wrap.sh" <<EOF
#!/usr/bin/env bash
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
    # 后台执行 root 作业，避免长编译占用交互 SSH；用拆分字符串避免命令回显误匹配标记。
    # sleep 2 给 nohup 子进程留出脱离终端/ControlMaster 会话的时间，避免刚启动即被 SIGHUP 回收。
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

run_root_setup() {
    log "== 2/5 目标机（root）：系统初始化与 Nginx 源码编译 =="
    local body="${TMP_DIR}/root-setup.body.sh"
    {
        printf '#!/usr/bin/env bash\nset -euo pipefail\n'
        printf 'bash %q' "${REMOTE_APP_SRC_DIR}/dep/ecs-root-setup.sh"
        if [ "$SITE_MODE" = "split" ]; then
            printf ' --portal-domain %q --game-domain %q' "$PORTAL_DOMAIN" "$GAME_DOMAIN"
        else
            printf ' --domain %q' "$DOMAIN"
        fi
        printf ' --deploy-user %q --repo-dir %q --source-dir %q --node-tarball %q' \
            "$REMOTE_USER" "$REMOTE_REPO_DIR" \
            "$REMOTE_SOURCE_DIR" \
            "${REMOTE_SOURCE_DIR}/node-v${NODE_VERSION}-linux-x64.tar.xz"
        if [ -n "$EMAIL" ]; then
            printf ' --email %q' "$EMAIL"
        fi
        if [ "$FORCE_NGINX_BUILD" -eq 1 ]; then
            printf ' --force-nginx-build'
        fi
        printf '\n'
    } > "$body"
    write_root_wrapper "root-setup" "$body"
    start_root_job "root-setup"
    wait_root_job "root-setup" "$ROOT_TIMEOUT"
}

run_user_deploy() {
    log "== 3/5 目标机（${REMOTE_USER}）：同步代码、备份、重启与探活 =="
    ssh_run "set -e; cd $(q "$REMOTE_APP_SRC_DIR"); bash dep/ecs-user-deploy.sh --source $(q "$REMOTE_APP_SRC_DIR")" \
        || die "目标机 ecs-user-deploy.sh 执行失败"
}

verify_target() {
    log "== 4/5 操作机：校验目标机服务与源码版本 =="
    local nginx_v node_v
    nginx_v="$(ssh_run "/usr/sbin/nginx -V 2>&1 | head -n 4")" || die "读取目标机 Nginx 版本失败"
    printf '%s\n' "$nginx_v"
    [[ "$nginx_v" == *"nginx/${NGINX_VERSION}"* ]] || die "目标机 Nginx 不是源码包版本 ${NGINX_VERSION}"
    [[ "$nginx_v" == *"built with OpenSSL ${OPENSSL_VERSION}"* ]] || die "目标机 Nginx 未静态编入 OpenSSL ${OPENSSL_VERSION}"
    node_v="$(ssh_run "node -v" | tr -d '[:space:]')" || die "读取目标机 Node 版本失败"
    [ "$node_v" = "v${NODE_VERSION}" ] || die "目标机 Node 版本为 ${node_v}，期望 v${NODE_VERSION}（由 node-v${NODE_VERSION}-linux-x64.tar.xz 安装）"
    ssh_run 'set -e; for u in nginx tractor-poker; do a=$(systemctl is-active "$u"); echo "$u active=$a"; [ "$a" = active ]; e=$(systemctl is-enabled "$u"); echo "$u enabled=$e"; [ "$e" = enabled ]; done' \
        || die "目标机 nginx/tractor-poker 服务未处于 active/enabled"
    ssh_run "sudo -n /usr/bin/systemctl is-active tractor-poker >/dev/null" \
        || die "目标机受限 sudo（ecs-user 控制 tractor-poker）校验失败"
    log "目标机版本与服务校验通过：Nginx ${NGINX_VERSION}/OpenSSL ${OPENSSL_VERSION}，Node ${node_v}"

    if [ "$SKIP_VERIFY" -eq 1 ]; then
        log "已指定 --skip-verify，跳过操作机侧 HTTP 验收"
        return 0
    fi
    log "== 5/5 操作机：验收 HTTPS/HTTP2/敏感路径 =="
    local curl_common=() verify_hosts=() rh http_code https_code welcome_code rooms code h2 body
    local curl_version
    if [ "$TLS_VERIFY" -eq 0 ]; then
        curl_common+=(-k)
        warn "当前为自签名/未强制校验证书模式（curl -k）；正式证书就绪后可加 --verify-tls"
    fi
    if [ "$SITE_MODE" = "split" ]; then
        verify_hosts=("$PORTAL_APEX" "www.${PORTAL_APEX}" "$GAME_DOMAIN")
    else
        verify_hosts=("$DOMAIN")
    fi
    for rh in "${verify_hosts[@]}"; do
        if [ "$rh" != "$HOST" ]; then
            curl_common+=(--resolve "${rh}:80:${HOST}" --resolve "${rh}:443:${HOST}")
        fi
    done
    for rh in "${verify_hosts[@]}"; do
        http_code="$(curl -sS --max-time 15 -o /dev/null -w '%{http_code}' "${curl_common[@]}" "http://${rh}/")" \
            || die "操作机访问 http://${rh}/ 失败"
        case "$http_code" in
            301|302|307|308) log "HTTP 80 -> HTTPS 跳转正常（${rh}: ${http_code}）" ;;
            *) die "HTTP 80 期望 ${rh} 跳转到 HTTPS，实际返回 ${http_code}" ;;
        esac
    done

    if [ "$SITE_MODE" = "split" ]; then
        local portal_host play_meta play_code play_target
        for portal_host in "$PORTAL_APEX" "www.${PORTAL_APEX}"; do
            https_code="$(curl -sS --max-time 15 -o /dev/null -w '%{http_code}' "${curl_common[@]}" "https://${portal_host}/")" \
                || die "操作机访问 https://${portal_host}/ 失败"
            [ "$https_code" = "200" ] || die "门户 https://${portal_host}/ 期望 200，实际 ${https_code}"
            body="$(curl -fsS --max-time 15 "${curl_common[@]}" "https://${portal_host}/")" \
                || die "读取门户首页失败：https://${portal_host}/"
            [[ "$body" == *"主题 · topic"* ]] || die "门户首页内容异常：未看到欢迎页标记（${portal_host}）"
            welcome_code="$(curl -sS --max-time 15 -o /dev/null -w '%{http_code}' "${curl_common[@]}" "https://${portal_host}/welcome.html")" \
                || die "操作机访问 https://${portal_host}/welcome.html 失败"
            [ "$welcome_code" = "200" ] || die "门户 /welcome.html 期望 200，实际 ${welcome_code}"
        done
        https_code="$(curl -sS --max-time 15 -o /dev/null -w '%{http_code}' "${curl_common[@]}" "https://${PORTAL_APEX}/img/favicon.png")" \
            || die "操作机访问门户 /img/favicon.png 失败"
        [ "$https_code" = "200" ] || die "门户 /img/favicon.png 期望 200，实际 ${https_code}"
        play_meta="$(curl -sS --max-time 15 -o /dev/null -w '%{http_code} %{redirect_url}' "${curl_common[@]}" "https://${PORTAL_APEX}/play/poker")" \
            || die "操作机访问门户 /play/poker 失败"
        play_code="${play_meta%% *}"
        play_target="${play_meta#* }"
        [ "$play_code" = "302" ] && [ "$play_target" = "https://${GAME_DOMAIN}/" ] \
            || die "门户 /play/poker 期望 302 https://${GAME_DOMAIN}/，实际 ${play_meta}"
        log "门户欢迎页入口正常：apex/www 均 200，/play/poker -> https://${GAME_DOMAIN}/"

        for p in /server.js /dep/welcome.html /README.md /test/server.js /.git/config /data/ /api/rooms; do
            code="$(curl -sS --max-time 15 -o /dev/null -w '%{http_code}' "${curl_common[@]}" "https://${PORTAL_APEX}${p}")" \
                || die "访问门户路径 ${p} 失败"
            echo "  门户 ${p} -> ${code}"
            [ "$code" = "404" ] || die "门户 ${p} 期望 404，实际 ${code}（门户不应暴露源码/API）"
        done

        https_code="$(curl -sS --max-time 15 -o /dev/null -w '%{http_code}' "${curl_common[@]}" "https://${GAME_DOMAIN}/")" \
            || die "操作机访问 https://${GAME_DOMAIN}/ 失败"
        [ "$https_code" = "200" ] || die "游戏 https://${GAME_DOMAIN}/ 期望 200，实际 ${https_code}"
        body="$(curl -fsS --max-time 15 "${curl_common[@]}" "https://${GAME_DOMAIN}/")" \
            || die "读取游戏首页失败：https://${GAME_DOMAIN}/"
        [[ "$body" == *'id="healthGameNotice"'* && "$body" == *"健康游戏忠告"* ]] \
            || die "游戏首页缺少首屏健康游戏忠告遮罩标记"
        rooms="$(curl -sS --max-time 15 "${curl_common[@]}" "https://${GAME_DOMAIN}/api/rooms")" \
            || die "操作机访问游戏 /api/rooms 失败"
        [[ "$rooms" == *'"rooms"'* ]] || die "游戏 /api/rooms 返回内容异常：${rooms}"
        for p in /server.js /welcome.html /welcome /dep/welcome.html /README.md /test/server.js /.git/config /data/; do
            code="$(curl -sS --max-time 15 -o /dev/null -w '%{http_code}' "${curl_common[@]}" "https://${GAME_DOMAIN}${p}")" \
                || die "访问游戏敏感路径 ${p} 失败"
            echo "  游戏 ${p} -> ${code}"
            [ "$code" = "404" ] || die "游戏敏感路径 ${p} 期望 404，实际 ${code}"
        done
        curl_version="$(curl -V 2>/dev/null || true)"
        if [[ "$curl_version" == *HTTP2* ]]; then
            local h2_host
            for h2_host in "$PORTAL_APEX" "$GAME_DOMAIN"; do
                h2="$(curl -sS --max-time 15 --http2 -o /dev/null -w '%{http_version}' "${curl_common[@]}" "https://${h2_host}/")" \
                    || die "HTTP/2 验收失败：${h2_host}"
                echo "  ${h2_host} HTTPS HTTP version -> ${h2}"
                [ "$h2" = "2" ] || die "期望 ${h2_host} 使用 HTTP/2，实际 HTTP/${h2}"
            done
        fi
        log "操作机侧验收通过（双域名）：门户 apex/www 欢迎页 200，游戏 / 与 /api/rooms 正常，健康忠告标记存在，敏感路径全部 404"
        return 0
    fi

    http_code="$(curl -sS --max-time 15 -o /dev/null -w '%{http_code}' "${curl_common[@]}" "https://${DOMAIN}/")" \
        || die "操作机访问 https://${DOMAIN}/ 失败"
    [ "$http_code" = "200" ] || die "HTTPS 根路径期望 200，实际 ${http_code}"
    body="$(curl -fsS --max-time 15 "${curl_common[@]}" "https://${DOMAIN}/")" \
        || die "读取游戏首页失败：https://${DOMAIN}/"
    [[ "$body" == *'id="healthGameNotice"'* && "$body" == *"健康游戏忠告"* ]] \
        || die "游戏首页缺少首屏健康游戏忠告遮罩标记"
    welcome_code="$(curl -sS --max-time 15 -o /dev/null -w '%{http_code}' "${curl_common[@]}" "https://${DOMAIN}/welcome.html")" \
        || die "操作机访问 /welcome.html 失败"
    [ "$welcome_code" = "200" ] || die "/welcome.html 期望 200，实际 ${welcome_code}"
    rooms="$(curl -sS --max-time 15 "${curl_common[@]}" "https://${DOMAIN}/api/rooms")" \
        || die "操作机访问 /api/rooms 失败"
    [[ "$rooms" == *'"rooms"'* ]] || die "/api/rooms 返回内容异常：${rooms}"
    for p in /server.js /dep/welcome.html /README.md /test/server.js /.git/config /data/; do
        code="$(curl -sS --max-time 15 -o /dev/null -w '%{http_code}' "${curl_common[@]}" "https://${DOMAIN}${p}")" \
            || die "访问敏感路径 ${p} 失败"
        echo "  ${p} -> ${code}"
        [ "$code" = "404" ] || die "敏感路径 ${p} 期望 404，实际 ${code}"
    done
    curl_version="$(curl -V 2>/dev/null || true)"
    if [[ "$curl_version" == *HTTP2* ]]; then
        h2="$(curl -sS --max-time 15 --http2 -o /dev/null -w '%{http_version}' "${curl_common[@]}" "https://${DOMAIN}/")" \
            || die "HTTP/2 验收失败"
        echo "  HTTPS HTTP version -> ${h2}"
        [ "$h2" = "2" ] || die "期望 HTTP/2，实际 HTTP/${h2}"
    fi
    log "操作机侧验收通过（单域名兼容）：/、/welcome.html 200，/api/rooms 正常，健康忠告标记存在，敏感路径全部 404"
}

print_summary() {
    printf '\n[local-user-deploy] 部署完成\n'
    echo "  目标机：${REMOTE_USER}@${HOST}:${SSH_PORT}"
    if [ "$SITE_MODE" = "split" ]; then
        echo "  门户（欢迎页）：https://${PORTAL_DOMAIN}/ （同时覆盖 https://${PORTAL_APEX}/ 与 https://www.${PORTAL_APEX}/）"
        echo "  游戏（子域名）：https://${GAME_DOMAIN}/ （每次打开先展示 2 秒健康游戏忠告）"
    else
        echo "  站点（单域名兼容）：https://${DOMAIN}/ （/ 为游戏且含 2 秒健康忠告，/welcome.html 为欢迎页）"
    fi
    cat <<EOF
  源码版本：Nginx ${NGINX_VERSION}（OpenSSL ${OPENSSL_VERSION} / PCRE2 ${PCRE2_VERSION} / zlib ${ZLIB_VERSION}），Node v${NODE_VERSION}
  目标机源码目录：${REMOTE_APP_SRC_DIR}
  目标机部署目录：${REMOTE_REPO_DIR}
  目标机 root 作业日志：${REMOTE_WORK_DIR}/root-setup.log
  后续：
    1) 测试机可继续使用自签证书（浏览器会有告警）；生产机请在目标机替换正式证书后以 root 执行：
       nginx -t && systemctl reload nginx
       双域名需使用覆盖门户 apex/www 与游戏子域名的 SAN 共享证书或通配符证书
    2) 生产机确认云安全组/防火墙仅开放 80/443 与受限 SSH，禁止放行 8080
EOF
    if [ "$SITE_MODE" = "split" ]; then
        cat <<EOF
    3) 已替换正式证书后可用 --verify-tls 重新验收：
       bash dep/local-user-deploy.sh --host ${HOST} --portal-domain ${PORTAL_DOMAIN} --game-domain ${GAME_DOMAIN} --verify-tls
EOF
    else
        cat <<EOF
    3) 已替换正式证书后可用 --verify-tls 重新验收：
       bash dep/local-user-deploy.sh --host ${HOST} --domain ${DOMAIN} --verify-tls
EOF
    fi
}

main() {
    parse_args "$@"
    validate_inputs
    if [ "$DRY_RUN" -eq 1 ]; then
        print_dry_run
        exit 0
    fi
    prompt_for_ssh_key
    setup_local_env
    local login_note=""
    if [ -n "$SSH_KEY" ]; then
        login_note="；SSH 登录：ssh -i ${SSH_KEY}"
    fi
    if [ "$SITE_MODE" = "split" ]; then
        log "操作机仓库：${REPO_ROOT}；目标机：${REMOTE_USER}@${HOST}:${SSH_PORT}；双域名：门户 ${PORTAL_DOMAIN} / 游戏 ${GAME_DOMAIN}${login_note}"
    else
        log "操作机仓库：${REPO_ROOT}；目标机：${REMOTE_USER}@${HOST}:${SSH_PORT}；单域名兼容：${DOMAIN}${login_note}"
    fi
    upload_and_prepare
    maybe_detect_passwordless_sudo
    run_root_setup
    run_user_deploy
    verify_target
    print_summary
}

main "$@"
