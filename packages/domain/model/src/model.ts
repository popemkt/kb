import { Clock, DateTime, Effect, Option, Random } from "effect";
import { ulid } from "ulid";
import { dayAt, type LocalDate } from "./local-date.ts";
import { present } from "./present.ts";

/**
 * Time and identity seam — the single owner of both nondeterminism sources that
 * would otherwise leak into the store (see DESIGN, t2-dst).
 *
 * Rule 1 (abstraction before addition): Effect already owns these as the
 * `Clock` and `Random` services. Every store-reachable call site must go
 * through one of them; nothing here is a parallel capability record. The
 * harness provides a deterministic `Clock` and a seeded `Random` (`withSeed`),
 * so a whole history replays bit-identically. A grep-based guard test
 * (tests/dst/guard.test.ts) fails if any call site bypasses this seam.
 */

/** Node identity: ULID, or a reserved system id ({@link SYSTEM_IDS}: `sys.*`, and two list roots). */
export type NodeId = string;

/**
 * Property values keyed by field-node id.
 * Refs point at other nodes by NodeId.
 * `t`/`v` are correlated (same discriminant as wire + persistence schemas).
 * `date` is the legacy date carrier: it still decodes, no field accepts a new
 * one, and opening a store rewrites it to `str` (`migrateDateValues`).
 */
export type PropValue =
  | { t: "str"; v: string }
  | { t: "num"; v: number }
  | { t: "bool"; v: boolean }
  | { t: "date"; v: string }
  | { t: "ref"; v: NodeId };

/** Whether two values are one: the same kind, holding the same. */
export const sameValue = (a: PropValue, b: PropValue): boolean => a.t === b.t && a.v === b.v;

/** Everything is a node — fields and tags included. */
export interface KbNode {
  id: NodeId;
  text: string;
  /** key = FIELD NODE id, not a display name */
  props: Record<NodeId, PropValue[]>;
  /** ordered outline children */
  children: NodeId[];
  /**
   * Fractional sibling rank (DESIGN.md → Sibling ranks).
   *
   * Absent on a node no commit has ranked yet — one handed to the store
   * without a rank, or written outside kb — so absence is a real state, not a
   * `?` standing in for "sometimes". The store ranks it on the commit that
   * writes its group; until then readers order it through `compareRootOrder`.
   * Which state a node is in is asked through `order.ts`'s `rankOf`, never by
   * comparing against `undefined` or `""` at a call site.
   */
  order?: string;
  createdAt: string;
  updatedAt: string;
}

export const SYSTEM_IDS = {
  field: "sys.field",
  tag: "sys.tag",
  typeField: "sys.f.type",
  fieldsField: "sys.f.fields",
  /** Optional chip color on tag definition nodes (DESIGN-RESKIN §1.8). */
  colorField: "sys.f.color",
  /**
   * A node's description (DESIGN.md → Data model → Descriptions): text, one,
   * drawn under its name and as its hint in pickers (`descriptionOf`), never
   * as a field row.
   */
  descriptionField: "sys.f.description",
  /**
   * Where a field's rows are drawn (DESIGN.md → Data model → field display):
   * a ref to one of its own five children below; absent reads always.
   */
  showField: "sys.f.show",
  showAlways: "sys.show.always",
  showFilled: "sys.show.filled",
  showHidden: "sys.show.hidden",
  showTucked: "sys.show.tucked",
  showNever: "sys.show.never",
  /**
   * The checkbox show took over from: read, never written. Its `true` is
   * show hidden on a field whose show names no option (`fieldShowOf`).
   */
  hiddenField: "sys.f.hidden",
  /** A pinned field comes first wherever a node's or a frame's fields are listed (checkbox). */
  pinnedField: "sys.f.pinned",
  /**
   * How a tag shapes its nodes (DESIGN.md → Data model → tag behaviours):
   * the tags a node added under one of its nodes gets, and the title
   * template its nodes are named by, on a tag; the field a field fills from
   * when a tag of it is gained, on a field.
   */
  tagChildTagField: "sys.f.tag.childTag",
  tagTitleField: "sys.f.tag.title",
  fillFromField: "sys.f.fillFrom",
  /** The field a tag's nodes' box is tied to, and the value that checks it, on a tag. */
  tagCheckField: "sys.f.tag.check",
  tagCheckedValueField: "sys.f.tag.checkedValue",
  /** Whether a tag's nodes are markdown documents: their text read whole, their title derived (checkbox, on a tag). */
  tagDocumentField: "sys.f.tag.document",
  /** ⌘K: toggle the target row's box. */
  cmdToggleCheck: "sys.cmd.toggle-check",
  /** Declared value type on field nodes — a ref to one of the option nodes below. */
  fieldTypeField: "sys.f.fieldType",
  /**
   * Field types are option nodes, not an enum baked into a picker — and they
   * are `sys.f.fieldType`'s own **children**, which is how any field declares
   * a list of options (DESIGN → Kinds, roles and options). No supertag marks
   * them: "text" is not a kind of thing, it is one of the values the field may
   * take, and being a child of the field says that already.
   */
  ftText: "sys.ft.text",
  ftNumber: "sys.ft.number",
  ftDate: "sys.ft.date",
  ftTime: "sys.ft.time",
  ftUrl: "sys.ft.url",
  ftCheckbox: "sys.ft.checkbox",
  ftRef: "sys.ft.ref",
  /** A reference to where a key lives (`env:…`, `keychain:…`), never the key (`secret-ref.ts`). */
  ftSecret: "sys.ft.secret",
  /**
   * How many values a field holds — a ref to one of the two option nodes
   * below, which are this field's own children (the option-set shape, like
   * `sys.f.fieldType`'s). Absent means many: props are multi-valued unless a
   * field says otherwise, and a store written before the declaration existed
   * keeps meaning what it meant.
   */
  cardinalityField: "sys.f.cardinality",
  cardinalityOne: "sys.cardinality.one",
  cardinalityMany: "sys.cardinality.many",
  /** Ref constraint sugar: allowed target tag(s), multi = union. */
  targetTagField: "sys.f.targetTag",
  /**
   * The tags a tag extends (many, in order): its nodes are those tags'
   * nodes too, with their fields and views (DESIGN.md → Data model → Tags).
   */
  extendsField: "sys.f.extends",
  /** Ref constraint general form: EDN datalog of allowed node ids (wins over tag). */
  targetQueryField: "sys.f.targetQuery",
  /**
   * A ref field whose values never close a cycle (checkbox): no node reaches
   * itself by following the field (`closesCycle`). A tag's and an
   * ontology's `extends` declare it.
   */
  acyclicField: "sys.f.acyclic",
  /**
   * What a ref field's relation is called read against its direction
   * ("influenced by" for "influences"): plain text on the field node. The
   * graph's hop explanations and the outline's References read it; no
   * inverse edge is ever written.
   */
  relationInverseField: "sys.f.relation.inverse",
  /** Type node for palette command nodes (DESIGN-REFINE §2 W3). */
  command: "sys.command",
  cmdAddNode: "sys.cmd.add-node",
  cmdAddTag: "sys.cmd.add-tag",
  cmdDefineField: "sys.cmd.define-field",
  cmdGoQuery: "sys.cmd.go-query",
  cmdGoTrash: "sys.cmd.go-trash",
  cmdNewQuery: "sys.cmd.new-query",
  /** Device prefs + shell commands (DESIGN-RESKIN §1.7 W8a). */
  cmdSettings: "sys.cmd.settings",
  cmdExtensions: "sys.cmd.extensions",
  cmdToggleTheme: "sys.cmd.toggle-theme",
  cmdSwitchDesignSystem: "sys.cmd.switch-design-system",
  cmdToggleWidth: "sys.cmd.toggle-width",
  cmdDebugShowFields: "sys.cmd.debug-show-fields",
  cmdExpandAll: "sys.cmd.expand-all",
  cmdCollapseAll: "sys.cmd.collapse-all",
  cmdUndo: "sys.cmd.undo",
  cmdRedo: "sys.cmd.redo",
  cmdGoBack: "sys.cmd.go-back",
  cmdGoForward: "sys.cmd.go-forward",
  /**
   * Query nodes as pure system nodes (DESIGN-REFINE §2 W4). A query node is any
   * node carrying `sys.f.query` — the field is the kind, so there is no
   * `#query` supertag (DESIGN → Kinds, roles and options).
   */
  queryField: "sys.f.query",
  queryLimitField: "sys.f.query.limit",
  /**
   * Contextual references (Tana "contextual content"). A node carrying
   * `sys.f.ref.target` displays the target's text; its own children are content
   * local to *that* location. Same shape as a query node — one field and no
   * supertag — so it is an ordinary node everywhere else.
   *
   * `sys.f.ref.target` is deliberately unconstrained: a reference may point at
   * any node, and declaring a `targetTag` would be a constraint the feature
   * does not have (cf. `sys.f.onto.member`, unconstrained for the same reason).
   */
  refTargetField: "sys.f.ref.target",
  /** A frame view's settings (W7.0): the params of the view node a frame names. */
  viewSortField: "sys.f.view.sort",
  viewSortDirField: "sys.f.view.sort.dir",
  viewDisplayField: "sys.f.view.display",
  viewColwidthField: "sys.f.view.colwidth",
  viewPagesizeField: "sys.f.view.pagesize",
  /** W7.1 board group-by field (ref → field node). */
  viewGroupField: "sys.f.view.group",
  /** A grouped view's folded groups, one group key each (str, multi). */
  viewCollapsedField: "sys.f.view.collapsed",
  /** Whether a grouped view leaves out the groups no row falls in (bool). */
  viewHideEmptyField: "sys.f.view.hideEmpty",
  /** A table's calculation per column: one JSON text of field id → calculation. */
  viewCalcField: "sys.f.view.calc",
  /** The field a calendar dates its rows by (ref → a date field). */
  viewDateField: "sys.f.view.dateField",
  /** The days a calendar lays out: day, week or month (str). */
  viewSpanField: "sys.f.view.span",
  /** W7.1 filter clauses (str EDN, multi). */
  viewFilterField: "sys.f.view.filter",
  /**
   * A node's own text, as a field a view can name: the table's Name column,
   * sorted by and sized like any other column. It holds no values — a node's
   * text is its `text`, not a prop — and exists so that a view naming it names
   * a node, the way every other sort key does.
   */
  nodeTextField: "sys.f.node.text",
  /**
   * Who refers to a node or to one under it, as a field a view can name. It
   * holds no values either: the answer is the graph's (`referrersInto` in
   * `@kb/query`), read where the field is shown.
   */
  nodeReferrersField: "sys.f.node.referrers",
  /**
   * View nodes (`view-node.ts`; DESIGN → Kinds, roles and options → View
   * nodes). A node carrying `sys.f.view` — a ref to one of `sys.views`'
   * option children — is a view node, and its other props are that view's
   * params; the field is the kind, so there is no `#view` supertag.
   */
  viewField: "sys.f.view",
  /** The list whose children are the view options, one per view kb provides. */
  viewsRoot: "sys.views",
  /** Which family a view option belongs to (ref to one of its option children). */
  viewFamilyField: "sys.f.view.family",
  /** The view nodes a host names, in order; the first is its default. */
  viewsField: "sys.f.views",
  /**
   * The view type a node that names no view opens in: a ref to one of
   * `sys.views`' options, carried by `sys.views` and seeded.
   */
  viewDefaultField: "sys.f.view.default",
  /**
   * The view a tag's nodes are drawn as in place of their row's text: a ref
   * to one of `sys.views`' options, carried by a tag node.
   */
  viewRowField: "sys.f.view.row",
  /** A docs view's template: the name of a template an extension registers (text). */
  viewTemplateField: "sys.f.view.template",
  /** A docs view's output: the repo-relative markdown path it is written to (text). */
  viewOutputField: "sys.f.view.output",
  /** A docs view's subject as a saved query's name, instead of its own `lens.query` (text). */
  viewSavedQueryField: "sys.f.view.saved-query",
  cmdViewFilter: "sys.cmd.view-filter",
  /** Virtual root for saved queries (.kb/queries/*.edn); never in jsonl. */
  queriesRoot: "sys.queries",
  /**
   * A view's subject (`@kb/views`' `subject.ts`): the query that selects its
   * nodes and the node it draws. Named for the graph's lens, where they
   * began; every view reads them. The graph's own lens fields are its
   * family's (`@kb/graph`'s `GRAPH_IDS`).
   */
  lensQueryField: "sys.f.lens.query",
  /** Ego/tree root for tree + local lenses (ref, single). */
  lensFocusField: "sys.f.lens.focus",
  /**
   * The Pinned list. Its children are contextual references to the pinned
   * nodes, so "pinned" is membership of an ordered list rather than a supertag
   * (DESIGN → Kinds, roles and options).
   *
   * User-editable (NOT sys-prefixed), same reason as the graph's
   * `lens.all-mentions` and a sharper one: every pin writes a child into this node, which is precisely
   * what the `sys.*` guard exists to refuse. Being an ordinary node is also
   * what makes the list draggable in the outline — the order the sidebar reads
   * is written by the reorder the outline already has.
   */
  pinnedRoot: "pinned",
  /**
   * The Views list, where a view node the UI makes is filed. User-editable
   * (NOT sys-prefixed) for the Pinned list's reason: making a view writes a
   * child into it.
   */
  viewsList: "views",
  /**
   * A layout view's arrangement: its split-and-tab tree of panes, as
   * canonical JSON (text, single). DESIGN → View nodes → Layout views.
   */
  layoutField: "sys.f.layout",
  /**
   * Ontologies (r5 core): a named, editable lens over the graph. An ontology
   * is an ordinary node tagged `#ontology` carrying `sys.f.onto.*` props —
   * a new node KIND, not a new node type. Membership bookkeeping lives on
   * the ontology, never on the member (r5 §2.3), so a node that never joins
   * one carries zero ontology props.
   */
  ontologyTag: "sys.tag.ontology",
  /** ref, multi → tag nodes whose instances are members. */
  ontoIncludeField: "sys.f.onto.include",
  /** ref, multi → explicitly pinned member nodes. */
  ontoMemberField: "sys.f.onto.member",
  /** ref, multi → vetoed nodes; absolute, wins over every other source. */
  ontoExcludeField: "sys.f.onto.exclude",
  /** ref, multi → parent ontologies whose members are inherited (superset). */
  ontoExtendsField: "sys.f.onto.extends",
  /** str, single → parameter-free EDN datalog contributing member ids. */
  ontoQueryField: "sys.f.onto.query",
  /** str, single → "none" (default) | "descendants" structural pull. */
  ontoClosureField: "sys.f.onto.closure",
  cmdNewOntology: "sys.cmd.new-ontology",
  cmdEnterOntology: "sys.cmd.enter-ontology",
  cmdExitOntology: "sys.cmd.exit-ontology",
  /** Panes and layouts: keep the live arrangement as a layout node, close the focused pane. */
  cmdSaveWorkspace: "sys.cmd.save-workspace",
  cmdClosePane: "sys.cmd.close-pane",
  /**
   * The list whose children are the extensions' own nodes
   * (`extensionNodeId`), core's and every family's, each derived by the fold
   * from its declaration, so each extension is a node of the graph like any
   * other. Being one of its children is what an extension's node is.
   */
  extensionsRoot: "sys.extensions",
  roleTag: "sys.tag.role",
  providerField: "sys.f.provider",
  /**
   * Whether an optional family is on (checkbox, one), carried by its node.
   * Absent is its declared default; `extension.switch` is its one writer.
   */
  extensionEnabledField: "sys.f.extension.enabled",
  extensionRequiredField: "sys.f.extension.required",
  /**
   * On a field node: the extension whose setting it is (ref, one, to one of
   * `sys.extensions`' children). Its values on that extension's node are
   * written like any field's (`system-write.ts`), and the extension reads
   * them as its configuration.
   */
  configuresField: "sys.f.configures",
  /**
   * On a field node: the family whose values these are (ref, one, to one of
   * `sys.extensions`' children). The family writes them through its own
   * actions; a person may still write them, deliberately, and the page asks
   * for that step (`fieldWriting`). It constrains nothing itself: what a
   * value may be is the family's constraints' (DESIGN.md → Data-plane
   * freedom, "Constrain before you lock").
   */
  managedByField: "sys.f.managedBy",
  /**
   * On a field node: its values do not keep what they name (checkbox, one).
   * A value of a field marked so is no reference that holds a node back
   * (DESIGN.md → Removal; `isWeakField`), such as where a node in Trash came
   * from. It is the field's to declare, so no code lists the fields.
   */
  weakField: "sys.f.weak",
  /**
   * Trash (DESIGN.md → Removal, `trash.ts`): the node whose children are what
   * was put there, and what each of them says of where it was: the day it
   * went in (date), the parent it left (ref; none for the top level) and its
   * rank there (text).
   */
  trash: "sys.trash",
  trashAtField: "sys.f.trash.at",
  trashFromField: "sys.f.trash.from",
  trashRankField: "sys.f.trash.rank",
  /** Creation record (DESIGN.md → write protection): weak ref to creator + changed checkbox. */
  createdByField: "sys.f.createdBy",
  changedByOthersField: "sys.f.changedByOthers",
  /**
   * Whether a delete goes to Trash in this store (checkbox, one): a setting
   * of core's node, read by `isTrashOn`, which says what a store that does
   * not say means. Only a person changes it (DESIGN.md → Removal).
   */
  trashEnabledField: "sys.f.trash.enabled",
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
  /**
   * A page head's backdrop (`backdrop.ts`): which one, how strong and which
   * way it faces, each a ref to one of its field's children.
   * Settings of core's node, and on any node, of that node's page.
   */
  backdropField: "sys.f.backdrop",
  backdropHeadField: "sys.f.backdrop.head",
  backdropStrengthField: "sys.f.backdrop.strength",
  backdropDirectionField: "sys.f.backdrop.direction",
  backdropArtField: "sys.f.backdrop.art",
  /**
   * The variants a page head's backdrop may show (`backdrop.ts`): refs to
   * its field's children, the declared backdrops' variants; none, all.
   */
  backdropVariantField: "sys.f.backdrop.variant",
  /**
   * The design system the page is painted in (`design-system.ts`): a ref to
   * one of its field's children, the declared systems' options. A setting
   * of core's node.
   */
  designSystemField: "sys.f.design-system",
  /**
   * How far the page's words stand from its ground (`text-contrast.ts`): a
   * ref to one of its field's children. A setting of core's node.
   */
  textContrastField: "sys.f.text-contrast",
  /**
   * How many backups of this store a machine keeps (DESIGN.md → Storage →
   * Backups): a number, a setting of core's node; unset is the default.
   */
  backupsKeptField: "sys.f.backups.kept",
  /**
   * The backups a node keeps out of retention (DESIGN.md → Storage →
   * Backups): text, each a backup's id. Any node may hold it; a pending
   * migration's record pins the backup taken before it.
   */
  backupPinField: "sys.f.backup.pin",
  /**
   * The record of a family's data migration (DESIGN.md → Action registry →
   * Plugin data migrations): a node tagged `migration`, one per migration,
   * filed under the Migrations list, holding which migration it is, the
   * state it is in (a ref to one of its field's children), the digest and
   * instant of the plan it previewed, the backup taken before it, and what
   * its verify found wrong.
   */
  migrationTag: "sys.tag.migration",
  migrationsList: "sys.migrations",
  migrationField: "sys.f.migration",
  migrationStateField: "sys.f.migration.state",
  migrationDigestField: "sys.f.migration.digest",
  migrationAtField: "sys.f.migration.at",
  migrationBackupField: "sys.f.migration.backup",
  migrationProblemsField: "sys.f.migration.problems",
  /**
   * Motion options (`motion.ts`): the mode, intensity, style and speed, each
   * a ref to one of its field's children, and one checkbox field per effect
   * (`motionEffectFieldId`). Settings of core's node; a design system's
   * option node holds the same fields as its preset.
   */
  motionModeField: "sys.f.motion.mode",
  motionIntensityField: "sys.f.motion.intensity",
  motionStyleField: "sys.f.motion.style",
  motionSpeedField: "sys.f.motion.speed",
  /**
   * Whether a `kb ui` server watches the root's own `.kb/extensions/`
   * (checkbox, one): a setting of core's node, read by `extensionsWatched`
   * (`@kb/contracts`). Absent is off (DESIGN.md → Watching the root's own
   * extensions).
   */
  extensionsWatchField: "sys.f.extensions.watch",
} as const;

/** The fields that say where a root was: what core writes as a node goes into Trash and clears as it leaves. */
export const TRASH_FIELDS: readonly NodeId[] = [
  SYSTEM_IDS.trashAtField,
  SYSTEM_IDS.trashFromField,
  SYSTEM_IDS.trashRankField,
];

/** The fields the commit writes for a node's creation record. */
export const CREATION_FIELDS: readonly NodeId[] = [
  SYSTEM_IDS.createdByField,
  SYSTEM_IDS.changedByOthersField,
];

/** Every field written by kb's commit itself rather than a caller (Trash provenance and creation record). */
export const COMMIT_FIELDS: readonly NodeId[] = [...TRASH_FIELDS, ...CREATION_FIELDS];

/** Lock metadata travels only with whole stores. Each action writes its own field. */
export const LOCK_FIELDS = [
  SYSTEM_IDS.lockField,
  SYSTEM_IDS.extensionLocksField,
  SYSTEM_IDS.extensionLockReleaseField,
] as const;

/**
 * The names of the lists kb files a person's own nodes in. The seed writes
 * them, and a write that files a node in one the person deleted makes it
 * again under its name.
 */
export const LIST_NAMES = {
  [SYSTEM_IDS.pinnedRoot]: "Pinned",
  [SYSTEM_IDS.viewsList]: "Views",
} as const;

/**
 * The states a migration's record goes through: previewed, applied, then
 * verified or failed, then kept or rolled back. A rolled-back migration is
 * offered again, as one never run is.
 */
export const MIGRATION_STATES = [
  "previewed",
  "applied",
  "verified",
  "failed",
  "kept",
  "rolled-back",
] as const;
export type MigrationState = (typeof MIGRATION_STATES)[number];

/** The option node of the migration state `state`: one of `migration state`'s children. */
export function migrationStateId(state: MigrationState): NodeId {
  return `sys.migration-state.${state}`;
}

/** The record node of the migration `id` (`<family>.<id>`). */
export function migrationRecordId(id: string): NodeId {
  return `sys.migration.${id}`;
}

/** Any reserved / seeded id under the `sys.` prefix (browse yes, break no). */
export function isSysPrefixed(id: string): boolean {
  return id.startsWith("sys.");
}

/**
 * A ULID as {@link freshId} mints one, 26 Crockford base-32 characters,
 * alone or after the word kb puts before a node's id to name one it makes
 * for that node (`view.<id>`).
 */
const ULID_SHAPE = /^(?:[a-z]+\.)*[0-9A-HJKMNP-TV-Z]{26}$/;
/**
 * A reserved id under `sys.`: words joined by dots, and by the `:` and the
 * escaped `%3A` a key binding's id holds; nothing prose has between them.
 */
const SYS_SHAPE = /^sys\.[\w.:%-]+$/;
const RESERVED: ReadonlySet<string> = new Set(Object.values(SYSTEM_IDS));

/**
 * Whether `text` can only be a {@link NodeId} kb mints: a ULID, alone or after
 * a word, or a `sys.` id. Asked of text that is as often a label, where the
 * reserved ids that are words too (`pinned`, `views`) are words.
 */
export function isPlainlyNodeId(text: string): boolean {
  return ULID_SHAPE.test(text) || SYS_SHAPE.test(text);
}

/**
 * Whether `text` has the shape of a {@link NodeId} kb mints:
 * {@link isPlainlyNodeId}, or one of the {@link SYSTEM_IDS}.
 * A node may be given any other id, so what is stored as a reference is one
 * whatever its shape; this tells an id only where text may hold either.
 * Shape only: whether such a node exists is the store's to say.
 */
export function isNodeIdShaped(text: string): boolean {
  return isPlainlyNodeId(text) || RESERVED.has(text);
}

/**
 * The node of the extension named `name`, core and every family alike: its
 * switch (DESIGN.md → Extension families) and the fields that configure it.
 */
export function extensionNodeId(name: string): NodeId {
  return `sys.extension.${name}`;
}

/** The name of the extension whose own node `id` is, as {@link extensionNodeId} names one; none for any other id. */
export function extensionNameOf(id: NodeId): string | undefined {
  const prefix = extensionNodeId("");
  return id.startsWith(prefix) && id.length > prefix.length ? id.slice(prefix.length) : undefined;
}

/** Whether `id` is an extension's own node, as {@link extensionNodeId} names one. */
export function isExtensionNodeId(id: NodeId): boolean {
  return extensionNameOf(id) !== undefined;
}

/**
 * Wall-clock stamp for the non-Effect seed defaults. It reads the same
 * `Clock` the Effect path does, through the default runtime — a seeded replay
 * passes `at` explicitly instead, and the determinism seam guard is what says
 * where this may be called at all.
 */
export function nowIso(): string {
  return Effect.runSync(currentIso);
}

/**
 * Milliseconds since epoch → the store's canonical ISO timestamp. Kept as the
 * single formatting point so the store's time shape is owned here.
 */
export function isoFromMillis(ms: number): string {
  return DateTime.formatIso(DateTime.makeUnsafe(ms));
}

/**
 * TIME OWNER — the current instant as an Effect reading the `Clock` service.
 * Store-reachable Effect programs yield this; the harness overrides `Clock`.
 */
export const currentIso: Effect.Effect<string> = Effect.map(Clock.currentTimeMillis, isoFromMillis);

/**
 * One reading of the clock, for a run that answers synchronously: the
 * instant, and the time zone civil dates are read in (an IANA name or a
 * `±HH:MM` offset). Plain data, so a run can carry it where an Effect
 * cannot.
 */
export interface ClockSample {
  readonly nowMs: number;
  readonly timeZone: string;
}

/**
 * TIME OWNER, for synchronous readers — a sampler over the `Clock` and the
 * `DateTime.CurrentTimeZone` in scope when it is made (the host's own zone
 * when none is provided, read with the first sample and kept: naming it takes
 * milliseconds, which a sampler nobody calls does not spend); each call is
 * one {@link ClockSample}. A host that
 * builds a query index inside Effect yields this and hands the sampler over,
 * so the index never reads a wall clock of its own and the harness's `Clock`
 * pins it.
 */
export const clockSampler: Effect.Effect<() => ClockSample> = Effect.gen(function* () {
  const clock = yield* Clock.Clock;
  const zone = yield* Effect.serviceOption(DateTime.CurrentTimeZone);
  let timeZone: string | undefined;
  return () => ({
    nowMs: clock.currentTimeMillisUnsafe(),
    timeZone: (timeZone ??= DateTime.zoneToString(Option.getOrElse(zone, DateTime.zoneMakeLocal))),
  });
});

/**
 * TIME OWNER — the writer's today: the civil date the `Clock`'s instant falls
 * on in the time zone in scope (the host's own when none is provided). What a
 * relative date a person types (`today`, `next fri`) is read against
 * (`parseTypedValue`'s `today`), on every surface that takes typed values.
 */
export const currentLocalDate: Effect.Effect<LocalDate> = Effect.map(clockSampler, (sample) => {
  const { nowMs, timeZone } = sample();
  // The sampler names a zone it rendered itself, so it reads back; UTC is the floor.
  return present(dayAt(nowMs, timeZone) ?? dayAt(nowMs, "UTC"), "UTC is a time zone");
});

/** Holds the `Random` service as the single source of store identity entropy. */
const randomService = Random.Random;

/**
 * IDENTITY OWNER — a fresh, deterministic node id drawn from the seeded
 * `Random` service and the active `Clock` (ULID is time-ordered). Every id the
 * store mints flows here; the harness seeds `Random` so ids replay identically.
 */
export const freshId: Effect.Effect<NodeId> = Effect.gen(function* () {
  const ms = yield* Clock.currentTimeMillis;
  const rnd = yield* randomService;
  // `ulid(seedTime, …)` treats a falsy seed time as "use Date.now()", which
  // would silently re-introduce the nondeterminism this seam exists to own.
  // Coerce 0 → 1 so an epoch-0 clock still replays deterministically.
  return ulid(ms || 1, () => rnd.nextDoubleUnsafe());
});
