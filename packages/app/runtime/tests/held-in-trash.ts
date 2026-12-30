import { expect } from "bun:test";
import { Effect } from "effect";
import type { KbContext } from "@kb/contracts";
import {
  extensionNodeId,
  lockNodeId,
  present,
  SYSTEM_IDS,
  type KbNode,
  type NodeId,
} from "@kb/model";
import { reloadEffect } from "@kb/operations";
import { kbRuntimeLayer } from "../src/layers.ts";

const ref = (v: NodeId) => [{ t: "ref" as const, v }];

/** File once while another family holds the place in Trash. Only the fixture
 * sets and clears the lock directly. The action uses its usual write path. */
export async function heldInTrash(
  ctx: KbContext,
  id: NodeId,
  check: () => Promise<void>,
): Promise<void> {
  const original = present(ctx.index.stored.get(id), "the place in Trash");
  const lock = lockNodeId("keeper", "place");
  const fixture = async (upserts: KbNode[], deletes: NodeId[]) => {
    await Effect.runPromise(
      ctx.store.commitEffect({ upserts, deletes }, { at: original.updatedAt }),
    );
    await Effect.runPromise(reloadEffect(ctx).pipe(Effect.provide(kbRuntimeLayer(ctx))));
  };
  const protectedPlace = {
    ...original,
    props: { ...original.props, [SYSTEM_IDS.locksField]: ref(lock) },
  };
  await fixture(
    [
      {
        id: lock,
        text: "Place",
        createdAt: original.createdAt,
        updatedAt: original.updatedAt,
        children: [],
        props: {
          [SYSTEM_IDS.typeField]: ref(SYSTEM_IDS.lockTag),
          [SYSTEM_IDS.lockHolderField]: ref(extensionNodeId("keeper")),
          [SYSTEM_IDS.lockKeepsField]: ref(SYSTEM_IDS.lockKeepsNode),
        },
      },
      protectedPlace,
    ],
    [],
  );
  try {
    await check();
    const nodes = await Effect.runPromise(ctx.store.loadEffect);
    expect(nodes.find((node) => node.id === id)).toEqual(protectedPlace);
    expect(nodes.find((node) => node.id === SYSTEM_IDS.trash)?.children).toContain(id);
  } finally {
    await fixture([original], [lock]);
  }
}
