import type { ExtensionDeclaration, GraphRules, CheckedWrite } from "@kb/contracts";
import type { NodeIndex } from "@kb/query";
import {
  SYSTEM_IDS,
  firstBool,
  type StoredGraph,
  fieldChanged,
  extensionNameOf,
  systemTxRefusal,
  domainError,
  nodesAfter,
  type DomainError,
  type JudgedWrite,
  type KbNode,
  type NodeId,
  type WriteRefusal,
} from "@kb/model";

const gesture: GraphRules["gesture"] = function (this: GraphRules, step, nodeOf) {
  for (const permission of this.checks) {
    const refused = permission.gesture(step, nodeOf);
    if (refused) return refused;
  }
  return null;
};

/** Capture the build's graph parts once, independently of kernel loading. */
export function graphRulesOf(
  declarations: readonly Pick<ExtensionDeclaration, "name" | "graph">[],
): GraphRules {
  const parts = declarations.flatMap((d) => (d.graph ? [{ ...d.graph, name: d.name }] : []));
  const merges = Object.freeze(parts.flatMap((part) => part.fields ?? []));
  const checks = Object.freeze(
    parts.flatMap((part) =>
      part.check ? [Object.freeze({ ...part.check, name: part.name })] : [],
    ),
  );
  return Object.freeze({
    checks,
    gesture,
    merges,
    ownFields: Object.freeze(merges.flatMap((part) => part.ownFields)),
    held: Object.freeze(parts.flatMap(({ name, held }) => (held ? [{ ...held, name }] : []))),
    onOpen: Object.freeze(
      parts.flatMap(({ name, onOpen }) => (onOpen ? [{ ...onOpen, name }] : [])),
    ),
  });
}

function checkFailed(name: string) {
  return domainError("forbidden", `kb could not check this change (${name}). Nothing was saved.`, {
    rule: "check-failed",
    family: name,
  });
}
const required = SYSTEM_IDS.extensionRequiredField;
const marked = firstBool(required);

/** Opening and both passes of the gate see the same store requirements. */
export function storeRefusal(
  rules: GraphRules | undefined,
  stored: StoredGraph,
): DomainError | null {
  for (const node of stored.holding(required)) {
    const family = extensionNameOf(node.id);
    if (
      family !== undefined &&
      marked(node.props) === true &&
      rules?.checks.some((part) => part.name === family) !== true
    )
      return domainError(
        "forbidden",
        `This store needs the ${family} family, which this kb does not have. You can read but not change it.`,
        { rule: "missing", family },
      );
  }
  if (rules === undefined || rules.checks.length === 0)
    return domainError("forbidden", "This build has no write checks. Nothing was saved.", {
      rule: "check-failed",
    });
  for (const { name, readOnly } of rules.onOpen) {
    try {
      const issue = readOnly(stored);
      if (issue !== null) return domainError("forbidden", issue, { rule: "missing" });
    } catch {
      return checkFailed(name);
    }
  }
  return null;
}

function requirementChanged({ change, before }: CheckedWrite) {
  for (const id of change.removes) if (marked(before.get(id)?.props ?? {}) === true) return id;
  return change.upserts.find((next) => fieldChanged(before.get(next.id), next, required))?.id;
}

export function checkPermissions(rules: GraphRules, write: CheckedWrite): DomainError | null {
  const id = requirementChanged(write);
  if (id !== undefined)
    return domainError(
      "forbidden",
      "Only the store seed can change which families this store needs.",
      { rule: "required", id },
    );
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
      return checkFailed(name);
    }
  }
  return null;
}

type CoreRefusal = Exclude<WriteRefusal, { rule: "kept" }>;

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
): CoreRefusal | null {
  const id = [...upserts.map((n) => n.id), ...removes].find((each) => index.isVirtual(each));
  return id === undefined ? null : { rule: "virtual", id };
}

/** Non-lock write protection: virtual nodes and `sys.*` write rules. */
export function nonLockPersonWriteRefusal(
  write: JudgedWrite,
  index: NodeIndex,
): CoreRefusal | null {
  return virtualWriteRefusal(write, index) ?? systemTxRefusal(write, (id) => index.getNode(id));
}

/** Why a write may not remove `sys.trash`, the place a removed node goes, or null when it does not. */
export function trashRemovalRefusal(write: JudgedWrite): CoreRefusal | null {
  return write.removes.includes(SYSTEM_IDS.trash) ? { rule: "trash", id: SYSTEM_IDS.trash } : null;
}

/** The same checks, before starting a multi-step gesture. */
export function personWriteRefusal(
  change: JudgedWrite,
  index: NodeIndex,
  rules: GraphRules,
): CoreRefusal | DomainError | null {
  const asked = { upserts: [...change.upserts], deletes: [...change.removes] };
  const problem =
    storeRefusal(rules, index.stored) ??
    checkPermissions(rules, {
      change,
      asked,
      before: index.stored,
      after: nodesAfter((id) => index.getNode(id), asked).get,
      by: { family: null, via: null, action: null, person: "direct", leaving: null },
      catalog: undefined,
    });
  if (problem) return problem;
  return trashRemovalRefusal(change) ?? nonLockPersonWriteRefusal(change, index);
}
