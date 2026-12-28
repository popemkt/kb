/**
 * The one command registry, behind both palettes and the runner.
 *
 * A command is registered beside its implementation: an id, when it applies,
 * what it does, and — for commands the graph has no node for — a label and an
 * icon. The ⌘K palette and the node menu are two *queries* over this list, and
 * running a command is a lookup. Before this, the node menu assembled its set
 * inline while rendering and `runPaletteCommand` branched over every id, so the
 * two re-derived availability separately and neither set was enumerable.
 *
 * Two kinds of command live here and the difference is where they are
 * offered (`menu`), which also decides their shape:
 *
 * - `global` commands are the `sys.command` nodes. The node is the source of
 *   truth for the title and the keys, so those rows carry no `chrome` — the
 *   registry binds an id to a handler and restates nothing.
 * - `node` commands act on the row the menu is anchored to. Nothing in the
 *   graph names them, so they carry their own label and icon, and their
 *   `menu` says where the node menu lists them: a group, then an order in
 *   it. A family's command takes a place among the shell's that way, so the
 *   order of this list means nothing.
 *
 * The state a command needs arrives as {@link CommandContext} from the palette
 * that already holds it: `lib/` is the leaf zone, so it reads no store.
 */
import { ulid } from "ulid";
import {
  ArrowBendDownRightIcon,
  ArrowsSplitIcon,
  ArrowBendUpLeftIcon,
  ArrowRightIcon,
  ArrowsOutLineVerticalIcon,
  ArrowSquareOutIcon,
  ArrowUUpLeftIcon,
  CheckSquareIcon,
  EyeIcon,
  EyeSlashIcon,
  HashIcon,
  IdentificationCardIcon,
  LinkBreakIcon,
  LinkSimpleIcon,
  MagnifyingGlassIcon,
  PencilSimpleLineIcon,
  PlusIcon,
  PushPinIcon,
  PushPinSlashIcon,
  SidebarSimpleIcon,
  SortAscendingIcon,
  SquareIcon,
  SquaresFourIcon,
  StarIcon,
  TextAaIcon,
  TextTIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import {
  refName,
  checkOf,
  extensionNodeId,
  extractMentions,
  hostViewIds,
  isContextualRef,
  isQueryNode,
  isTrashOn,
  isViewNode,
  keepsNothing,
  lockGestureRefusal,
  present,
  selectionRoots,
  togglesChecked,
  typeRefsOf,
  viewOptionOf,
  SYSTEM_IDS,
} from "@kb/model";
import {
  refNameIn,
  arrangesRow,
  browserHost,
  type Command,
  type CommandContext,
  CommandPoint,
  copyText,
  currentContributions,
  deleteNodes,
  frameViewOf,
  type FrameView,
  isPinned,
  isSysPrefixed,
  shownNode,
  shownNodeId,
  listOntologyItems,
  navigate,
  nodeAction,
  type NodeCommand,
  type NodeCommandListing,
  nodeMenu,
  NODE_MENU_GROUPS,
  ontologyPath,
  type OutlineCommandApi,
  type PageWrites,
  type ProvidedView,
  resolveVisibleProps,
  restoreNodes,
  schemaOf,
  trashedOf,
  ViewPoint,
  uiKernelReader,
  hasText,
  outdentsRow,
  type ThemePref,
  toast,
  WORKSPACE_ROOT_ID,
} from "@kb/ui-sdk";
import { SETTINGS_PATH } from "@/lib/settings-trigger";
import { chooseDesignSystem, DesignSystemPoint, shownDesignSystem } from "@kb/appearance-kit";
import { pageOpeningsOf } from "@/lib/node-openings";
import { countWords, sayCount } from "@/lib/word-count";
import { pageCatalog } from "@/lib/view-catalog";
import { settingsPath } from "@/lib/settings-parts";
import {
  LayoutView,
  layoutPanes,
  localIdOf,
  paramsFromProps,
  type FrameViewKey,
  type LayoutTree,
  type ViewKey,
  nodePath,
} from "@kb/views";
import { Result } from "effect";
import type { Contribution, Kernel } from "@kb/plugin";

/**
 * The boxes of the rows a command is about, each the box of the node its row
 * shows, as the row draws it; rows with none are left out (DESIGN.md → Data
 * model → tag behaviours, check).
 */
function rowChecks(ctx: CommandContext) {
  return shownIdsOf(ctx).flatMap((id) => {
    const node = ctx.outline.nodes.get(id);
    const check =
      node === undefined ? null : checkOf(node, (nodeId) => ctx.outline.nodes.get(nodeId));
    return check === null ? [] : [check];
  });
}

const GLOBAL = { where: "global" } as const;

const THEME_CYCLE: readonly ThemePref[] = ["light", "dark", "system"];

/** The member after `current` in a closed cycle. */
function nextIn<T>(cycle: readonly T[], current: T): T {
  const i = cycle.indexOf(current);
  return present(cycle[(i + 1) % cycle.length], "cycle index is a modulo");
}

/** The selected row, else the zoomed root — "which row is this command about". */
export function commandTargetNodeId(outline: OutlineCommandApi): string | null {
  if (outline.selectedNodeId !== null) return outline.selectedNodeId;
  if (outline.rootNodeId && outline.rootNodeId !== WORKSPACE_ROOT_ID) return outline.rootNodeId;
  return null;
}

/** Whether every row the command is about is pinned: what Pin / Unpin says it will do. */
function allPinned(ctx: CommandContext): boolean {
  const { nodeIds } = ctx.target;
  return nodeIds.length > 0 && nodeIds.every((id) => isPinned(ctx.outline.nodes, id));
}

/** The tags a row carries, by id (its kind slot, less the kinds themselves). */
function tagsOf(ctx: Pick<CommandContext, "outline">, nodeId: string): string[] {
  return typeRefsOf(ctx.outline.nodes.get(nodeId)).filter((id) => !isSysPrefixed(id));
}

/** Zoomed root, else selected non-sys row — "which frame owns the view config". */
export function viewTargetFrameId(outline: OutlineCommandApi): string | null {
  if (outline.rootNodeId && outline.rootNodeId !== WORKSPACE_ROOT_ID) return outline.rootNodeId;
  const selected = outline.selectedNodeId;
  if (selected !== null && !isSysPrefixed(selected)) return selected;
  return null;
}

function targetNode(ctx: CommandContext) {
  const id = ctx.target.nodeId;
  return id === null ? undefined : ctx.outline.nodes.get(id);
}

function targetShownNode(ctx: CommandContext, schema = browserHost().schema()) {
  const row = targetNode(ctx);
  return row === undefined ? undefined : shownNode(row, schema);
}

/** The ids of the nodes the rows a command is about show (`shownNodeId`), in the rows' order. */
function shownIdsOf(ctx: CommandContext): string[] {
  return ctx.target.nodeIds.map((id) => {
    const row = ctx.outline.nodes.get(id);
    return row === undefined ? id : shownNodeId(row);
  });
}

/** Whether the text the target row shows names a node (DESIGN-UI.md → Contextual references). */
function namesANode(ctx: CommandContext): boolean {
  const node = targetShownNode(ctx);
  return node !== undefined && extractMentions(node.text).length > 0;
}

function hasFrameSetting(ctx: CommandContext, param: keyof FrameView["params"]): boolean {
  const schema = browserHost().schema();
  const node = targetShownNode(ctx, schema);
  if (node === undefined) return false;
  const view = frameViewOf(
    node,
    schema,
    ctx.outline.frameViews().map(({ key }) => key),
  );
  return view?.params[param] !== undefined;
}

/** The frame a view command edits, or a toast saying there is none. */
function withFrame(ctx: CommandContext, body: (frameId: string) => void | Promise<void>) {
  const frameId = ctx.target.frameId;
  if (frameId === null) {
    toast("select a frame first");
    return undefined;
  }
  return body(frameId);
}

async function setGlobalFrameView(ctx: CommandContext, view: FrameViewKey): Promise<void> {
  await withFrame(ctx, (frameId) => ctx.writes.setFrameView(frameId, view));
}

/** The ontology to enter: the selected or zoomed one, else the first. */
function preferredOntologyId(ctx: CommandContext): string | null {
  const candidates = listOntologyItems(browserHost().schema());
  if (candidates.length === 0) {
    toast("No ontologies yet — try “New ontology”");
    return null;
  }
  const preferred =
    [ctx.outline.selectedNodeId, ctx.outline.rootNodeId].find((id) =>
      candidates.some((c) => c.id === id),
    ) ?? candidates[0]?.id;
  return preferred ?? null;
}

// GAP [[01MAN3DV9WBD6J8CVVASNEAVG2]] a canvas keeps its own history, which these commands do not step
/** Take one step through the page's history, or say there is none that way. */
async function stepHistory(writes: PageWrites, way: "undo" | "redo"): Promise<void> {
  if (writes.history()[way].length === 0) toast(`Nothing to ${way}`, "info");
  else await writes[way]();
}

const GLOBAL_COMMANDS: readonly Command[] = [
  { id: SYSTEM_IDS.cmdUndo, menu: GLOBAL, run: (ctx) => stepHistory(ctx.writes, "undo") },
  { id: SYSTEM_IDS.cmdRedo, menu: GLOBAL, run: (ctx) => stepHistory(ctx.writes, "redo") },
  {
    id: SYSTEM_IDS.cmdAddNode,
    menu: GLOBAL,
    run: async (ctx) => {
      const { selectedNodeId: selected, rootNodeId, nodes } = ctx.outline;
      // The page's own title selected is the page, not a row to add one after.
      if (selected !== null && selected !== rootNodeId) {
        const parent = nodes.get(selected)?.parentId ?? WORKSPACE_ROOT_ID;
        // GAP [[01MAQ6K48CT27VAY3WVX2ZB6HZ]] beside a card, it is made without the group's value
        await ctx.writes.createEmptyNode(parent, selected);
        return;
      }
      const newId = ulid();
      if (!(await ctx.writes.captureNode("", newId))) return;
      // Marked where it lands: leaving the page takes that page's empty rows along.
      ctx.outline.jumpToNode(newId);
      ctx.outline.markTransient(newId);
    },
  },
  {
    id: SYSTEM_IDS.cmdAddTag,
    menu: GLOBAL,
    run: async (ctx) => {
      const id = await ctx.writes.defineTag("untitled-tag");
      if (id !== null) ctx.outline.zoomTo(id);
    },
  },
  {
    id: SYSTEM_IDS.cmdDefineField,
    menu: GLOBAL,
    run: async (ctx) => {
      const id = await ctx.writes.defineField("untitled-field");
      if (id !== null) ctx.outline.zoomTo(id);
    },
  },
  {
    // The Query tab is gone (W8a); saved queries live under sys.queries.
    id: SYSTEM_IDS.cmdGoQuery,
    menu: GLOBAL,
    run: (ctx) => ctx.outline.zoomTo(SYSTEM_IDS.queriesRoot),
  },
  {
    // W4: #query tag + sys.f.query starter EDN, zoomed for editing.
    id: SYSTEM_IDS.cmdNewQuery,
    menu: GLOBAL,
    run: async (ctx) => {
      const newId = await ctx.writes.newQueryNode();
      if (newId !== null) ctx.outline.zoomTo(newId);
    },
  },
  {
    id: SYSTEM_IDS.cmdNewOntology,
    menu: GLOBAL,
    run: async (ctx) => {
      const id = await ctx.writes.defineOntology();
      if (id !== null) navigate(ontologyPath(id));
    },
  },
  {
    id: SYSTEM_IDS.cmdEnterOntology,
    menu: GLOBAL,
    run: (ctx) => {
      const id = preferredOntologyId(ctx);
      if (id !== null) navigate(ontologyPath(id));
    },
  },
  {
    id: SYSTEM_IDS.cmdExitOntology,
    menu: GLOBAL,
    run: (ctx) => {
      if (ctx.outline.ontologyId === null) {
        toast("Not inside an ontology");
        return;
      }
      ctx.outline.leaveScope();
    },
  },
  { id: SYSTEM_IDS.cmdSettings, menu: GLOBAL, run: () => navigate(SETTINGS_PATH) },
  {
    id: SYSTEM_IDS.cmdExtensions,
    menu: GLOBAL,
    run: () => navigate(settingsPath("extensions")),
  },
  {
    id: SYSTEM_IDS.cmdToggleTheme,
    menu: GLOBAL,
    run: (ctx) => ctx.prefs.setTheme(nextIn(THEME_CYCLE, ctx.prefs.theme)),
  },
  {
    id: SYSTEM_IDS.cmdSwitchDesignSystem,
    menu: GLOBAL,
    // Through the contributed systems from the one shown, so a stale choice steps from the default.
    run: async (ctx) => {
      const host = browserHost();
      const contributed = currentContributions(DesignSystemPoint);
      const shown = shownDesignSystem(contributed, host.node(extensionNodeId("core"))?.props);
      if (shown === null) return;
      const ids = contributed.map(({ value }) => value.key.id);
      await chooseDesignSystem(ctx.writes, nextIn(ids, shown.value.key.id));
    },
  },
  {
    id: SYSTEM_IDS.cmdToggleWidth,
    menu: GLOBAL,
    run: (ctx) => ctx.prefs.setWidth(ctx.prefs.width === "centered" ? "full" : "centered"),
  },
  {
    id: SYSTEM_IDS.cmdDebugShowFields,
    menu: GLOBAL,
    run: (ctx) => {
      const nodeId = ctx.target.nodeId;
      if (nodeId === null) {
        toast("select a node first");
        return;
      }
      ctx.debugFields.toggle(nodeId);
    },
  },
  {
    // The target rows' boxes (DESIGN-UI.md → A tag's box), offered only
    // where one has a box: the box is opt-in and off by default.
    id: SYSTEM_IDS.cmdToggleCheck,
    menu: GLOBAL,
    when: (ctx) => rowChecks(ctx).length > 0,
    run: async (ctx) => {
      await ctx.writes.toggleChecks(shownIdsOf(ctx));
    },
  },
  {
    id: SYSTEM_IDS.cmdViewFilter,
    menu: GLOBAL,
    run: (ctx) =>
      withFrame(ctx, (frameId) => {
        ctx.ui.showViewToolbar(frameId, true);
      }),
  },
  {
    id: SYSTEM_IDS.cmdSaveWorkspace,
    menu: GLOBAL,
    run: async (ctx) => {
      const count = layoutPanes(ctx.workspace.layout).length;
      await ctx.workspace.save(`Workspace · ${count} ${count === 1 ? "pane" : "panes"}`);
    },
  },
  {
    id: SYSTEM_IDS.cmdClosePane,
    menu: GLOBAL,
    when: (ctx) => layoutPanes(ctx.workspace.layout).length > 1,
    run: (ctx) => ctx.workspace.close(ctx.workspace.focused),
  },
];

/** The arrangement a layout view node holds, when the node is one and holds a legal one. */
function layoutOf(ctx: CommandContext): LayoutTree | null {
  const node = targetNode(ctx);
  if (node === undefined || viewOptionOf(node) !== LayoutView.option) return null;
  const params = paramsFromProps(LayoutView, node.props, null, () => {});
  return Result.isSuccess(params) ? params.success.root : null;
}

/** Node lookup over the whole graph: a lock, a name or a way to open a node is not the page's scope. */
function graphLookup() {
  const schema = browserHost().schema();
  return (id: string) => schema.get(id);
}

/** Whether `gesture` is allowed for every target id (none refused by an active lock). */
function allowsForTargets(
  ctx: CommandContext,
  ids: readonly string[],
  kind: "delete" | "move" | "addTag" | "addField",
): boolean {
  if (ids.length === 0) return false;
  const nodeOf = graphLookup();
  return ids.every((id) => {
    if (kind === "delete" || kind === "move") {
      return (
        lockGestureRefusal({ kind, id, parentId: ctx.outline.nodes.get(id)?.parentId }, nodeOf) ===
        null
      );
    }
    return lockGestureRefusal({ kind, id }, nodeOf) === null;
  });
}

/** The rows a command takes away or puts back: a selected row under another selected row goes with it. */
const targetRoots = (ctx: CommandContext): readonly string[] =>
  selectionRoots(ctx.target.nodeIds, (id) => ctx.outline.nodes.get(id)?.parentId);

/** Whether `id` is in Trash, by itself or with what it is under. */
const inTrash = (id: string): boolean => browserHost().schema().trashRootOf(id) !== undefined;

/** Whether nothing of `roots` is lost when they are deleted together, so Trash gets none of them (DESIGN.md → Removal). */
function areEmpty(roots: readonly string[]): boolean {
  const { index } = browserHost().graph.state();
  if (index === null) return false;
  const going = new Map(roots.map((id) => [id, undefined]));
  const referrersOf = (id: string) => index.referrersOf([id]).get(id) ?? [];
  return roots.every((id) => keepsNothing(index.stored, id, { going, referrersOf }));
}

/** What Delete does with the rows it is about, as it is named (DESIGN-UI.md → Trash). */
function deleteLabel(ctx: CommandContext): string {
  const roots = targetRoots(ctx);
  if (roots.every(inTrash)) return "Delete for good";
  if (isTrashOn(browserHost().schema()) && !areEmpty(roots)) return "Move to Trash";
  return ctx.target.nodeIds.length > 1 ? "Delete nodes" : "Delete node";
}

/** Whether at least one target node carries a tag that can be removed without hitting a lock. */
function canRemoveAnyTag(ctx: CommandContext): boolean {
  const nodeOf = graphLookup();
  return ctx.target.nodeIds.some((id) => {
    const row = ctx.outline.nodes.get(id);
    const shownId = row === undefined ? id : shownNodeId(row);
    return tagsOf(ctx, id).some(
      (tagId) => lockGestureRefusal({ kind: "untag", id: shownId, tagId }, nodeOf) === null,
    );
  });
}

/**
 * The shell's own node commands. Each says where the node menu lists it,
 * and a conditional one when it is offered (`when`).
 */
const NODE_COMMANDS: readonly NodeCommand[] = [
  {
    id: "add-tag",
    menu: nodeMenu("make", 10),
    many: true,
    chrome: () => ({ label: "Add tag", icon: <HashIcon size={14} weight="bold" /> }),
    when: (ctx) => allowsForTargets(ctx, shownIdsOf(ctx), "addTag"),
    run: (ctx) => ctx.palette.openStep("outline.add-tag"),
  },
  {
    id: "remove-tag",
    menu: nodeMenu("make", 12),
    many: true,
    chrome: () => ({ label: "Remove tag…", icon: <HashIcon size={14} weight="regular" /> }),
    when: canRemoveAnyTag,
    run: (ctx) => ctx.palette.openStep("outline.remove-tag"),
  },
  {
    // A tag's own fields, views and place are its owner's; a person makes
    // their own tag that is one of it, and changes that (DESIGN-UI.md → The
    // commit decides what a person may write).
    id: "extend-tag",
    menu: nodeMenu("make", 15),
    chrome: () => ({
      label: "Make your own tag that extends this",
      icon: <HashIcon size={14} weight="regular" />,
    }),
    when: (ctx) => typeRefsOf(targetNode(ctx)).includes(SYSTEM_IDS.tag),
    run: (ctx) =>
      nodeAction(ctx, async (nodeId, writes) => {
        const name = refNameIn(browserHost().schema(), nodeId);
        const id = await writes.defineTag(`my ${name}`, [nodeId]);
        if (id !== null) ctx.outline.zoomTo(id);
      }),
  },
  {
    id: "turn-query",
    menu: nodeMenu("make", 20),
    chrome: () => ({
      label: "Turn into query",
      icon: <MagnifyingGlassIcon size={14} weight="bold" />,
    }),
    when: (ctx) => {
      const node = targetShownNode(ctx);
      return node !== undefined && !isQueryNode(node);
    },
    run: (ctx) => ctx.palette.openStep("outline.find-tagged"),
  },
  {
    // One write, pointing the row's target field at a node: on a row that
    // is a reference already, it repoints it.
    id: "turn-ref",
    menu: nodeMenu("make", 30),
    chrome: (ctx) => ({
      label: isContextualRef(targetNode(ctx)) ? "Change reference target…" : "Turn into reference…",
      icon: <LinkSimpleIcon size={14} weight="bold" />,
    }),
    when: (ctx) => targetNode(ctx) !== undefined,
    run: (ctx) => ctx.palette.openStep("outline.add-ref"),
  },
  {
    // DESIGN-UI.md → Contextual references, "A reference in the text opens in place".
    id: "remove-reference",
    menu: nodeMenu("make", 35),
    chrome: () => ({ label: "Remove reference…", icon: <LinkBreakIcon size={14} /> }),
    when: namesANode,
    run: (ctx) => ctx.palette.openStep("outline.remove-reference"),
  },
  {
    id: "add-field",
    menu: nodeMenu("make", 40),
    many: true,
    chrome: () => ({ label: "Add field", icon: <TextTIcon size={14} weight="bold" /> }),
    when: (ctx) => allowsForTargets(ctx, shownIdsOf(ctx), "addField"),
    run: (ctx) => ctx.palette.openStep("outline.add-field"),
  },
  {
    // DESIGN-UI.md → Field values: a value added from the keyboard, wherever
    // the field's row is drawn.
    id: "add-value",
    menu: nodeMenu("make", 42),
    chrome: () => ({ label: "Add value…", icon: <PlusIcon size={14} weight="bold" /> }),
    when: (ctx) => {
      const node = targetShownNode(ctx);
      return (
        node !== undefined &&
        resolveVisibleProps(node, browserHost().schema()).some((p) => p.placement === "row")
      );
    },
    run: (ctx) => ctx.palette.openStep("outline.add-value"),
  },
  {
    id: "set-field",
    menu: nodeMenu("make", 45),
    many: true,
    chrome: () => ({ label: "Set field…", icon: <PencilSimpleLineIcon size={14} /> }),
    run: (ctx) => ctx.palette.openStep("outline.set-field"),
  },
  {
    // Kind slot, not badges: `chipTagsOf` never answers `sys.tag`, so reading
    // the display list made every node look like a non-tag and the menu
    // offered "Make supertag" on nodes that already were one.
    id: "make-supertag",
    menu: nodeMenu("make", 50),
    chrome: () => ({ label: "Make supertag", icon: <HashIcon size={14} weight="fill" /> }),
    when: (ctx) => {
      const node = targetNode(ctx);
      return node !== undefined && !typeRefsOf(node).includes(SYSTEM_IDS.tag);
    },
    run: (ctx) =>
      nodeAction(ctx, async (nodeId, writes) => {
        if (!(await writes.makeSupertag(nodeId))) return;
        // Its field template is the next thing anyone wants, and a tag's page
        // is where it is edited. The row stays where it was, as any tag's does.
        ctx.outline.zoomTo(nodeId);
      }),
  },
  {
    id: "search-all",
    menu: nodeMenu("open", 10),
    takesQuery: true,
    chrome: ({ palette: { query } }) => ({
      label: hasText(query) ? `Search everything for “${query}”` : "Search everything…",
      icon: <MagnifyingGlassIcon size={14} />,
    }),
    run: ({ palette, ui }) => {
      palette.close();
      ui.setGlobalPaletteOpen(true, palette.query);
    },
  },
  {
    // Tana's panels: the node in a new pane to the right of the focused one.
    id: "open-beside",
    menu: nodeMenu("open", 20),
    chrome: () => ({ label: "Open in panel", icon: <SidebarSimpleIcon size={14} mirrored /> }),
    run: (ctx) =>
      nodeAction(ctx, (nodeId) => {
        ctx.workspace.openBeside(ctx.workspace.focused, nodePath(nodeId));
      }),
  },
  {
    // A saved layout opened as the whole screen, its panes movable again.
    id: "open-as-workspace",
    menu: nodeMenu("open", 30),
    chrome: () => ({ label: "Open as workspace", icon: <SquaresFourIcon size={14} /> }),
    when: (ctx) => layoutOf(ctx) !== null,
    run: (ctx) => {
      const layout = layoutOf(ctx);
      if (layout !== null) ctx.workspace.replace(layout);
      ctx.palette.close();
    },
  },
  {
    // DESIGN-UI.md → Outline editor, "What rows hold, read and copied".
    id: "copy-node-id",
    menu: nodeMenu("open", 90),
    many: true,
    chrome: (ctx) => ({
      label: ctx.target.nodeIds.length > 1 ? "Copy node IDs" : "Copy node ID",
      icon: <IdentificationCardIcon size={14} />,
    }),
    run: (ctx) => {
      const ids = [...new Set(shownIdsOf(ctx))];
      void copyText(ids.join("\n"), ids.length > 1 ? `${ids.length} node IDs` : "Node ID");
      ctx.palette.close();
    },
  },
  {
    id: "indent",
    menu: nodeMenu("arrange", 10),
    chrome: () => ({ label: "Indent", icon: <ArrowRightIcon size={14} /> }),
    when: (ctx) =>
      ctx.target.nodeIds.every((id) => arrangesRow(ctx.outline.nodes, id)) &&
      allowsForTargets(ctx, ctx.target.nodeIds, "move"),
    run: (ctx) => nodeAction(ctx, (nodeId, writes) => writes.indentNodes([nodeId])),
  },
  {
    id: "outdent",
    menu: nodeMenu("arrange", 20),
    chrome: () => ({ label: "Outdent", icon: <ArrowBendUpLeftIcon size={14} /> }),
    when: (ctx) =>
      ctx.target.nodeIds.every((id) => outdentsRow(ctx.outline.nodes, id)) &&
      allowsForTargets(ctx, ctx.target.nodeIds, "move"),
    run: (ctx) => nodeAction(ctx, (nodeId, writes) => writes.outdentNodes([nodeId])),
  },
  {
    // DESIGN-UI.md → Outline editor, "A row moves anywhere".
    id: "move-to",
    menu: nodeMenu("arrange", 30),
    many: true,
    chrome: () => ({ label: "Move to…", icon: <ArrowBendDownRightIcon size={14} /> }),
    when: (ctx) => allowsForTargets(ctx, ctx.target.nodeIds, "move"),
    run: (ctx) => ctx.palette.openStep("outline.move-to"),
  },
  {
    // The same move, leaving a reference by name rather than by Alt.
    id: "move-leaving-reference",
    menu: nodeMenu("arrange", 35),
    many: true,
    chrome: () => ({ label: "Move and leave reference…", icon: <ArrowsSplitIcon size={14} /> }),
    when: (ctx) => allowsForTargets(ctx, ctx.target.nodeIds, "move"),
    run: (ctx) => ctx.palette.openStep("outline.move-leaving-reference"),
  },
  {
    // Pinning is listing (lib/pinned); the label is the current state so the
    // row reads as a toggle rather than as a fire-and-hope command.
    id: "toggle-pin",
    menu: nodeMenu("mark", 10),
    many: true,
    chrome: (ctx) => {
      const pinned = allPinned(ctx);
      return {
        label: pinned ? "Unpin" : "Pin",
        icon: pinned ? (
          <PushPinSlashIcon size={14} weight="bold" />
        ) : (
          <PushPinIcon size={14} weight="bold" />
        ),
      };
    },
    // The sidebar leaves out the pin of a node in Trash, so there it would do nothing one sees.
    when: (ctx) => !ctx.target.nodeIds.some(inTrash),
    // Over several rows it pins the ones not pinned, or unpins them all
    // when every one is: the label says which.
    run: async (ctx) => {
      const written = ctx.writes.togglePins(ctx.target.nodeIds);
      ctx.palette.close();
      await written;
    },
  },
  {
    // The rows' boxes, offered where one has a box, labelled by what pressing
    // it does: over several rows, Check while any is unchecked, else Uncheck
    // (`togglesChecked`). ⌘K's "Toggle check" is the same act on its target.
    id: "toggle-check",
    menu: nodeMenu("mark", 5),
    many: true,
    faceOf: SYSTEM_IDS.cmdToggleCheck,
    when: (ctx) => rowChecks(ctx).length > 0,
    chrome: (ctx) => {
      const checks = togglesChecked(rowChecks(ctx));
      return {
        label: checks ? "Check" : "Uncheck",
        icon: checks ? <CheckSquareIcon size={14} /> : <SquareIcon size={14} />,
      };
    },
    run: async (ctx) => {
      const written = ctx.writes.toggleChecks(shownIdsOf(ctx));
      ctx.palette.close();
      await written;
    },
  },
  {
    // Per node: the answer is about the node you are looking at; ⌘K's "Debug:
    // show all fields" is the same act on its target
    // (stores/debug-fields.store).
    id: "toggle-debug-fields",
    menu: nodeMenu("mark", 20),
    faceOf: SYSTEM_IDS.cmdDebugShowFields,
    chrome: (ctx) => {
      const nodeId = ctx.target.nodeId;
      const on = nodeId !== null && ctx.debugFields.ids.has(nodeId);
      return {
        label: on ? "Hide debug fields" : "Show debug fields",
        icon: on ? <EyeSlashIcon size={14} /> : <EyeIcon size={14} />,
      };
    },
    run: (ctx) => nodeAction(ctx, (nodeId) => ctx.debugFields.toggle(nodeId)),
  },
  {
    // Back where it was (DESIGN-UI.md → Trash). One inside a node in Trash
    // comes out with it, or alone by Move to….
    id: "restore",
    menu: nodeMenu("remove", 5),
    many: true,
    chrome: () => ({ label: "Restore", icon: <ArrowUUpLeftIcon size={14} /> }),
    when: (ctx) => {
      const schema = browserHost().schema();
      const roots = targetRoots(ctx);
      return (
        roots.every((id) => schema.trashRootOf(id) === id) && allowsForTargets(ctx, roots, "move")
      );
    },
    run: async (ctx) => {
      const restored = restoreNodes(ctx.writes, targetRoots(ctx));
      ctx.palette.close();
      await restored;
    },
  },
  {
    id: "delete",
    menu: nodeMenu("remove", 10),
    many: true,
    chrome: (ctx) => ({ label: deleteLabel(ctx), icon: <TrashIcon size={14} /> }),
    when: (ctx) => allowsForTargets(ctx, targetRoots(ctx), "delete"),
    run: async (ctx) => {
      const deleted = deleteNodes(ctx.writes, targetRoots(ctx));
      ctx.palette.close();
      await deleted;
    },
  },
  {
    // DESIGN-UI.md → Contextual references, "A reference in the text opens in place".
    id: "expand-reference",
    menu: nodeMenu("view", 5),
    chrome: () => ({
      label: "Expand reference…",
      icon: <ArrowsOutLineVerticalIcon size={14} />,
    }),
    when: namesANode,
    run: (ctx) => ctx.palette.openStep("outline.expand-reference"),
  },
  {
    // DESIGN-UI.md → Outline editor, "What rows hold, read and copied".
    id: "count-words",
    menu: nodeMenu("view", 95),
    many: true,
    chrome: () => ({ label: "Count words", icon: <TextAaIcon size={14} /> }),
    run: (ctx) => {
      toast(sayCount(countWords(targetRoots(ctx), browserHost().schema())), "info");
      ctx.palette.close();
    },
  },
  {
    id: "view-filter",
    menu: nodeMenu("view", 90),
    faceOf: SYSTEM_IDS.cmdViewFilter,
    chrome: () => ({ label: "Filter…", icon: <MagnifyingGlassIcon size={14} /> }),
    run: (ctx) => nodeAction(ctx, (nodeId) => ctx.ui.showViewToolbar(nodeId, true)),
  },
  {
    id: "group-by",
    menu: nodeMenu("view", 91),
    chrome: () => ({ label: "Group by…", icon: <SquaresFourIcon size={14} /> }),
    when: (ctx) => hasFrameSetting(ctx, "groupFieldId"),
    run: (ctx) => ctx.palette.openStep("outline.group-by"),
  },
  {
    id: "sort-by",
    menu: nodeMenu("view", 92),
    chrome: () => ({ label: "Sort by…", icon: <SortAscendingIcon size={14} /> }),
    when: (ctx) => hasFrameSetting(ctx, "sort"),
    run: (ctx) => ctx.palette.openStep("outline.sort-by"),
  },
];

/**
 * The frame views provided, as commands: each view's `sys.command` node, and a
 * node-menu row named and drawn by its picker, in the pickers' order.
 */
function frameViewCommands(ctx: CommandContext): {
  readonly global: readonly CommandRegistration[];
  readonly node: readonly CommandRegistration[];
} {
  const views = ctx.outline.frameViews();
  return {
    global: views.flatMap(({ key }): CommandRegistration[] =>
      key.command === undefined
        ? []
        : [
            hostCommand(
              { id: key.command, menu: GLOBAL, run: (c) => setGlobalFrameView(c, key) },
              { view: key.id },
              [key],
            ),
          ],
    ),
    node: views.map(
      ({ key, picker }): CommandRegistration =>
        hostCommand(
          {
            id: `view-as-${localIdOf(key)}`,
            menu: nodeMenu("view", 10),
            faceOf: key.command,
            chrome: () => {
              const Icon = picker.icon;
              return {
                label: `View as: ${key.label}`,
                icon: Icon === undefined ? null : <Icon size={14} />,
              };
            },
            run: (c) => nodeAction(c, (nodeId, writes) => writes.setFrameView(nodeId, key)),
          },
          { view: key.id },
          [key],
        ),
    ),
  };
}

/**
 * "Make default view" for the target (DESIGN.md → View nodes): on a host, a
 * row for each view it names after its default; on a view node, a row for
 * each host that names it after another view. Each moves the view first in
 * that host's `sys.f.views`.
 */
function defaultViewCommands(ctx: CommandContext): readonly CommandRegistration[] {
  const targetId = ctx.target.nodeId;
  if (targetId === null) return [];
  const nodeOf = graphLookup();
  const target = nodeOf(targetId);
  const ofHost = hostViewIds(target)
    .slice(1)
    .map((viewId) => ({
      hostId: targetId,
      viewId,
      label: `Make default view: ${refName(viewId, nodeOf)}`,
    }));
  const trashed = trashedOf(schemaOf(ctx.outline));
  const ofView = isViewNode(target)
    ? ctx.outline.wireNodes
        .filter((host) => hostViewIds(host).indexOf(targetId) > 0 && !trashed.has(host.id))
        .map((host) => ({
          hostId: host.id,
          viewId: targetId,
          label: `Make default view of ${refName(host.id, nodeOf)}`,
        }))
    : [];
  return [...ofHost, ...ofView].map(
    ({ hostId, viewId, label }): CommandRegistration =>
      hostCommand(
        {
          id: `make-default-view:${hostId}:${viewId}`,
          menu: nodeMenu("view", 20),
          chrome: () => ({ label, icon: <StarIcon size={14} /> }),
          run: async (c) => {
            c.palette.close();
            await c.writes.makeDefaultView(hostId, viewId);
          },
        },
        { hostId, viewId },
      ),
  );
}

/**
 * "Open with…" for the target (DESIGN-UI.md → Opening a node): a row for
 * each way this page can open it (`pageOpeningsOf`), the one it opens in by
 * default marked so. A view a tag of it names is its tag opening, "Open in
 * …", and leads the menu. Each moves the focused pane to the node opened
 * that way; nothing is written.
 */
function openWithCommands(ctx: CommandContext): readonly CommandRegistration[] {
  const nodeId = ctx.target.nodeId;
  if (nodeId === null) return [];
  const views = currentContributions(ViewPoint);
  const openings = pageOpeningsOf(nodeId, pageCatalog(), views, graphLookup());
  return openings.flatMap(
    ({ view, label, key, tag, default: isDefault }): CommandRegistration[] => {
      if (view === undefined) return [];
      const Icon = views.find(({ value }) => value.key === key)?.value.picker?.icon;
      return [
        hostCommand(
          {
            id: `open-with:${view}`,
            // The view a tag of the node names is how the node itself opens: it leads.
            menu: tag === undefined ? nodeMenu("open", 40) : nodeMenu("lead", 10),
            chrome: () => ({
              label:
                tag === undefined
                  ? `Open with: ${label}${isDefault ? " (default)" : ""}`
                  : `Open in ${label}`,
              icon: Icon === undefined ? <ArrowSquareOutIcon size={14} /> : <Icon size={14} />,
            }),
            run: (c) => {
              c.palette.close();
              browserHost().navigatePane(c.workspace.focused, nodePath(nodeId, view));
            },
          },
          { nodeId, viewId: view },
          key === undefined ? [] : [key],
        ),
      ];
    },
  );
}

interface CodeRegistration<C> {
  readonly registration: Contribution<C>;
  readonly provenance: ReturnType<Kernel["provenance"]>;
}

function codeRegistration<C>(registration: Contribution<C>): CodeRegistration<C> {
  return { registration, provenance: uiKernelReader.provenance(registration.owner) };
}

/** A view key captured by a host-generated command, with its live page providers. */
interface CommandViewDependency {
  readonly key: ViewKey<unknown>;
  readonly registrations: readonly CodeRegistration<ProvidedView>[];
}

/** The actual runner entry; provenance is a code reference, never an approval grant. */
interface CommandRegistration {
  readonly command: Command;
  readonly source:
    | {
        readonly kind: "host";
        readonly input: Readonly<Record<string, string>>;
        readonly views: readonly CommandViewDependency[];
      }
    | ({ readonly kind: "contribution" } & CodeRegistration<Command>);
}

function hostCommand(
  command: Command,
  input: Readonly<Record<string, string>> = {},
  keys: readonly ViewKey<unknown>[] = [],
): CommandRegistration {
  return {
    command,
    source: {
      kind: "host",
      input,
      views: keys.map((key) => ({
        key,
        registrations: currentContributions(ViewPoint)
          .filter(({ value }) => value.key === key)
          .map(codeRegistration),
      })),
    },
  };
}

/** Every runner entry, in order; graph descriptions never manufacture membership. */
export function commandsFor(ctx: CommandContext): readonly CommandRegistration[] {
  const views = frameViewCommands(ctx);
  return [
    ...GLOBAL_COMMANDS.map((command) => hostCommand(command)),
    ...views.global,
    ...NODE_COMMANDS.map((command) => hostCommand(command)),
    ...openWithCommands(ctx),
    ...views.node,
    ...defaultViewCommands(ctx),
    ...currentContributions(CommandPoint).map((registration) => ({
      command: registration.value,
      source: { kind: "contribution" as const, ...codeRegistration(registration) },
    })),
  ];
}

/**
 * The global commands of `commands`, the registry for `ctx`, that `ctx`
 * declines (`when`), which ⌘K leaves out: a command node is offered unless
 * its command says otherwise.
 */
export function declinedCommands(
  ctx: CommandContext,
  commands: readonly CommandRegistration[] = commandsFor(ctx),
): ReadonlySet<string> {
  return new Set(
    commands
      .map(({ command }) => command)
      .filter((command) => !isNodeCommand(command) && command.when?.(ctx) === false)
      .map((command) => command.id),
  );
}

/** Where `menu` lists a command: its group's place, then its order in the group. */
function menuRank(menu: NodeCommand["menu"]): readonly [number, number] {
  return [NODE_MENU_GROUPS.indexOf(menu.group), menu.order];
}

/** A command the node menu offers: one about a node. */
const isNodeCommand = (command: Command): command is NodeCommand => command.menu.where === "node";

/**
 * The commands this node offers, in the node menu's order: by group, then
 * by order in the group, then in the order they were listed, contributions
 * in the order their plugins loaded. The node menu's query over `commands`,
 * the registry for `ctx`.
 */
export function listNodeCommands(
  ctx: CommandContext,
  commands: readonly CommandRegistration[] = commandsFor(ctx),
): NodeCommandListing[] {
  return commands
    .map(({ command }) => command)
    .filter(isNodeCommand)
    .filter(
      (command) =>
        // Over several rows, only the commands that act on each, or on none of them.
        (command.many === true || command.takesQuery === true || ctx.target.nodeIds.length <= 1) &&
        (command.when?.(ctx) ?? true),
    )
    .toSorted((a, b) => {
      const [groupA, orderA] = menuRank(a.menu);
      const [groupB, orderB] = menuRank(b.menu);
      return groupA - groupB || orderA - orderB;
    })
    .map((command) => {
      const chrome = command.chrome(ctx);
      return {
        id: command.id,
        faceOf: command.faceOf,
        label: chrome.label,
        icon: chrome.icon,
        takesQuery: command.takesQuery === true,
        removes: command.menu.group === "remove",
        run: (writes?: PageWrites) =>
          runCommand(command.id, writes === undefined ? ctx : { ...ctx, writes }),
      };
    });
}

/** Run a command by id — the runner both palettes share. */
export async function runCommand(commandId: string, ctx: CommandContext): Promise<void> {
  const command = commandsFor(ctx).find((entry) => entry.command.id === commandId)?.command;
  if (command === undefined) {
    toast(`Unknown command: ${commandId}`);
    return;
  }
  await command.run(aboutItsRows(command, ctx));
}

/**
 * `ctx` as `command` reads it: a node command that acts on one row, run over
 * a range, is about the head alone (DESIGN-UI.md → Outline editor, "A
 * selection is a range of rows").
 */
function aboutItsRows(command: Command, ctx: CommandContext): CommandContext {
  if (!isNodeCommand(command) || command.many === true) return ctx;
  const { nodeId } = ctx.target;
  return { ...ctx, target: { ...ctx.target, nodeIds: nodeId === null ? [] : [nodeId] } };
}
