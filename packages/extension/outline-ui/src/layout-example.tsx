import type { KeyboardEvent, ReactNode } from "react";
import { cn } from "@kb/ui-sdk";
import type { Drag } from "./layout-drag";
import {
  fits,
  layoutFields,
  shownIn,
  type Place,
  type Placement,
  type RowLayout,
} from "./row-layout";
import { SourceName, type Source } from "./tag-names";

const { places } = layoutFields;

/** What a limited place shows before it counts the rest ("+3"). */
const SHOWN = 2;

/** One part, as it looks on a row, and as a name with its source in the list below. */
export function Part({
  part,
  face,
  source,
  selected,
  different,
  lifted,
  behind = false,
  choose,
  onKeyDown,
}: {
  readonly part: Placement;
  readonly face: ReactNode;
  readonly source?: Source | undefined;
  readonly selected: boolean;
  /** It differs from every row for a tag that is being arranged. */
  readonly different: boolean;
  readonly lifted: boolean;
  /** It shows only once the rest is opened. */
  readonly behind?: boolean;
  readonly choose: (withKeys: boolean) => void;
  readonly onKeyDown: (event: KeyboardEvent) => void;
}) {
  const { label, icon: Icon } = part.value;
  return (
    <button
      type="button"
      data-row-part={part.id}
      data-row-place={part.place}
      aria-label={label}
      aria-description={source?.text ?? places[part.place]}
      aria-pressed={selected}
      title={different ? label + ", changed for this tag" : label}
      className={cn(
        "inline-flex min-h-6 max-w-full min-w-0 cursor-grab touch-pan-y select-none items-center gap-1.5 rounded-sm border border-border bg-background px-1.5 text-ui whitespace-nowrap text-foreground hover:border-primary aria-pressed:border-primary aria-pressed:ring-1 aria-pressed:ring-primary pointer-coarse:min-h-8",
        behind && "opacity-55",
        lifted && "opacity-40",
      )}
      // A press of a key on it has no count.
      onClick={(event) => choose(event.detail === 0)}
      onKeyDown={onKeyDown}
    >
      {source === undefined ? (
        <span className="flex min-w-0 items-center">{face}</span>
      ) : (
        <>
          {Icon && <Icon size={14} />}
          <span className="min-w-0 truncate">{label}</span>
          <small className="max-w-32 truncate text-label text-muted-foreground">
            <SourceName source={source} />
          </small>
        </>
      )}
      {different && (
        <span
          data-row-difference=""
          className="size-1.5 shrink-0 rounded-full bg-primary"
          aria-hidden
        />
      )}
    </button>
  );
}

interface ExampleProps {
  readonly field: boolean;
  readonly layout: RowLayout;
  readonly color: string;
  readonly chosen: Place | undefined;
  readonly choose: (place: Place) => void;
  readonly drag: Drag | null;
  readonly draw: (part: Placement, behind: boolean) => ReactNode;
}

/** One row that nobody owns, with every place around its words. Only here
 * can a part be put somewhere else. The rows of the page follow. */
export function ExampleRow({ field, layout, color, chosen, choose, drag, draw }: ExampleProps) {
  const refused = (place: Place) => drag !== null && !fits(drag.part.value, place);
  const label = (place: Place, className?: string) => (
    <button
      type="button"
      data-slot={place}
      disabled={field}
      aria-label={places[place] + " options"}
      aria-pressed={chosen === place}
      className={cn(
        "rounded-xs text-label whitespace-nowrap text-muted-foreground transition-opacity enabled:hover:text-foreground enabled:hover:underline",
        refused(place) && "opacity-30",
        className,
      )}
      onClick={() => choose(place)}
    >
      {place === "gutter" || place === "rightGutter" ? "Gutter" : places[place]}
    </button>
  );
  const well = (place: Place, className?: string) => {
    const parts = shownIn(layout, place);
    const limited = layout.slots.get(place)?.two === true && parts.length > SHOWN;
    const shown = limited ? parts.slice(0, SHOWN) : parts;
    const active = chosen === place || drag?.spot?.place === place;
    return (
      <div
        role="group"
        aria-label={places[place]}
        data-row-destination={place}
        className={cn(
          "flex min-h-7.5 min-w-10 flex-wrap items-center gap-1 rounded-md p-0.75 transition-[background-color,box-shadow,opacity]",
          drag && !refused(place) ? "bg-primary/10" : "bg-foreground/5",
          refused(place) && "opacity-30",
          active && "inset-ring-[1.5px] inset-ring-primary",
          className,
        )}
      >
        {shown.map((part) => draw(part, false))}
        {limited && (
          <>
            <span className="px-0.5 text-label font-medium text-muted-foreground tabular-nums">
              +{parts.length - SHOWN}
            </span>
            {parts.slice(SHOWN).map((part) => draw(part, true))}
          </>
        )}
      </div>
    );
  };
  const slot = (place: Place, className?: string) => (
    <div className={cn("flex min-w-0 flex-col gap-0.5", className)}>
      {label(place, "self-start")}
      {well(place, className)}
    </div>
  );
  const words = "kb-text min-w-11 truncate @max-md:min-w-18 px-1 leading-7.5 font-medium";
  return (
    <div
      data-example=""
      className="@container rounded-lg border border-border bg-background p-3.5 @max-md:px-2"
    >
      {field ? (
        <div className="flex items-end gap-1.5">
          {slot("before", "flex-1")}
          <span className={words}>The value</span>
          {slot("end", "flex-1")}
        </div>
      ) : (
        <div className="grid grid-cols-[auto_auto_auto_auto_minmax(0,auto)_1fr_auto_auto_auto] items-end gap-x-1.5 gap-y-1.5 @max-md:grid-cols-[auto_auto_auto_1fr_minmax(0,auto)]">
          {slot("gutter")}
          <span
            aria-hidden
            style={{ color: color || undefined }}
            className="relative mb-1.75 grid size-4 place-items-center text-muted-foreground"
          >
            <span className="absolute inset-0 rounded-full bg-current opacity-15" />
            <span className="size-1.25 rounded-full bg-current" />
          </span>
          {slot("before")}
          <div data-glides="words" className={words}>
            Example row
          </div>
          {slot("after")}
          <span aria-hidden className="@max-md:hidden" />
          {/* A narrow row has them on a line of their own, still at its end. */}
          <div className="contents @max-md:col-span-full @max-md:flex @max-md:flex-wrap @max-md:justify-end @max-md:gap-1.5">
            {slot("right")}
            {slot("end")}
            {slot("rightGutter")}
          </div>
          {(["under", "below"] as const).map((place) => (
            <div key={place} className="contents">
              {label(place, "col-span-3 self-start justify-self-end leading-7.5")}
              {well(place, "col-span-5 -col-end-2 @max-md:col-span-2 @max-md:-col-end-1")}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Room kept for the label at the right edge of the window. */
const LABEL = 250;

/** The part in the hand by its name, and where it lands. */
export function DragLabel({ drag: { part, point, spot } }: { readonly drag: Drag }) {
  const lands =
    spot === undefined
      ? "stays where it was"
      : spot.place !== "out"
        ? places[spot.place]
        : fits(part.value, "out")
          ? "off the row"
          : "stays on the row";
  return (
    <div
      data-drag-label=""
      style={{ left: Math.min(point.clientX, window.innerWidth - LABEL), top: point.clientY }}
      className={cn(
        "pointer-events-none fixed z-50 flex translate-x-3 items-baseline gap-1.5 rounded-md bg-popover px-2 py-1 text-ui whitespace-nowrap text-popover-foreground shadow-floating",
        // A finger covers what is below it.
        point.pointerType === "touch" ? "-translate-y-14" : "translate-y-2.5",
      )}
    >
      <b className="max-w-40 truncate font-semibold">{part.value.label}</b>
      <small className="text-meta text-muted-foreground">{lands}</small>
    </div>
  );
}
