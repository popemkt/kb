import { describe, expect, spyOn, test } from "bun:test";
import {
  IndexedNodes,
  StoreState,
  SYSTEM_IDS,
  planNodeAdd,
  present,
  projectPropEdits,
  seededField,
  seededTag,
  type KbNode,
  type PropValue,
} from "@kb/model";
import { TAG_IDS } from "../src/ids.ts";
import { updates } from "../src/plans.ts";
import { pageId } from "../src/template.ts";
import { onTagged } from "../src/behaviour.ts";
const rules = { ownFields: ["owned"], onTagged: [onTagged] };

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

/** A field that fills from `source`. */
const filling = (id: string, type: "date" | "ref" | "text", source: string, one = true) =>
  seededField(id, id, type, AT, { one, props: { [TAG_IDS.fillFromField]: [ref(source)] } });

const graph = () =>
  IndexedNodes.of([
    seededField(TAG_IDS.fillFromField, "fill from", "ref", AT, { one: true }),
    seededField(TAG_IDS.tagChildTagField, "child tag", "ref", AT),
    seededField(SYSTEM_IDS.tagTitleField, "title", "text", AT, { one: true }),
    seededField("f.key", "period", "text", AT, { one: true }),
    seededField("f.lead", "lead", "ref", AT),
    filling("f.due", "date", "f.key"),
    filling("f.owner", "ref", "f.lead", false),
    filling("f.area", "text", "f.area"),
    tagWith("t.project", ["f.lead", "f.area"], {
      [TAG_IDS.tagChildTagField]: [ref("t.task")],
    }),
    tagWith("t.task", ["f.due", "f.owner", "f.area"], {
      [SYSTEM_IDS.tagTitleField]: [str("[[sys.f.node.text]] — [[f.owner]]")],
    }),
    node("ann", "Ann"),
    node("bo", "Bo"),
    node("year", "2026", { "f.key": [str("2026")] }, ["day"]),
    node("day", "Sat", { "f.key": [str("2026-11-14")] }, ["proj"]),
    node(
      "proj",
      "Launch",
      {
        [SYSTEM_IDS.typeField]: [ref("t.project")],
        "f.lead": [ref("ann"), ref("bo")],
        "f.area": [str("ops")],
      },
      ["plain"],
    ),
    node("plain", "plain"),
  ]);

describe("child tag", () => {
  test("importing an existing row still applies child tag and fill from", () => {
    const { node: added } = planNodeAdd(
      graph(),
      { source: "import", parent: "proj", text: "ship" },
      "n1",
      AT,
      rules,
    );
    expect(added.props[SYSTEM_IDS.typeField]).toEqual([ref("t.task")]);
    expect(added.props["f.due"]).toEqual([str("2026-11-14")]);
  });

  test("a node added under a node of the tag gets its child tags, after its own, each once", () => {
    const g = graph();
    const { node: added } = planNodeAdd(g, { text: "ship", parent: "proj" }, "n1", AT, rules);
    expect(added.props[SYSTEM_IDS.typeField]).toEqual([ref("t.task")]);
    const named = planNodeAdd(
      g,
      { text: "again", parent: "proj", tags: ["t.project", "t.task"] },
      "n2",
      AT,
      rules,
    );
    expect(named.node.props[SYSTEM_IDS.typeField]).toEqual([ref("t.project"), ref("t.task")]);
  });

  test("an add under a node with no such tag, or at the roots, gets none", () => {
    const g = graph();
    expect(planNodeAdd(g, { text: "x", parent: "plain" }, "n1", AT, rules).node.props).toEqual({});
    expect(planNodeAdd(g, { text: "y" }, "n2", AT, rules).node.props).toEqual({});
  });
});

describe("fill from", () => {
  test("an add that gains a tag fills its fields from the nearest ancestor holding a value it can hold", () => {
    const { node: added } = planNodeAdd(graph(), { text: "ship", parent: "proj" }, "n1", AT, rules);
    // The year's key is not a date, so the walk goes on past it… the day's is.
    expect(added.props["f.due"]).toEqual([str("2026-11-14")]);
    // Many-valued: every value of the nearest holder.
    expect(added.props["f.owner"]).toEqual([ref("ann"), ref("bo")]);
    // A field that names itself copies its own value down.
    expect(added.props["f.area"]).toEqual([str("ops")]);
  });

  test("a value the add names is kept, and nothing fills a field that names no field to fill from", () => {
    const { node: added } = planNodeAdd(
      graph(),
      { text: "ship", parent: "proj", props: [{ field: "f.area", value: str("dev") }] },
      "n1",
      AT,
      rules,
    );
    expect(added.props["f.area"]).toEqual([str("dev")]);
    expect(added.props["f.lead"]).toBeUndefined();
  });

  test("an update that gains the tag fills; one that keeps it fills nothing", () => {
    const g = graph();
    const plain = present(g.get("plain"), "plain");
    const tagged = projectPropEdits(
      g,
      plain,
      {
        setProps: [{ field: SYSTEM_IDS.typeField, value: ref("t.task") }],
      },
      AT,
      rules,
    );
    expect(tagged.node.props["f.due"]).toEqual([str("2026-11-14")]);
    const kept = projectPropEdits(
      g,
      { ...plain, props: { [SYSTEM_IDS.typeField]: [ref("t.task")] } },
      { setProps: [{ field: "f.lead", value: ref("ann") }] },
      AT,
      rules,
    );
    expect(kept.node.props["f.due"]).toBeUndefined();
  });
});

describe("template defaults", () => {
  function templates() {
    const g = graph();
    g.put(
      tagWith("task", ["f.owner", "owned", SYSTEM_IDS.viewCollapsedField], {
        [SYSTEM_IDS.extendsField]: [ref("base")],
      }),
    );
    g.put(seededTag("base", "base", ["f.area", "f.due"], AT));
    g.put(seededTag("other", "other", ["f.area", "f.due"], AT));
    g.put(node(TAG_IDS.templates, "Templates", {}, ["base", "task", "other"].map(pageId)));
    g.put(node(pageId("base"), "", { "f.area": [str("base")], "f.due": [str("2027-01-01")] }));
    g.put(node(pageId("other"), "", { "f.area": [str("other")], "f.due": [str("2027-01-02")] }));
    g.put(
      node(pageId("task"), "", {
        "f.area": [str("task"), str("extra")],
        "f.owner": [str("wrong kind"), ref("bo"), ref("ann")],
        "f.lead": [ref("ann")],
        owned: [str("private")],
        [SYSTEM_IDS.viewCollapsedField]: [str("row")],
      }),
    );
    return g;
  }

  test("another tag extending a shared ancestor leaves a cleared default alone", () => {
    const g = templates();
    g.put(tagWith("also", [], { [SYSTEM_IDS.extendsField]: [ref("base")] }));
    const { node: note } = planNodeAdd(g, { text: "note", tags: ["task"] }, "note", AT, rules);
    const value = str("2027-01-01");
    expect(note.props["f.due"]).toEqual([value]);
    const cleared = projectPropEdits(
      g,
      note,
      { unsetProps: [{ field: "f.due", value }] },
      AT,
      rules,
    );
    const gain = (tag: string) =>
      projectPropEdits(
        g,
        cleared.node,
        {
          setProps: [{ field: SYSTEM_IDS.typeField, value: ref(tag) }],
        },
        AT,
        rules,
      ).node;
    expect(gain("also").props["f.due"]).toBeUndefined();
    expect(gain("base").props["f.due"]).toEqual([value]);
  });

  test("bulk Update refreshes a row before its own default in either store order", () => {
    const g = templates();
    g.put(node(pageId("task"), ""));
    g.put(node(pageId("base"), "", {}, ["source"]));
    const source = node("source", "old", { [SYSTEM_IDS.typeField]: [ref("task")] });
    g.put(source);
    const { node: note } = planNodeAdd(g, { text: "note", tags: ["task"] }, "z", AT, rules);
    g.put(note);
    g.put(planNodeAdd(g, { text: "another", tags: ["task"] }, "a", AT, rules).node);
    g.put(node(pageId("task"), "", { "f.area": [str("task")] }));
    g.put({ ...source, text: "new" });
    const id = present(note.children[0], "the supplied row");
    const rows = [...g.values()];
    const plan = (nodes: KbNode[]) =>
      updates(StoreState.of(nodes), { tag: "task" }, AT, {
        ...rules,
        gesture: () => null,
        unlisted: [],
        checks: [],
        merges: [],
        held: [],
        onOpen: [],
      });
    const first = plan(rows);
    const last = plan(rows.toReversed());
    for (const change of [first, last]) {
      const copy = change.upserts.find((row) => row.id === id);
      expect(copy?.text).toBe("new");
      expect(copy?.props["f.area"]).toEqual([str("task")]);
    }
    expect(first.upserts[0]?.id).toBe("a");
    expect(first).toEqual(last);
  });

  test("view settings stay on the page even if the tag lists them", () => {
    const g = templates();
    const hops = "sys.f.lens.hops";
    const fields = [
      SYSTEM_IDS.lensQueryField,
      SYSTEM_IDS.lensFocusField,
      SYSTEM_IDS.viewSortField,
      hops,
    ];
    g.put(seededTag("task", "task", fields, AT));
    g.put(
      node(pageId("task"), "", {
        [SYSTEM_IDS.lensQueryField]: [str("[:find ?id]")],
        [SYSTEM_IDS.lensFocusField]: [ref("ann")],
        [SYSTEM_IDS.viewSortField]: [str("name")],
        [hops]: [{ t: "num", v: 2 }],
      }),
    );
    g.put(seededField(hops, "hops", "number", AT));
    g.put(seededField(SYSTEM_IDS.lensFocusField, "focus", "ref", AT));
    const { node: note } = planNodeAdd(g, { text: "note", tags: ["task"] }, "n", AT, rules);
    for (const field of fields) expect(note.props[field]).toBeUndefined();
  });

  test("a missing field without a source needs neither Trash nor type resolution", () => {
    const g = graph();
    g.put(seededTag("empty", "empty", ["unused"], AT));
    g.put(node("unused", "unused", { [SYSTEM_IDS.fieldTypeField]: [ref("custom")] }));
    const parents = spyOn(g, "parentOf");
    const reads = spyOn(g, "get");
    projectPropEdits(
      g,
      present(g.get("plain"), "plain"),
      {
        setProps: [{ field: SYSTEM_IDS.typeField, value: ref("empty") }],
      },
      AT,
      rules,
    );
    expect(parents).not.toHaveBeenCalledWith("unused");
    expect(reads).not.toHaveBeenCalledWith("custom");
  });

  test("only the tag’s fields fill, nearest first, with the values each field accepts", () => {
    const g = templates();
    const add = (id: string, tags: string[]) =>
      planNodeAdd(g, { text: id, tags }, id, AT, rules).node.props;
    const first = add("first", ["task"]);
    expect(first["f.area"]).toEqual([str("task")]);
    expect(first["f.owner"]).toEqual([ref("bo"), ref("ann")]);
    expect(first["f.due"]).toEqual([str("2027-01-01")]);
    expect(first["f.lead"]).toBeUndefined();
    expect(first.owned).toBeUndefined();
    expect(first[SYSTEM_IDS.viewCollapsedField]).toBeUndefined();
    const both = add("both", ["task", "other"]);
    expect(both["f.area"]).toEqual([str("task")]);
    expect(both["f.due"]).toEqual([str("2027-01-02")]);
  });

  test("held values, including empty text, and fill from win over defaults", () => {
    const g = templates();
    const plain = present(g.get("plain"), "plain");
    const edited = projectPropEdits(
      g,
      { ...plain, props: { "f.area": [str("")] } },
      {
        setProps: [
          { field: SYSTEM_IDS.typeField, value: ref("task") },
          { field: "f.owner", value: ref("ann") },
        ],
      },
      AT,
      rules,
    );
    expect(edited.node.props["f.area"]).toEqual([str("")]);
    expect(edited.node.props["f.owner"]).toEqual([ref("ann")]);
    expect(edited.node.props["f.due"]).toEqual([str("2026-11-14")]);
    expect(edited.node.props[TAG_IDS.applied]).toBeUndefined();
  });

  test("imports and rows under Templates get no defaults, and fields in Trash supply none", () => {
    const g = templates();
    const input = { text: "note", tags: ["task"] };
    for (const [id, extra] of [
      ["imported", { source: "import" }],
      ["inside", { parent: pageId("base") }],
    ] as const) {
      const { node: added } = planNodeAdd(g, { ...input, ...extra }, id, AT, rules);
      expect(added.props[TAG_IDS.applied]).toBeUndefined();
      expect(added.props["f.area"]).toBeUndefined();
    }
    g.put(node(SYSTEM_IDS.trash, "Trash", {}, ["f.area"]));
    expect(planNodeAdd(g, input, "live", AT, rules).node.props["f.area"]).toBeUndefined();
  });
});
