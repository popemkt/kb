/** Validate bindings when a write changes their configuration or any node the validator reads. */
import type { ValidationCheck } from "@kb/contracts";
import { canonicalJson, type NodeLike } from "@kb/model";
import { CANVAS_RUN_FIELDS, canvasRunBindingsOf } from "./run-fields.ts";

const BINDINGS = Object.values(CANVAS_RUN_FIELDS).map(({ field }) => field);

const isBound = (node: NodeLike) => BINDINGS.some((field) => node.props[field] !== undefined);

export const canvasRunFieldCheck: ValidationCheck = {
  kind: "validation",
  owner: "canvas/canvas",
  decide({ before: stored, after: nodeOf, writes }) {
    const written = new Set(writes.map((w) => (w.after ?? w.before)?.id));
    const bound = new Set(
      [
        ...BINDINGS.flatMap((field) => [...stored.holding(field)]),
        ...writes.flatMap(({ after }) => after ?? []),
      ].map(({ id }) => id),
    );
    for (const id of bound) {
      const node = nodeOf(id);
      if (node === undefined || !isBound(node)) continue;
      const before = stored.get(id);
      const bindingChanged = BINDINGS.some(
        (field) =>
          canonicalJson({ value: before?.props[field] }) !==
          canonicalJson({ value: node.props[field] }),
      );
      const dependencies = new Set<string>();
      if (before !== undefined) {
        try {
          canvasRunBindingsOf(before, (dependency) => {
            dependencies.add(dependency);
            return stored.get(dependency);
          });
        } catch {
          // Imported invalid bindings do not block unrelated edits; repair is
          // checked when a write touches their configuration or dependencies.
        }
      }
      if (!bindingChanged && ![...dependencies].some((each) => written.has(each))) continue;
      try {
        canvasRunBindingsOf(node, nodeOf);
      } catch (error) {
        return {
          code: "forbidden",
          rule: "canvas.run-fields",
          message: error instanceof Error ? error.message : String(error),
        };
      }
    }
    return null;
  },
};
