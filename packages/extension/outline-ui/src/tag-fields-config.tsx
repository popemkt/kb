import { createElement, useMemo, useRef, useState } from "react";
import {
  AddLine,
  browserHost,
  cn,
  FieldRow,
  fieldsSectionProps,
  type Follow,
  IconButton,
  Reveal,
  PickerList,
  pickerRows,
  resolveFieldTypeById,
  type SchemaIndex,
  schemaOf,
  useFieldEditor,
  useFollow,
  useGraphRead,
  usePageGraph,
  usePickerKeys,
} from "@kb/ui-sdk";
import { SectionHeading } from "./section-heading";
import { SECTION_FIELDS } from "./section-lines";
import { MakeHolder, type SectionFieldsProps, type SectionHolder } from "./section-host";
import { CaretDownIcon, CaretUpIcon, TrashIcon, XIcon } from "@phosphor-icons/react";
import { isShipped, SYSTEM_IDS } from "@kb/model";
import { useSlotKind } from "./slot-kind";
import {
  movedTemplate,
  resolveTagFields,
  type TagFieldRef,
  type TemplateField,
} from "./tag-fields";

export interface TagFieldsConfigViewProps {
  /** Fields this tag templates onto its members, in `sys.f.fields` order. */
  template: TemplateField[];
  /** Existing fields not yet on this tag, offered so names get reused. */
  suggestions: TagFieldRef[];
  /**
   * The template's fields its owner ships (`isShipped`): kept on the tag by
   * the commit, so they are marked and offer no remove. Every other field is
   * the person's, theirs to take back.
   */
  shipped: ReadonlySet<string>;
  onAdd: (name: string) => void;
  onRemove: (fieldId: string) => void;
  /**
   * Move a person's field to index `to` of the order it leaves (`movedTemplate`):
   * a move button steps it one place, a drop puts it where it lands.
   */
  onMove: (fieldId: string, to: number) => void;
  /** Carry out a follow (`useFollow`): a field's glyph opens the field. */
  onFollow: Follow;
  /** What a field's glyph is read from: its kind, as on a node that has the field (`useSlotKind`). */
  schema: SchemaIndex;
  /** Holds each field's default, where the rows under the fields add a field, too. */
  holder?: SectionHolder | undefined;
}

/**
 * A tag's field template — the `sys.f.fields` refs every member inherits.
 *
 * `mutations.addTagField` / `removeTagField` / `defineField` all existed and
 * were tested, but no component called them: i7 removed the bespoke tag config
 * panel and nothing replaced the gesture, so there was no way to add a field
 * from the UI at all — only the CLI. Tags are ordinary nodes, so this lives on
 * the tag's own page beside its other fields rather than in a special panel.
 * Every tag takes a person's fields, a system tag's too; what its owner
 * ships stays, in its place, so those rows say "shipped" where a person's
 * offer a remove and a move: a step up or down, or a drag onto another row.
 * The template's order is the order its members' field rows show in.
 *
 * Kept as a pure view with a connected wrapper below: store reads do not
 * survive `renderToStaticMarkup`, so the logic has to be testable without one.
 */
export function TagFieldsConfigView({
  template,
  suggestions,
  shipped,
  onAdd,
  onRemove,
  onMove,
  onFollow,
  schema,
  holder,
}: TagFieldsConfigViewProps) {
  const [draft, setDraft] = useState("");
  const [dragged, setDragged] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);

  function add(name: string) {
    const trimmed = name.trim();
    if (!trimmed) return;
    onAdd(trimmed);
    setDraft("");
  }

  // Adding a field is the one node picker over the fields not yet here, with
  // a create row for a name none of them has.
  const candidates = useMemo(
    () => suggestions.map((f) => ({ id: f.id, label: f.name, hint: f.hint ?? null })),
    [suggestions],
  );
  const rows = useMemo(
    () => pickerRows(candidates, { query: draft, canCreate: true, limit: 12 }),
    [candidates, draft],
  );
  const keys = usePickerKeys({
    rows,
    query: draft,
    onPick: (row) => add(row === null ? draft : row.kind === "item" ? row.label : row.name),
  });

  const fields = template.map((field, at) => (
    <TemplateFieldRow
      key={field.id}
      field={field}
      at={at}
      count={template.filter(({ from }) => from === undefined).length}
      mine={!shipped.has(field.id) && field.from === undefined}
      dragged={dragged}
      setDragged={setDragged}
      onMove={onMove}
      onRemove={onRemove}
      onFollow={onFollow}
      schema={schema}
      holder={holder}
    />
  ));
  if (holder !== undefined) return <div data-tag-fields-config="true">{fields}</div>;

  return (
    <div className="mb-4" data-tag-fields-config="true">
      <SectionHeading count={template.length}>Fields</SectionHeading>

      {template.length === 0 && (
        <p className="px-1 pb-1 text-ui text-faint-foreground" role="status">
          No fields yet — anything tagged with this gets the fields you add here.
        </p>
      )}

      {fields}

      <AddLine
        text={
          <div ref={anchorRef} className="relative">
            <input
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                setPicking(true);
              }}
              onFocus={() => setPicking(true)}
              onClick={() => setPicking(true)}
              onKeyDown={(e) => {
                // Closed, its rows are not picked from unseen.
                if (picking) keys.handleKeyDown(e);
              }}
              onBlur={() => {
                setPicking(false);
                add(draft);
              }}
              placeholder="Add field"
              aria-label="Add a field to this tag"
              className={cn(
                "block w-full bg-transparent text-foreground",
                "placeholder:text-faint-foreground outline-none",
              )}
            />
            {picking && (
              <PickerList
                placement="popover"
                anchorRef={anchorRef}
                rows={rows}
                activeIndex={keys.activeIndex}
                onHover={keys.setActiveIndex}
                onPick={(row) => add(row.kind === "item" ? row.label : row.name)}
                // A press elsewhere leaves the box, which adds what was typed.
                onDismiss={(by) => {
                  setPicking(false);
                  if (by === "escape") setDraft("");
                }}
                createLabel={(name) => `Create field "${name}"`}
                aria-label="Fields"
              />
            )}
          </div>
        }
      />
    </div>
  );
}

/** One field of the template: a person's moves and goes, a shipped one stays where it is. */
function TemplateFieldRow({
  field,
  at,
  count,
  mine,
  dragged,
  setDragged,
  onMove,
  onRemove,
  onFollow,
  schema,
  holder,
}: {
  holder: SectionHolder | undefined;
  field: TemplateField;
  at: number;
  count: number;
  mine: boolean;
  /** The field being dragged, if any. */
  dragged: string | null;
  setDragged: (fieldId: string | null) => void;
  onMove: (fieldId: string, to: number) => void;
  onRemove: (fieldId: string) => void;
  onFollow: Follow;
  schema: SchemaIndex;
}) {
  const { icon } = useSlotKind(resolveFieldTypeById(field.id, schema), field.id, schema);
  const landing = dragged !== null && dragged !== field.id;
  return (
    // A person's row drags onto another row, landing at that row's place.
    <div
      draggable={mine}
      data-tag-field={field.id}
      data-dragging={dragged === field.id ? "true" : undefined}
      className={cn(mine && "cursor-grab", dragged === field.id && "opacity-50")}
      onDragStart={(e) => {
        if (!mine) return;
        e.dataTransfer.effectAllowed = "move";
        setDragged(field.id);
      }}
      onDragEnd={() => setDragged(null)}
      onDragOver={(e) => {
        if (!landing) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
      }}
      onDrop={(e) => {
        if (dragged === null || dragged === field.id) return;
        e.preventDefault();
        onMove(dragged, at);
        setDragged(null);
      }}
    >
      {/* The row's glyph opens the field (FieldRow), where it is configured. */}
      <FieldRow
        depth={-1}
        icon={icon}
        label={field.name}
        state={field.state}
        fieldId={field.id}
        onFollow={onFollow}
      >
        {/* As tall as the field's name, so what it holds is on the name's middle. */}
        <div className="flex min-h-6 min-w-0 flex-1 items-start justify-end [&>:last-child]:min-h-6 [&>:last-child]:items-center">
          {holder && <FieldDefault field={field} holder={holder} />}
          {mine ? (
            <Reveal by="field" touch="rest">
              {at > 0 && (
                <IconButton
                  label={`Move ${field.name} up`}
                  title={`Move ${field.name} up`}
                  icon={CaretUpIcon}
                  onClick={() => onMove(field.id, at - 1)}
                />
              )}
              {at < count - 1 && (
                <IconButton
                  label={`Move ${field.name} down`}
                  title={`Move ${field.name} down`}
                  icon={CaretDownIcon}
                  onClick={() => onMove(field.id, at + 1)}
                />
              )}
              <IconButton
                label={`Remove field ${field.name} from this tag`}
                title={`Remove ${field.name} from this tag`}
                icon={holder ? TrashIcon : XIcon}
                onClick={() => onRemove(field.id)}
              />
            </Reveal>
          ) : (
            <span
              className="text-meta text-faint-foreground"
              title={
                field.from === undefined
                  ? "Its owner ships this field with the tag, so it stays in its place"
                  : `This field comes from #${field.from}`
              }
              data-field-shipped="true"
            >
              {field.from === undefined ? "shipped" : `#${field.from}`}
            </span>
          )}
        </div>
      </FieldRow>
    </div>
  );
}

/** What a new node starts with in `field`: the value `holder` holds of it. */
function FieldDefault({ field, holder }: { field: TagFieldRef; holder: SectionHolder }) {
  const context = useGraphRead();
  const editor = createElement(useFieldEditor(), {
    nodeId: holder.id,
    fieldId: field.id,
    label: field.name,
    values: context.schema.get(holder.id)?.props[field.id] ?? [],
    context,
    instanceKey: holder.instanceKey,
    valueOnly: true,
  });
  return <div className="min-w-0 flex-1">{editor}</div>;
}

/** The tag's fields, each with its default where `holder` holds them (`SectionHolder`). */
export function TagFieldsConfig({ nodeId: tagId, holder }: SectionFieldsProps) {
  const schema = usePageGraph(schemaOf);
  const follow = useFollow();

  const { template, suggestions, all } = useMemo(
    () => resolveTagFields(schema, tagId, holder !== undefined),
    [schema, tagId, holder],
  );
  const shipped = useMemo(
    () => new Set(template.flatMap((field) => (isShipped(tagId, field.id) ? [field.id] : []))),
    [template, tagId],
  );

  const view = (
    <TagFieldsConfigView
      holder={holder}
      template={template}
      suggestions={suggestions}
      shipped={shipped}
      schema={schema}
      onFollow={follow}
      onRemove={(fieldId) => void browserHost().writes.removeTagField(tagId, fieldId)}
      onMove={(fieldId, to) => {
        const order = movedTemplate(
          template.flatMap(({ id, from }) => (from === undefined ? [id] : [])),
          fieldId,
          to,
        );
        void browserHost().writes.replaceField(
          tagId,
          SYSTEM_IDS.fieldsField,
          order.map((id) => ({ t: "ref", v: id })),
        );
      }}
      onAdd={(name) => {
        void (async () => {
          // Reuse an existing field with this name rather than minting a
          // duplicate; two fields called "status" would silently split every
          // query written against them.
          const existing = all.find((f) => f.name.toLowerCase() === name.toLowerCase());
          const fieldId = existing?.id ?? (await browserHost().writes.defineField(name));
          if (fieldId === null) return;
          if (!template.some((f) => f.id === fieldId)) {
            await browserHost().writes.addTagField(tagId, fieldId);
          }
        })();
      }}
    />
  );
  if (holder === undefined) return view;
  return (
    <MakeHolder.Provider value={holder.make}>
      <div {...fieldsSectionProps(holder.id, holder.instanceKey)} {...{ [SECTION_FIELDS]: "true" }}>
        {view}
      </div>
    </MakeHolder.Provider>
  );
}
