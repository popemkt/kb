import { useEffect } from "react";
import { create } from "zustand";
import {
  browserHost,
  schemaOf,
  schemaZoomKind,
  type PageWrites,
  getPath,
  navigate,
  usePath,
  usePaneFocused,
} from "@kb/ui-sdk";
import { outlineHostOf, focusedOutlineHost, outlineOnScreen } from "./outline-hosts";
import { familyId } from "./row-layout";
import type { Preview } from "./layout-preview";
interface Session {
  preview?: Preview;
  edit: ReturnType<PageWrites["beginEdit"]>;
  host: string;
  target: string;
  path: string;
}

export const useLayoutSession = create<Session | null>(() => null);
let lastOutline = "/";

export function layoutWrites() {
  const session = useLayoutSession.getState();
  if (!session) throw new Error("The layout editor is closed");
  return session.edit.writes;
}

function pageTarget(host: string) {
  const graph = browserHost().graph.state();
  const id = outlineHostOf(host)?.root ?? graph.rootNodeId;
  return schemaZoomKind(schemaOf(graph).get(id)) === "tag" ? id : familyId;
}

export function startLayout(target?: string) {
  if (useLayoutSession.getState()) return;
  const host = focusedOutlineHost();
  if (!outlineOnScreen(host)) navigate(lastOutline);
  const focused = focusedOutlineHost();
  useLayoutSession.setState({
    host: focused,
    target: target ?? pageTarget(focused),
    path: getPath(),
    edit: browserHost().writes.beginEdit(),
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
  const local = session?.host === host ? session : null;
  return { active: session !== null, target: local?.target, preview: local?.preview ?? null };
}
