import { SYSTEM_IDS, fieldShowOf, tagAncestors } from "@kb/model";
import { Button, EnumSelect, Segmented, useFieldWrite, useGraphRead } from "@kb/ui-sdk";
import { CaretRightIcon } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import {
  destinations,
  familyId,
  fits,
  layoutFields,
  leads,
  onOwnLine,
  shownIn,
  times,
  type Destination,
  type Place,
  type Placement,
  type RowLayout,
} from "./row-layout";
import { layoutWrites } from "./row-layout-session";
import { inherit, placePart, setLimit } from "./row-layout-write";

const { places } = layoutFields;

/** One setting of the panel: its name, and its control at the end of the line. */
function Line({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex min-h-7 items-center justify-between gap-2">
      <span>{label}</span>
      {children}
    </div>
  );
}

function Title({ name, note }: { readonly name: string; readonly note: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <b className="min-w-0 truncate font-semibold">{name}</b>
      <small className="max-w-32 shrink-0 truncate text-meta text-muted-foreground">{note}</small>
    </div>
  );
}

const note = "text-meta text-muted-foreground";
const SELECT = "h-7 max-w-40 rounded-md border border-border px-2";

function Inherit({
  owner,
  id,
  label,
}: {
  readonly owner: string;
  readonly id: string | undefined;
  readonly label: string;
}) {
  const { schema } = useGraphRead();
  if (owner === familyId || id === undefined) return null;
  return (
    <Button variant="ghost" onClick={() => void inherit(owner, id, label)}>
      {tagAncestors(owner, (key) => schema.get(key)).length > 1
        ? "Use inherited settings"
        : "Same as everywhere"}
    </Button>
  );
}

/** When a field shows: its own setting, or the one this layout gives it. */
export function FieldShow({
  id,
  part,
  owner,
}: {
  readonly id: string;
  readonly part?: Placement;
  readonly owner: string;
}) {
  const { schema } = useGraphRead();
  const field = SYSTEM_IDS.showField;
  const { readOnly } = useFieldWrite(id, field, schema);
  const show = (v: string) => fieldShowOf({ [field]: [{ t: "ref", v }] });
  const current = part?.show !== undefined ? show(part.show) : fieldShowOf(schema.get(id)?.props);
  const options = (schema.get(field)?.children ?? []).map((option) => ({
    value: option,
    label: schema.get(option)?.text ?? option,
  }));
  return (
    <Line label="Field shows">
      <EnumSelect
        label="Show field"
        className={SELECT}
        disabled={!part && readOnly}
        options={options}
        value={options.find(({ value }) => show(value) === current)?.value ?? ""}
        onChange={(option) => {
          if (show(option) === current) return;
          if (part) void placePart(owner, part, { show: option });
          else void layoutWrites().replaceField(id, field, [{ t: "ref", v: option }]);
        }}
      />
    </Line>
  );
}

export function SlotOptions({
  layout,
  place,
}: {
  readonly layout: RowLayout;
  readonly place: Place;
}) {
  const limit = layout.slots.get(place);
  return (
    <>
      <Title name={places[place]} note="slot" />
      <Line label="Show">
        <Segmented
          label="Show"
          options={[
            { id: "all", label: "All", name: "Show all" },
            { id: "two", label: "Two, then …" },
          ]}
          value={limit?.two === true ? "two" : "all"}
          onChange={(shown) => void setLimit(layout.target, place, limit, shown === "two")}
        />
      </Line>
      <span className={note}>Counts what a row really has, in this order.</span>
      <Inherit owner={layout.target} id={limit?.id} label={places[place]} />
    </>
  );
}

type Move = (part: Placement, to: Destination, before?: string | null) => void;

/** Where a part stands among the others of its place, for a hand that does not drag. */
function Order({
  layout,
  part,
  place,
  move,
}: {
  readonly layout: RowLayout;
  readonly part: Placement;
  readonly place: Place;
  readonly move: Move;
}) {
  const parts = shownIn(layout, place);
  const others = parts.filter(({ id }) => id !== part.id);
  if (others.length === 0 || leads(layout, part, place)) return null;
  const options = [undefined, ...others].flatMap((previous, at) => {
    const next = others[at];
    if (next && leads(layout, next, place)) return [];
    return [{ value: String(at), label: previous ? "After " + previous.value.label : "First" }];
  });
  if (options.length < 2) return null;
  return (
    <Line label="Order">
      <EnumSelect
        label="Order"
        className={SELECT}
        options={options}
        value={String(parts.findIndex(({ id }) => id === part.id))}
        onChange={(at) => move(part, place, others[Number(at)]?.id ?? null)}
      />
    </Line>
  );
}

export function PartOptions({
  layout,
  field,
  part,
  source,
  move,
  openSlot,
}: {
  readonly layout: RowLayout;
  readonly field: boolean;
  readonly part: Placement;
  readonly source: string;
  readonly move: Move;
  readonly openSlot: (place: Place) => void;
}) {
  const { place, value } = part;
  const off = place === "out";
  return (
    <>
      <Title name={value.label} note={source} />
      {!onOwnLine(place) && (
        <Line label="Show">
          <Segmented
            label="Show"
            options={times.map((when) => ({ id: when, label: layoutFields.times[when] }))}
            value={part.when}
            onChange={(when) => void placePart(layout.target, part, { when })}
          />
        </Line>
      )}
      {value.fieldId !== undefined && (
        <FieldShow id={value.fieldId} owner={layout.target} part={part} />
      )}
      <Line label="Place">
        <EnumSelect
          label="Place"
          className={SELECT}
          options={destinations
            .filter((to) => (to === "out" ? off : fits(value, to)))
            .map((to) => ({ value: to, label: to === "out" ? "Off the row" : places[to] }))}
          value={place}
          onChange={(to) => move(part, to)}
        />
      </Line>
      {place !== "out" && <Order layout={layout} part={part} place={place} move={move} />}
      {value.required === true ? (
        <span className={note}>Can move, but stays on the row.</span>
      ) : (
        <Button
          onClick={() =>
            move(part, !off ? "out" : value.places.includes("right") ? "right" : value.places[0])
          }
        >
          {off ? "Put on the row" : "Take off the row"}
        </Button>
      )}
      {!field && <Inherit owner={layout.target} id={part.rule?.id} label={value.label} />}
      {!field && !off && (
        <button
          type="button"
          className="-mb-1 flex items-center justify-between border-t border-border pt-2 pb-1 text-muted-foreground hover:text-foreground pointer-coarse:min-h-10"
          onClick={() => openSlot(place)}
        >
          Slot options
          <CaretRightIcon size={12} aria-hidden />
        </button>
      )}
    </>
  );
}
