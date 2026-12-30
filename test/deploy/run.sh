#!/usr/bin/env bash
# 部署脚本测试入口：统一执行模板渲染/源码准备/部署 dry-run/证书工具测试并输出聚合结果。
set -Eeuo pipefail
TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

SCRIPTS=(
    "nginx-render.test.sh"
    "local-source.test.sh"
    "local-dryrun.test.sh"
    "tls-cert.test.sh"
)

TOTAL_PASSED=0
TOTAL_FAILED=0
ALL_OUT="$(mktemp "${TMPDIR:-/tmp}/tp-deploy-all.XXXXXX")"
SCRIPT_OUT="$(mktemp "${TMPDIR:-/tmp}/tp-deploy-one.XXXXXX")"
trap 'rm -f "$ALL_OUT" "$SCRIPT_OUT"' EXIT

for script in "${SCRIPTS[@]}"; do
    printf '\n[deploy-test] %s\n' "$script"
    : > "$SCRIPT_OUT"
    set +e
    bash "${TEST_DIR}/${script}" 2>&1 | tee "$SCRIPT_OUT"
    rc=${PIPESTATUS[0]}
    set -e
    cat "$SCRIPT_OUT" >> "$ALL_OUT"

    summary="$(grep -E '^deploy-test: passed=[0-9]+ failed=[0-9]+$' "$SCRIPT_OUT" | tail -n 1 || true)"
    if [ -n "$summary" ]; then
        passed="$(printf '%s\n' "$summary" | sed -E 's/^deploy-test: passed=([0-9]+) failed=([0-9]+)$/\1/')"
        failed="$(printf '%s\n' "$summary" | sed -E 's/^deploy-test: passed=([0-9]+) failed=([0-9]+)$/\2/')"
        TOTAL_PASSED=$((TOTAL_PASSED + passed))
        TOTAL_FAILED=$((TOTAL_FAILED + failed))
        if [ "$rc" -ne 0 ] && [ "$failed" -eq 0 ]; then
            printf '[deploy-test] %s 异常退出（rc=%s）\n' "$script" "$rc" >&2
            TOTAL_FAILED=$((TOTAL_FAILED + 1))
        fi
    else
        printf '[deploy-test] %s 未输出结果标记（rc=%s）\n' "$script" "$rc" >&2
        TOTAL_FAILED=$((TOTAL_FAILED + 1))
    fi
done

printf '\n[deploy-test] 汇总\n'
if grep -Eq '^(FAIL|SKIP)|SKIP：|FAILED' "$ALL_OUT"; then
    printf '[deploy-test] 检测到 FAIL/SKIP 标记\n' >&2
    exit 1
fi
printf 'deploy: passed=%d failed=%d\n' "$TOTAL_PASSED" "$TOTAL_FAILED"
[ "$TOTAL_FAILED" -eq 0 ]
