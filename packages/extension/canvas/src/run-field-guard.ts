/** Validate bindings when a write changes their configuration or any node the validator reads. */
import { Effect } from "effect";
import type { ActionGuard } from "@kb/contracts";
import { canonicalJson, type NodeLike } from "@kb/model";
import { CANVAS_RUN_FIELDS, canvasRunBindingsOf } from "./run-fields.ts";

const BINDINGS = Object.values(CANVAS_RUN_FIELDS).map(({ field }) => field);

const isBound = (node: NodeLike) => BINDINGS.some((field) => node.props[field] !== undefined);

export const canvasRunFieldGuard: Omit<ActionGuard, "match"> = {
  commit: (call) =>
    Effect.sync(() => {
      const { stored } = call.ctx.index;
      const written = new Map<string, NodeLike | undefined>();
      for (const { before, after } of call.writes) {
        const id = (after ?? before)?.id;
        if (id !== undefined) written.set(id, after);
      }
      const nodeOf = (id: string): NodeLike | undefined =>
        written.has(id) ? written.get(id) : stored.get(id);
      const bound = new Set(
        [
          ...BINDINGS.flatMap((field) => [...stored.holding(field)]),
          ...[...written.values()].flatMap((after) => after ?? []),
        ].map(({ id }) => id),
      );
      for (const id of bound) {
        const node = nodeOf(id);
        if (node === undefined || !isBound(node)) continue;
        const before = call.nodeOf(id);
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
              return call.nodeOf(dependency);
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
            decision: "deny" as const,
            rule: "canvas.run-fields",
            message: error instanceof Error ? error.message : String(error),
          };
        }
      }
      return { decision: "allow" as const };
    }),
};
