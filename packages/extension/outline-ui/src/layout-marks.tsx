import { cn } from "@kb/ui-sdk";
import type { Drag } from "./layout-drag";
import { fits, layoutFields, type Destination } from "./row-layout";

/** Where a part lands, as the end of a sentence about it. */
const LANDS: Readonly<Record<Destination, string>> = {
  gutter: "left of the bullet",
  before: "before the words",
  after: "right after the words",
  right: "on the right",
  end: "at the end",
  rightGutter: "in the right gutter",
  under: "under the words",
  below: "on its own line below",
  out: "off the row",
};

function landing({ part, hit }: Drag, withSlots: boolean) {
  if (!hit) return "";
  if (fits(part.value, hit.place))
    return withSlots && hit.place !== "out" ? layoutFields.places[hit.place] : LANDS[hit.place];
  return hit.place === "out" ? "stays on the row" : "can’t go in " + layoutFields.places[hit.place];
}

/** Room kept for the label at the right edge of the window. */
const LABEL = 250;

/** What a drag shows over the page: the part's name and where it lands,
 * clear of the target, and a mark at each place it can go. */
export function DragMarks({
  drag,
  withSlots,
}: {
  readonly drag: Drag;
  readonly withSlots: boolean;
}) {
  const { part, point, marks, hit } = drag;
  return (
    <>
      <div
        data-drag-label=""
        style={{ left: Math.min(point.clientX, window.innerWidth - LABEL), top: point.clientY }}
        className={cn(
          "pointer-events-none fixed z-50 flex translate-x-2.5 items-baseline gap-1.5 whitespace-nowrap rounded-md bg-popover px-2 py-1 text-ui text-popover-foreground shadow-floating",
          // A finger covers what is below it.
          point.pointerType === "touch"
            ? "-translate-y-14"
            : hit?.across === true && drag.row !== undefined
              ? // Clear of the part it shows under the row.
                "translate-y-8"
              : "translate-y-2",
        )}
      >
        <b className="font-semibold">{part.value.label}</b>
        <small className="text-meta text-muted-foreground">{landing(drag, withSlots)}</small>
      </div>
      {marks.map((mark) => (
        <span
          key={mark.place + ":" + String(mark.before)}
          data-drop={mark.place}
          style={{ left: mark.x, top: mark.y }}
          className={cn(
            "pointer-events-none fixed z-40 -translate-y-1/2 rounded-full bg-primary",
            mark.across === true ? "h-0.75 w-17" : "h-4.5 w-0.75 -translate-x-1/2",
            mark !== hit && "opacity-35",
          )}
        />
      ))}
      <PartStyle id={part.id} within="[data-arrange]" look=" { opacity: 0.3 }" />
      <PartStyle id={part.id} within="[data-in-view]" look=" { opacity: 0.3 }" />
    </>
  );
}

/** How every copy of a part looks, on the rows and in the lists at once: one
 * rule, where drawing each row again would take as long as there are rows. */
function PartStyle({
  id,
  within = "",
  look,
}: {
  readonly id: string;
  readonly within?: string;
  readonly look: string;
}) {
  return <style>{within + ' [data-row-part="' + CSS.escape(id) + '"]' + look}</style>;
}

/** The part whose options are open: the edge it has on a row, and its chip's in a list. */
export function ChosenStyle({ id }: { readonly id: string }) {
  return (
    <>
      <PartStyle id={id} look="::after { border: 2px solid var(--primary) }" />
      <PartStyle id={id} look="[aria-pressed] { outline: 2px solid var(--primary) }" />
    </>
  );
}
