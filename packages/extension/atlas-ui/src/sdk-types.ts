/**
 * What a contribution is, as the extension SDK types it: read from the very
 * declarations an extension is written against (`kb-ext-sdk`'s `.d.ts` text),
 * so the atlas shows what an author would type and keeps no copy of it. The
 * text is long, so this module is loaded where a card first asks it.
 */
import { KB_SDK_DTS, KB_SDK_PAGE_DTS } from "@kb/ext-sdk";

/** The top-level declarations of an ambient module's text, each by its name. */
function declarationsOf(dts: string): ReadonlyMap<string, string> {
  const lines = dts.split("\n");
  const found = new Map<string, string>();
  lines.forEach((line, start) => {
    const name = /^ {2}export (?:const|function|interface|type) (\w+)/u.exec(line)?.[1];
    if (name === undefined) return;
    // A declaration that opens a block ends where the block closes at its own depth.
    const length = line.endsWith("{")
      ? lines.slice(start + 1).findIndex((later) => /^ {2}\S/u.test(later)) + 2
      : 1;
    const said = lines.slice(start, start + length).map((one) => one.replace(/^ {2}/u, ""));
    found.set(name, said.join("\n").replace(/^export /u, ""));
  });
  return found;
}

/**
 * What the point an extension imports as `key` takes, in the SDK's words: the
 * helper that makes a contribution to it, where the SDK has one, and the
 * types that helper is handed; else the type of the contribution's value. Null
 * for a key the text does not declare.
 */
export function takenAt(dts: string, key: string): string | null {
  const declared = declarationsOf(dts);
  const value = /: Point(?:Key|Name)<(\w+)/u.exec(declared.get(key) ?? "")?.[1];
  if (value === undefined) return null;
  const helper = [...declared.values()].find(
    (text) => text.startsWith("function ") && text.endsWith(`): ContributionEntry<${value}>;`),
  );
  if (helper?.includes("{") === true) return helper;
  const handed = helper === undefined ? [value] : (helper.match(/\b[A-Z]\w+/gu) ?? []);
  const types = [...new Set(handed)].flatMap((name) => {
    const text = declared.get(name);
    return text === undefined || name === value ? [] : [text];
  });
  const own = helper === undefined ? declared.get(value) : undefined;
  const said = [helper, own, ...types].filter((text) => text !== undefined);
  return said.length === 0 ? null : said.join("\n\n");
}

/** {@link takenAt} for a key an extension imports from `module`. */
export const takenFrom = (module: string, key: string): string | null =>
  takenAt(module === "kb-ext-sdk/page" ? KB_SDK_PAGE_DTS : KB_SDK_DTS, key);
