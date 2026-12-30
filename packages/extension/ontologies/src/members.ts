import { Effect } from "effect";
import { z } from "zod";
import type { ActionDefinition } from "@kb/contracts";
import { domainError, type DomainError } from "@kb/model";
import { isOntologyNode, resolveOntology, type MemberReason } from "./ontology.ts";
import { KbCtx } from "@kb/contracts";
import { answered, QueryEngineService } from "@kb/query";

const MemberReasonSchema = z.object({
  kind: z.enum(["member", "tag", "query", "extends", "closure"]),
  via: z.string().optional(),
});

export const ontologyMembersDef = {
  id: "members",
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
