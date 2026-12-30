import type { ContributionEntry } from "@kb/plugin";
import { DescriptionLine } from "./description-line";
import { FieldsSection } from "./fields-section";
import { RowCheck } from "./row-check";
import type { RowPart } from "./row-plan";
import { ViewControl } from "./view-control";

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
    id: "view",
    value: {
      label: "View options",
      places: ["end", "after"],
      draw: ({ chrome, shown, view }) =>
        chrome.showsViewControl ? <ViewControl frameId={shown.id} view={view} by="node" /> : null,
    },
  },
  {
    id: "trash",
    value: {
      label: "Trash actions",
      places: ["after", "end"],
      draw: (_, { trash }) => trash,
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
