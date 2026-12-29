/**
 * What is in Trash does nothing by itself (DESIGN.md → Removal → Out of
 * sight): each thing kb reads and acts on without being asked, live and then
 * in Trash, and one check over all of them. It acts while it is live, does not
 * from Trash, and does again once it is restored.
 *
 * One more joins by a row of {@link ACTS}. A shortcut is held beside its
 * reader (`@kb/keybindings`' `stored.test.ts`), and an event's sync over a
 * calendar of its own (`routines-trash.test.ts`).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Schema } from "effect";
import { CODE_IDS } from "@kb/code";
import {
  CAPTURE_PAIR,
  CAPTURE_PAIR_CODE,
  CapturePairReceiptSchema,
  type KbContext,
} from "@kb/contracts";
import { canonicalJson, present, SYSTEM_IDS, typeRefsOf, type NodeId } from "@kb/model";
import { captureCredential, captureDeviceDigest } from "@kb/operations";
import { codeDigest } from "@kb/sandbox";
import { trashSetting } from "@kb/test-kit";
import { invoke } from "../src/invoke.ts";
import { resetRegistryCache } from "../src/registry.ts";
import { openKb } from "../src/session.ts";

const ref = (field: NodeId, v: NodeId) => ({ field, value: { t: "ref", v } });
const str = (field: NodeId, v: string) => ({ field, value: { t: "str", v } });

/** A store, and what each row makes and asks of it. */
interface World {
  readonly ctx: KbContext;
  readonly ask: (id: string, input: unknown) => Promise<unknown>;
  /** The node `node.add` makes of `input`. */
  readonly add: (input: Record<string, unknown>) => Promise<NodeId>;
}

interface Acting {
  readonly name: string;
  /** Make it; it answers what goes to Trash, and whether it acts now. */
  readonly make: (world: World) => Promise<{
    readonly goes: NodeId;
    readonly acts: () => Promise<boolean>;
  }>;
}

const SCRIPT = `kb.log("ran");`;
const GRANT = { reads: "subject" as const, actions: [] };

const holds = (world: World, id: NodeId, field: NodeId) =>
  present(world.ctx.index.getNode(id), id).props[field] !== undefined;

const ACTS: readonly Acting[] = [
  {
    name: "a script a node names",
    make: async ({ ctx, ask, add }) => {
      const goes = await add({
        text: "A script",
        tags: ["script"],
        props: [
          str(CODE_IDS.codeField, SCRIPT),
          str(CODE_IDS.codeGrantField, canonicalJson(GRANT)),
        ],
      });
      const subject = await add({ text: "Board", props: [ref(CODE_IDS.scriptsField, goes)] });
      await ask("sandbox.trust", { digest: await Effect.runPromise(codeDigest(SCRIPT, GRANT)) });
      const acts = async () => {
        const { scripts } = Schema.decodeUnknownSync(
          Schema.Struct({ scripts: Schema.Array(Schema.Unknown) }),
        )(await ask("ext.code.script.list", { subjects: [subject] }));
        const run = { id: "ext.code.script.run", input: { script: goes, subject } };
        const ran = await invoke(ctx, { ...run, actor: "human", approved: true });
        // What lists it and what runs it are one reading.
        expect(scripts.length > 0).toBe(ran.status === "succeeded");
        return scripts.length > 0;
      };
      return { goes, acts };
    },
  },
  {
    name: "a tag its parent's tag gives",
    make: async ({ ctx, add }) => {
      const goes = await add({ text: "job", tags: [SYSTEM_IDS.tag] });
      const project = await add({
        text: "project",
        tags: [SYSTEM_IDS.tag],
        props: [ref(SYSTEM_IDS.tagChildTagField, goes)],
      });
      const parent = await add({ text: "Launch", tags: [project] });
      const acts = async () =>
        typeRefsOf(ctx.index.getNode(await add({ text: "ship", parent }))).includes(goes);
      return { goes, acts };
    },
  },
  {
    name: "the tag that gives one",
    make: async ({ ctx, add }) => {
      const given = await add({ text: "step", tags: [SYSTEM_IDS.tag] });
      const goes = await add({
        text: "plan",
        tags: [SYSTEM_IDS.tag],
        props: [ref(SYSTEM_IDS.tagChildTagField, given)],
      });
      const parent = await add({ text: "Spring", tags: [goes] });
      const acts = async () =>
        typeRefsOf(ctx.index.getNode(await add({ text: "sow", parent }))).includes(given);
      return { goes, acts };
    },
  },
  {
    name: "a field that fills itself",
    make: async (world) => {
      const { add } = world;
      const client = await add({ text: "client", tags: [SYSTEM_IDS.field] });
      const goes = await add({
        text: "for client",
        tags: [SYSTEM_IDS.field],
        props: [ref(SYSTEM_IDS.fillFromField, client)],
      });
      const task = await add({
        text: "errand",
        tags: [SYSTEM_IDS.tag],
        props: [ref(SYSTEM_IDS.fieldsField, goes)],
      });
      const parent = await add({ text: "Acme", props: [str(client, "ACME")] });
      const acts = async () =>
        holds(world, await add({ text: "call", parent, tags: [task] }), goes);
      return { goes, acts };
    },
  },
  {
    name: "a paired capture device",
    make: async ({ ctx, ask }) => {
      const { code } = Schema.decodeUnknownSync(Schema.Struct({ code: Schema.String }))(
        await ask(CAPTURE_PAIR_CODE, {}),
      );
      const { token, deviceId } = CapturePairReceiptSchema.parse(
        await ask(CAPTURE_PAIR, { code, deviceName: "Phone" }),
      );
      const digest = await Effect.runPromise(captureDeviceDigest(ctx.root, token));
      const goes = present(ctx.index.stored.parentOf(deviceId), "a device is filed");
      const acts = () => Promise.resolve(captureCredential(ctx.index.stored, digest) !== undefined);
      return { goes, acts };
    },
  },
];

describe("what is in Trash does nothing by itself", () => {
  let root: string;
  let world: World;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "kb-trash-acts-"));
    const ctx = await openKb(root);
    await invoke(ctx, trashSetting(true));
    const ask = async (id: string, input: unknown) => {
      const receipt = await invoke(ctx, { id, input, actor: "cli", approved: true });
      if (receipt.status !== "succeeded") throw new Error(JSON.stringify(receipt));
      return receipt.output;
    };
    const add = async (input: Record<string, unknown>) =>
      Schema.decodeUnknownSync(Schema.Struct({ id: Schema.String }))(
        await ask("node.add", { parent: null, ...input }),
      ).id;
    world = { ctx, ask, add };
  });
  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
    resetRegistryCache();
  });

  for (const { name, make } of ACTS)
    test(name, async () => {
      const { goes, acts } = await make(world);
      expect(await acts()).toBe(true);
      await world.ask("node.delete", { id: goes, force: true });
      expect(world.ctx.index.trashed.has(goes)).toBe(true);
      expect(await acts()).toBe(false);
      await world.ask("node.restore", { id: goes, force: true });
      expect(await acts()).toBe(true);
    });

  test("a pairing code is refused while the devices are in Trash, and lets none of them back in", async () => {
    const { ctx, ask } = world;
    const paired = present(
      ACTS.find(({ name }) => name === "a paired capture device"),
      "it is one",
    );
    const { goes, acts } = await paired.make(world);
    await ask("node.delete", { id: goes, force: true });
    const refused = await invoke(ctx, {
      id: CAPTURE_PAIR_CODE,
      input: {},
      actor: "cli",
      approved: true,
    });
    expect(refused).toMatchObject({ status: "failed", code: "conflict" });
    expect(ctx.index.trashed.has(goes)).toBe(true);
    expect(await acts()).toBe(false);
    await ask("node.restore", { id: goes, force: true });
    await ask(CAPTURE_PAIR_CODE, {});
  });
});
