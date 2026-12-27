#!/usr/bin/env bash
# ============================================================
# tractor-poker 阿里云 ECS（Ubuntu 22.04 64 位，2 核 2GB）系统初始化脚本
# 执行身份：root（高权限，仅需执行一次；可重复执行，幂等）
# 负责：系统基线、Node 20 LTS、swap、目录/账号权限、systemd、Nginx、证书占位、
#       journald 上限、受限 sudoers 与 /etc/tractor-poker/deploy.conf
# 不负责：同步业务代码、重启/探活业务服务（由 ecs-user 执行 ecs-user-deploy.sh）
# 注意：脚本不启用 ufw，避免误断 SSH；公网访问控制请在阿里云安全组完成。
# ============================================================
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TEMPLATE_NGINX="$SCRIPT_DIR/nginx.conf"

DOMAIN=""
EMAIL=""
DEPLOY_USER="ecs-user"
REPO_DIR="/opt/tractor-poker"
DATA_DIR="/var/lib/tractor-poker/data"
SERVICE_NAME="tractor-poker"
SWAP_FILE="/swapfile"
SWAP_SIZE="2G"
SWAP_MB=2048
STAMP="$(date +%Y%m%d-%H%M%S)"
TMP_FILES=()
CERT_GENERATED=0
NGINX_CHANGED=0
UNIT_CHANGED=0

log()  { printf '\n[ecs-root-setup] %s\n' "$*"; }
warn() { printf '[ecs-root-setup] 警告：%s\n' "$*" >&2; }
die()  { printf '[ecs-root-setup] 错误：%s\n' "$*" >&2; exit 1; }
cleanup() {
    local f
    for f in "${TMP_FILES[@]:-}"; do
        [ -n "$f" ] && rm -f "$f" 2>/dev/null || true
    done
}
trap cleanup EXIT

usage() {
    cat <<'EOF'
用法（root）：
  sudo bash dep/ecs-root-setup.sh --domain <域名> [选项]

必选：
  --domain <域名>          例如 poker.example.com（需已解析到本机公网 IP）

可选：
  --email <邮箱>          后续 certbot 申请证书用（仅写入提示，不自动签发）
  --deploy-user <用户>    普通部署账号，默认 ecs-user
  --repo-dir <绝对路径>   代码部署目录，默认 /opt/tractor-poker
  --swap-size <大小>      swap 大小，如 2G/512M，默认 2G（建议 2G）
  --help, -h              显示本帮助

示例：
  sudo bash dep/ecs-root-setup.sh --domain poker.example.com --email ops@example.com
之后切换到普通用户部署：
  sudo -iu ecs-user
  bash ~/tractor-poker-src/dep/ecs-user-deploy.sh --source ~/tractor-poker-src
EOF
}

while [ $# -gt 0 ]; do
    case "$1" in
        --domain)       [ $# -ge 2 ] || die "--domain 缺少参数"; DOMAIN="$2"; shift 2 ;;
        --domain=*)     DOMAIN="${1#*=}"; shift ;;
        --email)        [ $# -ge 2 ] || die "--email 缺少参数"; EMAIL="$2"; shift 2 ;;
        --email=*)      EMAIL="${1#*=}"; shift ;;
        --deploy-user)  [ $# -ge 2 ] || die "--deploy-user 缺少参数"; DEPLOY_USER="$2"; shift 2 ;;
        --deploy-user=*) DEPLOY_USER="${1#*=}"; shift ;;
        --repo-dir)     [ $# -ge 2 ] || die "--repo-dir 缺少参数"; REPO_DIR="$2"; shift 2 ;;
        --repo-dir=*)   REPO_DIR="${1#*=}"; shift ;;
        --swap-size)    [ $# -ge 2 ] || die "--swap-size 缺少参数"; SWAP_SIZE="$2"; shift 2 ;;
        --swap-size=*)  SWAP_SIZE="${1#*=}"; shift ;;
        --help|-h)      usage; exit 0 ;;
        *)              die "未知参数：$1（--help 查看用法）" ;;
    esac
done

# ---------- 1. 前置检查 ----------
[ "$(id -u)" -eq 0 ] || die "必须使用 root 执行：sudo bash $0 --domain <域名>"
[ -n "$DOMAIN" ] || die "必须指定 --domain，例如 --domain poker.example.com"
case "$DOMAIN" in
    *[!A-Za-z0-9.-]*|.*|*.) die "域名格式非法：$DOMAIN" ;;
esac
[ "${#DOMAIN}" -le 253 ] || die "域名过长：$DOMAIN"
[[ "$DEPLOY_USER" =~ ^[a-z_][a-z0-9_-]*$ ]] || die "--deploy-user 仅允许小写字母、数字、下划线与连字符"
[ "$DEPLOY_USER" != "root" ] || die "--deploy-user 不能是 root"
[[ "$REPO_DIR" =~ ^/[A-Za-z0-9_./-]+$ ]] || die "--repo-dir 必须是绝对路径且只含字母数字与 _./-：$REPO_DIR"
[[ "$REPO_DIR" != "/" ]] || die "--repo-dir 不能是 /"
case "$REPO_DIR" in
    /home/*|/root|/root/*) die "--repo-dir 不能位于 /home 或 /root（systemd 单元启用 ProtectHome=true，服务将无法读取代码）" ;;
esac
DATA_DIR="${DATA_DIR:-/var/lib/tractor-poker/data}"
[[ "$DATA_DIR" =~ ^/[A-Za-z0-9_./-]+$ ]] || die "数据目录非法：$DATA_DIR"

case "$SWAP_SIZE" in
    *G) SWAP_MB=$(( ${SWAP_SIZE%G} * 1024 )) ;;
    *M) SWAP_MB=${SWAP_SIZE%M} ;;
    *) die "--swap-size 仅支持 G 或 M，例如 2G 或 512M" ;;
esac
[[ "$SWAP_MB" =~ ^[0-9]+$ ]] || die "--swap-size 格式非法：$SWAP_SIZE"
[ "$SWAP_MB" -ge 512 ] && [ "$SWAP_MB" -le 8192 ] || die "--swap-size 需在 512M–8G 之间（2C2G 建议 2G）"

if [ -r /etc/os-release ]; then
    # shellcheck disable=SC1091
    . /etc/os-release
    if [ "${ID:-}" != "ubuntu" ] || [ "${VERSION_ID:-}" != "22.04" ]; then
        die "本脚本面向 Ubuntu 22.04 64 位；当前为 ${PRETTY_NAME:-未知系统}。如确认兼容，请手工按第 14 章部署。"
    fi
else
    die "无法读取 /etc/os-release，无法确认系统版本"
fi

ARCH="$(uname -m)"
case "$ARCH" in
    x86_64|aarch64) ;;
    *) die "仅支持 64 位 x86_64/aarch64，当前架构：$ARCH" ;;
esac

MEM_MB="$(awk '/MemTotal:/ {printf "%d", $2/1024}' /proc/meminfo 2>/dev/null || echo 0)"
if [ "${MEM_MB:-0}" -lt 900 ]; then
    die "可用物理内存约 ${MEM_MB}MB，过低（建议至少 2GB）；无法安全部署"
elif [ "${MEM_MB:-0}" -lt 1800 ]; then
    warn "检测到物理内存约 ${MEM_MB}MB，低于 2GB 推荐值；将依赖 swap 兜底，请控制在线人数"
fi
if [ ! -s "$TEMPLATE_NGINX" ]; then
    die "找不到 Nginx 模板：$TEMPLATE_NGINX（请在仓库 dep 目录内执行脚本）"
fi
command -v apt-get >/dev/null 2>&1 || die "缺少 apt-get，非 Ubuntu 环境"
log "开始初始化：domain=$DOMAIN deploy_user=$DEPLOY_USER repo=$REPO_DIR zone=$(date +%Z) 内存=${MEM_MB}MB 架构=$ARCH"

# ---------- 2. 基础软件包 ----------
log "安装最小系统包（nginx/certbot/rsync/git/curl/gnupg/chrony/logrotate/openssl/sudo）"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y --no-install-recommends \
    nginx certbot python3-certbot-nginx rsync git curl ca-certificates gnupg \
    chrony logrotate openssl sudo
if systemctl list-unit-files 2>/dev/null | grep -q '^chrony\.service'; then
    systemctl enable --now chrony >/dev/null 2>&1 || warn "chrony 启动失败，请手工检查时间同步"
elif systemctl list-unit-files 2>/dev/null | grep -q '^chronyd\.service'; then
    systemctl enable --now chronyd >/dev/null 2>&1 || warn "chronyd 启动失败，请手工检查时间同步"
fi

# ---------- 3. Node.js 20 LTS（零 npm 依赖，只需 node 二进制） ----------
CURRENT_NODE=""
if command -v node >/dev/null 2>&1; then
    CURRENT_NODE="$(node -v 2>/dev/null || true)"
fi
NODE_MAJOR="$(printf '%s' "$CURRENT_NODE" | sed -E 's/^v([0-9]+).*/\1/' || true)"
if [[ "$NODE_MAJOR" =~ ^[0-9]+$ ]] && [ "$NODE_MAJOR" -ge 20 ]; then
    log "已存在 Node $CURRENT_NODE（>= 20），跳过 NodeSource 安装"
else
    log "安装 Node.js 20 LTS（NodeSource 仓库）"
    install -d -m 0755 /etc/apt/keyrings
    NODESOURCE_KEY="$(mktemp)"; TMP_FILES+=("$NODESOURCE_KEY")
    curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key -o "$NODESOURCE_KEY"
    gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg "$NODESOURCE_KEY"
    chmod 0644 /etc/apt/keyrings/nodesource.gpg
    printf 'deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_20.x nodistro main\n' \
        > /etc/apt/sources.list.d/nodesource.list
    chmod 0644 /etc/apt/sources.list.d/nodesource.list
    apt-get update -y
    apt-get install -y --no-install-recommends nodejs
    CURRENT_NODE="$(node -v)"
    NODE_MAJOR="$(printf '%s' "$CURRENT_NODE" | sed -E 's/^v([0-9]+).*/\1/')"
    [[ "$NODE_MAJOR" =~ ^[0-9]+$ ]] && [ "$NODE_MAJOR" -ge 20 ] || die "Node 安装失败：当前 $CURRENT_NODE"
fi
NODE_BIN="$(command -v node)"
[[ "$NODE_BIN" = /* ]] || die "无法定位 node 绝对路径"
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

# 代码目录：部署用户可写（rsync），服务用户/组与 Nginx 只读
install -d -m 0755 -o "$DEPLOY_USER" -g tractor "$REPO_DIR"
chown -R "$DEPLOY_USER":tractor "$REPO_DIR"
chmod -R u=rwX,go=rX "$REPO_DIR"
# 数据目录：仅服务用户可写，位于 Web 根目录之外
install -d -m 0755 -o root -g root /var/lib/tractor-poker
install -d -m 0750 -o tractor -g tractor "$DATA_DIR"
chown -R tractor:tractor "$DATA_DIR"
chmod -R u=rwX,g=rX,o= "$DATA_DIR"
# 部署用户备份目录
BACKUP_DIR="$DEPLOY_HOME/tractor-poker-backups"
install -d -m 0750 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$BACKUP_DIR"
# 配置目录
install -d -m 0755 -o root -g root /etc/tractor-poker

# ---------- 5. swap（2G 兜底 + swappiness/vfs_cache_pressure） ----------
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

# ---------- 6. systemd 服务单元（含内存/文件描述符/只读沙箱限制） ----------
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
Environment=PORT=8080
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
# 2C2G：超过 MemoryHigh 先节流，超过 MemoryMax 由内核 OOM 保护系统与 Nginx/SSH
MemoryHigh=768M
MemoryMax=1024M
# 安全加固：服务只对数据目录有写权限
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
        systemctl start "$SERVICE_NAME" || warn "服务启动失败（可能代码尚未同步完整），请完成部署后由 ecs-user 执行部署脚本"
    fi
fi

# ---------- 7. TLS 证书（缺失时生成 30 天自签名占位，不覆盖已有证书） ----------
log "准备 TLS 证书目录 /etc/nginx/ssl/${DOMAIN}"
SSL_DIR="/etc/nginx/ssl/${DOMAIN}"
install -d -m 0700 -o root -g root /etc/nginx/ssl "$SSL_DIR"
if [ -s "$SSL_DIR/fullchain.pem" ] && [ -s "$SSL_DIR/privkey.pem" ]; then
    chmod 0700 "$SSL_DIR"
    chmod 0600 "$SSL_DIR/privkey.pem" 2>/dev/null || true
    chmod 0644 "$SSL_DIR/fullchain.pem" 2>/dev/null || true
elif [ -e "$SSL_DIR/fullchain.pem" ] || [ -e "$SSL_DIR/privkey.pem" ]; then
    die "TLS 证书文件不完整（${SSL_DIR} 下 fullchain.pem/privkey.pem 仅存在其一或为空）；为避免覆盖已有证书，脚本中止，请先补齐或删除后重跑"
else
    openssl req -x509 -nodes -newkey rsa:2048 -days 30 \
        -keyout "$SSL_DIR/privkey.pem" -out "$SSL_DIR/fullchain.pem" \
        -subj "/CN=${DOMAIN}" -addext "subjectAltName=DNS:${DOMAIN}" >/dev/null 2>&1
    chmod 0600 "$SSL_DIR/privkey.pem"
    chmod 0644 "$SSL_DIR/fullchain.pem"
    CERT_GENERATED=1
    warn "未发现正式证书，已生成 30 天自签名占位证书；请尽快替换为阿里云证书或运行 certbot"
fi

# ---------- 8. Nginx（由 dep/nginx.conf 生成主配置，先备份） ----------
log "生成 /etc/nginx/nginx.conf（基于 dep/nginx.conf 模板）"
NGINX_TMP="$(mktemp)"; TMP_FILES+=("$NGINX_TMP")
sed \
    -e "s|poker\.example\.com|${DOMAIN}|g" \
    -e "s|/opt/tractor-poker|${REPO_DIR}|g" \
    -e "s|^user nginx;|user www-data;|" \
    -e "/^# 使用前请修改：/,/^# ============================================================$/c\\
# 本文件由 dep/ecs-root-setup.sh 依据 dep/nginx.conf 模板生成，请勿手工改回占位值。" \
    "$TEMPLATE_NGINX" > "$NGINX_TMP"
grep -Fq "server_name ${DOMAIN};" "$NGINX_TMP" || die "Nginx 模板域名替换失败"
grep -Fq "${SSL_DIR}/fullchain.pem" "$NGINX_TMP" || die "Nginx 模板证书路径替换失败"
grep -Fq "alias ${REPO_DIR}/dep/welcome.html;" "$NGINX_TMP" || die "Nginx 模板欢迎页路径替换失败"
grep -Fq 'user www-data;' "$NGINX_TMP" || die "Nginx 模板用户替换失败"
if [ -f /etc/nginx/nginx.conf ] && ! cmp -s "$NGINX_TMP" /etc/nginx/nginx.conf; then
    cp -a /etc/nginx/nginx.conf "/etc/nginx/nginx.conf.bak.${STAMP}"
    log "已备份原配置：/etc/nginx/nginx.conf.bak.${STAMP}"
fi
if [ ! -f /etc/nginx/nginx.conf ] || ! cmp -s "$NGINX_TMP" /etc/nginx/nginx.conf; then
    install -m 0644 -o root -g root "$NGINX_TMP" /etc/nginx/nginx.conf
    NGINX_CHANGED=1
fi
nginx -t
if systemctl is-active --quiet nginx; then
    if [ "$NGINX_CHANGED" -eq 1 ]; then
        systemctl reload nginx
    fi
else
    systemctl enable --now nginx
fi

# ---------- 9. journald 日志上限（约 200M） ----------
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
# 仅允许部署用户启停/查看 tractor-poker 服务；不授予 shell、编辑或其它服务权限
Cmnd_Alias TRACTOR_POKER_SVC = ${SYSTEMCTL_BIN} start ${SERVICE_NAME}, ${SYSTEMCTL_BIN} restart ${SERVICE_NAME}, ${SYSTEMCTL_BIN} stop ${SERVICE_NAME}, ${SYSTEMCTL_BIN} status ${SERVICE_NAME}, ${SYSTEMCTL_BIN} is-active ${SERVICE_NAME}
${DEPLOY_USER} ALL=(root) NOPASSWD: TRACTOR_POKER_SVC
EOF
if command -v visudo >/dev/null 2>&1; then
    visudo -cf "$SUDOERS_TMP" >/dev/null || die "sudoers 语法校验失败"
fi
install -m 0440 -o root -g root "$SUDOERS_TMP" /etc/sudoers.d/tractor-poker-deploy

# ---------- 11. deploy.conf（普通用户部署脚本读取，不含任何密钥） ----------
log "写入 /etc/tractor-poker/deploy.conf"
CONF_TMP="$(mktemp)"; TMP_FILES+=("$CONF_TMP")
cat > "$CONF_TMP" <<EOF
# 由 dep/ecs-root-setup.sh 生成；普通用户部署脚本只读使用
DOMAIN='${DOMAIN}'
DEPLOY_USER='${DEPLOY_USER}'
APP_DIR='${REPO_DIR}'
DATA_DIR='${DATA_DIR}'
SERVICE_NAME='${SERVICE_NAME}'
BACKUP_DIR='${BACKUP_DIR}'
PUBLIC_URL='https://${DOMAIN}'
EOF
install -m 0644 -o root -g root "$CONF_TMP" /etc/tractor-poker/deploy.conf

# ---------- 12. 汇总与下一步 ----------
log "初始化完成"
echo "  域名：${DOMAIN}    部署用户：${DEPLOY_USER}    代码目录：${REPO_DIR}"
echo "  数据目录：${DATA_DIR}（tractor:tractor 0750，仅服务可写）"
echo "  Node：${NODE_BIN} $("$NODE_BIN" -v)"
echo "  systemd：${SERVICE_NAME}.service（User=tractor, MemoryHigh=768M, MemoryMax=1024M, LimitNOFILE=8192）"
echo "  sudoers：${DEPLOY_USER} 可执行 systemctl start/restart/stop/status/is-active ${SERVICE_NAME}"
echo "  Nginx 配置备份：/etc/nginx/nginx.conf.bak.${STAMP}（如原配置存在）"
if [ "$CERT_GENERATED" -eq 1 ]; then
    CERTBOT_CMD=(certbot --nginx -d "$DOMAIN")
    if [ -n "$EMAIL" ]; then
        CERTBOT_CMD+=(--email "$EMAIL" --agree-tos)
    else
        CERTBOT_CMD+=(--register-unsafely-without-email)
    fi
    echo "  注意：当前为自签名占位证书（30 天）。请在 DNS 解析生效后："
    echo "    1) 阿里云数字证书服务下载 Nginx 格式，覆盖 ${SSL_DIR}/fullchain.pem 与 privkey.pem（私钥 600）"
    printf '    2) 或运行：'
    printf '%q ' "${CERTBOT_CMD[@]}"
    printf '\n'
    echo "    然后执行：nginx -t && systemctl reload nginx"
fi
cat <<EOF

【阿里云安全组 / 系统访问控制】
  - 入方向仅放行 TCP 80、443 与受限来源 IP 的 SSH（22 或自定义端口）。
  - 禁止对公网放行 8080（Node 服务只应由本机 Nginx 反向代理访问）。
  - 本脚本未启用 ufw，避免误断 SSH；如需系统防火墙，请在确认 SSH 放行后再手工配置。

【下一步（切换为普通用户 ${DEPLOY_USER}，不要用 root 发布业务代码）】
  1) 准备代码源目录（示例）：
       sudo -iu ${DEPLOY_USER}
       git clone <你的仓库地址> ~/tractor-poker-src
     （也可用 scp/rsync 上传发布包到 ~/tractor-poker-src）
  2) 部署/备份/重启/探活：
       bash ~/tractor-poker-src/dep/ecs-user-deploy.sh --source ~/tractor-poker-src
     也可先加 --check-public 在 DNS/证书就绪后校验 https://${DOMAIN}/welcome.html 与敏感路径 404。
  3) 首次部署后按 OPERATIONS.md 第 6 节与第 14 章验证。
EOF
