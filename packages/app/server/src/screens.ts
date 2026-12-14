import { Deferred, Effect, Layer, Option } from "effect";
import {
  SCREEN_COMMAND_TIMEOUT_MS,
  Screens,
  captureCommand,
  navigateCommand,
  noTabReceipt,
  selectCommand,
  type ActionHandlerEnv,
  type HostedFamilies,
  type KbContext,
  type PersonOnWire,
  type ScreenAck,
  type ScreenCapture,
  type ScreenCommand,
  type ScreenPicture,
  type ScreenReceipt,
  type ScreenState,
  type ScreensPort,
  type ServerMessage,
  type TabScreen,
} from "@kb/contracts";
import { freshId, type DomainError } from "@kb/model";
import { kbRuntimeLayer } from "@kb/runtime";
import type { ClientSend } from "./session.ts";

interface Tab {
  /** The connection the tab publishes on now; a reconnect replaces it. */
  readonly connection: string;
  readonly send: ClientSend;
  readonly state: ScreenState;
  /** Whose tab it is: the person's, as its connection was authenticated, or nobody's. */
  readonly person: PersonOnWire | null;
  /**
   * When the tab last published while it had the person's attention, as a
   * position in the order of events; 0 for a tab that never has.
   */
  readonly activeAt: number;
}

interface Pending {
  readonly tab: string;
  readonly connection: string;
  /** The tab's answer, or null when the tab is gone and never will answer. */
  readonly answer: Deferred.Deferred<ScreenAck | null>;
}

/** Where a tab ranks among the live ones: the person's before nobody's. */
const rank = (held: Tab): number => (held.person === null ? 1 : 0);

/** Where a picture a tab drew is kept, and what the receipt then says of it. */
export type KeepPicture = (
  name: string,
  picture: ScreenPicture,
) => Effect.Effect<ScreenCapture, DomainError>;

/**
 * The screens of the UI tabs connected to this `kb ui`: the one place they
 * are held (`DESIGN.md` → Screen state).
 *
 * A tab is known by the id it publishes under, and that id belongs to the
 * first live connection that publishes it: another connection naming a live
 * tab's id is refused with `screen-refused` and must pick its own, so no
 * connection can take over a tab, and a connection's close only ever
 * forgets the tab it owns. A connection is one tab; publishing under a new
 * id gives up the old one. Only the latest record per tab is kept, in
 * memory; nothing reaches the store. A command goes to the owning
 * connection as a `screen-command` frame and waits for its `screen-ack` of
 * the same id, up to its timeout.
 *
 * The socket hub owns the connections and hands this hub what concerns
 * screens: a published record, an answer, a close.
 */
export class ScreenHub {
  private readonly tabs = new Map<string, Tab>();
  private readonly pending = new Map<string, Pending>();
  private clock = 0;
  private readonly keep: KeepPicture;

  /** `keep` keeps the picture a tab answers a capture with (`.kb/captures/`, for `kb ui`). */
  constructor(keep: KeepPicture) {
    this.keep = keep;
  }

  /**
   * `connection`, the person's or nobody's (`person`), publishes `state` as
   * the tab `tab`; refused when another connection owns it.
   */
  publish(
    connection: string,
    tab: string,
    send: ClientSend,
    state: ScreenState,
    person: PersonOnWire | null,
  ): Effect.Effect<void> {
    return Effect.suspend(() => {
      const owner = this.tabs.get(tab);
      if (owner !== undefined && owner.connection !== connection) {
        const refused: ServerMessage = { op: "screen-refused", tab, code: "tab_in_use" };
        return Effect.ignore(send(JSON.stringify(refused)));
      }
      for (const [held, { connection: by }] of this.tabs) {
        if (by === connection && held !== tab) this.tabs.delete(held);
      }
      // A tab the person is using moves to the front; one in the background keeps its place.
      const activeAt = state.active ? ++this.clock : (owner?.activeAt ?? 0);
      this.tabs.set(tab, { connection, send, state, person, activeAt });
      return Effect.void;
    });
  }

  /** `connection` answered the command `id`. An answer nobody waits for is dropped. */
  ack(connection: string, id: string, result: ScreenAck): Effect.Effect<void> {
    return Effect.suspend(() => {
      const pending = this.pending.get(id);
      if (pending === undefined || pending.connection !== connection) return Effect.void;
      return Deferred.succeed(pending.answer, result).pipe(Effect.asVoid);
    });
  }

  /** `connection` closed: the tab it owns is not live any more, and cannot answer. */
  drop(connection: string): Effect.Effect<void> {
    return Effect.suspend(() => {
      for (const [tab, held] of this.tabs) {
        if (held.connection === connection) this.tabs.delete(tab);
      }
      return this.settle((pending) => pending.connection === connection);
    });
  }

  /** The tab `connection` publishes as, or null while it publishes none. */
  tabOf(connection: string): string | null {
    for (const [tab, held] of this.tabs) {
      if (held.connection === connection) return tab;
    }
    return null;
  }

  /** The server is stopping: no tab will answer. */
  dispose(): Effect.Effect<void> {
    return Effect.suspend(() => {
      this.tabs.clear();
      return this.settle(() => true);
    });
  }

  /** Every pending command `which` picks gets `no-tab`: its tab is gone. */
  private settle(which: (pending: Pending) => boolean): Effect.Effect<void> {
    const gone = [...this.pending.values()].filter(which);
    return Effect.forEach(gone, (pending) => Deferred.succeed(pending.answer, null), {
      discard: true,
    });
  }

  /**
   * The live tabs, the person's before nobody's, each most recently active
   * first; ties keep the order they arrived in. A command with no tab goes
   * to the first, so a tab nobody vouches for never takes the person's
   * commands from a tab of theirs.
   */
  private ordered(): TabScreen[] {
    return [...this.tabs.entries()]
      .toSorted(([, a], [, b]) => rank(a) - rank(b) || b.activeAt - a.activeAt)
      .map(([tab, { state, person }]) => ({ tab, person, ...state }));
  }

  private readonly command = Effect.fn("kb.screens.command")(function* (
    this: ScreenHub,
    tab: string | undefined,
    command: ScreenCommand,
    timeoutMs: number,
  ) {
    const target = tab ?? this.ordered()[0]?.tab;
    const live = target === undefined ? undefined : this.tabs.get(target);
    if (target === undefined || live === undefined) return noTabReceipt(tab);
    const id = crypto.randomUUID();
    const answer = yield* Deferred.make<ScreenAck | null>();
    const frame: ServerMessage = { op: "screen-command", id, command };
    const answered = yield* Effect.sync(() =>
      this.pending.set(id, { tab: target, connection: live.connection, answer }),
    ).pipe(
      Effect.andThen(live.send(JSON.stringify(frame))),
      Effect.andThen(Deferred.await(answer).pipe(Effect.timeoutOption(timeoutMs))),
      // The socket did not take the command: the tab is gone, and waiting would not change that.
      Effect.catchTag("Kb/ClientGone", () => Effect.succeedSome(null)),
      Effect.ensuring(Effect.sync(() => this.pending.delete(id))),
    );
    const timedOut: ScreenReceipt = { outcome: "timeout", tab: target, timeoutMs };
    if (Option.isNone(answered)) return timedOut;
    return yield* this.receiptOf(target, answered.value);
  });

  /** A tab's answer as a receipt: the picture it drew for a capture kept as a file. */
  private readonly receiptOf = Effect.fn("kb.screens.receipt")(function* (
    this: ScreenHub,
    tab: string,
    ack: ScreenAck | null,
  ): Effect.fn.Return<ScreenReceipt, DomainError> {
    if (ack === null) return noTabReceipt(tab);
    if (ack.outcome === "rejected") return { ...ack, tab };
    if (ack.picture === undefined) return { outcome: "applied", tab };
    const capture = yield* this.keep(yield* freshId, ack.picture);
    return { outcome: "applied", tab, capture };
  });

  /** This hub as the {@link Screens} port the `ui.*` actions read and drive. */
  readonly port: ScreensPort = {
    screen: (input) =>
      Effect.sync(() => {
        const tabs = this.ordered();
        const { session } = input;
        return { tabs: session === undefined ? tabs : tabs.filter(({ tab }) => tab === session) };
      }),
    navigate: (input, tab) =>
      this.command(tab, navigateCommand(input), input.timeoutMs ?? SCREEN_COMMAND_TIMEOUT_MS),
    select: (input, tab) =>
      this.command(tab, selectCommand(input), input.timeoutMs ?? SCREEN_COMMAND_TIMEOUT_MS),
    capture: (input, tab) => this.command(tab, captureCommand(input), input.timeoutMs),
  };
}

/**
 * The runtime the `kb ui` server runs actions in: the root's runtime over the
 * screens it holds, reporting the extensions it hosts (`hosted`) beside the
 * registry's.
 */
export function serverRuntimeLayer(
  ctx: KbContext,
  screens: ScreenHub,
  hosted?: HostedFamilies,
): Layer.Layer<ActionHandlerEnv> {
  return kbRuntimeLayer(ctx, Layer.succeed(Screens, screens.port), hosted);
}
