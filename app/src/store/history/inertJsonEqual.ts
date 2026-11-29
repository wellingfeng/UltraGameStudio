import { HISTORY_PAYLOAD_DEPTH, HISTORY_PAYLOAD_NODES } from './payloadBudget';

/**
 * Compare JSON semantics without producing JSON text or copying string/key
 * bytes. BOTH source graphs must already pass inert retained-byte admission,
 * and must remain immutable. This is not a validator for arbitrary JS/proxies.
 */
export function inertJsonEqual(left: unknown, right: unknown, keyCache = new WeakMap<object, string[]>()): boolean {
  let nodes = 0;
  const dataValue = (record: object, key: string): unknown => {
    const descriptor = Object.getOwnPropertyDescriptor(record, key);
    if (descriptor && !('value' in descriptor)) throw new Error('HISTORY_PAYLOAD_UNSUPPORTED');
    return descriptor?.value;
  };
  const jsonKeys = (record: object): string[] => {
    const cached = keyCache.get(record);
    if (cached) return cached;
    // for-in is lazy; keep only bounded own enumerable key REFERENCES. Unlike
    // Reflect.ownKeys/Object.keys this does not allocate all non-JSON keys.
    const keys: string[] = [];
    for (const key in record) {
      const descriptor = Object.getOwnPropertyDescriptor(record, key);
      if (!descriptor?.enumerable) continue;
      if (!('value' in descriptor)) throw new Error('HISTORY_PAYLOAD_UNSUPPORTED');
      if (descriptor.value === undefined) continue;
      if (keys.length >= HISTORY_PAYLOAD_NODES) throw new Error('HISTORY_PAYLOAD_COMPLEXITY');
      Object.defineProperty(keys, String(keys.length), { value: key, enumerable: true, configurable: true, writable: true });
    }
    keyCache.set(record, keys);
    return keys;
  };
  const visit = (before: unknown, after: unknown, depth: number): boolean => {
    if (++nodes > HISTORY_PAYLOAD_NODES || depth > HISTORY_PAYLOAD_DEPTH) throw new Error('HISTORY_PAYLOAD_COMPLEXITY');
    // JSON normalizes nonfinite numbers everywhere, and signed zero compares
    // equal with ===. Undefined is omitted only in objects, null only in arrays.
    if (typeof before === 'number' && !Number.isFinite(before)) before = null;
    if (typeof after === 'number' && !Number.isFinite(after)) after = null;
    if (before === after) return true;
    if (!before || !after || typeof before !== 'object' || typeof after !== 'object') return false;
    const array = Array.isArray(before);
    if (array !== Array.isArray(after)) return false;
    if (array) {
      const length = dataValue(before, 'length');
      if (length !== dataValue(after, 'length')) return false;
      if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0 || length > HISTORY_PAYLOAD_NODES - nodes) {
        throw new Error('HISTORY_PAYLOAD_COMPLEXITY');
      }
      for (let i = 0; i < length; i++) {
        const key = String(i);
        const a = dataValue(before, key), b = dataValue(after, key);
        if (!visit(a === undefined ? null : a, b === undefined ? null : b, depth + 1)) return false;
      }
      return true;
    }
    const beforeKeys = jsonKeys(before), afterKeys = jsonKeys(after);
    if (beforeKeys.length !== afterKeys.length) return false;
    for (let i = 0; i < beforeKeys.length; i++) {
      const key = dataValue(beforeKeys, String(i)) as string;
      if (key !== dataValue(afterKeys, String(i)) || !visit(dataValue(before, key), dataValue(after, key), depth + 1)) return false;
    }
    return true;
  };
  return visit(left, right, 0);
}
