import { typeRefsOf, fieldShowOf, tagAncestors, tagChains, SYSTEM_IDS, firstStr } from "@kb/model";
import { useUndoRedoKeymap } from "./outline-host";
import { ColorSwatchEditor } from "./field-value";
import { useRef, useState, useSyncExternalStore, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import {
  ArrowCounterClockwiseIcon,
  DotsSixVerticalIcon,
  LockSimpleIcon,
} from "@phosphor-icons/react";
import {
  browserHost,
  Button,
  cn,
  Dialog,
  isSpent,
  projectedRowKey,
  useContributions,
  useGraphRead,
  RowTabProvider,
  useFieldWrite,
  WORKSPACE_ROOT_ID,
  type OutlineNode,
} from "@kb/ui-sdk";
import { NodeBlock } from "./node-block";
import { fieldLayout, FieldForm, type Form } from "./field-drawing";
import { NodeField } from "./fields-section";
import { RowPartPoint, rowLayout } from "./row-plan";
import {
  destinations,
  familyId,
  fieldPlace,
  option as refOption,
  fits,
  isDestination,
  onOwnLine,
  layoutFields,
  times,
  type Destination,
  type Placement,
  type Place,
  type RowLayout,
} from "./row-layout";
import { placePart, setLimit, inherit } from "./row-layout-write";

const { places } = layoutFields;
type Selection = { part: string } | { place: Place };
type Move = (part: Placement, to: Destination) => void;

function destinationAt(event: PointerEvent) {
  const cell = document
    .elementFromPoint(event.clientX, event.clientY)
    ?.closest("[data-row-destination]");
  const name = cell?.getAttribute("data-row-destination");
  return typeof name === "string" && isDestination(name) ? name : null;
}

/** A press chooses a part. A pointer that moves off it carries the same
 * choice to a place, even across the other buttons on a touch screen. */
function Part({
  part,
  selected,
  different,
  choose,
  point,
  move,
}: {
  part: Placement;
  selected: boolean;
  different: boolean;
  choose: () => void;
  point: (place: Destination | null) => void;
  move: Move;
}) {
  const start = useRef<{ x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const stop = () => {
    start.current = null;
    setDragging(false);
    point(null);
  };
  return (
    <button
      type="button"
      data-row-part={part.id}
      aria-label={part.value.label}
      title={different ? "Changed for this tag" : undefined}
      aria-pressed={selected}
      className={cn(
        "flex max-w-full touch-none select-none items-center gap-1 rounded-md border px-1.5 py-1 text-caption font-medium pointer-coarse:min-h-8",
        selected
          ? "border-primary bg-primary/10 text-primary"
          : "border-border bg-background text-foreground hover:border-foreground/30",
        dragging ? "cursor-grabbing" : "cursor-grab",
      )}
      onClick={choose}
      onKeyDown={(e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        const allowed = destinations.filter((place) => fits(part.value, place));
        const next = allowed.at(
          (allowed.indexOf(part.place) + (e.key === "ArrowLeft" ? -1 : 1)) % allowed.length,
        );
        if (next) move(part, next);
      }}
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { x: e.clientX, y: e.clientY };
      }}
      onPointerMove={(e) => {
        if (!start.current) return;
        if (!dragging && Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) < 5)
          return;
        setDragging(true);
        point(destinationAt(e));
      }}
      onPointerUp={(e) => {
        if (!start.current) return;
        const dest = destinationAt(e);
        if (dragging && dest) move(part, dest);
        stop();
      }}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
    >
      {part.value.required === true ? (
        <LockSimpleIcon size={13} />
      ) : (
        <DotsSixVerticalIcon className="shrink-0 text-faint-foreground" size={13} />
      )}
      <span className="min-w-0 truncate">{part.value.label}</span>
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

function Sample({
  field,
  layout,
  selection,
  choose,
  move,
}: {
  field: boolean;
  layout: RowLayout;
  selection: Selection;
  choose: (selection: Selection) => void;
  move: Move;
}) {
  const [over, point] = useState<Destination | null>(null);
  const zone = (place: Destination) => {
    const here = layout.placements.filter(
      (part) => part.value.fixed !== true && part.place === place,
    );
    const selected = "place" in selection && selection.place === place;
    const label = places[place];
    return (
      <div
        data-row-destination={place}
        className={cn(
          "flex min-w-0 flex-col gap-1 rounded-md border border-dashed p-1.5",
          selected || over === place ? "border-primary bg-primary/10" : "border-border",
          place === "out" && "bg-foreground/[0.03]",
        )}
      >
        {place === "out" || field ? (
          <span className="px-1 text-caption text-muted-foreground">{label}</span>
        ) : (
          <button
            type="button"
            aria-label={label + " options"}
            aria-pressed={selected}
            className="self-start whitespace-nowrap px-1 text-caption font-medium text-muted-foreground hover:text-foreground pointer-coarse:min-h-8"
            onClick={() => choose({ place })}
          >
            {label}
            {layout.limits.get(place)?.two === true && (
              <span className="ml-1 text-primary">2…</span>
            )}
          </button>
        )}
        <div className="flex flex-wrap items-center gap-1">
          {here.map((part) => (
            <Part
              key={part.id}
              part={part}
              different={!field && layout.target !== familyId && part.rule !== undefined}
              selected={"part" in selection && selection.part === part.id}
              choose={() => choose({ part: part.id })}
              point={point}
              move={move}
            />
          ))}
          {here.length === 0 && (
            <span aria-hidden className="px-2 text-faint-foreground">
              +
            </span>
          )}
        </div>
      </div>
    );
  };
  if (field)
    return (
      <div className="flex flex-col gap-2" role="group" aria-label="Sample field">
        <div className="flex flex-wrap items-center gap-2">
          {zone("before")}
          <span className="flex-1 px-2 text-center text-ui font-medium">Value</span>
          {zone("end")}
        </div>
        {zone("out")}
      </div>
    );
  return (
    <div className="flex flex-col gap-2" role="group" aria-label="Sample row">
      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4 lg:flex lg:flex-wrap lg:items-stretch">
        {zone("gutter")}
        <span
          className="flex items-center justify-center text-heading text-muted-foreground"
          aria-label="Bullet"
        >
          •
        </span>
        {zone("before")}
        <span className="flex flex-1 items-center justify-center whitespace-nowrap px-2 text-ui font-medium">
          Plan a trip
        </span>
        {zone("after")}
        {zone("right")}
        {zone("end")}
        {zone("rightGutter")}
      </div>
      <div className="grid gap-1.5 sm:grid-cols-2">
        {zone("under")}
        {zone("below")}
      </div>
      {zone("out")}
    </div>
  );
}

function Inherit({ owner, id, label }: { owner: string; id?: string | undefined; label: string }) {
  const { schema } = useGraphRead();
  if (owner === familyId || id === undefined) return null;
  return (
    <Button variant="ghost" onClick={() => void inherit(owner, id, label)}>
      {tagAncestors(owner, (key) => schema.get(key)).length > 1
        ? "Use inherited settings"
        : "Same as every row"}
    </Button>
  );
}

function FieldShow({ id, part, owner }: { id: string; part?: Placement; owner: string }) {
  const { schema } = useGraphRead();
  const field = SYSTEM_IDS.showField;
  const { readOnly } = useFieldWrite(id, field, schema);
  const show = (v: string) => fieldShowOf({ [field]: [{ t: "ref", v }] });
  const current = part?.show !== undefined ? show(part.show) : fieldShowOf(schema.get(id)?.props);
  return (
    <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Show field">
      <span className="mr-2 text-meta">Show</span>
      {schema.get(field)?.children.map((option) => {
        const active = show(option) === current;
        return (
          <Button
            key={option}
            disabled={!part && readOnly}
            variant={active ? "secondary" : "ghost"}
            aria-pressed={active}
            onClick={() => {
              if (active) return;
              if (part) void placePart(owner, part, { show: option });
              else void browserHost().writes.replaceField(id, field, [{ t: "ref", v: option }]);
            }}
          >
            {schema.get(option)?.text}
          </Button>
        );
      })}
    </div>
  );
}

function Options({
  field,
  layout,
  selection,
  move,
}: {
  field: boolean;
  layout: RowLayout;
  selection: Selection;
  move: Move;
}) {
  if ("place" in selection) {
    const { place } = selection;
    const limit = layout.limits.get(place);
    const two = limit?.two === true;
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-ui font-medium">{places[place]}</span>
        <Button
          aria-pressed={!two}
          variant={two ? "ghost" : "secondary"}
          onClick={() => two && void setLimit(layout.target, place, limit, false)}
        >
          Show all
        </Button>
        <Button
          aria-pressed={two}
          variant={two ? "secondary" : "ghost"}
          onClick={() => !two && void setLimit(layout.target, place, limit, true)}
        >
          Two, then …
        </Button>
        <Inherit owner={layout.target} id={limit?.id} label={places[place]} />
      </div>
    );
  }
  const part = layout.placements.find(({ id }) => id === selection.part);
  if (!part) return null;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1">
        <span className="mr-auto min-w-0 max-w-full truncate text-ui font-medium">
          {part.value.label}
        </span>
        {!field && <Inherit owner={layout.target} id={part.rule?.id} label={part.value.label} />}
        {!onOwnLine(part.place) &&
          times.map((when) => (
            <Button
              key={when}
              variant={part.when === when ? "secondary" : "ghost"}
              aria-pressed={part.when === when}
              onClick={() => part.when !== when && void placePart(layout.target, part, { when })}
            >
              {layoutFields.times[when]}
            </Button>
          ))}
      </div>
      <div role="group" aria-label="Move to" className="flex flex-wrap gap-1">
        {destinations
          .filter((to) => fits(part.value, to))
          .map((to) => (
            <Button
              key={to}
              variant={part.place === to ? "primary" : "secondary"}
              aria-pressed={part.place === to}
              onClick={() => move(part, to)}
            >
              {places[to]}
            </Button>
          ))}
      </div>
      {part.value.fieldId !== undefined && (
        <FieldShow id={part.value.fieldId} owner={layout.target} part={part} />
      )}
      {part.value.required === true && (
        <span className="text-caption text-muted-foreground">
          {part.value.label} always has a place.
        </span>
      )}
    </div>
  );
}

function previewRows(
  nodes: Iterable<OutlineNode>,
  accept: ((node: OutlineNode) => boolean) | null,
) {
  const rows: OutlineNode[] = [];
  const kinds = new Set<string>();
  for (const node of nodes) {
    if (
      node.id === WORKSPACE_ROOT_ID ||
      node.id.startsWith("sys.") ||
      !node.text ||
      node.props[layoutFields.part] ||
      node.props[layoutFields.limit] ||
      node.parentId === familyId
    )
      continue;
    const kind = node.tags[0]?.id ?? "plain";
    if (accept ? !accept(node) : kinds.has(kind)) continue;
    kinds.add(kind);
    rows.push(node);
    if (rows.length === 5) break;
  }
  return rows;
}

function Preview({ target, form }: { target: string; form: Form | null }) {
  const [phone, setPhone] = useState(() => window.innerWidth < 640);
  const context = useGraphRead();
  const { outline, schema } = context;
  const chains = tagChains((id) => schema.get(id));
  const rows = previewRows(
    outline.values(),
    form
      ? (node) => (node.props[target]?.length ?? 0) > 0
      : target === familyId
        ? null
        : (node) => chains.isA(node, target),
  );
  return (
    <>
      <div className="flex items-center gap-1">
        <span className="mr-auto text-label font-medium text-muted-foreground">
          Rows from this kb
        </span>
        <Button
          aria-pressed={!phone}
          variant={phone ? "ghost" : "secondary"}
          onClick={() => setPhone(false)}
        >
          Desktop
        </Button>
        <Button
          aria-pressed={phone}
          variant={phone ? "secondary" : "ghost"}
          onClick={() => setPhone(true)}
        >
          Phone
        </Button>
      </div>
      <div className="overflow-x-auto">
        <div
          data-layout-preview={phone ? "phone" : "desktop"}
          className={cn(
            "mx-auto rounded-md border border-border bg-background px-8 py-3",
            phone ? "max-w-sm" : "min-w-2xl",
          )}
          inert
        >
          {rows.map(({ id, props, text }) =>
            form ? (
              <FieldForm.Provider key={id} value={form}>
                <div className={form === "row" ? "flex items-center gap-2" : ""}>
                  <span className="kb-text">{text}</span>
                  <NodeField
                    nodeId={id}
                    fieldId={target}
                    label={schema.get(target)?.text ?? target}
                    values={props[target] ?? []}
                    context={context}
                    depth={-1}
                  />
                </div>
              </FieldForm.Provider>
            ) : (
              <NodeBlock
                key={id}
                nodeId={id}
                depth={0}
                instanceKey={projectedRowKey("row-layout", id)}
              />
            ),
          )}
          {rows.length === 0 && (
            <span className="text-meta text-muted-foreground">Add a row to see it here.</span>
          )}
        </div>
      </div>
    </>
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
          onCommit={(color) => void browserHost().writes.setTagColor(tag.id, color || null)}
        />
      </RowTabProvider>
    </div>
  );
}

function FieldChoice({
  nodeId,
  form,
  ownPlace,
  onChange,
}: {
  nodeId: string;
  form: Form;
  ownPlace: ReturnType<typeof fieldPlace>;
  onChange: () => void;
}) {
  const { schema } = useGraphRead();
  const { readOnly } = useFieldWrite(nodeId, layoutFields.place, schema);
  const setPlace = (place?: "after" | "below") =>
    browserHost().writes.replaceField(
      nodeId,
      layoutFields.place,
      place ? [refOption(layoutFields.place, place)] : [],
    );
  return (
    <>
      <FieldShow id={nodeId} owner={nodeId} />
      <div className="flex flex-wrap gap-1">
        {(["line", "row"] as const).map((mode) => (
          <Button
            key={mode}
            disabled={readOnly}
            variant={mode === form ? "secondary" : "ghost"}
            aria-pressed={mode === form}
            onClick={() => {
              const place = mode === "line" ? "below" : "after";
              if (ownPlace !== place) void setPlace(place);
              onChange();
            }}
          >
            {mode === "line" ? "On its own line" : "On the row"}
          </Button>
        ))}
        {ownPlace !== undefined && (
          <Button disabled={readOnly} variant="ghost" onClick={() => void setPlace()}>
            Same as every row
          </Button>
        )}
      </div>
    </>
  );
}

/** History entries keep their identity across undo and redo. The dialog can
 * move either way among new entries, never into either stack it found. */
function useLayoutUndo() {
  const { graph, writes } = browserHost();
  const [session] = useState(() => {
    const { undo, redo } = writes.history();
    const earlier = new Set([...undo, ...redo]);
    const available = (way: "undo" | "redo") => {
      const next = writes.history()[way].findLast((entry) => !isSpent(entry));
      return next !== undefined && !earlier.has(next);
    };
    const step = (way: "undo" | "redo") => {
      if (available(way)) void writes[way]();
    };
    return {
      canUndo: () => available("undo"),
      undo: () => step("undo"),
      redo: () => step("redo"),
    };
  });
  useUndoRedoKeymap(document, session);
  return useSyncExternalStore(graph.subscribe, session.canUndo) ? session.undo : undefined;
}

export default function LayoutEditor({ nodeId, onClose }: { nodeId: string; onClose: () => void }) {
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
  const layout = field
    ? fieldLayout(nodeId, form, lookup)
    : rowLayout(entries, lookup, owner ? tagAncestors(nodeId, lookup) : []);
  const [picked, select] = useState<Selection>(field ? { part: form + ".icon" } : { place: "end" });
  const selected =
    field && "part" in picked && !picked.part.startsWith(form + ".")
      ? { part: form + ".icon" }
      : picked;
  const undo = useLayoutUndo();
  const [message, say] = useState("");
  const [moved, announce] = useState("");
  const settings = useRef<HTMLDivElement>(null);
  const move: Move = (part, place) => {
    const movingWithKeys = document.activeElement?.getAttribute("data-row-part") === part.id;
    select({ part: part.id });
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
    if (part.place === place) return;
    void placePart(layout.target, part, { place }).then(() => {
      if (!movingWithKeys) return;
      announce(part.value.label + " moved to " + places[place] + ".");
      requestAnimationFrame(() =>
        document
          .querySelector<HTMLElement>('[data-row-part="' + CSS.escape(part.id) + '"]')
          ?.focus(),
      );
    });
  };
  return createPortal(
    <Dialog
      title={owner ? (field ? "Field layout · " : "Rows tagged ") + owner.text : "Row layout"}
      onClose={onClose}
      className="h-160 sm:max-w-5xl [&_h2]:truncate"
      actions={
        <>
          <Button
            variant="ghost"
            className="mr-auto flex items-center gap-1"
            disabled={!undo}
            onClick={undo}
          >
            <ArrowCounterClockwiseIcon size={14} />
            Undo
          </Button>
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-meta text-muted-foreground">
          Drag a part or press it to choose a place.{" "}
          {field
            ? "The value stays in the middle."
            : "Press a place’s name to limit how much it shows."}
        </p>
        {field ? (
          <FieldChoice nodeId={nodeId} form={form} ownPlace={ownPlace} onChange={() => say("")} />
        ) : (
          owner && <TagColor tag={owner} />
        )}
        <Sample
          field={field}
          layout={layout}
          selection={selected}
          choose={(choice) => {
            if ("place" in choice || !("part" in selected) || choice.part !== selected.part)
              say("");
            select(choice);
            requestAnimationFrame(() => settings.current?.scrollIntoView({ block: "nearest" }));
          }}
          move={move}
        />
        <div ref={settings} className="flex min-h-36 flex-col gap-2 border-y border-border py-3">
          <p role="status" className="min-h-5 text-meta text-destructive">
            {message}
            <span className="sr-only">{moved}</span>
          </p>
          <Options field={field} layout={layout} selection={selected} move={move} />
        </div>
        <Preview target={layout.target} form={field ? form : null} />
      </div>
    </Dialog>,
    document.body,
  );
}
