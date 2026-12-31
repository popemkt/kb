import { firstStr, SYSTEM_IDS } from "@kb/model";
import {
  cn,
  MENU_SURFACE,
  PickerList,
  pickerRows,
  RowTabProvider,
  SearchField,
  useAnchoredPosition,
  useDismiss,
  useFieldWrite,
  useGraphRead,
  usePickerKeys,
  type OutlineNode,
  type PickerRow,
} from "@kb/ui-sdk";
import { CaretDownIcon } from "@phosphor-icons/react";
import { type ReactNode, useId, useMemo, useRef, useState } from "react";
import { ColorSwatchEditor } from "./field-value";
import { markedCandidates, schemaMark } from "./outline-steps";
import { arrangeField, arrangeTags, canArrangeField, layoutWrites } from "./row-layout-session";
import { TagNames } from "./tag-names";

function TagColor({ tag }: { readonly tag: OutlineNode }) {
  const { schema } = useGraphRead();
  const { readOnly } = useFieldWrite(tag.id, SYSTEM_IDS.colorField, schema);
  return (
    <div className="flex flex-col gap-1.5 border-t border-border px-2 pt-2 pb-1">
      <span className="text-meta text-muted-foreground">Color of #{tag.text}</span>
      <RowTabProvider value>
        <ColorSwatchEditor
          readOnly={readOnly}
          value={firstStr(SYSTEM_IDS.colorField)(tag.props) ?? ""}
          onCommit={(color) => void layoutWrites().setTagColor(tag.id, color || null)}
        />
      </RowTabProvider>
    </div>
  );
}

/** The tags or the fields to pick from, found by name. */
function KindList({
  kind,
  label,
  picked,
  onPick,
}: {
  readonly kind: "tag" | "field";
  readonly label: string;
  readonly picked: readonly string[];
  readonly onPick: (id: string) => void;
}) {
  const { schema } = useGraphRead();
  const [query, find] = useState("");
  const candidates = useMemo(
    () => markedCandidates(schema, kind).filter(({ id }) => kind === "tag" || canArrangeField(id)),
    [schema, kind],
  );
  const rows = pickerRows(candidates, { query, selected: new Set(picked) });
  const pick = (row: PickerRow | null) => {
    if (row) onPick(row.id);
  };
  const keys = usePickerKeys({ rows, query, onPick: pick });
  return (
    <>
      <SearchField
        autoFocus
        label={"Find a " + kind}
        value={query}
        onChange={find}
        onKeyDown={keys.handleKeyDown}
      />
      <PickerList
        aria-label={label}
        placement="inline"
        className="max-h-60 overflow-y-auto p-1"
        rows={rows}
        activeIndex={keys.activeIndex}
        onHover={keys.setActiveIndex}
        onPick={pick}
        emptyText={"No " + kind + " found"}
      />
    </>
  );
}

const SIDE =
  "flex h-full min-w-0 items-center gap-1 rounded-sm px-2 text-label whitespace-nowrap -outline-offset-2 aria-pressed:bg-accent aria-pressed:kb-no-halo aria-pressed:shadow-edge not-aria-pressed:hover:bg-accent/60";

/** A side of the switch that says what is picked in it, and opens the list to pick from. */
function PickedSide({
  label,
  name,
  picked,
  open,
  setOpen,
  children,
}: {
  readonly label: string;
  readonly name: string;
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  /** What is picked, or nothing while another side is on. */
  readonly picked: ReactNode;
  readonly children: (close: () => void) => ReactNode;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const position = useAnchoredPosition(button, panel, open);
  const close = () => setOpen(false);
  useDismiss(open, { inside: [panel], trigger: button }, close);
  const on = picked !== undefined;
  return (
    <>
      <button
        ref={button}
        id={id}
        type="button"
        aria-label={on ? undefined : label}
        aria-pressed={on}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={SIDE}
        onClick={() => setOpen(!open)}
      >
        <span className="truncate">{on ? picked : name}</span>
        <CaretDownIcon size={10} aria-hidden className="shrink-0" />
      </button>
      {open && (
        <div
          ref={panel}
          role="dialog"
          aria-label={label}
          style={position}
          className={cn(MENU_SURFACE, "flex w-60 max-w-full flex-col overflow-y-auto p-0")}
        >
          {children(() => {
            close();
            document.getElementById(id)?.focus();
          })}
        </div>
      )}
    </>
  );
}

/** What a change is for: every row, those with any of the ticked tags, or one field wherever it is drawn. */
export function Scope({
  field,
  tags,
}: {
  readonly field: string | undefined;
  readonly tags: readonly string[];
}) {
  const { schema } = useGraphRead();
  // One list at a time: opening a side's puts the other's away.
  const [list, setList] = useState<"tag" | "field" | null>(null);
  const every = tags.length === 0 && field === undefined;
  const only = tags.length === 1 && tags[0] !== undefined ? schema.get(tags[0]) : undefined;
  const tick = (id: string) =>
    arrangeTags(tags.includes(id) ? tags.filter((tag) => tag !== id) : [...tags, id]);
  return (
    <div
      role="group"
      aria-label="What to arrange"
      className="flex h-7 min-w-0 items-center rounded-md border border-border p-0.5"
    >
      <button
        type="button"
        aria-pressed={every}
        className={cn(SIDE, "shrink-0")}
        onClick={() => arrangeTags([])}
      >
        Every row
      </button>
      <PickedSide
        label="Tags to arrange"
        name="Tags"
        open={list === "tag"}
        setOpen={(open) => setList(open ? "tag" : null)}
        picked={tags.length > 0 ? <TagNames tags={tags} between=", " /> : undefined}
      >
        {() => (
          <>
            <KindList kind="tag" label="Tags to arrange" picked={tags} onPick={tick} />
            {only && <TagColor tag={only} />}
          </>
        )}
      </PickedSide>
      <PickedSide
        label="Field to arrange"
        name="Field"
        open={list === "field"}
        setOpen={(open) => setList(open ? "field" : null)}
        picked={
          field === undefined ? undefined : (
            <span className="inline-flex max-w-full items-center gap-1">
              {schemaMark(schema, field)}
              <span className="truncate">{schema.get(field)?.text}</span>
            </span>
          )
        }
      >
        {(close) => (
          <KindList
            kind="field"
            label="Field to arrange"
            picked={field === undefined ? [] : [field]}
            onPick={(id) => {
              arrangeField(id);
              close();
            }}
          />
        )}
      </PickedSide>
    </div>
  );
}
