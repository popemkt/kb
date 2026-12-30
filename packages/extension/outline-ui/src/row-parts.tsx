import type { ContributionEntry } from "@kb/plugin";
import { DescriptionLine } from "./description-line";
import { FieldsSection } from "./fields-section";
import { RowCheck } from "./row-check";
import type { RowPart } from "./row-plan";
import { queryTextOf } from "@kb/model";
import { QueryButton, ViewButton } from "./view-control";

/** The outline's own contributions, in reading order within each place. */
export const OUTLINE_ROW_PARTS: readonly ContributionEntry<RowPart>[] = [
  {
    id: "count",
    value: {
      label: "Number of rows inside",
      places: ["gutter", "before", "after", "right", "end", "rightGutter"],
      draw: (_, { count }) => count,
    },
  },
  {
    id: "check",
    value: {
      label: "Checkbox",
      places: ["before", "gutter", "right", "end", "rightGutter"],
      draw: ({ node, instanceKey, check }) =>
        check === null ? null : (
          <RowCheck nodeId={node.id} instanceKey={instanceKey} check={check} />
        ),
    },
  },
  {
    id: "lock",
    value: {
      label: "Padlock",
      required: true,
      places: ["end", "gutter", "before", "after", "rightGutter"],
      draw: (_, { padlock }) => padlock,
    },
  },
  {
    id: "tags",
    value: {
      label: "Tags",
      places: ["right", "before", "after", "under"],
      draw: (_, { pills }) => pills,
    },
  },
  {
    id: "query",
    value: {
      label: "Edit query",
      places: ["end", "after"],
      when: "point",
      draw: ({ chrome, shown }) => {
        if (!chrome.showsViewControl) return null;
        const query = queryTextOf(shown);
        return query === null ? null : <QueryButton frameId={shown.id} query={query} />;
      },
    },
  },
  {
    id: "view",
    value: {
      label: "View options",
      places: ["end", "after"],
      when: "point",
      atRest: ({ toolbar }) => toolbar.shown || toolbar.filtered,
      draw: ({ chrome, shown, view, toolbar }) =>
        chrome.showsViewControl ? (
          <ViewButton frameId={shown.id} view={view} toolbar={toolbar} />
        ) : null,
    },
  },
  {
    id: "restore",
    value: {
      label: "Restore",
      when: "point",
      places: ["end"],
      draw: (_, { trash }) => trash?.restore,
    },
  },
  {
    id: "delete",
    value: {
      label: "Delete for good",
      when: "point",
      places: ["end"],
      draw: (_, { trash }) => trash?.delete,
    },
  },
  {
    id: "description",
    value: {
      label: "Description",
      places: ["under", "after"],
      draw: ({ node, shown, instanceKey }) => (
        <DescriptionLine rowId={node.id} nodeId={shown.id} instanceKey={instanceKey} />
      ),
    },
  },
  {
    id: "fields",
    value: {
      label: "Fields",
      places: ["below", "after", "right", "under"],
      draw: ({ shown, depth, instanceKey }) => (
        <FieldsSection nodeId={shown.id} depth={depth} instanceKey={instanceKey} />
      ),
    },
  },
];
