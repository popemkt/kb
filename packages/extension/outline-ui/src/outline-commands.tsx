/**
 * The outline's own commands, contributed through `CommandPoint`: the
 * `sys.command` nodes "Expand all" and "Collapse all" open or close every
 * row under the zoom, which only the outline holds, and "Edit query" and
 * "View options" open a node's query builder and its view toolbar from
 * the node menu, the keyboard's way to what its view control opens; and for a node a tag opens in a view, "Show …" /
 * "Hide …" for each display option its opening offers (the preview, the
 * properties), the node's own toggle of it, leading the menu after "Open
 * in …"; and "Copy as…", which opens its dialog over the rows. The registry
 * finds them by id like any other.
 */
import {
  CopyIcon,
  EyeSlashIcon,
  NotePencilIcon,
  SlidersHorizontalIcon,
  ListBulletsIcon,
  MagnifyingGlassIcon,
  RowsIcon,
  SquaresFourIcon,
} from "@phosphor-icons/react";
import type { ReactNode } from "react";
import {
  descriptionOf,
  DISPLAY_OPTIONS,
  isWritableField,
  queryTextOf,
  type DisplayOption,
  SYSTEM_IDS,
} from "@kb/model";
import { OUTLINE_IDS } from "@kb/outline";
import {
  browserHost,
  currentContributions,
  nodeAction,
  nodeMenu,
  nothingHovers,
  outlineHostOfPane,
  outlineInstanceKey,
  shownNode,
  tagOpeningOf,
  ViewPoint,
  type Command,
  type CommandContext,
  type TagOpening,
} from "@kb/ui-sdk";
import { arrangeableFields } from "./outline-steps";
import { canArrange, startLayout } from "./row-layout-session";
import { openCopyAs } from "./copy-as-state";
import { describe } from "./description-state";
import { outlineNodes, useOutlineStore } from "./outline.store";
import { viewToolbarId } from "./view-toolbar-shown";
import { queryBuilderOpen, setQueryBuilderOpen } from "./query-builder/open";
import { displayShownOf, setDisplayShown } from "./row-opening";

/** The query the command's target row stores; null when it is no query node. */
const targetQuery = (ctx: CommandContext): string | null =>
  ctx.target.nodeId === null ? null : queryTextOf(ctx.outline.nodes.get(ctx.target.nodeId));

/**
 * Whether `option` is on for the command's target row, when its tag opening
 * offers the option; else null.
 */
function displaying(ctx: CommandContext, option: DisplayOption): boolean | null {
  if (ctx.target.nodeId === null) return null;
  const byId = new Map(ctx.outline.wireNodes.map((n) => [n.id, n]));
  const node = byId.get(ctx.target.nodeId);
  const opening: TagOpening | null = tagOpeningOf(
    node,
    browserHost().viewCatalog(),
    currentContributions(ViewPoint),
    (id) => byId.get(id),
  );
  if (opening === null || !opening.options.includes(option)) return null;
  return displayShownOf(node, opening, option);
}

/**
 * The description of the node the command's target row shows: whether it
 * has one, and whether a person may write it there; null with no target.
 * A seeded node's is not, without force. GAP [[01M7ZP97P0FAAWC9NDQDWYAGK8]]
 */
function targetDescription(ctx: CommandContext): { has: boolean; writable: boolean } | null {
  const row = ctx.target.nodeId === null ? undefined : ctx.outline.nodes.get(ctx.target.nodeId);
  if (row === undefined) return null;
  const schema = browserHost().schema();
  const node = shownNode(row, schema);
  const field = SYSTEM_IDS.descriptionField;
  const nodeOf = schema.get;
  const has = descriptionOf(node) !== null;
  return {
    has,
    writable:
      isWritableField(node, field, schema.get(field)) &&
      browserHost().rules.gesture({ kind: "value", id: node.id, field }, nodeOf) === null &&
      (has || browserHost().rules.gesture({ kind: "addField", id: node.id }, nodeOf) === null),
  };
}

const DISPLAY_CHROME: Readonly<Record<DisplayOption, { label: string; icon: ReactNode }>> = {
  preview: { label: "preview", icon: <RowsIcon size={14} /> },
  properties: { label: "properties", icon: <ListBulletsIcon size={14} /> },
};

/** "Show …" / "Hide …" for `option`: the node's own toggle of it. */
function displayCommand(option: DisplayOption): Command {
  return {
    id: `outline.display.${option}`,
    menu: nodeMenu("lead", 20),
    chrome: (ctx) => {
      const shown = displaying(ctx, option) === true;
      return {
        label: `${shown ? "Hide" : "Show"} ${DISPLAY_CHROME[option].label}`,
        icon: shown ? <EyeSlashIcon size={14} /> : DISPLAY_CHROME[option].icon,
      };
    },
    when: (ctx) => displaying(ctx, option) !== null,
    run: (ctx) =>
      nodeAction(ctx, (nodeId) =>
        setDisplayShown(nodeId, option, displaying(ctx, option) !== true),
      ),
  };
}

/** The tags of the row the command is on that can be arranged. */
function targetTags(ctx: CommandContext) {
  const row = ctx.target.nodeId === null ? undefined : ctx.outline.nodes.get(ctx.target.nodeId);
  if (row === undefined) return [];
  const schema = browserHost().schema();
  return shownNode(row, schema).tags.filter(
    ({ id, state }) => state === "live" && canArrange(id, schema),
  );
}

/** The fields of the row the command is on that can be arranged. */
function targetFields(ctx: CommandContext) {
  const row = ctx.target.nodeId === null ? undefined : ctx.outline.nodes.get(ctx.target.nodeId);
  const schema = browserHost().schema();
  return row === undefined ? [] : arrangeableFields(shownNode(row, schema), schema);
}

/** Whether the menu's node has its view toolbar on the page. */
const toolbarOnPage = (ctx: { readonly target: { readonly nodeId: string | null } }): boolean =>
  ctx.target.nodeId !== null && document.getElementById(viewToolbarId(ctx.target.nodeId)) !== null;

/** Whether the menu's node has rows under it for a view to show: children, or a query's results. */
const hasRows = (ctx: CommandContext): boolean =>
  targetQuery(ctx) !== null ||
  (ctx.target.nodeId !== null &&
    (ctx.outline.nodes.get(ctx.target.nodeId)?.children.length ?? 0) > 0);

/** Open the row the menu is on, so what is drawn under it is seen. */
function openRowOf(nodeId: string): void {
  const store = useOutlineStore.getState();
  const key =
    store.selectedNodeId === nodeId && store.selectedInstanceKey !== null
      ? store.selectedInstanceKey
      : outlineInstanceKey(nodeId, outlineNodes());
  if (!store.isOpen(key)) store.toggleCollapse(key);
}

export const OUTLINE_COMMANDS: readonly Command[] = [
  {
    id: OUTLINE_IDS.arrangeCommand,
    menu: { where: "global" },
    run: () => startLayout(),
  },
  {
    id: "outline.arrange-every-row",
    faceOf: OUTLINE_IDS.arrangeCommand,
    menu: nodeMenu("view", 32),
    chrome: () => ({ label: "Arrange rows", icon: <SquaresFourIcon size={14} /> }),
    run: (ctx) => {
      ctx.palette.close();
      startLayout();
    },
  },
  {
    id: "outline.arrange-keys",
    menu: nodeMenu("view", 35),
    chrome: () => ({ label: "Arrange keys", icon: <SlidersHorizontalIcon size={14} /> }),
    // They stand over a phone's keyboard alone.
    when: nothingHovers,
    run: async (ctx) => {
      ctx.palette.close();
      (await import("./text-keys-session")).arrangeKeys();
    },
  },
  {
    id: "outline.arrange-tagged-rows",
    menu: nodeMenu("view", 33),
    chrome: (ctx) => {
      const tags = targetTags(ctx).map(({ name }) => "#" + name);
      return {
        label: `Arrange ${tags.length === 0 ? "tagged" : tags.join(" and ")} rows`,
        icon: <SquaresFourIcon size={14} />,
      };
    },
    when: (ctx) => targetTags(ctx).length > 0,
    run: (ctx) => {
      const tags = targetTags(ctx).map(({ id }) => id);
      ctx.palette.close();
      startLayout(tags);
    },
  },
  {
    id: "outline.arrange-row-field",
    menu: nodeMenu("view", 34),
    chrome: (ctx) => {
      const [only, more] = targetFields(ctx);
      return {
        label: more === undefined ? `Arrange ${only?.fieldName ?? "a field"}` : "Arrange a field…",
        icon: <SquaresFourIcon size={14} />,
      };
    },
    when: (ctx) => targetFields(ctx).length > 0,
    run: (ctx) => {
      const [only, more] = targetFields(ctx);
      if (more !== undefined) return ctx.palette.openStep("outline.arrange-field");
      ctx.palette.close();
      startLayout(only?.fieldId);
    },
  },
  {
    id: SYSTEM_IDS.cmdExpandAll,
    menu: { where: "global" },
    run: () => useOutlineStore.getState().expandAllInScope(),
  },
  {
    id: SYSTEM_IDS.cmdCollapseAll,
    menu: { where: "global" },
    run: () => useOutlineStore.getState().collapseAllInScope(),
  },
  {
    id: "outline.query-builder",
    menu: nodeMenu("view", 30),
    chrome: (ctx) => ({
      label:
        ctx.target.nodeId !== null && queryBuilderOpen(ctx.target.nodeId, targetQuery(ctx))
          ? "Hide query"
          : "Edit query",
      icon: <MagnifyingGlassIcon size={14} weight="bold" />,
    }),
    when: (ctx) => targetQuery(ctx) !== null,
    run: (ctx) =>
      nodeAction(ctx, (nodeId) => {
        const open = !queryBuilderOpen(nodeId, targetQuery(ctx));
        setQueryBuilderOpen(nodeId, open);
        if (open) openRowOf(nodeId);
      }),
  },
  {
    id: "outline.view-toolbar",
    menu: nodeMenu("view", 29),
    chrome: (ctx) => ({
      label: toolbarOnPage(ctx) ? "Hide view toolbar" : "View options",
      icon: <SlidersHorizontalIcon size={14} />,
    }),
    when: (ctx) => hasRows(ctx) || toolbarOnPage(ctx),
    run: (ctx) =>
      nodeAction(ctx, (nodeId) => {
        const show = !toolbarOnPage(ctx);
        browserHost().viewToolbars.show(nodeId, show);
        if (show) openRowOf(nodeId);
      }),
  },
  ...DISPLAY_OPTIONS.map(displayCommand),
  {
    // DESIGN-UI.md → Outline editor, "A node's description": on Mod-Shift-E too.
    id: OUTLINE_IDS.describeCommand,
    menu: nodeMenu("make", 41),
    chrome: (ctx) => ({
      label: targetDescription(ctx)?.has === true ? "Edit description" : "Add description",
      icon: <NotePencilIcon size={14} />,
    }),
    when: (ctx) => targetDescription(ctx)?.writable === true,
    run: (ctx) => {
      const nodeId = ctx.target.nodeId;
      ctx.palette.close();
      if (nodeId !== null) describe(nodeId, outlineHostOfPane(ctx.workspace.focused));
    },
  },
  {
    // DESIGN-UI.md → Outline editor, "Copy, cut and Copy as…": after Copy node ID, and on Mod-Shift-C.
    id: OUTLINE_IDS.copyAsCommand,
    menu: nodeMenu("open", 95),
    many: true,
    chrome: () => ({ label: "Copy as…", icon: <CopyIcon size={14} /> }),
    when: (ctx) => ctx.target.nodeIds.length > 0,
    run: (ctx) => {
      openCopyAs(ctx.target.nodeIds);
      ctx.palette.close();
    },
  },
];
