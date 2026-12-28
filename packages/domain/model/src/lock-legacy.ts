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
  LOCK_KEEPS_OPTION_IDS,
  LOCK_PARTS,
  encodeLockDeclaration,
  encodePlacedLock,
  parseLockDeclaration,
  placedLocksOf,
  type LockDeclaration,
  type LockFieldDeclaration,
  type LockPart,
  type LockTagDeclaration,
  type PlacedLockEntry,
} from "./lock.ts";
import { tagChains } from "./tag-kinds.ts";

const OPTION_TO_PART = new Map<NodeId, LockPart>(
  LOCK_PARTS.map((part) => [LOCK_KEEPS_OPTION_IDS[part], part] as const),
);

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

/** Merge two tag lock declarations: union parts and scoped fields, first edit wins. */
function mergeTagEntry(
  existing: LockTagDeclaration | undefined,
  incoming: LockTagDeclaration,
  label: string,
  warnings: string[],
): LockTagDeclaration {
  if (existing === undefined) return incoming;
  const parts = LOCK_PARTS.filter(
    (part) => existing.parts.includes(part) || incoming.parts.includes(part),
  );
  const scopes = [existing, incoming].filter(
    (entry): entry is LockTagDeclaration & { fields: readonly NodeId[] } =>
      entry.parts.includes("values") && (entry.fields?.length ?? 0) > 0,
  );
  const allValues = [existing, incoming].some(
    (entry) => entry.parts.includes("values") && (entry.fields?.length ?? 0) === 0,
  );
  const fields =
    !parts.includes("values") || allValues || scopes.length === 0
      ? undefined
      : [...new Set(scopes.flatMap((entry) => entry.fields))];
  const edits = [existing.edit, incoming.edit].filter(
    (edit): edit is string => edit !== undefined && edit !== "",
  );
  const edit = edits[0];
  if (edits.some((value) => value !== edit)) {
    warnings.push(
      `${label}: two locks name different edit actions (${edits.join(", ")}); kept ${edit}`,
    );
  }
  return {
    parts,
    ...(fields === undefined ? {} : { fields }),
    ...(edit === undefined ? {} : { edit }),
  };
}

function mergeFieldEntry(
  existing: LockFieldDeclaration | undefined,
  incoming: LockFieldDeclaration,
  label: string,
  warnings: string[],
): LockFieldDeclaration {
  if (existing === undefined) return incoming;
  const edits = [existing.edit, incoming.edit].filter(
    (edit): edit is string => edit !== undefined && edit !== "",
  );
  const edit = edits[0];
  if (edits.some((value) => value !== edit)) {
    warnings.push(
      `${label}: two locks name different edit actions (${edits.join(", ")}); kept ${edit}`,
    );
  }
  return edit === undefined ? {} : { edit };
}

function mergePlacedEntry(
  existing: PlacedLockEntry | undefined,
  incoming: PlacedLockEntry,
  label: string,
  warnings: string[],
): PlacedLockEntry {
  if (existing === undefined) return incoming;
  const existingTag: LockTagDeclaration = {
    parts: existing.parts,
    ...(existing.fields.length === 0 ? {} : { fields: existing.fields }),
    ...(existing.edit === undefined ? {} : { edit: existing.edit }),
  };
  const incomingTag: LockTagDeclaration = {
    parts: incoming.parts,
    ...(incoming.fields.length === 0 ? {} : { fields: incoming.fields }),
    ...(incoming.edit === undefined ? {} : { edit: incoming.edit }),
  };
  const merged = mergeTagEntry(existingTag, incomingTag, label, warnings);
  return {
    holder: incoming.holder,
    parts: merged.parts,
    fields: merged.fields ?? [],
    ...(merged.edit === undefined ? {} : { edit: merged.edit }),
  };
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
  held.set(
    entry.holder,
    mergePlacedEntry(held.get(entry.holder), entry, `${nodeId} (${entry.holder})`, warnings),
  );
  placed.set(nodeId, held);
}

function addDeclarationEntry(
  declarations: Map<NodeId, LockDeclaration>,
  lock: LegacyLock,
  tagIds: readonly NodeId[],
  fieldIds: readonly NodeId[],
  warnings: string[],
): void {
  const declaration = declarations.get(lock.holder) ?? {};
  const tagsMap = { ...declaration.tags };
  const fieldsMap = { ...declaration.fields };
  for (const tagId of tagIds) {
    tagsMap[tagId] = mergeTagEntry(
      tagsMap[tagId],
      {
        parts: lock.parts,
        ...(lock.fields.length === 0 ? {} : { fields: lock.fields }),
        ...(lock.edit === undefined ? {} : { edit: lock.edit }),
      },
      `${lock.holder} tag ${tagId}`,
      warnings,
    );
  }
  for (const fieldId of fieldIds) {
    const entry: LockFieldDeclaration = lock.edit === undefined ? {} : { edit: lock.edit };
    fieldsMap[fieldId] = mergeFieldEntry(
      fieldsMap[fieldId],
      entry,
      `${lock.holder} field ${fieldId}`,
      warnings,
    );
  }
  declarations.set(lock.holder, {
    ...(Object.keys(tagsMap).length === 0 ? {} : { tags: tagsMap }),
    ...(Object.keys(fieldsMap).length === 0 ? {} : { fields: fieldsMap }),
  });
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
    merged.set(
      holder,
      mergePlacedEntry(merged.get(holder), entry, `${node.id} (${holder})`, warnings),
    );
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
    const existing = parseExistingDeclaration(extension);
    const merged = mergeDeclarations(existing, converted, extensionId, warnings);
    nodes.set(
      extension.id,
      withProps(extension, {
        ...extension.props,
        [SYSTEM_IDS.extensionLocksField]: [{ t: "str", v: encodeLockDeclaration(merged) }],
      }),
    );
  }
}

function parseExistingDeclaration(node: KbNode): LockDeclaration | undefined {
  const text = node.props[SYSTEM_IDS.extensionLocksField]?.find((value) => value.t === "str");
  return text?.t === "str" ? (parseLockDeclaration(text.v) ?? undefined) : undefined;
}

function mergeDeclarations(
  existing: LockDeclaration | undefined,
  incoming: LockDeclaration,
  label: string,
  warnings: string[],
): LockDeclaration {
  if (existing === undefined) return incoming;
  const tags = { ...existing.tags };
  for (const [tagId, entry] of Object.entries(incoming.tags ?? {})) {
    tags[tagId] = mergeTagEntry(tags[tagId], entry, `${label} tag ${tagId}`, warnings);
  }
  const fields = { ...existing.fields };
  for (const [fieldId, entry] of Object.entries(incoming.fields ?? {})) {
    fields[fieldId] = mergeFieldEntry(
      fields[fieldId],
      entry,
      `${label} field ${fieldId}`,
      warnings,
    );
  }
  return {
    ...(Object.keys(tags).length === 0 ? {} : { tags }),
    ...(Object.keys(fields).length === 0 ? {} : { fields }),
  };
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
