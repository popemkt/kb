/**
 * What a definition's page adds under its rows (DESIGN-UI.md → A
 * definition's instances): a tag's fields, then the nodes it is on, or the
 * nodes that hold a value of the field.
 */
import {
  OutlineLine,
  projectedRowKey,
  queryFieldCarriers,
  queryTaggedInstances,
  rowTitle,
  type SchemaHit,
  schemaOf,
  shownNode,
  useAnswered,
  usePageGraph,
  usePane,
} from "@kb/ui-sdk";
import { useState } from "react";
import { LinkedRow, ShowMore } from "./linked-row";
import { SectionHeading } from "./section-heading";
import { TagFieldsConfig } from "./tag-fields-config";

/** Instances shown at first, and how many more one "Show more" reveals. */
const INSTANCES_SHOWN = 50;

/**
 * How many of each definition's instances were asked for since the page
 * loaded, so coming Back to the list finds it as long as it was left.
 */
const askedFor = new Map<string, number>();

export function SchemaSection({
  nodeId,
  kind,
}: {
  readonly nodeId: string;
  readonly kind: "tag" | "field";
}) {
  const schema = usePageGraph(schemaOf);
  const parentKey = projectedRowKey(`instances:${usePane()}`, nodeId);
  const [shown, setShown] = useState(() => askedFor.get(nodeId) ?? INSTANCES_SHOWN);
  const more = () => {
    askedFor.set(nodeId, shown + INSTANCES_SHOWN);
    setShown(shown + INSTANCES_SHOWN);
  };
  const { value: hits, settled } = useAnswered(
    (run): SchemaHit[] =>
      kind === "tag" ? queryTaggedInstances(run, nodeId) : queryFieldCarriers(run, nodeId),
    [nodeId, kind],
  );
  const hidden = hits.length - shown;

  return (
    <section className="mt-6 border-t border-foreground/[0.06] pt-4" data-instances-of={nodeId}>
      {kind === "tag" && <TagFieldsConfig tagId={nodeId} />}
      <SectionHeading count={hits.length}>
        {kind === "tag" ? "Tagged instances" : "Nodes with this field"}
      </SectionHeading>
      {hits.length === 0 ? (
        <OutlineLine
          depth={0}
          role="status"
          aria-busy={!settled}
          textClassName="text-ui text-foreground/50"
          text={settled ? "None yet" : "Loading…"}
        />
      ) : (
        hits.slice(0, shown).map(({ id, text }) => {
          const node = schema.get(id);
          // Every row is an instance: the page's own tag would only say so again on each.
          const tags = node === undefined ? [] : shownNode(node, schema).tags;
          return (
            <LinkedRow
              key={id}
              id={id}
              text={(node === undefined ? text : rowTitle(node, schema)) || "(empty)"}
              tags={tags.filter((tag) => tag.id !== nodeId)}
              depth={0}
              parentKey={parentKey}
            />
          );
        })
      )}
      {hidden > 0 && <ShowMore depth={0} hidden={hidden} step={INSTANCES_SHOWN} onMore={more} />}
    </section>
  );
}
