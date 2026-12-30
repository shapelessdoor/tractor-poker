#!/usr/bin/env bash
# ============================================================
# tractor-poker 操作机侧源码准备（在操作机执行）
# 按 --env production|test 与 --version initial|latest-stable 准备六个源码包，
# 生成统一 source-manifest.env（版本、包名、SHA-256、业务代码来源/commit 等）。
#
# 环境 × 版本策略：
#   test + initial       业务代码现场打包本地最新工作区；工具链使用同级 source/ 现有基线包
#                        （只更新 app tar 与 manifest，不覆盖现有基线包）
#   test + latest-stable 业务代码仍现场打包本地最新工作区；工具链联网解析并获取最新稳定版
#   production + initial 业务代码从 GitHub git 获取固定初始 tag（默认 v1.1.0）；
#                        工具链从 GitHub git 获取固定基线版本，Node 用官方预编译 tar
#   production + latest  业务代码从 GitHub 获取最新稳定 semver tag；
#                        工具链联网解析并获取最新稳定版，Node 用官方预编译 tar
#
# 默认输出目录：
#   test       ../source/（可用 --out-dir / --source-dir 覆盖）
#   production ../source-production/（可用 --out-dir 覆盖）
#
# 上游地址默认见 dep/lib/source.sh；测试/镜像可用环境变量覆盖：
#   TP_SOURCE_APP_GIT_URL / TP_SOURCE_NGINX_GIT_URL / TP_SOURCE_OPENSSL_GIT_URL /
#   TP_SOURCE_PCRE2_GIT_URL / TP_SOURCE_ZLIB_GIT_URL / TP_SOURCE_NODE_DIST_URL /
#   TP_SOURCE_NODE_INDEX_URL / TP_SOURCE_NGINX_DOWNLOAD_PAGE /
#   TP_SOURCE_APP_INITIAL_REF / TP_SOURCE_GITHUB_API_URL /
#   TP_SOURCE_GITHUB_MIRRORS / TP_SOURCE_GITHUB_TOKEN
# ============================================================
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
TP_LOG_NAME="local-user-source"
# shellcheck source=lib/common.sh
. "$SCRIPT_DIR/lib/common.sh"
# shellcheck source=lib/source.sh
. "$SCRIPT_DIR/lib/source.sh"

DEPLOY_ENV=""
VERSION_POLICY=""
SOURCE_DIR=""
OUT_DIR=""
REPO_DIR="$REPO_ROOT"
APP_GIT_URL="${TP_SOURCE_APP_GIT_URL:-$TP_SOURCE_DEFAULT_APP_GIT_URL}"
TMP_ROOT=""
GITHUB_OFFICIAL_UNREACHABLE=0
GIT_CLONE_ERROR=""
GIT_CLONE_MIRROR_PREFIX=""
GIT_CLONE_IS_GITHUB=0
GIT_TAG_ERROR=""
GIT_SUBMODULE_ERROR=""
GITHUB_API_ERROR=""

cleanup() {
    [ -n "$TMP_ROOT" ] && rm -rf "$TMP_ROOT" 2>/dev/null || true
}
trap cleanup EXIT

usage() {
    cat <<'EOF'
用法（在操作机执行，先准备源码，再运行 local-user-deploy.sh）：
  bash dep/local-user-source.sh --env <production|test> --version <initial|latest-stable> [选项]

必选：
  --env <production|test>         目标部署环境
  --version <initial|latest-stable>（别名 --version-policy）
                                   initial：固定初始基线；latest-stable：联网解析并获取最新稳定版

选项：
  --source-dir <目录>             本地基线源目录，默认仓库上一级 source/
                                  test+initial 从此读取五个非 app 基线包；test 模式默认输出到此目录
  --out-dir <目录>                输出目录；默认：test=--source-dir，production=仓库上一级 source-production/
  --repo-dir <目录>               本地业务代码仓库，默认脚本所在仓库根目录（仅 test 模式打包工作区用）
  --app-git-url <URL>             production 业务代码 git 地址（默认官方仓库）
  --help, -h                      显示本帮助

产物：六源码包（nginx/openssl/pcre2/zlib/node/tractor-poker）与 source-manifest.env。
说明：
  - test+initial 只更新 app tar 与 manifest，不改写现有基线包。
  - test+latest-stable 将最新版本包写入输出目录（不删除旧基线文件；输出目录不存在时自动创建），app 仍为本地工作区。
  - production 业务代码与 Nginx/OpenSSL/PCRE2/zlib 均通过 git 获取；GitHub 直连失败时自动切换国内镜像
    （TP_SOURCE_GITHUB_MIRRORS，置空可关闭）；Node 使用官方预编译 tar 并校验 SHASUMS256。
  - 之后固定执行：
      bash dep/local-user-deploy.sh ... --source-dir <输出目录>
EOF
}

parse_args() {
    while [ $# -gt 0 ]; do
        case "$1" in
            --env|--deploy-env)       [ $# -ge 2 ] || die "$1 缺少参数"; DEPLOY_ENV="$2"; shift 2 ;;
            --env=*|--deploy-env=*)   DEPLOY_ENV="${1#*=}"; shift ;;
            --version|--version-policy) [ $# -ge 2 ] || die "$1 缺少参数"; VERSION_POLICY="$2"; shift 2 ;;
            --version=*|--version-policy=*) VERSION_POLICY="${1#*=}"; shift ;;
            --source-dir)             [ $# -ge 2 ] || die "--source-dir 缺少参数"; SOURCE_DIR="$2"; shift 2 ;;
            --source-dir=*)           SOURCE_DIR="${1#*=}"; shift ;;
            --out-dir)                [ $# -ge 2 ] || die "--out-dir 缺少参数"; OUT_DIR="$2"; shift 2 ;;
            --out-dir=*)              OUT_DIR="${1#*=}"; shift ;;
            --repo-dir)               [ $# -ge 2 ] || die "--repo-dir 缺少参数"; REPO_DIR="$2"; shift 2 ;;
            --repo-dir=*)             REPO_DIR="${1#*=}"; shift ;;
            --app-git-url)            [ $# -ge 2 ] || die "--app-git-url 缺少参数"; APP_GIT_URL="$2"; shift 2 ;;
            --app-git-url=*)          APP_GIT_URL="${1#*=}"; shift ;;
            --help|-h)                usage; exit 0 ;;
            *)                        die "未知参数：$1（--help 查看用法）" ;;
        esac
    done
}

canonical_dir() {
    local p="$1" desc="$2"
    [ -d "$p" ] || die "${desc}不存在：${p}"
    (cd "$p" && pwd -P)
}

abs_path_create() {
    local p="$1" desc="$2"
    mkdir -p "$p" || die "无法创建${desc}：${p}"
    (cd "$p" && pwd -P)
}

validate_args() {
    DEPLOY_ENV="$(printf '%s' "$DEPLOY_ENV" | tr '[:upper:]' '[:lower:]')"
    VERSION_POLICY="$(printf '%s' "$VERSION_POLICY" | tr '[:upper:]' '[:lower:]')"
    [ -n "$DEPLOY_ENV" ] || die "必须指定 --env production|test"
    [ -n "$VERSION_POLICY" ] || die "必须指定 --version initial|latest-stable"
    case "$DEPLOY_ENV" in production|test) ;; *) die "--env 仅支持 production 或 test：${DEPLOY_ENV}" ;; esac
    case "$VERSION_POLICY" in initial|latest-stable) ;; *) die "--version 仅支持 initial 或 latest-stable：${VERSION_POLICY}" ;; esac

    REPO_DIR="$(canonical_dir "$REPO_DIR" "本地业务代码仓库")"
    [ -s "${REPO_DIR}/server.js" ] || die "本地业务代码仓库缺少 server.js：${REPO_DIR}"
    [ -s "${REPO_DIR}/index.html" ] || die "本地业务代码仓库缺少 index.html：${REPO_DIR}"

    if [ -z "$SOURCE_DIR" ]; then
        SOURCE_DIR="$(cd "$REPO_ROOT/.." && pwd)/source"
    fi
    SOURCE_DIR="$(printf '%s' "$SOURCE_DIR" | sed 's:/*$::')"
    [ -n "$SOURCE_DIR" ] || SOURCE_DIR="/"

    if [ -z "$OUT_DIR" ]; then
        if [ "$DEPLOY_ENV" = "test" ]; then
            OUT_DIR="$SOURCE_DIR"
        else
            OUT_DIR="$(cd "$REPO_ROOT/.." && pwd)/source-production"
        fi
    fi

    if [ "$DEPLOY_ENV" = "test" ] && [ "$VERSION_POLICY" = "initial" ]; then
        # test+initial 必须读取现有基线包；test+latest-stable 不依赖旧目录，可由输出目录自动创建
        SOURCE_DIR="$(canonical_dir "$SOURCE_DIR" "本地源目录")"
    fi
    OUT_DIR="$(abs_path_create "$OUT_DIR" "输出目录")"

    command -v tar >/dev/null 2>&1 || die "操作机缺少 tar"
    command -v sha256sum >/dev/null 2>&1 || die "操作机缺少 sha256sum"
    if [ "$DEPLOY_ENV" = "production" ] || [ "$VERSION_POLICY" = "latest-stable" ]; then
        command -v git >/dev/null 2>&1 || die "操作机缺少 git"
        command -v curl >/dev/null 2>&1 || die "操作机缺少 curl"
    fi
    [ -n "$APP_GIT_URL" ] || die "--app-git-url 不能为空"

    TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/local-user-source.XXXXXX")"
    chmod 700 "$TMP_ROOT"
}

sha256_file() {
    sha256sum "$1" | awk '{print $1}'
}

local_repo_commit() {
    local commit="unknown"
    if command -v git >/dev/null 2>&1 && git -C "$REPO_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
        commit="$(git -C "$REPO_DIR" rev-parse HEAD 2>/dev/null || echo unknown)"
    fi
    [[ "$commit" =~ ^[A-Za-z0-9._-]+$ ]] || commit="unknown"
    printf '%s' "$commit"
}

# 打包业务代码：固定顶层目录 tractor-poker/，排除版本库、数据与开发/测试资产（与远端 rsync 排除保持一致）
make_app_tar() {
    local src_dir="$1" out_file="$2" stage tmp_out
    [ -s "${src_dir}/server.js" ] || die "业务代码缺少 server.js：${src_dir}"
    [ -s "${src_dir}/index.html" ] || die "业务代码缺少 index.html：${src_dir}"
    stage="$(mktemp -d "${TMP_ROOT}/app-tar.XXXXXX")"
    mkdir -p "${stage}/tractor-poker"
    tar -C "$src_dir" \
        --exclude='.git' --exclude='.gitnexus' --exclude='.claude' --exclude='.opencode' \
        --exclude='data' --exclude='node_modules' --exclude='test' --exclude='doc' --exclude='e2e' \
        --exclude='test-results' --exclude='playwright-report' --exclude='blob-report' \
        --exclude='package.json' --exclude='package-lock.json' \
        --exclude='playwright.config.js' --exclude='opencode.json' \
        -cf - . | tar -C "${stage}/tractor-poker" -xf -
    [ -s "${stage}/tractor-poker/server.js" ] || die "打包后缺少 server.js"
    [ -s "${stage}/tractor-poker/index.html" ] || die "打包后缺少 index.html"
    tmp_out="${out_file}.tmp.$$"
    tar -czf "$tmp_out" -C "$stage" tractor-poker
    mv -f "$tmp_out" "$out_file"
}

# ---------- GitHub 地址、镜像与网络访问 ----------
github_repo_slug() {
    local url="$1" repo
    if [[ "$url" =~ ^https?://github\.com/([^/]+)/([^/]+)(\.git)?/?$ ]]; then
        repo="${BASH_REMATCH[1]}/${BASH_REMATCH[2]}"
        repo="${repo%.git}"
        printf '%s' "$repo"
        return 0
    fi
    return 1
}

# 镜像列表：空格/逗号/分号分隔；显式传空字符串可关闭镜像。
github_mirror_list() {
    local list="${TP_SOURCE_GITHUB_MIRRORS-$TP_SOURCE_DEFAULT_GITHUB_MIRRORS}"
    printf '%s\n' "$list" | tr ',;' '  ' | awk '{for (i = 1; i <= NF; i++) print $i}'
}

github_mirror_urls() {
    local url="$1" mirror
    github_repo_slug "$url" >/dev/null 2>&1 || return 0
    while IFS= read -r mirror; do
        [ -n "$mirror" ] || continue
        printf '%s/%s\n' "${mirror%/}" "$url"
    done < <(github_mirror_list)
}

github_url_candidates() {
    local url="$1"
    printf '%s\n' "$url"
    github_mirror_urls "$url"
}

run_with_timeout() {
    local seconds="$1"
    shift
    if command -v timeout >/dev/null 2>&1; then
        timeout "$seconds" "$@"
    else
        "$@"
    fi
}

# 单次连接探测：HEAD 只判断是否可达（405/404 等 HTTP 响应也算可达）。
# 仅缓存官方 github.com 的失败结果，避免后续仓库重复等待；镜像每次仍独立尝试。
url_is_reachable() {
    local url="$1" probe
    case "$url" in
        file://*|/*|./*|../*) return 0 ;;
    esac
    if [ "$GITHUB_OFFICIAL_UNREACHABLE" = "1" ] && github_repo_slug "$url" >/dev/null 2>&1; then
        return 1
    fi
    case "$url" in
        *.git) probe="${url%/}/info/refs?service=git-upload-pack" ;;
        *) probe="$url" ;;
    esac
    if curl -sSI -o /dev/null --connect-timeout 3 --max-time 8 "$probe" >/dev/null 2>&1; then
        return 0
    fi
    if github_repo_slug "$url" >/dev/null 2>&1; then
        GITHUB_OFFICIAL_UNREACHABLE=1
    fi
    return 1
}

# 先走 GitHub API；失败时由调用方切换到镜像 git ls-remote。
github_api_tags() {
    local repo="$1"
    local api base url err detail token response
    local -a curl_args
    api="${TP_SOURCE_GITHUB_API_URL:-$TP_SOURCE_DEFAULT_GITHUB_API_URL}"
    base="${api%/}"
    url="${base}/repos/${repo}/git/matching-refs/tags/"
    token="${TP_SOURCE_GITHUB_TOKEN:-${GITHUB_TOKEN:-}}"
    err="${TMP_ROOT}/github-tags.err.$$"
    curl_args=(-fsSL --connect-timeout 5 --max-time 20 -H 'Accept: application/vnd.github+json')
    [ -z "$token" ] || curl_args+=(-H "Authorization: Bearer ${token}")
    : > "$err"
    if response="$(curl "${curl_args[@]}" "$url" 2>"$err")"; then
        printf '%s\n' "$response" \
            | sed -n 's/.*"ref":[[:space:]]*"refs\/tags\/\([^"]*\)".*/\1/p'
        return 0
    fi
    detail="$(tail -n 1 "$err" 2>/dev/null | tr -d '\r')"
    GITHUB_API_ERROR="${detail:-未知 curl 错误}"
    return 1
}

git_ls_remote_once() {
    local url="$1" out err detail rc=0
    err="${TMP_ROOT}/git-ls-remote.err.$$"
    : > "$err"
    out="$(run_with_timeout 20 env GIT_TERMINAL_PROMPT=0 git \
        -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=15 \
        ls-remote --tags --refs "$url" 2>"$err")" || rc=$?
    if [ "$rc" -ne 0 ]; then
        if [ "$rc" -eq 124 ]; then
            detail="读取超时（20s）"
        else
            detail="$(tail -n 1 "$err" 2>/dev/null | tr -d '\r')"
        fi
        GIT_TAG_ERROR="${detail:-git ls-remote 失败}"
        return 1
    fi
    printf '%s\n' "$out" | awk -F'\t' '{print $2}' | sed 's#^refs/tags/##'
}

git_ls_remote_tags() {
    local url="$1" desc="$2" repo candidate notes=""
    if repo="$(github_repo_slug "$url")"; then
        if github_api_tags "$repo"; then
            return 0
        fi
        warn "GitHub API 读取 ${desc} tags 失败（${GITHUB_API_ERROR}），切换镜像资源"
        notes="GitHub API: ${GITHUB_API_ERROR}"
        while IFS= read -r candidate; do
            [ -n "$candidate" ] || continue
            if ! url_is_reachable "$candidate"; then
                warn "跳过不可达的 ${desc} tags 镜像：${candidate}"
                notes="${notes}；${candidate}: 不可达"
                continue
            fi
            if git_ls_remote_once "$candidate"; then
                return 0
            fi
            warn "读取 ${desc} tags 失败：${candidate}（${GIT_TAG_ERROR}），切换下一个镜像"
            notes="${notes}；${candidate}: ${GIT_TAG_ERROR}"
        done < <(github_mirror_urls "$url")
        if ! url_is_reachable "$url"; then
            notes="${notes}；${url}: 不可达"
        elif git_ls_remote_once "$url"; then
            return 0
        else
            notes="${notes}；${url}: ${GIT_TAG_ERROR}"
        fi
        die "无法读取 ${desc} 上游 tags：${url}（${notes}）"
    fi
    if git_ls_remote_once "$url"; then
        return 0
    fi
    die "无法读取 ${desc} 上游 tags：${url}（${GIT_TAG_ERROR}）"
}

# 按“官方 -> 各镜像”顺序尝试；每个资源只尝试一次，探测不通立即切换。
git_clone_depth1_tag() {
    local url="$1" tag="$2" dest="$3" desc="$4"
    local candidate err detail rc notes="" tried=0
    err="${TMP_ROOT}/git-clone.err.$$"
    GIT_CLONE_ERROR="未知 git 错误"
    GIT_CLONE_MIRROR_PREFIX=""
    GIT_CLONE_IS_GITHUB=0
    github_repo_slug "$url" >/dev/null 2>&1 && GIT_CLONE_IS_GITHUB=1
    while IFS= read -r candidate; do
        [ -n "$candidate" ] || continue
        if ! url_is_reachable "$candidate"; then
            warn "跳过不可达的 ${desc} 地址：${candidate}"
            notes="${notes}；${candidate}: 不可达"
            continue
        fi
        tried=$((tried + 1))
        rm -rf "$dest"
        : > "$err"
        log "获取 ${desc}：${candidate} @ ${tag}"
        rc=0
        run_with_timeout 120 env GIT_TERMINAL_PROMPT=0 git \
            -c advice.detachedHead=false \
            -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=20 \
            clone --quiet --depth 1 --branch "$tag" "$candidate" "$dest" 2>"$err" || rc=$?
        if [ "$rc" -eq 0 ]; then
            if [ "$candidate" = "$url" ]; then
                GIT_CLONE_MIRROR_PREFIX=""
            else
                GIT_CLONE_MIRROR_PREFIX="${candidate%"$url"}"
            fi
            return 0
        fi
        if [ "$rc" -eq 124 ]; then
            detail="克隆超时（120s）"
        else
            detail="$(tail -n 1 "$err" 2>/dev/null | tr -d '\r')"
        fi
        [ -n "$detail" ] || detail="git clone 失败（rc=${rc}）"
        warn "获取 ${desc} 失败：${candidate}（${detail}），切换下一个资源"
        notes="${notes}；${candidate}: ${detail}"
    done < <(github_url_candidates "$url")
    if [ "$tried" -eq 0 ]; then
        GIT_CLONE_ERROR="所有上游/镜像地址均不可达${notes}"
    else
        GIT_CLONE_ERROR="${notes#；}"
    fi
    return 1
}

# 子模块（如 PCRE2 的 deps/sljit）优先沿用父仓库镜像前缀，必要时切换其他镜像/直连。
git_update_submodules() {
    local name="$1" src="$2" tag="$3"
    local prefix err detail notes="" rc
    local -a prefixes
    err="${TMP_ROOT}/git-submodule.err.$$"
    prefixes=("$GIT_CLONE_MIRROR_PREFIX")
    if [ "$GIT_CLONE_IS_GITHUB" = "1" ]; then
        while IFS= read -r prefix; do
            [ -n "$prefix" ] || continue
            prefix="${prefix%/}/"
            case " ${prefixes[*]} " in
                *" ${prefix} "*) ;;
                *) prefixes+=("$prefix") ;;
            esac
        done < <(github_mirror_list)
        case " ${prefixes[*]} " in
            *"  "*) ;;
            *) prefixes+=("") ;;
        esac
    fi
    for prefix in "${prefixes[@]}"; do
        : > "$err"
        rc=0
        if [ -n "$prefix" ]; then
            run_with_timeout 120 env GIT_TERMINAL_PROMPT=0 git -C "$src" \
                -c "url.${prefix}https://github.com/.insteadOf=https://github.com/" \
                -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=20 \
                submodule update --init --recursive --depth 1 2>"$err" || rc=$?
        else
            run_with_timeout 120 env GIT_TERMINAL_PROMPT=0 git -C "$src" \
                -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=20 \
                submodule update --init --recursive --depth 1 2>"$err" || rc=$?
        fi
        if [ "$rc" -eq 0 ]; then
            return 0
        fi
        if [ "$rc" -eq 124 ]; then
            detail="子模块超时（120s）"
        else
            detail="$(tail -n 1 "$err" 2>/dev/null | tr -d '\r')"
        fi
        [ -n "$detail" ] || detail="git submodule update 失败（rc=${rc}）"
        warn "初始化 ${name} 子模块失败（${prefix:-直连}）：${detail}，切换下一个资源"
        notes="${notes}；${prefix:-official}: ${detail}"
        rm -rf "${src}/.git/modules" 2>/dev/null || true
    done
    GIT_SUBMODULE_ERROR="${notes#；}"
    return 1
}

resolve_latest_app_tag() {
    local tags tag
    tags="$(git_ls_remote_tags "$APP_GIT_URL" "业务代码")" || exit 1
    tag="$(printf '%s\n' "$tags" | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -n 1 || true)"
    [ -n "$tag" ] || die "业务代码仓库未找到稳定 semver release tag（vX.Y.Z）：${APP_GIT_URL}"
    printf '%s' "$tag"
}

resolve_latest_openssl() {
    local tags tag
    tags="$(git_ls_remote_tags "${TP_SOURCE_OPENSSL_GIT_URL:-$TP_SOURCE_DEFAULT_OPENSSL_GIT_URL}" "OpenSSL")" || exit 1
    tag="$(printf '%s\n' "$tags" | sed -n 's/^openssl-//p' | grep -E '^[0-9]+(\.[0-9]+)+$' | sort -V | tail -n 1 || true)"
    [ -n "$tag" ] || die "OpenSSL 仓库未找到正式非预发布 tag"
    printf '%s' "$tag"
}

resolve_latest_pcre2() {
    local tags tag
    tags="$(git_ls_remote_tags "${TP_SOURCE_PCRE2_GIT_URL:-$TP_SOURCE_DEFAULT_PCRE2_GIT_URL}" "PCRE2")" || exit 1
    tag="$(printf '%s\n' "$tags" | sed -n 's/^pcre2-//p' | grep -E '^[0-9]+(\.[0-9]+)+$' | sort -V | tail -n 1 || true)"
    [ -n "$tag" ] || die "PCRE2 仓库未找到正式非 RC tag"
    printf '%s' "$tag"
}

resolve_latest_zlib() {
    local tags tag
    tags="$(git_ls_remote_tags "${TP_SOURCE_ZLIB_GIT_URL:-$TP_SOURCE_DEFAULT_ZLIB_GIT_URL}" "zlib")" || exit 1
    tag="$(printf '%s\n' "$tags" | sed -n 's/^v//p' | grep -E '^[0-9]+(\.[0-9]+)+$' | sort -V | tail -n 1 || true)"
    [ -n "$tag" ] || die "zlib 仓库未找到正式 tag"
    printf '%s' "$tag"
}

resolve_latest_nginx_stable() {
    local page ver
    page="$(curl -fsSL --retry 2 "${TP_SOURCE_NGINX_DOWNLOAD_PAGE:-$TP_SOURCE_DEFAULT_NGINX_DOWNLOAD_PAGE}")" \
        || die "无法获取 Nginx 官方下载页以解析 stable 版本"
    ver="$(printf '%s\n' "$page" | awk '
        function scan(s) {
            if (match(s, /nginx-[0-9]+\.[0-9]+\.[0-9]+/)) {
                print substr(s, RSTART + 6, RLENGTH - 6)
                found = 1
            }
        }
        {
            line = $0
            if (!in_stable && index(line, "Stable version") > 0) {
                in_stable = 1
                line = substr(line, index(line, "Stable version") + length("Stable version"))
            }
            if (in_stable && !found) scan(line)
        }
        END { if (!found) exit 1 }
    ')" || die "无法从 Nginx 官方下载页解析 Stable version"
    [ -n "$ver" ] || die "无法从 Nginx 官方下载页解析 Stable version"
    printf '%s' "$ver"
}

resolve_latest_node_lts() {
    local json ver
    json="$(curl -fsSL --retry 2 "${TP_SOURCE_NODE_INDEX_URL:-$TP_SOURCE_DEFAULT_NODE_INDEX_URL}")" \
        || die "无法获取 Node.js 官方版本索引 index.json"
    ver="$(printf '%s' "$json" | tr '}' '\n' | grep -E '"lts":"[^"]+"' | head -n 1 \
        | sed -E 's/.*"version":"v([0-9]+\.[0-9]+\.[0-9]+)".*/\1/' || true)"
    [[ "$ver" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "无法从 Node.js index.json 解析最新 LTS 版本"
    printf '%s' "$ver"
}

fetch_and_pack_git() {
    local name="$1" url="$2" tag="$3" top="$4" out_file="$5" with_submodules="${6:-0}"
    local work stage src sub_path tmp_out
    work="$(mktemp -d "${TMP_ROOT}/git-${name}.XXXXXX")"
    stage="${work}/stage"
    src="${work}/src"
    mkdir -p "$stage"
    if ! git_clone_depth1_tag "$url" "$tag" "$src" "${name} 源码"; then
        die "获取 ${name} 源码失败（tag=${tag}，仓库：${url}；${GIT_CLONE_ERROR}）"
    fi
    if [ "$with_submodules" = "1" ] && [ -f "${src}/.gitmodules" ]; then
        log "初始化 ${name} 子模块（含 JIT 依赖）..."
        if ! git_update_submodules "$name" "$src" "$tag"; then
            die "初始化 ${name} 子模块失败（tag=${tag}；${GIT_SUBMODULE_ERROR}）"
        fi
        while IFS= read -r sub_path; do
            [ -n "$sub_path" ] || continue
            if [ ! -d "${src}/${sub_path}" ] || [ -z "$(ls -A "${src}/${sub_path}" 2>/dev/null)" ]; then
                die "${name} 子模块目录为空：${sub_path}"
            fi
        done < <(git -C "$src" config -f .gitmodules --get-regexp '^submodule\..*\.path$' 2>/dev/null | awk '{print $2}')
    fi
    mv "$src" "${stage}/${top}"
    tmp_out="${out_file}.tmp.$$"
    tar --exclude='.git' -czf "$tmp_out" -C "$stage" "$top"
    mv -f "$tmp_out" "$out_file"
}

download_node_binary() {
    local version="$1" out_file="$2"
    local base="${TP_SOURCE_NODE_DIST_URL:-$TP_SOURCE_DEFAULT_NODE_DIST_URL}"
    base="${base%/}/v${version}"
    local file="node-v${version}-linux-x64.tar.xz"
    local work expected actual
    work="$(mktemp -d "${TMP_ROOT}/node-${version}.XXXXXX")"
    log "下载 Node.js 官方预编译包：v${version}（linux-x64）"
    curl -fsSL --retry 2 -o "${work}/${file}" "${base}/${file}" \
        || die "下载 Node 预编译包失败：${base}/${file}"
    curl -fsSL --retry 2 -o "${work}/SHASUMS256.txt" "${base}/SHASUMS256.txt" \
        || die "下载 Node SHASUMS256.txt 失败：${base}/SHASUMS256.txt"
    expected="$(awk -v f="$file" '$2 == f {print tolower($1); exit}' "${work}/SHASUMS256.txt" || true)"
    [[ "$expected" =~ ^[0-9a-f]{64}$ ]] || die "Node SHASUMS256.txt 缺少 ${file} 的校验值"
    actual="$(sha256_file "${work}/${file}")"
    [ "$actual" = "$expected" ] || die "Node 预编译包 SHA-256 校验失败：${file}（期望 ${expected}，实际 ${actual}）"
    mv -f "${work}/${file}" "$out_file"
}

write_manifest() {
    local manifest="${OUT_DIR}/${TP_SOURCE_MANIFEST_NAME}" tmp
    tmp="${manifest}.tmp.$$"
    {
        printf "SOURCE_MANIFEST_VERSION='1'\n"
        printf "SOURCE_ENV='%s'\n" "$DEPLOY_ENV"
        printf "SOURCE_VERSION_POLICY='%s'\n" "$VERSION_POLICY"
        printf "SOURCE_GENERATED_AT='%s'\n" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
        printf "SOURCE_APP_ORIGIN='%s'\n" "$APP_ORIGIN"
        printf "SOURCE_APP_REF='%s'\n" "$APP_REF"
        printf "SOURCE_APP_COMMIT='%s'\n" "$APP_COMMIT"
        printf "NGINX_VERSION='%s'\n" "$NGINX_VERSION"
        printf "OPENSSL_VERSION='%s'\n" "$OPENSSL_VERSION"
        printf "PCRE2_VERSION='%s'\n" "$PCRE2_VERSION"
        printf "ZLIB_VERSION='%s'\n" "$ZLIB_VERSION"
        printf "NODE_VERSION='%s'\n" "$NODE_VERSION"
        printf "NGINX_TARBALL='%s'\n" "$NGINX_TARBALL"
        printf "OPENSSL_TARBALL='%s'\n" "$OPENSSL_TARBALL"
        printf "PCRE2_TARBALL='%s'\n" "$PCRE2_TARBALL"
        printf "ZLIB_TARBALL='%s'\n" "$ZLIB_TARBALL"
        printf "NODE_TARBALL='%s'\n" "$NODE_TARBALL"
        printf "APP_TARBALL='%s'\n" "$APP_TARBALL"
        printf "NGINX_SHA256='%s'\n" "$(sha256_file "${OUT_DIR}/${NGINX_TARBALL}")"
        printf "OPENSSL_SHA256='%s'\n" "$(sha256_file "${OUT_DIR}/${OPENSSL_TARBALL}")"
        printf "PCRE2_SHA256='%s'\n" "$(sha256_file "${OUT_DIR}/${PCRE2_TARBALL}")"
        printf "ZLIB_SHA256='%s'\n" "$(sha256_file "${OUT_DIR}/${ZLIB_TARBALL}")"
        printf "NODE_SHA256='%s'\n" "$(sha256_file "${OUT_DIR}/${NODE_TARBALL}")"
        printf "APP_SHA256='%s'\n" "$(sha256_file "${OUT_DIR}/${APP_TARBALL}")"
    } > "$tmp"
    chmod 644 "$tmp"
    mv -f "$tmp" "$manifest"
}

validate_manifest_selfcheck() {
    tp_source_manifest_load "${OUT_DIR}/${TP_SOURCE_MANIFEST_NAME}"
    [ "$TP_SRC_ENV" = "$DEPLOY_ENV" ] || die "内部校验失败：manifest 环境不一致"
    [ "$TP_SRC_VERSION_POLICY" = "$VERSION_POLICY" ] || die "内部校验失败：manifest 版本策略不一致"
}

set_toolchain_names() {
    NGINX_TARBALL="nginx-${NGINX_VERSION}.tar.gz"
    OPENSSL_TARBALL="openssl-${OPENSSL_VERSION}.tar.gz"
    PCRE2_TARBALL="pcre2-${PCRE2_VERSION}.tar.gz"
    ZLIB_TARBALL="zlib-${ZLIB_VERSION}.tar.gz"
    NODE_TARBALL="node-v${NODE_VERSION}-linux-x64.tar.xz"
    APP_TARBALL="tractor-poker.tar.gz"
}

prepare_test_initial() {
    local f
    NGINX_VERSION="$TP_SOURCE_DEFAULT_NGINX_VERSION"
    OPENSSL_VERSION="$TP_SOURCE_DEFAULT_OPENSSL_VERSION"
    PCRE2_VERSION="$TP_SOURCE_DEFAULT_PCRE2_VERSION"
    ZLIB_VERSION="$TP_SOURCE_DEFAULT_ZLIB_VERSION"
    NODE_VERSION="$TP_SOURCE_DEFAULT_NODE_VERSION"
    set_toolchain_names
    for f in "$NGINX_TARBALL" "$OPENSSL_TARBALL" "$PCRE2_TARBALL" "$ZLIB_TARBALL" "$NODE_TARBALL"; do
        [ -s "${SOURCE_DIR}/${f}" ] || die "缺少基线源码包：${SOURCE_DIR}/${f}（test/initial 使用同级 source/ 现有基线包；可用 --source-dir 指定）"
    done
    log "test + initial：读取本地基线工具链（${SOURCE_DIR}），现场打包本地最新业务代码 -> ${OUT_DIR}"
    make_app_tar "$REPO_DIR" "${OUT_DIR}/${APP_TARBALL}"
    APP_ORIGIN="local"
    APP_REF="WORKTREE"
    APP_COMMIT="$(local_repo_commit)"
}

prepare_test_latest() {
    log "test + latest-stable：联网解析并获取最新稳定工具链；业务代码仍现场打包本地最新工作区"
    NGINX_VERSION="$(resolve_latest_nginx_stable)"
    OPENSSL_VERSION="$(resolve_latest_openssl)"
    PCRE2_VERSION="$(resolve_latest_pcre2)"
    ZLIB_VERSION="$(resolve_latest_zlib)"
    NODE_VERSION="$(resolve_latest_node_lts)"
    set_toolchain_names
    log "解析到最新稳定版本：Nginx ${NGINX_VERSION}, OpenSSL ${OPENSSL_VERSION}, PCRE2 ${PCRE2_VERSION}, zlib ${ZLIB_VERSION}, Node v${NODE_VERSION}"
    fetch_and_pack_git nginx "${TP_SOURCE_NGINX_GIT_URL:-$TP_SOURCE_DEFAULT_NGINX_GIT_URL}" "release-${NGINX_VERSION}" "nginx-${NGINX_VERSION}" "${OUT_DIR}/${NGINX_TARBALL}" 0
    fetch_and_pack_git openssl "${TP_SOURCE_OPENSSL_GIT_URL:-$TP_SOURCE_DEFAULT_OPENSSL_GIT_URL}" "openssl-${OPENSSL_VERSION}" "openssl-${OPENSSL_VERSION}" "${OUT_DIR}/${OPENSSL_TARBALL}" 0
    fetch_and_pack_git pcre2 "${TP_SOURCE_PCRE2_GIT_URL:-$TP_SOURCE_DEFAULT_PCRE2_GIT_URL}" "pcre2-${PCRE2_VERSION}" "pcre2-${PCRE2_VERSION}" "${OUT_DIR}/${PCRE2_TARBALL}" 1
    fetch_and_pack_git zlib "${TP_SOURCE_ZLIB_GIT_URL:-$TP_SOURCE_DEFAULT_ZLIB_GIT_URL}" "v${ZLIB_VERSION}" "zlib-${ZLIB_VERSION}" "${OUT_DIR}/${ZLIB_TARBALL}" 0
    download_node_binary "$NODE_VERSION" "${OUT_DIR}/${NODE_TARBALL}"
    make_app_tar "$REPO_DIR" "${OUT_DIR}/${APP_TARBALL}"
    APP_ORIGIN="local"
    APP_REF="WORKTREE"
    APP_COMMIT="$(local_repo_commit)"
}

prepare_production() {
    local app_ref
    if [ "$VERSION_POLICY" = "initial" ]; then
        NGINX_VERSION="$TP_SOURCE_DEFAULT_NGINX_VERSION"
        OPENSSL_VERSION="$TP_SOURCE_DEFAULT_OPENSSL_VERSION"
        PCRE2_VERSION="$TP_SOURCE_DEFAULT_PCRE2_VERSION"
        ZLIB_VERSION="$TP_SOURCE_DEFAULT_ZLIB_VERSION"
        NODE_VERSION="$TP_SOURCE_DEFAULT_NODE_VERSION"
        app_ref="${TP_SOURCE_APP_INITIAL_REF:-$TP_SOURCE_DEFAULT_APP_INITIAL_REF}"
        log "production + initial：固定基线工具链，业务代码 tag=${app_ref} -> ${OUT_DIR}"
    else
        log "production + latest-stable：联网解析最新稳定业务 tag 与工具链 -> ${OUT_DIR}"
        app_ref="$(resolve_latest_app_tag)"
        NGINX_VERSION="$(resolve_latest_nginx_stable)"
        OPENSSL_VERSION="$(resolve_latest_openssl)"
        PCRE2_VERSION="$(resolve_latest_pcre2)"
        ZLIB_VERSION="$(resolve_latest_zlib)"
        NODE_VERSION="$(resolve_latest_node_lts)"
        log "解析到最新稳定版本：业务 ${app_ref}, Nginx ${NGINX_VERSION}, OpenSSL ${OPENSSL_VERSION}, PCRE2 ${PCRE2_VERSION}, zlib ${ZLIB_VERSION}, Node v${NODE_VERSION}"
    fi
    tp_source_validate_version "$NGINX_VERSION" "Nginx "
    tp_source_validate_version "$OPENSSL_VERSION" "OpenSSL "
    tp_source_validate_version "$PCRE2_VERSION" "PCRE2 "
    tp_source_validate_version "$ZLIB_VERSION" "zlib "
    tp_source_validate_version "$NODE_VERSION" "Node "
    set_toolchain_names

    # 业务代码从 git 获取并打包
    local work src stage
    work="$(mktemp -d "${TMP_ROOT}/app-git.XXXXXX")"
    src="${work}/src"
    stage="${work}/stage"
    mkdir -p "$stage"
    if ! git_clone_depth1_tag "$APP_GIT_URL" "$app_ref" "$src" "业务代码"; then
        die "获取业务代码失败（ref=${app_ref}，仓库：${APP_GIT_URL}；${GIT_CLONE_ERROR}）；production/initial 需先创建初始 tag"
    fi
    APP_COMMIT="$(git -C "$src" rev-parse HEAD 2>/dev/null || echo unknown)"
    [[ "$APP_COMMIT" =~ ^[0-9a-f]{7,40}$ ]] || die "无法解析业务代码 commit：${APP_COMMIT}"
    make_app_tar "$src" "${OUT_DIR}/${APP_TARBALL}"
    APP_ORIGIN="git"
    APP_REF="$app_ref"

    fetch_and_pack_git nginx "${TP_SOURCE_NGINX_GIT_URL:-$TP_SOURCE_DEFAULT_NGINX_GIT_URL}" "release-${NGINX_VERSION}" "nginx-${NGINX_VERSION}" "${OUT_DIR}/${NGINX_TARBALL}" 0
    fetch_and_pack_git openssl "${TP_SOURCE_OPENSSL_GIT_URL:-$TP_SOURCE_DEFAULT_OPENSSL_GIT_URL}" "openssl-${OPENSSL_VERSION}" "openssl-${OPENSSL_VERSION}" "${OUT_DIR}/${OPENSSL_TARBALL}" 0
    fetch_and_pack_git pcre2 "${TP_SOURCE_PCRE2_GIT_URL:-$TP_SOURCE_DEFAULT_PCRE2_GIT_URL}" "pcre2-${PCRE2_VERSION}" "pcre2-${PCRE2_VERSION}" "${OUT_DIR}/${PCRE2_TARBALL}" 1
    fetch_and_pack_git zlib "${TP_SOURCE_ZLIB_GIT_URL:-$TP_SOURCE_DEFAULT_ZLIB_GIT_URL}" "v${ZLIB_VERSION}" "zlib-${ZLIB_VERSION}" "${OUT_DIR}/${ZLIB_TARBALL}" 0
    download_node_binary "$NODE_VERSION" "${OUT_DIR}/${NODE_TARBALL}"
}

main() {
    parse_args "$@"
    validate_args
    if [ "$DEPLOY_ENV" = "test" ]; then
        if [ "$VERSION_POLICY" = "initial" ]; then
            prepare_test_initial
        else
            prepare_test_latest
        fi
    else
        prepare_production
    fi
    write_manifest
    validate_manifest_selfcheck
    log "源码准备完成：env=${DEPLOY_ENV} version=${VERSION_POLICY} app=${APP_ORIGIN}/${APP_REF}（${APP_COMMIT}）"
    log "清单：${OUT_DIR}/${TP_SOURCE_MANIFEST_NAME}"
    log "下一步：bash dep/local-user-deploy.sh ... --source-dir ${OUT_DIR}"
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
    main "$@"
fi
