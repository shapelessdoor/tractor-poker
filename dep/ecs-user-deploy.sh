#!/usr/bin/env bash
# ============================================================
# tractor-poker 系统模式普通用户发布脚本（ecs-user 执行，禁止 root）
# 读取 /etc/tractor-poker/deploy.conf（新 schema），流程：
#   校验源目录/Node/目录 -> 备份（保留最近 5 份）-> rsync 同步 -> 只读权限
#   -> node --check -> 受限 sudo systemctl start/restart -> 本机探活
# 可选：--skip-restart / --no-backup / --rollback <备份包> / --check-public
# 注意：不写系统配置、不改 Nginx、不访问数据目录写权限；重启会丢失活跃房间。
# ============================================================
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TP_LOG_NAME="ecs-user-deploy"
# shellcheck source=lib/common.sh
. "$SCRIPT_DIR/lib/common.sh"
# shellcheck source=lib/verify.sh
. "$SCRIPT_DIR/lib/verify.sh"

DEFAULT_SOURCE="$(cd "$SCRIPT_DIR/.." && pwd)"
CONF_FILE="/etc/tractor-poker/deploy.conf"
SRC_DIR="$DEFAULT_SOURCE"
SOURCE_EXPLICIT=0
SKIP_RESTART=0
NO_BACKUP=0
CHECK_PUBLIC=0
CHECK_ONLY=0
ROLLBACK_ARCHIVE=""
LAST_BACKUP=""
TLS_VERIFY="${TLS_VERIFY:-}"
TMP_DIRS=()
CURL_RC=0

cleanup() {
    local d
    for d in "${TMP_DIRS[@]:-}"; do
        [ -n "$d" ] && rm -rf "$d" 2>/dev/null || true
    done
}
trap cleanup EXIT

usage() {
    cat <<'EOF'
用法（普通用户 ecs-user，禁止 root）：
  bash dep/ecs-user-deploy.sh [选项]

选项：
  --source <目录>          代码源目录（显式指定时执行发布；默认本脚本上一级仓库）
  --skip-restart           仅同步并做语法检查，不重启服务、不探活
  --no-backup              跳过部署前备份当前代码
  --rollback <备份包>      从 deploy.conf 的 BACKUP_DIR/code-*.tar.gz 回滚代码
  --check-public           额外按 deploy.conf 验收 HTTP/HTTPS/路由/敏感路径；
                           仅传 --check-public（不带 --source/--rollback）时只验收不发布
  --verify-tls             验收时严格校验证书（production 默认开启）
  --insecure               验收时允许自签/不校验证书（test 默认；production 仅调试）
  --check-only             仅做站点验收，不发布不重启
  --help, -h               显示本帮助

典型用法：
  # 常规发布（源目录 ~/tractor-poker-src）
  bash ~/tractor-poker-src/dep/ecs-user-deploy.sh --source ~/tractor-poker-src

  # 仅验收当前已部署站点（含 Nginx 路由）
  bash ~/tractor-poker-src/dep/ecs-user-deploy.sh --check-public

  # 回滚（脚本会先列出备份）
  ls -1t ~/tractor-poker-backups/code-*.tar.gz | head
  bash dep/ecs-user-deploy.sh --rollback ~/tractor-poker-backups/code-YYYYMMDDTHHMMSSZ.tar.gz

说明：
  - 部署目标是 /etc/tractor-poker/deploy.conf 的 APP_DIR；日常重启仅使用受限 sudo
    systemctl start/restart/stop/status/is-active <SERVICE_NAME>，不需要 root 密码。
  - 重启会丢失内存中的在线房间，请低峰执行并提前通知。
EOF
}

while [ $# -gt 0 ]; do
    case "$1" in
        --source)       [ $# -ge 2 ] || die "--source 缺少参数"; SRC_DIR="$2"; SOURCE_EXPLICIT=1; shift 2 ;;
        --source=*)     SRC_DIR="${1#*=}"; SOURCE_EXPLICIT=1; shift ;;
        --skip-restart) SKIP_RESTART=1; shift ;;
        --no-backup)    NO_BACKUP=1; shift ;;
        --check-public) CHECK_PUBLIC=1; shift ;;
        --check-only)   CHECK_ONLY=1; CHECK_PUBLIC=1; shift ;;
        --verify-tls)   TLS_VERIFY=1; shift ;;
        --insecure|--no-verify-tls) TLS_VERIFY=0; shift ;;
        --rollback)     [ $# -ge 2 ] || die "--rollback 缺少备份包路径"; ROLLBACK_ARCHIVE="$2"; shift 2 ;;
        --rollback=*)   ROLLBACK_ARCHIVE="${1#*=}"; shift ;;
        --help|-h)      usage; exit 0 ;;
        *)              die "未知参数：$1（--help 查看用法）" ;;
    esac
done

# ---------- 1. 身份、配置与基础检查 ----------
tp_require_not_root
tp_load_deploy_conf "$CONF_FILE"
TP_ALLOW_SELFSIGNED=1
tp_validate_profile
[ "$RUNTIME_MODE" = "system" ] || die "deploy.conf 的 RUNTIME_MODE=${RUNTIME_MODE}，本脚本仅用于 system 模式；user 模式请用 ecs-only-user-deploy.sh"

CURRENT_USER="$(id -un)"
[ "$CURRENT_USER" = "${DEPLOY_USER:-ecs-user}" ] || die "请使用 ${DEPLOY_USER:-ecs-user} 运行本脚本（当前用户：$CURRENT_USER）"
[ -n "${TLS_VERIFY:-}" ] || { if [ "$DEPLOY_ENV" = "production" ]; then TLS_VERIFY=1; else TLS_VERIFY=0; fi; }
[ "$TLS_VERIFY" = "0" ] || [ "$TLS_VERIFY" = "1" ] || die "TLS_VERIFY 仅支持 0 或 1"

if [ "$CHECK_ONLY" -eq 0 ] && [ "$CHECK_PUBLIC" -eq 1 ] && [ "$SOURCE_EXPLICIT" -eq 0 ] && [ -z "$ROLLBACK_ARCHIVE" ]; then
    CHECK_ONLY=1
fi

if [ "$CHECK_ONLY" -eq 1 ]; then
    log "仅执行站点验收（不发布、不重启）"
    tp_verify_site "127.0.0.1" "$TLS_VERIFY"
    log "站点验收通过"
    exit 0
fi

[ -d "$APP_DIR" ] || die "部署目录不存在：$APP_DIR"
[ -w "$APP_DIR" ] || die "部署目录不可写：$APP_DIR（应属主 ${DEPLOY_USER}:tractor 且 0755）"
getent passwd tractor >/dev/null 2>&1 || die "系统用户 tractor 不存在；请重新执行 root 初始化脚本"
[ -d "$DATA_DIR" ] || die "数据目录不存在：$DATA_DIR"
command -v node >/dev/null 2>&1 || die "未找到 node；请确认 root 初始化已安装 Node（要求 >=20，版本由 source-manifest.env 决定）"
NODE_BIN="$(command -v node)"
NODE_VER="$("$NODE_BIN" -v)"
NODE_MAJOR="$(printf '%s' "$NODE_VER" | sed -E 's/^v([0-9]+).*/\1/')"
[[ "$NODE_MAJOR" =~ ^[0-9]+$ ]] && [ "$NODE_MAJOR" -ge 20 ] || die "需要 Node.js 20 或更高（版本由 source-manifest.env 决定），当前：$NODE_VER"
command -v rsync >/dev/null 2>&1 || die "未找到 rsync"
command -v curl >/dev/null 2>&1 || die "未找到 curl"
command -v tar >/dev/null 2>&1 || die "未找到 tar"
SYSTEMCTL_BIN="$(command -v systemctl || echo /usr/bin/systemctl)"
BACKUP_ROOT="${BACKUP_DIR:-$HOME/tractor-poker-backups}"
install -d -m 0750 "$BACKUP_ROOT"

# ---------- 2. 工具函数 ----------
run_ctl() {
    local action="$1" err rc
    err="$(mktemp)"
    echo "执行：sudo -n $SYSTEMCTL_BIN $action $SERVICE_NAME"
    if sudo -n "$SYSTEMCTL_BIN" "$action" "$SERVICE_NAME" 2>"$err"; then
        rm -f "$err"
        return 0
    else
        rc=$?
    fi
    cat "$err" >&2
    if grep -qiE 'password|terminal|no tty|not allowed|permission' "$err"; then
        rm -f "$err"
        if [ -t 0 ] && [ -t 1 ]; then
            echo "无免密 sudo 权限，改为交互输入密码执行：sudo $SYSTEMCTL_BIN $action $SERVICE_NAME" >&2
            if sudo "$SYSTEMCTL_BIN" "$action" "$SERVICE_NAME"; then
                return 0
            fi
            echo "无法获得 sudo 权限；请手工执行：sudo $SYSTEMCTL_BIN $action $SERVICE_NAME" >&2
            return 1
        fi
        echo "无受限 sudo 免密权限；请确认 root 初始化 sudoers 已生效，或手工执行：sudo $SYSTEMCTL_BIN $action $SERVICE_NAME" >&2
        return 1
    fi
    rm -f "$err"
    echo "systemctl $action $SERVICE_NAME 失败（返回码 $rc）；请查看：sudo journalctl -u $SERVICE_NAME -n 80 --no-pager" >&2
    return $rc
}

restart_or_start_service() {
    local active=0 action
    if "$SYSTEMCTL_BIN" is-active --quiet "$SERVICE_NAME" 2>/dev/null; then active=1; fi
    if [ "$active" -eq 1 ]; then action="restart"; else action="start"; fi
    run_ctl "$action"
}

print_journal_hint() {
    local rc="${1:-1}"
    echo "健康检查/启动失败，最后返回码：$rc" >&2
    echo "---- 最近 80 行服务日志（journalctl -u $SERVICE_NAME -n 80 --no-pager）----" >&2
    journalctl -u "$SERVICE_NAME" -n 80 --no-pager 2>&1 || true
    echo "如提示无权限，请手工执行：sudo journalctl -u $SERVICE_NAME -n 80 --no-pager" >&2
}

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
    stamp="$(date -u +%Y%m%dT%H%M%SZ)"
    archive="$BACKUP_ROOT/code-${stamp}.tar.gz"
    if [ -e "$archive" ]; then archive="$BACKUP_ROOT/code-${stamp}-$$.tar.gz"; fi
    log "备份当前代码 -> $archive"
    (
        umask 077
        tar -C "$APP_DIR" \
            --exclude='./.git' --exclude='./.gitnexus' --exclude='./.claude' \
            --exclude='./data' --exclude='./node_modules' \
            -czf "$archive" .
    )
    LAST_BACKUP="$archive"
    ls -1t "$BACKUP_ROOT"/code-*.tar.gz 2>/dev/null | tail -n +6 | while IFS= read -r old; do
        [ -n "$old" ] && rm -f "$old"
    done
    log "备份完成（保留最近 5 份）"
}

sync_from_dir() {
    local src="$1"
    if tp_same_path "$src" "$APP_DIR"; then
        log "源目录与部署目录相同（$APP_DIR），跳过 rsync，仅执行权限/语法/重启/探活"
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
    log "修正目录/文件权限为 u=rwX,go=rX（服务用户与 Nginx 只读）"
    chmod -R u=rwX,go=rX "$APP_DIR"
}

syntax_check() {
    log "语法检查：$NODE_BIN --check $APP_DIR/server.js"
    if ! "$NODE_BIN" --check "$APP_DIR/server.js"; then
        echo "server.js 语法检查失败，服务未重启。" >&2
        if [ -n "$LAST_BACKUP" ]; then
            echo "请修复后重跑，或回滚上一份备份：bash \"$SCRIPT_DIR/ecs-user-deploy.sh\" --rollback \"$LAST_BACKUP\"" >&2
        fi
        return 1
    fi
}

health_bind_host() {
    tp_connect_host_for_bind "$NODE_HOST"
}

check_local_once() {
    local api h
    h="$(health_bind_host)"
    api="$(curl -fsS --max-time 2 "http://${h}:${NODE_PORT}/api/rooms" 2>/dev/null)" || return $?
    printf '%s' "$api" | grep -q '"rooms"' || return 1
    curl -fsS --max-time 2 -o /dev/null "http://${h}:${NODE_PORT}/" 2>/dev/null || return $?
    return 0
}

local_health_check() {
    log "本机探活：http://$(health_bind_host):${NODE_PORT}/api/rooms 与 /（最多等待约 25 秒）"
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
    CURL_RC="$rc"
    print_journal_hint "$rc"
    return 1
}

check_public_url() {
    [ "$CHECK_PUBLIC" -eq 1 ] || return 0
    log "执行站点验收（deploy.conf：env=${DEPLOY_ENV} site=${SITE_MODE} tls=${TLS_MODE}）"
    tp_verify_site "127.0.0.1" "$TLS_VERIFY"
    return 0
}

print_rollback_hint() {
    if [ -n "$LAST_BACKUP" ]; then
        echo "本次代码备份：$LAST_BACKUP"
        echo "回滚命令：bash \"$SCRIPT_DIR/ecs-user-deploy.sh\" --rollback \"$LAST_BACKUP\""
    fi
}

# ---------- 3. 回滚分支 ----------
if [ -n "$ROLLBACK_ARCHIVE" ]; then
    [ -f "$ROLLBACK_ARCHIVE" ] || die "备份包不存在：$ROLLBACK_ARCHIVE"
    log "开始回滚：$ROLLBACK_ARCHIVE"
    if [ "$NO_BACKUP" -eq 0 ] && [ -f "$APP_DIR/server.js" ]; then
        backup_current_code
    fi
    TMP_DIR="$(mktemp -d)"; TMP_DIRS+=("$TMP_DIR")
    tar -xzf "$ROLLBACK_ARCHIVE" -C "$TMP_DIR"
    EXTRACT_ROOT="$(find "$TMP_DIR" -maxdepth 2 -type f -name server.js -printf '%h\n' 2>/dev/null | head -n 1 || true)"
    [ -n "$EXTRACT_ROOT" ] || die "备份包中找不到 server.js：$ROLLBACK_ARCHIVE"
    sync_from_dir "$EXTRACT_ROOT"
    syntax_check
    if [ "$SKIP_RESTART" -eq 1 ]; then
        log "已指定 --skip-restart：已回滚代码但未重启服务"
        print_rollback_hint
        exit 0
    fi
    restart_or_start_service || { print_journal_hint 1; exit 1; }
    if local_health_check; then
        check_public_url || exit 1
        log "回滚部署完成；后续请手工验证 /api/rooms、HTTPS/WSS 与历史记录读取"
        if [ -n "$LAST_BACKUP" ]; then
            echo "回滚前已自动备份原代码：$LAST_BACKUP"
            echo "如需撤销本次回滚：bash \"$SCRIPT_DIR/ecs-user-deploy.sh\" --rollback \"$LAST_BACKUP\""
        fi
        exit 0
    fi
    exit 1
fi

# ---------- 4. 常规部署：校验源目录 ----------
[ -d "$SRC_DIR" ] || die "源目录不存在：$SRC_DIR"
SRC_DIR="$(cd "$SRC_DIR" && pwd -P)"
for f in server.js index.html js/app.js js/health-notice.js css/style.css css/health-notice.css dep/welcome.html; do
    [ -s "$SRC_DIR/$f" ] || die "源目录缺少关键文件：$SRC_DIR/$f"
done
log "身份：$CURRENT_USER；源目录：$SRC_DIR；部署目录：$APP_DIR；Node：$NODE_VER（${NODE_BIN}）"
log "配置：env=${DEPLOY_ENV} site=${SITE_MODE} tls=${TLS_MODE} node=${NODE_HOST}:${NODE_PORT} http/https=${HTTP_PORT}/${HTTPS_PORT}"

# ---------- 5. 备份、同步、权限、语法检查 ----------
backup_current_code
sync_from_dir "$SRC_DIR"
syntax_check

# ---------- 6. 重启服务并探活 ----------
if [ "$SKIP_RESTART" -eq 1 ]; then
    log "已指定 --skip-restart：代码已同步并通过语法检查，未重启服务、未探活"
    print_rollback_hint
    echo "待手工执行：sudo $SYSTEMCTL_BIN restart $SERVICE_NAME && curl -fsS http://$(health_bind_host):${NODE_PORT}/api/rooms"
    exit 0
fi

log "重启服务（注意：内存中的在线房间与当前牌局会丢失）"
restart_or_start_service || { print_journal_hint 1; exit 1; }
if ! local_health_check; then exit 1; fi
check_public_url || exit 1

log "部署完成"
print_rollback_hint
cat <<EOF
后续检查建议：
  1) 服务状态：sudo $SYSTEMCTL_BIN status $SERVICE_NAME --no-pager
  2) 最近日志：sudo journalctl -u $SERVICE_NAME -n 80 --no-pager
  3) 本机接口：curl -fsS http://$(health_bind_host):${NODE_PORT}/api/rooms
EOF
if [ "$SITE_MODE" = "split" ]; then
    cat <<EOF
  4) 公网验收：https://${PORTAL_DOMAIN}$(tp_https_port_suffix "$HTTPS_PORT")/（门户欢迎页 200）、https://${GAME_DOMAIN}$(tp_https_port_suffix "$HTTPS_PORT")/（游戏 200，含健康忠告）
  5) 完整验收：bash "${SCRIPT_DIR}/ecs-user-deploy.sh" --check-public（异常路径均 404；证书由 root 使用 dep/tls-cert.sh 维护）
EOF
else
    cat <<EOF
  4) 公网验收：https://${PUBLIC_HOST}$(tp_https_port_suffix "$HTTPS_PORT")/（欢迎页 200）、/play/poker -> ${GAME_BASE_PATH}（游戏）
  5) 完整验收：bash "${SCRIPT_DIR}/ecs-user-deploy.sh" --check-public（/api/rooms 正常、敏感路径 404；证书由 root 使用 dep/tls-cert.sh 维护）
EOF
fi
