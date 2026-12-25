/**
 * The one ordered lane this tab's calls go to the server on (DESIGN-UI.md →
 * Replica sync → Push lane): one at a time, in the order the tab made them.
 *
 * What the server answers, whatever it says, takes a call off the lane. A
 * call it does not answer ({@link Unreached}) may have arrived there or not.
 * One that `waits` (a write the page already shows) stays at the head, and
 * the lane is parked: it asks again after a pause that doubles, or as soon
 * as {@link PushLane.resume} says the server is back. It asks with the same
 * call id each time, so a server that has the call already answers it
 * without committing it twice (DESIGN.md → Action registry → A call that is
 * repeated). A call that does not wait is refused at once. One that says what
 * to send when it is refused ({@link Again}) keeps its place for that.
 */
import type { ActionRequest } from "@kb/contracts";
import type { ActionResponse } from "@/api/action";
import { Unreached } from "@/api/reach";

/** What the lane is doing, as the header says it. */
export interface LaneState {
  /** The writes on it that the server has not answered. */
  readonly waiting: number;
  /**
   * `parked`: the server did not answer the call at its head.
   * `catching-up`: it is back, and what waited for it is being sent.
   */
  readonly pace: "moving" | "parked" | "catching-up";
}

/** One call on the lane. */
export interface Push {
  /** What it sends: a later write may take its place until it is sent ({@link PushLane.rejoin}). */
  readonly invocation: ActionRequest;
  readonly waits: boolean;
  /** The server's answer. Rejects when the call failed on the way, and at once, unless it waits, when the server is away. */
  readonly answer: Promise<ActionResponse>;
}

/** What to send in the place of `sent`, which the server refused; null when the refusal stands. */
export type Again = (
  sent: ActionRequest,
  refused: Extract<ActionResponse, { status: "failed" }>,
) => Promise<ActionRequest | null>;

interface Queued extends Push {
  invocation: ActionRequest;
  readonly again: Again | undefined;
  readonly settle: PromiseWithResolvers<ActionResponse>;
  sent: boolean;
  /** Runs while the push lingers, for a next write to join it. */
  timer: ReturnType<typeof setTimeout> | undefined;
}

export interface PushOptions {
  readonly waits: boolean;
  /** How long to hold it back as the lane's last call, for a next write to join it; sent at once without. */
  readonly linger?: number;
  readonly again?: Again | undefined;
}

/** How long a parked lane waits before it asks again: at first, and at most. */
const RETRY_FIRST_MS = 500;
const RETRY_MAX_MS = 10_000;

const MOVING: LaneState = { waiting: 0, pace: "moving" };

export class PushLane {
  private readonly post: (invocation: ActionRequest) => Promise<ActionResponse>;
  private readonly mintCallId: () => string;
  private queue: Queued[] = [];
  private running = false;
  private tail: Promise<void> = Promise.resolve();
  private retryMs = RETRY_FIRST_MS;
  /** Ends the parked lane's pause; null while it is not in one. */
  private wake: (() => void) | null = null;
  private current: LaneState = MOVING;
  private readonly listeners = new Set<() => void>();

  constructor(
    post: (invocation: ActionRequest) => Promise<ActionResponse>,
    mintCallId: () => string,
  ) {
    this.post = post;
    this.mintCallId = mintCallId;
  }

  /** Put a call at the lane's end. What lingered there is sent first, now. */
  push(invocation: ActionRequest, { waits, linger, again }: PushOptions): Push {
    const settle = Promise.withResolvers<ActionResponse>();
    const push: Queued = {
      invocation,
      waits,
      again,
      answer: settle.promise,
      settle,
      sent: false,
      timer: undefined,
    };
    if (!waits && this.current.pace === "parked") {
      settle.reject(new Unreached("a write before it is waiting"));
      return push;
    }
    const last = this.queue.at(-1);
    if (last !== undefined) this.release(last);
    this.queue.push(push);
    if (linger !== undefined) this.linger(push, linger);
    this.changed(this.current.pace);
    this.advance();
    return push;
  }

  /**
   * Whether a next write may still take `push`'s place: it is the lane's
   * last call, and was never sent. One that was is not joined, answered or
   * not, since the server may have it.
   */
  joinable(push: Push): boolean {
    return this.unsentLast() === push;
  }

  /** Send `invocation` in the place of `push`, which is {@link joinable}, after another pause. */
  rejoin(push: Push, invocation: ActionRequest, linger: number): void {
    const last = this.unsentLast();
    if (last === undefined || last !== push) return;
    last.invocation = invocation;
    this.linger(last, linger);
  }

  /** The server is back: ask again now. */
  resume(): void {
    this.retryMs = RETRY_FIRST_MS;
    if (this.wake === null) return;
    this.changed("catching-up");
    this.wake();
  }

  state(): LaneState {
    return this.current;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Resolves once the lane has nothing it may send. Test-only observation seam. */
  drained(): Promise<void> {
    return this.tail;
  }

  /** @internal Forget everything on the lane, for one a test leaves behind. */
  clear(): void {
    for (const push of this.queue) clearTimeout(push.timer);
    this.queue = [];
    this.wake?.();
  }

  private unsentLast(): Queued | undefined {
    const last = this.queue.at(-1);
    return last?.sent === false ? last : undefined;
  }

  private linger(push: Queued, ms: number): void {
    clearTimeout(push.timer);
    push.timer = setTimeout(() => {
      this.release(push);
      this.advance();
    }, ms);
  }

  private release(push: Queued): void {
    clearTimeout(push.timer);
    push.timer = undefined;
  }

  private changed(pace: LaneState["pace"]): void {
    const waiting = this.queue.filter((push) => push.waits).length;
    const next: LaneState = {
      waiting,
      pace: pace === "catching-up" && this.queue.length === 0 ? "moving" : pace,
    };
    if (next.waiting === this.current.waiting && next.pace === this.current.pace) return;
    this.current = next;
    for (const listener of this.listeners) listener();
  }

  private advance(): void {
    if (!this.running) this.tail = this.run();
  }

  private async run(): Promise<void> {
    this.running = true;
    // Ends at an empty lane, or at a push that still lingers, whose timer comes back here.
    for (let push = this.next(); push !== undefined; push = this.next()) {
      // oxlint-disable-next-line no-await-in-loop -- one call at a time is what the lane is
      await this.send(push);
    }
    this.running = false;
  }

  private next(): Queued | undefined {
    const [head] = this.queue;
    return head?.timer === undefined ? head : undefined;
  }

  /**
   * Ask the server once: its answer takes the push off the lane, unless there
   * is something to send in its place, and no answer parks it.
   */
  private async send(push: Queued): Promise<void> {
    if (push.waits && !push.sent) {
      push.invocation = { ...push.invocation, callId: this.mintCallId() };
    }
    push.sent = true;
    let settle: () => void;
    let reached = true;
    try {
      const response = await this.post(push.invocation);
      const next =
        response.status === "failed" ? await push.again?.(push.invocation, response) : undefined;
      if (next) {
        push.invocation = { ...next, callId: this.mintCallId() };
        return;
      }
      settle = () => push.settle.resolve(response);
    } catch (error) {
      reached = !(error instanceof Unreached);
      if (!reached && push.waits) return this.park();
      settle = () => push.settle.reject(error);
    }
    if (this.queue[0] === push) this.queue.shift();
    if (reached) this.retryMs = RETRY_FIRST_MS;
    this.changed(this.current.pace === "parked" ? "catching-up" : this.current.pace);
    settle();
  }

  private park(): Promise<void> {
    const waits = this.queue.filter((push) => push.waits);
    const refused = this.queue.filter((push) => !push.waits);
    this.queue = waits;
    this.changed("parked");
    for (const push of refused) push.settle.reject(new Unreached("a write before it is waiting"));
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.wake?.(), this.retryMs);
      this.retryMs = Math.min(this.retryMs * 2, RETRY_MAX_MS);
      this.wake = () => {
        clearTimeout(timer);
        this.wake = null;
        resolve();
      };
    });
  }
}
