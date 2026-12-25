/**
 * How this page reloads into a newer build when it must (DESIGN-UI.md →
 * Delivery, "A tab outlives its build"). `@kb/ui-sdk` → `lib/stale-build`
 * decides that a reload is needed and orders it; this module says what the
 * page means by its steps:
 *
 * - **idle**: no write the server has not confirmed (`BrowserReplica`'s
 *   holds, typed text included), no refused text only a toast still has, no
 *   draft open in a field that keeps its text until it is committed, a pause
 *   in the person's typing and clicking, and a server there to load the page
 *   again. An outline row is no draft: each keystroke is a write.
 * - **reachable**: the server answers for the page (`api/reach`). It is
 *   away once the live socket closed, and back when the socket opens.
 * - **carry**: what the page comes back to. The route is the URL and the
 *   panes are the workspace's, which a reload keeps already; this writes
 *   down where each pane is scrolled and where the caret is.
 * - **announce**: the reload chip (`reload-chip.tsx`).
 */
import { z } from "zod";
import { browserBuildEnv, watchForNewBuild, type ReloadState } from "@kb/ui-sdk";
import { layoutPanes } from "@kb/views";
import { serverAnswers } from "@/api/reach";
import { browserReplica } from "@/session/runtime";
import { caretNow, pageEditor } from "@/stores/page-editor";
import { putBack, type Putting, scrollBack, scrollRegions } from "@/stores/pane-scroll";
import { toastHolds, useUiStore } from "@/stores/ui.store";
import { useWorkspaceStore } from "@/stores/workspace.store";

/** Where the carried state waits in the tab's session storage, read once by the next page. */
const CARRIED = "kb.carried";
/** A pause this long in typing and clicking is idle. */
const QUIET_MS = 1500;
const POLL_MS = 400;
/** How long the next page looks for what it was carried to before it gives up. */
const RESTORE_MS = 10_000;

const CarriedSchema = z.object({
  scroll: z.array(z.object({ top: z.number(), left: z.number() })),
  caret: z.object({ nodeId: z.string(), instanceKey: z.string(), at: z.number() }).nullable(),
});
type Carried = z.infer<typeof CarriedSchema>;

/** When the person last typed or clicked. */
let lastInput = Number.NEGATIVE_INFINITY;

const TEXT_INPUTS = new Set(["text", "search", "url", "email", "tel", "password", "number"]);

/** Whether `active` holds text that is not written until it is committed: a draft. */
function drafting(active: Element | null): boolean {
  if (active instanceof HTMLTextAreaElement) return true;
  if (active instanceof HTMLInputElement) return TEXT_INPUTS.has(active.type);
  // A row's text (`kb-text`) is written as it is typed; any other editable is not.
  return active instanceof HTMLElement && active.isContentEditable && !active.closest(".kb-text");
}

/** Whether a reload now would lose nothing the page holds, as far as the page knows. */
export function idleNow(now: number = performance.now()): boolean {
  return (
    connected() &&
    (browserReplica()?.state.holds ?? 0) === 0 &&
    !toastHolds() &&
    !drafting(document.activeElement) &&
    now - lastInput >= QUIET_MS
  );
}

/** Resolves while the page is idle and the server has just answered that it is there. */
export async function whenIdle(): Promise<void> {
  // The server's answer takes a moment, in which the person may have gone on typing.
  // oxlint-disable-next-line no-await-in-loop -- each look follows the one before
  while (!(idleNow() && (await serverAnswers()) && idleNow())) await pause(POLL_MS);
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** How long a view waits before it asks again of a server the page is already connected to. */
const AGAIN_MS = 1000;

function connected(): boolean {
  return useUiStore.getState().wsStatus === "open";
}

/** Hear each time the live socket opens, or a moment from now when it is open already; returns the unsubscribe. */
export function onReachable(back: () => void): () => void {
  const again = connected() ? setTimeout(back, AGAIN_MS) : undefined;
  const stop = useUiStore.subscribe((state, before) => {
    if (state.wsStatus === "open" && before.wsStatus !== "open") back();
  });
  return () => {
    clearTimeout(again);
    stop();
  };
}

// off-graph: fine — where panes are scrolled and where the caret is, carried across one reload, read once and removed
/** Write down where each pane is scrolled and where the caret is, for the next page. */
export function carryPage(storage: Pick<Storage, "setItem"> = sessionStorage): void {
  const scroll = scrollRegions().map(({ scrollTop: top, scrollLeft: left }) => ({ top, left }));
  const carried: Carried = { scroll, caret: caretNow() };
  try {
    storage.setItem(CARRIED, JSON.stringify(carried));
  } catch {
    // Storage refused: the page comes back where the URL says, unscrolled.
  }
}

/**
 * Whether every pane of this page's workspace is placed. Until then the page
 * is still taking its shape: a pane's body placed on its own first is moved
 * into the layout of several, and a caret placed before the move is lost
 * with it (`usePaneBodies`).
 */
function panesPlaced(): boolean {
  const placed = new Set(
    [...document.querySelectorAll<HTMLElement>("[data-pane]")].map((body) => body.dataset.pane),
  );
  return layoutPanes(useWorkspaceStore.getState().layout).every((pane) => placed.has(pane.id));
}

function caretBack(to: NonNullable<Carried["caret"]>): Putting {
  return () => {
    if (!panesPlaced()) return false;
    const rows = document.querySelectorAll("[data-instance-key]");
    if (![...rows].some((row) => row.getAttribute("data-instance-key") === to.instanceKey)) {
      return false;
    }
    pageEditor().getState().activateNode(to.nodeId, to.at, to.instanceKey);
    return true;
  };
}

/**
 * Put the page back as the page before the reload carried it: each pane's
 * scroll once its content is tall enough, the caret once every pane of this
 * page is placed and its row is among them.
 * What is not back within {@link RESTORE_MS} is left. Carried state is read
 * once, so a later reload of this tab starts fresh.
 */
export function restoreCarried(
  storage: Pick<Storage, "getItem" | "removeItem"> = sessionStorage,
): void {
  let text: string | null = null;
  try {
    text = storage.getItem(CARRIED);
    storage.removeItem(CARRIED);
  } catch {
    return;
  }
  if (text === null) return;
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    return;
  }
  const carried = CarriedSchema.safeParse(json);
  if (!carried.success) return;
  const { scroll, caret } = carried.data;
  putBack(
    [
      ...scroll.map((to, index) => () => scrollBack(scrollRegions()[index], to)),
      ...(caret === null ? [] : [caretBack(caret)]),
    ],
    RESTORE_MS,
  );
}

function noteInput(): void {
  lastInput = performance.now();
}

/**
 * Follow this page's build, as the shell of a built page does once: reload
 * when the protocol or a missing chunk asks for it, when idle, carrying the
 * page, with the chip saying so. Returns the uninstall.
 */
export function followPageBuild(target: Window = window): () => void {
  target.addEventListener("keydown", noteInput, { capture: true });
  target.addEventListener("pointerdown", noteInput, { capture: true });
  const stop = watchForNewBuild(target, {
    ...browserBuildEnv(),
    idle: whenIdle,
    away: () => useUiStore.getState().wsStatus === "closed",
    reachable: serverAnswers,
    onReachable,
    carry: () => carryPage(),
    announce: (state: ReloadState) => useUiStore.getState().setReload(state),
  });
  return () => {
    stop();
    target.removeEventListener("keydown", noteInput, { capture: true });
    target.removeEventListener("pointerdown", noteInput, { capture: true });
  };
}
