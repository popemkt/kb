/** The CLI's bundled schema contributions, for commands and the example workspace. */
import type { Command } from "commander";
import { Effect } from "effect";
import { familyOn } from "@kb/contracts";
import { resolveRootEffect, storeSnapshot, bunFileSystemLayer } from "@kb/runtime";
import { kbAction, runPlanEffect } from "./command.ts";
import { ontologiesExtension, LIST_ONTOLOGIES_QUERY, ONTOLOGY_IDS } from "@kb/ontologies";
import type { KbNode } from "@kb/model";
import { mapShown, type PlannedAction } from "./map.ts";
import type { EXAMPLE_IDS } from "./example.ts";

/** All `#ontology` nodes (id + text). */
export function mapOntologyList(): PlannedAction {
  return mapShown(LIST_ONTOLOGIES_QUERY);
}

/** Resolve one ontology's membership, optionally with provenance. */
export function mapOntologyMembers(opts: { id: string; reasons?: boolean }): PlannedAction {
  return {
    id: "ontology.members",
    input: {
      id: opts.id,
      ...(opts.reasons === true ? { reasons: true } : {}),
    },
  };
}

export function exampleOntologies(
  ids: typeof EXAMPLE_IDS,
  mk: (id: string, text: string, props: KbNode["props"]) => KbNode,
  typed: (tag: string) => KbNode["props"],
): KbNode[] {
  return [
    /*
     * Two ontologies, because inheritance and veto are the parts worth seeing.
     * Work draws its members from two supertags plus one explicit pin; Active
     * inherits all of that and then vetoes one member. `exclude` is absolute —
     * it beats tag-, query-, extends- and closure-derived membership.
     */
    mk(ids.ontoWork, "Work", {
      ...typed(ONTOLOGY_IDS.ontologyTag),
      [ONTOLOGY_IDS.ontoIncludeField]: [
        { t: "ref", v: ids.taskTag },
        { t: "ref", v: ids.personTag },
      ],
      [ONTOLOGY_IDS.ontoMemberField]: [{ t: "ref", v: ids.note }],
    }),
    mk(ids.ontoActive, "Active work", {
      ...typed(ONTOLOGY_IDS.ontologyTag),
      [ONTOLOGY_IDS.ontoExtendsField]: [{ t: "ref", v: ids.ontoWork }],
      [ONTOLOGY_IDS.ontoExcludeField]: [{ t: "ref", v: ids.task3 }],
    }),
  ];
}

/** Help reads only the raw switch. Without a store it lists the commands supplied by this build. */
export function ontologyCommands(root?: string) {
  return Effect.runPromise(
    Effect.gen(function* () {
      const nodes = yield* storeSnapshot(yield* resolveRootEffect({ root }));
      return familyOn(
        ontologiesExtension,
        (id) => nodes.find((node) => node.id === id),
        () => {},
      );
    }).pipe(
      Effect.provide(bunFileSystemLayer),
      Effect.orElseSucceed(() => true),
    ),
  ).then((on) => (on ? declareOntology : null));
}

function declareOntology(program: Command): void {
  const ontology = program.command("ontology").description("Ontology operations (#ontology nodes)");
  ontology
    .command("list")
    .description("List #ontology nodes")
    .action(kbAction((ctx, globals) => runPlanEffect(ctx, mapOntologyList(), globals)));
  ontology
    .command("members")
    .description("Resolve an ontology's members (tags + pins + query + extends)")
    .argument("<id>", "ontology node id")
    .option("--reasons", "include per-member provenance")
    .action(
      kbAction((ctx, globals, [id, opts]: [string, { reasons?: boolean }]) =>
        runPlanEffect(ctx, mapOntologyMembers({ id, reasons: opts.reasons === true }), globals),
      ),
    );
}
