/**
 * 由代次表**推导** `package.json` 的声明面（Gitea #254）。
 *
 * ## 这个模块解决的是哪一漂
 *
 * 本仓对内核代次的声明活在 `package.json` 的两个地方，而它们此前是**手写的两份**：
 *
 *   - `engines.dsh`：5 段 tuple 区间，末段 `>=0.3.0-rc.1 <0.4.0-0`；
 *   - 6 枚 kernel-scoped `@deepseek-ai/dsh-*` peer：caret 并集
 *     `^0.1.2-rc.1 || … || ^0.3.0-rc.1`。
 *
 * 两份各自演化，于是 #254 记下三条实测出来的病：
 *
 *  1. **上界卡死**：`<0.4.0-0` 把 `0.4.0-alpha.1` 关在门外（semver 里
 *     `0.4.0-alpha.1 > 0.4.0-0`，`-0` 低于同 tuple 的任何预发布）。实测
 *     `satisfies('0.4.0-alpha.1', …)` 对 engines 与 peer **都是 false**。
 *  2. **caret 漏放整条 minor**：`^0.1.2-rc.1` 展开是 `>=0.1.2-rc.1 <0.2.0-0`，
 *     于是 `0.1.3` / `0.1.6` 这些**从没跑过也没发布验证过**的代次一并放行。
 *     而 ≤0.2.0 的内核**不读 engines**、只读 peer ⇒ 收紧 engines 对它们毫无作用，
 *     peer 是那一侧唯一的门。只修 engines 等于把门修在没人走的那一侧。
 *  3. **两侧不同源**：engines 有 `>=0.3.0-rc.1 <0.4.0-0`，peer 链却只到
 *     `^0.3.0-rc.1`（caret 展开后看着一致，但 rc.2–rc.5 是靠区间语义**顺带**放行的，
 *     不是登记过的）。
 *
 * 本模块把两份声明收成**同一张代次表的推导结果**：`scripts/cross-kernel/generations.ts`
 * 的 `KERNEL_GENERATIONS` 是唯一事实来源，`engines.dsh` 与 6 枚 peer 都由它算出来。
 * 加一代 = 往表里加一行 + 跑 `scripts/sync-declaration.ts`；两侧不会再各说各话。
 *
 * ## 硬约束：零运行时依赖
 *
 * 与 `generations.ts` / `kernel-compat.ts` 同一条理由（见那两个模块的头注释）：
 * 它们会被 `--experimental-strip-types` 的脚本**直载**，Node 的 strip-only 模式不做
 * `.js → .ts` 回退，任何指向包名的运行时 import 都可能炸。所以这里**不引 semver**，
 * 自带一份按 semver §11 实现的 {@link compareVersions}——它只需要比大小，
 * 不需要范围求解；范围判定（`satisfies`）留在闸脚本里用内核树自带的那份 semver。
 *
 * ## 推导规则（逐条都对应 #254 的某一病）
 *
 * - **peer 逐代枚举**：每一代一条 `>=<id> <该段上界>`（{@link genPeerRange}），
 *   上界取「下一 patch 的 `-0`」，台账带 `ceiling` 声明的 tuple 用声明值。
 *   ⇒ 病 2 消失：`0.1.3` 不再被 `^0.1.2-rc.1` 顺带放行。
 * - **同段折叠**：同一 `major.minor.patch` 内的多条条款合成一条，取下界最低的那条
 *   （{@link foldClauses}）。折叠**要求同 tuple**——跨 tuple 时「数值上包含」会骗人：
 *   `>=0.3.0-rc.1 <0.5.0-0` 数值上含 `0.4.0-rc.1`，但 semver 默认语义下**不放行**它
 *   （没有 tuple 为 `0.4.0` 的比较子），折掉就丢了 0.4 线的可安装面。
 *   段间空洞一律保留，不跨越合并。
 * - **engines 按 tuple 收口**：下界 = 该 tuple 里最早已验证的那一代，上界 = 该段上界
 *   （{@link enginesDshRange}）。node-semver 不把预发布算进普通范围，所以
 *   「一个 tuple 一条」而不是「一个大区间」。
 * - **末段上界显式声明**：`0.3.0` 与 `0.4.0` 两段在台账里写 `ceiling: '0.5.0-0'`。
 *   这不是放宽而是**对齐**：0.4 段的推导值本是 `0.4.1-0`，比 0.3 段已声明的更窄，
 *   不声明就会多出一条被整个包含的条款。
 *
 * @module dsh-suggest-ghost/cross-kernel/declaration
 */

import { KERNEL_GENERATIONS } from './generations.ts';

/**
 * 随内核代次一起枚举的 peer 包。
 *
 * 判据（与 `docs/cross-kernel-support.md` 的「两套口径」一节同源）：
 * `peerDependencies` 里名字以 `@deepseek-ai/dsh-` 开头、**且**范围是代次并集的条目。
 * 另 4 枚（`@deepseek-ai/cordis` / `cosmokit` / `schemastery` / `zod`）走自己的版本线，
 * 不随内核 rc 枚举，**不在此列**。
 *
 * ⚠️ `@deepseek-ai/dsh-storage-domain` 在 `peerDependenciesMeta` 里是 `optional`，
 * 但它照样要逐代枚举：≤0.2.0 的准入门禁是 peers-only 语义，**不看 optional 标记**
 * （Gitea #110 的代价：一个「可选」声明被当硬要求执行，插件在三代上整个不装载）。
 */
export const KERNEL_PEER_PACKAGES: readonly string[] = [
  '@deepseek-ai/dsh-llm',
  '@deepseek-ai/dsh-session',
  '@deepseek-ai/dsh-session-projection',
  '@deepseek-ai/dsh-settings',
  '@deepseek-ai/dsh-storage-domain',
  '@deepseek-ai/dsh-timeout',
];

/** `major.minor.patch` 前缀。认不出来就抛——静默返回 `undefined` 会让上界算成 `NaN`。 */
const TUPLE_RE = /^(\d+)\.(\d+)\.(\d+)/;

/** 完整版本号：`X.Y.Z[-prerelease][+build]`。 */
const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-.]+))?(?:\+[0-9A-Za-z-.]+)?$/;

/**
 * 取版本号的 `major.minor.patch` 前缀（semver 术语里的 tuple）。
 *
 * 「段」的判据就是它：`0.3.0-rc.1` 与 `0.3.0-rc.5` 同段，`0.3.0-rc.5` 与 `0.4.0-alpha.1`
 * 不同段。折叠、上界推导、engines 收口三处都以它为单位。
 */
export function tupleOf(version: string): string {
  const matched = TUPLE_RE.exec(version);
  if (matched === null) throw new Error(`tupleOf: 认不出版本号 ${JSON.stringify(version)}`);
  return `${matched[1]}.${matched[2]}.${matched[3]}`;
}

/**
 * semver §11 的版本比较，**只需比大小**（不做范围求解）。
 *
 * 自己实现而不引 `semver` 的理由见模块头。三条与本仓判定直接相关的语义：
 *
 *  1. 带预发布的**低于**同 tuple 的正式版（`0.4.0-alpha.1 < 0.4.0`）；
 *  2. `X.Y.Z-0` 低于 `X.Y.Z` 的**任何**预发布（`0.4.0-0 < 0.4.0-alpha.1`）——
 *     这正是 `<0.4.0-0` 挡住 `0.4.0-alpha.1` 的机理，也是 #254 第 1 条的根；
 *  3. 预发布标识符逐段比：数字段按数值比、且**低于**任何非数字段；
 *     非数字段按字典序；前缀相同而段数少的更低。
 *
 * 与内核门禁用的 `semver.compare` 对拍过（`0.4.0-alpha.1` vs `0.4.0-0`、
 * `0.2.2-alpha.2` vs `0.2.2-rc.1`、`0.1.7-rc.1` vs `0.1.7-rc.2` 三组），结论一致。
 */
export function compareVersions(a: string, b: string): number {
  const left = VERSION_RE.exec(a);
  const right = VERSION_RE.exec(b);
  if (left === null) throw new Error(`compareVersions: 认不出版本号 ${JSON.stringify(a)}`);
  if (right === null) throw new Error(`compareVersions: 认不出版本号 ${JSON.stringify(b)}`);
  for (let index = 1; index <= 3; index += 1) {
    const delta = Number(left[index]) - Number(right[index]);
    if (delta !== 0) return Math.sign(delta);
  }
  const leftPre = left[4];
  const rightPre = right[4];
  if (leftPre === undefined && rightPre === undefined) return 0;
  // 有预发布的一方更低（semver §11.4.1 / §11.4.4）。
  if (leftPre === undefined) return 1;
  if (rightPre === undefined) return -1;
  const leftIds = leftPre.split('.');
  const rightIds = rightPre.split('.');
  const shared = Math.min(leftIds.length, rightIds.length);
  for (let index = 0; index < shared; index += 1) {
    const leftId = leftIds[index];
    const rightId = rightIds[index];
    const leftNumeric = /^\d+$/.test(leftId);
    const rightNumeric = /^\d+$/.test(rightId);
    if (leftNumeric && rightNumeric) {
      const delta = Number(leftId) - Number(rightId);
      if (delta !== 0) return Math.sign(delta);
      continue;
    }
    // 数字标识符总是低于非数字标识符（semver §11.4.1）。
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
    if (leftId !== rightId) return leftId < rightId ? -1 : 1;
  }
  if (leftIds.length !== rightIds.length) return leftIds.length < rightIds.length ? -1 : 1;
  return 0;
}

/**
 * 该 tuple 在台账里**显式声明**的排他上界；没声明返回 `undefined`。
 *
 * 同一 tuple 可能有多代（`0.3.0-rc.1` … `rc.5`），声明挂在任意一代上都算该 tuple 的。
 * 取第一处命中即可——{@link assertCeilingsAgree} 负责钉住「同 tuple 的声明必须一致」，
 * 否则「取第一处」就是在替读者挑一个。
 */
function declaredSegmentCeiling(base: string): string | undefined {
  let found: string | undefined;
  for (const generation of KERNEL_GENERATIONS) {
    if (tupleOf(generation.id) !== base || generation.ceiling === undefined) continue;
    found ??= generation.ceiling;
  }
  return found;
}

/**
 * 某 tuple 的**排他**上界。
 *
 * 默认是「下一 patch 的 `-0`」：按 semver §11，`X.Y.(Z+1)-0` 低于 `X.Y.(Z+1)` 的
 * 任何正式版与预发布，于是 `<0.2.3-0` 既排除 `0.2.3`、也排除 `0.2.3-alpha.1`。
 * 台账带 `ceiling` 声明的 tuple 用声明值（现状：`0.3.0` 段与 `0.4.0` 段都是
 * `0.5.0-0`，Gitea #254 要求把末段上界抬到 `<0.5.0-0`，让 0.4 线进声明面）。
 */
export function segmentCeiling(base: string): string {
  const declared = declaredSegmentCeiling(base);
  if (declared !== undefined) return declared;
  const [major, minor, patch] = base.split('.').map(Number) as [number, number, number];
  return `${major}.${minor}.${patch + 1}-0`;
}

/**
 * 同一 tuple 的 `ceiling` 声明必须一致（`undefined` 也算一种值）。
 *
 * @returns 不一致的 tuple 与其上的取值，供闸脚本报错。
 */
export function ceilingConflicts(): Array<{ base: string; values: string[] }> {
  const byTuple = new Map<string, Set<string>>();
  for (const generation of KERNEL_GENERATIONS) {
    const base = tupleOf(generation.id);
    const values = byTuple.get(base) ?? new Set<string>();
    values.add(generation.ceiling ?? '(none)');
    byTuple.set(base, values);
  }
  const conflicts: Array<{ base: string; values: string[] }> = [];
  for (const [base, values] of byTuple) {
    if (values.size > 1) conflicts.push({ base, values: [...values].sort() });
  }
  return conflicts.sort((a, b) => compareVersions(`${a.base}-0`, `${b.base}-0`));
}

/** 单代的 peer 条款：`>=<id> <该段上界>`。 */
export function genPeerRange(id: string): string {
  return `>=${id} <${segmentCeiling(tupleOf(id))}`;
}

/**
 * 把同一版本段内的多条条款合成一条：`>=a <C || >=b <C` ⇒ `>=a <C`。
 *
 * 只有当 `b` 落在 `>=a <C` **之内**时才能合，合出来是同一个区间，可安装面逐点相同。
 * 三个前置条件缺一不可：
 *
 *  1. 上界必须逐字相同；
 *  2. **必须同 tuple**——跨 tuple 时「数值上包含」会骗人（见模块头「同段折叠」）；
 *  3. `b` 必须严格大于 `a`（相等就吞掉自己了）。
 *
 * 入参必须按 `floor` 升序：折叠只看**已产出结果的最后一条**，乱序会留下冗余条款
 * （不是错，但会让声明面变长）。调用方 {@link peerRange} 负责排序。
 */
function foldClauses(clauses: ReadonlyArray<{ floor: string; ceiling: string }>): string[] {
  const out: string[] = [];
  for (const clause of clauses) {
    const previous = out.at(-1);
    const parts = previous === undefined ? null : /^>=(\S+) <(\S+)$/.exec(previous);
    const inside = parts !== null
      && parts[2] === clause.ceiling
      && tupleOf(parts[1]) === tupleOf(clause.floor)
      && compareVersions(clause.floor, parts[1]) > 0;
    if (inside) continue;
    out.push(`>=${clause.floor} <${clause.ceiling}`);
  }
  return out;
}

/** 台账按 `floor` 升序排好后的 `{floor, ceiling}` 列表（peer 与 engines 共用的中间态）。 */
function generationClauses(): Array<{ floor: string; ceiling: string }> {
  return KERNEL_GENERATIONS
    .map((generation) => ({ floor: generation.id, ceiling: segmentCeiling(tupleOf(generation.id)) }))
    .sort((a, b) => compareVersions(a.floor, b.floor));
}

/**
 * 6 枚 kernel-scoped peer 应当取到的范围串。
 *
 * 形状：**每个版本段一条**，段内同 tuple 的多代折叠到该段最早的下界上。
 * 折叠只去掉同段内冗余的下界，区间本身不变 ⇒ 可安装面与逐代枚举的并集完全一致。
 */
export function peerRange(): string {
  return foldClauses(generationClauses()).join(' || ');
}

/**
 * `engines.dsh` 应当取到的范围串（**逐 tuple** 上界写法）。
 *
 * 与 peer 侧形状不同是有意的：peer 按段收口是为了让声明面短，engines 按 tuple 收口
 * 是为了让「哪一段放行到哪一代」逐段可读——内核 0.2.1 起**单独**读 `engines.dsh`
 * 判准入，那一行就是准入口径的正文。
 *
 * 下界 = 该 tuple 里**最早已验证**的那一代；上界 = 该段上界（含 `ceiling` 声明）。
 */
export function enginesDshRange(): string {
  const floors = new Map<string, string>();
  for (const generation of KERNEL_GENERATIONS) {
    const base = tupleOf(generation.id);
    const held = floors.get(base);
    if (held === undefined || compareVersions(generation.id, held) < 0) floors.set(base, generation.id);
  }
  return [...floors.entries()]
    .sort((a, b) => compareVersions(`${a[0]}-0`, `${b[0]}-0`))
    .map(([base, floor]) => `>=${floor} <${segmentCeiling(base)}`)
    .join(' || ');
}

/**
 * 包住 `version` 的那条条款（`>=floor <ceiling`）；没有则 `undefined`。
 *
 * 用途是「某一代到底被哪条声明覆盖」这种问法——台账里原先手写的 `peerRange` 字段
 * 回答的就是它，如今由推导给出，于是不必再手抄一份（#254 第 3 条：两侧不同源）。
 */
export function coveringClause(version: string): { floor: string; ceiling: string } | undefined {
  let found: { floor: string; ceiling: string } | undefined;
  for (const clause of foldClauses(generationClauses())) {
    const matched = /^>=(\S+) <(\S+)$/.exec(clause);
    if (matched === null) continue;
    const [, floor, ceiling] = matched as unknown as [string, string, string];
    // 不在这里 early-return：条款按 floor 升序，**最后一条**命中的才是下界最高的那条。
    // 早返回会把 `0.4.0-alpha.1` 报成「被 `>=0.3.0-rc.1 <0.5.0-0` 覆盖」——数值上没错，
    // 但读者要的是「它自己那条」。
    if (compareVersions(version, floor) >= 0 && compareVersions(version, ceiling) < 0) {
      found = { floor, ceiling };
    }
  }
  return found;
}

/** 由代次表推导出的整份声明面。`sync-declaration.ts` 与闸脚本都读它。 */
export function declaredSurface(): { enginesDsh: string; peerRange: string; peers: ReadonlyArray<{ name: string; range: string }> } {
  const range = peerRange();
  return {
    enginesDsh: enginesDshRange(),
    peerRange: range,
    peers: KERNEL_PEER_PACKAGES.map((name) => ({ name, range })),
  };
}