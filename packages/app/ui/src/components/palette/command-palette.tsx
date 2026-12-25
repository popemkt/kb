import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { MagnifyingGlassIcon, TerminalIcon } from "@phosphor-icons/react";
import {
  asInstance,
  cn,
  type CommandContext,
  isCompositionKey,
  menuAnchorOf,
  navigate,
  openAsQuery,
  outlineHostOfPane,
  pageTitleInstanceKey,
  rowName,
  schemaOf,
  textOr,
  useFocusReturn,
  pointMark,
  CommandPoint,
} from "@kb/ui-sdk";
import { declinedCommands, listNodeCommands, runCommand } from "@/lib/commands";
import {
  buildPaletteIndex,
  searchPalette,
  withNodeCommands,
  withoutEntries,
  type PaletteHit,
} from "@/lib/palette-index";
import { nodePath } from "@kb/views";
import { shownNodes, useGraphStore } from "@/stores/graph.store";
import { pageCommandApi, pageCommandContext, pageCommandTarget } from "@/stores/page-commands";
import { pageEditor } from "@/stores/page-editor";
import { useUiStore } from "@/stores/ui.store";
import { currentWorkspace } from "@/stores/workspace.store";

/** The outline host of the focused pane, the one the palette's navigations move. */
function focusedOutlineHost(): string {
  return outlineHostOfPane(currentWorkspace().focused);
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

/** Open the node menu on `nodeId` at picker step `step`, where it is shown. */
function openNodeMenuAt(nodeId: string, step: string): void {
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
const NONE: ReadonlySet<string> = new Set();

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

const ROW_LIMIT = 20;

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
}

/**
 * ⌘K "Search and open" — single overlay, fuzzy over all nodes + commands.
 * nxus chrome: backdrop-blur, single list, ↑↓/Enter (DESIGN-REFINE §2 W3).
 */
export function CommandPalette({ open, onClose }: CommandPaletteProps) {
  const wireNodes = useGraphStore((s) => s.wireNodes);
  const generation = useGraphStore((s) => s.index?.generation ?? 0);
  const zoomTo = useGraphStore((s) => s.zoomTo);
  const schema = useGraphStore(schemaOf);

  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  /*
   * Index once per graph load — not per keystroke.
   *
   * There used to be a ref cache keyed on rev in front of this memo, which made
   * search permanently empty on a freshly loaded store: this component mounts
   * before hydration, caches an empty index at rev 0, and a store that has not
   * been mutated since it opened is still at rev 0 — so the guard short
   * circuited forever and ⌘K matched nothing. useMemo already rebuilds exactly
   * when its inputs change, so the cache was only able to be wrong.
   */
  const graphIndex = useMemo(
    () => buildPaletteIndex(wireNodes, generation),
    [wireNodes, generation],
  );
  /*
   * What the node menu offers the node the palette acts on (the selected row,
   * else the page's node), read as it opens: a node's commands are found here
   * too, beside the graph's, each marked with the node it acts on.
   */
  const { nodeCommands, declined } = useMemo(() => {
    if (!open) return { nodeCommands: [], declined: NONE };
    const ctx = commandContext(onClose);
    const nodeId = ctx.target.nodeId;
    return {
      // Only where the node's menu can open: a step it hands over opens there.
      nodeCommands: nodeId === null || menuInstanceOf(nodeId) === null ? [] : listNodeCommands(ctx),
      // A global command whose `when` declines here is not offered.
      declined: declinedCommands(ctx),
    };
  }, [open, onClose]);
  const index = useMemo(() => {
    const offered = withoutEntries(graphIndex, declined);
    const nodeId = pageCommandTarget().nodeId;
    if (nodeId === null || nodeCommands.length === 0) return offered;
    const node = shownNodes().get(nodeId);
    const label = textOr(node && rowName(node, schema), nodeId);
    return withNodeCommands(offered, nodeCommands, label);
  }, [graphIndex, nodeCommands, declined, schema]);

  const hits = useMemo(() => searchPalette(index, query, ROW_LIMIT), [index, query]);
  const searchText = query.trim();

  /*
   * Focus the input in the commit that opens the palette, before the browser
   * handles another event. Deferring it a frame lost whatever was typed right
   * after ⌘K to the element that had focus before.
   */
  useFocusReturn(open);
  useLayoutEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
    inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  useEffect(() => {
    if (!open || !hits[active]) return;
    const row = listRef.current?.querySelector<HTMLElement>('[data-palette-active="true"]');
    row?.scrollIntoView({ block: "nearest" });
  }, [active, hits, open]);

  const selectHit = useCallback(
    async (hit: PaletteHit) => {
      onClose();
      const nodeCommand = nodeCommands.find((c) => c.id === hit.id && hit.target !== undefined);
      if (nodeCommand !== undefined) {
        void nodeCommand.run();
        return;
      }
      if (hit.kind === "command") {
        await runCommand(hit.id, commandContext(onClose));
        return;
      }
      // A node found is opened at its page, as any node is opened
      // (DESIGN-UI.md → Node pages): the focused pane moves to it, wherever
      // it lives, rather than the outline revealing it from home.
      navigate(nodePath(hit.id));
      // And it is the node the keyboard is on: its page's title in the pane
      // it opened in, the focused one, selected (another pane may show it too).
      pageEditor()
        .getState()
        .selectNode(hit.id, pageTitleInstanceKey(hit.id, focusedOutlineHost()));
    },
    [onClose, nodeCommands],
  );

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActive((i) => Math.min(i + 1, Math.max(hits.length - 1, 0)));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setActive((i) => Math.max(i - 1, 0));
        return;
      }
      if (e.key === "Enter") {
        if (isCompositionKey(e.nativeEvent)) return;
        e.preventDefault();
        if (e.altKey) {
          if (searchText === "") return;
          const { paneSubjectId } = pageCommandApi();
          onClose();
          const conditions = [
            { kind: "text-contains", text: searchText, exactCase: false },
          ] as const;
          void openAsQuery({ conditions, parent: paneSubjectId }, zoomTo);
          return;
        }
        const hit = hits[active];
        if (hit) void selectHit(hit);
        return;
      }
      if (e.key === "Tab") {
        const focusable = Array.from(
          e.currentTarget.querySelectorAll<HTMLElement>(
            "input:not([disabled]), button:not([disabled]), [href]",
          ),
        );
        if (focusable.length === 0) return;
        const current = asInstance(document.activeElement, HTMLElement);
        const currentIndex = current === undefined ? -1 : focusable.indexOf(current);
        const next = e.shiftKey
          ? currentIndex <= 0
            ? focusable.length - 1
            : currentIndex - 1
          : currentIndex === focusable.length - 1
            ? 0
            : currentIndex + 1;
        e.preventDefault();
        focusable[next]?.focus();
      }
    },
    [hits, active, onClose, searchText, selectHit, zoomTo],
  );

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[15vh]"
      role="dialog"
      aria-modal="true"
      aria-label="Search and open"
    >
      <button
        type="button"
        className="kb-scrim absolute inset-0 bg-scrim/30 backdrop-blur-[2px]"
        aria-label="Dismiss palette"
        onClick={onClose}
      />
      <div
        className={cn(
          "kb-surface-enter relative z-10 w-full max-w-[520px] overflow-hidden rounded-xl",
          "border border-border bg-popover shadow-modal",
        )}
        onKeyDown={onKeyDown}
      >
        <div className="flex items-center gap-2 border-b border-foreground/[0.06] px-3 py-2.5">
          <MagnifyingGlassIcon size={16} className="shrink-0 text-foreground/25" />
          <span
            aria-hidden="true"
            className="kb-palette-mark kb-label shrink-0 text-label text-primary"
          />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search and open…"
            className="kb-text w-full bg-transparent text-foreground/85 outline-none placeholder:text-faint-foreground"
            aria-autocomplete="list"
            aria-controls="kb-palette-list"
            aria-activedescendant={hits[active] ? `kb-palette-${hits[active].id}` : undefined}
          />
          <kbd className="hidden rounded-xs border border-foreground/10 px-1.5 py-0.5 text-caption text-faint-foreground sm:inline">
            esc
          </kbd>
        </div>
        <ul
          id="kb-palette-list"
          role="listbox"
          ref={listRef}
          className="max-h-[min(20*2rem,50vh)] overflow-auto py-1"
        >
          {hits.length === 0 ? (
            <li className="px-3 py-3 text-ui text-foreground/40">No matches</li>
          ) : (
            hits.map((hit, i) => (
              <li key={hit.id} role="option" aria-selected={i === active}>
                <button
                  id={`kb-palette-${hit.id}`}
                  data-palette-row={hit.id}
                  data-palette-active={i === active ? "true" : undefined}
                  type="button"
                  className={cn(
                    "flex w-full items-center gap-2 px-3 py-1.5 text-left",
                    // The active row wears the design system's accent: its
                    // hover and selection tint (ZZZ's lime, Transistor's teal).
                    i === active && "bg-accent",
                  )}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => void selectHit(hit)}
                >
                  {/* One glyph column, so every row's text starts on one line. */}
                  <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                    {hit.kind === "command" ? (
                      <TerminalIcon size={14} className="text-primary" />
                    ) : (
                      <span className="h-1.5 w-1.5 rounded-full bg-foreground/25" />
                    )}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-ui text-foreground/85">
                      {hit.text || "(empty)"}
                    </span>
                    {/* Its description, a pointer's hint: one line, whole in its title. */}
                    {hit.hint !== undefined && (
                      <span
                        className="truncate text-meta text-foreground/70"
                        title={hit.hint}
                        data-palette-hint="true"
                      >
                        {hit.hint}
                      </span>
                    )}
                  </span>
                  {/* A shade of the row's own ink, so it holds AA on the active row's accent too. */}
                  <span className="shrink-0 font-mono text-caption text-foreground/70">
                    {hit.target ?? (hit.kind === "command" ? "cmd" : hit.id)}
                  </span>
                </button>
              </li>
            ))
          )}
        </ul>
        {searchText !== "" && (
          <div className="border-t border-foreground/[0.06] px-3 py-1.5 text-caption text-faint-foreground">
            <kbd>Alt+Enter</kbd> to save as a query
          </div>
        )}
      </div>
    </div>
  );
}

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
        ⌘K
      </kbd>
    </button>
  );
}
