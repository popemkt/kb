import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { PlusIcon } from "@phosphor-icons/react";
import {
  anchorAt,
  browserHost,
  cn,
  CREATE_ROW_ID,
  isCompositionKey,
  keyChordEvent,
  keepTabIn,
  keyHint,
  menuAnchorOf,
  nothingHovers,
  type PaletteStep,
  PaletteStepPoint,
  type PaletteSurface,
  type PickerCandidate,
  PickerList,
  type PickerRow,
  pickerRows,
  rowsAbout,
  schemaOf,
  useAnchoredPosition,
  useContributions,
  useAnswers,
  useDebugFieldIds,
  useDismiss,
  useFocusReturn,
  usePageGraph,
  usePickerKeys,
  pointMark,
  CommandPoint,
} from "@kb/ui-sdk";
import { matchesChord, PALETTE_CHORD } from "@kb/keybindings";
import type { Contribution } from "@kb/plugin";
import { useOutlineStore, useOutlineNodes } from "./outline.store";

/**
 * The step `id` names, or null for the command list: a step no family
 * contributes now (its family switched off) shows the commands.
 */
function stepOf(
  steps: readonly Contribution<PaletteStep>[],
  id: string | null,
): PaletteStep | null {
  return id === null ? null : (steps.find((step) => step.id === id)?.value ?? null);
}

const COMMANDS_PLACEHOLDER = "Type a command...";

export interface NodeCommandPaletteProps {
  onClose: () => void;
}

/**
 * The node menu: layout over two queries.
 *
 * Which commands a row offers is the host's `nodeCommands`, and what a picker step
 * shows and writes is its `PaletteStepPoint` contribution (the outline's own
 * are `OUTLINE_STEPS`). This component stands by what it was opened on,
 * keeps the highlight, and renders — it decides nothing about the command set
 * (closed gap [[01M1MGCF0ECBDEPTHPKMSQ4YFD]]). It is mounted while it is
 * open, so closed no write and no selection asks which commands apply.
 */
export function NodeCommandPalette({ onClose }: NodeCommandPaletteProps) {
  // The id of the picker step it is at: the one it was opened at, or null, the commands.
  const [step, setStep] = useState<string | null>(() => browserHost().nodePaletteStep());
  const steps = useContributions(PaletteStepPoint);
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const selectedNodeId = useOutlineStore((s) => s.selectedNodeId);
  const selectedNodeIds = useOutlineStore((s) => s.selectedNodeIds);
  const activeNodeId = useOutlineStore((s) => s.activeNodeId);
  // The instance it was opened on: a row, or the page's title.
  const targetInstanceKey = useOutlineStore((s) => s.activeInstanceKey ?? s.selectedInstanceKey);
  const nodes = useOutlineNodes();
  const schema = usePageGraph(schemaOf);
  const wireNodes = usePageGraph((s) => s.wireNodes);

  const targetNodeId = activeNodeId ?? selectedNodeId;
  // Every row the menu is about: the selection's, anchored at its head
  // (DESIGN-UI.md → Outline editor, "A selection is a range of rows").
  const targetNodeIds = rowsAbout(targetNodeId, selectedNodeIds);

  const anchor = useMemo(
    () => anchorAt(() => (targetInstanceKey === null ? null : menuAnchorOf(targetInstanceKey))),
    [targetInstanceKey],
  );
  const place = useAnchoredPosition(anchor, panelRef, true);
  const placed = place !== undefined;
  const picker = stepOf(steps, step);
  const choosing = picker !== null;

  const goToStep = (next: string | null) => {
    setStep(next);
    setQuery("");
  };
  // Nothing toggles it: a key or the bullet's menu gesture opens it. A step
  // is a layer over the commands, so Escape goes back to them, and a press
  // outside closes both.
  useDismiss(true, { inside: [panelRef], trigger: null }, onClose);
  useDismiss(choosing, { inside: [panelRef], trigger: null }, () => goToStep(null));

  // A node with no place on screen has no menu.
  useLayoutEffect(() => {
    if (anchor.current === null) onClose();
  }, [anchor, onClose]);

  /*
   * Placing and focus run as layout effects, in the commit that opens the
   * palette. When focus waited a frame, or waited for a passive effect's
   * re-render, whatever was typed right after ⌘K was lost. A finger's
   * keyboard would cover the commands, so there the menu itself has the
   * focus until the filter is tapped or a step asks for words.
   */
  useFocusReturn(); // Closed, it gives the focus back to the row or editor it opened from.
  useLayoutEffect(() => {
    if (!placed) return;
    const holder = choosing || !nothingHovers() ? inputRef.current : panelRef.current;
    holder?.focus({ preventScroll: true });
  }, [placed, choosing]);

  const palette: PaletteSurface = { close: onClose, openStep: goToStep, query: query.trim() };

  // The menu is read against the page as it is now; a row whose label says
  // which way it switches (debug fields) re-reads when the switch moves, and
  // a command a query decides (`when`) when its answer arrives.
  useDebugFieldIds();
  useAnswers();
  const commands = browserHost().nodeCommands(
    { nodeId: targetNodeId, frameId: targetNodeId, nodeIds: targetNodeIds },
    palette,
  );

  // Commands and a picker step's candidates are both rows of the one picker
  // engine: the same matching, the same keys, the same list.
  const candidates: PickerCandidate[] =
    picker === null
      ? commands.map(({ id, label, takesQuery }) => ({ id, label, takesQuery }))
      : picker.candidates({ nodes, wireNodes, anchorId: targetNodeId, targetNodeIds });
  const rows = pickerRows(candidates, {
    query,
    canCreate: picker?.createLabel !== undefined,
    limit: picker?.limit,
  });

  const handleSelect = (row: PickerRow | null, alternate = false) => {
    if (row === null) return;
    if (picker === null) {
      void commands.find((c) => c.id === row.id)?.run();
      return;
    }
    if (targetNodeId === null) return;
    const pick = {
      targetNodeId,
      targetNodeIds,
      schema,
      pickedId: row.id,
      creating: row.id === CREATE_ROW_ID,
      name: query.trim(),
      alternate: alternate && picker.alternate !== undefined,
      writes: browserHost().writes,
    };
    // The step writes to every row as one write itself (`asOneWrite`).
    void picker.commit(pick);
    onClose();
  };

  const keys = usePickerKeys({
    rows,
    query,
    scope: step ?? "commands",
    onPick: handleSelect,
    onCancel: onClose,
  });

  /** ⌘K again: the words typed are searched for in everything, from any step. */
  const searchTyped = () => void commands.find((c) => c.takesQuery)?.run();

  /** The filter's keys, wherever in the menu the focus rests but on a control of its own; Tab goes between them. */
  const onKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (keepTabIn(e)) return;
    if (e.target === panelRef.current) inputRef.current?.focus();
    else if (e.target !== inputRef.current) return;
    if (isCompositionKey(e.nativeEvent)) return;
    if (matchesChord(keyChordEvent(e), PALETTE_CHORD)) searchTyped();
    keys.handleKeyDown(e);
  };

  /** A row's glyph, dimmed so it leads its label rather than competing with it. */
  const leadOf = (row: PickerRow): React.ReactNode => {
    const glyph =
      row.kind === "create" ? (
        <PlusIcon size={12} weight="bold" />
      ) : picker === null ? (
        commands.find((c) => c.id === row.id)?.icon
      ) : (
        picker.icon
      );
    return glyph === undefined || glyph === null ? null : (
      <span className="opacity-50">{glyph}</span>
    );
  };

  if (targetNodeId === null) return null;

  const stepLabel = picker?.label ?? null;

  return createPortal(
    <div
      ref={panelRef}
      className={cn(
        "kb-surface-enter fixed z-[100] flex w-[300px] flex-col",
        "rounded-lg border border-border",
        "bg-popover shadow-overlay",
        "overflow-hidden outline-none",
      )}
      style={place}
      role="dialog"
      tabIndex={-1}
      aria-label={stepLabel ?? "Node commands"}
      {...pointMark(CommandPoint, PaletteStepPoint)}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={onKeyDown}
    >
      {stepLabel !== null && (
        <div className="flex items-center gap-1 px-3 pt-2 pb-0.5">
          <button
            type="button"
            className="text-caption text-foreground/30 transition-colors hover:text-foreground/50"
            onClick={() => goToStep(null)}
          >
            Commands
          </button>
          <span className="text-caption text-foreground/20">›</span>
          <span className="text-caption font-medium text-foreground/50">{stepLabel}</span>
        </div>
      )}

      <div className="flex items-center gap-2 px-3 py-2">
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={picker?.placeholder ?? COMMANDS_PLACEHOLDER}
          className="flex-1 bg-transparent text-ui text-foreground/85 outline-none placeholder:text-faint-foreground"
        />
      </div>

      {/* Always occupy the list slot so empty ↔ matched does not resize the shell. */}
      <div
        className="flex min-h-[2.5rem] flex-col border-t border-foreground/[0.06]"
        data-palette-list="true"
      >
        <PickerList
          placement="inline"
          rows={rows}
          activeIndex={keys.activeIndex}
          onHover={keys.setActiveIndex}
          onPick={handleSelect}
          createLabel={picker?.createLabel}
          leadOf={leadOf}
          emptyText={query ? "No matches" : "Type to filter…"}
          aria-label={stepLabel ?? "Node commands"}
        />
      </div>

      <PaletteKeys step={picker} />
    </div>,
    document.body,
  );
}

/** The keys the menu answers, under its list: a step's alternate pick among them. */
function PaletteKeys({ step }: { readonly step: PaletteStep | null }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 border-t border-foreground/[0.06] px-3 py-1.5 text-caption text-foreground/20 pointer-coarse:hidden">
      <span>↑↓ navigate</span>
      <span>↵ select</span>
      {step?.alternate !== undefined && (
        <span>
          {keyHint({ alt: true }, "↵")} {step.alternate}
        </span>
      )}
      <span>esc {step === null ? "close" : "back"}</span>
    </div>
  );
}
