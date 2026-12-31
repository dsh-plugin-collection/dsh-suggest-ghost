/**
 * 假 KeyboardEvent 夹具（只给 `keyspec.ts` 的纯判据用）。
 *
 * `keyEventToSpec` / `keyFactsOf` 只读 `key` / `code` / `altKey` / `ctrlKey` /
 * `metaKey` / `shiftKey` 六个字段，不碰 DOM 方法的这条性质是 keyspec 拆出
 * 「零 DOM 纯判据」的全部理由——夹具因此不需要 jsdom，一个结构对象就够。
 * 类型上 `as unknown as KeyboardEvent` 一次，把结构性假设收在这一个文件里。
 */

/** `keyEventToSpec` 入参的最小形状。 */
export interface FakeKeyEventInput {
  readonly key?: string;
  readonly code?: string;
  readonly altKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
}

/** 造一个只带六个只读字段的结构事件（缺省全 false / 空串）。 */
export function fakeKeyEvent(input: FakeKeyEventInput = {}): KeyboardEvent {
  return {
    key: input.key ?? '',
    code: input.code ?? '',
    altKey: input.altKey ?? false,
    ctrlKey: input.ctrlKey ?? false,
    metaKey: input.metaKey ?? false,
    shiftKey: input.shiftKey ?? false,
  } as unknown as KeyboardEvent;
}