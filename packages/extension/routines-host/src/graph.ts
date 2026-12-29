import { Context, Layer, Result, DateTime, Effect, Schema } from "effect";
import { z } from "zod";
import { onWire, viaWithin, WireNodeSchema, type UiHostService } from "@kb/contracts";
import {
  canonicalJson,
  PropValueSchema,
  refValuesOf,
  SYSTEM_IDS,
  typeRefsOf,
  type NodeLike,
  type PropValue,
} from "@kb/model";
import {
  readCalendar,
  syncStatusProps,
  ROUTINE_FIELDS as F,
  ROUTINE_TAGS as T,
  SyncError,
  type CalendarConfig,
  type SyncStatus,
} from "@kb/routines";

export interface TailChange {
  readonly at: number;
  readonly ids: readonly string[];
  readonly via: string | null;
  /** Each calendar the change wrote that names a Google calendar, as it wrote it. */
  readonly calendars: readonly CalendarConfig[];
}
export interface TailPage {
  readonly head: number;
  readonly through: number;
  readonly complete: boolean;
  readonly changes: readonly TailChange[];
}
export interface RoutineHost {
  /** The nodes sync reads. One in Trash reads as deleted: it is not among them. */
  readonly read: Effect.Effect<ReadonlyMap<string, NodeLike>, SyncError>;
  /** Each account in Trash: it sends nothing more, and what was sent through it is ended through it. */
  readonly removedAccounts: Effect.Effect<ReadonlyMap<string, NodeLike>, SyncError>;
  readonly changes: (since: number) => Effect.Effect<TailPage, SyncError>;
  readonly trusted: (digest: string) => Effect.Effect<boolean, SyncError>;
  /** Write `status` on node `id`'s sync fields, only where a value changes; a node gone takes none. */
  readonly status: (id: string, status: SyncStatus) => Effect.Effect<void, SyncError>;
}
const Node = WireNodeSchema.pick({ id: true, text: true, props: true });
const Tree = Node.extend({ children: z.array(Node).optional() });
const Changes = Schema.Struct({
  head: Schema.Int,
  through: Schema.Int,
  complete: Schema.Boolean,
  changes: Schema.Array(
    Schema.Struct({
      at: Schema.String,
      via: Schema.optionalKey(Schema.String),
      wrote: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          tags: Schema.Array(Schema.String),
          props: Schema.optionalKey(Schema.Record(Schema.String, Schema.Array(PropValueSchema))),
        }),
      ),
      deleted: Schema.Array(Schema.String),
    }),
  ),
});
/** What a calendar's binding is read from: the fields a change is asked the written values of. */
const CALENDAR_FIELDS = [F.calendarId, F.account, F.timezone, F.sync, F.adapter];
/** A written calendar's binding as the write gave it, or null when it names no Google calendar. */
function writtenCalendar(written: {
  readonly id: string;
  readonly tags: readonly string[];
  readonly props?: NodeLike["props"];
}): CalendarConfig | null {
  if (!written.tags.includes(T.calendar) || written.props === undefined) return null;
  const node = {
    id: written.id,
    text: "",
    children: [],
    props: written.props,
  };
  try {
    const calendar = readCalendar(node);
    return calendar.calendarId === "" ? null : calendar;
  } catch {
    return null;
  }
}
/** What is of `kinds`, by what a node is (`:node/is`), subtypes included: a #meeting that extends a routine is one. */
const queryOf = (kinds: readonly string[]): string =>
  "[:find ?id :where [?n :node/id ?id] [?n :node/is ?t] (or " +
  kinds.map((kind) => '[?t :node/id "' + kind + '"]').join(" ") +
  ")]";
const unavailable = () => new SyncError({ status: 500, code: "graph_unavailable" });
const invalid = () => new SyncError({ status: 502, code: "invalid_graph_response" });

export function makeRoutineHost(host: UiHostService): RoutineHost {
  const call = Effect.fn("routines.graph.call")(function* (id: string, input: unknown) {
    const receipt = yield* host.invoke(
      onWire({ actor: "agent", carriesApproval: false }, { id, input, via: "ext.routines.sync" }),
    );
    if (receipt.status === "failed")
      return yield* new SyncError({
        status: receipt.code === "not_found" ? 404 : 500,
        code: "graph_unavailable",
      });
    return receipt.output;
  });
  const node = Effect.fn("routines.graph.node")(function* (id: string) {
    const raw = yield* call("node.get", { id, depth: 0 });
    const parsed = z.object({ node: Node }).safeParse(raw);
    if (!parsed.success) return yield* invalid();
    return parsed.data.node;
  });
  const replace = Effect.fn("routines.graph.replace")(function* (
    id: string,
    values: Readonly<Record<string, PropValue | null>>,
  ) {
    const current = yield* Effect.result(node(id));
    if (Result.isFailure(current)) {
      if (current.failure.status === 404) return undefined;
      return yield* current.failure;
    }
    const changed = Object.entries(values).filter(
      ([field, value]) =>
        canonicalJson(current.success.props[field] ?? []) !==
        canonicalJson(value === null ? [] : [value]),
    );
    if (changed.length !== 0)
      yield* call("node.update", {
        id,
        unsetProps: changed.map(([field]) => ({ field })),
        setProps: changed.flatMap(([field, value]) => (value === null ? [] : [{ field, value }])),
      });
    return undefined;
  });
  /** The nodes that are of `kinds`. Those `shown` leave out what is in Trash. */
  const idsOf = Effect.fn("routines.graph.ids")(function* (
    kinds: readonly string[],
    shown: boolean,
  ) {
    const result = z
      .object({ rows: z.array(z.tuple([z.string()])) })
      .safeParse(yield* call("graph.query", { query: queryOf(kinds), shown }));
    if (!result.success) return yield* invalid();
    return result.data.rows.map(([id]) => id).toSorted((a, b) => a.localeCompare(b));
  });
  const removedAccounts = Effect.fn("routines.graph.removed")(function* () {
    const shown = new Set(yield* idsOf([T.account], true));
    const removed = new Map<string, NodeLike>();
    for (const id of yield* idsOf([T.account], false))
      if (!shown.has(id)) removed.set(id, { ...(yield* node(id)), children: [] });
    return removed;
  });
  const read = Effect.fn("routines.graph.read")(function* () {
    const nodes = new Map<string, NodeLike>();
    for (const id of yield* idsOf([T.routine, T.calendar, T.account], true)) {
      const raw = yield* call("node.get", { id, depth: 1 });
      const parsed = z.object({ node: Tree }).safeParse(raw);
      if (!parsed.success) return yield* invalid();
      const root = parsed.data.node;
      nodes.set(root.id, { ...root, children: (root.children ?? []).map((child) => child.id) });
      for (const child of root.children ?? [])
        if (!nodes.has(child.id)) nodes.set(child.id, { ...child, children: [] });
    }
    // The tags each node carries and every tag they extend, so the readers'
    // `isA` / `nodesOfKind` walk a subtype's chain in this map.
    const pending = [...nodes.values()].flatMap((held) => typeRefsOf(held));
    for (let tag = pending.pop(); tag !== undefined; tag = pending.pop()) {
      if (nodes.has(tag)) continue;
      const found = yield* Effect.result(node(tag));
      if (Result.isFailure(found)) {
        if (found.failure.status === 404) continue;
        return yield* found.failure;
      }
      nodes.set(tag, { ...found.success, children: [] });
      pending.push(...refValuesOf(found.success, SYSTEM_IDS.extendsField));
    }
    return nodes;
  });
  return {
    read: read(),
    removedAccounts: removedAccounts(),
    changes: Effect.fn("routines.graph.changes")(function* (since) {
      const page = yield* Schema.decodeUnknownEffect(Changes)(
        yield* call("graph.changes", { since, fields: CALENDAR_FIELDS }),
      ).pipe(Effect.mapError(invalid));
      const changes = yield* Effect.try({
        try: () =>
          page.changes
            .filter(
              (entry) => entry.via === undefined || !viaWithin(entry.via, "ext.routines.sync"),
            )
            .map((entry) => ({
              at: DateTime.toEpochMillis(DateTime.makeUnsafe(entry.at)),
              ids: [...entry.wrote.map((written) => written.id), ...entry.deleted],
              via: entry.via ?? null,
              calendars: entry.wrote.flatMap((written) => writtenCalendar(written) ?? []),
            })),
        catch: invalid,
      });
      return { ...page, changes };
    }),
    trusted: Effect.fn("routines.graph.trusted")(function* (digest) {
      const result = z
        .object({ trusted: z.array(z.string()) })
        .safeParse(yield* call("sandbox.trusted", { digests: [digest] }));
      if (!result.success) return yield* unavailable();
      return result.data.trusted.includes(digest);
    }),
    status: (id, status) => replace(id, syncStatusProps(status)),
  };
}

export class RoutineGraph extends Context.Service<RoutineGraph, RoutineHost>()(
  "@kb/routines/Graph",
) {
  static layer(host: UiHostService) {
    return Layer.succeed(RoutineGraph, makeRoutineHost(host));
  }
}
