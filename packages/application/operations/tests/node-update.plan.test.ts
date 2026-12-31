/**
 * What planning a `node.update` asks of the store, counted rather than timed.
 * The answers that need every node read (who is under whom, which nodes a name
 * is) are worked out by the state it is planned over the first time one is
 * asked for, and a batch plans over a state of its own: so an edit that places
 * nothing and names no field asks for none of them.
 */
import { expect, spyOn, test } from "bun:test";
import { Effect } from "effect";
import { StoreState, SYSTEM_IDS, type KbNode, type NodeId } from "@kb/model";
import { planNodeUpdate } from "../src/actions.ts";

const AT = "2026-03-04T12:00:00.000Z";
const node = (id: NodeId, children: NodeId[] = []): KbNode => ({
  id,
  text: id,
  props: { [SYSTEM_IDS.typeField]: [{ t: "ref", v: "tag" }] },
  children,
  createdAt: "",
  updatedAt: "",
});

/** Which of the state's answers that read every node one update asked for. */
function askedBy(input: Parameters<typeof planNodeUpdate>[1]) {
  const state = StoreState.of([node("list", ["row", "other"]), node("row"), node("other")]);
  const places = spyOn(state, "parentOf");
  const names = spyOn(state, "typedNamed");
  const planned = Effect.runSync(
    planNodeUpdate(state, input, AT, (id) => state.get(id), { ownFields: [], onTagged: [] }),
  );
  return { planned, places: places.mock.calls.length, names: names.mock.calls.length };
}

test("an edit of a text asks neither where nodes stand nor what they are named", () => {
  const { planned, places, names } = askedBy({ id: "row", text: "said again" });
  const edited = { ...node("row"), text: "said again", updatedAt: AT };
  expect(planned).toEqual({ node: edited, upserts: [edited], deletes: [] });
  expect([places, names]).toEqual([0, 0]);
});

test("a move asks where the node stands, and for no name", () => {
  const { planned, places, names } = askedBy({ id: "row", parent: "other" });
  expect(planned.upserts.map(({ id, children }) => [id, children])).toEqual([
    ["list", ["other"]],
    ["other", ["row"]],
    ["row", []],
  ]);
  expect(places).toBeGreaterThan(0);
  expect(names).toBe(0);
});
