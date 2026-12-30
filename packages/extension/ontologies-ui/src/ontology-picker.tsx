import { useRef, useState } from "react";
import { CaretDownIcon } from "@phosphor-icons/react";
import { useDismiss, type SidebarNavItem } from "@kb/ui-sdk";

interface OntologyPickerProps {
  ontologies: SidebarNavItem[];
  onSelect: (id: string) => void;
}

/**
 * Scope selector — same anatomy as PerspectivePicker (DESIGN-RESKIN §0 pattern
 * economy: border/popover/shadow/11–13px type). An ontology decides WHICH
 * nodes; a perspective decides how they look, so both pickers coexist.
 */
export function OntologyPicker({ ontologies, onSelect }: OntologyPickerProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useDismiss(open, { inside: [rootRef], trigger: triggerRef }, () => setOpen(false));

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        className="flex h-6 max-w-xs items-center gap-1 rounded-md px-1.5 text-ui text-muted-foreground transition-colors duration-100 hover:bg-foreground/5 hover:text-foreground"
        aria-label="Ontology"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span aria-hidden className="shrink-0 text-mark-foreground">
          ⬡
        </span>
        <span className="truncate">all nodes</span>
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
              aria-selected={false}
              className="flex w-full items-center rounded-md px-1.5 py-1 text-left text-ui text-muted-foreground transition-colors duration-75 hover:bg-foreground/5 hover:text-foreground"
              onClick={() => {
                onSelect(o.id);
                setOpen(false);
              }}
            >
              <span className="truncate">{o.label}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
