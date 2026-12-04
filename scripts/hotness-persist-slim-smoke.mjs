#!/usr/bin/env node
/**
 * #152 热表落盘瘦身的**判据**：落盘裁剪（只写 count>=2 或 pinned）、value 去重复正文、
 * 以及 flush 的**写次数守卫**（不为「介质里已经一样」的变化整档重写）。
 *
 * ## 从 lib/ 导入，不直载 src（本仓已知事实，别试第二遍）
 * `src/hotness-store.ts` 用 `.js` 说明符（NodeNext），`node --experimental-strip-types`
 * 直载它必 `ERR_MODULE_NOT_FOUND`（strip-only 模式不做 `.js → .ts` 回退）。所以本文件
 * 与 `hotness-persist-e2e.mjs` 同一口径：测**编译产物**。改完 src 先
 *   `./node_modules/.bin/tsc -p tsconfig.json && node build.mjs`
 * 再跑本脚本（第 0 节会在产物比源码旧时大声警告）。
 *
 * ## 为什么用**真 storage 栈 + 计数桩**，而不是纯 memory 假表
 * 三件被验的事分别落在不同的层上，换掉任何一层都会让判据变瞎：
 *  1. 「count=1 不进介质」是**序列化后的字节**上的性质（judge 是盘上 JSON，不是一个 Map）；
 *  2. 「旧格式/新格式都能读」必须过 `dsh-storage-json` 的 `parse` + domain 的 zod 校验 ——
 *     假表根本没有这两道闸，写成什么都"能读"；
 *  3. 「写了多少次」必须量**真正到达 `KvTable.put/delete` 的调用次数**（`single` layout
 *     每一次 put/delete 都是一次整档重写：临时文件 + fsync + rename + 目录 fsync）。
 *     所以只包一层计数桩在 `domain.table('entries')` 上，底下的真实写入照常发生。
 *
 * ## 每个场景都换一个 root、并清空**进程级域池**
 * 域池按名字共享句柄（`src/hotness-domain-pool.ts`）：不清池的话「重新装配」拿到的是
 * 上一轮那份**内存文档**，于是「从盘上重新解析」根本不会发生 —— 本仓已经在这条上
 * 踩过一次（`hotness-persist-e2e.mjs` 第四轮开头那段）。凡是需要真解析的场景，
 * 前后都 `__resetPoolForTests()`。
 *
 * ## 自证（变异实测，记录在本单的交付说明里）
 * 本文件至少在三个改动下会变红，逐个说明在哪一节：
 *  - 去掉写侧裁剪 ⇒ 第 1 节的「count=1 不进介质」红（也会让第 3 节 8+8 的写次数从 8 变 16）；
 *  - 去掉 delete 守卫（介质里没有也发 delete）⇒ 第 3 节「删掉从未落过盘的 count=1」红（0 → 8 笔）；
 *  - 把写守卫写成「介质里有这条就不写」（丢掉 count/pinned 比对）⇒ 第 3 节「count 增长必须落盘」红。
 *  ⚠️ 第 4 节的「top-50 逐条相同」在**去掉裁剪**下**不会**红 —— 那不是判据漏了，而是它
 *  要证的那件事（裁剪对 top-50 无损）恰恰成立：count=1 的条目本来就进不了 top-50。
 *
 * 用法：`node scripts/hotness-persist-slim-smoke.mjs`
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Context } from '@deepseek-ai/cordis';
import { Storage } from '@deepseek-ai/dsh-storage';
import * as storageJson from '@deepseek-ai/dsh-storage-json';
import * as storageDomain from '@deepseek-ai/dsh-storage-domain';
import { setupHotnessPersistence } from '../lib/hotness-store.js';
import { __resetPoolForTests } from '../lib/hotness-domain-pool.js';
import { HOT_TABLE_MIN_ENTRIES } from '../lib/hotness.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// —— 0. 产物新鲜度（与 forget-smoke 同一口径：只警告，不算失败）——
{
  const stale = ['hotness-store', 'hotness', 'hotness-domain-pool', 'forget']
    .filter((name) => {
      try {
        return statSync(join(root, `src/${name}.ts`)).mtimeMs > statSync(join(root, `lib/${name}.js`)).mtimeMs;
      } catch {
        return true; // lib 缺失 = 更该警告
      }
    });
  if (stale.length > 0) {
    process.stderr.write(`⚠️  lib/ 比 src 旧（${stale.join(', ')}），先跑 \`node build.mjs\` 再看本脚本结论\n`);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const tempDirs = [];
let failed = 0;

const scenario = async (name, fn) => {
  try {
    await __resetPoolForTests(); // 每个场景都从「域没被打开过」开始
    await fn();
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  ✗ ${name}\n      ${String((error && error.message) ?? error).split('\n').slice(0, 8).join('\n      ')}`);
  } finally {
    await __resetPoolForTests();
  }
};

/**
 * 造一份存储目录（可选先写一份介质），然后挂**真栈**。
 * @param {string|null} medium - 预置的介质文档（旧格式/新格式都用它造），null = 空目录。
 */
const newDir = (medium) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-hslim-'));
  tempDirs.push(dir);
  if (medium !== undefined && medium !== null) {
    writeFileSync(join(dir, 'suggest_ghost_hotness.json'), JSON.stringify(medium, null, 2) + '\n', 'utf8');
  }
  return dir;
};

/**
 * 挂真栈并返回 `counters`：`counters.puts` / `counters.deletes` 是**真正到达
 * `domain.table('entries')` 的调用**（每次都是一次整档重写）。`ignored` 表的写不计数
 * （本脚本的场景都不碰忽略表）。
 */
const mount = async (dir) => {
  const { Context } = await import('@deepseek-ai/cordis');
  const { Storage } = await import('@deepseek-ai/dsh-storage');
  const storageJson = await import('@deepseek-ai/dsh-storage-json');
  const storageDomain = await import('@deepseek-ai/dsh-storage-domain');
  const ctx = new Context();
  if (ctx.logger === undefined) ctx.logger = console;
  new Storage(ctx);
  storageJson.apply(ctx, { root: dir });
  await storageDomain.apply(ctx, { backend: 'json' });
  const facility = ctx.storageDomain ?? ctx.get?.('storageDomain');
  if (facility === undefined) throw new Error('拿不到 storageDomain facility');
  const counters = { puts: [], deletes: [], get writes() { return this.puts.length + this.deletes.length; } };
  const realOpen = facility.open.bind(facility);
  facility.open = async (spec) => {
    const domain = await realOpen(spec);
    // 只包 `entries` 这一张表：每次 put/delete = 一次整档重写（`single` layout）。
    const realTable = domain.table.bind(domain);
    domain.table = (name) => {
      const table = realTable(name);
      if (name !== 'entries') return table;
      return {
        get: (key) => table.get(key),
        entries: () => table.entries(),
        keys: () => table.keys(),
        get size() { return table.size; },
        update: (key, fn) => table.update(key, fn),
        put: (key, value) => {
          counters.puts.push({ key: String(key), value });
          return table.put(key, value);
        },
        delete: (key) => {
          counters.deletes.push(String(key));
          return table.delete(key);
        },
      };
    };
    return domain;
  };
  return { ctx, dir, counters };
};

/** 取介质文件里的 entries 表。文件不存在 = 介质从未被写过 ⇒ 空表（不是错误）。 */
const mediumEntries = (dir) => {
  try {
    const doc = JSON.parse(readFileSync(join(dir, 'suggest_ghost_hotness.json'), 'utf8'));
    return doc.tables?.entries ?? {};
  } catch (error) {
    if (error?.code === 'ENOENT') return {};
    throw error;
  }
};
const mediumDoc = (dir) => JSON.parse(readFileSync(join(dir, 'suggest_ghost_hotness.json'), 'utf8'));

/** 装配 + 等到恢复阶段结束；返回被测对象。 */
const boot = async (ctx, limits) => {
  const setup = setupHotnessPersistence(ctx, limits);
  for (let i = 0; !setup.persistence.ready && i < 200; i += 1) await sleep(10);
  assert.equal(setup.persistence.ready, true, 'storageDomain 未在预期时间内就绪');
  return setup;
};

console.log('热表落盘瘦身：#152 —— 裁剪 / 去重复正文 / 写次数守卫');

// ══ 1. 写侧裁剪与 value 形状（在**真盘字节**上判）═══════════════════════════════
await scenario('① count=1 不进介质、count>=2 进介质、pinned+count=1 仍然进介质', async () => {
  // 介质初始为空（空目录）。三种条目各造一条：
  //  - 「只说过一次」：recordUserText 一次 ⇒ count=1，不该落盘；
  //  - 「重复出现」：两个会话各一次 ⇒ count=2，该落盘；
  //  - 「手工固定」：addEntry(.., pinned=true) ⇒ count=1 但 pinned ⇒ 必须落盘
  //    （固定 = 用户显式说「这句我要留着」，与有没有被重复说过无关）。
  const dir = newDir(null);
  const { ctx, counters } = await mount(dir);
  const { hotness, persistence } = await boot(ctx);

  hotness.recordUserText('只说过一次', 1, 's1');
  hotness.recordUserText('重复出现', 2, 's1');
  hotness.recordUserText('重复出现', 3, 's2'); // 跨会话 ⇒ count=2
  assert.equal(persistence.applyOps([{ op: 'add', text: '手工固定', pinned: true }]), 1);

  await persistence.flush();

  const entries = mediumEntries(dir);
  // 裁剪：count=1 且未固定 ⇒ 一条都没有。
  assert.equal(entries['只说过一次'], undefined,
    `count=1 且未固定的条目仍被写进了介质（实测 ${JSON.stringify(entries['只说过一次'])}）⇒ 裁剪没生效`);
  // 保留：count>=2。
  assert.equal(entries['重复出现']?.count, 2, `count>=2 的条目必须落盘：${JSON.stringify(entries)}`);
  // 例外：pinned 不受 count 门槛约束。
  assert.deepEqual(entries['手工固定'], { count: 1, pinned: true },
    `pinned 且 count=1 被裁掉了：${JSON.stringify(entries['手工固定'])} ⇒ 用户的显式「固定」被吞`);
  // 去重复正文：value 里**没有** text（键就是文本），旧字段不许复活。
  for (const [key, value] of Object.entries(entries)) {
    assert.equal(value.text, undefined,
      `'${key}' 的 value 里还带着 text（重复了键的正文）⇒ 46% 的重复字节没去掉`);
  }
  // 也不许出现别的旁支字段（想加正文时只允许回到 PERSIST_RECORD_WITH_TEXT 那一支）。
  assert.deepEqual(Object.keys(entries['重复出现']).sort(), ['count']);
  // 版本号：**不许 bump**（bump 会让旧盘 version-mismatch 直接拒开 = 丢掉用户的热表）。
  assert.equal(mediumDoc(dir).unit.version, 1, '裁剪与去正文不许动 v1');
  // 内存表不受裁剪影响：三条都还在（裁剪只决定"写不写"，不决定"记不记"）。
  assert.equal(hotness.size, 3, `内存表被落盘裁剪影响了：${hotness.size} 条`);
  // 写次数：只该有 2 笔（count>=2 那条 + pinned 那条），count=1 那条一笔都不该有。
  assert.equal(counters.puts.length, 2, `实际写了 ${counters.puts.length} 笔 put（${JSON.stringify(counters.puts.map((p) => p.key))}）`);
  assert.equal(counters.deletes.length, 0);
  console.log(`      介质 ${JSON.stringify(entries)}（put=${counters.puts.length}）`);
  await persistence.close();
});

// ══ 2. v1 介质**双向**兼容：旧格式（带 text）与新格式（不带 text）都要能读 ═══════
await scenario('② 旧格式（value 带 text）能读；新格式（不带 text）能读；两者恢复出的 count/pinned 相同', async () => {
  // 同一批逻辑记录，只差 value 里有没有 text —— 这正是升级前后同一份介质的两种形态。
  const logical = [
    { text: '部署服务', count: 177, pinned: true },
    { text: '查日志', count: 141, pinned: false },
    { text: '跑冒烟', count: 118, pinned: false },
  ];
  const oldMedium = (records) => ({
    unit: { name: 'suggest_ghost_hotness', version: 1 },
    global: null,
    tables: { entries: Object.fromEntries(records.map((r) => [r.text, r.pinned ? { text: r.text, count: r.count, pinned: true } : { text: r.text, count: r.count }])) },
  });
  const newMedium = (records) => ({
    unit: { name: 'suggest_ghost_hotness', version: 1 },
    global: null,
    tables: { entries: Object.fromEntries(records.map((r) => [r.text, r.pinned ? { count: r.count, pinned: true } : { count: r.count }])) },
  });

  const snapOf = async (medium) => {
    const dir = newDir(medium);
    const { ctx } = await mount(dir);
    const { hotness, persistence } = await boot(ctx);
    // ⚠️ 恢复侧**故意**不过 count>=2 的裁剪（旧介质里存量 count=1 照常进内存表，
    // 否则用户升级后第一次重启会看到「共 N 条」凭空掉一半）。这里顺手钉住它：
    // 介质里 count>=2 的三条都要恢复出来，且 pinned 与原值一致。
    const snap = hotness.snapshot(10).map((e) => ({ text: e.text, count: e.count, pinned: e.pinned === true }));
    await persistence.close();
    return snap;
  };

  await __resetPoolForTests();
  const oldSnap = await snapOf(oldMedium(logical));
  await __resetPoolForTests();
  const newSnap = await snapOf(newMedium(logical));

  const expected = [
    { text: '部署服务', count: 177, pinned: true }, // 固定恒置顶
    { text: '查日志', count: 141, pinned: false },
    { text: '跑冒烟', count: 118, pinned: false },
  ];
  assert.deepEqual(oldSnap, expected, `旧格式（带 text）读出来不对：${JSON.stringify(oldSnap)}`);
  assert.deepEqual(newSnap, expected, `新格式（不带 text）读出来不对（读侧忘了回落 record.text ?? key）：${JSON.stringify(newSnap)}`);
  assert.deepEqual(oldSnap, newSnap, '两种格式恢复出的 count/pinned 必须逐条相同');
  console.log(`      旧格式=${JSON.stringify(oldSnap.map((e) => [e.text, e.count, e.pinned]))} 新格式=${JSON.stringify(newSnap.map((e) => [e.text, e.count, e.pinned]))}`);
});

// ══ 3. flush 写次数守卫：8 句新话 + 8 条淘汰 ═══════════════════════════════════
await scenario('③ 一次「8 句新话 + 8 条淘汰」的 flush：实际写次数 = 8 笔 delete（裁掉 8 笔无谓 put）', async () => {
  // 造法：上限取最小值 50。先把表灌满，且**每条都 count>=2**（两个会话各说一次）⇒
  // 50 条全部已落盘。然后再说 8 句新话：
  //  - 8 句新话都是 count=1 ⇒ 裁剪后不该产生任何 put；
  //  - 每条新话挤掉一名最旧者（lastSeq 最小的），那 8 个受害者**都在介质里** ⇒
  //    该产生 8 笔 delete。
  // 改动前：逐条无条件 put/delete ⇒ 16 笔（16 次整档重写）。裁剪+守卫后：8 笔。
  const dir = newDir(null);
  const { ctx, counters } = await mount(dir);
  const cap = HOT_TABLE_MIN_ENTRIES; // 50
  const { hotness, persistence } = await boot(ctx, { maxEntries: () => cap });

  // 灌满：每条用两个不同会话各记一次 ⇒ count=2（相邻去重只挡同一会话的连发）。
  for (let i = 0; i < cap; i += 1) {
    hotness.recordUserText(`老短语-${i}`, i * 2 + 1, 'sA');
    hotness.recordUserText(`老短语-${i}`, i * 2 + 2, 'sB');
  }
  assert.equal(hotness.size, cap, `应恰好灌满 ${cap} 条，实际 ${hotness.size}`);
  await persistence.flush();
  assert.equal(counters.puts.length, cap, `首轮应写 ${cap} 条（每条 count=2），实际 ${counters.puts.length}`);
  assert.equal(mediumEntries(dir)['老短语-0'].count, 2, '受害者必须真的在介质里（否则下面的 delete 判据就没意义）');

  // 8 句新话：每条都立即触发一次淘汰。
  for (let i = 0; i < 8; i += 1) hotness.recordUserText(`新话-${i}`, 10_000 + i, 'sC');
  counters.puts.length = 0;
  counters.deletes.length = 0;
  await persistence.flush();

  const victims = counters.deletes.slice().sort();
  assert.deepEqual(victims, Array.from({ length: 8 }, (_, i) => `老短语-${i}`),
    `淘汰的 8 条 delete 不对：${JSON.stringify(counters.deletes)}`);
  assert.equal(counters.puts.length, 0,
    `8 句 count=1 的新话产生了 ${counters.puts.length} 笔 put（${JSON.stringify(counters.puts.map((p) => p.key))}）⇒ 裁剪/守卫没挡住`);
  assert.equal(counters.writes, 8,
    `写次数应为 8（只删 8 条淘汰者），实际 ${counters.writes}（put=${counters.puts.length} delete=${counters.deletes.length}）`
    + ' ⇒ 改动前的无条件 put/delete 会在这里给出 16');
  // 介质状态核对：8 句新话一条都不在，8 个受害者确实没了，其余 42 条原样。
  const entries = mediumEntries(dir);
  for (let i = 0; i < 8; i += 1) {
    assert.equal(entries[`新话-${i}`], undefined, `count=1 的新话被写进介质：新话-${i}`);
    assert.equal(entries[`老短语-${i}`], undefined, `淘汰者没从介质删掉：老短语-${i}`);
  }
  assert.equal(Object.keys(entries).length, cap - 8, `介质条数应为 ${cap - 8}，实际 ${Object.keys(entries).length}`);
  console.log(`      8+8 场景写次数=${counters.writes}（put=0, delete=8），介质剩 ${Object.keys(entries).length} 条`);
  await persistence.close();
});

await scenario('④ delete 守卫：删掉**从未落过盘**的 count=1 条目 ⇒ 一笔写都不该发', async () => {
  // 「介质里没有也发 delete」就是一次白白的整档重写。这里把脏条目的删除全部做成
  // 「介质里根本没有」的形态：8 条 count=1 从未 flush 过，直接 delete。
  const dir = newDir(null);
  const { ctx, counters } = await mount(dir);
  const { hotness, persistence } = await boot(ctx);

  for (let i = 0; i < 8; i += 1) hotness.recordUserText(`短命-${i}`, i + 1, 'sA');
  counters.puts.length = 0;
  counters.deletes.length = 0;
  // 管理面板的删除路径（与淘汰走同一个 onChange(null)）。
  for (let i = 0; i < 8; i += 1) assert.equal(persistence.applyOps([{ op: 'delete', text: `短命-${i}` }]), 1);
  await persistence.flush();

  assert.equal(counters.puts.length, 0, '这 8 条 count=1 本来就不该有 put');
  assert.equal(counters.deletes.length, 0,
    `对从未落盘的条目发了 ${counters.deletes.length} 笔 delete（${JSON.stringify(counters.deletes)}）⇒ delete 守卫没生效`);
  assert.deepEqual(mediumEntries(dir), {}, `介质应为空，实际 ${JSON.stringify(mediumEntries(dir))}`);

  // 反向对照（**必须是同一个场景里的对照组**，否则上面那条可能只是"永远不删"）：
  // 真正在介质里的条目被删除时，delete 必须照发。
  for (let i = 0; i < 4; i += 1) {
    hotness.recordUserText(`会落盘的-${i}`, 100 + i, 'sA');
    hotness.recordUserText(`会落盘的-${i}`, 200 + i, 'sB'); // count=2 ⇒ 已落盘
  }
  counters.puts.length = 0;
  counters.deletes.length = 0;
  await persistence.flush();
  assert.equal(counters.puts.length, 4, `应先写 4 条 count=2 的条目（实际 ${counters.puts.length}）`);
  counters.puts.length = 0;
  counters.deletes.length = 0;
  for (let i = 0; i < 4; i += 1) persistence.applyOps([{ op: 'delete', text: `会落盘的-${i}` }]);
  await persistence.flush();
  assert.equal(counters.deletes.length, 4,
    `介质里**有**的条目被删时 delete 必须照发（实际 ${counters.deletes.length}）⇒ 守卫不能变成"永远不删"`);
  assert.deepEqual(mediumEntries(dir), {}, '四条都删掉后介质应为空');
  console.log(`      从未落盘的删除=0 笔；介质内条目的删除=4 笔`);
  await persistence.close();
});

await scenario('⑤ 写守卫比对的是**内容**不是"存在"：count 增长必须落盘', async () => {
  // 这是守卫最容易写错的一支：`PERSIST_RECORD_WITH_TEXT=false` 之后 value 里只有 count，
  // 若守卫写成「介质里有这条就不写」，count 的增长**永远**不落盘（第一次写完之后
  // 介质里恒有这条）。派生判据：介质里的 count 必须跟着内存涨。
  const dir = newDir(null);
  const { ctx, counters } = await mount(dir);
  const { hotness, persistence } = await boot(ctx);

  hotness.recordUserText('会涨的', 1, 'sA');
  hotness.recordUserText('会涨的', 2, 'sB'); // count=2 ⇒ 落盘
  await persistence.flush();
  assert.equal(mediumEntries(dir)['会涨的'].count, 2, '前置条件：count=2 该已在介质里');
  assert.equal(counters.puts.length, 1);

  counters.puts.length = 0;
  hotness.recordUserText('会涨的', 3, 'sC'); // 跨会话再一次 ⇒ count=3
  await persistence.flush();
  assert.equal(counters.puts.length, 1, `count 2→3 应正好写 1 笔（实际 ${counters.puts.length}）`);
  assert.equal(mediumEntries(dir)['会涨的'].count, 3,
    `介质里的 count 没跟着涨（${JSON.stringify(mediumEntries(dir)['会涨的'])}）⇒ 守卫比的是"存在"而不是内容`);

  // pinned 变化也要落盘（哪怕 count 没变）：否则重启后固定标记丢了 / 复活。
  hotness.setPinned('会涨的', true);
  counters.puts.length = 0;
  await persistence.flush();
  assert.equal(counters.puts.length, 1, `pinned false→true 应写 1 笔（实际 ${counters.puts.length}）`);
  assert.equal(mediumEntries(dir)['会涨的'].pinned, true, '固定标记没落盘');
  // 反向：**真的没变化**时不写。这里用「恢复合并」造一个与介质同值的脏条目：
  // `restoreEntry` 命中已有条目会走 merge 分支并 onChange(merge 值)；若并发把它先
  // 压回与介质同值，flush 就该认出「介质已经是这个值」而跳过。
  // 造法：把介质里那条**已经是** count=3 的条目在 live 侧也调到 3 —— 用一次
  // recordUserText 让它变 4 再 restoreEntry(1) 合并依旧 3 太绕；改为直接读介质比对：
  const stored = mediumEntries(dir)['会涨的'];
  const live = hotness.snapshot(10).find((e) => e.text === '会涨的');
  assert.deepEqual({ count: live.count, pinned: live.pinned === true }, { count: stored.count, pinned: stored.pinned === true },
    '（前置）flush 之后内存与介质必须一致 —— 否则下面"没变化就不写"的样本不成立');
  console.log(`      count 2→3 写 1 笔；pinned 变化写 1 笔；介质与内存已一致`);
  await persistence.close();
});

// ══ 4. 重启（重新装配）后 top-50 与裁剪前**逐条相同** ════════════════════════════
await scenario('⑥ 重启后 top-50 与裁剪前逐条相同（裁剪对补全窗口无损）', async () => {
  // 造一份**贴近真档案形状**的表，但规模压到可跑：
  //  - 60 条「高频」：每次出现都用**不同的会话 id** —— 相邻去重只挡同一会话的连发，
  //    换会话才计频次。count 严格递增且互不相同 ⇒ top-50 的排序不含并列，
  //    重启前后可比（恢复条目 lastSeq=-∞，并列会让次序变脆）。
  //  - 144 条 count=2；
  //  - 1796 条 count=1（真档案里 90% 是这一类，且 top-50 里一条都没有）。
  // 合计 2000 条，与真档案同量级；写进介质后只应有 204 条（60+144）。
  const dir = newDir(null);
  const cap = 2000;
  const { ctx, counters } = await mount(dir);
  const { hotness, persistence } = await boot(ctx, { maxEntries: () => cap });

  let seq = 1;
  for (let i = 0; i < 60; i += 1) {
    const count = 6 + i; // 6..65
    for (let k = 0; k < count; k += 1) hotness.recordUserText(`高频-${i}`, seq++, `s${k}`);
  }
  for (let i = 0; i < 144; i += 1) {
    hotness.recordUserText(`中频-${i}`, seq++, 'sA');
    hotness.recordUserText(`中频-${i}`, seq++, 'sB');
  }
  for (let i = 0; i < 1796; i += 1) hotness.recordUserText(`低频-${i}`, seq++, 'sA');
  assert.equal(hotness.size, 2000, `应 2000 条，实际 ${hotness.size}`);
  // 前置：这 60 条的 count 必须真的按 6..65 涨上去了（相邻去重没把哪一条吃掉），
  // 否则「top-50 逐条相同」测的是一份形状不对的样本。
  for (let i = 0; i < 60; i += 1) {
    const e = hotness.snapshot(2000).find((x) => x.text === `高频-${i}`);
    assert.equal(e?.count, 6 + i, `高频-${i} 的 count 应为 ${6 + i}，实际 ${e?.count}`);
  }

  // 裁剪**之前**的 top-50（内存权威值）。同时钉住前提：top-50 里一条 count=1 都没有
  // —— 这正是「裁剪不影响 top-50」的全部理由（真档案实测 top-50 最低 count 是 5）。
  const before = hotness.snapshot(50);
  assert.equal(before.length, 50);
  assert.equal(before.filter((e) => e.count === 1).length, 0,
    '前提不成立：top-50 里出现了 count=1 —— 那裁剪就会真的动到补全窗口');

  await persistence.flush();
  const entries = mediumEntries(dir);
  assert.equal(Object.keys(entries).length, 204,
    `介质应只剩 204 条（60 高频 + 144 中频），实际 ${Object.keys(entries).length}`);
  assert.equal(Object.keys(entries).filter((k) => entries[k].count === 1).length, 0, '介质里还有 count=1');
  assert.ok(counters.writes <= 204, `写次数不该超过介质条数：${counters.writes}`);

  // 重启：关掉 → 清池（否则复用同一份内存文档，等于没重启）→ 用同一个目录重新装配。
  await persistence.close();
  await __resetPoolForTests();
  const remount = await mount(dir);
  const restarted = await boot(remount.ctx, { maxEntries: () => cap });
  const after = restarted.hotness.snapshot(50);

  assert.deepEqual(
    after.map((e) => ({ text: e.text, count: e.count, pinned: e.pinned === true })),
    before.map((e) => ({ text: e.text, count: e.count, pinned: e.pinned === true })),
    `重启后 top-50 与裁剪前不同（前 3 条：before=${JSON.stringify(before.slice(0, 3))} after=${JSON.stringify(after.slice(0, 3))}）`,
  );
  // 语义变化的另一面（不是 bug，是本单要的）：count=1 的条目重启后不在了。
  assert.equal(restarted.hotness.size, 204,
    `重启后应只恢复介质里的 204 条（count=1 的 1796 条不进介质 ⇒ 不恢复），实际 ${restarted.hotness.size}`);
  console.log(`      2000 条 → 介质 204 条；重启后 top-50 逐条相同（内存 ${before.length} vs 重启 ${after.length}）`);
  await restarted.persistence.close();
});

// ══ 5. 批量收敛（上限调小）时 delete 守卫不许变成漏删/死循环 ═══════════════════
await scenario('⑦ 上限 2000→50 的批量收敛：介质里存在的每一条都真的被删掉（不漏删、不空转）', async () => {
  // 用户在设置页把上限从 2000 调到 50：`enforceCap` 一次淘汰 1950 条。
  // 本单的 delete 守卫（「介质里确实存在才发 delete」）在这种批量场景下必须
  // ①不漏删（否则重启后已淘汰的条目复活）②不多写（介质里没有的不发）。
  // 注意：这个场景**本来就**是 1950 次整档重写 —— 那是既有行为（每条 delete 一次
  // publish），本单没改也没法改（要改得动 layout，属于另一个单）。这里只钉住
  // 「守卫没有把正确性弄坏」。
  const dir = newDir(null);
  let cap = 200;
  const { ctx, counters } = await mount(dir);
  const { hotness, persistence } = await boot(ctx, { maxEntries: () => cap });
  for (let i = 0; i < 200; i += 1) {
    hotness.recordUserText(`批量-${i}`, i * 2 + 1, 'sA');
    hotness.recordUserText(`批量-${i}`, i * 2 + 2, 'sB'); // count=2 ⇒ 全部在介质里
  }
  await persistence.flush();
  assert.equal(Object.keys(mediumEntries(dir)).length, 200);

  cap = HOT_TABLE_MIN_ENTRIES; // 200 → 50
  const dropped = hotness.enforceCap();
  assert.equal(dropped, 150, `应淘汰 150 条，实际 ${dropped}`);
  counters.deletes.length = 0;
  counters.puts.length = 0;
  await persistence.flush();
  assert.equal(counters.deletes.length, 150,
    `介质里存在的 150 条淘汰者应各发 1 笔 delete（实际 ${counters.deletes.length}）⇒ 漏删会让它们在重启后复活`);
  assert.equal(Object.keys(mediumEntries(dir)).length, 50,
    `收敛后介质应剩 50 条，实际 ${Object.keys(mediumEntries(dir)).length}`);
  const remaining = Object.keys(mediumEntries(dir)).sort();
  assert.deepEqual(remaining, Array.from({ length: 50 }, (_, i) => `批量-${150 + i}`),
    `剩下的应是最近性的那 50 条：${JSON.stringify(remaining.slice(0, 5))}…`);
  // 不许空转：淘汰者都在介质里，所以 deletes 恰好 150（不是 0，也不是 >150）。
  assert.equal(counters.writes, 150, `写次数应恰好 150，实际 ${counters.writes}`);
  console.log(`      上限 200→50：淘汰 150 条 ⇒ 150 笔 delete，介质剩 50 条，重启判据由 ⑥ 的同类断言覆盖`);
  await persistence.close();
});

// 收尾：回收临时目录（失败也收）
for (const dir of tempDirs) {
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ }
}

console.log(failed === 0
  ? `\n✅ hotness-persist-slim-smoke: 全部通过（裁剪 / 去重复正文 / v1 双向兼容 / 写次数守卫 / 重启 top-50 无损；临时目录已回收 ${tempDirs.length} 个）`
  : `\n❌ hotness-persist-slim-smoke: ${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
