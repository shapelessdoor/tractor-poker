#!/usr/bin/env bash
# ============================================================
# tractor-poker 普通用户部署脚本（ecs-user 执行，禁止 root）
# 流程：校验源目录/Node/目标目录 -> 备份当前代码（保留最近 5 份）-> rsync 同步
#       -> 修正只读权限 -> node --check -> 重启/启动服务 -> 本机探活
# 可选：--skip-restart / --no-backup / --rollback <备份包> / --check-public
# ============================================================
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_SOURCE="$(cd "$SCRIPT_DIR/.." && pwd)"
CONF_FILE="/etc/tractor-poker/deploy.conf"
SRC_DIR="$DEFAULT_SOURCE"
SKIP_RESTART=0
NO_BACKUP=0
CHECK_PUBLIC=0
ROLLBACK_ARCHIVE=""
LAST_BACKUP=""
TMP_DIRS=()
CURL_RC=0

log()  { printf '\n[ecs-user-deploy] %s\n' "$*"; }
warn() { printf '[ecs-user-deploy] 警告：%s\n' "$*" >&2; }
die()  { printf '[ecs-user-deploy] 错误：%s\n' "$*" >&2; exit 1; }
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
  --source <目录>          代码源目录（默认：本脚本所在仓库的上一级）
  --skip-restart           仅同步并做语法检查，不重启服务、不探活
  --no-backup             跳过部署前备份当前代码
  --rollback <备份包>     从 $HOME/tractor-poker-backups/code-*.tar.gz 回滚代码
  --check-public          额外校验公网入口：双域名模式校验门户 apex/www 欢迎页、游戏健康忠告标记、
                          /api/rooms 与敏感路径 404；旧单域名模式校验 /welcome.html 200 与 /server.js 404
  --help, -h              显示本帮助

典型用法：
  # 首次/常规发布（源目录在 ~/tractor-poker-src）
  bash ~/tractor-poker-src/dep/ecs-user-deploy.sh --source ~/tractor-poker-src

  # 回滚到最近备份（脚本会先列出备份文件）
  ls -1t ~/tractor-poker-backups/code-*.tar.gz | head
  bash dep/ecs-user-deploy.sh --rollback ~/tractor-poker-backups/code-YYYYMMDDTHHMMSSZ.tar.gz

说明：
  - 部署目标是 /etc/tractor-poker/deploy.conf 中的 APP_DIR，默认 /opt/tractor-poker。
  - 重启通过受限 sudo（sudo -n 或交互 sudo）调用 systemctl start/restart tractor-poker；
    无 sudo 权限时会打印精确命令并失败。
  - 部署会重启服务，内存中的在线房间会丢失，请低峰执行并提前通知。
EOF
}

while [ $# -gt 0 ]; do
    case "$1" in
        --source)       [ $# -ge 2 ] || die "--source 缺少参数"; SRC_DIR="$2"; shift 2 ;;
        --source=*)     SRC_DIR="${1#*=}"; shift ;;
        --skip-restart) SKIP_RESTART=1; shift ;;
        --no-backup)    NO_BACKUP=1; shift ;;
        --check-public) CHECK_PUBLIC=1; shift ;;
        --rollback)     [ $# -ge 2 ] || die "--rollback 缺少备份包路径"; ROLLBACK_ARCHIVE="$2"; shift 2 ;;
        --rollback=*)   ROLLBACK_ARCHIVE="${1#*=}"; shift ;;
        --help|-h)      usage; exit 0 ;;
        *)              die "未知参数：$1（--help 查看用法）" ;;
    esac
done

# ---------- 1. 身份、配置与基础检查 ----------
[ "${EUID:-$(id -u)}" -ne 0 ] || die "禁止使用 root 运行本脚本；请切换到 ecs-user 等普通用户"
[ -r "$CONF_FILE" ] || die "缺少 $CONF_FILE；请先由 root 执行 dep/ecs-root-setup.sh"
# deploy.conf 由 root 以 0644 写入，仅包含路径/域名/服务名等非敏感配置
# shellcheck disable=SC1090
. "$CONF_FILE"
: "${DOMAIN:?deploy.conf 缺少 DOMAIN}"
: "${PORTAL_DOMAIN:=$DOMAIN}"
: "${GAME_DOMAIN:=$DOMAIN}"
: "${PORTAL_APEX:=}"
: "${SITE_MODE:=}"
: "${PORTAL_URL:=https://${PORTAL_DOMAIN}}"
: "${GAME_URL:=https://${GAME_DOMAIN}}"
: "${PUBLIC_URL:=https://${GAME_DOMAIN}}"
if [ -z "$SITE_MODE" ]; then
    if [ "$PORTAL_DOMAIN" != "$GAME_DOMAIN" ]; then
        SITE_MODE="split"
    else
        SITE_MODE="single"
    fi
fi
: "${DEPLOY_USER:=ecs-user}"
: "${APP_DIR:?deploy.conf 缺少 APP_DIR}"
: "${DATA_DIR:?deploy.conf 缺少 DATA_DIR}"
: "${SERVICE_NAME:=tractor-poker}"

CURRENT_USER="$(id -un)"
[ "$CURRENT_USER" = "$DEPLOY_USER" ] || die "请使用 $DEPLOY_USER 运行本脚本（当前用户：$CURRENT_USER）"
[ -d "$APP_DIR" ] || die "部署目录不存在：$APP_DIR"
[ -w "$APP_DIR" ] || die "部署目录不可写：$APP_DIR（请确认属主为 $DEPLOY_USER:tractor 且权限 0755）"
getent passwd tractor >/dev/null 2>&1 || die "系统用户 tractor 不存在；请重新执行 root 初始化脚本"
[ -d "$DATA_DIR" ] || die "数据目录不存在：$DATA_DIR"
command -v node >/dev/null 2>&1 || die "未找到 node；请确认 root 初始化已安装 Node（源码部署基线 v24.22.0，>=20 可用）"
NODE_BIN="$(command -v node)"
NODE_VER="$("$NODE_BIN" -v)"
NODE_MAJOR="$(printf '%s' "$NODE_VER" | sed -E 's/^v([0-9]+).*/\1/')"
[[ "$NODE_MAJOR" =~ ^[0-9]+$ ]] && [ "$NODE_MAJOR" -ge 20 ] || die "需要 Node.js 20 LTS 或更高（源码部署基线 v24.22.0），当前：$NODE_VER"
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
    echo "执行：sudo $SYSTEMCTL_BIN $action $SERVICE_NAME"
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
        echo "无 sudo 权限且当前为非交互终端；请手工执行：sudo $SYSTEMCTL_BIN $action $SERVICE_NAME" >&2
        return 1
    fi
    rm -f "$err"
    echo "systemctl $action $SERVICE_NAME 失败（返回码 $rc）；请查看：sudo journalctl -u $SERVICE_NAME -n 80 --no-pager" >&2
    return $rc
}

restart_or_start_service() {
    local active=0 action
    if "$SYSTEMCTL_BIN" is-active --quiet "$SERVICE_NAME" 2>/dev/null; then
        active=1
    fi
    if [ "$active" -eq 1 ]; then
        action="restart"
    else
        action="start"
    fi
    run_ctl "$action"
}

print_journal_hint() {
    local rc="${1:-1}"
    echo "健康检查/启动失败，最后返回码：$rc" >&2
    echo "---- 最近 80 行服务日志（journalctl -u $SERVICE_NAME -n 80 --no-pager）----" >&2
    journalctl -u "$SERVICE_NAME" -n 80 --no-pager 2>&1 || true
    echo "如提示无权限，请手工执行：sudo journalctl -u $SERVICE_NAME -n 80 --no-pager；" >&2
    echo "并检查：sudo systemctl status $SERVICE_NAME --no-pager" >&2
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
    if [ -e "$archive" ]; then
        archive="$BACKUP_ROOT/code-${stamp}-$$.tar.gz"
    fi
    log "备份当前代码 -> $archive"
    (
        umask 077
        tar -C "$APP_DIR" \
            --exclude='./.git' --exclude='./.gitnexus' --exclude='./.claude' \
            --exclude='./data' --exclude='./node_modules' \
            -czf "$archive" .
    )
    LAST_BACKUP="$archive"
    # 仅保留最近 5 份代码备份
    ls -1t "$BACKUP_ROOT"/code-*.tar.gz 2>/dev/null | tail -n +6 | while IFS= read -r old; do
        [ -n "$old" ] && rm -f "$old"
    done
    log "备份完成（保留最近 5 份）"
}

same_path() {
    local a b
    a="$(cd "$1" 2>/dev/null && pwd -P)" || return 1
    b="$(cd "$2" 2>/dev/null && pwd -P)" || return 1
    [ "$a" = "$b" ]
}

sync_from_dir() {
    local src="$1"
    if same_path "$src" "$APP_DIR"; then
        log "源目录与部署目录相同（$APP_DIR），跳过 rsync，仅执行权限/语法/重启/探活"
    else
        log "同步代码：$src -> $APP_DIR（排除 .git/.gitnexus/.claude/data/test/doc）"
        rsync -a --delete \
            --exclude='.git/' \
            --exclude='.gitnexus/' \
            --exclude='.claude/' \
            --exclude='data/' \
            --exclude='test/' \
            --exclude='doc/' \
            "$src"/ "$APP_DIR"/
    fi
    log "修正目录/文件权限为 u=rwX,go=rX（服务用户与 Nginx 只读）"
    chmod -R u=rwX,go=rX "$APP_DIR"
}

syntax_check() {
    log "语法检查：$NODE_BIN --check $APP_DIR/server.js"
    if ! "$NODE_BIN" --check "$APP_DIR/server.js"; then
        echo "server.js 语法检查失败，服务未重启（运行中的旧进程仍继续服务，但部署目录已是未通过检查的新代码）。" >&2
        if [ -n "$LAST_BACKUP" ]; then
            echo "请修复后重跑，或回滚上一份备份：" >&2
            echo "  bash \"$SCRIPT_DIR/ecs-user-deploy.sh\" --rollback \"$LAST_BACKUP\"" >&2
        fi
        return 1
    fi
}

check_local_once() {
    local api
    api="$(curl -fsS --max-time 2 http://127.0.0.1:8080/api/rooms 2>/dev/null)" || return $?
    printf '%s' "$api" | grep -q '"rooms"' || return 1
    curl -fsS --max-time 2 -o /dev/null http://127.0.0.1:8080/ 2>/dev/null || return $?
    return 0
}

local_health_check() {
    log "本机探活：/api/rooms 与 /（最多等待约 25 秒）"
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
    local code path rooms page
    if [ "$SITE_MODE" = "split" ]; then
        local portal="${PORTAL_URL:-https://${PORTAL_DOMAIN}}"
        local game="${GAME_URL:-https://${GAME_DOMAIN}}"
        local portal_apex="${PORTAL_APEX:-}"
        local portal_base portal_host page
        portal="${portal%/}"
        game="${game%/}"
        if [ -z "$portal_apex" ]; then
            portal_apex="$(printf '%s' "$portal" | sed -E 's#^https?://##; s#/.*$##; s#^www\.##')"
        fi
        [ -n "$portal" ] && [ -n "$game" ] && [ -n "$portal_apex" ] || die "PORTAL_URL/GAME_URL/PORTAL_APEX 为空，无法执行 --check-public"
        log "公网校验（双域名）：门户 ${portal_apex}/ 与 www.${portal_apex}/（200）、游戏 $game/（200）、/api/rooms、敏感路径 404"
        for portal_host in "$portal_apex" "www.${portal_apex}"; do
            portal_base="https://${portal_host}"
            if ! page="$(curl -fsS --max-time 10 "$portal_base/" 2>/dev/null)"; then
                echo "公网校验失败：$portal_base/ 不可访问（主域名应直接展示欢迎页；请确认 DNS、证书与 Nginx）" >&2
                return 1
            fi
            if [[ "$page" != *"主题 · topic"* ]]; then
                echo "公网校验失败：$portal_base/ 内容异常（未看到欢迎页标记）" >&2
                return 1
            fi
            for path in /server.js /dep/welcome.html /api/rooms; do
                code="$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' "$portal_base${path}" || true)"
                if [ "$code" != "404" ]; then
                    echo "公网校验失败：门户 $portal_base${path} 期望 404，实际 $code" >&2
                    return 1
                fi
            done
        done
        if ! page="$(curl -fsS --max-time 10 "$game/" 2>/dev/null)"; then
            echo "公网校验失败：$game/ 不可访问（游戏子域名应直接进入游戏；请确认 DNS、证书与 Nginx）" >&2
            return 1
        fi
        if [[ "$page" != *'id="healthGameNotice"'* || "$page" != *"健康游戏忠告"* ]]; then
            echo "公网校验失败：$game/ 缺少首屏健康游戏忠告遮罩标记" >&2
            return 1
        fi
        rooms="$(curl -fsS --max-time 10 "$game/api/rooms" 2>/dev/null)" || {
            echo "公网校验失败：$game/api/rooms 不可访问" >&2
            return 1
        }
        if [[ "$rooms" != *'"rooms"'* ]]; then
            echo "公网校验失败：$game/api/rooms 返回内容异常" >&2
            return 1
        fi
        for path in /server.js /welcome.html /welcome /dep/welcome.html; do
            code="$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' "$game${path}" || true)"
            if [ "$code" != "404" ]; then
                echo "公网校验失败：游戏 $game${path} 期望 404，实际 $code（存在源码泄露或欢迎页串域风险！）" >&2
                return 1
            fi
        done
        echo "公网校验通过：门户 apex/www / 200、游戏 / 与 /api/rooms 正常、健康忠告标记存在、敏感路径 404"
    else
        local base="${PUBLIC_URL:-https://${DOMAIN}}"
        base="${base%/}"
        [ -n "$base" ] || die "PUBLIC_URL 为空，无法执行 --check-public"
        log "公网校验（单域名兼容）：$base/welcome.html（200）与 $base/server.js（404）"
        if ! curl -fsS --max-time 10 "$base/welcome.html" -o /dev/null; then
            echo "公网校验失败：$base/welcome.html 不可访问（请确认 DNS、证书与 Nginx）" >&2
            return 1
        fi
        code="$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' "$base/server.js" || true)"
        if [ "$code" != "404" ]; then
            echo "公网校验失败：$base/server.js 期望 404，实际 $code（存在源码泄露风险！）" >&2
            return 1
        fi
        echo "公网校验通过：/welcome.html 200，/server.js 404"
    fi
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
log "身份：$CURRENT_USER；源目录：$SRC_DIR；部署目录：$APP_DIR；Node：$NODE_VER"

# ---------- 5. 备份、同步、权限、语法检查 ----------
backup_current_code
sync_from_dir "$SRC_DIR"
syntax_check

# ---------- 6. 重启服务并探活 ----------
if [ "$SKIP_RESTART" -eq 1 ]; then
    log "已指定 --skip-restart：代码已同步并通过语法检查，未重启服务、未探活"
    print_rollback_hint
    echo "待手工执行：sudo $SYSTEMCTL_BIN restart $SERVICE_NAME && curl -fsS http://127.0.0.1:8080/api/rooms"
    exit 0
fi

log "重启服务（注意：内存中的在线房间与当前牌局会丢失）"
restart_or_start_service || { print_journal_hint 1; exit 1; }
if ! local_health_check; then
    exit 1
fi
check_public_url || exit 1

log "部署完成"
print_rollback_hint
cat <<EOF
后续检查建议：
  1) 服务状态：sudo $SYSTEMCTL_BIN status $SERVICE_NAME --no-pager
  2) 最近日志：sudo journalctl -u $SERVICE_NAME -n 80 --no-pager
  3) 本机接口：curl -fsS http://127.0.0.1:8080/api/rooms
EOF
if [ "$SITE_MODE" = "split" ]; then
    cat <<EOF
  4) 公网验收：curl -I https://${PORTAL_DOMAIN}/（门户欢迎页 200，主域名根路径）；
     curl -I https://${GAME_DOMAIN}/（游戏 200，含 2 秒健康游戏忠告）；curl -I https://${GAME_DOMAIN}/server.js（应 404）
  5) 完整验收请按 doc/OPERATIONS.md 第 6 节与第 14 章执行；可选 --check-public 校验门户与游戏公网入口
EOF
else
    cat <<EOF
  4) 公网验收：curl -I https://${DOMAIN}/welcome.html；curl -I https://${DOMAIN}/server.js（应 404）
  5) 完整验收请按 doc/OPERATIONS.md 第 6 节与第 14 章执行；可选 --check-public 校验公网入口
EOF
fi
