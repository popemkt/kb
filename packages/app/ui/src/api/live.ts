/**
 * Singleton live connection: carries the socket's graph stream into the
 * browser replica's sync machine (session/replica.ts), runs the network moves
 * it asks for (`since`, the /api/graph snapshot), wires the ui store
 * (status indicator, error toasts, the build a hello names), and hands what
 * the server says about this tab's screen to whatever the tab has installed for it (`src/screen.ts`).
 *
 * This is the one place live updates enter the replica, and it hands them over
 * at most once per animation frame: everything that arrived since the last
 * frame — frames, hellos, a fetched snapshot — is one `receiveAll`, which the
 * replica applies as one view update (DESIGN-UI.md → Replica sync). Holding an
 * event for a frame is network latency to the machine, which it already
 * tolerates; a burst of frames no longer costs a projection each.
 */
import { screenRejected, type ScreenAck, type ScreenCommand } from "@kb/contracts";
import { followManifest } from "@/lib/manifest";
import { followServerProtocol, toast, wordsOf } from "@kb/ui-sdk";
import { embedWith } from "@/api/embed";
import { fetchGraphSnapshot } from "@/api/graph";
import { Unreached } from "@/api/reach";
import { KbWsClient, type KbWsClientOptions } from "@/api/ws";
import { useUiStore } from "@/stores/ui.store"; // GAP [[01M1RXMQYDBWX4EWJPEFRDR05H]]
import { browserReplica, pushes, resumePushes, setBrowserLink } from "@/session/runtime";
import type { SyncEvent } from "@/session/replica";

let client: KbWsClient | null = null;

/** What the server says about this tab's screen, and how the tab answers it. */
export interface ScreenTab {
  /** Carry out a command; the answer, now or once there is one, goes back to the server. */
  readonly carryOut: (command: ScreenCommand) => ScreenAck | Promise<ScreenAck>;
  /** A screen published as `tab` was refused: another live connection owns that id. */
  readonly refused: (tab: string) => void;
}
let screenTab: ScreenTab | null = null;

/** Install (or, with null, remove) this tab's screen side. */
export function setScreenTab(next: ScreenTab | null): void {
  screenTab = next;
}

function answerScreenCommand(target: KbWsClient, id: string, command: ScreenCommand): void {
  const answer =
    screenTab === null
      ? screenRejected("this tab carries out no screen commands")
      : screenTab.carryOut(command);
  if (!(answer instanceof Promise)) {
    target.answerScreenCommand(id, answer);
    return;
  }
  // A view that answers later still answers: one that fails says so rather than going quiet.
  void answer.then(
    (ack) => target.answerScreenCommand(id, ack),
    (err: unknown) => target.answerScreenCommand(id, screenRejected(wordsOf(err))),
  );
}

/** The snapshot the machine asked for. A server that is away is asked again, and the header says it is away. */
function fetchSnapshot(deliver: (event: SyncEvent) => void): void {
  void fetchGraphSnapshot().then(
    (snapshot) => deliver({ op: "snapshot", snapshot }),
    (err: unknown) => {
      if (!(err instanceof Unreached)) toast(`graph resync failed: ${wordsOf(err)}`);
      deliver({ op: "snapshot-failed" });
    },
  );
}

/** How long live events wait for a frame before they go without one. */
const FRAME_WAIT_MS = 100;

/**
 * Run `drain` with the next frame, or {@link FRAME_WAIT_MS} from now where
 * none comes. A page nobody sees paints none, and need not know it: framed
 * by another site that hides the frame, it still reads as visible. A runtime
 * with no frames at all drains on its next turn.
 */
function nextFrame(drain: () => void): void {
  if (typeof requestAnimationFrame !== "function") {
    setTimeout(drain, 0);
    return;
  }
  const late = setTimeout(() => {
    cancelAnimationFrame(frame);
    drain();
  }, FRAME_WAIT_MS);
  const frame = requestAnimationFrame(() => {
    clearTimeout(late);
    drain();
  });
}

/** The replica's inbox: events in arrival order, handed over once per frame. */
function frameInbox(): (event: SyncEvent) => void {
  let events: SyncEvent[] = [];
  let scheduled = false;
  const drain = (): void => {
    scheduled = false;
    const burst = events;
    events = [];
    browserReplica()?.receiveAll(burst);
  };
  return (event) => {
    events.push(event);
    if (scheduled) return;
    scheduled = true;
    nextFrame(drain);
  };
}

/** A write may find the server back before the socket does: the socket then tries at once, not after its pause. */
function followPushes(target: KbWsClient): void {
  let parked = false;
  pushes.subscribe(() => {
    const was = parked;
    parked = pushes.state().pace === "parked";
    if (was && !parked) target.connect();
  });
}

/** Store-wired client; overrides let tests inject a fake socket. */
export function createLiveClient(overrides: Partial<KbWsClientOptions> = {}): KbWsClient {
  const deliver = frameInbox();
  const next = new KbWsClient({
    onGraph: deliver,
    onStatus: (status) => {
      // The lane first: what the page asks again once the status says kb is back goes on it.
      if (status === "open") resumePushes();
      useUiStore.getState().setWsStatus(status);
    },
    onPerson: (person, embedding) => {
      useUiStore.getState().setPerson(person);
      embedWith(embedding);
    },
    onServerError: (err) =>
      useUiStore.getState().pushToast("error", `ws ${err.code}: ${err.message}`),
    onProtocol: (protocol) => followServerProtocol(protocol),
    onManifest: (version) => void followManifest(version),
    onExtensionWatch: (folder) => useUiStore.getState().setExtensionWatch(folder),
    onScreenCommand: (id, command) => answerScreenCommand(next, id, command),
    onScreenRefused: (tab) => screenTab?.refused(tab),
    ...overrides,
  });
  setBrowserLink({
    since: (rev) => next.since(rev),
    fetchSnapshot: () => fetchSnapshot(deliver),
    retryAfter: (ms) => setTimeout(() => deliver({ op: "retry" }), ms),
  });
  return next;
}

export function getLiveClient(): KbWsClient {
  if (!client) {
    client = createLiveClient();
    followPushes(client);
  }
  return client;
}

/**
 * Have the page follow its server from here on: once its graph has loaded,
 * and also when it did not, to hear when the server is there. A graph loaded
 * over a socket that is open already missed that socket's hello, so what was
 * committed after it is asked for.
 */
export function ensureLiveConnection(): void {
  const c = getLiveClient();
  if (c.status === "open") browserReplica()?.receive({ op: "reconcile" });
  else c.connect();
}
