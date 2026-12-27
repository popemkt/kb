import { useRef, useState } from "react";
import { CaretDownIcon } from "@phosphor-icons/react";
import { cn } from "../lib/cn";
import type { SidebarNavItem } from "./sidebar-row";
import { useDismiss } from "./use-dismiss";

interface OntologyPickerProps {
  ontologies: SidebarNavItem[];
  activeId: string | null;
  onSelect: (id: string) => void;
  /** Rendered as the last row when a scope is active. */
  onClear?: () => void;
  /** Label shown when nothing is selected. */
  placeholder?: string;
}

/**
 * Scope selector — same anatomy as PerspectivePicker (DESIGN-RESKIN §0 pattern
 * economy: border/popover/shadow/11–13px type). An ontology decides WHICH
 * nodes; a perspective decides how they look, so both pickers coexist.
 */
export function OntologyPicker({
  ontologies,
  activeId,
  onSelect,
  onClear,
  placeholder = "ontology",
}: OntologyPickerProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const active = ontologies.find((o) => o.id === activeId) ?? null;

  useDismiss(open, { inside: [rootRef], trigger: triggerRef }, () => setOpen(false));

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        className="flex h-6 max-w-xs items-center gap-1 rounded-md px-1.5 text-ui text-muted-foreground transition-colors duration-100 enabled:hover:bg-foreground/5 enabled:hover:text-foreground disabled:kb-idle"
        aria-label="Ontology"
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={ontologies.length === 0}
        onClick={() => setOpen((v) => !v)}
      >
        <span aria-hidden className="shrink-0 text-mark-foreground">
          ⬡
        </span>
        <span className="truncate">{active?.label ?? placeholder}</span>
        <CaretDownIcon size={12} className="shrink-0 text-mark-foreground" />
      </button>
      {open ? (
        <div
          role="listbox"
          aria-label="Ontologies"
          className="absolute left-0 top-full z-40 mt-1 min-w-[200px] max-w-xs rounded-lg border border-border bg-popover p-1 shadow-overlay"
        >
          <h2 className="px-1.5 pb-1 pt-0.5 text-meta kb-label text-faint-foreground">
            Ontologies
          </h2>
          {ontologies.map((o) => (
            <button
              key={o.id}
              type="button"
              role="option"
              aria-selected={o.id === activeId}
              className={cn(
                "flex w-full items-center rounded-md px-1.5 py-1 text-left text-ui text-muted-foreground transition-colors duration-75 hover:bg-foreground/5 hover:text-foreground",
                o.id === activeId && "bg-foreground/[0.04] text-foreground",
              )}
              onClick={() => {
                onSelect(o.id);
                setOpen(false);
              }}
            >
              <span className="truncate">{o.label}</span>
            </button>
          ))}
          {onClear && activeId !== null ? (
            <button
              type="button"
              className="mt-1 flex w-full items-center rounded-md border-t border-foreground/[0.06] px-1.5 pt-1.5 text-left text-meta text-faint-foreground transition-colors duration-75 hover:text-muted-foreground"
              onClick={() => {
                onClear();
                setOpen(false);
              }}
            >
              Leave ontology
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
