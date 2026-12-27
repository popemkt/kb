import { Window } from "happy-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fieldContextOf,
  fieldUses,
  nodeCandidates,
  notePick,
  pickerRows,
  recordRecent,
  refCreationOf,
  REFERENCE_PICKS,
  referenceCandidates,
  refUses,
  type NodeMap,
  schemaOfGraph,
  WORKSPACE_ROOT_ID,
} from "@kb/ui-sdk";
import { fieldTypeValue, SYSTEM_IDS } from "@kb/model";
import { stubOutlineNode } from "@/catalog/fixtures";

const ref = { [SYSTEM_IDS.fieldTypeField]: [fieldTypeValue("ref")] };
const nodes: NodeMap = new Map([
  ["f.opts", stubOutlineNode({ id: "f.opts", text: "status", children: ["o.1"], props: ref })],
  [
    "f.tagged",
    stubOutlineNode({
      id: "f.tagged",
      text: "owner",
      props: { ...ref, [SYSTEM_IDS.targetTagField]: [{ t: "ref", v: "t.person" }] },
    }),
  ],
  [
    "f.query",
    stubOutlineNode({
      id: "f.query",
      text: "q",
      props: {
        ...ref,
        [SYSTEM_IDS.targetQueryField]: [{ t: "str", v: "[:find ?id :where [?n :node/id ?id]]" }],
      },
    }),
  ],
  ["f.open", stubOutlineNode({ id: "f.open", text: "link", props: ref })],
  ["n.a", stubOutlineNode({ id: "n.a", text: "a", props: { "f.open": [{ t: "ref", v: "x" }] } })],
  [
    "n.b",
    stubOutlineNode({
      id: "n.b",
      text: "b",
      props: {
        "f.open": [
          { t: "ref", v: "x" },
          { t: "ref", v: "y" },
        ],
      },
    }),
  ],
]);
const context = fieldContextOf({ schema: schemaOfGraph(nodes), nodes, queries: null });

describe("where a picker mints a new target", () => {
  it("an option goes under its field; a tagged field's target carries the tag", () => {
    expect(refCreationOf(context, "f.opts")).toEqual({ kind: "child", parentId: "f.opts" });
    expect(refCreationOf(context, "f.tagged")).toEqual({ kind: "tagged", tagId: "t.person" });
    expect(refCreationOf(context, "f.open")).toEqual({ kind: "root" });
  });

  it("a query-constrained field mints nothing: its members cannot be promised", () => {
    expect(refCreationOf(context, "f.query")).toBeNull();
  });
});

describe("how much a value is used", () => {
  /** A node of kb's own holding what the person's nodes hold. */
  const own = stubOutlineNode({
    id: "sys.x",
    text: "x",
    props: { "f.open": [{ t: "ref", v: "y" }], "f.opts": [{ t: "ref", v: "o.1" }] },
  });
  const held = new Map([...nodes, [own.id, own]]);

  it("counts the person's nodes that hold each value of a field, never kb's own", () => {
    expect(refUses(held, "f.open")).toEqual(
      new Map([
        ["x", 2],
        ["y", 1],
      ]),
    );
  });

  it("counts the person's nodes that hold each field, never kb's own", () => {
    const uses = fieldUses(held);
    expect(uses.get("f.open")).toBe(2);
    expect(uses.has("f.opts")).toBe(false);
  });

  it("counts none of a node in Trash", () => {
    const trash = stubOutlineNode({ id: SYSTEM_IDS.trash, text: "Trash", children: ["n.b"] });
    const thrown = new Map([...held, [trash.id, trash]]);
    expect(refUses(thrown, "f.open")).toEqual(new Map([["x", 1]]));
    expect(fieldUses(thrown).get("f.open")).toBe(1);
  });
});

/** A node under `parentId`, with a tag when `tag` names one. */
const nodeUnder = (id: string, text: string, parentId: string, tag?: string) =>
  stubOutlineNode({
    id,
    text,
    parentId,
    tags: tag === undefined ? [] : [{ id: `t.${tag}`, name: tag, state: "live", color: "gray" }],
  });

describe("the nodes a node picker offers", () => {
  const salts: NodeMap = new Map(
    [
      nodeUnder("n.shelf", "Kitchen **shelf**", WORKSPACE_ROOT_ID),
      nodeUnder("n.salt-1", "Salt", "n.shelf", "ingredient"),
      nodeUnder("n.salt-2", "Salt", WORKSPACE_ROOT_ID, "film"),
      nodeUnder("n.salt-3", "Salt", WORKSPACE_ROOT_ID),
      nodeUnder("n.pepper", "Pepper", "n.shelf"),
      nodeUnder("n.blank", "", "n.shelf"),
    ].map((made) => [made.id, made]),
  );
  const offered = (query: string) =>
    pickerRows(nodeCandidates(salts), { query }).map((row) =>
      row.kind === "item" ? [row.id, row.note] : row.name,
    );

  it("tells nodes of one name apart by the parent's name, else the first tag", () => {
    expect(offered("salt")).toEqual([
      ["n.salt-1", "Kitchen shelf"],
      ["n.salt-2", "film"],
      ["n.salt-3", undefined],
    ]);
    expect(offered("pepper")).toEqual([["n.pepper", undefined]]);
  });

  it("offers none in Trash, whatever a field allows", () => {
    const trash = stubOutlineNode({ id: SYSTEM_IDS.trash, text: "Trash", children: ["n.shelf"] });
    const shelf = { ...nodeUnder("n.shelf", "Shelf", trash.id), children: ["n.salt-1"] };
    const thrown = new Map([...salts, [shelf.id, shelf], [trash.id, trash]]);
    const all = new Set(thrown.keys());
    const ids = nodeCandidates(thrown, { allowed: all }).map(({ id }) => id);
    expect(ids).toContain("n.salt-2");
    expect(ids).not.toContain("n.shelf");
    expect(ids).not.toContain("n.salt-1");
  });

  it("offers one with no name by its id alone, never in the list with nothing typed", () => {
    expect(offered("").map(([id]) => id)).not.toContain("n.blank");
    expect(offered("blank")).toEqual([["n.blank", undefined]]);
  });
});

describe("the nodes a reference may point at", () => {
  const held: NodeMap = new Map(
    [
      nodeUnder("n.day", "Today", WORKSPACE_ROOT_ID),
      nodeUnder("n.row", "Row", "n.day"),
      nodeUnder("n.alpha", "Alpha", WORKSPACE_ROOT_ID),
      nodeUnder("n.beta", "Beta", WORKSPACE_ROOT_ID),
      nodeUnder("n.gamma", "Gamma", WORKSPACE_ROOT_ID),
    ].map((made) => [made.id, made]),
  );
  const first = (from: string | null, count: number) =>
    pickerRows(referenceCandidates(held, from), { query: "", limit: count }).map((row) => row.id);
  let dom: Window;

  beforeEach(() => {
    dom = new Window();
    vi.stubGlobal("localStorage", dom.localStorage);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("lead with those referenced lately, then those the outline last stood at", () => {
    for (const id of ["n.gamma", "n.day", "n.beta"]) recordRecent(id, () => true);
    expect(first(null, 3)).toEqual(["n.beta", "n.day", "n.gamma"]);
    notePick(REFERENCE_PICKS, "n.gamma");
    expect(first(null, 3)).toEqual(["n.gamma", "n.beta", "n.day"]);
  });

  it("do not lead with the node the reference is made in, nor one it is under", () => {
    for (const id of ["n.beta", "n.row", "n.day"]) recordRecent(id, () => true);
    expect(first("n.row", 2)).toEqual(["n.gamma", "n.beta"]);
  });
});
