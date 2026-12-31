/** Old views and unfinished migration records are the owner's data on every backend. */
import { expect } from "bun:test";
import { Effect, Logger } from "effect";
import { migrationRecordId, migrationStateId, present, SYSTEM_IDS, type KbNode } from "@kb/model";
import { MigrationListSchema, onWire } from "@kb/contracts";
import { invokeReceiptEffect, IN_PROCESS_WIRE, kbRuntimeLayer } from "@kb/runtime";
import {
  CONTRACT_AT,
  backendRoot,
  openSession,
  plainNode,
  stateOf,
  type StoreFactory,
} from "./store-session.ts";

const ref = (v: string) => ({ t: "ref", v }) as const;
const old = (id: string, props: KbNode["props"]): KbNode => ({ ...plainNode(id, id), props });
const trim = "core.trim-trailing-breaks";
const renderer = "sys.f.lens.renderer";
const tree = "sys.graph.renderer.tree";
const perspective = "sys.tag.graph-perspective";
const mode = "sys.f.view.mode";

function oldViews(lens: KbNode): KbNode[] {
  return [
    old(perspective, { [SYSTEM_IDS.typeField]: [ref(SYSTEM_IDS.tag)] }),
    plainNode(tree, "Tree"),
    { ...lens, children: [tree] },
    old(mode, { [SYSTEM_IDS.typeField]: [ref(SYSTEM_IDS.field)] }),
    ...[1, 2, 3].flatMap((n) => [
      old(`graph.${n}`, {
        [SYSTEM_IDS.typeField]: [ref(perspective)],
        [renderer]: [ref(tree)],
        "sys.f.lens.max-nodes": [{ t: "num", v: 40 * n }],
      }),
      old(`list.${n}`, {
        [mode]: [{ t: "str", v: "table" }],
        [SYSTEM_IDS.viewPagesizeField]: [{ t: "num", v: 7 * n }],
        "sys.f.view.placement": [ref("sys.view-placement.beside")],
      }),
    ]),
    plainNode("breaks", "Leave my last line\n"),
    old(migrationRecordId(trim), {
      [SYSTEM_IDS.typeField]: [ref(SYSTEM_IDS.migrationTag)],
      [SYSTEM_IDS.migrationField]: [{ t: "str", v: trim }],
      [SYSTEM_IDS.migrationStateField]: [ref(migrationStateId("applied"))],
      [SYSTEM_IDS.backupPinField]: [{ t: "str", v: "before-trim" }],
    }),
  ];
}

export function oldViewsSurviveOpening(makeStore: StoreFactory): Promise<void> {
  const warnings: string[] = [];
  const logger = Logger.make(({ message, logLevel }) => {
    if (logLevel === "Warn") warnings.push(String(message));
  });
  return Effect.runPromise(
    Effect.gen(function* () {
      const root = yield* backendRoot(makeStore);
      const seeded = yield* openSession(root);
      const lens = present(seeded.index.getNode(renderer), "the seeded lens.renderer field");
      const original = oldViews(lens);
      yield* seeded.store.commitEffect({ upserts: original, deletes: [] }, { at: CONTRACT_AT });
      const before = yield* stateOf(seeded.store);
      yield* seeded.store.closeEffect;
      expect(warnings).toEqual([]);

      const ctx = yield* openSession(root);
      expect(yield* stateOf(ctx.store)).toEqual(before);
      expect(warnings).toEqual([
        `kb: To convert the old views in ${root}, run views.migrate with kb 0.3.1-nightly.20261231035820.`,
      ]);
      const list = yield* invokeReceiptEffect(
        ctx,
        onWire(IN_PROCESS_WIRE, { id: "migration.list", input: {} }),
      ).pipe(Effect.provide(kbRuntimeLayer(ctx)));
      if (list.status !== "succeeded") throw new Error(list.message);
      const { migrations } = MigrationListSchema.parse(list.output);
      expect(migrations.map((migration) => migration.id)).not.toContain(trim);

      const added = yield* invokeReceiptEffect(
        ctx,
        onWire(IN_PROCESS_WIRE, { id: "node.add", input: { id: "more", text: "Still editable" } }),
      ).pipe(Effect.provide(kbRuntimeLayer(ctx)));
      expect(added.status).toBe("succeeded");
      yield* ctx.store.closeEffect;

      const reopened = yield* openSession(root);
      expect(reopened.index.getNode("more")?.text).toBe("Still editable");
      for (const node of original) expect(reopened.index.getNode(node.id)).toMatchObject(node);
      yield* reopened.store.closeEffect;
    }).pipe(Effect.scoped, Effect.provide(Logger.layer([logger]))),
  );
}
