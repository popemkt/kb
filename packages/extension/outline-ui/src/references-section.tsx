/**
 * A node page's References (DESIGN-UI.md → References): the nodes that
 * reference it, then the ones that name it in plain text, drawn as the
 * page's outline is drawn and disclosed a step at a time. Closed, it is one
 * line that says how the node is connected; open, a line for each field that
 * points here and one for the mentions in text, the first of them open, and
 * the unlinked mentions wait behind their own. Nothing opens everything at
 * once.
 */
import { Fragment, type ReactNode, useMemo, useState } from "react";
import {
  nameIn,
  NodeLinkRow,
  projectedRowKey,
  RefName,
  rowTitle,
  schemaOf,
  shownNode,
  useAnsweredPart,
  useGraphRead,
  useLastSettled,
  usePageGraph,
  usePane,
  WORKSPACE_ROOT_ID,
} from "@kb/ui-sdk";
import { type BacklinkRelation, backlinkRows, type BacklinkRow } from "./backlinks";
import { LinkedRow } from "./linked-row";
import { relationQuery } from "./listed-query";
import {
  groupByPlace,
  groupByRelation,
  type ReferenceGroup,
  type RelationGroup,
} from "./reference-groups";
import { OpenAsQuery } from "./row-action-button";
import { RowBreadcrumbs } from "./row-breadcrumbs";
import { RowsInSteps } from "./rows-in-steps";
import { SectionHeading } from "./section-heading";
import { FailedQuery } from "./status-line";
import { MentionRow } from "./unlinked-mentions";
import { unlinkedMentionsOf, type UnlinkedMentionRow } from "./unlinked-mentions-model";

/** Rows shown of a relation, and how many more one "Show more" reveals. */
const RELATED_SHOWN = 5;
const MORE_RELATED = 20;
/** Places shown of the mentions, and rows shown of each place. */
const PLACES_SHOWN = 5;
const ROWS_SHOWN = 3;
/** How many more one "Show more" reveals. */
const MORE = 10;

/** Relations the closed heading names; the others are a number. */
const RELATIONS_NAMED = 2;

/** The parts that are no relation's, beside the fields the relations are named by. */
const MENTIONED = "mentioned";
const UNLINKED = "unlinked";

/**
 * What the closed heading says: how many reference the node, then by what,
 * then the unlinked mentions. A referrer counts once in all, and in each
 * part it is in; one part alone says how many there are.
 */
function summary(
  total: number,
  relations: readonly RelationGroup[],
  mentioned: number,
  unlinked: number,
): ReactNode {
  const parts: ReactNode[] = relations.slice(0, RELATIONS_NAMED).map((group) => (
    <Fragment key={group.field}>
      {group.rows.length} <RelationWords relation={group} />
    </Fragment>
  ));
  if (relations.length > RELATIONS_NAMED) parts.push(`+${relations.length - RELATIONS_NAMED} more`);
  if (mentioned > 0) parts.push(`${mentioned} ${mentioned === 1 ? "mention" : "mentions"}`);
  if (parts.length > 1) parts.unshift(String(total));
  if (unlinked > 0) parts.push(`${unlinked} unlinked`);
  return parts.flatMap((part, at) => (at === 0 ? [part] : [" · ", part]));
}

/** A relation's words where they are drawn, its field's name in the state of the field. */
function RelationWords({ relation }: { readonly relation: BacklinkRelation }) {
  return (
    <>
      {relation.lead}
      <RefName name={relation.name} state={relation.state} />
    </>
  );
}

export function ReferencesSection({ nodeId }: { nodeId: string }) {
  const schema = usePageGraph(schemaOf);
  const index = usePageGraph((s) => s.index);
  const linked = useAnsweredPart(nodeId, (run) => backlinkRows(run, schema, index, nodeId), [
    nodeId,
    schema,
    index,
  ]);
  const readMentions = useMemo(() => unlinkedMentionsOf(nodeId), [nodeId]);
  const mentionAnswer = useAnsweredPart(nodeId, (run) => readMentions(run, schema), [
    readMentions,
    schema,
  ]);
  const backlinks = linked.value ?? [];
  const mentions = useLastSettled(mentionAnswer, nodeId) ?? [];
  const relations = useMemo(
    () => groupByRelation(linked.value ?? [], schema),
    [linked.value, schema],
  );
  const mentioned = backlinks.filter((row) => row.mentions);
  const [open, setOpen] = useState(false);
  // The parts whose rows are shown; null until the section first opens.
  const [shown, setShown] = useState<ReadonlySet<string> | null>(null);

  const pane = usePane();
  // Both lists read the one query for what references the node.
  if (linked.failure !== null)
    return (
      <section className="references-section" data-references-for={nodeId}>
        <SectionHeading>References</SectionHeading>
        <FailedQuery failure={linked.failure} asking={!linked.settled} />
      </section>
    );
  if (backlinks.length + mentions.length === 0) return null;

  const toggle = () => {
    // The first list of references opens with the section, as it stands then.
    const first = relations[0]?.field ?? (mentioned.length > 0 ? MENTIONED : null);
    setShown((was) => was ?? new Set(first === null ? [] : [first]));
    setOpen((was) => !was);
  };
  const fold = (part: string) => ({
    open: shown?.has(part) === true,
    toggle: () =>
      setShown((was) => {
        const next = new Set(was);
        if (!next.delete(part)) next.add(part);
        return next;
      }),
  });
  // The same referrer can also be in another part, a result in this page, or visible in another pane.
  const keyOf = (part: string) => projectedRowKey(`references:${pane}:${part}`, nodeId);
  const linkable = (row: UnlinkedMentionRow) =>
    mentionAnswer.settled && index?.isVirtual(row.node.id) !== true;
  return (
    <section
      className="references-section"
      data-references-for={nodeId}
      data-open={open ? "true" : undefined}
    >
      <SectionHeading
        count={summary(backlinks.length, relations, mentioned.length, mentions.length)}
        disclosure={{ open, toggle }}
      >
        References
      </SectionHeading>
      {open &&
        relations.map((group) => (
          <Relation
            key={group.field}
            group={group}
            nodeId={nodeId}
            fold={fold(group.field)}
            parentKey={keyOf(group.field)}
            action={
              index === null ? undefined : (
                <OpenAsQuery
                  parent={nodeId}
                  query={() => relationQuery(schema, index, nodeId, group)}
                />
              )
            }
          />
        ))}
      {open && mentioned.length > 0 && (
        <div data-mentions-of={nodeId}>
          <SectionHeading count={mentioned.length} disclosure={fold(MENTIONED)}>
            Mentioned in
          </SectionHeading>
          {fold(MENTIONED).open && (
            <PlaceList
              groups={groupByPlace(mentioned, (row) => row.id, schema)}
              renderRow={(row, depth) => (
                <ReferenceItem key={row.id} row={row} depth={depth} parentKey={keyOf(MENTIONED)} />
              )}
            />
          )}
        </div>
      )}
      {open && mentions.length > 0 && (
        <div data-unlinked-mentions-for={nodeId}>
          <SectionHeading count={mentions.length} disclosure={fold(UNLINKED)}>
            Unlinked mentions
          </SectionHeading>
          {fold(UNLINKED).open && (
            <PlaceList
              groups={groupByPlace(mentions, (row) => row.node.id, schema)}
              renderRow={(row, depth) => (
                <MentionRow key={row.node.id} row={row} depth={depth} linkable={linkable(row)} />
              )}
            />
          )}
        </div>
      )}
    </section>
  );
}

/**
 * The nodes that hold this one in one field: how they relate to it and the
 * tags they share, said once in the heading, then a few of them, each with
 * where it is filed.
 */
function Relation({
  group,
  nodeId,
  fold,
  parentKey,
  action,
}: {
  readonly group: RelationGroup;
  readonly nodeId: string;
  readonly fold: { readonly open: boolean; readonly toggle: () => void };
  readonly parentKey: string;
  readonly action: ReactNode;
}) {
  const { schema } = useGraphRead();
  const filedIn = (id: string) => {
    const parent = schema.get(id)?.parentId ?? null;
    if (parent === null || parent === WORKSPACE_ROOT_ID || parent === nodeId) return undefined;
    const name = nameIn(schema, parent);
    return name === "" ? undefined : `in ${name}`;
  };
  return (
    <div data-reference-relation={group.field}>
      <SectionHeading tags={group.tags} count={group.rows.length} disclosure={fold} action={action}>
        <RelationWords relation={group} />
      </SectionHeading>
      {fold.open && (
        <RowsInSteps
          rows={group.rows}
          first={RELATED_SHOWN}
          more={MORE_RELATED}
          renderRows={(shown) =>
            shown.map((row) => (
              <ReferenceItem
                key={row.id}
                row={row}
                aside={filedIn(row.id)}
                depth={0}
                parentKey={parentKey}
              />
            ))
          }
        />
      )}
    </div>
  );
}

/** The path above a group's place, as one comparable string. */
const pathOf = (group: ReferenceGroup<unknown> | undefined) =>
  group?.crumbs.map((crumb) => crumb.id).join("/");

/** The groups, a few places at first, each place's rows drawn by `renderRow`. */
function PlaceList<Row>({
  groups,
  renderRow,
}: {
  readonly groups: readonly ReferenceGroup<Row>[];
  readonly renderRow: (row: Row, depth: number) => ReactNode;
}) {
  return (
    <RowsInSteps
      rows={groups}
      first={PLACES_SHOWN}
      more={MORE}
      noun="places"
      renderRows={(shown) =>
        shown.map((group, at) => (
          <Place
            key={group.place ?? ""}
            group={group}
            // A path is drawn where it changes: places side by side under one
            // parent read as that parent's rows do, with no path between them.
            pathShown={at === 0 || pathOf(group) !== pathOf(shown[at - 1])}
            renderRow={renderRow}
          />
        ))
      }
    />
  );
}

/**
 * One place: its path, where it differs from the place before; its own
 * row, whose bullet folds it as an outline row's does; and a few of its
 * rows under it. Rows at the top level have no place to name, and stand at
 * its depth.
 */
function Place<Row>({
  group,
  pathShown,
  renderRow,
}: {
  readonly group: ReferenceGroup<Row>;
  readonly pathShown: boolean;
  readonly renderRow: (row: Row, depth: number) => ReactNode;
}) {
  const { outline, schema } = useGraphRead();
  const [open, setOpen] = useState(true);
  const { place, rows } = group;
  const placeNode = place === null ? undefined : (outline.get(place) ?? schema.get(place));
  const depth = placeNode === undefined ? 0 : 1;
  return (
    <div data-reference-place={place ?? ""}>
      {placeNode !== undefined && (
        <>
          {pathShown && <RowBreadcrumbs crumbs={group.crumbs} />}
          <NodeLinkRow
            id={placeNode.id}
            text={rowTitle(placeNode, schema)}
            tags={shownNode(placeNode, schema).tags}
            fold={{ open, toggle: () => setOpen((was) => !was) }}
          />
        </>
      )}
      {/* A folded place holds its list, so it opens again as far as it was shown. */}
      <RowsInSteps
        rows={open || placeNode === undefined ? rows : []}
        first={ROWS_SHOWN}
        more={MORE}
        depth={depth}
        renderRows={(shown) => shown.map((member) => renderRow(member, depth))}
      />
    </div>
  );
}

/**
 * A referrer: its row, whose bullet opens the shown node's children visible
 * in the outline in place, as ordinary rows.
 */
function ReferenceItem({
  row,
  aside,
  depth,
  parentKey,
}: {
  readonly row: BacklinkRow;
  readonly aside?: string | undefined;
  readonly depth: number;
  readonly parentKey: string;
}) {
  return (
    <div data-backlink-id={row.id}>
      <LinkedRow
        id={row.id}
        text={row.text}
        tags={row.tags}
        aside={aside}
        depth={depth}
        parentKey={parentKey}
      />
    </div>
  );
}
