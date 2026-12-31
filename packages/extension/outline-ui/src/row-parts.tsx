import { CheckSquareIcon, MagnifyingGlassIcon, SlidersHorizontalIcon } from "@phosphor-icons/react";
import { Bullet, CheckMark, TagChip } from "@kb/ui-sdk";
import { showsChildCounts } from "@kb/outline";
import type { ContributionEntry } from "@kb/plugin";
import { descriptionPart } from "./description-state";
import { DescriptionLine } from "./description-line";
import { FieldGroup } from "./fields-section";
import { FieldSample } from "./field-sample";
import { RowCheck } from "./row-check";
import type { RowPart } from "./row-plan";
import { queryTextOf } from "@kb/model";
import { QueryButton, ViewButton } from "./view-control";

const ANY_TAG = { id: "tag", name: "tag", state: "live", color: "" } as const;

/** The outline's own contributions, in reading order within each place. */
export const OUTLINE_ROW_PARTS: readonly ContributionEntry<RowPart>[] = [
  {
    id: "count",
    value: {
      label: "Number of rows inside",
      titlePlace: "right",
      startsOut: (family) => !showsChildCounts(family),
      sample: () => <Bullet.Count count={4} />,
      places: ["gutter", "before", "after", "right", "end", "rightGutter"],
      draw: (_, { count }, _place, mark) =>
        count === undefined || count === 0 ? null : (
          <span {...mark} className="contents">
            <Bullet.Count count={count} />
          </span>
        ),
    },
  },
  {
    id: "check",
    value: {
      label: "Checkbox",
      icon: CheckSquareIcon,
      kind: "button",
      sample: () => <CheckMark checked={false} />,
      places: ["before", "gutter", "right", "end", "rightGutter"],
      draw: ({ node, instanceKey, check }, _pieces, _place, mark) =>
        check === null ? null : (
          <RowCheck mark={mark} nodeId={node.id} instanceKey={instanceKey} check={check} />
        ),
    },
  },
  {
    id: "tags",
    value: {
      label: "Tags",
      sample: ({ tags }) => (
        <span className="flex min-w-0 gap-1">
          {(tags.length > 0 ? tags : [ANY_TAG]).map((tag) => (
            <TagChip key={tag.id} tag={tag} />
          ))}
        </span>
      ),
      titlePlace: "under",
      places: ["right", "before", "after", "under"],
      draw: (_, { pills }, place, mark) =>
        pills === null || pills === undefined ? null : (
          <span
            {...mark}
            className={place === "right" ? "contents [&>.kb-tag-group]:justify-end" : "contents"}
          >
            {pills}
          </span>
        ),
    },
  },
  {
    id: "query",
    value: {
      label: "Edit query",
      icon: MagnifyingGlassIcon,
      kind: "button",
      places: ["end", "after", "right", "before", "gutter", "rightGutter"],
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
      icon: SlidersHorizontalIcon,
      kind: "button",
      places: ["end", "after", "right", "before", "gutter", "rightGutter"],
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
      fixed: true,
      when: "point",
      places: ["end"],
      draw: (_, { trash }) => trash?.restore,
    },
  },
  {
    id: "delete",
    value: {
      label: "Delete for good",
      fixed: true,
      when: "point",
      places: ["end"],
      draw: (_, { trash }) => trash?.delete,
    },
  },
  {
    id: "edited",
    value: {
      label: "Last edited",
      sample: () => (
        <span className="text-caption text-muted-foreground">
          {new Date().toISOString().slice(0, 10)}
        </span>
      ),
      startsOut: () => true,
      when: "point",
      places: ["after", "right", "rightGutter", "under"],
      draw: ({ shown }) => (
        <time
          title={shown.updatedAt}
          dateTime={shown.updatedAt}
          className="whitespace-nowrap text-caption text-muted-foreground"
        >
          {shown.updatedAt.slice(0, 10)}
        </time>
      ),
    },
  },
  {
    id: descriptionPart,
    value: {
      label: "Description",
      sample: () => <span className="truncate text-meta text-muted-foreground">A description</span>,
      places: ["under", "after"],
      draw: ({ node, shown, instanceKey, described }, _pieces, place, mark) =>
        !described ? null : (
          <DescriptionLine
            mark={mark}
            short={place === "after"}
            rowId={node.id}
            nodeId={shown.id}
            instanceKey={instanceKey}
          />
        ),
    },
  },
  {
    id: "fields",
    value: {
      label: "Fields",
      sample: ({ fields }) => (
        <span className="flex min-w-0 flex-wrap gap-x-3">
          {(fields.length > 0 ? fields : ["Field"]).map((name) => (
            <FieldSample key={name} name={name} />
          ))}
        </span>
      ),
      kind: "field",
      places: ["below", "after", "right", "under"],
      members: ({ id, owner }, fields, lookup) =>
        fields.flatMap((fieldId) => {
          const field = lookup(fieldId);
          if (!field) return [];
          return [
            {
              id: id + "." + fieldId,
              owner,
              aliases: [],
              value: {
                label: field.text,
                sample: () => <FieldSample name={field.text} />,
                fieldId,
                group: id,
                places: ["below", "before", "after", "right", "under"] as const,
                draw: drawFields(fieldId),
              },
            },
          ];
        }),
      draw: drawFields(),
    },
  },
];

function drawFields(fieldId?: string): RowPart["draw"] {
  return ({ shown, depth, instanceKey, fields, chrome }, _, place, mark) => {
    if (place === "below" && !chrome.showsChildContainer) return null;
    const entries = fields.get(fieldId);
    return !entries ? null : (
      <FieldGroup
        mark={mark}
        nodeId={shown.id}
        depth={place === "below" ? depth : -1}
        instanceKey={instanceKey}
        entries={entries}
        form={place === "below" ? "line" : "row"}
      />
    );
  };
}
