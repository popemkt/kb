/**
 * What a definition's page adds under its rows (DESIGN-UI.md → A
 * definition's instances): a tag's fields, then the nodes it is on, or the
 * nodes that hold a value of the field.
 */
import {
  childInstanceKey,
  OutlineLine,
  projectedRowKey,
  queryFieldCarriers,
  queryTaggedInstances,
  rowTitle,
  type SchemaHit,
  schemaOf,
  shownNode,
  useAnsweredPart,
  usePageGraph,
  usePane,
} from "@kb/ui-sdk";
import { NodeBlock } from "./node-block";
import { useLayoutSession } from "./row-layout-session";
import { LinkedRow } from "./linked-row";
import { instancesQuery } from "./listed-query";
import { OpenAsQuery } from "./row-action-button";
import { RowsInSteps } from "./rows-in-steps";
import { SectionHeading } from "./section-heading";
import { FailedQuery } from "./status-line";
import { NodeSections } from "./node-sections";
import { TagFieldsConfig } from "./tag-fields-config";

/** Instances shown at first, and how many more each "Show more" shows. */
const INSTANCES_SHOWN = 50;

export function SchemaSection({
  nodeId,
  kind,
}: {
  readonly nodeId: string;
  readonly kind: "tag" | "field";
}) {
  const schema = usePageGraph(schemaOf);
  const arranging = useLayoutSession((session) => session?.target === nodeId);
  const parentKey = projectedRowKey(`instances:${usePane()}`, nodeId);
  const { value, settled, failure } = useAnsweredPart(
    nodeId,
    (run): SchemaHit[] =>
      kind === "tag" ? queryTaggedInstances(run, nodeId) : queryFieldCarriers(run, nodeId),
    [nodeId, kind],
  );
  const hits = value ?? [];

  return (
    <section className="mt-6 border-t border-foreground/[0.06] pt-4" data-instances-of={nodeId}>
      {!arranging && kind === "tag" && (
        <>
          <TagFieldsConfig tagId={nodeId} />
          <NodeSections nodeId={nodeId} />
        </>
      )}
      <SectionHeading
        count={failure === null ? hits.length : undefined}
        action={
          hits.length === 0 ? undefined : (
            <OpenAsQuery parent={nodeId} query={() => instancesQuery(schema, nodeId, kind)} />
          )
        }
      >
        {kind === "tag" ? "Tagged instances" : "Nodes with this field"}
      </SectionHeading>
      {failure !== null ? (
        <FailedQuery failure={failure} asking={!settled} />
      ) : hits.length === 0 ? (
        <OutlineLine
          depth={0}
          role="status"
          aria-busy={!settled}
          textClassName="text-ui text-faint-foreground"
          text={settled ? "None yet" : "Loading…"}
        />
      ) : (
        <RowsInSteps
          key={nodeId}
          rows={hits}
          first={INSTANCES_SHOWN}
          more={INSTANCES_SHOWN}
          kept={parentKey}
          renderRows={(shown) =>
            shown.map(({ id, text }) => {
              if (arranging)
                return (
                  <NodeBlock
                    expanded
                    nodeId={id}
                    key={id}
                    depth={0}
                    instanceKey={childInstanceKey(parentKey, id)}
                  />
                );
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
          }
        />
      )}
    </section>
  );
}
