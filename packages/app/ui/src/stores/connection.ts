/**
 * What the page says of its connection to the server (DESIGN-UI.md → Shell):
 * the live socket and the push lane read as one, for the header, and the
 * question a tab asks before it closes over writes that are only in it.
 */
import { useSyncExternalStore } from "react";
import type { WsStatus } from "@/api/ws";
import type { LaneState } from "@/session/push-lane";
import { pushes } from "@/session/runtime";
import { toastHolds, useUiStore } from "@/stores/ui.store";

export interface Connection {
  /** `idle` before a connection was ever asked for, as over sample data. */
  readonly tone: "idle" | "live" | "busy" | "away";
  readonly words: string;
}

const SOCKET: Record<Exclude<WsStatus, "closed">, Connection> = {
  idle: { tone: "idle", words: "idle" },
  connecting: { tone: "busy", words: "connecting" },
  open: { tone: "live", words: "live" },
};

const SAVING: Connection = { tone: "busy", words: "saving…" };

/**
 * The server is away once the socket closed, or when it did not answer a
 * write. The first write it answers after that says it is back.
 */
export function connectionOf(status: WsStatus, { pace, waiting }: LaneState): Connection {
  if (pace === "catching-up") return SAVING;
  if (pace === "moving" && status !== "closed") return SOCKET[status];
  const edits = waiting === 1 ? "1 edit" : `${waiting} edits`;
  return { tone: "away", words: waiting === 0 ? "offline" : `offline · ${edits} waiting` };
}

export function useConnection(): Connection {
  const status = useUiStore((s) => s.wsStatus);
  return connectionOf(status, useSyncExternalStore(pushes.subscribe, pushes.state));
}

/** The browser's own question, asked while writes wait for a server that is away, or a refused text for the person. */
function ask(event: BeforeUnloadEvent): void {
  const { waiting, pace } = pushes.state();
  const behind = pace !== "moving" || useUiStore.getState().wsStatus === "closed";
  if ((waiting > 0 && behind) || toastHolds()) event.preventDefault();
}

/**
 * Ask before this tab closes or reloads over writes the server has not had,
 * or a text it refused: they are in the tab and nowhere else. Returns the
 * uninstall.
 */
export function guardWaitingWrites(target: Window = window): () => void {
  target.addEventListener("beforeunload", ask);
  return () => target.removeEventListener("beforeunload", ask);
}
