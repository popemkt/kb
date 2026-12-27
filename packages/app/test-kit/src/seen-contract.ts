/**
 * The store contract's property of a call that says what it saw
 * (`ActionRequest.seen`), run over every adapter by `store-contract.ts`.
 */
import { expect } from "bun:test";
import { Effect } from "effect";
import { onWire, type ActionRequest } from "@kb/contracts";
import {
  present,
  seenOf,
  SYSTEM_IDS,
  type KbNode,
  type NodeId,
  type PropValue,
  type Seen,
} from "@kb/model";
import { IN_PROCESS_WIRE, invokeReceiptEffect, kbRuntimeLayer } from "@kb/runtime";
import {
  backendRoot,
  CONTRACT_AT as AT,
  openSession,
  plainNode,
  type StoreFactory,
} from "./store-session.ts";
import { raceAction } from "./writers-contract.ts";

/** A field of one value and one of many. */
const [NOTE, MARKS]: readonly [NodeId, NodeId] = ["f.seen-note", "f.seen-marks"];
const ONE: PropValue = { t: "ref", v: SYSTEM_IDS.cardinalityOne };
const FIELDS = [
  { ...plainNode(NOTE, "note"), props: { [SYSTEM_IDS.cardinalityField]: [ONE] } },
  plainNode(MARKS, "marks"),
];
const str = (v: string): PropValue => ({ t: "str", v });

/** What the caller saw: a page of three rows, the second with a row under it. */
function page(run: string) {
  const id = (name: string): NodeId => `n-${name}${run}`;
  const kid = plainNode(id("kid"), "a row under it");
  const above = plainNode(id("above"), "the row above");
  const row = {
    ...plainNode(id("row"), "the row"),
    children: [kid.id],
    props: { [NOTE]: [str("as it was")], [MARKS]: [str("a mark")] },
  };
  const other = plainNode(id("other"), "another row");
  const list = { ...plainNode(id("list"), "a page"), children: [above.id, row.id, other.id] };
  return { list, above, row, kid, other };
}
type Page = ReturnType<typeof page>;

/** What another writer does to it since, each writing the words `theirs`. */
const EDITS = {
  "the row's text": ({ row }) => [{ ...row, text: "theirs" }],
  "the row's value": ({ row }) => [{ ...row, props: { ...row.props, [NOTE]: [str("theirs")] } }],
  "a mark on the row": ({ row }) => [
    { ...row, props: { ...row.props, [MARKS]: [str("a mark"), str("theirs")] } },
  ],
  "the text under it": ({ kid }) => [{ ...kid, text: "theirs" }],
  "a new row under it": ({ row, kid }) => {
    const added = plainNode(`n-new-${kid.id}`, "theirs");
    return [{ ...row, children: [kid.id, added.id] }, added];
  },
  "the text above": ({ above }) => [{ ...above, text: "theirs" }],
  "another row's text": ({ other }) => [{ ...other, text: "theirs" }],
  "the order of the page": ({ list }) => [
    { ...list, text: "theirs", children: list.children.toReversed() },
  ],
} satisfies Record<string, (seen: Page) => KbNode[]>;
type Edit = keyof typeof EDITS;

const gone = (node: KbNode) => ({ before: node, after: undefined });
const retexted = (node: KbNode, text: string) => ({ before: node, after: { ...node, text } });
const revalued = (node: KbNode, field: NodeId, ...values: PropValue[]) => ({
  before: node,
  after: { ...node, props: { ...node.props, [field]: values } },
});
/** Every edit of what a delete of the row takes. */
const IN_ROW: readonly Edit[] = [
  "the row's text",
  "the row's value",
  "a mark on the row",
  "the text under it",
  "a new row under it",
];

/** What the caller asks: the call, what it saw it edit and delete, and the edits that meet that. */
const CALLS: Readonly<
  Record<
    string,
    {
      readonly call: (seen: Page) => { readonly id: string; readonly input: unknown };
      readonly saw: (seen: Page) => Seen | undefined;
      readonly meets: readonly Edit[];
    }
  >
> = {
  "deletes the row": {
    call: ({ row }) => ({ id: "node.delete", input: { id: row.id } }),
    saw: ({ row, kid }) => seenOf([gone(row), gone(kid)]),
    meets: IN_ROW,
  },
  "deletes it in a batch": {
    call: ({ row, other }) => ({
      id: "node.batch",
      input: {
        calls: [
          { action: "node.update", input: { id: other.id, position: 0 } },
          { action: "node.delete", input: { id: row.id } },
        ],
      },
    }),
    saw: ({ row, kid }) => seenOf([gone(row), gone(kid)]),
    meets: IN_ROW,
  },
  "writes the row's text": {
    call: ({ row }) => ({ id: "node.update", input: { id: row.id, text: "the" } }),
    saw: ({ row }) => seenOf([retexted(row, "the")]),
    meets: ["the row's text"],
  },
  "writes the text the row has": {
    call: ({ row }) => ({ id: "node.update", input: { id: row.id, text: row.text } }),
    saw: ({ row }) => seenOf([retexted(row, row.text)]),
    meets: ["the row's text"],
  },
  "sets the row's value": {
    call: ({ row }) => ({
      id: "node.update",
      input: { id: row.id, setProps: [{ field: NOTE, value: str("mine") }] },
    }),
    saw: ({ row }) => seenOf([revalued(row, NOTE, str("mine"))]),
    meets: ["the row's value"],
  },
  "clears it": {
    call: ({ row }) => ({
      id: "node.update",
      input: { id: row.id, unsetProps: [{ field: NOTE }] },
    }),
    saw: ({ row }) => seenOf([revalued(row, NOTE)]),
    meets: ["the row's value"],
  },
  "adds a mark": {
    call: ({ row }) => ({
      id: "node.update",
      input: { id: row.id, setProps: [{ field: MARKS, value: str("mine") }] },
    }),
    saw: ({ row }) => seenOf([revalued(row, MARKS, str("a mark"), str("mine"))]),
    meets: [],
  },
  "takes the mark off": {
    call: ({ row }) => ({
      id: "node.update",
      input: { id: row.id, unsetProps: [{ field: MARKS, value: str("a mark") }] },
    }),
    saw: ({ row }) => seenOf([revalued(row, MARKS)]),
    meets: [],
  },
  "puts other marks in their place": {
    call: ({ row }) => ({
      id: "node.update",
      input: {
        id: row.id,
        unsetProps: [{ field: MARKS }],
        setProps: [{ field: MARKS, value: str("mine") }],
      },
    }),
    saw: ({ row }) => seenOf([revalued(row, MARKS, str("mine"))]),
    meets: ["a mark on the row"],
  },
  "merges the row into the one above": {
    call: ({ row, above }) => ({ id: "node.merge", input: { id: row.id, into: above.id } }),
    saw: ({ row, above }) => seenOf([gone(row), retexted(above, above.text + row.text)]),
    meets: ["the row's text", "the row's value", "a mark on the row", "the text above"],
  },
};

/**
 * A call that says what it saw replaces no text and no value, and deletes no
 * node, another writer changed or added since, whether that landed before the call or while
 * it was under way: it is refused whole. Whatever else changed, it lands, and
 * what the other wrote is there either way. A call that landed and is sent
 * again is answered as done, not judged against what it left.
 */
export function callTakesOnlyWhatItSaw(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* backendRoot(makeStore);
        const theirs = yield* Effect.acquireRelease(
          Effect.sync(() => makeStore(root)),
          (store) => store.closeEffect,
        );
        const ctx = yield* Effect.acquireRelease(
          openSession(root),
          (session) => session.store.closeEffect,
        );
        yield* theirs.commitEffect({ upserts: FIELDS, deletes: [] }, { at: AT });
        let runs = 0;
        const holds = Effect.fn("storeContract.callTakesOnlyWhatItSaw")(function* (
          asked: string,
          edit: Edit,
          during: boolean,
        ) {
          const own = `-${(runs += 1)}`;
          const seen = page(own);
          yield* theirs.commitEffect({ upserts: Object.values(seen), deletes: [] }, { at: AT });
          const { call, saw, meets } = present(CALLS[asked], "a call of the table");
          const request: ActionRequest = {
            ...call(seen),
            seen: saw(seen),
            callId: `call${own}`,
          };
          const lands = theirs.commitEffect(
            { upserts: EDITS[edit](seen), deletes: [] },
            { at: AT },
          );
          if (!during) yield* lands;
          const { receipt } = yield* raceAction(ctx, request, during ? lands : Effect.void);
          expect(receipt).toMatchObject(
            meets.includes(edit)
              ? { status: "failed", code: "conflict" }
              : { status: "succeeded", id: request.id },
          );
          const written = (yield* theirs.loadEffect).filter((node) => node.id.endsWith(own));
          expect(JSON.stringify(written)).toContain("theirs");
          if (receipt.status === "failed") return;
          const again = yield* invokeReceiptEffect(ctx, onWire(IN_PROCESS_WIRE, request)).pipe(
            Effect.provide(kbRuntimeLayer(ctx)),
          );
          expect(again.status).toBe("succeeded");
        });
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the keys of the table above
        const edits = Object.keys(EDITS) as Edit[];
        // By turns each edit lands before one call and during the next.
        for (const [at, asked] of Object.keys(CALLS).entries())
          for (const [turn, edit] of edits.entries())
            yield* holds(asked, edit, (at + turn) % 2 === 1);
      }),
    ),
  );
}
