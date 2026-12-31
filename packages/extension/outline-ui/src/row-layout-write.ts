import { SYSTEM_IDS, type PropValue } from "@kb/model";
import { browserHost, type PageWrites } from "@kb/ui-sdk";
import {
  layoutFields as fields,
  option,
  familyId,
  type PlacementChange,
  type RowLayout,
  type SlotOptions,
  type Placement,
  type Place,
} from "./row-layout";
import { layoutWrites } from "./row-layout-session";

type Change = readonly [string, PropValue];

/** A shared rule keeps its other owners. Copy only its layout choices,
 * replacing this owner's link in the gesture that changes them. */
async function writeRule(
  writes: PageWrites,
  owner: string,
  id: string | undefined,
  name: string,
  identity: Change,
  ...changes: Change[]
) {
  const { index } = browserHost().graph.state();
  if (id !== undefined) {
    const refs = index?.referrersOf([id]).get(id);
    if (refs?.every((from) => from === owner) === true) {
      await Promise.all(changes.map(([field, value]) => writes.replaceField(id, field, [value])));
      return;
    }
    const props = index?.getNode(id)?.props;
    for (const field of [fields.place, fields.rank, fields.when, SYSTEM_IDS.showField]) {
      const value = props?.[field]?.[0];
      if (value) changes.unshift([field, value]);
    }
  }
  const target = await writes.createRefTarget({ kind: "child", parentId: familyId }, name);
  if (target === null) return;
  const values = new Map([...changes, identity]);
  await Promise.all(
    Array.from(values, ([field, value]) => writes.initializeProp(target, field, value)),
  );
  const old = id === undefined ? undefined : { t: "ref" as const, v: id };
  await writes.updateProp(owner, fields.rows, { t: "ref", v: target }, old);
}

function writePart(writes: PageWrites, owner: string, part: Placement, ...changes: Change[]) {
  return writeRule(
    writes,
    owner,
    part.rule?.id,
    part.value.label,
    [fields.part, { t: "str", v: part.id }],
    ...changes,
  );
}

export function setPartOption(owner: string, part: Placement, change: Change) {
  return layoutWrites().together((writes) => writePart(writes, owner, part, change));
}

export function saveMove(layout: RowLayout, change: PlacementChange) {
  return layoutWrites().together((writes) =>
    Promise.all(
      layout.placements.flatMap((part) => {
        const rank = change.ranks.get(part.id);
        if (rank === undefined) return [];
        return writePart(
          writes,
          change.target,
          part,
          [fields.place, option(fields.place, change.place)],
          [fields.rank, { t: "str", v: rank }],
        );
      }),
    ),
  );
}

export function setLimit(
  owner: string,
  place: Place,
  limit: SlotOptions | undefined,
  two: boolean,
) {
  return layoutWrites().together((writes) =>
    writeRule(
      writes,
      owner,
      limit?.id,
      fields.places[place],
      [fields.place, option(fields.place, place)],
      [fields.limit, { t: "bool", v: two }],
    ),
  );
}

export function inherit(owner: string, id: string) {
  return layoutWrites().removeProp(owner, fields.rows, { t: "ref", v: id });
}
