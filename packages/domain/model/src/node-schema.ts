import { Schema } from "effect";
import { ActorSchema, PersonRefSchema } from "./actor.ts";
import { decodedForm } from "./decoded-form.ts";
import type { KbNode } from "./model.ts";
import type { KbTx } from "./tx.ts";

/**
 * Internal Effect Schema for JSONL node rows.
 * Surfaces/extensions keep zod + Standard Schema; this validates persistence only.
 *
 * {@link KbNodeSchema} keeps the keys it does not know, wherever a node is
 * decoded: a node a later kb wrote is written back whole by whoever edits it.
 * Known KbNode fields stay typed; extras exist only at runtime.
 *
 * PropValue `t`/`v` are correlated (discriminated by `t`) to match the wire
 * contract in `surface/protocol.ts` — uncorrelated pairs that would later 500
 * at WireNodeSchema are rejected at the persistence boundary.
 */

const StrPropValue = Schema.Struct({
  t: Schema.Literal("str"),
  v: Schema.String,
});

const NumPropValue = Schema.Struct({
  t: Schema.Literal("num"),
  // A stored number must survive a JSONL round-trip: NaN and ±Infinity
  // serialise to `null`, so a `num` prop means a finite number.
  v: Schema.Finite,
});

const BoolPropValue = Schema.Struct({
  t: Schema.Literal("bool"),
  v: Schema.Boolean,
});

const DatePropValue = Schema.Struct({
  t: Schema.Literal("date"),
  v: Schema.String,
});

const RefPropValue = Schema.Struct({
  t: Schema.Literal("ref"),
  v: Schema.String,
});

/** Correlated prop value — same variants as wire `PropValueSchema`. */
export const PropValueSchema = Schema.Union([
  StrPropValue,
  NumPropValue,
  BoolPropValue,
  DatePropValue,
  RefPropValue,
]);

/**
 * Mutable on purpose: `KbNode` is the in-memory node the session mutates, and
 * a decode that produced its deep-readonly twin would only be castable back.
 *
 * The schema says itself that unknown keys are kept, a node's own and a
 * value's, so a node read inside another record (a tail's transaction, a
 * plan's writes) keeps them whatever that record does with its own.
 */
export const KbNodeSchema = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  props: Schema.Record(Schema.String, Schema.mutable(Schema.Array(PropValueSchema))),
  children: Schema.mutable(Schema.Array(Schema.String)),
  // Absence is the only way to be unranked: `""` would be a second spelling
  // of the same state, and `rankOf` would have to keep testing for both.
  order: Schema.optionalKey(Schema.NonEmptyString),
  createdAt: Schema.String,
  updatedAt: Schema.String,
}).annotate({ parseOptions: { onExcessProperty: "preserve" } });

const decodeBySchema = Schema.decodeUnknownSync(KbNodeSchema);
const decoded = /* @__PURE__ */ decodedForm(KbNodeSchema);

/**
 * Decode one stored node, from parsed JSON. Every adapter's load path goes
 * through this, and so does each node a transaction tail recorded
 * ({@link decodeStoredTx}), so unknown-key preservation and correlated
 * `PropValue` validation cannot drift between backends: JSONL calls it per
 * line and adds the line number, sqlite calls it per row and adds the row id.
 * Sync and throwing on purpose — the callers already wrap their whole load in
 * one `Effect.try` so they can attach the location the failure came from.
 *
 * Nearly every node a store holds is one kb wrote, which decodes to itself:
 * such a node is taken as it is (`decodedForm`, read off
 * {@link KbNodeSchema}), its values not copied. The schema's decode answers for
 * every other (one with keys this kb does not know, one whose values' keys are
 * in another order, one to refuse) and says why it refuses it.
 */
export function decodeStoredNode(raw: unknown): KbNode {
  return decoded(raw) ?? decodeBySchema(raw);
}

/**
 * The stored form of one recorded transaction — `KbTx` as a store's tx tail
 * writes it, its nodes left to {@link decodeStoredNode}. Here rather than in
 * `tx.ts` because this file is where the persistence decoders live, and both
 * tails read it: the JSONL tail per line, the SQLite tail per row.
 */
const KbTxSchema = Schema.Struct({
  // Finite for the same reason a `num` prop is: a rev that serialised to
  // `null` would be a position in the sequence nothing could read back.
  rev: Schema.Finite,
  at: Schema.String,
  origin: Schema.optionalKey(Schema.String),
  actor: Schema.optionalKey(ActorSchema),
  person: Schema.optionalKey(PersonRefSchema),
  session: Schema.optionalKey(Schema.String),
  via: Schema.optionalKey(Schema.String),
  callId: Schema.optionalKey(Schema.String),
  ops: Schema.Struct({
    upserts: Schema.Array(Schema.Unknown),
    deletes: Schema.mutable(Schema.Array(Schema.String)),
  }),
});

const decodeRecord = Schema.decodeUnknownSync(KbTxSchema, { onExcessProperty: "ignore" });

/**
 * Decode one recorded transaction.
 *
 * The record's own excess keys are dropped, where a node's are kept: they are
 * the *adapter's* bookkeeping (the store mark it was written at), and a `KbTx`
 * that carried them would put them on the wire in every `tx` frame. A node in
 * `ops` is a stored node, every key of it: a session that catches up from the
 * tail writes back what it did not know to read.
 */
export function decodeStoredTx(raw: unknown): KbTx {
  const { ops, ...record } = decodeRecord(raw);
  return {
    ...record,
    ops: { upserts: ops.upserts.map((node) => decodeStoredNode(node)), deletes: ops.deletes },
  };
}
