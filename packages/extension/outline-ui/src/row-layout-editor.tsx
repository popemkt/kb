import { Dock, type Sources } from "./layout-dock";
import {
  extensionNodeId,
  kindsOf,
  nodesOfKind,
  refValuesOf,
  typeRefsOf,
  tagAncestors,
  SYSTEM_IDS,
  firstStr,
} from "@kb/model";
import { useDrag } from "./layout-drag";
import { Glide } from "./layout-glide";
import { DragMarks, PartStyle } from "./layout-marks";
import { FieldShow, PartOptions, SlotOptions } from "./layout-options";
import { Slots } from "./layout-slots";
import { layoutWrites } from "./row-layout-session";
import { useUndoRedoKeymap } from "./outline-host";
import { ColorSwatchEditor } from "./field-value";
import { useId, useLayoutEffect, useRef, useState, useMemo, useSyncExternalStore } from "react";

import {
  browserHost,
  Button,
  cn,
  MENU_SURFACE,
  anchorAt,
  useDismiss,
  useAnchoredPosition,
  isSpent,
  Segmented,
  useContributions,
  useGraphRead,
  RowTabProvider,
  useFieldWrite,
  type OutlineNode,
  type SchemaIndex,
} from "@kb/ui-sdk";
import { fieldLayout, type Form } from "./field-drawing";
import { RowPartPoint, rowLayout } from "./row-plan";
import {
  familyId,
  fieldPlace,
  option as refOption,
  fits,
  rankAt,
  layoutFields,
  type Destination,
  type Placement,
  type Place,
  type RowLayout,
} from "./row-layout";
import { placePart } from "./row-layout-write";

const { places } = layoutFields;
type Selection = ({ part: string } | { place: Place }) & { anchor?: HTMLElement | undefined };
type Move = (part: Placement, to: Destination, before?: string | null) => void;

/** A part in the lists. Off the row it says where it comes from. */
function Part({
  part,
  source,
  selected,
  different,
  inherited,
  choose,
}: {
  part: Placement;
  source?: string | undefined;
  selected: boolean;
  different: boolean;
  inherited: boolean;
  choose: () => void;
}) {
  const sourceId = useId();
  const Icon = source === undefined ? undefined : part.value.icon;
  return (
    <button
      type="button"
      data-row-part={part.id}
      data-row-place={part.place}
      aria-label={part.value.label}
      aria-describedby={source === undefined ? undefined : sourceId}
      title={different ? "Changed for this tag" : undefined}
      aria-pressed={selected}
      className={cn(
        "flex max-w-full cursor-grab touch-pan-y select-none items-center gap-1.5 rounded-sm border border-border bg-background text-foreground hover:outline-2 hover:outline-primary pointer-coarse:min-h-8",
        source === undefined ? "px-1.5 py-0.5 text-label" : "px-2 py-1 text-meta",
        inherited && "text-muted-foreground",
      )}
      onClick={choose}
    >
      {Icon && <Icon size={14} />}
      <span className="min-w-0 truncate">{part.value.label}</span>
      {source !== undefined && (
        <small id={sourceId} className="max-w-32 truncate text-label text-muted-foreground">
          {source}
        </small>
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

function TagColor({ tag }: { tag: OutlineNode }) {
  const { schema } = useGraphRead();
  const { readOnly } = useFieldWrite(tag.id, SYSTEM_IDS.colorField, schema);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-meta">Tag color</span>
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

function FieldChoice({
  nodeId,
  form,
  ownPlace,
}: {
  nodeId: string;
  form: Form;
  ownPlace: ReturnType<typeof fieldPlace>;
}) {
  const { schema } = useGraphRead();
  const { readOnly } = useFieldWrite(nodeId, layoutFields.place, schema);
  const setPlace = (place?: "after" | "below") =>
    layoutWrites().replaceField(
      nodeId,
      layoutFields.place,
      place ? [refOption(layoutFields.place, place)] : [],
    );
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-ui">
      <FieldShow id={nodeId} owner={nodeId} />
      <fieldset disabled={readOnly} className="flex items-center gap-1 disabled:kb-idle">
        <Segmented
          label="Drawn"
          options={[
            { id: "line", label: "On its own line" },
            { id: "row", label: "On the row" },
          ]}
          value={form}
          onChange={(mode) => {
            const place = mode === "line" ? "below" : "after";
            if (ownPlace !== place) void setPlace(place);
          }}
        />
        {ownPlace !== undefined && (
          <Button variant="ghost" onClick={() => void setPlace()}>
            Same as everywhere
          </Button>
        )}
      </fieldset>
    </div>
  );
}

function useLayoutUndo() {
  const { graph, writes } = browserHost();
  useUndoRedoKeymap(document, writes);
  const canUndo = useSyncExternalStore(graph.subscribe, () =>
    writes.history().undo.some((entry) => !isSpent(entry)),
  );
  return canUndo ? () => void writes.undo() : undefined;
}

/** Read the templates once when the editor opens. Keep one entry even
 * when several tags offer a field, searchable under every one of them. */
function fieldSources(schema: SchemaIndex, page: readonly string[]) {
  const local = new Set(page.flatMap((id) => kindsOf(schema.get(id), (key) => schema.get(key))));
  const sources = new Map<string, { tags: string[]; here: boolean }>();
  for (const tag of nodesOfKind(schema, SYSTEM_IDS.tag)) {
    for (const id of refValuesOf(tag, SYSTEM_IDS.fieldsField)) {
      const source = sources.get(id) ?? { tags: [], here: false };
      source.tags.push("#" + tag.text);
      source.here ||= local.has(tag.id);
      sources.set(id, source);
    }
  }
  return sources;
}

function useExamples(nodeId: string) {
  const [pageRows, setRows] = useState<string[]>([]);
  const [empty, setEmpty] = useState(false);
  const controls = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const page = controls.current?.nextElementSibling;
    if (!page) return undefined;
    const selector =
      (nodeId === familyId ? "" : '[data-instances-of="' + CSS.escape(nodeId) + '"] ') +
      "[data-node-block]";
    let found = false;
    const check = () => {
      const missing = page.querySelector(selector) === null;
      setEmpty(missing);
      if (!missing && !found) {
        found = true;
        setRows(
          Array.from(
            page.querySelectorAll(selector),
            (row) => row.getAttribute("data-node-id") ?? "",
          ),
        );
      }
    };
    check();
    const observer = new MutationObserver(check);
    observer.observe(page, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [nodeId]);

  return { controls, empty, pageRows };
}

export function LayoutParts({
  sources,
  field,
  layout,
  withSlots,
  say,
  onMove,
}: {
  field: boolean;
  layout: RowLayout;
  withSlots: boolean;
  sources: Sources;
  say: (text: string) => void;
  onMove: Move;
}) {
  const [selected, select] = useState<Selection | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const anchor = useMemo(
    () =>
      anchorAt(() => {
        const bar = document.querySelector<HTMLElement>("[data-arrange]");
        if (!bar || !selected) return null;
        if (selected.anchor?.isConnected === true) return selected.anchor;
        return (
          bar.querySelector<HTMLElement>(
            "part" in selected
              ? '[data-row-part="' + CSS.escape(selected.part) + '"]'
              : '[data-slot="' + selected.place + '"]',
          ) ?? bar
        );
      }),
    [selected],
  );
  const move: Move = (part, place, before) => {
    select(null);
    onMove(part, place, before);
  };
  const choose = (choice: Selection) => {
    say("");
    const same =
      selected &&
      ("part" in choice
        ? "part" in selected && selected.part === choice.part
        : "place" in selected && selected.place === choice.place);
    select(same === true ? null : choice);
  };
  const drag = useDrag(layout, move, (part, source) => choose({ part, anchor: source }));
  const position = useAnchoredPosition(anchor, panel, !!selected && !drag);
  useDismiss(!!selected && !drag, { inside: [panel], trigger: anchor }, () => select(null));
  useLayoutEffect(() => {
    if (selected && "part" in selected && selected.anchor === document.activeElement)
      panel.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
  }, [selected]);
  const local = !field && layout.target !== familyId;
  const draw = (part: Placement, source?: string) => (
    <Part
      key={part.id}
      part={part}
      source={source}
      inherited={local && !part.rule}
      different={local && !!part.rule}
      selected={!!selected && "part" in selected && selected.part === part.id}
      choose={() => choose({ part: part.id })}
    />
  );
  // A part in the hand has no options. They come back if it is put down where it was.
  const open = drag ? null : selected;
  const part =
    open && "part" in open ? layout.placements.find((p) => p.id === open.part) : undefined;
  return (
    <>
      {drag && <DragMarks drag={drag} withSlots={withSlots} />}
      {part && <PartStyle id={part.id} look="outline: 2px solid var(--primary)" />}
      {withSlots && (
        <Slots
          draw={(entry) => draw(entry)}
          field={field}
          layout={layout}
          chosen={open && "place" in open ? open.place : undefined}
          choose={(place) => choose({ place })}
          drag={drag}
        />
      )}
      <Dock layout={layout} sources={sources} draw={draw} drag={drag} />
      {open && (
        <div
          data-layout-options=""
          ref={panel}
          style={position}
          className={cn(MENU_SURFACE, "flex w-66 max-w-full flex-col gap-2 overflow-y-auto p-3")}
        >
          {"place" in open ? (
            <SlotOptions layout={layout} place={open.place} />
          ) : (
            part && (
              <PartOptions
                layout={layout}
                field={field}
                part={part}
                source={sources.get(part.id)?.label ?? part.owner}
                move={move}
                openSlot={(place) => choose({ place, anchor: open.anchor })}
              />
            )
          )}
        </div>
      )}
      <Glide
        layout={layout}
        over={
          drag?.hit &&
          [drag.hit.place, drag.hit.before, drag.hit.across === true && drag.row].join()
        }
      />
    </>
  );
}

function useLayout(nodeId: string, page: readonly string[]) {
  const { schema } = useGraphRead();
  const entries = useContributions(RowPartPoint);
  const lookup = (id: string) => schema.get(id);
  const owner = nodeId === familyId ? undefined : lookup(nodeId);
  const field = typeRefsOf(owner).includes(SYSTEM_IDS.field);
  const ownPlace = fieldPlace(owner);
  const inherited =
    field && ownPlace === undefined
      ? rowLayout(entries, lookup, []).placements.find((p) => p.value.members)?.place
      : undefined;
  const form: Form = ["after", "right", "under"].includes(ownPlace ?? inherited ?? "below")
    ? "row"
    : "line";
  const templates = useMemo(() => fieldSources(schema, page), [schema, page]);
  const layout: RowLayout = field
    ? fieldLayout(nodeId, form, lookup)
    : owner
      ? rowLayout(entries, lookup, tagAncestors(nodeId, lookup))
      : rowLayout(entries, lookup, [], [...templates.keys()]);
  // A field that still travels with Fields has no independent position yet.
  const arranged: RowLayout = owner
    ? layout
    : {
        ...layout,
        placements: layout.placements.map((part): Placement => {
          const id = part.value.fieldId;
          return id !== undefined && !layout.separate.has(id) ? { ...part, place: "out" } : part;
        }),
      };

  const sources: Sources = new Map();
  for (const { id, owner: plugin, value } of arranged.placements) {
    const origin = value.fieldId !== undefined ? templates.get(value.fieldId) : undefined;
    sources.set(id, {
      label: origin?.tags.join(" · ") ?? lookup(extensionNodeId(plugin))?.text ?? plugin,
      here: origin?.here ?? true,
    });
  }
  return { field, owner, layout: arranged, form, ownPlace, sources };
}

export default function LayoutEditor({ nodeId, onClose }: { nodeId: string; onClose: () => void }) {
  const { controls, empty, pageRows } = useExamples(nodeId);
  const { field, owner, layout, form, ownPlace, sources } = useLayout(nodeId, pageRows);

  const [phone, setPhone] = useState(() => window.innerWidth < 640);
  const [slots, setSlots] = useState<boolean | null>(null);
  const withSlots = slots ?? (field || empty);
  const undo = useLayoutUndo();
  const [message, say] = useState("");
  const [moved, announce] = useState("");

  const move: Move = (part, place, before) => {
    const active = document.activeElement;
    const movingWithKeys = active?.getAttribute("data-row-part") === part.id;
    const origin = active?.closest("[data-row-line]") ?? document;

    announce("");
    if (!fits(part.value, place)) {
      say(
        part.value.label +
          " fits in " +
          part.value.places.map((key) => places[key]).join(", ") +
          ".",
      );
      return;
    }
    say("");
    if (part.place === place) {
      const here = layout.placements.filter((p) => p.place === place);
      if (
        before === undefined ||
        here[here.findIndex((p) => p.id === part.id) + 1]?.id === (before ?? undefined)
      )
        return;
    }
    void placePart(layout.target, part, {
      place,
      rank: rankAt(layout.placements, part.id, place, before ?? undefined),
    }).then(() => {
      if (!movingWithKeys) return;
      announce(part.value.label + " moved to " + places[place] + ".");
      requestAnimationFrame(() => {
        const selector = '[data-row-part="' + CSS.escape(part.id) + '"]';
        (
          origin.querySelector<HTMLElement>(selector) ??
          document.querySelector<HTMLElement>(selector)
        )?.focus();
      });
    });
  };

  const title = owner ? (field ? "Field layout · " : "Rows tagged ") + owner.text : "Row layout";
  return (
    <section
      aria-label={title}
      ref={controls}
      data-arrange=""
      data-width={phone ? "phone" : "desktop"}
      className="peer contents"
    >
      <div className="sticky top-0 z-20 flex flex-wrap items-center gap-2 bg-background py-2">
        <Segmented
          label="View"
          options={[
            { id: "page", label: "On the page" },
            { id: "slots", label: "With slots" },
          ]}
          value={withSlots ? "slots" : "page"}
          onChange={(view) => setSlots(view === "slots")}
        />
        <Segmented
          label="Width"
          // A phone shows its own width.
          className="hidden sm:flex"
          options={[
            { id: "desktop", label: "Desktop" },
            { id: "phone", label: "Phone" },
          ]}
          value={phone ? "phone" : "desktop"}
          onChange={(width) => setPhone(width === "phone")}
        />
        <span className="min-w-0 flex-1 truncate text-meta text-muted-foreground max-sm:order-first max-sm:basis-full">
          {title}
        </span>
        <Button className="ml-auto" disabled={!undo} onClick={undo}>
          Undo
        </Button>
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      </div>
      {field ? (
        <FieldChoice nodeId={nodeId} form={form} ownPlace={ownPlace} />
      ) : (
        owner && <TagColor tag={owner} />
      )}
      <p role="status" className="mb-2 min-h-5 text-meta text-muted-foreground">
        {message ||
          (empty
            ? "No row on this page shows this layout."
            : withSlots
              ? field
                ? "Drag the parts around the value."
                : "Drag parts here or on the rows. Press a slot’s name for its options."
              : "Take any part of any row and put it somewhere else. Press it for its options.")}
        <span className="sr-only">{moved}</span>
      </p>
      <LayoutParts
        key={form}
        sources={sources}
        field={field}
        layout={layout}
        withSlots={withSlots}
        onMove={move}
        say={say}
      />
    </section>
  );
}
