/* 测试入口包装（零依赖）
 *
 * 统一执行 Node/部署/E2E 套件，打印子进程输出，并检查：
 *   - 退出码为 0
 *   - 每个套件出现约定的成功标记
 *   - 日志不出现 FAIL/SKIP/FAILED（SKIP 不能当通过）
 *
 * 用法：node test/run.js <core|unit|dom|online|jsdom|e2e|all>
 */
'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const NODE = process.execPath;

const CORE_NODE = [
  { name: 'rules', script: 'test/rules.js', marker: /ALL RULE UNIT TESTS PASSED/ },
  { name: 'smoke', script: 'test/smoke.js', marker: /ALL SMOKE TESTS PASSED/ },
  { name: 'auto', script: 'test/auto.js', marker: /ALL AUTO STRATEGY TESTS PASSED/ },
  { name: 'health-notice', script: 'test/health-notice.js', marker: /health-notice: passed=[0-9]+ failed=0/ },
  { name: 'server', script: 'test/server.js', marker: /server: passed=[0-9]+ failed=0/ },
];

const DOCS = { name: 'docs-links', script: 'test/docs-links.js', marker: /docs-links: checked=[0-9]+ in [0-9]+ files, broken=0/ };
const DEPLOY = { name: 'deploy', command: 'bash', args: ['test/deploy/run.sh'], marker: /deploy: passed=[0-9]+ failed=0/ };
const JSDOM = [
  { name: 'dom', script: 'test/dom.js', marker: /ALL DOM TESTS PASSED/ },
  { name: 'online', script: 'test/online.js', marker: /online: passed=[0-9]+ failed=0/ },
];

const FORBIDDEN = /^(?:FAIL|SKIP)(?:\s|：|:)|SKIP：|FAILED|测试跳过/m;

function runSuite(suite) {
  const isE2E = suite.kind === 'e2e';
  let cmd;
  let args;
  if (isE2E) {
    const bin = path.join(ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'playwright.cmd' : 'playwright');
    if (!fs.existsSync(bin)) {
      console.error(`[test-run] ${suite.name}: 缺少 Playwright（请先 npm install 与 npx playwright install chromium）`);
      return false;
    }
    cmd = bin;
    args = ['test', '--reporter=line'];
  } else if (suite.command) {
    cmd = suite.command;
    args = suite.args || [];
  } else {
    cmd = NODE;
    args = [suite.script];
  }

  console.log(`\n[test-run] ${suite.name}`);
  const res = spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: 'utf8',
    env: process.env,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  if (res.error) {
    console.error(`[test-run] ${suite.name}: 启动失败：${res.error.message}`);
    return false;
  }
  const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
  if (res.status !== 0) {
    console.error(`[test-run] ${suite.name}: 退出码 ${res.status}`);
    return false;
  }
  if (FORBIDDEN.test(combined)) {
    console.error(`[test-run] ${suite.name}: 输出出现 FAIL/SKIP/FAILED`);
    return false;
  }
  if (isE2E) {
    if (!/\b[1-9]\d* passed\b/.test(combined) || /\bskipped\b/i.test(combined)) {
      console.error(`[test-run] ${suite.name}: 未看到通过数量或出现 skipped`);
      return false;
    }
  } else if (!suite.marker.test(combined)) {
    console.error(`[test-run] ${suite.name}: 缺少成功标记 ${suite.marker}`);
    return false;
  }
  return true;
}

function suitesFor(mode) {
  switch (mode) {
    case 'unit': return CORE_NODE;
    case 'core': return [...CORE_NODE, DOCS, DEPLOY];
    case 'dom': return [JSDOM[0]];
    case 'online': return [JSDOM[1]];
    case 'jsdom': return JSDOM;
    case 'e2e': return [{ name: 'e2e', kind: 'e2e' }];
    case 'all': return [...CORE_NODE, DOCS, DEPLOY, ...JSDOM, { name: 'e2e', kind: 'e2e' }];
    default: return null;
  }
}

const mode = process.argv[2] || 'core';
const suites = suitesFor(mode);
if (!suites) {
  console.error('用法：node test/run.js <core|unit|dom|online|jsdom|e2e|all>');
  process.exit(2);
}

let passed = 0;
let failed = 0;
for (const suite of suites) {
  if (runSuite(suite)) passed++;
  else failed++;
}
console.log(`\ntest-run(${mode}): passed=${passed} failed=${failed} suites`);
process.exit(failed === 0 ? 0 : 1);
