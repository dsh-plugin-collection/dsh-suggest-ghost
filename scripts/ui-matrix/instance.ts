#!/usr/bin/env node
/**
 * UI 矩阵的**逐代沙箱引导**：dev-sandbox 建 home → prune-bundles 裁到被测树 →
 * 注入模型路由 → 起实例 → 等日志里的 `dsh web:` URL+token（取**最后一条**）。
 *
 * ## 与 dsh-later 的 scripts/ui-matrix/instance.ts 的关系
 *
 * 形状照搬（sibling 仓那份是模板），实现不同：dsh-later 从 `~/dsh-versions` 软链
 * node_modules 自建 profile；本仓已有 `scripts/dev-sandbox.ts`（从 live profile 裁组合）
 * 与 `scripts/cross-kernel/prune-bundles.ts`（裁到被测树解析得到的 bundle），这里只做
 * **编排**，不重写它们。
 *
 * ## 编进代码的四个历史坑（FINDINGS 编号）
 *
 * ① **模型路由的 provider 块要同时存在于两处**（§30.4 / §32.4 第 3 条）：
 *    `llm-pi-ai` 条目的 `config.providers` 里要有 `qwen4-local` 块（声明方），
 *    `suggest-ghost` 条目的 `config.provider` 要指着它（引用方）。活宿主 12-17 之后
 *    把 qwen4-local 从 providers 里删过、prune 又裁过 provider 宿主包 ⇒ 首跑
 *    `no adapter registered for provider "qwen4-local"`。`injectModelRouting()`
 *    两侧都查、缺哪侧补哪侧，并把「引用了但没声明」的其它 provider 也报出来。
 * ② **chrome 不硬编码 revision**（§32.4 第 2 条）：浏览器一律走
 *    `scripts/lib/chrome-bin.ts` 的解析口（capture.ts 用），这里不碰。
 * ③ **gui-round 的 submit 读数不进判据**（§29.4 第 2 条）：本文件不管判据，
 *    但 run.ts 读 verdict 时只取 `steps.ghost` / `steps.settingsCard` / `verdict`，
 *    submit 读数只随 matrix.json 留痕。
 * ④ **URL 取日志最后一条**：日志是追加写的，一次矩阵运行里同一 home 可能先后
 *    起过两个实例（dev-sandbox 的首启 + 本文件的正式启），旧 URL 的端口可能已被
 *    回收；token 含 `-` `_`，截断会得到 401 而 401 页渲染正常、长得像成功。
 *    ⇒ `prepareInstance()` 只在**本次启动新增的日志行**里取匹配，且取**最后一条**。
 *
 * @module dsh-suggest-ghost/scripts/ui-matrix/instance
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync,
  realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** 版本树根（`~/dsh-versions/<代次>`），与 verify:kernels 同一路径。 */
export const DEFAULT_VERSIONS_ROOT = join(homedir(), 'dsh-versions');

/** 建议格用的模型路由：provider 名与模型 id（与活宿主 suggest-ghost 条目一致）。 */
export const QWEN4_PROVIDER = 'qwen4-local';
export const QWEN4_MODEL = 'qwen4-35b-a3b-uncensored';

/**
 * 要注入 `llm-pi-ai.providers` 的 provider 块（YAML，6 空格起 indent）。
 *
 * 字节来源：`~/dsh-sbx-suggest-ghost/profiles/web/cordis.patch.yml` 里跑通过的那份
 * （§30.4 的处置原文）。baseURL 指 8443 的 qwen4-proxy——**活宿主**在跑的那个代理进程
 * （实测与 web GUI 同进程），沙箱不自己起代理，只借它；所以 8443 不在线时
 * `prepareInstance` 会先报「代理不在线」，而不是让一轮模型调用超时成假红。
 * key 是 strata `--access lan` 的鉴权头（`strata launch --show-key` 的输出），
 * 过期表现为 AUTH 失败（§29.4 第 1 条的排查路径）。
 */
export const QWEN4_LOCAL_PROVIDER_BLOCK = `      qwen4-local:
        displayName: Qwen4-35B-A3B (本地无审查)
        api: openai-completions
        baseURL: http://127.0.0.1:8443/v1
        # pi-ai 要求 apiKey 或 authorization 头其一; Strata 用 --access lan 需鉴权,
        # 这里是 strata launch --show-key 给出的真实 key
        headers:
          Authorization: Bearer sk-strata-C72ISQNtVP7wVw1OQaWS7NSbn0E46VUD
        compat:
          thinkingFormat: deepseek
          requiresReasoningContentOnAssistantMessages: true
        models:
          - id: ${QWEN4_MODEL}
            name: Qwen4-35B-A3B 无审查 (本地双4090)
            contextWindow: 262144
            maxTokens: 32768
            input:
              - text
              - image
            # DSH 7 档 -> Strata 4 档(off|low|high|xhigh); 未声明的档位会被钉为不支持
            # Strata 默认 high, 所以 off 必须显式发值, 不能留空
            reasoningEfforts:
              off: off
              minimal: low
              low: low
              medium: high
              high: high
              xhigh: xhigh
              max: xhigh
`;

/** {@link PrepareInstanceOptions}。 */
export interface PrepareInstanceOptions {
  /** 代次名（也是 `~/dsh-versions/<v>` 的目录名）。 */
  version: string;
  /** 插件仓根（dev-sandbox / prune-bundles / gui-round 都从它取脚本）。 */
  pluginDir: string;
  /** 矩阵产物目录；实例 home 落在 `<outDir>/instances/<version>`。 */
  outDir: string;
  /** 版本树根，默认 `~/dsh-versions`。 */
  versionsRoot?: string;
  /** 进度回调（run.ts 打读数用）。 */
  log?: (message: string) => void;
}

/** {@link prepareInstance} 的产出。 */
export interface InstanceInfo {
  version: string;
  /** 实例 DSH_HOME。 */
  home: string;
  /** 被测代次树。 */
  tree: string;
  /** 本次启动的 web URL（含 token，**最后一条** `dsh web:` 行）。 */
  url: string;
  port: number;
  token: string;
  /** 正式实例的 pid。 */
  pid: number;
  /** 日志（追加写；dev-sandbox 首启与正式启共用一个文件）。 */
  logFile: string;
  /** 模型路由注入读数。 */
  routing: RoutingReport;
}

/** `injectModelRouting` 的读数。 */
export interface RoutingReport {
  /** 是否补了 qwen4-local provider 块（声明方）。 */
  providerInjected: boolean;
  /** suggest-ghost / agent-default-model 的引用方是否被改写过（provider/model 不成对时）。 */
  referenceFixed: boolean;
  /** patch 里全部 `provider: X` 引用值。 */
  references: string[];
  /** `llm-pi-ai.providers` 里声明了的键。 */
  declared: string[];
  /** 引用了但没声明的（除 qwen4-local 外只报不修——修它要猜语义）。 */
  undeclared: string[];
}

/** 版本树名清单（`~/dsh-versions` 下看起来像代次的目录）。 */
export function listVersionTrees(versionsRoot: string = DEFAULT_VERSIONS_ROOT): string[] {
  try {
    return readdirSync(versionsRoot).filter((name) => /^\d+\.\d+\.\d+/.test(name)).sort();
  } catch {
    return [];
  }
}

/** 按 DSH_HOME 反查进程（与 dev-sandbox 的 `pidsOfHome` 同口径）。 */
export function pidsOfHome(home: string): Array<{ pid: number; cmd: string }> {
  let pids: string[] = [];
  try { pids = readdirSync('/proc').filter((n) => /^\d+$/.test(n)); } catch { return []; }
  const out: Array<{ pid: number; cmd: string }> = [];
  for (const n of pids) {
    let env = '';
    try { env = readFileSync(`/proc/${n}/environ`, 'utf8'); } catch { continue; }
    if (!env.split('\0').includes(`DSH_HOME=${home}`)) continue;
    let cmd = '';
    try { cmd = readFileSync(`/proc/${n}/cmdline`, 'utf8').replace(/\0/g, ' ').trim(); } catch { continue; }
    out.push({ pid: Number(n), cmd });
  }
  return out;
}

/** 停掉一个 home 名下的全部进程（SIGTERM → 宽限 → SIGKILL）。 */
export function killHomeProcesses(home: string, graceMs = 6000): boolean {
  const procs = pidsOfHome(home);
  if (procs.length === 0) return false;
  for (const p of procs) { try { process.kill(p.pid, 'SIGTERM'); } catch { /* 已退 */ } }
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline && pidsOfHome(home).length > 0) {
    const t0 = Date.now();
    while (Date.now() - t0 < 300) { /* 忙等：本函数只在矩阵驱动里用 */ }
  }
  for (const p of pidsOfHome(home)) { try { process.kill(p.pid, 'SIGKILL'); } catch { /* 已退 */ } }
  return true;
}

/** 一个顶层 patch 条目的行区间（`- id:` 起，下一个 `- id:` 前）。 */
interface EntryRange { id: string; from: number; to: number; }

function topLevelEntries(lines: readonly string[]): EntryRange[] {
  const starts: number[] = [];
  lines.forEach((line, i) => { if (/^- id:\s*\S+/.test(line)) starts.push(i); });
  return starts.map((from, idx) => ({
    id: lines[from].match(/^- id:\s*(\S+)/)?.[1] ?? '',
    from,
    to: idx + 1 < starts.length ? starts[idx + 1] : lines.length,
  }));
}

/**
 * `llm-pi-ai` 条目里 `providers:` 块的扫描结果：块首行号、缩进、已声明的键、块尾。
 * 声明方与引用方核对共用这一份口径（§32.4 第 3 条：两边要一起看）。
 */
interface ProvidersScan { at: number; indent: number; keys: string[]; end: number; }

function scanProviders(lines: readonly string[], entry: EntryRange): ProvidersScan {
  let at = -1;
  let indent = 0;
  for (let i = entry.from; i < entry.to; i += 1) {
    const m = /^(\s*)providers:\s*$/.exec(lines[i]);
    if (m !== null) { at = i; indent = m[1].length; break; }
  }
  if (at < 0) throw new Error('llm-pi-ai 条目里没有 providers: 块');
  const keyIndent = indent + 2;
  const keys: string[] = [];
  let end = entry.to;
  for (let i = at + 1; i < entry.to; i += 1) {
    const line = lines[i];
    if (line.trim() === '') continue;
    const lineIndent = line.length - line.trimStart().length;
    if (lineIndent <= indent) { end = i; break; }
    const m = new RegExp(`^\\s{${keyIndent}}([A-Za-z0-9_-]+):`).exec(line);
    if (m !== null) keys.push(m[1]);
  }
  return { at, indent, keys, end };
}

/**
 * 把模型路由钉到「被测树 + 当下活宿主」两边核对过的 qwen4-local 上（坑①）。
 *
 * 做三件事，全部就地改 `<home>/profiles/web/cordis.patch.yml`：
 *  1. `llm-pi-ai` 条目的 `providers` 里没有 `qwen4-local` 块 ⇒ 补上（声明方）；
 *  2. `suggest-ghost` 与 `agent-default-model` 条目的 `config.provider` /
 *     `config.model` 不是 qwen4-local / qwen4-35b-a3b-uncensored ⇒ 改写（引用方）。
 *     后者钉的是**会话默认模型**：不钉的话新会话选择器空着（「请选择模型」），
 *     回车与发送钮都空转 ⇒ 没有回合 ⇒ 没有幽灵（2026-12-31 实测）。
 *     只在易失键（`_ops` / `_push` 等下划线开头）之前找——那些多行标量里也可能
 *     出现 `provider:` 字样，整段找会找进 JSON 里。
 *  3. 把全 patch 的 `provider:` 引用与声明清单都读出来，「引用了但没声明」的
 *     记进报告（qwen4-local 之外只报不修：修它要猜语义，比如 dsh-opendesign-go）。
 *
 * @param {string} home - 实例 DSH_HOME。
 * @returns {RoutingReport}
 */
export function injectModelRouting(home: string): RoutingReport {
  const patchPath = join(home, 'profiles', 'web', 'cordis.patch.yml');
  const lines = readFileSync(patchPath, 'utf8').split('\n');
  const entries = topLevelEntries(lines);
  const llm = entries.find((e) => e.id === 'llm-pi-ai');
  if (llm === undefined) throw new Error(`沙箱 patch 里没有 llm-pi-ai 条目：${patchPath}（prune-bundles 的白名单被改过？）`);
  const scan0 = scanProviders(lines, llm);

  let providerInjected = false;
  if (!scan0.keys.includes(QWEN4_PROVIDER)) {
    lines.splice(scan0.at + 1, 0, ...QWEN4_LOCAL_PROVIDER_BLOCK.replace(/\n$/, '').split('\n'));
    providerInjected = true;
  }

  // ── 引用方：把两个条目的 provider/model 钉到 qwen4-local ──────────────────
  //
  // 为什么连 `agent-default-model` 一起钉（2026-12-31 实测）：活宿主 12-30 之后把
  // 它的默认模型改成了 qoder-route/dfmodel，沙箱继承下来 ⇒ 新会话的模型选择器是
  // 「请选择模型」⇒ 回车与发送钮都空转（gui-round 的 submit 读数 `neither`、
  // `draftLeft` 原样）⇒ 没有回合 ⇒ 没有幽灵。12-30 那轮 PASS 的截图里选择器钉着
  // 「Qwen4-35B-A3B 无审查 (本地双4090)」——那就是当时人工钉过的痕迹，现在钉进代码。
  //
  // 注入可能已让行号位移 ⇒ 每次重扫条目。
  let referenceFixed = false;
  const pinEntry = (entryId: string): void => {
    const entries2 = topLevelEntries(lines);
    const entry = entries2.find((e) => e.id === entryId)
      ?? entries2.find((e) => {
        for (let i = e.from; i < e.to; i += 1) {
          if (new RegExp(`^\\s+name:\\s*'?${entryId}'?\\s*$`).test(lines[i])) return true;
        }
        return false;
      });
    if (entry === undefined) throw new Error(`沙箱 patch 里没有 ${entryId} 条目：${patchPath}`);
    // 易失键（`_ops`/`_push`）之前的区域才是 config 的普通键；再往后是多行标量。
    let regionEnd = entry.to;
    for (let i = entry.from; i < entry.to; i += 1) {
      if (/^\s{4}_/.test(lines[i])) { regionEnd = i; break; }
    }
    const fixKey = (key: string, want: string): void => {
      for (let i = entry.from; i < regionEnd; i += 1) {
        const m = new RegExp(`^(\\s*)${key}:\\s*(\\S.*)?$`).exec(lines[i]);
        if (m === null) continue;
        const value = (m[2] ?? '').trim().replace(/^['"]|['"]$/g, '');
        if (value !== want) { lines[i] = `${m[1]}${key}: ${want}`; referenceFixed = true; }
        return;
      }
      for (let i = entry.from; i < regionEnd; i += 1) {
        if (/^\s*config:\s*$/.test(lines[i])) {
          lines.splice(i + 1, 0, `    ${key}: ${want}`);
          referenceFixed = true;
          regionEnd += 1;
          return;
        }
      }
      throw new Error(`${entryId} 条目里找不到 config: 来挂 ${key}`);
    };
    fixKey('provider', QWEN4_PROVIDER);
    fixKey('model', QWEN4_MODEL);
  };
  pinEntry('suggest-ghost');
  pinEntry('agent-default-model');

  // ── 引用 vs 声明的全量核对（§32.4 第 3 条）────────────────────────────────
  const entries3 = topLevelEntries(lines);
  const llm3 = entries3.find((e) => e.id === 'llm-pi-ai');
  if (llm3 === undefined) throw new Error('重扫后 llm-pi-ai 条目不见了（不可能，但别猜）');
  const declared = scanProviders(lines, llm3).keys;
  const references: string[] = [];
  for (const line of lines) {
    const m = /^\s+provider:\s*['"]?([A-Za-z0-9_.-]+)['"]?\s*$/.exec(line);
    if (m !== null && !references.includes(m[1])) references.push(m[1]);
  }
  const declaredSet = new Set(declared);
  const undeclared = references.filter((r) => !declaredSet.has(r));
  writeFileSync(patchPath, `${lines.join('\n')}\n`);
  return { providerInjected, referenceFixed, references, declared, undeclared };
}

/** 8443 上的 qwen4-proxy 在不在线（活宿主的进程；沙箱只借不养）。 */
export async function checkQwenProxy(timeoutMs = 4000): Promise<boolean> {
  try {
    const res = await fetch('http://127.0.0.1:8443/v1/models', { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * 逐代准备实例（幂等：home 整个重建）。
 *
 * 流程：杀残留 → dev-sandbox 建 home（顺带首启，老树会起不来，不要紧）→
 * prune-bundles 裁 bundle/patch → 注入模型路由 → 杀首启 → 正式启 → 等 URL。
 *
 * @param {PrepareInstanceOptions} options
 * @returns {Promise<InstanceInfo>}
 */
export async function prepareInstance(options: PrepareInstanceOptions): Promise<InstanceInfo> {
  const { version, pluginDir, outDir } = options;
  const versionsRoot = options.versionsRoot ?? DEFAULT_VERSIONS_ROOT;
  const say = options.log ?? (() => {});
  const tree = join(versionsRoot, version);
  if (!existsSync(join(tree, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))) {
    const known = listVersionTrees(versionsRoot);
    throw new Error(`版本树不存在或不完整：${tree}（已装：${known.join(', ') || '无'}）`);
  }
  const home = join(outDir, 'instances', version);
  mkdirSync(join(home, 'logs'), { recursive: true });
  say(`建沙箱 ${home}`);

  // ① 上一轮矩阵可能留着 detached 进程（rm 目录带不走）⇒ 先按 DSH_HOME 杀。
  killHomeProcesses(home);

  // ② dev-sandbox 建 home（live profile → 副本 + 插件实体目录 + 凭据）并首启。
  //    首启在老树上有两种死法都正常：bundle 解析硬失败（§13.2 第 3 条）或
  //    `.bin/dsh` 是 sh 包装（§13.2 第 2 条）⇒ --bin 直接给 JS 入口绕开后者。
  //    dev-sandbox 等不到 URL 也会 exit 0（45s deadline），所以它的退出码只挡「脚本自己炸」。
  //
  //    `--rewrite 'port: 8443=port: 9343'` 是必须的：live patch 里的 qwen4-proxy
  //    条目声明了 `port: 8443`，而活宿主正占着它 ⇒ dev-sandbox 的端口占用检查
  //    直接 die（2026-12-31 实测）。改到的 9343 无所谓真不真——prune-bundles 随后
  //    就把 qwen4-proxy 条目整个裁掉（@local 包在被测树里解析不到），代理是借活宿主的。
  const jsBin = join(tree, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
  const binForSandbox = existsSync(jsBin) ? jsBin : join(tree, 'node_modules', '.bin', 'dsh');
  const sbx = spawnSync(process.execPath, ['--experimental-strip-types', join(pluginDir, 'scripts', 'dev-sandbox.ts'),
    '--home', home, '--bin', binForSandbox, '--live-nm', join(tree, 'node_modules'),
    '--rewrite', 'port: 8443=port: 9343'],
  { cwd: pluginDir, encoding: 'utf8', timeout: 240_000 });
  if (sbx.status !== 0) {
    throw new Error(`dev-sandbox 失败（exit ${sbx.status}）：\n${tail(sbx.stdout)}\n${tail(sbx.stderr)}`);
  }

  // ③ prune-bundles：bundle 与 patch 条目都裁到被测树解析得到的（幂等）。
  const prune = spawnSync(process.execPath, ['--experimental-strip-types', join(pluginDir, 'scripts', 'cross-kernel', 'prune-bundles.ts'),
    '--home', home, '--tree', tree],
  { cwd: pluginDir, encoding: 'utf8', timeout: 120_000 });
  if (prune.status !== 0) {
    throw new Error(`prune-bundles 失败（exit ${prune.status}）：\n${tail(prune.stdout)}\n${tail(prune.stderr)}`);
  }

  // ④ 模型路由（坑①）：声明方与引用方一起钉。
  const routing = injectModelRouting(home);
  say(`模型路由：注入=${routing.providerInjected ? '是' : '否（已存在）'} 改引用=${routing.referenceFixed ? '是' : '否'} 未声明引用=${routing.undeclared.join(',') || '无'}`);

  // ⑤ 8443 代理体检：不在线就别起了——模型调用会全败，长得像「这代次不出幽灵」。
  if (!(await checkQwenProxy())) {
    throw new Error('127.0.0.1:8443 的 qwen4-proxy 不在线（活宿主要先跑着；沙箱只借它的代理）');
  }

  // ⑥ 杀首启（可能活着占着端口，也可能早死了），正式启。
  killHomeProcesses(home);
  const logFile = join(home, 'logs', 'sbx.log');
  const fd = openSync(logFile, 'a');
  const markLines = readFileSync(logFile, 'utf8').split('\n').length;
  const spec = launcherSpec(tree);
  const child = spawn(spec.cmd, [...spec.args, '--profile', 'web', '--port', '0', '--no-open'], {
    env: { ...process.env, DSH_HOME: home },
    cwd: home,
    detached: true,
    stdio: ['ignore', fd, fd],
  });
  child.unref();
  try { closeSync(fd); } catch { /* 子进程自持 */ }
  writeFileSync(join(home, 'ui-matrix.pid'), `${child.pid}\n`);

  // ⑦ 等 URL：只认**本次新增日志行**里的匹配，且取最后一条（坑④）。
  const deadline = Date.now() + 120_000;
  let info: { port: number; token: string } | null = null;
  while (Date.now() < deadline) {
    const text = readFileSync(logFile, 'utf8');
    const fresh = text.split('\n').slice(markLines).join('\n');
    const all = [...fresh.matchAll(/dsh web: http:\/\/127\.0\.0\.1:(\d+)\/\?token=([\w-]+)/g)];
    if (all.length > 0) {
      const last = all[all.length - 1];
      info = { port: Number(last[1]), token: last[2] };
      break;
    }
    let alive = true;
    try { process.kill(child.pid, 0); } catch { alive = false; }
    if (!alive) throw new Error(`实例没起来就退了（pid=${child.pid}）。日志尾：\n${tail(text)}`);
    await sleep(1500);
  }
  if (info === null) throw new Error(`等了 120s 没有新的 dsh web URL。日志尾：\n${tail(readFileSync(logFile, 'utf8'))}`);
  say(`实例在听 127.0.0.1:${info.port}（pid=${child.pid}）`);
  return {
    version, home, tree,
    url: `http://127.0.0.1:${info.port}/?token=${info.token}`,
    port: info.port, token: info.token, pid: child.pid, logFile, routing,
  };
}

/** 选启动器：JS 入口优先；否则按 `.bin/dsh` 的形状分类（与 dsh-later 的 classifyLauncher 同口径）。 */
export function launcherSpec(tree: string): { cmd: string; args: string[] } {
  const jsEntry = join(tree, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
  if (existsSync(jsEntry)) return { cmd: process.execPath, args: [jsEntry] };
  const bin = join(tree, 'node_modules', '.bin', 'dsh');
  if (!existsSync(bin)) throw new Error(`找不到启动器：${bin}`);
  if (lstatSync(bin).isSymbolicLink()) return { cmd: process.execPath, args: [realpathSync(bin)] };
  const head = readFileSync(bin, 'utf8').slice(0, 120);
  if (head.startsWith('#!') && !head.startsWith('#!/usr/bin/env node')) return { cmd: bin, args: [] };
  return { cmd: process.execPath, args: [bin] };
}

/** 停实例：清 pidfile，再按 DSH_HOME 反查杀干净（两条路都走，pidfile 可能过期）。 */
export function stopInstance(home: string): void {
  for (const name of ['ui-matrix.pid', 'sbx.pid']) {
    try { rmSync(join(home, name), { force: true }); } catch { /* noop */ }
  }
  killHomeProcesses(home);
}

function tail(s: string | undefined, n = 12): string {
  const lines = String(s ?? '').split('\n').filter((l) => l.trim() !== '');
  return lines.slice(-n).join('\n');
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}