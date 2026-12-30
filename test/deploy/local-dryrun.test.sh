#!/usr/bin/env bash
# local-user-deploy.sh --dry-run 正反例矩阵：不连接目标机，仅校验参数/本地文件/计划输出。
set -Eeuo pipefail
TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=helpers.sh
. "$TEST_DIR/helpers.sh"

DEPLOY_SCRIPT="${DEPLOY_REPO_ROOT}/dep/local-user-deploy.sh"
SOURCE_SCRIPT="${DEPLOY_REPO_ROOT}/dep/local-user-source.sh"
TMP_DIR_TEST="$(mktemp -d "${TMPDIR:-/tmp}/tp-dryrun-test.XXXXXX")"
trap 'rm -rf "$TMP_DIR_TEST"' EXIT

SOURCE_DIR_TEST="${TMP_DIR_TEST}/source"
mkdir -p "$SOURCE_DIR_TEST"
# fixture 先准备五个基线工具链包，再用 local-user-source.sh 生成 app tar + source-manifest.env
for f in \
    nginx-1.31.11.tar.gz \
    openssl-4.1.1.tar.gz \
    pcre2-10.50.tar.gz \
    zlib-1.4.tar.gz \
    node-v24.22.0-linux-x64.tar.xz; do
    printf 'fixture %s\n' "$f" > "${SOURCE_DIR_TEST}/${f}"
done
bash "$SOURCE_SCRIPT" --env test --version initial --source-dir "$SOURCE_DIR_TEST" >/dev/null
# 生产 dry-run 使用同一批占位包但 manifest 标记为 production（仅用于本地计划校验）
SOURCE_DIR_PROD="${TMP_DIR_TEST}/source-production"
cp -a "$SOURCE_DIR_TEST" "$SOURCE_DIR_PROD"
sed -i "s/^SOURCE_ENV='test'$/SOURCE_ENV='production'/" "${SOURCE_DIR_PROD}/source-manifest.env"

RUN_OUT=""
RUN_RC=0
run_dry() {
    local out rc
    set +e
    out="$(bash "$DEPLOY_SCRIPT" --dry-run "$@" 2>&1)"
    rc=$?
    set -e
    RUN_OUT="$out"
    RUN_RC="$rc"
}

expect_ok() {
    local name="$1"; shift
    run_dry "$@"
    if [ "$RUN_RC" -eq 0 ] && printf '%s\n' "$RUN_OUT" | grep -Fq '[dry-run] 计划：'; then
        dt_pass "dry-run 成功：${name}"
    else
        dt_fail "dry-run 失败：${name}（rc=${RUN_RC}）输出：${RUN_OUT}"
    fi
}

expect_contains() {
    local name="$1" needle="$2"
    if printf '%s\n' "$RUN_OUT" | grep -Fq -- "$needle"; then
        dt_pass "$name"
    else
        dt_fail "$name（输出缺少 [${needle}]）"
    fi
}

expect_fail() {
    local name="$1" needle="$2"; shift 2
    run_dry "$@"
    if [ "$RUN_RC" -ne 0 ] && printf '%s\n' "$RUN_OUT" | grep -Fq -- "$needle"; then
        dt_pass "拒绝非法输入：${name}"
    else
        dt_fail "应拒绝：${name}（rc=${RUN_RC}，期望错误含 [${needle}]）输出：${RUN_OUT}"
    fi
}

# 1) test + system + single + selfsigned（IP 允许）
expect_ok "test/system/single/selfsigned/IP" \
    --host 203.0.113.10 --env test --priv-mode system --site-mode single \
    --public-host 203.0.113.10 --tls-mode selfsigned --source-dir "$SOURCE_DIR_TEST"
expect_contains "系统模式正交配置输出" "env=test runtime=system site=single tls=selfsigned"
expect_contains "系统模式默认端口" "HTTP=80 HTTPS=443 Node=127.0.0.1:8080"
expect_contains "single 拓扑输出" "single：203.0.113.10（/ 欢迎页，/play/poker -> /poker/"
expect_contains "system 模式 root 策略说明" "system：配置/模板未变时自动跳过 root"
expect_contains "dry-run 列出源码清单" "源码清单：${SOURCE_DIR_TEST}/source-manifest.env（env=test version=initial"
expect_contains "dry-run 列出六个源码包版本" "Nginx 1.31.11 + OpenSSL 4.1.1 + PCRE2 10.50 + zlib 1.4；Node v24.22.0"

# 2) production + user + single + manual
expect_ok "production/user/single/manual" \
    --host 203.0.113.11 --env production --priv-mode user --site-mode single \
    --public-host poker.example.com --tls-mode manual --source-dir "$SOURCE_DIR_PROD"
expect_contains "user 模式正交配置" "env=production runtime=user site=single tls=manual"
expect_contains "user 模式默认高端口" "HTTP=8080 HTTPS=8443 Node=127.0.0.1:18080"
expect_contains "user 模式 root 策略" "user：全程普通用户，不执行任何 root/sudo 步骤"
expect_contains "production 默认严格 TLS 验收" "TLS_VERIFY=1"

# 3) production + system + split + letsencrypt
expect_ok "production/system/split/letsencrypt" \
    --host 203.0.113.12 --env production --priv-mode system --site-mode split \
    --portal-domain example.com --game-domain poker.example.com \
    --tls-mode letsencrypt --email ops@example.com --source-dir "$SOURCE_DIR_PROD"
expect_contains "split 正交配置" "env=production runtime=system site=split tls=letsencrypt"
expect_contains "split 门户与游戏域名" "门户 example.com www.example.com（/ 欢迎页，/play/poker -> https://poker.example.com/）；游戏 poker.example.com"
expect_contains "split 共享证书目录" "SSL_DIR=/etc/nginx/ssl/example.com PORTAL_CERT_DIR=/etc/nginx/ssl/example.com GAME_CERT_DIR=/etc/nginx/ssl/example.com"

# 4) production + user + split + manual
expect_ok "production/user/split/manual" \
    --host 203.0.113.13 --env production --priv-mode user --site-mode split \
    --portal-domain shop.example.com --game-domain cards.example.com \
    --tls-mode manual --source-dir "$SOURCE_DIR_PROD"
expect_contains "user split 配置" "env=production runtime=user site=split tls=manual"
expect_contains "user split 运行时目录" "APP_DIR=/home/ecs-user/tractor-poker-runtime/app DATA_DIR=/home/ecs-user/tractor-poker-runtime/data"
expect_contains "user 模式执行目标脚本" "dep/ecs-only-user-deploy.sh --env production --site-mode split"

# 5) production + system + single + selfsigned 显式允许
expect_ok "production/system/selfsigned+allow" \
    --host 203.0.113.14 --env production --priv-mode system --site-mode single \
    --public-host example.com --tls-mode selfsigned --allow-selfsigned --source-dir "$SOURCE_DIR_PROD"
expect_contains "显式允许自签后通过" "tls=selfsigned"

# 6) 自定义端口/路径/Node 主机 + --runtime-mode 别名
expect_ok "custom ports/base-path/runtime alias" \
    --host 203.0.113.15 --env test --runtime-mode system --site-mode single \
    --public-host 203.0.113.15 --tls-mode selfsigned --game-base-path cards \
    --http-port 8081 --https-port 8444 --node-port 18081 --node-host 127.0.0.2 \
    --source-dir "$SOURCE_DIR_TEST"
expect_contains "自定义端口输出" "HTTP=8081 HTTPS=8444 Node=127.0.0.2:18081"
expect_contains "游戏路径归一化" "游戏挂载 /cards/，根 /api/ 反代 Node"
expect_contains "runtime 模式别名生效" "runtime=system"

# 7) system 模式自定义运行路径与证书目录
expect_ok "system custom dirs/service" \
    --host 203.0.113.16 --env test --priv-mode system --site-mode single \
    --public-host 203.0.113.16 --tls-mode selfsigned \
    --repo-dir /srv/tractor-poker --data-dir /srv/tractor-data \
    --backup-dir /srv/tractor-backups --ssl-dir /srv/tractor-ssl \
    --service-name tractor-poker-test --user deploy --root-method sudo \
    --source-dir "$SOURCE_DIR_TEST"
expect_contains "自定义 system APP_DIR" "APP_DIR=/srv/tractor-poker"
expect_contains "自定义 system DATA_DIR" "DATA_DIR=/srv/tractor-data"
expect_contains "自定义 system BACKUP_DIR" "BACKUP_DIR=/srv/tractor-backups"
expect_contains "自定义 system SSL_DIR" "SSL_DIR=/srv/tractor-ssl"
expect_contains "自定义 root 提权方式" "root 提权方式：sudo"

# 8) --help 与 --rollback/--skip-verify/--insecure 等选项可解析
set +e
HELP_OUT="$(bash "$DEPLOY_SCRIPT" --help 2>&1)"
HELP_RC=$?
set -e
if [ "$HELP_RC" -eq 0 ] && printf '%s\n' "$HELP_OUT" | grep -Fq -- '--dry-run'; then
    dt_pass "--help 输出用法"
else
    dt_fail "--help 失败（rc=${HELP_RC}）"
fi

expect_ok "flags accept" \
    --host 203.0.113.17 --env test --priv-mode system --site-mode single \
    --public-host 203.0.113.17 --tls-mode selfsigned --source-dir "$SOURCE_DIR_TEST" \
    --reconfigure --force-nginx-build --skip-verify --insecure \
    --no-backup --skip-restart --ssh-port 2222 --rollback /home/ecs-user/tractor-poker-backups/code-1.tar.gz
expect_contains "skip-verify 输出" "TLS_VERIFY=0 SKIP_VERIFY=1"
expect_contains "reconfigure 输出" "强制重跑 root：1"

# 9) 反例矩阵
expect_fail "缺少 --host" "必须指定 --host" \
    --env test --priv-mode system --site-mode single --public-host 203.0.113.10 --source-dir "$SOURCE_DIR_TEST"
expect_fail "缺少 --site-mode" "必须显式指定 --site-mode" \
    --host 203.0.113.10 --env test --priv-mode system --source-dir "$SOURCE_DIR_TEST"
expect_fail "旧 --domain 已移除" "旧 --domain 已移除" \
    --host 203.0.113.10 --env test --priv-mode system --domain example.com --source-dir "$SOURCE_DIR_TEST"
expect_fail "production 禁止 IP" "不能使用 IP（production）" \
    --host 203.0.113.10 --env production --priv-mode system --site-mode single --public-host 203.0.113.10 --source-dir "$SOURCE_DIR_PROD"
expect_fail "production 自签需显式允许" "production 禁止自签证书" \
    --host 203.0.113.10 --env production --priv-mode system --site-mode single --public-host example.com --tls-mode selfsigned --source-dir "$SOURCE_DIR_PROD"
expect_fail "user 模式禁止 letsencrypt" "user 模式无法承担公网 80 端口" \
    --host 203.0.113.10 --env production --priv-mode user --site-mode single --public-host example.com --tls-mode letsencrypt --source-dir "$SOURCE_DIR_PROD"
expect_fail "user 模式禁止低端口" "必须使用非特权高端口" \
    --host 203.0.113.10 --env test --priv-mode user --site-mode single --public-host 203.0.113.10 --http-port 80 --source-dir "$SOURCE_DIR_TEST"
expect_fail "user 模式禁止自定义系统路径" "不支持自定义 --repo-dir" \
    --host 203.0.113.10 --env test --priv-mode user --site-mode single --public-host 203.0.113.10 --repo-dir /opt/tractor-poker --source-dir "$SOURCE_DIR_TEST"
expect_fail "single 模式禁止 portal-domain" "single 模式不要指定 --portal-domain" \
    --host 203.0.113.10 --env test --priv-mode system --site-mode single --public-host 203.0.113.10 --portal-domain example.com --source-dir "$SOURCE_DIR_TEST"
expect_fail "split 模式必须提供两个域名" "split 模式必须指定 --portal-domain" \
    --host 203.0.113.10 --env test --priv-mode system --site-mode split --game-domain poker.example.com --source-dir "$SOURCE_DIR_TEST"
expect_fail "split 游戏域名不能是 IP" "不能是 IP" \
    --host 203.0.113.10 --env test --priv-mode system --site-mode split --portal-domain example.com --game-domain 203.0.113.20 --source-dir "$SOURCE_DIR_TEST"
expect_fail "禁止 root SSH 用户" "部署 SSH 用户不能是 root" \
    --host 203.0.113.10 --env test --priv-mode system --site-mode single --public-host 203.0.113.10 --user root --source-dir "$SOURCE_DIR_TEST"
mkdir -p "${TMP_DIR_TEST}/empty-source"
expect_fail "缺少源码清单" "缺少源码清单" \
    --host 203.0.113.10 --env test --priv-mode system --site-mode single --public-host 203.0.113.10 --source-dir "${TMP_DIR_TEST}/empty-source"
cp -a "$SOURCE_DIR_TEST" "${TMP_DIR_TEST}/missing-package-source"
rm -f "${TMP_DIR_TEST}/missing-package-source/zlib-1.4.tar.gz"
expect_fail "缺少源码包" "缺少源码包" \
    --host 203.0.113.10 --env test --priv-mode system --site-mode single --public-host 203.0.113.10 --source-dir "${TMP_DIR_TEST}/missing-package-source"
cp -a "$SOURCE_DIR_TEST" "${TMP_DIR_TEST}/bad-hash-source"
printf 'tampered\n' >> "${TMP_DIR_TEST}/bad-hash-source/openssl-4.1.1.tar.gz"
expect_fail "源码包 SHA-256 与清单不一致" "SHA-256 与清单不一致" \
    --host 203.0.113.10 --env test --priv-mode system --site-mode single --public-host 203.0.113.10 --source-dir "${TMP_DIR_TEST}/bad-hash-source"
cp -a "$SOURCE_DIR_TEST" "${TMP_DIR_TEST}/bad-manifest-source"
printf "NGINX_VERSION='../bad'\n" > "${TMP_DIR_TEST}/bad-manifest-source/source-manifest.env"
expect_fail "源码清单字段非法" "源码清单缺少字段" \
    --host 203.0.113.10 --env test --priv-mode system --site-mode single --public-host 203.0.113.10 --source-dir "${TMP_DIR_TEST}/bad-manifest-source"
expect_fail "源码目录不存在" "找不到本地源码目录" \
    --host 203.0.113.10 --env test --priv-mode system --site-mode single --public-host 203.0.113.10 --source-dir "${TMP_DIR_TEST}/no-such-source"
expect_fail "源码清单环境与 --env 不一致" "源码清单环境（test）与部署 --env（production）不一致" \
    --host 203.0.113.10 --env production --priv-mode system --site-mode single --public-host example.com --tls-mode manual --source-dir "$SOURCE_DIR_TEST"
expect_fail "非法 --env" "--env 仅支持 production 或 test" \
    --host 203.0.113.10 --env staging --priv-mode system --site-mode single --public-host 203.0.113.10 --source-dir "$SOURCE_DIR_TEST"
expect_fail "非法 --site-mode" "--site-mode 仅支持 single 或 split" \
    --host 203.0.113.10 --env test --priv-mode system --site-mode dual --source-dir "$SOURCE_DIR_TEST"
expect_fail "非法 --game-base-path（..）" "GAME_BASE_PATH 不能包含 .." \
    --host 203.0.113.10 --env test --priv-mode system --site-mode single --public-host 203.0.113.10 --game-base-path /../bad --source-dir "$SOURCE_DIR_TEST"
expect_fail "非法 --game-base-path（非法字符）" "GAME_BASE_PATH 格式非法" \
    --host 203.0.113.10 --env test --priv-mode system --site-mode single --public-host 203.0.113.10 --game-base-path '/bad path' --source-dir "$SOURCE_DIR_TEST"
expect_fail "保留游戏前缀" "GAME_BASE_PATH 不能使用保留前缀" \
    --host 203.0.113.10 --env test --priv-mode system --site-mode single --public-host 203.0.113.10 --game-base-path /api/ --source-dir "$SOURCE_DIR_TEST"
expect_fail "端口冲突" "不能相同" \
    --host 203.0.113.10 --env test --priv-mode system --site-mode single --public-host 203.0.113.10 --http-port 8080 --https-port 443 --node-port 8080 --source-dir "$SOURCE_DIR_TEST"
expect_fail "未知参数" "未知参数" \
    --host 203.0.113.10 --env test --priv-mode system --site-mode single --public-host 203.0.113.10 --definitely-unknown --source-dir "$SOURCE_DIR_TEST"

dt_finish
