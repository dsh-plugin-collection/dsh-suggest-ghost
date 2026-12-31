#!/usr/bin/env node
/**
 * 单代次 UI 面的**截图与 console 采集**：设置卡一张图 + 一整段 console 账目。
 *
 * 幽灵面那一张（`<version>-ghost.png`）不归这里——`gui-round.ts` 跑真问题回合时
 * 顺手截（composer 区域外扩），run.ts 只负责把路径收进 matrix.json。本文件补的是
 * 另一半：**设置卡**（client 两个 inject 在该代次真的可用的证据）与**控制台错误**
 * （rowVerdict 的第三条判据，带已知噪声白名单）。
 *
 * ## 与 gui-round 的分工（聚合而不重写）
 *
 * gui-round 是单代次驱动器：弹窗 → 工作区 → 新会话 → 真问题 → 轮询 overlay →
 * 截图 → 设置卡读数 → verdict JSON。它把 chrome 用完就杀。本文件是**第二个观察者**：
 * 同一个实例（dsh web 还活着）、自己的 chrome、自己的 CDP 会话，打开设置面截图、
 * 收 console。两边的读数在 run.ts 的 rowVerdict 里汇合。
 *
 * chrome 可执行文件走 `scripts/lib/chrome-bin.ts` 的解析口（§32.4 第 2 条 / §33：
 * 缓存按 revision 命名，硬编码会随 playwright 升级断掉）。CDP 走 Node 自带
 * WebSocket（gui-round 同款零依赖路线），不引 playwright。
 *
 * @module dsh-suggest-ghost/scripts/ui-matrix/capture
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { resolveChromeBin } from '../lib/chrome-bin.ts';

/** {@link captureSurfaces} 的输入。 */
export interface CaptureOptions {
  /** 实例的 web URL（**含 token**——截断的 token 会得到渲染正常的 401 页）。 */
  url: string;
  /** 截图目录。 */
  outDir: string;
  /** 代次名（用于文件名）。 */
  version: string;
  /** 视口宽（默认 1440，与 gui-round 的 Emulation 同口径）。 */
  width?: number;
  /** 视口高（默认 1000）。 */
  height?: number;
}

/** {@link captureSurfaces} 的结论。 */
export interface CaptureResult {
  /** 设置卡截图路径。 */
  settingsShot: string;
  /** 设置卡里出现了本插件的卡面（body 文本命中插件名/幽灵字样）。 */
  cardSeen: boolean;
  /** cardSeen 是怎么看见的：nav / search / expand / null（留痕，不进判据）。 */
  cardVia: string | null;
  /** 控制台 error（含 pageerror/exception）。 */
  errors: string[];
  /** 控制台 warning。 */
  warns: string[];
  /** 控制台全部消息条数（含 info/log——进 matrix.json 当读数，不进判据）。 */
  consoleTotal: number;
}

interface ConsoleEvent { kind: string; text: string; }

/**
 * 采一个代次的设置面证据。
 *
 * @param {CaptureOptions} options
 * @returns {Promise<CaptureResult>}
 */
export async function captureSurfaces(options: CaptureOptions): Promise<CaptureResult> {
  const { url, outDir, version } = options;
  const width = options.width ?? 1440;
  const height = options.height ?? 1000;
  mkdirSync(outDir, { recursive: true });

  // ── chrome（解析口，不硬编码 revision）────────────────────────────────────
  const chrome = resolveChromeBin();
  const dir = join(tmpdir(), `uim-cap-${version}-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  const proc = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu',
    '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', 'about:blank'],
  { stdio: ['ignore', 'ignore', 'ignore'] });
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  for (let k = 0; k < 100 && !existsSync(join(dir, 'DevToolsActivePort')); k += 1) await sleep(150);
  const cdpPort = readFileSync(join(dir, 'DevToolsActivePort'), 'utf8').split('\n')[0].trim();
  const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json() as Array<{ type: string; webSocketDebuggerUrl: string }>;
  const pageTarget = list.find((t) => t.type === 'page');
  if (pageTarget === undefined) throw new Error('chrome 里没有 page target');
  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

  let mid = 0;
  const pending = new Map<number, { res: (v: never) => void; rej: (e: Error) => void }>();
  const events: ConsoleEvent[] = [];
  ws.onmessage = (ev: MessageEvent) => {
    const msg = JSON.parse(String(ev.data)) as {
      id?: number;
      method?: string;
      params?: Record<string, unknown>;
      error?: unknown;
      result?: unknown;
    };
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id)!;
      pending.delete(msg.id);
      if (msg.error !== undefined) rej(new Error(JSON.stringify(msg.error)));
      else res(msg.result as never);
      return;
    }
    if (msg.method === 'Runtime.consoleAPICalled') {
      const params = msg.params as { type?: string; args?: Array<Record<string, unknown>> };
      const text = (params.args ?? []).map((a) => (a == null ? '' : (a.value !== undefined ? String(a.value) : String(a.description ?? a.unserializableValue ?? '')))).join(' ').slice(0, 300);
      events.push({ kind: params.type ?? 'log', text });
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const params = msg.params as { exceptionDetails?: { exception?: { description?: string }; text?: string } };
      const d = params.exceptionDetails ?? {};
      events.push({ kind: 'exception', text: String(d.exception?.description ?? d.text ?? '').slice(0, 300) });
    }
  };
  const send = (method: string, params: Record<string, unknown> = {}): Promise<never> => new Promise((res, rej) => {
    const n = ++mid;
    pending.set(n, { res, rej });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const evaluate = async (expression: string): Promise<unknown> => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }) as {
      result?: { value?: unknown };
      exceptionDetails?: { exception?: { description?: string } };
    };
    if (r.exceptionDetails !== undefined) {
      return { pageError: String(r.exceptionDetails.exception?.description ?? JSON.stringify(r.exceptionDetails)).slice(0, 300) };
    }
    return r.result?.value;
  };

  const result: CaptureResult = {
    settingsShot: join(outDir, `${version}-settings.png`),
    cardSeen: false,
    cardVia: null,
    errors: [],
    warns: [],
    consoleTotal: 0,
  };
  try {
    await send('Runtime.enable');
    await send('Page.enable');
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url });
    await evaluate(`(async () => { const t0 = Date.now(); while (document.readyState !== 'complete' && Date.now() - t0 < 25000) await new Promise((r) => setTimeout(r, 120)); return document.readyState; })()`);
    await sleep(3000);

    // ── 首启弹窗（与 gui-round 的 dismiss 同口径；标签表照抄，中英都认）──────
    await evaluate(`(async () => {
      const qa = (s) => [...document.querySelectorAll(s)];
      const name = (n) => ((n.textContent || '') + ' ' + (n.getAttribute('aria-label') ?? '') + ' ' + (n.title ?? '')).trim();
      const labels = ['保留当前显示', '暂不开启', '以后再说', '知道了', '不用了', '保留原样',
        'Continue', 'Got it', '暂不启用', '继续', '同意', '我已阅读'];
      for (let k = 0; k < 10; k += 1) {
        let hit = false;
        for (const d of qa('[role=dialog]')) {
          if (/选择工作区目录|添加工作区|选择工作区|workspace director|Choose workspace|Select workspace/i.test(d.textContent ?? '')) continue;
          const bs = [...d.querySelectorAll('button')];
          const b = bs.find((x) => labels.some((L) => name(x).includes(L)))
            ?? bs.find((x) => name(x).includes('关闭') || name(x) === '×');
          if (b !== undefined) { b.click(); hit = true; await new Promise((r) => setTimeout(r, 220)); }
        }
        for (const d of qa('dialog[open]')) {
          const b = [...d.querySelectorAll('button')].find((x) => labels.some((L) => name(x).includes(L)))
            ?? d.querySelector('button[aria-label="Close"], button[aria-label="关闭"]');
          if (b !== undefined) { b.click(); hit = true; await new Promise((r) => setTimeout(r, 220)); }
        }
        if (!hit) break;
      }
      return true;
    })()`);

    // ── 设置面：优先插件导航项，退到 Settings（gui-round 的 settingsCard 同口径）──
    //
    // 三代插件页三种形状（2026-12-31 实测）：0.3 线是整页内联列表（正文判读直接命中）；
    // 0.4 线是「已安装列表 + 详情 pane」，本插件的卡收在「展开其余 N 项」里，正文判读
    // 会误判 false ⇒ 这里补两条路：① 搜索框过滤后点行；② 展开其余项后再判。
    const nav = await evaluate(`(async () => {
      const norm = (n) => ((n.textContent || '') + ' ' + (n.getAttribute?.('aria-label') ?? '') + ' ' + (n.title ?? '')).trim();
      const hit = () => /dsh-suggest-ghost|幽灵|补全建议|Suggest Ghost/i.test(document.body?.innerText ?? '');
      const waitHit = async (ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (hit()) return true; await new Promise((r) => setTimeout(r, 300)); } return false; };
      const navCands = [...document.querySelectorAll('[aria-label], button, a, [role=button], [role=menuitem]')]
        .filter((n) => n.offsetParent !== null);
      const labelOf = (n) => ((n.getAttribute?.('aria-label') ?? '').trim() || (n.textContent || '').trim());
      const isPlugins = (n) => /^(插件|Plugins|Plugin settings)$/i.test(labelOf(n));
      const isSettings = (n) => /^(设置|Settings|Preferences)$/i.test(labelOf(n));
      const exact = navCands.find(isPlugins) ?? null;
      const fallback = navCands.find(isSettings) ?? null;
      const loose = [...document.querySelectorAll('button, a, [role=button], [role=menuitem], [aria-label], li')]
        .map((n) => ({ n, t: norm(n) }))
        .find((r) => /插件|Plugins/i.test(r.t) && r.t.length <= 24 && r.n.offsetParent !== null);
      const target = exact ?? loose?.n ?? fallback;
      if (target == null) return { found: false };
      target.click();
      if (await waitHit(6000)) return { found: true, cardSeen: true, via: 'nav' };
      // ① 搜索框过滤（0.4 线：placeholder「搜索插件名称」；React 受控 ⇒ 走原生 setter）
      const box = [...document.querySelectorAll('input')].find((i) => /搜索|search/i.test(i.placeholder ?? '') && i.offsetParent !== null);
      if (box != null) {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(box, 'suggest-ghost');
        box.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 800));
        const row = [...document.querySelectorAll('button, [role=button], li, a')]
          .find((n) => /dsh-suggest-ghost|幽灵/.test(n.textContent ?? '') && n.offsetParent !== null);
        row?.click();
        if (await waitHit(8000)) return { found: true, cardSeen: true, via: 'search' };
      }
      // ② 展开其余项（0.4 线：「展开其余 N 项」）后再判一次
      const more = [...document.querySelectorAll('button, [role=button]')]
        .find((n) => /展开其余|展开更多|Show more/i.test(n.textContent ?? '') && n.offsetParent !== null);
      more?.click();
      if (await waitHit(6000)) return { found: true, cardSeen: true, via: 'expand' };
      return { found: true, cardSeen: false };
    })()`);
    result.cardSeen = (nav as { cardSeen?: boolean } | null)?.cardSeen === true;
    result.cardVia = (nav as { via?: string } | null)?.via ?? null;

    const shot = await send('Page.captureScreenshot', { format: 'png' }) as { data: string };
    writeFileSync(result.settingsShot, Buffer.from(shot.data, 'base64'));
  } finally {
    // console 账目在 finally 里结：截图失败也要把错误带回去（失败项也要有读数）。
    for (const e of events) {
      if (e.kind === 'error' || e.kind === 'exception') result.errors.push(e.text);
      else if (e.kind === 'warning') result.warns.push(e.text);
    }
    result.consoleTotal = events.length;
    try { ws.close(); } catch { /* noop */ }
    try { proc.kill('SIGKILL'); } catch { /* noop */ }
    await sleep(700);
    for (let k = 0; k < 6; k += 1) {
      try { rmSync(dir, { recursive: true, force: true }); break; } catch { await sleep(500); }
    }
  }
  return result;
}