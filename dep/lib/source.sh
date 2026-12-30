#!/usr/bin/env bash
# ============================================================
# tractor-poker 源码版本与清单公共库
# 基线版本、官方上游地址、source-manifest.env 安全解析与校验。
# 仅由 dep/ 下脚本 source，不单独执行。
# ============================================================
if [ -n "${TP_SOURCE_SH_LOADED:-}" ]; then
    return 0
fi
TP_SOURCE_SH_LOADED=1

# 初始设定版本（test/initial 使用本地 source/ 同名基线包；production/initial 从上游获取这些固定版本）
TP_SOURCE_DEFAULT_NGINX_VERSION="1.31.11"
TP_SOURCE_DEFAULT_OPENSSL_VERSION="4.1.1"
TP_SOURCE_DEFAULT_PCRE2_VERSION="10.50"
TP_SOURCE_DEFAULT_ZLIB_VERSION="1.4"
TP_SOURCE_DEFAULT_NODE_VERSION="24.22.0"
TP_SOURCE_DEFAULT_APP_INITIAL_REF="v1.1.0"

# 官方上游地址（生产 git 获取；测试 latest-stable 复用同一解析与获取逻辑）
TP_SOURCE_DEFAULT_APP_GIT_URL="https://github.com/shapelessdoor/tractor-poker.git"
TP_SOURCE_DEFAULT_NGINX_GIT_URL="https://github.com/nginx/nginx.git"
TP_SOURCE_DEFAULT_OPENSSL_GIT_URL="https://github.com/openssl/openssl.git"
TP_SOURCE_DEFAULT_PCRE2_GIT_URL="https://github.com/PCRE2Project/pcre2.git"
TP_SOURCE_DEFAULT_ZLIB_GIT_URL="https://github.com/madler/zlib.git"
TP_SOURCE_DEFAULT_NODE_DIST_URL="https://nodejs.org/dist"
TP_SOURCE_DEFAULT_NODE_INDEX_URL="https://nodejs.org/dist/index.json"
TP_SOURCE_DEFAULT_NGINX_DOWNLOAD_PAGE="https://nginx.org/en/download.html"

# GitHub API 与国内镜像前缀（镜像规则：<镜像前缀>/<原始 GitHub URL>；可用 TP_SOURCE_GITHUB_MIRRORS 覆盖或置空关闭）
TP_SOURCE_DEFAULT_GITHUB_API_URL="https://api.github.com"
TP_SOURCE_DEFAULT_GITHUB_MIRRORS="https://gh-proxy.com https://ghproxy.net"

TP_SOURCE_MANIFEST_NAME="source-manifest.env"

tp_source_validate_version() {
    local v="$1" desc="$2"
    [[ "$v" =~ ^[0-9]+(\.[0-9]+)+$ ]] || die "${desc}版本格式非法：${v}"
}

tp_source_manifest_get() {
    local file="$1" key="$2" line value
    [ -r "$file" ] || return 1
    line="$(grep -E "^${key}='[^']*'$" "$file" | head -n 1 || true)"
    [ -n "$line" ] || return 1
    value="${line#*=}"
    value="${value#\'}"
    value="${value%\'}"
    printf '%s' "$value"
}

# 安全读取 source-manifest.env（只接受白名单 key 的单引号字符串，不 source 任意内容）。
# 成功后设置：
#   TP_SRC_ENV / TP_SRC_VERSION_POLICY / TP_SRC_APP_ORIGIN / TP_SRC_APP_REF / TP_SRC_APP_COMMIT
#   NGINX_VERSION / OPENSSL_VERSION / PCRE2_VERSION / ZLIB_VERSION / NODE_VERSION
#   TP_SRC_NGINX_TARBALL / TP_SRC_OPENSSL_TARBALL / TP_SRC_PCRE2_TARBALL / TP_SRC_ZLIB_TARBALL /
#   TP_SRC_NODE_TARBALL / TP_SRC_APP_TARBALL
#   TP_SRC_*_SHA256
tp_source_manifest_load() {
    local file="$1" key value
    local keys=(
        SOURCE_MANIFEST_VERSION SOURCE_ENV SOURCE_VERSION_POLICY SOURCE_GENERATED_AT
        SOURCE_APP_ORIGIN SOURCE_APP_REF SOURCE_APP_COMMIT
        NGINX_VERSION OPENSSL_VERSION PCRE2_VERSION ZLIB_VERSION NODE_VERSION
        NGINX_TARBALL OPENSSL_TARBALL PCRE2_TARBALL ZLIB_TARBALL NODE_TARBALL APP_TARBALL
        NGINX_SHA256 OPENSSL_SHA256 PCRE2_SHA256 ZLIB_SHA256 NODE_SHA256 APP_SHA256
    )
    [ -s "$file" ] || die "缺少源码清单：${file}（请先运行 dep/local-user-source.sh 准备源码）"
    for key in "${keys[@]}"; do
        value="$(tp_source_manifest_get "$file" "$key")" || die "源码清单缺少字段 ${key}：${file}"
        printf -v "TP_MANIFEST_${key}" '%s' "$value"
    done

    [ "$TP_MANIFEST_SOURCE_MANIFEST_VERSION" = "1" ] || die "不支持的源码清单版本：${TP_MANIFEST_SOURCE_MANIFEST_VERSION}"
    case "$TP_MANIFEST_SOURCE_ENV" in production|test) ;; *) die "源码清单 SOURCE_ENV 非法：${TP_MANIFEST_SOURCE_ENV}" ;; esac
    case "$TP_MANIFEST_SOURCE_VERSION_POLICY" in initial|latest-stable) ;; *) die "源码清单 SOURCE_VERSION_POLICY 非法：${TP_MANIFEST_SOURCE_VERSION_POLICY}" ;; esac
    case "$TP_MANIFEST_SOURCE_APP_ORIGIN" in local|git) ;; *) die "源码清单 SOURCE_APP_ORIGIN 非法：${TP_MANIFEST_SOURCE_APP_ORIGIN}" ;; esac
    [[ "$TP_MANIFEST_SOURCE_APP_REF" =~ ^[A-Za-z0-9._/-]+$ ]] || die "源码清单 SOURCE_APP_REF 非法：${TP_MANIFEST_SOURCE_APP_REF}"
    [[ "$TP_MANIFEST_SOURCE_APP_COMMIT" =~ ^[A-Za-z0-9._-]+$ ]] || die "源码清单 SOURCE_APP_COMMIT 非法：${TP_MANIFEST_SOURCE_APP_COMMIT}"
    [[ -n "$TP_MANIFEST_SOURCE_GENERATED_AT" && "$TP_MANIFEST_SOURCE_GENERATED_AT" != *$'\n'* ]] || die "源码清单 SOURCE_GENERATED_AT 非法"

    tp_source_validate_version "$TP_MANIFEST_NGINX_VERSION" "Nginx "
    tp_source_validate_version "$TP_MANIFEST_OPENSSL_VERSION" "OpenSSL "
    tp_source_validate_version "$TP_MANIFEST_PCRE2_VERSION" "PCRE2 "
    tp_source_validate_version "$TP_MANIFEST_ZLIB_VERSION" "zlib "
    tp_source_validate_version "$TP_MANIFEST_NODE_VERSION" "Node "

    for key in NGINX_TARBALL OPENSSL_TARBALL PCRE2_TARBALL ZLIB_TARBALL NODE_TARBALL APP_TARBALL; do
        value="TP_MANIFEST_${key}"
        [[ "${!value}" =~ ^[A-Za-z0-9._+-]+$ ]] || die "源码清单 ${key} 文件名非法：${!value}"
    done
    for key in NGINX_SHA256 OPENSSL_SHA256 PCRE2_SHA256 ZLIB_SHA256 NODE_SHA256 APP_SHA256; do
        value="TP_MANIFEST_${key}"
        [[ "${!value}" =~ ^[0-9a-f]{64}$ ]] || die "源码清单 ${key} 不是合法 SHA-256：${!value}"
    done

    TP_SRC_MANIFEST_FILE="$file"
    TP_SRC_ENV="$TP_MANIFEST_SOURCE_ENV"
    TP_SRC_VERSION_POLICY="$TP_MANIFEST_SOURCE_VERSION_POLICY"
    TP_SRC_APP_ORIGIN="$TP_MANIFEST_SOURCE_APP_ORIGIN"
    TP_SRC_APP_REF="$TP_MANIFEST_SOURCE_APP_REF"
    TP_SRC_APP_COMMIT="$TP_MANIFEST_SOURCE_APP_COMMIT"
    TP_SRC_GENERATED_AT="$TP_MANIFEST_SOURCE_GENERATED_AT"

    NGINX_VERSION="$TP_MANIFEST_NGINX_VERSION"
    OPENSSL_VERSION="$TP_MANIFEST_OPENSSL_VERSION"
    PCRE2_VERSION="$TP_MANIFEST_PCRE2_VERSION"
    ZLIB_VERSION="$TP_MANIFEST_ZLIB_VERSION"
    NODE_VERSION="$TP_MANIFEST_NODE_VERSION"

    TP_SRC_NGINX_TARBALL="$TP_MANIFEST_NGINX_TARBALL"
    TP_SRC_OPENSSL_TARBALL="$TP_MANIFEST_OPENSSL_TARBALL"
    TP_SRC_PCRE2_TARBALL="$TP_MANIFEST_PCRE2_TARBALL"
    TP_SRC_ZLIB_TARBALL="$TP_MANIFEST_ZLIB_TARBALL"
    TP_SRC_NODE_TARBALL="$TP_MANIFEST_NODE_TARBALL"
    TP_SRC_APP_TARBALL="$TP_MANIFEST_APP_TARBALL"

    TP_SRC_NGINX_SHA256="$TP_MANIFEST_NGINX_SHA256"
    TP_SRC_OPENSSL_SHA256="$TP_MANIFEST_OPENSSL_SHA256"
    TP_SRC_PCRE2_SHA256="$TP_MANIFEST_PCRE2_SHA256"
    TP_SRC_ZLIB_SHA256="$TP_MANIFEST_ZLIB_SHA256"
    TP_SRC_NODE_SHA256="$TP_MANIFEST_NODE_SHA256"
    TP_SRC_APP_SHA256="$TP_MANIFEST_APP_SHA256"
}
