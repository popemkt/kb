/** A binary min-heap under `compare`: what the graph's walks take their next node from. */
export class Heap<T> {
  readonly #items: T[] = [];
  readonly compare: (a: T, b: T) => number;
  constructor(compare: (a: T, b: T) => number) {
    this.compare = compare;
  }

  push(item: T): void {
    const items = this.#items;
    items.push(item);
    for (let i = items.length - 1; i > 0;) {
      const parent = (i - 1) >> 1;
      const [child, up] = [items[i], items[parent]];
      if (child === undefined || up === undefined || this.compare(child, up) >= 0) break;
      items[i] = up;
      items[parent] = child;
      i = parent;
    }
  }

  pop(): T | undefined {
    const items = this.#items;
    const top = items[0];
    const last = items.pop();
    if (items.length === 0 || last === undefined) return top;
    items[0] = last;
    for (let i = 0; ;) {
      const [l, r] = [2 * i + 1, 2 * i + 2];
      let least = i;
      const at = (n: number) => items[n];
      const lower = (a: number, b: number) => {
        const [x, y] = [at(a), at(b)];
        return x !== undefined && y !== undefined && this.compare(x, y) < 0;
      };
      if (l < items.length && lower(l, least)) least = l;
      if (r < items.length && lower(r, least)) least = r;
      if (least === i) break;
      const [a, b] = [items[i], items[least]];
      if (a === undefined || b === undefined) break;
      items[i] = b;
      items[least] = a;
      i = least;
    }
    return top;
  }
}
