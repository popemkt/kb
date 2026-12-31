import type { KbContext } from "@kb/contracts";
import { LOCK_PEOPLE, encodePlacedLock, LOCK_IDS } from "@kb/locks";
import { SYSTEM_IDS, extensionNodeId, present, type KbNode, type NodeId } from "@kb/model";
import { expect } from "bun:test";
import { Effect } from "effect";
import { reloadEffect } from "@kb/operations";
import { kbRuntimeLayer } from "../src/layers.ts";

/** File once while another holder keeps the place in Trash (both an extension
 * and a person's hand-placed lock). Only the fixture sets and clears the lock
 * directly. The action uses its usual write path. */
export async function heldInTrash(
  ctx: KbContext,
  id: NodeId,
  check: (by: string) => Promise<void>,
): Promise<void> {
  const original = present(ctx.index.stored.get(id), "the place in Trash");
  const fixture = async (upserts: KbNode[]) => {
    await Effect.runPromise(
      ctx.store.commitEffect({ upserts, deletes: [] }, { at: original.updatedAt }),
    );
    await Effect.runPromise(reloadEffect(ctx).pipe(Effect.provide(kbRuntimeLayer(ctx))));
  };
  for (const [holder, by] of [
    [extensionNodeId("keeper"), "keeper (not installed)"],
    [LOCK_PEOPLE, LOCK_PEOPLE],
  ] as const) {
    const entry = encodePlacedLock({ holder, parts: ["node"], fields: [] });
    const protectedPlace: KbNode = {
      ...original,
      props: {
        ...original.props,
        [LOCK_IDS.lockField]: [
          ...(original.props[LOCK_IDS.lockField] ?? []),
          { t: "str", v: entry },
        ],
      },
    };
    await fixture([protectedPlace]);
    try {
      await check(by);
      const nodes = await Effect.runPromise(ctx.store.loadEffect);
      expect(nodes.find((node) => node.id === id)).toEqual(protectedPlace);
      expect(nodes.find((node) => node.id === SYSTEM_IDS.trash)?.children).toContain(id);
    } finally {
      await fixture([original]);
    }
  }
}
