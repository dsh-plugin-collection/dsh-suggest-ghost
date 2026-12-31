/**
 * `src/kernel-compat.ts` 的单测：探针格表与 `GENERATION_IDS` 的逐项相等 +
 * 四个探针函数的行为面。
 *
 * 形状闸（kernel-compat-shape-smoke）是六组断言的完整闸；这里把最要紧的
 * 「**每一格都在**：cells 键集与 GENERATION_IDS 逐项相等」与判定函数本身
 * 钉进单测——加一代不补格、加探针不登记，在 `npm run test:unit` 就会红，
 * 不必等形状闸被单独跑到。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import * as compat from '../src/kernel-compat.ts';
import { GENERATION_IDS } from '../scripts/cross-kernel/generations.ts';
import {
  KERNEL_COMPAT_PROBES,
  canRegisterSettingsNamespace,
  modelCatalogFaceOf,
  namespaceRowsOf,
  projectionRegisterMode,
} from '../src/kernel-compat.ts';

describe('能力格表 × GENERATION_IDS（机械联系）', () => {
  it('每个探针的 cells 键集与代次表逐项相等（少一代红、多一代也红）', () => {
    assert.ok(GENERATION_IDS.length > 0, '代次表本身空了？');
    for (const probe of KERNEL_COMPAT_PROBES) {
      const cellKeys = Object.keys(probe.cells);
      assert.deepEqual(
        [...cellKeys].sort(),
        [...GENERATION_IDS].sort(),
        `探针 ${probe.probe} 的格表与 GENERATION_IDS 不逐项相等`,
      );
    }
  });

  it('探针登记与运行时函数导出互为子集（加函数不登记 / 登记没函数都红）', () => {
    const registered = new Set(KERNEL_COMPAT_PROBES.map((p) => p.probe));
    const exported = Object.entries(compat)
      .filter(([, value]) => typeof value === 'function')
      .map(([name]) => name);
    assert.deepEqual([...registered].sort(), [...exported].sort());
  });

  it('格的值合法：variant 在值域里；取证不许空（坐标 / 原因）', () => {
    for (const probe of KERNEL_COMPAT_PROBES) {
      assert.ok(probe.variants.length > 0);
      for (const [id, cell] of Object.entries(probe.cells)) {
        assert.ok(probe.variants.includes(cell.variant), `${probe.probe}@${id} 的 variant 越域`);
        const where = String(cell.where ?? '').trim();
        if (cell.basis === 'measured' || cell.basis === 'documented') {
          assert.match(where, /:[0-9]/, `${probe.probe}@${id} 缺 文件:行 坐标`);
        } else {
          assert.ok(where.length >= 12, `${probe.probe}@${id} 的 undetermined 没写清原因`);
        }
      }
    }
  });

  it('split 探针合起来覆盖每一代，且每代至少一格是决定性判定', () => {
    const splitters = KERNEL_COMPAT_PROBES.filter((p) => p.split);
    for (const id of GENERATION_IDS) {
      const decisive = splitters.some((p) => p.cells[id] !== undefined && p.cells[id].basis !== 'undetermined');
      assert.ok(decisive, `${id} 这一代在 split 探针里没有任何决定性判定`);
    }
  });
});

describe('canRegisterSettingsNamespace（探针 1）', () => {
  it('有 register 函数 ⇒ true；缺 / null / 非函数 ⇒ false', () => {
    assert.equal(canRegisterSettingsNamespace({ register: () => undefined }), true);
    assert.equal(canRegisterSettingsNamespace({ describe: () => [] }), false);
    assert.equal(canRegisterSettingsNamespace(null), false);
    assert.equal(canRegisterSettingsNamespace(undefined), false);
    assert.equal(canRegisterSettingsNamespace({ register: 'nope' }), false);
  });
});

describe('projectionRegisterMode（探针 2：只分类，不据以分支）', () => {
  it('同步 disposer ⇒ sync-disposer', () => {
    const dispose = () => undefined;
    assert.equal(projectionRegisterMode(dispose), 'sync-disposer');
  });

  it('可调用 thenable ⇒ callable-thenable（读 then 不触发副作用）', () => {
    let touched = 0;
    const registration = Object.assign(() => undefined, {
      then: (...args: unknown[]) => { touched += 1; return undefined; },
    });
    assert.equal(projectionRegisterMode(registration), 'callable-thenable');
    assert.equal(touched, 0, '分类不许调用 then');
  });

  it('裸 promise / 其它 ⇒ unknown', () => {
    assert.equal(projectionRegisterMode(Promise.resolve()), 'unknown');
    assert.equal(projectionRegisterMode(42), 'unknown');
    assert.equal(projectionRegisterMode(undefined), 'unknown');
  });
});

describe('namespaceRowsOf（探针 3：三种信封都容忍）', () => {
  it('直接数组原样返回', () => {
    const rows = [{ ns: 'a' }];
    assert.equal(namespaceRowsOf(rows), rows);
  });

  it('{ namespaces: [...] } 拆信封', () => {
    const rows = [{ ns: 'a' }];
    assert.deepEqual(namespaceRowsOf({ namespaces: rows }), rows);
  });

  it('Map 按 keys() 取行', () => {
    assert.deepEqual(namespaceRowsOf(new Map([['a', 1], ['b', 2]])), ['a', 'b']);
  });

  it('读不出来 ⇒ 空数组（不抛）', () => {
    assert.deepEqual(namespaceRowsOf(null), []);
    assert.deepEqual(namespaceRowsOf('nonsense'), []);
    assert.deepEqual(namespaceRowsOf({}), []);
  });
});

describe('modelCatalogFaceOf（探针 4：新面优先、旧面回落、都没有 ⇒ null）', () => {
  it('models.catalog 存在 ⇒ 新面，且 call 绑在 models 上', () => {
    let boundTo: unknown;
    const root = { models: { catalog(this: unknown) { boundTo = this; return Promise.resolve('new'); } } };
    const target = modelCatalogFaceOf(root);
    assert.equal(target?.face, 'remote.models.catalog');
    return target!.call().then((value) => {
      assert.equal(value, 'new');
      assert.equal(boundTo, root.models);
    });
  });

  it('只有 session.modelCatalog ⇒ 旧面', () => {
    const root = { session: { modelCatalog: () => Promise.resolve('old') } };
    const target = modelCatalogFaceOf(root);
    assert.equal(target?.face, 'remote.session.modelCatalog');
  });

  it('两面都在 ⇒ 新面赢（0.2.3-alpha.4 起旧名一个字都没有，但探测不赌这个）', () => {
    const root = {
      models: { catalog: () => 'new' },
      session: { modelCatalog: () => 'old' },
    };
    assert.equal(modelCatalogFaceOf(root)?.face, 'remote.models.catalog');
  });

  it('形状不可信（null / 门控 Proxy 似的空对象）⇒ null，绝不抛', () => {
    assert.equal(modelCatalogFaceOf(null), null);
    assert.equal(modelCatalogFaceOf({}), null);
    assert.equal(modelCatalogFaceOf({ models: { catalog: 'not-a-function' } }), null);
  });
});