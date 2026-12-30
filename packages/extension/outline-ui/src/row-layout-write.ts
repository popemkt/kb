import { SYSTEM_IDS, type PropValue } from "@kb/model";
import { OUTLINE_IDS } from "@kb/outline";
import { browserHost, type PageWrites } from "@kb/ui-sdk";
import {
  layoutFields as fields,
  option,
  familyId,
  type Destination,
  type Limit,
  type Placement,
  type Place,
  type When,
} from "./row-layout";

type Change = readonly [string, PropValue];

/** Creating the rule and linking it are one gesture, with one undo. */
async function writeRule(
  writes: PageWrites,
  owner: string,
  id: string | undefined,
  name: string,
  changes: Change[],
) {
  const target = id ?? (await writes.createRefTarget({ kind: "child", parentId: familyId }, name));
  if (target === null) return;
  await Promise.all(
    changes.map(([field, value]) =>
      id === undefined
        ? writes.initializeProp(target, field, value)
        : writes.replaceField(target, field, [value]),
    ),
  );
  if (id === undefined) await writes.updateProp(owner, fields.rows, { t: "ref", v: target });
}

export function placePart(
  owner: string,
  part: Placement,
  change: { place?: Destination; when?: When; show?: string },
) {
  return browserHost().writes.together(async (writes) => {
    const { place, when } = change;
    const changes: Change[] = [];
    if (!part.rule) changes.push([fields.part, { t: "str", v: part.id }]);
    if (place) changes.push([fields.place, option(fields.place, place)]);
    if (when) changes.push([fields.when, option(fields.when, when)]);
    if (change.show !== undefined)
      changes.push([SYSTEM_IDS.showField, { t: "ref", v: change.show }]);
    await writeRule(writes, owner, part.rule?.id, part.value.label, changes);
  });
}

export function setLimit(owner: string, place: Place, limit: Limit | undefined, two: boolean) {
  const changes: Change[] = [[fields.limit, { t: "bool", v: two }]];
  if (limit?.id === undefined) changes.push([fields.place, option(fields.place, place)]);
  return browserHost().writes.together((writes) =>
    writeRule(writes, owner, limit?.id, OUTLINE_IDS.layout.places[place], changes),
  );
}

export function inherit(owner: string, id: string) {
  return browserHost().writes.removeProp(owner, fields.rows, { t: "ref", v: id });
}
