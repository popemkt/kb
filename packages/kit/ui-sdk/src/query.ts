/**
 * The browser's query seam. The page asks datalog of the replica's engine
 * through its query answers (`QueryAnswers`), never of an index:
 * a reader gets a synchronous runner over the answers (`runner`, or the
 * `run` a `useAnswered` reader is handed), and every helper here takes that
 * runner, so the questions the UI asks are written once whatever answers
 * them.
 */
import { familyViewNodesQuery, type ViewFamily } from "@kb/model";
import { backlinksQuery, lowerIr, printEdn, type Condition, type EdnRunner } from "@kb/query";

export type { EdnRunner, KbIndex, NodeIndex } from "@kb/query";
// No index is exported here: the engine is the worker's, and the page's
// bundle carries none (DESIGN-UI.md → Replica queries;
// `app/server/tests/page-bundle.test.ts` builds the page and holds it to
// that); a test takes one from `@kb/ui-test-kit`.
export {
  answerOf,
  conditionGraph,
  conditionsMatcher,
  derivedWith,
  queryRecords,
  omitted,
  referrersInto,
  RemoteIndex,
} from "@kb/query";
export type { EnginePort, FromEngine, Timers } from "@kb/query";
export type { QueryRecords } from "@kb/query";

/** A list of conditions as canonical query EDN, shared by the builder and creation gestures. */
export function conditionsEdn(conditions: readonly Condition[]): string {
  return printEdn(lowerIr(conditions));
}

/**
 * Nodes that reference `targetId`. The EDN comes from `@kb/query` —
 * one owner for "what references X", so the CLI's `kb backlinks` and the
 * UI's References section cannot answer it differently.
 */
export function queryBacklinks(
  run: EdnRunner,
  targetId: string,
): Array<{ id: string; text: string }> {
  return run(backlinksQuery(targetId)).flatMap((row: unknown[]) =>
    Array.isArray(row) && typeof row[0] === "string" && typeof row[1] === "string"
      ? [{ id: row[0], text: row[1] }]
      : [],
  );
}

/** The view nodes whose view is in `family` (`@kb/model`'s `familyViewNodesQuery`). */
export function queryFamilyViewNodes(run: EdnRunner, family: ViewFamily): string[] {
  return run(familyViewNodesQuery(family)).flatMap((row: unknown[]) =>
    Array.isArray(row) && typeof row[0] === "string" ? [row[0]] : [],
  );
}
