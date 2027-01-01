import { GraphWrites, type ExtensionAction } from "@kb/contracts";
import { currentIso, freshId, syncDomain, type DomainError } from "@kb/model";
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
  fingerprint: z.string(),
  filled: z.number(),
  added: z.number(),
  changed: z.number(),
  removed: z.number(),
  affected: z.number(),
  blocked: z.array(z.object({ id: z.string(), text: z.string() })).optional(),
});
const previewInput = z.object(scope);
const updateInput = z.object({ ...scope, expected: templatePreview });
export type UpdateInput = z.infer<typeof updateInput>;
export type Scope = z.infer<typeof previewInput>;
export type Summary = z.infer<typeof templatePreview>;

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
    effect: (input: Scope) => Effect.flatMap(planner, (plans) => plans.preview(input)),
  },
  {
    id: "update",
    title: "Update from template",
    description:
      "Apply a preview to one note or all notes with a tag. Pass the preview as expected.",
    mode: { kind: "write" },
    inputSchema: updateInput,
    outputSchema: templatePreview,
    effect: (input: UpdateInput) => Effect.flatMap(planner, (plans) => plans.update(input)),
  },
] satisfies readonly ExtensionAction[];
