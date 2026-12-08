// 热度持久化端到端 smoke：真实 storage 栈（dsh-storage hub + json backend +
// storage-domain form）在临时目录跑通 记账 → flush 落盘 → 关闭 → 重新装配恢复。
// 注意：测的是编译产物（src 内部用 .js 推导导入，strip-types 无法直接加载），
// 先构建再跑（#49）：
//   ./node_modules/.bin/tsc -p tsconfig.json && node build.mjs
//
// ## 本文件在「落盘裁剪」改动之后的语义（#152，读之前先看这段）
//
// 落盘现在只写 `count >= 2` 或 `pinned === true` 的记录（理由见 `src/hotness-store.ts`
// 的 `PERSIST_MIN_COUNT`），value 里也不再重复一份 `text`（键就是文本）。
// 于是本文件里**两处期望被明确改过**，不是"顺手调绿"：
//  1. 第一轮：`查日志`（count=1、未固定）**不再**出现在介质里 —— 而它在**同一进程的
//     内存表**里照旧可见。这是本改动要的语义：频次累加器只留会重复出现的，
//     但「这句话今天能不能被补全」不受影响（正文仍在会话历史里）。
//  2. 第二轮：重启后 `查日志` **不再恢复**（介质里没有它）⇒ snapshot 只剩 `部署服务`。
//     这正是「重启后 count=1 的条目消失」这条语义变化本身，断言改成钉住它，
//     而不是把它当回归。反向的自证在 `scripts/hotness-persist-slim-smoke.mjs`（top-50 逐条不变）。
//
// ## 在 git worktree 里跑（本文件与另两条 e2e 同此口径）
//  - **别用 `pnpm build` / `pnpm test:e2e`**：worktree 里的 `node_modules` 是指向主仓的
//    **软链**，pnpm 的依赖状态检查（`runDepsStatusCheck`）会因此判依赖不一致直接失败，
//    跟代码没关系。`package.json` 的 `test:e2e` 已改成上面那两条本地命令，`&&` 串联，
//    所以在 worktree 与主仓里都能直接 `bash -c "$(node -p \"require('./package.json').scripts['test:e2e']\")"`。
//  - 类型检查同理：`./node_modules/.bin/tsc -p tsconfig.json --noEmit`，不要 `pnpm typecheck`。
//
// 用法：node scripts/hotness-persist-e2e.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { Storage } from '@deepseek-ai/dsh-storage';
import * as storageJson from '@deepseek-ai/dsh-storage-json';
import * as storageDomain from '@deepseek-ai/dsh-storage-domain';
import { setupHotnessPersistence } from '../lib/hotness-store.js';
// 域池是**进程级**的，跨「轮」复用句柄（那是生产语义）。本文件后两轮要验真正的
// 重新打开与文件解析，所以显式清池 —— 只给测试用的出口，理由见池的模块注释。
import { __resetPoolForTests } from '../lib/hotness-domain-pool.js';

const root = new Context();
if (root.logger === undefined) root.logger = console;
const mediumRoot = mkdtempSync(join(tmpdir(), 'dsh-hotness-e2e-'));

// —— 最小宿主组合：storage hub → json backend → domain form（与真实 host 同构）——
new Storage(root); // Service 构造时自动以 "storage" 注册到 context
storageJson.apply(root, { root: mediumRoot });
await storageDomain.apply(root, { backend: 'json' });
const mediumFile = join(mediumRoot, 'suggest_ghost_hotness.json');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// —— 第一轮「进程」：恢复（空表）→ 记账 → flush 落盘 ——
{
  const { hotness, persistence } = setupHotnessPersistence(root);
  for (let i = 0; !persistence.ready && i < 100; i += 1) await sleep(20);
  assert.equal(persistence.ready, true, 'storageDomain 未在预期时间内就绪');
  hotness.recordUserText('部署服务', 1, 's1');
  hotness.recordUserText('部署服务', 2, 's2'); // 同会话相邻重复不计
  hotness.recordUserText('部署服务', 3, 's2'); // 跨会话再出现 → count 2
  hotness.recordUserText('查日志', 3, 's1');
  // 内存表里两条都在（裁剪只影响**落盘**，不影响内存热度）——
  await persistence.flush();
  assert.deepEqual(
    hotness.snapshot(10).map(({ text, count }) => ({ text, count })),
    [{ text: '部署服务', count: 2 }, { text: '查日志', count: 1 }],
    '内存表不该被落盘裁剪影响：count=1 的条目仍在，只是不写进介质',
  );
  const medium = JSON.parse(readFileSync(mediumFile, 'utf8'));
  assert.equal(medium.unit.name, 'suggest_ghost_hotness');
  assert.equal(medium.unit.version, 1, '裁剪 + 去重复正文**不许**动版本号（旧盘必须照常能开）');
  // ① count=1 且未固定（`查日志`）不进介质；② value 里不再重复一份 text（键就是文本）。
  assert.deepEqual(medium.tables.entries, {
    部署服务: { count: 2 },
  });
  console.log('✅ e2e：第一轮落盘内容正确（count>=2 才落盘、value 不带 text）', JSON.stringify(medium.tables.entries));
  await persistence.close();
}

// —— 第二轮「进程」：重新装配 → 频次恢复 → 恢复条目再出现合并 → 再落盘 ——
{
  const { hotness, persistence } = setupHotnessPersistence(root);
  for (let i = 0; !persistence.ready && i < 100; i += 1) await sleep(20);
  assert.equal(persistence.ready, true);
  // ⚠️ `查日志`（count=1）**不再恢复**：它不是被删了，而是从来没落过盘。
  // 这就是「重启后 count=1 的条目消失」那条语义变化本身。它对补全零影响：
  // count=1 排不进任何 top-K（实测 top-50 最低 count 是 5），而这句话的正文
  // 仍在会话历史里、仍能被历史前缀补全用到。
  assert.deepEqual(hotness.snapshot(10).map(({ text, count }) => ({ text, count })), [
    { text: '部署服务', count: 2 },
  ], 'count=1 的条目不该在重启后复活（介质里没有它）');
  // 恢复条目在新会话里再次出现 → live + 持久频次合并，lastSeq 推进到 live 轨道。
  hotness.recordUserText('部署服务', 5, 's3');
  // `查日志` 在本进程里再说一次 → 以 count=1 重新进内存表（不落盘）。
  hotness.recordUserText('查日志', 6, 's3');
  assert.deepEqual(hotness.snapshot(10), [
    { text: '部署服务', count: 3 },
    { text: '查日志', count: 1 },
  ]);
  await persistence.flush();
  const medium = JSON.parse(readFileSync(mediumFile, 'utf8'));
  assert.equal(medium.tables.entries['部署服务'].count, 3);
  assert.equal(medium.tables.entries['查日志'], undefined, 'count=1 的条目仍然不该落盘');
  console.log('✅ e2e：重启后频次恢复 + 合并 + 再落盘全部正确（count=1 恒不落盘）');
  await persistence.close();
}

// —— 第三轮「进程」：管理面板 ops（固定/删除/新增/清空）经 applyOps → 持久层往返 ——
{
  const { hotness, persistence } = setupHotnessPersistence(root);
  for (let i = 0; !persistence.ready && i < 100; i += 1) await sleep(20);
  // ⚠️ 本轮的期望在落盘裁剪之后改过（不是调绿）：`查日志` 上一轮没有落盘（count=1），
  // 所以重启后它**不在表里** ⇒ 对它 `pin` 是 no-op（固定必须是已存在的条目）。
  // 于是本轮能验的就变成 2 笔：删除 `部署服务` + 新增手工候选（默认固定）。
  // 「pinned 且 count=1 仍要落盘」这条**没有丢** —— 它由 `手工候选` 承担（count=1、
  // pinned=true，必须进介质），专门用例见 `scripts/hotness-persist-slim-smoke.mjs`。
  assert.equal(persistence.applyOps([
    { op: 'pin', text: '查日志', pinned: true },
    { op: 'delete', text: '部署服务' },
    { op: 'add', text: '手工候选', pinned: true },
  ]), 2, '`查日志` 不在表里（count=1 没落盘）⇒ pin 是 no-op，只剩 delete + add 两笔');
  // 剩下的就是那条手工新增的固定条目（count=1 但 pinned ⇒ 例外，必须落盘）。
  assert.deepEqual(
    hotness.snapshot(10).map((e) => ({ t: e.text, c: e.count, p: e.pinned === true })),
    [{ t: '手工候选', c: 1, p: true }],
  );
  await persistence.flush();
  let medium = JSON.parse(readFileSync(mediumFile, 'utf8'));
  assert.equal(medium.tables.entries['手工候选'].pinned, true, '固定标记应落盘（count=1 也不例外）');
  assert.equal(medium.tables.entries['手工候选'].text, undefined, 'value 里不该再有重复的正文');
  assert.equal(medium.tables.entries['部署服务'], undefined, '删除应同步到持久层');
  await persistence.close();

  // 重启后恢复：固定条目回到置顶位（组内次序属实现细节，只判集合与标记）。
  const second = setupHotnessPersistence(root);
  for (let i = 0; !second.persistence.ready && i < 100; i += 1) await sleep(20);
  assert.deepEqual(second.hotness.snapshot(10).map((e) => e.text), ['手工候选']);
  assert.deepEqual(second.hotness.snapshot(10).map((e) => e.pinned === true), [true]);
  // 非法 ops 载荷解析：畸形 JSON / 未知 op / 空载荷都**不产生任何 op、不抛**。
  //
  // 断言口径更新（#49）：`parseHotnessOps` 的返回值在 v0.5.0（fcc3a05）从「ops 数组」
  // 换成了信封 `{ ops, rejected? }`——丢弃原因当**数据**返回、由调用方落留痕
  // （理由见 src/hotness-store.ts:243-254 那段：纯函数要同时被 host 事件回调与 smoke
  // 驱动，走两条完全不同的留痕通道）。这是本仓 API 形状漂移，**不是**宿主接口迁移，
  // 也不是持久化逻辑错：要验的语义（坏载荷不产生 op）一字未动。
  // 所以这里改的是「从信封里取哪一格」，并且顺手**加严**：旧断言只能证明「没放行」，
  // 现在连「为什么没放行、有没有留痕」一起判（`rejected` 的分级口径与
  // scripts/ops-schema-coverage-smoke.mjs 第 5/6/7 段一致，两处同一份契约）。
  const { parseHotnessOps } = await import('../lib/hotness-store.js');
  const malformed = parseHotnessOps('not-json');
  assert.deepEqual(malformed.ops, [], '畸形 JSON 不该放行任何 op');
  assert.equal(malformed.rejected?.kind, 'json', `畸形 JSON 必须留痕且标成 json 失败：${JSON.stringify(malformed.rejected)}`);
  assert.ok(malformed.rejected.bytes > 0, 'rejected.bytes 要带上载荷长度');
  // 空载荷是**正常态**（host 每次消费后都写回空值）：不产生 op，也不算丢弃、不留痕。
  const empty = parseHotnessOps('null');
  assert.deepEqual(empty.ops, [], '空载荷不该放行任何 op');
  assert.equal(empty.rejected, undefined, '空载荷被当成丢弃并留痕 = 每次消费后都白 warn 一行');
  // 未知 op：整批拒绝 + 必须留痕，且与 json 失败分级区分得开。
  const unknownOp = parseHotnessOps(JSON.stringify({ rev: 1, ops: [{ op: 'deploy' }] }));
  assert.deepEqual(unknownOp.ops, [], '未知 op 不该被放行');
  assert.equal(unknownOp.rejected?.kind, 'schema', `未知 op 该标成 schema 失败：${JSON.stringify(unknownOp.rejected)}`);
  assert.equal(second.persistence.applyOps([{ op: 'pin', text: '不存在的条目', pinned: true }]), 0);
  // 清空全部 → 持久层同步删除。（表里现在只剩 1 条：`查日志` 从未落盘、也不复活。）
  assert.equal(second.persistence.applyOps([{ op: 'clear' }]), 1);
  await second.persistence.flush();
  medium = JSON.parse(readFileSync(mediumFile, 'utf8'));
  assert.deepEqual(medium.tables.entries, {});
  await second.persistence.close();
  console.log('✅ e2e：管理 ops（固定/删除/新增/清空）+ 重启恢复 + 载荷防御全部正确');
}

// —— 第四轮「进程」：忽略表（本单）的同一个域、另一张表 ——
//
// 这一轮要钉的是一条**只有真介质才看得见**的性质：给 v1 域加一张表**不需要 bump 版本**。
// 机制在 `node_modules/@deepseek-ai/dsh-storage-json/lib/index.js` 的 `parse`：它按
// `descriptor.tables` 逐个查、查不到就当空表，而版本只比对 `unit.version`。
// 于是「同一个域文件」在三个方向上都必须通：
//  ① 有热表、没有 `ignored` 键的旧文件 → 打开成功、忽略表为空（不 version-mismatch）；
//  ② 写入忽略条目 → 同一个文件里出现第二张表，热表内容不受影响；
//  ③ 重新装配 → 忽略条目恢复，且**恢复条目仍然生效在记账闸上**（这条最容易漏：
//     恢复只放进了内存表、忘了接线，表现是「重启后删掉的句子又能被补全」）。
{
  // ⚠️ **必须先清空域池**：`acquireDomain` 在 30s 空闲窗口内会**复用**上一轮的句柄
  // （见 `src/hotness-domain-pool.ts` 的模块注释），而复用的句柄握着的是上一轮那份
  // **内存文档**——于是下面这次「从盘上读旧介质」根本不会发生，测试会以 0 条通过或
  // 以 0 条失败（第一版就是这么写的，红在「热表照常恢复 0 !== 1」，而盘上明明有 1 条）。
  // 顺带也说明前两轮「重启」在语义上是**句柄复用**：它们验的是恢复合并/管理 ops，
  // 不验「重新打开文件解析」，所以那种复用是对的；本轮的断言恰恰是**解析**，
  // 因此必须先真正关掉句柄。
  await __resetPoolForTests();
  // ① 旧介质：手工造一份「只有 entries、没有 ignored」的 v1 文件。
  writeFileSync(mediumFile, JSON.stringify({
    unit: { name: 'suggest_ghost_hotness', version: 1 },
    global: null,
    tables: { entries: { 部署服务: { text: '部署服务', count: 5 } } },
  }, null, 2) + '\n');
  const old = setupHotnessPersistence(root);
  for (let i = 0; !old.persistence.ready && i < 100; i += 1) await sleep(20);
  assert.equal(old.persistence.ready, true, '缺 ignored 表的旧介质必须照常打开（不 bump 版本的判据）');
  assert.equal(old.hotness.size, 1, '热表照常恢复');
  assert.equal(old.forget.size, 0, '旧介质没有忽略表 ⇒ 空表，这正是正确语义');
  // 反向自证：上面那条「旧介质能打开」不是靠空表侥幸过关 —— 热表里那一条**确实读到了**，
  // 说明这份文件是被真的解析过、而不是被当成空文件跳过。
  assert.equal(old.hotness.snapshot(10)[0]?.text, '部署服务');

  // ② 写入忽略条目 → 落盘 → 热表内容不受影响。
  assert.equal(old.persistence.applyOps([{ op: 'forget', text: '别再补这句' }]), 1,
    'forget 应当既记进忽略表又（热表里没有这条时）不额外计数');
  await old.persistence.flush();
  let doc = JSON.parse(readFileSync(mediumFile, 'utf8'));
  assert.deepEqual(doc.tables.entries, { 部署服务: { text: '部署服务', count: 5 } }, '热表不该被忽略操作动到');
  assert.equal(doc.tables.ignored?.别再补这句?.text, '别再补这句', '忽略条目应落进第二张表');
  assert.equal(old.forget.has('别再补这句'), true);
  await old.persistence.close();
  // 同样必须先关句柄，否则「重新装配」拿到的还是同一份内存文档（见本轮开头那段）。
  await __resetPoolForTests();

  // ③ 重新装配 → 忽略条目恢复，且记账闸真的开着。
  const again = setupHotnessPersistence(root);
  for (let i = 0; !again.persistence.ready && i < 100; i += 1) await sleep(20);
  assert.equal(again.forget.size, 1, '忽略表应恢复');
  assert.equal(again.forget.has('别再补这句'), true);
  // 记账闸：被忽略的句子再出现时不进热表（与 forget-smoke 第 3 节同一判据，这里验的是
  // **恢复之后**仍然生效 —— 恢复时忘了重建谓词就会在这里红）。
  again.hotness.recordUserText('别再补这句', 7, 's1');
  again.hotness.recordUserText('别的句子', 8, 's1');
  // 注意期望里有「部署服务」：它来自上面那份介质的热表（count 5），与本轮的记账闸无关。
  assert.deepEqual(again.hotness.snapshot(10).map((e) => e.text).sort(), ['别的句子', '部署服务'],
    '重启后记账闸必须仍然挡住被忽略的句子');
  assert.equal(again.hotness.snapshot(10).some((e) => e.text === '别再补这句'), false,
    '被忽略的那句不许出现在热表里');
  // 恢复一条 → 落盘 → 再装配时它确实不在了。
  assert.equal(again.persistence.applyOps([{ op: 'restore', text: '别再补这句' }]), 1);
  await again.persistence.flush();
  doc = JSON.parse(readFileSync(mediumFile, 'utf8'));
  // json 后端是**整档序列化**（表以空映射写出，不是省略这个键）：`{}` 与「键不存在」
  // 在解析侧同义（都当空表），所以断言写 `{}` 也更诚实地反映盘上的字节。
  assert.deepEqual(doc.tables.ignored, {}, '最后一条被恢复后，介质里该表的记录应为空');
  await again.persistence.close();
  console.log('✅ e2e：忽略表与热表同域共存（旧介质兼容 / 落盘 / 恢复 / 记账闸跨重启）全部正确');
}

console.log('✅ hotness persist e2e：真实 storage 栈端到端通过，介质在', mediumFile);
