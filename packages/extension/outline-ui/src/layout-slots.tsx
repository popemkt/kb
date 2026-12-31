import type { ReactNode } from "react";
import { cn } from "@kb/ui-sdk";
import type { Drag } from "./layout-drag";
import {
  fits,
  layoutFields,
  onOwnLine,
  type Place,
  type Placement,
  type RowLayout,
} from "./row-layout";

const { places } = layoutFields;

/** What shows before "…", and the parts behind it. */
const SHOWN = 2;

/** A row taken apart: every place and what is in it, around the words. */
export function Slots({
  draw,
  field,
  layout,
  chosen,
  choose,
  drag,
}: {
  readonly field: boolean;
  readonly layout: RowLayout;
  readonly chosen: Place | undefined;
  readonly choose: (place: Place) => void;
  readonly drag: Drag | null;
  readonly draw: (part: Placement) => ReactNode;
}) {
  const slot = (place: Place, className?: string) => (
    <Slot
      name={places[place]}
      place={place}
      parts={layout.placements.filter((part) => part.value.fixed !== true && part.place === place)}
      limited={layout.slots.get(place)?.two === true}
      chosen={chosen === place}
      drag={drag}
      draw={draw}
      choose={field ? undefined : () => choose(place)}
      className={className}
    />
  );
  const words =
    "flex items-center justify-center gap-1.5 whitespace-nowrap px-1 text-ui font-medium";
  if (field)
    return (
      <div data-slots="" role="group" aria-label="Field slots" className="flex gap-1.5 pb-3">
        {slot("before", "flex-1")}
        <span className={words}>The value</span>
        {slot("end", "flex-1")}
      </div>
    );
  return (
    <div
      data-slots=""
      role="group"
      aria-label="Row slots"
      className="mb-3 flex flex-col gap-1.5 border-b border-border pb-3"
    >
      <div className="grid grid-cols-4 gap-1.5 @lg:grid-cols-[0.95fr_0.95fr_auto_0.9fr_0.9fr_1.15fr_1fr]">
        {slot("gutter")}
        {slot("before")}
        <span className={words}>
          <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-muted-foreground" />
          The words
        </span>
        {slot("after")}
        {slot("right")}
        {slot("end", "col-span-2 @lg:col-span-1")}
        {slot("rightGutter")}
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        {slot("under")}
        {slot("below")}
      </div>
    </div>
  );
}

function Slot({
  name,
  place,
  parts,
  limited,
  chosen,
  drag,
  draw,
  choose,
  className,
}: {
  readonly name: string;
  readonly place: Place;
  readonly parts: readonly Placement[];
  readonly limited: boolean;
  readonly chosen: boolean;
  readonly drag: Drag | null;
  readonly draw: (part: Placement) => ReactNode;
  readonly choose: (() => void) | undefined;
  readonly className: string | undefined;
}) {
  const stacked = !onOwnLine(place);
  const over = drag?.hit?.place === place;
  const refused = drag !== null && !fits(drag.part.value, place);
  // A limited slot shows its padlock first, wherever it is ranked.
  const shown = limited
    ? parts.toSorted(
        (a, b) => Number(b.value.required === true) - Number(a.value.required === true),
      )
    : parts;
  const behind = limited ? shown.slice(SHOWN) : [];
  return (
    <div
      data-row-destination={place}
      data-stacked={stacked ? "" : undefined}
      className={cn(
        "flex min-w-0 flex-col gap-1 rounded-md border px-1.5 pt-1 pb-1.5 transition-opacity",
        chosen || (over && !refused) ? "border-primary" : "border-dashed border-foreground/25",
        over && !refused && "bg-primary/5",
        refused && "opacity-30",
        className,
      )}
    >
      {choose === undefined ? (
        <span className="text-label text-muted-foreground">{name}</span>
      ) : (
        <button
          type="button"
          aria-label={name + " options"}
          aria-pressed={chosen}
          data-slot={place}
          className="flex gap-1 self-start whitespace-nowrap rounded-xs text-label text-muted-foreground hover:text-foreground hover:underline pointer-coarse:min-h-8 pointer-coarse:items-center"
          onClick={choose}
        >
          {name}
          {limited && <span className="font-medium text-primary">{SHOWN} …</span>}
        </button>
      )}
      <div
        className={cn(
          "flex min-h-6 min-w-0 gap-1",
          stacked ? "flex-col items-start" : "flex-wrap items-center",
        )}
      >
        {(behind.length > 0 ? shown.slice(0, SHOWN) : shown).map(draw)}
        {behind.length > 0 && (
          <span className="flex items-center gap-1.5 self-stretch whitespace-nowrap text-label text-muted-foreground after:h-0 after:flex-1 after:border-t after:border-dashed after:border-foreground/25">
            behind …
          </span>
        )}
        {behind.map(draw)}
      </div>
    </div>
  );
}
