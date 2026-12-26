import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { MagnifyingGlassIcon, TerminalIcon, XIcon } from "@phosphor-icons/react";
import {
  BulletMark,
  cn,
  commandKey,
  type CommandContext,
  IconButton,
  isCompositionKey,
  keepTabIn,
  keyHint,
  menuAnchorOf,
  navigate,
  openAsQuery,
  outlineHostOfPane,
  pageTitleInstanceKey,
  PickerList,
  pickerOptionId,
  type PickerRow,
  recentNodes,
  Reveal,
  rowName,
  schemaOf,
  textOr,
  useDismiss,
  useFocusReturn,
  useNothingHovers,
  usePickerKeys,
  useVisibleArea,
  pointMark,
  CommandPoint,
  browserHost,
} from "@kb/ui-sdk";
import { commandsFor, declinedCommands, listNodeCommands, runCommand } from "@/lib/commands";
import {
  browsePalette,
  offersCommand,
  paletteIndexOf,
  searchPalette,
  withNodeCommands,
  withoutCommands,
  withPlaces,
  withRecent,
} from "@/lib/palette-index";
import { UNTITLED } from "@kb/model";
import { nodePath } from "@kb/views";
import { shownNodes, useGraphStore } from "@/stores/graph.store";
import { pageCommandApi, pageCommandContext, pageCommandTarget } from "@/stores/page-commands";
import { pageEditor } from "@/stores/page-editor";
import { useUiStore } from "@/stores/ui.store";

/** The outline host of the focused pane, the one the palette's navigations move. */
function focusedOutlineHost(): string {
  return outlineHostOfPane(browserHost().focusedPane());
}

/**
 * Where the node menu would open on `nodeId`: the instance it is selected
 * at, else its page's title; null where neither is on screen (a canvas, a
 * graph), so the menu has nowhere to open.
 */
function menuInstanceOf(nodeId: string): string | null {
  const editor = pageEditor().getState();
  const key =
    editor.selectedNodeId === nodeId && editor.selectedInstanceKey !== null
      ? editor.selectedInstanceKey
      : pageTitleInstanceKey(nodeId, focusedOutlineHost());
  return menuAnchorOf(key) === null ? null : key;
}

/** Open the node menu on `nodeId`, where it is shown, at picker step `step` or at its commands. */
function openNodeMenuAt(nodeId: string, step?: string): void {
  const key = menuInstanceOf(nodeId);
  if (key === null) return;
  const editor = pageEditor().getState();
  if (editor.selectedInstanceKey !== key) editor.selectNode(nodeId, key);
  useUiStore.getState().setNodePaletteOpen(true, step);
}

/**
 * The state a command runs against, read at the moment it runs
 * (`pageCommandContext`): the selected row, else the page's node. A command
 * that asks for a picker step hands over to the node menu on that node, at
 * the step, as the node menu would have shown it.
 */
function commandContext(onClose: () => void): CommandContext {
  const target = pageCommandTarget();
  const nodeId = target.nodeId;
  return pageCommandContext(target, {
    close: onClose,
    openStep: (step) => {
      if (nodeId !== null) openNodeMenuAt(nodeId, step);
    },
  });
}

const LIST_ID = "kb-palette-list";
/** The row that opens the node menu of the node the palette acts on. */
const NODE_MENU_ROW = "palette.node-menu";
/** How long after it opens the palette is on the screen. */
const SHOWN_MS = 50;

interface CommandPaletteProps {
  onClose: () => void;
}

/**
 * ⌘K "Search and open": every node and command, over the one picker engine
 * and list (DESIGN-UI.md → The node menu, "⌘K with no row anchored"). It is
 * mounted while it is open and reads the graph then, so closed it costs a
 * write nothing.
 */
export function CommandPalette({ onClose }: CommandPaletteProps) {
  const wireNodes = useGraphStore((s) => s.wireNodes);
  const zoomTo = useGraphStore((s) => s.zoomTo);
  const schema = useGraphStore(schemaOf);
  const loaded = useGraphStore((s) => s.loadSource !== null);

  const { top, right, bottom, left } = useVisibleArea();
  const touched = useNothingHovers();
  const [query, setQuery] = useState(() => useUiStore.getState().globalPaletteQuery);
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const scrimRef = useRef<HTMLButtonElement>(null);
  const graphIndex = paletteIndexOf(wireNodes);
  /*
   * Read as it opens: the node it acts on (the selected row, else the page's
   * node), what the node menu offers that node, which is found here too, and
   * the nodes last stood at, but the one the page is at.
   */
  const { nodeCommands, declined, targetId, recent } = useMemo(() => {
    const ctx = commandContext(onClose);
    const nodeId = ctx.target.nodeId;
    const commands = commandsFor(ctx);
    // Only where the node's menu can open: a step it hands over opens there.
    const menu = nodeId === null || menuInstanceOf(nodeId) === null ? null : nodeId;
    return {
      targetId: menu,
      // What takes the words typed in the node menu searches here, which this does already.
      nodeCommands:
        menu === null ? [] : listNodeCommands(ctx, commands).filter((c) => !c.takesQuery),
      // A global command whose `when` declines here is not offered.
      declined: declinedCommands(ctx, commands),
      recent: recentNodes().filter((id) => id !== ctx.outline.rootNodeId),
    };
  }, [onClose]);

  const searchText = query.trim();
  const target = targetId === null ? undefined : shownNodes().get(targetId);
  const targetName = textOr(target && rowName(target, schema), UNTITLED);
  const index = useMemo(() => {
    const offered = withRecent(withoutCommands(graphIndex, declined), recent);
    return withNodeCommands(offered, nodeCommands, targetName);
  }, [graphIndex, declined, recent, nodeCommands, targetName]);
  const rows = useMemo(() => {
    const menu = { id: NODE_MENU_ROW, label: `Commands for ${targetName}…` };
    const found =
      searchText === ""
        ? browsePalette(index, recent, targetId === null ? [] : [menu])
        : searchPalette(index, searchText);
    return withPlaces(found, index, schema);
  }, [searchText, recent, targetId, targetName, index, schema]);

  /*
   * Focus the input in the commit that opens the palette, before the browser
   * handles another event. Deferring it a frame lost whatever was typed right
   * after ⌘K to the element that had focus before.
   */
  useFocusReturn();
  useLayoutEffect(() => inputRef.current?.focus(), []);
  // The scrim's own click closes it, so the press never goes on to the page under it.
  useDismiss(true, { inside: [panelRef], trigger: scrimRef }, onClose);

  // The first query is over every node's name, so they are read once the
  // first rows are shown, while the person reaches for a key.
  useEffect(() => {
    const shown = setTimeout(index.nodes, SHOWN_MS);
    return () => clearTimeout(shown);
  }, [index]);

  const pick = async (row: PickerRow | null, alternate: boolean) => {
    if (alternate) {
      if (searchText === "") return;
      const { paneSubjectId } = pageCommandApi();
      onClose();
      const conditions = [{ kind: "text-contains", text: searchText, exactCase: false }] as const;
      void openAsQuery({ conditions, parent: paneSubjectId }, zoomTo);
      return;
    }
    if (row === null) return;
    onClose();
    if (row.id === NODE_MENU_ROW) {
      if (targetId !== null) openNodeMenuAt(targetId);
      return;
    }
    const nodeCommand = nodeCommands.find((command) => command.id === row.id);
    if (nodeCommand !== undefined) {
      void nodeCommand.run();
      return;
    }
    if (offersCommand(index, row.id)) {
      await runCommand(row.id, commandContext(onClose));
      return;
    }
    // A node found is opened at its page, as any node is opened
    // (DESIGN-UI.md → Node pages): the focused pane moves to it, wherever
    // it lives, rather than the outline revealing it from home.
    navigate(nodePath(row.id));
    // And it is the node the keyboard is on: its page's title in the pane
    // it opened in, the focused one, selected (another pane may show it too).
    pageEditor().getState().selectNode(row.id, pageTitleInstanceKey(row.id, focusedOutlineHost()));
  };

  const keys = usePickerKeys({
    rows,
    query,
    onPick: (row, alternate) => void pick(row, alternate),
  });
  const active = rows[keys.activeIndex];

  const onKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (!isCompositionKey(e.nativeEvent) && !keys.handleKeyDown(e)) keepTabIn(e);
  };

  /** A press beside the search field leaves the keys with it. */
  const keepFocus = (e: React.MouseEvent) => {
    if (e.target !== inputRef.current) e.preventDefault();
  };

  /** One glyph column, so every row's text starts on one line: a node's bullet, a command's prompt. */
  const leadOf = (row: PickerRow) => {
    const node = schema.get(row.id);
    return node === undefined || offersCommand(index, row.id) ? (
      <span className="flex size-4 items-center justify-center text-primary">
        <TerminalIcon size={14} />
      </span>
    ) : (
      <BulletMark node={node} />
    );
  };

  return (
    <div
      className="fixed z-50 flex items-start justify-center p-2 sm:pt-[15vh]"
      style={{ top, left, width: right - left, height: bottom - top }}
      role="dialog"
      aria-modal="true"
      aria-label="Search and open"
    >
      <button
        ref={scrimRef}
        type="button"
        className="kb-scrim fixed inset-0 bg-scrim/30 backdrop-blur-[2px]"
        aria-label="Dismiss palette"
        onClick={onClose}
      />
      <div
        ref={panelRef}
        className={cn(
          "kb-surface-enter relative z-10 flex max-h-full w-full max-w-[520px] flex-col overflow-hidden rounded-xl",
          "border border-border bg-popover shadow-modal",
        )}
        onKeyDown={onKeyDown}
        onMouseDown={keepFocus}
      >
        <div className="flex items-center gap-2 border-b border-foreground/[0.06] px-3 py-2.5">
          <span className="flex shrink-0 items-center" aria-hidden="true">
            <MagnifyingGlassIcon size={16} className="text-mark-foreground" />
            <span className="kb-palette-mark kb-label text-label text-primary" />
          </span>
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search and open…"
            className="kb-text w-full bg-transparent text-foreground outline-none placeholder:text-faint-foreground"
            role="combobox"
            aria-label="Search and open"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls={LIST_ID}
            aria-activedescendant={active && pickerOptionId(LIST_ID, active.id)}
          />
          {/* A finger has no Escape, and on a small screen the panel leaves little beside it to tap. */}
          {touched ? (
            <Reveal by={null} touch="rest">
              <IconButton label="Close" icon={XIcon} size="md" onClick={onClose} />
            </Reveal>
          ) : (
            <kbd className="rounded-xs border border-foreground/10 px-1.5 py-0.5 text-caption text-faint-foreground">
              esc
            </kbd>
          )}
        </div>
        <PickerList
          id={LIST_ID}
          placement="page"
          rows={rows}
          activeIndex={keys.activeIndex}
          onHover={keys.setActiveIndex}
          onPick={(row, alternate) => void pick(row, alternate)}
          leadOf={leadOf}
          emptyText={loaded ? nothingHas(searchText) : "This page has not loaded kb yet"}
          aria-label="Nodes and commands"
        />
        {searchText !== "" && (
          <div className="border-t border-foreground/[0.06] px-3 py-1.5 text-caption text-faint-foreground pointer-coarse:hidden">
            <kbd>{keyHint({ alt: true }, "Enter")}</kbd> to save as a query
          </div>
        )}
      </div>
    </div>
  );
}

/** What an empty list says of `searchText`. */
const nothingHas = (searchText: string): string =>
  /\s/.test(searchText) ? `No node has all of: ${searchText}` : `No node has: ${searchText}`;

/** Header trigger that opens the palette (replaces inline SearchBox). */
export function PaletteTrigger({ onOpen }: { onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full max-w-xs items-center gap-2 rounded-md bg-foreground/[0.03] px-2.5 py-1 text-left transition-colors duration-100 hover:bg-foreground/[0.06] narrow-header:size-6 narrow-header:shrink-0 narrow-header:justify-center narrow-header:bg-transparent narrow-header:p-0 narrow-header:pointer-coarse:size-11"
      aria-label="Open search palette"
      {...pointMark(CommandPoint)}
    >
      <MagnifyingGlassIcon size={14} className="shrink-0 text-faint-foreground" />
      <span className="min-w-0 flex-1 truncate text-ui text-faint-foreground narrow-header:hidden">
        Search and open…
      </span>
      {/* A touch screen has no ⌘K to press, and a narrow header has no room to say it. */}
      <kbd className="rounded-xs border border-foreground/10 px-1.5 py-0.5 text-caption text-faint-foreground pointer-coarse:hidden narrow-header:hidden">
        {commandKey("K")}
      </kbd>
    </button>
  );
}
