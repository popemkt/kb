/**
 * A place kb chooses is never in Trash (DESIGN.md → Removal), for every
 * place kb files into without being told where, over every backend: with the
 * place itself in Trash, and with what holds it there, what is filed is out
 * of Trash, the place is back where it was, and the answer names what came
 * out, once.
 *
 * A place joins by a row of {@link STANDING}. An action whose answer can say
 * `restored` and has no row fails the last case, so a family that files into
 * a list of its own cannot leave this out.
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Schema } from "effect";
import { CANVAS_IDS, CanvasView } from "@kb/canvas";
import { CAPTURE_CONTRACT, CAPTURE_PAIR_CODE, CAPTURE_SUBMIT, type KbContext } from "@kb/contracts";
import { extensionNodeId, hostViewIds, present, type NodeId } from "@kb/model";
import { reloadEffect } from "@kb/operations";
import { pointHomeAt, trashSetting } from "@kb/test-kit";
import { invoke } from "../src/invoke.ts";
import { kbRuntimeLayer } from "../src/layers.ts";
import { bunFileSystemLayer } from "../src/platform.ts";
import { resetRegistryCache } from "../src/registry.ts";
import { openKb } from "../src/session.ts";
import { createStore, STORE_BACKENDS, type StoreBackend } from "../src/store-selection.ts";

/** A store that is also the person's home store, and what each row asks of it. */
interface World {
  readonly ctx: KbContext;
  readonly ask: (id: string, input: unknown) => Promise<unknown>;
  /** The node `node.add` makes of `input`. */
  readonly add: (input: Record<string, unknown>) => Promise<NodeId>;
  /** A new kb root beside this one. */
  readonly otherRoot: () => Promise<string>;
}

/** What a filing answered, and the node it filed. */
interface Filing {
  readonly output: unknown;
  readonly node: NodeId;
}

interface Standing {
  readonly action: string;
  /** What the action needs before it can file anything. */
  readonly before?: (world: World) => Promise<unknown>;
  readonly file: (world: World) => Promise<Filing>;
  /** Its place, where that is not the parent of what it files. */
  readonly place?: "itself";
  /** Why its answer does not say what came out; every other one says it. */
  readonly silent?: string;
}

const idIn = (output: unknown): NodeId =>
  Schema.decodeUnknownSync(Schema.Struct({ id: Schema.String }))(output).id;

/** A filing whose answer is the node, as `id`. */
const byId =
  (action: string, input: (world: World) => unknown) =>
  async (world: World): Promise<Filing> => {
    const output = await world.ask(action, await input(world));
    return { output, node: idIn(output) };
  };

/** The gallery's `save into`, a list of the person's own. */
const library = async ({ ask, add }: World) => {
  const v = await add({ text: "Library", parent: null });
  const value = { field: "sys.f.gallery.save-into", value: { t: "ref", v } };
  await ask("node.update", { id: extensionNodeId("gallery"), setProps: [value] });
};

const PICTURE = "https://api.openverse.org/picture.png";

/** Places whose way in is held by a contract of their own, by the action. */
const HELD_ELSEWHERE: ReadonlyMap<string, string> = new Map([
  ["node.restore", "the place is the person's; trash-contract.ts"],
  ["ext.locations.open", "needs a root that is served; locations-contract.test.ts"],
]);

const STANDING: readonly Standing[] = [
  { action: "node.add", file: byId("node.add", () => ({ text: "A note" })) },
  {
    action: "node.addTree",
    file: async ({ ask }) => {
      const output = await ask("node.addTree", { outline: "- One\n  - Two" });
      const { ids } = Schema.decodeUnknownSync(
        Schema.Struct({ ids: Schema.NonEmptyArray(Schema.String) }),
      )(output);
      return { output, node: ids[0] };
    },
  },
  {
    action: CAPTURE_SUBMIT,
    silent: "a capture's receipt is read by a device, not by a person",
    file: async ({ ask }) => {
      const output = await ask(CAPTURE_SUBMIT, {
        version: CAPTURE_CONTRACT,
        captureId: crypto.randomUUID(),
        capturedAt: "2026-03-04T12:00:00.000Z",
        text: "From a phone",
      });
      const { nodeId } = Schema.decodeUnknownSync(Schema.Struct({ nodeId: Schema.String }))(output);
      return { output, node: nodeId };
    },
  },
  { action: "ext.days.today", place: "itself", file: byId("ext.days.today", () => ({})) },
  {
    action: "view.propose",
    file: byId("view.propose", async ({ add }) => {
      const host = await add({ text: "Board", parent: null });
      return { view: CanvasView.id, host, params: { id: host } };
    }),
  },
  {
    action: "ext.canvas.camera.migrate",
    file: async ({ ctx, ask, add }) => {
      const camera = {
        projection: "3d",
        pose: { position: [1, 2, 3], target: [0, 0, 0], up: [0, 1, 0] },
      };
      const doc = JSON.stringify({ nodes: [], edges: [], camera });
      const canvas = await add({
        text: "Board",
        tags: ["canvas"],
        props: [{ field: CANVAS_IDS.canvasField, value: { t: "str", v: doc } }],
      });
      const output = await ask("ext.canvas.camera.migrate", {});
      const [view] = hostViewIds(present(ctx.index.getNode(canvas), canvas));
      return { output, node: present(view, "the canvas's view node") };
    },
  },
  {
    action: "ext.gallery.capture",
    before: library,
    file: byId("ext.gallery.capture", () => ({ url: PICTURE, text: "A picture" })),
  },
  {
    action: "ext.gallery.save",
    before: library,
    file: byId("ext.gallery.save", () => ({
      source: "sys.gallery.source.openverse",
      result: { id: "1", title: "A picture", thumb: PICTURE, image: PICTURE, page: PICTURE },
    })),
  },
  {
    action: "ext.locations.register",
    file: byId("ext.locations.register", async ({ otherRoot }) => ({ path: await otherRoot() })),
  },
  {
    action: CAPTURE_PAIR_CODE,
    file: async ({ ask }) => {
      const output = await ask(CAPTURE_PAIR_CODE, {});
      const { deviceId } = Schema.decodeUnknownSync(Schema.Struct({ deviceId: Schema.String }))(
        output,
      );
      return { output, node: deviceId };
    },
  },
];

const RestoredAnswer = Schema.Struct({
  restored: Schema.optional(Schema.Array(Schema.Struct({ id: Schema.String }))),
});
/** What an answer says came out of Trash. */
const saidIn = (output: unknown): readonly NodeId[] | undefined =>
  Schema.decodeUnknownSync(RestoredAnswer)(output).restored?.map(({ id }) => id);

/** The place at the top of what holds `place`: a box made for it where nothing does. */
async function holderOf(world: World, place: NodeId): Promise<NodeId> {
  const { stored } = world.ctx.index;
  const above = stored.parentOf(place);
  if (above === undefined) {
    const box = await world.add({ text: "A box", parent: null });
    await world.ask("node.update", { id: place, parent: box, force: true });
    return box;
  }
  const next = stored.parentOf(above);
  return next === undefined ? above : holderOf(world, above);
}

function standingPlaces(backend: StoreBackend): void {
  describe(`a place kb chooses is never in Trash: ${backend}`, () => {
    let scratch: string;
    let world: World;
    let restoreHome: () => void;
    let restoreNetwork: () => void;
    beforeAll(async () => {
      scratch = await realpath(await mkdtemp(join(tmpdir(), "kb-standing-places-")));
      let roots = 0;
      const otherRoot = async () => {
        roots += 1;
        const root = join(scratch, `root-${roots}`);
        await mkdir(root);
        await Effect.runPromise(
          createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer)),
        );
        return root;
      };
      const root = await otherRoot();
      restoreHome = pointHomeAt(root);
      const network = spyOn(globalThis, "fetch").mockImplementation(
        Object.assign(
          () =>
            Promise.resolve(
              new Response(new Uint8Array([1]), { headers: { "content-type": "image/png" } }),
            ),
          { preconnect: () => {} },
        ),
      );
      restoreNetwork = () => network.mockRestore();
      const ctx = await openKb(root);
      await invoke(ctx, trashSetting(true));
      const ask = async (id: string, input: unknown) => {
        const receipt = await invoke(ctx, { id, input, actor: "cli", approved: true });
        if (receipt.status !== "succeeded") throw new Error(JSON.stringify(receipt));
        // A family may have written it in a session of its own.
        await Effect.runPromise(reloadEffect(ctx).pipe(Effect.provide(kbRuntimeLayer(ctx))));
        return receipt.output;
      };
      const add = async (input: Record<string, unknown>) => idIn(await ask("node.add", input));
      world = { ctx, ask, add, otherRoot };
      // Every family files here, one a store starts without too.
      const Families = Schema.Struct({
        extensions: Schema.Array(Schema.Struct({ name: Schema.String, enabled: Schema.Boolean })),
      });
      const { extensions } = Schema.decodeUnknownSync(Families)(await ask("kb.manifest", {}));
      for (const { name, enabled } of extensions)
        if (!enabled) await ask("extension.switch", { name, on: true });
    });
    afterAll(async () => {
      restoreNetwork();
      restoreHome();
      await rm(scratch, { recursive: true, force: true });
      resetRegistryCache();
    });

    for (const { action, before, file, place: own, silent } of STANDING)
      test(action, async () => {
        const { ctx, ask } = world;
        const inTrash = (id: NodeId) => ctx.index.trashed.has(id);
        await before?.(world);
        const first = await file(world);
        const place =
          own === "itself"
            ? first.node
            : present(ctx.index.stored.parentOf(first.node), "it is filed somewhere");
        expect(saidIn(first.output)).toBeUndefined();

        for (const goes of [place, await holderOf(world, place)]) {
          const above = ctx.index.stored.parentOf(goes);
          await ask("node.delete", { id: goes, force: true });
          expect(inTrash(place)).toBe(true);

          const filed = await file(world);
          expect(inTrash(filed.node)).toBe(false);
          expect(own === "itself" ? filed.node : ctx.index.stored.parentOf(filed.node)).toBe(place);
          expect(ctx.index.stored.parentOf(goes)).toBe(above);
          expect(saidIn(filed.output)).toEqual(silent === undefined ? [goes] : undefined);
          // It is out of Trash now, so the next one has nothing to say.
          expect(saidIn((await file(world)).output)).toBeUndefined();
        }
      });

    test("every action whose answer can say what came out is held here", async () => {
      const Manifest = Schema.Struct({
        actions: Schema.Array(
          Schema.Struct({
            id: Schema.String,
            aliasOf: Schema.optional(Schema.String),
            outputSchema: Schema.optional(
              Schema.Struct({
                properties: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
              }),
            ),
          }),
        ),
      });
      const Said = Schema.Struct({ type: Schema.Literal("array") });
      const { actions } = Schema.decodeUnknownSync(Manifest)(await world.ask("kb.manifest", {}));
      const saying = actions.filter(
        ({ aliasOf, outputSchema }) =>
          aliasOf === undefined && Schema.is(Said)(outputSchema?.properties?.["restored"]),
      );
      const held = STANDING.filter(({ silent }) => silent === undefined).map(
        ({ action }) => action,
      );
      expect(saying.map(({ id }) => id).toSorted()).toEqual(
        [...held, ...HELD_ELSEWHERE.keys()].toSorted(),
      );
    });
  });
}

for (const backend of STORE_BACKENDS) standingPlaces(backend);
