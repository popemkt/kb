import {
  extensionNodeId,
  nodesOfKind,
  refValuesOf,
  tagAncestors,
  templateFieldsOf,
  SYSTEM_IDS,
} from "@kb/model";
import {
  anchorAt,
  browserHost,
  Button,
  cn,
  isSpent,
  MENU_SURFACE,
  Segmented,
  tagColorOf,
  tagPalette,
  useAnchoredPosition,
  useContributions,
  useDismiss,
  useFieldWrite,
  useGraphRead,
  type SchemaIndex,
} from "@kb/ui-sdk";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { instantFormat } from "./date-display";
import { fieldLayout, type Form } from "./field-drawing";
import { Dock } from "./layout-dock";
import { useDrag } from "./layout-drag";
import { DragLabel, ExampleRow, Part } from "./layout-example";
import { Glide } from "./layout-glide";
import { FieldShow, PartOptions, SlotOptions } from "./layout-options";
import { Scope } from "./layout-scope";
import { useUndoRedoKeymap } from "./outline-host";
import {
  destinations,
  differ,
  fieldPlace,
  lastChange,
  layoutFields,
  moveIn,
  option as refOption,
  placeBeside,
  type Destination,
  type Example,
  type Place,
  type Placement,
  type PlacementChange,
  type RowLayout,
} from "./row-layout";
import { layoutWrites, pressed } from "./row-layout-session";
import { resetLayout, saveMoves } from "./row-layout-write";
import { RowPartPoint, rowLayout } from "./row-plan";
import { TagNames, type Source } from "./tag-names";

const { places } = layoutFields;

/** What is open: a part or a place's name, by the selector it is found with. */
interface Selection {
  readonly at: string;
  /** Opened from the keyboard, so the options are where it goes on. */
  readonly byKeys: boolean;
}
const partAt = (id: string) => '[data-row-part="' + CSS.escape(id) + '"]';
const slotAt = (place: Place) => '[data-slot="' + place + '"]';

type Move = (part: Placement, to: Destination, before?: string | null) => Promise<void> | undefined;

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
    <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-ui">
      <FieldShow id={nodeId} />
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

/** The tags that offer each field. A field offered twice is one part, found under both. */
function fieldSources(schema: SchemaIndex) {
  const sources = new Map<string, string[]>();
  for (const tag of nodesOfKind(schema, SYSTEM_IDS.tag)) {
    for (const id of refValuesOf(tag, SYSTEM_IDS.fieldsField))
      sources.set(id, [...(sources.get(id) ?? []), tag.id]);
  }
  return sources;
}

/** A field that still travels with Fields has no place of its own yet, so the
 * list offers it. Only what is drawn says so: its owner has it with Fields. */
function apart(layout: RowLayout): RowLayout {
  return {
    ...layout,
    placements: layout.placements.map((part) => (part.grouped ? { ...part, place: "out" } : part)),
  };
}

export interface Arrangement {
  /** What the example row shows, with the change in the hand. */
  readonly arrange: (changes?: readonly PlacementChange[]) => RowLayout;
  /** The layout of each tag that is ticked, or the one every row has. */
  readonly owners: readonly RowLayout[];
  readonly sourceOf: (part: Placement) => Source;
  readonly example: Example;
}

function useArrangement(field: string | undefined, tags: readonly string[]) {
  const { schema } = useGraphRead();
  const entries = useContributions(RowPartPoint);
  return useMemo(() => {
    const lookup = (id: string) => schema.get(id);
    const ownPlace = fieldPlace(field === undefined ? undefined : lookup(field));
    const everyRow = rowLayout(entries, lookup, []);
    const inherited = everyRow.placements.find((p) => p.value.members)?.place;
    const form: Form = ["after", "right", "under"].includes(ownPlace ?? inherited ?? "below")
      ? "row"
      : "line";
    const templates = fieldSources(schema);
    const ancestors = tags.map((tag) => tagAncestors(tag, lookup));
    const all = [...new Set(ancestors.flat())];
    const offered = tags.length > 0 ? templateFieldsOf(all, lookup) : [...templates.keys()];
    const resolve = (changes?: readonly PlacementChange[]): RowLayout =>
      field === undefined
        ? rowLayout(entries, lookup, all, offered, changes)
        : fieldLayout(field, form, lookup, changes);
    const arrange = (changes?: readonly PlacementChange[]) => apart(resolve(changes));
    const owners =
      tags.length > 0 ? ancestors.map((own) => rowLayout(entries, lookup, own)) : [resolve()];
    const palette = tagPalette(browserHost().wireNodes());
    const example: Example = {
      name: field === undefined ? "" : (lookup(field)?.text ?? ""),
      tags: tags.map((id) => ({
        id,
        name: lookup(id)?.text ?? id,
        state: "live",
        color: tagColorOf(id, palette),
      })),
      fields: [],
    };
    const sourceOf = ({ owner, value: { fieldId } }: Placement): Source => {
      const from = (fieldId === undefined ? undefined : templates.get(fieldId)) ?? [];
      if (from.length === 0)
        return { text: lookup(extensionNodeId(owner))?.text ?? owner, tags: from };
      return { text: from.map((id) => "#" + (lookup(id)?.text ?? id)).join(" · "), tags: from };
    };
    return { arrange, owners, example, sourceOf, form, ownPlace };
  }, [schema, entries, field, tags]);
}

/** The options of what is pressed, beside it. */
function OptionsPanel({
  selected: { at, byKeys },
  close,
  children,
}: {
  readonly selected: Selection;
  readonly close: () => void;
  readonly children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const anchor = useMemo(
    () => anchorAt(() => document.querySelector<HTMLElement>("[data-arrange] " + at)),
    [at],
  );
  const position = useAnchoredPosition(anchor, panel, true);
  useDismiss(true, { inside: [panel], trigger: anchor }, close);
  useLayoutEffect(() => {
    if (byKeys) panel.current?.querySelector<HTMLElement>("button:not(:disabled), select")?.focus();
  }, [byKeys]);
  return (
    <div
      data-layout-options=""
      ref={panel}
      style={position}
      className={cn(MENU_SURFACE, "flex w-66 max-w-full flex-col gap-2 overflow-y-auto p-3")}
    >
      {children}
    </div>
  );
}

/** The example row, what is off it, and the options of what is pressed in either. */
export function LayoutParts({
  field,
  every,
  arrange,
  owners,
  sourceOf,
  example,
  onMove,
}: Arrangement & {
  readonly field: boolean;
  readonly every: boolean;
  readonly onMove: Move;
}) {
  const [selected, select] = useState<Selection | null>(null);
  const saved = useMemo(() => arrange(), [arrange]);
  const move: Move = (part, place, before) => {
    select(null);
    return onMove(part, place, before);
  };
  const { editor, drag, changes } = useDrag({ layout: saved, owners }, move);
  const layout = useMemo(() => (changes ? arrange(changes) : saved), [arrange, changes, saved]);
  /** Pressing what is open already closes it. */
  const choose = (at: string, byKeys = false) =>
    select(selected?.at === at ? null : { at, byKeys });

  const names = layout.placements.flatMap(({ grouped, value }) =>
    grouped && value.fieldId !== undefined && !every ? value.label : [],
  );
  const faceOf = ({ value: { sample, icon: Icon, label } }: Placement): ReactNode =>
    sample?.({ ...example, fields: names }) ?? (Icon ? <Icon size={14} /> : label);
  const draw = (part: Placement, source?: Source, behind?: boolean) => (
    <Part
      key={part.id}
      part={part}
      face={faceOf(part)}
      source={source}
      behind={behind}
      lifted={drag?.part.id === part.id}
      different={
        !field &&
        !every &&
        owners.some(({ placements }) =>
          placements.some((p) => p.id === part.id && p.rule !== undefined),
        )
      }
      selected={selected?.at === partAt(part.id)}
      choose={(byKeys) => choose(partAt(part.id), byKeys)}
      onKeyDown={(event: KeyboardEvent) => {
        const step = { ArrowLeft: -1, ArrowRight: 1 } as const;
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const next = placeBeside(part, step[event.key]);
        if (next) void move(part, next, null);
      }}
    />
  );
  // A part in the hand has no options. They come back if it is put down where it was.
  const open = drag ? null : selected;
  const part = layout.placements.find(({ id }) => open?.at === partAt(id));
  const place = destinations.find((to): to is Place => to !== "out" && open?.at === slotAt(to));
  return (
    <div ref={editor}>
      <ExampleRow
        field={field}
        layout={layout}
        color={example.tags[0]?.color ?? ""}
        chosen={place}
        choose={(to) => choose(slotAt(to))}
        drag={drag}
        draw={(entry, behind) => draw(entry, undefined, behind)}
      />
      {/* What is off the row stays as it was during a drag, so the list keeps its size. */}
      <Dock
        layout={drag ? saved : layout}
        sourceOf={sourceOf}
        every={every}
        field={field}
        draw={draw}
        drag={drag}
      />
      {drag && <DragLabel drag={drag} />}
      {open && (part || place) && (
        <OptionsPanel key={open.at} selected={open} close={() => select(null)}>
          {place && <SlotOptions layout={layout} owners={owners} place={place} />}
          {part && (
            <PartOptions
              layout={layout}
              owners={owners}
              field={field}
              part={part}
              source={sourceOf(part)}
              move={(entry, to, before) => void move(entry, to, before)}
              openSlot={(to) => choose(slotAt(to))}
            />
          )}
        </OptionsPanel>
      )}
      <Glide layout={layout} />
    </div>
  );
}

function EditorBar({
  field,
  tags,
  targets,
  phone,
  setPhone,
  announce,
  onClose,
}: {
  readonly field: string | undefined;
  readonly tags: readonly string[];
  readonly targets: readonly string[];
  readonly phone: boolean;
  readonly setPhone: (phone: boolean) => void;
  readonly announce: (text: string) => void;
  readonly onClose: () => void;
}) {
  const { schema } = useGraphRead();
  const undo = useLayoutUndo();
  const undoButton = useRef<HTMLButtonElement>(null);
  const changed = lastChange(targets, (id) => schema.get(id));
  const reset = async () => {
    if ((await resetLayout(targets)) === null) return;
    announce("Layout reset.");
    undoButton.current?.focus();
  };
  return (
    <div className="flex flex-wrap items-center gap-2 py-2">
      <Scope field={field} tags={tags} />
      <time
        dateTime={changed}
        className="min-w-0 flex-1 truncate text-right text-meta text-muted-foreground max-sm:hidden"
      >
        {changed !== undefined && "Last changed " + instantFormat.display(changed).label}
      </time>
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
      <div className="ml-auto flex items-center gap-2">
        {/* Its room is kept, so the page stays where it is when it comes. */}
        <Button
          variant="ghost"
          className={cn(changed === undefined && "invisible")}
          title={
            tags.length === 0 && field === undefined
              ? "Put every part back where kb has it"
              : "Let go of everything set only here"
          }
          onClick={() => void reset()}
        >
          Reset
        </Button>
        <Button ref={undoButton} disabled={!undo} onClick={undo}>
          Undo
        </Button>
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      </div>
    </div>
  );
}

export default function LayoutEditor({
  field,
  tags,
  onClose,
}: {
  readonly field: string | undefined;
  readonly tags: readonly string[];
  readonly onClose: () => void;
}) {
  const { form, ownPlace, ...arrangement } = useArrangement(field, tags);
  const { arrange, owners } = arrangement;
  const [phone, setPhone] = useState(() => window.innerWidth < 640);
  const [moved, announce] = useState("");
  const bar = useRef<HTMLElement>(null);
  // On a low window the editor scrolls away with the page, so it may start out of sight.
  useLayoutEffect(() => {
    bar.current?.scrollIntoView({ block: "nearest" });
  }, []);

  const move: Move = (part, place, before) => {
    const changes = moveIn({ layout: arrange(), owners }, part, place, before);
    if (!changes) return undefined;
    announce("");
    const withKeys = document.activeElement?.getAttribute("data-row-part") === part.id;
    const settled = async () => {
      await saveMoves(owners, changes);
      if (!withKeys) return;
      announce(part.value.label + " moved to " + places[place] + ".");
      requestAnimationFrame(() =>
        bar.current
          ?.querySelector<HTMLElement>('[data-row-part="' + CSS.escape(part.id) + '"]')
          ?.focus(),
      );
    };
    return settled();
  };

  const every = tags.length === 0;
  const says =
    field !== undefined ? (
      "Drag the parts around the value. The page below follows."
    ) : every ? (
      "Drag a part to another place. Press a part or a place’s name for its options. The page below follows."
    ) : (
      <>
        Only rows tagged <TagNames tags={tags} between=" or " /> change.{" "}
        {differ(owners)
          ? "These tags differ now. What you change becomes the same for all of them."
          : "A dot marks what differs from every row."}
      </>
    );
  return (
    <section
      ref={bar}
      aria-label={field === undefined ? "Arrange rows" : "Arrange field"}
      data-arrange=""
      onPointerDownCapture={pressed}
      onKeyDownCapture={pressed}
      data-width={phone ? "phone" : "desktop"}
      // The page follows below while the editor stays, where the window has room for both.
      className="peer z-20 bg-background pb-2 [@media(min-height:44rem)]:sticky [@media(min-height:44rem)]:top-0"
    >
      <EditorBar
        field={field}
        tags={tags}
        targets={owners.map(({ target }) => target)}
        phone={phone}
        setPhone={setPhone}
        announce={announce}
        onClose={onClose}
      />
      <div className={cn(phone && "mx-auto max-w-sm")}>
        {field !== undefined && <FieldChoice nodeId={field} form={form} ownPlace={ownPlace} />}
        <LayoutParts
          key={JSON.stringify([form, field, tags])}
          {...arrangement}
          field={field !== undefined}
          every={every}
          onMove={move}
        />
        <p role="status" className="mt-2 min-h-5 wrap-anywhere text-meta text-muted-foreground">
          {says}
          <span className="sr-only">{moved}</span>
        </p>
      </div>
    </section>
  );
}
