import {
  familyOn,
  type ExtensionDeclaration,
  type GraphRules,
  type CheckedWrite,
  type ValidationWrite,
} from "@kb/contracts";
import { sealed, sealedRead } from "./sealed.ts";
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
  type OnTagged,
  type WriteRefusal,
} from "@kb/model";

const gesture: GraphRules["gesture"] = function (this: GraphRules, step, nodeOf) {
  for (const permission of this.checks) {
    if (permission.kind !== "permission") continue;
    const refused = permission.gesture(step, nodeOf);
    if (refused) return refused;
  }
  return null;
};

/** Capture the build's graph parts once, independently of kernel loading. */
export function graphRulesOf(
  declarations: readonly Pick<ExtensionDeclaration, "name" | "graph" | "optional" | "required">[],
): GraphRules {
  const parts = declarations.flatMap((d) =>
    d.graph ? [{ ...d.graph, name: d.name, family: d }] : [],
  );
  const merges = Object.freeze(parts.flatMap((part) => part.fields ?? []));
  const ownFields = Object.freeze(merges.flatMap((part) => part.ownFields));
  const duplicate = ownFields.find((field, i) => ownFields.indexOf(field) !== i);
  if (duplicate !== undefined) throw new Error("More than one merge rule claims " + duplicate);
  const checks = Object.freeze(
    parts.flatMap((part) =>
      part.check ? [Object.freeze({ ...part.check, family: part.family })] : [],
    ),
  );
  const onTagged: OnTagged[] = [];
  for (const { family, onTagged: extend } of parts) {
    if (!extend) continue;
    onTagged.push((input) => {
      const get = (id: NodeId) => input.nodes.get(id);
      return familyOn(family, get, () => undefined) ? extend(input) : { node: input.node };
    });
  }
  return Object.freeze({
    checks,
    unlisted: Object.freeze(parts.flatMap((part) => part.unlisted ?? [])),
    onTagged: Object.freeze(onTagged),
    gesture,
    merges,
    ownFields,
    held: Object.freeze(parts.flatMap(({ name, held }) => (held ? [{ ...held, name }] : []))),
    onOpen: Object.freeze(
      parts.flatMap(({ name, onOpen }) => (onOpen ? [{ ...onOpen, name }] : [])),
    ),
  });
}

/** Trust belongs to this machine, so it can be withdrawn even when every graph write fails. */
function recovery(name: string, write?: CheckedWrite) {
  const digest = write?.catalog?.find((row) => row.name === name)?.digest;
  if (digest === undefined) return "";
  const request = JSON.stringify({ id: "sandbox.untrust", input: { digest } });
  return ` To stop trusting ${name} on this machine, run kb action-invoke '${request}'`;
}

function checkFailed(name: string, write?: CheckedWrite) {
  return domainError(
    "forbidden",
    `kb could not check this change (${name}). Nothing was saved.` + recovery(name, write),
    {
      rule: "check-failed",
      family: name,
    },
  );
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
      rules?.checks.some((part) => part.kind === "permission" && part.family.name === family) !==
        true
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

export function actionDetail(action: string | null) {
  return action === null ? {} : { action };
}

export function checkPermissions(rules: GraphRules, write: CheckedWrite): DomainError | null {
  const id = requirementChanged(write);
  if (id !== undefined)
    return domainError(
      "forbidden",
      "Only the store seed can change which families this store needs.",
      { rule: "required", id },
    );
  for (const rule of rules.checks) {
    if (rule.kind !== "permission") continue;
    const { family, decide } = rule;
    try {
      const refusal = decide(write);
      if (refusal !== null)
        return domainError(refusal.code, refusal.message, {
          ...refusal.details,
          rule: refusal.rule,
          id: refusal.id,
          ...actionDetail(write.by.action),
        });
    } catch {
      return checkFailed(family.name);
    }
  }
  return null;
}

/** Only the data read by a check is copied. No method on the live store escapes. */
function validationInput({ before, after, change, confirmed }: CheckedWrite): ValidationWrite {
  const ids = new Set(change.upserts.map((n) => n.id));
  for (const id of change.deletes ?? []) ids.add(id);
  const writes = [...ids].map((id) => ({ before: before.get(id), after: after(id) }));
  return Object.freeze({
    writes: sealed(writes),
    confirmed,
    after: sealedRead(after),
    before: Object.freeze({
      get: sealedRead((id) => before.get(id)),
      *holding(field: NodeId) {
        for (const node of before.holding(field)) yield sealed(node);
      },
    }),
  });
}

export function checkOn(rule: GraphRules["checks"][number], stored: StoredGraph) {
  const get = (id: NodeId) => stored.get(id);
  return rule.kind === "permission" || familyOn(rule.family, get, () => undefined);
}

/** Validate the final change once per attempt, outside the store's exclusion. */
export function checkValidations(rules: GraphRules, write: CheckedWrite): DomainError | null {
  let input: ValidationWrite | undefined;
  for (const rule of rules.checks) {
    if (rule.kind !== "validation") continue;
    try {
      if (!checkOn(rule, write.before)) continue;
      const refusal = rule.decide((input ??= validationInput(write)));
      if (refusal === null) continue;
      if (
        !["forbidden", "approval_required"].includes(refusal.code) ||
        typeof refusal.message !== "string" ||
        typeof refusal.rule !== "string"
      )
        return checkFailed(rule.family.name, write);
      const hint = familyOn(rule.family, write.after, () => undefined)
        ? ""
        : recovery(rule.family.name, write);
      return domainError(refusal.code, refusal.message + hint, {
        decidedBy: { plugin: rule.owner ?? rule.family.name, rule: refusal.rule },
      });
    } catch {
      return checkFailed(rule.family.name, write);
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
      confirmed: true,
    });
  if (problem) return problem;
  return trashRemovalRefusal(change) ?? nonLockPersonWriteRefusal(change, index);
}
