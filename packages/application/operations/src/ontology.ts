/**
 * `ontology.members` — the one new registry action the ontology core needs.
 *
 * Everything mutating is already expressible as `node.add` / `node.update`;
 * the resolver is the only thing not expressible as a single datalog query, so
 * it gets a surface. This keeps the INSPIRATIONS.md rule intact: anything the
 * UI does is reachable through data. The UI's scope is exactly
 * `kb ontology members <id>`.
 *
 * Lives in its own module (not `operations/index.ts`) so the ontology wave adds
 * a file instead of editing a 700-line shared one.
 */
import { Effect } from "effect";
import { z } from "zod";
import type { ActionDefinition } from "@kb/contracts";
import {
  domainError,
  type DomainError,
  isOntologyNode,
  resolveOntology,
  type MemberReason,
} from "@kb/model";
import { KbCtx } from "@kb/contracts";
import { answered, QueryEngineService } from "@kb/query";

const MemberReasonSchema = z.object({
  kind: z.enum(["member", "tag", "query", "extends", "closure"]),
  via: z.string().optional(),
});

export const ontologyMembersDef = {
  id: "ontology.members",
  title: "Resolve ontology members",
  description:
    "Resolve an #ontology node's membership (tags + pins + query + extends, minus excludes)",
  mode: { kind: "read" } as const,
  inputSchema: z.object({
    id: z.string(),
    /** Include per-member provenance ("why am I here?"). */
    reasons: z.boolean().optional(),
  }),
  outputSchema: z.object({
    id: z.string(),
    members: z.array(z.string()),
    reasons: z.record(z.string(), z.array(MemberReasonSchema)).optional(),
    excluded: z.array(z.string()),
    warnings: z.array(z.string()),
  }),
} satisfies ActionDefinition;

export const ontologyMembersEffect = Effect.fn("ontology.members")(function* (
  input: z.infer<typeof ontologyMembersDef.inputSchema>,
): Effect.fn.Return<
  z.infer<typeof ontologyMembersDef.outputSchema>,
  DomainError,
  KbCtx | QueryEngineService
> {
  const ctx = yield* KbCtx;
  const engine = yield* QueryEngineService;
  const node = ctx.index.stored.get(input.id);
  if (!node) {
    return yield* domainError("not_found", `node not found: ${input.id}`, {
      id: input.id,
    });
  }
  if (!isOntologyNode(node)) {
    return yield* domainError("invalid_input", `node is not tagged #ontology: ${input.id}`, {
      id: input.id,
    });
  }

  // The resolver reads its queries synchronously; the engine answers them
  // where it runs (`answered`).
  const resolution = yield* answered(
    (run) => resolveOntology(ctx.nodes, input.id, { runQuery: run }),
    (edn) => engine.runDatalog({ edn, shown: true }),
  );
  const members = [...resolution.members].toSorted();
  const out: z.infer<typeof ontologyMembersDef.outputSchema> = {
    id: input.id,
    members,
    excluded: [...resolution.excluded].toSorted(),
    warnings: resolution.warnings,
  };
  if (input.reasons === true) {
    const reasons: Record<string, MemberReason[]> = {};
    for (const id of members) {
      reasons[id] = resolution.reasons.get(id) ?? [];
    }
    out.reasons = reasons;
  }
  return out;
});
