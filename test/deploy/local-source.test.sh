#!/usr/bin/env bash
# local-user-source.sh 离线测试：用本地 git / file:// fixture 覆盖二维矩阵与 manifest/哈希/排除项。
set -Eeuo pipefail
TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=helpers.sh
. "$TEST_DIR/helpers.sh"

SOURCE_SCRIPT="${DEPLOY_REPO_ROOT}/dep/local-user-source.sh"
TMP_DIR_TEST="$(mktemp -d "${TMPDIR:-/tmp}/tp-source-test.XXXXXX")"
trap 'rm -rf "$TMP_DIR_TEST"' EXIT

FIXTURES="${TMP_DIR_TEST}/fixtures"
DIST_DIR="${FIXTURES}/dist"
REPOS_DIR="${FIXTURES}/repos"
mkdir -p "$DIST_DIR" "$REPOS_DIR"

git_commit_tag() {
    local repo="$1" msg="$2" tag="$3"
    git -C "$repo" add -A
    git -C "$repo" commit -q -m "$msg"
    git -C "$repo" tag "$tag"
}

init_repo() {
    local repo="$1"
    mkdir -p "$repo"
    git -C "$repo" -c init.defaultBranch=main init -q
    git -C "$repo" config user.email fixture@example.invalid
    git -C "$repo" config user.name Fixture
    git -C "$repo" config commit.gpgsign false
}

sha_of() { sha256sum "$1" | awk '{print $1}'; }
manifest_val() { sed -n "s/^$2='\\(.*\\)'\$/\\1/p" "$1" | head -n 1; }

tar_has_exact() {
    local name="$1" archive="$2" entry="$3" list="$TMP_DIR_TEST/list.$$.txt"
    tar -tzf "$archive" > "$list"
    if grep -Fxq -- "$entry" "$list"; then
        dt_pass "$name"
    else
        dt_fail "$name（tar 缺少条目 ${entry}）"
    fi
    rm -f "$list"
}

tar_lacks_regex() {
    local name="$1" archive="$2" pattern="$3" list="$TMP_DIR_TEST/list.$$.txt"
    tar -tzf "$archive" > "$list"
    if grep -Eq -- "$pattern" "$list"; then
        dt_fail "$name（tar 不应匹配 ${pattern}）"
    else
        dt_pass "$name"
    fi
    rm -f "$list"
}

tar_file_equals() {
    local name="$1" archive="$2" entry="$3" want="$4" got
    got="$(tar -xzf "$archive" -O "$entry" 2>/dev/null || true)"
    dt_assert_eq "$name" "$got" "$want"
}

# ---------- 本地 git fixture ----------
APP_REPO="${REPOS_DIR}/app"
init_repo "$APP_REPO"
printf '// app v1.1.0\n' > "${APP_REPO}/server.js"
printf '<html>v1.1.0</html>\n' > "${APP_REPO}/index.html"
printf 'app v1.1.0\n' > "${APP_REPO}/MARKER"
git_commit_tag "$APP_REPO" "app 1.1.0" "v1.1.0"
printf '// app v1.2.0\n' > "${APP_REPO}/server.js"
printf '<html>v1.2.0</html>\n' > "${APP_REPO}/index.html"
printf 'app v1.2.0\n' > "${APP_REPO}/MARKER"
git_commit_tag "$APP_REPO" "app 1.2.0" "v1.2.0"
printf 'app v1.3.0-rc1\n' > "${APP_REPO}/MARKER"
git_commit_tag "$APP_REPO" "app 1.3.0 rc1" "v1.3.0-rc1"
APP_SPECIAL_REPO="${REPOS_DIR}/app-no-v110"
init_repo "$APP_SPECIAL_REPO"
printf '// app\n' > "${APP_SPECIAL_REPO}/server.js"
printf '<html>app</html>\n' > "${APP_SPECIAL_REPO}/index.html"
git_commit_tag "$APP_SPECIAL_REPO" "only v2" "v2.0.0"

NGINX_REPO="${REPOS_DIR}/nginx"
init_repo "$NGINX_REPO"
mkdir -p "${NGINX_REPO}/conf"
printf '#!/bin/sh\n' > "${NGINX_REPO}/configure"
printf 'nginx 1.31.11\n' > "${NGINX_REPO}/MARKER"
printf 'types {}\n' > "${NGINX_REPO}/conf/mime.types"
git_commit_tag "$NGINX_REPO" "nginx mainline baseline" "release-1.31.11"
printf 'nginx 1.30.9\n' > "${NGINX_REPO}/MARKER"
git_commit_tag "$NGINX_REPO" "nginx stable latest" "release-1.30.9"

OPENSSL_REPO="${REPOS_DIR}/openssl"
init_repo "$OPENSSL_REPO"
printf 'openssl 4.1.1\n' > "${OPENSSL_REPO}/MARKER"
git_commit_tag "$OPENSSL_REPO" "openssl baseline" "openssl-4.1.1"
printf 'openssl 4.1.2\n' > "${OPENSSL_REPO}/MARKER"
git_commit_tag "$OPENSSL_REPO" "openssl latest" "openssl-4.1.2"
printf 'openssl beta\n' > "${OPENSSL_REPO}/MARKER"
git_commit_tag "$OPENSSL_REPO" "openssl beta" "openssl-4.2.0-beta1"

PCRE2_REPO="${REPOS_DIR}/pcre2"
init_repo "$PCRE2_REPO"
mkdir -p "${PCRE2_REPO}/deps/sljit"
printf 'pcre2 10.50\n' > "${PCRE2_REPO}/MARKER"
printf 'sljit baseline\n' > "${PCRE2_REPO}/deps/sljit/sljitLir.c"
git_commit_tag "$PCRE2_REPO" "pcre2 baseline" "pcre2-10.50"
printf 'pcre2 10.51\n' > "${PCRE2_REPO}/MARKER"
printf 'sljit latest\n' > "${PCRE2_REPO}/deps/sljit/sljitLir.c"
git_commit_tag "$PCRE2_REPO" "pcre2 latest" "pcre2-10.51"
printf 'pcre2 rc\n' > "${PCRE2_REPO}/MARKER"
git_commit_tag "$PCRE2_REPO" "pcre2 rc" "pcre2-10.52-RC1"

ZLIB_REPO="${REPOS_DIR}/zlib"
init_repo "$ZLIB_REPO"
printf 'zlib 1.4\n' > "${ZLIB_REPO}/MARKER"
git_commit_tag "$ZLIB_REPO" "zlib baseline" "v1.4"
printf 'zlib 1.5\n' > "${ZLIB_REPO}/MARKER"
git_commit_tag "$ZLIB_REPO" "zlib latest" "v1.5"

# Node 官方 dist/index fixture
make_node_dist() {
    local ver="$1" content="$2" dir file
    dir="${DIST_DIR}/v${ver}"
    file="node-v${ver}-linux-x64.tar.xz"
    mkdir -p "$dir"
    printf '%s\n' "$content" > "${dir}/${file}"
    printf '%s  %s\n' "$(sha_of "${dir}/${file}")" "$file" > "${dir}/SHASUMS256.txt"
}
make_node_dist "24.22.0" "node fixture 24.22.0"
make_node_dist "26.15.1" "node fixture 26.15.1"
cat > "${FIXTURES}/index.json" <<'EOF'
[{"version":"v27.0.0","lts":false},{"version":"v26.15.1","lts":"Krypton"},{"version":"v24.22.0","lts":"Jod"}]
EOF
cat > "${FIXTURES}/nginx-download.html" <<'EOF'
<html><body>
<h2>Mainline version</h2>
<a href="/download/nginx-1.31.11.tar.gz">nginx-1.31.11</a>
<h2>Stable version</h2>
<a href="/download/nginx-1.30.9.tar.gz">nginx-1.30.9</a>
</body></html>
EOF

APP_URL="file://${APP_REPO}"
NGINX_URL="file://${NGINX_REPO}"
OPENSSL_URL="file://${OPENSSL_REPO}"
PCRE2_URL="file://${PCRE2_REPO}"
ZLIB_URL="file://${ZLIB_REPO}"
NODE_DIST_URL="file://${DIST_DIR}"
NODE_INDEX_URL="file://${FIXTURES}/index.json"
NGINX_PAGE_URL="file://${FIXTURES}/nginx-download.html"

run_source() {
    env \
        TP_SOURCE_APP_GIT_URL="$APP_URL" \
        TP_SOURCE_NGINX_GIT_URL="$NGINX_URL" \
        TP_SOURCE_OPENSSL_GIT_URL="$OPENSSL_URL" \
        TP_SOURCE_PCRE2_GIT_URL="$PCRE2_URL" \
        TP_SOURCE_ZLIB_GIT_URL="$ZLIB_URL" \
        TP_SOURCE_NODE_DIST_URL="${NODE_DIST_URL_OVERRIDE:-$NODE_DIST_URL}" \
        TP_SOURCE_NODE_INDEX_URL="$NODE_INDEX_URL" \
        TP_SOURCE_NGINX_DOWNLOAD_PAGE="$NGINX_PAGE_URL" \
        bash "$SOURCE_SCRIPT" "$@"
}

run_source_capture() {
    local rc
    set +e
    RUN_OUT="$(run_source "$@" 2>&1)"
    rc=$?
    set -e
    RUN_RC="$rc"
}

expect_source_fail() {
    local name="$1" needle="$2"; shift 2
    run_source_capture "$@"
    if [ "$RUN_RC" -ne 0 ] && printf '%s\n' "$RUN_OUT" | grep -Fq -- "$needle"; then
        dt_pass "拒绝非法输入：${name}"
    else
        dt_fail "应拒绝：${name}（rc=${RUN_RC}，期望错误含 [${needle}]）输出：${RUN_OUT}"
    fi
}

make_baseline_source() {
    local dir="$1" f
    mkdir -p "$dir"
    for f in \
        nginx-1.31.11.tar.gz \
        openssl-4.1.1.tar.gz \
        pcre2-10.50.tar.gz \
        zlib-1.4.tar.gz \
        node-v24.22.0-linux-x64.tar.xz; do
        printf 'baseline %s\n' "$f" > "${dir}/${f}"
    done
}

# 1) test + initial：仅更新 app tar 与 manifest，读取本地基线工具链
TEST_INIT="${TMP_DIR_TEST}/test-initial"
make_baseline_source "$TEST_INIT"
sha256sum "${TEST_INIT}/nginx-1.31.11.tar.gz" "${TEST_INIT}/openssl-4.1.1.tar.gz" \
    "${TEST_INIT}/pcre2-10.50.tar.gz" "${TEST_INIT}/zlib-1.4.tar.gz" \
    "${TEST_INIT}/node-v24.22.0-linux-x64.tar.xz" > "${TMP_DIR_TEST}/test-init-before.sha"
run_source_capture --env test --version initial --source-dir "$TEST_INIT"
dt_assert_eq "test+initial 成功" "$RUN_RC" "0"
if sha256sum -c "${TMP_DIR_TEST}/test-init-before.sha" >/dev/null 2>&1; then
    dt_pass "test+initial 不改写现有基线包"
else
    dt_fail "test+initial 应保持现有基线包不变"
fi
TEST_INIT_MANIFEST="${TEST_INIT}/source-manifest.env"
dt_assert_file_nonempty "test+initial 生成 manifest" "$TEST_INIT_MANIFEST"
dt_assert_eq "test+initial manifest env" "$(manifest_val "$TEST_INIT_MANIFEST" SOURCE_ENV)" "test"
dt_assert_eq "test+initial manifest policy" "$(manifest_val "$TEST_INIT_MANIFEST" SOURCE_VERSION_POLICY)" "initial"
dt_assert_eq "test+initial manifest app origin" "$(manifest_val "$TEST_INIT_MANIFEST" SOURCE_APP_ORIGIN)" "local"
dt_assert_eq "test+initial manifest app ref" "$(manifest_val "$TEST_INIT_MANIFEST" SOURCE_APP_REF)" "WORKTREE"
dt_assert_eq "test+initial nginx 基线" "$(manifest_val "$TEST_INIT_MANIFEST" NGINX_VERSION)" "1.31.11"
dt_assert_eq "test+initial node 基线" "$(manifest_val "$TEST_INIT_MANIFEST" NODE_VERSION)" "24.22.0"
dt_assert_eq "test+initial app SHA-256" "$(manifest_val "$TEST_INIT_MANIFEST" APP_SHA256)" "$(sha_of "${TEST_INIT}/tractor-poker.tar.gz")"
tar_has_exact "app tar 顶层目录与 server.js" "${TEST_INIT}/tractor-poker.tar.gz" "tractor-poker/server.js"
tar_has_exact "app tar 包含 dep 源码脚本" "${TEST_INIT}/tractor-poker.tar.gz" "tractor-poker/dep/local-user-source.sh"
tar_lacks_regex "app tar 排除 .git" "${TEST_INIT}/tractor-poker.tar.gz" '(^|/)\.git(/|$)'
tar_lacks_regex "app tar 排除 node_modules" "${TEST_INIT}/tractor-poker.tar.gz" '^tractor-poker/node_modules/'
tar_lacks_regex "app tar 排除 data" "${TEST_INIT}/tractor-poker.tar.gz" '^tractor-poker/data/'
tar_lacks_regex "app tar 排除 test" "${TEST_INIT}/tractor-poker.tar.gz" '^tractor-poker/test/'
tar_lacks_regex "app tar 排除 e2e" "${TEST_INIT}/tractor-poker.tar.gz" '^tractor-poker/e2e/'
tar_lacks_regex "app tar 排除 doc" "${TEST_INIT}/tractor-poker.tar.gz" '^tractor-poker/doc/'

EMPTY_SOURCE="${TMP_DIR_TEST}/empty-source"
mkdir -p "$EMPTY_SOURCE"
expect_source_fail "test+initial 缺少基线包" "缺少基线源码包" \
    --env test --version initial --source-dir "$EMPTY_SOURCE"

# 2) test + latest-stable：联网解析最新工具链（本地 fixture），app 仍为本地工作区
TEST_LATEST="${TMP_DIR_TEST}/test-latest"
make_baseline_source "$TEST_LATEST"
sha256sum "${TEST_LATEST}/nginx-1.31.11.tar.gz" "${TEST_LATEST}/openssl-4.1.1.tar.gz" \
    "${TEST_LATEST}/pcre2-10.50.tar.gz" "${TEST_LATEST}/zlib-1.4.tar.gz" \
    "${TEST_LATEST}/node-v24.22.0-linux-x64.tar.xz" > "${TMP_DIR_TEST}/test-latest-before.sha"
run_source_capture --env test --version latest-stable --source-dir "$TEST_LATEST"
dt_assert_eq "test+latest-stable 成功" "$RUN_RC" "0"
TEST_LATEST_MANIFEST="${TEST_LATEST}/source-manifest.env"
dt_assert_eq "test+latest manifest policy" "$(manifest_val "$TEST_LATEST_MANIFEST" SOURCE_VERSION_POLICY)" "latest-stable"
dt_assert_eq "test+latest app origin 仍为 local" "$(manifest_val "$TEST_LATEST_MANIFEST" SOURCE_APP_ORIGIN)" "local"
dt_assert_eq "test+latest nginx stable 版本" "$(manifest_val "$TEST_LATEST_MANIFEST" NGINX_VERSION)" "1.30.9"
dt_assert_eq "test+latest openssl 版本" "$(manifest_val "$TEST_LATEST_MANIFEST" OPENSSL_VERSION)" "4.1.2"
dt_assert_eq "test+latest pcre2 版本" "$(manifest_val "$TEST_LATEST_MANIFEST" PCRE2_VERSION)" "10.51"
dt_assert_eq "test+latest zlib 版本" "$(manifest_val "$TEST_LATEST_MANIFEST" ZLIB_VERSION)" "1.5"
dt_assert_eq "test+latest node LTS 版本" "$(manifest_val "$TEST_LATEST_MANIFEST" NODE_VERSION)" "26.15.1"
if sha256sum -c "${TMP_DIR_TEST}/test-latest-before.sha" >/dev/null 2>&1; then
    dt_pass "test+latest-stable 保留旧基线包内容"
else
    dt_fail "test+latest-stable 不应覆盖旧基线包"
fi
tar_file_equals "test+latest nginx 源码" "${TEST_LATEST}/nginx-1.30.9.tar.gz" "nginx-1.30.9/MARKER" "nginx 1.30.9"
tar_file_equals "test+latest openssl 源码" "${TEST_LATEST}/openssl-4.1.2.tar.gz" "openssl-4.1.2/MARKER" "openssl 4.1.2"
tar_file_equals "test+latest pcre2 源码含 sljit" "${TEST_LATEST}/pcre2-10.51.tar.gz" "pcre2-10.51/deps/sljit/sljitLir.c" "sljit latest"
tar_file_equals "test+latest zlib 源码" "${TEST_LATEST}/zlib-1.5.tar.gz" "zlib-1.5/MARKER" "zlib 1.5"
dt_assert_eq "test+latest node 包内容" "$(cat "${TEST_LATEST}/node-v26.15.1-linux-x64.tar.xz")" "node fixture 26.15.1"
dt_assert_eq "test+latest node SHA-256" "$(manifest_val "$TEST_LATEST_MANIFEST" NODE_SHA256)" "$(sha_of "${TEST_LATEST}/node-v26.15.1-linux-x64.tar.xz")"

# 2.1) test + latest-stable：source 目录被清空/删除时仍可自动创建并完成准备
TEST_LATEST_CLEAN="${TMP_DIR_TEST}/test-latest-clean"
run_source_capture --env test --version latest-stable --source-dir "$TEST_LATEST_CLEAN"
dt_assert_eq "test+latest-stable 自动创建不存在目录" "$RUN_RC" "0"
dt_assert_file_nonempty "test+latest-clean 生成 manifest" "${TEST_LATEST_CLEAN}/source-manifest.env"
dt_assert_file_nonempty "test+latest-clean 生成 app tar" "${TEST_LATEST_CLEAN}/tractor-poker.tar.gz"

# 2b) Node checksum 不匹配必须失败
BAD_DIST="${FIXTURES}/bad-dist"
cp -a "$DIST_DIR" "$BAD_DIST"
printf 'corrupted\n' >> "${BAD_DIST}/v26.15.1/node-v26.15.1-linux-x64.tar.xz"
NODE_DIST_URL_OVERRIDE="file://${BAD_DIST}" expect_source_fail "Node SHASUMS256 校验失败" "SHA-256 校验失败" \
    --env test --version latest-stable --source-dir "$TEST_LATEST" --out-dir "${TMP_DIR_TEST}/bad-node-out"

# 3) production + initial：业务代码与工具链从 git，Node 从官方预编译 tar
PROD_INIT="${TMP_DIR_TEST}/prod-initial"
run_source_capture --env production --version initial --out-dir "$PROD_INIT"
dt_assert_eq "production+initial 成功" "$RUN_RC" "0"
PROD_INIT_MANIFEST="${PROD_INIT}/source-manifest.env"
dt_assert_eq "prod+initial manifest env" "$(manifest_val "$PROD_INIT_MANIFEST" SOURCE_ENV)" "production"
dt_assert_eq "prod+initial manifest policy" "$(manifest_val "$PROD_INIT_MANIFEST" SOURCE_VERSION_POLICY)" "initial"
dt_assert_eq "prod+initial app origin" "$(manifest_val "$PROD_INIT_MANIFEST" SOURCE_APP_ORIGIN)" "git"
dt_assert_eq "prod+initial app ref" "$(manifest_val "$PROD_INIT_MANIFEST" SOURCE_APP_REF)" "v1.1.0"
[[ "$(manifest_val "$PROD_INIT_MANIFEST" SOURCE_APP_COMMIT)" =~ ^[0-9a-f]{40}$ ]] \
    && dt_pass "prod+initial 记录 app commit" \
    || dt_fail "prod+initial 应记录 40 位 git commit"
tar_file_equals "prod+initial app 取自 v1.1.0" "${PROD_INIT}/tractor-poker.tar.gz" "tractor-poker/MARKER" "app v1.1.0"
tar_lacks_regex "prod+initial app tar 无 .git" "${PROD_INIT}/tractor-poker.tar.gz" '(^|/)\.git(/|$)'
tar_file_equals "prod+initial nginx 基线" "${PROD_INIT}/nginx-1.31.11.tar.gz" "nginx-1.31.11/MARKER" "nginx 1.31.11"
tar_file_equals "prod+initial openssl 基线" "${PROD_INIT}/openssl-4.1.1.tar.gz" "openssl-4.1.1/MARKER" "openssl 4.1.1"
tar_file_equals "prod+initial pcre2 基线" "${PROD_INIT}/pcre2-10.50.tar.gz" "pcre2-10.50/MARKER" "pcre2 10.50"
tar_file_equals "prod+initial zlib 基线" "${PROD_INIT}/zlib-1.4.tar.gz" "zlib-1.4/MARKER" "zlib 1.4"
dt_assert_eq "prod+initial node 版本" "$(manifest_val "$PROD_INIT_MANIFEST" NODE_VERSION)" "24.22.0"
dt_assert_eq "prod+initial nginx SHA" "$(manifest_val "$PROD_INIT_MANIFEST" NGINX_SHA256)" "$(sha_of "${PROD_INIT}/nginx-1.31.11.tar.gz")"
dt_assert_eq "prod+initial app SHA" "$(manifest_val "$PROD_INIT_MANIFEST" APP_SHA256)" "$(sha_of "${PROD_INIT}/tractor-poker.tar.gz")"

# 3b) production+initial 缺少初始 tag 必须失败
run_source_capture --env production --version initial --out-dir "${TMP_DIR_TEST}/prod-missing-tag" \
    --app-git-url "file://${APP_SPECIAL_REPO}"
if [ "$RUN_RC" -ne 0 ] && printf '%s\n' "$RUN_OUT" | grep -Fq -- '获取业务代码失败'; then
    dt_pass "拒绝非法输入：production+initial 缺少 v1.1.0 tag"
else
    dt_fail "production+initial 缺 tag 应失败（rc=${RUN_RC}）输出：${RUN_OUT}"
fi

# 4) production + latest-stable：联网解析最新稳定 app tag 与工具链
PROD_LATEST="${TMP_DIR_TEST}/prod-latest"
run_source_capture --env production --version latest-stable --out-dir "$PROD_LATEST"
dt_assert_eq "production+latest-stable 成功" "$RUN_RC" "0"
PROD_LATEST_MANIFEST="${PROD_LATEST}/source-manifest.env"
dt_assert_eq "prod+latest policy" "$(manifest_val "$PROD_LATEST_MANIFEST" SOURCE_VERSION_POLICY)" "latest-stable"
dt_assert_eq "prod+latest app 最新稳定 tag" "$(manifest_val "$PROD_LATEST_MANIFEST" SOURCE_APP_REF)" "v1.2.0"
dt_assert_eq "prod+latest nginx 版本" "$(manifest_val "$PROD_LATEST_MANIFEST" NGINX_VERSION)" "1.30.9"
dt_assert_eq "prod+latest openssl 版本" "$(manifest_val "$PROD_LATEST_MANIFEST" OPENSSL_VERSION)" "4.1.2"
dt_assert_eq "prod+latest pcre2 版本" "$(manifest_val "$PROD_LATEST_MANIFEST" PCRE2_VERSION)" "10.51"
dt_assert_eq "prod+latest zlib 版本" "$(manifest_val "$PROD_LATEST_MANIFEST" ZLIB_VERSION)" "1.5"
dt_assert_eq "prod+latest node 版本" "$(manifest_val "$PROD_LATEST_MANIFEST" NODE_VERSION)" "26.15.1"
tar_file_equals "prod+latest app 取自 v1.2.0" "${PROD_LATEST}/tractor-poker.tar.gz" "tractor-poker/MARKER" "app v1.2.0"
tar_file_equals "prod+latest nginx 源码" "${PROD_LATEST}/nginx-1.30.9.tar.gz" "nginx-1.30.9/MARKER" "nginx 1.30.9"
dt_assert_eq "prod+latest node 包 SHA" "$(manifest_val "$PROD_LATEST_MANIFEST" NODE_SHA256)" "$(sha_of "${PROD_LATEST}/node-v26.15.1-linux-x64.tar.xz")"

# 5) 参数/环境校验
expect_source_fail "非法 --env" "--env 仅支持 production 或 test" --env staging --version initial --out-dir "${TMP_DIR_TEST}/bad-env"
expect_source_fail "非法 --version" "--version 仅支持 initial 或 latest-stable" --env test --version beta --source-dir "$TEST_INIT"
expect_source_fail "非法 --version 缺参数" "必须指定 --version" --env test --source-dir "$TEST_INIT"

# 镜像候选顺序与关闭逻辑（不访问网络，仅校验候选生成）
MIRROR_CANDIDATES="$(TP_SOURCE_GITHUB_MIRRORS='https://mirror-a.test, https://mirror-b.test' \
    bash -c '. "$1"; github_url_candidates "$2"' _ "$SOURCE_SCRIPT" 'https://github.com/openssl/openssl.git')"
dt_assert_eq "GitHub 候选顺序含官方与两个镜像" "$MIRROR_CANDIDATES" \
    "https://github.com/openssl/openssl.git
https://mirror-a.test/https://github.com/openssl/openssl.git
https://mirror-b.test/https://github.com/openssl/openssl.git"
MIRROR_DISABLED="$(TP_SOURCE_GITHUB_MIRRORS='' \
    bash -c '. "$1"; github_url_candidates "$2"' _ "$SOURCE_SCRIPT" 'https://github.com/openssl/openssl.git')"
dt_assert_eq "GitHub 镜像可通过空字符串关闭" "$MIRROR_DISABLED" "https://github.com/openssl/openssl.git"
LOCAL_CANDIDATES="$(TP_SOURCE_GITHUB_MIRRORS='https://mirror-a.test' \
    bash -c '. "$1"; github_url_candidates "$2"' _ "$SOURCE_SCRIPT" 'file:///tmp/localsrc.git')"
dt_assert_eq "非 GitHub URL 不追加镜像" "$LOCAL_CANDIDATES" "file:///tmp/localsrc.git"

set +e
HELP_OUT="$(bash "$SOURCE_SCRIPT" --help 2>&1)"
HELP_RC=$?
set -e
if [ "$HELP_RC" -eq 0 ] && printf '%s\n' "$HELP_OUT" | grep -Fq -- '--version <initial|latest-stable>'; then
    dt_pass "--help 输出用法"
else
    dt_fail "--help 失败（rc=${HELP_RC}）"
fi

dt_finish
