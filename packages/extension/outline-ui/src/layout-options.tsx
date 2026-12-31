import { SYSTEM_IDS, fieldShowOf, tagAncestors } from "@kb/model";
import { Button, EnumSelect, Segmented, useFieldWrite, useGraphRead } from "@kb/ui-sdk";
import { CaretRightIcon } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import {
  destinations,
  fits,
  layoutFields,
  positions,
  option as refOption,
  onOwnLine,
  times,
  type Destination,
  type Place,
  type Placement,
  type RowLayout,
} from "./row-layout";
import { arrangeField, canArrange, layoutWrites } from "./row-layout-session";
import { hasOwn, inherit, setPartOption, setLimit } from "./row-layout-write";
import { SourceName, type Source } from "./tag-names";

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

function Title({ name, note }: { readonly name: string; readonly note: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <b className="min-w-0 truncate font-semibold">{name}</b>
      <small className="max-w-32 shrink-0 truncate text-meta text-muted-foreground">{note}</small>
    </div>
  );
}

type Owners = readonly RowLayout[];
const NONE: Owners = [];
const note = "text-meta text-muted-foreground";
const SELECT = "h-7 max-w-40 rounded-md border border-border px-2";

function Inherit({
  owners,
  ruleOf,
}: {
  readonly owners: Owners;
  readonly ruleOf: Parameters<typeof inherit>[1];
}) {
  const { schema } = useGraphRead();
  if (!hasOwn(owners, ruleOf)) return null;
  const extended = owners.some(
    ({ target }) => tagAncestors(target, (id) => schema.get(id)).length > 1,
  );
  return (
    <Button onClick={() => void inherit(owners, ruleOf)}>
      {extended ? "Use inherited settings" : "Same as every row"}
    </Button>
  );
}

/** When a field shows: its own setting, or the one this layout gives it. */
export function FieldShow({
  id,
  part,
  owners = NONE,
}: {
  readonly id: string;
  readonly part?: Placement;
  readonly owners?: Owners;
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
          if (part) void setPartOption(owners, part.id, [field, { t: "ref", v: option }]);
          else void layoutWrites().replaceField(id, field, [{ t: "ref", v: option }]);
        }}
      />
    </Line>
  );
}

export function SlotOptions({
  layout,
  owners,
  place,
}: {
  readonly layout: RowLayout;
  readonly owners: Owners;
  readonly place: Place;
}) {
  return (
    <>
      <Title name={places[place]} note="place" />
      <Line label="Show">
        <Segmented
          label="Show"
          options={[
            { id: "all", label: "All", name: "Show all" },
            { id: "two", label: "Two, then +n" },
          ]}
          value={layout.slots.get(place)?.two === true ? "two" : "all"}
          onChange={(shown) => void setLimit(owners, place, shown === "two")}
        />
      </Line>
      <span className={note}>Counts what a row really has, in this order.</span>
      <Inherit owners={owners} ruleOf={({ slots }) => slots.get(place)?.id} />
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
  const gaps = positions(layout, part, place);
  const options = gaps.map(({ previous }, at) => ({
    value: String(at),
    label: previous ? "After " + previous.value.label : "First",
  }));
  if (options.length < 2) return null;
  return (
    <Line label="Order">
      <EnumSelect
        label="Order"
        className={SELECT}
        options={options}
        value={String(gaps.findIndex((gap) => gap.current))}
        onChange={(at) => move(part, place, gaps[Number(at)]?.before?.id ?? null)}
      />
    </Line>
  );
}

/** A line at the foot of the options that goes on to what the part belongs to, or is made of. */
function Further({
  onOpen,
  children,
}: {
  readonly onOpen: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="flex w-full items-center justify-between py-1 text-muted-foreground hover:text-foreground pointer-coarse:min-h-10"
      onClick={onOpen}
    >
      <span>{children}</span>
      <CaretRightIcon size={12} aria-hidden />
    </button>
  );
}

export function PartOptions({
  layout,
  owners,
  field,
  part,
  source,
  move,
  openSlot,
}: {
  readonly layout: RowLayout;
  readonly owners: Owners;
  readonly field: boolean;
  readonly part: Placement;
  readonly source: Source;
  readonly move: Move;
  readonly openSlot: (place: Place) => void;
}) {
  const { place, value } = part;
  const off = place === "out";
  const { schema } = useGraphRead();
  const { fieldId } = value;
  const inner = fieldId !== undefined && canArrange(fieldId, schema) ? fieldId : undefined;
  return (
    <>
      <Title name={value.label} note={<SourceName source={source} />} />
      {!onOwnLine(place) && (
        <Line label="Show">
          <Segmented
            label="Show"
            options={times.map((when) => ({ id: when, label: layoutFields.times[when] }))}
            value={part.when}
            onChange={(when) =>
              void setPartOption(owners, part.id, [
                layoutFields.when,
                refOption(layoutFields.when, when),
              ])
            }
          />
        </Line>
      )}
      {value.fieldId !== undefined && <FieldShow id={value.fieldId} owners={owners} part={part} />}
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
      {!field && (
        <Inherit
          owners={owners}
          ruleOf={({ placements }) => placements.find((p) => p.id === part.id)?.rule?.id}
        />
      )}
      {!field && (inner !== undefined || !off) && (
        <div className="-mb-1 border-t border-border pt-1">
          {inner !== undefined && (
            <Further onOpen={() => arrangeField(inner)}>Arrange {value.label} itself</Further>
          )}
          {!off && <Further onOpen={() => openSlot(place)}>Options for {places[place]}</Further>}
        </div>
      )}
    </>
  );
}
