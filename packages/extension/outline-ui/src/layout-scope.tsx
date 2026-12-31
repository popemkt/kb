import { firstStr, SYSTEM_IDS } from "@kb/model";
import {
  browserHost,
  cn,
  MENU_SURFACE,
  PickerList,
  pickerRows,
  RowTabProvider,
  SearchField,
  tagColorOf,
  tagPalette,
  useAnchoredPosition,
  useDismiss,
  useFieldWrite,
  useGraphRead,
  usePickerKeys,
  type OutlineNode,
  type PickerRow,
} from "@kb/ui-sdk";
import { CaretDownIcon, HashIcon } from "@phosphor-icons/react";
import { useMemo, useRef, useState } from "react";
import { ColorSwatchEditor } from "./field-value";
import { kindCandidates } from "./outline-steps";
import { arrangeTags, layoutWrites } from "./row-layout-session";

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

function TagList({ tags }: { readonly tags: readonly string[] }) {
  const { schema } = useGraphRead();
  const [query, find] = useState("");
  const candidates = useMemo(() => {
    const palette = tagPalette(browserHost().wireNodes());
    return kindCandidates(schema, SYSTEM_IDS.tag).map((candidate) => ({
      ...candidate,
      glyph: (
        <HashIcon
          size={12}
          weight="bold"
          aria-hidden
          style={{ color: tagColorOf(candidate.id, palette) }}
        />
      ),
    }));
  }, [schema]);
  const rows = pickerRows(candidates, { query, selected: new Set(tags) });
  const pick = (row: PickerRow | null) => {
    if (row)
      arrangeTags(tags.includes(row.id) ? tags.filter((tag) => tag !== row.id) : [...tags, row.id]);
  };
  const keys = usePickerKeys({ rows, query, onPick: pick });
  const only = tags.length === 1 && tags[0] !== undefined ? schema.get(tags[0]) : undefined;
  return (
    <>
      <SearchField
        autoFocus
        label="Find a tag"
        value={query}
        onChange={find}
        onKeyDown={keys.handleKeyDown}
      />
      <PickerList
        aria-label="Tags to arrange"
        placement="inline"
        className="max-h-60 overflow-y-auto p-1"
        rows={rows}
        activeIndex={keys.activeIndex}
        onHover={keys.setActiveIndex}
        onPick={pick}
        emptyText="No tag found"
      />
      {only && <TagColor tag={only} />}
    </>
  );
}

const SIDE =
  "flex h-full min-w-0 items-center gap-1 rounded-sm px-2 text-label whitespace-nowrap -outline-offset-2 aria-pressed:bg-accent aria-pressed:kb-no-halo aria-pressed:shadow-edge not-aria-pressed:hover:bg-accent/60";

/** Which rows a change is for: every row, or those with any of the ticked tags. */
export function Scope({ tags }: { readonly tags: readonly string[] }) {
  const { schema } = useGraphRead();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const position = useAnchoredPosition(button, panel, open);
  useDismiss(open, { inside: [panel], trigger: button }, () => setOpen(false));
  const every = tags.length === 0;
  return (
    <>
      <div
        role="group"
        aria-label="Which rows"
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
        <button
          ref={button}
          type="button"
          aria-label={every ? "Tags to arrange" : undefined}
          aria-pressed={!every}
          aria-haspopup="dialog"
          aria-expanded={open}
          className={SIDE}
          onClick={() => setOpen(!open)}
        >
          <span className="truncate">
            {every ? "Tags" : tags.map((id) => "#" + (schema.get(id)?.text ?? id)).join(", ")}
          </span>
          <CaretDownIcon size={10} aria-hidden className="shrink-0" />
        </button>
      </div>
      {open && (
        <div
          ref={panel}
          role="dialog"
          aria-label="Tags to arrange"
          style={position}
          className={cn(MENU_SURFACE, "flex w-60 max-w-full flex-col overflow-y-auto p-0")}
        >
          <TagList tags={tags} />
        </div>
      )}
    </>
  );
}
