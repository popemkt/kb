/**
 * The order of the keys over a phone's keyboard (DESIGN-UI.md → Keys over
 * the keyboard), as the outline's node holds it (`OUTLINE_IDS.keysField`):
 * ids with a space between them. An id is one of kb's own keys or a node
 * command's; one nothing answers to here, its plugin being off, keeps its
 * place and is not drawn.
 */

/** What stands for a line between keys. */
export const LINE = "|";

/** The keys kb ships. */
export const SHIPPED: readonly string[] =
  "outdent indent | tag link commands | undo up down toggle-check redo".split(" ");

/** The keys `stored` names, each once however often it does: a key is one thing in one place. */
export function keysIn(stored: string | null): readonly string[] {
  const named = stored?.split(/\s+/u).filter((id) => id !== "") ?? [];
  const keys = named.filter((id, at) => id === LINE || named.indexOf(id) === at);
  return keys.length === 0 ? SHIPPED : keys;
}

/** What is stored for `keys`: a row with none still says so, by a line that is not drawn. */
export const storedKeys = (keys: readonly string[]): string =>
  keys.length === 0 ? LINE : keys.join(" ");

export const sameKeys = (a: readonly string[], b: readonly string[]): boolean =>
  storedKeys(a) === storedKeys(b);

/** `keys` with `id` at `to`, counted without the one at `from`, or without it (`to` null). */
export function withKey(
  keys: readonly string[],
  id: string,
  from: number | null,
  to: number | null,
): readonly string[] {
  const rest = from === null ? keys : keys.toSpliced(from, 1);
  return to === null ? rest : rest.toSpliced(to, 0, id);
}

/** Each key with where it stands and a name of its own: lines are told apart by their number. */
export function namedKeys(
  keys: readonly string[],
): readonly { readonly id: string; readonly at: number; readonly name: string }[] {
  let lines = 0;
  return keys.map((id, at) => ({ id, at, name: id === LINE ? LINE + String(lines++) : id }));
}

/** The keys in groups, a line between two of them: none at an end, nor two together. */
export function keyGroups<T>(
  keys: readonly string[],
  keyOf: (id: string) => T | undefined,
): readonly (readonly T[])[] {
  const groups: T[][] = [[]];
  for (const id of keys) {
    if (id === LINE) groups.push([]);
    else {
      const key = keyOf(id);
      if (key !== undefined) groups.at(-1)?.push(key);
    }
  }
  return groups.filter((group) => group.length > 0);
}
