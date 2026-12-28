/**
 * The collection views: a frame's rows laid out as a node set, a table, a
 * board or a grid of cards, rather than nested as the outline nests them.
 * Each is a frame view (`frameViewKey`, `@kb/views`): its settings are the
 * frame's view node props, and it pages into the outline at its frame. Their
 * ids are frozen data, the `outline.` ids they were first stored under.
 */
import { Schema } from "effect";
import { SYSTEM_IDS } from "@kb/model";
import { FRAME_HOST, FRAME_SETTINGS, frameViewKey } from "@kb/views";

/**
 * A frame's rows as one sorted, paged run, a column per field. Trash opens in
 * it (DESIGN.md → What Trash is): what went there, where each was, since when,
 * and who refers to it.
 */
export const CollectionTableView = frameViewKey(
  "outline.table",
  "Table",
  Schema.Struct({
    filters: FRAME_SETTINGS.filters,
    sort: FRAME_SETTINGS.sort,
    display: FRAME_SETTINGS.display,
    colwidth: FRAME_SETTINGS.colwidth,
    pagesize: FRAME_SETTINGS.pagesize,
    calc: FRAME_SETTINGS.calc,
  }).annotate({
    description:
      "A frame's rows as one sorted, paged run, a column per field; calc names a calculation per field column (count, sum, average, median, min, max)." +
      FRAME_HOST,
  }),
  "rows",
  {
    [SYSTEM_IDS.trash]: {
      display: [SYSTEM_IDS.trashFromField, SYSTEM_IDS.trashAtField, SYSTEM_IDS.nodeReferrersField],
    },
  },
);

/** A frame's rows as cards, a column per value of its group field. */
export const CollectionBoardView = frameViewKey(
  "outline.board",
  "Board",
  Schema.Struct({
    filters: FRAME_SETTINGS.filters,
    sort: FRAME_SETTINGS.sort,
    display: FRAME_SETTINGS.display,
    groupFieldId: FRAME_SETTINGS.groupFieldId,
    collapsed: FRAME_SETTINGS.collapsed,
    hideEmpty: FRAME_SETTINGS.hideEmpty,
  }).annotate({
    description:
      "A frame's rows as cards, a column per value of its group field (groupFieldId); collapsed names the folded columns by group key, hideEmpty leaves out the empty ones." +
      FRAME_HOST,
  }),
  "columns",
);

/** A frame's rows as cards in one grid. */
export const CollectionCardsView = frameViewKey(
  "outline.cards",
  "Cards",
  Schema.Struct({
    filters: FRAME_SETTINGS.filters,
    sort: FRAME_SETTINGS.sort,
    display: FRAME_SETTINGS.display,
  }).annotate({
    description: "A frame's rows as cards in one grid." + FRAME_HOST,
  }),
  "columns",
);

/**
 * A frame's rows as a list beside one row's page (DESIGN-UI.md → List with
 * detail). Born in the family's own namespace, unlike the three before it.
 */
export const CollectionDetailView = frameViewKey(
  "collections.detail",
  "List with detail",
  Schema.Struct({
    filters: FRAME_SETTINGS.filters,
    sort: FRAME_SETTINGS.sort,
  }).annotate({
    description:
      "A frame's rows as a list beside the page of the row the selection last chose (the first, until one is)." +
      FRAME_HOST,
  }),
  "detail",
);

/**
 * A frame's rows by a date field over a day, a week or a month, the undated
 * ones in a list beside it (DESIGN-UI.md → Calendar).
 */
export const CollectionCalendarView = frameViewKey(
  "collections.calendar",
  "Calendar",
  Schema.Struct({
    filters: FRAME_SETTINGS.filters,
    dateFieldId: FRAME_SETTINGS.dateFieldId,
    span: FRAME_SETTINGS.span,
  }).annotate({
    description:
      "A frame's rows placed on the days of a date field (dateFieldId) over a day, a week or a month (span), the rows with no date in a list beside it." +
      FRAME_HOST,
  }),
  "calendar",
);
