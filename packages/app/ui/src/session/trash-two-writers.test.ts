// @vitest-environment happy-dom
/**
 * What a page puts in Trash, takes back and makes again when someone else has
 * written since, whether the page was told of it before or not: nothing of
 * theirs is lost, the page ends up with what the server holds, and the history
 * goes on working.
 */
import fc from "fast-check";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bundledSeed } from "@kb/bundled";
import type { WireNode } from "@kb/contracts";
import { extensionNodeId, present, SYSTEM_IDS, trashRootOf, TRASH_FIELDS } from "@kb/model";
import { setPostAction, type ActionRequest } from "@/api/action";
import { mutations } from "@/actions/mutations";
import { resetPushLaneForTests } from "@/session/runtime";
import { useGraphStore } from "@/stores/graph.store";
import { useUiStore } from "@/stores/ui.store";
import { resetGraphStore } from "@/test-support/graph-store";
import { otherKb } from "@/test-support/other-kb";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { rankedFixture } from "@/test-support/ranked-fixture";

const AT = "2026-01-01T00:00:00.000Z";
const CORE = extensionNodeId("core");
const { trash, trashEnabledField, typeField } = SYSTEM_IDS;
const SHIPPED = new Set<string>([trash, trashEnabledField, ...TRASH_FIELDS, CORE]);
const on = { [trashEnabledField]: [{ t: "bool" as const, v: true }] };
const seed = bundledSeed(AT)
  .filter(({ id }) => SHIPPED.has(id))
  .map((node) =>
    node.id === CORE ? { ...node, children: [], props: { ...node.props, ...on } } : node,
  );

/** A row of the fixture: what is pasted goes under it. */
const OVER = "n.root-b";
const PASTED = ["one", "two", "three", "four"] as const;
const PASTE = "- one\n  - two\n    - three\n- four";

let server: ReturnType<typeof otherKb>;
const page = () => present(useGraphStore.getState().index, "the page's graph");
const said = () => useUiStore.getState().toasts.map(({ text }) => text);
/** What was sent has landed, and the page has heard what the server did. */
const told = async () => {
  await vi.advanceTimersByTimeAsync(300);
  server.tell();
  await vi.advanceTimersByTimeAsync(300);
};

async function open() {
  resetPushLaneForTests();
  resetGraphStore();
  useUiStore.setState({ wsStatus: "open", toasts: [] });
  const shipped = new Set(seed.map(({ id }) => id));
  const nodes: WireNode[] = [...seed, ...rankedFixture().filter(({ id }) => !shipped.has(id))];
  server = otherKb(nodes);
  useGraphStore.getState().hydrateFromWire(nodes, 1, "api");
  const pasted = await mutations.addTree(PASTE, "md", { parent: OVER, position: 0 });
  await told();
  return present(pasted, "a paste").ids;
}

beforeEach(() => {
  vi.useFakeTimers();
  setPostAction(null);
  syncPagePlugins([]);
  vi.stubGlobal("fetch", async (_url: string, init: { readonly body: string }) => {
    const call = JSON.parse(init.body) as ActionRequest;
    return new Response(JSON.stringify(await server.run(call)));
  });
});
afterEach(() => {
  resetPushLaneForTests();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  useUiStore.setState({ wsStatus: "idle", toasts: [] });
});

/** What someone else does to a pasted row, and the node of theirs that comes of it. */
const TOUCHES = {
  writes: (row: string) => server.write("node.update", { id: row, text: "theirs" }),
  files: (row: string) =>
    server.write("node.add", { id: `${row}-under`, text: "theirs", parent: row }),
  names: (row: string) =>
    server.write("node.add", { id: `${row}-by`, text: `see [[${row}]]`, parent: null }),
  tags: (row: string) =>
    server.write("node.update", {
      id: row,
      setProps: [{ field: typeField, value: { t: "ref", v: OVER } }],
    }),
} as const;
const touch = fc.record({
  how: fc.constantFrom<(keyof typeof TOUCHES)[]>("writes", "files", "names", "tags"),
  row: fc.nat({ max: PASTED.length - 1 }),
});

it("takes back and makes again a paste that someone else has touched since", async () => {
  const seen = { refused: 0, kept: 0, gone: 0 };
  /** The page holds what the server holds. */
  const agree = (ids: readonly string[]) => {
    const theirs = ids.flatMap((id) => [id, `${id}-under`, `${id}-by`]);
    for (const id of [...theirs, OVER, trash]) {
      const node = page().getNode(id);
      expect([id, node?.text, node?.children ?? []]).toEqual([
        id,
        server.text(id),
        server.children(id),
      ]);
    }
  };
  await fc.assert(
    fc.asyncProperty(
      fc.uniqueArray(touch, { minLength: 1, maxLength: 3, selector: ({ row }) => row }),
      fc.boolean(),
      async (touches, knows) => {
        const ids = await open();
        const rowOf = (at: number) => present(ids[at], "a pasted row");
        for (const { how, row } of touches) await TOUCHES[how](rowOf(row));
        if (knows) await told();

        const whereabouts = () =>
          ids.map((id) =>
            page().getNode(id) === undefined
              ? "gone"
              : trashRootOf(page().stored, id) === undefined
                ? "there"
                : "trash",
          );
        const theirsStand = () => {
          for (const { how, row } of touches) {
            const id = rowOf(row);
            expect(server.text(id)).toBe(how === "writes" ? "theirs" : PASTED[row]);
            if (how === "files") expect(server.children(id)).toContain(`${id}-under`);
            if (how === "tags") expect(server.values(id, typeField)).toHaveLength(1);
          }
        };

        await mutations.undo();
        await told();
        theirsStand();
        agree(ids);
        // Only a page that was not told is refused: it asked for good what is another's by now.
        if (knows) expect(said()).toEqual([]);
        if (said().length > 0) {
          seen.refused += 1;
          expect(whereabouts()).not.toContain("trash");
          useUiStore.setState({ toasts: [] });
          expect(await mutations.undo()).toBe(true);
          await told();
        }
        const undone = whereabouts();
        expect(undone).not.toContain("there");
        for (const { row } of touches) expect(undone[row]).toBe("trash");
        seen.kept += undone.filter((where) => where === "trash").length;
        seen.gone += undone.filter((where) => where === "gone").length;

        for (const step of ["redo", "undo", "redo"] as const) {
          expect(await mutations[step]()).toBe(true);
          await told();
          expect(said()).toEqual([]);
          theirsStand();
          agree(ids);
          const is = whereabouts();
          if (step === "redo") {
            expect(is).toEqual(PASTED.map(() => "there"));
            const [one, two, three, four] = ids;
            expect(server.children(OVER).slice(0, 2)).toEqual([one, four]);
            expect(server.children(rowOf(0))).toContain(two);
            expect(server.children(rowOf(1))).toContain(three);
          } else expect(is).toEqual(undone);
        }
      },
    ),
    {
      numRuns: 40,
      examples: [
        [[{ how: "names", row: 1 }], false],
        [[{ how: "writes", row: 1 }], true],
      ],
    },
  );
  for (const count of Object.values(seen)) expect(count).toBeGreaterThan(0);
}, 60_000);

it("deletes nothing for good that it put in Trash, when Trash was switched off since", async () => {
  const [one = "", two = ""] = await open();
  const off = { setProps: [{ field: trashEnabledField, value: { t: "bool", v: false } }] };
  await server.write("node.update", { id: CORE, ...off });
  await mutations.deleteNode(one);
  await told();
  expect([one, two].map((id) => [server.text(id), page().getNode(id)?.text])).toEqual([
    ["one", "one"],
    ["two", "two"],
  ]);
  const why =
    "“one” was to go to Trash, and by now it would be gone for good, so it was not deleted.";
  expect(said()).toEqual([`Not saved: ${why}`]);
  // It has heard by now, so the next one is meant.
  expect(await mutations.deleteNode(one)).toBe(true);
  await told();
  expect([server.text(one), page().getNode(two)]).toEqual([undefined, undefined]);
});
