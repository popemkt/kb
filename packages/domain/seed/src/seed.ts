import {
  BACKDROP_HEADS,
  BACKDROP_HEAD_OPTION_IDS,
  BACKDROP_DIRECTIONS,
  BACKDROP_DIRECTION_OPTION_IDS,
  BACKDROP_STRENGTHS,
  BACKDROP_STRENGTH_OPTION_IDS,
  MOTION_EFFECTS,
  MOTION_FIELD_IDS,
  MOTION_INTENSITIES,
  MOTION_MODES,
  MOTION_SPEEDS,
  MOTION_STYLES,
  motionEffectFieldId,
  motionOptionId,
  TEXT_CONTRASTS,
  TEXT_CONTRAST_OPTION_IDS,
  type MotionOptionSetting,
  type MotionSettings,
} from "@kb/appearance";
import {
  LOCK_KEEPS,
  LIST_NAMES,
  LOCK_KEEPS_OPTION_IDS,
  MIGRATION_STATES,
  SYSTEM_IDS,
  canonicalJson,
  extensionNodeId,
  migrationStateId,
  typeRefsOf,
  type KbNode,
  type NodeId,
  type PropValue,
  nowIso,
  FIELD_TYPES,
  FIELD_TYPE_OPTION_IDS,
  seededShowField,
  childrenTargetQuery,
  type FieldType,
  ONTOLOGY_TARGET_QUERY,
  ADDITIVE_FIELDS,
  VIEW_NODE_TARGET_QUERY,
  VIEW_OPTION_TARGET_QUERY,
  seededField,
  seededTag,
  seededCommand,
  retireSeeded,
  type FieldOptions,
} from "@kb/model";

import type { FoldedSeed } from "./seed-fold.ts";
import { seedRemovalLookup } from "./removals.ts";

/** What a ref field whose values never close a cycle declares: acyclic. */
const ACYCLIC: KbNode["props"] = { [SYSTEM_IDS.acyclicField]: [{ t: "bool", v: true }] };

/**
 * Core's system nodes, the seed core's declaration contributes. Idempotent —
 * same ids every time. A store is never seeded with these alone: it is
 * seeded with the fold of every bundled declaration ({@link foldSeed}),
 * core's first, which also derives the view options these nodes refer to.
 */
export function systemSeedNodes(at: string = nowIso()): KbNode[] {
  const mk = (id: string, text: string, props: KbNode["props"] = {}): KbNode => ({
    id,
    text,
    props,
    children: [],
    createdAt: at,
    updatedAt: at,
  });

  const typedField = (id: string, text: string, type: FieldType, opts: FieldOptions = {}): KbNode =>
    seededField(id, text, type, at, opts);
  const singleField = (
    id: string,
    text: string,
    type: FieldType,
    opts: FieldOptions = {},
  ): KbNode => seededField(id, text, type, at, { ...opts, one: true });
  // A field whose values a node's structure or a surface of its own holds.
  const OWNED = { show: "never" } as const;

  // A field node's own configuration is a field template, exactly like a tag's.
  // That is what lets one rule — "surface the fields your kinds and tags
  // template" — serve tag pages, field pages, and ordinary tagged nodes alike,
  // instead of a bespoke panel per kind.
  const field = mk(SYSTEM_IDS.field, "sys.field", {
    [SYSTEM_IDS.fieldsField]: [
      { t: "ref", v: SYSTEM_IDS.fieldTypeField },
      { t: "ref", v: SYSTEM_IDS.cardinalityField },
      { t: "ref", v: SYSTEM_IDS.targetTagField },
      { t: "ref", v: SYSTEM_IDS.targetQueryField },
      { t: "ref", v: SYSTEM_IDS.relationInverseField },
      { t: "ref", v: SYSTEM_IDS.acyclicField },
      // Last, where the seed's union puts them in a store seeded before them.
      { t: "ref", v: SYSTEM_IDS.showField },
      { t: "ref", v: SYSTEM_IDS.pinnedField },
      { t: "ref", v: SYSTEM_IDS.fillFromField },
    ],
  });
  const typeField = typedField(SYSTEM_IDS.typeField, "type", "ref", OWNED);
  const fieldsField = typedField(SYSTEM_IDS.fieldsField, "fields", "ref", OWNED);
  const colorField = singleField(SYSTEM_IDS.colorField, "color", "text");
  // Any node's description (DESIGN.md → Data model → descriptions): drawn
  // under its name and as its hint, never as a row. Its label is not plain
  // "description", which the gallery's brief already answers to.
  // GAP [[01M7ZP9E60FSJZGBMZEBEFSNGQ]]
  const descriptionField = singleField(
    SYSTEM_IDS.descriptionField,
    "node description",
    "text",
    OWNED,
  );
  // Where a field's rows are drawn: one of its own children (the option-set
  // shape), and whether it leads the lists of fields (DESIGN.md → Data model
  // → field display).
  // Settings of every field (they configure the kind `sys.field`), so a
  // person shows, pins or fills a seeded field as they do their own.
  const configuresFields: KbNode["props"] = {
    [SYSTEM_IDS.configuresField]: [{ t: "ref", v: SYSTEM_IDS.field }],
  };
  const showNodes = seededShowField(at, configuresFields);
  const pinnedField = singleField(SYSTEM_IDS.pinnedField, "pinned", "checkbox", {
    props: configuresFields,
  });
  /*
   * How a tag shapes the nodes it is on (DESIGN.md → Data model → tag
   * behaviours): the tags a node added under one of its nodes gets and the
   * title its nodes are named by, settings of every tag; and the field a
   * field fills from when a tag of it is gained, a setting of every field.
   */
  const configuresTags: KbNode["props"] = {
    [SYSTEM_IDS.configuresField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
  };
  const childTagField = typedField(SYSTEM_IDS.tagChildTagField, "child tag", "ref", {
    props: { ...configuresTags, [SYSTEM_IDS.targetTagField]: [{ t: "ref", v: SYSTEM_IDS.tag }] },
  });
  const titleField = singleField(SYSTEM_IDS.tagTitleField, "title", "text", {
    props: configuresTags,
  });
  // The box a tag's nodes show: the field it is tied to and the value
  // that checks it, an option of that field (none for a checkbox).
  const checkField = singleField(SYSTEM_IDS.tagCheckField, "checkbox", "ref", {
    props: { ...configuresTags, [SYSTEM_IDS.targetTagField]: [{ t: "ref", v: SYSTEM_IDS.field }] },
  });
  const checkedValueField = singleField(SYSTEM_IDS.tagCheckedValueField, "checked value", "ref", {
    props: configuresTags,
  });
  // Whether a tag's nodes are markdown documents: text read whole, title derived.
  const documentField = singleField(SYSTEM_IDS.tagDocumentField, "document", "checkbox", {
    props: configuresTags,
  });
  const fillFromField = singleField(SYSTEM_IDS.fillFromField, "fill from", "ref", {
    props: {
      ...configuresFields,
      [SYSTEM_IDS.targetTagField]: [{ t: "ref", v: SYSTEM_IDS.field }],
    },
  });
  /*
   * Field types are nodes, and they are the type field's **children** — the
   * option-set shape (DESIGN → Kinds, roles and options). A `field-type`
   * supertag once existed only so `targetTag` had something to point at; it
   * named no concept, because "text" is not a kind of thing, it is one of the
   * values `fieldType` may take. Parenting says exactly that and nothing more,
   * and it is what a user does for their own option list: add a child under
   * the field. The ordinary ref editor renders the type slot either way.
   * The sys options are write-guarded; a user's own list is not.
   */
  const fieldTypeOptions = FIELD_TYPES.map((type) => mk(FIELD_TYPE_OPTION_IDS[type], type));
  const fieldTypeField: KbNode = {
    ...singleField(SYSTEM_IDS.fieldTypeField, "fieldType", "ref"),
    children: fieldTypeOptions.map((option) => option.id),
  };
  // Cardinality is declared the way a type is: a ref to one of the field's own
  // children. It is one setting itself, so it declares itself single.
  const cardinalityOptions = [
    mk(SYSTEM_IDS.cardinalityOne, "one"),
    mk(SYSTEM_IDS.cardinalityMany, "many"),
  ];
  const cardinalityField: KbNode = {
    ...singleField(SYSTEM_IDS.cardinalityField, "cardinality", "ref"),
    children: cardinalityOptions.map((option) => option.id),
  };
  const targetTagField = typedField(SYSTEM_IDS.targetTagField, "targetTag", "ref");
  /*
   * The tags a tag extends: a setting of every tag (it configures the kind
   * `sys.tag`), whose values are tags, and an additive list on a seeded tag,
   * so a person makes a family's tag extend theirs and keeps what it ships.
   * No tag extends itself, however far round: it is acyclic.
   */
  const extendsField = typedField(SYSTEM_IDS.extendsField, "extends", "ref", {
    props: {
      ...ACYCLIC,
      [SYSTEM_IDS.configuresField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
      [SYSTEM_IDS.targetTagField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
    },
  });
  const targetQueryField = singleField(SYSTEM_IDS.targetQueryField, "targetQuery", "text");
  const relationInverseField = singleField(SYSTEM_IDS.relationInverseField, "inverse", "text");
  const acyclicField = singleField(SYSTEM_IDS.acyclicField, "acyclic", "checkbox");
  // Deliberately NOT self-typed. `sys.f.type` is the kind slot, and a ref to
  // `sys.tag` there declares "this node is a supertag" — chipTagsOf skips it
  // precisely so it never renders as a chip. Listing sys.tag among selectable
  // tags would dress a kind change up as tag application, which is a second
  // mechanism for one concept. Promotion is its own gesture instead.
  const tag = mk(SYSTEM_IDS.tag, "sys.tag", {
    [SYSTEM_IDS.fieldsField]: [
      { t: "ref", v: SYSTEM_IDS.colorField },
      { t: "ref", v: SYSTEM_IDS.viewDefaultField },
      { t: "ref", v: SYSTEM_IDS.viewRowField },
      // Last, where the seed's union puts them in a store seeded before them.
      { t: "ref", v: SYSTEM_IDS.extendsField },
      { t: "ref", v: SYSTEM_IDS.tagChildTagField },
      { t: "ref", v: SYSTEM_IDS.tagTitleField },
      { t: "ref", v: SYSTEM_IDS.tagCheckField },
      { t: "ref", v: SYSTEM_IDS.tagCheckedValueField },
      { t: "ref", v: SYSTEM_IDS.tagDocumentField },
    ],
  });

  // Command type + palette command instances (W3)
  const command = mk(SYSTEM_IDS.command, "sys.command");
  const cmd = (id: string, text: string): KbNode => seededCommand(id, text, at);
  const commands: KbNode[] = [
    cmd(SYSTEM_IDS.cmdAddNode, "Add node"),
    cmd(SYSTEM_IDS.cmdAddTag, "New tag"),
    cmd(SYSTEM_IDS.cmdDefineField, "Define field"),
    cmd(SYSTEM_IDS.cmdGoQuery, "Saved queries"),
    cmd(SYSTEM_IDS.cmdNewQuery, "New query node"),
    // W8a shell commands: device prefs popover + quick toggles
    cmd(SYSTEM_IDS.cmdSettings, "Settings"),
    cmd(SYSTEM_IDS.cmdExtensions, "Settings: Extensions"),
    cmd(SYSTEM_IDS.cmdToggleTheme, "Toggle theme"),
    cmd(SYSTEM_IDS.cmdSwitchDesignSystem, "Switch design system"),
    cmd(SYSTEM_IDS.cmdToggleWidth, "Toggle width"),
    cmd(SYSTEM_IDS.cmdDebugShowFields, "Debug: show all fields"),
    cmd(SYSTEM_IDS.cmdToggleCheck, "Toggle check"),
    cmd(SYSTEM_IDS.cmdExpandAll, "Expand all"),
    cmd(SYSTEM_IDS.cmdCollapseAll, "Collapse all"),
    cmd(SYSTEM_IDS.cmdUndo, "Undo"),
    cmd(SYSTEM_IDS.cmdRedo, "Redo"),
    cmd(SYSTEM_IDS.cmdGoBack, "Go back"),
    cmd(SYSTEM_IDS.cmdGoForward, "Go forward"),
    cmd(SYSTEM_IDS.cmdViewFilter, "Filter…"),
    // r5 ontology commands
    cmd(SYSTEM_IDS.cmdNewOntology, "New ontology"),
    cmd(SYSTEM_IDS.cmdEnterOntology, "Enter ontology…"),
    cmd(SYSTEM_IDS.cmdExitOntology, "Exit ontology"),
    // Panes and layouts
    cmd(SYSTEM_IDS.cmdSaveWorkspace, "Save workspace"),
    cmd(SYSTEM_IDS.cmdClosePane, "Close pane"),
    cmd(SYSTEM_IDS.cmdGoTrash, "Go to Trash"),
  ];

  // Query nodes as pure system nodes (W4). A query node is any node carrying
  // `sys.f.query`; the field is the kind, so no `#query` supertag is seeded —
  // strip the field and the node is a plain node (DESIGN → Kinds, roles and
  // options).
  const queryField = singleField(SYSTEM_IDS.queryField, "query", "text", OWNED);
  const queryLimitField = singleField(SYSTEM_IDS.queryLimitField, "limit", "number", OWNED);

  // A frame view's settings (W7.0), held by its view node. The sort, display and group slots
  // name field nodes; colwidth is a JSON object held as one string.
  const viewSortField = typedField(SYSTEM_IDS.viewSortField, "view.sort", "ref", OWNED);
  const viewSortDirField = typedField(SYSTEM_IDS.viewSortDirField, "view.sort.dir", "text", OWNED);
  const viewDisplayField = typedField(SYSTEM_IDS.viewDisplayField, "view.display", "ref", OWNED);
  const viewColwidthField = singleField(
    SYSTEM_IDS.viewColwidthField,
    "view.colwidth",
    "text",
    OWNED,
  );
  const viewPagesizeField = singleField(
    SYSTEM_IDS.viewPagesizeField,
    "view.pagesize",
    "number",
    OWNED,
  );
  const viewGroupField = singleField(SYSTEM_IDS.viewGroupField, "view.group", "ref", OWNED);
  const viewCollapsedField = typedField(
    SYSTEM_IDS.viewCollapsedField,
    "view.collapsed",
    "text",
    OWNED,
  );
  const viewCalcField = singleField(SYSTEM_IDS.viewCalcField, "view.calc", "text", OWNED);
  const viewDateField = singleField(SYSTEM_IDS.viewDateField, "view.dateField", "ref", OWNED);
  const viewSpanField = singleField(SYSTEM_IDS.viewSpanField, "view.span", "text", OWNED);
  const viewHideEmptyField = singleField(
    SYSTEM_IDS.viewHideEmptyField,
    "view.hideEmpty",
    "checkbox",
    OWNED,
  );
  const viewFilterField = typedField(SYSTEM_IDS.viewFilterField, "view.filter", "text", OWNED);
  const nodeTextField = typedField(SYSTEM_IDS.nodeTextField, "node.text", "text");

  /*
   * View nodes (DESIGN → Kinds, roles and options → View nodes). The views
   * are an option set read by more than one field (`sys.f.view` takes any of
   * them, a renderer choice only the renderers), so they are children of a
   * list node, and each carries its family, which is what a query partitions
   * them by — the shape of the graph sources. The options themselves are not
   * core's to list: each is derived from a declared view's key when the seed
   * is folded ({@link foldSeed}), so the list node is seeded empty here.
   * The view type a node that names no view opens in (`sys.f.view.default`)
   * is not core's to name either: the fold writes it from the one
   * declaration that provides it ({@link SeedSource.defaultView}).
   */
  const viewFamilyField = singleField(SYSTEM_IDS.viewFamilyField, "view.family", "ref", OWNED);
  const viewsRoot = mk(SYSTEM_IDS.viewsRoot, "View types");

  const refField = (id: string, text: string, targetTag?: string, opts: FieldOptions = {}) =>
    typedField(id, text, "ref", {
      ...opts,
      props: {
        ...opts.props,
        ...(targetTag !== undefined && targetTag !== ""
          ? { [SYSTEM_IDS.targetTagField]: [{ t: "ref", v: targetTag }] }
          : {}),
      },
    });
  /*
   * A ref field whose allowed targets are the rows of one EDN query — the
   * general form of a target constraint (`sys.f.targetQuery`). Both callers
   * below used to write this object out inline.
   */
  const refQueryField = (id: string, text: string, edn: string, opts: FieldOptions = {}): KbNode =>
    typedField(id, text, "ref", {
      ...opts,
      props: { ...opts.props, [SYSTEM_IDS.targetQueryField]: [{ t: "str", v: edn }] },
    });

  // The view a node is (one option), and the view nodes a host names (many, in order).
  const viewField = refQueryField(SYSTEM_IDS.viewField, "view", VIEW_OPTION_TARGET_QUERY, {
    one: true,
    show: "never",
  });
  const viewsField = refQueryField(SYSTEM_IDS.viewsField, "views", VIEW_NODE_TARGET_QUERY, OWNED);
  /*
   * The view type a node that names no view opens in (one option): the
   * store's, held by `sys.views`, and a tag's, held by the tag node, which
   * its nodes open in first (DESIGN → View nodes). A setting of every tag
   * (it configures the kind `sys.tag`), which templates it, so a person
   * chooses a tag's in the editor, a seeded tag's too.
   */
  // GAP [[01M69DX3D78HDQJ7W5E4HGC4PJ]] its options are every view type, not only those a node opens in
  const viewDefaultField = refQueryField(
    SYSTEM_IDS.viewDefaultField,
    "view.default",
    VIEW_OPTION_TARGET_QUERY,
    {
      one: true,
      props: { [SYSTEM_IDS.configuresField]: [{ t: "ref", v: SYSTEM_IDS.tag }] },
    },
  );
  /*
   * The view a tag's nodes are drawn as in an outline, in place of their
   * row's text while no one edits it (one option, held by the tag node):
   * a setting of every tag, as `view.default` is, so a person chooses it in
   * the editor and a declaration's claim (`tagRowViews`) is only where it
   * starts (DESIGN-UI → Row views).
   */
  // GAP [[01M69DX3D78HDQJ7W5E4HGC4PJ]] its options are every view type, not only those drawn as a row
  const viewRowField = refQueryField(
    SYSTEM_IDS.viewRowField,
    "view.row",
    VIEW_OPTION_TARGET_QUERY,
    {
      one: true,
      props: { [SYSTEM_IDS.configuresField]: [{ t: "ref", v: SYSTEM_IDS.tag }] },
    },
  );
  // A docs view's params beside its subject (`lens.query`): which template, written where.
  const viewTemplateField = singleField(SYSTEM_IDS.viewTemplateField, "view.template", "text");
  const viewOutputField = singleField(SYSTEM_IDS.viewOutputField, "view.output", "text");
  const viewSavedQueryField = singleField(
    SYSTEM_IDS.viewSavedQueryField,
    "view.saved-query",
    "text",
  );

  // A view's subject (`lens.query`, `lens.focus`): every view's, so core's,
  // and written by the view that reads it (the graph's lens settings).
  const lensQueryField = singleField(SYSTEM_IDS.lensQueryField, "lens.query", "text", OWNED);
  const lensFocusField = singleField(SYSTEM_IDS.lensFocusField, "lens.focus", "ref", OWNED);

  // A layout view's arrangement (`layout.grid`): its pane tree as JSON text,
  // written by the layout view, never as a row.
  const layoutField = singleField(SYSTEM_IDS.layoutField, "layout", "text", OWNED);

  // Ontologies (r5 core): #ontology tag templating the sys.f.onto.* algebra.
  // No default ontology is seeded — an empty ontology list is a legitimate
  // empty state (unlike a graph page with zero perspectives).
  const ontoIncludeField = refField(
    SYSTEM_IDS.ontoIncludeField,
    "onto.include",
    SYSTEM_IDS.tag,
    OWNED,
  );
  const ontoMemberField = refField(SYSTEM_IDS.ontoMemberField, "onto.member", undefined, OWNED);
  const ontoExcludeField = refField(SYSTEM_IDS.ontoExcludeField, "onto.exclude", undefined, OWNED);
  // targetQuery (not targetTag) so the ref picker offers only #ontology nodes.
  const ontoExtendsField = refQueryField(
    SYSTEM_IDS.ontoExtendsField,
    "onto.extends",
    ONTOLOGY_TARGET_QUERY,
    { ...OWNED, props: ACYCLIC },
  );
  const ontoQueryField = singleField(SYSTEM_IDS.ontoQueryField, "onto.query", "text", OWNED);
  const ontoClosureField = singleField(SYSTEM_IDS.ontoClosureField, "onto.closure", "text", OWNED);
  /*
   * Contextual references: one ref-typed field and nothing else. Same anatomy
   * as a query node — the field is the kind — so a contextual reference is an
   * ordinary node in every other respect: children, tags, collapse state,
   * backlinks and keyboard behaviour all come for free.
   *
   * No target constraint on purpose: a reference may point at any node, and a
   * declared `targetTag` would narrow the picker to a rule the feature does
   * not have. `sys.f.onto.member` is unconstrained for the same reason.
   */
  const refTargetField = refField(SYSTEM_IDS.refTargetField, "ref.target", undefined, {
    one: true,
    show: "never",
  });

  /*
   * The Pinned list. Its children are contextual references to the pinned
   * nodes — a pin is an ordinary reference row, so order, drag-reorder,
   * backlinks and the ⌘K "Turn into reference…" gesture all come for free and
   * no `pinned` supertag has to exist to mark membership.
   *
   * No tag on the node either: it is a list, and being the node the sidebar
   * reads is the whole of what it is.
   */
  /*
   * The sidebar's pins. Core pins nothing: a family may file a pin of its
   * own here through the fold (`SeedSource.files`), as governance pins its
   * policies; every other pin is the person's own.
   */
  const pinnedRoot = mk(SYSTEM_IDS.pinnedRoot, LIST_NAMES[SYSTEM_IDS.pinnedRoot]);

  /*
   * The Views list: where a view node the UI makes is filed — a saved graph,
   * a frame's view. Being a view node is its `sys.f.view`, never membership
   * here, so a view node filed anywhere else is as much one. User-editable
   * for the Pinned list's reason: every new view writes a child into it.
   */
  const viewsList = mk(SYSTEM_IDS.viewsList, LIST_NAMES[SYSTEM_IDS.viewsList]);

  const ontologyTag = seededTag(
    SYSTEM_IDS.ontologyTag,
    "ontology",
    [
      SYSTEM_IDS.ontoIncludeField,
      SYSTEM_IDS.ontoMemberField,
      SYSTEM_IDS.ontoExcludeField,
      SYSTEM_IDS.ontoExtendsField,
      SYSTEM_IDS.ontoQueryField,
      SYSTEM_IDS.ontoClosureField,
    ],
    at,
  );

  /*
   * Extensions (DESIGN.md → Extension families). Each one's node is derived
   * by the fold from its declaration and filed under this list, as a view's
   * option is under `sys.views`, so core seeds the list empty and the switch
   * an optional family's node holds; no extension is named here.
   */
  const extensionsRoot = mk(SYSTEM_IDS.extensionsRoot, "Extensions");
  // A system field that is an extension's setting names it: one of that list's
  // children, or the list itself for a setting every extension's node has.
  const configuresField = refQueryField(
    SYSTEM_IDS.configuresField,
    "configures",
    childrenTargetQuery(SYSTEM_IDS.extensionsRoot),
    // Which node a setting configures is kb's wiring, not what a person
    // reads on the field: tucked.
    { one: true, show: "tucked" },
  );
  // A field whose values a family writes names it, so the page shows them at
  // rest and a person's edit is a deliberate step.
  const managedByField = refQueryField(
    SYSTEM_IDS.managedByField,
    "managed by",
    childrenTargetQuery(SYSTEM_IDS.extensionsRoot),
    // Which family manages a field is kb's wiring: tucked.
    { one: true, show: "tucked" },
  );
  // Whether a field's values keep what they name is its owner's to say, and
  // kb's wiring like the two above: tucked.
  const weakField = singleField(SYSTEM_IDS.weakField, "does not keep what it names", "checkbox", {
    show: "tucked",
  });
  /*
   * Trash (DESIGN.md → Removal): the place, at the top level, and what a node
   * put there says of where it was, which core manages. That it was under a
   * node does not keep that node, nor does the day it went in keep the day:
   * both weak. A page in Trash says what they do, and Trash's table names
   * them, so on the node itself they are tucked; its rank is nobody's to read.
   */
  const managedByCore: KbNode["props"] = {
    [SYSTEM_IDS.managedByField]: [{ t: "ref", v: extensionNodeId("core") }],
  };
  const managedWeak: KbNode["props"] = {
    ...managedByCore,
    [SYSTEM_IDS.weakField]: [{ t: "bool", v: true }],
  };
  const trashFields = [
    singleField(SYSTEM_IDS.trashAtField, "in Trash since", "date", {
      show: "tucked",
      props: managedWeak,
    }),
    singleField(SYSTEM_IDS.trashFromField, "was under", "ref", {
      show: "tucked",
      props: managedWeak,
    }),
    singleField(SYSTEM_IDS.trashRankField, "was at", "text", {
      show: "never",
      props: managedByCore,
    }),
  ];
  // Read off the graph where a view names it, never stored; a value put on it by hand keeps nothing.
  const nodeReferrersField = typedField(SYSTEM_IDS.nodeReferrersField, "referred to by", "ref", {
    props: managedWeak,
  });
  const trash = mk(SYSTEM_IDS.trash, "Trash");
  /*
   * Locks (DESIGN.md → Data model → Locks): a lock is a node of `sys.tag.lock`
   * naming its holder, which aspects it keeps, optional scoped fields, and an
   * optional edit action id, attached by `sys.f.locks` (node), `sys.f.locks.tagged`
   * (tag), or `sys.f.locks.values` (field). All lock wiring fields are tucked.
   */
  const lockHolderField = refQueryField(
    SYSTEM_IDS.lockHolderField,
    "lock holder",
    childrenTargetQuery(SYSTEM_IDS.extensionsRoot),
    { one: true, show: "tucked" },
  );
  const lockKeepsOptions = LOCK_KEEPS.map((aspect) => mk(LOCK_KEEPS_OPTION_IDS[aspect], aspect));
  const lockKeepsField: KbNode = {
    ...typedField(SYSTEM_IDS.lockKeepsField, "lock keeps", "ref", { show: "tucked" }),
    children: lockKeepsOptions.map((option) => option.id),
  };
  const lockFieldsField = refField(SYSTEM_IDS.lockFieldsField, "lock fields", SYSTEM_IDS.field, {
    show: "tucked",
  });
  const lockEditField = singleField(SYSTEM_IDS.lockEditField, "lock edit", "text", {
    show: "tucked",
  });
  const lockTag = seededTag(
    SYSTEM_IDS.lockTag,
    "lock",
    [
      SYSTEM_IDS.lockHolderField,
      SYSTEM_IDS.lockKeepsField,
      SYSTEM_IDS.lockFieldsField,
      SYSTEM_IDS.lockEditField,
    ],
    at,
  );
  const locksField = refField(SYSTEM_IDS.locksField, "locks", SYSTEM_IDS.lockTag, {
    show: "tucked",
  });
  const locksTaggedField = refField(
    SYSTEM_IDS.locksTaggedField,
    "locks tagged",
    SYSTEM_IDS.lockTag,
    { show: "tucked" },
  );
  const locksValuesField = refField(
    SYSTEM_IDS.locksValuesField,
    "locks values",
    SYSTEM_IDS.lockTag,
    { show: "tucked" },
  );
  const roleTag = seededTag(SYSTEM_IDS.roleTag, "role", [SYSTEM_IDS.providerField], at);
  const providerField = refQueryField(
    SYSTEM_IDS.providerField,
    "provider",
    childrenTargetQuery(SYSTEM_IDS.extensionsRoot),
    { one: true, props: { [SYSTEM_IDS.configuresField]: [{ t: "ref", v: SYSTEM_IDS.roleTag }] } },
  );
  // The switch: a setting of every extension's node.
  const enabled = singleField(SYSTEM_IDS.extensionEnabledField, "enabled", "checkbox");
  const extensionEnabledField: KbNode = {
    ...enabled,
    props: {
      ...enabled.props,
      [SYSTEM_IDS.configuresField]: [{ t: "ref", v: SYSTEM_IDS.extensionsRoot }],
    },
  };

  /*
   * The page head's backdrop (DESIGN-UI.md → Page-head backdrops): settings
   * of core's node, since the slot is core's. Each is an option set, so each
   * is its field's children. Which backdrops there are is not core's to
   * list: each option is derived from a declared backdrop when the seed is
   * folded ({@link foldSeed}), so the field is seeded with none.
   */
  const configuresCore: FieldOptions = {
    props: { [SYSTEM_IDS.configuresField]: [{ t: "ref", v: extensionNodeId("core") }] },
  };
  const backdropField = singleField(SYSTEM_IDS.backdropField, "backdrop", "ref", configuresCore);
  const headOptions = BACKDROP_HEADS.map((value) => mk(BACKDROP_HEAD_OPTION_IDS[value], value));
  const backdropHeadField: KbNode = {
    ...singleField(SYSTEM_IDS.backdropHeadField, "backdrop.head", "ref", configuresCore),
    children: headOptions.map((option) => option.id),
  };
  const strengthOptions = BACKDROP_STRENGTHS.map((value) =>
    mk(BACKDROP_STRENGTH_OPTION_IDS[value], value),
  );
  const backdropStrengthField: KbNode = {
    ...singleField(SYSTEM_IDS.backdropStrengthField, "backdrop.strength", "ref", configuresCore),
    children: strengthOptions.map((option) => option.id),
  };
  const directionOptions = BACKDROP_DIRECTIONS.map((value) =>
    mk(BACKDROP_DIRECTION_OPTION_IDS[value], value),
  );
  // The backdrop's art: a file of kb's own assets a backdrop draws in place of its own (`BackdropChoice.art`).
  const backdropArtField = singleField(
    SYSTEM_IDS.backdropArtField,
    "backdrop.art",
    "text",
    configuresCore,
  );
  // The variants a backdrop may show (`BackdropChoice.variants`): any of its field's children, the
  // declared backdrops' variants the fold derives, so it is seeded with none; none pinned, all.
  const backdropVariantField = typedField(
    SYSTEM_IDS.backdropVariantField,
    "backdrop.variant",
    "ref",
    configuresCore,
  );
  const backdropDirectionField: KbNode = {
    ...singleField(SYSTEM_IDS.backdropDirectionField, "backdrop.direction", "ref", configuresCore),
    children: directionOptions.map((option) => option.id),
  };
  /*
   * The design system the page is painted in (DESIGN-UI.md → Design tokens
   * → Design systems): a setting of core's node, since the page is core's.
   * Its options are derived from the declared systems, core's default
   * among them, when the seed is folded, so the field is seeded with none.
   */
  const designSystemField = singleField(
    SYSTEM_IDS.designSystemField,
    "designSystem",
    "ref",
    configuresCore,
  );
  /*
   * The page's text contrast (DESIGN-UI.md → Design tokens → Inks → Text
   * contrast): a setting of core's node beside the design system, an option
   * set of levels, unset by default.
   */
  const textContrastOptions = TEXT_CONTRASTS.map((level) =>
    mk(TEXT_CONTRAST_OPTION_IDS[level], level),
  );
  const textContrastField: KbNode = {
    ...singleField(SYSTEM_IDS.textContrastField, "text contrast", "ref", configuresCore),
    children: textContrastOptions.map((option) => option.id),
  };
  /*
   * How many backups of the store a machine keeps (DESIGN.md → Storage →
   * Backups): a setting of core's node, seeded with no value, so the
   * default applies until a person sets one.
   */
  const backupsKeptField = singleField(
    SYSTEM_IDS.backupsKeptField,
    "backups kept",
    "number",
    configuresCore,
  );
  /*
   * The backups a node keeps out of retention (DESIGN.md → Storage →
   * Backups): held by whatever needs a backup kept, many values.
   */
  const backupPinField = seededField(SYSTEM_IDS.backupPinField, "backup pin", "text", at, {
    show: "tucked",
  });
  /*
   * A family's data migration is recorded on a node tagged `migration`
   * (DESIGN.md → Action registry → Plugin data migrations), filed under the
   * Migrations list, which core's declaration files under its own node.
   * Only kb's `migration.*` actions write one; its state is an option set.
   */
  const migrationStates = MIGRATION_STATES.map((state) => mk(migrationStateId(state), state));
  // A record reads as its state and its problems; what kb keeps to run
  // it (which migration, the plan's digest and instant, the backup) is
  // tucked.
  const migrationFields = [
    singleField(SYSTEM_IDS.migrationField, "migration", "text", { show: "tucked" }),
    {
      ...singleField(SYSTEM_IDS.migrationStateField, "migration state", "ref"),
      children: migrationStates.map((option) => option.id),
    },
    singleField(SYSTEM_IDS.migrationDigestField, "plan digest", "text", { show: "tucked" }),
    singleField(SYSTEM_IDS.migrationAtField, "planned at", "text", { show: "tucked" }),
    singleField(SYSTEM_IDS.migrationBackupField, "backup before", "text", { show: "tucked" }),
    typedField(SYSTEM_IDS.migrationProblemsField, "problems", "text", { show: "filled" }),
  ];
  const migrationTag = seededTag(
    SYSTEM_IDS.migrationTag,
    "migration",
    migrationFields.map((entry) => entry.id),
    at,
  );
  const migrationsList = mk(SYSTEM_IDS.migrationsList, "Migrations");
  /*
   * Motion options (DESIGN-UI.md → Motion options): settings of core's
   * node, each unset by default, so the shown theme's preset (the same
   * fields on its option node) or the default applies. The four option
   * settings are option sets, so each is its field's children; each effect
   * is a checkbox.
   */
  const motionSetting = <S extends MotionOptionSetting>(
    setting: S,
    values: readonly MotionSettings[S][],
  ): KbNode[] => {
    const options = values.map((value) => mk(motionOptionId(setting, value), value));
    const settingField: KbNode = {
      ...singleField(MOTION_FIELD_IDS[setting], `motion.${setting}`, "ref", configuresCore),
      children: options.map((option) => option.id),
    };
    return [settingField, ...options];
  };
  const motionFields = [
    ...motionSetting("mode", MOTION_MODES),
    ...motionSetting("intensity", MOTION_INTENSITIES),
    ...motionSetting("style", MOTION_STYLES),
    ...motionSetting("speed", MOTION_SPEEDS),
    ...MOTION_EFFECTS.map((effect) =>
      singleField(motionEffectFieldId(effect), `motion.${effect}`, "checkbox", configuresCore),
    ),
  ];
  // Whether a `kb ui` server watches the root's own extensions (DESIGN.md →
  // Watching the root's own extensions): a setting of core's node, off unset.
  const extensionsWatchField = singleField(
    SYSTEM_IDS.extensionsWatchField,
    "extensions.watch",
    "checkbox",
    configuresCore,
  );
  // Whether a delete goes to Trash (DESIGN.md → Removal): a setting of core's node.
  const trashEnabledField = singleField(
    SYSTEM_IDS.trashEnabledField,
    "trash",
    "checkbox",
    configuresCore,
  );

  return [
    field,
    tag,
    typeField,
    fieldsField,
    colorField,
    descriptionField,
    ...showNodes,
    pinnedField,
    childTagField,
    titleField,
    checkField,
    checkedValueField,
    documentField,
    fillFromField,
    fieldTypeField,
    ...fieldTypeOptions,
    cardinalityField,
    ...cardinalityOptions,
    targetTagField,
    extendsField,
    targetQueryField,
    relationInverseField,
    acyclicField,
    command,
    ...commands,
    queryField,
    queryLimitField,
    viewSortField,
    viewSortDirField,
    viewDisplayField,
    viewColwidthField,
    viewPagesizeField,
    viewGroupField,
    viewCollapsedField,
    viewHideEmptyField,
    viewCalcField,
    viewDateField,
    viewSpanField,
    viewFilterField,
    nodeTextField,
    nodeReferrersField,
    viewField,
    viewsField,
    viewDefaultField,
    viewRowField,
    viewTemplateField,
    viewOutputField,
    viewSavedQueryField,
    viewFamilyField,
    viewsRoot,
    lensQueryField,
    lensFocusField,
    layoutField,
    ontoIncludeField,
    ontoMemberField,
    ontoExcludeField,
    ontoExtendsField,
    ontoQueryField,
    ontoClosureField,
    ontologyTag,
    refTargetField,
    pinnedRoot,
    viewsList,
    extensionsRoot,
    roleTag,
    providerField,
    extensionEnabledField,
    configuresField,
    managedByField,
    weakField,
    ...trashFields,
    trash,
    lockHolderField,
    lockKeepsField,
    ...lockKeepsOptions,
    lockFieldsField,
    lockEditField,
    lockTag,
    locksField,
    locksTaggedField,
    locksValuesField,
    backdropField,
    backdropHeadField,
    ...headOptions,
    backdropStrengthField,
    ...strengthOptions,
    backdropDirectionField,
    ...directionOptions,
    backdropArtField,
    backdropVariantField,
    designSystemField,
    textContrastField,
    ...textContrastOptions,
    backupsKeptField,
    backupPinField,
    ...migrationFields,
    ...migrationStates,
    migrationTag,
    migrationsList,
    ...motionFields,
    extensionsWatchField,
    trashEnabledField,
  ];
}

/**
 * Merge `seed` (the fold of the bundled declarations, {@link foldSeed}) into
 * existing nodes without overwriting user edits to sys.* text/props.
 *
 * First it applies the fold's retirement table ({@link retireSeeded}), so a
 * seeded id renamed since, such as the graph's default perspective
 * `sys.lens.all-mentions` → `lens.all-mentions`, is renamed in place (an
 * edit on the old id kept) or dropped for the replacement already there,
 * and every prop, value and child naming it follows.
 */
export function ensureSystemSeed(
  nodes: KbNode[],
  fold: Pick<FoldedSeed, "nodes" | "retired">,
): {
  nodes: KbNode[];
  seeded: boolean;
  /** Ids removed by migration (must be passed to store.commit deletes). */
  deletes: string[];
} {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const seed = fold.nodes;
  const seedById = new Map(seed.map((node) => [node.id, node]));

  // Retire BEFORE seeding defaults, so an edit on an old id is kept, and an
  // unedited label the seed has since changed takes the new one.
  const { deletes, changed: retired } = retireSeeded(
    byId,
    fold.retired.filter(({ after }) => after === undefined),
    (id) => seedById.get(id),
  );
  let seeded = retired;
  const removed = seedRemovalLookup(byId, fold.retired);

  for (const node of seed) {
    if (!byId.has(node.id) && !removed(node.id)) {
      byId.set(node.id, node);
      seeded = true;
    }
  }

  /*
   * Union what the seed ships into each additive list a stored node holds
   * (`ADDITIVE_FIELDS`: a tag's template and what it extends). The list is
   * the person's to add to and the owner's to grow (DESIGN.md → Data model
   * → write protection), so a field a family adds to its tag reaches a
   * store seeded before, after the person's own, and nothing of theirs is
   * dropped or moved. The fill-absent pass below never rewrites a key that
   * is present, so these keys are this pass's.
   */
  for (const declared of seedById.values()) {
    const existing = byId.get(declared.id);
    if (existing === undefined || existing === declared) continue;
    const grown: Record<string, PropValue[]> = {};
    for (const field of ADDITIVE_FIELDS) {
      const have = existing.props[field];
      if (have === undefined) continue;
      const held = new Set(have.flatMap((v) => (v.t === "ref" ? [v.v] : [])));
      const missing = (declared.props[field] ?? []).filter((v) => v.t === "ref" && !held.has(v.v));
      if (missing.length > 0) grown[field] = [...have, ...missing];
    }
    if (Object.keys(grown).length === 0) continue;
    byId.set(declared.id, { ...existing, props: { ...existing.props, ...grown } });
    seeded = true;
  }

  // Fill a newly introduced default unless the owner cleared its slot.
  for (const declared of seedById.values()) {
    const existing = byId.get(declared.id);
    if (existing === undefined || existing === declared) continue;
    const absent = Object.entries(declared.props).filter(
      ([field]) => !(field in existing.props) && !removed(declared.id, field),
    );
    if (absent.length === 0) continue;
    byId.set(declared.id, {
      ...existing,
      props: { ...existing.props, ...Object.fromEntries(absent) },
    });
    seeded = true;
  }

  if (reconcileDeclaredLocks(byId, seedById)) seeded = true;

  if (adoptSeedChildren(byId, seedById)) seeded = true;

  return { nodes: [...byId.values()], seeded, deletes };
}

/** Declared lock-definition fields reconciled when a family updates its lock declaration. */
const LOCK_DECLARED_FIELDS: readonly NodeId[] = [
  SYSTEM_IDS.lockHolderField,
  SYSTEM_IDS.lockKeepsField,
  SYSTEM_IDS.lockFieldsField,
  SYSTEM_IDS.lockEditField,
];

/** Attachment fields grown when a family adds new lock targets to its seeded tags/fields. */
const LOCK_DECLARED_ATTACHMENTS: readonly NodeId[] = [
  SYSTEM_IDS.locksTaggedField,
  SYSTEM_IDS.locksValuesField,
];

/**
 * Propagate lock declaration updates from `seedById` into existing seeded nodes:
 * - On seeded `sys.lock.*` nodes, reconcile the declared policy props (`holder`,
 *   `keeps`, `fields`, `edit`) while keeping person-edited `text`, `children`,
 *   and any extra props.
 * - On seeded tags and fields, union any newly declared `sys.lock.*` attachments
 *   into `sys.f.locks.tagged` / `sys.f.locks.values` without dropping existing ones.
 * Dropping a lock or detaching an existing attachment is an explicit migration.
 */
function reconcileLockNodeProps(
  declared: KbNode,
  existing: KbNode,
): Record<string, PropValue[]> | null {
  if (!typeRefsOf(declared).includes(SYSTEM_IDS.lockTag)) return null;
  let nextProps: Record<string, PropValue[]> | null = null;
  for (const field of LOCK_DECLARED_FIELDS) {
    const want = declared.props[field];
    const have = existing.props[field];
    if (canonicalJson(want ?? null) === canonicalJson(have ?? null)) continue;
    nextProps ??= { ...existing.props };
    if (want === undefined) delete nextProps[field];
    else nextProps[field] = want;
  }
  return nextProps;
}

function growLockAttachments(
  declared: KbNode,
  currentProps: Record<string, PropValue[]>,
): Record<string, PropValue[]> | null {
  let nextProps: Record<string, PropValue[]> | null = null;
  for (const field of LOCK_DECLARED_ATTACHMENTS) {
    const declaredRefs = declared.props[field];
    const have = currentProps[field];
    if (declaredRefs === undefined || have === undefined) continue;
    const held = new Set(have.flatMap((v) => (v.t === "ref" ? [v.v] : [])));
    const missing = declaredRefs.filter((v) => v.t === "ref" && !held.has(v.v));
    if (missing.length === 0) continue;
    nextProps ??= { ...currentProps };
    nextProps[field] = [...have, ...missing];
  }
  return nextProps;
}

function reconcileDeclaredLocks(
  byId: Map<NodeId, KbNode>,
  seedById: ReadonlyMap<NodeId, KbNode>,
): boolean {
  let changed = false;
  for (const declared of seedById.values()) {
    const existing = byId.get(declared.id);
    if (existing === undefined || existing === declared) continue;
    const lockProps = reconcileLockNodeProps(declared, existing);
    const attachedProps = growLockAttachments(declared, lockProps ?? existing.props);
    const merged = attachedProps ?? lockProps;
    if (merged !== null) {
      byId.set(declared.id, { ...existing, props: merged });
      changed = true;
    }
  }
  return changed;
}

/**
 * Adopt seed-declared children that nothing currently parents.
 *
 * The seed declares structure as well as props — a field's option set is its
 * children (DESIGN → Kinds, roles and options) — and a store created before
 * that declaration has the option nodes sitting at the forest root. Leaving
 * them there would make the declaration a dead seam: the resolver would derive
 * "the children of this field" and find none.
 *
 * Only orphans are adopted, and that is the whole rule. A node the owner has
 * already filed somewhere is their arrangement; re-parenting it here would both
 * overwrite that and hand the node two parents, which `txIntegrityError` rejects
 * outright. Same posture as the fill-absent props pass: an absent declaration is
 * a seed addition, a present one is a choice.
 */
function adoptSeedChildren(
  byId: Map<NodeId, KbNode>,
  seedById: ReadonlyMap<NodeId, KbNode>,
): boolean {
  const parented = new Set<NodeId>();
  for (const node of byId.values()) {
    for (const childId of node.children) parented.add(childId);
  }
  let adopted = false;
  for (const seed of seedById.values()) {
    const existing = byId.get(seed.id);
    if (existing === undefined || existing === seed) continue;
    const adopt = seed.children.filter((id) => byId.has(id) && !parented.has(id));
    if (adopt.length === 0) continue;
    for (const childId of adopt) parented.add(childId);
    byId.set(seed.id, { ...existing, children: [...existing.children, ...adopt] });
    adopted = true;
  }
  return adopted;
}
