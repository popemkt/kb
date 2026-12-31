/**
 * Who refers to a node (DESIGN.md → Removal) is what a plain scan of every
 * node finds: each that holds it as a field, or names it in words, in a
 * value, in a query, in a view's filter, in a layout, on a canvas or by its
 * day, save in a field that does not keep what it names. It is a promise of
 * the index, so it holds for both forms one has here, asked first or after
 * any writes, and through a store of every backend, for the session that
 * wrote and for one that hears of it.
 *
 * The scan reads no carrier. Every value a run writes is one of `WAYS`, so
 * what a value names is known by which it was written as.
 */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { BUNDLED_CARRIERS } from "@kb/bundled";
import { CANVAS_IDS, stringifyCanvasDoc } from "@kb/canvas";
import { DAYS_IDS } from "@kb/days";
import {
  SYSTEM_IDS,
  txIntegrityError,
  type KbNode,
  type NodeId,
  type StoredGraph,
  type StoreTx,
} from "@kb/model";
import { GraphIndex, RemoteIndex, derivedWith, type NodeIndex } from "@kb/query";
import { CONTRACT_AT } from "@kb/test-kit";
import { bunFileSystemLayer } from "../src/platform.ts";
import { openKb, reload } from "../src/session.ts";
import { STORE_BACKENDS, createStore } from "../src/store-selection.ts";

const id = (n: number) => `01KZ0000000000000000REFER${n}`;
/** What refers and is referred to; {@link FIELDS} among them. */
const IDS = [1, 2, 3, 4, 5, 6, 7].map(id);
/** Those a node may hold values of. Each is a node too, so it is retyped, marked weak, named and deleted. */
const FIELDS = [id(5), id(6), id(7)] as const;
const DAYS = ["2026-12-26", "2026-12-27"] as const;

const doc = (nodeId: NodeId) =>
  stringifyCanvasDoc({
    nodes: [{ id: "card", type: "node", nodeId, x: 0, y: 0, width: 1, height: 1 }],
    edges: [],
  });

/** `to` with its last character given by its code after `escape`, as a text that is read may spell it. */
const spelled = (to: NodeId, escape: string) =>
  `${to.slice(0, -1)}${escape}${to.slice(-1).charCodeAt(0).toString(16)}`;
const UNICODE = String.raw`\u00`;

const asking = (to: NodeId) =>
  `[:find ?id :where [?p :node/id "${to}"] [?p :node/child ?n] [?n :node/id ?id]]`;

/** The ways a text names a node, each in any field, or in `field` alone. */
const WAYS: readonly { readonly field?: NodeId; readonly of: (id: NodeId) => string }[] = [
  { of: (to) => `see [[${to}]]` },
  { of: (to) => `see [[${to}|by name]] too` },
  { of: asking },
  { of: (to) => asking(spelled(to, UNICODE)) },
  { of: (to) => `[:find ?id :where [?n :f/${to} _] [?n :node/id ?id]]` },
  { field: SYSTEM_IDS.viewFilterField, of: (to) => `{:field ${to} :eq "words"}` },
  { field: SYSTEM_IDS.viewFilterField, of: (to) => `{:field f.words :eq "${to}"}` },
  {
    field: SYSTEM_IDS.layoutField,
    of: (to) => JSON.stringify({ tabs: [{ id: "pane", path: `/node/${to}` }] }),
  },
  {
    field: SYSTEM_IDS.layoutField,
    of: (to) => JSON.stringify({ tabs: [{ id: "pane", path: `/node/${spelled(to, "%")}` }] }),
  },
  { field: CANVAS_IDS.canvasField, of: doc },
  { field: CANVAS_IDS.canvasField, of: (to) => doc(to).replace(to, () => spelled(to, UNICODE)) },
];
/** What names nobody, though it holds an id: words around one, and a query's other strings. */
const IDLE = [
  `about ${id(1)}`,
  `\`[[${id(1)}]]\``,
  `[:find ?n :where [?n :node/text "${id(1)}"]]`,
] as const;

const str = (v: string) => ({ t: "str" as const, v });
const ref = (v: NodeId) => ({ t: "ref" as const, v });

/** Whether `field` says in `nodes` that its values do not keep what they name. */
const isWeak = (nodes: ReadonlyMap<NodeId, KbNode>, field: NodeId) =>
  nodes.get(field)?.props[SYSTEM_IDS.weakField]?.[0]?.v === true;

/** The nodes among `nodes` that refer to `to`, by reading every one of them. */
function scan(all: Iterable<KbNode>, to: NodeId): NodeId[] {
  const nodes = new Map([...all].map((node) => [node.id, node]));
  const days = new Set((nodes.get(to)?.props[DAYS_IDS.keyField] ?? []).map(({ v }) => v));
  const isDate = (field: NodeId) =>
    nodes.get(field)?.props[SYSTEM_IDS.fieldTypeField]?.[0]?.v === SYSTEM_IDS.ftDate;
  const names = (field: NodeId, value: KbNode["props"][string][number]) =>
    value.t === "ref"
      ? value.v === to
      : WAYS.some((way) => (way.field ?? field) === field && way.of(to) === value.v) ||
        (isDate(field) && days.has(value.v));
  return [...nodes.values()]
    .filter(
      ({ text, props }) =>
        WAYS.slice(0, 2).some((way) => way.of(to) === text) ||
        Object.entries(props).some(
          ([field, values]) =>
            field === to || (!isWeak(nodes, field) && values.some((value) => names(field, value))),
        ),
    )
    .map((node) => node.id)
    .toSorted();
}

const anId = fc.constantFrom(...IDS);
const aField = fc.constantFrom(...FIELDS);
/** One value and the field it is in: the text of a way, a reference, a day, or what names nobody. */
const aValue: fc.Arbitrary<readonly [NodeId, KbNode["props"][string][number]]> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc
      .record({ way: fc.constantFrom(...WAYS), to: anId, field: aField })
      .map(({ way, to, field }) => [way.field ?? field, str(way.of(to))] as const),
  },
  { weight: 2, arbitrary: fc.tuple(aField, anId.map(ref)) },
  { weight: 2, arbitrary: fc.tuple(aField, fc.constantFrom(...DAYS).map(str)) },
  { weight: 1, arbitrary: fc.tuple(aField, fc.constantFrom(...IDLE).map(str)) },
  // Tagged with it, and it extends another: a node is of both, and refers to its own tag alone.
  { weight: 1, arbitrary: fc.tuple(fc.constant(SYSTEM_IDS.typeField), anId.map(ref)) },
);

interface Written {
  readonly id: NodeId;
  readonly text: string;
  readonly values: readonly (readonly [NodeId, KbNode["props"][string][number]])[];
  readonly type: NodeId;
  readonly weak: boolean;
  readonly day: string | undefined;
  readonly extending: boolean;
  readonly children: readonly NodeId[];
}

const written: fc.Arbitrary<Written> = fc.record({
  id: anId,
  text: fc.oneof(
    fc.record({ way: fc.constantFrom(...WAYS), to: anId }).map(({ way, to }) => way.of(to)),
    fc.constantFrom("", ...IDLE),
  ),
  values: fc.array(aValue, { maxLength: 4 }),
  type: fc.constantFrom(SYSTEM_IDS.ftText, SYSTEM_IDS.ftRef, SYSTEM_IDS.ftDate),
  weak: fc.boolean(),
  day: fc.constantFrom(undefined, ...DAYS),
  extending: fc.boolean(),
  children: fc.subarray(IDS, { maxLength: 2 }),
});

/** `write` as the node it leaves: a field with a type and a mark, any other node with its day and what it extends. */
function nodeOf(write: Written): KbNode {
  const props: Record<NodeId, KbNode["props"][string][number][]> = {};
  for (const [field, value] of write.values) (props[field] ??= []).push(value);
  if (FIELDS.some((field) => field === write.id)) {
    props[SYSTEM_IDS.fieldTypeField] = [ref(write.type)];
    if (write.weak) props[SYSTEM_IDS.weakField] = [{ t: "bool", v: true }];
  } else if (write.day !== undefined) props[DAYS_IDS.keyField] = [str(write.day)];
  // A filter is a view node's setting.
  if (props[SYSTEM_IDS.viewFilterField] !== undefined)
    props[SYSTEM_IDS.viewField] = [ref("sys.view.outline.list")];
  // To a node that comes later, so no chain closes.
  const next = IDS[IDS.indexOf(write.id) + 1];
  if (write.extending && next !== undefined) props[SYSTEM_IDS.extendsField] = [ref(next)];
  return {
    id: write.id,
    text: write.text,
    props,
    children: write.children.filter((child) => child !== write.id),
    createdAt: CONTRACT_AT,
    updatedAt: CONTRACT_AT,
  };
}

/** Every node there and naming nobody, so that a store can take a value that names one. */
const ALL_THERE: StoreTx = {
  upserts: IDS.map((each) =>
    nodeOf({
      id: each,
      text: "",
      values: [],
      type: SYSTEM_IDS.ftText,
      weak: false,
      day: undefined,
      extending: false,
      children: [],
    }),
  ),
  deletes: [],
};

const aTx: fc.Arbitrary<StoreTx> = fc.record({
  upserts: fc
    .uniqueArray(written, { selector: (write) => write.id, maxLength: 3 })
    .map((writes) => writes.map(nodeOf)),
  deletes: fc.uniqueArray(anId, { maxLength: 1 }),
});

/** Every node asked for, alone and with the others, as `index` answers and as a scan of what it holds does. */
function agrees(index: NodeIndex): void {
  const scanned = new Map(IDS.map((to) => [to, scan(index.allNodes(), to)]));
  expect(index.referrersOf(IDS)).toEqual(scanned);
  for (const to of IDS) expect(index.referrersOf([to]).get(to)).toEqual(scanned.get(to));
}

/** The two forms an index has: one with its engine, and the node table a host keeps beside an engine elsewhere. */
const FORMS: Record<string, (nodes: KbNode[]) => NodeIndex> = {
  "an index and its engine": (nodes) =>
    new GraphIndex(nodes, { derived: derivedWith({ carriers: BUNDLED_CARRIERS }) }),
  "a node table whose engine is elsewhere": (nodes) =>
    new RemoteIndex(
      nodes,
      { carriers: BUNDLED_CARRIERS },
      () => ({ send: () => {}, listen: () => {}, terminate: () => {} }),
      { set: () => () => {} },
    ),
};

describe.each(Object.entries(FORMS))("who refers to a node, in %s", (_form, make) => {
  test("is what a plain scan finds, first asked at any point and after every write", () => {
    fc.assert(
      fc.property(
        fc.array(aTx, { maxLength: 6 }),
        fc.nat({ max: 6 }),
        fc.boolean(),
        (writes, first, virtual) => {
          const index = make([]);
          for (const [at, tx] of writes.entries()) {
            if (at >= first) agrees(index);
            if (virtual && at % 2 === 1) index.withVirtual(tx.upserts);
            else index.applyTx(tx);
          }
          agrees(index);
        },
      ),
      { numRuns: 400 },
    );
  });
});

/**
 * What of `tx` a commit over `stored` takes: of each node the children no
 * other has and the values that fit their field and name a node that is
 * there, and a delete that leaves the outline whole.
 */
function fitting(stored: StoredGraph, tx: StoreTx): StoreTx {
  let fits: StoreTx = { upserts: [], deletes: [] };
  const tried = (next: StoreTx) => {
    const taken = txIntegrityError(stored, next) === null;
    if (taken) fits = next;
    return taken;
  };
  for (const node of tx.upserts) {
    const { upserts } = fits;
    let kept: KbNode = { ...node, props: {}, children: [] };
    const grown = (more: KbNode) => {
      if (tried({ upserts: [...upserts, more], deletes: [] })) kept = more;
    };
    grown(kept);
    for (const child of node.children) grown({ ...kept, children: [...kept.children, child] });
    for (const [field, values] of Object.entries(node.props))
      for (const value of values)
        grown({
          ...kept,
          props: { ...kept.props, [field]: [...(kept.props[field] ?? []), value] },
        });
  }
  for (const gone of tx.deletes.filter((each) => stored.has(each)))
    tried({ ...fits, deletes: [...fits.deletes, gone] });
  return fits;
}

describe.each([...STORE_BACKENDS])("who refers to a node, over a %s store", (backend) => {
  test("is one answer for the session that wrote, one that hears of it, and one opened after", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(aTx, { minLength: 4, maxLength: 5 }), async (writes) => {
        const root = await mkdtemp(join(tmpdir(), "kb-referrers-"));
        try {
          await Effect.runPromise(
            createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer)),
          );
          await mkdir(join(root, ".kb", "queries"), { recursive: true });
          await writeFile(join(root, ".kb", "queries", "asks.edn"), asking(id(1)));
          const [writer, reader] = [await openKb(root), await openKb(root)];
          agrees(reader.index);
          for (const tx of [ALL_THERE, ...writes]) {
            // Exercise the index even on imported data a validation would refuse,
            // such as a period key on an untagged node. Apply the store's actual ranks.
            const committed = await Effect.runPromise(
              writer.store.commitEffect(fitting(writer.index.stored, tx), { at: CONTRACT_AT }),
            );
            writer.index.applyTx(committed.tx);
            await reload(reader);
            agrees(writer.index);
            agrees(reader.index);
          }
          const after = await openKb(root);
          agrees(after.index);
          expect(after.index.referrersOf([id(1)]).get(id(1))).toContain("sys.query.asks");
          for (const ctx of [writer, reader, after]) await Effect.runPromise(ctx.store.closeEffect);
        } finally {
          await rm(root, { recursive: true, force: true });
        }
      }),
      { numRuns: 6 },
    );
  });
});
