/**
 * Which writes to a system node are a person's: its text, a person's ids in
 * its children and its template (every seeded id kept, in order), and the
 * values of fields that configure it (`sys.f.configures`); nothing else of
 * it, its place in any list included.
 */
import { describe, expect, test } from "bun:test";
import {
  SYSTEM_IDS,
  extensionNodeId,
  isShipped,
  isWritableField,
  systemTxRefusal,
  systemWriteRefusal,
  type KbNode,
} from "../src/index.ts";

const AT = "2026-10-17T00:00:00.000Z";
const AGENT = extensionNodeId("agent");

function node(id: string, props: KbNode["props"] = {}, extra: Partial<KbNode> = {}): KbNode {
  return { id, text: id, props, children: [], createdAt: AT, updatedAt: AT, ...extra };
}

const configures = (target: string) => ({
  [SYSTEM_IDS.configuresField]: [{ t: "ref" as const, v: target }],
});
const FIELDS = new Map<string, KbNode>([
  ["sys.f.provider", node("sys.f.provider", configures(AGENT))],
  ["sys.f.elsewhere", node("sys.f.elsewhere", configures(extensionNodeId("graph")))],
  ["sys.f.every", node("sys.f.every", configures(SYSTEM_IDS.extensionsRoot))],
  ["f.minted", node("f.minted", configures(AGENT))],
  ["f.plain", node("f.plain")],
]);
const fieldOf = (id: string) => FIELDS.get(id);
const ref = (v: string) => [{ t: "ref" as const, v }];

/** What the commit says of `upserts` and `removes` over a graph of `held`. */
const committing = (
  held: readonly KbNode[],
  upserts: readonly KbNode[],
  removes: readonly string[] = [],
) => {
  const nodes = new Map(held.map((each) => [each.id, each]));
  return systemTxRefusal({ upserts, removes }, (id) => nodes.get(id));
};

describe("a write to a system node", () => {
  const before = node(AGENT);

  test("may set and clear a field that configures that node, stamped anew", () => {
    const set = { ...before, props: { "sys.f.provider": ref("n.p") }, updatedAt: "later" };
    expect(systemWriteRefusal(before, set, fieldOf)).toBeNull();
    expect(systemWriteRefusal(set, before, fieldOf)).toBeNull();
    expect(isWritableField({ id: AGENT }, "sys.f.provider", fieldOf("sys.f.provider"))).toBe(true);
  });

  test("may write a field that configures every extension's node, on each of them", () => {
    for (const id of [AGENT, extensionNodeId("graph")]) {
      expect(isWritableField({ id: id }, "sys.f.every", fieldOf("sys.f.every")), id).toBe(true);
    }
    // The list itself, and any other system node, is no extension's node.
    for (const id of [SYSTEM_IDS.extensionsRoot, SYSTEM_IDS.viewsRoot]) {
      expect(isWritableField({ id: id }, "sys.f.every", fieldOf("sys.f.every")), id).toBe(false);
    }
  });

  test("may not write a field that configures another node, or none", () => {
    for (const field of ["sys.f.elsewhere", "f.plain"]) {
      const next = { ...before, props: { [field]: ref("n.p") } };
      expect(systemWriteRefusal(before, next, fieldOf), field).toEqual({
        rule: "setting",
        id: AGENT,
        field,
      });
      expect(isWritableField({ id: AGENT }, field, fieldOf(field)), field).toBe(false);
    }
  });

  test("may not write a field anyone could add that declares itself a setting", () => {
    // Only a system field is a setting: a field that is not one names what it likes.
    const next = { ...before, props: { "f.minted": ref("n.p") } };
    expect(systemWriteRefusal(before, next, fieldOf)).toEqual({
      rule: "setting",
      id: AGENT,
      field: "f.minted",
    });
    expect(isWritableField({ id: AGENT }, "f.minted", fieldOf("f.minted"))).toBe(false);
  });

  test("takes a new text: a label is the person's", () => {
    expect(systemWriteRefusal(before, { ...before, text: "renamed" }, fieldOf)).toBeNull();
  });

  test("takes a person's child anywhere among the seeded ones, moved or taken back", () => {
    const rest = ["sys.a", "sys.b", "n.mine", "n.yours"].map((id) => node(id));
    const seeded = { ...before, children: ["sys.a", "sys.b"] };
    for (const children of [
      ["n.mine", "sys.a", "sys.b"],
      ["sys.a", "n.mine", "sys.b", "n.yours"],
      ["sys.a", "sys.b", "n.mine"],
    ]) {
      const next = { ...seeded, children };
      expect(committing([seeded, ...rest], [next]), children.join()).toBeNull();
      expect(committing([next, ...rest], [seeded]), children.join()).toBeNull();
    }
  });

  test("keeps the place of every system node, whoever's list holds it, and names that node", () => {
    const rest = ["sys.a", "sys.b", "sys.c", "n.mine"].map((id) => node(id));
    // The node a list moves is the one named, and not the one whose list it is.
    for (const holder of [AGENT, SYSTEM_IDS.trash, "n.list"]) {
      const seeded = node(holder, {}, { children: ["sys.a", "n.mine", "sys.b"] });
      for (const [moved, ...children] of [
        ["sys.b", "sys.a", "n.mine"],
        ["sys.a", "sys.b", "n.mine", "sys.a"],
        ["sys.c", "sys.a", "n.mine", "sys.b", "sys.c"],
      ] as const) {
        const tx = [{ ...seeded, children }];
        expect(committing([seeded, ...rest], tx), `${holder}: ${children.join()}`).toEqual({
          rule: "place",
          id: moved,
        });
      }
    }
    // A new node's list is as any other.
    expect(committing(rest, [node("n.new", {}, { children: ["sys.a"] })])).toEqual({
      rule: "place",
      id: "sys.a",
    });
  });

  test.each([
    ["field in its tag's template", SYSTEM_IDS.fieldsField],
    ["view among those it is shown in", SYSTEM_IDS.viewsField],
  ])("takes a person's %s, and keeps the seeded ones in order", (_what, field) => {
    const template = (...ids: string[]) => ({
      ...before,
      props: { [field]: ids.map((v) => ({ t: "ref" as const, v })) },
    });
    const seeded = template("sys.f.a", "sys.f.b");
    expect(
      systemWriteRefusal(seeded, template("sys.f.a", "f.mine", "sys.f.b"), fieldOf),
    ).toBeNull();
    expect(
      systemWriteRefusal(template("sys.f.a", "f.mine", "sys.f.b"), seeded, fieldOf),
    ).toBeNull();
    for (const next of [template("sys.f.a"), template("sys.f.b", "sys.f.a")]) {
      expect(systemWriteRefusal(seeded, next, fieldOf)).toEqual({
        rule: "list",
        id: AGENT,
        field,
      });
    }
  });

  test("ships the system ids its lists hold, and nothing in a person's node", () => {
    // What the page marks "shipped" is what the commit keeps: the same rule.
    expect(isShipped(before.id, "sys.f.a")).toBe(true);
    expect(isShipped(before.id, "f.mine")).toBe(false);
    expect(isShipped("n.user", "sys.f.a")).toBe(false);
  });

  test("refuses a seeded node's deletion as that, not as its parent's list", () => {
    // Deleting a seeded child takes it from its parent too: the write is about the child.
    const parent = { ...before, children: ["sys.a", "sys.b"] };
    const held = [parent, node("sys.a"), node("sys.b")];
    expect(committing(held, [{ ...parent, children: ["sys.b"] }], ["sys.a"])).toEqual({
      rule: "delete",
      id: "sys.a",
    });
  });

  test("refuses a new system node as that, not as a move into its parent's list", () => {
    const parent = { ...before, children: ["sys.a"] };
    const tx = [{ ...parent, children: ["sys.a", "sys.new"] }, node("sys.new")];
    expect(committing([parent, node("sys.a")], tx)).toEqual({ rule: "mint", id: "sys.new" });
  });

  test("keeps its rank and creation stamp, and is never minted", () => {
    expect(systemWriteRefusal(before, { ...before, order: "a0" }, fieldOf)).toEqual({
      rule: "place",
      id: AGENT,
    });
    expect(systemWriteRefusal(before, { ...before, createdAt: "later" }, fieldOf)).toEqual({
      rule: "stamp",
      id: AGENT,
    });
    expect(systemWriteRefusal(undefined, before, fieldOf)).toEqual({ rule: "mint", id: AGENT });
  });

  test("is not this rule's business when the node is not a system node", () => {
    const user = node("n.user");
    expect(systemWriteRefusal(undefined, user, fieldOf)).toBeNull();
    expect(systemWriteRefusal(user, { ...user, text: "anything" }, fieldOf)).toBeNull();
    expect(isWritableField({ id: "n.user" }, "f.plain", fieldOf("f.plain"))).toBe(true);
  });
});
