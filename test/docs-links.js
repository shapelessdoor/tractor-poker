/* 文档相对链接检查（零依赖）
 *
 * 检查 README / AGENTS / CONTRIBUTING / SECURITY / doc/*.md / .github/*.md 中的
 * Markdown 相对链接目标文件是否存在。忽略外链、页内锚点与代码块。
 *
 * 运行：node test/docs-links.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const files = [];

function collect(rel) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) return;
  const st = fs.statSync(abs);
  if (st.isDirectory()) {
    for (const name of fs.readdirSync(abs).sort()) {
      if (name.startsWith('.') && name !== '.github') continue;
      collect(path.join(rel, name));
    }
    return;
  }
  if (st.isFile() && rel.endsWith('.md')) files.push(rel);
}

for (const name of fs.readdirSync(ROOT).sort()) {
  if (name.endsWith('.md')) collect(name);
}
collect('doc');
collect('.github');

let checked = 0;
let broken = 0;
const seen = new Set();

function checkTarget(source, lineNo, rawTarget) {
  let target = String(rawTarget || '').trim();
  if (!target) return;
  if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1).trim();
  if (!target) return;
  if (/^(?:[a-z][a-z0-9+.-]*:|#|\/)/i.test(target)) return;
  const hash = target.indexOf('#');
  if (hash !== -1) target = target.slice(0, hash);
  const query = target.indexOf('?');
  if (query !== -1) target = target.slice(0, query);
  if (!target) return;
  try { target = decodeURIComponent(target); } catch (e) { /* 保留原始文本 */ }
  const key = source + '\u0000' + lineNo + '\u0000' + target;
  if (seen.has(key)) return;
  seen.add(key);
  checked++;
  const baseDir = path.dirname(path.join(ROOT, source));
  const resolved = path.resolve(baseDir, target);
  if (!fs.existsSync(resolved)) {
    broken++;
    console.log('  BROKEN  ' + source + ':' + lineNo + ' -> ' + target);
  }
}

for (const rel of files) {
  const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const lines = text.split(/\r?\n/);
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fm = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fm) {
      if (!fence) fence = fm[1][0];
      else if (fm[1][0] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    const cleaned = line.replace(/`[^`]*`/g, '');
    const linkRe = /!?\[[^\]]*\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+["'][^"']*["'])?\s*\)/g;
    let m;
    while ((m = linkRe.exec(cleaned))) checkTarget(rel, i + 1, m[1]);
    const defRe = /^\s*\[[^\]]+\]:\s*(\S+)/.exec(cleaned);
    if (defRe) checkTarget(rel, i + 1, defRe[1]);
  }
}

if (broken) {
  console.log('\ndocs-links: checked=' + checked + ' broken=' + broken);
  process.exit(1);
}
console.log('docs-links: checked=' + checked + ' in ' + files.length + ' files, broken=0');
