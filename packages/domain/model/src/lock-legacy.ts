import type { StoredGraph } from "./store-state.ts";
import { fieldChanged } from "./tx.ts";
/** Convert #311 attachments before seed retirement, in the same open transaction. */
import { LOCK_FIELDS, SYSTEM_IDS, extensionNameOf, type KbNode, type NodeId } from "./model.ts";
import { firstRef, firstStr } from "./node-config.ts";
import { refValuesOf, typeRefsOf } from "./node-like.ts";
import {
  joinLocks,
  joinDeclarations,
  lockRecordsOf,
  unreadableLockMessage,
  declaredLocksOf,
  LOCK_PARTS,
  encodeLockDeclaration,
  encodePlacedLock,
  placedByHolder,
  LOCK_PEOPLE,
  lockDeclarationIssue,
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

function isLegacyLockNode(node: KbNode): boolean {
  return (
    typeRefsOf(node).includes(SYSTEM_IDS.lockTag) ||
    (node.id.startsWith("sys.lock.") && node.props[SYSTEM_IDS.lockHolderField] !== undefined)
  );
}

function legacyLockOf(node: KbNode, warnings: string[]): PlacedLockEntry | null {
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
  const family = extensionNameOf(holder);
  if (family === undefined)
    warnings.push(`${node.id}: holder ${holder} is not an extension, people may release the lock`);
  const action = firstStr(SYSTEM_IDS.lockEditField)(node.props);
  const prefix = `ext.${family}.`;
  const edit =
    family === undefined
      ? undefined
      : action?.startsWith(prefix) === true
        ? action.slice(prefix.length)
        : action;
  return {
    holder: family === undefined ? LOCK_PEOPLE : holder,
    parts: LOCK_PARTS.filter((part) => parts.has(part)),
    fields: parts.has("values") ? refValuesOf(node, SYSTEM_IDS.lockFieldsField) : [],
    ...(edit === undefined ? {} : { edit }),
  };
}

const ATTACHMENTS = [
  SYSTEM_IDS.locksField,
  SYSTEM_IDS.locksTaggedField,
  SYSTEM_IDS.locksValuesField,
] as const;

/** Keep a converted declaration reachable even when the family is no longer installed. */
function declare(
  nodes: Map<NodeId, KbNode>,
  holder: NodeId,
  record: LockDeclaration,
  at: string,
  warn: (message: string) => void,
) {
  const ext = nodes.get(holder) ?? {
    id: holder,
    text: extensionNameOf(holder) ?? holder,
    createdAt: at,
    updatedAt: at,
    children: [],
    props: {},
  };
  const merged = joinDeclarations(declaredLocksOf(ext), record, warn);
  nodes.set(holder, {
    ...ext,
    props: {
      ...ext.props,
      [SYSTEM_IDS.extensionLocksField]: [{ t: "str", v: encodeLockDeclaration(merged) }],
    },
  });
  const root = nodes.get(SYSTEM_IDS.extensionsRoot);
  if (root === undefined || root.children.includes(holder)) return;
  for (const parent of nodes.values())
    if (parent.children.includes(holder))
      nodes.set(parent.id, { ...parent, children: parent.children.filter((id) => id !== holder) });
  nodes.set(root.id, { ...root, children: [...root.children, holder] });
}

/** Convert before seed retirement so an interrupted open is safe to retry. */
export function convertLegacyLocks(
  nodes: readonly KbNode[],
  at: string,
): { nodes: KbNode[]; warnings: readonly string[] } {
  const legacy = nodes.filter(isLegacyLockNode);
  if (legacy.length === 0) return { nodes: [...nodes], warnings: [] };
  const warnings: string[] = [];
  const locks = new Map(legacy.map((node) => [node.id, legacyLockOf(node, warnings)]));
  const converted = new Map<NodeId, KbNode>();
  for (const node of nodes) {
    if (locks.has(node.id)) continue;
    const props = { ...node.props };
    for (const field of ATTACHMENTS) delete props[field];
    converted.set(node.id, {
      ...node,
      props,
      children: node.children.filter((id) => !locks.has(id)),
    });
  }
  const names = [
    ...converted.keys(),
    ...legacy.map((node) => firstRef(SYSTEM_IDS.lockHolderField)(node.props) ?? ""),
  ].flatMap((id) => extensionNameOf(id) ?? []);
  const chains = tagChains((id) => converted.get(id));
  const place = (node: KbNode, entry: PlacedLockEntry) => {
    const entries = placedByHolder(node);
    const { holder } = entry;
    entries.set(holder, {
      holder,
      ...joinLocks(entries.get(holder), entry, (msg) => warnings.push(`${node.id}: ${msg}`)),
    });
    node.props[SYSTEM_IDS.lockField] = [...entries.values()]
      .toSorted((a, b) => (a.holder < b.holder ? -1 : 1))
      .map((value) => ({ t: "str", v: encodePlacedLock(value) }));
  };

  const attach = (field: NodeId, target: KbNode, entry: PlacedLockEntry) => {
    const { id } = target;
    if (field === SYSTEM_IDS.locksField) return place(target, entry);
    const onField = field === SYSTEM_IDS.locksValuesField;
    if (onField && !entry.parts.includes("values")) return;
    const { holder, parts, fields, edit } = entry;
    const action = edit === undefined ? {} : { edit };
    const record: LockDeclaration = onField
      ? { fields: { [id]: action } }
      : { tags: { [id]: { parts, fields, ...action } } };
    const family = extensionNameOf(holder);
    const warn = (msg: string) => warnings.push(`${id}: ${msg}`);
    if (family !== undefined && lockDeclarationIssue(family, record, names) === null)
      return declare(converted, holder, record, at, warn);
    warn(`kept ${holder}'s lock on the nodes it covers`);
    for (const node of converted.values()) {
      if (onField) {
        if ((node.props[id]?.length ?? 0) > 0)
          place(node, { holder, parts: ["values"], fields: [id], ...action });
      } else if (chains.isA(node, id)) place(node, entry);
    }
  };
  for (const node of nodes) {
    for (const field of ATTACHMENTS) {
      for (const id of refValuesOf(node, field)) {
        const entry = locks.get(id);
        const target = converted.get(node.id);
        if (target !== undefined && entry !== undefined && entry !== null)
          attach(field, target, entry);
      }
    }
  }
  return { nodes: [...converted.values()], warnings };
}

/** Do not retire an attachment whose converted record this build would narrow. */
export function legacyLockCollision(stored: StoredGraph): string | null {
  if (!ATTACHMENTS.some((field) => stored.holding(field).next().done !== true)) return null;
  const newer = [...stored.values()].filter((node) => lockRecordsOf(node).newer);
  if (!newer.length) return null;
  const next = new Map(
    convertLegacyLocks([...stored.values()], "").nodes.map((node) => [node.id, node]),
  );
  const clash = newer.find((node) =>
    LOCK_FIELDS.some((field) => fieldChanged(node, next.get(node.id), field)),
  );
  return clash ? unreadableLockMessage(clash.id) : null;
}
