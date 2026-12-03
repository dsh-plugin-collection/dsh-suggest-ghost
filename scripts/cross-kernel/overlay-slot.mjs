#!/usr/bin/env node
/**
 * 输入区浮层槽位探针（Gitea #214 续单引出的缺口）。
 *
 * ## 为什么需要这一列
 *
 * 键位提示与失败提示**都**注册在宿主槽位 `conversation.input.overlay` 上，
 * 而注册外层只有一个能力检查 `if (ctx.slots !== undefined)`。这意味着：
 * 某代内核如果不提供这个槽，那两行字会**静默不出现**——用户看不到失败原因，
 * 而跨代台账里没有任何一列会告警（我核过 9 代次的结果 JSON：
 * `overlay` / `slot` / `conversation.input` 命中数全为 0）。
 *
 * 这和 #139/#174 治的是同一类病（"不可见"），只是成因从网络换成了宿主能力。
 *
 * ## 判据怎么来的
 *
 * 在被测代次的**已安装树**里找那个槽名的声明处。找得到 = 该代提供该槽；
 * 找不到 = 该代不提供；树没装 = 未判定（不是"通过"，也不是"不提供"）。
 * 只读文件、不装包、不跑内核。
 *
 * 用法：`node scripts/cross-kernel/overlay-slot.mjs [--root ~/dsh-versions]`
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { KERNEL_GENERATIONS } from './generations.mjs';

const SLOT = 'conversation.input.overlay';
const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : dflt;
};
const ROOT = String(arg('root', join(homedir(), 'dsh-versions'))).replace(/^~/, homedir());

const rows = [];
for (const g of KERNEL_GENERATIONS) {
  const tree = join(ROOT, g.id);
  if (!existsSync(tree)) { rows.push({ id: g.id, state: '未判定', why: `树没装：${tree}` }); continue; }
  const nm = join(tree, 'node_modules');
  if (!existsSync(nm)) { rows.push({ id: g.id, state: '未判定', why: '没有 node_modules' }); continue; }
  let hits = 0;
  let files = [];
  try {
    const out = execFileSync('grep', ['-rl', '--include=*.js', SLOT, nm], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    files = out.split('\n').filter(Boolean);
    hits = files.length;
  } catch { hits = 0; }
  rows.push({
    id: g.id,
    state: hits > 0 ? '✅ 提供该槽' : '❌ 未找到该槽',
    files: hits,
    where: files.slice(0, 2).map((f) => f.replace(nm + '/', '')).join(', '),
  });
}

console.log(`槽位探针：${SLOT}`);
for (const r of rows) {
  console.log(`  ${r.id.padEnd(14)} ${r.state}${r.why ? `（${r.why}）` : ` 命中 ${r.files} 个文件${r.where ? ` ← ${r.where.slice(0, 64)}` : ''}`}`);
}
const unknown = rows.filter((r) => r.state === '未判定').length;
const missing = rows.filter((r) => r.state === '❌ 未找到该槽').length;
console.log(`\n合计：${rows.length} 代次 | 提供 ${rows.length - unknown - missing} | 不提供 ${missing} | 未判定 ${unknown}`);
if (unknown > 0) console.log('⚪ 未判定不是通过：那些代次要装出树才能定论。');
