import { resolveOntology } from "@kb/ontologies";
/**
 * Example content for a fresh store (`kb init`).
 *
 * The point of these nodes is that a new kb is immediately usable, so the test
 * is not how many there are — it is that each mechanism they demonstrate actually
 * resolves: supertag field templates, an option list behind a ref field, a
 * `[[ref]]` edge, a runnable query, and ontology union/inheritance/veto.
 */
import { describe, expect, test } from "bun:test";
import { declaresOptionSet, fieldTypeOf, type KbNode, present, SYSTEM_IDS } from "@kb/model";

import { EXAMPLE_IDS, exampleSeedNodes, isPristine } from "../src/example.ts";

import { bundledSeed } from "@kb/bundled";

const byId = () => new Map(exampleSeedNodes().map((n) => [n.id, n]));

function refs(node: KbNode, field: string): string[] {
  return (node.props[field] ?? []).filter((v) => v.t === "ref").map((v) => v.v);
}

describe("example content", () => {
  test("is entirely ordinary, deletable nodes — nothing write-guarded", () => {
    for (const node of exampleSeedNodes()) {
      expect(node.id.startsWith("sys."), node.id).toBe(false);
      expect(node.id.startsWith("ex."), node.id).toBe(true);
    }
  });

  test("only ever lands in a store nobody has used yet", () => {
    // Pristine = system seed only. Once anything else is present — including
    // example nodes already added, or a note the owner wrote — init must not
    // add them again, so deleting them makes them stay deleted.
    const seed = bundledSeed();
    expect(isPristine(seed, seed)).toBe(true);
    expect(isPristine([...seed, ...exampleSeedNodes()], seed)).toBe(false);
    expect(isPristine([...seed, { id: "01SOMETHINGTHEOWNERWROTE" }], seed)).toBe(false);
  });

  test("#task templates a field of every type, and status is an option list", () => {
    const nodes = byId();
    const task = present(nodes.get(EXAMPLE_IDS.taskTag), "expected nodes.get(EXAMPLE_IDS.taskTag)");
    expect(refs(task, SYSTEM_IDS.typeField)).toEqual([SYSTEM_IDS.tag]);

    const templated = refs(task, SYSTEM_IDS.fieldsField);
    const types = templated.map((id) =>
      fieldTypeOf(present(nodes.get(id), "expected nodes.get(id)").props, () => undefined),
    );
    expect(new Set(types)).toEqual(new Set(["ref", "date", "number", "checkbox"]));

    // status is a ref field whose options are its own children, with no tag to
    // group them — the pattern any user list follows.
    const status = present(
      nodes.get(EXAMPLE_IDS.statusField),
      "expected nodes.get(EXAMPLE_IDS.statusField)",
    );
    expect(fieldTypeOf(status.props, () => undefined)).toBe("ref");
    expect(declaresOptionSet(status)).toBe(true);
    expect(status.children.map((id) => nodes.get(id)?.text)).toEqual(["todo", "doing", "done"]);
  });

  test("#task is the tag most nodes wear, so `#` in a new store leads with it", () => {
    const worn = exampleSeedNodes().flatMap((n) => refs(n, SYSTEM_IDS.typeField));
    const uses = (id: string) => worn.filter((other) => other === id).length;
    const others = new Set(worn);
    others.delete(EXAMPLE_IDS.taskTag);
    // A tag and a field are kinds: the picker of tags offers neither.
    for (const kind of [SYSTEM_IDS.tag, SYSTEM_IDS.field]) others.delete(kind);
    for (const id of others) expect(uses(id), id).toBeLessThan(uses(EXAMPLE_IDS.taskTag));
  });

  test("a task carries a value for its templated fields, including a ref", () => {
    const task = present(byId().get(EXAMPLE_IDS.task1), "expected byId().get(EXAMPLE_IDS.task1)");
    expect(refs(task, EXAMPLE_IDS.statusField)).toEqual([EXAMPLE_IDS.statusDoing]);
    expect(refs(task, EXAMPLE_IDS.ownerField)).toEqual([EXAMPLE_IDS.ada]);
    expect(task.props[EXAMPLE_IDS.estimateField]).toEqual([{ t: "num", v: 3 }]);
  });

  test("text carries a [[ref]] so the graph and backlinks have something in them", () => {
    const review = present(byId().get(EXAMPLE_IDS.task2), "expected byId().get(EXAMPLE_IDS.task2)");
    expect(review.text).toContain(`[[${EXAMPLE_IDS.task1}|`);
  });

  test("Work unions two supertags plus an explicit pin", () => {
    const nodes = exampleSeedNodes();
    const work = resolveOntology(nodes, EXAMPLE_IDS.ontoWork);
    expect(work.warnings).toEqual([]);
    expect([...work.members].toSorted()).toEqual(
      [
        EXAMPLE_IDS.ada,
        EXAMPLE_IDS.linus,
        EXAMPLE_IDS.note,
        EXAMPLE_IDS.task1,
        EXAMPLE_IDS.task2,
        EXAMPLE_IDS.task3,
      ].toSorted(),
    );
    expect(work.reasons.get(EXAMPLE_IDS.task1)).toEqual([
      { kind: "tag", via: EXAMPLE_IDS.taskTag },
    ]);
    expect(work.reasons.get(EXAMPLE_IDS.note)).toEqual([{ kind: "member" }]);
  });

  test("Active work inherits Work, then its veto beats the inherited membership", () => {
    const nodes = exampleSeedNodes();
    const active = resolveOntology(nodes, EXAMPLE_IDS.ontoActive);
    expect(active.warnings).toEqual([]);
    // Ship it is a #task, so extends pulls it in; exclude is absolute.
    expect(active.members.has(EXAMPLE_IDS.task3)).toBe(false);
    expect(active.excluded.has(EXAMPLE_IDS.task3)).toBe(true);
    expect(active.members.has(EXAMPLE_IDS.task1)).toBe(true);
    expect(active.members.size).toBe(resolveOntology(nodes, EXAMPLE_IDS.ontoWork).members.size - 1);
  });

  test("every ref in the example content points at something that exists", () => {
    // A dangling ref in demo content teaches the wrong thing about the model.
    const nodes = exampleSeedNodes();
    const known = new Set([...nodes.map((n) => n.id), ...bundledSeed().map((n) => n.id)]);
    for (const node of nodes) {
      for (const [field, values] of Object.entries(node.props)) {
        for (const value of values) {
          if (value.t !== "ref") continue;
          expect(known.has(value.v), `${node.id}.${field}`).toBe(true);
        }
      }
      for (const child of node.children) {
        expect(known.has(child), `${node.id} child ${child}`).toBe(true);
      }
    }
  });
});
