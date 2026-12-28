import { Predicate } from "effect";
import { requiresApproval, type ActionMode, type ActionReceipt } from "@kb/contracts";
import { excerptOf, isSysPrefixed } from "@kb/model";

/** An action's declared mode: its kind, then the approval it declares and whether it reaches outside its root. */
export function formatMode(mode: ActionMode): string {
  return [
    mode.kind,
    ...(requiresApproval(mode) ? ["approval required"] : []),
    ...(mode.kind === "write" && mode.approval === "delegated" ? ["approval delegated"] : []),
    ...(mode.outsideRoot === true ? ["outside its root"] : []),
  ].join(", ");
}

export function formatReceipt(
  receipt: ActionReceipt,
  opts: { json: boolean; command?: string } = { json: false },
): string {
  if (opts.json) {
    return JSON.stringify(receipt, null, 2);
  }

  if (receipt.status === "failed") {
    const details =
      receipt.details !== undefined ? `\n${JSON.stringify(receipt.details, null, 2)}` : "";
    return `error [${receipt.code}] ${receipt.message}${details}`;
  }

  return formatSuccess(receipt.id, receipt.output, opts.command);
}

/**
 * What a call's tab session filled, one line each, for stderr beside the
 * output: which value "this" was, and what it was read from.
 */
export function filledLines(receipt: ActionReceipt): readonly string[] {
  if (receipt.status !== "succeeded" || receipt.context === undefined) return [];
  return Object.entries(receipt.context).map(
    ([key, { from, value }]) => `kb: ${key} filled from ${from}: ${JSON.stringify(value)}`,
  );
}

function asObject(output: unknown): { [key: PropertyKey]: unknown } | null {
  return Predicate.isObject(output) ? output : null;
}

function formatChildrenCommand(output: unknown): string | null {
  const node = asObject(output)?.node;
  if (!Predicate.isObject(node) || !Array.isArray(node.children)) return null;
  return formatOutlineChildren(node);
}

function formatNodeGet(output: unknown): string {
  const node = asObject(output)?.node;
  return formatOutline(node, 0);
}

function formatGraphResult(output: unknown): string {
  return formatTable(asObject(output)?.rows);
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

/** What came out of Trash for the place kb chose, a line each: an answer's `restored`. */
export function restoredLines(output: unknown): string[] {
  const restored = asObject(output)?.restored;
  if (!Array.isArray(restored)) return [];
  return restored.map((node) => `restored ${excerptOf(asString(asObject(node)?.text))} from Trash`);
}

function formatNodeAdd(output: unknown): string {
  const o = asObject(output);
  const text = asObject(o?.node)?.text;
  const suffix = typeof text === "string" && text !== "" ? `  ${text}` : "";
  return [`added ${asString(o?.id)}${suffix}`, ...restoredLines(output)].join("\n");
}

/** `count` nodes, as a line says it. */
export const countOf = (count: number): string => `${count} node${count === 1 ? "" : "s"}`;

function formatNodeAddTree(output: unknown): string {
  const lines = asObject(asObject(output)?.lines) ?? {};
  const rows = Object.entries(lines).map(([line, id]) => `  line ${line}  ${asString(id)}`);
  return [`added ${countOf(rows.length)}`, ...rows, ...restoredLines(output)].join("\n");
}

function formatNodeUpdate(output: unknown): string {
  return `updated ${asString(asObject(output)?.id)}`;
}

function lockSummary(locks: unknown): string {
  if (!Array.isArray(locks) || locks.length === 0) return "";
  const parts = locks.map((raw) => {
    const lock = asObject(raw);
    const bits = Array.isArray(lock?.parts)
      ? lock.parts.map((part) => asString(part)).join(", ")
      : "";
    const fields =
      Array.isArray(lock?.fields) && lock.fields.length > 0
        ? ` of ${lock.fields.map((field) => asString(field)).join(", ")}`
        : "";
    return `${bits}${fields} by ${asString(lock?.by, asString(lock?.holder))}`;
  });
  return `  [locked: ${parts.join("; ")}]`;
}

function formatNodeLock(output: unknown): string {
  const o = asObject(output);
  const id = asString(o?.id);
  const parts = Array.isArray(o?.parts) ? o.parts.map((part) => asString(part)).join(", ") : "";
  const fields =
    Array.isArray(o?.fields) && o.fields.length > 0
      ? ` of ${o.fields.map((field) => asString(field)).join(", ")}`
      : "";
  return `locked ${id} (${parts}${fields}) by ${asString(o?.holder)}`;
}

function formatNodeUnlock(output: unknown): string {
  const o = asObject(output);
  const id = asString(o?.id);
  if (o?.released !== true) return `${id} has no lock held by ${asString(o?.holder)} to release`;
  const parts =
    Array.isArray(o.parts) && o.parts.length > 0
      ? ` (${o.parts.map((part) => asString(part)).join(", ")})`
      : "";
  return `unlocked ${id}${parts}`;
}

function formatNodeDelete(output: unknown): string {
  const o = asObject(output);
  const id = asString(o?.id);
  return o?.outcome === "absent" ? `nothing to delete: there is no node ${id}` : `deleted ${id}`;
}

function formatDefine(actionId: string, output: unknown): string {
  const kind = actionId.startsWith("field") ? "field" : "tag";
  return `defined ${kind} ${asString(asObject(output)?.id)}`;
}

function formatSuccess(actionId: string, output: unknown, command?: string): string {
  if (command === "children") {
    const formatted = formatChildrenCommand(output);
    if (formatted !== null) return formatted;
  }
  if (actionId === "node.get") return formatNodeGet(output);
  if (actionId === "graph.query" || actionId === "graph.run" || actionId === "graph.search") {
    return formatGraphResult(output);
  }
  if (actionId === "node.add") return formatNodeAdd(output);
  if (actionId === "node.addTree") return formatNodeAddTree(output);
  if (actionId === "node.export") return asString(asObject(output)?.text);
  if (actionId === "node.update") return formatNodeUpdate(output);
  if (actionId === "node.lock") return formatNodeLock(output);
  if (actionId === "node.unlock") return formatNodeUnlock(output);
  if (actionId === "node.delete") return formatNodeDelete(output);
  if (actionId === "field.define" || actionId === "tag.define")
    return formatDefine(actionId, output);
  return JSON.stringify(output, null, 2);
}

function formatOutline(node: unknown, depth: number): string {
  if (typeof node !== "object" || node === null) return String(node);
  const n = node as {
    id?: string;
    text?: string;
    missing?: boolean;
    children?: unknown[];
    props?: Record<string, unknown>;
    locks?: unknown;
  };
  if (n.missing === true) return `${"  ".repeat(depth)}- [${n.id}] (missing)`;
  const props =
    n.props !== undefined && Object.keys(n.props).length > 0 ? `  ${compactProps(n.props)}` : "";
  const locked = lockSummary(n.locks);
  const lines = [`${"  ".repeat(depth)}- ${n.text ?? ""}  [${n.id ?? "?"}]${props}${locked}`];
  if (Array.isArray(n.children)) {
    for (const c of n.children) {
      lines.push(formatOutline(c, depth + 1));
    }
  }
  return lines.join("\n");
}

function formatOutlineChildren(node: Record<string, unknown>): string {
  const id = asString(node.id, "?");
  const text = asString(node.text);
  const kids = Array.isArray(node.children) ? node.children : [];
  const lines = [`${text}  [${id}]`];
  for (const child of kids) {
    if (!Predicate.isObject(child)) continue;
    if (child.missing === true) lines.push(`  - [${asString(child.id)}] (missing)`);
    else {
      const locked = lockSummary(child.locks);
      lines.push(`  - ${asString(child.text)}  [${asString(child.id, "?")}]${locked}`);
    }
  }
  if (kids.length === 0) lines.push("  (no children)");
  return lines.join("\n");
}

function compactProps(props: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(props)) {
    parts.push(`${shortId(k)}=${JSON.stringify(v)}`);
  }
  return `{${parts.join(", ")}}`;
}

function shortId(id: string): string {
  if (isSysPrefixed(id)) return id;
  return id.length > 12 ? `${id.slice(0, 8)}…` : id;
}

function formatTable(rows: unknown): string {
  if (!Array.isArray(rows)) return String(rows);
  if (rows.length === 0) return "(no rows)";
  return aligned(rows.map((r) => (Array.isArray(r) ? r : [r]).map(cellString))).join("\n");
}

/** `rows` as lines, each column as wide as its widest cell. */
export function aligned(rows: readonly (readonly string[])[]): string[] {
  const widths: number[] = [];
  for (const row of rows)
    row.forEach((cell, i) => {
      widths[i] = Math.max(widths[i] ?? 0, cell.length);
    });
  return rows.map((row) => row.map((cell, i) => cell.padEnd(widths[i] ?? 0)).join("  "));
}

function cellString(cell: unknown): string {
  if (cell === null || cell === undefined) return "";
  if (typeof cell === "string") return cell;
  return JSON.stringify(cell);
}
