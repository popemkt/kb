/**
 * A refused write, worded for a person (DESIGN-UI.md → The commit decides
 * what a person may write).
 *
 * The commit's refusal is data (`WriteRefusal`, in `@kb/model`): the node,
 * and the part of the rule the write broke. Its own sentence
 * (`writeRefusalMessage`) is for an agent or a command line: it names ids
 * and the override. A person is told what the refused node is called, who
 * seeds it (its owner, `:node/owner`), and what they can do instead, never
 * the override, which is its owner's.
 *
 * Every surface that shows a failed receipt shows {@link failureText}, so a
 * refusal reads the same from the outline, a field, a canvas or an
 * extension's page.
 */
import { Service } from "@kb/plugin";
import type { ReactNode } from "react";
import { Predicate } from "effect";
import { unreadableLockMessage, writeRefusalOf, type NodeId, type WriteRefusal } from "@kb/model";
import type { NodeIndex } from "@kb/query";
import { BrowserHostService } from "../host";
import { currentService } from "./plugins.ts";
import { FROM_SOURCE, keptByReason } from "./contextual-ref";

/** A permission family explains its decision at the write and beside the affected content. */
export const WriteHelp = Service<{
  mark(row: string, field?: string, reason?: string | null): ReactNode;
  open(id: string, field?: string): boolean;
  words(refusal: WriteRefusal): string | undefined;
}>()("ui.write-help");

export const writeHelp = () => currentService(WriteHelp);

/** The names a refusal is worded with, read from the graph. */
export interface RefusalNames {
  /** The label a node is shown by: its text, else its id. */
  readonly label: (id: NodeId) => string;
  /** Who seeds a node, by its owner's label, or null when no family does. */
  readonly owner: (id: NodeId) => string | null;
}

/** {@link RefusalNames} as `index` reads them; ids alone without one. */
export function refusalNames(index: NodeIndex | null): RefusalNames {
  const label = (id: NodeId) => {
    const text = index?.getNode(id)?.text.trim() ?? "";
    return text === "" ? id : text;
  };
  return {
    label,
    owner: (id) => {
      const owner = index?.related(id, ":node/owner")[0];
      return owner === undefined ? null : label(owner);
    },
  };
}

/** `refusal` as a person reads it: what is kept, by whom, and what they can do instead. */
export function personRefusal(refusal: WriteRefusal, names: RefusalNames): string {
  const words = writeHelp()?.words(refusal);
  if (words !== undefined) return words;
  const node = names.label(refusal.id);
  // A node no family seeds (an extension's own node) comes with kb itself.
  const owner = names.owner(refusal.id) ?? "kb";
  switch (refusal.rule) {
    case "kept":
      return refusal.holderState === "unreadable"
        ? unreadableLockMessage(refusal.id)
        : keptByReason(refusal.by);
    case "virtual":
      return `${node} is read ${FROM_SOURCE}.`;
    case "trash":
      return `${node} can't be deleted.`;
    case "mint":
      return `${refusal.id} is an id kb keeps for what it ships, so a new node can't take it.`;
    case "place":
      return `${node} stays where ${owner} put it. You can move your own nodes around it.`;
    case "stamp":
      return `${node} keeps the date ${owner} made it.`;
    case "list":
      return `${node} keeps the ${names.label(refusal.field)} ${owner} gave it, in that order. You can add your own, or make your own tag that extends it.`;
    case "setting":
      return `${owner} sets the ${names.label(refusal.field)} of ${node}.`;
    case "delete":
    default:
      return `${node} comes with ${owner}, so it can't be deleted. You can add your own beside it.`;
  }
}

/** A failed receipt, or what of one a toast reads. */
interface Failure {
  readonly code?: string;
  readonly message: string;
  readonly details?: unknown;
}

/** Whether a call failed because a node it names is not there: `id`, when that is asked, else any. */
export function isMissing(failure: Failure, id?: string): boolean {
  const { details } = failure;
  if (failure.code !== "not_found" || !Predicate.isObject(details)) return false;
  return id === undefined ? typeof details["id"] === "string" : details["id"] === id;
}

/**
 * What a failed receipt says to a person: a refused write worded for them
 * ({@link personRefusal}, named from the page's graph, or by ids where no
 * page hosts the caller), a node that is gone without its id, which says
 * nothing to them, and anything else as its message, or as the `reason` of
 * the one call of a batch it was refused for.
 */
export function failureText(failure: Failure): string {
  const { details } = failure;
  const refusal = failure.code === "forbidden" ? writeRefusalOf(details) : null;
  if (isMissing(failure)) return "The node it was for is not there any more.";
  if (refusal === null) {
    return Predicate.isObject(details) && "reason" in details && typeof details.reason === "string"
      ? details.reason
      : failure.message;
  }
  return personRefusal(
    refusal,
    refusalNames(currentService(BrowserHostService)?.graph.state().index ?? null),
  );
}
