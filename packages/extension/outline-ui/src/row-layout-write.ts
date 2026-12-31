import { SYSTEM_IDS, type PropValue } from "@kb/model";
import { browserHost, type PageWrites } from "@kb/ui-sdk";
import {
  layoutFields as fields,
  option,
  familyId,
  type PlacementChange,
  type RowLayout,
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

/** Every owner arranged together keeps a rule of its own, and one Undo takes all of them back. */
type Owners = readonly RowLayout[];

export function setPartOption(owners: Owners, id: string, change: Change) {
  return layoutWrites().together((writes) =>
    Promise.all(
      owners.flatMap(({ target, placements }) => {
        const part = placements.find((p) => p.id === id);
        return part ? writePart(writes, target, part, change) : [];
      }),
    ),
  );
}

export function saveMoves(owners: Owners, changes: readonly PlacementChange[]) {
  const moved = changes.flatMap((change) => {
    const parts = owners.find(({ target }) => target === change.target)?.placements ?? [];
    return parts.map((part) => ({ change, part }));
  });
  return layoutWrites().together((writes) =>
    Promise.all(
      moved.flatMap(({ change, part }) => {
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

export function setLimit(owners: Owners, place: Place, two: boolean) {
  return layoutWrites().together((writes) =>
    Promise.all(
      owners.map(({ target, slots }) =>
        writeRule(
          writes,
          target,
          slots.get(place)?.id,
          fields.places[place],
          [fields.place, option(fields.place, place)],
          [fields.limit, { t: "bool", v: two }],
        ),
      ),
    ),
  );
}

type RuleOf = (layout: RowLayout) => string | undefined;

export function hasOwn(owners: Owners, ruleOf: RuleOf) {
  return owners.some((layout) => layout.target !== familyId && ruleOf(layout) !== undefined);
}

/** Let go of the owners' own choice, so that what they inherit shows again. */
export function inherit(owners: Owners, ruleOf: RuleOf) {
  return layoutWrites().together((writes) =>
    Promise.all(
      owners.flatMap((layout) => {
        const id = ruleOf(layout);
        if (id === undefined) return [];
        return writes.removeProp(layout.target, fields.rows, { t: "ref", v: id });
      }),
    ),
  );
}

/** Let go of every choice these owners made, so that they start again from
 * what they inherit. The rules themselves stay in the store. Null when refused. */
export function resetLayout(targets: readonly string[]) {
  return layoutWrites().together((writes) =>
    Promise.all(targets.map((target) => writes.replaceField(target, fields.rows, []))),
  );
}
