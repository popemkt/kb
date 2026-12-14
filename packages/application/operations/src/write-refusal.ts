/**
 * The rule a person's write is held to (DESIGN.md → Data model → write
 * protection), asked of the index: the commit asks it under
 * `systemWrites: "checked"` (and the lock rule under `"forced"` too) and
 * fails `forbidden` with the refusal (`WriteRefusal`, in `@kb/model`) as
 * its details.
 */
import type { NodeIndex } from "@kb/query";
import { callChain, type RunningCall } from "@kb/contracts";
import {
  extensionNameOf,
  lockTxRefusal,
  systemTxRefusal,
  type HoldsLock,
  type StoreTx,
  type WriteRefusal,
} from "@kb/model";

/**
 * Which lock holders `call` holds: an extension holder `sys.extension.<name>`
 * is held iff `call`'s sealed enclosing-action chain (`callChain(call)`)
 * passes through an action provided by family `<name>`. Holders of any other
 * kind are never held for now.
 */
export function holdsFor(call: RunningCall | null): HoldsLock {
  const families = new Set(
    callChain(call).flatMap((frame) => (frame.family === null ? [] : [frame.family])),
  );
  return (holder) => {
    const name = extensionNameOf(holder);
    return name !== undefined && families.has(name);
  };
}

/**
 * A person's write to a node the index serves from a source that is not the
 * store (`NodeIndex.isVirtual`: a saved query, read from its `.edn` file),
 * refused: a stored copy would shadow the file, and the two would drift. Its
 * source is where it changes.
 */
function virtualWriteRefusal(tx: StoreTx, index: NodeIndex): WriteRefusal | null {
  const id = [...tx.upserts.map((n) => n.id), ...tx.deletes].find((each) => index.isVirtual(each));
  return id === undefined ? null : { rule: "virtual", id };
}

/**
 * Why a person may not commit `tx` over `index`, or null when they may:
 * locks first (`lockTxRefusal`, with `holds`), then a virtual node's write
 * (`virtualWriteRefusal`), then a system node's (`systemTxRefusal`). Asked
 * ahead of a gesture whose later step would be refused after its earlier
 * ones landed, it is the same rule, not a second one.
 */
export function personWriteRefusal(
  tx: StoreTx,
  index: NodeIndex,
  holds: HoldsLock = () => false,
): WriteRefusal | null {
  const nodeOf = (id: string) => index.getNode(id);
  return (
    lockTxRefusal(tx, nodeOf, holds) ??
    virtualWriteRefusal(tx, index) ??
    systemTxRefusal(tx, nodeOf)
  );
}
