#!/usr/bin/env bash
# 部署脚本测试公共断言（仅由 test/deploy/*.test.sh source）
if [ -n "${TP_DEPLOY_TEST_HELPERS_LOADED:-}" ]; then
    return 0
fi
TP_DEPLOY_TEST_HELPERS_LOADED=1

DEPLOY_REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DT_PASS=0
DT_FAIL=0

dt_pass() {
    DT_PASS=$((DT_PASS + 1))
    printf 'PASS %s\n' "$1"
}

dt_fail() {
    DT_FAIL=$((DT_FAIL + 1))
    printf 'FAIL %s\n' "$1" >&2
}

dt_assert_eq() {
    local name="$1" got="$2" want="$3"
    if [ "$got" = "$want" ]; then
        dt_pass "$name"
    else
        dt_fail "$name（期望 [${want}]，实际 [${got}]）"
    fi
}

dt_assert_contains() {
    local name="$1" needle="$2" file="$3"
    if [ -f "$file" ] && grep -Fq -- "$needle" "$file"; then
        dt_pass "$name"
    else
        dt_fail "$name（${file} 缺少 [${needle}]）"
    fi
}

dt_assert_not_contains() {
    local name="$1" needle="$2" file="$3"
    if [ -f "$file" ] && ! grep -Fq -- "$needle" "$file"; then
        dt_pass "$name"
    else
        dt_fail "$name（${file} 不应包含 [${needle}]）"
    fi
}

dt_assert_file_nonempty() {
    local name="$1" file="$2"
    if [ -s "$file" ]; then
        dt_pass "$name"
    else
        dt_fail "$name（文件不存在或为空：${file}）"
    fi
}

dt_finish() {
    printf 'deploy-test: passed=%d failed=%d\n' "$DT_PASS" "$DT_FAIL"
    [ "$DT_FAIL" -eq 0 ]
}
