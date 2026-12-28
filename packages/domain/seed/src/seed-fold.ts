/**
 * The root's fold (DESIGN.md → Extension families → the seed is the root's
 * fold): every declaration's seed nodes, bundled or a trusted repository
 * extension's, the node each declaration derives
 * under `sys.extensions`, the option node each declared view derives under
 * `sys.views`, the option node each declared option (a backdrop, a design
 * system) derives
 * under the field of its kind, and the default view type its one provider
 * declares, folded
 * into the seed a store is opened with, together with which declaration
 * each folded node came from.
 */
import {
  changedFields,
  chosenProps,
  declaredOptionId,
  type DeclaredOptions,
  type DeclaredOptionSet,
  type SeedOption,
  LOCK_KEEPS_OPTION_IDS,
  lockNodeId,
  type LockDeclaration,
  SYSTEM_IDS,
  extensionNodeId,
  isSysPrefixed,
  isViewNode,
  type KbNode,
  type NodeId,
  nowIso,
  roleNodeId,
  seededCommand,
  typeRefsOf,
  type RoleDefinition,
  displaySettingFields,
  displaySettingRetirements,
  displaySettingValues,
  type SeedRetirement,
  VIEWS_MIGRATION,
  TAG_VIEWS,
  VIEW_FAMILY_OPTIONS,
  viewOptionId,
  type TagViewRole,
  type ViewFamily,
  type PreviewKind,
} from "@kb/model";

import { knobFields } from "@kb/appearance";

/**
 * A view as the seed names it: its id, the label its option node carries,
 * and the family it is one of. A view's key is one, so the option is derived
 * from the key and never declared a second time.
 */
export interface SeedView {
  readonly id: string;
  readonly label: string;
  readonly family?: ViewFamily | undefined;
  readonly command?: NodeId;
  /**
   * What preview the view draws of a node it opens (`ViewKey.preview`):
   * where it draws one and its source claims it as a tag's default view,
   * the display settings the fold derives for it (`displaySettingFields`)
   * offer the preview.
   */
  readonly preview?: PreviewKind | null | undefined;
}

/**
 * What one declaration gives the seed (DESIGN.md → Extension families → the
 * seed is the root's fold): its own system nodes under frozen ids, the
 * views whose option nodes the fold derives, and, from at most one source,
 * which of those views a node that names no view opens in.
 */
export interface SeedSource {
  readonly name: string;
  /** What its own node (`extensionNodeId(name)`) is called. */
  readonly label: string;
  readonly seed?: (at: string) => readonly KbNode[];
  readonly roles?: readonly RoleDefinition[];
  readonly views?: readonly { readonly key: SeedView }[];
  /**
   * Its own seed nodes it files under a list node, by that list's id: the
   * fold appends each id to the list's children, after those it already
   * has, in source order. A pin among the Pinned, a view node among the
   * Views, or a node only the source reads (a query its commands ask)
   * under its own node, `extensionNodeId(name)`, so the outline's home
   * does not show it. The nodes stay this source's.
   */
  readonly files?: Readonly<Record<NodeId, readonly NodeId[]>>;
  /** The declared options it contributes, by kind; the fold derives each one's option node. */
  readonly declaredOptions?: readonly DeclaredOptionSet[];
  /**
   * The view type a node that names no view opens in: one of this source's
   * own `views`, by its key, so it selects from the list and names nothing
   * else. The fold writes it as `sys.views`' `sys.f.view.default`.
   */
  readonly defaultView?: SeedView;
  /** The view each group starts with, by the group's key. */
  readonly familyDefaultViews?: Readonly<Record<ViewFamily, SeedView>>;
  /**
   * The tags whose nodes open in one of this source's own `views` before the
   * store's default: by the tag node's id, the view's key. The fold writes
   * each as that tag node's `sys.f.view.default`, the field `sys.views`
   * holds the store's in; a tag two sources claim is refused.
   */
  readonly tagDefaultViews?: Readonly<Record<NodeId, SeedView>>;
  /**
   * The tags whose nodes an outline draws as one of this source's own
   * `views`, in place of their row's text: by the tag node's id, the view's
   * key. The fold writes each as that tag node's `sys.f.view.row`; a tag two
   * sources claim is refused.
   */
  readonly tagRowViews?: Readonly<Record<NodeId, SeedView>>;
  /**
   * The seeded nodes, any source's, that open in one of the view nodes this
   * source seeds: by the node's id, the view node's. The fold writes each as
   * that node's `sys.f.views`, where a person names the views of a node of
   * their own; a node two sources claim is refused.
   */
  readonly nodeViews?: Readonly<Record<NodeId, NodeId>>;
  /**
   * The locks this source declares (DESIGN.md → Data model → Locks): each
   * named by a local id (`sys.lock.<name>.<lock>`), held by this source's
   * extension node, filed under it, and attached to its own tags (`tags` →
   * `sys.f.locks.tagged`) and fields (`values` → `sys.f.locks.values`).
   */
  readonly locks?: Readonly<Record<string, LockDeclaration>>;
  /**
   * The seeded ids it renamed or removed since a store could have been
   * seeded with them, each with what replaced it, if anything, and the
   * labels it changed: its rows of the retirement table (`SeedRetirement`),
   * which opening applies before it seeds.
   */
  readonly retires?: readonly SeedRetirement[];
}

/**
 * Where a source claims views for its tags, by the part they play
 * (`TAG_VIEWS`): the key of its own table for each role, by the tag's id
 * the view's key.
 */
export const TAG_VIEW_CLAIMS = {
  default: "tagDefaultViews",
  row: "tagRowViews",
} as const satisfies Record<TagViewRole, keyof SeedSource>;

/** Every role a tag's view plays, in the order `TAG_VIEWS` lists them. */
const TAG_VIEW_ROLES = Object.keys(TAG_VIEWS).filter(
  (role): role is TagViewRole => role in TAG_VIEW_CLAIMS,
);

/** Every view `source` claims for a tag, role by role: the role, the tag, the view. */
export function claimedTagViews(
  source: SeedSource,
): { readonly role: TagViewRole; readonly tag: NodeId; readonly view: SeedView }[] {
  return TAG_VIEW_ROLES.flatMap((role) =>
    Object.entries(source[TAG_VIEW_CLAIMS[role]] ?? {}).map(([tag, view]) => ({ role, tag, view })),
  );
}

/**
 * One source's claim on a view one carrier node names: the node and the
 * field the fold writes (`sys.views`' `sys.f.view.default` for the store's
 * default, a tag's field of its role for a tag's, a node's `sys.f.views` for
 * the view node it opens in), what the field is called, and what it names.
 */
interface ViewClaim {
  readonly on: NodeId;
  readonly field: NodeId;
  readonly label: string;
  readonly names: NodeId;
  readonly by: SeedSource;
  /** Why its source may not name that, or null: a source names only what it provides. */
  readonly refused: string | null;
}

/** The nodes the sources seed, by id, and the source each came from. */
interface SeededNodes {
  readonly byId: ReadonlyMap<NodeId, KbNode>;
  readonly owners: ReadonlyMap<NodeId, string>;
}

/** What a claim on a view type names: the option of one of its source's own views, of `family` where one asks for it. */
function namedOption(
  by: SeedSource,
  { id }: SeedView,
  family?: ViewFamily,
): Pick<ViewClaim, "names" | "by" | "refused"> {
  const provided = by.views?.find(({ key }) => key.id === id)?.key;
  const refused =
    provided === undefined
      ? "provides no such view"
      : family !== undefined && provided.family !== family
        ? `it is no view of the family ${family}`
        : null;
  return { names: viewOptionId(id), by, refused };
}

/** What a claim on a view node names: one its source seeds. */
function namedViewNode(
  by: SeedSource,
  id: NodeId,
  { byId, owners }: SeededNodes,
): Pick<ViewClaim, "names" | "by" | "refused"> {
  const own = owners.get(id) === by.name && isViewNode(byId.get(id));
  return { names: id, by, refused: own ? null : "seeds no such view node" };
}

/** Every view `sources` claim, in source order: the store's default, each tag's, role by role, then each node's. */
function viewClaims(sources: readonly SeedSource[], seeded: SeededNodes): ViewClaim[] {
  return sources.flatMap((source) => [
    ...(source.defaultView === undefined
      ? []
      : [
          {
            on: SYSTEM_IDS.viewsRoot,
            ...TAG_VIEWS.default,
            ...namedOption(source, source.defaultView),
          },
        ]),
    ...Object.entries(source.familyDefaultViews ?? {}).map(([family, view]) => ({
      on: declaredOptionId(VIEW_FAMILY_OPTIONS, family),
      ...TAG_VIEWS.default,
      ...namedOption(source, view, family),
    })),
    ...claimedTagViews(source).map(({ role, tag, view }) => ({
      on: tag,
      ...TAG_VIEWS[role],
      ...namedOption(source, view),
    })),
    ...Object.entries(source.nodeViews ?? {}).map(([on, view]) => ({
      on,
      field: SYSTEM_IDS.viewsField,
      label: "view",
      ...namedViewNode(source, view, seeded),
    })),
  ]);
}

/**
 * The view fields each claimed carrier holds, by its id: for each field,
 * the one claim on it, which must name one of its source's own views, or a
 * view node it seeds, on a node the fold seeds. Two claims on one carrier's
 * field, a claim on a node no source seeds, or one naming what its source
 * does not provide is a bundling defect, so it throws; a repository
 * extension's is refused like any declaration that does not fold. A carrier
 * no source claims names no view (`sys.views` naming no default, a node that
 * names no view opens as broken: DESIGN.md → View nodes).
 */
function viewClaimProps(
  sources: readonly SeedSource[],
  seeded: SeededNodes,
): Map<NodeId, KbNode["props"]> {
  const byField = Map.groupBy(
    viewClaims(sources, seeded),
    (claim) => `${claim.on}\u0000${claim.field}`,
  );
  const props = new Map<NodeId, KbNode["props"]>();
  for (const claims of byField.values()) {
    const [claim, second] = claims;
    if (claim === undefined) continue;
    const { on, field, label, names, refused } = claim;
    if (second !== undefined) {
      throw new Error(
        `the ${label} of ${on} is provided twice (${claims.map((c) => c.by.name).join(", ")})`,
      );
    }
    const by = claim.by.name;
    if (refused !== null) {
      throw new Error(`${by} names ${names} the ${label} of ${on} but ${refused}`);
    }
    if (!seeded.byId.has(on)) {
      throw new Error(`${by} names the ${label} of ${on}, which the seed does not hold`);
    }
    props.set(on, { ...props.get(on), [field]: [{ t: "ref", v: names }] });
  }
  return props;
}

/** Derive the lock nodes `source` declares, each held by `source`'s extension node. */
function lockNodesOf(source: SeedSource, at: string): KbNode[] {
  return Object.entries(source.locks ?? {}).map(([name, decl]): KbNode => {
    if (name.trim() === "") {
      throw new Error(`${source.name} declares a lock with an empty name`);
    }
    if (decl.values !== undefined && decl.values.length > 0 && !decl.keeps.includes("values")) {
      throw new Error(`${source.name} lock ${name} attaches to values without keeping "values"`);
    }
    if (decl.edit !== undefined && (decl.edit.trim() === "" || decl.edit.startsWith("ext."))) {
      throw new Error(
        `${source.name} lock ${name} edit must be a local action id of ${source.name}, got ${decl.edit}`,
      );
    }
    const keeps = [...new Set(decl.keeps)];
    const props: KbNode["props"] = {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.lockTag }],
      [SYSTEM_IDS.lockHolderField]: [{ t: "ref", v: extensionNodeId(source.name) }],
      ...(keeps.length === 0
        ? {}
        : {
            [SYSTEM_IDS.lockKeepsField]: keeps.map((aspect) => ({
              t: "ref",
              v: LOCK_KEEPS_OPTION_IDS[aspect],
            })),
          }),
      ...(decl.fields === undefined || decl.fields.length === 0
        ? {}
        : {
            [SYSTEM_IDS.lockFieldsField]: decl.fields.map((field) => ({ t: "ref", v: field })),
          }),
      ...(decl.edit === undefined
        ? {}
        : { [SYSTEM_IDS.lockEditField]: [{ t: "str", v: `ext.${source.name}.${decl.edit}` }] }),
    };
    return {
      id: lockNodeId(source.name, name),
      text: `${source.label}: ${name}`,
      props,
      children: [],
      createdAt: at,
      updatedAt: at,
    };
  });
}

/**
 * Lock attachments each source declares on its own tags (`sys.f.locks.tagged`)
 * and fields (`sys.f.locks.values`), validated so a family may lock only nodes
 * it owns and `fields` scopes only to known field definitions.
 */
function lockClaimProps(
  sources: readonly SeedSource[],
  { byId, owners }: SeededNodes,
): Map<NodeId, KbNode["props"]> {
  const props = new Map<NodeId, KbNode["props"]>();
  const attach = (target: NodeId, field: NodeId, lockId: NodeId) => {
    const held = props.get(target) ?? {};
    const list = held[field] ?? [];
    if (!list.some((v) => v.t === "ref" && v.v === lockId)) {
      props.set(target, { ...held, [field]: [...list, { t: "ref", v: lockId }] });
    }
  };
  for (const source of sources) {
    for (const [name, decl] of Object.entries(source.locks ?? {})) {
      const id = lockNodeId(source.name, name);
      for (const field of decl.fields ?? []) {
        const node = byId.get(field);
        if (node === undefined || !typeRefsOf(node).includes(SYSTEM_IDS.field)) {
          throw new Error(`${source.name} lock ${name} scopes values to unknown field ${field}`);
        }
      }
      for (const tag of decl.tags ?? []) {
        if (owners.get(tag) !== source.name) {
          throw new Error(`${source.name} locks tag ${tag}, which it does not seed`);
        }
        attach(tag, SYSTEM_IDS.locksTaggedField, id);
      }
      for (const field of decl.values ?? []) {
        if (owners.get(field) !== source.name) {
          throw new Error(`${source.name} locks values of ${field}, which it does not seed`);
        }
        attach(field, SYSTEM_IDS.locksValuesField, id);
      }
    }
  }
  return props;
}

/** The option node that names `view` under `sys.views`, carrying its family. */
function viewOptionNode(view: SeedView, at: string): KbNode {
  return {
    id: viewOptionId(view.id),
    text: view.label,
    props:
      view.family === undefined
        ? {}
        : {
            [SYSTEM_IDS.viewFamilyField]: [
              { t: "ref", v: declaredOptionId(VIEW_FAMILY_OPTIONS, view.family) },
            ],
          },
    children: [],
    createdAt: at,
    updatedAt: at,
  };
}

/**
 * Every kind `sources` declare options of, once each, in the order first
 * declared. A kind is its field: two kinds on one field with two prefixes
 * is a bundling defect, so it throws.
 */
interface DeclaredKind {
  readonly kind: DeclaredOptions;
  readonly order: Map<NodeId, number>;
}

function declaredKinds(sources: readonly SeedSource[]): DeclaredKind[] {
  const kinds = new Map<NodeId, DeclaredKind>();
  for (const { kind, options } of sources.flatMap((source) => source.declaredOptions ?? [])) {
    let known = kinds.get(kind.field);
    if (known === undefined) {
      known = { kind, order: new Map() };
      kinds.set(kind.field, known);
    } else if (known.kind.prefix !== kind.prefix) {
      throw new Error(
        `${kind.field}'s options are declared under ${known.kind.prefix} and ${kind.prefix}`,
      );
    }
    for (const option of options)
      known.order.set(declaredOptionId(kind, option.id), option.order ?? 0);
  }
  return [...kinds.values()];
}

/** The option nodes `source` declares among `kind`'s, in its order. */
function declaredOf(source: SeedSource, kind: DeclaredOptions, at: string): KbNode[] {
  return (source.declaredOptions ?? [])
    .filter((set) => set.kind.field === kind.field)
    .flatMap((set) => set.options.map((option) => declaredOptionNode(kind, option, at)));
}

/**
 * The option node that names the declared `option` among `kind`'s, a child
 * of its field, its knobs' fields its own children (`knobFields`).
 */
function declaredOptionNode(kind: DeclaredOptions, option: SeedOption, at: string): KbNode {
  const id = declaredOptionId(kind, option.id);
  return {
    id,
    text: option.label,
    props: { ...option.props, ...chosenProps(option) },
    children: knobFieldsOf(kind, option, at)
      .filter((node) => node.props[SYSTEM_IDS.configuresField] !== undefined)
      .map((node) => node.id),
    createdAt: at,
    updatedAt: at,
  };
}

/** The fields the knobs of the declared `option` derive on its option node (DESIGN-UI.md → Knobs). */
function knobFieldsOf(kind: DeclaredOptions, option: SeedOption, at: string): KbNode[] {
  return knobFields(declaredOptionId(kind, option.id), option.label, option.knobs ?? [], at);
}

/** Every knob field `source` declares, over every kind, in its order. */
function knobsOf(source: SeedSource, at: string): KbNode[] {
  return (source.declaredOptions ?? []).flatMap((set) =>
    set.options.flatMap((option) => knobFieldsOf(set.kind, option, at)),
  );
}

/** The views `source` claims as a tag's default view, each once: the ones its display settings are for. */
function tagOpened(source: SeedSource): SeedView[] {
  return [...new Set(Object.values(source.tagDefaultViews ?? {}))];
}

/**
 * A source's own node, `sys.extension.<name>`, as the fold derives it: named
 * by its label and holding no switch, so an optional family's switch reads as
 * its declared default until someone switches it. It holds the defaults of
 * the settings the fold derives for the source (`displaySettingValues`, one
 * set per view of it a tag opens its nodes in), so those show what is in effect. Being
 * one of `sys.extensions`' children is what it is, as a view's option is one
 * of `sys.views`'.
 */
function extensionNode(source: SeedSource, at: string): KbNode {
  return {
    id: extensionNodeId(source.name),
    text: source.label,
    props: Object.assign({}, ...tagOpened(source).map(displaySettingValues)),
    children: [],
    createdAt: at,
    updatedAt: at,
  };
}

/**
 * `nodes` with each source's `files` appended to the children of the list
 * node it names. A list no source declares, or a filed id that is not one
 * of the filing source's own seed nodes, is a bundling defect, so it
 * throws.
 */
function withFiled(
  nodes: readonly KbNode[],
  parts: readonly {
    readonly name: string;
    readonly seed: readonly KbNode[];
    readonly files: SeedSource["files"];
  }[],
): KbNode[] {
  const filed = new Map<NodeId, NodeId[]>();
  for (const { name, seed, files } of parts) {
    const own = new Set(seed.map((node) => node.id));
    for (const [list, ids] of Object.entries(files ?? {})) {
      const stray = ids.find((id) => !own.has(id));
      if (stray !== undefined) throw new Error(`${name} files ${stray}, which it does not seed`);
      filed.set(list, [...(filed.get(list) ?? []), ...ids]);
    }
  }
  for (const list of filed.keys()) {
    if (!nodes.some((node) => node.id === list)) throw new Error(`no seed source declares ${list}`);
  }
  return nodes.map((node) => {
    const ids = filed.get(node.id);
    return ids === undefined ? node : { ...node, children: [...node.children, ...ids] };
  });
}

/**
 * `nodes` with `derived` filed under the list node `rootId`, after the
 * children it already has, and placed right after it.
 */
function fileUnder(nodes: readonly KbNode[], rootId: string, derived: readonly KbNode[]): KbNode[] {
  const rootAt = nodes.findIndex((node) => node.id === rootId);
  const root = nodes[rootAt];
  if (root === undefined) throw new Error(`no seed source declares ${rootId}`);
  return [
    ...nodes.slice(0, rootAt),
    { ...root, children: [...root.children, ...derived.map((node) => node.id)] },
    ...derived,
    ...nodes.slice(rootAt + 1),
  ];
}

/**
 * One fold, read two ways: the seed a store is opened with, and its
 * provenance, the name of the source each of those nodes came from. A
 * source owns its seed nodes, the option node of each view and each
 * declared option it declares, and its own node; the list nodes the derived ones are filed under stay their
 * declarer's. The owner is known only here, where the fold already proves
 * each id has exactly one, so nothing else keeps a second copy of it.
 */
export interface FoldedSeed {
  readonly nodes: KbNode[];
  readonly owners: ReadonlyMap<NodeId, string>;
  /**
   * Every source's retirement rows, in source order (`retiredRows`), then
   * the display settings the fold derived once and derives no more
   * (`displaySettingRetirements`).
   */
  readonly retired: readonly SeedRetirement[];
}

/**
 * Every source's retirement rows, in source order. A retired id outside
 * the reserved `sys.` prefix (a store's other ids are its owner's, so a
 * row could delete a node a person made under the same id), an id retired
 * twice, a retired id the fold still seeds (opening would retire what it
 * then seeds again), a replacement the fold does not seed, a label or
 * values with no replacement to carry them or that the seed still writes
 * there, or a row that renames nothing and retires neither is a bundling
 * defect, so it throws.
 */
function retiredRows(
  sources: readonly SeedSource[],
  seeded: ReadonlyMap<NodeId, KbNode>,
): SeedRetirement[] {
  const rows = sources.flatMap((source) =>
    (source.retires ?? []).map((row) => ({ row, by: source.name })),
  );
  const retired = new Set<NodeId>();
  for (const { row, by } of rows) {
    if (row.after !== undefined && row.after !== VIEWS_MIGRATION) {
      throw new Error(`${by} retires ${row.from} after unknown migration ${row.after}`);
    }
    if (!isSysPrefixed(row.from)) {
      throw new Error(`${by} retires ${row.from}, which is not a reserved sys. id`);
    }
    if (row.to === row.from) {
      if (row.text === undefined && row.values === undefined)
        throw new Error(`${by} retires ${row.from} for itself`);
    } else {
      if (retired.has(row.from)) throw new Error(`${row.from} is retired twice`);
      retired.add(row.from);
      if (seeded.has(row.from))
        throw new Error(`${by} retires ${row.from}, which the seed still holds`);
    }
    const now = row.to === undefined ? undefined : seeded.get(row.to);
    if (row.to !== undefined && now === undefined) {
      throw new Error(`${by} retires ${row.from} for ${row.to}, which the seed does not hold`);
    }
    const { text, values = {} } = row;
    const fields = Object.keys(values);
    if (text === undefined && fields.length === 0) continue;
    if (now === undefined) {
      throw new Error(`${by} retires the label of ${row.from}, which nothing replaced`);
    }
    if (now.text === text) {
      throw new Error(
        `${by} retires the label "${text}", which the seed still writes on ${now.id}`,
      );
    }
    const changed = changedFields({ props: values }, now);
    const kept = fields.find((field) => !changed.includes(field));
    if (kept !== undefined) {
      throw new Error(`${by} retires the values of ${kept} the seed still writes on ${now.id}`);
    }
  }
  return rows.map(({ row }) => row);
}

/**
 * The seed a store is opened with: every source's nodes, in source order;
 * every source's own node, a child of `sys.extensions` in the same order;
 * and every source's views as option nodes, children of `sys.views` in the
 * same order; every source's declared options as option nodes, children of
 * the field of their kind (`declaredKinds`: `sys.f.backdrop`,
 * `sys.f.design-system`, or a family's own) in the same order; with
 * each claimed carrier naming the views its claimants declare, one per
 * field (`viewClaimProps`: `sys.views` names the store's default). Each derived node is placed right after its list. Each node's owner comes with it ({@link FoldedSeed}).
 * Pure data: it opens nothing, and it throws on an id two sources declare,
 * because that is a bundling defect no store can repair.
 */
export function foldSeed(sources: readonly SeedSource[], at: string = nowIso()): FoldedSeed {
  const kinds = declaredKinds(sources);
  const parts = sources.map((source) => {
    const locks = lockNodesOf(source, at);
    const ownId = extensionNodeId(source.name);
    const files: SeedSource["files"] =
      locks.length === 0
        ? source.files
        : {
            ...source.files,
            [ownId]: [...(source.files?.[ownId] ?? []), ...locks.map((node) => node.id)],
          };
    return {
      name: source.name,
      seed: [
        ...(source.seed?.(at) ?? []),
        ...locks,
        ...(source.views ?? []).flatMap(({ key }) =>
          key.command === undefined
            ? []
            : [seededCommand(key.command, `View as: ${key.label}`, at)],
        ),
        ...(source.roles ?? []).map(
          ({ role, label }): KbNode => ({
            id: roleNodeId(role),
            text: label,
            props: { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.roleTag }] },
            children: [],
            createdAt: at,
            updatedAt: at,
          }),
        ),
        ...tagOpened(source).flatMap((view) => displaySettingFields(view, source.name, at)),
      ],
      files,
      options: (source.views ?? []).map((view) => viewOptionNode(view.key, at)),
      declared: kinds.map(({ kind }) => declaredOf(source, kind, at)),
      knobs: knobsOf(source, at),
      own: extensionNode(source, at),
    };
  });
  // A source's own node is a list its `files` may name, so it is filed with the rest.
  const owns = new Set(parts.map((part) => part.own.id));
  const filed = withFiled(
    [...parts.flatMap((part) => part.seed), ...parts.map((part) => part.own)],
    parts,
  );
  const withViews = fileUnder(
    filed.filter((node) => !owns.has(node.id)),
    SYSTEM_IDS.viewsRoot,
    parts.flatMap((part) => part.options),
  );
  const withDeclared = kinds.reduce(
    (nodes, { kind, order }, row) =>
      fileUnder(
        nodes,
        kind.field,
        parts
          .flatMap((part) => part.declared[row] ?? [])
          .toSorted((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)),
      ),
    withViews,
  );
  const folded = fileUnder(
    [...withDeclared, ...parts.flatMap((part) => part.knobs)],
    SYSTEM_IDS.extensionsRoot,
    filed.filter((node) => owns.has(node.id)),
  );
  const byId = new Map<NodeId, KbNode>();
  for (const node of folded) {
    if (byId.has(node.id)) throw new Error(`seed id ${node.id} is declared twice`);
    byId.set(node.id, node);
  }
  const owners = new Map(
    parts.flatMap((part) =>
      [...part.seed, ...part.options, ...part.declared.flat(), ...part.knobs, part.own].map(
        (node) => [node.id, part.name] as const,
      ),
    ),
  );
  // Read once every id is known to have one owner, so a doubled source is
  // refused for its ids first.
  const claimed = viewClaimProps(sources, { byId, owners });
  const locked = lockClaimProps(sources, { byId, owners });
  const retired = [
    ...retiredRows(sources, byId),
    ...sources.flatMap((source) => tagOpened(source).flatMap(displaySettingRetirements)),
  ];
  return {
    nodes: folded.map((node) => {
      const viewProps = claimed.get(node.id);
      const lockProps = locked.get(node.id);
      if (viewProps === undefined && lockProps === undefined) return node;
      return {
        ...node,
        props: { ...node.props, ...viewProps, ...lockProps },
      };
    }),
    owners,
    retired,
  };
}
