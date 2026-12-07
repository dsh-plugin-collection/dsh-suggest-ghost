#!/usr/bin/env node
/**
 * `src/kernel-compat.ts` 的**形状闸**（Gitea #231 的 F 项）。
 *
 * ## 它守什么
 *
 * `kernel-compat.ts` 把「代次差异的能力探测」收成命名函数，每个探针带一张**逐代次的
 * 能力格表**。这份表最容易烂的方式不是写错，而是**漂**：
 *
 *  - `scripts/cross-kernel/generations.mjs` 加了一代（那是唯一事实来源），
 *    而 `KERNEL_COMPAT_PROBES` 里没人补格 —— 编译器不会说话，运行也不会炸，
 *    只是「这一代到底有没有这个能力」从此**没人声明过**；
 *  - 有人往 `kernel-compat.ts` 加了个新探针函数却没登记（或登记了没函数）；
 *  - 取证坐标被改成「某版本」这种概括，**实测数字消失**；
 *  - `split: true`（真分代）的探针合起来漏了某一代，没人看过也没人承认。
 *
 * 所以本脚本做**六组**断言，任何一条不满足 ⇒ 退出码 1，并在 stderr 打**为什么**：
 *
 *  A. **每格都在**：每个探针的 `cells` 键集与 `GENERATION_IDS` **逐项相等**。
 *     少一代 ⇒ 红（主方向）；多一代 ⇒ 也红（代次表删了这代，格就是孤儿）。
 *  B. **函数与登记一一对应**：`kernel-compat.ts` 的**运行时函数导出**（真 import 拿
 *     `typeof === 'function'` 的那几个，不是读文本猜）与 `KERNEL_COMPAT_PROBES[].probe`
 *     必须**互为子集**。加函数不登记 / 登记没函数，两个方向都红。
 *  C. **格的值合法**：`variant` 必须落在该探针的 `variants` 里。
 *  D. **取证不许空**：`measured` / `documented` 的 `where` 必须含 `文件:行` 坐标
 *     （正则 `:[0-9]`）；`undetermined` 的 `where` 必须写清为什么（≥12 字）。这条是
 *     冲「把实测坐标概括成『某版本』」去的 —— 那种写法在这里过不了。
 *  E. **分代不许漏代**：`split: true` 的探针合起来必须覆盖每一代，且**每一代至少有
 *     一格是决定性判定**（`basis !== 'undetermined'`）。留着 `undetermined` 可以，
 *     但那一代的判定不能只靠它。
 *  F. **两份同义实现不许漂**：`namespaceRowsOf` 与 `src/live-settings.ts` 的
 *     `pickNamespaceRow` 对同一批 fixture 必须给出**逐项相同的行序列**。
 *     后者不能改成本模块的 import（它是 strip-only 直载的），所以两份实现并存是
 *     结构决定，只能靠行为等价钉住 —— 比文本匹配强。
 *
 * ## 注入自证（`--self-test`）
 *
 * 一条闸如果不能被证伪，它就只是装饰。`--self-test` 现场改**内存里的**登记表，
 * 跑同一批检查函数，断言：
 *
 *  - 原样 ⇒ 0 条问题（闸不能自己红）；
 *  - **加**一条凭空探针 ⇒ ≥1 条问题（对应 B）；
 *  - **删**掉某一代的所有格 ⇒ ≥1 条问题（对应 A/E，这是「缺一格即红」）；
 *  - **删**掉一个探针的整行 ⇒ ≥1 条问题（对应 B 反方向）；
 *  - 把一格的 `where` 换成「某版本」⇒ ≥1 条问题（对应 D）；
 *  - 把一格的 `variant` 改成不存在的值 ⇒ ≥1 条问题（对应 C）。
 *
 * 任何一条注入**没能**变红，说明对应断言其实没生效 —— 那就当场红（这是最要紧的一半：
 * 「闸坏了」和「码坏了」必须区分开）。
 *
 * 用法：
 *   node scripts/kernel-compat-shape-smoke.mjs            # 正常判定，0 / 1
 *   node scripts/kernel-compat-shape-smoke.mjs --self-test # 注入自证，0 / 1
 *
 * @module dsh-suggest-ghost/scripts/kernel-compat-shape-smoke
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// 直载 .ts（node ≥22.18 默认 strip types）。这条路径本身也在守模块头的硬约束：
// `kernel-compat.ts` 一旦长出**运行时** import，这里会当场 ERR_MODULE_NOT_FOUND。
import * as compat from '../src/kernel-compat.ts';
import { pickNamespaceRow } from '../src/live-settings.ts';
import { GENERATION_IDS } from './cross-kernel/generations.mjs';

/** 收问题清单的容器：每条都要能指到「哪一行、哪一格、为什么」。 */
const problems = [];
const bad = (where, why) => problems.push(`${where}：${why}`);

/**
 * 六组断言（A–F）的**纯函数**形态。
 *
 * 抽成纯函数就是为了 `--self-test` 能把**假**的登记表喂进来 —— 检查逻辑与真实数据
 * 解耦，注入才可能同时证「真表过」和「假表不过」。
 *
 * @param probes    登记表（真实或注入后的）
 * @param ids       `generations.mjs` 的代次 id
 * @param funcNames 模块里 `typeof === 'function'` 的导出名（真实 import 取，不看文本）
 * @param rowsOf    被测的 `namespaceRowsOf`（注入时也用它，F 组量的是行为等价）
 * @param pickRow   `live-settings.ts` 的 `pickNamespaceRow`（F 组的行为参照）
 * @param modeOf    被测的 `projectionRegisterMode`（F3 组，注入时可换成坏实现）
 * @returns 问题清单（空 = 全绿）
 */
function inspect(probes, ids, funcNames, rowsOf, pickRow, modeOf) {
  const local = [];
  const bad = (where, why) => local.push(`${where}：${why}`);

  // ── A / C / D：逐探针逐格 ───────────────────────────────────────────
  for (const probe of probes) {
    const where = `KERNEL_COMPAT_PROBES[${probe.probe}]`;
    if (!Array.isArray(probe.variants) || probe.variants.length === 0) {
      bad(where, 'variants 为空：判定值域没声明，格里的 variant 无从校验');
    }
    const cells = probe.cells ?? {};
    const cellKeys = Object.keys(cells);

    // A. 键集必须与代次表逐项相等（两个方向都查：漏代 / 孤儿格）
    for (const id of ids) {
      if (!Object.hasOwn(cells, id)) bad(where, `缺代次 ${id} 的格（generations.mjs 有这一代，compat 没声明它的形状）`);
    }
    for (const key of cellKeys) {
      if (!ids.includes(key)) bad(where, `孤儿格 ${key}：generations.mjs 里没有这一代`);
    }

    // C / D：逐格的值与取证
    for (const [id, cell] of Object.entries(cells)) {
      if (probe.variants !== undefined && !probe.variants.includes(cell.variant)) {
        bad(`${where}.cells[${id}]`, `variant "${cell.variant}" 不在 variants（${probe.variants.join(' / ')}）里`);
      }
      const whereText = String(cell.where ?? '').trim();
      if (cell.basis === 'measured' || cell.basis === 'documented') {
        // 要「文件:行」坐标。只认 `:数字` —— 这是冲「某版本」这类概括去的。
        if (!/:[0-9]/.test(whereText)) {
          bad(`${where}.cells[${id}]`, `basis=${cell.basis} 却缺 文件:行 坐标（where="${whereText.slice(0, 60)}"）`);
        }
      } else if (cell.basis === 'undetermined') {
        if (whereText.length < 12) {
          bad(`${where}.cells[${id}]`, `basis=undetermined 但没写清为什么测不出（where 太短）`);
        }
      } else {
        bad(`${where}.cells[${id}]`, `basis "${cell.basis}" 不在 measured / documented / undetermined 里`);
      }
      if (Array.isArray(probe.evidence) && probe.evidence.length === 0) {
        bad(where, 'evidence 为空：每个探针至少要有 1 条取证');
      }
    }
  }

  // ── B. 函数 ↔ 登记 一一对应（两个方向）────────────────────────────
  const declared = new Set(probes.map((probe) => probe.probe));
  for (const name of funcNames) {
    if (!declared.has(name)) {
      bad('kernel-compat.ts', `导出了函数 ${name}() 但 KERNEL_COMPAT_PROBES 里没有它的登记行（加探针必须同时补格）`);
    }
  }
  for (const name of declared) {
    if (!funcNames.includes(name)) {
      bad('KERNEL_COMPAT_PROBES', `登记行 ${name} 在 kernel-compat.ts 里没有同名导出函数（删函数必须同时删格）`);
    }
  }
  // 重复登记（同一函数两行 ⇒ 格表分叉）
  const seen = new Set();
  for (const probe of probes) {
    if (seen.has(probe.probe)) bad('KERNEL_COMPAT_PROBES', `${probe.probe} 被登记了两次（格表会分叉）`);
    seen.add(probe.probe);
  }

  // ── E. 分代探针合起来不许漏代 ───────────────────────────────────────
  const decisive = new Map(ids.map((id) => [id, 0]));
  for (const probe of probes) {
    if (probe.split !== true) continue;
    for (const id of ids) {
      const cell = (probe.cells ?? {})[id];
      if (cell !== undefined && cell.basis !== 'undetermined') {
        decisive.set(id, (decisive.get(id) ?? 0) + 1);
      }
    }
  }
  for (const [id, count] of decisive) {
    if (count === 0) {
      bad('split 探针', `代次 ${id} 一格决定性判定都没有（要么全 undetermined，要么根本没登记）：没人看过这一代，闸不能放行`);
    }
  }

  // ── F1. 信封归一：两份实现必须等价 ──────────────────────────────────
  // fixture 覆盖：直接数组 / { namespaces } 信封 / Map / undefined / null / 错形信封 /
  // 字符串行 / 空数组。这些正是两处原文注释里点名的形状。
  //
  // 比的是**信封**（外层怎么把行取出来），不是**行内取键判据** —— 后者两处本就不同，
  // 见 F2。分区是为了让「本来就该不一样」与「本来该一样却漂了」不混在一起淹掉。
  const envelopeFixtures = [
    undefined,
    null,
    [],
    [{ ns: 'other', value: { _push: 'x' } }, { ns: 'suggest-ghost', value: { _push: 'y' }, revision: 3 }],
    { namespaces: [{ ns: 'suggest-ghost', value: { _push: 'z' } }] },
    { namespaces: 'not-an-array' },
    new Map([['suggest-ghost', { value: { _push: 'm' } }]]),
    new Map([['other', {}]]),
    ['suggest-ghost'],
  ];
  for (const [index, fixture] of envelopeFixtures.entries()) {
    const reference = pickRow(fixture, 'suggest-ghost');
    const rows = rowsOf(fixture);
    if (!Array.isArray(rows)) {
      bad('namespaceRowsOf', `信封 fixture#${index}：返回值不是数组（${typeof rows}）`);
      continue;
    }
    // Map 的键是 ns 字符串：live-settings 不看 Map，namespaceRowsOf 按 keys() 展开。
    // 这一格只要求「展开后的行序列里含该 ns」，两边都算命中。
    const mapKey = rows.some((row) => row === 'suggest-ghost');
    const mine = rows.find(
      (row) => row !== null && typeof row === 'object' && row.ns === 'suggest-ghost',
    );
    const okEmpty = reference === undefined && (mine === undefined || (mapKey && fixture instanceof Map));
    const okHit = reference !== undefined && (mine === reference || mapKey);
    if (!okEmpty && !okHit) {
      bad(
        'namespaceRowsOf',
        `信封 fixture#${index}：与 live-settings 的 pickNamespaceRow 漂了（参照=${reference === undefined ? 'undefined' : '命中'}，被测=${mine === undefined && !mapKey ? 'undefined' : '命中'}）`,
      );
    }
    if (reference !== undefined && rows.length === 0) {
      bad('namespaceRowsOf', `信封 fixture#${index}：参照挑到了行，被测却给空数组（{ namespaces } 信封没被展开）`);
    }
  }

  // ── F2. **行内取键判据的已知差异**：不许被悄悄抹平，也不许扩大 ──────
  //
  // 两处原文：
  //   `src/index.ts` 的 `settingsNamespaceRegistered`：`row.ns ?? row.name`
  //     （注释「兼容三种形状」，历史上老 SettingsRegistry 的行可能只有 `name`）；
  //   `src/live-settings.ts` 的 `pickNamespaceRow`：只认 `row.ns === ns`。
  //
  // 也就是说：**只有 `name` 没有 `ns` 的行**，index 认、live-settings 不认。这不是
  // 谁对谁错 —— live-settings 读的是 0.1.7+ 的 `describe()` 行（那代恒有 `ns`），
  // index 那条探测还兼着容 0.1.2/0.1.5 的老行形状。`namespaceRowsOf` 只负责**取行**，
  // 取键判据留在调用点，所以这处差异**不该**被本模块抹平。
  //
  // 这里把它钉成**双向**断言：name-only 行必须仍然是「index 认 / live-settings 不认」。
  // 谁哪天把 live-settings 改成也认 `name`（或反过来把 index 的 `?? name` 删掉），
  // 这条就红 —— 那种改动要么有单独取证，要么就别顺手做。
  const nameOnly = [{ name: 'suggest-ghost', value: { _push: 'n' } }];
  const nameOnlyRows = rowsOf(nameOnly);
  const indexSeesIt = nameOnlyRows.some(
    (row) =>
      row !== null && typeof row === 'object' && (row.ns === 'suggest-ghost' || row.name === 'suggest-ghost'),
  );
  const liveSettingsSeesIt = pickRow(nameOnly, 'suggest-ghost') !== undefined;
  if (!indexSeesIt) {
    bad('namespaceRowsOf/行内取键判据', 'name-only 行（{name:"suggest-ghost"}）index 侧不再认它 —— 老 0.1.x 行形状的容忍被删了');
  }
  if (liveSettingsSeesIt) {
    bad('namespaceRowsOf/行内取键判据', 'live-settings 侧开始认 name-only 行了 —— 与 src/live-settings.ts 的 `row.ns === ns` 判据不符，改动须单独取证');
  }

  // ── F3. `projectionRegisterMode` 的分类必须对**真实构件**成立 ────────
  //
  // 生产侧只有一次 `void projectionRegisterMode(pending)` 的观测调用（不参与控制流），
  // 所以分类本身在这里用「两种代次各自的真实返回值形状」证明 —— 不是读文本猜。
  // 三条固定输入 + 一条负面对照（裸 promise），得逐一钉住。
  const mode = modeOf;
  if (typeof mode !== 'function') {
    bad('projectionRegisterMode', '模块没有导出这个函数（探针登记里却写了）');
  } else {
    // 老代次（≤0.2.1-rc.5）：`register()` 直接返回 `() => void dispose()` —— 纯函数。
    const syncDisposer = () => {};
    if (mode(syncDisposer) !== 'sync-disposer') {
      bad('projectionRegisterMode', `同步 disposer（纯函数）被分类成 "${mode(syncDisposer)}"`);
    }
    // 新代次（0.2.2-alpha.2+）：`Object.assign(dispose, { then, catch, finally })`
    // —— 照着 `lib/index.js:80-105` 的实现形状造，函数体 + then 同时在场。
    const thenable = Object.assign(() => {}, {
      then: (resolve) => Promise.resolve().then(resolve),
      catch: (reject) => Promise.resolve().then(undefined, reject),
      finally: (done) => Promise.resolve().then(undefined, undefined).finally(done),
    });
    if (mode(thenable) !== 'callable-thenable') {
      bad('projectionRegisterMode', `可调用 thenable 被分类成 "${mode(thenable)}"`);
    }
    // 负面对照：裸 promise（文档写的是 `Promise<ProjectionHandle<S>>`，但实测每个代次都
    // 至少是可调用 thenable）与 undefined 都归 unknown —— 这一格**不许**被猜成别的。
    for (const [label, value] of [
      ['裸 promise', Promise.resolve()],
      ['undefined', undefined],
      ['普通对象', {}],
    ]) {
      if (mode(value) !== 'unknown') bad('projectionRegisterMode', `${label} 被分类成 "${mode(value)}"，应为 unknown`);
    }
    // 读 `.then` 不许有副作用：分类两次同一个对象，结果必须稳定（也确认没被调用）。
    if (mode(thenable) !== mode(thenable)) bad('projectionRegisterMode', '同一对象两次分类结果不同（说明读了会变的属性）');
  }

  return local;
}

/** 取模块里**运行时是函数**的导出名（不看源码文本：`import type` 会被 strip，看文本会误算）。 */
function functionExports(mod) {
  return Object.entries(mod)
    .filter(([, value]) => typeof value === 'function')
    .map(([name]) => name);
}

function report(where, list) {
  console.log('');
  console.log(`❌ ${where}：${list.length} 条问题`);
  for (const line of list) console.log(`   · ${line}`);
}

// ── 注入自证 ─────────────────────────────────────────────────────────────
function selfTest() {
  const ids = GENERATION_IDS;
  const funcs = functionExports(compat);
  const pristine = compat.KERNEL_COMPAT_PROBES;
  const rowsOf = compat.namespaceRowsOf;
  const pickRow = pickNamespaceRow;
  const modeOf = compat.projectionRegisterMode;

  // 0. 真表必须绿（否则本脚本自己是坏的，后面的注入毫无意义）
  const clean = inspect(pristine, ids, funcs, rowsOf, pickRow, modeOf);
  if (clean.length > 0) {
    report('真表本应全绿，却有这些格过不了（形状闸/码不一致，先修它们）', clean);
    return 1;
  }

  // 每条注入：改内存里的副本 ⇒ 跑 inspect ⇒ 断言「变红」。
  // 注意 clone 只到两层深（探针行 + cells），正好够这些注入用。
  const clone = () => pristine.map((probe) => ({ ...probe, cells: { ...probe.cells } }));
  let failed = 0;
  const expectRed = (label, mutate) => {
    const table = clone();
    mutate(table);
    const list = inspect(table, ids, funcs, rowsOf, pickRow, modeOf);
    if (list.length === 0) {
      console.log(`❌ 注入「${label}」没有变红 —— 对应那条断言其实没生效`);
      failed += 1;
    } else {
      console.log(`✅ 注入「${label}」变红（${list.length} 条）：${list[0].slice(0, 110)}`);
    }
  };

  // B 正方向：凭空加一条探针登记（没有对应函数）
  expectRed('加一条不存在的探针登记', (table) => {
    table.push({
      probe: 'neverExportedProbe',
      question: '注入用',
      variants: ['a', 'b'],
      split: false,
      evidence: ['注入：这一行不该存在'],
      cells: Object.fromEntries(ids.map((id) => [id, { variant: 'a', basis: 'measured', where: '注入.ts:1' }])),
    });
  });

  // A / E：删掉某一代的所有格（「缺一格即红」的主方向）
  expectRed('删掉一代的所有格', (table) => {
    const victim = ids[ids.length - 1];
    for (const probe of table) delete probe.cells[victim];
  });

  // B 反方向：删掉一个探针整行（函数还在，登记没了）
  expectRed('删掉一个探针的整行', (table) => {
    table.splice(0, 1);
  });

  // D：把一格取证概括成「某版本」
  expectRed('把实测坐标概括成「某版本」', (table) => {
    const probe = table.find((p) => Object.values(p.cells).some((c) => c.basis === 'measured'));
    const id = Object.entries(probe.cells).find(([, c]) => c.basis === 'measured')[0];
    probe.cells[id] = { ...probe.cells[id], where: '某版本实测' };
  });

  // C：variant 编造
  expectRed('把一格的 variant 编造成不存在的值', (table) => {
    const probe = table.find((p) => Object.values(p.cells).some((c) => c.basis === 'measured'));
    const id = Object.entries(probe.cells).find(([, c]) => c.basis === 'measured')[0];
    probe.cells[id] = { ...probe.cells[id], variant: 'not-a-real-variant' };
  });

  // E：把某一代的决定性判定全部降级为 undetermined（「没人看过」不能靠 undetermined 混过）
  expectRed('把某一代的分代判定全降级成 undetermined', (table) => {
    const victim = ids[ids.length - 1];
    for (const probe of table) {
      const cell = probe.cells[victim];
      if (cell !== undefined) probe.cells[victim] = { ...cell, basis: 'undetermined', where: '注入：这一代其实没人看过' };
    }
  });

  // F：两份同义实现漂移（用「只认 ns 数组、不展开信封」的坏实现喂进去）
  const driftedRowsOf = (described) => (Array.isArray(described) ? described : []);
  const drift = inspect(pristine, ids, funcs, driftedRowsOf, pickRow, modeOf);
  if (drift.length === 0) {
    console.log('❌ 注入「namespaceRowsOf 漂成不展开信封」没有变红 —— F 组断言没生效');
    failed += 1;
  } else {
    console.log(`✅ 注入「namespaceRowsOf 漂成不展开信封」变红（${drift.length} 条）：${drift[0].slice(0, 110)}`);
  }

  // F3：分类实现漂移（把「可调用 thenable」误报成同步 disposer 的那种坏实现）
  const driftedMode = (registration) => (typeof registration === 'function' ? 'sync-disposer' : 'unknown');
  const modeDrift = inspect(pristine, ids, funcs, rowsOf, pickRow, driftedMode);
  if (modeDrift.length === 0) {
    console.log('❌ 注入「projectionRegisterMode 把 thenable 误报成同步 disposer」没有变红 —— F3 组断言没生效');
    failed += 1;
  } else {
    console.log(`✅ 注入「projectionRegisterMode 误报可调用 thenable」变红（${modeDrift.length} 条）：${modeDrift[0].slice(0, 110)}`);
  }

  console.log('');
  if (failed > 0) {
    console.log(`❌ kernel-compat-shape-smoke --self-test：${failed} 条注入没有变红`);
    return 1;
  }
  console.log(`✅ kernel-compat-shape-smoke --self-test：8 条注入全部变红，真表全绿（${ids.length} 代 × ${pristine.length} 探针）`);
  return 0;
}

// ── 主判定 ───────────────────────────────────────────────────────────────
function main() {
  if (process.argv.includes('--self-test')) return selfTest();

  const ids = GENERATION_IDS;
  const funcs = functionExports(compat);
  const table = compat.KERNEL_COMPAT_PROBES;
  const list = inspect(table, ids, funcs, compat.namespaceRowsOf, pickNamespaceRow, compat.projectionRegisterMode);

  // 顺带把「这条闸守的是什么」打出来，方便人肉复核格表本身。
  const measured = table.reduce(
    (sum, probe) => sum + Object.values(probe.cells).filter((cell) => cell.basis === 'measured').length,
    0,
  );
  const total = table.reduce((sum, probe) => sum + Object.keys(probe.cells).length, 0);
  console.log(
    `kernel-compat 形状闸：${table.length} 探针 × ${ids.length} 代（${total} 格，其中 ${measured} 格本机实测，` +
      `${total - measured} 格靠既有取证/未判定）`,
  );

  if (list.length > 0) {
    report('kernel-compat 形状闸不通过', list);
    return 1;
  }
  console.log('✅ kernel-compat-shape-smoke: 探针登记 ↔ 代次表逐格对齐，两份同义实现行为等价');
  return 0;
}

const code = main();
// 模块头直载 `../src/live-settings.ts` 成功这件事本身也是断言的一部分：
// 它失败会在 import 阶段就炸（ERR_MODULE_NOT_FOUND），不会走到这里。
assert.equal(typeof compat.KERNEL_COMPAT_PROBES, 'object');
process.exit(code);
