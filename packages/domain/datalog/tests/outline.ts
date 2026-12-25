/**
 * An outline as facts, in the words the queries under test use: a node has a
 * text, times, children in their order, nodes it mentions and is, and fields.
 * A child that is no node is no fact, and a field that names one holds its id
 * as text.
 */
import type { StatedFact, Value } from "@kb/datalog";
import { ID, MemoryFacts, to } from "./memory-facts.ts";

export interface OutlineNode {
  readonly id: string;
  readonly text: string;
  readonly children: readonly string[];
  readonly mentions: readonly string[];
  readonly is: readonly string[];
  readonly fields: Readonly<Record<string, readonly Value[]>>;
  readonly createdAt: string;
  readonly updatedAt: string;
}

const AT = "2026-01-01T00:00:00.000Z";

/** A node whose text is its id, unless `over` says otherwise. */
export const node = (id: string, over: Partial<Omit<OutlineNode, "id">> = {}): OutlineNode => ({
  id,
  text: id,
  children: [],
  mentions: [],
  is: [],
  fields: {},
  createdAt: AT,
  updatedAt: AT,
  ...over,
});

/** The attributes a node holds at most one value of. */
const SINGLE = [":node/text", ":node/created-at", ":node/updated-at", ":node/children"];

export function factsOf(nodes: readonly OutlineNode[]): StatedFact[] {
  const ids = new Set(nodes.map(({ id }) => id));
  const live = (named: readonly string[]) => named.filter((id) => ids.has(id)).map(to);
  const held = (value: Value): Value => {
    const [attr, id]: readonly Value[] = Array.isArray(value) ? value : [];
    return attr === ID && typeof id === "string" && !ids.has(id) ? id : value;
  };
  return nodes.flatMap((n) => {
    const children = live(n.children);
    const said: [string, readonly Value[]][] = [
      [ID, [n.id]],
      [":node/text", [n.text]],
      [":node/created-at", [n.createdAt]],
      [":node/updated-at", [n.updatedAt]],
      [":node/child", children],
      [":node/child-order", n.children.flatMap((id, i) => (ids.has(id) ? [i] : []))],
      [":node/children", children.length === 0 ? [] : [children]],
      [":node/mentions", live(n.mentions)],
      [":node/is", live(n.is)],
      ...Object.entries(n.fields).map(([field, values]): [string, readonly Value[]] => [
        `:f/${field}`,
        values.map(held),
      ]),
    ];
    return said.flatMap(([attr, values]) => values.map((v): StatedFact => [n.id, attr, v]));
  });
}

export const outline = (nodes: readonly OutlineNode[]): MemoryFacts =>
  new MemoryFacts(factsOf(nodes), SINGLE);
