import { useState, type ReactNode } from "react";
import { Button, cn } from "@kb/ui-sdk";
import { fits, type Placement, type RowLayout } from "./row-layout";

interface Source {
  label: string;
  here: boolean;
}
export type Sources = Map<string, Source>;

const kinds = ["All", "Buttons", "Info", "Fields"] as const;
type Kind = (typeof kinds)[number];
function category({ value }: Placement): Kind {
  if (value.fieldId !== undefined || value.kind === "field") return "Fields";
  return value.kind === "button" ? "Buttons" : "Info";
}

export function Dock({
  layout,
  sources,
  draw,
  carried,
}: {
  layout: RowLayout;
  sources: Sources;
  draw: (part: Placement, source: string) => ReactNode;
  carried?: Placement | undefined;
}) {
  const [filter, setFilter] = useState<Kind>("All");
  const [search, find] = useState("");
  const [open, toggle] = useState(false);
  const term = search.trim().toLowerCase();
  const shown = layout.placements
    .flatMap((part) => {
      if (
        part.place !== "out" ||
        part.value.fixed === true ||
        (filter !== "All" && filter !== category(part))
      )
        return [];
      const origin = sources.get(part.id);
      if (!term && origin && !origin.here && part.rule === undefined) return [];
      const source = origin?.label ?? part.owner;
      if (term && !(part.value.label + " " + source).toLowerCase().includes(term)) return [];
      return [{ part, source, priority: origin?.here === false ? 1 : 0 }];
    })
    .toSorted((a, b) => a.priority - b.priority);
  return (
    <section
      aria-label="Not on the row"
      data-row-destination="out"
      className={cn(
        "fixed inset-x-0 bottom-0 z-20 mx-auto max-w-4xl rounded-t-xl border border-border bg-background p-2 shadow-floating sm:p-3",
        carried && (fits(carried.value, "out") ? "border-primary" : "opacity-30"),
      )}
    >
      <button
        type="button"
        className="w-full py-2 text-ui font-medium sm:hidden"
        aria-expanded={open}
        onClick={() => toggle(!open)}
      >
        Not on the row
      </button>
      <div className={cn(!open && "hidden sm:block")}>
        <div className="flex flex-wrap items-center gap-1">
          <span className="mr-auto hidden font-medium sm:inline">Not on the row</span>
          <div role="group" aria-label="Kind" className="flex gap-1">
            {kinds.map((kind) => (
              <Button
                key={kind}
                aria-label={"Filter by " + kind}
                aria-pressed={filter === kind}
                variant={filter === kind ? "secondary" : "ghost"}
                onClick={() => setFilter(kind)}
              >
                {kind}
              </Button>
            ))}
          </div>
          <input
            type="search"
            aria-label="Find parts"
            placeholder="Part, plugin or tag"
            className="w-full min-w-0 rounded-md border border-border bg-background px-2 py-1 text-ui sm:max-w-56"
            value={search}
            onChange={(event) => find(event.currentTarget.value)}
          />
        </div>
        <div className="mt-2 flex max-h-40 flex-wrap gap-1.5 overflow-y-auto sm:max-h-24">
          {shown.map(({ part, source }) => draw(part, source))}
          {!shown.length && (
            <span className="p-1 text-caption text-muted-foreground">
              {term ? "No matching parts." : "Drag a part here to take it off the row."}
            </span>
          )}
        </div>
      </div>
    </section>
  );
}
