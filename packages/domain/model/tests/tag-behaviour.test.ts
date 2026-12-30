/** A node is named, drawn and checked by its kinds. */
import { describe, expect, test } from "bun:test";
import {
  IndexedNodes,
  SYSTEM_IDS,
  checkEdits,
  checkOf,
  isDocumentOf,
  nodeTitleOf,
  present,
  editedProps,
  seededField,
  seededTag,
  togglesChecked,
  type KbNode,
  type PropValue,
} from "../src/index.ts";

const AT = "2026-11-14T00:00:00.000Z";
const ref = (v: string): PropValue => ({ t: "ref", v });
const str = (v: string): PropValue => ({ t: "str", v });

const node = (id: string, text: string, props: KbNode["props"] = {}, children: string[] = []) =>
  ({ id, text, props, children, createdAt: AT, updatedAt: AT }) satisfies KbNode;

/** A tag's settings, written on the seeded tag. */
const tagWith = (id: string, fields: string[], props: KbNode["props"]): KbNode => {
  const tag = seededTag(id, id, fields, AT);
  return { ...tag, props: { ...tag.props, ...props } };
};

const graph = () =>
  IndexedNodes.of([
    tagWith("t.task", ["f.owner"], {
      [SYSTEM_IDS.tagTitleField]: [str("[[sys.f.node.text]] — [[f.owner]]")],
    }),
    node("ann", "Ann"),
    node("bo", "Bo"),
    node("proj", "Launch"),
  ]);

/** A checkbox field's box, checked or not. */
const checkbox = (checked: boolean) => ({
  field: "f.done",
  value: { t: "bool" as const, v: true },
  checked,
});

describe("title", () => {
  const nodeOf = (id: string) => graph().get(id);

  test("a node is named by its kind's template once every field it names holds a value", () => {
    const task = node("t", "ship", {
      [SYSTEM_IDS.typeField]: [ref("t.task")],
      "f.owner": [ref("ann"), ref("bo")],
    });
    expect(nodeTitleOf("t", task, nodeOf)).toBe("ship — Ann, Bo");
  });

  test("until then, and with no template, it is the node's text", () => {
    const bare = node("t", "ship", { [SYSTEM_IDS.typeField]: [ref("t.task")] });
    expect(nodeTitleOf("t", bare, nodeOf)).toBe("ship");
    expect(nodeTitleOf("proj", present(nodeOf("proj"), "proj"), nodeOf)).toBe("Launch");
  });

  test("a ref value is shown by its target's title, and a cycle of titles ends at a text", () => {
    const a = node("a", "A", { [SYSTEM_IDS.typeField]: [ref("t.task")], "f.owner": [ref("b")] });
    const b = node("b", "B", { [SYSTEM_IDS.typeField]: [ref("t.task")], "f.owner": [ref("a")] });
    const lookup = (id: string) => (id === "a" ? a : id === "b" ? b : nodeOf(id));
    expect(nodeTitleOf("a", a, lookup)).toBe("A — B — A");
  });
});

describe("check", () => {
  const boxes = () =>
    IndexedNodes.of([
      seededField("f.done", "done", "checkbox", AT, { one: true }),
      seededField("f.status", "status", "ref", AT, { one: true }),
      seededField("f.note", "note", "text", AT, { one: true }),
      node("opt.done", "Done"),
      node("opt.open", "Open"),
      tagWith("t.item", [], { [SYSTEM_IDS.tagCheckField]: [ref("f.done")] }),
      tagWith("t.task", [], {
        [SYSTEM_IDS.tagCheckField]: [ref("f.status")],
        [SYSTEM_IDS.tagCheckedValueField]: [ref("opt.done")],
      }),
      tagWith("t.bad", [], { [SYSTEM_IDS.tagCheckField]: [ref("f.note")] }),
    ]);
  const lookup = (id: string) => boxes().get(id);
  const tagged = (tag: string, props: KbNode["props"] = {}) =>
    node("n", "n", { [SYSTEM_IDS.typeField]: [ref(tag)], ...props });

  test("a checkbox field's box is checked by true, and toggles between true and false", () => {
    const open = checkOf(tagged("t.item"), lookup);
    expect(open).toEqual({ field: "f.done", value: { t: "bool", v: true }, checked: false });
    expect(checkEdits(present(open, "a box"))).toEqual({
      setProps: [{ field: "f.done", value: { t: "bool", v: true } }],
    });
    const done = checkOf(tagged("t.item", { "f.done": [{ t: "bool", v: true }] }), lookup);
    expect(done?.checked).toBe(true);
    expect(checkEdits(present(done, "a box"))).toEqual({
      setProps: [{ field: "f.done", value: { t: "bool", v: false } }],
    });
  });

  test("an option field's box is checked by its checked value, which unchecking unsets", () => {
    const open = checkOf(tagged("t.task", { "f.status": [ref("opt.open")] }), lookup);
    expect(open?.checked).toBe(false);
    expect(checkEdits(present(open, "a box"))).toEqual({
      setProps: [{ field: "f.status", value: ref("opt.done") }],
    });
    const done = checkOf(tagged("t.task", { "f.status": [ref("opt.done")] }), lookup);
    expect(done?.checked).toBe(true);
    expect(checkEdits(present(done, "a box"))).toEqual({
      unsetProps: [{ field: "f.status", value: ref("opt.done") }],
    });
    // Asked for a state, the edit leaves it whatever it was.
    expect(checkEdits(present(done, "a box"), true)).toEqual({
      setProps: [{ field: "f.status", value: ref("opt.done") }],
    });
  });

  test("boxes toggled together are checked while any is unchecked, unchecked once all are", () => {
    expect(togglesChecked([checkbox(true), checkbox(false), checkbox(true)])).toBe(true);
    expect(togglesChecked([checkbox(true), checkbox(true)])).toBe(false);
    // One box goes to its other state, as it would alone.
    expect(togglesChecked([checkbox(false)])).toBe(true);
    expect(togglesChecked([checkbox(true)])).toBe(false);
  });

  test("no box without a check, nor for a field that is no checkbox and names no checked value", () => {
    expect(checkOf(node("n", "n"), lookup)).toBeNull();
    expect(checkOf(tagged("t.bad"), lookup)).toBeNull();
  });

  test("the edit, applied by node.update's projection, checks the box", () => {
    const g = boxes();
    g.put(tagged("t.task", { "f.status": [ref("opt.open")] }));
    const n = present(g.get("n"), "n");
    const before = present(
      checkOf(n, (id) => g.get(id)),
      "a box",
    );
    const props = editedProps(g, n, checkEdits(before));
    expect(props["f.status"]).toEqual([ref("opt.done")]);
    expect(checkOf({ props }, (id) => g.get(id))?.checked).toBe(true);
  });
});

describe("document", () => {
  const README =
    "---\ntitle: meta\n---\n\n# Casting deep dive\n\nBody with `code`.\n\n```sh\n[[ -f x ]]\n```\n";
  const docs = () =>
    IndexedNodes.of([
      seededField(SYSTEM_IDS.tagDocumentField, "document", "checkbox", AT, { one: true }),
      seededField(SYSTEM_IDS.tagTitleField, "title", "text", AT, { one: true }),
      tagWith("t.doc", [], { [SYSTEM_IDS.tagDocumentField]: [{ t: "bool", v: true }] }),
      // Extends a document tag and says it is not one: the nearer kind wins.
      tagWith("t.plain", [], {
        [SYSTEM_IDS.extendsField]: [ref("t.doc")],
        [SYSTEM_IDS.tagDocumentField]: [{ t: "bool", v: false }],
      }),
      tagWith("t.titled", [], {
        [SYSTEM_IDS.extendsField]: [ref("t.doc")],
        [SYSTEM_IDS.tagTitleField]: [str("Lesson: [[sys.f.node.text]]")],
      }),
      node("readme", README, { [SYSTEM_IDS.typeField]: [ref("t.doc")] }),
      node("plain", README, { [SYSTEM_IDS.typeField]: [ref("t.plain")] }),
      node("titled", README, { [SYSTEM_IDS.typeField]: [ref("t.titled")] }),
      node("untagged", README),
    ]);
  const nodeOf = (id: string) => docs().get(id);
  const titleOf = (id: string) => {
    const held = nodeOf(id);
    if (held === undefined) throw new Error(id);
    return nodeTitleOf(id, held, nodeOf);
  };

  test("a node of a document tag is a document; a nearer kind may say it is not", () => {
    expect(isDocumentOf(nodeOf("readme"), nodeOf)).toBe(true);
    expect(isDocumentOf(nodeOf("plain"), nodeOf)).toBe(false);
    expect(isDocumentOf(nodeOf("untagged"), nodeOf)).toBe(false);
  });

  test("a document is named by its title, read from its text past the frontmatter", () => {
    expect(titleOf("readme")).toBe("Casting deep dive");
    expect(titleOf("plain")).toBe(README);
    expect(titleOf("untagged")).toBe(README);
  });

  test("a title template still wins, its node text read as the document's title", () => {
    expect(titleOf("titled")).toBe("Lesson: Casting deep dive");
  });

  test("the stored text is never touched by being read", () => {
    expect(nodeOf("readme")?.text).toBe(README);
  });
});
