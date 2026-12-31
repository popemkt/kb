import { useState, type ReactNode } from "react";
import { cn, SearchField, Segmented } from "@kb/ui-sdk";
import type { Drag } from "./layout-drag";
import { fits, type Placement, type RowLayout } from "./row-layout";

interface Source {
  label: string;
  here: boolean;
}
export type Sources = Map<string, Source>;

/** In the order the list shows them. */
const kinds = ["Buttons", "Info", "Fields"] as const;
type Kind = (typeof kinds)[number];
function kindOf({ value }: Placement): Kind {
  if (value.fieldId !== undefined || value.kind === "field") return "Fields";
  return value.kind === "button" ? "Buttons" : "Info";
}

export function Dock({
  layout,
  sources,
  draw,
  drag,
}: {
  layout: RowLayout;
  sources: Sources;
  draw: (part: Placement, source: string) => ReactNode;
  drag: Drag | null;
}) {
  const [filter, setFilter] = useState<Kind | "All">("All");
  const [search, find] = useState("");
  const [open, toggle] = useState(false);
  const term = search.trim().toLowerCase();
  const shown = layout.placements
    .flatMap((part) => {
      if (
        part.place !== "out" ||
        part.value.fixed === true ||
        (filter !== "All" && filter !== kindOf(part))
      )
        return [];
      const origin = sources.get(part.id);
      if (!term && origin && !origin.here && part.rule === undefined) return [];
      const source = origin?.label ?? part.owner;
      if (term && !(part.value.label + " " + source).toLowerCase().includes(term)) return [];
      const order = (origin?.here === false ? kinds.length : 0) + kinds.indexOf(kindOf(part));
      return [{ part, source, order }];
    })
    .toSorted((a, b) => a.order - b.order || a.part.value.label.localeCompare(b.part.value.label));
  const landing = drag?.hit?.place === "out" && fits(drag.part.value, "out");
  return (
    <section
      aria-label="Not on the row"
      data-row-destination="out"
      // The page's own ground under it, so no row shows below its edge.
      className="fixed bottom-0 z-20 -mx-4 w-[calc(100cqw+2rem)] bg-background px-4 pb-3"
    >
      <div
        className={cn(
          "rounded-lg border bg-muted px-3 py-2",
          landing ? "border-primary" : "border-transparent",
        )}
      >
        <button
          type="button"
          className="w-full py-2 text-ui font-semibold sm:hidden"
          aria-expanded={open}
          onClick={() => toggle(!open)}
        >
          Not on the row
        </button>
        <div className={cn("flex-col gap-2 sm:flex", open ? "flex" : "hidden")}>
          <div className="flex flex-wrap items-center gap-2">
            <b className="mr-auto hidden text-ui font-semibold sm:inline">Not on the row</b>
            <Segmented
              label="Kind"
              className="bg-background"
              options={(["All", ...kinds] as const).map((kind) => ({
                id: kind,
                label: kind,
                name: "Filter by " + kind,
              }))}
              value={filter}
              onChange={setFilter}
            />
            <SearchField
              label="Find parts"
              className="h-7 w-full rounded-md sm:w-40 border border-border bg-background px-2 py-0"
              value={search}
              onChange={find}
            />
          </div>
          <div className="flex max-h-40 min-h-7 flex-wrap content-start gap-1.5 overflow-y-auto p-0.5 sm:max-h-24">
            {shown.map(({ part, source }) => draw(part, source))}
            {!shown.length && (
              <span className="text-meta text-muted-foreground">
                {term ? "No matching parts." : "Drag a part here to take it off the row."}
              </span>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
