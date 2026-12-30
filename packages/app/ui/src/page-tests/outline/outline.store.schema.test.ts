import { ONTOLOGY_IDS } from "@kb/ontologies";
import { ontologyScope } from "@kb/ontologies-ui";
/**
 * Scope decides which content the outline shows; it never decides what the
 * schema means. Under an ontology scope the projection holds members only,
 * and every field and tag lookup reads the whole graph through `schemaOf`.
 */
import { viewOptionNodes } from "@/fixtures/view-fields";
import { beforeAll, afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { WireNode } from "@kb/contracts";
import { cardinalityOf, present, SYSTEM_IDS } from "@kb/model";
import { bundledSeed } from "@kb/bundled";
import {
  formatPropValue,
  type EdnRunner,
  resolveAllowedRefIds,
  resolveAllowedRefIdsCached,
  resolveFieldTypeById,
  resolveProps,
  rowText,
  schemaOf,
  syncUiPlugins,
} from "@kb/ui-sdk";
import { setPostAction } from "@/api/action";
import { useGraphStore } from "@/stores/graph.store";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { backlinkRows, outlineNodes, useOutlineStore } from "@kb/outline-ui";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { rowKey } from "@/test-support/outline-store";

// The outline runs as the app boots it: its frame views provided, and the
// store's row walk wired to them.
beforeAll(() => syncPagePlugins([outlineUiPlugin]));
afterAll(() => syncUiPlugins([]));

const ISO = "2026-09-26T00:00:00.000Z";
const TAG = "t.svc";

function node(
  id: string,
  text: string,
  props: WireNode["props"] = {},
  children: string[] = [],
): WireNode {
  return { id, text, props, children, createdAt: ISO, updatedAt: ISO };
}

/** What `read` gives once the replica has answered every query it asks. */
function answered<T>(
  graph: ReturnType<typeof useGraphStore.getState>,
  read: (run: EdnRunner) => T,
): Promise<T> {
  return present(graph.queries, "replica queries").settle(read);
}

/**
 *   f.status: a single-valued ref field whose option set is its children
 *   opt.open, opt.done: the options (not members)
 *   n.a #svc, status = opt.done — a member
 *   n.opt #svc — a member whose parent is the (non-member) field f.list
 */
function wire(): WireNode[] {
  return [
    // The type field as seeded: its node says hidden, so no member draws it as a row.
    present(
      bundledSeed(ISO).find((n) => n.id === SYSTEM_IDS.typeField),
      SYSTEM_IDS.typeField,
    ),
    node(TAG, "service", { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }] }),
    node(
      "f.status",
      "status",
      {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
        [SYSTEM_IDS.fieldTypeField]: [{ t: "ref", v: SYSTEM_IDS.ftRef }],
        [SYSTEM_IDS.cardinalityField]: [{ t: "ref", v: SYSTEM_IDS.cardinalityOne }],
      },
      ["opt.open", "opt.done"],
    ),
    node("opt.open", "Open"),
    node("opt.done", "Done"),
    node("f.list", "list", { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }] }, [
      "n.opt",
    ]),
    node("n.a", "alpha", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: TAG }],
      "f.status": [{ t: "ref", v: "opt.done" }],
    }),
    node("n.opt", "option member", { [SYSTEM_IDS.typeField]: [{ t: "ref", v: TAG }] }),
    node("o.1", "Services", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: ONTOLOGY_IDS.ontologyTag }],
      [ONTOLOGY_IDS.ontoIncludeField]: [{ t: "ref", v: TAG }],
    }),
  ];
}

describe("schema lookups under an ontology scope", () => {
  beforeEach(() => {
    useGraphStore.getState().hydrateFromWire(wire(), 1, "fixtures");
    useGraphStore.getState().setScope(ontologyScope("o.1"));
  });

  it("the projection holds members only; the schema holds the whole graph", () => {
    const graph = useGraphStore.getState();
    expect(outlineNodes().has("f.status")).toBe(false);
    expect(outlineNodes().has(TAG)).toBe(false);
    expect(schemaOf(graph).has("f.status")).toBe(true);
    // A schema is one object per snapshot: leaving the scope, or expanding
    // and collapsing, does not make a new one (memos keyed on it survive).
    const scopedSchema = schemaOf(graph);
    graph.setScope(null);
    expect(schemaOf(useGraphStore.getState())).toBe(scopedSchema);
    useOutlineStore.getState().toggleCollapse(rowKey("n.a"));
    expect(schemaOf(useGraphStore.getState())).toBe(scopedSchema);
  });

  it("an option set, its display and its allowed refs resolve as unscoped", async () => {
    const graph = useGraphStore.getState();
    const schema = schemaOf(graph);
    const field = schema.get("f.status");
    expect(field?.children).toEqual(["opt.open", "opt.done"]);
    expect(resolveFieldTypeById("f.status", schema)).toBe("ref");
    expect(cardinalityOf(field?.props, () => undefined)).toBe("one");
    expect(formatPropValue({ t: "ref", v: "opt.done" }, schema)).toBe("Done");
    // The option set is a datalog answer: wait for the replica to give it.
    await answered(graph, (run) => resolveAllowedRefIds(field, schema, run));
    const allowed = resolveAllowedRefIdsCached("f.status", field, schema, graph.queries);
    expect(allowed === null ? null : [...allowed].toSorted()).toEqual(["opt.done", "opt.open"]);
    // The member's field row is named from the field node, not its raw id.
    const member = present(outlineNodes().get("n.a"), "member n.a");
    expect(resolveProps(member, schema).map((p) => p.fieldName)).toEqual(["status"]);
  });

  it("a member's tag chip names its non-member tag", () => {
    const member = present(outlineNodes().get("n.a"), "member n.a");
    expect(member.tags.map((t) => [t.id, t.name])).toEqual([[TAG, "service"]]);
  });

  it("zooming to a non-member tag leaves the scope", () => {
    useGraphStore.getState().zoomTo(TAG);
    const s = useGraphStore.getState();
    expect(s.pageScope).toBeNull();
    expect(s.rootNodeId).toBe(TAG);
  });

  it("a member parented by a non-member field hangs off the ontology in the breadcrumbs", () => {
    const graph = useGraphStore.getState();
    expect(outlineNodes().get("n.opt")?.parentId).toBe("o.1");
    graph.zoomTo("n.opt");
    const crumbs = useOutlineStore.getState().getBreadcrumbs();
    expect(crumbs.map((c) => c.id)).not.toContain("f.list");
  });
});

describe("a contextual reference under a scope", () => {
  it("renders its out-of-scope target's text, not the raw id", () => {
    const graph = [
      ...wire(),
      node("n.far", "far away"),
      node("n.ref", "", {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: TAG }],
        [SYSTEM_IDS.refTargetField]: [{ t: "ref", v: "n.far" }],
      }),
    ];
    useGraphStore.getState().hydrateFromWire(graph, 1, "fixtures");
    useGraphStore.getState().setScope(ontologyScope("o.1"));
    expect(outlineNodes().has("n.far")).toBe(false);
    const ref = present(outlineNodes().get("n.ref"), "member reference");
    expect(rowText(ref, schemaOf(useGraphStore.getState()))).toBe("far away");
  });
});

describe("a member's backlinks under a scope", () => {
  it("name a non-member that holds a reference to it", async () => {
    const graph = [
      ...wire(),
      // Not tagged, so not members: a row, and in it a reference to the member n.a.
      node("n.holder", "Reading list", {}, ["n.pointer"]),
      node("n.pointer", "", { [SYSTEM_IDS.refTargetField]: [{ t: "ref", v: "n.a" }] }),
    ];
    useGraphStore.getState().hydrateFromWire(graph, 1, "fixtures");
    useGraphStore.getState().setScope(ontologyScope("o.1"));
    const g = useGraphStore.getState();
    expect(outlineNodes().has("n.pointer")).toBe(false);
    const rows = await answered(g, (run) => backlinkRows(run, schemaOf(g), g.index, "n.a"));
    expect(rows).toContainEqual({
      id: "n.holder",
      text: "Reading list",
      tags: [],
      relations: [],
      mentions: true,
    });
    expect(rows.find((r) => r.id === "n.pointer")).toBeUndefined();
  });
});

describe("a backlink's typed relations", () => {
  it("word each field the referrer points here through from this side, and skip system fields", async () => {
    const graph = [
      ...wire(),
      node("f.influences", "influences", {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
        [SYSTEM_IDS.relationInverseField]: [{ t: "str", v: "influenced by" }],
      }),
      node("f.owner", "owner", { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }] }),
      // Written owner first, and listed in the order fields have.
      node("n.source", "Source", {
        "f.owner": [{ t: "ref", v: "n.a" }],
        "f.influences": [{ t: "ref", v: "n.a" }],
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: "n.a" }],
      }),
      node("n.mention", "mentions [[n.a]]"),
      node("f.notes", "notes", { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }] }),
      node("n.noted", "Noted", { "f.notes": [{ t: "str", v: "see [[n.a]]" }] }),
    ];
    useGraphStore.getState().hydrateFromWire(graph, 1, "fixtures");
    const g = useGraphStore.getState();
    const rows = await answered(g, (run) => backlinkRows(run, schemaOf(g), g.index, "n.a"));
    expect(rows.find((r) => r.id === "n.source")?.relations).toEqual([
      { field: "f.influences", lead: "", name: "influenced by", state: "live" },
      { field: "f.owner", lead: "as ", name: "owner", state: "live" },
    ]);
    // A token in the node's own text is a mention, in no field; one in a text value is in that field.
    expect(rows.find((r) => r.id === "n.mention")).toMatchObject({ relations: [], mentions: true });
    expect(rows.find((r) => r.id === "n.noted")).toMatchObject({
      relations: [{ field: "f.notes", lead: "as ", name: "notes", state: "live" }],
      mentions: false,
    });
  });
});

describe("a backlink's relation through a date", () => {
  it("names the date field a node is dated the day through, read by days' carrier", async () => {
    const graph = [
      ...wire(),
      node("f.due", "due", {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
        [SYSTEM_IDS.fieldTypeField]: [{ t: "ref", v: SYSTEM_IDS.ftDate }],
      }),
      // A day is the node holding its date as key, whatever its id.
      node("n.day", "Thu, Nov 12", { "sys.f.days.key": [{ t: "str", v: "2026-11-12" }] }),
      node("n.task", "Call the plumber", { "f.due": [{ t: "str", v: "2026-11-12" }] }),
    ];
    useGraphStore.getState().hydrateFromWire(graph, 1, "fixtures");
    const g = useGraphStore.getState();
    const rows = await answered(g, (run) => backlinkRows(run, schemaOf(g), g.index, "n.day"));
    expect(rows.find((r) => r.id === "n.task")?.relations).toEqual([
      { field: "f.due", lead: "as ", name: "due", state: "live" },
    ]);
  });
});

describe("transient prune reads content, not template slots", () => {
  /** A supertag templating a hidden and a visible field, and one root. */
  function graph(): WireNode[] {
    return [
      ...viewOptionNodes,
      node("t.task", "task", {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
        [SYSTEM_IDS.fieldsField]: [
          { t: "ref", v: "f.due" },
          { t: "ref", v: "f.secret" },
        ],
      }),
      node("f.due", "due", { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }] }),
      node("f.secret", "secret", {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
        [SYSTEM_IDS.showField]: [{ t: "ref", v: SYSTEM_IDS.showNever }],
      }),
      node("n.anchor", "anchor"),
    ];
  }

  function transient(props: WireNode["props"]): string {
    const store = useGraphStore.getState();
    store.hydrateFromWire(graph(), 1, "fixtures");
    store.applyTx([node("n.new", "", props)], []);
    useOutlineStore.getState().markTransient("n.new");
    useOutlineStore.getState().activateNode("n.new", 0);
    expect(useOutlineStore.getState().activeNodeId).toBe("n.new");
    useOutlineStore.getState().deactivateNode();
    return "n.new";
  }

  it("a blank node tagged with a templating supertag prunes on blur", async () => {
    setPostAction(async (invocation) => ({
      status: "succeeded",
      id: invocation.id,
      output: {},
      rev: 2,
    }));
    try {
      const id = transient({ [SYSTEM_IDS.typeField]: [{ t: "ref", v: "t.task" }] });
      await vi.waitFor(() => expect(outlineNodes().has(id)).toBe(false));
    } finally {
      setPostAction(null);
    }
  });

  it("a blank node holding a value in a hidden field is kept", () => {
    const id = transient({
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: "t.task" }],
      "f.secret": [{ t: "str", v: "keep me" }],
    });
    expect(outlineNodes().has(id)).toBe(true);
  });
});

describe("an unscoped schema", () => {
  it("is the projection's snapshot, and a collapse does not replace it", () => {
    useGraphStore.getState().hydrateFromWire(wire(), 1, "fixtures");
    const before = schemaOf(useGraphStore.getState());
    useOutlineStore.getState().toggleCollapse("tree/n.a");
    // Open or closed is the row's place's: the rows stay the snapshot's.
    expect(outlineNodes()).toBe(before);
    expect(schemaOf(useGraphStore.getState())).toBe(before);
  });
});
