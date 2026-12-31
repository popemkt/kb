import { useEffect } from "react";
import { create } from "zustand";
import { isWritableField } from "@kb/model";
import {
  browserHost,
  schemaOf,
  schemaZoomKind,
  type PageEntry,
  type SchemaIndex,
  type PageWrites,
  getPath,
  navigate,
  usePath,
  usePaneFocused,
} from "@kb/ui-sdk";
import { outlineHostOf, focusedOutlineHost, outlineOnScreen } from "./outline-hosts";
import { previewIn, type Preview } from "./layout-preview";
import { layoutFields } from "./row-layout";

interface Session {
  readonly preview: Preview;
  edit: ReturnType<PageWrites["beginEdit"]>;
  host: string;
  /** The field whose value is arranged, when it is not a row. */
  readonly field: string | undefined;
  /** The tags whose rows are arranged together, or none for every row. */
  readonly tags: readonly string[];
  path: string;
}

export const useLayoutSession = create<Session | null>(() => null);
let lastOutline = "/";

export function layoutWrites() {
  const session = useLayoutSession.getState();
  if (!session) throw new Error("The layout editor is closed");
  return session.edit.writes;
}

const kindOf = (id: string) => schemaZoomKind(schemaOf(browserHost().graph.state()).get(id));

function pageTags(host: string) {
  const id = outlineHostOf(host)?.root ?? browserHost().graph.state().rootNodeId;
  return kindOf(id) === "tag" ? [id] : [];
}

/** Arrange every row, a field's value, or the rows of some tags. With
 * nothing said, a tag's own page arranges the rows of that tag. */
export function startLayout(target?: string | readonly string[]) {
  if (useLayoutSession.getState()) return;
  const host = focusedOutlineHost();
  if (!outlineOnScreen(host)) navigate(lastOutline);
  const focused = focusedOutlineHost();
  useLayoutSession.setState({
    host: focused,
    preview: previewIn(),
    field: typeof target === "string" && kindOf(target) === "field" ? target : undefined,
    tags: tagsOf(target) ?? pageTags(focused),
    path: getPath(),
    edit: browserHost().writes.beginEdit(),
  });
}

function tagsOf(target?: string | readonly string[]) {
  if (typeof target !== "string") return target;
  return kindOf(target) === "tag" ? [target] : [];
}

export function arrangeTags(tags: readonly string[]) {
  useLayoutSession.setState({ field: undefined, tags });
}

export function arrangeField(field: string) {
  useLayoutSession.setState({ field, tags: [] });
}

/** Whether a tag or a field may hold a layout: not one of kb's own, nor one that is locked. */
export function canArrange(id: string, { get }: SchemaIndex): boolean {
  const { rows } = layoutFields;
  const node = get(id);
  return (
    node !== undefined &&
    isWritableField(node, rows, get(rows)) &&
    browserHost().rules.gesture({ kind: "value", id, field: rows }, get) === null
  );
}

/**
 * Keep the switch on what an undo or a redo changes, from whichever key or
 * button it came: each step is of what was arranged as it was made, and one
 * that goes from one stack to the other brings that back.
 */
export function followHistory() {
  const madeFor = new WeakMap<PageEntry, Pick<Session, "field" | "tags">>();
  let undone: readonly PageEntry[] = [];
  return browserHost().graph.subscribe(() => {
    const session = useLayoutSession.getState();
    if (!session) return;
    const { undo, redo } = browserHost().writes.history();
    const moved =
      redo.findLast((step) => !undone.includes(step)) ??
      undo.findLast((step) => undone.includes(step));
    undone = redo;
    const { field, tags } = session;
    for (const step of undo) if (!madeFor.has(step)) madeFor.set(step, { field, tags });
    const scope = moved && madeFor.get(moved);
    if (scope && (scope.field !== field || scope.tags !== tags)) useLayoutSession.setState(scope);
  });
}

export function endLayout() {
  useLayoutSession.getState()?.edit.close();
  useLayoutSession.setState(null);
}

/** The last outline to visit from Settings or Atlas. Leaving it ends a session. */
export function useLayoutPage(host: string) {
  const session = useLayoutSession();
  const path = usePath();
  const focused = usePaneFocused();
  useEffect(() => {
    if (focused) lastOutline = path;
  }, [focused, path]);
  useEffect(
    () => () => {
      const current = useLayoutSession.getState();
      if (current?.host === host && current.path === path) endLayout();
    },
    [host, path],
  );
  return { active: session !== null, session: session?.host === host ? session : null };
}
