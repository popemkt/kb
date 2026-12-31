import { GraphWrites, KbCtx, type ExtensionAction } from "@kb/contracts";
import {
  canonicalJson,
  currentIso,
  domainError,
  freshId,
  syncDomain,
  type DomainError,
} from "@kb/model";
import { Effect } from "effect";
import { z } from "zod";
import { pageId } from "./template.ts";

const openInput = z.object({
  tag: z.string(),
  from: z.string().optional().describe("Copy this row and its children into the template."),
  id: z.string().optional(),
});

export type OpenInput = z.infer<typeof openInput>;

/** The plans, a chunk of their own; a page that may write a template soon asks for them ahead. */
export const loadPlans = () => import("./plans.ts");
const planner = Effect.promise(loadPlans);
const opened = z.object({ page: z.string(), id: z.string() });
const open = Effect.fn("ext.tags.template")(function* (
  input: OpenInput,
): Effect.fn.Return<z.infer<typeof opened>, DomainError, GraphWrites> {
  const { template } = yield* planner;
  const page = pageId(input.tag);
  const id = input.from === undefined ? page : (input.id ?? (yield* freshId));
  const at = yield* currentIso;
  yield* (yield* GraphWrites).commit((stored, rules) =>
    syncDomain(() => template(stored, input, id, at, rules.ownFields)),
  );
  return { page, id };
});

const scope = { tag: z.string().optional(), node: z.string().optional() };
export const templatePreview = z.object({
  filled: z.number(),
  added: z.number(),
  changed: z.number(),
  removed: z.number(),
  affected: z.number(),
  blocked: z.array(z.object({ id: z.string(), text: z.string() })).optional(),
});
const previewInput = z.object(scope);
const updateInput = z.object({ ...scope, expected: templatePreview });
export type Scope = z.infer<typeof previewInput>;
export type Summary = z.infer<typeof templatePreview>;

const preview = Effect.fn("ext.tags.preview")(function* (
  input: Scope,
): Effect.fn.Return<Summary, DomainError, KbCtx> {
  const { updates } = yield* planner;
  const { index, rules } = yield* KbCtx;
  const at = yield* currentIso;
  return yield* syncDomain(() => updates(index.stored, input, at, rules).answer);
});
const update = Effect.fn("ext.tags.update")(function* (
  input: z.infer<typeof updateInput>,
): Effect.fn.Return<Summary, DomainError, GraphWrites | KbCtx> {
  const at = yield* currentIso;
  const { updates } = yield* planner;
  const result = yield* (yield* GraphWrites).commit(
    Effect.fnUntraced(function* (stored) {
      const { rules } = yield* KbCtx;
      const plan = yield* syncDomain(() => updates(stored, input, at, rules));
      if (canonicalJson(plan.answer) !== canonicalJson(input.expected))
        return yield* domainError("conflict", "The changes have moved. Preview the update again.");
      return plan.answer.affected ? plan : null;
    }),
  );
  return result?.answer ?? input.expected;
});

export const templateActions = [
  {
    id: "template",
    title: "Open template",
    description: "Open a tag’s Template page. Give from to add a copy of a row and its children.",
    mode: { kind: "write" },
    inputSchema: openInput,
    outputSchema: opened,
    mints: "id",
    effect: open,
  },
  {
    id: "preview",
    title: "Preview template update",
    description:
      "Count the fields to fill and rows to add, change or delete on one note or all notes with a tag.",
    mode: { kind: "read" },
    inputSchema: previewInput,
    outputSchema: templatePreview,
    effect: preview,
  },
  {
    id: "update",
    title: "Update from template",
    description:
      "Apply a preview to one note or all notes with a tag. Pass the preview as expected.",
    mode: { kind: "write" },
    inputSchema: updateInput,
    outputSchema: templatePreview,
    effect: update,
  },
] satisfies readonly ExtensionAction[];
