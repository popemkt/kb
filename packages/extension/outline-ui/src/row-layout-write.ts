import { SYSTEM_IDS, withoutCreationFields, type PropValue } from "@kb/model";
import { OUTLINE_IDS } from "@kb/outline";
import { browserHost, type PageWrites } from "@kb/ui-sdk";
import {
  layoutFields as fields,
  option,
  familyId,
  type Destination,
  type SlotOptions,
  type Placement,
  type Place,
  type When,
} from "./row-layout";

import { layoutWrites } from "./row-layout-session";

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
  change: { place?: Destination; rank?: string; when?: When; show?: string },
) {
  return layoutWrites().together(async (writes) => {
    const { place, when } = change;
    const changes: Change[] = [];
    if (!part.rule) changes.push([fields.part, { t: "str", v: part.id }]);
    if (place) changes.push([fields.place, option(fields.place, place)]);
    if (change.rank !== undefined) changes.push([fields.rank, { t: "str", v: change.rank }]);
    if (when) changes.push([fields.when, option(fields.when, when)]);
    if (change.show !== undefined)
      changes.push([SYSTEM_IDS.showField, { t: "ref", v: change.show }]);
    await writeRule(writes, owner, part.rule?.id, part.value.label, changes);
  });
}

export function setLimit(
  owner: string,
  place: Place,
  limit: SlotOptions | undefined,
  two: boolean,
) {
  const changes: Change[] = [[fields.limit, { t: "bool", v: two }]];
  if (limit?.id === undefined) changes.push([fields.place, option(fields.place, place)]);
  return layoutWrites().together((writes) =>
    writeRule(writes, owner, limit?.id, OUTLINE_IDS.layout.places[place], changes),
  );
}

/** Only retire a rule that is still the leaf the editor made. Other
 * owners, references, a rename or additions turn it into a kept node. */
function disposable(owner: string, id: string, label: string) {
  const { index } = browserHost().graph.state();
  const rule = index?.getNode(id);
  const from = index?.getNode(owner);
  if (!index || !rule || !from || index.getNode(familyId)?.children.includes(id) !== true)
    return false;
  if (rule.children.length > 0 || rule.text !== label) return false;
  const allowed = new Set<string>(
    rule.props[fields.part]
      ? [fields.part, fields.place, fields.rank, fields.when, SYSTEM_IDS.showField]
      : [fields.place, fields.limit],
  );
  if (
    Object.entries(withoutCreationFields(rule).props).some(
      ([field, values]) => !allowed.has(field) || values.length !== 1,
    )
  )
    return false;
  const refs = index.referrersOf([id]).get(id);
  if (refs?.length !== 1 || refs[0] !== owner) return false;
  const props = { ...from.props };
  delete props[fields.rows];
  return !index.refersTo({ ...from, props }).has(id);
}

export function inherit(owner: string, id: string, label: string) {
  const retire = disposable(owner, id, label);
  return layoutWrites().together(async (writes) => {
    await writes.removeProp(owner, fields.rows, { t: "ref", v: id });
    if (retire) await writes.deleteNode(id);
  });
}
