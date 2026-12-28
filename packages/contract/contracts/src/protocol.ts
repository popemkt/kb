import { z } from "zod";
import { FailedReceiptSchema, SucceededReceiptSchema } from "./actions.ts";
import { PersonOnWireSchema } from "./person.ts";
import { ScreenAckSchema, ScreenCommandSchema, ScreenStateSchema } from "./screen.ts";

/**
 * Shared wire contract for the `kb ui` server (HTTP + WS) and its clients
 * (browser UI, thin subscriber apps). U1/U2/U3/U4 all code against this
 * file; changing a message shape means changing it here first.
 *
 * HTTP surface (all JSON, served on 127.0.0.1:<port>):
 *   GET  /api/graph     -> GraphSnapshot        (full node set + rev)
 *   GET  /api/manifest  -> ManifestEntry[]      (from registry.manifest())
 *   GET  /api/queries   -> SavedQuery[]         (.kb/queries/*.edn)
 *   POST /api/action    <- ActionInvocation     -> ActionResponse (registry.invoke)
 *   GET  /api/identity  -> ServerIdentity       (which root this server serves)
 *   GET  /ws            -> upgrade to WebSocket (messages below)
 * Static UI bundle is served from / (ui/dist). Opaque kb media files are
 * served read-only from GET /assets/* → .kb/assets/ (W6a).
 */

/**
 * The version a page and server must agree on (DESIGN-UI.md → Delivery).
 * The wire's fingerprint is recorded with it in
 * `packages/app/server/tests/wire-protocol.test.ts`.
 */
export const WIRE_PROTOCOL = 17;

/**
 * Which kb this is, as `kb --version --json` prints it: its version, and the
 * {@link WIRE_PROTOCOL} it serves. A program that runs kb rather than
 * linking it (kb desktop) reads it to run only a kb that speaks its own
 * protocol, as a page reads `hello`.
 */
export const KbVersionSchema = z.object({ version: z.string(), protocol: z.number().int() });
export type KbVersion = z.infer<typeof KbVersionSchema>;

/**
 * The schema of what a store holds and kb reads only in part: `shape`, and
 * beside it the keys a later kb wrote, carried as they are. A type names the
 * keys kb knows, as `KbNode` does.
 */
const kept = <S extends z.core.$ZodShape>(shape: S): z.ZodObject<S> => z.looseObject(shape);

/** A prop value as the wire carries it. */
export const PropValueSchema = z.discriminatedUnion("t", [
  kept({ t: z.literal("str"), v: z.string() }),
  kept({ t: z.literal("num"), v: z.number() }),
  kept({ t: z.literal("bool"), v: z.boolean() }),
  kept({ t: z.literal("date"), v: z.string() }),
  kept({ t: z.literal("ref"), v: z.string() }),
]);

/** A node as the wire carries it: as the store holds it, every key of it. */
export const WireNodeSchema = kept({
  id: z.string(),
  text: z.string(),
  props: z.record(z.string(), z.array(PropValueSchema)),
  children: z.array(z.string()),
  order: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type WireNode = z.infer<typeof WireNodeSchema>;

/** `rev` is a monotonically increasing counter over the **store's** durable
 * transaction tail, bumped on every observed change of the store (and on a
 * change to the saved-query set, which is a logged transaction too). It
 * survives a server restart, so a client that reconnects with the rev it had
 * is usually caught up with frames rather than a snapshot. Clients use it to
 * detect missed updates: a gap is answered with `since`, and only a rev the
 * tail cannot cover — compacted past, from another store, or at or below a
 * head the tail cannot vouch for — falls back to refetching /api/graph. */
export const GraphSnapshotSchema = z.object({
  rev: z.number().int().nonnegative(),
  nodes: z.array(WireNodeSchema),
  /**
   * The ids among `nodes` the server's index holds as virtual: served from a
   * source that is not the store (a saved query's `.edn`), so the page's
   * index holds them as virtual too (`NodeIndex.isVirtual`). Absent from a
   * server that predates it, which reads as none.
   */
  virtual: z.array(z.string()).optional(),
});
export type GraphSnapshot = z.infer<typeof GraphSnapshotSchema>;

/**
 * Which manifest a server stands at: a name no other manifest of its, nor of
 * another server process, has. A page that read `kb.manifest` at the name a
 * server says holds what it would be answered, and asks for none again
 * (DESIGN-UI.md → Delivery, "Asked early, and once"). Absent from a server
 * that predates it, whose manifest a page reads whenever it is told of one.
 */
const ManifestVersionSchema = z.string().min(1).optional();

/**
 * What `POST /api/action` answers: the invocation's receipt, and on success
 * where the server stood. `rev` is the log's head once the invocation had
 * committed: every frame the invocation caused is at or below it, so a
 * client that has applied `rev` has seen the write, whether or not it caused
 * a frame at all. `manifest` is the manifest it stood at when the call came,
 * so what `kb.manifest` answered is that one or a later one, never an
 * earlier.
 */
export const ActionResponseSchema = z.discriminatedUnion("status", [
  SucceededReceiptSchema.extend({
    rev: z.number().int().nonnegative(),
    manifest: ManifestVersionSchema,
  }),
  FailedReceiptSchema,
]);
export type ActionResponse = z.infer<typeof ActionResponseSchema>;

/**
 * Which root this server serves (absolute, symlinks resolved), and where
 * its page is (`uiAddressOf` its listener). A process that found the server
 * through `.kb/ui.json` asks this before it forwards anything or opens the
 * page: the file says only where to knock, and the server says what it is.
 * So a stale file whose port another root's server now holds is never
 * mistaken for its own, and a forged one cannot name another page.
 */
export const ServerIdentitySchema = z.object({ root: z.string(), page: z.string() });
export type ServerIdentity = z.infer<typeof ServerIdentitySchema>;

export const SavedQuerySchema = z.object({
  name: z.string(),
  edn: z.string(),
});
export type SavedQuery = z.infer<typeof SavedQuerySchema>;

// ── WS: client -> server ────────────────────────────────────────────────

export const ClientMessageSchema = z.discriminatedUnion("op", [
  /** Subscribe to a live datalog query; server pushes `rows` on change. */
  z.object({
    op: z.literal("subscribe"),
    id: z.string().min(1),
    query: z.string().min(1), // EDN datalog, same dialect as graph.query
  }),
  z.object({ op: z.literal("unsubscribe"), id: z.string().min(1) }),
  /**
   * Catch me up from `rev`: the server replies with the `tx` frames after it,
   * in order, or with `snapshot-required` when its log cannot cover them.
   */
  z.object({ op: z.literal("since"), rev: z.number().int().nonnegative() }),
  /** Opt in/out of node-level tx broadcasts (browser UI wants these). */
  z.object({ op: z.literal("watch-tx"), enabled: z.boolean() }),
  z.object({ op: z.literal("ping") }),
  /**
   * This connection is the UI tab `tab`, and this is its whole screen now
   * (`screen.ts`). Sent on connect and whenever the screen changes. The tab
   * id belongs to the first live connection that publishes it; another
   * connection naming it gets `screen-refused`. The server keeps the latest
   * screen per tab and forgets it when the owning connection closes.
   */
  z.object({ op: z.literal("screen"), tab: z.string().min(1), state: ScreenStateSchema }),
  /** The tab's answer to the `screen-command` with this `id`. */
  z.object({ op: z.literal("screen-ack"), id: z.string().min(1), result: ScreenAckSchema }),
  /**
   * A frame for the plugin channel `channel` (`channel.ts`): `data` is that
   * channel's own message, which the server hands over untouched. A channel
   * no loaded plugin owns is answered with an `error` of code
   * `unknown_channel` whose `id` names it.
   */
  z.object({ op: z.literal("channel"), channel: z.string().min(1), data: z.unknown() }),
]);
export type ClientMessage = z.infer<typeof ClientMessageSchema>;

// ── WS: server -> client ────────────────────────────────────────────────

/**
 * What the deployment lets an app that frames the page have (DESIGN.md →
 * Surfaces → Embedding the page): `origins` may frame it beside its own
 * (`kb ui --embed-origin`), and a framed page tells each its tab session;
 * `scripts` are the URLs of classic scripts a framed page loads for them
 * (`kb ui --embed-script`), each told the origins as `data-parent-origins`.
 */
const EmbeddingSchema = z.object({
  origins: z.array(z.string()).readonly(),
  scripts: z.array(z.string()).readonly(),
});
export type Embedding = z.infer<typeof EmbeddingSchema>;

/** No embedder: only the page's own origin may frame it, and it loads nothing for one. */
export const NO_EMBEDDING: Embedding = { origins: [], scripts: [] };

export const ServerMessageSchema = z.discriminatedUnion("op", [
  /**
   * First message after connect. `protocol` is the {@link WIRE_PROTOCOL} the
   * server speaks. A tab of another build keeps working while it speaks the
   * same one; a tab of another protocol reloads, once it is idle
   * (DESIGN-UI.md → Delivery, "A tab outlives its build"). `manifest` is
   * the manifest it stands at now.
   */
  z.object({
    op: z.literal("hello"),
    rev: z.number().int(),
    protocol: z.number().int().optional(),
    manifest: ManifestVersionSchema,
  }),
  /**
   * Who the server takes this connection to be, sent after `hello`: the
   * person, as the deployment's authentication named them, or nobody
   * (`null`). A connection that is nobody's reads, writes and publishes its
   * screen as an agent does, and may not speak on a plugin channel.
   * `embedding` is what the deployment lets an app that frames the page
   * have; absent when no other origin may.
   */
  z.object({
    op: z.literal("person"),
    person: PersonOnWireSchema.nullable(),
    embedding: EmbeddingSchema.optional(),
  }),
  /** Node-level delta after a store change (from any surface: UI, CLI,
   * MCP, agents). Clients apply it to their own index. */
  z.object({
    op: z.literal("tx"),
    rev: z.number().int(),
    upserts: z.array(WireNodeSchema),
    deletes: z.array(z.string()),
    /**
     * The transaction moved the virtual set (the log's `VIRTUAL_ORIGIN`):
     * its upserts are virtual nodes and its deletes leave that set, so a
     * client keeps them out of its store. It names only ids the server's
     * index holds, or held, as virtual: a stored node keeps its id against
     * a virtual one, so a frame never touches a stored node. Absent on
     * every other frame.
     */
    virtual: z.literal(true).optional(),
  }),
  /** Live query result push (full rows, v1; delta shape reserved). */
  z.object({
    op: z.literal("rows"),
    id: z.string(),
    rev: z.number().int(),
    rows: z.array(z.array(z.unknown())),
  }),
  z.object({
    op: z.literal("error"),
    /** The subscription or channel the error is about, when it is about one. */
    id: z.string().optional(),
    code: z.string(),
    message: z.string(),
  }),
  /**
   * Answer to `since` when the gap cannot be expressed as frames: the tail
   * has been compacted past it, the client's rev belongs to another store's
   * counter, or the tail is behind the store it describes and so cannot vouch
   * for any rev at or below its head. `head` is the rev a fresh /api/graph
   * will carry.
   */
  z.object({ op: z.literal("snapshot-required"), head: z.number().int() }),
  z.object({ op: z.literal("pong") }),
  /**
   * The server stands at another manifest, `manifest`: its composition or
   * the machine's trusted code changed, independently of graph transactions.
   */
  z.object({ op: z.literal("manifest-changed"), manifest: ManifestVersionSchema }),
  /**
   * Whether the server watches the root's own extensions, and which folder,
   * root-relative (`null`: it does not). Sent when a connection is greeted
   * and whenever it changes (DESIGN.md → Watching the root's own extensions).
   */
  z.object({ op: z.literal("extension-watch"), folder: z.string().min(1).nullable() }),
  /**
   * Carry out this command (`ui.navigate`, `ui.select`) and answer with a
   * `screen-ack` of the same `id`. Sent only to a connection that has
   * published a screen.
   */
  z.object({
    op: z.literal("screen-command"),
    id: z.string().min(1),
    command: ScreenCommandSchema,
  }),
  /**
   * The screen published as `tab` was not taken: another live connection
   * owns that tab id. The client picks a fresh id and publishes again.
   */
  z.object({ op: z.literal("screen-refused"), tab: z.string(), code: z.literal("tab_in_use") }),
  /** A frame from the plugin that owns the channel `channel`, to this connection alone. */
  z.object({ op: z.literal("channel"), channel: z.string(), data: z.unknown() }),
]);
export type ServerMessage = z.infer<typeof ServerMessageSchema>;

export const UI_DEFAULT_PORT = 4321;
