/**
 * The wire's version is a decision, not a guess (DESIGN-UI.md → Delivery,
 * "A tab outlives its build"). A page of the previous build keeps working
 * against this server as long as `WIRE_PROTOCOL` is the same, so whatever
 * such a page sends or reads is fingerprinted here: the socket's messages,
 * the sandbox frame's messages, the action envelope and its answer, the
 * snapshot, and every action the server offers by id,
 * mode, input and output, as the server's own manifest lists them.
 *
 * When this test fails, follow the compatibility rule in DESIGN-UI.md →
 * Delivery to decide whether to record a new fingerprint or bump
 * `WIRE_PROTOCOL` in `@kb/contracts` too.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Schema } from "effect";
import {
  ActionRequestSchema,
  ActionResponseSchema,
  ClientMessageSchema,
  GraphSnapshotSchema,
  ServerMessageSchema,
  WIRE_PROTOCOL,
  type ActionRequest,
} from "@kb/contracts";
import { schemaToJsonSchema } from "@kb/model";
import { FrameMessage, PageMessage } from "@kb/sandbox";
import { startUi, type UiServerHandle } from "../src/index.ts";

// Protocol 4: an extension row carries its origin (kb's build and the host
// included), its one-line description, and a required family's reason in
// place of `optional`, which a page of protocol 3 requires, so it reloads
// into a build that reads them.
// The strict manifest now carries replacement claims; older pages must reload
// before they can approve a digest without seeing its replacement lines.
// Protocol 6: graph.changes carries identified reaction actors, alongside
// the existing human/agent/cli/script actor strings.
// Protocol 7: manifests carry scoped named-point dependencies and reaction
// matches; earlier strict readers cannot decode or review those claims.
// The days family adds an action (`ext.days.today`) a previous page ignores.
// The snapshot's `virtual` ids and the tx frame's `virtual` flag are optional:
// a previous page ignores them and holds every node as stored, as it did.
// `node.merge` is a new action: a previous page never calls it, and merges as
// it did, with the updates and the delete it is made of.
// `tag.define` takes the tags a new tag extends, an optional input a previous
// page never sends.
// Protocol 8: node.add and node.addTree read an omitted parent as the
// capture target (today's node with days), where a previous page meant the
// top level; its local commit and the server's would disagree, so it reloads.
// `store.backup`, `store.backups` and `store.restore` are new actions a
// previous page never calls.
// `procedure.list`, `procedure.status` and `procedure.step` are new actions a
// previous page never calls. `store.backups` answers whether each backup is
// pinned, a field a previous page ignores.
// A procedure step's status may name the action its check recommends and
// carries its check's notes, fields a previous page ignores. The
// `migration.*` actions are new actions a previous page never calls.
// The manifest adds optional root and machine-local confirmation digests; older pages ignore them.
// Protocol 9 adds the extension-watch greeting and live state; earlier pages
// reject that frame and show a server-message error, so they reload first.
// Procedure actions may carry an optional destructive tone; prior pages ignore it.
// `node.batch` is a new action: a previous page never calls it, and writes a
// selection's rows one call at a time, as it did.
// node.add takes an optional `matching` query; older pages do not send it.
// `ext.check.audit` may answer a `ref-by-text` finding; a page never runs the
// audit, which reads the repository's files, so a previous page is unaffected.
// `node.export` is a new action a previous page never calls; node.addTree
// takes an optional `format`, which a previous page never sends and which
// reads as Tana Paste, the one format it pasted in.
// `migration.plan` and `migration.preview` answer a plan reading node by node
// (`writes`, `more`) in place of `samples`, and take an optional `limit`; a
// procedure step may name its `changes`. A previous page never calls
// `migration.plan`, ignores `changes` and shows a preview's output as values.
// A plan reading's part holds its values typed and by id ({value, name?}) in
// place of words, which only this release's page and CLI read.
// `graph.changes` takes an optional `fields` and then answers each written
// node's values of them (`props`); a previous page never sends `fields`.
// Protocol 10: `extension.marketplace.list` names each index's `origin`, a
// scope or kb's own build, in place of `scope`, which a previous page reads to
// label it; `extension.install` names its marketplace's `origin` too.
// Protocol 11: the Extensions panel previews switches with `extension.impact`
// and reads contribution dependencies and inbound references in `extension.list`.
// Its requests and report decoder need the server that provides them.
// `capture.submit`, `capture.pair`, `capture.pairCode` and `capture.revoke`
// are new actions a previous page never calls, and `kb.manifest` may name a
// `captureContract`, an optional field a previous page ignores.
// Manifest entries carry an optional `callers` list when an action admits
// non-default caller kinds; a previous page ignores it.
// Protocol 12: the page must preserve the program caller when it relays
// WebMCP actions. A previous page instead sends them as the person's calls.
// Protocol 13: the page makes an accepted sidebar approval as a person
// gesture. The server ignores approval claims in external envelopes.
// The page sends the ids its optimistic outline paste minted (`node.addTree`
// `ids`); a server of an earlier protocol could discard those ids and mint its
// own. The fingerprint also covers the existing sandbox protocol.
// `node.update` and `node.batch` carry an `expectedText` precondition; a
// server of an earlier protocol would drop it and commit against changed text.
// The field shortcut depends on the server checking draft and field
// preconditions (`node.delete` `requireEmptyLine`, `node.update`
// `requireUnset`, `field.define` in `node.batch`); a page of an earlier
// protocol reloads before it sends writes.
// `node.batch` takes `tag.define` calls, so a tag made in a picker commits
// with the rows it tags; a server of an earlier protocol refuses that batch
// whole, writing nothing.
// `requireEmptyLine.parent` may be null, a top-level row's draft. An earlier build of
// protocol 13 refuses that input, so the row stays: no new protocol.
// The page sends the ids its optimistic `node.batch` minted (`ids`, one per
// call); a server of an earlier protocol drops them and mints its own, and the
// page catches up to its graph, as for `node.addTree`.
// `node.add`, `node.addTree` and `node.update` take an optional `createFields`,
// including add and update calls in `node.batch`. Earlier pages omit it.
// `requireEmptyLine.parent` may be null, a top-level row's draft. An earlier build of
// protocol 13 refuses that input, so the row stays: no new protocol.
// `node.update` takes `requireSet`, an optional precondition only this
// build's page sends; an older page never needs it.
// `includeSystem`'s description no longer names tags as scaffolding (a tag
// is a node like any); text only, so no new protocol.
// A canvas link's `url` accepts any address a link may open (an app's
// deeplink, a file), not only http, https or mailto, and its description
// says so. An earlier page sends only addresses this build accepts: no new
// protocol.
// The `person` the server tells a connection (and a tab's screen names) is
// a principal: an `id`, the `provider` that named them, and optionally their
// `login` and `avatarUrl`, beside the `name` an earlier page reads, which
// ignores the rest. `graph.changes` names each change's optional `person`,
// which an earlier page ignores too: no new protocol.
// Protocol 14: an extension manifest's `capabilities.secrets` entry may name
// the `ref` its handlers read. The manifest is strict, so a page of protocol
// 13 cannot decode a review that carries one, and its capability lines would
// show a secret without the reference a person trusts; it reloads first.
// `extension.list` says what each point is for (`about`), an optional field an
// earlier page ignores: no new protocol. So are where to see one (`seen`) and
// what a person calls each contribution at it (`nameBy`, `name`).
// `node.addTree` takes an optional `unresolved` and may answer `text`. An
// earlier page sends and reads neither; a server that lacks it drops the
// input and refuses a paste that names what is not here, as it did: no new
// protocol.
// Protocol 15: the page sends each write with a `callId`, and sends it again
// under that id when no answer came; a server of an earlier protocol drops
// the id and would commit the write twice.
// A node and its values carry the keys the server's kb does not know, as the
// store holds them. An earlier page drops them as it reads: no new protocol.
// `node.restore`, an action and a call of `node.batch`, puts a deleted node
// back; an earlier page undoes a delete with `node.add`s, as it did: no new
// protocol.
// The page also sends what each write saw itself take the place of (`seen`),
// in place of a typed text's `expectedText` and `node.delete`'s
// `requireEmptyLine`, which is gone; a server of an earlier protocol drops it
// and would write over another writer's words, or a canvas over theirs.
// `node.add` refuses a node its `matching` query would not answer, in place of
// making it and counting what it does not hold (`unmet`). An earlier page
// shows the refusal, and reads a missing `unmet` as none: no new protocol.
// `hello`, `manifest-changed` and an action's answer name the manifest the
// server stands at. An earlier page ignores the name and reads the manifest at
// every hello, and a page reads that of a server that gives none so too: no
// new protocol.
// `kb.manifest` leaves out the actions' schemas when it is asked to, and a
// listing may come without them. An earlier server lists them all the same,
// and an earlier page asks for them: no new protocol.
// Protocol 16: `node.restore` is `node.putBack`, with no alias. A page of
// protocol 15 undoes a delete by the old id, which this server does not have.
// `node.delete` no longer takes `descendants`: a page only ever sent the
// default, which is all it does now. It answers `outcome` in place of
// `deleted`, which no page read.
// zod 4.6 writes the same schemas in other words (`starts_with`, a nullable
// string as two types), and reads an ISO time only with its seconds, which
// the one caller that sends one, the phone's capture, always writes: no new
// protocol.
// `graph.query` takes an optional `shown`, which leaves out what is in Trash.
// An earlier page never sends it: no new protocol.
// `node.restore`, an action and a call of `node.batch`, takes a node out of
// Trash, and `trash.list` lists what is in it: new actions a previous page of
// protocol 16 never calls. `node.add` and `node.addTree` may answer what came
// out of Trash for them (`restored`), which such a page ignores: no new
// protocol.
// Protocol 17: `node.delete` puts a node in Trash where the store's Trash is
// on (`outcome: "trashed"`). A page of protocol 16 deletes it in its own copy
// and undoes that by `node.putBack`, which is refused for a node the store
// still holds; and a server of protocol 16 deletes for good what a page of this
// one shows in Trash. `made` says what a row was made with; one that does not
// say it only has more in Trash.
// `trash.list` takes `ids` and `olderThanDays`, and answers more; `node.purge`
// deletes for good what is in Trash. No page calls either: no new protocol.
// `ext.days.today` brings a day out of Trash and answers what came out
// (`restored`), which an earlier page ignores: no new protocol.
// `node.get`, `node.add` and `node.addTree` answer how the node is in Trash
// (`inTrash`), which an earlier page ignores, as it does which of the nodes that
// `graph.query` and `graph.search` answer are there (`trashed`). A search that
// asks for those in Trash too is no page's: no new protocol.
// `view.propose`, `location.register`, `location.open` and the gallery's and the
// canvas camera's actions answer what came out of Trash for the place they file
// in (`restored`), which an earlier page ignores: no new protocol.
// `capture.pairCode` and `capture.revoke` ask for a person's approval, where
// they were the host CLI's alone. An earlier page calls neither: no new protocol.
// `node.lock` and `node.unlock` are new actions a previous page never calls;
// `node.get` adds an optional `locks` summary a previous page ignores. The
// lock fields and guard listeners live in the graph and are never sent to a
// previous page, so the wire stays protocol 17.
// Protocol 18: extension.switch no longer releases locks. A page of protocol
// 17 treats a disabled holder as inactive and cannot interpret a release mark.
// An older server would release data a new page expects to stay protected.
// Neither page calls `extension.remove.preview` or `extension.remove.delete`.
// Both send `extension.remove` to keep data protected, so protocol 18 still fits.
// Extension reports now describe family data as open properties. Both builds
// send the same keys and values, including the retained lock counts.
// extension.list adds checks. Older pages ignore them and newer ones read an absent list as empty.
// Protocol 19: an earlier server ignores the empty-row condition on
// node.delete and can delete a row a newer page expects it to keep.
// Its inverse node.putBack can now require the row to be absent.
// notifications.upcoming and notifications.subscribe are additive. Existing apps never request them.
// Protocol 20: extension.settings may carry the instant field type. An older
// page rejects that answer and would edit a reminder as unconstrained text.
// Protocol 21: an older server would reapply tag defaults on undo and redo.
// An older page sends paste as an ordinary add, so the server would supply
// extra template rows the page could not undo together.
// Neither page calls views.migrate. Both discover migrations through
// migration.list, and the remaining actions keep their wire shapes.
// Template counts can include a list of skipped notes. Older pages omit it,
// so a partial update they did not see is refused at confirmation.
// Protocol 22: tagging now supplies defaults. Older pages would plan and
// undo different values and omit the required filled count and write fingerprint on Update.
const RECORDED = {
  protocol: 22,
  fingerprint: "2d31ffe3dee62c15735fb7319a62b126708bf857447ca58b6248c78dbe078d5e",
};

/** JSON with every object's keys sorted, so the fingerprint is the shape's, not its order's. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).toSorted(([a], [b]) => (a < b ? -1 : 1)))
      : v,
  );
}

/** An action as the wire carries it: what a call sends and what its answer holds. */
interface ManifestAction {
  readonly id: string;
  readonly mode: unknown;
  readonly batchOf?: unknown;
  readonly inputSchema: unknown;
  readonly outputSchema: unknown;
}

async function callAction(
  url: string,
  invocation: ActionRequest,
  origin: string | null = new URL(url).origin,
): Promise<unknown> {
  const res = await fetch(`${url}/api/action`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(origin === null ? {} : { origin }) },
    body: JSON.stringify(invocation),
  });
  return res.json();
}

/** Every action the server offers, as its manifest lists them, each by what a call to it carries. */
async function offered(url: string): Promise<unknown[]> {
  const receipt = (await callAction(url, { id: "kb.manifest", input: {} })) as {
    output: { actions: ManifestAction[] };
  };
  return receipt.output.actions
    .map(({ id, mode, batchOf, inputSchema, outputSchema }) => ({
      id,
      mode,
      batchOf,
      input: inputSchema,
      output: outputSchema,
    }))
    .toSorted((a, b) => (a.id < b.id ? -1 : 1));
}

/** Every shape as a parser reads it: the side a page and a server each accept. */
function wireFingerprint(actions: unknown[]): string {
  const wire = {
    client: schemaToJsonSchema(ClientMessageSchema, "input"),
    server: schemaToJsonSchema(ServerMessageSchema, "input"),
    request: schemaToJsonSchema(ActionRequestSchema, "input"),
    response: schemaToJsonSchema(ActionResponseSchema, "input"),
    snapshot: schemaToJsonSchema(GraphSnapshotSchema, "input"),
    frameToPage: Schema.toJsonSchemaDocument(FrameMessage),
    pageToFrame: Schema.toJsonSchemaDocument(PageMessage),
    actions,
  };
  return createHash("sha256").update(canonical(wire)).digest("hex");
}

describe("the wire protocol", () => {
  let root = "";
  let handle: UiServerHandle;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "kb-wire-"));
    handle = await Effect.runPromise(startUi({ root, port: 0, openBrowser: false, builds: null }));
  });
  afterAll(async () => {
    await Effect.runPromise(handle.stop);
    await rm(root, { recursive: true, force: true });
  });

  test("is the version recorded with the wire it names", async () => {
    const actions = await offered(handle.url);
    expect(actions.length).toBeGreaterThan(50);
    const now = { protocol: WIRE_PROTOCOL, fingerprint: wireFingerprint(actions) };
    expect(now, "the wire changed: see the comment at the top of this file").toEqual(RECORDED);
  });

  test("an unidentified page can replay ordinary edits but cannot accidentally apply a tag rule twice", async () => {
    const id = "n.page-history";
    const parent = "n.history-parent";
    for (const row of [parent, id])
      expect(
        await callAction(handle.url, {
          id: "node.add",
          input: { id: row, text: "Edited", parent: null },
        }),
      ).toMatchObject({ status: "succeeded" });

    // Without a named person the server uses the same wire as a request without Origin.
    const undo = (input: unknown, action = "node.update") =>
      callAction(handle.url, { id: action, history: "undo", input }, null);
    expect(await undo({ id, text: "Original", parent })).toMatchObject({ status: "succeeded" });
    const setProps = [{ field: "sys.f.type", value: { t: "ref", v: "sys.tag" } }];
    expect(await undo({ id, text: "Changed", setProps })).toMatchObject({
      status: "failed",
      code: "forbidden",
      message: expect.stringContaining("who you are"),
    });
    expect(await callAction(handle.url, { id: "node.get", input: { id } })).toMatchObject({
      status: "succeeded",
      output: { node: { text: "Original" } },
    });
    expect(await undo({ id }, "node.delete")).toMatchObject({ status: "succeeded" });
  });

  test("carries the source text precondition from the page to the update planner", async () => {
    const id = "n.changed-before-link";
    expect(
      await callAction(handle.url, {
        id: "node.add",
        input: { id, text: "newer source text", parent: null },
      }),
    ).toMatchObject({ status: "succeeded" });
    expect(
      await callAction(handle.url, {
        id: "node.update",
        input: { id, text: "linked text", expectedText: "older source text" },
      }),
    ).toMatchObject({ status: "failed", code: "conflict" });
    expect(await callAction(handle.url, { id: "node.get", input: { id } })).toMatchObject({
      status: "succeeded",
      output: { node: { text: "newer source text" } },
    });
  });
});
