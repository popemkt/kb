import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import fc from "fast-check";
import { decodeStoredNode, decodeStoredTx, KbNodeSchema } from "../src/index.ts";
import { decodedForm } from "../src/decoded-form.ts";

/**
 * `decodeStoredNode` takes a node in the form kb writes without running the
 * schema. These hold that short way to the schema: what is accepted, what
 * comes back, down to the order of its keys, and what a refusal says are the
 * schema's own.
 */

const bySchema = Schema.decodeUnknownSync(KbNodeSchema);

const RUNS = 4000;

/** Any JSON value, keys an object treats specially included. */
const json = fc.jsonValue({ maxDepth: 2 });
const key = fc.oneof(
  fc.string({ maxLength: 6 }),
  fc.constantFrom("__proto__", "constructor", "0", "17", "t", "v", "id", "order", "props"),
);
/** `usual`, and now and then any JSON at all in its place. */
const mostly = (usual: fc.Arbitrary<unknown>) =>
  fc.oneof({ weight: 40, arbitrary: usual }, { weight: 1, arbitrary: json });

/** `unusual` now and then, else null. */
const rarely = <T>(unusual: fc.Arbitrary<T>) =>
  fc.oneof({ weight: 15, arbitrary: fc.constant(null) }, { weight: 1, arbitrary: unusual });

const value = mostly(
  fc.oneof(
    {
      weight: 6,
      arbitrary: fc.record({ t: fc.constantFrom("str", "ref", "date"), v: mostly(fc.string()) }),
    },
    {
      weight: 2,
      arbitrary: fc.record({
        t: fc.constant("num"),
        v: mostly(fc.oneof(fc.double(), fc.integer())),
      }),
    },
    {
      weight: 2,
      arbitrary: fc.record({ t: fc.constant("bool"), v: mostly(fc.boolean()) }),
    },
    fc.record({ v: fc.string(), t: fc.constant("str") }),
    fc.record({ t: fc.constant("str"), v: fc.string(), extra: json }),
    fc.record({ extra: json, t: fc.constant("str"), v: fc.string() }),
  ),
);

/** An object's text, so a repeated or special key reaches the parser as a file's would. */
const objectText = (entries: readonly (readonly [string, string])[]) =>
  `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${v}`).join(",")}}`;

const asText = ([k, v]: readonly [string, unknown]) => [k, JSON.stringify(v)] as const;

const nodeText = fc
  .record({
    known: fc.record(
      {
        id: mostly(fc.string()),
        text: mostly(fc.string()),
        children: mostly(fc.array(mostly(fc.string()), { maxLength: 4 })),
        order: mostly(fc.string({ maxLength: 3 })),
        createdAt: mostly(fc.string()),
        updatedAt: mostly(fc.string()),
      },
      { requiredKeys: ["id", "text", "children", "createdAt", "updatedAt"] },
    ),
    props: fc.array(fc.tuple(key, mostly(fc.array(value, { maxLength: 3 }))), { maxLength: 4 }),
    whole: rarely(json),
    extra: rarely(fc.array(fc.tuple(key, json), { maxLength: 2 })),
    dropped: rarely(fc.constantFrom("id", "text", "props", "children", "updatedAt")),
    turn: fc.nat(8),
  })
  .map(({ known, props, whole, extra, dropped, turn }) => {
    const entries = [
      ...Object.entries(known).map(asText),
      ["props", whole === null ? objectText(props.map(asText)) : JSON.stringify(whole)] as const,
      ...(extra ?? []).map(asText),
    ].filter(([k]) => k !== dropped);
    const at = turn % entries.length;
    return objectText([...entries.slice(at), ...entries.slice(0, at)]);
  });

type Outcome = { readonly node: string } | { readonly refused: string };
const outcome = (decode: (raw: unknown) => unknown, text: string): Outcome => {
  try {
    return { node: JSON.stringify(decode(JSON.parse(text))) };
  } catch (error) {
    return { refused: String(error) };
  }
};

describe("decodeStoredNode", () => {
  test("answers what the schema answers, for any object a store could hold", () => {
    const takesWhole = decodedForm(KbNodeSchema);
    const seen = { taken: 0, decoded: 0, refused: 0 };
    fc.assert(
      fc.property(nodeText, (text) => {
        const slow = outcome(bySchema, text);
        expect(outcome(decodeStoredNode, text)).toEqual(slow);
        if ("refused" in slow) seen.refused += 1;
        else if (takesWhole(JSON.parse(text)) === undefined) seen.decoded += 1;
        else seen.taken += 1;
      }),
      { numRuns: RUNS },
    );
    // The generator reaches the short way, the schema's and a refusal, or the property says nothing.
    expect(Math.min(seen.taken, seen.decoded, seen.refused)).toBeGreaterThan(RUNS / 20);
  });

  test("a node in the form kb writes is taken as it is, its values not copied", () => {
    const raw = JSON.parse(
      `{"children":["b"],"createdAt":"c","id":"a","order":"m","props":{"f":[{"t":"num","v":1}]},"text":"t","updatedAt":"u"}`,
    );
    const node = decodeStoredNode(raw);
    expect(node).toEqual(raw);
    expect(node.props).toBe(raw.props);
    const [fromTail] = decodeStoredTx({ rev: 1, at: "a", ops: { upserts: [raw], deletes: [] } }).ops
      .upserts;
    expect(fromTail?.props).toBe(raw.props);
  });
});

describe("decodedForm", () => {
  test("asks about whatever the schema names, a field added to it included", () => {
    const grown = decodedForm(Schema.Struct({ ...KbNodeSchema.fields, kind: Schema.String }));
    const node = { id: "a", text: "", props: {}, children: [], createdAt: "", updatedAt: "" };
    expect(grown(node)).toBeUndefined();
    expect(grown({ ...node, kind: 1 })).toBeUndefined();
    expect(grown({ ...node, kind: "k" })).toEqual({ ...node, kind: "k" });
  });

  test("a part it cannot ask about is refused when the form is made", () => {
    for (const part of [
      Schema.Date,
      Schema.Tuple([Schema.String]),
      Schema.Struct({ a: Schema.String }),
      Schema.Union([Schema.String, Schema.Number]),
      Schema.NumberFromString,
    ])
      expect(() => decodedForm(Schema.Struct({ part }))).toThrow("cannot ask about");
  });
});
