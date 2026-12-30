import { BUNDLED_RULES, BUNDLED_TEXT_FORMATS } from "@kb/bundled";
import { Effect, Equal, Layer, Predicate } from "effect";
import {
  type ActionRequest,
  type ActionReceipt,
  CaptureTarget,
  type CapturePlanner,
  type FilledInput,
  type IsomorphicActionEnv,
  type KbContext,
  ContextReferencePoint,
  CurrentContextReferences,
  CurrentInterception,
  PAGE_WIRE,
  RestoredSchema,
  Screens,
  type ScreensPort,
  contextReferencesOf,
  ViewCatalog,
  failed,
  kbCtxLayer,
  kbStoreLayer,
  onWire,
} from "@kb/contracts";
import { DatalogError } from "@kb/datalog"; // GAP [[01M1RXNP3EMV1ES85BVE9CXMYE]]
import { excerptOf, seenOf, writesOf, type KbNode, type StoreTx } from "@kb/model";
import { type NodeIndex, type QueryEngine, QueryEngineService, QueryError } from "@kb/query"; // GAP [[01M1RXNP3EMV1ES85BVE9CXMYE]]
import { StoreTxLog } from "@kb/tx-log";
import {
  interceptionFrom,
  invokeReceiptWith,
  isomorphicActionsFor,
  noteStoreSynced,
} from "@kb/operations";
import { reportLocalFailure, postAction, type ActionResponse } from "@/api/action";
import { Unreached } from "@/api/reach";
import { inTabSession, mint } from "@/api/tab-session";
import {
  answerMessage,
  type HeldText,
  pageCapturePlanner,
  type QueryAnswer,
  type QueryAnswers,
  RUN_PAUSE_MS,
  toast,
  toastHolding,
  toastRowTaken,
  wordsOf,
  uiKernelReader,
  failureText,
  isMissing,
} from "@kb/ui-sdk";
import { servedAsRead } from "@/lib/manifest";
import { livePageCatalog } from "@/lib/view-catalog";
import { BrowserStore, type LocalCommitChange } from "./browser-store";
import { type Again, PushLane, type Push } from "./push-lane";
import { BrowserReplica, type Hold, type ReplicaLink } from "./replica";

export type { LocalCommitChange } from "./browser-store";

/** How the graph store follows the session: local commits, server deltas, snapshots. */
export interface BrowserSessionView {
  readonly onLocalCommit: () => void;
  readonly applyServerTx: (tx: StoreTx, rev: number, virtual?: readonly KbNode[]) => void;
  readonly installServerSnapshot: (
    nodes: KbNode[],
    rev: number,
    virtual: readonly KbNode[],
  ) => void;
  /** A change made elsewhere reached what the page shows (`ReplicaView.arrived`). */
  readonly arrived: () => void;
}

interface BrowserSession {
  readonly ctx: KbContext<NodeIndex>;
  readonly store: BrowserStore;
  /** The action env but the capture target, which each local call is given (`runLocal`). */
  readonly layer: Layer.Layer<Exclude<IsomorphicActionEnv, CaptureTarget>>;
  readonly onLocalCommit: () => void;
  readonly replica: BrowserReplica;
}

let session: BrowserSession | null = null;
let link: ReplicaLink | null = null;
let lane = new PushLane(postAction, mint);

/**
 * Where an action can run is decided by what its handler needs, not by its
 * mode: `isomorphicActionsFor` are those whose handlers need only the store and
 * index (`IsomorphicActionEnv`), whether they read or write.
 */
const localActions = new Map(
  isomorphicActionsFor(BUNDLED_TEXT_FORMATS).map((action) => [action.def.id, action]),
);

/**
 * The guards and interceptors a local call goes through: the page kernel's,
 * where the families the server reports loaded contribute the same plugins
 * the server loads (governance's guards among them), so the replica decides
 * a local call as the server does. The server decides again on the push.
 */
const localInterception = interceptionFrom(uiKernelReader);

/**
 * The context references a local call is filled from: the page kernel's, the
 * same families' declarations the server loads, so both resolve "this" alike.
 */
const localReferences = contextReferencesOf(() =>
  uiKernelReader.contributions(ContextReferencePoint),
);

function noteBrowserStoreSynced(current: BrowserSession): void {
  noteStoreSynced(current.ctx, Effect.runSync(current.ctx.store.fingerprint));
}

/**
 * An answer that is not rows, as the action boundary reads it
 * (`classifyQueryError`): wrong datalog is the caller's; a refusal of any
 * other kind, or a run stopped at its budget, is not.
 */
function refusal(answer: Exclude<QueryAnswer, { kind: "rows" }>): Error {
  if (answer.kind === "error" && answer.name === "DatalogError") {
    return new DatalogError(answer.message);
  }
  const error = new Error(answerMessage(answer));
  error.name = answer.kind === "error" ? answer.name : "QueryOverBudget";
  return error;
}

/**
 * The page's query engine as an action asks it (`QueryEngineService`): each
 * query answered by the replica's engine, once, as of now. An action's query
 * may carry inputs, which no reader of the page's answers shares, so it is
 * asked outside them (`QueryAnswers.once`).
 */
function pageEngine(queries: QueryAnswers): QueryEngine {
  return {
    runDatalog: (query) =>
      Effect.promise(() => queries.once(query)).pipe(
        Effect.flatMap((answer) =>
          answer.kind === "rows"
            ? Effect.succeed(answer.rows)
            : Effect.fail(new QueryError({ cause: refusal(answer) })),
        ),
      ),
  };
}

/**
 * The nodes of `nodes` the store holds, and the virtual ones (`virtual`, by
 * id) the index alone holds: what the page's store and index each take of a
 * snapshot or a frame, as the server's do.
 */
function splitVirtual(
  nodes: readonly KbNode[],
  virtual: ReadonlySet<string>,
): { readonly stored: KbNode[]; readonly served: KbNode[] } {
  const stored: KbNode[] = [];
  const served: KbNode[] = [];
  for (const node of nodes) (virtual.has(node.id) ? served : stored).push(node);
  return { stored, served };
}

/**
 * Install the browser infrastructure around the graph store's one index and
 * its engine, from `snapshot`. `index` was built over its stored nodes; the
 * virtual ones (`snapshot.virtual`, by id) reach it here, as virtual.
 */
export function replaceBrowserSession(
  snapshot: {
    readonly nodes: readonly KbNode[];
    readonly rev: number;
    readonly virtual: readonly string[];
  },
  index: NodeIndex,
  queries: QueryAnswers,
  view: BrowserSessionView,
): void {
  const { nodes, rev, virtual } = snapshot;
  const { stored, served } = splitVirtual(nodes, new Set(virtual));
  if (served.length > 0) index.withVirtual(served);
  const store = new BrowserStore(stored);
  const ctx: KbContext<NodeIndex> = {
    root: "browser",
    store,
    index,
    get rules() {
      return BUNDLED_RULES;
    },
    log: new StoreTxLog(store.txTail),
    get nodes(): KbNode[] {
      return index.storedNodes();
    },
  };
  const nextSession: BrowserSession = {
    ctx,
    store,
    layer: Layer.mergeAll(
      kbStoreLayer(store),
      kbCtxLayer(ctx),
      Layer.succeed(QueryEngineService, pageEngine(queries)),
      Layer.succeed(ViewCatalog, livePageCatalog),
    ),
    onLocalCommit: view.onLocalCommit,
    replica: new BrowserReplica(
      nodes,
      rev,
      {
        stands: (tx) => store.stands(tx),
        apply: view.applyServerTx,
        install: view.installServerSnapshot,
        local: (id) => index.getNode(id),
        arrived: view.arrived,
      },
      () => link,
      virtual,
    ),
  };
  session = nextSession;
  noteBrowserStoreSynced(nextSession);
}

/**
 * Advance the replicated store and index together when a server tx arrives.
 * The store and the index take its stored part. `virtual`, given when the tx
 * moved the virtual set, is that whole set, which the index takes as
 * virtual; without it, the ids the index already holds as virtual stay so.
 */
export function ingestBrowserTx(tx: StoreTx, virtual?: readonly KbNode[]): void {
  const current = session;
  if (current === null) return;
  const index = current.ctx.index;
  const ids = virtual === undefined ? null : new Set(virtual.map((node) => node.id));
  const served = (id: string) => (ids === null ? index.isVirtual(id) : ids.has(id));
  const stored: StoreTx = {
    upserts: tx.upserts.filter((node) => !served(node.id)),
    deletes: tx.deletes.filter((id) => !served(id)),
  };
  current.store.apply(stored);
  index.applyTx(stored);
  if (virtual !== undefined) index.withVirtual(virtual);
  noteBrowserStoreSynced(current);
}

/** Replace the replicated store and index with an authoritative server snapshot. */
export function installBrowserNodes(
  nodes: readonly KbNode[],
  virtual: readonly KbNode[] = [],
): void {
  const current = requireSession();
  const { stored } = splitVirtual(nodes, new Set(virtual.map((node) => node.id)));
  current.store.replace(stored);
  current.ctx.index.rebuild(stored);
  current.ctx.index.withVirtual(virtual);
  noteBrowserStoreSynced(current);
}

/** The current session's sync machine; null before the first hydrate. */
export function browserReplica(): BrowserReplica | null {
  return session?.replica ?? null;
}

/**
 * This tab's screen as its own calls read it, once the screen plugin serves
 * it (`screen.ts`): what a local call made in the tab's session fills from.
 * Without it a local call fills nothing.
 */
let localScreens: ScreensPort | null = null;

export function setLocalScreens(screens: ScreensPort | null): void {
  localScreens = screens;
}

/** The network the sync machine talks through (the live socket and /api/graph). */
export function setBrowserLink(next: ReplicaLink | null): void {
  link = next;
}

function requireSession(): BrowserSession {
  if (session === null) throw new Error("browser kb session is not hydrated");
  return session;
}

/**
 * The one ordered network lane for this tab's writes (DESIGN-UI.md → Replica
 * sync → Push lane). The server is handed the writes in the order the tab
 * committed them, so it judges each against the graph the person saw when
 * they made it. A receipt that confirms the write settles its hold.
 */
function send(invocation: ActionRequest, hold: Hold, again?: Again): Promise<ActionResponse> {
  return confirmed(lane.push(invocation, { waits: true, again }), hold);
}

/** `push`'s answer, once its hold is settled by it, or dropped. */
function confirmed(push: Push, hold: Hold): Promise<ActionResponse> {
  const { replica } = requireSession();
  return push.answer.then(
    (response) => {
      if (response.status === "succeeded" && confirmsMint(push.invocation, response.output))
        replica.settle(hold, response.rev);
      else replica.drop(hold);
      return response;
    },
    (error: unknown) => {
      replica.drop(hold);
      throw error;
    },
  );
}

/** An older server can accept a push and mint its own ids. Catch up to its graph in that case. */
function confirmsMint(invocation: ActionRequest, output: unknown): boolean {
  const key = localActions.get(invocation.id)?.def.mints;
  if (
    key === undefined ||
    !Predicate.hasProperty(invocation.input, key) ||
    !Predicate.hasProperty(output, key)
  )
    return true;
  const sent = invocation.input[key];
  return sent === undefined || Equal.equals(sent, output[key]);
}

/**
 * The last write that coalesces: while it is the lane's last and is not
 * sent, the next write of its key takes its place there, and its hold takes
 * that write's ids too (`PushLane.rejoin`).
 */
interface Coalescing {
  readonly key: string;
  readonly push: Push;
  readonly hold: Hold;
  /** Its server answer, read once, whichever of the writes it carries asks. */
  readonly settled: Promise<ActionReceipt>;
}

let coalescing: Coalescing | null = null;

/** The server is back: what waited for it is sent now (`api/live.ts`). */
export function resumePushes(): void {
  lane.resume();
}

/** What the lane holds and does, for the header and a tab about to close (`stores/connection.ts`). */
export const pushes = {
  state: () => lane.state(),
  subscribe: (listener: () => void) => lane.subscribe(listener),
};

/** Wait until the ordered push lane drains. Test-only observation seam. */
export function waitForBrowserPushes(): Promise<void> {
  return lane.drained();
}

/** @internal Forget what is on the push lane between tests. */
export function resetPushLaneForTests(): void {
  coalescing = null;
  lane.clear();
  lane = new PushLane(postAction, mint);
}

/**
 * Browser action entry point. The shared invoker is wired here once its w5
 * prerequisite export lands; port-backed actions remain server-owned.
 */
export async function invokeLocal(invocation: ActionRequest): Promise<ActionReceipt> {
  return (await runLocal(invocation, pageCapturePlanner)).receipt;
}

/** What a call is told while the page has no graph to make it in. */
const NOT_LOADED = "This page has not loaded kb yet. Try again when it has.";

/** {@link invokeLocal}, asking `capture` where a node made with no chosen place goes. */
function runLocal(
  invocation: ActionRequest,
  capture: CapturePlanner,
): Promise<{ readonly receipt: ActionReceipt; readonly commits: LocalCommitChange[] }> {
  const current = session;
  const commits: LocalCommitChange[] = [];
  if (current === null) {
    return Promise.resolve({ receipt: failed(invocation.id, "internal", NOT_LOADED), commits });
  }
  const store = current.store.scoped((change) => commits.push(change));
  const call = invokeReceiptWith(
    localActions,
    current.ctx,
    onWire(PAGE_WIRE, inTabSession(invocation)),
  ).pipe(
    Effect.provideService(CurrentInterception, localInterception),
    Effect.provideService(CurrentContextReferences, localReferences),
    Effect.provideService(CaptureTarget, capture),
  );
  const screened =
    localScreens === null ? call : call.pipe(Effect.provideService(Screens, localScreens));
  return Effect.runPromise(
    screened.pipe(Effect.provide(kbStoreLayer(store)), Effect.provide(current.layer)),
  ).then((receipt) => {
    // Only a write commits; a read leaves the graph store nothing to follow.
    const writes = localActions.get(invocation.id)?.def.mode.kind === "write";
    if (writes && receipt.status === "succeeded") current.onLocalCommit();
    if (writes && receipt.status === "failed") {
      reportLocalFailure(invocation, receipt);
      if (receipt.message.startsWith("invalid graph transaction:")) {
        current.replica.receive({ op: "snapshot-required", head: current.replica.state.rev });
      }
    }
    return { receipt, commits };
  });
}

/** Commit `invocation` to the replica; on success, the ids and before/after states it touched. */
export async function commitLocal(invocation: ActionRequest): Promise<{
  receipt: ActionReceipt;
  touched: string[];
  /** Where the page's capture target placed a node the call made with no chosen place. */
  placed: Placed;
  /** Each atomic store commit this call made, in order. */
  commits: LocalCommitChange[];
}> {
  let placed: Placed = null;
  const recording: CapturePlanner = (nodes) =>
    pageCapturePlanner(nodes).pipe(
      Effect.tap(({ parent }) => Effect.sync(() => (placed = { parent }))),
    );
  const { receipt, commits } = await runLocal(invocation, recording);
  if (receipt.status === "failed") return { receipt, touched: [], placed: null, commits: [] };
  const touched = commits.flatMap((commit) => [
    ...commit.tx.upserts.map((node) => node.id),
    ...commit.tx.deletes,
  ]);
  return { receipt, touched, placed, commits };
}

type Failure = ReturnType<typeof failed>;

/** What a write the server refused after the page made it says of itself; null says nothing. */
export type RefusalWords = (failure: Failure) => string | null;

/** What becomes of a write once it is pushed and the server refuses it. */
export interface PushHow {
  /** What to send in its place; without, or when that is nothing, the refusal stands. */
  readonly again?: Again;
  /** What a refusal that stands is told as, in place of the usual. */
  readonly words?: RefusalWords | undefined;
  /** What it saves when that is a whole document, which the usual words hold as one. */
  readonly saves?: "Document";
}

/**
 * What became of a pushed write on the server, as its caller reads it: `made`
 * is the local commit's receipt, `sent` the call as the lane sent it. A
 * refusal is said once, here, as a change that was not saved unless the caller
 * words it: the replica has already gone back to the server's image
 * (`BrowserReplica.drop`).
 */
function settledOf(
  made: Extract<ActionReceipt, { status: "succeeded" }>,
  push: Promise<ActionResponse>,
  sent: () => ActionRequest,
  { words, saves }: PushHow,
): Promise<ActionReceipt> {
  const { id, context } = made;
  const refused = (failure: Failure): void => {
    if (words === undefined) return sayUnsaved(failure, sent().input, saves);
    const said = words(failure);
    if (said !== null) toast(said);
  };
  return push.then(
    (response): ActionReceipt => {
      if (response.status === "failed") {
        refused(response);
        return response;
      }
      // A write the server had already is answered with no output: it is the one the tab read.
      const output = response.output ?? made.output;
      return { ...response, output, ...(context === undefined ? {} : { context }) };
    },
    (error: unknown): ActionReceipt => {
      const failure = failed(id, "internal", wordsOf(error));
      refused(failure);
      return failure;
    },
  );
}

/** The words a value a field was given is written with: a text's, or a number's; none for a node or a box. */
function writtenAs(value: unknown): string | null {
  if (!Predicate.isObject(value)) return null;
  const { t, v } = value;
  return (t === "str" && typeof v === "string") || (t === "num" && typeof v === "number")
    ? String(v)
    : null;
}

/**
 * The words a write of `input` was to save, in order: a row's text, a
 * field's values as they are written, a tree's text, which is of the node it
 * goes under; a batch's are its calls'.
 */
function wordsIn(input: unknown): HeldText[] {
  if (!Predicate.isObject(input)) return [];
  const { id, parent, text, outline, calls, setProps } = input;
  if (Array.isArray(calls))
    return calls.flatMap((call) => (Predicate.isObject(call) ? wordsIn(call["input"]) : []));
  if (typeof outline === "string")
    return [{ of: typeof parent === "string" ? parent : "", what: "Text", text: outline }];
  if (typeof id !== "string") return [];
  const held = (what: HeldText["what"], words: unknown): HeldText[] =>
    typeof words === "string" && words !== "" ? [{ of: id, what, text: words }] : [];
  const values = (Array.isArray(setProps) ? setProps : []).flatMap((entry: unknown) =>
    Predicate.isObject(entry) ? held("Value", writtenAs(entry["value"])) : [],
  );
  return [...held("Text", text), ...values];
}

/** The words of a write of `input` as one toast holds them, a line each; null when it has none. */
function heldOf(input: unknown): HeldText | null {
  const words = wordsIn(input);
  const [first] = words;
  if (first === undefined) return null;
  return { ...first, text: words.map(({ text }) => text).join("\n") };
}

/** Whether `input` was to make an empty row under a node that is not there any more (`failure`): no word is lost with it. */
const wentWithItsParent = (failure: Failure, input: unknown): boolean =>
  Predicate.isObject(input) &&
  input["text"] === "" &&
  typeof input["parent"] === "string" &&
  isMissing(failure, input["parent"]);

/** Say why a write of `input` is refused before the page makes it, holding its words, which are in no node. */
export function sayRefused(failure: Failure, input: unknown): void {
  const held = heldOf(input);
  if (held === null) toast(failureText(failure));
  else toastHolding(failureText(failure), held);
}

/**
 * Say that a write of `input` was refused, and why (`failure`). The words it
 * was to save are nowhere on the page now, so the toast holds them
 * (`heldOf`), and says how a row's text begins; of one that `saves` a
 * document, it holds that alone. Of an empty row that went with the node it
 * was made under it says nothing: what is written in it is a write of its own.
 */
function sayUnsaved(failure: Failure, input: unknown, saves: PushHow["saves"]): void {
  const why = failureText(failure);
  const [first] = wordsIn(input);
  const held =
    saves === undefined || first === undefined ? heldOf(input) : { ...first, what: saves };
  if (held === null) {
    if (!wentWithItsParent(failure, input)) toast(`Not saved: ${why}`);
    return;
  }
  if (isMissing(failure, held.of)) return toastRowTaken(held, "deleted");
  const begins = held.what === "Text" ? `“${excerptOf(held.text)}”. ` : "";
  return toastHolding(`Not saved: ${begins}${why}`, held);
}

/** Say what came out of Trash, by its names, because kb puts something there by itself (DESIGN.md → Removal). */
export function sayRestored(names: readonly string[]): void {
  if (names.length > 0)
    toast(`Restored ${new Intl.ListFormat("en").format(names)} from Trash`, "info");
}

/** The names of what an answer says came out (`RestoredSchema`). */
function restoredIn(output: unknown): string[] {
  const said = Predicate.isObject(output) ? RestoredSchema.safeParse(output["restored"]) : null;
  return (said?.data ?? []).map(({ text }) => text);
}

/** An action's outcome: what the caller can act on now, and what became of it on the server. */
export interface Invoked {
  /** The receipt of the lane the action ran on first (the local replica for a local write). */
  readonly receipt: ActionReceipt;
  /**
   * The receipt once the server has answered. It is `receipt` itself for a
   * call that was never optimistic, and it never rejects: a push that could
   * not reach the server settles as an `internal` failure.
   */
  readonly settled: Promise<ActionReceipt>;
  /** Each atomic local store commit this call made, in order. */
  readonly commits?: readonly LocalCommitChange[];
}

const done = (receipt: ActionReceipt): Invoked => ({
  receipt,
  settled: Promise.resolve(receipt),
});

/**
 * Run an action where it can run. An action whose handler needs only the
 * store and index runs locally first. A local read is then done, because it
 * has nothing to replicate. A local write is pushed so the server commits it
 * too: its `receipt` is the local commit, its `settled` is the server's
 * answer. Any other action goes to the server. Every lane gets the whole
 * envelope, so what the invocation declares reaches the invoke core that
 * decides it, locally and on the server. `how` says what becomes of it when
 * the server refuses it after the local commit. What its answer says came out
 * of Trash for a place kb chose is said here, for every action.
 */
export async function invokeSettled(
  invocation: ActionRequest,
  how: PushHow = {},
): Promise<Invoked> {
  const invoked = await invokedBy(invocation, how);
  if (invoked.receipt.status === "succeeded") sayRestored(restoredIn(invoked.receipt.output));
  return invoked;
}

/** The part of {@link invokeSettled} that calls: here when this page can, and on the server. */
async function invokedBy(invocation: ActionRequest, how: PushHow): Promise<Invoked> {
  const { id } = invocation;
  const local = localActions.get(id);
  if (local === undefined) return done(await askServer(invocation));
  if (local.def.mode.kind === "read") return done(await invokeLocal(invocation));
  const { receipt, touched, placed, commits } = await commitLocal(invocation);
  if (receipt.status === "failed") return done(receipt);
  const hold = requireSession().replica.hold(touched);
  // What the local commit decided from this tab is pushed as given: what it
  // filled from the tab's screen, where it put nodes made with no chosen
  // place, the ids it created them with, and what it saw itself take the
  // place of.
  const { context } = receipt;
  const filled = asPlaced(asFilled(invocation, context), local.def.places, placed);
  const pushed = asSeen(asMinted(filled, local.def.mints, receipt.output), commits);
  const settled = settledOf(receipt, send(pushed, hold, how.again), () => pushed, how);
  return { receipt, settled, commits };
}

/**
 * Run an action only the server can: it fails at once while the server is
 * away. The server's manifest says which of them only read, and so hold no
 * write.
 */
function askServer(invocation: ActionRequest): Promise<ActionReceipt> {
  const answer = servedAsRead(invocation.id)
    ? lane.read(invocation)
    : lane.push(invocation, { waits: false }).answer;
  return answer.catch((error: unknown): ActionReceipt => {
    if (error instanceof Unreached) return failed(invocation.id, "internal", error.message);
    throw error;
  });
}

/**
 * {@link invokeSettled} for a write that coalesces (typed text, a canvas's
 * document), where each is a local commit and the server needs only the last
 * one of a pause, judged against what the first took the place of (`joined`).
 * It is committed now, and its push lingers at the lane's end until
 * {@link RUN_PAUSE_MS} pass with no further write of the same `key`, or any
 * other write is pushed or lingers, which sends it first.
 */
export async function invokeCoalesced(
  typed: ActionRequest,
  key: string,
  how: PushHow = {},
): Promise<Invoked> {
  const { receipt, touched, commits } = await commitLocal(typed);
  if (receipt.status === "failed") return done(receipt);
  const invocation = asSeen(typed, commits);
  const before = coalescing?.key === key && lane.joinable(coalescing.push) ? coalescing : null;
  const hold = requireSession().replica.hold(touched, before?.hold);
  if (before !== null && before.hold === hold) {
    lane.rejoin(before.push, joined(before.push.invocation, invocation), RUN_PAUSE_MS);
    return { receipt, settled: before.settled };
  }
  const push = lane.push(invocation, { waits: true, linger: RUN_PAUSE_MS, again: how.again });
  const settled = settledOf(receipt, confirmed(push, hold), () => push.invocation, how);
  coalescing = { key, push, hold, settled };
  return { receipt, settled };
}

/**
 * What a run of coalesced writes sends: its last write, judged against what
 * its first took the place of. The server never saw the writes between, so it
 * holds what the first found or another writer's.
 */
function joined(first: ActionRequest, last: ActionRequest): ActionRequest {
  return { ...last, seen: first.seen ?? last.seen };
}

/**
 * `invocation` with what its local commit took the place of (`seenOf`): the
 * text of each node it edited, the values of each field it changed and each
 * node it deleted, as the person saw them. This is the one place it is said,
 * for every write the page makes, whoever asks: the server refuses it when it
 * would replace or delete what another writer has changed since.
 */
function asSeen(invocation: ActionRequest, commits: readonly LocalCommitChange[]): ActionRequest {
  const seen = seenOf(
    commits.flatMap(({ before, tx }) => {
      const was = new Map(before.map((node) => [node.id, node]));
      return writesOf(tx, (id) => was.get(id));
    }),
  );
  return seen === undefined ? invocation : { ...invocation, seen };
}

/** Where the page's capture target put a call's node, or null when it was not asked. */
type Placed = { readonly parent: string | null } | null;

/**
 * `invocation` with the place its capture target answered given in the input
 * its action declares for one (`places`), so the server commits the node
 * where the tab did. An undefined one is absent, as the action reads it and
 * as JSON drops it on the way.
 */
function asPlaced(
  invocation: ActionRequest,
  key: string | undefined,
  placed: Placed,
): ActionRequest {
  if (
    key === undefined ||
    placed === null ||
    !Predicate.isObject(invocation.input) ||
    invocation.input[key] !== undefined
  )
    return invocation;
  return { ...invocation, input: { ...invocation.input, [key]: placed.parent } };
}

/** `invocation` with the inputs its tab session filled given, as the local commit ran it. */
function asFilled(
  invocation: ActionRequest,
  context: Readonly<Record<string, FilledInput>> | undefined,
): ActionRequest {
  if (context === undefined || !Predicate.isObject(invocation.input)) return invocation;
  const filled = Object.entries(context).map(([key, { value }]) => [key, value]);
  return { ...invocation, input: { ...invocation.input, ...Object.fromEntries(filled) } };
}

/** Carry the local commit's ids back into the declared input key. */
function asMinted(
  invocation: ActionRequest,
  key: string | undefined,
  output: unknown,
): ActionRequest {
  if (
    key === undefined ||
    !Predicate.isObject(invocation.input) ||
    invocation.input[key] !== undefined ||
    !Predicate.hasProperty(output, key)
  )
    return invocation;
  return { ...invocation, input: { ...invocation.input, [key]: output[key] } };
}

/** {@link invokeSettled} for a caller that acts on the first receipt and lets a rejected push surface as a toast. */
export async function invoke(id: string, input: unknown): Promise<ActionReceipt> {
  return (await invokeSettled({ id, input })).receipt;
}
