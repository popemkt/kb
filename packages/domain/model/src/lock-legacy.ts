/**
 * Converting a store from the #311 lock model to the lock model of PR 2.
 *
 * #311 stored each lock as a node of `sys.tag.lock` (`sys.lock.<family>.<name>`),
 * held a node id, and attached it through `sys.f.locks` (one node),
 * `sys.f.locks.tagged` (a tag) or `sys.f.locks.values` (a field). The new
 * model keeps a family's declared locks as one record on its extension node
 * and per-node locks as entries in `sys.f.lock` on the node.
 *
 * One pure pass over the nodes, run before seed retirement in the same open
 * transaction, so a store converts whole or not at all and opening twice
 * changes nothing. Anything that cannot be expressed is kept protected as a
 * placed entry and reported in `warnings`; nothing is dropped silently.
 */
import { canonicalJson } from "./canonical.ts";
import { SYSTEM_IDS, extensionNameOf, type KbNode, type NodeId } from "./model.ts";
import { firstRef, firstStr } from "./node-config.ts";
import { refValuesOf, typeRefsOf } from "./node-like.ts";
import {
  joinLocks,
  joinDeclarations,
  declaredLocksOf,
  LOCK_PARTS,
  encodeLockDeclaration,
  encodePlacedLock,
  placedLocksOf,
  type LockDeclaration,
  type LockPart,
  type PlacedLockEntry,
} from "./lock-record.ts";
import { tagChains } from "./tag-kinds.ts";

const OPTION_TO_PART = new Map<NodeId, LockPart>([
  [SYSTEM_IDS.lockKeepsNode, "node"],
  [SYSTEM_IDS.lockKeepsChildren, "children"],
  [SYSTEM_IDS.lockKeepsFields, "fields"],
  [SYSTEM_IDS.lockKeepsValues, "values"],
]);

interface LegacyLock {
  readonly id: NodeId;
  readonly holder: NodeId;
  readonly parts: readonly LockPart[];
  readonly fields: readonly NodeId[];
  readonly edit?: string;
}

interface Attachments {
  readonly nodeRefs: ReadonlyMap<NodeId, readonly NodeId[]>;
  readonly tagRefs: ReadonlyMap<NodeId, readonly NodeId[]>;
  readonly fieldRefs: ReadonlyMap<NodeId, readonly NodeId[]>;
}

function isLegacyLockNode(node: KbNode): boolean {
  return (
    typeRefsOf(node).includes(SYSTEM_IDS.lockTag) ||
    (node.id.startsWith("sys.lock.") && node.props[SYSTEM_IDS.lockHolderField] !== undefined)
  );
}

function legacyLockOf(node: KbNode, warnings: string[]): LegacyLock | null {
  const holder = firstRef(SYSTEM_IDS.lockHolderField)(node.props);
  if (holder === undefined) {
    warnings.push(`${node.id}: a lock with no holder carried no protection; removed`);
    return null;
  }
  const parts = new Set<LockPart>();
  for (const option of refValuesOf(node, SYSTEM_IDS.lockKeepsField)) {
    const part = OPTION_TO_PART.get(option);
    if (part !== undefined) parts.add(part);
  }
  if (parts.size === 0) {
    warnings.push(`${node.id}: a lock naming no parts protected nothing; removed`);
    return null;
  }
  const edit = firstStr(SYSTEM_IDS.lockEditField)(node.props);
  return {
    id: node.id,
    holder,
    parts: LOCK_PARTS.filter((part) => parts.has(part)),
    fields: refValuesOf(node, SYSTEM_IDS.lockFieldsField),
    ...(edit === undefined ? {} : { edit }),
  };
}

function collectRef(target: Map<NodeId, NodeId[]>, lockId: NodeId, owner: NodeId): void {
  const list = target.get(lockId) ?? [];
  if (!list.includes(owner)) list.push(owner);
  target.set(lockId, list);
}

function legacyAttachments(nodes: readonly KbNode[], legacyIds: ReadonlySet<NodeId>): Attachments {
  const nodeRefs = new Map<NodeId, NodeId[]>();
  const tagRefs = new Map<NodeId, NodeId[]>();
  const fieldRefs = new Map<NodeId, NodeId[]>();
  for (const node of nodes) {
    if (legacyIds.has(node.id)) continue;
    for (const lockId of refValuesOf(node, SYSTEM_IDS.locksField)) {
      collectRef(nodeRefs, lockId, node.id);
    }
    for (const lockId of refValuesOf(node, SYSTEM_IDS.locksTaggedField)) {
      collectRef(tagRefs, lockId, node.id);
    }
    for (const lockId of refValuesOf(node, SYSTEM_IDS.locksValuesField)) {
      collectRef(fieldRefs, lockId, node.id);
    }
  }
  return { nodeRefs, tagRefs, fieldRefs };
}

function encodeEntries(entries: readonly PlacedLockEntry[]): KbNode["props"][string] {
  return entries.map((entry) => ({ t: "str" as const, v: encodePlacedLock(entry) }));
}

function withProps(node: KbNode, props: KbNode["props"]): KbNode {
  if (canonicalJson(node.props) === canonicalJson(props)) return node;
  return { ...node, props };
}

function addPlaced(
  placed: Map<NodeId, Map<NodeId, PlacedLockEntry>>,
  nodeId: NodeId,
  entry: PlacedLockEntry,
  warnings: string[],
): void {
  const held = placed.get(nodeId) ?? new Map<NodeId, PlacedLockEntry>();
  held.set(entry.holder, {
    holder: entry.holder,
    ...joinLocks(held.get(entry.holder), entry, (msg) => warnings.push(`${nodeId}: ${msg}`)),
  });
  placed.set(nodeId, held);
}

function addDeclarationEntry(
  declarations: Map<NodeId, LockDeclaration>,
  lock: LegacyLock,
  tagIds: readonly NodeId[],
  fieldIds: readonly NodeId[],
  warnings: string[],
): void {
  const { parts, fields, edit } = lock;
  const action = edit !== undefined ? { edit } : {};
  declarations.set(
    lock.holder,
    joinDeclarations(
      declarations.get(lock.holder) ?? null,
      {
        tags: Object.fromEntries(tagIds.map((id) => [id, { parts, fields, ...action }])),
        fields: Object.fromEntries(fieldIds.map((id) => [id, action])),
      },
      (msg) => warnings.push(`${lock.holder}: ${msg}`),
    ),
  );
}

function legacyPlacedEntry(lock: LegacyLock): PlacedLockEntry {
  return {
    holder: lock.holder,
    parts: lock.parts,
    fields: lock.fields,
    ...(lock.edit === undefined ? {} : { edit: lock.edit }),
  };
}

function affectedBy(
  nodes: readonly KbNode[],
  legacyIds: ReadonlySet<NodeId>,
  tagIds: readonly NodeId[],
  fieldIds: readonly NodeId[],
): NodeId[] {
  const chainOf = tagChains((id) => {
    const found = nodes.find((node) => node.id === id);
    return found;
  });
  const affected = new Set<NodeId>();
  for (const node of nodes) {
    if (legacyIds.has(node.id)) continue;
    if (tagIds.some((tagId) => chainOf.isA(node, tagId))) affected.add(node.id);
    if (fieldIds.some((fieldId) => (node.props[fieldId]?.length ?? 0) > 0)) {
      affected.add(node.id);
    }
  }
  return [...affected];
}

interface ConversionState {
  readonly nodes: readonly KbNode[];
  readonly legacyIds: ReadonlySet<NodeId>;
  readonly attachments: Attachments;
  readonly declarations: Map<NodeId, LockDeclaration>;
  readonly placed: Map<NodeId, Map<NodeId, PlacedLockEntry>>;
  readonly warnings: string[];
}

function convertLegacyLock(lock: LegacyLock, state: ConversionState): void {
  const { nodes, legacyIds, attachments, declarations, placed, warnings } = state;
  for (const nodeId of attachments.nodeRefs.get(lock.id) ?? []) {
    if (!legacyIds.has(nodeId)) addPlaced(placed, nodeId, legacyPlacedEntry(lock), warnings);
  }
  const tagIds = attachments.tagRefs.get(lock.id) ?? [];
  const fieldIds = attachments.fieldRefs.get(lock.id) ?? [];
  if (extensionNameOf(lock.holder) !== undefined) {
    if (tagIds.length > 0 || fieldIds.length > 0) {
      addDeclarationEntry(declarations, lock, tagIds, fieldIds, warnings);
    }
    return;
  }
  const affected = affectedBy(nodes, legacyIds, tagIds, fieldIds);
  warnings.push(
    `${lock.id}: holder ${lock.holder} is not an extension node; kept as placed locks on ${affected.length} node(s)`,
  );
  for (const nodeId of affected) addPlaced(placed, nodeId, legacyPlacedEntry(lock), warnings);
}

function mergeNodeEntries(
  node: KbNode,
  added: Map<NodeId, PlacedLockEntry>,
  warnings: string[],
): KbNode {
  const existing = placedLocksOf(node);
  const merged = new Map<NodeId, PlacedLockEntry>(
    existing.map((entry) => [entry.holder, entry] as const),
  );
  for (const [holder, entry] of [...added.entries()].toSorted(([a], [b]) => (a < b ? -1 : 1))) {
    merged.set(holder, {
      holder,
      ...joinLocks(merged.get(holder), entry, (msg) => warnings.push(`${node.id}: ${msg}`)),
    });
  }
  const values = [...merged.values()].toSorted((a, b) => (a.holder < b.holder ? -1 : 1));
  return withProps(node, { ...node.props, [SYSTEM_IDS.lockField]: encodeEntries(values) });
}

function convertNode(
  node: KbNode,
  legacyIds: ReadonlySet<NodeId>,
  placed: ReadonlyMap<NodeId, Map<NodeId, PlacedLockEntry>>,
  warnings: string[],
): KbNode {
  let props = node.props;
  if (
    refValuesOf(node, SYSTEM_IDS.locksField).length > 0 ||
    refValuesOf(node, SYSTEM_IDS.locksTaggedField).length > 0 ||
    refValuesOf(node, SYSTEM_IDS.locksValuesField).length > 0
  ) {
    const updated = { ...props };
    delete updated[SYSTEM_IDS.locksField];
    delete updated[SYSTEM_IDS.locksTaggedField];
    delete updated[SYSTEM_IDS.locksValuesField];
    props = updated;
  }
  const children = node.children.some((child) => legacyIds.has(child))
    ? node.children.filter((child) => !legacyIds.has(child))
    : node.children;
  let converted = props === node.props ? node : { ...node, props };
  if (children !== node.children) converted = { ...converted, children: [...children] };
  const added = placed.get(node.id);
  return added === undefined ? converted : mergeNodeEntries(converted, added, warnings);
}

function applyDeclarations(
  nodes: Map<NodeId, KbNode>,
  declarations: ReadonlyMap<NodeId, LockDeclaration>,
  at: string,
  warnings: string[],
): void {
  for (const [extensionId, converted] of declarations) {
    let extension = nodes.get(extensionId);
    if (extension === undefined) {
      extension = {
        id: extensionId,
        text: extensionNameOf(extensionId) ?? extensionId,
        props: {},
        children: [],
        createdAt: at,
        updatedAt: at,
      };
      nodes.set(extensionId, extension);
      const root = nodes.get(SYSTEM_IDS.extensionsRoot);
      if (root !== undefined && !root.children.includes(extensionId)) {
        nodes.set(root.id, { ...root, children: [...root.children, extensionId] });
      }
    }
    const existing = declaredLocksOf(extension);
    const merged = joinDeclarations(existing, converted, (msg) =>
      warnings.push(`${extensionId}: ${msg}`),
    );
    nodes.set(
      extension.id,
      withProps(extension, {
        ...extension.props,
        [SYSTEM_IDS.extensionLocksField]: [{ t: "str", v: encodeLockDeclaration(merged) }],
      }),
    );
  }
}

/**
 * Convert every #311 lock record in `nodes` to the new placed/declared
 * records, deleting the lock nodes and attachment fields. Pure; returns the
 * new node list (the same nodes unless something changed) and warnings for
 * anything kept only by a fallback.
 */
export function convertLegacyLocks(
  nodes: readonly KbNode[],
  at: string,
): { readonly nodes: KbNode[]; readonly warnings: readonly string[] } {
  const legacyNodes = nodes.filter(isLegacyLockNode);
  if (legacyNodes.length === 0) return { nodes: [...nodes], warnings: [] };
  const warnings: string[] = [];
  const legacyIds = new Set(legacyNodes.map((node) => node.id));
  const locks: LegacyLock[] = [];
  for (const node of legacyNodes) {
    const lock = legacyLockOf(node, warnings);
    if (lock !== null) locks.push(lock);
  }
  const attachments = legacyAttachments(nodes, legacyIds);
  const declarations = new Map<NodeId, LockDeclaration>();
  const placed = new Map<NodeId, Map<NodeId, PlacedLockEntry>>();
  const conversion: ConversionState = {
    nodes,
    legacyIds,
    attachments,
    declarations,
    placed,
    warnings,
  };
  for (const lock of locks) convertLegacyLock(lock, conversion);
  const next = new Map<NodeId, KbNode>();
  for (const node of nodes) {
    if (!legacyIds.has(node.id)) {
      next.set(node.id, convertNode(node, legacyIds, placed, warnings));
    }
  }
  applyDeclarations(next, declarations, at, warnings);
  return { nodes: [...next.values()], warnings };
}
