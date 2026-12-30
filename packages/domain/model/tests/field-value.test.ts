/**
 * A url value's form, stated once: what `normalizeUrl` makes of input, and
 * that every surface agrees because they all go through it — a value the
 * parser produces is one the write check accepts, and a value the write
 * check refuses is one the parser would never have produced.
 */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import {
  FIELD_TYPES,
  SYSTEM_IDS,
  fieldTypeValue,
  migrateDateValues,
  normalizeUrl,
  formatSecretRef,
  parseSecretRef,
  parseTypedValue,
  StoreState,
  txIntegrityError,
  type KbNode,
} from "../src/index.ts";

const AT = "2026-01-01T00:00:00.000Z";
const node = (id: string, props: KbNode["props"] = {}): KbNode => ({
  id,
  text: id,
  props,
  children: [],
  createdAt: AT,
  updatedAt: AT,
});

describe("normalizeUrl", () => {
  test("keeps a link as written", () => {
    expect(normalizeUrl("https://kb.example/a?b=1#c")).toBe("https://kb.example/a?b=1#c");
    expect(normalizeUrl("http://x.dev")).toBe("http://x.dev");
    expect(normalizeUrl("mailto:me@x.dev")).toBe("mailto:me@x.dev");
    expect(normalizeUrl(" obsidian://open?vault=kb ")).toBe("obsidian://open?vault=kb");
    expect(normalizeUrl("file:///home/me/a.pdf")).toBe("file:///home/me/a.pdf");
    expect(normalizeUrl("tel:+15550100")).toBe("tel:+15550100");
  });

  test("trims, and makes a bare host an https link", () => {
    expect(normalizeUrl("  example.com/x ")).toBe("https://example.com/x");
    expect(normalizeUrl("docs.kb.example")).toBe("https://docs.kb.example");
    expect(normalizeUrl("localhost:3000/p")).toBe("https://localhost:3000/p");
    expect(normalizeUrl("//cdn.example/a.js")).toBe("https://cdn.example/a.js");
  });

  test("refuses what no link in kb may open", () => {
    for (const raw of [
      "javascript:alert(1)",
      "data:text/html,x",
      "vbscript:x",
      "blob:https://kb.example/1",
      "mailto:",
      "C:\\Users\\me",
      "not a url",
      "word",
      "https://has space.dev",
    ]) {
      expect(normalizeUrl(raw)).toBeNull();
    }
  });

  test("an unset url stays unset", () => {
    expect(normalizeUrl("")).toBe("");
    expect(normalizeUrl("   ")).toBe("");
  });

  test("is idempotent", () => {
    fc.assert(
      fc.property(fc.webUrl(), fc.string(), (url, junk) => {
        for (const raw of [url, junk]) {
          const once = normalizeUrl(raw);
          if (once !== null) expect(normalizeUrl(once)).toBe(once);
        }
      }),
    );
  });
});

describe("every surface agrees on a value's form", () => {
  test("a value the parser produces is one the write check accepts", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...FIELD_TYPES.filter((t) => t !== "ref")),
        fc.oneof(fc.webUrl(), fc.string({ maxLength: 12 }), fc.domain()),
        (type, raw) => {
          const parsed = parseTypedValue(raw, type);
          if (!parsed.ok) return;
          const base = [node("f", { [SYSTEM_IDS.fieldTypeField]: [fieldTypeValue(type)] })];
          const tx = { upserts: [node("n.a", { f: [parsed.value] })], deletes: [] };
          expect(txIntegrityError(StoreState.of(base), tx)).toBeNull();
        },
      ),
    );
  });

  test("a url in no link form is refused by the write check, as by the parser", () => {
    const base = [node("f", { [SYSTEM_IDS.fieldTypeField]: [fieldTypeValue("url")] })];
    const write = (v: string) =>
      txIntegrityError(StoreState.of(base), {
        upserts: [node("n.a", { f: [{ t: "str", v }] })],
        deletes: [],
      });
    expect(write("javascript:alert(1)")).toContain("is not a link");
    // A bare host is a link, but not in the form the store holds it in.
    expect(write("example.com")).toContain("https://example.com");
    expect(write("https://example.com")).toBeNull();
    expect(parseTypedValue("javascript:alert(1)", "url").ok).toBe(false);
    expect(parseTypedValue("example.com", "url")).toEqual({
      ok: true,
      value: { t: "str", v: "https://example.com" },
    });
  });
});

describe("a secret is where a key lives, never the key", () => {
  const base = [node("f", { [SYSTEM_IDS.fieldTypeField]: [fieldTypeValue("secret")] })];
  const write = (v: string) =>
    txIntegrityError(StoreState.of(base), {
      upserts: [node("n.a", { f: [{ t: "str", v }] })],
      deletes: [],
    });

  test("a reference is accepted by the parser and the write check, unset included", () => {
    for (const ref of [
      "env:OPENAI_API_KEY",
      "keychain:kb-openai",
      "keychain:kb/me",
      "sealed:routines.01ABC.client-secret",
      "",
    ]) {
      expect(parseTypedValue(ref, "secret")).toEqual({ ok: true, value: { t: "str", v: ref } });
      expect(write(ref)).toBeNull();
    }
    expect(parseSecretRef("keychain:kb/me")).toEqual({
      kind: "keychain",
      service: "kb",
      account: "me",
    });
    expect(parseSecretRef("sealed:routines.a")).toEqual({ kind: "sealed", name: "routines.a" });
  });

  test("a reference reads back to the text that wrote it", () => {
    for (const text of [
      "env:KEY",
      "keychain:kb",
      "keychain:kb/me",
      "dotenv:/tmp/k.env#KEY",
      "sealed:routines.a",
    ]) {
      const ref = parseSecretRef(text);
      expect(ref === null ? null : formatSecretRef(ref)).toBe(text);
    }
  });

  test("a pasted key is refused at write, by every surface, before it reaches a store", () => {
    for (const key of [
      "sk-proj-abc123",
      "env:",
      "env:1BAD",
      "keychain:",
      "keychain:a b",
      "sealed:",
      "sealed:../escape",
      "sealed:a/b",
    ]) {
      expect(parseTypedValue(key, "secret").ok).toBe(false);
      expect(write(key)).toContain("is not a secret reference");
    }
  });

  test("a refused key is never shown back in the error", () => {
    for (const key of ["sk-proj-abc123", "keychain:a b"]) {
      expect(write(key)).not.toContain(key);
    }
    const asNumber = txIntegrityError(StoreState.of(base), {
      upserts: [node("n.a", { f: [{ t: "num", v: 4242 }] })],
      deletes: [],
    });
    expect(asNumber).not.toContain("4242");
  });
});

describe("one date carrier", () => {
  test("a date field accepts only the string carrier", () => {
    const base = [node("f", { [SYSTEM_IDS.fieldTypeField]: [fieldTypeValue("date")] })];
    const write = (value: KbNode["props"][string][number]) =>
      txIntegrityError(StoreState.of(base), {
        upserts: [node("n.a", { f: [value] })],
        deletes: [],
      });
    expect(write({ t: "str", v: "2026-09-28" })).toBeNull();
    expect(write({ t: "date", v: "2026-09-28" })).toContain("cannot hold");
  });

  test("opening rewrites the legacy carrier, idempotently, and leaves the rest alone", () => {
    const legacy = node("n.a", {
      due: [{ t: "date", v: "2026-09-28" }],
      note: [{ t: "str", v: "x" }],
    });
    const plain = node("n.b", { note: [{ t: "str", v: "y" }] });
    const first = migrateDateValues([legacy, plain]);
    expect(first.changed).toBe(true);
    expect(first.nodes[0]?.props).toEqual({
      due: [{ t: "str", v: "2026-09-28" }],
      note: [{ t: "str", v: "x" }],
    });
    expect(first.nodes[1]).toBe(plain);
    const again = migrateDateValues(first.nodes);
    expect(again.changed).toBe(false);
    expect(again.nodes).toBe(first.nodes);
  });
});

describe("reading a number", () => {
  test("in JavaScript's form by default, refusing what is no finite number", () => {
    expect(parseTypedValue("-3.5", "number")).toEqual({ ok: true, value: { t: "num", v: -3.5 } });
    for (const raw of ["", "abc", "Infinity", "1,5"])
      expect(parseTypedValue(raw, "number").ok).toBe(false);
  });

  test("in a writer's separators, grouping and spaces ignored", () => {
    const de = { decimal: ",", group: "." };
    expect(parseTypedValue("1.234,5", "number", { numbers: de })).toEqual({
      ok: true,
      value: { t: "num", v: 1234.5 },
    });
    const fr = { decimal: ",", group: " " };
    expect(parseTypedValue("1 234,5", "number", { numbers: fr })).toEqual({
      ok: true,
      value: { t: "num", v: 1234.5 },
    });
    const en = { decimal: ".", group: "," };
    expect(parseTypedValue(" 12,345.67 ", "number", { numbers: en })).toEqual({
      ok: true,
      value: { t: "num", v: 12345.67 },
    });
    expect(parseTypedValue("12 apples", "number", { numbers: en }).ok).toBe(false);
  });
});

test("instants need a real date, a clock time and an offset at parse and commit", () => {
  const state = StoreState.of([
    node("f", { [SYSTEM_IDS.fieldTypeField]: [fieldTypeValue("instant")] }),
  ]);
  const write = (v: string) =>
    txIntegrityError(state, {
      upserts: [node("event", { f: [{ t: "str", v }] })],
      deletes: [],
    });
  for (const v of ["", "2028-02-29T15:00:00+07:00", AT]) {
    expect(parseTypedValue(v, "instant")).toEqual({ ok: true, value: { t: "str", v } });
    expect(write(v)).toBeNull();
  }
  for (const v of [
    "2027-02-29T01:30:00Z",
    "2027-01-15T15:00",
    "2027-01-15T24:00Z",
    "2027-01-15T15:00+25:30",
    "tomorrow",
  ]) {
    expect(parseTypedValue(v, "instant").ok).toBe(false);
    expect(write(v)).toContain("real date and time");
  }
});
