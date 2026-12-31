import { useEffect } from "react";
import { create } from "zustand";
import { getPath, navigate, usePath, usePaneFocused } from "@kb/ui-sdk";
import { focusedOutlineHost, outlineOnScreen } from "./outline-hosts";
import { familyId } from "./row-layout";
import type { Preview } from "./layout-preview";
interface Session {
  preview?: Preview;
  host: string;
  target: string;
  path: string;
}

export const useLayoutSession = create<Session | null>(() => null);
let lastOutline = "/";

export function startLayout(target = familyId) {
  const host = focusedOutlineHost();
  if (!outlineOnScreen(host)) navigate(lastOutline);
  useLayoutSession.setState({ host: focusedOutlineHost(), target, path: getPath() });
}

export function endLayout() {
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
