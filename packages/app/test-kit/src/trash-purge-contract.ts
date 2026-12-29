/**
 * Deleting for good what is in Trash, over every store backend (DESIGN.md →
 * Removal): that what a person was shown is what goes, and that everything
 * else is refused whole.
 */
import { expect } from "bun:test";
import { Effect } from "effect";
import type { ActionInvocation } from "@kb/contracts";
import { SYSTEM_IDS, present, seenOf, type DomainError, type KbNode, type NodeId } from "@kb/model";
import { nodePurgeDef, trashListDef } from "@kb/operations";
import { plainNode } from "./store-session.ts";
import {
  LONG_AGO,
  PERSON,
  TODAY,
  compared,
  planted,
  ref,
  restored,
  succeeded,
  type Property,
  type World,
} from "./trash-world.ts";

const { pinnedRoot, refTargetField, trash, typeField } = SYSTEM_IDS;
const A_VALUE: KbNode["props"][string] = [{ t: "str", v: "a value" }];

/** What is in Trash, or the part of it asked for. */
const listed = (world: World, input: Readonly<Record<string, unknown>> = {}) =>
  world
    .call({ id: trashListDef.id, input })
    .pipe(Effect.map((receipt) => trashListDef.outputSchema.parse(succeeded(receipt))));

/** A person's call to delete `ids` for good, as the list shows them to that person now. */
const asked = Effect.fn("trashContract.asked")(function* (world: World, ids: readonly NodeId[]) {
  const { seen } = yield* listed(world, { ids });
  return { id: nodePurgeDef.id, input: { ids }, seen: present(seen, "seen"), ...PERSON };
});

/** Every node as it is in the store, but for the stamp of its last write. */
const held = (nodes: ReadonlyMap<NodeId, KbNode>) => compared(nodes, true).nodes;

/** What was shown goes, with everything under it; nothing else is written but the list it was in. */
const whatWasShownGoes = Effect.fn("trashContract.purged")(function* (world: World) {
  for (const [run, names, going, list, shown = names] of [
    ["root", ["old"], ["old", "nested", "deep", "plain"], trash],
    // What was shown beside it and is not named stays.
    ["fewer", ["old"], ["old", "nested", "deep", "plain"], trash, ["old", "other"]],
    // One under another that is in Trash, alone; the one it is under stays, less it.
    ["inner", ["nested"], ["nested", "deep"], "old"],
    // One named beside what it is under is not another item.
    ["both", ["deep", "old", "other"], ["old", "nested", "deep", "plain", "other"], trash],
  ] as const) {
    const { id } = yield* planted(world, run);
    yield* world.write({
      upserts: [plainNode(id("by"), `see [[${id("deep")}]] and [[${id("nested")}]]`)],
      deletes: [],
    });
    const was = yield* world.stored;
    const call = yield* asked(world, shown.map(id));
    const receipt = yield* world.call({ ...call, input: { ids: names.map(id) } });
    expect(nodePurgeDef.outputSchema.parse(succeeded(receipt))).toEqual({
      deleted: going.length,
      referrers: { count: 1, first: [{ id: id("by"), text: "see deep and nested" }] },
    });
    const gone = new Set<NodeId>(going.map(id));
    const left = [...was].filter(([each]) => !gone.has(each));
    const holder = list === trash ? trash : id(list);
    const mended = left.map(([each, node]): [NodeId, KbNode] => [
      each,
      each === holder
        ? { ...node, children: node.children.filter((child) => !gone.has(child)) }
        : node,
    ]);
    expect(held(yield* world.stored)).toEqual(held(new Map(mended)));
  }
});

/**
 * The pin of a node that goes for good goes with it: it neither counts nor
 * refers to it. A pin someone wrote in or filed something under is a row as any
 * other, so it stays, and a row that only shows the node is known by what it is under.
 */
const pinsGoWithTheirNode = Effect.fn("trashContract.pins")(function* (world: World) {
  const { id } = yield* planted(world, "pins");
  const shows = (name: string, of: string, over: Partial<KbNode> = {}): KbNode => ({
    ...plainNode(id(name), ""),
    props: { [refTargetField]: [ref(id(of))] },
    ...over,
  });
  const pins = [
    shows("pin-old", "old"),
    shows("pin-deep", "deep"),
    shows("pin-last", "last"),
    shows("pin-named", "old", { text: "a name of its own" }),
    shows("pin-over", "deep", { children: [id("note")] }),
  ];
  const list = world.nodeOf(pinnedRoot) ?? plainNode(pinnedRoot, "Pinned");
  const pinned = { ...list, children: [...list.children, ...pins.map((pin) => pin.id)] };
  const upserts = [...pins, plainNode(id("note"), "note"), shows("shown", "nested"), pinned];
  yield* world.write({ upserts, deletes: [] });
  yield* world.write(world.movedTx(id("shown"), id("row")));

  const { items, referrers, seen } = yield* listed(world, { ids: [id("old")] });
  const stay = {
    count: 3,
    first: [
      { id: id("pin-named"), text: "a name of its own" },
      { id: id("pin-over"), text: "Pinned" },
      { id: id("shown"), text: "row" },
    ],
  };
  expect([items[0]?.nodes, items[0]?.referrers, referrers]).toEqual([4, stay, stay]);
  expect(Object.keys(present(seen, "seen").gone)).toEqual(
    expect.arrayContaining([id("pin-old"), id("pin-deep")]),
  );
  const purge = yield* asked(world, [id("old")]);
  expect(succeeded(yield* world.call(purge))).toEqual({ deleted: 4, referrers: stay });
  const left = (yield* world.stored).get(pinnedRoot)?.children;
  expect(left).toEqual([...list.children, ...["pin-last", "pin-named", "pin-over"].map(id)]);
  expect((yield* world.stored).has(id("pin-old"))).toBe(false);
  // A delete that is final takes the pin too; one to Trash leaves it, to show again when its node is back.
  succeeded(yield* world.call({ id: "node.delete", input: { id: id("last") }, ...PERSON }));
  const stored = yield* world.stored;
  expect(stored.has(id("pin-last"))).toBe(stored.has(id("last")));
});

/** What is done to a node between the time it is shown and the time a person says yes. */
const SINCE: Readonly<
  Record<
    string,
    (world: World, id: (name: string) => NodeId) => Effect.Effect<unknown, DomainError>
  >
> = {
  "a text in it was changed": (world, id) =>
    world.write({
      upserts: [{ ...present(world.nodeOf(id("deep")), "deep"), text: "other words" }],
      deletes: [],
    }),
  "a value was set on it": (world, id) => {
    const old = present(world.nodeOf(id("old")), "old");
    const props = { ...old.props, "f.of-old": A_VALUE };
    return world.write({
      upserts: [plainNode("f.of-old", "a field"), { ...old, props }],
      deletes: [],
    });
  },
  "a row was filed under it": (world, id) => world.write(world.movedTx(id("last"), id("deep"))),
  "it was restored": (world, id) => restored(world, id("old")),
};

/** A call that fails with `code` and writes nothing. */
const refusedWhole = Effect.fn("trashContract.refused")(function* (
  world: World,
  title: string,
  call: Pick<ActionInvocation, "id" | "input"> & Partial<ActionInvocation>,
  code: string,
) {
  const was = yield* world.stored;
  const receipt = yield* world.call(call);
  expect([title, receipt.status === "failed" ? receipt.code : receipt.status]).toEqual([
    title,
    code,
  ]);
  expect(held(yield* world.stored)).toEqual(held(was));
  return receipt.status === "failed" ? receipt.message : "";
});

/** A purge that is not a person's yes to what is there now takes nothing, not even the rest of what it names. */
const nothingElseIsPurged = Effect.fn("trashContract.notPurged")(function* (world: World) {
  const { id } = yield* planted(world, "never");
  const call = yield* asked(world, [id("old"), id("other")]);
  const { approved: _, ...unapproved } = call;
  for (const [title, by] of Object.entries({
    "an agent": { ...unapproved, actor: "agent" },
    "a command nobody answered": { ...unapproved, actor: "cli" },
    "a person who said no": { ...call, approved: false },
  } as const))
    yield* refusedWhole(world, title, by, "approval_required");
  const { seen, ...unseen } = call;
  yield* refusedWhole(world, "nothing was shown", unseen, "invalid_input");
  const input = { calls: [{ action: nodePurgeDef.id, input: call.input }] };
  yield* refusedWhole(world, "in a batch", { ...call, id: "node.batch", input }, "invalid_input");
  // Not in Trash, with one that is; and seen as it is, so that is not what refuses it.
  const row = present(world.nodeOf(id("row")), "row");
  const shown = present(seenOf([{ before: row, after: undefined }]), "seen");
  for (const force of [false, true])
    yield* refusedWhole(
      world,
      "not in Trash",
      {
        ...call,
        input: { ids: [id("old"), id("row")], force },
        seen: { ...seen, gone: { ...seen.gone, ...shown.gone } },
      },
      "conflict",
    );
  yield* refusedWhole(
    world,
    "not there",
    { ...call, input: { ids: [id("old"), "n-none"] } },
    "not_found",
  );
  yield* refusedWhole(world, "Trash", { ...call, input: { ids: [trash] } }, "conflict");
  for (const [title, change] of Object.entries(SINCE)) {
    const { id: each } = yield* planted(world, title.replaceAll(" ", "-"));
    const before = yield* asked(world, [each("old"), each("other")]);
    yield* change(world, each);
    for (const force of [false, true])
      yield* refusedWhole(
        world,
        title,
        { ...before, input: { ...before.input, force } },
        "conflict",
      );
  }
  // What was taken out of it since is out: it stays, and the rest goes.
  const { id: part } = yield* planted(world, "part");
  const before = yield* asked(world, [part("old")]);
  yield* restored(world, part("deep"), { to: null });
  expect(succeeded(yield* world.call(before))).toMatchObject({ deleted: 3 });
  expect((yield* world.stored).has(part("deep"))).toBe(true);
});

/** A node called what its id says. */
const node = (id: NodeId, props: KbNode["props"], children: NodeId[] = []): KbNode => ({
  ...plainNode(id, id.slice(2)),
  props,
  children,
});
/** What refuses to delete for good a field or a tag that `nodes` still have. */
const used = (name: string, nodes: string, them: string) =>
  `${name} is used on ${nodes}. Take it off ${them} first, or leave it in Trash.`;

/** A field with values and a tag with members stay with those who have them, forced or not, and the list says so beforehand. */
const whatIsUsedStays = Effect.fn("trashContract.used")(function* (world: World) {
  const field = { [typeField]: [ref(SYSTEM_IDS.field)] };
  const tag = { [typeField]: [ref(SYSTEM_IDS.tag)] };
  // In Trash: a list with a field on it, a tag whose one member goes too, and a field used by a node that cannot go.
  const upserts = [
    node("n-Priority", field),
    node("n-list", {}, ["n-Priority"]),
    node("n-Book", tag),
    node("n-member", { [typeField]: [ref("n-Book")] }),
    node("n-Pages", field),
    node("n-Shelf", tag),
    node("n-holder", { "n-Pages": A_VALUE }, ["n-Shelf"]),
    node("n-one", { "n-Priority": A_VALUE }),
    node("n-two", { "n-Priority": A_VALUE, [typeField]: [ref("n-Shelf")] }),
  ];
  yield* world.write({ upserts, deletes: [] });
  const roots = ["n-list", "n-Book", "n-member", "n-Pages", "n-holder"];
  for (const id of roots) yield* world.write(world.movedTx(id, trash));
  const refusedOf = (input: Readonly<Record<string, unknown>>) =>
    listed(world, input).pipe(
      Effect.map(({ items }) => Object.fromEntries(items.map(({ id, refused }) => [id, refused]))),
    );
  const [priority, shelf, pages, book] = [
    used("Priority", "2 nodes", "them"),
    used("Shelf", "1 node", "that node"),
    used("Pages", "1 node", "that node"),
    used("Book", "1 node", "that node"),
  ];
  expect(yield* refusedOf({})).toEqual({
    "n-list": priority,
    "n-Book": null,
    "n-member": null,
    "n-Pages": pages,
    "n-holder": shelf,
  });
  // What goes with it is what it was asked for with.
  expect(yield* refusedOf({ ids: ["n-Book"] })).toEqual({ "n-Book": book });
  for (const [ids, says] of [
    [["n-list"], priority],
    [["n-Priority"], priority],
    [["n-Book"], book],
    [["n-Pages", "n-member"], pages],
  ] as const) {
    const call = yield* asked(world, ids);
    for (const force of [false, true]) {
      const forced = { ...call, input: { ids, force } };
      expect(yield* refusedWhole(world, says, forced, "conflict")).toBe(says);
    }
  }
  expect(succeeded(yield* world.call(yield* asked(world, ["n-Book", "n-member"])))).toEqual({
    deleted: 2,
    referrers: { count: 0, first: [] },
  });
  // Taken off, it goes, and a plain reference to it holds nothing back.
  const words = ["n-one", "n-two"].map((id) => plainNode(id, "see [[n-Priority]]"));
  yield* world.write({ upserts: words, deletes: [] });
  expect(succeeded(yield* world.call(yield* asked(world, ["n-list"])))).toMatchObject({
    deleted: 2,
    referrers: { count: 2 },
  });
  // A system node is its owner's, and force is its owner's word.
  const own = plainNode("sys.contract.own", "own");
  yield* world.write({ upserts: [own], deletes: [] }, { systemWrites: "system" });
  yield* world.write(world.movedTx(own.id, trash), { systemWrites: "system" });
  const call = yield* asked(world, [own.id]);
  const why = yield* refusedWhole(world, "a system node", call, "forbidden");
  expect((yield* refusedOf({ ids: [own.id] }))[own.id]).toBe(why);
  succeeded(yield* world.call({ ...call, input: { ids: [own.id], force: true } }));
  expect((yield* world.stored).has(own.id)).toBe(false);
});

/** The list can be asked for some of what is there: by name, or by how long it has been there. */
const theListIsWhatIsAskedFor = Effect.fn("trashContract.asks")(function* (world: World) {
  const { id } = yield* planted(world, "asks");
  yield* world.write(world.movedTx(id("row"), trash));
  const dayless = plainNode(id("dayless"), "dayless");
  const place = present(world.nodeOf(trash), "Trash");
  yield* world.plant({
    upserts: [dayless, { ...place, children: [...place.children, dayless.id] }],
    deletes: [],
  });
  const idsOf = (input: Readonly<Record<string, unknown>>) =>
    listed(world, input).pipe(Effect.map(({ items }) => items.map((item) => item.id)));
  expect(yield* idsOf({})).toEqual(["old", "other", "row", "dayless"].map(id));
  // More days than it has been there, and none: what came today is not older than today.
  expect(yield* idsOf({ olderThanDays: 0 })).toEqual(["old", "other"].map(id));
  expect(yield* idsOf({ olderThanDays: 30 })).toEqual(["old", "other"].map(id));
  expect(yield* idsOf({ olderThanDays: 20_000 })).toEqual([]);
  expect(yield* idsOf({ ids: [id("row"), id("other")], olderThanDays: 1 })).toEqual([id("other")]);

  const { on, items, seen } = yield* listed(world, { ids: [id("deep"), id("nested"), id("row")] });
  expect(on).toBe(false);
  // One under another that is in Trash was put there with it, and is under that one now.
  expect(items).toMatchObject([
    { id: id("nested"), nodes: 2, at: LONG_AGO, from: { id: id("old"), text: "old" } },
    { id: id("row"), nodes: 3, at: TODAY },
  ]);
  const names = ["nested", "deep", "row", "under", "leaf"].map(id);
  expect(Object.keys(present(seen, "seen").gone).toSorted()).toEqual(names.toSorted());
  const whole = yield* listed(world);
  expect([whole.seen, whole.referrers]).toEqual([undefined, undefined]);
  // Who refers to them together is who is outside all of them.
  const naming = (name: string, of: string) => plainNode(id(name), `[[${id(of)}]]`);
  yield* world.write({
    upserts: [naming("by", "leaf"), naming("top", "nested"), naming("other", "row")],
    deletes: [],
  });
  yield* world.write(world.movedTx(id("by"), id("deep")));
  expect((yield* listed(world, { ids: [id("nested"), id("row")] })).referrers).toEqual({
    count: 2,
    first: [
      { id: id("other"), text: "row" },
      { id: id("top"), text: "nested" },
    ],
  });
  for (const [ids, code] of [
    [[id("top")], "conflict"],
    [["n-none"], "not_found"],
  ] as const)
    yield* refusedWhole(world, "asked for", { id: trashListDef.id, input: { ids } }, code);
});

/** The properties of a purge. It is asked whether Trash is on or not: what is there from before is still there. */
export const PURGE_PROPERTIES: readonly Property[] = [
  ["what was shown is what goes for good", "on", whatWasShownGoes],
  ["what was shown is what goes for good", "off", whatWasShownGoes],
  ["a pin goes for good with its node", "on", pinsGoWithTheirNode],
  ["a pin goes for good with its node", "off", pinsGoWithTheirNode],
  ["nothing goes for good but by a person's yes to it", "on", nothingElseIsPurged],
  ["a field or a tag in use does not go for good", "on", whatIsUsedStays],
  ["the list says what was asked of it", "off", theListIsWhatIsAskedFor],
];
