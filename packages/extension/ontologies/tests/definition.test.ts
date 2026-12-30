import { expect, test } from "bun:test";
import { Result } from "effect";
import { type NodeLike, cardinalityOf, isAcyclicField, SYSTEM_IDS } from "@kb/model";
import { issueText, viewNodeFor } from "@kb/views";
import {
  ontologiesExtension,
  ONTOLOGY_IDS as ids,
  resolveOntology,
  OntologyScopeView,
} from "../src/index.ts";

test("scope parameters are supplied by the route", () => {
  const result = viewNodeFor(OntologyScopeView, { id: "n.onto", view: "outline" }, null);
  const issues = Result.isFailure(result) ? result.failure.map(issueText) : [];
  expect(issues).toEqual([
    "id: a view node of ontology.scope cannot hold this setting; it reads back as: Missing key",
    "view: a view node of ontology.scope cannot hold this setting; it reads back as: Missing key",
  ]);
});
const refs = (v: string) => [{ t: "ref" as const, v }];
test("a scope accepts many tags, including their subtypes, and refuses inheritance cycles", () => {
  const fields = new Map(
    ontologiesExtension.seed?.("2026-01-01T00:00:00.000Z").map((n) => [n.id, n]),
  );
  expect(isAcyclicField(fields.get(ids.ontoExtendsField))).toBe(true);
  expect(cardinalityOf(fields.get(ids.ontoIncludeField)?.props, () => undefined)).toBe("many");
  const typed = (id: string, tag: string) => ({
    id,
    text: id,
    children: [],
    props: { [SYSTEM_IDS.typeField]: refs(tag) },
  });
  const nodes: NodeLike[] = [
    typed("event", SYSTEM_IDS.tag),
    {
      ...typed("meeting", SYSTEM_IDS.tag),
      props: {
        [SYSTEM_IDS.typeField]: refs(SYSTEM_IDS.tag),
        [SYSTEM_IDS.extendsField]: refs("event"),
      },
    },
    typed("walk", "event"),
    typed("call", "meeting"),
    typed("chore", "task"),
    {
      id: "onto",
      text: "Scope",
      children: [],
      props: {
        [SYSTEM_IDS.typeField]: refs(ids.ontologyTag),
        [ids.ontoIncludeField]: refs("event"),
      },
    },
  ];
  expect([...resolveOntology(nodes, "onto").members].toSorted()).toEqual(["call", "walk"]);
});
