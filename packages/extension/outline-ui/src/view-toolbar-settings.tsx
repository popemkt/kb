/**
 * The settings of a frame's view, each a button of the view toolbar that opens
 * its choices. Which are drawn is the view's to say: a setting is there when
 * the view's params declare it, as the frame's row walk sorts, groups and
 * pages by the same declaration (`frameRows`). Each pick writes the frame's
 * view node through the page's writes.
 */
import { type ReactNode, useMemo } from "react";
import {
  ArrowDownIcon,
  ArrowsDownUpIcon,
  ArrowUpIcon,
  CalculatorIcon,
  CalendarBlankIcon,
  ListChecksIcon,
  EyeSlashIcon,
  FunnelIcon,
  type Icon,
  ListNumbersIcon,
  StackIcon,
  XIcon,
} from "@phosphor-icons/react";
import { SYSTEM_IDS, fieldTypeOf } from "@kb/model";
import {
  CALCULATION_LABELS,
  calculationSetting,
  DEFAULT_VIEW_CONFIG,
  type FrameViewParams,
  serializeViewFilter,
  type ViewFilter,
} from "@kb/views";
import {
  browserHost,
  frameOffer,
  ChoiceMenu,
  type ChoiceMenuProps,
  cn,
  RefName,
  refNameIn,
  refLookOf,
  refStateIn,
  type PickerCandidate,
  usePageGraph,
  useRowTab,
} from "@kb/ui-sdk";
import { outlineNodes } from "./outline.store";
import { TOOLBAR_BUTTON } from "./view-toolbar-shown";
import {
  defaultDisplay,
  frameColumns,
  frameFieldCandidates,
  frameFieldValues,
  groupFieldSetting,
  heldFieldCandidates,
  NO_FIELD,
  pageSizeOptions,
} from "./view-settings-fields";

/** The frame a bar stands over, and the rows it shows when they are not its children. */
export interface ToolbarFrame {
  readonly frameId: string;
  readonly rowIds?: readonly string[] | undefined;
}

const nameOf = (id: string): string => refNameIn(browserHost().schema(), id);

/** The fields the frame's rows may be sorted, grouped and filtered by unless `read` says otherwise, read again as the graph changes. */
function useFields(
  { frameId, rowIds }: ToolbarFrame,
  read: typeof frameFieldCandidates = heldFieldCandidates,
): PickerCandidate[] {
  const generation = usePageGraph((s) => s.index?.generation ?? 0);
  return useMemo(
    () => read(frameId, outlineNodes(), browserHost().schema(), rowIds),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- generation is the reactive invalidation key: the body reads the store imperatively, so generation drives recomputation
    [frameId, rowIds, read, generation],
  );
}

/** A setting's button: its icon, tinted while it is set. */
function SettingButton({
  icon: Glyph,
  on,
  ...menu
}: Omit<ChoiceMenuProps, "children" | "className"> & {
  readonly icon: Icon;
  readonly on: boolean;
}) {
  return (
    <ChoiceMenu {...menu} className={cn(TOOLBAR_BUTTON, on && "text-primary hover:text-primary")}>
      <Glyph size={14} weight={on ? "bold" : "regular"} aria-hidden />
    </ChoiceMenu>
  );
}

/** Each pick is a press on that field's table header: ascending, descending, off. */
function SortSetting({ frame, sort }: { frame: ToolbarFrame; sort: FrameViewParams["sort"] & {} }) {
  const fields = useFields(frame);
  const first = sort[0];
  return (
    <SettingButton
      icon={
        first === undefined ? ArrowsDownUpIcon : first.dir === "asc" ? ArrowUpIcon : ArrowDownIcon
      }
      on={first !== undefined}
      label={
        first === undefined ? "Sort" : `Sort: ${sort.map((s) => nameOf(s.fieldId)).join(", ")}`
      }
      stepOf={() => ({
        items: fields.map((field) => {
          const spec = sort.find((s) => s.fieldId === field.id);
          return spec === undefined ? field : { ...field, note: spec.dir === "asc" ? "↑" : "↓" };
        }),
        chosen: sort.map((s) => s.fieldId),
      })}
      onPick={(id) => {
        void browserHost().writes.toggleViewSort(frame.frameId, id);
        return "stay";
      }}
    />
  );
}

/** One of the rows' fields, or none: what groups them, or what dates them. */
function FieldSetting({
  icon,
  label,
  fields,
  chosen,
  onPick,
}: {
  icon: Icon;
  label: string;
  fields: readonly PickerCandidate[];
  chosen: string | null;
  onPick: (id: string) => void;
}) {
  return (
    <SettingButton
      icon={icon}
      on={chosen !== null}
      label={chosen === null ? label : `${label}: ${nameOf(chosen)}`}
      stepOf={() => ({ items: groupFieldSetting.choices(fields), chosen: [chosen ?? NO_FIELD] })}
      onPick={(id) => {
        onPick(id);
        return "close";
      }}
    />
  );
}

function GroupSetting({ frame, chosen }: { frame: ToolbarFrame; chosen: string | null }) {
  return (
    <FieldSetting
      icon={StackIcon}
      label="Group"
      fields={useFields(frame)}
      chosen={chosen}
      onPick={(id) => void groupFieldSetting.write(frame.frameId, id)}
    />
  );
}

function DateSetting({ frame, chosen }: { frame: ToolbarFrame; chosen: string | null }) {
  const schema = browserHost().schema();
  const fields = useFields(frame).filter(
    (field) => fieldTypeOf(schema.get(field.id)?.props, (id) => schema.get(id)) === "date",
  );
  return (
    <FieldSetting
      icon={CalendarBlankIcon}
      label="Date"
      fields={fields}
      chosen={chosen}
      onPick={(id) =>
        void browserHost().writes.setFrameSetting(
          frame.frameId,
          "dateFieldId",
          id === NO_FIELD ? null : id,
        )
      }
    />
  );
}

/** The fields the frame is shown with by itself: a view node that names none. */
const OWN_FIELDS = "\u0000default";

/**
 * The fields a row is shown with, each switched on or off. A view node that
 * names none shows those the frame's default view names, else those the rows'
 * tags declare, so the last one shown cannot be switched off: naming none
 * would bring them back. That is what "Default" does, offered while the view
 * node names others.
 */
function FieldsSetting({ frame, display }: { frame: ToolbarFrame; display: readonly string[] }) {
  const fields = useFields(frame, frameFieldCandidates);
  const schema = browserHost().schema();
  const chosen = display.join() !== defaultDisplay(frame.frameId, schema).join();
  const shown = frameColumns(
    frame.frameId,
    outlineNodes(),
    schema,
    { display: [...display] },
    frame.rowIds,
  ).map((c) => c.fieldId);
  // A field the view names and does not draw now (its node hides it) is kept.
  const named = display.length > 0 ? [...display] : shown;
  return (
    <SettingButton
      icon={ListChecksIcon}
      on={chosen}
      label="Fields"
      stepOf={() => ({
        items: [...(chosen ? [{ id: OWN_FIELDS, label: "Default" }] : []), ...fields],
        chosen: shown,
      })}
      onPick={(id) => {
        const next =
          id === OWN_FIELDS
            ? []
            : shown.includes(id)
              ? named.filter((field) => field !== id)
              : [...named, id];
        if (id === OWN_FIELDS || next.length > 0) {
          void browserHost().writes.setFrameSetting(frame.frameId, "display", next);
        }
        return "stay";
      }}
    />
  );
}

/** Each column's calculation: the column, then one its field's type offers. */
function CalcSetting({
  frame,
  calc,
  display,
}: {
  frame: ToolbarFrame;
  calc: FrameViewParams["calc"] & {};
  display: readonly string[];
}) {
  const schema = browserHost().schema();
  return (
    <SettingButton
      icon={CalculatorIcon}
      on={Object.keys(calc).length > 0}
      label="Calculate"
      stepOf={(fieldId) => {
        if (fieldId === null) {
          const columns = frameColumns(
            frame.frameId,
            outlineNodes(),
            schema,
            { display: [...display] },
            frame.rowIds,
          );
          return {
            items: columns.map(({ fieldId: id, label }) => {
              const held = calc[id];
              return held === undefined
                ? { id, label }
                : { id, label, note: CALCULATION_LABELS[held] };
            }),
          };
        }
        const type = fieldTypeOf(schema.get(fieldId)?.props, (id) => schema.get(id));
        return {
          items: calculationSetting.choices(type),
          chosen: [calculationSetting.chosen(calc[fieldId])],
        };
      }}
      onPick={(id, fieldId) => {
        if (fieldId === null) return { step: id };
        void browserHost().writes.setFrameSetting(
          frame.frameId,
          "calc",
          calculationSetting.picked(calc, fieldId, id),
        );
        return "close";
      }}
    />
  );
}

/** Whether a grouped view leaves out the groups no row falls in: a press switches it. */
function EmptyGroupsSetting({ frame, hidden }: { frame: ToolbarFrame; hidden: boolean }) {
  return (
    <button
      type="button"
      tabIndex={useRowTab()}
      className={cn(TOOLBAR_BUTTON, hidden && "text-primary hover:text-primary")}
      title="Hide empty groups"
      aria-label="Hide empty groups"
      aria-pressed={hidden}
      onClick={() => void browserHost().writes.setFrameSetting(frame.frameId, "hideEmpty", !hidden)}
    >
      <EyeSlashIcon size={14} weight={hidden ? "bold" : "regular"} aria-hidden />
    </button>
  );
}

/** How many rows a page shows before "show more". */
function PageSizeSetting({ frame, pagesize }: { frame: ToolbarFrame; pagesize: number }) {
  return (
    <SettingButton
      icon={ListNumbersIcon}
      on={pagesize !== DEFAULT_VIEW_CONFIG.pagesize}
      label={`${pagesize} rows a page`}
      stepOf={() => ({
        items: pageSizeOptions(pagesize).map((size) => ({ id: String(size), label: `${size}` })),
        chosen: [String(pagesize)],
      })}
      onPick={(id) => {
        void browserHost().writes.setFrameSetting(frame.frameId, "pagesize", Number(id));
        return "close";
      }}
    />
  );
}

/** The choice that looks for the words typed in a row's text and fields. Never a node id. */
const ANYWHERE = "\u0000anywhere";

/** One piece of what a filter says: a node it names (`id`), or words of its own. */
interface FilterPiece {
  readonly words: string;
  readonly id?: string;
}

/**
 * What a filter says, in pieces. Its value is stored as text, a node's id or
 * words, and is told apart as a token's target is (`mentionReading`).
 */
function filterPieces(filter: ViewFilter): readonly FilterPiece[] {
  if (filter.kind === "anywhere-contains") return [{ words: `“${filter.text}”` }];
  const named = (id: string): FilterPiece => ({ words: nameOf(id), id });
  const { v } = filter.values[0];
  const { state } = refLookOf(browserHost().schema()).read({ id: v, label: undefined });
  return [named(filter.field), { words: ": " }, state === "words" ? { words: v } : named(v)];
}

/**
 * The menu that says a filter: a field, then one of the values its rows hold;
 * or any words, looked for anywhere in a row. Over a filter `held`, it is
 * said again: its field's values, or its words.
 */
function filterMenu(
  frame: ToolbarFrame,
  fields: readonly PickerCandidate[],
  filters: readonly ViewFilter[],
  held: ViewFilter | null,
): Pick<ChoiceMenuProps, "stepOf" | "from" | "onPick"> {
  const write = (filter: ViewFilter) => {
    const text = serializeViewFilter(filter);
    const others = filters.filter((f) => f !== held && serializeViewFilter(f) !== text);
    // Said again, it keeps its place among the others.
    const at = held === null ? others.length : filters.indexOf(held);
    void browserHost().writes.setFrameSetting(
      frame.frameId,
      "filters",
      others.toSpliced(at, 0, filter),
    );
  };
  return {
    from: held?.kind === "field-is" ? held.field : null,
    stepOf: (field, query) => {
      if (field !== null) {
        const values = frameFieldValues(field, outlineNodes(), browserHost().schema(), frame);
        return {
          items: values,
          chosen: filters.flatMap((f) =>
            f.kind === "field-is" && f.field === field ? [f.values[0].v] : [],
          ),
        };
      }
      const words = query.trim();
      return {
        typed: true,
        items: [
          ...(words === "" ? [] : [{ id: ANYWHERE, label: `“${words}”`, takesQuery: true }]),
          ...fields,
        ],
      };
    },
    onPick: (id, field, query) => {
      if (id === ANYWHERE) {
        write({ kind: "anywhere-contains", text: query.trim(), exactCase: false });
        return "close";
      }
      if (field === null) return { step: id };
      write({ kind: "field-is", field, values: [{ t: "label", v: id }] });
      return "close";
    },
  };
}

/** The view's filters: the funnel that adds one, then each as a pill that says it, is said again, or goes. */
function FilterSetting({
  frame,
  filters,
}: {
  frame: ToolbarFrame;
  filters: readonly ViewFilter[];
}) {
  const fields = useFields(frame);
  const tab = useRowTab();
  return (
    <>
      <SettingButton
        icon={FunnelIcon}
        on={filters.length > 0}
        label="Filter"
        {...filterMenu(frame, fields, filters, null)}
      />
      {filters.map((filter) => {
        const said = filterPieces(filter);
        const words = said.map((piece) => piece.words).join("");
        return (
          <span
            key={serializeViewFilter(filter)}
            className="group/chip inline-flex h-5 max-w-60 items-center rounded-full bg-primary/10 text-meta text-primary"
            data-view-filter={serializeViewFilter(filter)}
          >
            <ChoiceMenu
              label={words}
              className="min-w-0 cursor-pointer truncate rounded-l-full py-px pl-2 hover:underline pointer-coarse:min-w-11"
              {...filterMenu(frame, fields, filters, filter)}
            >
              {said.map((piece) =>
                piece.id === undefined ? (
                  piece.words
                ) : (
                  <RefName
                    key={piece.id}
                    name={piece.words}
                    state={refStateIn(browserHost().schema(), piece.id)}
                  />
                ),
              )}
            </ChoiceMenu>
            <button
              type="button"
              className="flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-full opacity-60 hover:opacity-100 pointer-coarse:w-11"
              tabIndex={tab}
              title="Remove filter"
              aria-label={`Remove filter ${words}`}
              onClick={() =>
                void browserHost().writes.setFrameSetting(
                  frame.frameId,
                  "filters",
                  filters.filter((f) => f !== filter),
                )
              }
            >
              <XIcon size={9} weight="bold" aria-hidden />
            </button>
          </span>
        );
      })}
    </>
  );
}

/** The settings `params` declares, in the order they are reached for. */
export function ViewToolbarSettings({
  frame,
  params,
}: {
  frame: ToolbarFrame;
  params: FrameViewParams;
}): ReactNode {
  const writable = (field: string) => frameOffer(frame.frameId, field) === true;
  const { sort, groupFieldId, hideEmpty, dateFieldId, display, calc, pagesize, filters } = params;
  return (
    <>
      {dateFieldId === undefined || !writable(SYSTEM_IDS.viewDateField) ? null : (
        <DateSetting frame={frame} chosen={dateFieldId} />
      )}
      {groupFieldId === undefined || !writable(SYSTEM_IDS.viewGroupField) ? null : (
        <GroupSetting frame={frame} chosen={groupFieldId} />
      )}
      {hideEmpty === undefined || !writable(SYSTEM_IDS.viewHideEmptyField) ? null : (
        <EmptyGroupsSetting frame={frame} hidden={hideEmpty} />
      )}
      {sort === undefined || !writable(SYSTEM_IDS.viewSortField) ? null : (
        <SortSetting frame={frame} sort={sort} />
      )}
      {display === undefined || !writable(SYSTEM_IDS.viewDisplayField) ? null : (
        <FieldsSetting frame={frame} display={display} />
      )}
      {calc === undefined || !writable(SYSTEM_IDS.viewCalcField) ? null : (
        <CalcSetting frame={frame} calc={calc} display={display ?? []} />
      )}
      {pagesize === undefined || !writable(SYSTEM_IDS.viewPagesizeField) ? null : (
        <PageSizeSetting frame={frame} pagesize={pagesize} />
      )}
      {writable(SYSTEM_IDS.viewFilterField) && <FilterSetting frame={frame} filters={filters} />}
    </>
  );
}
