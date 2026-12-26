/**
 * `node.add`'s `matching` (DESIGN.md → Query layer → What a match requires):
 * what a query node requires of a node added to match it, and the refusal of
 * one that would not. Its own module, which `node.add` loads with the first
 * matching add, so an add that matches nothing (every one-shot `kb add`
 * without `--matching`) parses no EDN.
 */
import { Effect } from "effect";
import { KbCtx } from "@kb/contracts";
import {
  clockSampler,
  domainError,
  queryTextOf,
  type DomainError,
  type IndexedNodes,
  type KbNode,
  type NodeId,
  type PropValue,
} from "@kb/model";
import {
  conditionGraph,
  derivedWith,
  lowerIr,
  printEdn,
  readMatch,
  requirementsOf,
  unheld,
  type Condition,
} from "@kb/query";

/** The part of `node.add`'s input a matching query adds to. */
interface MatchedInput {
  readonly parent?: NodeId | null | undefined;
  readonly tags?: string[] | undefined;
  readonly props?: { field: string; value: Exclude<PropValue, { t: "date" }> }[] | undefined;
}

/** Whether an add may be written: asked of the node as planned, in the graph it is planned in. */
export type AdmitAdd = (node: KbNode, planned: IndexedNodes) => Effect.Effect<void, DomainError>;

/** The planned node holds every one of `conditions`, which the query `matching` asks, or nothing is written. */
const holdsAll =
  (conditions: readonly Condition[], matching: NodeId): AdmitAdd =>
  (node, planned) =>
    Effect.flatMap(clockSampler, (sample) => {
      const graph = conditionGraph(planned, derivedWith({}), sample());
      const missing = conditions.filter((c) => unheld([c], node, graph).length > 0);
      if (missing.length === 0) return Effect.void;
      return Effect.fail(
        domainError(
          "invalid_input",
          `nothing was added: the query ${matching} would not answer the new node, which does not hold ${printEdn(lowerIr(missing))}`,
          { matching, unheld: missing },
        ),
      );
    });

/**
 * `input` with what the query node `matching` requires added, its tags and
 * values beside the input's own and the parent a `child-of` names when the
 * input names none, and the check that the node made holds the rest. A query
 * whose conditions cannot be read requires nothing anyone can tell, so it is
 * refused.
 */
export const withMatchingEffect = Effect.fn("node.add.matching")(function* <I extends MatchedInput>(
  input: I,
  matching: NodeId,
): Effect.fn.Return<{ input: I; admit: AdmitAdd }, DomainError, KbCtx> {
  const ctx = yield* KbCtx;
  const { stored } = ctx.index;
  const query = stored.get(matching);
  const edn = queryTextOf(query);
  if (query === undefined || edn === null) {
    return yield* domainError("not_found", `no query node: ${matching}`, { id: matching });
  }
  const reading = readMatch(edn);
  if (!reading.lifted) {
    return yield* domainError(
      "invalid_input",
      `nothing was added: what the query ${matching} asks of a node cannot be told, because ${reading.reason}`,
      { matching },
    );
  }
  const req = requirementsOf(reading.conditions, (id) => stored.get(id));
  return {
    input: {
      ...input,
      tags: [...(input.tags ?? []), ...req.tags],
      props: [...(input.props ?? []), ...req.props],
      ...(input.parent === undefined && req.parent !== null ? { parent: req.parent } : {}),
    },
    admit: holdsAll(reading.conditions, matching),
  };
});
