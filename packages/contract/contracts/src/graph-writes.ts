import { Context, type Effect } from "effect";
import type { ExtensionDeclaration, CatalogRow } from "./declaration.ts";
import type { ExtensionManifest } from "./extension-manifest.ts";
import type {
  FieldMerge,
  DomainError,
  JudgedWrite,
  KbNode,
  NodeId,
  NodeWrite,
  TagRules,
  OnTagged,
  StoredGraph,
  StoreTx,
} from "@kb/model";

/** The host reads these rights from the live action frame at each check. */
export interface WriteActor {
  readonly family: string | null;
  readonly via: string | null;
  readonly action: string | null;
  readonly person: "direct" | "unapproved" | "none";
  readonly leaving: NodeId | null;
}

/** A handler can plan for its caller. Only the host's live frame decides at commit. */
export const CurrentActor = Context.Reference<WriteActor | null>("kb/CurrentActor", {
  defaultValue: () => null,
});

export interface CheckedWrite {
  readonly before: StoredGraph;
  readonly after: (id: NodeId) => KbNode | undefined;
  /** The final change, including rank repairs, and what the caller itself asked for. */
  readonly change: JudgedWrite;
  readonly asked: StoreTx;
  readonly by: WriteActor;
  readonly confirmed: boolean;
  /** For wording a refusal only. */
  readonly catalog: readonly CatalogRow[] | undefined;
}

export interface CheckRefusal {
  readonly code: "forbidden";
  readonly rule: string;
  readonly id: NodeId;
  readonly message: string;
  readonly details: Readonly<Record<string, unknown>>;
}

/** Validation sees the final edits, including writes made without an action. */
export interface ValidationWrite extends Pick<CheckedWrite, "after" | "confirmed"> {
  readonly before: Pick<StoredGraph, "get" | "holding">;
  readonly writes: readonly NodeWrite[];
}

export interface ValidationCheck {
  readonly kind: "validation";
  /** The contributor credited in receipts when it is a child of the family. */
  readonly owner?: string;
  readonly decide: (write: ValidationWrite) => {
    readonly code: "forbidden" | "approval_required";
    readonly rule: string;
    readonly message: string;
  } | null;
}

/** Only permissions see a live store and run again inside the write exclusion. */
interface PermissionCheck {
  readonly kind: "permission";
  /** Pass the same lookup for one immutable snapshot and a new one when it changes. */
  readonly gesture: (
    gesture: Gesture,
    nodeOf: (id: NodeId) => KbNode | undefined,
  ) => { readonly id: NodeId; readonly by: string; readonly field?: NodeId } | null;
  readonly decide: (write: CheckedWrite) => CheckRefusal | null;
}
export type WriteCheck = PermissionCheck | ValidationCheck;

/** Preview a planned edit or a gesture against the commit’s permission checks. */
export type Gesture =
  | { readonly kind: "change"; readonly id: NodeId; readonly change: JudgedWrite }
  | { readonly kind: "text" | "children"; readonly id: NodeId }
  | { readonly kind: "value"; readonly id: NodeId; readonly field: NodeId }
  | { readonly kind: "delete"; readonly id: NodeId; readonly parentId?: NodeId | null }
  | { readonly kind: "move"; readonly id: NodeId; readonly parentId?: NodeId | null }
  | { readonly kind: "untag"; readonly id: NodeId; readonly tagId?: NodeId }
  | { readonly kind: "addTag"; readonly id: NodeId }
  | { readonly kind: "addField"; readonly id: NodeId };

export interface OpenStep {
  readonly readOnly: (stored: StoredGraph) => string | null;
  readonly beforeSeed: (nodes: readonly KbNode[], at: string) => OpenResult | DomainError;
  readonly afterSeed: (
    nodes: KbNode[],
    manifests: ReadonlyMap<string, ExtensionManifest>,
    owners: ReadonlyMap<NodeId, string>,
  ) => OpenResult;
}
interface OpenResult {
  nodes: KbNode[];
  warnings: readonly string[];
}

export interface HeldData {
  readonly holderFields: readonly NodeId[];
  readonly on: (node: KbNode, nodeOf: (id: NodeId) => KbNode | undefined) => unknown;
  readonly of: (
    holder: NodeId,
    stored: StoredGraph,
    row?: CatalogRow,
  ) => {
    nodes: NodeId[];
    targets: NodeId[];
    active: boolean;
    state: (remaining?: boolean) => unknown;
  };
  readonly retained: (holder: NodeId, stored: StoredGraph, manifest?: ExtensionManifest) => unknown;
  readonly blocks: (
    id: NodeId,
    holder: NodeId,
    stored: StoredGraph,
  ) => { remove?: Obstacle; lift?: Obstacle };
  readonly needs: (node: KbNode) => NodeId[];
  readonly leave: (node: KbNode) => KbNode;
}
type Obstacle = { code: string; reason: string };
export interface GraphPart {
  /** The contents of these roots stay out of shown lists and search. */
  readonly unlisted?: readonly NodeId[];
  readonly onTagged?: OnTagged;
  /** Each setting follows this field in the template of the kind it configures. */
  readonly settingsAfter?: Readonly<Record<NodeId, NodeId>>;
  readonly check?: WriteCheck;
  readonly onOpen?: OpenStep;
  readonly fields?: FieldMerge;
  readonly held?: HeldData;
}
export interface GraphRules extends TagRules {
  readonly unlisted: readonly NodeId[];
  readonly gesture: PermissionCheck["gesture"];
  readonly checks: readonly (WriteCheck & {
    readonly family: Pick<ExtensionDeclaration, "name" | "optional" | "required">;
  })[];
  readonly merges: readonly FieldMerge[];
  readonly held: readonly (HeldData & { readonly name: string })[];
  readonly onOpen: readonly (OpenStep & { readonly name: string })[];
}

/** What a plan writes: the nodes to put and the ids to delete, and whatever else its planner answers. */
export interface GraphWrite {
  readonly upserts: readonly KbNode[];
  readonly deletes: readonly NodeId[];
}

/**
 * A write as a family plans it: the transaction to make over the graph as it
 * is (`stored`), null for none, or a refusal (`E`, a `DomainError` unless the
 * family refuses in its own words). It may read the services `R` its action
 * runs with, the session among them, which has caught up to `stored`. That is
 * the session's own state, not a copy: a plan reads it while it plans and
 * keeps nothing of it but nodes.
 */
export type GraphPlan<W extends GraphWrite = StoreTx, E = DomainError, R = never> = (
  stored: StoredGraph,
  rules: TagRules,
) => Effect.Effect<W | null, E, R>;

/**
 * Core's write path, as a port a family's action writes through. It is the
 * path every core action commits by, not a second one: `commit(plan)` plans
 * the write over the session's graph as it has caught up, and lands it only
 * on that state, planning it again when another process wrote in between,
 * so a node rewritten from what was read never loses a concurrent write
 * (`persistPlannedEffect`). The commit checks the transaction's integrity,
 * asks the approval resolver again with what it writes when it runs inside
 * an invocation, records it with the call's origin, and moves the session's
 * index and transaction log with it. It answers the write it committed, as
 * the plan answered it, or null when the plan had nothing to write, and
 * fails with the `DomainError` `persistEffect` fails with, or the plan's
 * refusal, as the plan refused.
 */
export interface GraphWritesPort {
  /** The token a preview compares again in its plan, after catch-up. */
  readonly snapshot: () => string | undefined;
  readonly commit: <W extends GraphWrite, E = DomainError, R = never>(
    plan: GraphPlan<W, E, R>,
    /** Only a live handler from a bundled family can request system writes. */
    options?: { readonly systemWrites: "system" },
  ) => Effect.Effect<W | null, DomainError | E, R>;
}

export class GraphWrites extends Context.Service<GraphWrites, GraphWritesPort>()(
  "kb/GraphWrites",
) {}
