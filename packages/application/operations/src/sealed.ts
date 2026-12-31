/**
 * Freeze `value` and everything it holds, refusing what is not plain data:
 * only plain objects and arrays hold anything, since `Object.freeze` cannot
 * stop a `Map`, a `Set`, a `Date` or a typed array from changing.
 */
function freezeDeep(value: unknown): void {
  if (typeof value === "function") throw new TypeError("a function is not data");
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return;
  const proto: unknown = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) {
    throw new TypeError(`a ${value.constructor.name} is not plain data`);
  }
  Object.freeze(value);
  for (const held of Object.values(value)) freezeDeep(held);
}

/** Every value `sealed` made: frozen all the way down already, so shared as it is. */
const SEALED = new WeakSet<object>();

/**
 * `value` as data no one can change: a copy frozen all the way down, which
 * shares nothing with whoever handed it over. A value `sealed` made is
 * returned as it is. Throws for what is not plain data (a function, a
 * `Map`, a `Date`, a typed array), as an action's input and a call's parts
 * are plain data.
 */
export function sealed<T>(value: T): T {
  if (typeof value !== "object" || value === null || SEALED.has(value)) return value;
  const copy = structuredClone(value);
  freezeDeep(copy);
  SEALED.add(copy);
  return copy;
}

/** Keep lookup results as private as the writes themselves. */
export function sealedRead<T>(get: (id: string) => T) {
  return (id: string) => sealed(get(id));
}
