import { useEffect } from "react";
import { create } from "zustand";
import { isWritableField } from "@kb/model";
import {
  browserHost,
  schemaOf,
  schemaZoomKind,
  type SchemaIndex,
  type EditShowing,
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
  return kindOf(id) === "tag" && canArrange(id, browserHost().schema()) ? [id] : [];
}

/** Arrange every row, a field's value, or the rows of some tags. With
 * nothing said, a tag's own page arranges the rows of that tag, where it may. */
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
    edit: browserHost().writes.beginEdit(showing),
  });
}

let presses = 0;
/** What was arranged at each mark, and how many presses there had been. A mark is never another's. */
const marks: (Pick<Session, "field" | "tags"> & { readonly presses: number })[] = [];

/** The person pressed something in the editor: what they do now is what stays shown. */
export function pressed() {
  presses += 1;
}

/** The switch goes back to what an undo or a redo changes, unless the person
 * has gone on since they asked for it. */
const showing: EditShowing = {
  mark: () => {
    const { field, tags = [] } = useLayoutSession.getState() ?? {};
    return marks.push({ field, tags, presses }) - 1;
  },
  show: (made, asked) => {
    const scope = marks[made];
    if (scope === undefined || marks[asked]?.presses !== presses) return;
    const { field, tags } = scope;
    if (useLayoutSession.getState()) useLayoutSession.setState({ field, tags });
  },
};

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

export function endLayout() {
  useLayoutSession.getState()?.edit.close();
  useLayoutSession.setState(null);
  // An answer still on its way is to a press in the session that ended.
  pressed();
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
