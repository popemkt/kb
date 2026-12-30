import { lockGraph } from "./lock-graph.ts";
import type { ExtensionDeclaration, GraphRules, CheckedWrite } from "@kb/contracts";
import type { NodeIndex } from "@kb/query";
import {
  SYSTEM_IDS,
  fieldChanged,
  extensionNameOf,
  systemTxRefusal,
  domainError,
  nodesAfter,
  writeRefusalOf,
  type DomainError,
  type JudgedWrite,
  type KbNode,
  type NodeId,
  type WriteRefusal,
} from "@kb/model";

export const coreGraph = { name: "core", graph: lockGraph };

const gesture: GraphRules["gesture"] = function (this: GraphRules, step, nodeOf) {
  for (const check of this.checks) {
    const refused = check.gesture(step, nodeOf);
    if (refused) return refused;
  }
  return null;
};

/** Capture the build's graph parts once, independently of kernel loading. */
export function graphRulesOf(
  declarations: readonly Pick<ExtensionDeclaration, "name" | "graph">[],
): GraphRules {
  const parts = declarations.flatMap(({ name, graph }) => (graph ? [{ name, ...graph }] : []));
  const merges = Object.freeze(parts.flatMap((part) => part.fields ?? []));
  const checks = Object.freeze(
    parts.flatMap(({ name, check }) => (check ? [Object.freeze({ name, ...check })] : [])),
  );
  return Object.freeze({
    checks,
    gesture,
    merges,
    ownFields: Object.freeze(merges.flatMap((part) => part.ownFields)),
    held: Object.freeze(parts.flatMap((part) => part.held ?? [])),
    onOpen: Object.freeze(parts.flatMap((part) => part.onOpen ?? [])),
  });
}

export function checkPermissions(
  rules: GraphRules | undefined,
  write: CheckedWrite,
): DomainError | null {
  if (rules === undefined || rules.checks.length === 0)
    return domainError("forbidden", "This build has no write checks. Nothing was saved.", {
      rule: "check-failed",
    });
  for (const { name, decide } of rules.checks) {
    try {
      const refusal = decide(write);
      if (refusal !== null)
        return domainError(refusal.code, refusal.message, {
          ...refusal.details,
          rule: refusal.rule,
          id: refusal.id,
          ...(write.by.action === null ? {} : { action: write.by.action }),
        });
    } catch {
      return domainError(
        "forbidden",
        `kb could not check this change (${name}). Nothing was saved.`,
        {
          rule: "check-failed",
          family: name,
        },
      );
    }
  }
  return null;
}

type NodeReader = (id: NodeId) => KbNode | undefined;

type ControlRefusal = {
  readonly message: string;
  readonly details: Readonly<Record<string, unknown>>;
};

function switchControlRefusal(id: NodeId, nodeOf: NodeReader): ControlRefusal {
  const label = nodeOf(id)?.text.trim();
  const by = label !== undefined && label !== "" ? label : (extensionNameOf(id) ?? id);
  return {
    message: `${id}: only a person or an agent outside any extension, script or reaction may switch ${by}`,
    details: { rule: "switch", id, by },
  };
}

export function switchRefusal(write: JudgedWrite, nodeOf: NodeReader): ControlRefusal | null {
  for (const id of write.removes) {
    if (extensionNameOf(id) !== undefined) return switchControlRefusal(id, nodeOf);
  }
  for (const next of write.upserts) {
    if (
      extensionNameOf(next.id) !== undefined &&
      fieldChanged(nodeOf(next.id), next, SYSTEM_IDS.extensionEnabledField)
    ) {
      return switchControlRefusal(next.id, nodeOf);
    }
  }
  return null;
}

/**
 * A person's write to a node the index serves from a source that is not the
 * store (`NodeIndex.isVirtual`: a saved query, read from its `.edn` file),
 * refused: a stored copy would shadow the file, and the two would drift. Its
 * source is where it changes.
 */
function virtualWriteRefusal(
  { upserts, removes }: JudgedWrite,
  index: NodeIndex,
): WriteRefusal | null {
  const id = [...upserts.map((n) => n.id), ...removes].find((each) => index.isVirtual(each));
  return id === undefined ? null : { rule: "virtual", id };
}

/** Non-lock write protection: virtual nodes and `sys.*` write rules. */
export function nonLockPersonWriteRefusal(
  write: JudgedWrite,
  index: NodeIndex,
): WriteRefusal | null {
  return virtualWriteRefusal(write, index) ?? systemTxRefusal(write, (id) => index.getNode(id));
}

/** Why a write may not remove `sys.trash`, the place a removed node goes, or null when it does not. */
export function trashRemovalRefusal(write: JudgedWrite): WriteRefusal | null {
  return write.removes.includes(SYSTEM_IDS.trash) ? { rule: "trash", id: SYSTEM_IDS.trash } : null;
}

/** The same checks, before starting a multi-step gesture. */
export function personWriteRefusal(
  change: JudgedWrite,
  index: NodeIndex,
  rules: GraphRules,
): WriteRefusal | DomainError | null {
  const asked = { upserts: [...change.upserts], deletes: [...change.removes] };
  const problem = checkPermissions(rules, {
    change,
    asked,
    before: index.stored,
    after: nodesAfter((id) => index.getNode(id), asked).get,
    by: { family: null, via: null, action: null, person: "direct", leaving: null },
    catalog: undefined,
  });
  if (problem) return writeRefusalOf(problem.details) ?? problem;
  return trashRemovalRefusal(change) ?? nonLockPersonWriteRefusal(change, index);
}
