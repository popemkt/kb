/**
 * `printEdn`: the inverse of `parseEdn` on the canonical domain, and a fixed
 * point of parse-then-print on any text that parses (DESIGN.md → Query layer).
 */
import { ednFault, isCanonicalIr, readEdn, type Edn, type IrQuery } from "@kb/datalog";
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { canonicalIrArb } from "./canonical-arb.ts";
import { DIALECT, parse, print } from "./host.ts";

function reparsed(edn: string): IrQuery {
  const ir = parse(edn);
  if (ir.kind !== "query") throw new Error(`does not parse: ${edn}`);
  return ir;
}

describe("printEdn writes the canonical form", () => {
  test("the head on one line, each clause on its own, in IR order", () => {
    const edn =
      '[:find ?id ?text :where [?n :node/id ?id] [?n :node/text ?text] [?n :f/type ?t] [?t :node/id "tag"]]';
    expect(print(reparsed(edn))).toBe(
      [
        "[:find ?id ?text :where",
        " [?n :node/id ?id]",
        " [?n :node/text ?text]",
        " [?n :f/type ?t]",
        ' [?t :node/id "tag"]]',
      ].join("\n"),
    );
  });

  test(":in, children as its two patterns, reach in its storage form, escapes", () => {
    const edn = `[:find ?id (count ?c) :in $ % ?root
      :where [?r :node/id ?root] [?r :node/child ?c] (reach ?r :node/mentions ?m 3)
             [?r :node/child-order ?o] [?c :node/text "a\\n\\"b\\""] (leaf ?c 1e-7)]`;
    expect(print(reparsed(edn))).toBe(
      [
        "[:find ?id (count ?c) :in $ % ?root :where",
        " [?r :node/id ?root]",
        " [?r :node/child ?c] [?r :node/child-order ?o]",
        " (reach ?r :node/mentions ?m 3)",
        ' [?c :node/text "a\\n\\"b\\""]',
        " (leaf ?c 1e-7)]",
      ].join("\n"),
    );
  });
});

describe("property 1: print then parse is the identity on canonical IR", () => {
  test("parse(print(ir)) deep-equals ir", () => {
    fc.assert(
      fc.property(canonicalIrArb, (ir) => {
        expect(isCanonicalIr(ir, DIALECT)).toBe(true);
        expect(parse(print(ir))).toEqual(ir);
      }),
      { numRuns: 500 },
    );
  });
});

/**
 * `edn` written again with lexical choices the printer never makes: other
 * whitespace, commas, comments and dropped values between forms, a number
 * with a `+`, an `N` or an `M` or in hex, a text of one character as that
 * character, and any other's as `\uXXXX` escapes. Every choice reads the same.
 */
function rewrite(edn: Edn, pick: () => number): string {
  const separators = [" ", "\n  ", ",", " , ", "\t", " ;; note\n", "\u00a0", ' #_[x "]"] '];
  const join = (items: Edn[]) =>
    items.map((item) => rewrite(item, pick)).join(separators[pick() % separators.length]);
  switch (edn.k) {
    case "str":
      if (/^\S$/.test(edn.v) && pick() % 2 === 0) return `\\${edn.v}`;
      return `"${Array.from(edn.v, String)
        .map((c) => (pick() % 3 === 0 ? escapeUnits(c) : writeChar(c)))
        .join("")}"`;
    case "num":
      return rewriteNumber(edn.v, pick() % 4);
    case "bool":
      return String(edn.v);
    case "kw":
    case "sym":
      return edn.v;
    case "vec":
      return `[${join(edn.v)}]`;
    case "list":
      return `(${join(edn.v)})`;
    case "set":
      return `#{${join(edn.v)}}`;
    case "map":
      return `{${join(edn.v.flat())}}`;
    default: {
      const _exhaustive: never = edn;
      return _exhaustive;
    }
  }
}

function rewriteNumber(n: number, how: number): string {
  if (how === 1 && n >= 0) return `+${n}`;
  if (how === 2) return `${n}M`;
  if (how !== 3 || !Number.isSafeInteger(n)) return String(n);
  return n < 0 ? `${n}N` : `0x${n.toString(16)}`;
}

function escapeUnits(c: string): string {
  return Array.from({ length: c.length }, (_, i) => c.charCodeAt(i))
    .map((code) => `\\u${code.toString(16).padStart(4, "0")}`)
    .join("");
}

function writeChar(c: string): string {
  if (c === '"' || c === "\\") return `\\${c}`;
  return c.charCodeAt(0) < 0x20 ? escapeUnits(c) : c;
}

const noisyText: fc.Arbitrary<{ ir: IrQuery; text: string }> = fc
  .tuple(canonicalIrArb, fc.array(fc.nat({ max: 999 }), { minLength: 1, maxLength: 64 }))
  .map(([ir, picks]) => {
    let i = 0;
    const pick = () => picks[i++ % picks.length] ?? 0;
    const edn = readEdn(print(ir));
    if (edn === null) throw new Error("printEdn wrote text the reader does not read");
    return { ir, text: rewrite(edn, pick) };
  });

describe("property 2: parse then print is stable", () => {
  test("over generated text: it reads as the IR it was written from, and printing is a fixed point", () => {
    fc.assert(
      fc.property(noisyText, ({ ir, text }) => {
        const once = parse(text);
        expect(once).toEqual(ir);
        const printed = print(reparsed(text));
        expect(print(reparsed(printed))).toBe(printed);
      }),
      { numRuns: 300 },
    );
  });
});

describe("whether text reads as EDN", () => {
  test("is whether it is one whole form, before any query is read from it", () => {
    expect(ednFault("[:find ?id :where [?n :node/id ?id]]")).toBeNull();
    expect(ednFault("[:find ?id :where")).toBe("line 1, column 1: this '[' is never closed");
    expect(ednFault("[:find ?id] extra")).toBe(
      "line 1, column 13: more follows the one value read",
    );
    expect(ednFault('[:find ?x\n :where [?n :node/text "unterminated]]')).toBe(
      "line 2, column 24: this text is never closed",
    );
    expect(ednFault("[".repeat(300))).toBe(
      "line 1, column 257: more than 256 values stand inside one another here",
    );
  });
});
