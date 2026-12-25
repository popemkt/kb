/**
 * The canvas's shortcuts, listed: every row of the one shortcut table
 * (`CANVAS_SHORTCUTS`) that a key presses, by section, with every chord its
 * context's keymap holds for it. Opened with `?`; Escape, a press outside it or its button
 * closes it.
 */
import { useRef } from "react";
import { useDismiss } from "@kb/ui-sdk";
import { CANVAS_SHORTCUTS, type CanvasShortcut, type CanvasShortcutSection } from "@kb/canvas";
import { chordHint, heldChords, hintOf } from "./canvas-keymap";

/** The sections, in the order the sheet lists them. */
const SECTIONS: readonly CanvasShortcutSection[] = [
  "Tools",
  "Edit",
  "Arrange",
  "Navigate",
  "View",
  "Transform",
  "Present",
];

/** The rows a section lists: named ones that a chord presses. */
const rowsOf = (section: CanvasShortcutSection): readonly CanvasShortcut[] =>
  CANVAS_SHORTCUTS.filter(
    (s) => s.section === section && s.label !== "" && heldChords(s).length > 0,
  );

/** Every chord of a row in words, each one once; its hint alone where it names one or has many. */
function chordsOf(row: CanvasShortcut): string[] {
  const held = heldChords(row);
  return row.hintStyle !== undefined || held.length > 4
    ? [hintOf(row)]
    : [...new Set(held.map(chordHint))];
}

export function CanvasShortcutsSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const sheet = useRef<HTMLDivElement>(null);
  // A key or a command opens the sheet: nothing toggles it.
  useDismiss(open, { inside: [sheet], trigger: null }, onClose);
  if (!open) return null;
  return (
    <div
      ref={sheet}
      role="dialog"
      aria-label="Canvas shortcuts"
      data-testid="canvas-shortcuts"
      className="kb-surface-enter absolute top-1/2 left-1/2 z-40 max-h-[80%] w-[min(40rem,90%)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-border bg-popover p-4 text-ui text-popover-foreground shadow-overlay"
    >
      <div className="mb-3 flex items-center justify-between">
        <span className="text-meta font-medium text-muted-foreground">Canvas shortcuts</span>
        <button
          type="button"
          className="rounded-md px-1.5 py-0.5 text-label text-faint-foreground hover:bg-foreground/5"
          onClick={onClose}
        >
          Close
        </button>
      </div>
      <div className="columns-2 gap-6">
        {SECTIONS.map((section) => (
          <section key={section} className="mb-3 break-inside-avoid">
            <h3 className="mb-1 text-label font-medium text-faint-foreground">{section}</h3>
            {rowsOf(section).map((row) => (
              <div
                key={`${section}:${row.label}`}
                className="flex items-baseline justify-between gap-3 py-0.5"
              >
                <span className="truncate text-muted-foreground">{row.label}</span>
                <kbd className="shrink-0 font-mono text-label text-faint-foreground">
                  {chordsOf(row).join(" · ")}
                </kbd>
              </div>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}
