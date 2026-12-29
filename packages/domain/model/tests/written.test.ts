/** Where ids are written in a store (`writtenIn`; DESIGN.md → Merge → Trash in a merge). */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { SYSTEM_IDS, type KbNode, type NodeId } from "../src/model.ts";
import { StoreState } from "../src/store-state.ts";
import { writtenIn } from "../src/written.ts";

const node = (id: NodeId, text: string, props: KbNode["props"] = {}): KbNode => ({
  id,
  text,
  props,
  children: [],
  createdAt: "",
  updatedAt: "",
});
const str = (v: string) => [{ t: "str" as const, v }];
const ref = (v: NodeId) => [{ t: "ref" as const, v }];

/** Each id that is written, as `who: field`, or `who: text`. */
function read(nodes: readonly KbNode[], ids: readonly NodeId[]): Record<NodeId, string[]> {
  const written = writtenIn(StoreState.of(nodes), new Set(ids));
  return Object.fromEntries(
    [...written].map(([id, by]) => [
      id,
      [...by].flatMap(([who, fields]) => [...fields].map((field) => `${who}: ${field ?? "text"}`)),
    ]),
  );
}

const A = "01KX2M8ZC4Q7V0RAT5B9D3EFGH";
const B = "01KX2M8ZC4Q7V0RAT5B9D3EFGJ";

describe("where an id is written", () => {
  test("is a text, a value and a field in use, each by the node that writes it", () => {
    const nodes = [
      node("mention", `see [[${A}|this]] and [[${B}]]`),
      node("value", "", { about: ref(A), note: [...str("nothing"), ...str(`not ${B}`)] }),
      node("field", "", { [A]: str("yes"), done: [{ t: "bool", v: true }] }),
      node("query", "", { [SYSTEM_IDS.queryField]: str(`[?t :node/id "${A}"] [?n :f/${B} ?v]`) }),
      node("plain", "nothing at all"),
    ];
    expect(read(nodes, [A, B])).toEqual({
      [A]: ["mention: text", "value: about", `field: ${A}`, `query: ${SYSTEM_IDS.queryField}`],
      [B]: ["mention: text", "value: note", `query: ${SYSTEM_IDS.queryField}`],
    });
    expect(read(nodes, [])).toEqual({});
  });

  test("is found inside text no reader parses, whatever stands beside it", () => {
    const call = JSON.stringify({ input: JSON.stringify({ text: `line\n${A}x` }) });
    expect(read([node("call", "", { input: str(call) })], [A])).toEqual({ [A]: ["call: input"] });
  });

  test("is not a longer id that a reference names, nor the place of a child", () => {
    const parent = { ...node("parent", ""), children: ["n1"] };
    expect(read([parent, node("other", "", { about: ref("n10") })], ["n1"])).toEqual({});
  });

  test("is not a value of a field that does not keep what it names, but the field's use is", () => {
    const nodes = [
      node("weak", "", { [SYSTEM_IDS.weakField]: [{ t: "bool", v: true }] }),
      node("receipt", "", { weak: ref(A) }),
    ];
    expect(read(nodes, [A, "weak"])).toEqual({ weak: ["receipt: weak"] });
  });
});

test("says of every id what looking for each one in turn says", () => {
  // A small alphabet, so ids begin alike, hold one another and overlap in a text.
  const word = fc.string({ unit: fc.constantFrom("0", "1", "K"), maxLength: 6 });
  const text = fc.string({ unit: fc.constantFrom("0", "1", "K", " "), maxLength: 24 });
  fc.assert(
    fc.property(fc.array(word), fc.array(text), (ids, texts) => {
      const nodes = texts.map((each, at) => node(`node ${at}`, each));
      const naive = ids
        .filter((id) => id !== "")
        .map((id) => [id, nodes.filter((n) => n.text.includes(id)).map((n) => `${n.id}: text`)])
        .filter(([, by]) => by?.length !== 0);
      expect(read(nodes, ids)).toEqual(Object.fromEntries(naive));
    }),
    { numRuns: 1_000 },
  );
});
