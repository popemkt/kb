export const LOCK_IDS = {
  /**
   * Locks (DESIGN.md → Data model → Locks, `lock.ts`): one system field on
   * a locked node holds its placed entries (text, many, JSON: holder, parts,
   * optional field scope, optional edit action); one on an extension's node
   * holds the declaration its manifest states (text, one, JSON: own tags and
   * fields). Only the host and the lock actions write either one. Hidden in
   * the outliner (`sys.show.never`).
   */
  lockField: "sys.f.lock",
  extensionLocksField: "sys.f.extension.locks",
  extensionLockReleaseField: "sys.f.extension.lockRelease",
  /**
   * The retired #311 lock model's ids. Read only by conversion
   * (`lock-legacy.ts`) and by the retirement table; no seed writes them.
   */
  lockTag: "sys.tag.lock",
  lockHolderField: "sys.f.lock.holder",
  lockKeepsField: "sys.f.lock.keeps",
  lockKeepsNode: "sys.lock.keeps.node",
  lockKeepsChildren: "sys.lock.keeps.children",
  lockKeepsFields: "sys.lock.keeps.fields",
  lockKeepsValues: "sys.lock.keeps.values",
  lockFieldsField: "sys.f.lock.fields",
  lockEditField: "sys.f.lock.edit",
  /**
   * Where a lock applies, by the node that names it: on any node, the locks
   * that keep that node (`sys.f.locks`); on a tag, the locks that keep every
   * node it tags (`sys.f.locks.tagged`); on a field, the locks that keep its
   * values on every node (`sys.f.locks.values`). Naming a lock, or taking it
   * back, is a write of what it keeps, so it is its holder's alone.
   */
  locksField: "sys.f.locks",
  locksTaggedField: "sys.f.locks.tagged",
  locksValuesField: "sys.f.locks.values",
} as const;

/** Lock metadata travels only with whole stores. Each action writes its own field. */
export const LOCK_FIELDS = [
  LOCK_IDS.lockField,
  LOCK_IDS.extensionLocksField,
  LOCK_IDS.extensionLockReleaseField,
] as const;
