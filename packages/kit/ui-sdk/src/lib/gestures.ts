/** A control and the key that invokes it ask the same question. */
import type { Gesture, GraphRules } from "@kb/contracts";
import { frameViewNodeOf } from "./frame-view";
import { SYSTEM_IDS, checkOf, togglesChecked } from "@kb/model";
import { browserHost } from "../host";
import { writeHelp } from "./refusal";
import { keptByReason } from "./contextual-ref";
import { toast } from "./toast";
import type { SchemaIndex } from "./schema";

export type Offer = boolean | NonNullable<ReturnType<GraphRules["gesture"]>>;

export function may(step: Gesture, get = browserHost().schema().get) {
  return browserHost().rules.gesture(step, get) ?? true;
}

/** A gesture over several rows is one write. Keep the first reason it would fail. */
export function forAll<T>(items: readonly T[], ask: (item: T) => Offer): Offer {
  for (const item of items) {
    const answer = ask(item);
    if (answer !== true) return answer;
  }
  return items.length > 0;
}

/** A picker stays available as long as one choice is allowed. */
export function forAny<T>(items: readonly T[], ask: (item: T) => Offer): Offer {
  let why: Offer = false;
  for (const item of items) {
    const answer = ask(item);
    if (answer === true) return true;
    if (answer !== false) why = answer;
  }
  return why;
}

export function declined(answer: Offer): boolean {
  if (typeof answer === "boolean") return !answer;
  if (writeHelp()?.open(answer.id, answer.field) !== true) toast(keptByReason(answer.by), "info");
  return true;
}

export function mayPlace(
  action: "move" | "delete" | "indent" | "outdent" | "restore",
  ids: readonly string[],
  schema: SchemaIndex = browserHost().schema(),
) {
  if (action === "restore" && !ids.every((id) => schema.trashRootOf(id) === id)) return false;
  const kind = action === "delete" ? "delete" : "move";
  const either = forAll(ids, (id) =>
    may({ kind, id, parentId: schema.get(id)?.parentId }, schema.get),
  );
  const head = ids[0];
  if (either !== true || head === undefined || action === kind || action === "restore")
    return either;
  // A block moves to the sibling above its head or out beside its parent.
  const parentId = schema.get(head)?.parentId;
  if (parentId === undefined || parentId === null) return true;
  const parent = schema.get(parentId);
  if (!parent) return true;
  const id =
    action === "indent" ? parent.children[parent.children.indexOf(head) - 1] : parent.parentId;
  return id === null || id === undefined || may({ kind: "children", id }, schema.get);
}

/** A new view must be named by its frame. An existing one carries its own settings. */
export function frameOffer(id: string | null, field: string = SYSTEM_IDS.viewField) {
  if (id === null) return true;
  const schema = browserHost().schema();
  const view = frameViewNodeOf(schema.get(id), schema);
  return may(
    { kind: "value", id: view?.id ?? id, field: view === null ? SYSTEM_IDS.viewsField : field },
    schema.get,
  );
}

export function toggleOffer(ids: readonly string[]) {
  const { get } = browserHost().schema();
  const boxes = ids.flatMap((id) => {
    const node = get(id);
    const box = node && checkOf(node, get);
    return box ? [{ id, ...box }] : [];
  });
  const next = togglesChecked(boxes);
  const offer = forAll(
    boxes,
    ({ id, field, checked }) => checked === next || may({ kind: "value", id, field }, get),
  );
  return { next, offer };
}
