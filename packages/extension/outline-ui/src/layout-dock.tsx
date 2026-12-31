import { useState, type ReactNode } from "react";
import { cn, SearchField } from "@kb/ui-sdk";
import type { Drag } from "./layout-drag";
import { fits, type Placement, type RowLayout } from "./row-layout";
import type { Source } from "./tag-names";

/** What the list says beside its parts, or in place of them. */
function hintOf(list: { field: boolean; every: boolean; term: string; empty: boolean }) {
  if (list.field) return list.empty ? "Drag a part here to leave it out." : undefined;
  if (list.term) return list.empty ? "Nothing found." : undefined;
  return list.every ? "Fields come with their tag: choose a tag above, or search." : undefined;
}

/** What is off the row, to drag onto it. */
export function Dock({
  layout,
  sourceOf,
  every,
  field,
  draw,
  drag,
}: {
  readonly layout: RowLayout;
  readonly sourceOf: (part: Placement) => Source;
  /** Every row is arranged, so no tag says which fields there are. */
  readonly every: boolean;
  readonly field: boolean;
  readonly draw: (part: Placement, source: Source) => ReactNode;
  readonly drag: Drag | null;
}) {
  const [search, find] = useState("");
  const term = search.trim().toLowerCase();
  const shown = layout.placements.flatMap((part) => {
    const { value, place, rule } = part;
    if (place !== "out" || value.fixed === true) return [];
    const source = sourceOf(part);
    if (term)
      return (value.label + " " + source.text).toLowerCase().includes(term)
        ? [{ part, source }]
        : [];
    return every && value.fieldId !== undefined && !rule ? [] : [{ part, source }];
  });
  const landing = drag?.spot?.place === "out" && fits(drag.part.value, "out");
  const hint = hintOf({ field, every, term, empty: shown.length === 0 });
  return (
    <section
      aria-label="Not on the row"
      data-row-destination="out"
      className={cn(
        "mt-2 rounded-lg border bg-muted px-2.5 pt-2 pb-2.5",
        landing ? "border-primary" : "border-transparent",
      )}
    >
      <div className="mb-2 flex min-h-7 items-center gap-2">
        <b className="mr-auto text-ui font-semibold">Not on the row</b>
        {!field && (
          <SearchField
            label="Find a part or field"
            className="h-7 w-40 rounded-md border border-border bg-background px-2 py-0"
            value={search}
            onChange={find}
          />
        )}
      </div>
      <div className="flex max-h-28 min-h-6.5 flex-wrap content-start items-center gap-1.5 overflow-y-auto">
        {shown.map(({ part, source }) => draw(part, source))}
        {hint !== undefined && <small className="text-label text-muted-foreground">{hint}</small>}
      </div>
    </section>
  );
}
