/**
 * The one process-output seam. CLI, MCP, registry, and the UI server write
 * here; `console.*` stays off everywhere else in backend packages.
 */
import { Predicate } from "effect";
import { excerptOf } from "@kb/model";

export function writeOut(text: string): void {
  process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
}

export function writeErr(text: string): void {
  process.stderr.write(text.endsWith("\n") ? text : `${text}\n`);
}

/** What came out of Trash for a place kb chose, a line each: an answer's `restored`. */
export function restoredLines(output: unknown): string[] {
  if (!Predicate.isObject(output) || !Array.isArray(output.restored)) return [];
  return output.restored.map((node: unknown) => {
    const text = Predicate.isObject(node) && typeof node.text === "string" ? node.text : "";
    return `restored ${excerptOf(text)} from Trash`;
  });
}
