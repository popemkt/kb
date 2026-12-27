import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import fc from "fast-check";
import { decodeStoredNode, KbNodeSchema, PropValueSchema } from "@kb/model";
import { WireNodeSchema } from "../src/protocol.ts";

const at = "2026-01-01T00:00:00.000Z";

describe("PropValueSchema discriminant", () => {
  const good = [
    { t: "str" as const, v: "hello" },
    { t: "num" as const, v: 42 },
    { t: "bool" as const, v: true },
    { t: "date" as const, v: "2026-01-01" },
    { t: "ref" as const, v: "n.target" },
  ];

  for (const value of good) {
    test(`accepts ${value.t}`, () => {
      expect(Schema.decodeSync(PropValueSchema)(value)).toEqual(value);
    });
  }

  const bad = [
    { t: "num", v: "not-a-number" },
    { t: "str", v: 1 },
    { t: "bool", v: "true" },
    { t: "date", v: 1 },
    { t: "ref", v: 1 },
    { t: "weird", v: 1 },
    { t: "str", v: true },
    { t: "num", v: false },
    { t: "bool", v: 0 },
  ];

  for (const value of bad) {
    test(`rejects ${JSON.stringify(value)}`, () => {
      expect(() => Schema.decodeUnknownSync(PropValueSchema)(value)).toThrow();
    });
  }

  test("KbNodeSchema-valid node parses as WireNodeSchema", () => {
    const node = {
      id: "n.1",
      text: "t",
      props: {
        "sys.f.type": [
          { t: "ref", v: "sys.tag" },
          { t: "str", v: "ok" },
          { t: "num", v: 1 },
          { t: "bool", v: false },
          { t: "date", v: at },
        ],
      },
      children: [] as string[],
      createdAt: at,
      updatedAt: at,
    };
    const decoded = Schema.decodeUnknownSync(KbNodeSchema)(node);
    expect(WireNodeSchema.parse(decoded)).toMatchObject({ id: "n.1" });
  });

  test("uncorrelated prop is rejected by KbNodeSchema (wire parity)", () => {
    const node = {
      id: "n.bad",
      text: "t",
      props: { "sys.f.type": [{ t: "num", v: "not-a-number" }] },
      children: [] as string[],
      createdAt: at,
      updatedAt: at,
    };
    expect(() => Schema.decodeUnknownSync(KbNodeSchema)(node)).toThrow();
  });
});

describe("a node as the wire carries it", () => {
  /** A key a later kb wrote, on a node or on one of its values. */
  const later = fc
    .option(fc.string(), { nil: undefined })
    .map((v) => (v === undefined ? {} : { later: v }));
  const value = fc
    .tuple(
      fc.oneof(
        fc.record({ t: fc.constantFrom("str", "date", "ref"), v: fc.string() }),
        fc.record({
          t: fc.constant("num"),
          // JSON has one zero.
          v: fc.double({ noNaN: true, noDefaultInfinity: true }).filter((n) => !Object.is(n, -0)),
        }),
        fc.record({ t: fc.constant("bool"), v: fc.boolean() }),
      ),
      later,
    )
    .map(([base, extra]) => ({ ...extra, ...base }));
  const stored = fc
    .tuple(
      fc.record(
        {
          updatedAt: fc.string(),
          children: fc.array(fc.string(), { maxLength: 4 }),
          props: fc.dictionary(
            fc.string({ minLength: 1 }).filter((field) => field !== "__proto__"),
            fc.array(value, { maxLength: 3 }),
          ),
          id: fc.string(),
          order: fc.string({ minLength: 1 }),
          text: fc.string(),
          createdAt: fc.string(),
        },
        { requiredKeys: ["id", "text", "props", "children", "createdAt", "updatedAt"] },
      ),
      later,
    )
    .map(([node, extra]) => decodeStoredNode({ ...extra, ...node }));

  test("is the node as a store holds it, every key of it, a later kb's too", () => {
    fc.assert(
      fc.property(stored, (node) => {
        const sent: unknown = JSON.parse(JSON.stringify(node));
        expect(WireNodeSchema.parse(sent)).toEqual(node);
      }),
    );
  });
});
