import { expect, it, vi } from 'vitest';
import { inertJsonEqual } from './inertJsonEqual';
import { estimateRetainedHistoryBytes, HISTORY_PAYLOAD_DEPTH, HISTORY_PAYLOAD_NODES } from './payloadBudget';

// The comparator is not admission: both complete source graphs must pass first.
function compare(left: unknown, right: unknown): boolean {
  estimateRetainedHistoryBytes(left);
  estimateRetainedHistoryBytes(right);
  return inertJsonEqual(left, right);
}

it.each([
  [null, null, true], [undefined, undefined, true], [undefined, null, false],
  [NaN, null, true], [Infinity, -Infinity, true], [-0, 0, true],
  [1, '1', false], [true, false, false], ['same', 'same', true],
  ['different', 'same', false], [{}, [], false],
] as const)('matches JSON primitive semantics for %j and %j', (left, right, equal) => {
  expect(compare(left, right)).toBe(equal);
  expect(equal).toBe(JSON.stringify(left) === JSON.stringify(right));
});

it('ignores undefined object properties while preserving own enumerable key order', () => {
  const before = { first: 1, ignored: undefined, second: { count: NaN } };
  expect(compare(before, { first: 1, second: { count: null } })).toBe(true);
  expect(compare(before, { second: { count: null }, first: 1 })).toBe(false);
  expect(compare({ a: undefined }, { b: undefined })).toBe(true);
  expect(compare({ 2: 'two', 1: 'one' }, { 1: 'one', 2: 'two' })).toBe(true);
});

it('treats array holes and undefined as null but reads nonenumerable own indices', () => {
  const holes = Array(4);
  Object.defineProperty(holes, '2', { value: 'own', enumerable: false });
  expect(compare(holes, [null, undefined, 'own', null])).toBe(true);
  expect(compare(holes, [null, undefined, null, null])).toBe(false);
  expect(compare([undefined], [])).toBe(false);
});

it('ignores nonenumerable object accessors and symbol properties without executing them', () => {
  let reads = 0;
  const before = { visible: 'same' };
  Object.defineProperty(before, 'hidden', { get() { reads++; return 'not JSON'; } });
  Object.defineProperty(before, Symbol('ignored'), { get() { reads++; return 'not JSON'; } });
  expect(compare(before, Object.assign(Object.create(null), { visible: 'same' }))).toBe(true);
  expect(reads).toBe(0);
});

it('preserves nested changes and compares repeated references by JSON occurrences', () => {
  const shared = { text: 'original', metadata: { result: [null, 3] } };
  const before = { messages: [shared, shared] };
  expect(compare(before, structuredClone(before))).toBe(true);
  expect(compare(before, { messages: [shared, { ...shared, metadata: { result: [null, 4] } }] })).toBe(false);
});

it('never stringifies or escapes admitted long text and keys to compare them', () => {
  const key = '\u0000'.repeat(200_000);
  const before = { [key]: '\u0000'.repeat(6_000_000) };
  const after = { [key]: before[key] };
  const stringify = vi.spyOn(JSON, 'stringify');
  let equal: boolean, different: boolean;
  try {
    equal = compare(before, after);
    different = compare(before, { [key]: `${before[key]}x` });
    expect(stringify).not.toHaveBeenCalled();
  } finally { stringify.mockRestore(); }
  expect(equal!).toBe(true);
  expect(different!).toBe(false);
});

it('does not look up array methods or iterators while comparing validated data', () => {
  const before = { messages: [{ text: 'same' }, [null, undefined]] };
  const after = { messages: [{ text: 'same' }, [undefined, null]] };
  estimateRetainedHistoryBytes(before);
  estimateRetainedHistoryBytes(after);
  const map = Object.getOwnPropertyDescriptor(Array.prototype, 'map')!;
  const filter = Object.getOwnPropertyDescriptor(Array.prototype, 'filter')!;
  const iterator = Object.getOwnPropertyDescriptor(Array.prototype, Symbol.iterator)!;
  let reads = 0, equal: boolean;
  try {
    Object.defineProperty(Array.prototype, 'map', { configurable: true, get() { reads++; return map.value; } });
    Object.defineProperty(Array.prototype, 'filter', { configurable: true, get() { reads++; return filter.value; } });
    Object.defineProperty(Array.prototype, Symbol.iterator, { configurable: true, get() { reads++; return iterator.value; } });
    equal = inertJsonEqual(before, after);
  } finally {
    Object.defineProperty(Array.prototype, 'map', map);
    Object.defineProperty(Array.prototype, 'filter', filter);
    Object.defineProperty(Array.prototype, Symbol.iterator, iterator);
  }
  expect(equal!).toBe(true);
  expect(reads).toBe(0);
});

it('keeps traversal linear in admitted occurrences', () => {
  const before = Array.from({ length: 1800 }, (_, index) => ({ id: String(index), nested: [index, null] }));
  const after = structuredClone(before);
  estimateRetainedHistoryBytes(before);
  estimateRetainedHistoryBytes(after);
  const descriptors = vi.spyOn(Object, 'getOwnPropertyDescriptor');
  let count: number, equal: boolean;
  try {
    equal = inertJsonEqual(before, after);
    count = descriptors.mock.calls.length;
  } finally { descriptors.mockRestore(); }
  expect(equal!).toBe(true);
  expect(count!).toBeLessThan(40_000);
});

it('does not rescan a large original object for repeated small message IDs', () => {
  const before: Record<string, unknown> = { id: 'original' };
  for (let i = 0; i < 1000; i++) before[`field-${i}`] = i;
  const after = Array.from({ length: 200 }, () => ({ id: 'original' }));
  estimateRetainedHistoryBytes(before);
  estimateRetainedHistoryBytes(after);
  const keys = new WeakMap<object, string[]>();
  const descriptors = vi.spyOn(Object, 'getOwnPropertyDescriptor');
  let count: number, anyEqual = false;
  try {
    for (let i = 0; i < after.length; i++) anyEqual ||= inertJsonEqual(before, after[i], keys);
    count = descriptors.mock.calls.length;
  } finally { descriptors.mockRestore(); }
  expect(anyEqual).toBe(false);
  expect(count!).toBeLessThan(7000);
});

it('preserves the existing depth and occurrence admission boundaries', () => {
  let deep: unknown = null;
  for (let i = 0; i < HISTORY_PAYLOAD_DEPTH; i++) deep = { nested: deep };
  expect(compare(deep, structuredClone(deep))).toBe(true);
  expect(() => compare({ nested: deep }, { nested: deep })).toThrow('HISTORY_PAYLOAD_COMPLEXITY');
  const wide = Array(HISTORY_PAYLOAD_NODES - 1).fill(null);
  expect(compare(wide, structuredClone(wide))).toBe(true);
  expect(() => compare([...wide, null], [])).toThrow('HISTORY_PAYLOAD_COMPLEXITY');
});
