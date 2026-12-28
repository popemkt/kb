import type { FailureCode } from "./failure.ts";
import { SYSTEM_IDS, type NodeId } from "./model.ts";
import { own } from "./own.ts";
import { meantBy } from "./trash.ts";

/** Resolve failures; codes are the FailureCodeSchema subset used by lookup/move. */
export type ResolveErrorCode = Extract<
  FailureCode,
  "not_found" | "ambiguous" | "invalid_move" | "invalid_input" | "forbidden"
>;

export class ResolveError extends Error {
  readonly code: ResolveErrorCode;
  readonly details?: unknown;

  constructor(code: ResolveErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "ResolveError";
    this.code = code;
    this.details = details;
  }
}

/**
 * What name resolution asks of a graph: a node by id, the nodes of one type
 * that carry one text, and where a node stands. A store's state
 * (`StoreState`) and a plan graph (`NodeGraph`) answer it.
 */
export interface NamedNodes {
  get(id: NodeId): { readonly id: NodeId } | undefined;
  typedNamed(typeId: NodeId, text: string): readonly { readonly id: NodeId }[];
  parentOf(id: NodeId): NodeId | undefined;
}

/**
 * Unique-text lookup among nodes typed as `sys.field` or `sys.tag`, one not
 * in Trash before one that is (`meantBy`).
 * Accepts an id (sys.* or ULID) as a passthrough when it exists.
 */
function resolveNamed(nodes: NamedNodes, nameOrId: string, kind: "field" | "tag"): NodeId {
  const typeId = kind === "field" ? SYSTEM_IDS.field : SYSTEM_IDS.tag;
  // An explicit id always wins, typed or not.
  const byId = nodes.get(nameOrId);
  if (byId) return byId.id;

  const matches = meantBy(nodes, nodes.typedNamed(typeId, nameOrId));
  if (matches.length === 0) {
    throw new ResolveError("not_found", `${kind} not found: ${nameOrId}`, { nameOrId, kind });
  }
  if (matches.length > 1) {
    throw new ResolveError("ambiguous", `${kind} name is ambiguous: ${nameOrId}`, {
      nameOrId,
      kind,
      ids: matches.map((m) => m.id).toSorted(),
    });
  }
  const match = matches[0];
  if (match === undefined) {
    throw new ResolveError("not_found", `${kind} not found: ${nameOrId}`, { nameOrId, kind });
  }
  return match.id;
}

const FIELD_ID_ALIASES: Record<string, NodeId> = {
  type: SYSTEM_IDS.typeField,
  [SYSTEM_IDS.typeField]: SYSTEM_IDS.typeField,
  fields: SYSTEM_IDS.fieldsField,
  [SYSTEM_IDS.fieldsField]: SYSTEM_IDS.fieldsField,
  show: SYSTEM_IDS.showField,
  [SYSTEM_IDS.showField]: SYSTEM_IDS.showField,
  pinned: SYSTEM_IDS.pinnedField,
  [SYSTEM_IDS.pinnedField]: SYSTEM_IDS.pinnedField,
  fieldType: SYSTEM_IDS.fieldTypeField,
  [SYSTEM_IDS.fieldTypeField]: SYSTEM_IDS.fieldTypeField,
  targetTag: SYSTEM_IDS.targetTagField,
  [SYSTEM_IDS.targetTagField]: SYSTEM_IDS.targetTagField,
  targetQuery: SYSTEM_IDS.targetQueryField,
  [SYSTEM_IDS.targetQueryField]: SYSTEM_IDS.targetQueryField,
};

/** A field by name or id, in any graph that answers {@link NamedNodes}. */
export function resolveFieldIn(graph: NamedNodes, nameOrId: string): NodeId {
  const aliased = own(FIELD_ID_ALIASES, nameOrId);
  if (aliased !== undefined) return aliased;
  return resolveNamed(graph, nameOrId, "field");
}

/** A tag by name or id, in any graph that answers {@link NamedNodes}. */
export function resolveTagIn(graph: NamedNodes, nameOrId: string): NodeId {
  return resolveNamed(graph, nameOrId, "tag");
}
