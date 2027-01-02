# `kb ui` — browser outliner + subscription backend (design doc)

Tana-style outliner UI for kb, served locally by `kb ui`, opened in the
browser. A client-side index for instant interaction; a **subscription
layer that lives in the backend** so other apps (not just this UI) can
subscribe to live queries later. MCP Apps generative UI is phase 2.

## Decisions (from Q&A)

| Decision        | Choice                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Shell           | Browser app served by `kb ui` (no Electron/Tauri). **Why not Electron for "local ops like materialization":** those ops run in the `kb ui` bun server, which has full fs access — the browser only calls actions. Electron's sole trick is bundling Chromium+Node to get fs in one process; we already have a local server process. Zero gain, +200MB.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Frontend build  | **Vite+ (`vite-plus@0.2.8`, on npm, Evan You et al — confirmed installable)** + React 19 + Tailwind 4 + Zustand — same stack as nxus, so its outliner forks in cleanly. If vp misbehaves anywhere, its config is Vite config; plain-Vite fallback is a dependency swap.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Bun's role      | Runtime for the server only (`kb ui` = Bun.serve listen + WS upgrade + `Bun.file` bodies). HTTP routing, asset/static reads, SubscriptionHub message/broadcast/cleanup, and fs-watch reloads are Effect v4 programs (`@effect/platform-bun` FileSystem). **Not** `@effect/platform-bun` `BunHttpServer` as the outer server: on effect@4.0.0-beta.106 its `HttpServerRequest.upgrade` path deadlocks on the request fiber when awaiting the open deferred / forking `socket.runRaw` from that fiber (empirically verified). Protocol-preserving Bun.serve WS + Effect hub is the working single boundary. Bun ≠ bundler here; Vite builds the frontend. No Effect in the browser bundle.                                                                                                                                                                                                                                                                                                                                                                                 |
| Reactivity      | Client-side datalog index (Logseq architecture) **plus** backend subscription hub designed for third-party consumers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Edit scope v1   | Solid basics (outline CRUD, props/tags panel, [[ref]] autocomplete, query page, backlinks)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| MCP Apps        | **Backbone now, apps later**: shared render layer (query + template → HTML) ships in this wave and kb MCP serves one `ui://` resource through it. Adding an "app" later = adding a template + query, nothing structural.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Editing surface | **The editor is the main human editing surface.** The outline (`@kb/outline`) and its UI (`@kb/outline-ui`) are where a person creates and edits every core concept: nodes, tags, fields and their types and options, references, queries, views and their settings, layouts, and the switches and settings of extension families. A concept that can be written only through the CLI or MCP, or only as a raw `sys.*` value, is a gap, recorded as a `#gap` node (the editor audit: `docs/research/2026-10-20-editor-audit.md`). The CLI and MCP are equal surfaces for agents: they reach the same actions, and neither is the editor's fallback.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Navigation      | **Every navigation is in the URL.** Going somewhere (opening a node, zooming or unzooming the outline, entering or leaving an ontology scope, switching a page, a perspective, a canvas or a lab scene) goes through the router: the focused pane moves by `navigate`, which pushes a history entry, so back and forward walk it and a reload lands where the page was. No gesture moves the place the focused pane shows by writing a store alone; the page's zoom follows the URL (Panes and layouts: the zoom is a location). Minor state a page chooses to reflect is replaced, not pushed (`replacePath`): which pane is focused, including a pane just opened beside (its predecessor stays on screen), and a location the page cannot show. The URL names the focused pane only: a pane that is not focused moves in the layout, without a history entry, and a link restores the focused pane, not the arrangement around it. Not places: selection, a reveal within the zoom, a popover, an expanded row, entering a canvas group, presenting a canvas, scroll. |

## Why bun _and_ vite (your question)

The backend must be bun — kb's store/query/registry code is bun TS, and
`kb ui` is just another surface over the same registry. The frontend is a
normal web app; Vite is its dev server + bundler. They compose:
`kb ui --dev` proxies to Vite HMR; production `kb ui` serves `ui/dist/`
static files. Vite+ ("vp") is a superset CLI — if you install it later the
config carries over unchanged.

## Architecture

```
browser ──HTTP GET /api/graph────────► kb ui server (bun)
   │  ◄──full node set (jsonl parse)──   │
   │                                     ├─ registry.invoke (same actions as CLI/MCP)
   │ ──POST /api/action {id,input}─────► ├─ JsonlStore commit
   │  ◄──receipt───────────────────────  ├─ fs.watch .kb/nodes.jsonl
   │                                     └─ SubscriptionHub
   │ ◄──WS: tx events / query rows ─────────┘
index (client) ← re-run open queries on tx
```

Server ownership lives behind the stable facade `packages/app/server/src/index.ts`, which
re-exports the public CLI/server seam (`startUi`, `runUiCli`, …). The
implementation modules under `packages/app/server/src/` split by concern:

| Module              | Owns                                                                                            |
| ------------------- | ----------------------------------------------------------------------------------------------- |
| `server.ts`         | Bun.serve / Effect runtime boundary, fs-watch, CLI entry, Scope shutdown                        |
| `http.ts`           | Effect REST/API routing, failure mapping, kb asset GET, SPA static fallback                     |
| `request-health.ts` | HTTP deadlines, in-flight handler counts and event-loop lag ([Delivery](#delivery))             |
| `delivery.ts`       | how every answer is sent: `304` revalidation and its coding ([Delivery](#delivery))             |
| `invoke.ts`         | how the server runs an invocation it is handed: reload, then the invoke core; logs each refusal |
| `session.ts`        | Effect `SubscriptionHub` (clients, message processing, broadcast, cleanup)                      |
| `assets.ts`         | Effect SPA `ui/dist` static + `.kb/assets` serving (`Bun.file` body at boundary)                |
| `saved-queries.ts`  | Effect list/materialize `.kb/queries/*.edn`                                                     |
| `paths.ts`          | `KB_PKG_ROOT`, `UI_DIST`                                                                        |

- **Client index**: the browser loads all nodes once and asks them the same
  datalog the CLI does (`@kb/query` is isomorphic TS). Keystrokes never wait
  on the network.
- **Mutations**: `session/runtime.ts` invokes isomorphic actions against the
  browser's `BrowserStore` and existing index first, then sends the
  same invocation through one ordered `POST /api/action` push lane. The local
  write stays visible until its receipt is confirmed, under the hold rules of
  [Replica sync](#replica-sync). An isomorphic action whose declared mode is
  a read is answered from the replica and never pushed, since it has nothing
  to replicate. Port-only actions remain server-owned.
  `hydrateFromWire` opens the page on the graph it loaded
  ([a page holds kb's graph, or it has not loaded](#delivery)); live resync
  uses `refreshFromWire`.
  When an action declares `mints`, the page takes the final id or ids from
  that key in the local receipt and sends them in the same input key. The
  server therefore commits the identities the page already shows.
  When it declares `places`, the input that names where a node goes, and a
  call omits it, the page sends the place its capture target answered there,
  so the server puts the node where the page shows it
  ([Days](./DESIGN.md#days)).
- **Change flow**: server fs-watches `.kb/` (catches CLI/MCP/agent writes
  too) → reloads nodes → applies what moved to its index → broadcasts node-level
  deltas on WS → the client applies deltas → open queries re-run.

### Replica sync

A local write refused with `invalid graph transaction` signals replica divergence:
the tab requests a full server snapshot before the next edit. Every local write
refusal is also reported to `/api/client-failure`, which uses the server’s
structured refusal log (action, code, tab and node ids, never free text).

The browser replica is the server's graph as of one `rev`, with the local
writes the server has not confirmed laid over it. One state machine,
`BrowserReplica` in `session/replica.ts`, owns that. `KbWsClient` carries its
messages and asks `since` on its behalf, `api/live.ts` runs the snapshot fetch
it asks for, the graph store (`stores/graph.store.ts`) holds what it applies,
and the outline reads its rows from that (`outlineNodes`). None of them reads
a rev.

**State.**

- `rev` is the server rev the replica stands on. There is one rev space, the
  server's. Only an applied frame or an installed snapshot moves it.
- The **server image** is every node as the server had it at `rev`, including
  held ones.
- A **hold** is opened by each local write that is pushed. It carries the ids
  that write's local commit touched, and `at`, the rev named by its receipt
  (unknown until the receipt arrives). A held id shows its local image, and
  every other id its server image, once the two make an outline together
  (_Apply a frame_).
- The **phase** is one of `live`, `catching-up(from)` (a `since(from)` is
  outstanding, asked of a snapshot just installed or not) or
  `awaiting-snapshot(fetching, crossed, failures)` (`crossed`: a new socket
  said hello while the fetch was in flight).

**Transitions.** Each row is an event and each column a phase. "fetch" means
`GET /api/graph`, and "fetch unless fetching" leaves an in-flight fetch alone.

| Event                       | `live`                             | `catching-up(from)`                                          | `awaiting-snapshot`                                           |
| --------------------------- | ---------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------- |
| `tx`, rev ≤ `rev`           | ignore                             | ignore                                                       | ignore                                                        |
| `tx`, rev = `rev`+1         | apply                              | apply, → `live`                                              | ignore: the snapshot and its `since` cover it                 |
| `tx`, rev > `rev`+1         | `since(rev)`, → `catching-up(rev)` | `since(rev)` unless `from` = `rev`                           | ignore                                                        |
| `hello`, head = `rev`       | `since(rev)`, stay                 | `since(rev)` again, → `live`                                 | fetch, or mark the one in flight `crossed`                    |
| `hello`, head ≠ `rev`       | `since(rev)`, → `catching-up(rev)` | `since(rev)` again: a new socket has no question outstanding | fetch, or mark the one in flight `crossed`                    |
| `snapshot-required`         | fetch, → `awaiting-snapshot`       | fetch, → `awaiting-snapshot`; see "One snapshot per answer"  | fetch unless fetching                                         |
| snapshot fetched            | ignore                             | ignore                                                       | install, `since(snapshot.rev)`, → `catching-up(snapshot.rev)` |
| snapshot fetch failed       | —                                  | —                                                            | not fetching; retry after 500 ms, doubling to 10 s            |
| retry due                   | —                                  | —                                                            | fetch unless fetching                                         |
| `reconcile` (a push failed) | `since(rev)`, → `catching-up(rev)` | `since(rev)` unless `from` = `rev`                           | ignore                                                        |

**Apply a frame.** The frame's upserts and deletes go into the server image.
The visible replica takes them only for ids that no hold holds. `rev` becomes
the frame's rev, and every hold whose `at` ≤ `rev` is released.

What the page shows is an outline at every moment: each child there, under
one parent. A frame may not fit what is held: a row the person moved and
another writer moved too would be under two parents, and no write over that is
taken, so the next words typed anywhere would be refused. While what was taken
does not stand with what is held (`ReplicaView.stands`), the page takes none
of it. It is tried again, all of it as one change, whenever the machine
moves, and with nothing held any more it is the server image, which stands.

**One view update per entry point.** The machine is moved through events in
bursts (`receiveAll`; `receive` is a burst of one), and what a burst — or a
settle, or a drop — decided the visible replica takes is applied once, at
its end, at the rev it ended on: the net change per id, so a burst of frames
is one outline projection, not one per frame. An installed snapshot replaces
whatever the burst had taken before it. `api/live.ts`, the one place live
events enter the machine (socket messages, the fetched snapshot, a retry),
queues them and hands them over as one burst per animation frame, or after
100 ms where no frame comes, so the live stream costs at most one store
update per frame. A page nobody sees paints none: a hidden tab, or a page in
a frame its host hides, which still reads as visible. Holding an event for a frame is latency to the machine, which the
table already tolerates.

**Install a snapshot.** The snapshot becomes the server image and `rev`
becomes its rev, even when that is below the old one. Every hold whose `at` ≤
`snapshot.rev` is released, because the snapshot contains that write whether
or not a frame for it was seen. The visible replica becomes the snapshot, with
each id that is still held keeping its local image, and waits as a frame does
while the two are no outline together.

**Holds.**

- A write's hold is settled by its push's receipt. A succeeded receipt
  carries `rev`, the server log's head once the invocation had committed, so
  every frame it caused is at or below it. The hold records `at` and is
  released when `rev` reaches it, at once if `rev` already has. While the
  replica awaits a snapshot, the snapshot's install decides instead. A write
  the server commits as a no-op causes no frame, and is released the same way.
- A push has two bad outcomes. _Refused_: the server answered with a failed
  receipt. The hold is dropped at once and the replica reconciles.
  _Unreached_: no answer came (`api/reach.ts`: the request failed, a gateway
  answered 502, 503 or 504, kb itself answered 503 because it has no store to
  write to, or the answer was cut short). The server may have the write or
  not, so the write keeps its hold, and its row keeps what the person sees,
  until the lane has an answer.
- Releasing a hold shows the server image, including an absence, for each of
  its ids that no other hold still holds.
- Typed text is a write too. The node's first keystroke opens a hold, later
  keystrokes join it, and the coalesced push settles it.

**Push lane.** A tab's writes reach the server in the order the tab
committed them, over one lane (`session/runtime.ts`), whichever writes they
are; the server judges each against the graph the person saw when they made
it. Typed text coalesces in the lane, not beside it: each keystroke commits
to the replica at once, and its push lingers as the lane's last write until a
pause (`RUN_PAUSE_MS`) passes with no keystroke for that node, or any other
write is pushed or lingers, which sends it first (`invokeCoalesced`). Only
the last write lingers, so a keystroke joins only the push right before it,
never one another write has followed. So no write waits on the network before
it commits locally — Enter splits the row at once, and the next keystroke
lands in the new one — and no text is pushed after a write that followed it,
such as the undo or merge that deletes its node. A document an editor writes
whole, a canvas's, goes the same way (`PageWrites.writeDocument`): each edit
is in the replica at once, and the last of a run is pushed. A document that
another writer changed meanwhile is not given up: the lane reads theirs, has
the document's editor make the edit again on it (`rebase`), and sends that in
the refused write's place, before whatever is queued behind it
(`session/document-write.ts`).

A call only the server can run goes over the same lane. One that writes takes
its turn there. One that only reads, as the server's manifest lists it, is
asked once every write the tab committed before it is answered, so it sees
them, and holds none: no write waits for its answer, and none is sent sooner,
later or in other pieces for it. So text still being typed is not sent for a
read, which waits for the pause the text waits for. Reads may be answered in
another order than they were asked in, so whoever asks twice says which answer
stands. An action the manifest does not list, or any before the page has read
it, takes a write's turn.

A write whose refusal stands is said once, as a change that was not saved,
whether the server refused its push, whose hold is dropped, or the page
refused it before (`sayRefused`). When it carried words, which nothing on the
page shows now, the toast holds them all (`toastHolding`) and does not leave
by itself: a row's texts or the rows of a paste (_Copy text_), of which it
says how the first begins, a field's typed values, a number and a date too
(_Copy value_), or a document (_Copy document_). When the row was deleted, it
says that, and an empty row whose parent went says nothing. A node that is
gone is never named by its id. A node has one such toast for the same words,
which keeps the fullest of them, and one for its document, which keeps the
last.
The server writes every call it refuses to its log, by action, code, tab
session and node ids, never the refusal's message, which may quote what was
written or what the graph holds (`server/src/invoke.ts`).
A successful receipt that names different minted IDs also drops the hold
and asks the server for missed changes. The settled receipt names the IDs
the server committed.

**A write says what it was decided on.** Every write is pushed with the text
of each row its local commit edited, the values of each field it changed and
what it deleted, as the page showed them (`asSeen` in `session/runtime.ts`;
DESIGN.md → Action registry → What a call saw): typing, Enter in a text, a
merge, a pick, a field's new value, a command, a delete, an undo, whichever
surface asks, so none can forget it. The server refuses one that would replace
words or a value another writer has put there since, or delete a row that
changed or gained a row since the person saw it. A value added beside theirs,
a tag for one, replaces nothing. The page goes back to what is there, and says
so. A run of typing says the text its first keystroke was typed over, and a
run of a document's edits what the first of them was made from.

**A server that is away.** An unreached write parks the lane
(`session/push-lane.ts`). It stays at the head and what the person does next
queues behind it in order, with no toast. The lane sends again when the live
socket opens, or by itself after 500 ms, doubling to 10 s. What the page asks
for as the socket opens goes behind the writes that waited. Every sending of a
write carries the same call id, so one the server had already is not committed
twice (DESIGN.md → Action registry → A call that is repeated); its answer has
no output, and the settled receipt keeps the tab's own. A write that was ever
sent is never joined by a later keystroke, since the server may have it. One
that was not still is, so a run of typing waits as one write. An action only
the server can run does not wait, whether it writes or reads: it fails at once
with _kb is not reachable. Try again when it is back._, or, when kb had taken
it and its answer was cut or came too late (504), with _kb did not finish
answering, so this may have been done. Look before you do it again._ The
writes that wait are in this tab's memory and nowhere else, as a refused text
a toast holds is, so while there are any, closing or reloading the tab asks
first (the browser's own question, `stores/connection.ts`).

**What the table guarantees.**

- Only the server escalates to a snapshot. The browser fetches `/api/graph`
  only after the server answered `snapshot-required`. Dropping a hold asks
  `since` and nothing more.
- No commit is lost while a connection opens. The server sends frames only
  once it has read the socket's `watch-tx`, after its hello, so a hello at
  the replica's own rev does not say that nothing follows. The `since(rev)`
  asked at every hello is read after `watch-tx`, and brings what committed
  before it. Where nothing did, no answer comes, so none is awaited.
- One snapshot per answer. A server whose log does not cover its store
  answers `snapshot-required` for every rev up to its head, until its next
  commit. When that answers the `since` asked of a snapshot just installed,
  and names its rev as the head, the snapshot is already that head's: the
  phase becomes `live` and nothing is fetched. A snapshot whose fetch a hello
  crossed may be the server's before this one, at the same rev with other
  contents, so the answer to its `since` is fetched for.
- `awaiting-snapshot` is left only by installing a snapshot. A hello at the
  replica's rev does not clear it, and a failed fetch is retried until one
  lands.
- No frame is applied over a snapshot it predates, and none is lost to one.
  Frames that arrive while the snapshot is fetched are ignored, and are
  replayed by the `since(snapshot.rev)` that follows its install.
- A frame never rolls back a local write that is newer than it. The frame
  lands in the server image, under the hold.

A server whose head is behind the replica's rev (its tail was replaced, not
restarted: `rev` survives a restart, see `protocol.ts` → `GraphSnapshotSchema`)
is not treated as a special case. The replica asks `since(rev)`, the server
answers `snapshot-required` for a rev ahead of its head, and the snapshot's rev
is authoritative. The browser never infers a restart from a head.

### Replica queries

The page asks datalog of the replica's engine, and the engine answers in
its own time: no page code holds a synchronous query handle. What the page
holds is its **query answers** (`ReplicaQueries`, `@kb/ui-sdk`), one per
query text, each as of a generation of the replica.

- **The engine lives in a Web Worker.** The page's replica index is a
  `RemoteIndex` (`@kb/query`): the node table and its point reads stay on
  the main thread, and the datalog engine lives in a worker
  (`engine/index.worker.ts`, `serveIndex`), fed the same txs. A query is
  a message to it and its answer a message back, so a slow query never
  holds the page. The server and the CLI keep their in-process index; the
  worker is the page's alone. A host without workers (the unit tests)
  serves the same protocol in-thread (`inThreadPort`, which a test takes
  from `@kb/ui-test-kit`). The engine is the worker's: the page SDK carries
  no index (`@kb/ui-sdk` exports neither `GraphIndex` nor
  `inThreadPort`) and `@kb/query` declares itself free of side effects, so
  the page's own bundle carries no engine. A build holds it to that:
  `packages/app/server/tests/page-bundle.test.ts` fails when a chunk
  `index.html` loads carries the engine, or when those chunks pass their
  byte budget, `page-eager` (`DESIGN.md` → Budgets).
  Every page downloads the worker too, so it is the engine and no more. It
  is built with the code that reads what a family's values point at
  (`BUNDLED_CARRIERS`, the declarations' `refCarriers`), and the page tells
  it the rest as data: the nodes, and who owns each seeded one. No family's
  declaration is in it, which the same test holds it to, with a budget of
  its own (`page-eager`'s `worker`).
- **Every run has a budget.** A query is given `QUERY_BUDGET_MS` from the
  moment the engine starts it. A run that overruns is stopped — the worker
  is terminated, a fresh one is loaded from the table, and the runs it had
  queued are asked again — and its answer is `over-budget`, which readers
  show as "took too long" rather than as wrong datalog. A run the engine
  cannot interrupt (in-thread) is still answered `over-budget` when it
  returns late. A move of the replica asks every watched query again, and
  the engine runs only those whose last run read something the move
  touched; the others it answers from what it remembers (DESIGN.md → Query
  layer → A run's read set). A restarted engine remembers nothing.
- **Time moves answers too.** An answer whose run read the clock
  (`kb/today`, `kb/instant-now`, …) holds until a time (`holdsUntilMs`,
  DESIGN.md → Query layer); from then it is not current, and a watched one
  is asked again, so a page left open past midnight shows the new day
  without a write. The page holds answers against its wall clock
  (`AnswerClock`, `pageClock`).
- **Query nodes too.** The rows under a query node, a chart over it and a
  count of it are answers like any other: the page subscribes to no query
  over `/ws`, whether the socket is open or not.

- **A read never blocks.** A reader reads the last answer the page has for a
  query and whether it is current. A query not yet answered reads as no
  rows; one the engine refused reads as the error it threw. Reading a query
  that is not current asks the engine for it, after the reader's turn.
- **One execution per query.** Every reader of one query text shares its
  answer, so the results under a query node, its count and a chart over it
  are one run, and a query asked twice before it is answered is asked once.
- **Live while watched.** A mounted reader watches the queries it read
  (`useQueryAnswer`, `useAnswered`); when the replica moves, the watched ones
  are asked again, and until their new answers arrive readers keep the last
  ones, so a write never blanks what the page shows. A new answer whose rows
  are the last one's keeps the last one's rows array, so a reader that
  derives from the rows does no work for a move that did not change them. A query nobody watches
  is asked again only when read, and is forgotten once enough others have
  been read since.
- **Pure readers stay pure.** A `@kb/model` reader that takes a synchronous
  runner (`resolveOntology`, `allowedRefIdsOf`, `relationFieldsFor`) runs
  over the answers' runner, and a React reader re-runs it when an answer it
  read arrives (`useAnswered`); an event handler waits for every query it
  asks to be answered as of now (`settle`, the page's `answered`). The
  walk keeps the entries it reads until it finishes, including when it
  reads more queries than the cache would otherwise keep.
- **A value that must not be drawn half-built** (a graph) is held at its
  last settled value for the same subject (`useLastSettled`).
- **A failed query is said in its place.** A section whose rows a query
  names (References, a definition's instances) reads it with
  `useAnsweredPart`. When the engine refuses the query, or stops it at the
  time limit, the section says so where its rows would be and offers **Ask
  again** (`FailedQuery`), and the rest of the page stays as it is. A write
  asks again too. A reader with no such place throws the same
  `QueryFailure` to the error boundary around it, whose **Try again** asks
  the query again.
- **An answer is one a person is shown**, so
  [what is in Trash](DESIGN.md#out-of-sight) is in none of them. The page says
  so with the query (`QueryRequest.shown`) and the engine leaves it out, so
  the page's own bundle does not carry the code that does.
- **Actions.** An isomorphic action that runs on the page asks datalog of
  `QueryEngineService`, which the page binds to the same engine, one query
  at a time, outside the shared answers (its query may carry inputs). It says
  itself whether its rows are shown, as it does on the server.

### Delivery

HTTP routes compose the action runtime when they invoke an action. Static
files and identity reads use the filesystem without building that runtime.

HTTP handlers have 35 seconds to produce a response, allowing a screen command
to wait its full 30 seconds. On expiry `kb ui` responds with a plain-text 503
and `Retry-After: 1` so a capture client treats the timeout as a delivery failure
it can retry, unless a write of the request had taken its lock
(`WriteLockTaken`). Then the commit may have landed, and the answer is a
plain-text 504 without `Retry-After` that says the outcome is unknown and to
read `graph.changes`. A response the handler finished is always the answer,
however late it came. The host requests cancellation of the handler and writes one line
to stderr with the method and path. Bun's HTTP idle timeout is 45 seconds on
either listener. WebSocket traffic and streaming response bodies continue under
their own lifetimes.

`GET /api/health` runs after the normal request guard and reads only process
metrics. It reports active HTTP handlers (`inFlight`), the age of the oldest
in milliseconds (`oldestRequestMs`), and the event loop's delay
(`eventLoopLagMs`), sampled once a second. A sample delayed by at least one
second is logged to stderr when the loop resumes.

How the page's bytes reach a browser, which is often across a tailnet relay
with a round trip of 100 ms or more. The server's HTTP boundary
(`packages/app/server/src/delivery.ts`) is the one place an answer is
encoded or answered `304`; a route says what it answers and how long it may
be kept, never how it is sent.

- **Kept by name.** Everything under `ui/dist/static/` is the bundler's
  output, named by its digest (Vite's `build.assetsDir`), and is sent
  `Cache-Control: public, max-age=31536000, immutable`: a browser that has
  it never asks again. Every other `ui/dist` file (`index.html` and the SPA
  fallback, the public files, the sandbox frame's script) is `no-cache`
  with a weak `ETag` that is a digest of its bytes, so a reload revalidates
  it in one round trip and gets `304` when it has not changed
  (`staticCacheHeaders`, `assets.ts`). A size and an mtime do not name a
  build's file: a Nix store gives every file one mtime, and `index.html`
  keeps its size from build to build. They only tell the server when to work
  a digest out again. A repository extension's page half is kept by its
  digest the same way (`EXTENSION_PAGE_HEADERS`, `http.ts`).
- **A tab outlives its build.** A release replaces `ui/dist`, and a tab
  opened before it keeps working: it reloads only when it cannot.
  - _Earlier builds are still served._ When a server starts it keeps the
    build it serves in kb's cache (`<cache>/ui-builds`, `KB_CACHE` or the
    platform's cache directory): one directory per build, published whole,
    of which the newest eight stay. Servers sharing that cache never remove
    a build another has just published, since a build is removed only whole
    and only by a server that listed it; one a server restarts on while
    another prunes it can still go (GAP [[01M6H0QPT8K2YPY6XV6SM5WRYH]]).
    A kept build's folders are the archive's own to remove, whatever modes
    the package it was copied from had, and one that cannot be removed is
    said and keeps no other from going.
    Every file under `static/` is named by
    its digest, so one the current build lacks is served from whichever kept
    build has it, and never from outside that build's own files; one no kept
    build has is `404`, never the page (`server/src/build-archive.ts`). Nothing about this is in the package:
    whatever installs kb, the server keeps its own builds. Tabs get the
    current sandbox frame script, which is covered by the wire protocol.
  - _A build is not a protocol._ A build changes with every release; the
    wire a page and a server must agree on changes rarely. Every
    connection's `hello` names the server's `WIRE_PROTOCOL` (`@kb/contracts`
    → `protocol.ts`), and a tab of the same protocol keeps working whatever
    build the server serves. The wire's fingerprint — the socket's messages,
    the sandbox page and frame messages, the action envelope and answer, the
    snapshot, and the input and output of every action the server offers, as
    its manifest lists them — is
    recorded beside the version
    (`server/tests/wire-protocol.test.ts`), so changing any of it fails until
    someone checks compatibility in both directions. Record the fingerprint
    when both builds can still work together. Bump the protocol when either
    side would read a message differently.
    A program that runs kb rather than serving its page keeps the same
    rule: kb desktop reads the protocol from `kb --version --json` and runs
    only a kb of its own protocol.
    Changing the meaning of an action across builds requires a protocol bump,
    even when the action's new input is optional. An older server would drop a
    conditional text edit's precondition
    ([Conditional text edits](DESIGN.md#conditional-text-edits)), or what a
    call saw.
  - _A reload waits, keeps the page, and says so._ A tab reloads when the
    server speaks another protocol, or as a fallback when a chunk it asks
    for is gone even so (Vite's `vite:preloadError`, or a view's error
    boundary, which says "kb was updated" meanwhile). It waits until the page
    is idle: no write the server has not confirmed, no refused text that only
    a toast still has, no draft open in a field, a pause in typing and
    clicking, and a server that has just answered for the page. Before it
    goes, it writes down where each pane is scrolled and where the caret is;
    the route and the panes survive a reload already, and the next page puts
    the rest back (`stores/reload.ts`). Meanwhile a small chip says "kb was
    updated · reloads when you pause", with "Reload now", which is off while
    kb is not reachable. Both causes go through one
    guard, once per build: the tab's session storage records the build it
    reloaded for, so a reload that lands on the same build leaves the chip
    to the person instead of looping, and a reload goes by itself only once
    that record is kept. A page that is not a build (the dev
    server's) follows none (`@kb/ui-sdk` → `lib/stale-build.ts`).
  - _A view waits for a server that is away._ A chunk that does not arrive is
    of an older build only when the server answers (a `HEAD` of the page,
    within 3 s). While it does not, nothing is announced and nothing
    reloads: the view's place says "kb is not reachable · This page opens
    when kb is back", with "Try again", and the view opens by itself when
    the live socket does. A chunk is not asked for at all while the socket
    is closed and the server does not answer, because Chromium keeps a
    module that failed to arrive as failed until the page reloads
    (`askForChunk`). So every lazily loaded component is `@kb/ui-sdk`'s
    `lazy`, which asks again after a failure; lint refuses `React.lazy`,
    which does not. Only a view has the place to say what is missing. A part
    of a page (`LazyPart`, or `deferred`: a dialog, a section under a row,
    the grid a second pane opens, a theme's art) keeps what stands there
    while it loads, and leaves the page around it as it is. One a person
    asked for with a press is not to appear by itself later, so who opened it
    hears that kb is away (`onAway`), lets it go and says so. A part that
    crashes is still its view's crash (`tests-render/server-away.e2e.ts`).
  - _A page holds kb's graph, or it has not loaded._ Nothing stands in for a
    person's graph. When the first `GET /api/graph` gets no answer, the
    workspace's place says what a waiting view says, the header says
    "offline", and the page opens by itself when the live socket does. An
    answer that is a failure is given in its words, with "Try again". Until
    the page has loaded, nothing on it says that a node is missing or that a
    list is empty, and a write is refused with "This page has not loaded kb
    yet. Try again when it has." A graph that came over a socket that was
    open already asks for what was committed after it. The demo graph opens
    only in a page built to show it (`VITE_USE_FIXTURES`), which asks no
    server anything and keeps its writes to itself.
- **The graph is made only to be sent.** `/api/graph` is JSON at a
  version: the hub names the state it is of by the index's generation and
  the log's head, and that name is the strong `ETag` of a `no-cache`
  answer. A tab that holds the version gets `304` before any text is made.
  The hub keeps each node's JSON while the node stands, so after an edit it
  writes out the nodes the edit changed and joins the rest (`session.ts`).
  It does not check them against the wire's schema, which the page does.
- **In few files.** What every page loads is two scripts beside the
  bundler's own: kb's code, and the libraries (`PAGE_FILES`,
  `packages/app/ui/vite.config.ts`). What only some pages use is a chunk of
  its own, asked for by the page, the setting or the gesture that uses it:
  a scene, a renderer, a chart's engine, Settings, a family that is off.
  An icon comes in the four weights kb draws, regular, bold, fill and
  duotone, and a build that finds another asked for fails
  (`drawnIconWeights`). zod comes with its English words, which the page
  gives it as it starts (`main.tsx`), so a refused input says what was
  expected; its other languages load only for a page half that may name them.
  The `page-eager` budget holds the number of files, their bytes and the
  bytes of the query engine's worker (`page-bundle.test.ts`).
- **Compressed when it is text.** A `200` whose type is script, style,
  markup, JSON or SVG and whose body is at least 1 KiB goes out in a coding
  the request's `Accept-Encoding` weighs highest (its q-values, `*` for a
  coding it leaves unnamed). What the answer is decides which codings it
  has, and which wins a tie (`delivery.ts`):

  | The answer                                                       | Its codings, best first                               | How long the encoding is kept                       |
  | ---------------------------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------- |
  | a file the client may keep (it has an `ETag`, or is `immutable`) | brotli at quality 6, gzip: the smallest               | for the process, by its SHA-256, in a 64 MiB budget |
  | data a write changes (`/api/graph`, a receipt, any other body)   | zstandard at level 1, brotli at 4, gzip: the quickest | the graph's while its version stands; no other's    |

  The server answers nothing else while it encodes, so data takes the
  quickest: at 50,000 nodes zstandard needs a quarter of brotli's time, for
  a body about a fifth larger. Chromium and Firefox take it on a secure or a
  local page, and Safari from 26.3; a client that does not gets brotli or
  gzip, as it asks. Every answer that could be encoded says
  `Vary: Accept-Encoding`, its `304` too. Media, which is compressed
  already, an event stream and any streamed body go as they are. A
  `POST /api/action` receipt is encoded as a read is (the manifest is the
  largest JSON the page reads).

- **Asked early, and once.** `index.html` preloads `/api/graph`, so the
  snapshot downloads beside the bundle rather than after it, and the boot
  asks for `kb.manifest` beside the graph and follows it once the graph is
  in (`components/App.tsx`). A load asks for the manifest once. The server
  names the manifest it stands at in every action's answer, in each
  connection's `hello` and in every `manifest-changed` (`protocol.ts`), and
  the page asks again only when that is not the one it read
  (`lib/manifest.ts`). A manifest that moves between the page's read and its
  socket's opening is so told of by the `hello`. The name belongs to one
  server process, so a page asks a server that was replaced, and not one it
  only reconnects to. An answer names the manifest from before its call ran,
  so what the page holds is never older than its name. A server that gives no
  name is asked at each `hello`. The migrations are the manifest's families',
  so the page asks for them once it has the manifest, and again when it moves
  ([Settings](#settings)). The page asks for the listing without the actions'
  JSON Schemas, which nothing on it reads.
- **Asked again, when it failed.** What the page reads of what its server
  composed is one kind of reading (`stores/server-reading.ts`; an extension's
  page has it as `BrowserHost.serverReading`): the migrations, Settings'
  report and marketplaces, the Atlas's and Backdrop Studio's reports, the
  Locations section's list, and the browser halves of the families. It is
  asked again when the page reads the manifest again. One that failed, because
  kb was away or a chunk did not arrive, is also asked again when kb is back,
  which is what a waiting view opens on: the live socket opening, or a moment
  later when it is open already (`onReachable`, `stores/reload.ts`). What was
  read is not asked for again, since a connection that only dropped moved
  nothing. One that fails each time is asked once for each connection, not
  over and over.
- **Read of the graph, by the server.** What the page asks its server to read
  of the graph, since only the server can (the migrations while any is
  declared, a procedure's progress and its plan, and the actions an agent in
  the browser is listed, which a guard may decide by graph data), is asked for
  again once the graph the server holds has settled: a second after the last
  change it committed, whoever wrote it, or every five seconds while the
  changes never pause (`stores/graph-settled.ts`). It is never asked for on
  each write, which would cost the server the whole reading for each one, from
  every open tab, and each such reading waits for the one before it to end. A
  write the server does not have yet, as one made while kb is away, asks for
  nothing.

## SubscriptionHub — the "other apps can subscribe" layer

Designed as a backend service now, minimal v1, clear growth path:

```
WS protocol (JSON):
→ {op:"subscribe",   id:"s1", query:"[:find ?id ... ]"}   // EDN datalog
→ {op:"unsubscribe", id:"s1"}
← {op:"rows",  id:"s1", rows:[...], rev:N}   // full rows on change (v1)
← {op:"delta", id:"s1", ...}                  // future: diffed rows
← {op:"tx",    upserts:[...], deletes:[...], rev:N}  // broadcast to graph subscribers
```

- The hub groups live subscriptions by exact query text. It retains one
  index answer per live query and releases it when the last subscriber
  leaves. On a transaction or a runtime definition change it asks the index
  once per live query. When the index returns the same answer, the hub
  skips hashing its rows. It sends rows only to subscriptions that saw a
  different hash. Query invalidation follows [the index's read
  set](DESIGN.md#query-layer-horizontal). A full index replacement invalidates
  every live answer.
- The browser UI subscribes to `tx` only and answers every query from its
  own replica (→ Replica queries); `rows` subscriptions are for thin
  clients, which need no engine.
- Growth path kept open, not built: result diffing, auth token if ever
  exposed beyond localhost. Server binds 127.0.0.1 only.

## Fork from nxus (verdict: fork the tree, ignore the plumbing)

nxus's outliner is genuinely portable — components import only a classname
helper; the tree algebra is a pure store over `Map<id,node>`; all data
coupling sits in two seam files we replace with kb calls.

Taking:

- `outline.store.ts` (419 LOC + tests) — indent/outdent/move/fractional
  order/visible-node flattening. Adapt node shape to kb (`children` array
  instead of fractional order props — simpler, kb owns order).
- `node-block.tsx`, `node-content.tsx`, `bullet.tsx` — recursive row,
  contentEditable + cursor/IME handling, keyboard map (Enter/Tab/merge).
- `field-value.tsx`, `fields-section.tsx` — per-type inline prop editors.
- `docs/outline-editor-prd.md` — feature checklist to track against.

Not taking: SQLite/Drizzle spine, server-fn sync hook (temp-id swap dance),
event-bus/dependency-tracker (the read sets of its answers replace it), TanStack
Start/Router (we need one page + panels, not an app framework).

Known nxus gaps we must add ourselves: `[[ref]]` autocomplete, backlinks
pane, persistent collapse state (localStorage), query page.

## v1 feature list

- Outline: expand/collapse (persisted), zoom/breadcrumbs, add/edit/delete,
  indent/outdent, keyboard reorder; Enter/Tab/Shift-Tab/Backspace-merge.
- Node: props panel (typed editors, add/remove field values), tag chips,
  `[[` autocomplete inserting refs, backlinks pane.
- Query page: datalog textarea + run, saved queries (`.kb/queries/*.edn`)
  listed and runnable, results as table with node links.
- Search box (text substring) with jump-to-node.
- Live updates: edits from CLI/agents appear without reload (fs-watch → WS).
- ~~No drag-drop, no undo/redo, no table/board views in v1 (explicitly out).~~
  **Superseded.** Table/Board/Cards views shipped with the refinement wave,
  outline and canvas both have undo/redo, and board cards drag between groups.
  Outline row drag-and-drop is still not implemented (keyboard reorder only).
  See [Interaction model](#interaction-model-as-shipped-2026-08-23-wave).

## Interaction model (as shipped, 2026-08-23 wave)

The v1 list above is the original contract. Implementation waves rebuilt
the interaction layer on top of it — i1 (editor), i2 (graph), i3 (canvas),
i5 (cross-surface polish), i6 (ontology), i12 (contextual references). The
normative specs are
`docs/waves/2026-08-23/reports/r1-editor.md`, `r2-graph.md`, `r3-canvas.md`,
`r7-ux-sweep.md` and `r5-ontology.md`; each carries its own implementation
handoff with the honest cut list.

### Transient-prune remote compensation

Pruning an empty session-transient invokes `node.delete` through the ordered
write lane after its `node.add`, without adding an undo entry
(`PageGraphPort.drop`), and says what the row was made with (`made`), so it is
not kept in Trash. The deletion detaches it from its parent locally and
on the server; it is never a local-only removal, on a page change included.
It takes the row only while it is empty: when another writer has put
something in it or under it by the time the server has the call, the row
stays, and nothing is said, since nobody asked for it to go. It is not put in
Trash then either (DESIGN.md → What a call saw).
The page's history then says nothing of the node (`forgetNode`): undoing the
Enter that made it does the rest of what Enter did, if anything, and never
fails. A redo that would put words or rows in the node again is not made at
all: the rows it would have taken them from stay as they are. Pre-existing
nodes remain ineligible for this cleanup.

### Outline editor (i1)

**The home outline holds every top-level node but the scaffolding.** Its
rows are the nodes nested under no other node (`forestRootIds`), less the
store's scaffolding, which every content surface leaves out (`@kb/model`'s
`isScaffolding`): a `sys.*` node, a command and, for now, a field. A tag is
content, a node like any other: a top-level tag is a row in its own order,
with its bullet, its children, its page and its drag, and a new tag, which
is made at the top level, appears there. The graph, a day's touched
nodes, a canvas's node picker and unlinked mentions read the same
predicate, and search, ⌘K (but where [its own rule](#the-node-menu) shows
them) and the `[[` picker leave out only `sys.*` nodes, so a tag is found
wherever a node is. All of them leave out
[what is in Trash](DESIGN.md#out-of-sight). Showing fields too is taking
the field kind out of `isScaffolding`'s kinds, in one line.

**Transient nodes replace ghost rows.** There is no permanent phantom bullet at
the end of a list: `GhostNodeRow`, with its async character buffering and
`beforeinput` interception, is deleted outright. Tana semantics instead —
the outline's `createTransientNode` (`outline-ui/src/editing-writes.ts`)
mints a _real_ node synchronously through the write path's `createEmptyNode`,
the normal optimistic path, which marks it in the outline store's `madeRows`
and then activates it at offset 0. The click-to-create affordance is the ghost
row (`data-create-child-zone`), drawn under a page's rows and under an open
row that has no rows yet ([Outline layout](#a-ghost-row-is-an-add-row)).

**A row left empty goes.** An empty row has no text but spaces, no children
and no value but its tags and those it was made with: the value of the group,
or what the query asks, that an add row or Enter gave it, and what kb filled a
field of its tag with (`@kb/model`'s `isEmptyRow`). What it was made with is read
off the row once the write that made it is in the page's graph
(`markTransient`), so nothing has to tell it. Every empty row the session makes
is marked, however it is made: New node, `o`, `Shift+O`, a view's add row, ⌘K's Add node, and Enter at
either end of a text. When the caret or the selection moves to another row,
when Escape leaves its text, when the selection is cleared, or when the page
changes, `pruneLeft` takes away every marked row that is empty then, whatever
the focus was on. One Escape is enough: the row goes, and the row beside it is
selected as after any deletion. The keyboard on something drawn for the row,
such as one of its field values, keeps it. Entering another pane keeps it
until the next of those, since the press that enters the pane may be on the
row, drawn there too. Starting an attachment keeps the node when focus moves during the
upload. A node that existed before this session is never pruned.

**Enter keeps the row a person is in.** At the start of a text it opens an
empty row above, and the row keeps its id, tags, children and the caret. In an
empty last row under another row it moves the row out a level, so pressing it
again leaves a nested list rather than adding blanks to it. The new row is
always right beside the one it was pressed in, a top-level row's on the home
outline included: every write that puts a row beside another reads the place
from one function (`placeBeside`, `app/ui/src/actions/plan.ts`).

**The outline holds the keyboard when none of its rows does.** A page opens
with no row selected, however it is opened: a load, a link, a zoom in or out,
Today. The page's column (`OutlineColumn`, `usePageKeyboard`) takes the focus
that would otherwise be on nothing: when a page opens, when Escape lets go of
the selected row, when the space around, between or under the rows is clicked,
when its pane is entered, from the pane the person was in, and whenever what
had the focus is taken away (`holdKeyboard`): a row deleted or moved off the
page, the row being written in when somebody else deletes it, a tag's x once
the tag is gone, a card dropped in another column, a condition undone. It
takes it at once, so no letter being typed is lost. A press, or a key that is
no letter, may send the focus on itself, as a Tab does, so what one took away
is held once it is done, and so is what a press left on nothing: one on the
empty sidebar, or one that closes a menu, leaves the page its keyboard. A Tab
past the last control goes on out of the page. It keeps what it is given only
when no row is in use: a row being edited has the caret back where it was, and
a selected row the focus. An open popover keeps the focus itself, and text
marked beside the page stays marked, to be copied. So a page just opened is
written by typing, and nothing taken away takes the keyboard with it. It draws
no ring, is no Tab stop and never scrolls; it takes the focus from nothing a
person is using, and leaves it alone where the main pointer is a finger. A
person may be using what is around the page: one that another page frames, as
the atlas frames its copy of kb and an app its panel, takes the focus, for a
row it selects too, only while they are in it, and has the keyboard as they
come in (`takeFocus`). A control that opens a page takes the keyboard there
with it: a crumb, and the sidebar's Home, Today, Pinned and Recent
(`followToPage`). With it on the column:

| Key                   | Does                                                                  |
| --------------------- | --------------------------------------------------------------------- |
| `↓`                   | selects the row last selected, if it is still drawn, else the first   |
| `↑`                   | selects the last row                                                  |
| `⌘,`                  | zooms out, as from a row                                              |
| `Enter`               | opens an empty row, which goes again if it is left so                 |
| a printable character | is typed into such a row, even one that is a selected row's key (`o`) |
| a paste               | lands in such a row as it lands in a row's text                       |
| `Tab`                 | moves on, as in any page                                              |

That row is below the one the keyboard was last on, while it is drawn, as
Enter at its end opens one: a person who let go of a row goes on beside it,
not at the end of a long page. On a page none of whose rows was used, and
after a query's result, whose node has its place on another page, it is the
page's last.

A page that takes no rows of its own, such as a query's, answers only the
arrows and `⌘,` (`mapPageKey`, `takesRows`). A key that selects a row brings
it into view, moving the page no further than that takes. An input method
(IME) composes only in a text a person is editing, so its first word needs an
Enter first: Enter, then type. A click on the page's empty space writes
nothing.

A press on a control that acts on its row where it is drawn takes no focus
(`pressKeepsKeyboard`): a row's bullet, its tag's box, the line beside its
children, the bullet that opens a mention. The row in use, or the page, goes
on hearing the keys, also where the bullet was only picked up and put back. A
value being typed, or a box beside the page, ends as on any press outside it.
A row closed over the one in use is selected in its place, so the keys are
never for a row that is not drawn.

The page's title is the row above the first: `↓` on it selects the first row,
and `↑` from the first row, selected, selects the title. A caret goes between them as a caret ("A caret stays a caret"). Escape ends the title's edit and leaves it selected; a second lets
go of it, as of a row.

**One Tab stop.** A page's rows are one stop in its Tab order, however many
there are (`RowTree`, `useRowRest`): the row the keyboard was last on, else
the first. What Tab reaches is a stop ahead of the rows, which hands the focus
to that row, so nothing around the rows takes a press meant for the page. From
it Tab goes through what that row draws, its links, its chips, its box, its
toolbar, its fields and their buttons, and then past the rows to the rest of
the page; nothing of another row is a stop (`useRowTab`). Shift+Tab comes back
the same way, and the arrows go between rows. A row Tab arrives at shows the
focus ring and is not selected yet; the first key pressed on it selects it and
acts on it. On a selected or edited row Tab indents it, as in every outliner,
so Escape comes first there. Nothing opens because Tab arrived, so Tab never
stops short of the page's end.

The rows say what they are: their container is a `tree` named after the page,
and each row a `treeitem` with its level (`aria-level`) and, when it can open,
whether it is (`aria-expanded`). A row's fields and the add row under it are
items of the tree too, one level in (`useRowPart`), since a screen reader
drops from a tree what is no item. A page shown as a table, a board or another
view keeps that view's own stops.

**The rows under a page's rows.** What a page's sections draw (a definition's
instances, the [References](#references), a family's section) follows its own
rows to the keyboard, in the order it is drawn (`PageSections`): each heading
that folds a list, each row, and each "Show more". `↓` from the page's last row, selected, or from its last value, goes on to the first of them, and `↑` from the first comes back. A page with no
rows of its own goes from the page or its title straight to them. `→` and `←`
open and close what a heading or a row has under it, and Escape goes back to
the page. "Show more" puts the keyboard on the first row it shows. A row opens
the node it names, so the keyboard rests on it and does not select it: Enter
opens it, and no key writes. It is a link to a screen reader, not an item of
the page's tree. These rows add no Tab stop: from the one the keyboard is on,
Tab goes through what it draws, then on. What a row opens in place is a tree
of that row's own, whose rows take an outline's keys and are one stop, as a
page's are; the headings and "Show more" are buttons, and stops of their own.

**A jump arrives at a row.** Revealing a node to edit it (`revealNode`: a
⌘-click on a reference, an ontology member, the row ⌘K's Add node made) opens
the rows above it and edits its row in the first place that draws it: the page
on screen, home, then the page of the node it is under. A page it has to open
is a navigation, so Back returns, and the caret lands once that page is drawn.
A node with no row anywhere is opened as a page itself. Add node works the same
from any page, a graph or a canvas included, and its empty row goes if it is
left empty.

**Two keymaps, one row.** The authoritative tables are r1-editor.md §3.2; the
split is what matters here:

| Mode                                             | When                         | Context             | Owner                                                                           |
| ------------------------------------------------ | ---------------------------- | ------------------- | ------------------------------------------------------------------------------- |
| **A — active edit** (caret inside node text)     | typing                       | `outline.editing`   | `outline-ui/src/editing-keymap.ts` + `outline-ui/src/use-node-keydown.ts`       |
| **B — selection** (row selected, caret inactive) | after `Escape`, or arrow-nav | `outline.selection` | `outline-ui/src/selection-keymap.ts` + `outline-ui/src/use-selection-keymap.ts` |

Mode A owns split/merge/indent/outdent, soft line break (`Shift+Enter`), a
new empty row above (`Cmd+Shift+Enter`, as `Shift+O` makes one),
vertical caret motion, and autocomplete interception. Mode B owns `Enter`,
which edits the row's text, or on a reference opens the next row (_Contextual
references_), `F2`, which edits the text the row shows, a reference's target's
included, `ArrowLeft/Right` collapse-expand-parent-firstchild,
`Cmd+Shift+ArrowLeft/Right` a row to the group beside its own (_Groups_), `o`
/ `Shift+O` create the row directly below (an open row's first child, else the
next sibling, a top-level row's included) / above, `Space` toggle, and
printable-character re-entry into Mode A. Both modes hold the structure keys,
each the same press in both: `Cmd+Shift+ArrowUp/Down` (Ctrl+Shift on Windows
and Linux) move the row among its siblings, `Cmd+ArrowUp/Down` close or open
one level (Mode B: `ArrowLeft/Right`), `Cmd+Alt+ArrowDown` / `Cmd+Alt+ArrowUp`
(Ctrl+Alt on Windows and Linux) open or close the row's whole subtree, every
row the outline draws under it, at the place it draws it, as it draws them
all open: query results
and references opened in place among them, and a child its view does
not draw left as it is (each selected row's, over a range),
`Cmd+.` zooms into the row, and `Cmd+,` zooms out to the page above the
one its outline shows (its crumb before the last; at home nothing moves).
The palette's Expand all and Collapse all are the same subtree step over
every top row of the page (`expandSubtree`, `expandAllInScope`). A query the
step opens draws its results once answered, so the step waits for the
queries inside the subtree it opens (`settle`'s `awaits`; every query of the
page for Expand all) and opens their results too. Its rows are its page's: if the page
has moved by the time they are answered, the step opens nothing. Mode B's keys are the selected row's: a key pressed
while focus is on a control the keyboard stops at (a text entry, or a button
such as a tag's box or a hidden field's chip) is that control's, so Tab
moves focus on and Enter or Space presses it (`ownsItsKeys`), and one
pressed while focus rests on a dialog is the dialog's. Chrome the
keyboard skips, such as the bullet, leaves its keys to the selection. Focus hand-offs are specified per operation (split → new
node at 0; indent/outdent → same offset; merge → the join boundary) and
tested. A deletion selects the row drawn before the rows it took, else the one
after (`rowBeside`), and so does whatever takes rows into Trash or out of it
([Trash](#trash)), since they leave the list they were drawn in (`staysAfter`).
The outline does it as it follows the graph, so it is the
same for a key, the node menu, the slash menu, another tab and an agent, but
for the row being written in: when somebody else deletes that one, no row
takes the caret, so the next letters land in no row they were not meant for.
The page's column holds the keyboard, and a toast says _The row you were
writing in was deleted._, or _was moved to Trash._, and holds its text
(_Copy text_). A page
that goes off screen lets go of its selected row (`leaveOutlinePage`), so no
key reaches a row that is not drawn. A merge (Backspace at a row's start, Delete at the
end of the row above) joins two rows that both join (`joins`): each shows
its own text and neither defines a kind (`@kb/model`'s `definesKind`). A tag
or a field is pointed at by other nodes, so a merge that took it away
would leave them pointing at nothing, and one into it would rename it.
Either key on either side of one is claimed and does nothing.

**A caret stays a caret, a selection stays a selection.** The bare `↑` and
`↓` never change the mode; Enter, Escape, a click and typing do. A caret
leaves a text by its first or last visual line and lands in the next text,
nearest the column the walk began in, on that text's last line going up and its
first going down (`caretBeside` in `outline-ui/src/caret-walk.ts`). A row's
text, its description, its typed values and the page's title are texts, in
the order they are drawn. What takes no caret is passed over: a box, a date,
a picked value, the hidden fields' chips, and a row whose text is only read,
which the selection reaches. A value beside the row's words is passed over
too, as the end of their line is; from a caret in one, the arrows go down
that column, a table's say. Past the page's first or last text the caret
stays, and goes to the end of its line as in any text. A selection goes from
row to row and through the values, each at rest, and out of them to a row,
selected.

**Keybindings.** Each mode is a _context_, a contribution to
`ui.key-contexts` (`KeyContextPoint`) by the plugin that reads it, which owns
it: its id is the contribution's (`outline.editing`, `outline.selection`). Its
keys are contributions to `ui.keybindings` (`KeybindingPoint`, `@kb/ui-sdk`'s
`lib/keybindings`), the outline's as any plugin's. A binding is data: a context, a chord, and what it
runs, one of the context's _intents_ by name (`split`, `indent`, `move-up`,
`line-down`, …; the selection's `up`, `create-after`, `append`, …). An intent
answers which of a key's meanings applies on this row (the caret, the row's
shape); the chord that runs it is its binding's, so a built-in has an id
(`outline.editing.split`, `outline.selection.up`) another binding can name.
The intents are each mode's table (`EDITING_INTENTS`, `SELECTION_INTENTS`);
the guard that keeps a projected row from being restructured is part of
each structural intent, so it holds whatever chord runs it.

**Projected rows.** A projected row is a node drawn under a row because
that row computes it, not because it is a child: a query's results are
the projected rows of the query's row, and a reference opened in place is
one too. Its instance key names its source and the node,
`ref:row:<source>/<node>` (`projectedRowKey`) or, for an open reference,
`ref:open:<source>/<node>` (`openReferenceKey`; both in
`lib/instance-key.ts`), and `isProjectedRow` is read from the key
wherever the answer matters, so what a projected row can do is the same
on every surface (list row, table row, card):

- It has no child edge to its source, so no structural chord acts on it:
  Tab, Shift-Tab, a move, a split that would make a sibling, and the joins
  are claimed inert (the guard in each structural intent), its bullet
  does not start a drag, and a drag never drops beside or into it.
- Its text, tags, fields and children are its node's, edited in place like
  any row's, and the rows under it are ordinary child rows of that node.
- It wears the dashed reference ring (`isReferenceRow`), offers no
  create-child strip, and does not draw a query's results again.

The shared declaration's `keyboard` supplies both page contributions and seeded
`#shortcut` descriptions. The declaration publishes native defaults through the same keyboard points in
both registry and page kernels; the runtime point is the sole source of default
bindings, and the graph rows describe it. Existing extensions may still publish
bindings directly from their page half through the SDK. Those stay in the page's
live dispatch map. A stored override whose target the authority host cannot
resolve is refused; writable graph descriptions never reconstruct a missing
page-only registration. Shipped descriptions protect their
structure and values like other defaults, while their labels remain cosmetic.
A separate ordinary shortcut can name a default through `replaces`.
Each native registration retains the shortcut reference supplied by its
declaration. Alternate registrations share that reference; different families
retain distinct description identities. The reader does not reconstruct this
identity from diagnostic code provenance or writable descriptions.

Context intents are ordinary command nodes, keyed by an unambiguous tuple of
context id and intent id. Their context is recorded on the command. The complete
registered intent list supplies these commands, including intents without default
keys. Existing command targets keep their registered command node ids.

An action target is an ordinary `#call` recipe: a registered action id and a
JSON object input. Generated recipes belong to their declaring family and equal
recipes within that declaration share one node; person-authored recipes retain
their own identities. Object keys are normalized, and non-object or non-JSON
inputs are refused, never coerced or partially discarded. The live ActionCatalog
resolves the action and validates its input; a recipe, its label, and writable
owner fields confer no authority. Normal invocation approval still applies.
A shortcut confirmation includes the target id and complete normalized recipe,
so changing either requires a new confirmation; actions retain their normal approval.

One shortcut describes one action in one execution context. Its multi-valued
text `keys` holds alternate chords, `runs` references an ordinary command node,
and `enabled` is a checkbox. Commands with an intrinsic context carry it on the
command; `where` selects the execution context for global commands or action
recipes. Shipped shortcut descriptions sit under one **Shortcuts** parent; their command
nodes remain under their declaring owners. No chord or intent-option helper
nodes are created.
Context commands are excluded from global palette browsing and search; they
remain ordinary nodes in the outline and reference picker, without adding
surface-only operations to the global command list.

Key text bridges to the existing lossless chord codec. Canonical forms such as
`Mod-K` and `Shift-Enter` name the schema’s positive constraints; `NoShift` or
`NoMod` names an explicit false constraint, while omitted modifiers remain
unconstrained. Physical positions use `[NumpadEnter]`, character sets use a text
array, and the printable matcher names its exclusions. The existing exact SDK
entry form keeps its default-up semantics. Both forms use the schema’s modifier
names; arbitrary predicates have no text representation. Character sets, physical
codes, printable exclusions and absent versus false modifiers survive the bridge.
Malformed text refuses the row rather than broadening a chord; arbitrary
executable predicates have no stored representation. Alternate keys are normalized,
deduplicated and ordered for confirmation, so reordering equal key text does not
change authority. Each key lowers to an ordinary atomic contribution, and all
components share the row's one confirmation and activation lifetime. A replacement
names another shortcut row; existing admission chooses the matching native or
stored component without granting its other chords.

The shared `storedKeybindings` decoder reads a complete unscoped snapshot and
resolves targets through host-supplied live registrations. Descriptive rows,
labels and writable provenance never authenticate code. Its candidates retain
one fixed storage provider with a separate row scope, so two ordinary rows do
not inherit a family's reserved keys or implicit physical-key precedence.
Replacement dependencies determine order, with stable-id ties; ordinary
admission still decides overlap, reservations and election. Review content
includes normalized context/chord data, resolved target code and input recipe,
and a SHA-256 dependency identity for the complete native/stored holder chain.
Each local definition is hashed once with its parent identity, rather than
embedding serialized reviews. Cycles hash their sorted component definitions
and edges before deriving member identities; missing edges have explicit
identities. Total review output grows with the binding data. A changed
implementation or dependency therefore changes dependent reviews even if row
IDs stay fixed. The decoder grants no authority; live approval and host integration are
separate from reading definitions.

Stored shortcuts use the existing admission and normal command/action runners.
A binding on a free chord needs no replacement confirmation; reserved typing,
Escape and palette keys remain protected by that admission. A shortcut in Trash
is none: it holds no key, one it replaced has its own back, and restoring it
takes the key again. Taking a shipped
or another family's held binding requires one explicit confirmation from the
person in the UI, whoever wrote the shortcut node. Until then the override is
pending and inactive, including untouched and ambiguous legacy rows.

The confirmation is machine-local and keyed by versioned canonical binding
content: its normalized alternate chords (including unconstrained versus false modifiers
and matcher identity), context, target command or context-intent identity,
normalized action input, and replacement identity. Labels and enable/disable are
not authority. Changed content requires confirmation again; a delayed answer
must still match the current content. The confirmation, not an authorship proof,
is the authority. When known, the writer is shown from `KbTx.actor`/`via` as
information only. It never grants or prevents a confirmation. No invocation or
writer-provenance plumbing is required. A confirmation never bypasses admission
or an action's own approval. Approval changes invalidate the admitted map even
without a graph/plugin edit.

The page lowers enabled ordinary rows into `KeybindingPoint` after native
bindings, in replacement dependency order. It reads the complete replica even
inside an ontology scope. Targets must exist in the live normal runner catalog;
a writable command description alone creates no registration. `kb.manifest`
reports the served root and machine-local confirmation digests, and its existing
runtime-change signal refreshes them when trust changes without an extension
load/unload.

The shortcut node's ordinary menu offers **Shortcut status**, **Review shortcut
override** while pending, and **Revoke shortcut confirmation** while an override
is active. Review uses the shared action approval dialog and machine-local trust
action. Its human line names the keys, context, target and replaced shortcut; a
Details disclosure contains the canonical content without making labels authority. Editing keys, target, input or replacement while the dialog is open makes
its answer stale; close it and review the current content. Shipped description
rows remain descriptions of their declaration; a separate ordinary row supplies
an override.

kb is currently a single-owner local tool: installed code remains trust-gated,
and shortcut confirmation does not authenticate a packaged code image. It works
in a normal checkout. Code-image identity and its loader/delivery work are
[[01M76AZFNNGRS5P55CSCG93YJM|parked on bb/kb-held-image]] for a future requirement;
that branch is outside this feature. The inactive decoder's code/dependency
review identities remain available for diagnostics; they are not the key of a
person's content confirmation.

The page itself is a context too, `core.page`, which core owns
(`operations/src/keyboard.ts`). A context says where it is offered keys
(`reach`): the outline's are `surface` contexts, offered the keys of what
has focus, as the canvas's three are (`canvas.rest`, `canvas.transform`,
`canvas.present`; [Canvas (i3)](#canvas-i3), its views), and the
page's is `page`, offered every key first, wherever
focus is (the shell answers it at the capture phase). Its one intent is
`palette`, bound to ⌘K (`core.page.palette`): the anchored row's node
palette when a row the page shows is selected or edited, the global search
otherwise. Pressed again it goes on: over the node palette it searches
everything for the words typed there, and over the global search it closes
it. It reserves every chord without ⌘ or Ctrl, so a page key never takes
typing from a field, and ⌘K itself.

The page's one keymap (`admitKeymaps`, every context's at once, read live
as `currentKeymap(id)`) decides a context's keys, and its rule is the
point's `combine`:

- a context's owner states it (`KeyContextSpec`): its intents, and the
  chords only it may bind (`reserved`). The outline reserves `Escape` and
  the text host's history chord (`TEXT_HISTORY_CHORD`, ⌘Z and ⌘⇧Z), so no
  binding can trap a person in a row; the palette's ⌘K is the page's;
- the owner's bindings are held first, then the rest in load order;
- the page's contexts are decided first, and neither kind shadows the
  other: a page binding over a chord a surface's owner binds in its surface
  is refused, so the outline's own keys stand, and a surface binding over a
  chord the page holds is refused, since no key would reach it;
- **no two held chords in one precedence slot overlap** (`chordsOverlap`: a common key, and a state
  of the four modifiers both admit), but along a chain of replacements. So
  the order bindings are listed in means nothing, and each says exactly what
  it claims: the outline's split is `Enter` without Shift, its bare arrows
  are `mod: false`, and typing over a selected row is any printable key the
  selection's other bindings leave. Alt is a modifier like the others: an
  Alt-composed character (⌥o is ø) is no outline key, so it stays native
  unless a binding claims its chord. A chord names its key by character
  (`key`) or by place (`physicalKey`, `KeyboardEvent.code`: `Numpad7`, `KeyH`),
  where the place is what counts. One press has both, and which character a
  place types is the layout's, so a chord by place and one by character
  can overlap: reservations and cross-context admission protect their shared
  press. Inside one context, explicit replacement chains win first, then
  chords by place (`byPlace`); the same owner may populate both precedence slots.
  A replacement inherits its holder’s precedence over that owner’s fallback
  only when the holder covers the replacement’s whole chord. Another owner still
  needs replacement approval for any shared press. Layout-independent
  keys, including numpad digits with NumLock on or off, narrow that overlap;
  layout-dependent positions are checked conservatively. A shortcut's hint
  names a chord only while a press of it still reaches its binding, and that
  press is read from the same key domain (`representativeKey`: a place's own
  key, Space's `" "`, a US layout's character where the layout decides), so
  a replacement that names both the place and its character takes the hint
  with it. Every chord the page writes out, in a hint, a tooltip or a
  sentence, is written by `keyHint` (`@kb/ui-sdk`), as the machine's own
  keyboard writes it: `⌘⇧G` on Apple's, `Ctrl Shift G` on any other.
  Reserved page-owner
  bindings remain ahead of conflicting surface-owner claims;
- a binding over a held chord is refused unless it names the holder in
  `replaces` (the record's §9 default 7: an occupied chord is never taken
  silently). A replacement takes exactly its own chord, and the holder keeps
  the rest: `Alt-ArrowUp` replacing `outline.selection.up` moves the row,
  and a bare ↑ still selects the row above. A replacement stands on the
  binding it names, and on everything that one stands on, so the chord it
  may overlap is its chain's: a second replacement of `Alt-ArrowUp` names
  the first, and one of `Alt-Shift-ArrowUp`, which the first does not hold,
  names the outline's. A key runs the newest binding it matches, the one
  furthest down its chain. A replacement whose holder leaves is refused
  until it names the binding that holds the chord then, so a key never
  moves to a binding no one chose for it;
- a replacement is the host's to approve (`BrowserHost.replacementApproved`).
  kb's own code and the repository's own folder are approved by being
  there (`replacesWithoutApproval`, read from the origin the server reports
  for the owner's family); a linked or installed extension may bind free
  chords, and its replacement is refused, told that it waits for
  replacement approval, until a person can approve it on its trust sheet:
  GAP [[01M6YFRJGV8MAF2AM34N567MBQ]];
- a binding over a reserved chord is refused, even as a replacement, and so
  is one that replaces a binding holding no chord it overlaps, or names an
  intent its context lacks. Core's page half reads every keymap whenever
  the page kernel moves (`tellKeymaps`), so a refusal is told when the
  binding arrives, once a page session, naming the binding, the chord and
  its holder. The kernel admits a binding by its id
  alone, so a refused one stays contributed and inert:
  GAP [[01M6Y9H5FD9GVMK9N9QBT5DNTN]].

A binding runs an intent of its context; an **action**
(`{ action, input }`), invoked through the page's one invoke path with the
row's node as its input's `id`, so a key meets the guards every call meets
and a failed call is told; or a **command** (`{ command }`), run by id as
⌘K runs it (`BrowserHost.runCommand`), about the row's node, or on
`core.page` about what ⌘K's commands are about (the selected row, else the
zoomed node). A command that would open a picker step tells the person it
needs the node palette, since a key has none to open. Days binds
`Mod-Shift-D` on `core.page` to "Go to today" this way. Through
`kb-ext-sdk/page` a binding is data, its T0 form: `provideKeybinding(id,
{ context, chord: "Alt-ArrowUp", run, replaces })`, the chord written as
text (`parseChord`: modifiers, then the key as `KeyboardEvent.key` names
it, joined by `-`; exact, so a modifier it does not name must be up; a
letter matches in either case, since macOS reports ⌘⇧S as `s`). A binding
that names no context is refused, and told. A canvas key's action or
command is about what ⌘K's commands are about, since the canvas's
selection is its items, not nodes. A key's action is the one shape a
command's and a picker step's are as data (`ActionCall`, [The node
menu](#the-node-menu)).

**A selection is a range of rows.** Mode B's selection is an _anchor_ and
a _head_, two row instances of one outline host. The selected rows are the
visible instances from one to the other, inclusive, in the order the outline
draws them (`selectedRows` in `outline-ui/src/outline.store.ts`). A single
selected row is the range whose anchor is its head, so every gesture that
knew one selected row knows it as before. Two selection intents move the head
and keep the anchor: `extend-up` and `extend-down`, bound to Shift+↑ and
Shift+↓ (`outline.selection.extend-up` / `extend-down`). Shift-click on a
row moves the head to it, the anchor staying where the selection was, or on
the row being edited. Any other move of the selection (an arrow, a click,
Escape, editing a row) collapses the range to the row it lands on. The
rows of a range are drawn as one band, the head holding the focus, and the
node menu anchors on the head; closed, it gives the focus back to the head.

What a gesture over a range acts on is said once, by the selection:

- **Each selected row** for what marks or fills a node: tagging, untagging,
  setting a field, pinning, checking, and moving to the group beside its own
  (⌘⇧←/→, _Groups_). A command or a picker step is handed every row
  it is about (`CommandTarget.nodeIds`; a step's `targetNodeIds`), and acts
  on each.
- **The top rows** for what moves or removes a node: Delete, Tab, Shift-Tab
  and the moves up and down. A selected row under another selected
  row goes with it (`selectionRoots`). Tab, Shift-Tab and the moves act on
  the top rows as one block when they are one run of siblings (one parent,
  none skipped): the block goes under the sibling before it, after its
  parent, or past the sibling beside it. A range that stays is told why
  (`BlockStays`): it is not one run, its first row has no row above it to
  move under, or its rows are at the top with no parent to move out of.

A gesture over several rows is one write. Every plan of several node writes
is sent as one `node.batch` call (DESIGN.md →
[Batches of writes](DESIGN.md#batches-of-writes--nodebatch)), and so are the
writes a gesture over several rows makes inside `PageWrites.together`
(`asOneWrite`), so the commit takes or refuses all of it and undo takes it
back, and redoes it, in one step. A write inside `together` is planned
against the graph as it stood when the gesture began, so a gesture whose
parts depend on each other plans them as one write (the block moves), and
what it makes is there once `together` returns. Only the writes made
through the writes `together` hands the gesture are part of it: a page
write made meanwhile (an edit in another row while a `/` command waits)
is a write and an undo step of its own, and so is a write through the
gesture's writes once it has ended. A gesture about one row
is not gathered, its write being one write already, so a command that reads
what its write made (Make your own tag opens the tag) reads it landed. Over a range, the node menu lists only the commands that act on many
rows (`NodeCommand.many`): Add tag, Remove tag…, Add field, Set field…,
Pin / Unpin, Check / Uncheck, Move to…, Move and leave reference…, Copy node ID, Copy as…, Count words and Delete. Any other node command, run over a range from its
shortcut, acts on the head alone (`runCommand`). A picker step it opens is
handed every row (`targetNodeIds`), mints what it creates once, and writes
the pick to each row as one write (`asOneWrite`), so what it does once the
write lands (where the selection goes after a move) reads it landed. A tag
the Add tag step makes is part of that write over one row too
(`PageWrites.together`): the definition and the tagging are one `node.batch`,
so a refused tagging leaves no new tag behind.

**A row moves anywhere: Move to…, and a drag.** Two gestures, one write
(`PageWrites.moveNodes`): the rows a gesture moves, the selection's top
rows or the one row, go under a parent at a position, in order, as one
`node.update` each in one `node.batch` (DESIGN.md →
[Batches of writes](DESIGN.md#batches-of-writes--nodebatch)), one undo
step. A move may leave a reference behind: a reference row
(`sys.f.ref.target`, a contextual reference) at the place each row left,
in the same write. The CLI and MCP make the same moves with `node.update`
(`kb mv`) and, with the references, `node.batch`.

- **Move to…** is a node command of the `arrange` group that acts on many
  rows. It opens the `outline.move-to` picker step, whose candidates are
  every node (`nodeCandidates`) less the rows moved and what is under
  them. Enter moves the rows to the end of the node picked; Alt+Enter, or
  an Alt-click on it, moves them and leaves a reference in each place. A
  step names its alternate pick (`PaletteStep.alternate`), the picker says
  it under the list, and the pick says which one it was
  (`PaletteStepPick.alternate`).
- **Move and leave reference…** is the same move with its picks the other
  way round, so leaving a reference is found by name and not only by
  knowing Alt. It is a node command of the `arrange` group, right after
  Move to…, that acts on many rows. It opens `outline.move-leaving-reference`:
  the same candidates, the same write and one undo step, where Enter moves
  the rows and leaves a reference in each place and Alt+Enter moves them
  only. The footer names that alternate pick (⌥↵ move only). Both steps are
  made by one function from which pick leaves a reference, so the two
  cannot drift apart.
- **A drag** starts on a row's bullet, once a press that may carry the row
  travels past its pointer's slop (`POINTER_SLOPS`); a press that does not
  stays a click (zoom). A mouse's or a pen's press may carry it at once, a
  finger's only after a hold (`LONG_PRESS_MS`; `usePressGesture`,
  `@kb/ui-sdk`), so a swipe that starts on a bullet scrolls the page and
  moves nothing. The hold opens the row's menu: lifting leaves the menu
  open, and moving puts it away and drags. The page stays still under a
  press that may carry a row. A projected row has no place of its own to
  leave, so its bullet only clicks. While the drag lasts, a ghost of the row
  (and how many rows go with it) follows the pointer, right of it and below the row aimed at so
  that row stays readable (`ghostAt`), and a drop line shows where the rows
  will land: above or below the row under the pointer, as its sibling, or,
  with the pointer past that row's text start or below a row whose children
  are shown, as its first child, a collapsed row opening to show them. Near
  the top or bottom of the scroller the page scrolls. Escape puts the rows
  down where they were, and so does the platform taking the touch away. Over
  a row being moved, or one under it, no line is shown and a drop moves
  nothing. Each drop lands where its line was. A place off the outline can take
  rows too: it says which node they go under (`dropPlaceProps`), and is lit,
  with an edge, while a drop on it would land. [Trash's row](#trash) in the
  sidebar is the one there is.
- After a move, the rows moved stay selected where they landed when they
  are drawn there, else the selection goes to the row before where they
  were, as after Delete, and a toast says where they went; a move that
  left references selects them.

**A delete or a move can be taken back without a key.** A mouse comes with
⌘Z, and the page shows what a write did, so a toast is only for what it does
not show (a row moved where it is not drawn). Where nothing hovers
(`nothingHovers`, `hover: none`) every delete and every move of rows
anywhere says what it did, with Undo beside it: "Moved to Trash · Undo"
("Deleted Colophon · Undo" where nothing keeps it, [Trash](#trash)),
"Moved to Garden plan · Undo". Undo is the page's undo, offered only while
that write is still the last one the page made, so it never takes back
another. A caller says what its write did and whether the page shows it
(`aboutToWrite`, `deleteNodes`, `@kb/ui-sdk`), and never asks what is
pointing. ⌘K's _Undo_ and _Redo_ (`sys.cmd.undo`, `sys.cmd.redo`) take the
same steps on any device, and say so when there is none. On a canvas they
step the page's writes, never the canvas's own (GAP
[[01MAN3DV9WBD6J8CVVASNEAVG2]]).

**What rows hold, read and copied: Count words and Copy node ID.** Two
node commands that act on many rows and write nothing. The rows Count words
walks are the ones an export writes (DESIGN.md → Outline formats), walked
by one function (`shownWalk`, `@kb/model`, beside `contextualTargetOf`,
which moves there from `@kb/ui-sdk` so the projection can read it).

- **Count words** (the `view` group) counts what the selection's top rows
  (`selectionRoots`), the one row, or the page's title show, and every
  node under them, shown or collapsed: each node once, its text read as
  plain words (`plainWords`, DESIGN.md → Display text: a reference reads
  as its label, else its target's name, markup as its words and media as
  its alt text), a row counted
  by the node it shows (`shownNode`), and a reference not followed below
  it. A toast says the words, the characters and the nodes ("120 words ·
  643 characters · 9 nodes"). Words and characters are counted as
  `Intl.Segmenter` splits the text, so a language written without spaces
  counts its words and an emoji is one character; nothing is counted
  between two nodes.
- **Copy node ID** (the `open` group) puts the id of the node each row
  shows (`shownNode`) on the clipboard, one per line in the selection's
  order, and a toast says it did, or that it could not (`copyText`,
  `@kb/ui-sdk`). The id is what `kb get <id>` and a `[[<id>]]` in any text
  reach.

**Copy, cut and Copy as…: rows leave as text another program reads.** What
leaves is written by the outline formats' codecs, over the projection of
the rows (DESIGN.md →
[Outline formats](DESIGN.md#outline-formats--one-tree-one-codec-each)):
the top rows and every node under them, collapsed or not, a row read as
the node it shows. A flavour is a format on the clipboard under its media
type. Every surface puts flavours through `@kb/ui-sdk`'s `lib/copy.ts`, in
one shape (`ClipboardFlavours`, media type → text): into a copy event's
data, or through the async clipboard for a button (`writeFlavours`; `copyText`
is its one-flavour case).

- **Copy puts three flavours.** While rows are selected and no text is,
  the page's copy (⌘C, Edit → Copy, the context menu's) is the outline's: it
  answers the `copy` event, since only that event may set several flavours
  and a custom one, and puts the selection as
  - `text/plain`: Markdown, for a plain editor, a terminal or a chat;
  - `text/html`: Rich text, a nested list that a document, Slack or mail
    pastes as a list;
  - `application/x-kb-outline`: JSON written as the source (refs, tags and
    fields by id, a contextual reference as itself), which a paste into kb
    reads back losslessly ([Paste and drop](#paste-and-drop)).

  The first two are written with `node.export`'s defaults
  (`EXPORT_DEFAULTS`: children, fields and tags, references as words, two
  spaces), never the remembered Copy as… choice, so a copy is the same
  every time. A native selection over rows not being edited (a drag across
  them) is about rows too: it copies the rows it touches, from its first to
  its last in drawing order.

- **Cut** (⌘X) is that copy, then the selection's Delete: undo brings the
  rows back, and the clipboard keeps them.
- **A text selection copies its words.** A selection inside a row being
  edited never leaves its editing host, so it never spans rows. The text
  host answers its `copy` (and its `cut`, which then removes the text as
  typing would) with the selection's source, read from both ends of the
  range (`serializedOffsetOfBoundary`), as
  - `text/plain`: that source with each reference as its words and the
    markup kept (`markupWords`);
  - `text/html`: the rich text writer's inline text, a reference as its
    words, never a link to `#id`, which leads nowhere outside kb;
  - `application/x-kb-text`: the source itself, references as tokens,
    which a paste into a row inserts as it was ([Paste and drop](#paste-and-drop)).
- **Copy as… chooses the format.** A node command in the `open` group,
  after Copy node ID, that acts on many rows, and `Mod-Shift-C` on
  `core.page` (the outline's keyboard, as data; free in kb, and a page key
  is offered before the browser's inspector takes it). It opens a modal
  (`Dialog`, [Cross-surface polish](#cross-surface-polish-i5)) over the
  rows the command is about, or the page's node when it is opened on the
  title:
  - the formats [the build declares](DESIGN.md#outline-formats--one-tree-one-codec-each)
    as a segmented list; under each, one
    line says where it goes, and Rich text says kb cannot read it back;
  - the options: include children; include fields and tags; references as
    words, `[[links]]` or ids; indent with spaces or tabs. An option the
    format ignores is disabled and says why (plain text has no tags or
    fields; rich text no indent);
  - a live preview of exactly what Copy puts: rich text is the clipboard's
    HTML drawn in a sandboxed frame, every other format its text in a
    monospace block;
  - Copy: rich text puts its HTML with the Markdown of the same choice as
    `text/plain`; every other format puts its text as `text/plain`. A toast
    says it copied, or why not.

  The choice is remembered as the outline family's settings, fields that
  configure `sys.extension.outline` (`sys.f.outline.copy.*`: the format and
  the references as option sets whose options are the field's children,
  the indent likewise, and children and fields and tags as checkboxes;
  the format's options come from the same declarations, so no list is
  kept twice). The dialog opens on them and, when Copy is pressed, writes
  what changed as one write, which undo can take back as any setting's.
  Settings shows them with the family's other settings, and the CLI and MCP
  set them as any field. An unset one reads as its `EXPORT_DEFAULTS` value.
  They are the graph's, not this device's: a choice made in one tab is the
  next tab's. The dialog's code loads when it first opens.

A toast says what kind it is (`toast(message, kind, action)`): `info` for
what was done, such as a count, a copy or where a move put rows, and
`error`, the default, for what failed or was refused. Only an error is drawn
as a failure and counted as one (`PageEvents.errors`). It may offer one
action (`ToastAction`: a label and what it runs), drawn as a button beside
its words only while pressing it would still do what it says (`stands`). A
toast leaves after 6 seconds, or when it is pressed, and at most three show
at once. One that holds what nothing else still has (`holds`) counts towards
no limit and stays until it is pressed; only a newer one that holds the same
takes its place.

**Caret geometry is measured, not guessed.** `lib/caret.ts`
exposes `readCaretGeometry` (range rects → real line detection),
`verticalArrowDecision` (pure: is this arrow a line move or a row move?) and
`nearestOffsetForX` (column restoration), fed by the caret intent. Offsets
into the _serialized markdown_ — not the DOM text — come from
`lib/md-edit.ts` (`getCaretSerializedOffset` / `setCaretSerializedOffset`), a
recursive measure that survives element boundaries and counts an atomic ref
pill at its full token length. A layout-free environment (unit tests, headless)
degrades to offset-based behaviour rather than breaking.

**A caret intent opens a row.** Editing a row names where its caret goes
(`CaretIntent`: an offset, the end, or a column to keep), and the text host
that mounts there takes the intent once. It may also carry the text that
opened the row (`insert`). The host puts it in at the caret by the step a
paste uses (`insertText`), so typing over a selected row is typing in it:
the letters go at the end of the text the row holds then, in the order they
were pressed, and one ⌘Z takes them back and leaves the row edited.

**Undo/redo is action-level, not keystroke-level.** `restoreInvocations`
(`actions/restore.ts`) compares the graph states before and after a write and
derives the shared-action invocations that take it back. They say only what
the write changed, a field's values one by one, and a text goes back only over
the text the write left. So what another tab has written to the row since
stays; only a field of one value takes its old value back whatever it holds
by then. A row that was deleted is put back as the store held it, with what
was under it (`node.putBack`, DESIGN.md → Putting a node back), so a delete can
be taken back whatever the rows held: a value whose tag is gone, a field and
the rows that use it. The graph store keeps bounded `undoStack` / `redoStack`
of entries, one per write, each `UNDO_DEPTH` deep (`@kb/ui-sdk`: the one depth
of every undo ring the UI keeps, 200 steps). An entry holds its write's
inverse. An undo is a write as any other, so the redo is that write's inverse,
derived the same way: a row someone added under a new row goes with it and
comes back with it. Steps asked for faster than they are written are taken one
after another.
A step is written through the same local invocation and push lane as any
write. The server keeps **no** undo journal. Leaving an empty row completes
the last edit. Undo puts the row back first, so each older edit finds the
outline it was made in. A child moved back under that row is visible.
Redo removes the row again only if it is [still empty at commit](DESIGN.md#removal).
Restoring the caret does not count as leaving a row. If the person leaves a restored blank,
it goes again with the preceding edit and starts a new history from there.
Making a blank and leaving it straight away has no effect to undo.
What the commit derived for itself is no part of a step: undoing the delete
of a node kb ships brings it back and leaves its seed choice (DESIGN.md →
Extension families). Undoing a move into Trash is a move back to the place the
row had, and a redo one into Trash again: where the row was is left out of both,
since the commit clears it as the row leaves and says it anew as it goes in
(DESIGN.md → Removal). So of rows that go in at once, one that was under
another goes before it (`inPlacingOrder`): taken in with it, the row would
have come from inside. Every other row is placed left to right, whatever
order the store holds them in.
What the step made goes for good, also where deletes go to Trash: an undo
deletes each row saying what it was made with (`made`, DESIGN.md → Removal),
what is under it first, and what names it before it. One that someone has
written in, filed something under, tagged or referred to since is kept in
Trash. A redo says nothing of the kind: what the gesture deleted goes where a
delete goes by now, so a delete made while Trash was off goes there once it is
on. The row a merge took in goes there too, with its text.

A write the server refuses is no step. It is one from when the page shows it,
and leaves the history once it is refused, wherever it stands there by then,
since nothing is left of it to take back or make again. What was typed is a step of its own (below), of which the
server may have taken a part, so what it refused is found when the step is
asked for.

A step that is refused, here or by the server later, says why in the person's
words ("Could not undo: what it changed has been changed since.") and keeps
its place in the history, since what refused it may be taken back in its turn:
a tag taken off a row can be put on it again once the tag's own delete is
undone. The next press tries it again and, refused again, goes past it to the
step before it without a word. The server's refusal comes when the press is
over, too late for it to go on, so the next press goes past such a step
untried, and the one after tries it. So a step that can never be taken keeps
nothing older from being undone, and one that can be later is not lost. A
press that finds no other step to take says the words again. A row's own
history (below) reads only the steps that stand, so ⌘Z in a row is never held
up by one that was refused. Redo goes the same way.

The states compared are the part of the graph the write could change
(`StoreState.around`): the nodes it wrote, their children, the rows above
them, and the roots when one of those moved.
A text has two writes, told apart by who writes it: a keystroke's
(`PageWrites.updateNodeContent`) and a command's, written whole from
outside the editor (`PageWrites.setNodeText`, Remove reference…, a pick
from the text's triggers), which is one undo step as every command's
write is. While a row is edited, its own text undo covers its keystrokes
(below). When the row is left (Escape, a click elsewhere, Enter, another
row, another page), what was typed joins the page's history: one step for
what was typed between two of the page's writes, in its place between them.
So type a row and press Escape: ⌘Z empties it, ⌘Z again removes it, and ⌘⇧Z
twice brings both back. Typing that was taken back adds no step.

**Node text is one surface, read or edited.** There is no raw-source edit
mode. `lib/md-edit.ts` `inlineNodes` is the one description of what inline
markdown renders as; `renderInlineMarkdown` builds it as DOM and `InlineMarkdown`
(`components/ui/md-view.tsx`) as React, and a parity test holds the two to the
same markup. Every source character is in that tree: a formatted segment keeps
its delimiters (`**`, `` ` ``, `[`/`](href)`) as `.kb-md-mark` text beside the
formatted element, hidden, so the DOM serializes back to the stored string
byte for byte and a DOM caret position _is_ a serialized offset. Entering edit
mode therefore swaps nothing visible: the row's text element becomes
contentEditable over the same tree, a click lands where it was aimed
(`offsetFromPoint` on the tree the editor edits), and only the segment the
selection touches shows its delimiters, faint (Obsidian-style live preview;
`revealMarkupAtSelection`). A caret kb puts shows them before it is put
(`setCaretSerializedOffset`): Safari settles where a caret types as it is put,
and past a `**` still hidden that is inside the bold. Typing that changes what
the text means — the second `*` of `**`, breaking a link — rebuilds the tree
around the caret (`isCanonicalInline`); typing inside a segment leaves the
browser's DOM alone. A boundary caret rests outside hidden markup, so typing
after `**b**` is plain.
A line break is a `\n` in the text. A `<br>` reads as one only where a line
follows it, and one that ends the text reads as nothing, in the text and in
caret offsets alike, because it opens no line. That covers the box the tree
gives a trailing `\n` and the placeholder a browser leaves in a row it
emptied (Backspace on the last character, or select all and delete), which
typing then goes in front of. Read as `\n`, that placeholder would store a
newline nobody typed, and Enter at the end would carry it into every row it
opens. Existing text keeps its trailing line breaks.
While editing, the DOM is the text: it is rebuilt from `content` on mount and
when `content` moved on its own (a merge), never from a `content` still behind
the editor's own writes. Text undo inside the row is the host's
(`lib/text-history.ts`, `components/ui/use-text-history.ts`), recorded from the
row's `content` stream so every typing path — keys, Shift+Enter, a paste —
is covered, because native undo cannot follow a rebuilt tree; structural
undo stays the store's (below). The two meet in the row's history: each
of its steps marks the store's last undo entry when it was taken
(`PageWrites.history`), a pick from a trigger is held as the store's step
it made, in its place (Triggers in the text), and ⌘Z in the row takes back
first whatever the store wrote since the row's last step (a command run on
the row, a pick in the palette) through the store's undo, then shows the
text the store holds. The history is the row's, not its host's: a write
that draws the row at another instance (an indent from `/` or Tab) takes
its host away while the row is edited, and the host drawn there takes the
history up when the text is as it was. A store undo or redo that draws the row
somewhere else hands it on the same way, and the row stays edited where it is
drawn now (`keepEditing`), so the next ⌘Z and ⌘⇧Z go on from there. Leaving
the row (Escape, a click elsewhere) ends its history, and its typing is the
page's to take back (Undo/redo is action-level, above). So ⌘Z in the row takes
back the last thing done while it is edited, wherever that put the row, and
what the row shows is what the store holds.

A line break is typed like any character (`insertLineBreak`): Shift+Enter in
a row or a text value, and Enter in a document's source, put it in at the
caret, in place of what is selected. The surface's one input step reads and
records it, so one press is one write.

A gesture that hands the caret to another row (Enter, Backspace into the row
above, ⌘Delete, a paste of rows) does not end the editing: ⌘Z in the new row
takes back what was typed there, then the gesture, and the caret returns to
where the gesture was made, still editing; on from there it goes back as far
as the row the person clicked into, and ⌘⇧Z goes forward the same way. Each
history entry says where the person was when it was made (`from`) and which
row it put the caret in (`to`), and a row's history begins before the entry
that put the caret there (`beginTextHistory`). A step with nothing left to
write is passed over here as it is by the page. A gesture made on a selected row (`o`) goes back to that row
selected. Clicking into a row starts afresh: nothing done before the click is
taken back from it, not even the gesture that
last put the caret there.

**Keys over the keyboard.** A phone's keyboard has no Tab, no ⌘ and no
arrows, so while a text of the outline is edited where nothing hovers
(`nothingHovers`), a row of keys stands on it (`TextKeys`): Outdent, Indent,
then what opens a tag, a link and the commands, then Undo, Move up, Move
down, Check and Redo. It slides sideways, and the key at its end, which
stays, puts the keyboard away. A key is the keyboard's own act under a
finger: a row's keys run the editing intents its chords run
(`applyEditingIntent`), and one is dimmed where the node menu offers no such
command, or where the plan of its write has nowhere to take the row or a lock
keeps the list it would join (`PageWrites.mayMove`). A key acts only while the
text it was drawn for has the focus. No press takes the caret, so the
keyboard stays. The text says what the rest may do (`EditedText`, shared by
the one being edited, a row's, a title's or a value's): type an opener, take
a step back or again. While a trigger is open, its picks stand among the
keys instead of at the text (`keysPlace`; the one list, `PickerList`, drawn
as `keys`), whether its opener was pressed or typed, and ✕ takes the opener
and its query out again. Escape closes them as it closes any popover, and a
caret that leaves the trigger does too. An Undo that brings a trigger back
keeps Undo and Redo beside its picks. A value keeps its own steps, each pick
one of them, until its edit is kept (`useDraftHistory`). The keys follow the part of the page a person sees
(`useVisibleFrame`), and the line being written and what floats at the
page's end stay clear of them (`--kb-under-keys`). Both parts load where a
finger first writes, and no other page carries them.

Which keys there are, and in what order, is a person's to choose. The row's
last key, or "Arrange keys" in the node menu, opens it up where it is
(`TextKeysEditor`): it wraps to show every key, framed, and the spare ones
take the keyboard's place. A key is one of kb's own or any command of the
node menu, a plugin's too (`everyKey`); those the row offers now are listed,
and the search finds the rest. A drag puts a key where it is let go, the row
showing the result as it is held; a finger takes up a spare one by holding it
a moment, so a swipe still scrolls them. A tap does the same without a drag: a
spare key goes to the row's end, and one of the row shows its name, ← →, and
Take off. Every change is kept as it is made, in one text field of the outline
family's node (`sys.f.outline.keys`: ids, and `|` for a line; empty for the
shipped order), and is one step of the editor's own Undo. A key whose command
is gone is passed over, and comes back with it; one named twice is one key,
where it is first named. A key in the hand goes back when the order changes
under it. Done and Escape go back to the text that was being written, a
field's value too; going to another page ends the editor.

**Refs are atomic in the editor.** `[[id|label]]` renders as a
`contenteditable=false` link carrying its serialized token, in both states, so
a raw ULID never faces the caret and serialization round-trips canonical
markdown. The caret rests beside a pill (in its parent), never inside it. A
click on it navigates whether the row is being read or edited
(`routeInlineClick`).

**A bare url is a link.** The inline grammar (`@kb/model`'s `inline.ts`)
autolinks a bare `scheme://` or `www.` url the way GFM's extended autolink
does, widened from `http(s)` to every scheme a link may open
(`isLinkAddress`, so an app's deeplink or a `file://` path links and a
`javascript://` one never does; a scheme with no `//`, like `tel:`, links
only as `[label](tel:…)`, so `status:done` stays a word):
it starts at the text's start, a space or one of `*_~(`, runs to whitespace or
`<`, and leaves trailing sentence punctuation and a `)` it did not open
outside it. It is the same link segment `[label](url)` makes, with no markup of
its own — its label is its own spelling, so it rebuilds byte for byte, and
`www.` gains its scheme in the href only (`@kb/model`'s `normalizeUrl`, the url
field's form) — so it renders, edits and follows exactly like a markdown link,
in node text and text field values alike. Segments are flat, so a url inside
code, emphasis or a link's label stays what that segment makes it. A url or a
number _value_ is not markdown: its editor is its plain string, so the url
field's own text is never autolinked while it is typed.

**Fenced code is one piece of code.** A line of three or more backticks or
tildes opens it and a line of as many closes it, by the rule a markdown
document reads (`@kb/model`'s `fence.ts`, which both grammars ask). In a row
it is a block of its own with its language in the corner, as on a document's
page; its marks are markup like any other, shown while the caret is in it.
It is code from its first character on, before its closing line is typed,
and nothing in it is read as markup or as a reference. Where a text is held
to one line, its lines read as words of that line. In a line, a run of
backticks closes at a run of the same length, and marks with nothing between
them are text, so no empty piece of code is ever drawn.

**Links are two kinds, told apart at a glance** (Tana's). A reference
(`[[id|label]]`) stays in the graph: it wears no mark, and its label is drawn in
its target's first tag colour, inked the way a tag chip's text is (`refInkIn`
and `tagInk` in `lib/tag-color.ts`), or in the link colour when the target is
untagged. One with nothing to open is no link: its target is deleted
([References to what is deleted](#references-to-what-is-deleted)), or it was
only ever words between brackets, `[[Reading list]]`, which are drawn as the
text they are (DESIGN.md → Display text). A link — `[label](url)`, a bare url, a url field's value — leaves
the graph and wears the external-link mark after its label
(`.kb-md-link::after` in `tokens.css`: a pseudo-element, so it is never text
the editor serializes or a caret offset counts). After, not before, so a row
or a value that starts with a link starts its words on the text column
([Outline layout](#outline-layout)). The kind is decided once, in
the inline tree: `inlineNodes(text, refs)` takes a `RefLook` — what a reference
says, the state of what it names, and its ink — from the surface,
because `lib/md-edit.ts` knows no graph, and carries the ink on the reference
as the `--kb-ref-ink` custom property. Every surface passes the one its
schema gives (`refLookOf`); a missing one is a compile error, not an
uncoloured reference. Tana also shows a target's own
icon or emoji before its label; kb's model has no node icon, so there is none
to show.

**The bullet is one definition.** `lib/bullet-mode.ts` decides everything a
bullet shows — its kind and shape, its glyph, whether it has a halo, the
paints of its halo, dot and ring (a node's tag colours, or the ink at a
stated strength when it has none; a tag's own colour for the tag itself, so
its `#`, its page and a link to it match its chips) and its geometry (the 24px box, the 4px
leaf and 5px parent dot, the halo inset, the 18px ring with its stroke and
its dashes fitted whole to the circle, and the query magnifier as a lens and
a handle rather than a copied path) — as one record,
`BulletAppearance`, and `outlineBulletAppearance` reads it off an outline
node. `Bullet` renders that record and decides nothing; the graph's bullet
theme paints the same record (Graph → The themes), so the two cannot drift.

**A collapsed parent's halo says it is closed; its count is a setting.**
The halo stays on every collapsed bullet that opens. In **Settings → Extensions →
Outline → Arrange rows**, “Number of rows inside” starts under Not on the row. If the
old `sys.f.outline.child-counts` setting was on, it starts in Left gutter.
A placement in the layout takes precedence. Only the outline asks the
bullet for a count (`countChildren`), since its rows open in place.

**A row's layout.** The outline family node's `sys.f.outline.layout` references
ordinary nodes. A part names its contribution id in `sys.f.outline.part` and
may choose a place (`sys.f.outline.place`) and when to show
(`sys.f.outline.when`). A place can instead set `sys.f.outline.limit` to show
two parts and keep the rest in a menu. End starts limited. The padlock
stays first in a limited place and cannot be left out. The bullet and the
words are fixed. A missing part leaves no space and its rule survives.
The editor writes the rule and its reference in one undoable change.

**Arrange rows** is in a row's menu and in ⌘K, and opens over the page it is
asked from. On a tagged row the menu also has
**Arrange #Tag rows**, for that row's tags, and **Arrange _Field_**, for a
field it draws (**Arrange a field…** asks which of several). Settings and Atlas
return to the last outline or Home. A tag's page opens it for that tag, and a
field's page for that field.

**One editor, one switch.** The bar says what a change is for: **Every row**,
**Tags** or **Field**. A tag or a field is picked there by name, with the glyph
and the colour it has everywhere, and the side then says its name. The rest
stays as it is: the example, what is left out, Reset, Undo and Done. The
options of a field's part on a row go on to the field itself (**Arrange Fare
itself**). What no one may write is not offered: kb's own
fields, and one that is locked. Undo and
Redo put the switch on what the step they take was made for, so what changes is
always what it says.

**One example row holds the parts.** The editor stands above the page's
rows, and stays there while they scroll on a window tall enough for both.
It draws one row that nobody owns, with every place around its words, each
under its quiet name, and a sample of what each part looks like. Only there
is a part taken and put down, so a drag never picks up a real row's
description or value. The page's own rows follow it, at full size, and are
read-only until Done. The gutters stand outside the row, and Right, Under
and Below end where the row ends. A narrow editor puts Right, End and the
right gutter on a second line. **Desktop** and **Phone** set the editor's
own width.

Drag a part to a place, or press it for its options. On a touchscreen, hold
briefly to pick it up. The places that can take it are tinted and the others
fade. A label beside the pointer names the part and says where it lands. The
example and the rows near the screen show the result together. Away from the
example the part stays where it was, and Escape puts it back. A place wraps
when it holds more than fits. The places are measured once per drag, without
the part, so what is aimed at stays put while the example shows the result.
Only while the part is drawn at home does its own place reach as far as it did
with the part in it.

A place's name opens its options: show all, or two and then a count of the rest (“+3”). In the example the parts behind the count stay visible and faint. Parts set to **On
pointing** stay visible and dimmed on the page while arranging.

Each change takes effect at once and is one step of Undo. The bar, keyboard
and command palette all step the open layout's history. Writes already
underway elsewhere still complete in their own history. Done keeps the layout
and resumes the note history, including those writes.

**Reset** is in the bar once the layout sets anything of its own. It lets go
of every rule of what is arranged (every row, the ticked tags or the field) in
one step of Undo, so the inherited layout applies again. The rules stay in the
store. The bar also dates the newest choice the layout still holds.

**What moves, glides.** `Glide` compares where the rows, their words and
their parts were seen before a change of the layout with where they are
after it, and slides each across the difference in kb's quick time. It does
this for a drag, a drop, a choice and Undo alike, and a new change starts
from where things are seen at that moment. The preview stays until the saved
layout says the same, so nothing jumps back in between. Reduced motion places
everything at once. A drag redraws only the rows within a screen of this
one, whatever the number of rows.

Tab visits the parts and the places' names. The left and right arrows move
the focused part to the next place that takes it, and Enter opens its
options, where **Place** and **Order** do what a drag does. Escape returns to
the part.

**Not on the row** is the list below the example, of what is left out. Drag
from it, or to it. For every row it holds the outline's and the plugins'
parts, whatever the page shows. A tag's fields join it once that tag is
chosen, and its search finds any part or field by its name, plugin or tag.

**A description after the words** is one line. It takes what the row has
left and ends in “…”, with the whole text in a tooltip, and opens in full to
be written in. Under the row it wraps.

**Rows of some tags.** Those with any of the ticked tags change. A tag is named in its own colour, here and as the source of a field. Rows without one fade. A move writes to
each ticked tag in one undo step. If the tags differ, the editor says so and
only what is changed becomes the same. With one tag, its colour is there too.
Read each choice independently, following the
first tag and the tags it extends, then the next tag and its ancestors
(`kindsOf`), then the outline family. A tag links only the rules it changes
in the same layout field. Editing a rule linked from another owner copies
its layout choices and replaces this owner's link in the same undo step.
**Same as every row**, or **Use inherited settings** when a tag extends
another, removes only this owner's link. The rule remains
available and inherited choices apply again. A dot marks each part with
a local choice. A tag's template fields start with Fields and can move
individually. Their show setting follows the same inheritance order and
otherwise comes from each field's own `sys.f.show`.

**A field's two drawings.** Arranging a field edits the same show setting as
its page. Choosing **On the row** puts this field after the words,
even on a row where someone added it by hand. **On its own line** places
it below. The field stores that choice in `sys.f.outline.place`. A tag’s
choice for this field wins. **Same as everywhere** clears the field’s choice
so it follows Fields again. The field’s layout links to separate rules for its own
line and for its value on a row. Both use the field's editor. The value
stays in place, the icon and name can go before or after it, and Clear
can be shown at the end. Each can be left out except the value. A hidden
name is available by pointing at the value.

On the row, an empty editor appears on hover or focus. If the value wraps
onto another line it starts under the first word.

**Drawing a row part.** A repository extension's page half can list
`"outline.row-part"` in `uses` and contribute to it in its apply function.

```tsx
const parts = yield * ctx.point("outline.row-part");
yield *
  ctx.contribute(parts, {
    id: "note",
    value: { label: "Note", places: ["after", "under"], text: "New" },
  });
```

The first place is the default. The others are the moves the editor offers.
The choices are `gutter`, `before`, `after`, `right`, `end`, `rightGutter`,
`under` and `below`. Use `when: "point"` for a control that waits for the person
to point. In `under` and `below` a part always shows so the next row stays
still. Moving it back onto the row restores its `when` setting.
A part provides `text`, an `icon` (the same names as commands) and
`action` together, or a React `Component`. A text function, action or component
receives `{ row, place, locked }`. The list puts actions under Buttons and
text under Info. A component appears under Info unless it declares
`kind: "button"`. Leaving a button out puts its action in
the row menu with its starting place. Both offer it only on a writable row.
The component first mounts on screen. The count (**+3**) skips
`null`, empty `span` and `div` elements, elements with the `hidden` attribute
and failed drawings or buttons. It does not check CSS.
On the line its box clips at one text line and a bounded width. Under and
below, it can use the full width and grow as tall as needed. A failed
drawing leaves the rest of the row in place.

The point's `about.arrange` names the in-app address of its editor.
The Atlas follows that address when someone presses **Arrange**. The
outline opens the same editor from Settings even without the Atlas.

**A row that can open rests closed.** A row can open when that would show
something: the node it shows has children, a query, or a field to draw, set
or not (`canOpen`, `graph-projection.ts`; a tag's fields are drawn on every node
it is on). So a tag with no settings and a task with no values rest closed
with a halo, as a parent does, and only a row with nothing under it has
none. A contextual reference rests as the node it shows does. The page's own
node always shows its fields. The projection answers it once per row
(`OutlineNode.collapsed`), and the store and the keyboard read that answer.

**Expansion is the reader's, per tab.** `expansion` holds the rows the
reader opened, each by its place. A place is where a row stands in the
graph: a row of the outline's tree is its path from the workspace root,
whichever pane draws it, so the main outline and an outline in another pane
share it; a projected row (a query's result, a reference opened in place) is
its own key (`placeOfInstance`). A node drawn at several places is open or
closed at each one on its own: opening a row in the tree leaves the same
node closed where a query draws it, and Expand subtree opens the places it
walks, not the node. A place stays only while its row can open: one whose
row has nothing left under it is dropped (`undoable`), so the row rests
closed when it can open again. A row the graph does not hold now keeps its
place, so a row restored by an undo comes back as the reader left it.
Deleting a node removes its places from storage. Restoring it by undo writes
them back. A saved place of a node already gone at load leaves with the next
save. A row shown open stays open when the graph gives it children or
fields, at each place an outline on screen draws it. Each tab keeps its own
expansion while it is open, and storage seeds it at load: what another tab
opened is read at the next load, never merged in by a graph move. Storage is
shared, so a save applies this tab's changes to what storage holds at that
moment (`saveExpansionChanges`). The tab writes the reader's gestures and
the rows a graph move keeps open. A place that a graph move drops leaves
this tab only, since another tab may still use it. A load writes nothing.
The stored form is one key, `kb-expansion`, holding `{ open }` and written
in one `setItem`. A place has a separator and a node id never does, so a
bare id an older build stored there is read as the node's place in the tree.
The next save stores the place. While the key is absent or holds no such
value, the legacy `kb-expanded` (open ids, read the same way) is read in its
place. The first save then writes every legacy row into `kb-expansion` with
the change it saves, and from then on the legacy key is not read. The legacy
key is never written or deleted, so a tab on an older build still reads it,
and the two builds keep separate rows from the first save on.

**A row depends on what it reads, not on the graph.** The page holds the
graph as whole values — the outline's rows (`outlineNodes`), and the graph
store's schema (`schemaOf`) and query index — and every graph change, expand
or collapse renews them. The rows are not stored: they are read from the graph
store's snapshot, opened and closed by the outline store's `expansion`, so no
reader can see the rows of one snapshot beside another. Two properties keep
that from costing a render per row:

- The projection is carried. `GraphProjection` (`@kb/ui-sdk` →
  `lib/graph-projection`) holds the last snapshot's rows and moves them to
  the next. It projects the nodes the move wrote, the children that changed
  parent, and the rows that name a definition which reads differently after
  the move: a tag's name or colour, a field that hides or shows. A row that
  still says the same keeps its object, so a node's identity changes exactly
  when what it shows does. The snapshots' rows are versions of one table: a
  move writes the rows it changed, and an earlier snapshot's rows still read
  as they did. A table takes a thousand moves and the next version starts
  its own, so whoever holds an old version keeps no more than that alive. A
  whole graph is the same carry from no nodes, so carried rows are always
  the rows the snapshot projects to on its own
  (`schema-carried.property.test.ts`). In a graph that holds a node under
  two parents, which of them it stands under is the order of the whole
  snapshot, so its places are worked out again at each move and its rows are
  still carried. A snapshot in another order, or one that holds an id twice,
  is projected whole. Unscoped, the outline's rows are
  the schema itself, each node at its default collapse; under a scope they
  are the scope's own rows, with the schema's chips (`partOfGraph`). Whether
  a row is open is not its node's: a row reads its own instance's choice
  from the outline store (`isRowOpen`, through `isOpen`), so expanding or
  collapsing projects nothing.
- A row reads the graph through a tracked read (`useGraphReadThrough`,
  `@kb/ui-sdk` → `lib/graph-read`, over a `GraphSource`; the shell's
  `useGraphRead` binds it to the graph store and the projection the page
  stands in, `pageGraph`): the outline, schema and index as views that
  record which ids were asked for (a walk records the whole map, a query the
  index generation). A list of one tag's nodes or one field's holders asks
  for the rows that name that definition (`GraphRows.naming`): one read,
  kept from move to move, which changes only when one of those rows does.
  What a row above shows, which says whether a row repeats it
  (`showsAncestor`), is one read too (`GraphRows.shownIdOf`): a parent gains
  and loses children without a word to those it keeps. The view is renewed,
  and the row re-renders, only when one of those reads changed — an outline
  entry by identity, a schema entry by `sameMeaning`, since a schema reader
  never asks about expansion. Reads always answer from the source's current
  maps, so a read added later is never stale. It is a selector over the one
  store, not a second copy of it. The rows, their text host binding
  (`useNodeTextBindingThrough` over a `NodeTextPort`), their fields section
  and the list frame view read this way; focus, selection and caret
  placement are selected per instance (`activeNodeId === nodeId &&
activeInstanceKey === instanceKey`), not as store-wide values.

So a one-node change re-renders that node's row (and the list frame view
above it, which renders the same memoized children); a row added renders
with its parent; an expand re-renders the toggled row and mounts its
subtree; moving the selection re-renders the two rows it moves between.
`@kb/ui`'s `page-tests/outline/update-cost.test.tsx` pins all four. The `[[` candidates (`referenceCandidates`, label order derived
once per map) are computed only while a popup is open.

Every expanded row is mounted; the outline is not windowed, because a
windowed list fights the contentEditable focus and caret model (a row that
unmounts takes its editor, its selection and its scroll anchor with it). Nor
do row blocks carry `content-visibility: auto`. Measured on a 427-row
outline, it removed the long frame of a first scroll only under a 6× CPU
throttle (101 → 26 ms; 1× was already ≤ 17 ms), and did not change load. It
costs too much for that: the containment it implies makes every block the
containing block of the fixed-position pickers anchored in its rows, and
clips them; estimated sizes make the scrollbar jump by thousands of pixels
on the first scroll; and `scrollIntoView` targets drift as the skipped
blocks above them are laid out. What remains is mount cost, linear in
expanded rows (load ≈ 0.2 s at 1×, 1.1 s at 6×), named as
`GAP [[01M41062Z83M38GYHC276XJ8RF]]` where the list renders its rows.

**The commit decides what a person may write; the page asks it.** A system
node is written from the page as from any surface: its label, a person's
child and a person's field in its tag's template land, and what its owner
ships is refused by the commit (`personWriteRefusal` in `@kb/operations`,
DESIGN.md → Data model → write protection). The page keeps no second copy
of the rule. Its refusal is data (`WriteRefusal`), and the toast words it
for a person (`failureText` in `@kb/ui-sdk`'s `lib/refusal.ts`, the one
path every surface takes from a failed receipt to a toast): the node by its
label, who owns it (`:node/owner`, by the owner's label, "kb" where no
family seeds it), and what they can do instead — add their own, or make
their own tag that extends it — never the override, which is its owner's.
A refused write leaves the person where they were: a delete answers whether
it landed (`PageWrites.deleteNode`), and the selection or caret moves past
the row only when it did.
A seeded node's page says who owns it under its title: "Owned by" and its
owner's node as a chip, which a click follows (`GraphRead.ownerOf`, the
index's point read `related(id, ":node/owner")`). An extension's own node
has no owner (a family is never its own), and its page is that extension's. A gesture that is one write is one
action, so the commit takes or refuses it whole: a merge is `node.merge`
(the text, the children ranked after the other's, and the deletion, in one
transaction). A gesture of two writes that cannot be one asks the same rule
of its last before its first lands (a view node is minted before a frame
names it; an upload is made before the text that names it), so a refusal
leaves nothing behind. A tag's Fields list offers "Add field" on every tag;
a field its owner ships (`isShipped`) is marked "shipped" and offers no
remove and no move. A person's field moves: a step up or down from its
row's controls, or dragged onto another row, landing at that row's place
(one `replaceField` of `sys.f.fields`, which the commit accepts because the
shipped fields keep their order). The template's order is the order its
members' field rows show in. Only a row whose text is changed elsewhere is read-only at the door:
`store.activateNode` degrades it to selection so no caret enters it, and the
row offers a padlock on hover, focus or touch. The locks family supplies
the same explanation on a row, a title and a protected value. Its details
load on first use. **Lock** protects the row, with a separate choice for
its direct child list. Each step and **Unlock** can be undone.

**A query node's query is tucked away; its results are its content.** As
Tana keeps a search node's expression behind "Edit query", the builder
(`outline-ui/src/query-builder/`) is drawn only while open, and the button
that opens it (`data-query-toggle`, `aria-expanded`, `aria-controls` the
builder) stands in the node's view control, beside the one that shows its
[view toolbar](#the-view-toolbar), at the end of a query row's line and of a
query page's title. A zoomed query page draws the query's results as its
rows, as under a query row, and ends in a ghost row that adds a result, not a
child: what it adds is a node the query answers, not a child of the query
(Frame views → _Adding to a frame_). Open or closed is the outline's
screen state per node (`queryBuilders`), kept for the session and never
written to the graph.

An answer may hold no node: a query that counts the nodes in each stage
answers with a stage and a number. Its rows are then the results, drawn in
every view as one plain table of the query's columns, named as a chart of
the same query names them (`QueryValues`), and the count beside the builder
says rows, not nodes. A row of it is not a node, so it opens nothing and
there is no ghost row to add one. "No results" is said only when there are
none.

A query that says nothing yet — no EDN or no
conditions — opens its builder; one that says something
opens closed. A write from the builder pins it open, so the first condition
never folds it away under the caret. A query that fails shows its error
with an "Edit query" button beside it, the way to its editor while it is
tucked. From the keyboard: Tab reaches the
button, and the node menu offers "Edit query" / "Hide query", opening a
closed row to show it (`outline-ui/src/outline-commands.tsx`).

“Turn into query” opens the tag picker at “Find nodes tagged…”. Picking
a tag writes a condition on the [shown node’s](#contextual-references)
type field for that exact tag ID, only if the node still has no query when
the write commits: a query another tab saved while the picker was open is
kept, and the pick writes nothing and leaves no undo step.
Escape closes the picker without a write. In global search, Alt+Enter
saves the typed text as a case-insensitive text condition and opens the
query node. It is a child of the focused pane’s subject node, including
the node zoomed within an ontology. At the workspace root or in a pane
with no subject node, the [capture destination](./DESIGN.md#provider-roles)
decides where it goes.

**A node's description.** A node's description (DESIGN.md → Data model →
descriptions, `sys.f.description`) is drawn under its name, as Tana draws
one, in three places, and in each it is the same value of the same field:

- **On its row**, under the row's text, on the row's text column
  (`NodeRow`'s `subtitle`, `DescriptionLine` in
  `outline-ui/src/description-line.tsx`), inside the row's box, so it is
  selected and dragged with the row and a tag's box moves it as it moves
  the text. A contextual reference shows its target's.
- **On the page it heads**, as a line of its own under the title and above
  its tags (Outline layout → the page's title).
- **Beside its name where it is offered**: as the one-line hint under the
  name in every picker (`PickerCandidate.hint`, drawn by `PickerList`: the
  tag and field pickers, `#`, `[[` and `@`, a ref field's values, the
  palette's steps, ⌘K's results). A tag's or a
  field's description is how a person tells two like-named ones apart
  there.

It is content on a row and a page, so under a row's text it wraps where that
wraps ([Long text](#long-text)), and moved after the words it is one line; in a picker or a result it is a pointer's hint,
clamped to one line, its whole text in a tooltip. It is set a step smaller
than the row's text (the `meta` step: the `.kb-description` role sets the
text role it holds at that step) and in a text value's
ink, so it reads as the row's second line, not as another row. A node with
no description draws nothing: no empty line, no placeholder.

It is the field's value slot (`ValueSlot`), not an editor of its own, so
it edits as a text value does: a click, Enter or F2 on it opens it, Enter
keeps it, Escape puts it back, and an emptied description is a value taken
out, so clearing it removes it. It shows trimmed, as every surface does,
and an edit replaces, and a removal takes out, the value as stored. Where
the keyboard goes after an edit is the slot's, by the key that ended it
([Field values](#field-values-one-slot-grammar)): an edit that ends because focus went
elsewhere leaves focus there, an emptied description included, and Tab
goes on through the page. Enter or Escape on an emptied description, Escape
at rest and ↑ at rest hand the keyboard back to the row, selected, and ↓ at
rest goes on to the row's first field value, else the next row, or back to the
row when nothing follows. Under a page's title the next row is the page's
first row, since the title stands before them. A caret goes through it as
through any text; a selection passes it by, so it is reached by a caret, by
pointer, by ⌘K, or by its key. ⌘K and the node menu offer **Add
description** on a node with none and **Edit description** on one that has
one (`sys.cmd.outline.describe`, the outline's command), and Mod-Shift-E
runs it: a page key, so it reaches a row being edited, a selected row and,
with neither, the page's title. It opens the description where the command's
node is drawn in the focused pane (`describe`): the row selected or edited
on it there, else that pane's title; a selection left in another pane is
not where the person is (`mayBeInHost`). On a node with none it opens an empty slot there, editing,
which leaves nothing behind when it is left empty. A description that may
not be written there (a system node's) is a read-only field's value
([Field values](#field-values-one-slot-grammar)), and the command is not
offered.

### Outline layout

The outline lays every line out on one grid, whatever the line is: a node
row, a field row, the page's title, a ghost row, a hidden fields line, a
section's heading, a row's line preview. Each line kind is
`OutlineLine` (`@kb/ui-sdk`) with its own content, and its places are
`lib/indent.ts`'s, the grid's one owner. The rules below are `#rule`
nodes, and the grid walk in `outline-layout.e2e.ts` measures every one of
them in a real engine at a desktop and a phone width.

#### The grid

A line at depth d stands d indent steps (`--kb-indent`, 24px at density 1)
from the outline's origin, the left edge of the page's head. It has two
places:

- **The glyph column** is a `--kb-glyph` box (24px) at the line's start.
  Its centre is d × step + 12.
- **The text column** starts `--kb-text-inset` (4px) after that box, at
  d × step + 28.

A child's columns are one step in from its parent's, and the parent's
guide line runs down the parent's glyph column.

#### One glyph column

Every line's lead glyph is centred in its glyph column:

- a node's bullet;
- a field's type icon;
- a ghost row's "+";
- a hidden fields line's first chip icon.

**A tag's box is the one lead mark.** It is a second glyph column after the
bullet (`OutlineLine`'s `lead`), so the row's text starts one step further
in, on the next text column. Why: the box and the bullet are both the row's
own controls, and neither can give up its place. The bullet zooms, drags,
opens the menu and shows that a row is closed. The box toggles. A row with
a box moves its text by exactly one step, so the text stays on the grid,
as Tana's does. No other mark moves a line's text.

#### One text column

Every line's first letter starts on its text column:

- a row's text, and the placeholder of a ghost row;
- a field's name, and a hidden fields line's first chip name;
- a section's heading (`SectionHeading`: References, Schema, a family's
  section, a tag's fields);
- a query's status line ("No results", "Loading results…");
- a row's line preview, such as an event's line.

An inline mark never moves it:

- **A link's outward mark follows its label.** A row or a value that starts
  with a link starts its words on the column
  ([Links are two kinds](#outline-editor-i1)).
- **A field's values start on one value column.** That column starts
  `--kb-field-label` after the text column. The label column's last glyph
  column belongs to the value: the name truncates before it. A value that
  leads with a glyph, such as a reference's bullet, hangs that glyph there
  (`HANGING_GLYPH`). So a reference, a link, a date and a number all start
  their words on one column. Why: a value's lead glyph is part of the value,
  not a column of its own, and giving every value an empty glyph slot would
  move plain values a step to the right.
- **Where a field row is drawn sets its label column.** The surface states
  the column's width (`--kb-field-label`) and whether a name too long for it
  wraps (`--kb-field-name-space`, cut short with an ellipsis unless the
  surface says `normal`), and the field row reads both. An outline row keeps
  the 120px column and cuts. The Settings page (`kb-setting`) says both once
  for every row on it, a device's preference and a kb's setting alike, so its
  values start on one line down the page. A name is drawn whole, wrapped
  where it must, because a family's settings read as sentences. The column is
  Settings' own, wider one (`--kb-setting-label`), and on a narrow screen the
  ordinary 120px, which leaves a value its room. A
  card (`view-card`) is narrow, so it takes a narrower column
  (`--kb-card-label`) and gives its values the room.
- **A reference says its name first.** In a value the name of the node it
  points at has the line, and is cut short only where it is longer than one.
  The node's tags follow it where they fit, and take the next line where they
  do not.

A block, such as a table, a board or a still preview's box, starts where a
child row's box does, on the child's glyph column. Its rows, if it draws
any, take that depth's columns.

- **A table's head stands in its cells' columns.** The Name column's rows
  are lines, so its head is one too (`OutlineLine`), after an empty glyph
  column. Every other head starts where its column's values start.
- **A column may be read off the graph.** _Referred to by_
  (`sys.f.node.referrers`, DESIGN.md → Data model) holds no values: a table's
  cell or a card draws who refers to the row or to one under it, the first
  three and the count of the rest ("+12"), and none of them is edited there.
  What it says is not the row's own, so its head sorts nothing. The index walks
  the whole graph to answer, once for any number of rows, so a view asks for the
  rows it draws, all of them together, and for no other (`fieldValuesOf`).
- **A calendar's chip has no columns.** Its inked edge is its mark, so its
  line sets both widths to nothing and its words have the chip's whole width.

#### The page's title

The starting layout stacks three lines at depth 0. Each has an empty glyph
column so it starts where the words of a row start.

1. **The title** shares its line with the [view control](#the-view-toolbar)
   at the end. Any parts placed beside the title line up with the middle of
   its first line. The title wraps in the space between them and keeps its
   box while it is edited ([Long text](#long-text)).
2. **Its description**, a line drawn only when it has one or one is being
   added ([A node's description](#outline-editor-i1)).
3. **Its tags and owner**, a line drawn only when it has either. The tags
   have the whole line before they wrap.

Its fields follow as depth-0 field rows, and its hidden fields line as
depth-0 chips. Why: a title squeezed beside a whole toolbar wrapped to three
lines in a narrow column while the toolbar took the rest, and moved where the
title started. One button takes a letter's width from it.

#### The view toolbar

How a frame's rows are shown is its view, that view's settings and its
filters, and all of it is set in the frame's view toolbar (`ViewToolbar`):
one line of the page over the rows, between two hairlines, which takes a
second line where it needs one. It stands in the page, as a query's builder
does, so it covers nothing: showing it moves the rows under it down, and
nothing else. Each frame has its own, so several can be shown at once. Under
a query it stands beneath the builder: what is asked for, then how it is
shown.

- **Its control is one button at the end of the frame's own line**
  (`ViewControl`), a page title's or an open row's, after its tags. It wears
  the icon of the view the rows are in, and the line keeps it room, so it
  covers no word and moves none. A row shown as a plain list has none, or
  every open row would end in one: it has it while its toolbar is shown, or
  its view leaves rows out, and the node menu shows the toolbar otherwise.
  It is a [quiet action](#a-quiet-action-shows-and-presses-together), but on
  a page shown as anything but a list, where the view is what the page is, it
  is drawn at rest.
- **It shows by itself while the view has a filter or a sort**, so a page
  never shows fewer rows than its node holds, or another order, without
  saying so. Otherwise it is tucked away. The control shows and hides it, and
  so do the node menu and ⌘K ("Show view toolbar", "Filter…"); Escape in it
  hides it and gives the keyboard back to the control. What the person chose
  holds until the page is loaded again: it is the page's screen state
  (`BrowserHost.viewToolbars`), never a write. Hidden while the view is
  filtered, it leaves the control as a tinted funnel, drawn at rest: rows
  are missing, and that is what says so.
- **It holds the views, then a button per setting, then the filters.** Which
  settings it has is the view's declaration, as what `frameRows` does with
  the rows is: a setting is there when the view's params declare it. They are
  the date field (`dateFieldId`), group by (`groupFieldId`), empty groups
  (`hideEmpty`), sort (`sort`), fields (`display`), calculations (`calc`) and
  rows a page (`pagesize`). A button is an icon, named by its tooltip, which
  says what it is set to; it is tinted while it is set. Only a filter is in
  words.
- **Each opens one menu under itself** (`ChoiceMenu` in `@kb/ui-sdk`): a list
  to pick from, searched once it has more than ten choices. A choice that
  needs another goes on in the same menu: a filter's field and then its
  value, a column and then its calculation. Sort and fields leave it open for
  the next.
- **A filter is a pill that says it.** A press on it says it again, and its ×
  takes it away. It is a field and one of the values its rows hold, or the
  words typed, looked for in a row's text and fields.

Why it is in the page: the settings used to be a popover over the rows, which
covered what they changed and held the filters where nobody saw them. A bar
laid over the end of a row's line covered the row's words. Tana's view
toolbar stands in the page for the same reasons.

#### A ghost row is an add row

The ghost row is the one way a list, a view or a page offers to add the next
one: a "+" in the glyph column and its words on the text column, in the faint
ink. The two are always drawn together, and the row is one row tall. One
component draws it (`AddRow` in `@kb/ui-sdk`), so it stands on the columns of
the rows above it wherever it is:

- under a page's rows, a query's results and an open row that has no rows yet
  (`GhostRow`);
- where a view of a frame ends: under a table, a list with detail, a board's
  group and a day, and in the place of the next card or lane (_Adding to a
  frame_). Among cards it stands as far in as a card's own lines. On a day,
  whose rows have no glyph column, it is in their label type and its "+"
  starts where their words do;
- under a tag's fields, where its words are the input that names the field
  (`AddLine`).

It says "New node" wherever it adds a node, and its tooltip says where that
node goes ("Add to Doing").

In an outline it never stands under rows that are already there: Enter at the
end of the last one adds the next. It is drawn at rest only where it is the
first row of an empty page or of a query's empty results; elsewhere, a page's
own included, its "+" and its words are quiet (`Reveal`), shown while the line
is pointed at or holds focus, and always where nothing hovers, since a finger
would find it only by adding a row. The line is the button and holds its
place either way, so showing them moves nothing.

For a finger the page's own is at least 44px tall to hit. The target reaches
down past the drawn line, in space of its own, so the line stays one row tall
and the target covers nothing under it.

Why: an add strip under every open row stacked up, an empty line per level
of nesting, and showed a "+" with no words beside it in one place and
"+ New node" in another. One row with one look leaves no gaps and no
guessing. Adding the first row still has a place, and adding the next is
Enter.

#### A quiet action shows and presses together

A quiet action is a control its box offers but does not draw at rest: a
value's remove and add, a tag chip's remove, a list's view control, a pane
tab's close, an ontology member's Pin and
Exclude, a day's "+", a table column's Calculate, what a ghost row says, a
canvas card's ports. `Reveal` (`@kb/ui-sdk`) is the
one way to hide one, but for an event line's choices, which still hide
themselves (GAP [[01M7FCAK9J8CW07B0W958HDWYR]]). The
`design-tokens/no-raw-reveal` lint refuses `opacity-0` shown by a group's
hover anywhere else.

- **Hidden, it takes no press.** Its opacity and its pointer events change
  together, by one utility each way (`kb-hidden`, `kb-shown`), so a press on
  what looks like blank space is never an action's.
- **Its box's hover or focus shows it.** Tab onto the action also shows
  it. It stays visible while pressed and while a control inside is expanded
  or being edited. An empty field on the row and each quiet part around it
  stay visible as the editor takes focus. A row's box is its own line.
  A row under it does not show its actions.
- **Where nothing hovers (`hover: none`), each says how it shows**
  (`touch`). `rest` is always: a page's view control, Link, Open as query, an
  ontology's actions, a tab's close, a table's Calculate. `focus` is while its box holds focus,
  for the ones a page would otherwise draw one of per value, tag or row: a
  tap on a value shows its remove and add, and one on an open row its view
  control. Pressing one keeps the focus that
  shows it. A tap on a tag goes to it, so a finger removes one from the
  row's menu (_Remove tag…_).
- **A finger's target is wider than the button.** On a coarse pointer an icon
  button in a `Reveal`, or in any other group that is `kb-finger-targets` (a
  date picker's months, a chip's remove, a canvas page's way back), takes a
  press 44px wide by its line's height. Neighbours stand that far apart. The
  view toolbar is all buttons side by side, so its own are drawn that wide. A
  button of words (`Button`) is drawn 32px tall there.

**A value's remove and add stand inside its own column** (`.kb-value-actions`),
at the end of the value's first line, in a row, on a card and in a table's cell
alike, so neither is ever drawn past the row's end or against the next cell's
value. Showing them moves nothing: no width, margin or place of a field depends
on the pointer.

- After a value on its line, each keeps its width while it is hidden. Room kept
  at rest is taken from the words, and a card is too narrow for that; where
  nothing hovers it would be kept for actions that cannot show. So in both they
  are laid over the end of the line, as a row's are, on one ground with no gap
  between them (`kb-actions-over`). It is the ground the value stands on, the
  tint of a table's row pointed at or of a value the keys are on included, and
  it covers the value alone: past the value's end there is nothing to cover.
- A value being edited keeps its line whole. Actions that would lie over what
  is typed stand on a line of their own under it, and a press on one leaves the
  value's edit open. What its editor opens, a date's calendar or a picker's
  list, stands under the whole value, its actions too (`useValueAnchor`).
- A chip's remove is a badge on the chip's corner, small to look at and 24px
  to press. The add stands after the last chip as far as its line has room,
  and over the chip's end where it has none, the badge beside it. So neither
  cuts a chip's name, nor sends a chip to the next line. While the picker
  stands in a chip's place it has no actions: the picker's checked row takes
  the value out.

**Row actions take no width** (`RowActions`). A row's own actions, such as
Link on an unlinked mention, are laid over the right end of its first line.
Where every row of a list has them ([Trash](#trash)) a finger sees them on the
row it tapped (`touch`), so none covers a row's words at rest. They sit on the page's own ground, faded in
from the left, so the words under them stay legible up to them; a value's
actions and a row's draw that ground the same way (`kb-laid-ground`), in forced
colours too. Showing them never moves or rewraps a word of the row. The fade
takes no press, so a click or tap beside them still reaches the row. The
alternatives we rejected:

- an inline button: it pushed the row's words aside;
- a reserved actions gutter: it shortens every row to keep space for an
  action that most rows never show;
- the row's menu only (⌘K or the bullet's menu): it is a reach for the
  one thing a reader comes to Unlinked mentions to do;
- keyboard only: it hides the action from the pointer.

#### One rhythm

- A line's glyph is level with its first line of text, however many lines
  the text wraps to.
- A node row is `--kb-row-h` tall for one line of text. A field row and a
  hidden fields line are a row plus 4px above and below, inside hairline
  borders that show on hover.
- A ghost row's line is one row tall.
- A section's heading has 12px above it and 4px below.
- No line draws empty height of its own.
- What shares a line stands on the middle of it: a field's name and its first
  value, a tag and the words it follows, the controls at a line's end.
- A line of tags (`.kb-tag-group`) is one line of text tall, wherever it is
  drawn, and tags that wrap keep that rhythm.
- Tags after words (`.kb-text-trailing`: a row's, and a row that links to a
  node) end where the line ends, wrapped or not. The words keep half of it,
  however many tags there are. In a row that links to a node the tags take
  all that shorter words leave (`.kb-row-words`), unless the words have an
  action laid over their end, as Link is: they keep their half then, so the
  action lies beside short words and not on them. In an outline's row, where
  the words' later lines run under the tags, the tags stop at the half.

### Node pages

A node's page (`/node/<id>`, the outline rooted at the node) is the same
for every node: a day, a tag, a person's note. Under the page head come
its title, tags and fields, its children in its view, and then what
reaches it from elsewhere: for a tag or field, the nodes it is on, then its
References.

- **The crumbs never scroll sideways.** The head's crumb row (Home, then
  each node down to the page's) keeps Home and the page's own node on
  screen at any width. When the row would not fit, the crumbs between fold
  into one "…", the oldest first and only as many as the width needs; the
  page's own name is cut with an ellipsis only once nothing is left to
  fold. "…" names the folded crumbs on hover and opens them as a menu on
  click or Enter, its first row focused, each row opening its node as a
  crumb does. A wider pane unfolds them again.
- **The title selected holds the keyboard.** The page's title is its
  node's own instance in its pane (`pageTitleInstanceKey`, under the pane's
  outline host, as a row's key is): selected, it takes the keyboard focus,
  so Enter edits it, its caret at the end. A gesture that opens a node for
  the keyboard (⌘K's Enter) selects it in the focused pane, where it opens,
  so another pane showing the same node keeps its title unselected; a page
  loaded or opened by pointer selects nothing.

- **A page that takes rows** (a list, not a projected view or a query;
  `takesRows`) offers two ways to its rows, the same on every node's page:
  - **Enter in its title** ends the title's edit and opens a first row
    above whatever the page holds, as Tana's title does: a transient row
    (Outline editor), pruned if left empty.
  - **Its ghost row** adds a row at the end. It is drawn at rest while the
    page holds no rows, and when it is pointed at after that
    ([A ghost row is an add row](#a-ghost-row-is-an-add-row)). Typing with no
    row selected does the same (Outline editor, "The outline holds the
    keyboard"). Nothing is written until the person asks.
- **A definition's instances are links** (`schema-section.tsx`). A tag's page
  shows its template, then "Tagged with this"; a field's page lists "Nodes with
  this field". Each is a row that opens its node, as a reference is
  (`LinkedRow`, [References](#references)): a click or Enter on its words
  opens the node in this pane, and its bullet folds its children open in
  place. The newest edit is first. The page's own tag is not on the rows,
  since it is on all of them. They are a [list in steps](#lists-in-steps),
  and open [as a query](#references).
  The section loads when a definition is open.
- **Sections below the outline, contributed per tag.** A family that
  shows something on the page of a node that is one of its tags
  contributes a section to the core point `ui.node-sections` (page
  kernel, `NodeSectionPoint` in `@kb/ui-sdk`): `{tags, order, title,
shown?, pageOwner?, outline?, Component}`. The page draws the sections after
  References, or over what is tagged on a tag, in ascending `order`. They apply
  through the node’s tags and what they extend. A section with a page
  of its own names the node it opens from with `pageOwner`. One that is
  another node's outline (`outline`: its root, how one is made, what its add
  row says) is drawn as rows of this page, its body beside the title. To the
  keyboard it is an outline of its own (`sectionHostOf`): its rows are
  written, moved and undone as the page's are, the arrows go on into it and
  out of it, a caret's as a selection's, and Shift+Tab takes no row out of it. A root the lists leave out
  takes no rows by hand (`takesNewRows`), as Trash does not. `shown` reads the graph (a family's
  setting, say), and a section shows always without it. The page draws
  the title as References draws its own; the body is given the node's id,
  may be a chunk of its own, and lists nodes with `NodeLinkRow`, the row
  References uses. No family gets a page of its own for this. A
  repository extension cannot contribute one yet: the point is not on
  its page surface (GAP [[01M74PDWPASZ30SBGA95EV0X0M]]).

- **Template on a tag.** A tag's page holds its template: the tag's fields,
  each with the value a new node starts with, and under them the rows it
  starts with, as one outline. The last line says how both are added: "Type a
  row, or > for a field", and a field added there is the tag's
  (`sys.f.fields`). A field moves and goes from its own row; one that a tag
  this one extends gives names that tag and stays. Nothing is stored for a
  template until something is written in it: a first row left blank takes the
  template it made with it. While nodes that have the tag wait for a change,
  **Update 3 notes** stands beside the title, or **See 2 locked notes** when
  none of them can change. Zoomed into,
  a template's row has a breadcrumb that leads back through the tag. A row
  under a tagged note offers **Add to the #day template**
  with the parent's tag name, or a choice when it has several. The
  note's menu offers **Update from template** for just that note.
  The confirmation dialog says how many fields will fill, how many rows
  will change and how many notes that affects. It names locked notes
  separately. When none can change, it offers only **Close**
  ([Template rows](DESIGN.md#data-model--everything-is-a-node)).

### Contextual references (2026-08-27)

Tana's _reference_, expressed with no new storage shape and no new
widget: a **contextual reference is an ordinary node** carrying its target on
the `sys.f.ref.target` ref field. The field is the whole declaration — no tag —
because a node with no target is not a reference (DESIGN.md → [Kinds, roles and
options](./DESIGN.md#kinds-roles-and-options)). Same anatomy as a query node
(`sys.f.query`), so collapse state, instance keys, both keymaps, undo and the
transient rules are the ordinary ones. `frame-layout.ts` reads every view's
filter, sort, group, calendar day and derived table-column keys off
`shownNode(row, schema)` while handing back the row itself: a reference is
filtered, sorted, grouped and dated by its target's fields, tags and text while
its place in the frame stays the reference's own.

`packages/kit/ui-sdk/src/lib/contextual-ref.ts` owns the rules that make it read
as a reference:

- **Display is the target's text, verbatim.** `rowText(node, nodes)` returns
  `node.text` for an ordinary row and the _target's_ text for a reference, so the
  row renders through the same inline-markdown path as every other row: bold,
  code, inline refs and `assets/` media all render as content. Returning a
  `[[targetId|label]]` token instead was tried and rejected after looking at the
  rendered page — a ref label is terminal in the inline grammar, so `**bold**`
  showed up literally and the entire row went link-coloured. A reference whose
  target is deleted has no text to show, so its row draws a token for it
  (`goneMention`), which reads as any other
  ([References to what is deleted](#references-to-what-is-deleted)), never a
  blank row and never a throw. `ReferencesSection` calls the same function, so
  a referrer whose own text is empty is not a blank line in a backlinks list.
  What a ref _prop_ buys over a hand-typed `[[id|label]]`: the hand-typed label
  freezes at insert time, this resolves every render.
- **The row shows its target; its place is its own.** `shownNode(node,
schema)` is the one answer to "which node does this row show" — the target
  for a reference, the row itself otherwise (and for a dangling reference) —
  and every content read of a row goes through it, on every surface (list row,
  table row, card) and in the keyboard walk: the text (`rowText`, the one text
  channel `NodeContent` renders and writes), the tag chips, the bullet's
  paint, the field rows and table/card cells, the children and query results
  under the row, its view, the filter/sort/group/day and derived-column keys in
  `frame-layout.ts`, what the reveal chords and ←/→ count as its children, where
  Enter on an expanded row (`planSplit`), `o` and the create-child strip mint a
  child (focused under the reference's own instance), where board/calendar drags
  and ⌘⇧←/→ write the group field (`planMoveToGroup`), and the page ⌘-click and
  the zoom chord open. So a reference row reads exactly like its target as an
  ordinary row, and every write it makes lands on the target, as in Tana. What
  stays on the reference node is its **place** — the parent
  edge, sibling order, selection, instance key, collapse, Tab, moves and
  delete — so the one row↔node identity that instance keys, both keymaps,
  optimistic mutations and undo are built on is not forked, and deleting the
  row deletes the reference, never the original. Children of the target drawn
  under a reference get instance keys under the _reference's_ key
  (`tree/…/ref/child`), so the same node shows at two places with two
  identities, exactly like a query result. The keymap's `ownsText` is the one
  place the text difference shows: Enter on a reference, edited or selected,
  opens the next row instead of cutting the original's text
  (`planSplit(…, "end")`) or opening it, and the text-joining chords
  (Backspace at offset 0 merging up, Delete at the end merging the next row
  in) are claimed inert when either string is not its row's own, because there
  is no string of the row's to join. A reference a query draws is not in its
  place, so it has no next row and Enter edits the original's text. From any other the original's
  text is edited by F2 on the selected row, by a click in the words, and by a
  character typed over the selected row, which goes at its end.
- **A reference never expands into itself.** Showing the target's children
  makes the outline a graph walk, so a reference under its own target (or two
  references pointing into each other's subtrees) would recurse forever.
  `showsAncestor(instanceKey, node, schema)` is the stop — the row's shown node
  is already shown by a row on its instance path (`instanceAncestorIds` in
  `lib/instance-key.ts` reads the path) — and `resolveRowChrome` and the
  visible-instance walk both read it, so such a row is a leaf in the render
  and in keyboard navigation alike.
  `rowTextReadOnlyReason(id, node, schema, isVirtual)` owns what cannot be
  written: the text of a node the page's index serves from its source file
  (`isVirtual`, read through `GraphRead` like any graph read; whether the
  row is that node or a reference to it) and a reference whose target is
  deleted; it supplies the padlock's wording. A system node's text is the
  person's. _History:_ until 2026-11-11 a `sys.*` row's text was read-only
  (r1 D20), and the page refused every write to a `sys.*` node before the
  commit saw it.
  _History:_ until 2026-09-27 the reference's text was read-only and a click
  opened the original; that was rejected on the grounds that it made a
  reference a different kind of row to click and type into. Until 2026-09-28
  only the text was routed — tags, fields and children were the reference
  node's own ("contextual content") — which made a reference to a tagged node
  render as bare text; the owner's rule since is that a reference row renders
  exactly as its target would, the dashed bullet being the only difference.
- **The bullet reuses the existing reference treatment** (dashed ring). Only the
  bullet: a projected row ([Projected rows](#outline-editor-i1)) — read
  from its instance key by `isProjectedRow` (`lib/instance-key.ts`), never
  passed as a flag — keeps suppressing nested query results, the
  create-child strip and the structural chords, because its place under its
  source is computed rather than a child edge. A contextual reference is a
  real child whose children **are** its own, and creating them is the whole
  point. `isReferenceRow(node, projectedRow)` in the kit's
  `lib/row-chrome.ts` is the one answer, read by the list row's chrome and
  by table and card rows alike. Apart from those gates a
  result row is clicked like any row in every view: a row click selects, a
  text click edits, a bullet click toggles and ⌘-click opens the node.

**A reference shows its target's children, not its own.** The reference
node's own children, if it has any, are not drawn anywhere: nothing creates
them any more (the create-child gestures under a reference mint under the
target), and a store written before 2026-09-28 holds none.

**Creation** is a node-⌘K step, next to _Turn into query_: **Turn into
reference…** opens the picker, which is the same picker `Add tag` and `Add field`
use — generalized from two kinds to three, with the candidate _source_ as the
only difference. A reference's candidates come from `referenceCandidates`, as
the text's `[[` and `@` do, over the one picker
engine (→ [Field values](#field-values-one-slot-grammar)), so no fourth node
picker was added. The gesture itself is `mutations.addTag` +
`mutations.updateProp`, i.e. plain `node.update` — no new registry action, and
the CLI/MCP form is in DESIGN.md.

**A reference in the text opens in place.** An inline reference in a
row's text (`[[id|label]]`) shows its target under the row, without
leaving the page and without making a node. The reference is open while
its target is drawn as a projected row of the row
([Projected rows](#outline-editor-i1)), keyed
`ref:row:<the row's node>/<target>`. It is the row a contextual reference
draws: the target's text, tags, fields and children, edited in place.
Open references come first under the row, before its fields and
children, in the order the text names them, and they show while the row
is collapsed. The pill of an open reference says so (`aria-expanded`
and its own tint).

- **Alt-click** a reference opens it, and Alt-click on it again closes
  it. A plain click still follows it.
- **⌘K → Expand reference…** (the node menu's view group) does the same
  from the keyboard. It is a step that lists the references in the row's
  text, the open ones noted "Expanded", and a pick opens or closes that
  one.

Which references are open is the reader's, held in the outline's
`openReferences` under the key of the row it draws, a place of its own
(`openReferenceKey`): a query whose text names one of its results draws
that node twice, as a result and as an open reference. Like the rows'
open or closed choices (Outline editor → Expansion is the reader's, per
tab), it is one tab's and never undone. Unlike them, it is not stored,
and it is dropped once the row's text no longer names the reference. A reference
opens only under a row of the outline's own tree. Under a projected row,
or a row inside one, Alt-click follows as a plain click does, so two
references that name each other cannot open into each other forever.
The same node in two places shares its open references, as a query's
results do (GAP [[01M411FPC839XBJJ873V1VYYYD]]). An opened reference
draws its target open: the target's row there joins the rows the reader
opened (`toggleReference`), so its fields and children show at once, and
each child rests closed. The reader may close it, which leaves the
reference open. It is the tab's alone too, and is opened again when the
reference is.

**Remove reference…** (⌘K, the node menu's make group) turns a reference
in the row's text back into plain text, as `mentionReading` reads it (DESIGN.md
→ Display text): its label, else the target's name. It is a step that lists the text's references, and
a pick turns every reference to that node in the text back, in one text
write that is one undo step (`setNodeText`, below). Both steps are offered
only on a row whose text names a node, and only on one row.

**Named gaps.** The reference node's own props — its target among them — are
not drawn by its row, since every field row is the target's; on a row that
already is a reference, _Turn into reference…_ reads _Change reference
target…_ and repoints it, with the same step and the same write. View filters, sort and
board grouping read a row's own props, so a reference inside a table or board
sorts and groups as an empty node. Enter at the end of an expanded reference
opens a sibling, where an expanded ordinary row opens its first child, because
`planSplit` reads the row's own children. There is no global ⌘K entry: a contextual
reference needs both a host row and a target, and the global palette has no
two-step for that.

### Trash

What is deleted on the page goes where [DESIGN.md → Removal](DESIGN.md#removal)
says: to Trash in a store that keeps it (`sys.f.trash.enabled`), else for good.
The page adds no rule of its own. It says which it is, and asks before what
cannot be taken back.

- **The words say what will happen.** Delete, in the node menu, reads _Move to
  Trash_ where deletes are kept, _Delete node_ where they are not or of a row
  that holds nothing to keep (`keepsNothing`, `@kb/model`), and _Delete for
  good_ on what is in Trash already. It is one command, so its keys do the
  same: Backspace or Delete on selected rows in Trash asks to delete them for
  good. What was done is said as
  ["A delete or a move can be taken back without a key"](#outline-editor-i1)
  has it: _Moved to Trash_, or _Deleted Colophon_ for a row that is kept
  nowhere, as an empty one never is (`deleteNodes`, `@kb/ui-sdk`). Rows in Trash
  selected beside others are left where they are. Every control that
  deletes a node, or restores one, calls the same two: `deleteOf` or
  `restoreOf` for its words, `deleteNodes` or `restoreNodes` for the write. So
  what it does can be undone and is said the same way, and none offers what a
  lock refuses: the node's menu, the end of a row in Trash, the bar over its
  page, an event's editor. In the editor only a delete that is final takes
  another press.
- **Deleting to Trash asks nothing**, since undo takes it back. **Deleting for
  good is asked first**, always, whoever on the page wants it
  (`BrowserHost.askPurge`). The question is the
  [review of an action](#settings) every approval has
  (`ActionReviewPoint`, for `node.purge`), over what the server answers of the
  nodes (`trash.list`, which `kb rm --purge` prints): one by its name with how
  many nodes it holds, several by how many nodes they are; then who still
  refers to them (_Still referred to by_); then the names of several (_Goes for
  good_); and what cannot go, with why (_Stays in Trash_), which the approval
  leaves out. A call an agent or a script makes is shown the same way and
  approved as it was made: where one of its nodes cannot go none does, so only
  those are named and nothing can be approved. Each list is five names and a
  count of the rest, so none puts the next out of sight. The keyboard opens on
  Cancel. While kb is away nothing is asked, and a toast says so: the question
  would open by itself later.
- **What is approved is what was shown.** The approval carries the server's
  `seen`, so one that finds something else in Trash by then deletes nothing. The
  question is then asked again, with what changed or has gone from Trash since
  first (_Changed since_), which is announced.
- **Nothing takes it back.** It is no step of the undo history, and the toast
  that says it is done has no Undo. A step from before, such as the move that put
  the node in Trash, can no longer be taken back, and says that what it changed
  is gone. The toast counts every node that went. A pane that showed one of them,
  whichever it is, goes to Trash.
- **Restore** (`node.restore`) puts a node back where it was, and says where that
  is, since the page it left does not show it. It is a node command beside Delete,
  on what is in Trash by itself: what is under it comes out with it, or alone by
  Move to…. Several go in one step, which one undo takes back, each after what
  it was under. One whose place is gone goes where a new node does, in the same
  step (`node.restore`'s `to`). Where what one was under is in Trash and was not
  asked for, nothing goes, and the toast that says so offers it as well
  (_Restore Colophon too_).

- **Trash is a page as any node's is**: `sys.trash`, opened in the table that
  is its default view (DESIGN.md → [What Trash is](DESIGN.md#what-trash-is)), with where each
  node was, since when, and who refers to it. Its rows are the outline's, so they
  are selected, walked, edited and opened as every table's are. Each ends in
  Restore and Delete for good ([row actions](#a-quiet-action-shows-and-presses-together),
  `TrashRowActions`): shown while the row is pointed at or has the focus, a finger's
  tap on it included, and Tab stops only at those of the row the keyboard is on. Once a row is gone the selection is on
  the one beside it.
- **What is in Trash keeps its place there.** A delete put it there and wrote
  down where it was, so no gesture makes a row in Trash or arranges one
  (`takesNewRows`, `@kb/ui-sdk`'s `lib/takes-rows.ts`, the one reading): it
  offers no add row, in any view, and no Indent or Outdent; Enter, `o`, a
  merge and a move past a sibling do nothing on a row there; a list pasted
  into one is its text. Tab and Shift+Tab are the page's on such a row, so
  Tab goes on from it to its Restore. What is under one of them is arranged
  there as anywhere, but never moved out a level into Trash, and a drag drops
  nothing among what is in Trash or under it but what is there already
  (`mayDropUnder`): the sidebar's row is the way in.
- **Its row in the sidebar** stands after the page's other places and before
  what is pinned, while deletes go to Trash, or while something is in it where
  they are final. Rows dragged onto it go there, first in it, as a delete puts
  them, with Trash on or off ([a drag](#outline-editor-i1), `dropPlaceProps`). A row dragged from Trash to an
  outline in another pane comes out of it where it is dropped. Both are moves, so
  undo and redo take them as any other. ⌘K goes there too, by _Go to Trash_
  (`sys.cmd.go-trash`), offered while the row is drawn.
- **A pane says it over the page** (`PaneTrash`), above the page's scroll, for
  whichever page shows the node: a canvas or a dashboard has it too. Over a node
  in Trash the bar reads _In Trash_, with Restore and Delete for good. A node
  that went there under another says with which, a link to it, and Restore takes
  that one out, by its name to a finger, which sees no tooltip; what is deleted
  for good is then chosen on its own page or by the node's menu, so the bar never
  offers to delete one node while it names another. Over Trash itself it holds _Empty Trash_, while anything is in it,
  which asks about all of it. The page stays open through a restore, and the bar goes.

### References to what is deleted

A reference is stored by id, so a node can be deleted while others still
point at it. Every surface that names what it points at shows that in one
way, struck through:

- **A node in Trash keeps its name and its ink**, with a small trash mark
  after it, whose tooltip says _In Trash_. It still opens, on the node where
  it is.
- **A node that is gone** reads as the last name the reference stores, in the
  muted ink; with no name stored, as the word "deleted", drawn the same.

An id is never shown, in the words, a tooltip or an accessible name, and
nothing is left out: a value, a tag or a pin that is there is drawn.

- **The state is `RefState`** (`@kb/model`'s `display-text.ts`): `live`,
  `trashed` or `gone`, asked of the graph by id (`refStateOf`) at the one
  place that reads it for a surface (`refStateIn`, a `TagBadge`'s, a pin's, a
  board column's, a graph node's cluster, `rowState` for a row that shows
  another node). A surface is handed the state, and tests it for `gone` where
  it would open the node; it never looks the node up to decide. The words are
  `refName`'s, or `mentionReading`'s for one written in text (DESIGN.md → Display text).
- **The look is one function**, `refStateLook` (`lib/ref-state.ts`). The
  inline tree draws a pill with it, and every surface that draws a name
  itself does so through `RefName`: a value, a tag's chip, a field's label (on
  a node and among a tag's own fields), a table or board heading, a pinned
  row, a query's slots, a view's filter, the field a References heading names,
  a chart's heading, an ontology's chips, a graph's legend. It sets
  `data-ref-state`, which `tokens.css` styles.
- **It is heard as well as seen.** After a name a screen reader is given
  ", In Trash" or ", deleted" as text (`.sr-only`, left out of a copy), and
  the pointer's tooltip says the same. It is text and not an `aria-label`,
  because a name inside a line, a button or a chip is part of what that
  says. The bare word needs neither.
- **One that is gone opens nothing.** A pill is no link, in its ink or its element (a
  `span`, never an `a`), so a click on it is a click on the text around it. A chip does not navigate; it is
  still taken off the node. A chip or a bullet takes no colour from a tag
  that is gone, which the workspace's palette does not hold (`tagColorOf`).
  A pinned row opens the Pinned list, where the pin can be removed.
- **A row or a card that shows the node wears the state on its words.** A
  contextual reference to a node in Trash, and a canvas card of one, show the
  node as they did, so its words are struck and marked while no one edits
  them. A pin is left out while its node is in Trash, and is back with it.
- **Painted surfaces say it with their own strike**, without the mark: the
  words tell the two apart. A canvas card stores no
  name, so one whose node is gone reads "deleted": `barePaint` (`@kb/canvas`) gives its words,
  their ink and the state, and the 2D stage, the 3D texture and the SVG
  export draw from it. A graph draws no node or edge for a target that is
  gone; a cluster of nodes that share one is labelled "deleted". Grouped by
  tag, a node is grouped by its first tag that is there, and by a deleted one
  only when it has no other.

`packages/app/ui/src/gone-reference.contract.test.tsx` holds each of these to
this with one check for each state. A surface that joins them joins it by a row of its own.
The canvas look contract holds the three painters.

### Lists in steps

A list the page works out, rather than one a person wrote and keeps open,
shows itself in steps, so opening a page costs what it shows and not what
the list holds (`RowsInSteps`, `rows-in-steps.tsx`): its first rows, then
"Show N more", which shows the next ones and says how many stay hidden.
The section's heading keeps the full count. How far a list is shown is the
reader's, held for as long as the page shows the node, and never stored. A
long list (a definition's instances) is as long on coming Back as it was
left, until the page is loaded again (`kept`).

| List                                      | First | Each "Show more" |
| ----------------------------------------- | ----- | ---------------- |
| References through one field              | 5     | 20               |
| The rows of a query that names no node    | 100   | 100              |
| Places that mention the node              | 5     | 10               |
| References in one place                   | 3     | 10               |
| A tag's instances, the nodes with a field | 50    | 50               |

### References

On a zoomed node, **References** answers what the node is connected to and
why: the other nodes with a `:node/mentions` edge to it, by the field that
points here, then those no field names, by place, then its **Unlinked
mentions**. It is drawn as the page's outline is drawn, with the same
lines, bullets, rhythm and type, and it discloses a step at a time, so a
node referenced from hundreds of places costs one line until the reader
asks for more (`references-section.tsx`).

- **Closed by default, one line.** Its heading is a section heading
  whose caret sits in the glyph column, where a row's bullet is, and says
  how many and by what: "References (26 · 25 as rule · 1 mention · 15
  unlinked)". It names the two relations with the most referrers and says
  how many others there are ("+2 more"). A referrer counts once in the
  total, however many parts it is in, and one part alone is the total. The
  whole line opens and closes it. Which parts are open is the reader's,
  held by the section for as long as the page shows the node, and never
  stored.
- **A line for each relation.** The nodes that point here through a field
  are one list, under a heading worded from this node's side: the field's
  inverse label when it names one ("influenced by"), else "as" and the
  field's name ("as rule", "as due"). The field is the one its carrier
  reads (`NodeIndex.referenceFields`: a ref value, a `[[id]]` token in a
  text value, a date for its day); a system field is scaffolding and names
  none. The relation with the most referrers is first
  (`groupByRelation`, `reference-groups.ts`). A referrer through two
  fields is in both lists. A tag that every row of a list carries is said
  once, as a chip in the heading, and the rows keep the tags they do not
  share. The newest edit is first, and a row filed under another node says
  which after its words ("in Gaps").
- **Mentioned in, by place.** Every other reference is under **Mentioned
  in**: a node whose own text names this one, and one that points here
  through a system field only (a canvas that places it, a tag that has the
  field, a query or a view's filter that names it). They are grouped by place: the parent, the node whose page shows
  the reference in context (`groupByPlace`). Each place is drawn as its own
  row, and its references are drawn under it one level in, so the list reads
  as that place's outline does. The place written in most recently comes
  first, and its references keep the place's own order. A reference at the
  top level has no place and stands at depth 0. The compact path above a
  place is drawn once, on one line that shortens its crumbs rather than
  wrap, and only where it differs from the path of the place before. Each
  crumb opens its node.
- **Not said twice.** A [contextual reference](#contextual-references-2026-08-27)
  to this node would read as the node itself, so the row that holds it is
  listed instead: its parent, or Home. One this node holds is among the
  page's own rows, and a node tagged with this one is among the page's
  tagged instances, so neither is listed here.
- **The first list is open** when the section opens: the first relation,
  else the mentions. The others are closed lines.
- **A few at a time.** A relation's rows are a [list in
  steps](#lists-in-steps), and so are the places, and the references in
  each place, whose "Show more" shows more of that place only. A place's
  bullet folds it as an outline row's bullet folds its children
  (`bulletClickIntent`: a click toggles, ⌘/Ctrl-click opens, Shift-click
  opens beside), and a folded place carries the halo. A click on a place's
  or a reference's words opens that node. By the keyboard the arrows reach
  the rows and fold them (Outline editor, "The rows under a page's rows").
- **A reference's own children** fold by its bullet in the same way. Open,
  they are the shown node's children that are visible in the current
  outline, drawn as ordinary rows one level further in; for a contextual
  reference, they are its target's children. The referrer stays in place.
- **Unlinked mentions wait behind their own line**, the last heading of
  the open section, always closed at first, and grouped and paged as the
  mentions are.
- **Open as query.** A relation's heading, and the heading of a
  definition's instances, offer **Open as query**: it saves the list as a
  query node under this node and opens it, so a table, a board, filters
  and sorting are every query's (`openAsQuery`). The query names its tag,
  field and node by id, answers the rows the list holds, and is named by
  what it asks: "#gap · rule is Abstraction before addition"
  (`listed-query.ts`).

A row's action, such as Link on an unlinked mention, is laid over the right
end of the row's words, before its tags, so it never covers a tag chip
(`NodeLinkRow`'s `action`; [A quiet action shows and presses
together](#a-quiet-action-shows-and-presses-together)). A heading's, such as
Open as query, stands at the right end of its line in a width of its own, so
a long heading wraps before it and none of its words are under it
(`SectionHeading`'s `action`).

**Unlinked mentions** finds a case-insensitive whole-word or phrase match
for the displayed title in plain-text segments.
The inline parser must read the replacement as a reference at that span.
Titles must have at least three characters.
The node, its ancestors and descendants, system and schema nodes, and
rows with a mention edge are excluded. **Link** replaces the
first matched span with an inline reference using the matched wording.
It is one text write and one undo step. The write requires the source text
the match was read from ([Conditional text edits](DESIGN.md#conditional-text-edits)),
which may be older than the page's.

An outline row draws no reference count. A count at the end of a row
sits in its text's flow, so every referenced row reads as a row with a
number after it, and a row's reading should be its words. How many
references a node has is said once, on its own page, in the References
heading. The outline family's former **hide reference counts** setting is
retired (`retires`), since there is no count to hide.

A mention is typed where it is read: with the graph
family's setting `graph.suggest-relations` on, a row that mentions a node
offers "Type this reference…" in its node menu. The graph contributes the
command and the palette step it opens (`PaletteStepPoint`, `graph-ui`
`type-reference.tsx`). The step lists each relation the row's mentions can
be typed as and are not yet, "field → node", by the one rule every relation
write reads (`relationFieldsFor`), and picking one types it through
`graph.relation.type` as the person's own gesture. A chip itself has no
menu; `kb relate`, the agent and the graph's "Link as…" type relations too.

### Field values: one slot grammar

A node's field values are drawn by one component on every surface —
`NodeField` (`outline-ui/src/fields-section.tsx`): the outline's field
rows, a table's cells and a card's fields are `FieldRow` chrome around the one
`FieldValueStack`, so none of them has its own loop of editors. Each value sits
in a **value slot** (`ValueSlot`, `outline-ui/src/value-slot.tsx`), and
**the slot owns every gesture**; a value's kind contributes only data. A kind
(`@kb/ui-sdk`'s `value-kind.ts`) is a row of data (`ValueKindSpec`: its
editor mode, how it reads as text and back, when it is blank, where it
points, how its values sit together), the glyph its field wears and the
surface that draws and edits its values. None of the surfaces has a click or
key handler of its own. A new type is one more kind, never a component
deciding its own clicks.

**Where the keyboard goes after an edit is the key's that ended it.** A key
that closes an editor (Enter, Escape, Tab, an arrow off the text) leaves
with the edit where it goes next, and the edit, once it lands, says how it
ended: kept, changed, or the value taken out (nothing typed into a new one,
or a typed one emptied). The key's destination holds in every case. Enter
and Escape stay on the value, or, when it was taken out, go where taking a
value out goes: its neighbour, else the row. Tab and the arrows go on from
it either way. An edit its editor ends itself, by a pick, a day pressed or
the picker's own Escape, stays on the value, and so does one whose text is
refused. An edit that ends because focus went elsewhere carries no
destination, so focus stays where it went. A line break (Shift+Enter) ends
nothing. A value taken off the page while it is being written, its node
deleted or its value set by another writer, ends no edit: a toast says so and
holds what was typed (`useHeldDraft`), but for a secret's, which is never
shown.

**A type's kind is a contribution.** `ui.value-kinds` is keyed by the
type's option node, a child of `sys.f.fieldType` (DESIGN.md → Field types).
The outline contributes the kinds of the eight built-in types
(`outlineValueKindsPlugin`: its rows in `value-kind.ts` and `value-views.ts`),
and one place resolves which kind a field's values sit in (`useSlotKind`,
`outline-ui/src/slot-kind.ts`): a field that names its own kind
(`sys.f.color`'s swatches) or parents its options (chips) is the outline's
own; any other field's values sit in the kind contributed for its type's
option, and a type a family declares with no kind contributed draws as the
built-in type it stores as (DESIGN.md → Field types). The slot, the stack and
the field's glyph all read it. The point holds every contribution to its
contract (`PointSpec.contract`: a type, a spec whose editor is one of the
five and whose `text`, `parse`, `isBlank` and `follow` are functions, a
layout, and a glyph and surface React draws), so a page half's malformed kind
is refused where it is contributed, its plugin with it, and never reaches a
slot: its type draws as the type it stores as. A surface is handed its
field whole as well as its value: `field.holder` is the node that holds the
field's values (the row's, a table row's, a card's; none for a query's
slot), so a kind whose value reads by its node's other fields reads them
from there, through the page's hooks, as every surface reads a node.

**The label column belongs to the field, not to its values.** The type glyph
is the field's own button (`FieldRow`, labelled "Configure field <name>"). A
field is a node and its page is where it is configured — its type, its
target, its values' kinds — so the glyph follows the field the way a bullet
follows its node: a plain click opens it, ⌘/Ctrl-click reveals it. A row that
stands for no field node (a preference) draws the glyph inert. `FieldRow` is
the row's anatomy, a primitive of `@kb/ui-sdk` that prefs renders too
(`PrefFieldRow`); it is handed its glyph. A field's glyph is its kind's
(`useSlotKind`), so the glyph and the editor come from one kind. A tag's own
page lists its fields with the same glyphs.

**A field wears its tag's colour.** A field that a tag of the node brings
draws its glyph in that tag's colour, on its row and on its chip in the
hidden fields line, so a node with fields from two tags shows which field
came with which chip. The tag is the one the node carries whose chain
templates the field first (`templateSourcesOf`, `@kb/model`): an ancestor's
field wears the colour of the chip that brought it, and a field two tags
bring wears the first's. The colour is the chip's (`TagBadge.color`: the
tag's `sys.f.color`, else its palette slot), inked as a chip's text is
(`fieldInkOn`, `lib/tag-color.ts`), so it holds the chip's contrast in every
design system (`lib/design-systems.test.ts`). A field no tag of the node
brings, one a kind brings (`sys.tag`, `sys.field`, which are no chip), and
a row with no field node keep the neutral glyph. Only the glyph takes the
colour: the name keeps the label's ink, so a row of fields still reads as
one column.

**Three verbs, the same on every kind.**

| Verb                                               | Mouse                                                                                                                                                                  | Keyboard                                                                                                                               |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| **Follow** (a ref's node, an option's page, a url) | plain click on a _pointer segment_ — a ref label, an option chip, a url's link, a `[[ref]]` pill in text — exactly as in node text; ⌘/Ctrl-click anywhere on the value | ⌘Enter, at rest or editing                                                                                                             |
| **Edit**                                           | plain click anywhere else in the slot; a caret lands where the click did                                                                                               | Enter or F2; a printable key opens it, typed over the value (a picker starts its query with it); Enter or Space alone flips a checkbox |
| **Add** (many-valued fields only)                  | the "+" after the last value, on hover or focus of the field                                                                                                           | Enter at the end of a typed value; the picker, which stays open; from anywhere on the row, Add value… in its ⌘K menu                   |

A press on the blank space beside a value is on that value: a typed one
opens with the caret at its end, a picked one opens its picker, and a checkbox
is only focused, since its box alone flips it; flipped, the value keeps the
keyboard. Blank space under a field's values is its last value's. A drag over
the words that ends there selects them (`pressBlank`).

**Where a field may not be written, its values are read and followed.** A
managed field at rest, a locked one and one of a node kb owns
(`useFieldWrite`, [Node-scoped commands](#node-scoped-commands-debug-fields-pin))
draw their values in the same slots, and the field says so to each
(`FieldHandle.readOnly`): a press lands on the value, a pointer segment and
⌘Enter follow it, and the arrows, Tab and Escape go on from it, but nothing
opens, flips or takes a value out, and an empty one asks for nothing. A key
that would have written stays in the slot, so the row behind does not act on
it. It holds on every surface, since they all draw the one slot: a table's
cell, a card, a field row, a description.

**Add value…** is the Add verb reached from the row's ⌘K menu, for a field
whose row is off screen or collapsed. It lists the fields the row draws as
rows and does what the picked field's "+" does (`FieldHandle.addValue`):
its picker for a picked kind, a new empty slot for a typed one, and the
slot itself for a field that holds one value or none. A closed row opens
first, and the landing waits for its fields to be drawn
(`landInFieldsOf`).

Following is one function for every pointer in kb (`lib/follow.ts`:
`routePointerClick`, the bullet rule `bulletClickIntent`, and `useFollow`,
which carries a follow out); a url's link is a real anchor, so the browser's
open, middle-click and context menu work. A date follows (⌘/Ctrl-click,
⌘Enter) to the node the page role `ui.date-target` answers for it
(DESIGN.md → [Provider roles](./DESIGN.md#provider-roles)): its day's
node with days on, made if need be ([Days](#days)), and nowhere without.

**Keys.** At rest (the slot focused, its editor closed, with the focus ring a
row has): Enter, F2, a click or the first character typed opens it, set or
empty, and the focus arriving never does. ↑/↓ move through the row's values and
out to the rows. Tab/Shift-Tab move through the values too, and past the last
or the first go on through the page as Tab does anywhere. Backspace or
Delete takes the value out; Escape hands the keyboard back to the row,
selected. While a caret editor is open: Enter commits (Shift+Enter is a line
break in text), Escape reverts and leaves the value focused, Tab
commits and moves on, by the same rule, an arrow off the text's first or last
line commits and takes the caret on to the next text (Two keymaps, one row;
words the value cannot keep stay under the caret, marked, to put right),
and Backspace in an emptied value takes it out and opens the one before. A picker and the date
editor keep their own keys, but for Tab: it closes a picker and goes on. The
chord tables are `outline-ui/src/value-slot-keymap.ts`.
The keyboard passes through the values: ↓ from a selected row lands on its
first value, ↓ from its last value goes to the next
row, ↑ comes back the same way (`enterFields`; the order is read off the DOM
by `outline-ui/src/value-slot-nav.ts`, never kept a second time). A row's
values are those of its fields section (`fieldsSectionProps`), which an
outline row's fields, a table row's cells and a card's fields each carry, so
the arrows pass through a table's and a board's rows as through the
outline's.

**Adding has no line of its own.** Enter at the end of a value of a
many-valued field commits it and opens the next value's slot; Enter on that
empty slot closes it. A typed value emptied is taken out, not kept blank.
Picked values are added in the picker. A one-valued field — and a checkbox,
which holds one value by its type (`cardinalityOf`) — offers no add.

**Hidden fields chips; pinned fields lead.** Which of a node's fields
are drawn, where, and in what order is the field nodes' to say (show and
pinned, DESIGN.md → [Data model](DESIGN.md#data-model--everything-is-a-node),
field display). `resolveVisibleProps` (`@kb/ui-sdk`) is the one answer
every surface's fields take. It lists the fields drawn, in the one order a
node's fields have (`fieldsInOrder`: its tags' in their templates' order, then
the others by id, pinned ones first), so no edit and no reload moves a field,
each with its **placement**: a row, a **chip** (shown _when filled_ and
empty, or _hidden_) or **tucked**.

The outline draws a node's chips as one line after its rows
(`FieldsSection`). Each chip is the field's type icon and its name, so a
hidden field's name shows without a click. It reads as a chip, not a row:
the secondary rows' muted small text (`text-meta`) on a subtle pill
(`rounded-md`, `--foreground` at 5%, 10% on hover), 20px tall and tighter
than a row's line. "+3", the count of the tucked ones, is the last pill. The line
stands on a field row's geometry: as tall as a field row, the first chip's
icon centred in the glyph column and its name where field labels start. On
a narrow pane it wraps onto more lines, and nothing in it changes size on
hover or focus, so the rows below never move.

The node's tucked fields are not chips. One trailing "+3" chip counts them, named "3 more fields". Its click, Enter or Space puts the tucked
fields in its place as chips, with the keyboard on the first. When a node
has only tucked fields, the line holds only their count.

A chip's click, Enter or Space opens its field: the field is drawn as a row
in its place among the rows, with the keyboard on its value, where typing
or Enter edits it as on any value. It lands at rest, not editing, so a
checkbox opened is not toggled by the opening. Show is not written; the
field is open only on this drawn row. Escape on the value while the field
is empty closes it back into the line, with the keyboard on its chip;
while editing, Escape first leaves the editor at rest, as it does on every
value. A field filled while open stays a row until the row is drawn again,
when show places it afresh.

The line is one stop in the values' keyboard path. ↑/↓ reach it as they
reach a value, and the keyboard lands on the chip it last stood on. ←/→
move between its chips, the count last, and stop at either end. Escape hands the
keyboard back to the row (`backToRow`). The line is a group named "Hidden
fields: " followed by its chips' names; each chip is a button named by its
field. The open fields and whether the tucked ones are shown are the drawn row's own
passing state, like whether a picker is open, and are written nowhere: what
a person would expect to keep, which fields hide, is the field nodes'. A
row whose only fields are chips or tucked is still expandable, since it has
a line to draw. Debug fields draw every field as a row, and no line.

**Per kind.**

- **text** is node text: it renders and edits through the same live preview
  (`readInlineInput`, `useRevealMarkup`), and a `[[id]]` token in it is a
  mention like one in node text (DESIGN.md → Refs, `nodeMentions`).
- **url** is a link at rest, labelled short (`urlLabel`), the full url its
  title (a web address without its scheme, any other link with it). Its form
  is `@kb/model`'s (`normalizeUrl`: an address a link may open, a bare host
  made https, anything else refused), and every surface parses
  input through the one `parseTypedValue`, which the write check agrees with.
- **number** reads and writes in the browser's locale
  (`outline-ui/src/number-format`), grouped at rest and ungrouped while edited.
- **date** is a local calendar day (`@kb/model` `local-date`), labelled near
  today (Today, Fri, Oct 12), edited in `DateEditor`: typed phrases
  (`parseDateInput`: tomorrow, next fri, in 2 weeks, oct 3) with a live
  preview, over a keyboard-first calendar. Its arrows are its own (↑/↓ a
  day, ⇧↑/⇧↓ a week, PageUp/PageDown a month); every other key is the
  slot's, as on any value: Enter sets the date and, at the end of a
  many-valued field's, opens the next value, Tab sets it and moves on,
  Escape leaves it. The calendar is part of the value being edited, not a
  popover over it, so it opens and closes with the edit: Escape puts the
  date back, and a press elsewhere keeps the one typed.
- **instant** shares the date editor. Type a phrase with a clock time
  (`tomorrow 15:00`) or pick the day and time, then confirm. The label
  shows both in the current time zone (Fri, Jan 15, 15:00). See
  [Field types](DESIGN.md#field-types) for clock changes and storage.
- **checkbox** is a checkbox, not a switch. kb draws one box
  (`CheckMark`), its edge an ink of 3:1, and the browser's is never shown: a
  setting that is on or off, in a dialog or a panel, is `@kb/ui-sdk`'s
  `Checkbox`, which draws the same box and is named and pressed by its
  label's words. A press anywhere in the square of a value's line toggles it,
  44px wide for a finger.
- **a colour** (`sys.f.color`) is a row of swatches, each a 24px button with
  its colour drawn smaller inside it, the first colour on the value column.
- **secret** is the reference to where a key lives (`env:NAME`,
  `keychain:<service>[/<account>]`), shown as a code chip under a key
  glyph. What the slot refuses is a key itself: `parseTypedValue` reads only
  a reference, as the write check does (DESIGN.md → A written value
  conforms). Refused input is never shown back, unlike every other type's:
  it rests as a mask with the reason, and the next edit starts from the
  stored reference, so a pasted key never stays on screen.
- **ref** is its target's row; the label follows, the rest of the row edits.
- **option** — a ref field that declares its values by parenting them
  (`declaresOptionSet`) — is a chip drawn in the tag chip's box, in the
  option's colour (`optionColorOf`); a field's chips wrap on one line.

**A paste of several lines.** Pasting several lines into a many-valued
field adds one value per line
(`value-paste`, the stack's paste): blank lines are dropped, each line is
read as the field reads a value typed (`spec.parse`), or for a picked field
names the target its picker offers by that exact name, made first, as the
create row makes one, where the field may make targets. The values go after
the field's own as one write of the page's, one undo step, and the keyboard
lands on the last. A paste with a line the field cannot read or name, or a
single line, is the editor's, as typing is.

**Option previews.** An option of a declared kind (DESIGN.md → Extension
families → Declared options) may be drawn with a live sample of what it
names: `OptionPreviewPoint` (`ui.option-previews`, `@kb/ui-sdk`) holds one
preview per kind (`{kind, sizes, Preview}`), and the field editor, for a
field it draws, asks the point by the field and a size
(`useOptionPreview(field, size)`), hands `Preview` the option's declared id
and the size, and draws what it returns. Every preview draws `chip`, the
small sample before the option's chip at rest and before its row in the
picker (`PickerList`'s `leadOf`, the one lead slot a row has, a glyph's
included). A kind whose options are best chosen by sight also draws
`card`, a sample large enough to choose by. The editor names no kind:
core's design-system plugin previews a design system with its swatch and,
at card size, a small page its sheet paints with what the theme brings
under it (its extension, the backdrop it pairs, its motion preset); and
a backdrop with its theme's swatch at chip size and, at card size, the
backdrop itself (`BackdropCard`, the kit's, the one card every gallery
of backdrops draws): its own renderer in the frame the head
draws (`BackdropFrame`), laid out at a side panel's width and scaled into
the card, looking at the band of it a head's picture is composed round (a
backdrop that faces a way, the line the head's content begins on, from
the side it faces; one with no direction, its top), at the direction in
force and the strength in force or one the gallery shows, hearing no owner, and
held still (`HoldStill`, Motion options), mounted once the card is on
screen, so a gallery costs what it shows. A graph theme would fill the
same slot. A preview draws nothing for a thing nobody
contributes now.

**Option galleries.** A one-valued option field whose kind previews at
`card` size is laid out as a gallery (`OptionGallery`, outline-ui): every
option at once, each a card of its preview under its label, the chosen one
checked and marked _in use_, in a radiogroup whose arrow keys move the
choice. Choosing a card is what picking that option in the field's picker
is (noted among the field's recent picks, then the one-valued field's
write), so the gallery is the field's picker shown open, not a second
picker. An option nobody contributes now is offered by its label alone,
as the picker offers it; choosing it is a choice that paints the default. The field editor decides it from the kind, wherever the
field is drawn (the Settings page, core's node in the outline), and no
surface asks for it: there is no layout prop to fork on. The gallery
loads the first time a field draws as one, so the page's first load does
not carry it; until then the field shows its picker. A many-valued
field, a field drawn value-only (a table cell) and a kind without a card
keep the chips and the picker.

Input a kind cannot read is never dropped: the slot keeps it, marked with the
reason, and the next edit starts from it.

**The one node picker.** Every "which node?" in the UI is one engine
(`lib/picker.ts`: candidates in, ranked rows out; `usePickerKeys`) and one
list (`components/picker-list.tsx`): the field picker (`FieldPicker`), the
text's triggers (`[[`, `@`, `#`, `>`), ⌘K's results, the node palette's
commands and every step of it (`PaletteStepPoint`; the outline's add-tag,
add-field, reference and move-to steps among them),
the ontology page's include/extends, the canvas's "add existing node" and the
tag page's add-field. A name matches a query when every word of the query is in
it, in any order, with case and accents ignored. The best match comes first: the
exact name, the same name with other accents, a name that starts with the query,
the query at a word's start, each of its words at a word's start, an id
match, then the words beside the name. An id match takes at least two
characters and searches the last dot-separated segment of an id; in a ULID,
which has no words, it takes six. An explicit prefix starting with `sys.`
searches the full system id. The words beside the name are the text a title
is not all of, such as a document's (`PickerCandidate.body`): it matches when
they and the name together hold every word at a word's start, and the row
then says under its name the line that answered, the words marked. A command
that takes the words typed (`takesQuery`) comes after what they name and
before the guesses, so it is what Enter runs when they name nothing. Guesses
rank last, best first: the query
inside a word (`tom` in "Custom fields"); each of its words, one of them inside
a word; its words more than a line apart (`WORDS_APART`), as a long note holds
those of most sentences; then, of three letters or more, the initials of words
that follow one another (`bav` in "Binary assets & VCS"), and letters close
together. In a picker that makes nodes, the row that creates the query comes
between the matches and the guesses, unless a name is the query exactly, so
Enter on a new name never picks a guess.
The list marks matched label letters. When a row would cut the match off, it
shows the name from a word just before the match, after an ellipsis. Two offered
rows with one name each note where the node is: its parent's name, else its
first tag. A node with no name is offered for an id match alone. The highlight
starts on the best match; the keys move it, and so does a mouse that moves over
a row, but not one at rest where a list opens or scrolls.
With an empty query an option set keeps its declared order. Other fields
offer the session's recent picks, then the most used. Uses are counted over the
person's nodes, never kb's own (`sys.*`), so what kb describes itself with does
not lead. Add tag (`#`) and Add field (`>`) do the same, counting the nodes
using each tag or field and remembering picks separately. A tag or field no
node of the person's uses appears by label match or explicit
system id search. The rows show a tag hash or the field's type glyph and
that count. The pickers that make a reference (`[[`, `@`, Turn into
reference…; `referenceCandidates`) offer the nodes referenced this session,
then Recent, but lead with neither the node being written in nor one it is
under. A node a picker leaves out (`PickerQuery.leaveOut`) keeps its name:
the picker does not offer to create another by it.
The field picker shows what the field holds checked; in a
many-valued field Enter toggles and it stays open,
Backspace on an empty query takes back the last value, and in a one-valued
field a pick replaces and closes. A value that would close a cycle through a field
that declares itself acyclic (a tag's `extends`; `closesCycleOf`) is shown,
noted "would cycle", and refused as an addition only: a value the field
already holds stays checked and can be taken back, however the cycle came to
be. No picker picks a disabled row, by click or by Enter. A node-palette
step may name an alternate pick (`PaletteStep.alternate`, its label): Alt+Enter,
or an Alt-click, picks the row that way, and the picker shows the key and
the label under its list. A field's create row
makes the query a node where the field's declaration says a target goes
(`refCreationOf`: an option under the field, a node with the field's target
tag, a top-level node) — never for a query-constrained field — and names
what it makes as the page names it: "Create option “x”", "Create tag “x”"
for a target that is a kind (`kindOfType`), "Create #person “x”" for one
that carries a tag; never a raw id. The list stands by its input, in view
([Everything that floats stays in view](#cross-surface-polish-i5)), and a cell
or a column never clips it.

**Triggers in the text.** Typing a trigger in a row's text opens that
picker at the caret, without leaving the text. The triggers are one table
on the text host (`TextTrigger`, `lib/text-triggers.ts`). Each row of it
says where a trigger opens, what it offers and what a pick does; the host
runs every row with the one picker engine and the one list. A pick
can replace what was typed for the trigger, the opener and its query, and
may then write, or consume what was typed (the row, for `>`) in writes of
its own and own the focus after them. A pick that replaces the
typed text writes the text it leaves and its own write as one write of the
page's (`PageWrites.together`: one `node.batch`, one undo step), so one
undo puts the row back as it was before the pick: the typed trigger back,
the reference or tag gone. ⌘Z in the row reaches it in its place among
the row's typing (`lib/text-history.ts`, a `page` step tied to the store's
undo entry), and ⌘⇧Z makes it again. A refused write leaves the text and
the caret as they were. What the server has to answer first (a date's day,
where captures go) is asked before anything is written. Meanwhile what is
typed stays, the picker takes no second pick, and a row the person leaves
gets the text but not the caret. A pick whose trigger is no longer in the
text by then, or whose row is gone, makes nothing.

- `[[` opens anywhere and offers every node but the row being typed in and
  the node whose text it shows. A pick inserts a reference, `[[id|label]]`.
  The create row makes a node by the query's name where captures go (today,
  with days on; `ui.capture-target`) and inserts a reference to it, so a
  reference never names a node the graph does not hold. When nothing answers
  where captures go, the text stays as typed and a toast says so.
- `@` opens at the start of the text or after a space, before a character
  that is not a space. When what follows reads as a date (`parseDateInput`,
  the grammar a date slot reads) and dates lead somewhere, that date is the
  first row, and what `[[` offers follows, less the row being typed in and
  every node it sits under. The create row is offered for a name of three
  words at most: `@` is typed in prose too, where Enter ends the line. A date
  leads somewhere when a provider other than core's is elected for
  `ui.date-target` (DESIGN.md →
  [Provider roles](./DESIGN.md#provider-roles)): with days on, the date's
  day. A pick inserts a reference as `[[`'s does, or one to the date's node,
  made if need be. As a row's whole text (`@` and the query, the caret at its
  end), on a row whose text is its own, a pick makes the row a reference row
  to that node instead, a new one included: the write Turn into reference…
  makes (`outline.add-ref`), and the text goes. The row is then selected, not
  edited, since its text is now the node it references, and Enter opens the
  next row, so a list of references is written as any list is.
- `#` opens at the start of the text or after a space, its query one word.
  It is the Add tag step (`outline.add-tag`): it offers the tags, and a new
  one by name, and a pick takes `#` and the query out of the text and tags
  the row.
- `>` makes an empty line a field of the node it is under, as Tana's
  does ("stand on an empty line, type `>`, give the field a name or pick
  one, Tab to its value"). It opens on a row whose whole text is `>` and a
  query, the caret at its end, when the row is an empty line: it holds
  nothing but that text (no child, no field, no tag) and is drawn under
  its own parent, a row or the page. Elsewhere `>` is text: a row with
  more in it, a row at the top of the forest, a reference, a projected
  row. It is the Add field step (`outline.add-field`) aimed at that
  parent: a pick takes the line away and adds the field to the parent, as
  Add field does from the menu, preserving any values the parent already
  holds for that field. One undo brings the empty line back and removes
  the field if the pick added it. The caret lands on the field's value
  where the parent's fields are drawn: under its row, or in the page head.
  If the conversion is refused, the typed text and caret stay on the line.
  A line another writer changed since refuses it, and so does a field that
  gained or lost its value.
  The field receives focus and the conversion enters undo history after
  server acceptance.
  To add a field to a node that has text, use Add field on that node
  (its menu, or the palette).
- `/` opens at the start of the text or after a space, its query one word,
  so `a/b` and an address are text. It offers the row's node menu, the
  commands, their icons and the order the node palette shows
  (`BrowserHost.nodeCommands`), matched by label. A pick consumes what was
  typed for it: `/` and the query go from the text as typing takes text away,
  then the command runs about the row through the page's write path
  (`PageWrites.together`), so the writes it answers are one undo step, and no
  undo brings the typed trigger back. Every node command answers the writes it
  makes (its run awaits them, never `void`s them), and makes them through the
  writes its context hands it (`CommandContext.writes`, the gesture's), so
  they join that step. A command that opens a picker step (Add tag, Move to…)
  opens it in the node palette, on the row. Once the write has landed and
  nothing else holds the focus, the row is edited where it is drawn then
  (under its new parent, after Indent), the caret where `/` was.

`[[` is every text host's, and a text value's editor runs it too: a pick
lays the reference into the value being edited, written when the edit is
kept (`useTextTriggers`, the one hook both surfaces take). A node its create
row makes is an undo step of its own there, made at the pick: Escape puts the
value back, and the node stays. `@`, `#`, `>`
and `/` are the outline's: its rows pass them to their text host beside
`[[`. A trigger with nothing to
offer is closed, so its keys stay the text's: `@` or `#` before a space, a
sentence that goes on after `@`, and `> ` starting a quote are typed as text. Its
list is a popover: Escape, or a press elsewhere, closes it and keeps the
text, until the query changes. The table is the text host's own, not a plugin point;
when a second family needs a trigger of its own, it becomes one.

**Named gaps.** A ref value's bullet follows on a plain click (a value's
bullet has no children of its own to expand) rather than expanding the
target's children inline under the field. The node
palette has no "Add value to …" command. `sys.f.color` keeps its always-open
swatch row. The PropValue union still carries the legacy `date` variant so old
stores decode (opening rewrites it).

### Page scope

A page can set a `PageScope` through `browserHost().graph.setScope`. Its
root is the page's home. The page supplies its path, the message shown
when a follow leaves the scope, and a resolver for members and warnings.
The shell runs it again on a new snapshot or query answer. The outline
projects `scopedWireOf` and the graph restricts its lens to those members.
The index, schema, backlinks and query engine still see the full graph.

The [ontologies family](./DESIGN.md#ontologies--a-lens-over-the-graph)
owns `/o` (list), `/o/<id>` (members), `/o/<id>/outline[/<zoom>]` and
`/o/<id>/graph`. The URL survives reload and browser history. Leaving a
scope returns to the outline where the page stood before it entered.
The route supplies the root tag and the picker other views can show.

**Scope filters content, never meaning.** A member's field and tag
definitions — field name, type, cardinality, show and pinned, option set, tag
name and template, the label of a ref value — are schema, and schema is
resolved against the whole graph whatever the scope. It is a type of its own:
`lib/schema.ts`'s `SchemaIndex`, which only `schemaOf` produces, and every
function that reads a definition takes one, so handing a schema reader the
projection (`NodeMap`) does not compile. A ref field's declared option set is
schema too, and its picker offers it whole; a ref field that declares no
targets is an open search, which is navigation, so it searches the outline as
shown. The ref editor decides both itself, from its field id and one
`FieldContext` (`fieldContextOf`: the schema, the outline and the index), in
`refSearchOf` (`lib/refs.ts`), so no surface computes an allowed set or can
forget to. The projection itself stays
members only, and resolves its rows' tag chips against the full snapshot.

**The sidebar is not in the scope.** Its sections list the whole graph:
Pinned, Canvases and Recent hold inside a scope what they hold outside it,
and the hint to pin a node shows only when nothing is pinned anywhere. A pin
that is no member leaves the scope as any navigation to a non-member does,
and a canvas is a page of its own, outside every scope. A pin whose node is
[in Trash](DESIGN.md#out-of-sight) has no row there and stays in the list, so
it is back when the node is.

**Scope never dead-ends.** Navigating to a non-member leaves the scope with a
toast rather than silently doing nothing, and the scope chip
(`⬡ Name · N members · Members/Outline/Graph · Exit`) always offers the exit.
On a narrow screen the count goes and the name is cut short; the views and
Exit are always whole.
Members whose real parent is a non-member hang off the ontology node itself, in
the order of their ids, so displayed depth inside a scope is _synthetic_ —
structural editing (Tab/Shift-Tab/move) still operates on the real graph. That
mismatch is a named follow-up, not a fixed contract.

**Graph under scope** is one additive `restrictTo?: Set<string>` on
`ExtractLensOptions`, intersected in `resolveNodeSet`; internal-edges-only falls
out of the existing endpoint check. Ontology and perspective are orthogonal —
the ontology picks _which nodes_, the perspective picks renderer/color-by/
cluster-by — and both pickers sit in the graph header.

Elsewhere: an **Ontologies** sidebar section, the `⬡` bullet kind, three
`sys.command` palette entries (new / enter / exit). The ⌘K palette stays
**global** on purpose — it is the escape hatch out of a scope.

### Graph (i2)

The graph is the CodeFlow-parity surface: every renderer is
`datalog query → {nodes, edges} → renderer`, and interaction happens _in place_
rather than by navigation.

- **Select-in-place.** A single click selects: the neighbourhood stays lit,
  non-neighbours dim to ~15% alpha, and an info card (label, tags,
  connections, Open/Focus) appears. The card counts the connections the store
  holds (`connectionCount`: the kinds a graph draws by default and the view's
  own, among the nodes the graph shows) and says when the view draws fewer:
  "26 connections · 1 drawn here". Background click and `Escape` clear. Double-click,
  `Enter`, ⌘/Ctrl-click and the card's Open button all navigate to the outline.
  Hover does the same lighting through `nodeReducer`/`edgeReducer` only — hover
  and selection never mutate graph data.
- **Animated camera.** `graph-camera.ts` owns `fitView`, `zoomIn`, `zoomOut`,
  `resetCamera`, `focusNode` — `--motion-duration-follow` on the one ease
  (`lib/timing.ts`). Toolbar buttons plus
  `+`/`=`, `−`, `0`, `f`, `/`. Camera state survives data updates and theme
  switches, and a module-level positions cache keyed by layout restores a
  perspective's layout when you return to it.
- **Worker layout.** `fa2-layout.ts` runs ForceAtlas2 in a web worker with a
  2.5s auto-settle (`SETTLE_TIMEOUT_MS`), falling back to a synchronous
  rAF-chunked loop by feature detection.
- **Dragging a node runs the layout live**, in 2D and 3D alike: one gesture,
  `NodeDrag` in `graph-ui/src/graph-drag.ts`, over a `DragLayout` port every layout
  implements. A press on a node suspends what else the pointer drives (the
  2D pan, the 3D orbit); past the pointer slop it is a drag, and a press
  that never passed it is a click (select, open) as before. While a node is
  held, a force layout pins it under the pointer and keeps running — 2D
  holds it as ForceAtlas2's `fixed`, 3D at d3's drag heat (alpha target
  0.3) — so its neighbours follow; the drop frees it, and the layout cools
  and stops (2D after an 800ms burst, 3D as alpha falls back to rest), so
  nothing draws after the settle. A placed layout (radial, hierarchical,
  grid, the cluster placement) only moves the held node. The dropped node is
  **not left pinned**: a graph view is a projection of the graph, and a pin
  would be view state with no node to live on and no gesture to undo it, and
  would bend the layout for good; the layout stays the truth, and a drag is
  a way to pull on it and watch what comes along. Where the pointer puts the
  node is the renderer's (`DragSurface`): sigma's camera inverted, its frame
  held at its extent during the drag so a node dragged outward does not
  rescale the view under the pointer; in 3D the camera holds still
  (`GraphCamera.hold`) and the node follows the pointer's ray on the plane
  through where it was grabbed, facing the eye (`force3d-drag.ts`). A 3D
  press is taken ahead of the orbit (a capture listener), the pressed node
  stays hovered so its neighbourhood stays lit, and the ambient turn waits
  while the pointer is on a node. `drag-layout.contract.test.ts` proves the
  port over every layout (2D force, placed, 3D force on the page and through
  its worker protocol), and the render suite drags through both force
  renderers' workers in a browser.
- **Tracing.** With a node selected, the card's "Trace to…" and then a
  second node, or a ⇧-click on it, trace from the selection: the page runs
  `@kb/graph`'s `traceOf` over the nodes drawn and the lens's edge kinds
  (DESIGN.md → [Trace and suggest](DESIGN.md#trace-and-suggest)), and the
  paths light in place (`traceIds`, in "What is lit is one rule" below)
  while everything else dims. The trace
  card takes the selection card's place and lists each path's hops as
  sentences, and "Save as perspective", which writes a graph view node whose
  lens names the trace. Where the graph draws no path the page looks past it
  (`traceHere`): along every relationship, through every node the graph
  shows. A way found there is said to be undrawn, with what the graph leaves
  out ("Not joined by what this graph draws. Joined by rule:") and "Draw
  it", which adds those kinds to the view's; "Nothing connects …" is said
  only of the whole graph. The trace is
  ephemeral, like search, and belongs to the perspective it was begun in;
  `Escape` and the card's ✕ end it. Trace mode is a renderer capability
  (`capabilities.trace`), which the 2D renderers declare; a saved trace
  draws in every renderer, because its node set is extraction's.
- **Link labels.** `lens.edge-labels` is a perspective setting, the toggle
  "Label links", enabled where the renderer declares it (2D). On, each link
  carries its relation's label as sigma's edge label: a typed relation by
  its field node's text, a mention or containment by its verb, read by the
  labels a trace's hops are worded with (`relationOfEdge`); a receding
  link's label recedes with it. Links are named after the nodes, along the
  link's middle, each only where its name lies on no other. 3D draws none
  yet (a recorded gap, beside its link weight).
- **Related, not connected.** With the graph family's setting
  `graph.suggest-relations` on, the selection card lists the drawn nodes
  `suggestOf` finds for the selection, over the kinds the card counts, so a
  node joined by a kind the view leaves out is not among them, each with its evidence and a
  "Link as…" picker of the ref fields that allow it (`relationFieldsFor`);
  picking one types the relation through `graph.relation.type` as the
  person's own gesture, so it never asks.
- **Search goes to a node.** The toolbar search (`/` opens it; `Escape`
  anywhere in it closes and forgets it, and so does `Escape` on the graph
  once no node is selected; a press on the graph leaves it, since the
  matches are there to be looked at) matches a node whose name holds the text, in any
  case: the name the pickers rank best first, then the best connected
  (`graph-ui/src/graph-search.ts`). `Enter` goes to the next match and
  `⇧Enter` to the previous, round the end. Going to one selects it as a
  click does (ring, name, neighbours, card), moves the camera to it where
  the renderer can, and leaves the keyboard in the box. The count says where
  that is: "10 matches", then "3 of 10"; "No match" of none, and nothing of
  an empty box. The first twelve matches are named in place. While a trace's
  end is still to be picked, going to a node does not pick it: the trace
  card names it and offers "Trace to this".
- **The chrome's top row** (`graph-canvas-frame.tsx`) holds the toolbar at
  its right end and the legend at its left; what does not fit beside the
  toolbar stands under it, so neither covers the other. A renderer that
  pans draws under both; one that cannot (the treemap) draws in the largest
  room they leave, below the legend or beside it (`graph-room.ts`, over the
  kit's `clearRooms`, as a canvas is framed), and takes the rest back when
  the legend is folded. In a
  compact frame (`compactStage`, see "The compact stage") an open search
  replaces the toolbar's buttons and takes the row's whole width, and the
  legend stands folded until a person opens it; the fold they chose holds
  however the frame is sized. With a coarse pointer the search has buttons to
  the next and the previous match. A button's key is in its tooltip and its
  `aria-keyshortcuts`, not in its name, and a coarse pointer is shown no
  key.
- **What is lit is one rule**, `graphEmphasisAlpha`, which every renderer
  asks. The tag legend isolates a colour bucket on click, and what it leaves
  out stays dimmed whatever else asks for it. Within it a node is lit by a
  search that matches it, by the selection's (or hover's) neighbourhood, or
  by a drawn trace's paths, so the node a search goes to brings its
  neighbours with it. Filters, search and selection are **ephemeral**: they
  never persist, while a renderer switch is a persisted prop write
  (`mutations.setLensRenderer`).
- **Directed, weighted edges.** A 2D edge is an arrow, straight or curved
  as the perspective's link style says (below); a curved pair of opposite
  links bows apart instead of overlapping. The edge projection (`@kb/graph`'s
  `collectEdges`) deduplicates
  parallel edges into a `weight` count, and stroke width scales as
  `√weight` (`linkWidth`, in the layout's units like the discs below) —
  repeated relationships read as thicker, single links are a hairline. (3D draws one-pixel links, so weight is not yet drawn there: a
  recorded gap.)
- **A 2D node is a disc in the layout's space.** Its radius is in the
  layout's own units, not in screen pixels (sigma's `itemSizesReference:
"positions"`), so a disc and the spacing around it scale together with
  the viewport and the zoom: a small window or a zoom out never makes the
  nodes grow over each other. `graph-discs.ts` owns the relation, once:
  the lens size maps to a radius bounded against the layout's spacing
  (`discRadius`); the discs are separated (`separateDiscs`) after every
  write that changes the graph's shape or any disc's radius, by one rule,
  `DiscSettle` — by the force layout when it settles if it is still
  moving, at once otherwise, so a new size encoding on a still layout
  settles too; a placed layout (radial, hierarchical, grid) sets
  neighbours at least their radii apart (`discSpacing`, so a ring, column
  or cell grows to hold them); and the cluster placement packs each group
  as a sunflower stepped by its members' radii, so a hub's leaves ring it
  clear before any separation runs, and sets the groups on a ring just
  wide enough that every two of them stand their widths apart (two groups
  are one chord across it). `separateDiscs` is a bounded pass of
  noverlap, not a solver that always converges: from a badly overlapping
  start it can stop short, which is why every layout places its discs
  clear first and leaves it only the remainder. `graph-discs.test.ts` proves it after
  settle on the fixture graph and on a dense graph of hubs and leaves, in
  every 2D layout, for two and three unequal cluster groups before and
  after separation, and after a size change on a still one: no two discs
  overlap beyond a hair, and the
  largest radius stays under its stated bound. A force layout of fewer than
  60 nodes is spread wider than its discs ask (`roominess` in
  `fa2-layout.ts`, at most twice), so a small graph fills its frame with long links and its
  names have room round it. The camera frames at least
  a stated stretch of the layout (`sigma-frame.ts`), so a graph of one node
  is a dot with its name, not a disc filling the view.
- **Honest empty and large states.** Zero matches renders guidance rather than
  a blank canvas; invalid EDN surfaces an amber warning chip (`queryError` on
  the lens); a capped lens reports "N of M nodes" in the
  header's node count, whose tooltip says which ones it keeps (the rule:
  DESIGN.md → Kinds, roles and options → View nodes), beside an "edit
  max-nodes" jump to the perspective node, so the report stays in flow and
  never covers canvas chrome. Above
  `LARGE_GRAPH_THRESHOLD` = 1500 nodes the renderer degrades deliberately:
  `hideEdgesOnMove`, label threshold 12 (from 7), label density 0.5 (from 0.8).
- Cluster renderer: padded hulls with member-count labels, top-15 cluster cap,
  drag with live hull redraw, hull-click isolation. Tree renderer: pointer
  pan/zoom plus Fit / Collapse-all / Expand-all. A small forest (60 nodes
  or fewer) opens whole, a larger one two levels deep (deeper branches
  start folded); the fold belongs to the view (perspective, query, focus, sys
  switch, ontology), so a new view folds afresh while a store update keeps
  the user's fold and folds only the nodes it adds, each root's subtree runs left to
  right, and a forest of many roots is packed into columns in root order,
  as many as bring the packed shape nearest the frame's (`tree-layout.ts`),
  so a hundred roots fill the frame instead of one sliver.

#### Look and motion

The graph views apply the [Lab principles](#lab-principles); this says only
where each one lives. Everything below reads the tokens through
`useAppearance()`, so every contributed design system in both variants
looks like itself (P5).

- **One renderer contract.** Every renderer view the graph plugin provides
  promises the same things, and `renderer-contract.test.tsx` proves them over
  each one, drawn through a slot inside a graph frame as the page draws it:
  another renderer taking the frame leaves nothing of
  it behind; a renderer that copies token values out (a canvas, a GPU
  palette) reads them again when the appearance changes, while a DOM
  renderer paints live `var()`s and copies none; with a node selected, a
  hover never moves the focus — the one rule, `graphFocus` in
  `graph-ui/src/graph-interaction.ts`, which every renderer asks. The suite's table
  must list exactly the provided renderer views, so a new renderer joins it; the 2D
  renderers need WebGL, and their rows wait on a named gap.
- **Emphasis eases, in every renderer.** What should be lit is one
  definition (`graph-interaction`, `graph-dim`); how it gets there is one
  mechanism, `graph-ui/src/graph-fade.ts` (`EmphasisFade`): a hover's neighbourhood
  fades in over `--motion-duration-quick` and back out the same way, and
  a node in focus swells a little. 2D does it through `sigma-emphasis.ts`,
  which owns sigma's reducers; 3D through `force3d-emphasis.ts`. In 3D what
  is dimmed also stands behind everything that is present, a node or a link
  (`standingDepth`), so nothing faded covers the node pointed at, and the
  pointer passes it by. Sigma blends
  `ONE, ONE_MINUS_SRC_ALPHA`, so its colours are premultiplied
  (`premultipliedGraphColor`) — a straight-alpha colour drew faint links and
  dimmed nodes at full brightness.
- **A link at rest is one token**, `--graph-edge` (colour and alpha
  together, set per design system and variant), read by the 2D edges, the
  tree's links and the 3D links alike.
- **2D (force, cluster).** Arrow edges in the link style's shape; every node ringed in the
  ground colour (`@sigma/node-border`), in the ink when in focus (the
  bullet theme draws bullets instead, below); labels in the theme's label
  style over a halo of the ground (the default's is soft), their colours
  read once per appearance. A
  name stands beside its node on the side away from the middle of the
  picture, over or under it where the node is well above or below that
  middle, else on its other sides, wherever it covers the fewest nodes. It
  never lies on another label, on a node at least as well connected, or
  close over or under a better connected one, where it would read as that
  node's name; a hub ringed by its leaves is named over a leaf. Of two places
  as clear it takes the one that shows all of it, not the one the frame's
  edge cuts it at, and a name with no place is set half as long before it is
  left out. A node panned out of the frame has no name. So a neighbourhood
  small enough to have its links named has most of its nodes named, and
  crowded clusters thin their own labels. Under 400 nodes, each part of the
  picture asks for more names the fewer nodes the graph has, and at the
  `low` label density for one at most; past 400, label density falls with the
  square root of the node count. Labels are
  placed in one priority, stated once in `graph-ui/src/graph-label-layout.ts`
  (`byLabelPriority`) and used by 2D, cluster and 3D alike: the node in
  focus, then the matches a search names, then the best-connected, then by
  id — so a hub is labelled before the leaves around it, whatever order the
  renderer asks in. A search's match may be named over any node but itself. A cluster's
  title takes its place in the same layout before any node label, so titles
  never pile on each other or on labels, and labels come in only once the
  nodes they name have arrived — one threshold, `labelArrived` in
  `graph-ui/src/graph-arrival.ts`, for 2D and 3D alike. A new
  graph arrives from its hubs, in 2D and 3D alike (`graph-ui/src/graph-arrival.ts`):
  the best-connected nodes first, their neighbours one `--motion-stagger`
  per hop outward, each growing in over `--motion-duration-reveal`, so the
  whole graph has settled in 300–400ms while the layout settles (P2, M3). Cluster hulls
  are soft regions — a faint fill and a glow for an edge, in the cluster's
  colour — and the hull under the pointer comes forward.
- **Tree and treemap.** A layout change (collapse, expand, resize, a new
  encoding) glides on `--motion-duration-follow`; hover and emphasis fade on
  the quick duration; an arriving element fades in. One class,
  `.kb-graph-move` in `motion.css`, and a tree link's path (`d`) moves with
  its nodes. A tree hover lights its neighbourhood like a selection does.
  A tree's link leaves its parent at the end of the name, so no link runs
  through a word. A treemap's tile is drawn exactly as large as its share.
- **Hover.** A hovered node's name and connections stand in a card beside
  its disc, clear of it, on the side with more room (`hoverCardPlace`), in 2D
  and in 3D; the card moves with the node, not with the pointer.
- **A graph that cannot draw** says so where its picture would be, as an
  empty one does (`GraphCanvasError`, drawn by `WorkspaceState`), and offers
  to try again. Where the browser gives no GPU, the scene kit says that, for
  every 3D scene.
- **3D** is drawn on the scene kit (`@kb/scene`, see [The lab](#the-lab)):
  the same WebGPU + TSL stage, post chain, palette uniforms, frame loop and
  reveal as the studies (T1, P4) — `force3d-scene.ts` owns no renderer.
  Nodes are one instanced draw with the rig baked into the material; only
  the focused, hovered, searched-for and best-connected nodes glow past 1,
  so only they bloom (L2). Degree sets a quiet hierarchy: the top 3% of
  nodes by degree glow and stand a little larger, the next 10% are only a
  little brighter, the rest stay matte. Which light may cross 1 is
  enforced in the shader, not assumed of the palette: a node can carry any
  stored colour (a tag colour, a `sys.f.color` taken verbatim, any swatch
  hex), so its rest is capped at white, and the rising tier's and a focus's
  neighbours' light is a _lift_ the shader caps at each fragment's own
  headroom under white; only a _glow_ (focus, hover, a search match, a hub)
  may pass it. That is on a dark ground. Emphasis always moves a node away
  from the ground it stands on, so on a light one, where more light would
  sink it into the page, the same amount deepens it toward the ink, and
  nothing blooms. The light is written once (`shadeNode` in
  `force3d-light.ts`) over the scene kit's shading arithmetic, run as TSL
  nodes by the material and as numbers by `force3d-light.test.ts`, which checks
  it over the unit cube's corners, every pure channel and a seeded spread of
  colours, under every design system's ink in both variants. The scene's dress is its theme's (below); in the default theme, range fog follows the camera's distance, a
  restrained starfield stands at infinity, the backdrop is the page's own
  surface — the card at the focal point, falling to the background on a dark
  ground and to the muted surface on a light one, under a fine grain, so a
  light stage has a ground (P5) — and dither breaks banding (L3, L4); there is no tone mapping, so
  the tokens are reproduced exactly and the canvas meets the page. Links
  brighten from source to target, and particles run along the focused
  node's links only (M4). Select flies the camera to the node on critically
  damped springs (`force3d-flight.ts`, M1, M5), backing off until the
  node's whole 1-hop neighbourhood fits with margin; fit, zoom and search jumps
  fly the same way, and the camera follows the layout until the user takes
  it. The layout is d3-force-3d in a worker (`force3d-layout.ts`), with a
  faint pull to the centre so orphans do not shrink the frame. Frames are
  drawn only while something moves, the device pixel ratio is clamped to 2,
  a hidden tab draws nothing, and a renderer switch or unmount disposes the
  scene, its worker and its listeners (`force3d-graph.lifecycle.test.tsx`).
- **Graph themes** are data, and a declared kind (DESIGN.md → Extension
  families → Declared options): the graph family owns `lens.theme`'s kind
  (`GRAPH_THEME_OPTIONS`, `@kb/graph` `themes.ts`), a family lists its
  themes' keys on its declaration, and the seed fold derives each one's
  option node under the field (`sys.graph.theme.<id>`; the graph's own
  have no family part). A perspective's `lens.theme` is a ref to one,
  picked in the settings panel from the contributed themes. Each theme is
  contributed to the graph's theme point (`GraphThemePoint`, `graph.themes`,
  in `@kb/graph-ui`) under its key; the graph family's own six come from
  `graphThemesPlugin`, which its page entry loads. The lens reads any
  declared id; the page draws the contributed theme it names
  (`shownGraphTheme`, by `chosenDeclared`), and one nobody contributes now
  draws the default, matte. Each renderer is handed the theme itself,
  resolved once where the lens reaches it. `graph-theme-point.contract.test.ts`
  holds every contributed theme, a test plugin's included, to being
  declared, seeded, labelled and chosen, and the fallback to the default.
  A theme is a whole scene, not a material: `graph-themes.ts` states each
  of the family's own once, as one record in two parts. The parts any renderer draws — what a node is drawn as (its
  `form`), how links take their colour and gradient, and the label's
  face, weight, case, halo and placement — are the theme's, and each
  renderer realises them in its own terms; the label is painted by one
  canvas painter wherever it is drawn (`graph-ui/src/graph-label-paint.ts`), and a
  bullet from one GPU form (`graph-ui/src/bullet-gpu.ts`). The 3D scene's dress —
  which tokens fill the ground and its edge, the backdrop's pool, warmth
  and haze, the fog, the starfield, the grain, the bloom (and so whether
  any light may cross white at all) and the node surface — is its
  `scene`, which only the 3D graph has. The 2D graphs (force and
  cluster) wear the theme too, through the same record: a solid form is
  drawn as the node's disc and the bullet form as the outline's bullet
  (below); labels are set in the theme's face, weight and case under its
  halo, still placed by the 2D label layout (beside first), so `placement`
  is the 3D label's anchor; links take the tone's strength and accent lean
  (`restingLink`, the one reading both renderers draw links from) but not
  its gradient, since a sigma link is one colour. What the themes are, and
  why, is below. Switching one redraws what it shapes
  in place: the palette eases across like a theme change, the stage's
  knobs move, the nodes and labels are redrawn; nothing moves, lays out or
  arrives again, and the link layer's motion is carried on.
  Every theme's node light runs through the one `shadeNode`: its surface,
  then the shared rest cap, lift cap and glow. A theme without bloom turns
  its glow into lift, so no fragment of it passes white, and its stage's
  bloom is zero. `force3d-light.test.ts` proves the bloom rule over every
  theme, every storable colour and every design system in both variants,
  on the ground that theme stands on: at rest and under any lift nothing
  passes white, a blooming theme's hubs do on a dark ground, and a theme
  without bloom, or any theme on a light one, never does; and an emphasised
  node of any tag colour stands further off its ground than at rest. A
  surface must grow with the key and depend on the view only through the rim —
  what lets that proof find each sphere's brightest fragment ring by ring. Each form states where its fragments stand in
  (key, rim) — a sphere's rings, a cube's whole square (a face may meet
  the key squarely while its edge line is drawn), a bullet's one flat
  fragment — so the proof runs over what that theme's nodes can show. The scene contract and the renderer contract run
  the 3D graph in every contributed theme.
- **The themes.** Each reads only the design system's tokens (L1), so it
  looks like itself in kb, paper and terminal, light and dark (P5):
  - _Matte_ (the default) — the studio: the card's colour pooled at the
    focal point over the page, fine stars, range fog, a soft key and an
    ink rim, links brightening source to target, labels in the graph face
    on a soft halo of the ground. The quiet look the others are measured
    against.
  - _Cel_ — ink on paper: a flat ground with no pool, stars or fog, the key
    in three hard bands under a heavy ink outline, links drawn as even ink
    strokes, bold labels on a ruled plate of the ground. No bloom: a graphic
    print does not glow; focus reads through the outline and the swell.
  - _Fresnel_ — the night instrument: a pool falling away to the frame
    under a still haze, more and brighter stars, a quiet body under a
    bright grazing rim, links leaning toward the accent, labels in the
    monospace face, upper case and tracked, and the strongest bloom.
  - _Glass_ — the aquarium: a faint warm pool of the accent and a soft
    haze, fog that starts close so depth reads, no stars; the ground seen
    through a tinted bead with a tight glint and a thin ink edge, faint
    links, and light labels on a frosted chip.
  - _Bullet_ — the outline, in space. Every node is drawn as the outline
    draws its bullet, from the same definition: `lib/bullet-mode.ts` owns a
    bullet's appearance (kind, shape, glyph, halo, dot, ring, their paints
    and their geometry — box, dot, halo and ring sizes, the ring's stroke
    and dashes, the magnifier's lens and handle), and the outline's
    `Bullet` and the graph's GPU form of it (`graph-ui/src/bullet-gpu.ts`) both
    read that record, so a change to the bullet changes both. A graph
    node's appearance is `outlineBulletAppearance` of the same outline node
    the editor renders — its kind, its children, its collapsed state, its
    tag colours through `tagPalette`. A bullet is drawn analytically: the
    shape is a handful of uniforms (`BULLET_UNIFORMS`: the ring, the
    magnifier, the glyph box, in px of the box), each node carries its
    mark, its halo and dot radii and where its colours sit in a small
    colour table (`BulletTable`: one row per distinct bullet — the page's
    ground and ink, the ring, then every tag's wedge of the halo and dot),
    and each fragment measures its signed distance to the marks and
    antialiases it over one screen pixel, laying the halo, ring, dot and
    ink over the ground in the outline's order. So a bullet is as sharp
    zoomed in as the outline's is, and nothing is painted per frame: the
    table is painted again only when some bullet or the page changes. The
    kind glyphs (# ⌗ ⚙ ▣ ◇ ⬡) are type, not geometry: they are set once in
    the UI face and read back as a signed distance field
    (`BulletGlyphs`, one cell per glyph, shared by every renderer for the
    session), which the same antialiasing draws, set again only when the
    face or its size changes or it finishes loading. A multi-channel field
    would keep a glyph's corners sharper under extreme zoom, but needs the
    glyph's outline, which a canvas does not give; a raster re-set to the
    zoom would be per-frame work. Each 3D node is one camera-facing
    sprite, one draw; the scene stays orbitable 3D. The ground is
    the page's plain background, the light is flat (the surface is the
    laid colour), there is no bloom, fog, stars or grain, links are even
    lines of `--graph-edge`, and labels sit right of their bullet in the UI
    face, as a row's text does. A bullet carries no lift or glow, so at rest
    each one looks as the outline's does whatever its degree; focus swells
    it, and a dimmed node sinks into the ground. Its halo spans twice the
    sphere the node would be in another theme, so its small dot reads, and
    it is picked, framed and labelled by as far as it shows
    (`bulletExtent`: its halo when it has one, else its dot or glyph). In
    2D the same GPU form is drawn by a sigma node program
    (`sigma-bullets.ts`, one instanced quad per node), and a bullet
    stands exactly as far as its disc — its halo, else its dot or glyph —
    so the disc rules above (separation, picking, label clearance) hold
    unchanged and a plain leaf is the disc it always was; a dimmed bullet
    fades as a disc does.
  - _Cube_ — the model on the bench. Every node is a cube of its colour
    (`SOLIDS` in `force3d-nodes.ts`: the solid layer is one instanced
    draw whatever the solid, and a theme's `form` picks it), holding the
    volume of the sphere it replaces, so it is picked, framed and
    labelled by the same radius and sizes compare across themes. Every
    cube is set once in the isometric attitude, a corner toward the
    default eye, so three faces show and each takes the key differently;
    it does not turn, because a moving cube would keep the stage drawing
    and one shared attitude lets light, not angle, carry the hierarchy.
    Its rim is a face's grazing rim or a thin line along each edge, so the
    matte surface draws the silhouette and every edge in the ink. The
    card's pool under a faint warm haze, range fog, a few stars on dark,
    a restrained bloom, even links, labels in a firmer weight of the
    graph face. In 2D a cube is the node's disc.
- **Link styles** are one choice for both renderers: a perspective's
  `lens.link-style` is one of its option nodes — _straight_ (the default),
  _curved_, _flow_ — and `graph-link-styles.ts` states what each one means
  as two parts, its shape (straight or curved) and its motion (still, or
  dashes drifting source to target, one passing in the ambient period,
  still under reduced motion). Flow is drawn on curves. The renderers that
  draw the graph's links (2D, cluster and 3D; the tree draws its own
  elbows) read the shape; only the 3D graph can move a dash, so the 2D
  graphs draw flow as its shape, still, and the settings panel says so.
  Switching one redraws only the links (and the particles, which follow the
  curve), in place and carrying their motion.
- **Reduced motion (M7)** everywhere: fades and flights cut, the 3D layout
  settles unseen, posts once and is framed where it rests (each move of a
  node drag posts once too, the layout at rest around where the node now
  stands), particles and the ambient turn stop, and
  the DOM renderers' transitions are flattened by the global rule.

Not shipped, named: the settings popover (the FA2 live-layout API is wired but
has no UI), a committed perf fixture, picker keyboard nav, weight-scaled 3D
links.

### Canvas (i3)

The canvas is a thinking surface (draw.io lineage), and this wave made direct
manipulation feel professional rather than merely functional.

- **Selection is a set.** `canvas-ui/src/canvas-selection.ts` owns one
  `CanvasSelection { nodeIds, edgeIds }` with single / Shift-toggle /
  rubber-band marquee / `Cmd+A`. Dragging any card in a multi-selection
  translates all of them. Delete/Backspace removes every selected node and edge
  with cascade edge removal — and deleting a kb-node _card_ never touches the
  underlying graph node.
- **The clipboard.** ⌘C writes the selection, with its members and the
  edges among them, as a canvas document. A paste is the browser's paste
  event — ⌘V is left to the browser, as every ⌘ chord without a canvas
  command is (a tool is a plain key) — so it carries what the clipboard
  holds with no permission asked: image files become pictures at the
  pointer, and otherwise its text becomes what it reads as
  (`canvas-paste.ts`): a canvas document with items in it becomes them, 24
  units from where they were, selected; SVG markup becomes a picture, an
  `.svg` file on the pictures' path, which `asset.upload` keeps sanitised
  and the canvas shows as an image, never as markup in the page; and any
  other words become a text card centred at the pointer, selected. A field
  keeps its own paste, and a modal transform takes none.
  ⌘X is ⌘C and then, once the clipboard holds the copy, the Delete of what
  was cut, written as the delete's one undo step; a copy the browser
  refuses deletes nothing.
- **Pictures** (plan 2026-10-02, step 7). An image is a `file` item showing
  an asset (DESIGN.md → Canvas documents): the image preset over the one
  item record, so it moves, turns, lifts, extrudes and belongs to frames as
  every item does. It comes in three ways, each stored through the host's
  one upload (`uploadAsset`, which is `asset.upload`, as a note's media is)
  and placed in one write, selected (`canvas-media.ts`): pasted, at the
  pointer; dropped on either projection, on the floor where it was let go
  as the showing camera sees it; or chosen with the image tool, whose file
  chooser places at the header's placement point (a tool placed with
  something chosen first, as the card is with its node: `pickTool`). It
  lands centred, at its own aspect, its longer side at most 320, never
  larger than itself. The 2D face is an `<img>` from the asset route
  (`assetSrcUrl`), covering its card inside the card's outline and rounded
  with it (`pictureBox`); the 3D face paints the same picture
  into its texture (`canvas-face-pictures.ts`: one load per source, its
  faces worked out and painted again when it settles, a source no face shows
  let go). A missing asset says so in both, as soon as it is known
  (`bareWords`); assets are backup-owned and never
  committed.
- **Undo/redo.** `canvas-ui/src/canvas-history.ts` is an immutable ring buffer
  (`UNDO_DEPTH`, the one depth every undo ring shares, 200 steps) with reference-equality skip; `Cmd+Z` /
  `Cmd+Shift+Z` / `Cmd+Y`. A step holds one edit made on this page, and takes
  back or makes again that edit alone: what another writer did to the canvas
  since stays, and is no step (DESIGN.md → Canvas documents → Two writers).
  A step is written as an edit is: it waits while kb is away, and one kb
  refuses is told and held as any write is (Replica sync → Push lane). How the
  canvas is looked at is its view node's camera, not the document's
  (DESIGN.md → Canvas documents → Camera), so no step ever holds it.
- **Direct-manipulation invariants.** A pointer slop by the kind of pointer
  that pressed (`POINTER_SLOPS` in `lib/pointer-slop.ts`: 4px for a mouse or
  a pen, 8px for a finger, Android's touch slop; the one table the scene
  kit's taps and a graph node's drag read too, each by its press's
  `pointerType`) kills hair-trigger moves and keeps a finger's tap a tap, pointer capture on card drags and resize handles survives a fast drag,
  four corner resize handles clamp at 80×40 (`Shift` locks aspect ratio) and
  resize a turned card along its own sides, tldraw's rotate handle on a
  stem above a selected card turns the selection about its centre
  (`turn/start`, a transform drag in the pointer reducer), and
  arrow keys nudge 1px / 10px with `Shift`.
- **Snap guides and fit.** Alignment snapping is magnetic within 5px
  (`SNAP_TOL`, `@kb/canvas` `snap.ts`, which an agent's placements snap by too), one rule on all three axes: a move
  across the floor snaps on x and y and draws dashed guide lines, and an
  Alt-lift in 3D snaps to the bases and tops of other items (no line is
  drawn up the z axis). An item being drawn out snaps the two points it is
  drawn between to the edges and centres of other items, with the same
  guides (`snapCanvasPoint`); `Shift`, which already says where the end goes,
  takes the place of it; and an arrow drawn from an item starts where that
  item was pressed. Snapping never decides whether a drag draws or places its
  preset: one too short to draw is not snapped, and two points that would
  snap too close to draw stay where the pointer had them. The same module owns **surface snap**: an item
  carried across the floor stands on the top of the highest solid its
  centre comes over (its footprint, not its box), and one taken off a pile
  comes down to the floor; an item raised off every solid keeps its
  height. It owns **angle snap** too: a turn, from any handle, goes in 15°
  steps about its own axis (`snapTurn`). And it owns the **grid**
  (`GRID_STEP`, 20 units: the dot grid both projections draw). A transform
  is snapped one of two ways by what made it: a carry across the floor
  plan (a drag, an unconstrained grab) aligns and stands on surfaces
  (`snapCarry`); every other one — a constrained or Alt grab, a rotate, a
  scale, an extrude, any gizmo handle — snaps precisely (`snapPrecise`): its
  move aligns on each canvas axis it runs along within the tolerance and
  otherwise steps by the grid from where it began (Blender's increment
  snap), along a local axis too; its stretch lands the selection's extent
  on grid multiples (alike every way for a uniform scale; a size under one
  step is left as it is, so a small item still scales); its extrude lands
  the lead item's depth on one. Steps round halves away from zero, either
  way. Holding ⌘ or Ctrl suspends every
  snap, and a typed value is never snapped.
  Zoom range is 0.1–3.0 (`MIN_ZOOM`/`MAX_ZOOM`).
  A pinch, or the wheel with ⌘ or Ctrl, zooms about the cursor in either
  projection by as much as the event says (`wheelZoomFactor`: a percent a
  pixel, at most a tenth an event), as tldraw's does, so a trackpad's stream
  of small deltas zooms as gently as the fingers move; each event starts
  from the camera the one before left, not from the last frame drawn.
  Both stages hear the wheel themselves, not passively, so the zoom is the
  canvas's alone and the page around it (bb's) does not zoom too.
- **A frame is clear of the chrome.** `Shift+1` frames everything, and every
  other framing (the selection, a frame gone to or presented, a link's item,
  a face being edited, an agent's look) is the same `fitView`: the items as
  large as they can be, never past 1:1, 40px from the stage's edges and 16px
  from what stands over it, as near the stage's middle as that leaves. What
  stands over it is what is marked so (`STAGE_CHROME`: the tools, the dock's
  head and panels, the bars), measured when the frame is asked for, and the
  rooms clear of it are the kit's one answer (`clearRooms`,
  `lib/stage-room.ts`), which the graph's treemap reads too. Where
  that leaves room for less than half the size, the whole stage is used. A
  picture an agent takes has nothing over it, and is framed in all of it. A
  canvas opens at 1:1 with its corner 40px in from the stage's, or on a wide
  stage beside the tools (`openingCorner`).
- **Touch** (`canvas-touch.ts`, `use-canvas-touch.ts`; the design note
  `docs/research/2026-10-28-canvas-mobile.md`), as tldraw's, Excalidraw's
  and Miro's on a phone. Both projection layers are `touch-action: none`,
  and one recognizer hears every touch over either of them before the
  projection or React does (on the window, in the capture phase), so both
  projections take fingers alike. One finger is a press, exactly as a
  mouse's: the armed tool's, a marquee or a carry with select, an orbit on
  empty canvas in 3D. A second finger makes it a camera gesture: the first
  finger's press is cancelled as the browser cancels a touch it takes for
  itself (a `pointercancel` to its target, which either projection already
  undoes), and until the last finger lifts their midpoint's travel pans
  and their spread zooms about it, through the showing camera's
  `CanvasViewportControls` (`panBy`, `zoomAt`, and `settle` at the lift,
  where 3D saves its pose); one finger left pans. A finger held still
  `LONG_PRESS_MS` (500 ms) is a long press: its press is cancelled and a
  `contextmenu` is sent where it is, so the context menu opens as a right
  click's does, and the browser's own long-press menu is swallowed while a
  finger is down. Chrome over the stage takes its taps as any button does,
  and words being typed (`isTyping`: the focused entry) keep the browser's
  touch. A finger carries an item by its words, and a tap on the one item
  selected opens them (Editing a face, below); a scroller inside a closed
  card is `touch-action: none` too, since a scroller starts its own.
- **The compact stage** (`compactStage`, in `@kb/ui-sdk`; the canvas's
  places on it, `canvas-stage-layout.ts`; the design note
  `docs/research/2026-10-28-canvas-mobile.md`): a stage
  narrower than 720px (a phone upright, a side panel) or shorter than 480px
  (a phone on its side) stands its chrome compact, and every piece of
  chrome reads that one answer; a graph's frame reads it too ([Graph
  (i2)](#graph-i2)). On a canvas, the tools stand in one row along the
  bottom, clear of the safe area, the rest behind More; the dock's panels
  stand folded; the view widget folds its axis gizmo away and keeps the
  view's name, which opens the view menu; the selection toolbar, present
  mode's bar and a modal transform's readout stand above the tools
  (`bottomBarClass`), the selection toolbar's commands as marks named for a
  screen reader; and the header holds the board's pages in the node's
  place, the way back as a mark, Add node left to the kb node tool. The
  view menu's **Full screen** (a view command with no key,
  `canvas-fullscreen.ts`) puts the canvas page in full screen and then asks
  for landscape (`screen.orientation.lock`), which only full screen allows
  and only some platforms grant (Android's Chrome; not iOS, not a desktop):
  a refusal leaves the canvas upright, which it works in. Where the browser
  has no full screen (an iPhone's) the row is disabled.
- **The tool strip** is drawn from one table (`STRIP`,
  `canvas-tool-looks.tsx`): every tool that stands alone and every family,
  in order, each marked `more` when a compact stage keeps it behind More.
  On a wide stage it stands down the stage's left edge, inside the stage:
  where the stage is too short for one column of tools it wraps into a
  second rather than running over the page strip above it. On a compact
  stage it is one row of 40px buttons (tldraw's), the first tools of the
  table and More, a sheet (`canvas-tool-sheet.tsx`) with every tool behind
  it, each family's tools by themselves, and the 2D/3D toggle; a family's
  picker opens above the row as a grid of marks. A picker is in view whole
  wherever its button is ([Everything that floats stays in
  view](#cross-surface-polish-i5)). Each tool and each projection has a mark
  no other has.
- **Sticky tools.** `canvas-ui/src/canvas-tool.ts` is a pure reducer: picking a tool is
  one-shot (it returns to `select` after placing), double-clicking the tool icon
  makes it **sticky** for repeated placement, `Escape` always returns to select.
  Tools: select (V), text (T), rect (R), ellipse (O / C), diamond (D),
  draw (P) and highlight (⇧D, tldraw's),
  group (F), kb node (N), solid (B), comment (M); digits `1`–`8` mirror
  the same order, up to the solid. A family of tools (`TOOL_FAMILIES`,
  `canvas-tool.ts`) is tldraw's geo-tool pattern: one button wearing the
  tool of the family last picked, with a picker beside it over every tool
  of it, and picking the family picks that one again. The flat shapes are
  one (`CANVAS_SHAPE_PRESETS`: rectangle, ellipse, diamond, triangle,
  hexagon, star, cloud, the four arrows and the check box), with no key of
  its own (R, O and D pick theirs); the solids are another
  (`CANVAS_SOLID_PRESETS`: box, pillar, sphere, cone, shelf, wall), which
  B picks. The stroke tools (`STROKE_TOOLS`) draw rather than place: a
  press anywhere, on an item or not, begins a stroke in either projection
  (2D on the stage, 3D on the floor under the pointer, where an empty drag
  would orbit), which the shared pointer reducer runs (`stroke/start`),
  writing the item as it goes and placing it in its frame as one history
  step (`freehandItem`); they stay armed for the next stroke, as tldraw's
  do. A placing tool draws too (`draftItem`, the reducer's `draft/start`):
  dragged on empty canvas or a frame's face, its item spans the drag from
  corner to corner, a line or arrow runs from the press to the pointer
  (⇧ squares a box and steps a line by 15°), drawn as it goes and placed
  as one history step; a click places it at its preset size, centred on
  the pointer, as tldraw's do. Click or drag is read where the pointer is
  let go — within the slop of the press it is a click, however it wandered
  — and a drag shorter than `MIN_DRAFT` both ways places the preset as a
  click does, while a box drawn is at least `MIN_DRAFT` each way. The
  arrow tool pressed on an item and let go on another connects them
  (`connectItems`, the one edge record, bound at both ends, its ports the
  sides that face each other); let go on nothing, it draws a free arrow
  from the press; let go back on its own item, or clicked there, it draws
  nothing. A shape is data: its outline is a row of `CANVAS_FOOTPRINTS`,
  and what it wears inside it (a check box's tick) is a mark every painter
  draws from `itemMarks`, so a new shape is a row, not a painter's case.
  One table (`TOOL_LOOKS`, typed over every tool) names and marks them. The
  numpad's digits are views, not tools (Projections → view widget). G is
  not a tool: it grabs. The label tool (a text card facing the camera,
  below) has no key, and neither has the image tool, which opens a file chooser
  (Pictures, above).
- **Modal transforms** (Blender's G, S and E; plan 2026-10-02 decision 9),
  in both projections. With something selected, G grabs, S scales and E
  extrudes the selection, following the pointer with no button held; inside
  one, R rotates, G grabs and S scales, each starting afresh from where the
  pointer is. X, Y or Z holds it to that canvas axis, the same key again to
  the first selected item's own axis, and a third time lets go; ⇧X ⇧Y ⇧Z
  hold it to the plane across that axis. Digits, `.`, `-` (negates) and
  Backspace type an exact value — a distance along the axis (unconstrained,
  along X), degrees, a factor, or a depth. A plain left press or ↵
  confirms, as one history step;
  Esc, any other press (the right or middle button, or a Ctrl-click,
  macOS's right click, its context menu swallowed) cancels and the preview
  goes, and so does focus leaving the canvas — the window losing it, or
  focus moving anywhere, such as a palette ⌘K opens — since the modal's
  keys could no longer reach it. A press is told to the pointer reducer
  as one event from either projection (`transform/press`), which alone
  decides confirm or cancel. While one runs its own chord map comes first
  and claims every key, so a digit types rather than picks a tool, and
  nothing else (a tool, Delete, undo) happens; a held key acts once
  (Backspace repeats).
  Unconstrained, a grab carries across the floor plan as a drag does, a
  rotate turns about the axis toward the eye (Z from the top, so in 2D it
  is the rotate handle's turn) and a scale stretches every way about the
  pivot (the centre of the selection's box); an extrude always grows along
  the lead item's own Z from its base, which is how a flat item becomes a
  solid. Each is one of the inputs every pointer-made transform is
  (`canvas-transform-input.ts`): a drag is a grab held to the floor plan,
  Alt-drag a grab held to Z, the rotate handle a rotate about Z, so a modal
  transform is the same transform drag the pointer reducer previews and
  writes for them and for the gizmo, and `transformItem` applies it. An
  axis is read along the screen as it shows that axis (and up the screen
  where it points at the eye), a plane through the camera's ray. While one
  runs a guide line in the axis's colour runs through the pivot along each
  axis it is held to (`canvas-transform-guides.tsx`, drawn from the camera
  model over either projection), and a readout where the selection toolbar
  stands says what it does, what it is held to and its value — the depth
  badge an extrude shows in 2D.
- **Groups and frames are one concept** (plan 2026-10-02, decision 12): a
  group is a `group` item drawn as a frame, and its members name it as
  their `parent` (DESIGN.md → Canvas documents). Membership is stored, and
  geometry only proposes it: an item placed — by a tool, a paste, a
  duplicate — or let go after any transform belongs to the frame nested
  deepest of those no smaller than it whose face holds its centre seen
  face-on — carried along the frame's normal onto its plane, so a frame on
  the floor holds what stands over it and one stood up as a wall what is
  laid on its face — or to none (`settleMembership`);
  a placing tool places on a frame it is pressed on (`placeUnder`): on the
  floor under one that lies flat facing up, and on the face of one that
  stands or tips, turned as it is and a hair off it (`placedOnFace`), so
  stickies go on a wall, then move along it with G ⇧Y (the plane across
  its normal) and stay its members.
  ⌘G gathers the selection into a new frame a grid step round it (at the
  lowest base among them, belonging where they all did), ⌘⇧G takes the
  selected groups apart, their members belonging where the group did; the
  selection toolbar has both. A group carries its members (`carriedBy`):
  every transform — a carry, a nudge, the rotate handle, the gizmo, modal
  G/R/S — moves, turns and scales them by the motion it makes about the
  selected items' pivot, through the one transform drag, previewed and
  written as one history step; an extrude grows only the items it names.
  An edit of a group's box in the item inspector (its lift or turn) carries
  them by the motion of its base (`editItem`); a corner resize reshapes the
  frame alone. Delete, copy and duplicate take the members too. At one
  height a group paints and hit-tests under its members, nested to any
  depth (`paintOrder`). Selection is made in a scope: outside a group a
  press on a member reaches the group (its own editor never takes the
  press; its ports still start an edge), a double-click goes one group
  deeper toward the item under it — on a frame's own body, into it — and
  Esc puts an armed tool down, then steps out of the group, selecting it, before it clears anything
  else; a press outside the scope, or on empty canvas, steps out as far as
  it must, and a marquee or ⌘A selects what a press would there. A chip in
  the corner names the group entered. Both projections share all of it.
- **Frames clip what they hold** (tldraw's frame; `@kb/canvas` `clip.ts`).
  An item a frame holds is drawn, and hit, only where every frame above it
  reaches, seen from above: its clip (`itemClips`) is the meeting of its
  frames' top views, a convex region of the floor standing up through every
  height. One model answers for every projection. The 2D stage cuts the
  item and its shadow with a CSS `clip-path` in canvas units; the 3D scene
  puts each item in a `ClippingGroup` whose planes stand along the clip's
  sides; the SVG export wraps it in a `<clipPath>`; the model hit test
  (`hitTest`) counts a hit only where the ray meets the item inside its
  clip. The projection contract holds both projections to that hit test
  over a member that spills past its frame, and the probes read the cut
  each painter made.
- **Frames are viewpoints** (decision 7): the view menu lists the canvas's
  frames (the groups that belong to no other, `viewpointFrames`) and goes
  to each face-on (`faceOnView`: the eye on the side its face points to,
  squared to its own x from the top, framed as ⇧2 frames); the 2D view
  frames a floor frame from the top and enters 3D for one stood up.
  **Present frames** steps through them in document order: → ↓ Space
  PageDown forward, ← ↑ ⇧Space PageUp back, Esc stops (a modal transform's
  keys still come first); a bar where the selection toolbar stands names
  the frame and its place. It stands at a frame, not a place, so frames
  added or taken away elsewhere move no slide, and it ends when its frame
  goes. While presenting, the pointer is a laser (`canvas-laser.ts`): it
  leaves a trail over the stage that fades as it ages and is gone
  `LASER_TRAIL_MS` after the pointer stops, in viewport pixels in either
  projection; it takes no pointer and nothing of it is written.
- **Edges are drawings** (the Logseq-whiteboards decision, unchanged): the
  record a drag makes is `connectItems`'s (`@kb/canvas`), the one an agent's
  `ext.canvas.connect` makes, by the ports the drag chose; a live
  dashed bezier ghost during creation, smart port snapping by nearest Euclidean
  distance (let go with ⌘ held, the end lands exactly where it was dropped on
  the item's outline: `anchorNear`), 18×18px port targets, a 20px transparent
  hit path under the visible stroke, and labels halfway along the route
  (`routeMidpoint`), editable by double-click. Where an end meets its item,
  the route (curve, straight, arc, elbow) and the head each end wears are
  `@kb/canvas` `edges.ts`'s (`edgeRoute`, `edgeHead`); an edge's line and
  heads are drawn as `edgePaint` says (`@kb/canvas` `paint.ts`); the edge
  inspector (The style panel, below) picks them.
- **The context menu** (`canvas-context-menu.tsx`), tldraw's: a
  right-click on the 2D stage selects what it lands on unless it is
  selected already, and nothing on empty canvas (`selectForMenu`), and
  opens there, kept inside the stage, a menu of the keymap's own commands
  with their keys (each row's `menus`, read by `menuRows` in `canvas-keymap.ts`), sent through the
  keymap's applier, so a row and its key cannot mean different things. On
  the selection: edit its words and follow its link, cut, copy, duplicate
  and delete, group, ungroup and lock, front and back, the flips, and
  framing it; on empty canvas: undo and redo, select all, frame all and
  100%. Each command names the menus it stands in and where (`menus` on
  its row of the table), so no menu joins the table by its words. A row
  with nothing to act on is left out (`intentApplies`, `menuCommands`). A
  menu a modal transform's press swallowed opens nothing, and a
  right-click on words being typed keeps the browser's own menu. The header's zoom
  readout is a button that opens the zoom menu, drawn the same way
  (`CommandMenu`, `canvas-menu.tsx`, which keeps a menu opened at a point inside the stage): in, out, 100%, frame all and the
  selection. The view menu shares their surface, rows and keys, which are
  the kit's (`menu.ts`, `@kb/ui-sdk`: every menu in kb is drawn from it).
- **Floating selection toolbar** with Group / Ungroup / Delete /
  Bring-to-front / Send-to-back. Items paint by the height of their top
  (`z + depth`), then in document order, and the two buttons reorder the
  document (`paintOrder`, DESIGN.md → Canvas documents).
- **The dock** (`canvas-dock.tsx`) is the column down the stage's right
  edge, always in the same place, as tldraw's style panel is: the view
  widget heads it, beside the comments switch, which stands still whatever
  the view is called; under it stand the style panel of what is selected and
  the comments list. A panel there is never anchored to what it is
  about, so it never opens over the selection it edits; it is as tall as
  its rows, scrolls inside itself once the column is full (which ends above
  the selection toolbar), and folds to its title. On a compact stage
  (`compactStage`, above) every panel stands folded to its title until
  opened, as tldraw's style panel waits behind a button on
  a small screen. A pick in it keeps the keyboard where it was, so the
  canvas's shortcuts still reach it. What the dock remembers — the fold a
  person chose for a panel, which holds however the stage is sized (one
  no one has folded or opened follows the stage), More open — lasts while
  the canvas is open.
- **The style panel** (`canvas-style-panel.tsx`) follows the selection:
  one item shows the item inspector, one edge the edge inspector, none or
  more nothing; nothing opens or closes it, and it stands aside while a
  canvas is presented. The **item inspector**
  (`item-inspector.tsx`) shows, icon first, the rows that apply to the
  item: its colour among the palette's swatches and its opacity (a slider,
  committed once when let go), and its looks (`item-style-rows.tsx`: fill
  and outline for an item that draws its own ground, size, and the face and
  alignment of words that are its own, each a row of icons whose pick is
  one change through `withStyle`). Its rarer rows stand under More:
  Locked, its link, and in 3D only — what the top view cannot show — Face
  the camera, its height (Lift, `z`, and Depth, with Extrude: a sticky
  becomes a block, a rectangle a box; and Flatten), and its Rotation about
  X and Y; 2D shows the turn about Z alone. Each field commits as one
  change. It is a canvas widget, not kb's node inspector, until items are
  nodes (plan 2026-10-02, step 7b). The **edge inspector**
  (`edge-inspector.tsx`) shows its label and colour, its route and bend,
  its line's dash and size, and the head each end wears, each head drawn at
  its end (`EdgeLookRows`); under More, whether it is a relationship
  between its ends' nodes and through which ref field, and its delete.
- **A press with the armed tool** is one spot in both projections
  (`pressWithTool`, `canvas-tool.ts`): the place under it — on the face of
  a frame it was pressed on, or the floor — and the item it was pressed on,
  when the tool takes that item's press (`toolTakes`). A placing tool takes
  a frame's, and places on it rather than selecting it; the comment tool
  takes any item's. The 2D stage, the 2D press on an item and the 3D tap
  each hand the spot over, so no projection decides what a tool means.
- **Comments** (DESIGN.md → Canvas documents → Comments) are drawn from the
  threads the canvas's world reads (`threadsOn`), with no store of their
  own. The comment tool (M) starts a thread where it is pressed: on the
  item under it (a card's thread is on its node) or at the point on the
  floor, and returns to select; while it is armed, the item it would
  comment on — the one a press there hits (`hitTest` over `paintOrder`) —
  is marked, with what it is in words (`targetLabel`: the
  item's kind and what it says, `itemKind` and `itemWords`). A pin
  (`canvas-comments.tsx`) stands at the top right of each item a thread is
  pinned on as the shown projection draws it, or where its point is drawn
  (`threadPins`, over `anchorRects`, from the item anchors scripts stand
  on), cut off at the stage's edge as the items are; a thread whose pin is
  lost has none. An open thread's pin is filled in the primary and says
  how many comments it holds; a resolved one is faint. The pins lie above
  the scripts' drawing, as the toolbars do. Pointing at a pin or focusing
  it, or pointing at a thread in the list, marks what it is on with the selection's outline,
  and pointing at an item with threads swells its pin. A pin opens the
  thread's panel (`canvas-comment-thread.tsx`): what it is on, its
  comments in order, a reply, and Resolve or Reopen. What is written stays
  in the field until kb holds it: a write kb does not take says why, in
  the panel, and nothing more is sent while one is on its way. It stands beside what
  it is on — right of it, else left, else under or over it, clear of the
  pin and the dock (`placeBeside`) — and goes with it as the camera moves,
  while what it is on stays marked; it dismisses as every popover does.
  The **comments list** (`canvas-comment-list.tsx`) stands in the dock,
  put out by the switch at the dock's head, which counts the open
  threads: every thread on the canvas, open, resolved or all — the same
  filter says which pins are drawn — each with what it is on and how many
  replies; picking one frames what it is on (`anchorFrame`: its items, or
  the floor about its point at the zoom it has) and opens it. Every write
  is the agent's: a comment through `ext.canvas.comment`, resolving through
  `node.update` of `sys.f.comment.state` (`use-canvas-comments.ts`). A
  comment shows what it says and not who said it
  (gap `01M54GBYH3K67TAW016HFCJHBC`, marked at the panel). The projection
  contract holds where each pin stands.
- **Item links**: an item that carries a link (DESIGN.md → Canvas
  documents, `link`) wears a small link mark under its bottom right corner
  as the shown projection draws it, in either projection
  (`canvas-link-marks.tsx`), as tldraw's shape link button does. It says
  where the link leads (`leadsTo`), and a click follows it as ⌘↵ does.
  A locked item that leads somewhere is a control (`controlLead`): a
  plain press on it follows it, in either projection, as tldraw's locked
  controls do with a board script; ⇧, ⌘ or Ctrl selects it as any press
  with a modifier selects (`togglesSelection`), so it can still be
  inspected and unlocked. The scripts hear the press first
  (`canvas.item.click`).

#### Projections

A canvas is drawn through one camera model, `canvas-ui/src/canvas-camera.ts`. The
canvas plane is the floor, with z up, as in Blender. A view is a focus point
in canvas space, a zoom measured on the plane through that focus, a
turntable orbit (`yaw` about z; `pitch` from 0, the top view, to π/2, level
with the floor; no orbit goes under it) and a field of view, where `fov` 0 is
orthographic. The DOM canvas is that camera from the top and orthographic,
which is exactly its CSS `translate(pan) scale(zoom)`; `viewOfPan` and `panOfView`
are the bridge, and zoom-to-fit, client-to-canvas conversion and the edge
drop target (`hitTest`: the nearest item the ray enters, each item a box on
its footprint, turned about its centre by its `rotation` (the ray is read
in the box's own frame, `boxFrame` in `@kb/canvas` `box.ts`), filled
exactly by the volume its shape names — a prism of
the footprint, an ellipsoid or a cone, and a flat item its footprint on its
plane; a rectangle's rounded corners are a look and are picked square;
`paintPlanes`: its base raised a hair per earlier item whose top is at the
same height, so paint order decides from above and nothing ever ties) all
go through
the camera rather than through pan
arithmetic or `elementFromPoint`. A gesture reaches the pointer reducer as a
viewport point, which decides slop and panning, and the reducer reads it
through the showing camera (its context carries the view and the viewport
size), which decides where a moved or resized card goes — so one reading
serves both projections.

Two projections hold that camera (`CANVAS_PROJECTIONS`,
`canvas-ui/src/canvas-projections.ts`): **2D**, from the top and
orthographic, drawn as DOM cards over SVG edges; and **3D**, on its
turntable through a perspective or an orthographic lens, drawn on the scene
kit's stage
(`canvas-scene.ts` and its card and edge layers in `@kb/canvas-ui`, the
canvas's only three modules, loaded in their own chunk behind the lazy
fence). A projection declares only how it holds the camera
(`settle`) and the view it opens at when it takes over (`arrive`: the saved
pose, or the same focus and zoom turned to the oblique preset, in
perspective). The camera of the canvas view node the page shows the canvas
through names the projection it opens in and its last 3D pose (DESIGN.md →
Canvas documents → Camera; `use-canvas-camera.ts`): the toolbar's 2D/3D
toggle writes it and a 3D gesture that comes to rest saves its pose, shown
at once and written once gestures pause, the undo history never holding
it; another view of the same canvas keeps its own, and an agent's write to
the view node switches every page showing the canvas through it.

- **One contract.** `canvas-projection.contract.test.tsx` runs one suite over
  every registered projection: each draws every item once in paint order and
  every edge whose ends exist, marks exactly the shared selection, draws
  every item's face (the plane `faceShare` names, turned with the item)
  where the camera model projects it over its paint plane, draws on top at
  a point what `hitTest` finds there (in the DOM the topmost card whose
  body or face covers it, the face read back through its CSS transform; in
  the scene the first drawn surface a ray meets, asked of the real meshes),
  proves **footprint parity** over a grid across every item's box (what 2D
  draws and hits is each item's top view), and draws a moved and turned
  card where it went — from a desk tilt, an oblique orbit, low across the
  floor from the far side and through the orthographic lens, with raised,
  sunk and same-height overlapping cards, every solid shape, a flat
  ellipse, and turned items: flat and solid, spun about z and tilted. Each
  item's anchor, where a script's drawing stands on it (`itemScreenRects`),
  holds its face as drawn, and a flat item's face fills it. The 3D scene also joins the scene
  contract, whose disposal check covers every geometry and material a scene
  drew with.
- **One camera in motion.** `canvas-ui/src/canvas-camera-rig.ts` holds the view the 3D
  scene draws with: gestures move it at once, flights ease over
  `--motion-duration-arrive` on `--motion-settle`, and under reduced motion
  a flight lands at once. The keymap's zoom and frame reach whichever camera
  is showing through `CanvasViewportControls`. The scene draws the
  orthographic lens, and the orthographic end of a dolly, with an exact
  orthographic projection, so it is the same picture as the DOM canvas.
- **Views, the widget and the view menu.** The camera model names six
  orientations (`CANVAS_VIEW_PRESETS`, among the camera's stops in
  `canvas/src/camera-stops.ts`, beside its zoom step and its tilt limit): top, front, right, back, left (each
  named for where the eye stands; front is the +y side) and the oblique look
  a canvas first opens at. The view commands (`CANVAS_VIEW_COMMANDS`) are
  rows of the canvas's one shortcut table (`CANVAS_SHORTCUTS`,
  `canvas/src/keybindings.ts`). A row is an intent of one of the
  canvas's three key contexts (`canvas.rest`, `canvas.transform`,
  `canvas.present`) with the chords kb binds it to, which are canvas-ui's
  bindings (`CANVAS_BINDINGS`), both contributed to the page kernel
  ([Keybindings](#outline-editor-i1)): any plugin may bind a canvas key, or
  take one by naming its holder. No two of a context's chords in the same precedence slot overlap, a
  chord by place asked first. While frames are presented, present mode's
  keys are asked before the canvas's at rest; a modal transform's are the
  only ones asked while it runs, and it swallows a key they leave. The
  context's keymap (`canvas-keymap.ts`) decides what a key runs, and the
  view menu, the toolbar's key hints and the shortcut sheet (`?`,
  `canvas-shortcuts-sheet.tsx`, every named row by section) list the
  chords it holds. Its Arrange rows reach `@kb/canvas`'s
  arrangements, as the `arrange` verb does: `]` and `[` to the front and
  back, ⌥ with them one step; ⌥A, ⌥H, ⌥D align left, centres and right,
  ⌥W, ⌥V, ⌥S top, middles and bottom (⌥ letters match by physical key,
  since ⌥ makes another character of them on a Mac); ⌥⇧H and ⌥⇧V spread
  evenly; ⇧H and ⇧V flip. An arrangement that moves nothing writes nothing.
  ⇧L locks the selection, or unlocks it when all of it is locked; the
  inspector's Locked switch is the same field, and while it is on the
  inspector's height and turn rows are read-only. A locked item is pressed and
  inspected, but no drag, handle, key or marquee takes it (`freeItems`),
  so a locked item shows no handles in 2D, and the 3D gizmo stands only on
  the selected items that are free (`isFreeItem`).
  H arms the hand, with which any press pans, as Space held does
  (`pressPans`). Both reach the camera through `CanvasViewportControls`:
  numpad 7 / 1 / 3 look from the top, front and right (⌃ for back and left;
  there is no view from under the floor), numpad 5 swaps the lens, ⇧1 frames
  everything, ⇧2 and numpad `.` frame the selection, and `` ` `` opens the
  menu (which also holds the oblique view and 2D/3D). Numpad keys match by
  physical key, so NumLock and the layout do not matter. In 2D, which is the
  top view through the orthographic lens, any other view or lens enters 3D
  there. The widget in the stage's corner is an axis gizmo computed from the
  camera's frame (`screenAxes`), with no second scene: X red, Y green, Z
  blue (`--axis-*`, derived from the document colour presets), each end a
  button that looks from that side; under it the view's name opens the menu.
- **The handover** (`canvas-handover.ts`): into 3D, the rig stands where the
  2D view is, the scene mounts behind the DOM canvas, the two crossfade
  while they are identical (`--motion-duration-reveal`), and then the field of
  view opens at a fixed zoom — a dolly zoom out of orthographic. Back to 2D
  the rig flies to the top view first and the DOM canvas takes its pan and zoom on
  arrival. A scene that cannot start leaves the canvas in 2D for the visit.
- **Every item is a box its shape fills.** The shape table
  (`CANVAS_SHAPES`, `@kb/canvas` `shapes.ts`) gives each shape its footprint
  and its volume, and a footprint is its outline (`CANVAS_FOOTPRINTS`, path
  data): what covers a point, where a ray crosses a prism and where an edge
  meets an item are all read from that outline's polygon
  (`footprintPolygon`), whatever the shape, concave or round. Both
  projections trace the one outline (the DOM as an SVG path and a clip path, the scene into faces and
  meshes), and the corner radius comes from one rule (`cornerRadius`): what
  a design system's corner is where it is round, none where its
  `--corner-shape` is `square`, and the card's box, its outline, its picture
  and its solid all take that one (`readCornerRadii`, `outlineRadius`). The
  mesh builders (`canvas-scene-solids.ts`, behind the 3D stage's chunk) are the three
  side, one per volume and typed by it, built at each item's size: a prism
  of the footprint with smooth sides round curves and creases at corners,
  an ellipsoid, a cone, and a flat item's footprint. A solid wears the card
  face on its top and the rig's matcap finish (shaded without lights)
  tinted by its colour on its body; every item but a line draws its edges as
  a diagram does. In 2D a shape's footprint is what the pointer hits (its clip path),
  a solid's top view is marked (a lit dome, a cone's point), and anything
  but a line that stands off the floor casts its top view as a soft shadow.
- **A turned item** is turned in both projections by the one rotation
  matrix (`@kb/canvas` `rotation.ts`: degrees about x, then y, then z,
  Blender's XYZ Euler). The scene sets each mesh's turn from it, canvas y
  flipped. The DOM lays a turned item's face on its footprint box under a
  `matrix3d` of that matrix, carried to the plane its face lies on (a
  prism's top, an ellipsoid's equator, a cone's base: `faceShare`); CSS's
  axes are the top view's, and with no perspective on the stage the browser
  flattens the face straight down, so it paints and hit-tests the face's
  exact top view. Under its face a solid draws its body as its top view
  (`topView`: everything it fills seen from above, as pieces whose union
  it is — a turned prism's two caps and every side between them, an
  ellipsoid's or a cone's hull — filled nonzero, its caps stroked), which
  a tilted solid shows round its face and the pointer takes it by. Side anchors and their outward directions turn with the
  item (`sideTerminal`, `@kb/canvas` `edges.ts`), and the marquee and
  framing read its turned box.
- **A line is an item** (`path`, `@kb/canvas` `paths.ts`): the line and
  arrow tools (L, A) place one across a box, which moves, resizes and turns
  as any item's does. Its outline is its line (`itemOutline`, the one
  answer both projections stroke every item's chrome from), drawn as heavy
  as an edge, and its open ends wear the heads an edge wears
  (`pathHeads`, `headOnLine`). Heads are an item's marks (`itemMarks`):
  what it wears beyond its outline, in its outline's ink, filled or
  stroked. The DOM draws them in its outline's SVG, the 3D face paints
  them into its texture, the SVG export writes them after the outline, all
  from `itemMarks`. The look contract reads all three back along the line
  and each mark. A line drawn by hand (`freehand`) is the same outline run smooth
  (`smoothThrough`), so every painter draws it from `itemOutline` with no
  case of its own; a line's ends and corners are round (`ChromePaint.round`,
  read back by the look contract), and a highlighter's stroke (`highlight`)
  is its width, its paint's opacity and its place behind its siblings.
- **Every item stands in one frame** (`CardFrame`, `canvas-card-frame.tsx`).
  The frame is its box, its outline, a card's soft shadow
  (`ChromePaint.raised`: an item with a ground that is no shape, frame or
  line), the press that takes it and the handles at its edges. What a kind
  shows is the frame's content, so every item is selected, moved and resized
  the same way. That holds for a card with nothing to show: one whose node
  is gone, a picture whose asset is, a file that is no picture, a kind kb
  does not know. Such a card says what it is (`barePaint`) in 2D, in 3D and
  in the export. A press is the one way a pointer selects an item. The click
  that follows it selects nothing, so a modified press adds a card or takes
  it away whatever it lands on. The words on the stage, its items' and those
  of the tools over it, are not text to select. An open editor's and a
  comment's are.
- **Looks are one paint in both projections** (`@kb/canvas` `paint.ts`,
  `itemPaint`): an item's style (DESIGN.md → Canvas documents) is turned
  once into what is drawn — the outline's width (by size) and dash pattern
  in canvas units, the type step and face (as tokens) its words are set in,
  where they sit, its fill and its opacity, and every colour it is drawn
  in as a **tone** (`Tone`): an amount of the ink, the ground, the primary
  or its own paint laid over the ground (or over another tone), composited
  in sRGB. Words and placeholders are set whole in one of the inks
  ([Inks](#inks)), or in the page's ground on a solid fill, never in an
  amount of one. Every amount lives once, in
  `paint.ts` — a semi fill's wash, each kind's outline and the inks it sets
  its words in (`KIND_INKS`), an edge's ink at rest and while its field
  is gone, the selection's stroke and halo — and the heads a line or an
  edge wears take its line's tone, drawn or not. The DOM says a tone as
  `color-mix(in srgb, …)` of the tokens (`toneCss`, `paint-css.ts`, beside
  it in the family's shared package, so any painter that writes CSS says a
  tone the same way); the 3D face mixes the
  tokens' resolved channels into its texture (`toneColor`). The DOM draws
  every kind's ground and outline as one SVG outline traced from the shape
  table (`canvas-item-outline.tsx`), its words in the step's and the face's
  tokens; the 3D face paints the same into its texture and its materials
  take the opacity. An edge's look is `edgePaint`: its line's width (by
  size, a step heavier selected) and dash pattern, its heads' length, its
  opacity and its ink. The look contract (`canvas-look.contract.test.tsx`)
  reads both projections back — an item's stroke dash, width and colour,
  its ground's colour, opacity, and words' ink, face, step and alignment; a
  card's outline, rounded by the card radius, whatever it shows;
  an edge's points along its route, its line and its colour, its opacity
  and each head's kind, outline and colour — and holds them to `itemPaint`
  and `edgePaint` for every look, every route and head, and each kind's
  defaults, colours compared resolved through one look. It reads the SVG
  export (`canvasSvg`, DESIGN.md → Canvas documents → Export) the same way,
  as a painter with no camera, so the exported file looks as the canvas does.
- **Cards stay cards.** Each card's face is painted into a canvas texture as
  it looks in 2D (`canvas-card-face.ts`): its text in the face and step its
  style names (a card's in the UI face at the body step), its bullet and tag
  chips, its shape, fill, outline and colour, the selection ring. A face is repainted only when what it shows changes; a resized card
  keeps its face stretched until sizes hold still, faces painted before the
  page's fonts arrived are repainted once they do, and texture density
  follows the display's pixel ratio up to a cap. Edges are rebuilt only when
  what they are drawn from changes. Translucent colours are composited over
  the face in sRGB before
  upload, because the GPU blends in linear light and would thin a faint
  hairline and brighten a faint wash. A raised item or a solid casts its
  footprint as a soft shadow on the canvas plane, which carries the 2D dot
  grid, and a selected raised item drops a stem to the floor. How high an
  item stands is what the document says; the hair its place in the paint
  order lifts it by casts nothing. A line or a stroke is only its stroke
  (`hasSurface`): no box is drawn round it, it casts no shadow in 2D or in
  3D, and seen exactly level it does not show. Edges are
  lines between their ends' anchors, halfway up a solid's side, climbing
  from one height to the other, through the points of the one route the 2D
  path draws (`edgeRoute`, `routePoints`), dashed as its line is, with its
  heads' outlines (`edgeHead`) laid flat at their ends. The ground is the
  page's, edge to edge, so the crossfade is between equal grounds.
  Faces stay canvas textures on three r186: its `HTMLTexture` needs Chrome's
  HTML-in-Canvas origin trial (`copyElementImageToTexture`) and silently
  draws nothing without it, so it would ride on this path as a second one
  rather than replace it.
- **Faces that stand** (plan 2026-10-02, step 7; `faceStands`). Every view
  is a camera, with its own axes (`viewAxes`: the screen's right and down,
  and back toward the eye), and a face that stands turns to them. A flat
  billboard (`billboard`; the label preset is a text card that is one) is
  drawn and picked square to the screen (`facingFrame`, through `itemFrame`,
  which `hitTest`, the screen bounds, framing and both projections read):
  its centre over its footprint's, raised by half its height as far as the
  view is tipped toward level, so its lower edge stays on its plane — from
  the top it is its footprint, unturned, and level with the floor it stands
  up from it, which is what keeps a label legible in the front and side
  views. A solid's face stands when it is a billboard or has no flat top to
  carry it — a sphere, a cone: its top is then plain, and a label of its
  face's words on a pill of card stock (`paintLabel`) stands square to the
  camera in front of the whole body (`frontFrame`: the box's reach toward
  the eye; `canvas-scene-labels.ts`). The label sets its words as its look
  does in 2D — face, step, alignment across and place up and down, in its
  words' ink — and is drawn at its look's opacity; the look contract holds
  it to `itemPaint`. A label is a look, not a surface: the
  solid is picked by its body. Both turn only when the orbit does. In 2D a
  standing face shows as it always did. The inspector's "Face the camera"
  sets `billboard`, and hides the rotation a flat billboard does not draw.
- **Gestures in 3D** are the 2D ones where they mean the same: a press on an
  item selects it (a modifier toggles), a drag carries it on the plane of
  its top and Alt-drag lifts it. Both are one transform drag in the pointer
  reducer, made by a grab (`canvas-transform-input.ts`): held to the floor
  plan, or for Alt held to the Z axis — the axis's travel read along it as
  the screen shows it, and up the screen where Z points at the eye — and
  both are history steps. A carry
  reads the pointer where it visibly is: on the top of a solid it passes
  over (one it does not carry), so dragging an item onto another stands it
  there through surface snap.
  **The gizmo** (`canvas-scene-gizmo.ts`) stands on the selection's free
  items (`isFreeItem`) in 3D: three's `TransformControls`, built with no
  DOM element, fed the camera model's own ray (`screenRay`) by the gestures, which ask it before
  anything behind it. It sits at their pivot (the centre of the
  box bounding them) and shows Move, Rotate or Scale, along the canvas's axes
  or, Local, the first selected item's; the floating selection toolbar
  switches both, and the last mode chosen stays. A drag reads the stand-in
  the controls move back as one `CanvasTransform` (canvas y flipped back,
  `canvas-scene-space.ts`), which the pointer reducer previews and writes
  on release as one history step: the same transform drag the 2D rotate
  handle and a modal transform make, snapped precisely (its move by the
  grid, its turn by 15°, its scale to grid multiples), ⌘ or Ctrl free. The
  controls' own snapping is off. Each axis's handles are in its own colour,
  as the view widget draws it (`AXIS_TOKENS`: `--axis-x`, `--axis-y`,
  `--axis-z`), and the one under the pointer or held is in the ink. A press during a modal transform ends it
  rather than reaching a handle or an item. Through the orthographic lens they are handed an orthographic
  twin of the stage's camera, so handles keep their size and turns their
  pace.
  A drag on empty canvas orbits the turntable (across turns the floor with
  the hand, down tips toward the top view) unless the armed tool draws
  (`drawsFromPress`: a stroke tool or a placing tool, which then draws on
  the floor as in 2D), a tap places the current tool on the plane
  (or clears the selection), the right or middle button, Space or the hand
  tool pans, the
  wheel pans and a pinch zooms about the cursor (`canvas-scene-gestures.ts`).
  A card let go where its plane is edge-on stays where the drag last had it,
  and a tap that moved no camera saves no pose; a pose equal to the saved one
  is not written again. Edge labels and resize handles are 2D only. Texture
  memory and culling for very large canvases are not built
  (`GAP [[01M3S5DDC3JYX8871YMJ7C6PAN]]`).
- **Editing a face in 3D** (plan 2026-10-02, decision 14). Which item's
  editor is open is one page state (`use-face-editing.ts`), and the
  projection that is showing edits it: the 2D canvas in place, as it always
  did (a shape's label opens on a double-click, a text card's textarea
  while it has focus, a card's node text while the node is active there).
  A closed editor takes no press: a press anywhere on an item selects and
  carries it, by its words as by its edge, so a finger moves a note as a
  mouse does. A click on the one item selected opens its editor, as
  tldraw's second click on a selected shape does (`opens` on the pointer
  reducer's transform, read against the selection before the press), so a
  double-click or a double tap opens it from nothing selected; a press that
  goes past the slop carries instead. Closed, a card's node text still
  follows a reference clicked in it. An open editor closes when it loses
  the focus.
  The node a card shows is a projected instance, one per projection
  (`canvasInstanceKey`), which the outline activates as it does a query's
  rows, so only the projection showing edits it.
  In 3D a double-click on an item steps into the group on the way to it as
  in 2D, and otherwise, for an item with an editor (text, shape, card),
  selects it, opens its editor and flies face-on to it (`faceOnView`; a face
  that stands is only framed). The editor is the item's own DOM face
  (`CanvasCardFace`, laid out by its projection), laid over the 3D canvas
  exactly on the plane its face is drawn on (`faceFrameOf`): its four
  corners go through the camera model and the element is mapped onto them
  by the homography that takes a rectangle to any four points, as CSS
  `matrix3d` (`canvas-face-overlay.ts`). So it fits a turned and tipped face
  through either lens, follows the camera every frame of the flight and of
  any orbit; while the face is seen from behind or edge-on it is not shown
  and takes no pointer, but keeps its focus and stays open. A face
  turned upside down to the camera is edited upside down, as tldraw edits a
  turned shape in place: the turntable camera never rolls. Typing goes to
  the editor, so G, S and E type; Escape, Enter (in a label or a card) or a
  press elsewhere closes it, and the camera flies back to where it was —
  unless it was taken elsewhere meanwhile (`CanvasCameraRig.visit`). A
  text card or a label placed with its tool, or the text card a
  double-click on empty canvas makes, opens its editor at once, in
  either projection, as tldraw's text does (where it lands; no flight); and
  ↵ opens the editor of the one item selected that has one, as a
  double-click does (`edit`, the page's one `openEditor`); with none to
  open (a frame, two items) ↵ is the browser's, so a focused button or
  menu row still takes it — a shortcut that needs a selection treats one
  with nothing to act on as none (`acts`, `intentApplies`).
  Switching to 2D while editing hands the edit to the 2D canvas, which
  opens the same editor in place; the 3D camera is not flown back.
- **A note grows to fit its words** (tldraw's note). A text card's editor
  is its textarea in both projections (above), so it is the one place that
  measures them: typing past the card's bottom grows it down by what ran
  over, from its top edge as it stands (`withBox`, `@kb/canvas`
  `transform.ts`, the box a resize gives a turned item too). It never
  shrinks under a box it was given; resizing it smaller is still a resize.

Not shipped, named: cursor-centred scroll zoom (zoom is viewport-centred),
a copy in any form but a canvas document's text, snap guides during keyboard nudge, edge colour
on the stroke itself, edge endpoint re-routing, a paste row in the context
menu (the browser's paste event is the canvas's one paste), the context menu
in 3D (`GAP [[01M5QQVBJFGF3GKZJVF151CABJ]]`); in 3D, a flat item that is
not a billboard seen exactly level (the front and side presets), which is a
hairline on its plane (`GAP [[01M41AB7YM5801ZJNM1Q647SYD]]`). From the top, a cone or a sphere paints by
the height of its point, so a raised card floating over its rim is drawn
under it there.

#### Update cost

The bar is tldraw's: 60fps panning, zooming and dragging one item or fifty
on a canvas of 2000 items and 1000 bound edges, and no dropped frame for a
write elsewhere in the store. It is measured, not gated
(`GAP [[01M5PMJEGCJPMVNCKBDYZ0V57G]]`): the benchmark, its harness and its
numbers are [docs/research/2026-10-24-canvas-perf.md](docs/research/2026-10-24-canvas-perf.md).
What is gated is the contract it rests on: each change draws again only
what it changed.

- **A camera move draws no item and no edge again**, and a pan inside the
  stage's floor window (`floorWindow`) does not draw the layers either.
  The camera stays the page's state, so the stage itself is drawn.
- **Another design system draws every item again**, since an item's corners
  are measured in the one that is showing.
- **A moved item draws itself and the edges at its ends**; a selection
  draws what it selects and lets go; an edit elsewhere in the document, or
  a write elsewhere in the store, draws nothing, framed items included.
  Each item (`CanvasItem`) and edge (`CanvasEdgeView`) is memoised on what
  it draws, with handlers that last the stage's life (`useStableActions`),
  and what derives from the document is held by the document: routes
  (`edgeRoute`), membership, paint order, clips (`itemClips`).
- **The stage draws what its window meets, and what it holds wherever it
  is**: an item whose floor at rest (`restingReach`) meets it, an edge
  whose line (`edgeReach`) or label (`labelReach`) does; and the selection,
  the item edited, the item holding the focus and the edge whose label is
  edited, wherever they are. A crossing draws only what it brings in, as a
  deferred update. A stage not yet measured draws everything, which is
  what the projection contract runs on.
- **What is drawn over the stage moves with the camera, not the page**:
  the link marks and the comment layer are memoised on the document, the
  threads and the camera (`useShownCamera`, which reads the view and the
  stage's size as one, so a resize leaves a mark on its item), with
  handlers that last the page's life; a page drawing again for a pointer
  move draws neither.
- **Nothing costs the compositor per item in motion**: a carried item's
  handles are hidden while it moves (`carriesItems`), and the grid is one
  layer slid by a transform.
- **What reads the canvas waits for rest**: the pane's screen in 2D once
  the view and the document stand still (`useCanvasScreen`), a view's
  layout only while a script listens (`ViewLayout.set`), and
  `canvas.change` once a gesture is let go of.

`canvas-update-cost.test.tsx` proves each bullet as render counts.

### Cross-surface polish (i5)

The rules that hold everywhere, so no surface re-invents them:

- **The page's keys are one captured context.** `components/App.tsx`
  answers `core.page` ([Outline editor → Keybindings](#outline-editor-i1))
  at the capture phase: ⌘K, and a plugin's page key, which runs its action
  or command. ⌘S is deliberately left to the browser, because kb has no save
  action to bind it to.
- **A modal is one component.** `Dialog` (`@kb/ui-sdk`) is a panel over
  the scrim, with its title and a close button, Tab kept inside it,
  dismissed as every popover is (`useDismiss`, below), and a sheet from the
  bottom on a phone, of what the person sees (`useVisibleFrame`), so it stands
  above the keyboard on the screen. Its header and its `actions` (the buttons
  it is for) stay in view and only its body scrolls, so a dialog's primary
  action is never below the fold. As it closes, the keyboard goes back to
  what had it as it opened. A review of a call (`useActionReview`) is what it
  shows and the answer to it, in two parts: a dialog, for a call the person
  makes, puts the answer in its actions, and the card that asks for someone
  else's call puts it under the evidence. Nothing is approved before it is
  read, so the approving button is drawn once it is, at the other end from the
  declining one: neither ever stands where the other was. An answer that
  leaves the question open, refused or asked again, puts the keyboard on the
  declining button (`ApprovalDecision`). The dialog is seen at the size of
  what it shows, or after a moment that says it is still being read
  (`kb-late`), and asked again it keeps what it shows until that is read anew.
  A modal is not the native `<dialog>`, whose top layer would leave the popovers and pickers a
  modal opens, which render outside it, inert behind it. The routines'
  editors, the action review, an extension's removal confirmation and Copy
  as… are all it.
- **The palette behaves like a dialog.** `components/palette/command-palette.tsx`
  records `document.activeElement` when it opens and restores focus when it
  closes. `Tab` goes round its own controls, and those of the node menu and
  every modal, never out to the page behind (`keepTabIn`). It is dismissed
  as every popover is, its scrim being what a press closes it by, so it
  closes ahead of a popover it was opened over. It and the node
  menu are mounted only while they are open, and read the graph then, so a
  closed one costs a write nothing. ⌘K reads the names of the graph's nodes
  (`PaletteIndex`) once its first rows are shown, ahead of the first query.
- **Everything that floats stays in view.** What a person can see of the page
  is one answer, `visibleArea` (`lib/viewport.ts`): the visual viewport, which
  an on-screen keyboard and a pinch make smaller than the window. A panel
  opened by something on the page is placed in it by `useAnchoredPosition`:
  below its anchor, above it when it does not fit below and there is more
  room above, over it when neither side has room to speak of, and never
  taller than the room it has, so its list scrolls inside it to its last row.
  Where the anchor is one of a column of buttons, the panel stands beside it
  instead, level with it or as much higher as it takes to be whole (a tool
  family's picker). It is placed again as that area, its anchor or its own
  size changes, but what the person types in stays put and in sight: a menu
  above its row keeps its filter where it is as the list gets shorter, and no
  list covers the text it completes. The page also asks the browser to shrink
  it when a keyboard opens (`interactive-widget=resizes-content`, which Safari
  does not know). It asks Safari on an iPhone for no scale past 1
  (`maximum-scale`, `index.html`), or Safari zooms the page to words under
  16px as they are edited and leaves it zoomed; a pinch there still zooms.
  Any other phone's browser would take the pinch away, so it is not asked. ⌘K
  stands in the same area: 15vh down on a wide screen, 8px from the edges of a
  narrow one, which it may fill. So do a dialog and a canvas's node picker.
- **Popovers dismiss one way.** Whatever is opened over the page for a
  moment is a popover: a menu, a picker, a modal, ⌘K, the list under a text
  or an input being typed in (`PickerList` as a popover), a view toolbar's
  menu of choices, the sheet a part of a gallery scene opens in, the sidebar
  where it floats. Every one dismisses
  through `@kb/ui-sdk`'s `useDismiss`, never a listener of its own, so one
  Escape closes it, wherever the keyboard is. The
  open popovers are a stack, the last opened on top. Escape dismisses the
  one on top, reaches nothing else (no listener below the window, and none
  on the window after the popover's, which it stops immediately; a window
  capture listener added before any popover opened hears it first, so the
  page's own, its global shortcuts, act on no Escape), and gives focus back
  to what had it as that one opened (read in the commit that opens it,
  before an input it renders takes focus). A press dismisses every popover above the one it
  lands in, so a press in a popover opened from another leaves both open,
  and one on the page dismisses them all. A popover is told which of the two
  dismissed it (`DismissedBy`), as a tag's "Add field" box asks: Escape
  forgets the name typed there, and leaving the box adds it. A popover names its parts
  (`{inside, trigger}`): what counts as itself, its panel, and its
  trigger, the control whose own click closes it (a button that toggles it,
  a scrim; an element, or a selector for triggers such as the outline's
  filter buttons), or null for
  one nothing toggles (an inspector, a sheet a key opens). The trigger is
  the popover's own, so a press on it dismisses nothing and its click
  closes an open popover exactly once, rather than the press closing it and
  the click opening it again. A trigger lives with its popover. Both are heard on the window in the capture phase, so no
  handler under a press or a key keeps them from it. A frame keeps both from
  the window, so a press that puts the keyboard in a frame is a press where
  the frame stands, and a frame in a popover is listened to for Escape where
  its page can be (one from the page's own origin), from the moment it has
  the keyboard and through every page it shows. One contract holds it over every popover:
  `@kb/ui-test-kit`'s `dismissContract`, which each package runs over the
  popovers it renders, keyed by each one's file, every mount saying its
  trigger, so a press and click on it is held to closing it exactly once; the harness's
  `popover-dismiss-coverage` check fails when a file calls `useDismiss` and
  no suite names it. Three things a person opens are not popovers. What edits
  a value in its place (a date with its calendar) keeps or puts back the
  value, as any value does. A dock is a tool window, open until its toggle or
  its own close, where it floats too. A tool that is used on what is beside
  it (the graph's search, a chart's spec, a frame's view toolbar) stays for a
  press there, and Escape in it closes it.
- **One Escape is enough.** Something else may take the first one, and the
  page then hears it all the same (`packages/app/ui/src/lib/escape.ts`), as
  a pressed one where the person was typing, so a popover, a row or a value
  answers it as it always does. An input method takes it to end a
  composition: where the word stays there was nothing to cancel and the
  Escape is the page's, and where the word is thrown away it has done its
  work. An extension that drives pages from the keyboard keeps the key and
  takes the focus out of the text, which is all the page sees: a text that
  loses the focus to nothing, by no key and no press the page heard, in a
  window that is still the person's. A row the page draws at another place,
  as when somebody else's edit reorders a table, loses it for a moment too,
  and that is no Escape. A screen keyboard's "Done" looks the same and is
  none either, so a device used by finger has only the first.
- **A scrollbar takes no room.** The browser's own are hidden (`index.css`),
  so a panel is exactly as wide when its content overflows as when it does
  not, on every platform, and nothing moves as a list grows. kb draws one
  thumb per axis over the edge of the scroller in use (`lib/scrollbars.ts`):
  while it scrolls, while the pointer is at its edge, and while the thumb is
  dragged. It follows whatever scrolls, so no component, and no extension,
  declares a scrollbar or reserves space for one. A press on the thumb is the
  thumb's alone: dragging the scrollbar of an open popover neither dismisses
  it nor takes its focus. A finger scrolls the content, never the thumb.
- **A choice among a few is one joined control.** `Segmented` (`@kb/ui-sdk`)
  puts two to four choices side by side in one edge, each a pressed button.
  The calendars' layouts, an ontology's closure, Copy as…'s options and
  Arrange rows use it.
- **A choice out of many is searched.** `EnumSelect` (`@kb/ui-sdk`) is every
  choice from a closed set. Up to ten options are the platform's own
  `<select>`; past that it opens the one picker (`PickerList`) with a search
  box, as a grid of names, or as a list that says what each one is. The
  number of options decides, never the call site, so a set that outgrows a
  menu needs no change where it is asked for. The platform's list has the
  popover's colours (`index.css`), so its words are read in light and dark on
  every platform. Either way it is drawn as one control: what is chosen, a
  caret that says it opens, and the focus ring around both. A frame, where a
  form wants one, is the class its inputs wear. A `<select>` of its own is
  refused by `react/forbid-elements`.
- **What folds away opens by one caret.** A `<details>` draws the app's
  caret before its summary, turned down while it is open (`index.css`), never
  the browser's triangle. A summary that draws a caret of its own says
  `list-none`.
- **A screen says each thing once.** No subtitle, explaining sentence or
  helper line, and no words in a search box (`SearchField`): an icon says
  what a control is, with its name in its tooltip and for a screen reader. A
  thing's description shows where a person opens that thing. A drawing made
  to explain, such as the atlas's way of a call, keeps the words it explains
  with.
- **IME composition is never interrupted.** A key that belongs to a
  composition is the IME's, never a command. That covers every key while one is open
  (`compositionstart`/`compositionend`, or `isComposing`), and also the
  key that ends one, which WebKit (Safari, and a macOS WebView) sends after
  `compositionend` with keyCode 229. So Enter that commits a Vietnamese,
  CJK or dead-key word commits it and splits no row. The text is still read
  as it is composed (`readInlineInput`), and only formats once the word is
  over: a phone's keyboard composes every word, so a picker narrows and a key
  over the keyboard finds the whole text in the middle of one. One predicate decides
  it, `isCompositionKey` (`@kb/ui-sdk`, `lib/keychord.ts`). Every keydown
  that acts on Enter or Escape asks it: node text, field values, a
  popover's Escape, and the chat and comment boxes. "One Escape is enough"
  says when the Escape that ended one was the page's as well.
- **Load failures are recoverable, not raw.** An initial graph/workspace error
  renders a human-readable state with a Retry action and the technical detail
  behind a disclosure, rather than dumping the error.
- **Motion is a preference.** `index.css` carries one global
  `@media (prefers-reduced-motion: reduce)` block that flattens animation,
  transition and scroll behaviour across _every_ surface — the graph cross-fade,
  the canvas, the outline — so an animated surface added later inherits the
  policy for free rather than opting in.
- **Focus follows the selection.** A `NodeRow` that becomes selected takes
  focus when nothing else has it (`focusIsFree`), or from the row, the title
  or the editor the selection left, never from anything else. With no row
  selected the page's column has it (Outline editor, "The outline holds the
  keyboard"). The first Tab stop is
  a "Skip to content" link past the sidebar to the main column.
- Navigation affordances are keyboard-reachable: sidebar Home exits zoom, a
  closed sidebar is inert with focus returned to its toggle, breadcrumbs carry
  an accessible label and current-page marker, and tag chips expose real
  navigate / remove / configure buttons instead of click-only regions.

Deferred from i5 and still open: the Add-field flow, URL and
history handling, and a toast-model redesign.

### Node-scoped commands: debug fields, pin

Two questions that look like settings are actually questions about one node, and
both are answered from the node ⌘K menu rather than from a device switch.

- **Debug fields are per node.** "Show me the hidden props" (the fields whose
  nodes say show _never_, [DESIGN.md → Data model](DESIGN.md#data-model--everything-is-a-node))
  is asked of the node you are inspecting; a debug row is written wherever the
  system-write rule lets a person write it. `stores/debug-fields.store.ts` owns the set of
  node ids that answer yes, persisted with the same `loadIdSet`/`saveIdSet`
  encoding the expanded rows use (key `kb-debug-fields`); it is the only reader
  and writer, so no component touches `localStorage`. The old device-wide
  `showAllFields` pref is **deleted**, not kept alongside — one switch that
  turned every page into a schema dump was the bug. `sys.cmd.debug-show-fields`
  in the global palette now toggles the selected row (or the zoomed root), the
  way the view-mode commands target a frame.
  - **Table and Board columns belong to the frame.** A header serves every row,
    so "per node" there can only mean the frame node that owns the view; a
    row's own field rows still follow the row's own flag. One flag, two
    honest readings of "which node".
  - _Migration (intentional breakage, same idiom as `loadExpandedIds`):_ a
    user who had the global switch on has no id set to migrate to, so debug
    starts off and is re-armed per node. The stale key inside
    `localStorage["kb-prefs"]` is ignored on read and dropped on next write.
- **A managed field edits after one step.** A field its family manages
  (`sys.f.managedBy`, DESIGN.md → Data model), such as a day's period, shows
  its values at rest with a note under them, "managed by Days", and an
  **Edit** that makes that row editable until **Done**. It is friction, not
  a lock: the family's constraints judge the write when it commits, and a
  refusal is worded for the person like any other. Where only the values are
  drawn, in a table's cell, there is no place for the note: the
  field stays at rest there, and the step is on the node's own page. At
  rest its values are read and followed, and nothing edits them
  ([Field values](#field-values-one-slot-grammar)).
  `useFieldWrite`
  (`@kb/ui-sdk`) is the one reading of the write rule on the page, and its
  `ManagedNote` is drawn by the outline's field editor and, under a
  family's own row, by `provideFieldEditor`, so a family's row never has to
  know about it.
- **Pinning is listing.** `@kb/ui-sdk`'s `lib/pinned.ts` owns it: the
  seeded `pinned` node's **children** are contextual references (`sys.f.ref.target`) to the pinned
  nodes, and that list _is_ the sidebar section. `mutations.togglePins`
  appends such children or deletes them, and nothing else. A list the person
  put in Trash is no section, and the next pin brings it back with the pins it
  held; one deleted for good is made again. Either is in the pin's own write
  (DESIGN.md → [A place kb chooses is never in
  Trash](./DESIGN.md#a-place-kb-chooses-is-never-in-trash)). What
  follows is what a `pinned` supertag could not give (DESIGN.md →
  [Kinds, roles and options](./DESIGN.md#kinds-roles-and-options)):
  - **Order is data.** A tag is a set, so the sidebar had to invent an order
    and sorted by label. Children are ordered, and the outline's existing
    drag-reorder writes that order — the sidebar learned nothing about
    dragging, because `pinned` is an ordinary node you can open and rearrange.
  - **One node kind, reused.** A pin _is_ a contextual reference: the row the
    outline already renders, backlinks already count, and ⌘K already mints.
  - **A pin goes with its node.** It is there while the node is, and is left
    out while that is in Trash, where the node menu offers no Pin. Once the node is deleted for good, the pin goes
    too, but one a person wrote in or filed something under stays a row
    ([Removal](DESIGN.md#removal),
    [References to what is deleted](#references-to-what-is-deleted)).
  - **Nothing is written to the pinned node.** That is why the toggle no
    longer refuses `sys.*` targets — tagging edited the node's kind slot, so
    pinning `sys.queries` was a write to it; pointing at a node is not.
  - The list node is deliberately **not** `sys.`-prefixed, for the same reason
    `lens.all-mentions` is not: its whole purpose is to be written to.
  - **Naming collision, deliberately not merged:** an _ontology's_ pins are
    `sys.f.onto.member` props with their own Unpin control on the ontology
    page. Same English word, different field, different mechanism.
- **Recent is screen state.** The sidebar's Recent section, after Pinned
  (`order: 105`), lists the nodes an outline last stood at, a zoom or a
  node opened in a pane, newest first and ten at most, and a row zooms to
  its node as a Pinned row does. It is this browser's, as the expansion
  and the zoom are: kept in `localStorage` (`kb-recent`, in the
  `loadIdSet` encoding, in order), never written to the store, so the CLI
  and MCP never read it and viewing a node writes nothing to the graph. An
  id the graph no longer holds is not drawn, and the next visit drops it;
  a node whose page a section of the sidebar is the way to (`SidebarSection.node`:
  Trash) is no visit, as the home is none, since its row is always there;
  one [in Trash](DESIGN.md#out-of-sight) is not drawn either, and is back
  when the node is. The pickers that make a reference lead with it (The one
  node picker), and so does ⌘K ([The node menu](#the-node-menu)).
  Recents do not follow a person to another device
  (GAP [[01M7D6DPTPPKEY515V7J3FJDM4]]).

### The node menu

The node menu is the node palette (`NodeCommandPalette`), opened on a row from
its bullet, or by ⌘K on a selected or active row or page title (the title
shows the page's node). It opens at the place that shows that node: a row and
a page title both mark themselves as the menu's anchor for their instance
(`menuAnchor`), and the menu finds the instance it acts on (`menuAnchorOf`),
so no surface is a row by being one. It opens ready to be typed in, but where
nothing hovers (a finger) its filter waits for a tap, as the keyboard would
cover the commands. A row being edited stays so under it. Closed, it gives the
focus back to what had it, as the global search does: the row, or the text,
with the caret or what was selected in it as it was (`useFocusReturn`), so
what is typed next goes on there. Escape at a picker step goes back to the
commands when the step was picked from them; opened at a step (from `/`, ⌘K or
a graph's connection), there are none behind it, so no crumb leads to them and
Escape closes it. Leaving its page closes it. It lists the
commands about that node: the shell's own, the rows the page derives from the
graph (Open with…, View as…, Make default view…), and every `ui.commands`
contribution (`CommandPoint`). Each says where it is offered (`menu`):

- `{ where: "global" }`: ⌘K, which lists the command's `sys.command` node,
  a node the family's seed declares (`seededCommand`), so the graph names
  it and the command carries no label.
- `{ where: "node", group, order }`: the node menu, which lists it in its
  group, then by `order` (lower first), then in the order the commands
  came, a family's in the order its plugin loaded. Nothing in the graph
  names a node command, so it names itself (`chrome`, a label and an
  icon).

`commandsFor` is the ordered runner catalog behind both listing and dispatch.
Each entry retains its implementation provenance: the actual `CommandPoint`
registration for a contributed command, or the host handler's captured inputs
and live view-key/provider dependencies for a generated command. These are code
references, not authority inferred from writable descriptions. Contributed
command and view providers retain the kernel's effective host-bound provenance
([Declared point lifecycle](DESIGN.md#declared-point-lifecycle)); a reported
provenance record still needs independent authentication by the authority host. A missing or
ambiguous provider remains visible to an authority adapter; this metadata alone
never authenticates it. Listing applies each command's `when` predicate, while
the existing runner resolves the first matching id in catalog order. An adapter
must check that elected entry's availability, rather than selecting a later
same-id entry which happens to be offered. The catalog is read afresh, so target
changes and plugin withdrawal/replacement do not require a shortcut-node edit.

The groups, in the menu's order (`NODE_MENU_GROUPS`):

| Group     | What it holds                       | Its rows today                                                                                                                                                                                                                                                |
| --------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lead`    | how the node itself opens and shows | "Open in …" for its tag's view; "Show/Hide preview", "Show/Hide properties"                                                                                                                                                                                   |
| `make`    | what the node is and holds          | Add tag, Remove tag…, Make your own tag that extends this, Turn into query, Turn into reference… (Change reference target… on a reference), Add field, Add / Edit description, Add value…, Set field…, Make supertag, Type this reference…, Remove reference… |
| `open`    | where it opens                      | Search everything…, Open in panel, Open as workspace, Open with: …, Copy node ID                                                                                                                                                                              |
| `arrange` | where it sits                       | Indent, Outdent, Move to…, Move and leave reference…                                                                                                                                                                                                          |
| `mark`    | what marks it                       | Pin / Unpin, Show / Hide debug fields                                                                                                                                                                                                                         |
| `view`    | how its views show it               | View as: …, Make default view: …, Edit query, Add chart, Filter…, Group by…, Sort by…, Expand reference…, Count words                                                                                                                                         |
| `remove`  | removing it                         | Restore, Delete ([Trash](#trash) has its words)                                                                                                                                                                                                               |

“Group by…” and “Sort by…” open field pickers on frames whose views
declare those settings. Each pick writes the
[shown frame’s](#contextual-references) view node. Sorting uses the chosen
field in ascending order, with “Manual order” to clear it.

So a family's command takes a place among the shell's by naming it, and
the one menu builder (`listNodeCommands`) reads the place from the
command: no list position means anything, and no row is the shell's by
being listed first.

⌘K with no row anchored is the page's search (`CommandPalette`). A node
it finds opens at its page (`/node/<id>`, [Node pages](#node-pages)) in the
focused pane, wherever the node lives, by click or by Enter: the outline
is not moved home to reveal it. The page's title is then selected, so the
keyboard is on the node: Enter edits its title and the node menu's
commands act on it.

With nothing typed it leads with the nodes the person was last at
(`recentNodes`, eight, without the one the page shows), then "Commands for
…", which opens the node menu of the node it acts on, then every command of
kb's own. With words typed its rows are the one picker engine's, over every
node: kb's own `sys.*` nodes only for a query that starts with `sys.`, or
when nothing else answers, and never a view node with no name of its own
that a node names, which is only how that node is shown (_Table · Books_
beside _Books_). Two that answer as well keep their order: the node's
commands, kb's own, then the node's commands that remove it, so a word that
names both, _trash_, goes to Trash on Enter and deletes nothing. A row
starts with the node's bullet, and at its
end says what the node is, a tag or a field, or else where it lives
(`placeOf`); two rows that would still read alike add when they were last
edited. No row shows an id. A command starts with a prompt sign, and one
about a node names the node at its end. On a narrow screen a name takes a
second line and the place goes under it. The node menu's "Search
everything…" opens ⌘K, with the words typed there if there are any.

It finds the node menu's commands too: those `listNodeCommands` offers the
node it acts on — the selected row, else the node the page stands at, the
one its focused pane is shown for (`paneSubjectAt`: a zoom, or a node
opened at `/node/<id>`) — ahead of the
graph's entries, each marked with that node's label (`withNodeCommands`).
So a page's own commands are found where a person searches, with nothing
selected: on a tag's page, "Make your own tag that extends this". It lists
them only where that node's menu can open — the instance it is selected
at, else its page's title, carries a menu anchor — so a page that shows its
node without a title (a canvas, a graph) offers ⌘K's own commands alone. A
command that asks for a picker step hands over to the node menu there,
opened at that step (`setNodePaletteOpen(true, step)`). A node command that
is the node's face of a global one names it (`faceOf`: "View as: …",
"Filter…", the debug fields), and stands in its place, so one act is one
row; a global command and a node command that do different things are
named apart (⌘K's "New tag" makes a tag, the node menu's "Add tag" puts
one on the node).

**A command and a picker step as data.** A node command may hand the
palette to a picker step (`palette.openStep(id)`, `PaletteStepPoint`,
below). Through `kb-ext-sdk/page` both come in two forms. The T3 form is
the one above, with functions, handed the rows it is about
(`CommandContext.target`, a step's anchor and pick; [Outline editor](#outline-editor-i1),
"A selection is a range of rows"). The T0 form is data, which the page interprets,
so no author code runs when a person picks (`lib/command-forms`):

- `provideCommand(id, { label, icon, group, order, when, run })`. `icon`
  names one of the icons the shell's own rows draw (`IconName`), so a
  name costs the page nothing it does not already carry. `when` is a query node, by
  id: the command is offered on the rows whose id is in its answer's
  first column, once the replica has answered it (`savedQueryIds`), and
  absent, on every row. `run` is an action about the row, or a step to
  open, by its contribution's id (`{ step: "link-to.pick" }`).
- `providePaletteStep(id, { label, placeholder, icon, candidates, limit,
commit })`. `candidates` is a query node: the picker offers the nodes in
  its answer's first column, each named by its text, less the row itself.
  Nothing is minted from it. `commit` is an action about each row, and the
  pick fills each `PICKED` in its input: `{ action: "node.update", input:
{ setProps: [{ field, value: { t: "ref", v: PICKED } }] } }` links the
  row to the node picked.

An action is one shape wherever it is data (`ActionCall`, `lib/action-call`):
a key's (Keybindings), a command's and a step's. Each is called through the
page's one invoke path with the row's node as its input's `id`, under the
guards every call meets, and a failed call is told (`invokeAction`). So a
T0 command or step writes only what a person could write through that
action, with no new action to add: a link is a ref value, and `node.update`
already writes one.

### Paste and drop

What a paste or a drop brings into a row's text is offered to a chain, and
the browser's own paste or drop runs only when every handler declines it
(`lib/ingest`). A paste of text never reaches the browser: the chain's last
handler takes it as text.

- **The outline declares the chain.** `outline.ingest`, a point in the
  outline family's point definitions (`OUTLINE_POINT_DEFINITIONS`), holds
  handlers. A page half reaches it by name, through `uses` and
  `ctx.point<IngestHandler>("outline.ingest")`.
- **What a gesture carries is read once.** `Ingested` holds the gesture,
  the data's types, its `text/plain` (`text`, which every handler and a
  match's pattern read), the data of each other type it carries as a string
  (`data`: `text/html`, kb's own flavours, keyed by type) and the files:
  read from the event's `DataTransfer` while it runs, since they are gone
  once it returns.
- **A handler's match is data.** It names the gestures it takes (`paste`,
  `drop`) and the data's types (`text/plain`, `Files`). It may add a
  regular expression its `text/plain` must match. A pattern that does not
  compile takes nothing.
- **The first to make something claims.** Handlers are tried by priority,
  higher first, and in the order contributed on a tie. Each whose match
  holds is asked what the gesture makes, and the first that makes
  something claims it, so the browser's own does not run. One that makes
  nothing (null) declines, and the next is asked. So does one that throws,
  and the person is told. A handler answers at once (`claimOf`), because
  whether the browser's own runs is decided while the gesture's event
  runs; only the write comes after. While data is dragged over a row, it
  is accepted when some handler takes its types; its data cannot be read
  until it is dropped.
- **A handler never writes.** It says what the gesture makes, as data
  (`IngestOutcome`), and the page writes it at the row: the node the
  row's text is (`shownNodeId`). It makes one of three things:
  - **Nodes**, as text in an outline format, with the format it is in
    (`{tree, format}`; DESIGN.md → Outline formats). The page
    adds them after the row through `node.addTree`, in one transaction,
    under the guards every call meets, and puts the caret at the end of
    the last the server answered, once that row reaches the outline, with
    every row it made that has rows under it open, unless the person has
    typed on or gone elsewhere meanwhile: then the caret stays. It
    always names their parent: a top-level row's go to the
    top level (`parent: null`, at its end), never to the capture target
    an omitted parent would mean. An empty row (as "A row left empty goes"
    has it) is where the person meant them to go: they take its place, and
    it is deleted once the server has taken the tree, if it is still empty
    then. A refused tree leaves the row. A paste is one undo step from when
    its nodes are drawn, so one made while kb is away is taken back in its
    turn, and a refused one is no step: undo removes the nodes it made, with
    whatever was put under them since, and gives the empty row back, and redo
    makes the same nodes again.

    **A paste always lands.** The page asks for what is not here to stay
    text (`unresolved: "text"`, DESIGN.md → Outline paste): `#design` stays
    `#design`, `owner:: Sam` stays that text and `[[Project Apollo]]` becomes
    its words, while a tag or a field that is here becomes one, and a
    reference by id, or to another pasted row, stays a reference.
    When something stayed text, one info toast says what: "Pasted 3 nodes.
    #123 and #design are not tags here, so they stayed as text."
    (`pastedNotice`).

  - **A file**, kept as an asset and linked from the row's text
    (`attachFileToNode`).
  - **Text**, put in at the caret the way typing is. The text host that
    took the gesture inserts it at its selection and reads the row back
    through the one input step (`readInlineInput`), so the row's text undo
    takes it back as it takes typing back.

  A write that fails, such as a tree whose place is gone, is told, and
  leaves nothing.

- **The outline's own handlers are contributions.** It contributes five, as
  any family would:
  - the paste of kb's own rows (`PASTE_KB_OUTLINE`, priority 100, above a
    family's): the `application/x-kb-outline` flavour a copy of rows puts
    (Outline editor, "Copy, cut and Copy as…"), read as JSON, so the copy
    lands with its tags, fields, references and contextual references as
    they were, as new nodes (DESIGN.md → Outline formats, "A paste back
    makes copies"). It declines a tree that names a node, a tag or a field
    this store does not hold, as a copy from another kb does, so the next
    handler reads its Markdown instead of the paste failing.
  - the paste of kb's own text (`PASTE_KB_TEXT`, `@kb/ui-sdk`, priority
    100): the `application/x-kb-text` flavour a text selection's copy puts
    (Outline editor, "Copy, cut and Copy as…"), its source with references
    as tokens. It makes text, which the host puts in at the caret as it puts
    any pasted text, so a reference copied out of a row is a reference
    again. It is not normalised, since it is kb's own source already. A
    canvas card binds it beside `PASTE_TEXT`.
  - a reader can claim pasted text by giving a `pastePattern` on its
    format. The build compiles each pattern once and rejects an invalid
    pattern by format id. It takes a match only if its reader accepts the nesting with
    unresolved marks left as text. The outline claims lists this way, Tana Paste
    (`%%tana%%`), or two or more lines that are each a `-`, `*` or `+`
    item, nesting by indent, read by the Markdown codec, which reads all of
    that as it stands.
  - the first file from a drop or first image from a paste (`ATTACH_FILE`),
    appended to the node as a Markdown attachment.
  - the paste of anything else, as text (`PASTE_TEXT`, `@kb/ui-sdk`), last
    of all (priority -1, below every family's). `pastedText` normalises the
    paste's `text/plain`:
    - every line break becomes `\n`;
    - a non-breaking space becomes a space;
    - one trailing line break is dropped.

    A copied line carries a trailing break, and in the row it would open an
    empty last line. The browser's own paste kept that break, with the caret
    after it. WebKit also wrote rich HTML's spaces as U+00A0, which look
    like spaces and match none.

  Only a list is the outline's to claim as nodes. A paragraph is never read
  as an outline: its lines are one text, so it pastes as text into the row
  (`PASTE_TEXT`). So does a list whose lines nest under nothing, as a cut
  out of a longer list may leave. Plain text reads as an outline only when asked to
  (`kb add --outline --format plain`): a paste never claims it, since every
  line of a paragraph would become a node.

- **A family's handler is a transform** (`provideIngest(id, { match,
priority, transform })`): its match as data, and its text as outline
  paste text, or null to decline. What the outline makes of it is the
  nodes it says.
  A family claims before the outline's own list paste by a priority above
  0; `checklist` in kb-extensions turns a Markdown checklist into rows with
  a `done` checkbox.

  The transform is page code: T3, labelled as page power on the trust
  sheet as a page half is. Its shape is text in and outline out, so moving
  it into the isolated frame (`connect-src 'none'`), where it can see the
  clipboard but send it nowhere, will change where it runs and not what an
  author writes. GAP [[01M73WFP42V98AA4VRG8JBQQ2N]].

- **A text host offers each gesture through its port** (`IngestPort`,
  bound by the surface that draws it). A row's port is the chain at that
  row (`useRowIngest`). A canvas card takes attachments and pastes
  text through the same handlers (`ATTACH_FILE`, `PASTE_TEXT`).

### UI points: routes and views

The UI is assembled from contributions to the browser's `@kb/plugin` kernel
(`@kb/ui-sdk`'s `lib/plugins.ts`), and five points hold them: `RoutePoint`, `ViewPoint`,
`SidebarSectionPoint`, `DockPoint` and `OverlayPoint`. This section is the one statement of
the first two; [Docks](#docks) states the last two.
The plan they come from is
`docs/waves/2026-09-24/briefs/plugin-composition.md`, and this is its
phase R1.

**A view is the concept, and a page is a route to a view.** A graph page and
an ontology that shows the graph are one thing: a projection of the graph,
rendered in a box the host owns. So there is one point for it, and routing is
a separate point that only points at it.

- **`ViewPoint`** (`ui.views`) holds a `View<P>`: its `key`, the `placements`
  it can fill, a `sample: P` (the params the contract suite mounts it with),
  and `Component`, which receives `{ params: P, host: ViewHost }`. A view owns
  no route and no chrome. A page view no route opens may say how a page it is
  the whole of is framed (`frame`): the outline and core's read view scroll.
- **`RoutePoint`** (`ui.routes`) holds a route: the `view` key it renders,
  `match(path) → P | null`, and, from those params, the shell `frame`
  (`scroll`, `fixed` or `full`), the `pendingTitle`, and an optional `Chrome`
  (a bar the shell renders outside the scroll region, such as the ontology
  scope bar). A route owns no page component. A pane resolves its path to
  the first route that matches, then renders that route's view through a
  `<ViewSlot>` at placement `page` (`PaneFrame`, Panes and layouts below). A
  path that no route owns is not found. A route may name its `entry`, the
  path that opens its view with nothing chosen, which a pane's view
  switcher offers. A host that shows a view no route led it to (a node
  opened in its default view) frames that view's page as the route that
  opens the view frames it (`pageFrameOf`), else as the view's own `frame`
  says, and lets it fill its box when neither says.
- **`ViewHost`** is what a host guarantees a view. It is never a store and
  never `ctx`. It carries `placement`, which is `page` (the view fills
  the box its host gives it: the shell's page, the graph's canvas) or
  `inline` (the view sits in the outline's flow, under the row of the frame
  it shows) or `preview` (the view draws a node in a small fixed box under
  its row; a contribution never lists it — `provideView` offers it because
  the view's key says `preview`, the one statement of it) or `row` (the
  view draws a node's row in place of its text, for the nodes of a tag
  that names it; the host hands it the row as `row`, see Row views below).
  The placement and what comes with it are one union (`Drawn`): a host at
  `row` hands a row, and a host anywhere else hands none, so neither a
  slot at `row` without a row nor a row at a page types, and a slot that
  untyped code hands one anyway shows its fallback at `row` and drops the
  row elsewhere. And, when the host draws the view from a view node, that node
  (`viewNode`, which the slot takes and the node route passes): where a view
  that edits its own settings writes them (the chart's spec editor). A view
  drawn from a view type or from code has none. The rest of the host contract (size, appearance, reduced motion,
  and the other placements) arrives with its first consumer
  (GAP [[01M3EZR20H0CDF5MD01M2S26C5]]). Nesting is separate from placement,
  and it is already live: the ontology's view embeds the graph and outline
  views, each in a page-placed slot inside the shell's page slot, and the
  outline shows each frame's children in an inline slot. The slot owns the
  depth guard (promise 6).

**Keys.** A `ViewKey<P>` is made once, by `viewKey("<namespace>.<local>", params)`,
and is compared **by identity**, like `Service`, `Event` and `Point` keys. A
key with the same id that was created somewhere else is a different key.
`params` is an Effect `Schema` decoder of `P`: the view's settings, stated
once. It is what types `P` for the compiler, and it is read at run time: a
host decodes the view's stored config through it (`paramsFrom`, which keeps
only the settings the key declares), a settings panel asks it which settings
the view reads, and the contract decodes each view's `sample` with it. A view
that renders from the store alone declares `NoParams`. A key also names the
view in data: `option` is the id of the option node that stands for it in
the store (`sys.view.<id>`, derived from the id, so the two cannot disagree),
and `config.read(props, host, report)` reads stored props into the input
`params` decodes (`paramsFromProps`), for the node the view is shown for;
`config.write` is its inverse (DESIGN.md → View nodes). A frame view reads
the `sys.f.view.*` settings, a renderer the lens props, and a view whose
settings nothing stores reads nothing.
`provideView(key, view)` builds the
contribution under the key's local id, and `provideRoute(route)` builds a
route under its view's local id. A plugin's namespace is therefore the key's
namespace, and a view contributed under any other id cannot be found by its
key, which the contract suite reports.

**Asking.** `useView(key)` returns the `View<P>` provided under the key's id
only when that contribution's key is this very key object. That identity
check is the one place an erased view is read as `View<P>`, and it is the
same trust `asKeyType` spends in the kernel. `paramsOf(route, key)` reads a
matched route the same way: it returns the route's `P` when the route renders
this key, and `null` otherwise. A sidebar section uses it to know whether the
current page is its own, without naming an id as a string.

**The slot's promises.** `<ViewSlot view params placement fallback subject?
pending?>` is the only way to render a view, both for the shell's page and
for one plugin embedding another's view. `subject` is what the host shows the
view for (a frame's id, a perspective's), where it may show the same view for
another.

1. It renders the view provided under `view`, with `params` and
   `host = { placement }`.
2. It renders `fallback` when no view is provided under that key, when the
   one there was made with a different key object, or when the view does not
   offer `placement`. `fallback` is a required element, so a slot never
   renders nothing. This is live: unloading the owning plugin switches the
   slot to its fallback, and reloading it brings the view back.
3. It wraps the view in its own `ViewErrorBoundary`, reset by the key's id
   and the `subject`. A view that throws shows `ViewError` in its own box,
   and the host around it stays up.
4. It wraps the view in its own `Suspense`, showing `pending` in its box
   while the view's code or data loads (by default a quiet token-coloured
   placeholder; the shell's page passes its own loading state), so a host
   that embeds a lazy view never blanks a boundary above it. A load that
   fails and knows how to be tried again (`RetryableError`, from
   `lib/kept-load`) is told so by the boundary's "Try again".
5. It adds no DOM of its own, so the box is exactly what the host gives it.
6. It knows the slots around it, outermost first, as a chain of links
   (`SlotChain`: each slot's view and subject), through a React context that
   only the slot writes, and renders only when `slotRenders` says so
   (`lib/view-key.ts`): not when any slot around it shows the same view for
   the same subject, which is a cycle however many other views lie between,
   and not past `MAX_VIEW_DEPTH` (32), a safety net against runaway nesting
   of ever-new subjects. A list's rows each showing their frame as a list
   are links for other subjects, so they are no cycle. A view that embeds
   itself, directly or through another view, stops at the first repeat. The
   chain is the slot's to keep; it is not part of `ViewHost`, because no view
   reads it. The keyboard walk asks the same rule of the chain it walks,
   starting from the chain around the outline's root frame, which the outline
   host hands the store, so it never offers a row a slot refused to render.

**Views are soft and services are hard.** A missing view never makes its
consumer `pending`. The consumer shows the fallback. A computation that
another plugin must have is a `Service`, injected in `inject`, and it makes
the consumer pending while its provider is off. Use that form only when a
hard dependency is what you mean.

**Where keys live.** Every view key kb provides, with its param types and the
settings it reads from a view node, is data in a `scope:shared` package, with
no React and no store: core's in `@kb/views` (`packages/domain/views`), one
module per plugin namespace; the graph's in `@kb/graph`; a family's in its
shared package (`@kb/canvas`, …). The server holds the same keys, to list, check
and render views (DESIGN.md → View nodes), so a key is never written twice.
Any zone may import the package. A host imports the key and never the
component. That is how the ontology embeds the graph and the outline
(`components/ontology/surfaces.tsx`) without importing either one.

**Families of views.** Some views are alternatives a host chooses between by
config. A family's key extends `ViewKey` under a discriminant, `family`
(`graph.renderer`, `outline.frame`), with what that host must know before it
renders one; keys are data (`@kb/views` knows no kernel, React or
store). A picker names a view by its key's `label`; how it shows it
(`picker`: its `order` among the family, and where the family has them an
icon and a `sys.command` node) is presentation, so it is part of the view's contribution, not of its
key; `provideView` requires it for a key with a `family`, and takes none
for a key without. A family is enumerated one way: `familyViews` over `ViewPoint`, which
keeps the views of that family that are provided, in `picker.order`. While
config is text, a view goes by its key's local id (`localIdOf`), which is
how the stored name resolves to the key among them.

- _Graph renderers._ Each renderer is a view whose `RendererKey`
  (`@kb/graph`, `views.ts`) adds its capabilities, encodings and whether
  it moves links. Its params are the lens every renderer draws through
  (`LensParams`), then the `LENS_SETTINGS` it draws with, so the settings
  panel enables exactly the settings its params declare. A graph view node's `sys.f.view` names it by its key's `option`
  (a neighbourhood's `lens.renderer` names the renderer it hosts the same
  way); the renderer switch lists the renderer views provided. The graph page decodes the perspective through the
  renderer's params and draws it through a `<ViewSlot>`. What the renderer
  draws from beyond its settings (the extracted graph, selection, camera and
  search) is not config, so it travels in the page's `GraphFrame` context,
  never in the params; a renderer view outside a graph host says there is
  nothing to draw. The graph page is one graph host, and a node's
  neighbourhood (`graph.neighbourhood`, below) is another. The renderers' components load in their own chunk,
  prefetched when the graph page loads; a renderer view suspends in its own
  slot until the chunk arrives, and a failed load is tried again from that
  slot's error.
- _Frame views._ A frame's children are shown by one of six frame views,
  each a view at placement `inline`: the outline's list, which nests them,
  and the collections family's table, board, cards, list with detail and
  calendar (`@kb/collections-ui`), which lay them out as a node set inside the
  outline that hosts the frame. Every frame view's key is made by
  `frameViewKey` (`@kb/views`, `outline.ts`): its page is the outline at its
  frame, and the first four keep the id they were first stored under, in
  the `outline.` namespace, so a collection view answers to that id as an
  alias of the one its plugin contributes it at. The keys carry the one trait the row walk needs
  beside the params: how the view lays rows out (`outline`, nested; `rows`;
  `columns`; `detail`, a run with one row's page beside it; `calendar`, a run
  grouped by the days it shows). The frame's first frame view node (DESIGN.md → View nodes)
  names the view, and `frameViewOf` (`@kb/ui-sdk`'s `lib/frame-view.ts`)
  looks that node up in the schema (`frameViewNodeOf`, the one test of what
  a frame's view node is, which every reader shares), resolves its view
  among the frame views provided, or the next of the chain that can be shown
  (DESIGN.md → View nodes) when there is none, and
  decodes the view
  node's props, over what its default view says, through that view's params,
  so the view gets exactly the
  settings it reads. So a frame whose view's family is switched off is a list,
  with a list's rows and keys, and its view node stays. A host
  that already selected the view node from the store (`useFrameView`) hands
  it to `frameViewThrough`, the same resolution without the lookup. What
  `frameRows` does with the rows follows from the params: every view
  narrows them by its filter (DESIGN.md → View nodes), and a view sorts, groups its columns by a field, or pages exactly
  when its params declare `sort`, `groupFieldId` or `pagesize`. The
  toolbar, the node menu and the `view-as` commands list the provided frame
  views by their pickers. A view has one icon wherever it is
  picked, and no two frame views share one. Every one of them, the toolbar's settings
  included, writes the frame's view node (`planEditFrameView`), making it on
  the first edit; none writes the frame's own props. A view node's
  settings are fields its seed hides from field rows (DESIGN.md → Data
  model → field visibility), since the toolbar draws and writes them; its
  debug fields show them where it is filed. What the toolbar offers, and
  where it stands, is [The view toolbar](#the-view-toolbar). A field is
  picked from those the frame's default view names (DESIGN.md → View nodes),
  then the rows' own, those their tags template first; one that is read off
  the graph, such as who refers to a row, is only shown, since no row holds a
  value to sort, group or filter by. A view
  naming no fields shows its default view's, else those the rows' tags
  declare, and "Default", offered while it names others, names none again. A
  board with no group
  field lays its rows out as lanes (_Lanes_, below). A view node is
  one node however many hosts name it, so editing it — from any host's
  toolbar or its own row — edits it for every host that names it; a host
  that should differ names a view node of its own.
  _A view under a row._ A frame view drawn under a row is a child of the
  row, so its box starts where a child row's box starts (`indentStyle` at
  the children's depth), and its parent's guide line, in the parent's glyph
  column, runs beside it and never through its card or rows. A view that
  takes the room on a centered page (a table, a board, a calendar;
  `useViewBreakout`) breaks out by where it sits (`BreakoutReach`): the
  page's own frame (depth 0) spans the scroll region, a gutter on each
  side; a view under a row (`FrameSubject.depth` above 0) keeps its left
  edge on its box and reaches only to the region's right edge
  (`trailing`), so a list's rows, a cards grid, a table and a board under
  the same row start at one left edge. A table, a board or lanes wider than
  that scroll sideways (`ViewBreakout.scroller`), and the edge past which
  more columns lie fades.
  _A cut edge fades._ Where a view cuts its content off in a scroller, the
  edge past which more of it lies fades, across or down (`EDGE_FADE_CLASS`,
  measured by `useEdgeFade`, the kit's one mechanism for it), so what is cut
  is seen to go on. An edge with nothing past it does not fade, and a fade
  takes at most a fifth of the box, so a small one keeps its words. What the
  keys give the focus to is brought clear of it, ring and all, unless it is
  wider than the room between the fades. What a press gives it to stays under
  the pointer, so the second press of a double-click lands where the first did.
  The store's row walk (`visible-instances`) and the command registry read
  the same enumeration from the UI kernel (`@kb/ui-sdk`'s
  `providedFrameViews`, the frame views `ViewPoint` holds now), so a frame
  view a plugin provides is walked and offered while it is loaded and not
  after. The frame a view shows (its id, instance key, query rows
  and depth) is not config, so it travels in the host's `FrameSubject`
  context (`@kb/ui-sdk`'s `lib/frame-subject.ts`). The host says which
  instance each of the frame's rows is drawn at (`rowKey`: a query's result
  under the query, a child under the frame's instance), so every view, the
  walk and a new row's caret name a row alike. The subject also carries
  what the host draws each row with: a view lays the rows out, and the host
  edits each row's text (`RowText`) and keeps how many pages of them are
  revealed (`pages`, `revealMorePages`), which row a detail view shows
  (`detail`, `showDetail`) and which day a calendar is open at (`day`,
  `showDay`). The children a row shows, in
  their own frame view, the host draws as it draws them under a row in a
  list (`RowChildren`, the children and the ghost row that adds the first):
  it is the one way a frame view asks its host for a row's children, as
  `addRow` is the one way it asks for a new row (_Adding to a frame_).
  The outline's own rows draw their children with the same component, and
  a lane draws its rows with it. A row's fields are drawn with the
  page's field editor (`useFieldEditor`, the `FieldEditorService` the
  outline provides while it is loaded), the one editor every surface that
  shows a field draws it with, a frame view's cells and cards and the
  agent's settings in its dock alike. So a frame view of
  any family lays out rows the outline edits, and draws exactly the rows the
  keyboard walk reaches. Its row chrome reads the page's selection and the
  rows' expansion through `BrowserHost` (`useIsActive`, `useIsSelected`,
  `selectNode`, `toggleCollapse`). The outline builds the subject once
  (`outlineFrameSubject`). Every outline host (the outline's root, a row of the list, a
  query's projected results) renders a frame view through `FrameViewSlot`,
  with the frame's id as the slot's `subject`, so a list of lists is a chain
  of links for other frames, never a cycle (promise 6). A query's results
  in the list view are the one rows
  the list draws itself, as references, through the query row's
  `renderNode`.
- _Groups._ A view whose params declare `groupFieldId` (the board) draws
  a group for each value of that field. A field that declares its option
  set (its children; DESIGN.md → Field types) has a group per option, in
  the field's order, whether any row holds it or not. Each other value a
  row holds follows, by label, and "No <field>" comes last, for the rows
  that hold none. A group's header shows how many rows it holds after the
  view's filter. Two more settings sit beside `groupFieldId` on the view
  node, and the view declares them with it:
  - `collapsed` (`sys.f.view.collapsed`) lists the folded groups, one text
    per group, the group's key: `ref:<id>` for a node, so a renamed option
    stays folded; `str:`, `num:` or `bool:` and the value for a literal;
    `__empty__` for "No <field>". A key for a value no group has now does
    nothing and stays.
  - `hideEmpty` (`sys.f.view.hideEmpty`) leaves out the groups no row
    falls in.

  A folded group keeps its header and count and draws none of its rows, so
  the row walk (`frameRows`) skips them too. The header's chevron is a
  button with `aria-expanded`: Tab reaches it, and Enter or Space folds or
  unfolds the group. The fold is written to the view node, so it holds in
  every host that names that view node and after a reload.

  A row moves to another group by its value: dragged onto the group, or
  with ⌘⇧← and ⌘⇧→ on the selected row, to the group before or after its
  own as the view draws them, skipping folded ones, and nowhere past either
  end. The move is one page write (`moveToGroup`): the row's values of the
  field are replaced by the group's value, or removed for "No <field>", so
  one undo puts it back, and the selection stays on the row. Over a range
  the keys move every selected row one group over from its own, a block
  shift: on a calendar each row moves a day. A row with no group on that
  side, past the last one or in no group, stays where it is. The moves are
  one write, so one undo, and the selection stays on the same rows, since a
  row's instance does not name its group. Rows of a
  query's results do not move, as they do not drag, since the value may be
  what the query matched. The walk says which groups are beside a row's
  (`VisibleInstance.group`), from the groups `frameRows` lays out, so the
  keys move a row only where the view draws one.

- _Lanes._ A view that declares `groupFieldId` and has none set lays its
  rows out as lanes, side by side (`laysOutLanes`, `@kb/views`). Each row
  heads a column: its text, as a card's is drawn, over the rows under it,
  which the host draws as it draws them under a row in a list
  (`RowChildren`), in the row's own frame view, so they edit and nest as in
  the list. A lane always shows its rows: its head does not fold, and its
  bullet opens it. Choosing a group field turns the lanes into columns. The
  row walk nests a frame in lanes as it nests a list: each lane's head,
  then its rows, then the next lane. The keys follow that nesting, with the
  lane as the outer level:
  - ↑ and ↓ walk a lane's rows, and on into the next lane;
  - ← and → on a lane's head select the lane before or after it, and do
    nothing at either end;
  - Enter on a lane's head selects its first row; on a lane with no rows
    it edits the head's text, as Enter does on any row;
  - Esc on a row inside a lane selects that lane's head;
  - on a row inside a lane, ← and → close, open, climb and descend as in
    the list, and climbing from a top row reaches the lane's head.

  The walk says which lane an instance is in (`VisibleInstance.lane`: its
  head and the heads before and after it), and the selection's intents
  read that.

- _Calculations._ A view whose params declare `calc` (the table) ends in a
  calculation row, a cell under each field column. `calc`
  (`sys.f.view.calc`) is one JSON text of field id → calculation, as
  `colwidth` holds widths. `count` (the rows holding a value of the field)
  is offered under every field column. `sum`, `average`, `median`, `min`
  and `max` are offered under a number column (the field's type is
  number), over each row's first number value, as sorting and display read
  the first value. A calculation counts every row the view's filter
  leaves, on every page, not only the page drawn. A cell with none offers
  "Calculate", a [quiet action](#a-quiet-action-shows-and-presses-together).
  A cell with one shows the calculation's name,
  the button that changes it, and its result, the button that copies the
  number as shown (`copyText`). Either way the choices, and "None", open in a
  menu under the cell, the one the toolbar opens for the column
  (`calculationSetting`). A stored calculation its column no longer offers
  shows nothing, and stays.
- _Adding to a frame._ Where a frame's rows are drawn by something other
  than the list's own rows, its add row
  ([A ghost row is an add row](#a-ghost-row-is-an-add-row)) makes a row that
  belongs there, so it shows where it was asked for:
  - a query's results, in the list or a projected view, end in one; the node
    it makes carries what the query requires (as `node.add`'s `matching` does,
    DESIGN.md → Query layer → What a match requires) and goes where the query
    places it (`child-of`), else where captures go;
  - a projected view of a node's own children (a board, cards, a table,
    lanes, where the row is a new lane) adds a child of that node;
  - a group of a board adds its value too, the "No <field>" group none;
  - the view's own filter adds what it requires, read the same way
    (`requirementsOf`);
  - a lane's head adds its first row as the head's rows do in the list:
    `RowChildren` draws a row's children, and the ghost row that adds one
    while it has none, wherever it is drawn.

  A row made by key belongs where it is made, so it holds the same, in the
  write that makes it. Beside one of the frame's own rows (Enter in a card's
  text, `o`, `Shift+O`) it has the value of the card's group and each value
  the view's filter asks: the walk says what that is
  (`VisibleInstance.beside`), and nothing for a query's results, whose rows
  are made where the query places them. As the first or the last row under a
  node (New node, what is typed on its page, Enter on its title or at the end
  of its open row), it has what the filter of the view its rows are shown in
  asks. When the row would not be shown there, none is made and the toast
  below says why, so an Enter leaves the text whole; the second half of a
  split text is judged with its words.

  A view asks its host for the row with the conditions of where it was
  asked (`FrameSubject.addRow`: its filter, and a group's value as
  `field-is`); the host adds the frame's own part (what the query asks, or
  the frame as parent), so it is the one way a frame view adds a row, as
  `RowChildren` is the one way it draws a row's children. The node is made empty, with its caret in its text where the view draws
  it (`rowKey`; a query's result once the query has answered it), and is transient (Outline editor): left empty, it is pruned. One
  write makes it with everything it carries, so one undo removes it. When
  the row would not hold what the query, the filter or the group asks (a
  choice between values, a text), or the query is written so that its
  conditions cannot be read, nothing is written, what was pressed keeps the
  keyboard, and a toast names what a new row does not hold, in the query
  builder's words. A query that shows its first results only
  (`sys.f.query.limit`) and has that many adds none either, and says so: a
  new row's place among them is the query's to give. A frame that pages its
  rows (`pagesize`) draws a row this session made whatever page it falls on,
  and the row it was split from, in their order after the pages shown, so a
  row made in a long table is there to be written (`FrameSubject.made`); the
  write path tells the editor of it before it opens it (`markTransient`).
  What decides a row is in the page's own code, so one is added while kb is
  away. The add row is a button reached by Tab and pressed with
  Enter or Space, named for where it adds ("Add to Doing", "Add to
  Research", "Add a result").

- _List with detail._ The detail view (`collections.detail`) lays a
  frame's rows out as a list beside one row's page: the list on the left,
  each row its bullet and text as the host edits them (`RowText`), and on
  the right the row it shows, as its page shows it: its text as the title,
  its fields with the page's field editor, and its children with the
  ghost row that adds the first, as the host draws them under a row
  (`RowChildren`). The
  row it shows follows the selection: selecting or editing a row of the
  list shows it, and it stays shown while the selection moves into its
  page or off the frame. Which row is shown is the outline's screen state
  per frame, kept for the session and never written to the graph, as the
  pages a frame has revealed are: the host keeps it and hands it to the
  view (`FrameSubject.detail`, `showDetail`). A row it holds that the
  frame no longer shows, or none, shows the first (`detailRowOf`,
  `@kb/views`), which the view and the walk both read. The row walk nests
  the shown row's children after it, as a list nests an open row's, so ↓
  from the shown row walks into its page and on to the next row of the
  list, and ← from a top row of the page climbs back to it. The view
  declares filters and sort, as the cards do, and ends in an add row (_Adding
  to a frame_). In a frame narrower than 480px the page stacks under the
  list. ⌘K offers it as "View as: List with detail", as the other frame
  views are offered.
- _Calendar._ The calendar view (`collections.calendar`) lays a frame's
  rows out by a date field, over a day, a week or a month, with the rows
  holding no date in a list beside it. It is a grouping (_Groups_) whose
  groups are days: the days it shows, in order, each holding the rows whose
  date field's first value is that day, then "No <field>" for the rows
  with none (an empty or unreadable date counts as none). A row dated on a
  day it does not show is not drawn, and the row walk does not reach it.
  Two settings sit on the view node beside the filters:
  - `dateFieldId` (`sys.f.view.dateField`), the field the rows are dated
    by. The view toolbar offers the rows' fields of type date. With
    none chosen, every row waits in the list and the calendar says to choose
    one, with a button that shows the toolbar.
  - `span` (`sys.f.view.span`): `day`, `week` or `month`, a month when
    none is stored. The calendar's own header switches it, a segmented
    control as the routines calendar's.

  Which days it shows is the outline's screen state per frame, as the row a
  detail view shows is: the day it is open at, today until one is chosen
  (`FrameSubject.day`, `showDay`), kept for the session and never written.
  A week starts on Monday, and a month shows the weeks that hold its days.
  The header's ‹ and › step a span back and on, and "Today" opens at today;
  its title names the range. `frameRows` lays out the days from the span and
  the open day (`daysOf`, the one statement of a calendar's days, which the
  routines calendar reads too), so the view and the walk show the same
  rows: the days in order, each day's rows in the frame's order, then the
  undated ones.

  On a centered page a calendar takes the room a board does, spanning the
  scroll region (`useViewBreakout`). The list sits beside the days in a
  calendar at least 900px wide, and under them otherwise. Both stand on the
  page's ground, as a table does, so a backdrop never runs through a day.

  A day draws its number, today's on the primary fill, and a chip per row:
  the row's text as the host edits it (`RowText`), drawn as the routines
  calendar draws an instance (`calendarChipClass`, the one class list both
  chips are drawn with: radius, inked edge, label type and density), so the
  two calendars read as one family. To a finger a chip is 24px tall.
  A month lays its days in a grid of weeks, the routines calendar's month
  grid (`MonthGrid`). Every cell is one height, so a busy day never grows
  its week: a chip's text takes two lines at most, cut unless it is being
  edited, and a cell with more rows than it shows scrolls them under its
  number, every row still drawn, so the rows the walk reaches are the rows
  drawn. The edge that hides more of them fades (_A cut edge fades_).
  A week lays its days as seven tall columns side by side, and a day as one
  column the calendar's width; a column lists its rows whole, wrapping, and
  ends in an add row. In a frame narrower than 480px a week stacks its days.
  A date field holds a day and no time (a local `YYYY-MM-DD`, DESIGN.md →
  Data model), so a calendar has no hours to lay out; the routines
  calendar's time grid is for its timed instances.
  On a phone (the narrow viewport, `useNarrowViewport`) a month is too
  narrow for chips: each day is a button with its number and a dot per row,
  three at most, that opens the calendar at that day, and the open day's
  rows list under the grid, whole, ending in an add row. Only that day's rows
  are drawn, so when the keys select a row on another day the calendar
  opens at its day, and the selected row is drawn. Paging to the month of a
  row selected before opens the day paged to, not the row's.

  A row is dated by moving it to a day's group: dragged from the list or
  another day onto a day, which sets the date field to that day in one
  page write, so one undo puts it back; dragged onto the list, its date is
  removed. On the keyboard, ⌘⇧← and ⌘⇧→ move the selected rows a day back
  or on, each from its own day (_Groups_), and past the days shown the
  calendar opens at the head row's new day, so it stays drawn and selected; ⌘⇧← on a row in the list
  moves it onto the day the calendar is open at. Each day has an add row
  ("Add to Fri, Nov 14"), which adds a row holding that day (_Adding to a
  frame_, the day's value as `field-is`): at the foot of a column, and in a
  month's cell a "+" shown while the pointer is over the day or focus is in
  it, and always on a touch screen. The list ends in one too, adding a
  row with no date. ⌘K offers the view as "View as: Calendar".

  Open: the routines calendar's synced events (#194, Google Calendar) are
  dated nodes too. Whether a calendar over a date field should show them,
  or the routines calendar should become this view over their dates, is
  the owner's call later; nothing here is designed for either.

**The contract.** `src/view-contract.test.tsx` runs over every view that the
built-in and optional UI plugins contribute. A new view joins it by being
registered. For each view the view must: be found by its key; have a
`sample` that its key's `params` decodes; mount in a slot with its `sample`,
in each placement it offers, and show neither the fallback nor the slot's
error (a family's view outside its host shows its own empty state: no graph,
or no frame); show the fallback while its owner is unloaded
and come back when the owner reloads; have a throw from a provider under its
key contained by the slot; stop at the first repeat when a provider under
its key embeds that key again; and, once settled, leave nothing behind in its
box or elsewhere in the document when it unmounts. "Comes back" means
settled, with neither the fallback, a suspended state, nor an error showing.
The route table in `ui-plugins.test.ts` also checks that every route renders
a registered view that offers `page`. The slot is checked on its own too: a
view shown again down its own tree for other subjects renders up to
`MAX_VIEW_DEPTH`; a cycle through another view stops at its first repeat; a
view that suspends waits in its own box; and a view whose code failed to
load loads again when its error is retried. The remaining properties (sizing,
disposal of instrumented resources, appearance, reduced motion and bad
config) are deferred with the host contract, in the same gap as above.

**Decisions.** These are the defaults R1 takes for the brief's open
questions. Each one can be overridden.

1. _Name._ The concept is called **view** (`ViewPoint`, `ViewKey`,
   `ViewSlot`). "Lens" already means a graph perspective, and "embed" names
   the consumer's act, not the thing. The overlap with the outline's
   `sys.f.view.*` prefix is accepted: those modes are views now
   (Families of views).
2. _Where built-in keys live._ In `@kb/views`, as above: the package split
   this decision anticipated, made so the server holds the same keys. A key
   is data, so the package never pulls in the kernel, React or a store.
3. _Which nodes get embeds._ Per-node refs only (`sys.f.views`), decided in
   A1; DESIGN.md → Kinds, roles and options → View nodes.
4. _Neighbourhood direction._ The union of both directions, decided in A1;
   stated in the same section.
5. _Isolation._ Views are trusted and run in the same realm. Each one is
   contained by its slot's error boundary and its fallback. Untrusted code
   is the code view's, which runs in a sandbox frame inside its own view
   (Code views below; DESIGN.md → Sandbox).

**View nodes (A1).** A view someone chose is a node (DESIGN.md → Kinds,
roles and options → View nodes): its `sys.f.view` names the key whose
`option` it is (`viewKeyOfNode`), and its props are that view's params for
the node it is shown for (`paramsFromProps`). A code caller's params are
checked by `tsc`; nothing decodes them at the slot.

- _`graph.neighbourhood`_ (graph plugin; `inline`, `page`) draws the
  neighbourhood of `root` — the nodes within `hops` of it along the edges of
  the kinds `edges`, which it draws — by hosting a renderer view the way the
  graph page does: it extracts the graph (`extractNeighbourhood`, the page's
  extraction of a lens focused on `root`), provides the `GraphFrame`, and
  draws the renderer named by `renderer` with `settings` in a page-placed
  slot filling its box, for `root`. Unless its lens says (`lens.edge-labels`),
  it names each link while it draws no more than 60, since what joins the
  nodes is what it is opened for. Stored, its root is `lens.focus`, else the
  node it is shown for.
- _`outline.snippet`_ (outline plugin; `inline`) is a read-only glimpse of
  the outline under `root`: its text, then descendants `depth` levels down,
  at most `maxRows` rows. Stored, its root is `lens.focus`, else the node it
  is shown for.

These points, and `ViewSlot`, live in `@kb/ui-sdk`
([Extension UI halves](#extension-ui-halves)), so a plugin package contributes
and embeds views through the package, as the shell does.

### Docks

A dock is chrome, like a sidebar section, not a view. It is a tool window
at the workspace's right edge, beside every page, and it shows no
projection of the graph. A plugin contributes it to `DockPoint`
(`ui.docks`) as `{order, label, icon, Component}`. The shell (`src/docks.tsx`)
draws one toggle per dock in the workspace header, in `order`, and the open
dock in the row beside the page. At most one dock is open (`openDock` in the
ui store, transient). Below 768px the open dock floats over the page, as the
sidebar does; unlike the sidebar, which is there to go somewhere from, it is
worked in beside the page, so it stays until its toggle or its own close.
Unloading the plugin removes its toggle and its window.

A page overlay is chrome too, with no toggle: something a plugin mounts once
for the whole page, beside every pane, such as a popover host that portals to
the document. A plugin contributes it to `OverlayPoint` (`ui.overlays`) as
`{order, Component}`, and the shell (`src/overlays.tsx`) mounts every one, in
`order`.

The first dock is the agent's chat (`@kb/agent-ui`), the optional `agent`
plugin. It draws the conversation the agent channel reports
(`DESIGN.md` → Agent packages): the text as it streams, each tool call as a
line that opens onto its input and receipt, a running turn's stop button, and
a "new conversation" button that forgets the old one.

**Approval** is drawn as a card that waits on a call the invoke core
answered `approval_required` (the agent channel's `approval` event). Below
the call's input it lists what a write to configuration runs with, from the
event's `ask`: each node it configures or names and its settings, so a
selection's card shows the provider's endpoint and executable.
Approve and Decline are both the same call, made by this tab as the agent's
through the browser's one invoke path (`invokeSettled`), with `approved` set
to the person's answer. The receipt that comes back is what the agent is
told. A decline is therefore refused by the invoke core with
`approval_required`, exactly as an unapproved call from anywhere would be.
The package (`@kb/agent-ui`) reaches neither the socket nor the invoke path
itself: the shell binds them as its ports where it loads it (`ui-plugins.ts`).

### Who the tab is

Every kb page is the person's (`DESIGN.md` → Surfaces → Who the person
is), however it was opened and however kb is served: there is no link to
open it by and no unverified tab. The server tells each connection, after
`hello`, the name the deployment knows the person by; the page keeps it in
the ui store (`person`). The tab names itself: it mints a session id once
and keeps it in its sessionStorage (`DESIGN.md` → Surfaces → The tab
session), the id its screen is published as and an agent's screen command
names. While policies are deferred nothing the page does asks for approval
(`DESIGN.md` → Action registry → Current stance), so neither approval card
(the agent dock's, above, and a code view's, Code views) shows.

### Panes and layouts

The workspace is the layout open as the whole screen (DESIGN.md → View
nodes → Layout views states the tree and the node route). Its arrangement
and focus are the workspace store's (`stores/workspace.store`). They are
per device, kept in `localStorage["kb-workspace"]`, and never in the graph
until "Save workspace".

- **The URL names the focused pane.** The address bar shows the focused
  pane's location. A navigation (a link, a command, back and forward) moves
  the focused pane (`startWorkspace`). Moving the focus shows the newly
  focused pane's location without adding a history step (`replacePath`). On
  load, the URL wins over the stored location of the focused pane.
- **Back and Forward** sit beside the sidebar toggle and run the same
  commands as ⌘K and the rebindable `Mod-[` and `Mod-]` page shortcuts.
  The buttons are enabled for known history entries. Immediately after a
  reload, forward history is unknown. A page opens at its top, and Back and
  Forward return to where it was scrolled (`keepEntryScroll`): the focused
  pane's offset is kept for each entry until the tab reloads, and put back
  once the page is drawn as tall as it was, unless the person moves it first.
- **One pane has no chrome.** A workspace of one pane is drawn as the page
  always was: the header, then the pane. Two or more panes are a movable
  layout grid, and the header stays. The header is the shell's: every page
  is drawn under it, whatever its frame. A route's `frame` says only how its
  page fills its pane (`full`: the page frames itself), never whether the
  shell is drawn, so no contribution can hide or replace the shell's chrome.
- **The header says what the server is doing.** Its connection words come
  from the live socket and the push lane read as one (`connectionOf`,
  `stores/connection.ts`): _connecting_, _live_, _offline_, _offline · 3 edits
  waiting_ while writes wait for the server, and _saving…_ while it is given
  them. A socket that closed reads _offline_ until one opens, however often
  the tab tries. The words are one status region that is always there, so a
  change is announced; the toasts' region is always there for the same
  reason. They are followed by one quiet note while the
  server watches the root's own extensions: _watching .kb/extensions_, the
  folder as the server names it, with a title that says a save there must
  be trusted again (DESIGN.md → Watching the root's own extensions). The
  page holds only what the server last told it (`extensionWatch` in the ui
  store), so a reconnect to a server that does not watch drops the note.
- **The header fits every width.** It gives up words before targets, by its
  own width and not the window's, so a side panel's header and a phone's are
  one. From 640px it shows everything, and search gives up its room before a
  line is cut. Narrower (`narrow-header`, `index.css`), it keeps its buttons:
  the sidebar, Back, search, the docks and Settings. Search is its glyph
  alone, and Forward shows only when there is somewhere to go. The name
  _kb_, the note about watched extensions and the line about migrations go.
  The connection words show only when the connection is not _live_, in the
  room the buttons leave, on up to two lines. Every button is one component
  (`HeaderButton`): it never narrows, and on a touch screen it is 44px each
  way with the glyph as it was (`tests-render/header-fits.e2e.ts`).
- **A pane's body outlives its place on screen** (`pane-bodies.tsx`). Each
  body is drawn once, into an element of its own, under its pane id
  (`PaneContext`, `lib/pane`). The layout only places that element, so
  opening a pane, closing one, moving a tab or resizing never remounts
  another pane's view. A pane's scroll offset is put back after a move. A
  pointer or the keyboard entering a pane focuses it, and moves nothing in
  it: the pane keeps its scroll, and the press that entered it does what it
  does in a focused pane.
- **dockview draws the grid, behind an adapter.** `dockview-adapter.ts`
  projects kb's tree to dockview's serialized form and reads every change
  that dockview reports back into a kb tree. The kb tree is canonical, and
  dockview's JSON is never kept: projecting a tree and reading it back is
  the identity (a property test). A tree changed from outside is shown to
  dockview again; a pane that only moved to another place keeps its panel,
  which is told its new path: rebuilding the grid would take every pane's
  body off the page and back, and drop the keyboard on the way. dockview
  (MIT) and kb's theme (`dockview-theme.css`, every value a design-system
  token) load in the grid's own chunk, only when a
  second pane opens or a dashboard is shown. Floating and pop-out windows
  are off (GAP [[01M3Q5DP9TQF0E9DZMHAKHMGWD]]).
- **Panels first, then splits and tabs, on the one tree.** A Shift-click on
  a bullet or a reference follows into a new pane to the right of the
  pane it was clicked in (`FollowHow` `beside`, Tana's panels), and so does
  the node menu's "Open in panel". Dragging a tab docks it as a split or
  as a tab of another group. A tab's ✕ or "Close pane" closes a pane, and
  the last pane stays. Each workspace pane's tab is its view switcher. It
  lists the node the pane is shown for, through its default view, each of
  its view nodes, and each view type that a node can be shown in. Then it
  lists every route's `entry`. Choosing one moves the pane, and nothing is
  written.
- **Opening a node is the pane's.** `open` (a bullet's follow, a crumb, a
  reference) zooms the outline when the pane shows the page's outline. When
  the pane shows an outline rooted at a node (`/node/<id>`), it moves that
  pane to the node instead (`OpenNodeContext`, `useOpenNode`).
- **Opening a node** goes through its default (DESIGN.md → View nodes): its
  own view nodes, then its tags' default view types (`#canvas` opens in its
  canvas), then the store's, then the read view. A Shift-click, "Open in
  panel" and a rooted pane's `open` all go to `/node/<id>`, so a canvas
  opens as a canvas there; the page's own zoom stays the outline's, since
  the zoom is the outline's location (`/outline/<id>`).
- **"Open with…"** is the node menu's row per way this page can open the
  node: `pageOpeningsOf` (`lib/node-openings`), which is `nodeOpenings`
  (`@kb/views`) less the view types this page draws no page of — the same
  list the pane switcher offers. The one it opens in by default says
  "(default)". A view a tag of the node names is its tag opening, so its
  row says "Open in Canvas" and leads the menu (the `lead` group, [The
  node menu](#the-node-menu)). A row
  moves the focused pane to `/node/<id>/<view>`, so the step is in the
  history, and writes nothing. It is reached from the keyboard as every
  node command is: the node menu is a palette, so typing "open" finds the
  rows. Which view a tag opens in is the tag's `view.default` row, a field
  like any other.
- **A tag's opening on its row costs the row nothing.** A node whose tag
  opens it in a view this page draws (`tagOpeningOf`, DESIGN.md → View
  nodes → a tag's view sets how its nodes show) gets nothing new on its
  row: the chip of that tag, which already says why the node is special,
  grows a ↗ segment behind a hairline (`TagChip`'s `action`), "Open in
  Canvas", the same step as the menu's row. The chip's name still goes to
  the tag. The segment is always there, faint until the row is hovered or
  holds focus, so the chip is as wide at rest as under the pointer and the
  row's words never rewrap when it shows ("Row actions take no width",
  Outline layout). It is a button, so Tab reaches it. A click on the bullet stays as resolved.
- **The bullet's menu.** A right click on a row's bullet, or a finger held on
  it for `LONG_PRESS_MS` (`usePressGesture`, `@kb/ui-sdk`), opens the node
  menu on it, as ⌘K does, wherever the row is drawn: a list, a table, a card
  or a lane (`FrameSubject.bulletPress`). A row that is not being edited is
  selected first. A
  long press opens it under the finger, so the rest of that touch is the
  hold's: moving drags the row ("A drag", Outline editor), and the click the
  finger lifts with lands nowhere, on the bullet or on the menu opened over
  it. It is how a phone reaches the node menu, and so the display toggles.
- **A row's display options.** After "Open in …", the node menu offers
  "Show …" / "Hide …" for each display option the opening offers: the
  preview, where the page draws the view at placement `preview`, and the
  properties. Each is the node's own toggle; where the node says nothing,
  its family's setting ("when a node asks" or "always") decides.
  - **The preview** stands under the row at the row's indent plus one. A
    still preview's box is the family's `preview height`, so showing it
    moves what is below by that much and nothing moves after, and it
    draws the box's edge. A live preview's box is as tall and as wide as
    its controls draw, never wider than the column, and draws no edge or
    ground: the view's controls are what shows, so a one-line view is one
    line under the row. The view mounts only once
    the box comes within 200px of the viewport (`useSeen`), so a long
    outline pays for the previews it shows, not for the ones it holds.
    A still preview takes the content column's width, so it fits both
    width modes. Its
    box is the view key's kind of preview (`ViewKey.preview`, DESIGN.md →
    a tag's view sets how its nodes show), and no view draws a box of its
    own (`row-preview.tsx`, `@kb/outline-ui`):
    - **A still preview** is one button: pressing it, or Enter or Space on
      it, opens the node in the opening's view.
    - **A live preview** is a region (`role="group"`, named "<view>
      preview") of the view's own controls, which act in place, so the tag
      chip's ↗ and the menu's "Open in …" open the node. Its controls are
      Tab stops after the row's own, and since its box stands as
      tall as they do, it never scrolls inside itself: every one is in view. Focus
      entering it takes the keyboard from the outline
      (`releaseOutlineKeyboard`, as a field's value does): the selected
      or edited row lets go, so the outline's Tab (indent) and arrows act
      on no row while a control of the view holds focus. It traps nothing:
      Tab and Shift+Tab leave it as they leave any control, and since it
      is no row, the arrows that move between rows pass over it.
  - **The properties** are the node's field rows as a plain node's: the
    row's fields section, and the zoomed node's, reveal the fields of the
    tag that opens it, drawn as any other field (`RowOpening.revealed`).
  - With the family off there is no opening, so no option.
- **Row views.** A tag may name the view its nodes are drawn as in an
  outline, in place of their row's text: `sys.f.view.row` on the tag node,
  a setting of every tag as `view.default` is (DESIGN.md → View nodes), so
  a person chooses it on the tag and a declaration's claim (`tagRowViews`)
  is only where it starts. A node is drawn as the first of its tags' row
  views the page holds (`heldTagViewOf` in the role `row`), when the page
  draws that view at placement `row` (`tagRowViewOf`, `useRowView`); else
  its row is its text. It is a placement of a view like any other, never a
  second renderer: "render `#callout` as a callout" is a view of the node,
  drawn where its row is (the parity record, §3.1).
  - **The text stays the outline's.** The view is drawn only while no one
    edits the row, and the text host draws the text it holds
    (`NodeTextHost`'s `display`): the host hands the view its row
    (`ViewHost.row`, `RowSubject`: the node, its markdown, and its text as
    the host drew it), and the view places that text. So pressing the text
    edits the row where it was pressed, and while the row is edited it is
    the text host's alone: caret, history and keys are never a plugin's.
    The row's chips stay beside it, and the view is its own block
    formatting context, so it sits beside them rather than under.
  - **It is all the view reads.** A row view is handed its row, not the
    graph; one that wants more is a page power (T3) like any page half.
  - **Where it cannot draw, the row is its text:** params that do not
    decode, an owner switched off, a view still loading. A view that throws
    is contained by its slot, as every view is (promise 3).
  - (`row-view.tsx`, `@kb/outline-ui`)
- **Titles from fields.** A tagged node whose tag builds a title from
  its fields (DESIGN.md → [Data model](DESIGN.md#data-model--everything-is-a-node),
  tag behaviours, `nodeTitleOf`) is drawn by that title wherever the page
  names it, because the title is the source of its display text (DESIGN.md
  → Display text). Where there is room for a line, the page draws it rich,
  references as pills (`rowTitle`): its row while no one edits it
  (`NodeTextHost`'s `shown`, the text drawn at rest; pressing it edits the
  stored text, the caret at its end), the page's title at rest, a
  References row, a canvas card. Where only a string fits, it shows the
  plain reading (`rowName`, `nameIn`): a crumb, a pane's title and the
  tab's (`{name} — kb`, the focused pane's), Recent and Pinned, a ⌘K row, a
  picker's row, a ref value's label, a tag, option or field name, a
  graph or canvas label, a toast. A `[[ref]]` pill reads as `mentionReading` says:
  the label written into the text, else its target's name, else (its
  target deleted) the word "deleted". A label the picker writes is the plain name it
  offered. Editing the row or the title shows the stored text, the
  person's, references still pills, and the title follows what was typed
  once it is left. A click on a pill in the title follows it, as in a
  row. A row view draws over the title as it would over the text.
- **A tag's box.** The box is opt-in and off: no seeded tag names a
  check, so a default store and the demo draw no box, and nothing offers
  one until a person sets a tag's checkbox. A node whose tag names a check (DESIGN.md →
  [Data model](DESIGN.md#data-model--everything-is-a-node), tag
  behaviours, `checkOf`) draws a box between its bullet and its text:
  a button with `role="checkbox"`, `aria-checked`, and the check field's
  name as its accessible name, drawn as a checkbox field's value is
  (`CheckMark`). Pressing it, a click or a tap, writes
  the field (`checkEdits`, one `node.update`, so one undo step), and
  takes no focus, as a press on the bullet takes none
  (`pressKeepsKeyboard`), so the caret and the scroll stay where they
  were; it never edits the text. Reached by Tab, it answers Enter and
  Space, and Escape goes back to its row, selected. ⌘Enter (Ctrl+Enter) toggles the box of the row being edited
  or selected (`editing.toggle-check`, `selection.toggle-check`;
  `split` and `edit` claim Enter without the command key). ⌘K offers
  "Toggle check" (`sys.cmd.toggle-check`) and the node menu "Check" or
  "Uncheck" only where a target row has a box: ⌘K leaves out a command
  node whose command's `when` declines (`declinedCommands`). Each is the
  one page write, `toggleChecks`, which does nothing visible where no row
  has a box (no toast, no write), so ⌘Enter on a row without one is
  silent. Over a range of rows, ⌘Enter, ⌘K's "Toggle check" and the node
  menu act on each selected row's box together (`togglesChecked`): if any
  is unchecked, every one is checked; if every one is checked, every one
  is unchecked, and the menu says which ("Check" or "Uncheck"). A row with
  no box is left out. The boxes that change are one `node.update` each in
  one `node.batch`, so one undo step. A checked row's text reads as done: drawn in the muted secondary
  text (`--muted-foreground`), a colour only, no strikethrough, so nothing
  moves; the box's own change is a colour change of at most 150ms, none
  under reduced motion.
- **The zoom is a location.** The page's home is `/`, and zoomed to a node
  it is `/outline/<id>`; in an ontology's scope they are
  `/o/<s>/outline` and `/o/<s>/outline/<id>` (`outlinePath`,
  `outlineLocationOf`). A zoom (`zoomTo`, `zoomHome`, and every gesture that
  ends in one) pushes that location, and the page stands where the URL names
  (`followOutlineLocation`), so back and forward walk the zooms and a reload
  or a link lands at one. A location whose node the page cannot show is
  replaced by the scope's home, and reaching a node outside the scope pushes
  the unscoped location it lands at. A zoom key (⌘., ⌘↑) opens as its row's
  outline opens a node (`openFromRow`): a rooted outline moves its pane. A
  zoom in a dashboard's outline moves the pane that holds the dashboard, as
  every open from a dashboard does (`navigatePane`). The page still has one
  zoom, so every pane at an outline location shows, and is titled by, the
  focused pane's (GAP [[01M411FP5AGQ4VB5SGJWCJAN66]]).
- **The home is core's, the outline draws it.** The unscoped zoom
  locations are the route of core's home view (`layout.home`, the layout
  plugin), which shows the zoom in the store's default view type for no
  node (DESIGN.md → Layout views → the home is core's), as an ontology's
  scope does. With the outline loaded that is the outline at the zoom, and
  the outline contributes no route of its own; with it switched off, the
  zoom is read in core's read view (`layout.read`): its text and its
  descendants as links, a row opening its node in the pane (rooted) or
  zooming (at the home), and a line saying which view it is read in place
  of. The sidebar's Home row is the layout plugin's; the outline adds its
  Pinned section.
- **Each outline on screen is its own host.** An outline keys its rows
  under its pane's outline host (`outlineHostOfPane`; the main pane's is the
  canonical `tree/`), so the same node open in two panes is two rows,
  edited one at a time. Each outline says where it is rooted and which
  slots surround it (`outline-ui/src/outline-hosts`). The keyboard walks the rows
  of the host that a row is keyed under, and a row activated without an
  instance takes its row in the outline being worked in. The page-wide
  parts of editing (the selection keymap, undo, the node palette) are
  owned by the one outline that leads (`useLeadsOutlines`). A query's
  projected rows name their query, not their host
  (GAP [[01M411FPC839XBJJ873V1VYYYD]]).
- **A dashboard is fixed.** The layout view in a pane draws its own panes
  with the same grid, locked. Its panes take ids under their pane's
  (`<outer>:<inner>`), and each draws its page through a slot shown for its
  location. "Open as the workspace" (its corner button, or the node menu
  on a layout node) replaces the workspace with its tree, movable again.

### Chart views

The chart plugin (`@kb/chart-ui`) draws `chart.vega-lite` (DESIGN.md
→ View nodes → Chart views states its params and data) at placement
`page`. It owns no route: a node opens it through `/node/<id>/<view>`,
so a pane, a dashboard's pane and the pane switcher (which offers it for
every node by its key) reach it with nothing of its own.

- **Its rows are live.** `useChartData` (`@kb/chart-ui`'s `chart-data`)
  reads the source query node's rows as the replica answers them
  (`useQueryRows`, the one path a query node's rows take, so the chart and
  the query's results are one run; → Replica queries), and names and caps
  them through `@kb/chart`'s `chartRecords`, as the server's text does.
  When there is nothing to draw the page says why: no source, a source
  that is no query, a query that fails, a query stopped at its budget.
- **Vega loads in a chunk of its own**, inside the page's chunk, only once
  there are rows (`chart-canvas`, the one UI module that imports
  `@kb/chart-vega`; the lazy-chunk fence in `harness/src/constraints.ts`
  holds `@kb/chart-vega` and
  `vega*` as it holds three). The page's header and its states never wait
  on it. It keeps one Vega view per spec and appearance: new rows are
  swapped into it by name (`CHART_DATA`) and a new box resizes it
  (`ResizeObserver`), so a live update or a pane resize never builds it
  again. It draws SVG, and its tooltip is a popover drawn inside the
  chart's own box, so unmounting leaves nothing behind.
- **Its look is the design system's.** `chartTheme()` is a Vega-Lite config
  from resolved tokens (`readTokenColor`, because Vega paints SVG attributes,
  which hold no `var()`): ink and muted ink for text, the rule colour for
  grids and domains, the accent for a single series, the chart ramp
  (`--chart-1…5`) for magnitude, the UI face and the label, meta and ui type
  steps. The names under an x axis stand 8px apart at least, and a bar's is
  cut to the bar's own step, so each bar keeps its name; where that is under
  80px, some names are left out instead.
  It is read again when `useAppearance().key` changes. A spec's own
  `config` wins over it. Categories reorder the ramp for contrast, because a
  design system carries no categorical palette (GAP [[01M4187DVGXP15CV2JX8Z5Q6V2]]).
- **Its settings are edited as what they are.** The `{ }` toggle opens the
  spec as JSON, checked as it is typed by the chart's key (`paramsIssues`,
  strict, the check `view.propose` makes), each issue at its path, with the
  query's column names beside it. The editor takes the keyboard; Escape in it
  closes it and gives the keyboard back to the toggle. Save writes `sys.f.chart` on the view node
  the chart is drawn from (`ViewHost.viewNode`), through the same check;
  drawn from the view type alone (the switcher's "Chart"), it proposes a view
  node for its source and moves the pane to it. There is no chart builder
  (GAP [[01M4187E5QQYRD8ENHQM968EEJ]]).
- **"Add chart"** in a query node's node menu proposes a chart view node for
  it, started from the query's columns (`starterChartSpec`: its first
  aggregate column by its first non-id column, else a count of rows by that
  column), and opens it in a panel beside. `PageWrites.proposeView` is the
  UI's one way to call `view.propose`; "Save workspace", a graph
  perspective and a canvas's first camera go through it too. It is a page
  write, so the view node it makes is one undo step, or part of the
  gesture that made it.

### Code views

The code plugin (`@kb/code-ui`) draws `code.view` (DESIGN.md → View
nodes → Code views states its params, DESIGN.md → Sandbox how it runs) at
placement `page`. It owns no route: a node opens it through
`/node/<id>/<view>`, in a pane, a dashboard or the pane switcher.

- **The page is a header and a frame.** The header names the view, which
  engine runs it ("Untrusted · QuickJS" or "Trusted · Worker") and how the
  run stands: running, or the end's sentence ("ran longer than 500 ms in one
  turn and was interrupted"). The frame (`SandboxFrame`, `@kb/ui-sdk`) is an iframe
  at `/sandbox`, sandboxed with `allow-scripts` alone, filling the box, and
  bound to the page's end of the bridge (`lib/sandbox-host`) while it is
  mounted. A new run is a new frame: the frame is keyed by the engine, the
  subject, the digest of what runs and "Run again", so no realm outlives the
  code it ran. Nothing runs until the digest's trust is known, because it
  decides the engine. The graph changing reaches the code as a `data`
  event, once the graph has been still for 150 ms.
- **Trust is a gesture beside the code.** "Show the code" opens the code and
  what its grant lets it ask; "Trust this code" calls `sandbox.trust` with
  the digest of exactly that code, as the page's own (human) call, and the
  frame starts again in a Worker; "Stop trusting" takes it back. The grant
  is compared by value, so an edit elsewhere never restarts the run.
- **A write that asks is a card in the view.** When the invoke core answers
  a call of the code `approval_required`, the call waits on a card showing
  the action and its input: Approve once makes the same call as the
  script's with `approved`; Decline makes it without, so the code is told
  `approval_required`. The trust lookup, the ports and that queue, the
  frame and the card are the page's one way to run sandboxed code
  (`@kb/ui-sdk` `sandbox-run.ts`, `SandboxFrame`, `SandboxApprovalCard`),
  which every run it hosts uses. The code's console goes to the
  page's log seam.

### Scripts

A view that runs scripts (DESIGN.md → Sandbox → Scripts; the canvas is the
first) mounts the code family's host, which lists the scripts its subjects
name in a small panel at the view's bottom left (`scripts-host.tsx`):

- each script by its node's text and how it stands — "Not trusted: it does
  not run", running, or the end's sentence;
- **Review** opens its code and what its grant lets it ask; **Trust** calls
  `sandbox.trust` with the digest of exactly that code and grant, as the
  page's own (human) call, and the script starts; **Stop trusting** stops
  it;
- **Run once**, on a trusted script, runs it again from the start against
  its node where kb runs code (`ext.code.script.run`), as the person;
- a call that asks shows the sandbox's approval card under its row.

The panel is absent when no subject names a script. A trusted script's frame
lies over the whole view, under the view's chrome and see-through, and lets
every gesture pass: what a script draws is a picture over the view, and an
element it anchors to an item (`data-anchor`) stands on that item as the
shown projection draws it, following the camera in 2D and 3D
(`canvas-script-layout.tsx`). The layer is masked off everywhere a press
reaches something (`pressRegions`): every item and the ports and handles
round it, every edge and its label, and the 3D gizmo; so a script's drawing
shows only on open canvas and never passes for a control over something a
press would reach.

### Optional UI plugins

Every optional family (canvas, chart, code, the lab, the agent) is on or
off as its store says, the lab off by default and the rest on, and the
agent is there only when a `kb ui` hosts it. None is a browser
preference: the server decides, and the page follows
`kb.manifest.extensions` ([DESIGN → Extension families](DESIGN.md#extension-families)).
There is one mechanism, not a second path beside the core plugins:

- `ui-plugins.ts` holds `CORE_UI_PLUGINS` (always loaded) and the
  `BROWSER_EXTENSIONS` resolver ([Extension UI halves](#extension-ui-halves)).
  `familiesToLoad` turns the server's report into the families whose
  browser entries the kernel should hold: each reported loaded that the
  resolver has. Until a server answers, the page reads the bundled list as
  a server over a store with no switch written, so each family is as it is
  by default and no agent is reported.
- Settings' Extensions part ([Settings](#settings)) has one
  on/off switch per optional extension the server reports, showing what it
  reports. Choosing calls
  `extension.switch` and reads the manifest again; the switch shows the
  server's answer, never the choice. A switch written anywhere else (another
  tab, the CLI) reaches the page's graph, and the page reads the manifest
  again.
- **The `enabledPlugins` preference is gone.** It used to keep the lab and
  the agent on per device, in `localStorage["kb-prefs"]`; a stale key is
  ignored on read and dropped on the next write. A browser that had the
  lab on sees it off until it is switched on for the kb, from Settings'
  Extensions or with `kb action-invoke '{"id":"extension.switch","input":{"name":"lab","on":true}}'`.
  The agent needs nothing: it is on by default, and switched like the rest.
- **Until a server answers, the workspace waits.** A page served by `kb ui`
  opens its workspace only once the manifest has landed and the plugins it
  reports are loaded, so a layout never shows a lab view, or any family's
  view, as unavailable on the way. An offline page has no server to wait
  for and opens on its own reading.
- `syncUiPlugins` (`@kb/ui-sdk`) converges the UI kernel on that set:
  it loads what is missing and unloads each top-level plugin no longer
  listed. `startUiPlugins` runs it at boot and again whenever the server's
  report changes.
- Unloading closes the plugin's scope, so its routes, views and sidebar
  section leave the kernel and every `useContributions` reader re-renders
  without a reload. A slot that embedded one of its views shows its fallback. A path the plugin owned then resolves like any unmatched path: it
  is not found (`components/ui/not-found.tsx`).
- A family the server reports that the page has no entry for is inert: its
  views are listed by the server's entries, and a location that asks for one
  opens as "cannot be shown here". An entry the server does not report is never loaded.

### Settings

The Settings page is every choice the kb makes, the few this device makes,
and each extension's switch. The header's gear and ⌘K's _Settings_
(`sys.cmd.settings`) open it in the focused pane; ⌘K's _Settings:
Extensions_ (`sys.cmd.extensions`) opens its Extensions part. It replaced
the Preferences popover, which overflowed a short window and drew core's
settings only, and the Extensions page, which drew each switch apart from
the settings. The record of why is
`docs/research/2026-10-27-settings-parts.md`.

- **One way in.** Every page shows exactly one way to Settings, the gear in
  its header's corner (`SettingsTrigger`, `@kb/ui-sdk`), which the shell's
  header renders over every page. The sidebar has
  no Settings row. The gear is Settings' alone: an extension's settings
  are fields of its node, drawn in its section of Extensions, never behind
  an icon of its own, and a view's own options (a graph's layout and lens,
  an outline frame's view and filters) stay in the view and wear
  `ViewOptionsGlyph` (sliders). `eslint/no-restricted-imports` in
  `.oxlintrc.json` refuses the gear icons anywhere but `SettingsTrigger`.
- **Five parts, each a path.** `SettingsView`'s one param is the part
  (`SETTINGS_PARTS`, `@kb/views`): _General_ at `/settings`, _Appearance_,
  _Extensions_, _Devices_ and _Advanced_ at `/settings/<part>`
  (`lib/settings-parts.ts`). A rail names the parts (above the page in a
  narrow window, in as many rows as they need), and the part is the path, so a part is linked to
  and history moves between parts. The paths the page had before lead to
  their part, `/extensions` to Extensions and `/preferences` to
  Appearance, and the page then replaces the path with the part's own.
  The Extensions view key is retired for Settings' in the seed's table,
  so a view node that named it opens Settings.
- **A part is a list of sections, each a fold.** A section's heading is a
  button (`aria-expanded`), so Enter or Space toggles it and a screen
  reader says whether it is open. Which sections a person opened or closed
  is this device's (`kb-prefs`' `settingsFolds`, by section id), kept as a
  difference from how each opens by default, so a reload keeps it.
- **The filter** reads across every part. With text in it, the page shows
  each part's sections whose title, or any of whose rows, match, under
  the part's name, each open whatever was remembered: a section whose
  title matches whole, any other with only its matching rows. Escape
  clears it.
- **General** holds this device's width and sidebar (`kb-prefs`, never
  the graph, and the section says so), then any setting of core's that
  Appearance does not group, under _Other settings_, so none is left off.
- **Appearance** holds light, dark or system (this device's, for the
  reasons under Design systems), then core's settings in the page's
  arrangement of core's node: _Theme_, _Page head_, _Motion_, _Effects_.
  Each motion setting notes the value in force and where it comes from
  (set here, the shown theme's preset, the default), and a page-head
  setting core's node leaves unset notes what the head shows instead; an
  unset row says _unset here_ first, since its field shows nothing stored
  (an unset checkbox reads as off) while a value applies. _Reset motion to
  <theme>_ clears every motion setting of core's. Effects are labelled in
  words (`hoverLift` is _hover lift_) and drawn as a grid. The backdrop's
  direction is drawn whatever the backdrop, and notes when the shown
  backdrop faces no way. The theme and the backdrop are galleries because
  their kinds preview at card size
  ([Field values → option galleries](#field-values-one-slot-grammar));
  the page asks for nothing.
- **Extensions** holds one card per extension node under
  `sys.extensions`, in that list's order, read from the whole graph (the
  schema, never a scoped projection), then any the server reports with
  no node, on two shelves by the row's `origin`: _Installed_ (the
  store's own folder, links, installs, and the node a removed one left)
  first, then _Built-in_ (kb's build and the `kb ui` host), which folds
  like any section. Whether a family is required, and where it came from,
  is the server's report; the page infers neither, except that a node
  the server reports nothing for is Built-in when kb's build declares it
  (core, the kernel, is not a row).
  - **Above the shelves**, a banner names what awaits review, each name a
    link that opens its card, and one _Add extension_ button opens the
    add panel: every pinned marketplace's entries with _Install_ (or
    _Installed_), kb's own first and headed _kb · built in_ with its pin,
    so a store with nothing installed has something to browse;
    _Add a marketplace…_, then a field for a pasted GitHub
    source. One _Install into_ choice (store lock, this root, every kb on
    the machine) applies to all of them, and the panel says that nothing
    runs until it is trusted. A failed marketplace
    read keeps the last listing and says why.
  - **A card's heading** is its label, its CLI name when that differs, and
    one status pill (`extensionStatus`): _Error_ when a plugin failed,
    _Update available_ when a fetched digest awaits trust while the
    approved one runs, _Needs approval_, _Off_, _Trusted_; a family of
    kb's build that is on shows none. Beside it is a required family's
    lock, saying why in its declaration's `required` words; else a
    built-in family's switch, which calls `extension.switch` and then
    shows what the server reports (never the choice); else an installed
    extension's actions.
  - **An installed extension's actions** lead with the one its status
    asks for, _Review & trust_, _Review update_ or _Turn on_, and keep the
    rest in one menu (`MENU_SURFACE`, `useMenuKeys`): _Review code_,
    _Check for updates_ (`extension.outdated`) and _Update_ for an install,
    _Turn off_ or _Turn on_ by the row's `enabled` (none while it awaits its
    first approval: no host built it, so its row cannot say its switch),
    and _Remove…_, which asks first, saying the lock entry
    goes, its nodes stay, and its code stays cached until `kb ext gc`.
    Nothing on the card trusts; every review opens the sheet below.
  - **Under the heading**, its one line (its manifest's `description`,
    else a marketplace entry's), who wrote it (_by_ its manifest's
    `author`), where an installed one came from (its
    marketplace, the GitHub path, the pin as a short sha linked to that
    tree, and the lock's scope; a link or own folder by path), and why a
    required one is required. Then its settings, exactly what
    `settingsOf` reads for its node, each drawn with the page's field
    editor; core's card says its settings are in Appearance and General
    instead. Then why any of its plugins failed, on the server or in the
    page, and _Details_, closed by default: what its manifest says about
    it (`ExtensionAbout`, below); what it adds, in words per
    kind (a point's word, a seeded node's type) with its own namespace
    left off, or why it adds nothing yet; its bundle and file-set digests
    as twelve hex to copy, the whole in the title and on the review sheet;
    the approved digest that runs while an update waits; where it is
    loaded from; its tags; what it injects and from whom, and what it
    provides. Same-name sources the catalog hides follow, folded.
  - **What an extension says about itself** (`ExtensionAbout`, the
    same on the card's Details and on the review sheet): its author,
    licence, homepage and repository, then one plain line per capability
    (`capabilityLines`, `@kb/contracts`: network, storage, secrets, kb
    data, page, background, approvals). A field its manifest leaves out
    reads _not declared_, never blank and never "none": declaring nothing
    and saying nothing are different answers. It is what the extension
    says, not what kb confines it to, and the review sheet says so beside
    a page half's full page power.
  - An installed node the server no longer reports says its nodes
    remain, and offers each marketplace that lists it.
    The switch is a load decision: switched off, the extension's actions,
    views and MCP tools leave and its nodes stay, which the part's lede
    says.
  - **Migrations**, after the shelves, is every data migration the loaded
    families declare
    ([DESIGN → Plugin data migrations](DESIGN.md#plugin-data-migrations)),
    one card each, in the order `migration.list` returns them. A card's
    heading is the migration's title and one state pill (the extension
    cards' pill face): its record's
    state (_previewed_, _applied_, _verified_, _failed_, _kept_, _rolled
    back_). With no record it says _pending_ when the migration would
    change something now, and _nothing to do_ when it would not. A pill
    on a pending migration is the warning tone, and _failed_ or one that
    cannot plan is the destructive tone. Under the heading the card gives
    its id (`<family>.<id>`) and how many nodes it would write now, or why
    it cannot plan. Beside the pill is one button that opens its
    procedure page (`/procedure/migration.<family>.<id>`, where every step
    is taken). It says _Review_ while the migration is pending, else
    _Open_. Nothing is run from the card. The group's caption counts the
    migrations, and how many are ready to review. With none declared it
    says so. While the list is being read, or when it could not be read,
    it says that and offers to read it again; it never draws an
    unread list as an empty one. The group's address is `#migrations`.
- **Migrations ready to review.** While any migration is pending, the
  header carries one quiet line beside the connection dot: _1 migration
  ready to review_ (or _N migrations_). A narrow header marks Settings with
  a dot instead. Settings' own name says the line at every width.
  The line is a link to Settings → Extensions → Migrations, and beside it
  is a button that dismisses it.
  A dismissal holds for this session, never in `kb-prefs` or the graph.
  It covers only the migrations that were pending when the person
  dismissed it, so one that becomes pending later brings the line back.
  Nothing opens by itself: the line is never a modal, a toast or a
  focus steal. It is the header's because the header is on every page,
  like the extension-watch note beside it.
- **One list of migrations.** The group and the header line read one
  reading of `migration.list`, the action `kb migrate` prints and MCP
  calls, so the page shows the set the CLI lists, with the same states
  and the same pending (`stores/migrations.store.ts`). It is read once
  the page has its manifest and when Extensions opens, and follows the
  server from then on ([Delivery](#delivery)). While any family declares a
  migration, it is also read as what the server reads of the graph is, so a
  step taken on any surface moves both a second after the store's writes
  pause, and within five while they do not. With none declared, a write
  costs no reading.
- **A link into a part lands on its section.** A Settings path with a
  `#<address>` scrolls that section or group into view and opens its
  fold. The Migrations line uses it, as does the banner's link to a
  card.
- **Devices** lists what may capture into this kb
  ([DESIGN → Raw capture](DESIGN.md#raw-capture)), read from the graph
  (`pairedDevices`, the reading that admits them), so one shows here as it
  pairs. Each has its name, the day it paired, and _Remove_, which asks
  first.
  - _Pair a device_ issues a code and shows it as a QR code, and as the
    address and the code to type. The dialog says until when the code
    works, offers another once it has expired, and names the device once
    the code let it in. The apps pair over HTTPS only, so a page opened
    another way says that.
  - **The QR code is this page's own address**,
    `/settings/devices#pair=<code>`: every camera opens an `https:` link,
    and not every one opens the app's `kb://`. What follows the `#` never
    reaches a server. Opened by it on a phone, the page offers _Open in the
    kb app_, the [pairing link](#phone-pairing-deep-link) with the same
    code. It is drawn black on white in every theme, since a camera reads
    it.
- **Advanced** holds the points whose listeners are asked in turn
  (identity providers, interceptors, guards), per kernel and in that
  order; the repository extensions refused, where an untrusted one names
  its digest; and how the CLI reaches the same settings.
- **One report.** The server's half is `extension.list`, which is also
  what `kb ext list` prints, and `extension.footprint`
  ([DESIGN → Plugin organisation](DESIGN.md#plugin-organisation--tags-and-derived-dependencies)).
  The page's own kernel is joined in through the same readers
  (`organisationOf`, `orderedPoints`, `pageFootprint`), so the page
  computes nothing a CLI caller could not read (`lib/extension-report.ts`).
  Settings still writes the switch directly. The preview belongs here
  (GAP [[01M7Q11Q3BQNEMXNDWC7EPS9ZC]]).
  When either action fails, or the server cannot be asked, Extensions and
  Advanced say why and offer to ask again; an extension's settings stay,
  read from the graph, and its switch and its Details are not drawn,
  never a half it could not read as an empty one. A failure is tried
  again at the next convergence, and the same failure is the same value,
  so a dropped chunk recovers without a reload and nothing moves while it
  keeps failing. A page half the page could not import counts as a
  failure, because `loadEntry` loads it as a plugin of the family's name
  that fails with why.
- **Settings are fields.** A family's settings are the fields whose
  `sys.f.configures` names its node, as `settingsOf` reads them (DESIGN.md
  → Extension families → configuration). The same reader answers
  `extension.settings`, so the page shows what `kb ext settings` lists,
  and a setting a family adds is on the page with nothing to update. The
  switch is the one setting drawn as its own control, because it goes
  through the checked `extension.switch`.
- **The contracts.** `components/prefs/settings-page.test.tsx`: over the
  bundled seed, the rows the page draws across its parts are exactly the
  settings `settingsOf` reads for every extension node, each once and for
  that node (`[data-setting]` with `[data-setting-of]`), each one field
  row; the device's rows write `kb-prefs` and nothing in the graph; the
  motion notes, the page-head _unset here_ note, General's _Other
  settings_, the motion reset, a fold remembered on this device, the
  filter and the former paths each have a case.
  `components/prefs/settings-extensions.acceptance.test.tsx` drives the
  Extensions and Advanced parts through the real App.
  `components/prefs/migrations.test.tsx` draws the Migrations group and
  the header line from `migration.list`'s output. It checks one card per
  migration, its pill, and the link to its procedure. It also checks the
  line's count, its link landing on `#migrations`, and its dismissal,
  which a new pending migration undoes. `runtime/tests/migration-contract.test.ts`
  holds the list itself, the set and the states the page draws, over every
  store backend. The design-system
  and backdrop contracts choose through Appearance, each by a card of its
  gallery.
- The page's body loads when it is first opened, not with the shell.

Settings' extension install and review behavior is specified in
[the install plan](docs/research/2026-11-06-plugin-install-plan.md#4-trust).
The Settings sheet, agent dock and sandbox approval cards share `ActionApproval`.
Action-specific evidence comes from `ui.action-reviews`: the contribution names
its action and asynchronously reads its review. While evidence is loading, has
failed, or belongs to an older invocation, approval is disabled; decline stays
available. A contribution may return null for an input it does not describe,
which retains the default action review. A review of the person's own call may
also say what of it can be done: the approval then makes the call as it was
shown (`ApprovalView.invocation`), and there is no button to approve one with
nothing left to do. Core Settings contributes the extension
review for `sandbox.trust`; its diff must match the reviewed file-set digest.
[Trash](#trash) contributes the one for `node.purge`.

### Procedure page

`/procedure/<id>` walks a procedure
([DESIGN → Procedures](DESIGN.md#procedures)): each step a card, done,
current or pending, the current one offering its actions. The first step
not done that names `changes` draws that plan reading in its card, under
its actions, so a migration's Preview card shows the plan from the first
visit, before the backup is taken; once it is done, the Apply card does:

- **Counts first.** One line: how many nodes it creates, changes and
  deletes. A reading its call capped (`more`) says how many it left out.
- **Grouped by what each write does.** Changes, then creates, then
  deletes, each group headed by its count. A group shows its first 25
  writes and a _Show all N_ button; showing all is this page's state only,
  and the reading is never asked for again to show more.
- **A write is its node and its parts.** Its name (`nodeName`, _Untitled_
  for none) is a link that opens the node in this pane, except for a
  delete, whose node will be gone. Its id is beside it, small. Under it,
  each part is a row: the part's label, then its change drawn by
  `partDiff` and `visibleText`, the shared text plain, the removed struck
  through on the destructive tint, the added on the success tint, both in
  the foreground colour (a tint's own colour on it fails AA), each
  named _removed_ or _added_ for a screen reader. In shared text `⏎`, `⇥`
  and `·` draw in the faint foreground, so a mark reads as a mark and not
  as text; in a removed or added run they are as strong as its text, since
  a mark may be all a change is. A long
  shared text is cut to its last and first words around the change, with
  `…`.
- **Read with the status.** The reading is read when the step that draws
  it changes and when the graph has settled ([Delivery](#delivery)), as the
  status is, which is also read as soon as a step was taken or a person asks.
  Only a reading they asked for holds the step's actions until it is there: one
  made because the graph settled changes what is drawn once it is read. Until
  the plan is read the card says so; when it cannot be read it says why, and
  the step's actions stay as they are. A plan with nothing in it says
  _Nothing to write_.
- **At 360 px** a part's label sits above its before and after, and long
  text wraps anywhere rather than widening the card.

`procedure-page.component.test.tsx` holds it: the grouped writes, the cap
and its _Show all_, the link that opens a node, and a trailing line break
drawn as `⏎`.

### Extension UI halves

A family's browser half ([DESIGN → Extension families](DESIGN.md#extension-families))
is a workspace package, `@kb/<family>-ui`, that the shell's Vite build
compiles from source. It builds against `@kb/ui-sdk` and nothing else of
the shell.

- **The browser holds a resolver, not a second list.**
  - `CORE_UI_PLUGINS` holds the shell's own projections: ontology,
    extensions, layout, webmcp and screen, beside core's declaration and the page's host.
  - `BROWSER_EXTENSIONS: Record<family, {load: () => Promise<Plugin>}>` maps
    a family, keyed by its declaration's `name`, to its browser entry.
  - `syncUiPlugins` converges the page kernel on the core plugins, plus the
    browser entry of every family `kb.manifest.extensions` reports as
    enabled that the resolver has.
  - Settings' switch for an optional family writes the
    server-side setting, and the page follows the manifest. A page served without a
    family therefore never offers that family's UI.
- **One `load` shape for every source.** A bundled family's `load` is a
  static import for a family that is always on, and `import()` for an
  optional one, which keeps it out of the main bundle. A repository
  extension's `load` imports its closure's page half from the path its row
  names (`page`, which the `kb ui` server serves by the closure's digest;
  DESIGN.md → Core boundary & extensions), so `syncUiPlugins` converges on
  bundled and repository halves alike. That half is a bundle that reads
  the page's own modules rather than carrying them (`HOST_MODULES`), so
  the half builds against `@kb/ui-sdk` as `kb-ext-sdk/page`, holds the
  page's one React, and runs with the page's power, which is the trust a
  person gave it. A half may name anything in those modules, so the page
  holds them whole, in a chunk of their own (`page-modules.ts`) that it
  loads before the first half: a page that runs no half downloads none of
  what only a half could name.
  What it reads of the graph, draws and calls is the shell's own, narrowed
  (`page-half.ts`): `useNode` and `useQuery` over the page's graph and
  replica, `NodeTags` (`{ nodeId }`) over `TagChipGroup` so an extension draws
  a node's own tags with kb's shared pill and rules, `invokeAction` over the
  page's one invoke path as the person, and `useActionAvailable` over the
  manifest the page follows (DESIGN.md → Core boundary & extensions → What
  extension code asks of its host while it runs).
- **The browser entry** is the family's shared plugin, loaded as a child
  (`ctx.plugin`), plus its UI contributions. So the page kernel holds the
  family's view keys, and the page's catalog is the manifest's catalog
  restricted to them.
- **`@kb/ui-sdk` is the host API**, a package of the `kit` layer: browser
  host libraries a plugin builds against, which only extensions and
  composition roots build on. The shell builds on it too, so each piece has
  one home. It holds:
  - the UI points ([UI points](#ui-points-routes-and-views), [Docks](#docks)),
    `ViewSlot` and `CommandPoint`, a command contributed to the shell's
    palette or its node menu, where its `menu` places it
    ([The node menu](#the-node-menu));
  - `PaletteStepPoint` (`ui.palette-steps`), a picker step a node command
    hands the node palette to (`palette.openStep(id)`, by the contribution's
    namespaced id): its label, placeholder and icon, its candidates, whether
    one may be minted, and its write. The outline's own add-tag, add-field
    and reference steps are its contributions (`outline.add-tag`, …), so a
    family's steps come and go with it and the palette reads no closed list.
    A page half reaches it by `uses` and `ctx.point`, as any declared point,
    and may write one as data (`providePaletteStep`, [The node
    menu](#the-node-menu));
  - `ValueKindPoint` (`ui.value-kinds`), a field type's value kind by its
    option node: the outline's eight and a family's own types', which a
    page half contributes with `provideValueKind` ([Field
    values](#field-values-one-slot-grammar), DESIGN.md → Field types);
  - `provideIngest`, a row's paste or drop handler written as a
    transform, which a page half contributes to the outline's
    `outline.ingest`, reached by name ([Paste and drop](#paste-and-drop));
  - the primitives and the design tokens;
  - `BrowserHost`, a kernel service the shell provides. Through it a half
    reaches what it would otherwise take from the shell's stores, actions
    and lib: the live graph, the page's one write path (`writes`, the kit's
    `PageWrites`, which `actions/mutations` implements), appearance,
    navigation, panes, the invoke path and the sandbox host. It is a
    subscribe, reads and gestures, never hooks: a hook selected from a
    service at run time is one React cannot check. The sdk's own hooks
    (`useNode`, `useAppearance`, `useFollow`, …) are built over it once,
    with `useSyncExternalStore`. It is also a `NodeTextPort` (tracked graph
    reads, the caret hand-off, the text-host registry), so a half binds a
    `NodeTextHost` with `useNodeTextBinding` through the same body
    (`useNodeTextBindingThrough`) the shell binds its own with, over its
    stores.
  - the page's two ports a projection provides while its plugin is loaded,
    `PageProjectionService` and `PageEditorService` (`lib/page-ports`): the
    projection the graph store tells of each move, and the editor the shell
    lands the caret through. Each is a kernel service, so the page stands
    in one projection, and the shell installs whichever is provided. What
    the page shows of the graph (`shownNodesOf`, over `PageGraphState`) is
    the kit's too, so a projection and the shell read it through one cache.
  - the services one family's half provides for another's, each a key in
    the sdk so neither names the other: `NodeLinkGraphService` (the graph's
    lens graphs, for the lab's Sky) and `ModelCompletionService` (the
    agent's one-shot completion, for the gallery's Enhance). The reader
    injects the key, from a child when the need is optional, so the kernel
    holds the edge, and that child waits, pending, while the provider is
    off. No half calls another family's action by id.

  The sdk never imports the shell's stores. The 3D scene kit is two kit
  packages beside it, for canvas 3D, the lab and the graph's `graph.force3d`
  renderer: `@kb/scene`, which touches no GPU, and `@kb/scene-gpu`, which is
  three, so a 3D host can mount a scene without carrying three itself
  ([The lab](#the-lab)).

- **Every half is a package.** The outline, collections, graph, chart,
  code, agent, lab and canvas halves are `@kb/<family>-ui` packages, so
  `UI_ALLOWS` in `harness/src/constraints.ts` holds the shell's zones only. A half's tests
  hold it to `BrowserHost` through `@kb/ui-test-kit`'s test host, never to
  the shell's stores; the shell's side of the port is tested in `@kb/ui`.
  The outline's tests that drive the page (its store over the shell's graph
  store, the shell's commands and palettes) are the exception: they run in
  `@kb/ui`, under `src/page-tests/outline/`, over `@kb/outline-ui`'s barrel,
  until each is rewritten over the test host: GAP [[01M531QT1YPM9NTF6NKH9BP66S]].
  The graph's are too, under `src/page-tests/graph/`: its page and a node's
  neighbourhood over the shell's graph store, and the 3D light checked
  against the shell's design-system sheets. Its barrel names only what the
  entry already loads, and the light arithmetic, so the page tests pull no
  renderer into the entry's chunk.
- **The lazy fence follows packages.** `LAZY_FENCES.ui` applies to the import
  closure from `UI_ENTRY`, walking into `scope:browser` workspace packages
  too, so a chart page moved out of `app/ui` is still fenced from Vega.

### The lab

The lab (`@kb/lab-ui`, `/lab`) is an off-by-default sketchbook for
real-time 3D: a place to study effects, lighting, polish and motion before
anything reaches a working view. It is the first optional family: off until
a person switches it on, on the server (above).
Its view key, `lab.page`, and the list of its studies are the lab family's
(`@kb/lab`, [DESIGN → Extension families](DESIGN.md#extension-families)).
Its studies are exercises, not product features: a study **may** read the
graph (the Sky's stars are nodes), but it does not have to, and nothing a
study does is a kb milestone. What a study proves graduates into functional
views only through the shared kit — the graph-polish work (wave item g) builds
on the same stage, palette and timing, never on a copy of a study.

Seven studies, each with a collapsible info card naming its technique, the
principles below it applies, and two to four live parameters:

| study  | technique                                                                                                                                                                                                                      | parameters                                   |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------- |
| Embers | TSL compute: a GPU spatial hash grid, contact heat, pops; bloom; four looks over one heat curve (glow, toon with an inverted-hull outline, ridged-noise molten, thin-film interference); heat haze and ash                     | look, heat gain, cooling rate, pop threshold |
| Sky    | a sun that lights the moon (terminator, phase and earthshine follow where they stand), node stars in a 3D volume (parallax), a domain-warped nebula, orbit controls; four-point glints, dither                                 | glint length, nebula, earthshine, dither     |
| Glass  | sphere tracing a signed distance field: smooth-min metaballs, normals from the gradient, Fresnel, refraction traced through the glass, per-channel dispersion, Beer–Lambert absorption, a studio of light strips and ink cards | blend, index, dispersion, absorption         |
| River  | a GPU curl-noise flow field: 131 072 particles advected by one TSL compute kernel (divergence-free swirl, a meandering current, a pointer vortex, recycling), drawn as velocity-aligned streak sprites                         | current, eddy scale, turbulence, streak      |
| Ocean  | Gerstner waves (steepness summed to at most 1), the analytic normal and a Jacobian foam mask, one sky function read by the dome, the reflections and the distance haze; Fresnel, a subsurface cheat, an HDR glitter path       | waves, wavelength, sun height, foam          |
| Light  | key/fill/rim rig, soft shadows, GTAO, tone mapping, finishes                                                                                                                                                                   | tone mapping, PBR/matcap, AO, key angle      |
| Motion | staggered critically damped springs against an eased tween                                                                                                                                                                     | settle, stagger, drive, overlap              |

A study's parameters are knobs: `Knob` (`@kb/model`'s `knob.ts`, a number
in a range and step, a boolean or one of an enum's options, each with its
default) drawn by the one `KnobControl` (`@kb/ui-sdk`). It is the same
schema and the same control a page-head backdrop's knobs are (Page-head
backdrops → Knobs), so a parameter is declared, labelled and reached by
keyboard one way wherever a panel lists it. Only a panel draws it, so the
kit exports it deferred (`deferred`), and its code loads with the first
panel that does, never with the page.

Embers keeps its theme rather than forcing a dark stage: on a light ground
the heat ramp moves from the emissive into the surface (`heatAlbedo`: pale
ash warming through the accent's ember to the accent), and only the hot
end's emissive still blooms. A forced dark stage would paint colours no
light-theme `--lab-*` token names (L1); the ramp makes both themes
intentional (P5).

Every study is built from one kit (P4), in two homes. What any real-time 3D
view needs is the **scene kit**, two packages of the `kit` layer:
`@kb/scene` touches no GPU and `@kb/scene-gpu` is three, so a surface's 3D
host mounts through the first and only its lazily loaded scene imports the
second. `@kb/scene` holds `host` (`SceneHandle`, the one interface
every mounted scene meets — sized, paused while the tab is hidden, told of
reduced motion, disposed — and `attachScene`, the one non-React mechanism
that keeps a scene in step with its element and disposes one whose mount
lands after the element has gone; a surface whose scene pauses for more
than a hidden tab hands it the watch that says so, as a page head's
backdrop does (`watchPlayback`); each surface wraps it in a thin React host
of its own, so the kit holds no React), `backend` (which path draws a scene,
and whether the processor draws it for want of a graphics card,
`drawnInSoftware`, by the name its own context gives), `palette` (the five palette
roles, filled from whichever tokens the caller names), `sphere` (seeded
places on a sphere) and `shade-ops` (the arithmetic a shading formula is
written over once, run as TSL nodes through `@kb/scene-gpu`'s `NODE_OPS` and
as numbers through `NUMBER_OPS`, so a test proves the shader itself: Embers'
heat curve and the 3D graph's node light). `@kb/scene-gpu` holds `screen` (`toScreen`, the
one projection of a world point to canvas pixels, decided in view space;
every label, pick and hover asks it), `pointer` (`PointerField`: where
the pointer is over a scene, where its ray meets a plane, and which presses
were taps — every study and the 3D graph read the one field), `stage` (renderer, post chain, tone
mapping, palette uniforms, frame loop, reveal; its camera's projection
(`Projection`: a perspective through a field of view, or orthographic, so
many world units from the frame's bottom to its top, as a flat technical
drawing is projected); optionally a depth of field (`focus`, `focus.ts`:
a focal plane's distance, how deep it stays sharp, how much further it
takes to blur fully and the widest blur in CSS pixels; each pixel's circle
of confusion from the scene pass's depth through the stage's own
projection, so it holds for either; a gather in two strokes, across then
down, each tap counted where its own circle reaches, a tap behind the
pixel no wider than the pixel's own circle, so a blurred part spreads over
what lies behind it and nothing behind bleeds over a sharp part; gathered
at half the frame's pixels and laid over the sharp picture only where a
circle, a pixel's own or a nearer part's spreading over it, passes a
pixel, so the front layer keeps its own crispness, laid where the stage
reads its picture, so no frame-sized texture is written for it; gathered
before the bloom; a pixel with no solid, a backdrop's sky, in focus; and
a stage focused nowhere, radius 0, drawing none of it);
optionally a camera's
artefacts after bloom (`lens`: chromatic aberration, an anamorphic streak,
film grain, and a sparkle of grain that grows with the art's light, all
only where the scene's art is, never on its ground, so the grain cannot
shift the ground's level and draw the frame; the artefacts a stage is
built with are retuned by `setLens`, as the bloom is by `setBloom`, so
each look of a backdrop finishes its own picture), a feather along the frame's own sides, a
presence knob, both faded into the ground in linear light or in display values (`fadeSpace`, retuned
by `setFadeSpace`: a scene that is light on a dark page and ink on a light one meets each as it
should, `lightOrInk` in the backdrops' `gpu-scene.ts`), and a
GPU frame meter, `gpuMs`), `offscreen` (`offscreenPass`: a full-frame
shader drawn into a render target of its own size, optionally reading its
last picture back, which a scene samples as a texture), `screen-fill`
(`screenFill`: a background on a quad covering the frame on the far plane,
drawn after the opaque solids so it is shaded only where it shows; three
draws `scene.backgroundNode` on a sphere that an orthographic view wider
than about 2.8 times its height shows past, so an orthographic stage draws
its background with this), `tone` (the
shoulder curve and its pre-image), `tsl` (the typed TSL seam
and the ease as a shader function), `rig` (lights and finishes),
`backdrop` (every view's ground, through the stage's `backdrop()`: the
ground pooled at a focal point and falling to the edge colour, plus the
warmth, domain-warped haze and heat shimmer a study asks for — never a flat
fill), `starfield` and `dispose`. The timing vocabulary (the motion tokens,
springs, eases) is `@kb/ui-sdk`'s `lib/timing.ts`, beside `lib/motion.ts`,
because DOM motion reads it too.
What only the lab needs stays in `@kb/lab-ui`'s `kit`: `study`
(`mountStudy`: a study's side of `mountScene`, and the theme hand-off), `palette` (the
`--lab-*` roles), `pan`, `pan-control` and `velocity` (drag-to-turn with
momentum, the pointer's smoothed speed; a press is a pan or a grab of what
it landed on), `orbit` (the pan read as a bearing round a target, plus a
dolly and eased flights), `entrance`
(a study's pieces arriving over the arrive duration, staggered by a lag the
study chooses; already arrived under reduced motion), `seeded` (the one
seeded random a study scatters from), `scene-host` (its React wrapper over
`attachScene`) and `info-card`.
`three` loads only in a chunk of its own: each study's scene and the 3D
graph sit behind a dynamic `import()` inside their surface's own lazy route
chunk, so every path from the entry to a three import, direct or through
`@kb/scene-gpu`, crosses two of them. That is one
rule over the import graph (`LAZY_FENCES.ui` in `harness/src/constraints.ts`,
applied by the harness's `ui-lazy-fence` check), so no surface lists which of
its files may import three.

**The scene contract.** A lab study and the 3D graph are implementations of
one `SceneHandle`, and each is built through the stage's `mountScene`, which
answers the handle from the stage. What the handle promises belongs to the
handle, and one contract suite (`@kb/ui`'s `scene-contract.test.ts`) proves it over
every registered scene — each study in `LAB_STUDIES`, the 3D graph and the
3D canvas, and `@kb/backdrops-ui` runs it over the GPU backdrops:
disposing leaves no live renderer, loop or canvas; a hidden scene draws
nothing and asks for no frames; under reduced motion no animation loop runs,
and a change draws one still frame (M7), where the size or the motion it
already has is no change; drawn by the processor, a backdrop stands still
just so, and a view somebody opened moves as it does on a graphics card; the
device pixel ratio never exceeds
2 (P3); a scene whose build or reveal fails gives its stage back. The loop
that keeps these is the stage's: it runs while the scene is visible, does not
stand still, and the scene's frame reports that something still moves, so a
study (always moving) and the graph (moving while it lays out, flies or fades)
share one rule. three counts frames on a loop of its own, drawn or not; the
stage runs that count with its loop and stops it too.
A scene stands still when reduced motion is asked for, unless its view hands
the stage a rule of its own (`StageOptions.still`), which is told whether the
processor draws the view: the stage reads that once, from the device or the
context three made, before the first frame. Every GPU backdrop hands over the
rule of all backdrops (Page-head backdrops → **Drawn by the processor**). The
studies, the 3D graph and the 3D canvas hand over none: a person opened them
to see them move, and the graph and the canvas come to rest by themselves and
then ask for no frame.
Shadows (`StageOptions.shadows`) and ambient occlusion (`ao`) are decided
once, when the stage is built; the rig casts shadows exactly on a stage that
has them. Under occlusion the scene pass is single-sampled: three r186's GTAO
cannot read a multisampled depth texture (fixed in r187), a gap.

The renderer is three's `WebGPURenderer` (T1): WebGPU where the browser has
it, three's own WebGL2 backend where it does not, the same node code
compiling to both. Embers' collision grid needs storage atomics, which the
WebGL2 backend lacks, so that one study needs WebGPU (a recorded gap).

#### Lab principles

Every study follows these. They are the lab's rules, stated here once; a
study's info card cites them by id.

**Motion**

- **M1.** Nothing moves linearly except constant ambient rotation.
  Pointer-follow and settling use a critically damped spring or a
  frame-rate-independent approach (`1 - exp(-k·dt)`, `lib/timing.ts`
  `approachShare`, the one place it is written).
- **M2.** dt is clamped, so a tab switch never causes a jump.
- **M3.** Momentum and follow-through: drags carry inertia and decay;
  secondary elements lag the primary (overlap); stagger is small and
  consistent.
- **M4.** One hero motion at a time. Ambient motion is slow (periods of 8s or
  more) and small.
- **M5.** A visible reaction on the next frame, full settle in roughly
  300–600ms.
- **M6.** One timing vocabulary: durations, the ease and spring settle times
  come from the layer-1 motion tokens in `design-system.css`, which a
  design system restates (Themes); `lib/timing.ts` reads them, and its
  fallback mirror is checked against that sheet. Never retyped per study.
- **M7.** `prefers-reduced-motion` gives a still composition or a crossfade,
  never a half-animation.

**Light and colour**

- **L1.** A limited palette: one hue family and one accent, from the
  `--lab-*` tokens (the accent is `--primary`) through `lib/css-color.ts`.
  Value contrast over hue contrast.
- **L2.** Physically plausible light: a named key/fill/rim rig, a set tone
  mapping (ACES by default; AgX greys a light ground), sRGB output. Bloom's
  threshold is 1 (`BLOOM_THRESHOLD` in `@kb/scene`'s `shade-ops`), so only HDR values
  glow and nothing glows by accident.
- **L3.** Depth cues: fog or atmospheric perspective, size attenuation, and
  falloff at the edges.
- **L4.** No banding in dark gradients: dither (a half-step of noise) in the
  post chain; the vignette is subtle.
- **L5.** A small shared material set with fixed roughness and metalness; never
  three's default grey.

**Composition and polish**

- **P1.** The hero sits at a focal point with negative space around it; the
  edges fade into the ground, no hard canvas edges.
- **P2.** No popping: shaders compile before the first frame is shown, and
  the canvas fades in over the ground.
- **P3.** A loading state, smooth resize, device pixel ratio at most 2,
  antialiasing, a steady 60fps, and no per-frame allocation in hot loops.
- **P4.** Uniformity: every study is built from the one kit; no per-study
  copy of a mechanism the kit owns.
- **P5.** The dark and the light theme both look intentional.

**Technology**

- **T1.** WebGPU plus TSL only: `WebGPURenderer` from `three/webgpu` (its
  WebGL2 fallback is three's, never a hand-rolled second path); every shader
  and compute kernel a TSL node graph (`Fn`, `uniform`, storage buffers,
  `compute()`) on node materials, never GLSL/WGSL strings or
  `ShaderMaterial`; post-processing a TSL graph (`RenderPipeline`, `pass()`,
  `bloom()`, tone mapping, dither); the info card's parameters drive TSL
  `uniform()`s. Where three's TSL typings are looser than the nodes, the one
  typed seam is `@kb/scene-gpu`'s `tsl.ts`. Plain CPU arithmetic that feeds instance data
  (the Motion field's springs) is not a shader and stays TypeScript. TypeGPU
  or raw WGSL only where TSL cannot express the thing, recorded as a gap.

Enforcement is honest, and split across two `#rule` nodes. The measured
bounds — the timing mirror and the principle bounds on the timing tokens
(follow 300–600ms, ambient period 8s+), the Embers pop budget, and T1's
fallback (each study on WebGL2 without WebGPU, or saying why it cannot
start, in the render suite) — are tests; the lazy three chunk is the
harness's fence above. Everything else here is prose, and its rule says so.

### The atlas

The atlas (`@kb/atlas-ui`, `/atlas`) shows every place a plugin can add to
this kb, on the running app, so a person or an agent can see where an
extension would go before writing one. It is an optional family, on by
default, and an ordinary one: it contributes a view, a route, a sidebar row
and a dock, and so appears on its own map. It declares no point and holds no
list of points. Switched off, it takes nothing else with it.

What it shows is read, never kept beside the thing it describes:

- **What a point is** is the point's own `about`
  ([DESIGN.md → Point specifications](DESIGN.md#point-specifications)), read
  from `extension.list` for the server's hosts and from the page's kernel. A
  point an extension declares is on the map as soon as it loads, and one
  nobody has added to yet is shown as open.
- **Where a point is** is a mark on the page. The component that reads a
  point spreads `pointMark(point)` (`@kb/ui-sdk`, and `kb-ext-sdk/page` for
  an extension) on the box it draws the contributions in, and
  `contributionMark([point, id])` on what each contribution draws there. The
  atlas measures the marked boxes; it draws no picture of the app. A page
  point with no box on this screen is listed after those that have one, and
  its card says how to see it (`seen`) and takes the copy there ("Show me").
- **What a contribution is called** is what the point's `nameBy` finds: a
  label, or a node's text. Failing both, its id is said as words.
- **How to reach it** is read from the modules this host serves extensions
  (`BrowserHost.servedModules`): the key an extension imports, or the point's
  name for `uses` when a plugin declared it. **What it takes** is read from the SDK's
  own declarations (`@kb/ext-sdk`), the text an author's editor reads.

It has two maps and a dock.

- **On the page** draws the marks over a live copy of the app: a second page
  of this kb in a frame, the shape of a window whatever room it has, which
  the reader sends from page to page. Pointing at anything in it names what
  it is and the plugin that added it, and a press opens its place. A press
  works in the copy itself only once the reader asks for that, and then it is
  the real kb.
- **Behind the page** is a drawing with its words: the points a call goes
  through on its steps (`CALL_STAGES`, in the order `invokeCall` runs them),
  the points read outside a call, and the parts of kb a plugin may stand in
  for (roles), with who holds each now.
- **The dock** draws the same marks on the page the reader is on, with the
  cards of what is on that screen.

Beside either map is the list of its places (under it in a window narrower
than 1024px, each scrolling on its own), each opening in place to its
card: what it is for, who added what to it by name, and one line that copies
a brief for an agent, with what the reader typed that they want there. The
code that adds to it, and what a developer asks of it, are behind one button.
A place only kb's own extensions can add to says so in that line. A search
looks in both maps, by a place's words and by the names of what is added to
it. "Added by" shows one plugin's additions: they are lit on the copy, its
places alone are listed, and the count beside a place is its own; or the
places nobody has added to yet.

What the atlas is opened at is its address, `/atlas[/by/<plugin>][/at/<point>]`
(`AtlasParams`), so a place or a plugin's additions can be linked to, and a
place that only one map shows opens on that map.

### The gallery

The gallery (`@kb/gallery-ui`, `/gallery`) is a visual composer over a
library of references: it helps a person find references and articulate
the image in their head, whichever way they come in. The library is a
structured Pinterest of one's own: styles, shots, camera angles and
motions, lenses, lighting, palettes, artists, each a node, and the images
that show them. It is optional and off by default. The model and the
reasons are two research records: the library,
[docs/research/2026-10-28-visual-reference-gallery.md](docs/research/2026-10-28-visual-reference-gallery.md),
and the ways in,
[docs/research/2026-10-30-visual-composer.md](docs/research/2026-10-30-visual-composer.md),
which also lists the workflows judged and not built.

- **Ways in are workflows, and a workflow is a view.** A workflow is a
  view of the family `gallery.workflow` (`WorkflowKey`, `@kb/gallery`):
  its key carries the question it answers (where the person is coming
  from), its steps, and the tags it reads and writes. The page lists the
  workflows provided (`familyViews`), in their pickers' order, and draws
  the chosen one through a `<ViewSlot>`; another family adds a workflow by
  providing a view of the family from its own UI half. What a workflow
  works on is the host's, not config: the nodes it may list, the library
  read from them, the look being made and the services the page has travel
  in the `ComposerFrame` context, as a graph renderer's frame does. A
  workflow's params name what it starts
  from (`from`, a node id), so `/gallery/<workflow>/<id>` opens a
  workflow on a visual, a look or any node.
- **Opening `/gallery` asks where the person is starting from.** The
  chooser lists the workflows by their questions and the looks made so
  far. The family's first two, the two the gallery is for (I know what I
  want; help me articulate it), are drawn large with their steps, and
  the rest under "More ways in", each naming what it reads and makes; the
  last workflow chosen on this device is offered first, and large. A look
  carried on, or a new one, replaces unsaved work only when the person
  says so. Each
  workflow page carries the same choice as a row of tabs, so a person can
  change their way in without losing what they have made.
- **Every workflow makes one thing: a look.** A look is a node tagged
  `#look`: its `description` (the brief, and the composer's subject), its
  `styles`, its `negative`, its `palette` (hex swatches), its pins (child
  nodes whose text is the note and whose `reference` is the visual), the
  node it is `for`, and its moodboard (a child `#canvas`). The page holds
  one draft look, shared by every workflow, and the look panel beside the
  workflow edits it: the description, the chosen styles by facet, the
  prompts per model family (read from the look by the composer's rule,
  never stored), Enhance, the palette, the pins and their notes. Saving
  writes the look; a saved look reopens as the draft. A look opens as a
  moodboard, and exports through one contract (`LOOK_EXPORTS`, each entry
  a label, what its file is named after the look's name (`exportFileName`),
  and a rendering of the look), offered by one picker
  to copy, download or preview: the brief for a person (`briefOf`), and
  the 3D art direction a builder follows (`artDirectionOf`). The art
  direction writes each chosen style under its facet with its notes (what
  it looks like, what it is made with, where it is seen, how to make it
  per tool), and every style a chosen one is made with, however deep,
  under its own facet and marked with the style that calls for it; then
  the palette, what to avoid and the references. It is for building, so
  it holds no image model's prompt, and a look with no styles has none.
- **The moodboard is the canvas family's, through a declared need.** The
  canvas family's page half provides `BoardService` (`@kb/ui-sdk`): a
  board under a node, and a card placed on it for each node not yet there,
  with the node's picture beside it. The gallery's `moodboard` child
  injects it and offers the look's moodboard at `MoodboardPoint`; while
  canvas is off the child pends and the look panel says the moodboard
  needs the canvas and where to switch it on. A pin's card shows the pin
  node, so a note edited on the board is the note in the look.
- **The palette is extracted in the browser** from the look's pins
  (`paletteOf`, `@kb/gallery`: a median cut over the pinned images'
  pixels, drawn small on a canvas element), so it costs nothing on the
  server and nothing until a look has pins.
- **On a phone** the workflow and the look are two panes under the
  workflow's tabs, and a workflow that has panes of its own (Browse:
  visuals, facets, sources) shows them one at a time.

- **Everything in it is a node.** A visual is a node tagged `#visual` whose
  `media` field embeds its image (`![…](assets/…)`, so it renders as node
  text does) and whose `styles` field refers to the styles it shows. A style
  is a node tagged `#style`; its facet is the nearest ancestor tagged
  `#facet`, a reading of structure, not a field, so moving a style re-files
  it everywhere. A style's `prompt` and `negative` are templates; one with
  no template composes as its name. A style also carries what a builder
  reads: its `description` (what it looks like), what it is `made with`
  (other styles, so "cel-shaded" names its toon ramp and outline), the
  works it is `seen in`, and `how to` make it, one value per tool (Three.js,
  Blender, Godot). The starter's 3D facets (3D style, presentation,
  projection, rendering technique, and 3D setups under Lighting) carry all
  of them. An online source is a node tagged
  `#image source`, with a `search url` (`{query}` stands for the query)
  and a `source kind`. The family seeds the tags, the fields and sixteen
  sources, image and 3D; the page offers a starter, which the server adds
  (`ext.gallery.starter`; `starter.ts` in the server half: facets of
  styles, and a `Library` that becomes where saves go, the gallery's
  `save into` setting, brought out of Trash by the next picture that is kept),
  so its vocabulary is never in a page's download.
  The library starts with a dozen
  public-domain works (`starter-visuals.ts`, beside it: Hokusai to
  Dorothea Lange, from Wikimedia Commons, credited with their pages) and
  one scene rendered in fourteen of the 3D styles (kb's own, CC0, made by
  the three.js scene in `docs/research/assets/2026-10-31-3d-styles/`), each
  filed under the starter's styles it shows, so Browse and Remix have
  something to work on from the first minute. Each carries its bytes in
  source, so a release's one bundle carries them and a page never does.
- **The page reads its replica, never the store.** `libraryOf`,
  `filterVisuals` and `facetCounts` (`@kb/gallery`) are pure over the node
  set, so a facet click is a pass over memory: about 70 ms at fifty thousand
  visuals where the same counts as datalog take 750 ms (research record §7).
- **Facets filter by OR within a facet, AND across**, and count
  disjunctively: a style's count is over the visuals every _other_ facet's
  choice lets through, so choosing within a facet never zeroes its siblings.
- **The grid is a virtualised masonry.** Tiles go, in order, into the
  shortest column, at the aspect the visual records (`width`, `height`;
  square when it records none). Only the tiles within one viewport of the
  window, either way, are elements; the window's tiles are found per column
  by binary search, so a scroll frame costs what it shows, not the library.
  The grid is its own scroller. It fills the slot it is placed in, whether
  that slot is a flex child or a block with a height of its own. The slot
  never has to be laid out a particular way to make it scroll. A grid sized
  to its content instead would scroll nothing and draw every tile. Every
  workflow gives its grid such a slot, wide and narrow: a narrow pane's
  scrolling column is a flex item, so the workflow inside it still has a
  height for the slot to take.
- **The gallery's workflows**, each a view of the family, in the tabs'
  order:
  - _I know what I want_ (`know`): a term typed is completed from the
    style library at the start of a word ("toon" finds "toon ramp", not
    "cartoon"), each suggestion named with its facet, then the styles made
    with those, named with what they are made with ("cel-shaded, with toon
    ramp"); a suggestion's description shows on hover, as it does on a
    facet's styles and the look's, and Enter takes the first; a word the library lacks joins the brief or becomes a style
    under a facet (`addStyle`), so the library grows as it is used. The
    references that show every chosen style appear beneath, or, when none
    does, those that show the most (`nearest`).
  - _Help me articulate it_ (`articulate`): start from words and pictures
    dropped or pasted (kept as assets); Reflect asks the model to break it
    into axes (`axesOf`: subject, mood, lighting, camera and lens, palette,
    era or style, artists, composition, motion, each reading the library's
    facets by name, and a facet no axis names is an axis of its own), and
    each axis offers chips drawn with an example picture (`examplesOf`), a
    new word dashed. With no model, every axis offers its styles to pick by
    hand. Then react: references nearest the look to like (pin it and take
    its styles), refuse (offer less like it) or take one axis from (its
    styles on that axis, pinned with that note), and either/or cards, two
    styles of an axis the look has nothing in (`eitherOrs`).
  - _Set up a scene_ (`scene`): a studio dock, and the scene is the look,
    nothing beside it. Its field is the look's brief, where `#` completes
    a style as Compose does and takes it; `#` alone offers a style of each
    part to start from (`hashOffers`), and a library with no styles says
    so, so the keystroke is never silent; Escape puts the offer away, as
    for any list under what is typed. Its parts are the library's axes
    (`axesOf`, the subject aside, since the field is the subject), plus
    References, the look's pins. Each part is a card showing what fills it
    with its example picture, or "Auto" while nothing does, which is no
    stored value: the prompt leaves an empty facet to the model, as it
    always does. A part opens one picker: its facets as tabs, their
    styles as picture cards with their descriptions, which toggle and
    leave it open, and a first tile that names a new style under the
    tab's facet (`addStyle`); Escape forgets that name before it closes the
    picker. References offers the library's visuals,
    the pinned first, then those most like them (`moreLike`). Above the
    dock, the scene so far as pictures. Its prompt and exports are the
    look panel's.
  - _I have a picture_ (`reference`): one visual (`from`), picked or
    dropped in; its styles as chips, the model's reading of the picture
    (read as it opens when the person's model sees, which the completion
    says without asking a model, and on asking otherwise), more like it (`moreLike`, by shared styles), and its
    variations along one axis (`variationsOf`), each a whole look.
  - _Browse my library_ (`browse`): the virtualised grid beside one column
    of facets or online sources, and an open visual's detail in their
    place; in a narrow viewport the grid is a pane of its own under the
    same tabs.
  - _I found something_ (`capture`): a picture dropped, pasted or chosen
    is kept through `asset.upload` and becomes a visual with no styles. An
    https link to a picture is fetched by the server
    (`ext.gallery.capture`), but only from the image hosts its server entry
    lists, and those of its search sources (`captureHosts`), and becomes a
    visual whose `source` is the link; a link to any other host is refused
    and kept as a link alone, a visual with no media, which the page says.
    Untriaged is a visual with no styles,
    read, never stored. Triage shows one at a time: a type-ahead over the
    styles that gives a style to the visual itself, a pin to the look, and
    Next (Enter takes the first suggestion; ArrowRight or `n` moves on).
  - _Mix what I have_ (`remix`): two or three sources, visuals or saved
    looks, laid out one axis at a time with a choice per axis of whose
    styles to take; "Make the look" takes the union and pins the visual
    sources, each noted with the axes taken from it. Varying one look along
    one axis is the same move with one source (`variationsOf`).
  - _It is for something in kb_ (`node`): a node opened on or found by its
    text becomes the look's `for`, so its backlinks show its art
    direction; its words fill an empty brief, its looks can be carried on,
    and the workflow hands on to Articulate or Compose.
- **The look's styles are the selection.** Browse filters by them and
  Compose shows their references (`referencesOf`): every visual while the
  look has none, the ones that show all of them, or, when none does, the
  closest, the ones that show most of them, said to be so, never an empty
  grid. The prompt composes them: in facet order,
  they wrap the look's brief by A1111's rule (`{prompt}` in a template is
  replaced; a template without it is appended) for one model family; a
  family that reads no negative prompt gets none. The composition is tidied
  as a person pastes it: an empty brief leaves no dangling comma, and a
  part several styles add is kept once. A visual's "Add its styles" adds
  them to the look.
- **The model is asked through a declared need.** The gallery's `model`
  child injects `ModelCompletionService`, which the agent's half provides
  over its `ext.agent.complete`, and offers the composer's model at
  `ComposerModelPoint`: Enhance, Reflect and "Ask your model" use it.
  Whether the model sees is the completion's to say (`sees`, over the
  agent's `ext.agent.sight`, which reads the provider and asks no model).
  Reflect sends the person's pictures as asset paths, as many as the
  completion says it takes (`ModelCompletion.pictures`); the reply says how
  many the model saw, and a model that cannot see is sent the words alone,
  which the page says. A request with pictures that fails is asked again,
  by the composer's model, with the words alone, and the page says why the
  pictures were not read. Enhance sends the
  prompt as the message and a system prompt for the family
  (`enhanceInput`, `@kb/gallery`: an instruction-LLM's role, how that
  family reads a prompt, whether it reads a negative, and the rewrite
  alone as the answer), and shows the reply as an editable prompt of its
  own, with its Copy and "Use as brief", while the composition it was made
  from stands. While no family provides a completion (the agent off, or no
  `kb ui` to host it) the child pends and each use stays, dimmed: its title
  and a tap say that it needs the agent and where to switch it on. The gallery holds no
  model client and names nothing of the agent family; a failed completion
  is a toast, with its reason.
- **Online sources keep their terms.** A link source (Pinterest, Are.na,
  Unsplash, Lexica; for 3D, ArtStation, Shadertoy, Godot Shaders, Blender
  Studio, Blender Artists, BlendKit, YouTube) is its search page opened in
  a new tab; kb never calls it. An API source (Civitai, Openverse;
  Sketchfab, Poly Haven, the three.js examples) is searched through
  `ext.gallery.search` (`@kb/gallery-net`), PG only. A source that
  publishes a catalogue instead of a search (Poly Haven, the three.js
  examples) is read for the query by its adapter: an entry matches a word
  of the query that begins one of its own words, the entries matching most
  first, and one that matches none is left out. A result is kept
  through `ext.gallery.save`, which downloads it only from hosts the source's
  adapter names, over https, through at most two redirects, and then writes
  only through core's `asset.upload` and `node.add`, with the result's page,
  creator and licence on the visual. A source's answer is remote text, so
  every adapter's results are held to one rule (`admitted`): the image and
  the thumbnail the page shows on the adapter's hosts, and the page it
  links over https, each as a request would be sent. A search drops a
  result that breaks it, and a save refuses one before it fetches.

### The routines calendar

The routines family's browser half (`@kb/routines-ui`, `/calendar`) draws
every `#event`'s instances as a calendar: a month, a week, a day or an agenda of
the next two weeks, open at the day the URL names
(`/calendar/<mode>/<day>`). A narrow screen opens on the agenda, and the
week is the default elsewhere. The model and its Google sync are the
family's, specified once in
[docs/research/2026-11-02-kb-routines-gcal.md](docs/research/2026-11-02-kb-routines-gcal.md);
the page adds no storage of its own. The page speaks the family's labels: a
person makes, edits and syncs _events_, in the Events calendar. The ids,
test hooks and code keep `routine`, as the relabel keeps every id
([data plane → migrating the routines data](docs/research/2026-11-10-data-plane-fields-events.md#65-migrating-the-routines-data)).
The Google app's own name, "kb routines", and the pages that name it stay
as they are, since a person's Cloud project registered them.

- **One expansion.** What the page shows is `calendarEntries` in
  `@kb/routines`. It reads each routine through the engine's own reader and
  expands the recurrence the routine's event is sent with (`recurrence` in
  `projection.ts`, via `seriesDays`), so the calendar cannot show an instance
  Google is not sent. A date UNTIL bounds the day; a UTC UNTIL bounds each
  instance's start. A routine the engine could not send is listed above the
  grid with its reason, and opens in the editor.
- **Every edit is a node write.** A gesture becomes `node.add`, `node.update`,
  `node.delete` or `node.restore` calls (`calendar-edits.ts`), made in order
  through the page's invoke path; the engine sees the write and pushes it.
  - Moving one instance of a series writes its `#occurrence` (state moved,
    moved to, at).
  - Taking an instance's tick, skip or move back deletes that fact, saying
    what the calendar wrote in it (`made`, DESIGN.md → Removal), so one a
    person has added notes to is kept in Trash, where that is on. Ticking,
    skipping or moving that day again takes that one out of Trash, with its
    notes, so an event has one fact for one day (`makeFact`).
  - Moving the series, or a one-off, moves everything by the dragged
    instance's displacement. That covers the routine's start and time, its
    rule's weekdays, each fact's original day, and each moved instance's
    place, so the dragged instance lands where it was dropped.
  - A rule that cannot move by days is refused (`MovePlan`'s reason, shown
    as a toast) rather than rewritten. That covers an ordinal weekday,
    `BYSETPOS`, `BYMONTH`, an every-few-weeks rule whose days would cross a
    week boundary, and a day of the month that would leave 1–28. A
    destination that is not a day and time is refused the same way.
  - Resizing changes the routine's duration, since an occurrence has none.
  - Ticking done and skipping write the instance's fact. Taking either back
    restores a moved fact to moved, and otherwise deletes it.
- **Gestures.** One pointer controller (`drag.ts`) serves every layout. It
  follows the one pointer that pressed, and drops the gesture when the page
  goes away. It reads the day cell under the pointer (`data-calendar-day`)
  and, on the week's grid (`data-calendar-timed`), the quarter hour it is
  in. A press that does not travel past the slop is a click. A drop, a
  resize's new end and a dragged slot are read as instants on the page's
  clock (`instantAfter`), so a span across a DST change lasts the time it
  shows. A timed instance dropped on a month day keeps the time it shows. Dragging a repeating
  instance asks "Just this one" or "The whole series". Done and skipped
  instances do not move. A click on an empty slot opens the editor on a
  half-hour draft there, and a drag sets its length. Nothing is created
  until Save.
- **Week and day share one time grid.** The day header, the all-day row and
  the hours are rows of one column template inside one scroller (`time-grid.tsx`),
  the first two held at the top, so a scrollbar narrows every row alike.
  Week lays out seven columns and opens a little above seven (or above the
  earliest timed instance when it is earlier); Day lays out one column and
  opens a little above the current hour on today, else above the day's first
  timed instance (or seven when it has none), so that hour's label is drawn
  whole.
- **A chip with little room.** Its name is cut with an ellipsis. A time is
  shown whole or not at all, because a time cut short reads as another time:
  first its end is left out, then its start. With no room for a letter of its
  name, the chip is its dot. Where it stands on the grid and its tooltip say
  the rest.
- **The editor.** Title, the day (a button that opens a month: arrows move
  a day or a week, Page Up and Page Down a month, Enter picks), All day as
  a switch, and start and end times typed ("930", "9:30pm") or picked from
  a quarter-hour list, the end's list starting after the start and saying
  how long each would last; moving the start keeps the length. Then the
  repeat (presets read back from the rule, a custom frequency, interval,
  weekdays and monthly by day or weekday, ends never, on a day or after a
  count, and the raw rule, said in words below its choice when the choice
  does not already say it) and the calendar, and for a routine its sync
  state, Open in Google Calendar and Sync now. What stops Save is said in
  words, one problem at a time: no day, a time that isn't one yet, an end
  at the start, a repeat that ends before it starts, a rule the engine
  could not send. Enter in a field saves, Ctrl or ⌘+Enter saves from
  anywhere, Escape closes the picker on top and then the editor, and Tab
  stays inside it. New and `c` start today at the next half hour when
  today is shown, else at nine on the day shown, for half an hour. The
  instance popover's Move this one uses the same day and time fields.
- **Sync status.** Every instance carries a dot for its routine's status,
  or its occurrence's own when it has one: synced, pending or error, with
  the message as its tooltip. A calendar in preview or paused says it is not
  sent. The statuses are node fields the sync host writes
  ([Status on nodes](docs/research/2026-11-02-kb-routines-gcal.md#status-on-nodes)).
  - **A status belongs to the node a write is for.** The engine sends what
    differs from what Google holds: the series' event when the series
    changed, an instance when its fact did. It says pending, then synced or
    failed, on that node alone. So ticking one instance Done never says its
    series waits, and an instance that fails never fails its series.
  - **A taken-back fact's day** goes back to its series' default with no
    node of its own, so its write says nothing.
  - **A change taken back before it is sent** writes nothing, and is synced
    again.
  - **A deletion sent, then undone,** publishes the event and its facts
    again, since its series was ended.

  The toolbar groups its controls, all one height: Today and the steps,
  the title, the layouts, then sync, then New. Sync's group reads the worst
  state showing as text with its dot (a status, not a button), counted in
  writes:
  - each node the instances shown read their status from is one, however
    many of one series' instances a week shows;
  - each calendar node whose own status says so is one more: its list call,
    or the endings of series whose events are gone.

  Beside it sit
  Sync now (`ext.routines.sync`) and Sync services as icon buttons; with no
  account yet it offers Set up sync instead.

- **Time zones.** Instances are drawn on the browser's clock, and a drop is
  converted back to the routine's zone, so a routine in Berlin dragged on a
  page in Ho Chi Minh City keeps its meaning. Across a DST change a
  routine keeps its wall-clock time; a span across the gap is drawn to its
  wall-clock end.
- **Keys.** `m`, `w`, `d`, `a` switch the layout; `t` goes to today; `→`/`j`/`n`
  and `←`/`k`/`p` step by the layout's span; `c` makes a routine. Keys are
  ignored in fields, dialogs and modifier chords.
- **One-offs tick like series.** A one-off's one instance is its event, so
  its `#occurrence` on its start day is that event's own state: done sends
  it ✅ and grey, skipped cancels it.
- **One box per instance.** What the calendar floats over a pressed
  instance is its box (`EventCard`, `event-card.tsx`): when it is and how
  it repeats, its state and sync state, Done, Skip, Move this one, Edit
  event, Open in Google Calendar and Open in outline. The popover only
  places it and puts it away (`EntryPopover`, with its Close button).
- **An event on its own.** An `#event` node opens in its own view
  (`RoutinesEventView`, `routines.event`, the tag's default view, DESIGN.md
  → a tag's view sets how its nodes show): that same box, for the event's
  next instance (`nextEntry`: a series' first on or after today, within two
  years; a one-off's one instance, whenever it is), so a person ticks,
  skips, moves or edits an event as from the calendar, through the same
  actions, and Edit event opens the calendar's editor. A series that has
  ended, or one the calendar cannot show, says it has no instance and can
  still be edited and opened. The box says when an
  instance synced as it says its other times, on the page's wall clock
  ("Synced to Google Calendar at Nov 10, 14:43"), in the box and in a sync
  dot's tooltip alike (`syncShown`).
- **An event's repeat field reads as its line does.** The field is of
  the family's repeat type (DESIGN.md → Plugin data migrations,
  `routines.repeat-type`), whose value kind (`repeat-value.tsx`) shows the
  rule in the words the line and the box use ("Weekly on Tue", the
  one `describeRepeat`, read against the start and end of the event that
  holds the field) with the rule as its title. Editing it puts the caret
  in the rule itself: the editor is the text kind's own surface, which the
  kind draws while the slot edits, so a rule is typed as any text is.
- **An event's preview is one line.** Under the node's row its preview
  is one muted line for the same instance (`EventLine`,
  `event-line.tsx`), in the label type at the row's indent plus one: the
  calendar's dot and name, the day and time ("Fri, Nov 6, 08:30–09:30"),
  how it repeats, its state when it is not scheduled (Done, Skipped,
  Moved), then its sync state and, when Google holds the event, Open in
  Google Calendar, as icons whose tooltips say what they mean. It never
  repeats the title the row already shows; an event with no instance to
  show says so on the line. Pressing the line, or Enter or
  Space on it, floats the box over it as the calendar does
  (`EntryPopover`, at `EVENT_BOX_WIDTH`), so every action is one press
  away on any screen. Narrower than the line, it wraps after the time.
  Which line it is follows the view key's kind of preview
  (`ViewKey.preview`, DESIGN.md → a tag's view sets how its nodes show),
  and the event's key says live:
  - **still** would be the line as said, with no actions of its own and
    nothing that changes as time passes;
  - **live** is the view's controls acting in place: Done, Skip and Move…
    show over the line's end while it is hovered or holds focus, on its
    own ground faded in from the left, so showing them never makes the
    line taller or moves what is below it. They are the box's own choices
    (`instanceChoices`, one list for both) in their short words, and Move…
    floats the box with its move fields open. On a screen that cannot
    hover they stay in the box. Before the instance starts, within a day,
    the line leads with how soon ("in 20 min"); while it runs, with how
    much is left ("now · 12 min left"), over a thin progress line along
    its foot. Either says the day, so the line then shows only the time.
    Both follow the page's clock on their own, a minute at a
    time.

### Sync services

`/calendar/sync` (`RoutinesSyncView`) lists the `#google-account` nodes as
sync services, each with its state, and Add sync service opens a provider
picker (Google is the one provider). Picking one adds an account node and
opens its setup at `/calendar/sync/<account>`: a wizard of eight numbered
steps with a progress bar, a vertical list beside the step on a wide screen
and a horizontal one above it on a narrow one.

- **Where a person is, is the account's own data.** The project id
  (`google project`) and the steps confirmed by hand (`setup done`, options
  project, apis, branding, domain and audience, and `existing` for a
  project the person already had) are fields of the account node;
  the rest is read from what is there: the client is set when its two
  references are, connect is done when the account's status is synced, and
  calendars when one linked calendar is provisioned with sync on
  (`readAccountSetup` in `@kb/routines` → `setup.ts`, the one reader). The
  wizard opens at the first step not done, so leaving and coming back
  resumes, and a later step stays shut until the ones before it are done.
  Changing the project takes back what was confirmed for the old one.
  One confirmation can vouch for others (`COVERS` in `setup.ts`, the one
  table): a publish counts the Branding page step (`domain`) done, so an
  account confirmed past it before the step existed keeps its place, and
  `existing` counts every step up to the client done.
- **Two paths, one wizard.** Step 1 offers a new project or one the person
  already has, with the Calendar API on, its app published and a Web
  client. Choosing the second names the project and confirms `existing`,
  so the wizard resumes at the client step, which then asks for kb's
  redirect URI on that client instead of a new one. Choosing a new project
  again takes `existing` back.
- **Each step links to the Console page it needs**, with the project
  chosen (`?project=`), and says what the person will see there. Where kb
  can check a step, it does: the client step shows the exact redirect URI
  (`<public origin>/calendar/connect`) with a copy button, and Check with
  Google and save sends the pasted id and secret to the host, which asks
  Google's token endpoint before keeping them (`ext.routines.client`); a
  wrong client, a deleted one, one of the wrong type or a missing redirect
  URI each comes back as its own sentence (`setup-calls.ts`, the one table
  of codes to words). The secret leaves the field once kept, and nothing
  the page receives afterwards holds a value.
- **gcloud.** When the host has `gcloud` signed in (`ext.routines.setup`
  says so), step 1 offers to create the project and enable the Calendar API
  for the person (`ext.routines.automate`), with the account gcloud uses
  named before they press.
- **Connect is the person's.** Connect with Google trusts the account's
  binding as the person (`sandbox.trust`), asks the host for Google's URL
  (`ext.routines.connect`) and goes there. Google sends the person back to
  `/calendar/connect`, which hands that address to the host once
  (`ext.routines.finish`), clears the callback parameters in the current history entry,
  and returns to the setup. Every write here is `approval: "required"`, so
  an agent cannot set up, connect or remove a service, and the host offers
  the page a binding to trust (`ext.routines.binding`) only when the
  account names the references the host placed for it: pressing Connect
  approves connecting the account, never a secret an earlier write pointed
  its fields at.
- **Calendars.** The last step lists kb's calendars and a new one by name;
  each one picked is linked to the account, given its own Google calendar
  (`ext.routines.provision`, under its trusted binding) and switched on.
- **Connected.** A done service shows its state, project, where its
  secrets are kept and its calendars, with Reconnect, Review the steps and
  Remove. Remove asks first, then revokes Google's access, erases what the
  host kept, pauses and unlinks its calendars and deletes the account.

### Locations

The locations family's browser half (`@kb/locations-ui`; the model is
DESIGN.md → [Locations](./DESIGN.md#locations)). It contributes no view and
no route, only a sidebar section and a command, and it loads while the server
reports the family on.

- **The Locations section** sits below Pinned (`order: 110`) and draws the
  rows `location.list` answers, in its order: pinned first, then most
  recently opened. The current root is the active row; every row carries a
  dot for its status (`served` success, `closed` faint, `missing` and
  `not-a-store` warning, `broken` destructive), named for assistive
  technology.
- **Opening is navigation.** A click runs `location.open` and goes to the URL
  it answers in the same tab (`location.assign`); ⌘-click (Ctrl-click) goes
  there in a new tab. The tab is opened before the call, while the click
  still counts as the person's gesture, and closed again when the open is
  refused, which is shown as a toast. The section hears the click through
  `SidebarRow`'s `onClick(event)`.
- **A row that cannot be opened says why.** It is muted, and an indented
  "Forget · <reason>" row under it runs `location.forget`. Re-pointing it is
  a field edit of its path in the home store, not a gesture of the section.
- **The section never breaks the page.** A home store that cannot be read,
  or a page no server answers, is one muted row, "Locations unavailable",
  with the reason; a warning (no home store yet) is one muted row.
  Clicking either reads the list again, as regaining focus does, since the
  servers it reports start and stop outside this page.
- **⌘K "Open location…"** is the `sys.command` node the family seeds. It
  opens the home store, whose own page lists every location here.
  Listing the rows inside ⌘K waits on a palette step a command can hand a
  list of choices to (GAP [[01M53VP7RKJG53B305MM26AYVG]]).

### Days

The days family's browser half (`@kb/days-ui`; the model is DESIGN.md →
[Days](./DESIGN.md#days)). It loads while the server reports the family on.

- **A day is an ordinary node, and opens in the node page** ([Node
  pages](#node-pages)), as Tana's days do: its title, tags and fields, its
  children in the view a person chooses, then its References. Nothing about
  the page is the family's: the first row, the keyboard, the title, the
  chips and the view switcher are every node's. What is dated the day is
  its References, listed under the date field that dates it ("as due";
  DESIGN.md → [Days](./DESIGN.md#days)). The family's old day page, a
  default view for `#day` (`sys.view.days.day`), is retired in the seed,
  so a store that held it opens without it.
- **Made or edited.** Days contributes a section below the outline for each
  period tag (`ui.node-sections`): **Made or edited this day**, **this
  week** and **this year** (`order: 30`), and so for a person's tag that
  extends one. It lists the nodes whose created or updated instant falls
  within the period in the page's zone, newest first, at most 30. Schema,
  the period nodes and `sys.*` nodes are left out. Each row opens its node
  (`NodeLinkRow`). It is off by default: the family's setting `made or
edited` (`sys.f.days.touched`: `hidden` or `shown`; empty reads
  `hidden`) shows it. Its body is a chunk of its own, fetched the first
  time a period's page shows it. Another family that shows something on a
  day contributes its own section for `#day`, and days never imports it.
- **A date opens its day.** Days replaces the page role `ui.date-target`:
  following a date value opens that day's node, made if need be through
  `ext.days.today`. If days fails, the role's recovery
  demotes it and core's default leads nowhere.
- **A day the page holds opens from the page.** Only a day it does not hold,
  or holds in Trash, is asked of the server, so today opens with kb away too,
  once it has been made. A day that is refused, or that kb is not there to
  make, does not open, and a toast says why in the refusal's own words ("Today
  did not open: kb is not reachable. Try again when it is back."), from the
  Today row, its command, the day steps, a followed date and `@` alike.
- **A day in Trash comes out for whoever asks for it.** The Today row, its
  command, a day step, a followed date, a picked `@` date and a capture bring it
  out, with what holds it there: the week, the year or the journal
  (DESIGN.md → [A place kb chooses is never in
  Trash](./DESIGN.md#a-place-kb-chooses-is-never-in-trash)). The page names what
  came out in a toast (_Restored Daily notes from Trash_), as it does for every
  action that answers it, and opens the day once it holds it out of Trash. A page
  that loads asks for nothing in Trash (`todayInTrash`): it stays home.
- **The Today row** sits under Home in the sidebar (`order: 5`) and opens
  today's node, making it if need be. It is the active row while today's
  node is open.
- **"Go to today"** is the `sys.command` node the family seeds
  (`sys.cmd.days.today`), in ⌘K and on `Mod-Shift-D`, a binding on the
  page's own key context (`core.page`; [Outline editor →
  Keybindings](#outline-editor-i1)), so the key opens today wherever focus
  is.
- **"Previous day" and "Next day"** in ⌘K step from the day shown in the
  focused pane, or from today if that pane shows no day, opening the adjacent
  date through the date target.
- **Opening on today.** Where a page that loads at the root opens is the
  page role `ui.landing` (DESIGN.md → [Provider roles](./DESIGN.md#provider-roles)).
  Core owns it and stays home, and days replaces it. Days answers today's
  node, making it if need be, unless the family's setting `open on`
  (`sys.f.days.openOn`: `today` or `home`; empty reads as `today`) says
  home, or today is in Trash. The shell asks once per page load, when the graph
  and the families' plugins are first in (`landOnce`), so switching days on
  later, or reloading a plugin, never moves the page. The shell asks only for a
  page that has stood at `/` since its load began, with nothing in its URL,
  and moves only if the page has not moved by the time the answer comes.
  The sidebar is drawn before the load is done, so Home, pressed there on
  a page still loading somewhere else, opens Home. Until the answer settles the
  workspace shows its neutral "Opening your workspace…" state, never the
  root, so a load that opens on today paints today first; a navigation
  while it is asked (a sidebar row, Back) ends the wait where the person
  went, and leaves the call it asked under the same deadline. The move
  replaces the root's history entry, so Back leaves the page. Days answers once today's node
  is in the page's replica, which on a slow machine or connection is when
  the live connection brings it. The wait is bounded by one deadline over
  the whole election, about 4 s: if days fails (the action refused today's node) or has not
  answered by then, the page stays home, drawn at once, and a toast says
  "Stayed home:" and why ("the landing did not answer in time").
- **The capture target's replacement** answers today's node, in the
  page's local day, unless the family's
  `captures` setting says the top level. ⌘K "Add node" with nothing
  selected, a picker's "create" row for a new top-level node, and the one of
  `[[` and `@` all go through the role (`capturePlace`), so each lands in
  today. The replacement never answers the top level for a day it could not
  have: it is refused, and the capture goes to the top level with a toast
  that says so (DESIGN.md → [Days](./DESIGN.md#days)), or it overruns the
  capture role's budget, and the role demotes it.

## Design tokens

Families declare pure `colorTokens` fallback maps. The page supplies a composed
`ColorTokenReader` through the rendering port. Bundled fallback data is
available even for disabled families; loaded declarations contribute through
`ColorTokenPoint`, without adding metadata to the server registry rows or wire.
Server renderers can compose the same reader without a host.
Undeclared tokens retain their CSS variable with a neutral fallback; page
renderers warn in development. Conflicting fallback declarations are refused.
Core owns only generic tokens
and the reader contract.

A whole design system (colour, type, faces, weights, radius, elevation,
border width, density) can be swapped by redefining one set of custom
properties. Components never carry a raw value, so nothing has to be edited
beside that set.

### Layers

| layer              | file                                                                                   | holds                                                                                                                                      | may name    |
| ------------------ | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------- |
| 1. design system   | `ui/src/design-system.css` (the default); each contributed system's sheet (the others) | the values a skin chooses, as plain custom properties, with the colour overrides for dark                                                  | values only |
| 2. bridge          | `ui/src/index.css`, `@theme inline`                                                    | the mapping from layer 1 into Tailwind's namespaces (`--color-*`, `--text-*`, `--font-*`, …)                                               | layer 1     |
| 3. component roles | `ui/src/tokens.css`                                                                    | row metrics, and the classes that compose layer 1 into a role (`.kb-text` is body text at the body step, `.kb-tag` a chip at the tag step) | layer 1     |

Components use layer-2 utilities (`text-meta`, `bg-popover`) and layer-3
classes (`kb-text`). The bridge is `inline`, so every utility compiles to a
`var()` of a layer-1 property rather than a copy of its value: redefining the
property on another selector re-skins every utility that reads it, at run
time, with no rebuild.

For every namespace kb owns, the bridge first resets Tailwind's defaults
(`--text-*: initial`). The only steps that exist are then the design
system's. A Tailwind default such as `text-sm` does not compile at all, so it
cannot pass as tokenized while bypassing the scale.

### Design systems

A design system is one complete set of layer-1 values, with a light and a
dark variant. Which systems exist is a plugin point: core contributes its
default, families contribute the rest, and the page names none of them.
kb ships six; the last three are whole themes (Themes, below):

| id                 | from                  | character                                                                                                                                                                                                                                                            |
| ------------------ | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kb` (default)     | core                  | the nxus palette: neutral grounds, a warm amber accent, Inter, 8px corners                                                                                                                                                                                           |
| `themes.paper`     | the themes family     | warm off-white and ink, an ink-blue accent; the platform serif (`ui-serif`, New York on macOS, so nothing is downloaded); 5px corners, 0.5px hairline borders, soft low shadows, density 1.08. Dark is warm charcoal                                                 |
| `themes.terminal`  | the themes family     | dark-first phosphor green on near-black; one monospace face throughout, a type scale half a step smaller to suit it; 4px corners, density 0.875, and elevation drawn as an accent outline and glow rather than a cast shadow. Light is green ink on white            |
| `zzz.theme`        | the ZZZ family        | after Zenless Zone Zero: a near-black street, lime and yellow; Archivo in black narrow italic capitals for titles and a wide italic strip for labels; bevelled corners, 2px outlines, hard offset sticker shadows, leaning chips; a jelly spring. Light is newsprint |
| `transistor.theme` | the Transistor family | after Transistor: a teal Cloudbank night, ivory ink, cyan with magenta, red and gold; Marcellus SC titles, amber Share Tech Mono labels, Jost text; scooped corners, elevation as a cyan glow; a slow, deliberate settle. Light is Cloudbank by day                  |
| `yorha.theme`      | the YoRHa family      | after NieR:Automata: light-first warm beige paper, khaki ink, a rust accent; Barlow text, Barlow Condensed capitals for titles and labels; square corners, flat ink offset blocks; mechanical motion with no bounce, a glitch on failure. Dark is a khaki night      |

- **The point.** `DesignSystemPoint` (`ui.design-systems`, `@kb/ui-sdk`,
  beside `BackdropPoint`) holds one `DesignSystem` per contribution: its
  `key` and its `stylesheet`.
  - The key is the system as its declaration names it (`SeedOption`: an id,
    `<family>.<local id>`, and a label). `provideDesignSystem` contributes
    it under the key's local id, so it answers to the declared id, as a
    backdrop does. Core's key, `kb`, has no family part: core contributes
    it in the root namespace.
  - The stylesheet is the CSS the page adds to paint it: exactly two
    blocks, under its own id.

    ```css
    [data-theme="themes.paper"] {
      /* every layer-1 value: base and light colours */
    }
    .dark[data-theme="themes.paper"],
    .dark [data-theme="themes.paper"] {
      /* the colours layer 1 varies in dark */
    }
    ```

    The default's stylesheet is empty: it is layer 1 itself.
    `design-system.css` declares its values on `:root, [data-theme="kb"]`
    and its dark set on `.dark, .dark [data-theme="kb"]`, so the default's
    two blocks are layer 1's own. A value that is only another's name (a
    title's face is the UI face, `--lab-accent` the accent, `--foreground`
    the ink the system says, [Inks](#inks)) is declared
    wherever a system starts, on `:root, [data-theme]`, so a card of one
    system on a page painted by another derives its own.

  - No renderer reads a value off a contribution. Canvas and WebGL
    renderers copy token values out of the computed style, and re-read
    them on the one appearance signal (see Radius, borders, faces, colour →
    _Canvas renderers re-read on one signal_). A change of system is an
    appearance change like light and dark, so the point carries no
    per-system values beside the sheet.
- **The painter.** `stores/design-system.store.ts` is the one owner of
  `<html data-theme>`, of `<html data-text-contrast>`
  ([Text contrast](#text-contrast)) and of the systems' sheets on the page.
  - It adds every contributed system's sheet as a `<style>` element
    (`data-design-system="<id>"`) after every sheet already on the page.
    The bundle's own stylesheet comes first, so a system's base block beats
    layer 1's `:root` and `.dark` (equal specificity, later source), and its
    dark block beats both (higher specificity).
  - It adds every sheet, not only the chosen one, because each option's
    swatch is a live sample of its system. The selectors are
    attributes, not `html[…]`, so the same blocks paint any subtree that
    carries the attribute.
  - A system whose plugin unloads takes its sheet with it, and a page it
    painted falls to the default.
  - It sets `data-theme` to the system shown and `data-text-contrast` to the
    level in force, and crossfades a change like a theme change, whoever
    writes the choice.
  - It records what it painted, the id, its sheet and the level, in
    `localStorage["kb-design-system"]`. A blocking script at the top of
    `<body>` in `index.html` paints that record before first paint, so a
    non-default system or level does not flash the default while the page
    boots and the graph loads. The script sits in `<body>` so that its sheet lands
    after the bundle's stylesheet, as the painter's does; the painter
    adopts the element. The record is derived from the last paint, and is
    never read as the choice.
- **A design system is declared, and its option is derived.** A family
  lists its systems' keys on its declaration, as declared options of the
  design-system kind (`declaredOptions`, `DESIGN_SYSTEM_OPTIONS`). The seed fold derives one option node per key under
  `sys.f.design-system` (`designSystemOptionId`), in declaration order and
  owned by the family (DESIGN.md → Extension families → Declared options).
  Core declares its default (`KB_DESIGN_SYSTEM`, `@kb/operations`). A
  contribution whose key no declaration lists has no option, so it cannot
  be chosen.
- **kb's other systems are families'.** The `themes` family
  (`@kb/themes`, `@kb/themes-ui`; optional, on by default) declares and
  contributes Paper and Terminal, sheets under its `src/design-systems/`.
  A whole theme (Themes, below) is a family of its own, one per theme:
  `zzz` (`@kb/zzz`, `@kb/zzz-ui`), `transistor` and `yorha`, each optional
  and on by default. Each declares its system, `<family>.theme`, and the
  page heads it brings under their local names (`zzz.broadcast`,
  `yorha.arena`), with `themeSystem` and `themeBackdrop` (`@kb/model`), so
  every theme's options have one shape; its browser half holds its sheet
  (`src/<family>.css`), its faces and its art (`src/art/`), drawn with the
  art kit `@kb/appearance-kit` (`useBeat`, `useGesture`, `ART_FRAME`, `band`),
  which knows no theme, and the kit's `deferred` (`@kb/ui-sdk`). Switched off, a family takes its systems and heads
  and nothing else; the page offers the default and whatever another
  family contributes.
  - **The themes were one family's once.** ZZZ, Transistor and YoRHa were
    the themes family's, under `themes.*` ids. Each theme family retires
    its old ids (`retires`, `retiredOption`; DESIGN.md → Extension
    families → the seed retires what it renames), so a store whose core
    node chose `themes.yorha` chooses `yorha.theme` on open, and a page
    head that chose `themes.arena` chooses `yorha.arena`.
  - **Version skew.** `.kb/nodes.jsonl` is committed and hosts pin
    different releases. An older build re-seeds the old option nodes (the
    seed adds what is missing) but writes no choice: core's choice names an
    option it does not declare, so it shows the default, as any choice
    nobody contributes does. The next newer open retires the re-seeded
    nodes again, and a store merged with a clone that still holds them
    converges the same way. Alternating builds on one committed store churn
    the file (the old nodes added, then retired); that is the cost of never
    rewriting a choice, and it ends when every host runs a build with the
    rows. `bundled/tests/theme-families.test.ts` holds all three cases; the
    theme-family contract (`app/ui/src/theme-family.contract.test.ts`)
    holds every theme family, and a test one, to its rows, its pairing and
    switching off alone.
- **The choice is core's setting.** Which system paints the page is a
  setting of core's node (`sys.extension.core`), since the page is core's
  and names no system. Core seeds the field, `sys.f.design-system`: it
  configures core, takes one value, and is a ref to one of its children,
  the declared systems' options.
  - The choice is read by `designSystemChoice` (`@kb/model`, `declaredChoice`
    over the design-system kind) and resolved against what is contributed
    by `shownDesignSystem` (`@kb/ui-sdk`). Where core's node chooses
    nothing, or a system nobody contributes now, the page shows the first
    contributed, which is core's default, since core's plugins load before
    every family's.
  - **Why a setting, not a preference.** A design system is a contributed
    option, as a backdrop is, so it is chosen the way a backdrop is: one
    choice mechanism for a thing a family declares. A choice made in one
    tab, on another device or by the CLI (`kb set`) paints every page of
    the knowledge base, and the option list is the field's own children.
  - **Light, dark and system stay device preferences** (`theme` in
    `kb-prefs`). `system` follows the OS, which a graph value cannot, and
    the right variant depends on the room the device is in, not on the
    knowledge base. Width stays one too.
  - **A page has no choice of its own.** Unlike a backdrop, the system is
    read from core's node alone: a design system skins the whole page,
    chrome included, not one node's head.
  - The choice was a device preference once (`designSystem` in
    `kb-prefs`), and before that the UI face was one (`font`). A stale key
    is ignored on read and dropped on the next write. A device that held
    `paper` or `terminal` holds no option of the field, so it shows the
    default until the setting is written.
- **The field is drawn as any field is.** The Settings page draws core's
  design-system field with the page's field editor, as it draws the
  backdrop's, and core's node shows the same field row. Its kind previews
  at card size, so the editor lays it out as a gallery (Option galleries):
  each card a small page carrying `data-theme`, so the system's own sheet
  paints its ground, ink, accent, faces, radius and border, with what the
  theme brings under it. At chip size the preview is a swatch, at rest and
  in the picker wherever the field is drawn value-only. The palette's
  _Switch design system_ command (`sys.cmd.switch-design-system`) steps the
  setting through the contributed systems from the one shown, and wraps
  (`chooseDesignSystem`).
- **The contract** (`app/ui/src/design-system-point.contract.test.tsx`)
  runs over every contributed design system: core's default, the page's
  families' and one from a test plugin, whose sheet restates layer 1 under
  its own id.
  - Each system answers to its declared id, and the seed holds its option,
    labelled, under the design-system field.
  - Its sheet holds only its own two blocks, and with layer 1 its id names
    exactly one base block and one dark block.
  - _Completeness_: it restates every token layer 1 sets, in every variant
    layer 1 sets it. Two exceptions, and only these: **shared** tokens (the
    JSON Canvas presets, `--canvas-color-*`, are document colours — a card
    saved as red is red in every skin — so no sheet may set them) and
    **derived** tokens (a layer-1 value that is only `var(--other)`, such as
    `--lab-accent`, follows that token and is inherited unless restated). A
    sheet sets no token layer 1 does not, and none a level of text contrast
    moves: it says its inks (`--ink-*`), never the ones in force.
  - Every layer-1 token resolves for it in light and in dark, and every
    colour among them parses.
  - The painter adds its sheet after the page's own; choosing it, by core's
    setting or on the Settings page, paints the page in it and names it in the
    appearance; a stale choice, or its plugin unloading, paints the default.
  - A rejecting case for each check holds the checks to failing: a missing
    token, a block under another id, a shared or unknown token, a colour
    that does not parse.
- **Guards over the same list** (each reads the contributed systems through
  `test-support/design-systems.ts`, which loads core's plugin and the
  families on by default into a kernel of its own, so a family's new
  system is checked with no list to update):
  - _contrast_ (`lib/design-systems.test.ts`): for every system and
    variant, at every level of text contrast, each text/ground pair
    (foreground on background, card,
    popover, secondary, accent, muted and sidebar surfaces; muted and faint
    text on every page surface; the accent as link text and as a fill;
    destructive and warning text; lab ink on lab ground) meets WCAG AA for
    body text, 4.5:1, or what its ink keeps at the level
    ([Text contrast](#text-contrast)), computed from the oklch values in the
    sheets and the level's mixes. There is no exception list: a pair
    below its bound fails. The same bound holds on the grounds the UI
    composes:
    every element holding text is read from the JSX (classes split by
    Tailwind's scanner), its ancestors' and its own `bg-*` tints are
    composited in sRGB over each page surface, and its ink is measured
    on each result: `text-primary` on `bg-primary/10`, a link in a
    selected row's stacked tints. An element is measured look by look,
    at rest and under each condition its classes name, so an ink that
    turns with its ground is measured on that ground and not on
    another's. What a class paints is what Tailwind compiles it to, and
    a colour class that paints no design-system token (a palette value
    such as `text-amber-600`) fails. Content one component mounts into
    another's element is declared in the guard's `MOUNTS`. An icon is a
    site too, held as `--mark-foreground` is on every page
    surface, and the four inks ([Inks](#inks)) are held in their order,
    each 1.2:1 or more from the next. A ground an element's `style`
    paints is data (a treemap's node), and out of the walk's reach. A
    share of an ink would be measured as it is painted; the lint leaves
    none ([Enforcement](#enforcement)), and the one a style sheet sets is
    art's, not words to read (ZZZ's marquee, `art/art.css`).
  - _tag chips_: a tag colour is data, so a chip paints inline styles that
    no class walk sees. The guard evaluates what `tagChipColors` returns
    (`color-mix()` in oklab, `var()` resolved per system and variant) for
    every `TAG_PALETTE` entry on every page surface, at 4.5:1 and at every
    level of text contrast. How far the ink is pulled toward the page's
    words (`--tag-ink-toward`) is each system's `--tag-ink-mix`.
  - the lab's bloom bound (`lab-heat.test.ts`) and the 3D graph's light
    bound (`force3d-light.test.ts`) run over every system's accent and ink
    in both variants.
  - In a real engine (`design-system.e2e.ts`), choosing each system the
    field's picker offers paints the root as the chosen value's own
    swatch, no two alike, and the choice survives a reload.

**Adding a design system:**

1. Declare its key on the family's declaration
   (`declaredOptions: [{kind: DESIGN_SYSTEM_OPTIONS, options: [...]}]`), as
   `<family>.<local id>`.
2. Write its sheet under the family's `src/design-systems/` with the two
   blocks above. Start from a copy of the default's values: the contract
   names every token still missing, and the contrast guard every pair
   below AA.
3. Contribute it from the family's page plugin:
   `ctx.contribute(DesignSystemPoint, provideDesignSystem(key, { stylesheet }))`,
   the sheet imported as text (`./design-systems/<id>.css?raw`).
4. Look at it: every surface in both variants, the graph renderers and the
   lab included (they read the same tokens).

Nothing else changes: the seed derives its option, and layers 2 and 3, the
components, the painter, the picker and the command all follow the point
and the tokens.

### Themes

A theme is a design system that goes past colour: its own faces for titles
and labels, its own shapes, its own motion, its art, and the page-head
backdrop it pairs with. There is no second mechanism for it. Everything a
theme sets is layer 1 or the design system's contribution, so a theme is
added, chosen, painted and checked exactly as Paper is (Design systems,
above). What each of kb's themes is after, and where each idea lives, is
`ART-DIRECTION.md` at the repository root.

- **Layer-1 tokens a theme restates.** Layer 1 gives each the default's
  value, so a system that wants nothing new restates the default and looks
  as it did.

  | token                                                                                                                                                                                                    | says                                                                                                                                                                                                                                                                                   | read by                                                                                 |
  | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
  | `--app-font-display`, `--display-style`, `--display-case`, `--display-tracking`, `--display-variation`                                                                                                   | the display face: page titles, the brand, a view's name                                                                                                                                                                                                                                | `.kb-display` (`tokens.css`)                                                            |
  | `--app-font-label`, `--label-style`, `--label-tracking`, `--label-variation`                                                                                                                             | the label face: small uppercase section labels                                                                                                                                                                                                                                         | `.kb-label`                                                                             |
  | `--label-ink`                                                                                                                                                                                            | the labels' glyph ink: `currentcolor` by default; a system may paint every label one ink (Transistor's amber terminal text)                                                                                                                                                            | `.kb-label`                                                                             |
  | `--palette-mark`, `--palette-bar`, `--palette-bar-width`                                                                                                                                                 | a mark before the command palette's input (a `content` value) and a bar after it (a `background`, filled in eight steps as the palette opens), each bringing the space before it; none by default, and the input then starts on the column of the names under it                       | `.kb-palette-mark` (`command-palette.tsx`)                                              |
  | `--scrim-filter`                                                                                                                                                                                         | a backdrop filter a modal's scrim adds to its blur (Transistor's colourless frozen world); `saturate(1)` by default                                                                                                                                                                    | `.kb-scrim`                                                                             |
  | `--art-chrome`, `--art-scrim`                                                                                                                                                                            | `background` layers drawn over the chrome (header, sidebar, a view's bar; each layer may say how it is placed or attached, e.g. `fixed` to the window, and the bar keeps its own colour) and a `background-image` over a modal's scrim; `none` by default                              | `.kb-chrome`, `.kb-scrim`                                                               |
  | `--corner-shape`                                                                                                                                                                                         | CSS `corner-shape` of every rounded utility but `rounded-full` (`round`, `square`, `bevel`, `scoop`); a browser without it draws round corners. A canvas item is outlined as a path, so there its corner is square or round                                                            | `index.css` base                                                                        |
  | `--chip-skew`                                                                                                                                                                                            | the lean of a tag chip                                                                                                                                                                                                                                                                 | `.kb-tag`                                                                               |
  | `--selection`, `--scrollbar-thumb`                                                                                                                                                                       | the tint of selected text and of a scroller's thumb, each mixed with transparency by the shell; `--primary` and `--foreground` by default (derived, so a system restates them only for a colour of its own: ZZZ's lime highlighter, Transistor's gold by day and sword-light by night) | `::selection` and the scrollbar rules (`index.css`, the scroll region's thumb included) |
  | `--motion-settle`, `--motion-spring`, `--motion-duration-{quick,enter,reveal,theme,arrive,follow}`, `--motion-stagger`, `--motion-ambient-period`, `--motion-enter`, `--motion-reveal`, `--motion-alert` | the motion personality: the ease (a cubic-bezier, which `lib/timing.ts` parses), the spring (any easing, `linear()` included), the durations, an ambient loop's least period, and which keyframes a surface's entry and a page's reveal play                                           | `motion.css`, `lib/timing.ts`, the art                                                  |

- **One gesture vocabulary.** `motion.css` keeps the gestures and their
  keyframes; a theme only picks among them. A surface entering (a popover,
  the palette, a toast; `.kb-surface-enter`) plays `--motion-enter` on the
  spring, a page's content arriving (`.kb-workspace-reveal`) plays
  `--motion-reveal`, and a failure arriving (an error toast,
  `.kb-alert-enter`) plays `--motion-alert`, which is `--motion-enter`
  unless a system says otherwise. Shipped: `kb-surface-enter` and
  `kb-workspace-reveal` (the default's), `kb-enter-sticker` and
  `kb-reveal-cut` (a slap and a flash), `kb-enter-turn` and `kb-reveal-turn`
  (a grey frame warming into colour), `kb-enter-scan`, `kb-reveal-scan` and
  `kb-alert-glitch` (a mechanical wipe, and a glitch on failure), and
  `kb-palette-bar` (a bar filling in steps). Every keyframe moves transform,
  opacity, filter or a small element's clip only.
- **The art slot.** A `DesignSystem` may carry `Art`, a component
  (`ThemeArtProps`: its `plane`, what the owner is doing as a backdrop is
  told it, `PageActivity`, and a path). The shell names no system: it
  renders `ThemeArt` as the `ground` plane under everything it draws, the
  `veil` over everything (DockHost included), and a `pane` plane over each
  pane, given that pane's own path. `ThemeArt` draws the art of the system
  shown and of no other, in a `contain: strict`, `pointer-events: none`,
  `aria-hidden` box that is a size container (art sizes its gestures in
  `cqw`/`cqh`, so one fits the pane it plays in); a system with no art draws
  nothing. Neither its planes nor a page-head backdrop are ever selected as
  text (`index.css`): a drag across the page takes its words, not the art's.
  - The ground is ambient: it sits under opaque surfaces, so it shows only
    where the chrome lets it, and stays faint (a few percent of ink).
  - The veil and the pane planes are for passing gestures only, and hold
    nothing at rest: a structural write plays on the veil, a page change on
    the plane of the pane whose page changed and nowhere else. A pane's path
    is its own, so moving the focus between panes (which rewrites the URL
    and nothing else) changes no pane's path and plays nothing. A gesture
    keyed on a change never
    plays on arrival: a boot, its redirects and switching to the system are
    not events (`useBeat`, `@kb/appearance-kit`). Typing is not a write: the
    art leaves alone every write made while a node is edited, and the text's
    last save, which lands just after the editor closes (`useBeat`'s
    `hold`, given `editing`).
  - Nothing restarts. An ambient loop keeps one clock for the life of the
    page head: editing may resume a paused loop or fade a layer in, never
    change a running animation's name or duration (which jumps or replays
    it), and a re-render on a keystroke changes no key or class. In the
    ground and in a head alike it plays on `--kb-ambient-play`, so it rests
    with the page (Page-head backdrops → **A page at rest**).
  - A gesture is gone by `THEME_GESTURE_MAX_MS` (`@kb/ui-sdk`) whatever
    becomes of its animation: a hidden tab, an animation cancelled or held
    on a frame, reduced motion turned on midway. However fast the pages
    change, the veil draws what one change draws, one at a time: a change
    that comes while a gesture plays is merged into it, which carries on
    rather than replaying from its start (`useGesture` in `@kb/appearance-kit`
    removes it on `animationend` and on a timer, whichever comes first).
  - Art paints with tokens alone (the chart palette is a theme's art
    palette), mixing in `oklab` so a colour never swings through another
    hue against a near-neutral ground.
- **A theme's backdrops, and its pairing, are data.** A declared option may
  choose other declared options (`SeedOption.chooses`: a kind and an id),
  and the seed writes each as a ref on the option's node, in the field of
  that kind (`chosenProps`). So a theme's option node carries the backdrop
  it pairs with in `sys.f.backdrop`, and each backdrop's option node the
  theme it belongs to in `sys.f.design-system`; kb's actions read them, and
  a write changes them. A theme may bring several backdrops, each
  contributed through `BackdropPoint` as any backdrop is.
  - The page head resolves the backdrop from the page's node, then core's
    setting, then the shown theme's option node (`usePageBackdrop`,
    `backdropChoice`), so an explicit choice in Settings still wins: a
    pairing is a default, not a lock.
  - The backdrop field tags each backdrop with the swatch of the theme it belongs
    to, and marks the shown theme's pairing `default` (`BackdropThemeTag`,
    the backdrop field's option preview, which core contributes and reads
    from the graph).
- **Faces ship with the family, never in git.** A family imports its faces
  from npm packages under the SIL Open Font License (`@fontsource*`), so the
  bundle carries them and the repository does not; a face downloads only
  when a system sets it. No game's own art, logo or font is committed: the
  art is drawn in SVG and CSS here.
- **The contract** (`app/ui/src/theme-art.contract.test.tsx`) runs over
  every contributed design system: the slot draws the shown system's art
  and only its, in each plane, hidden and inert; a system with art draws a
  ground and holds nothing in the veil at rest; a burst of page changes
  draws what one draws, and nothing once `THEME_GESTURE_MAX_MS` has passed;
  a pairing names a contributed backdrop of the theme's own, which the head
  shows while nothing else chooses, and core's choice beats it; writing the
  theme's option node changes the head; the backdrop field tags each backdrop with
  its theme. The design-system contract and the contrast
  guard hold a theme's tokens as they hold any system's.
- **Budgets.** Ambient loops run at periods of `--motion-ambient-period`
  or more (Lab M4), only on transform and opacity, on a handful of
  elements; a gesture is one short-lived element. The art does no work per
  frame in script, and nothing it draws is measured by layout. Under
  `prefers-reduced-motion` no gesture is drawn (the shell hides the veil,
  `motion-reduce:hidden`, and the art hides its own in the ground and the
  heads), and the global rule stops every ambient loop: a cut, never a
  frame of a flash. The art's code loads when first drawn (the kit's `deferred`,
  with `ART_FRAME` drawn at once), so it costs the page's eager bundle nothing; a
  sheet is in it, so `vite.config.ts` drops a sheet's comments, spare
  whitespace and leading zeros (`compactRawSheets`).

**Adding a theme:** add a design system (above), then any of: restate the
tokens above in its sheet; import its faces in the family's page plugin;
contribute `Art` with it; declare its backdrops as choosing it, and it as
choosing the one it pairs with, and contribute them; write its section in
`ART-DIRECTION.md`. Nothing in the shell changes.

#### Theming: what is data and what is code

The canonical list of what a theme is made of, and how far each piece is
reachable through kb's own API (actions, the CLI, MCP) rather than only
through code. _Data_ means a node or prop in the graph, read and written
by actions; _code_ means a file in a family's or the shell's source,
changed only by a release. Every piece that should be data and is not has
a `#gap` node, named in the last column.

| piece                                                                                         | where it lives                                                                                                                                  | through kb's API                                                                                             | gap                                        |
| --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------ |
| Which theme the page shows                                                                    | core's `sys.f.design-system`, a ref to the theme's option node                                                                                  | data: read and set like any field (`kb set sys.extension.core sys.f.design-system …`, Settings)              | —                                          |
| The catalogue of themes and backdrops (ids, labels)                                           | option nodes the seed derives from declarations (`<family>/src/extension.ts`, `foldSeed`)                                                       | data, read-only by convention (`sys.*`, written with `--force`)                                              | —                                          |
| A theme's backdrops and its pairing                                                           | `sys.f.design-system` on each backdrop's option node; `sys.f.backdrop` on the theme's (`SeedOption.chooses`)                                    | data: read by actions; a write changes what the head shows                                                   | —                                          |
| The backdrop shown, its strength and direction                                                | `sys.f.backdrop`, `…-strength`, `…-direction` on the page's node or core's                                                                      | data                                                                                                         | —                                          |
| A backdrop's renderer                                                                         | a component contributed through `BackdropPoint` under the declared id (`<family>-ui/src/art/*-backdrop.tsx`)                                    | code, chosen by data: the entry is data, the art a registered renderer                                       | — (the intended split)                     |
| Token values: colours, faces, shapes, marks, motion timing                                    | each theme's sheet, `<family>-ui/src/<family>.css` (Paper's and Terminal's `themes-ui/src/design-systems/*.css`), mounted by the painter        | code                                                                                                         | `01M5SNSPSGYCF6AKWVXQS2GJQJ`               |
| The design-system layers (layer-1 defaults, the bridge, roles)                                | `app/ui/src/design-system.css`, `index.css`, `tokens.css`                                                                                       | code: the renderer every theme feeds                                                                         | — (the renderer)                           |
| Theme art: ground and veil                                                                    | `<family>-ui/src/art/*-art.tsx`, `art/art.css`; one `Art` component on the theme's contribution                                                 | code: words, gestures and timing inside                                                                      | `01M5SNSQ4Y11AHAHDA43PCV5D6`               |
| Page-change and write overlays (ZZZ's wipe, Jaunt(), YoRHa's scan, the sound-effect stickers) | the pane plane (page changes) and veil plane (writes) of each theme's art; their removal limit `THEME_GESTURE_MAX_MS` (`ui-sdk/lib/plugins.ts`) | code; data only switches them on or off (the `pageWipe` motion option)                                       | `01M5SNSQ4Y11AHAHDA43PCV5D6`               |
| Faces                                                                                         | `@fontsource*` imports in each `<family>-ui/src/plugin.ts`, named by the sheets' `--app-font*`                                                  | code                                                                                                         | `01M5SNSQH2HMD784PCD51W46D5`               |
| Motion options: mode, intensity, style, speed, each effect                                    | `sys.f.motion.*` on core's node; a theme's preset as the same fields on its option node (`motionPresetProps`)                                   | data: read and set like any field, Settings shows each value in force and its source (Motion options, below) | — (gap `01M5SNSQXBAM8P7K25GSM5ASP5`, done) |
| Motion keyframes and a theme's base timing                                                    | keyframes in `app/ui/src/motion.css`, `motion-fx.css`; a sheet's `--motion-*`                                                                   | code: the options rescale and swap them, never name new ones                                                 | `01M5SNSPSGYCF6AKWVXQS2GJQJ` (as tokens)   |
| The selected row's paint                                                                      | `kit/ui-sdk/src/components/sidebar-row.tsx` (fixed classes)                                                                                     | code, and no token reaches it                                                                                | `01M5SNSR9AC5V1NA31QY8DNEX6`               |
| Settings a person picks (theme, backdrop, its strength and way)                               | core's node, in Settings                                                                                                                        | data                                                                                                         | —                                          |

The direction (Rule 1, one contract): a theme becomes one node, the theme's
option node, that carries its tokens, its art's renderer ids with their
parameters, and its motion preset; the UI renders it. Renderers stay code,
registered by id as backdrops are. The gaps above are the steps.

### Motion options

How much the page moves is the person's, as settings of core's node, and
every option defaults to the shown theme's: a theme is a preset. The value
in force is core's, else the theme's, else the default, and each says
which (`motionChoice`, `@kb/model/motion-choice`).

- **The options.** `sys.f.motion.mode` (`system`, `full`, `reduced`,
  `off`), `sys.f.motion.intensity` (`subtle`, `lively`, `bold`),
  `sys.f.motion.style` (`clean`, `wobbly`), `sys.f.motion.speed`
  (`snappy`, `normal`, `relaxed`): option fields of core's node, each
  option its field's child (`sys.motion-<setting>.<value>`). One checkbox
  field per effect, `sys.f.motion.fx.<effect>`: `press`, `hoverLift`,
  `listEnter` (rows arriving), `focusRing`, `toastSpring`, `overlayEnter`
  (menus and dialogs), `toggles`, `pageEnter`, `pageWipe` (a theme's veil
  gestures) and `workingGlow`. Unset is "from the theme"; any of them is
  read and written through kb's actions as any field is.
- **A theme is a preset.** A design system's option node holds the same
  fields (`SeedOption.props`, written by `motionPresetProps`): ZZZ is
  wobbly, lively and snappy with press, hover lift, rows and toggles;
  Transistor clean, lively and relaxed with rows, focus glow and the
  working glow; YoRHa clean, subtle and snappy with press, rows and focus
  glow. The defaults are kb as it moved before there were options: the
  existing gestures on, the newer micro-interactions off.
- **The painter** (`stores/motion.store.ts`, loaded once the graph is in)
  writes `<html data-motion data-fx>` and the amplitudes `--motion-lift`
  and `--motion-press` (by intensity). A theme's sheet already moves at its
  preset's speed and on its preset's spring, so following the theme writes
  no timing; a speed of the person's own rescales the duration tokens by
  the ratio of the two speeds (`SPEED_FACTOR`, read from the sheet as
  computed), and a style or intensity of their own swaps `--motion-spring`
  (`springEasing`, a damped spring sampled into `linear()`; clean is the
  settle ease).
- **The effects** are CSS in `app/ui/src/motion-fx.css`, each keyed on
  `data-fx~="<effect>"`, on transform, opacity or filter only. The mode is
  `data-motion`: `reduced` and `off` take the global reduced-motion rule
  whatever the OS says, `full` overrides the OS, `system` asks it; `off`
  also turns every effect off. Script motion hears it too:
  `prefersReducedMotion` reads the mode before the media query.
- **A subtree may hold still** whatever the mode (`HoldStill`, `@kb/ui-sdk`):
  `useReducedMotion` answers true inside it, and its element carries
  `data-motion="reduced"`, which the global rule reads on any element, so
  CSS motion stops there too. A sample drawn to be chosen by (a backdrop's
  option card) is a still, as everything is under reduced motion.
- **Settings** draws each option with the page's field editor and, under
  it, the value in force and its source (`set here`, `from <theme>`,
  `by default`, the last two after `unset here`); the effects sit in their own group, two to a row; a reset
  clears every motion setting of core's, so the theme's preset applies
  again.
- **The contract** (`stores/motion.contract.test.ts`, `model/tests/motion.test.ts`):
  explicit over theme over default, with sources; following the theme
  paints no timing; a speed of one's own rescales by the ratio; `off`
  turns every effect off; every whole theme carries a preset as data.

**Engine: one contract, implemented twice** (decided 2026-10-25). The
owner's bb-lively plugin (popemkt/mac-backup) has the same options, presets
and effect ids. Three ways were weighed: (a) a standalone package both
consume; (b) kb owns the engine and bb-lively consumes it; (c) each product
implements one written contract. kb takes (c) now:

- kb depends on neither bb nor the dotfiles, and bb-lively styles a host it
  does not own through selectors it injects (`Targets`), while kb owns its
  DOM and moves through its own tokens and classes; the shareable half is
  the domain (names, values, resolution order, spring, speed factors), a
  few hundred lines.
- The contract is the option names and values, the effect ids, the
  resolution order (explicit, theme, default, with sources), `off` and
  `reduced` semantics, and the speed factors (0.8, 1, 1.25). This section
  is kb's statement of it; bb-lively's `core/src/domain` is the other.
- The cost of (c) is drift; the trigger to move to (a) is a third consumer,
  or the second time the two disagree. (a) then extracts `core/src/domain`
  (it already imports only `effect`) once its bb tokens and naming are
  generalised; (b) is rejected because kb's packages are private to its
  monorepo, and bb-lively would pin a kb release to move.

### Page-head backdrops

A page head paints an ambient backdrop behind its content. Which backdrops
exist is a plugin point, and the kit names none of them.

Every backdrop is built and judged against the backdrop framework,
[`docs/backdrops.md`](docs/backdrops.md): its criteria (headed by premium,
like a game's title screen; the document lists the rest) are
`#backdrop-criterion` nodes, each with the owner's words (`asks`), how it is
judged, its target and what it applies to, and the document is their
projection (`kb docs materialize`). Below them it keeps the floor: six
reference experiments, `#reference` nodes with their licences, that a new
backdrop or theme is held beside
([`docs/research/2026-10-31-3d-quality-bar.md`](docs/research/2026-10-31-3d-quality-bar.md)).
A PR for a backdrop reports a score against each criterion.

- **The point is the surface.** `BackdropPoint` (`ui.backdrops`,
  `@kb/ui-sdk`, beside `ViewPoint`, `DockPoint` and `OverlayPoint`) holds
  one `Backdrop` per contribution: its `key`, its `presentation`, its
  `budget` and its `Component`. Any family contributes to it: the backdrops
  family ships kb's own and its studio (Backdrop Studio, below), and the
  themes bring theirs. It lives in the kit, not in the backdrops family,
  because a family may import no other family (the family fence), so the
  one surface every plugin can reach is the kit's
  (docs/research/2026-11-06-backdrop-studio.md).
  - The key is the backdrop as its family declares it (`SeedBackdrop`,
    `@kb/model`): an id (`<family>.<local id>`), a label, whose work it is
    drawn after (`credit`), the strength it is shown at where no setting
    chooses one (`strength`; **Its own strength**, below), its knobs
    (**Knobs**, below) and its variants. `provideBackdrop` contributes it
    under the key's local id, so the contribution answers to the declared
    id, as a view answers to its key.
  - The presentation is how a head frames it: the breathing room it
    reserves above the title (`space`), its frame's `height`, `span` and
    vertical `offset`, the `directions` it can face (none for one with no
    direction), and its `opacity` at each strength. The span is how far
    across the page the frame reaches: centred under the head's content and
    at most `maxWidth` wide (`reach: "content"`), or across the whole
    scroll region behind it (`reach: "region"`), so a wider window or the
    full content width adds field at its sides.
  - The budget is what it may spend drawing a frame (`BackdropBudget`,
    `frameMs`): the page head's frame budget by what draws it
    (`BACKDROP_BUDGETS`), 6 ms of the GPU's time for a GPU scene, 2 ms of
    the main thread for a canvas scene, 1 ms for one the page's CSS draws.
    A contribution names the one that applies, or less. A backdrop that
    draws to a canvas holds its frames to it with the kit's one frame
    meter (`meterFrames`, `@kb/ui-sdk`): a smoothed cost per frame, a
    verdict every 30 frames, and after three verdicts over budget its
    quality steps down by 0.15, to a floor it names. The meter reports on
    the canvas (`data-quality`, `data-quality-floor`, and `data-frame-ms`
    or `data-gpu-ms`),
    where Backdrop Studio's readout reads it (`readFrameMeter`). The GPU
    host and the 2D stage both meter with it (Cost, below); a backdrop
    the page's CSS or a vendor runtime draws is not metered (GAP
    [[01M6RT9R6AXGVYZWCSTG26EET8]]).
  - The component is its scene: the one factory the slot instantiates
    wherever the backdrop is drawn, in a head, a card or the studio. It
    receives what the head knows (`BackdropProps`): its colour (the shown
    node's tag colour, else the accent), the node it shows if any, the
    strength, the direction, the opacity at that strength, its knobs'
    values (`knobs`), its budget, what the owner is doing (`activity`) and
    where the pointer is (`pointer`).
  - **Activity is a declared input, not a listener.** `PageActivity` is
    whether a node's text is being edited (`editing`, the host's read of the
    page editor), how many writes the graph has taken (`writes`, the
    index's generation), and what has happened on the page (`PageEvents`,
    the host's `events`): how many changes made elsewhere it has been shown
    (`arrivals`: a frame from the server that changed what the page shows,
    none of it this page's own held write; the replica says so,
    `ReplicaView.arrived`), how many errors the owner has been told of
    (`errors`: every one passes the toast list), and how many turns the
    sidebar's agent finished with its answer (`turns`: the agent's UI half
    says so through its ports, `AgentPorts.finished`). All of it is read
    through `BrowserHost`, so the slot hands every backdrop the same signal
    (`usePageActivity`). A backdrop that reacts to the owner compares a
    count with the one it last saw and reads `editing` as a state;
    navigation is the `node` it is handed changing. It adds no document
    listener for app events. Art drawn where no owner acts (a backdrop's
    card, the veil on a pane's plane) is handed `QUIET_ACTIVITY`.
  - **The pointer is declared too.** The frame is `pointer-events: none`, so
    it hears no pointer; the slot owns the one passive listener, on the
    smallest ancestor whose box covers the frame (`usePointerOver`). Every
    backdrop receives a `PointerSource` (`pointer.now()`): the pointer's
    place from the frame's corner, or null when it is outside. It is polled
    in the backdrop's own loop and never re-renders it, so a backdrop adds
    no listener of its own: one per head, not one per scene. Polling reads
    no layout: the frame's box is measured when the pointer moves, when
    anything scrolls and when the size of the frame, of what covers it or of
    the page changes (so a shift above the frame that moves it is
    measured), and a change of size resolves again what covers it
    (`trackPointerOver`). The slot hands the hook's callback ref to its
    frame (`usePointerOver`'s `attach`), so a frame that mounts late is
    followed from the moment it attaches.
    A scene may also subscribe to `pointer.onPress` where available. A
    single unmodified primary click or tap on blank space reaches it in
    the same coordinates, after a short interval for a double-click.
    The target must contain the inert frame itself. Presses on content,
    controls or a Studio panel stay with the page. Studio gates both inputs
    with Interact. A scene never takes focus or cancels a gesture.
- **One slot.** `PageBackdrop` (`@kb/ui-sdk`) is the one page-head slot:
  the head's space, at the top of the page, as tall as the chosen
  backdrop's presentation asks (`space`, at most 24vw, at least its
  `minSpace` where it names one) and never less than what it holds. It
  holds the head's first row, the breadcrumbs, so the backdrop reaches up
  behind them, and the page is its content: the title stands under the space,
  where the backdrop's composition expects it (the title sits `space` below
  the space's top whether or not the breadcrumbs are there). Any page head
  renders it with its colour and its node, and names no backdrop. It draws
  nothing itself: it declares the head (its colour, its node, its choice
  and its space) to the pane's host, which draws in that space (**One
  backdrop across pages**), so layout places the backdrop with the page in
  the pass that lays the page out. Behind is a paint layer, not a
  position: the host stands the frame in the negative layer of the page's
  paint root, the scroll region (`PageFrame`, `isolation: isolate`), over
  the whole space, so every box of the page, positioned or not, paints over
  the frame at full opacity wherever the frame reaches below the head, and
  the frame still paints over the shell's ground. A head's rows need no
  positioning of their own to stay above it (`backdrop-stacking.e2e.ts`
  holds it for every backdrop, page kind, scheme and strength). The
  outline's home head and its zoomed head are the heads that render it
  today; canvas and graph pages have no head yet, so nothing renders it
  there (gap 01M54CEKJJXNDPYNT55AR6KEV8).
- **The words over a backdrop read.** One halo makes them: the page's
  ground hugging each glyph and icon (`.kb-over-backdrop` in `tokens.css`),
  tight enough that a letter's edge always stands on the page's own colour and gone three pixels on, with no wider glow to fog the picture round the words, so nothing is laid over the backdrop and it
  stays as alive as it was. While a backdrop is drawn, the page under the
  head's space wears it: a title, its tags, its fields, the rows. It
  inherits, so a new thing on a page has it without asking, a control's text
  included (a browser's own stylesheet gives a button no text shadow). An
  icon has no text shadow: it is edged with the page's ground under its
  fill, and the mark after a link stands on a spot of it. The halo ends
  where the backdrop does not reach: past the twentieth row under the page
  or under one open row, which lies below the tallest backdrop's foot
  (`backdrop-point.contract.test.tsx`), so a long page scrolls at the cost
  it had; and on a ground of its own (`kb-no-halo`), where a glow of the
  page's colour would only blotch it. A table, a calendar and a card draw
  one, and so does the choice that is on. A chip, a piece of code, a selected row and a value the keyboard is on (`kb-selected-ground`) are tints: over a backdrop the tint is laid on the page's ground
  (`--tint-ground`) and lets no picture through, so their words read as they
  do anywhere. A halo is painted for ink of no opacity too, so words that
  wait for a hover are hidden with `opacity`, never with a see-through ink.
  The page says what wears the halo and each list says which of its rows do
  not (`backdropClassAt`), and no rule works it out from what stands
  before a thing or from its place in a list: such a rule has the browser
  style the whole page again for each row added (`restyle-reach.e2e.ts`).
- **The head's top row** wears the same halo. `backdrop.head` chooses what
  else stands behind it: `shadow` (default), nothing, or `fade`, a
  region-wide gradient of the page's ground (`HeadBand`), which alone would
  not hold a long path's words. Neither puts a shape of its own behind the
  row. Like strength, this is a node option, resolved from the page's node,
  then core's. A backdrop's art leaves the whole row clear, however long the
  path: under the breadcrumbs (their own box, the 44px at the space's top)
  it draws no stroke the letters would cross, and art that a head would show
  there stands below it, on a narrow page too, where a head of set pieces
  keeps the room for them (`minSpace`).
- `head-band-contrast.e2e.ts` holds both for every contributed backdrop,
  under both heads, in both schemes, on the outline's home and on a page a
  long path down:
  - each word's ink, mixed at its alpha over the ground at its glyphs (the
    halo or fade included), keeps 4.5:1;
  - the band mixes no more of the page's ground in just around the crumbs
    than far from them at the same height (no backing);
  - the art under the crumbs' glyphs has no sharp edge.
- **One backdrop across pages.** A pane's backdrop host
  (`PageBackdropHost`, in `PaneFrame`) is the one place a page-head
  backdrop is drawn, mounted once for the pane above the router, so moving
  between pages never mounts a backdrop again. A page framed by its route
  (the outline's home) and one framed by the view it resolves to
  (`/node/<id>`, `NodeViewSurface`) stand in two different scroll regions,
  so the host draws into an element of its own, through a portal, which a
  head takes into its space as it declares itself, in the commit that
  shows it: the element moves with its canvases, and their contexts, from
  one page's space to the next, whichever region each stands in. A frame
  that spans the region measures against the region it stands in now
  (`useBreakoutShift`). While no head is declared the element stays in the
  space it was in and leaves the page with it. Its layers are keyed by the
  backdrop's declared id:
  - the next page's head choosing the backdrop shown keeps it, its frame,
    scene, clock and GPU context; its colour, node and settings reach it as
    props, as an edit's do (One scene for the life of the head);
  - choosing another crossfades: the one shown fades out over the theme's
    duration while the new one fades in, and its layer, scene and context
    go when that time is up, by the clock: a fade advances only as frames
    are drawn, and a page whose frames stall (a busy GPU, a hidden tab)
    still lets the old scene go. The time runs from when it began to
    leave, so a page above the host that suspends and shows again, which
    disconnects the host's effects meanwhile, picks the fade up where it
    was rather than starting it over; under reduced motion it goes at
    once, with no fade;
  - no head declared (a page with none, or the next one still loading)
    holds the backdrop for a reveal, then fades it out, so a page that
    declares the same backdrop meanwhile finds it running;
  - motion reduced, by the setting or the system, while a backdrop fades
    in, out or is held cuts it there: only the chosen backdrop is left,
    standing still, and the next page swaps at once;
  - a backdrop whose family stops contributing it (a plugin unloaded or
    reloaded on the way out) is let go at once, so no code of a plugin that
    is gone keeps drawing;
  - a page's own settings changing (its backdrop, its strength) are the
    same two cases: another backdrop crossfades, a setting is a prop.
    `backdrop-navigation.e2e.ts` moves 20 times in the page between the home,
    a node's page and a tag's page: the head's canvas is the same element
    throughout, its clock only moves forward, and no GPU context is made after
    the first; a page choosing another backdrop crossfades to it and leaves
    one canvas, and under reduced motion swaps at once.
- **A backdrop is declared, and its option is derived.** A family lists its
  backdrops' keys on its declaration, as declared options of the backdrop
  kind (`declaredOptions`, `BACKDROP_OPTIONS`). The seed
  fold derives one option node per key under `sys.f.backdrop`
  (`backdropOptionId`), in declaration order and owned by the family, as it
  derives view options under `sys.views` (DESIGN.md → Extension families).
  A contribution whose key no declaration lists has no option, so it cannot
  be chosen.
- **A plugin's backdrop is a backdrop.** A repository extension, its own,
  linked or installed (DESIGN.md → Core boundary & extensions), declares
  and contributes a backdrop by this same surface, through the SDK:
  `BACKDROP_OPTIONS` and `backdropVariantOptions` in `kb-ext-sdk` for its
  declaration, and `BackdropPoint`, `provideBackdrop`, `BACKDROP_BUDGETS`,
  `meterFrames` and `useReducedMotion` in `kb-ext-sdk/page` for its page
  half (DESIGN.md → Extension SDK). Nothing about it is special: its
  option is derived by the fold, its knobs are fields on its node, the
  slot frames it, Settings and the studio list it, and the contract runs
  over it.
  - **Named in its own namespace.** Its backdrops' ids are
    `<extension>.<local id>`, as a family's are, and discovery refuses a
    repository module that declares an option outside its own namespace,
    or a knob schema `knobSchemaError` refuses. A bundled family's name is
    refused for a repository extension, so a plugin can never answer to,
    or replace, one of kb's backdrops.
  - **Held to the same budget.** It declares a budget within the page
    head's, and a canvas scene meters its frames with the kit's frame
    meter, so it steps its quality down as kb's own do and the studio's
    readout reads it (Backdrop Studio, below). A scene that does not
    meter shows as not metered.
  - **What it is handed** is what every backdrop is handed
    (`BackdropProps`): the head's colour, the shown node, strength,
    direction, opacity, knobs, budget, the owner's activity and the
    pointer. `kb-ext-sdk/page` declares the node by its id alone, which is
    what navigation needs. It draws on its own canvas (no GPU host is
    offered through the SDK). Once trusted it is owner code with the
    page's power, as every repository extension is; the SDK's narrower
    types state what a backdrop is for, and enforce nothing (GAP
    [[01M6WVFMGB5PP2AANF0E5R921V]]).
  - **Untrusted, it does not exist.** An untrusted extension runs no code,
    so its declaration is not read and its backdrops have no option and
    no contribution; the studio lists it as needing approval. Removed
    (`kb ext remove`), it is no longer discovered: its option node stays,
    as a switched-off family's does, its contribution goes, and every page
    that chose it falls through to the next node's choice, as any choice
    nobody contributes does (The choice is fields, below).

- **kb's backdrops are a family's.** The `backdrops` family
  (`@kb/backdrops`, `@kb/backdrops-ui`; optional, on by default) declares
  and contributes the backdrops kb ships, the unicorn first:
  - `backdrops.unicorn` is the Unicorn Studio homepage scene over the wash,
    in a taller frame that keeps its stars, let go in an ellipse about the
    point its rays leave and softly at the edge they leave by: violet light
    screened over a dark page, honey sunlight on a light one, the vendor's
    scene untouched;
  - `backdrops.gradient` is the compact tag/accent wash alone, with no
    direction and no feather, so it is not masked twice;
  - `backdrops.sky` is the open sky: bats against a moon glow by night,
    swallows against a sun glow by day, one backdrop with two moods, which
    it reads from the page's appearance (see **2D scenes** below);
  - `backdrops.roost` is a house with a long overhang and bats hanging under
    its eave, with the sun or moon behind them: asleep by day, stirring and
    flying at night;
  - `backdrops.rain-relay` is a harbour switchboard calling the night watch. Two glass valves flash, the lamp on the far bank answers, and its light catches in the canal;
  - `backdrops.lens` is a dark star drifting through a nebula and bending its
    light, a new nebula each load (see **GPU scenes** below);
  - `backdrops.black-hole` is a black hole in one of two looks, its
    variants: Gargantua, whose thick gas disk streams round it, lensed over
    and under its shadow; and Warp, a streaked disk seen almost edge on
    through a screen-space lens that bends it into an arch and an echo;
  - `backdrops.toon-sea` is an open sea under anime-game cumulus,
    cel-shaded: a day sea, and at night a moonlit indigo with
    bioluminescent wakes;
  - `backdrops.silk` is silk ribbons in three depths, lit on a stage that
    opens onto a faint cosmos;
  - `backdrops.floating-geometry` suspends a long glass octahedron among
    shards in midnight blue. Gold gathers at its waist.
  - `backdrops.gradient-orbs` is two great, internally lit spheres passing
    diagonally through blue air;
  - `backdrops.glasshouse` is a blue door standing in shallow water.
    Its brass latch stirs near the pointer. A press swings the door to
    reveal a different sky and a second press closes it. Door opening
    sets the hinge directly, including under reduced motion.
  - `backdrops.red-string` suspends braided silk above a valley in Twilight Knot
    and over starlit water in Celestial Loom. See the [motion and layer guide](packages/extension/backdrops-ui/src/red-string/README.md).
  - `backdrops.later` is a railway stop out on the water among great white
    rings. Through each ring it is an hour later, and every load draws it in
    one of three styles: painted, cel or pixel art (see **Later** below);
  - `backdrops.down-line` is a world that lies round one bright line, where
    down is toward the line from every side: two lands, a sea that falls in
    to it from all round, and the far side a year's ride off. Drawn in the
    same three styles (see **Down Is the Line** below);
  - `backdrops.wolf-medallion` is kb's own steel wolf medallion over smoke
    and rising embers, a faint circle of five glyphs turning behind it; its
    eyes flare when something happens on the page;
  - `backdrops.gliding` is a painterly gouache turquoise-to-marine ocean
    beneath the WB-027 aircraft and a flock of gliding gulls. Short highlights
    trace the wing and wave edges. The ocean breaks up their cast shadows
    as it moves. Studio controls set shadow size, softness and altitude.

  They are page ambience, owned by no view family, so not by the outline,
  whose heads only render the slot.

- **The choice is fields.** Which backdrop, its strength, its direction, its
  art and its variants are five settings of core's node
  (`sys.extension.core`), since the slot is core's and names no backdrop.
  Core seeds the fields, and each configures core; all but the variants
  take one value. The first three are each a ref to one of their own
  children:
  - `sys.f.backdrop`: the declared backdrops' options;
  - `sys.f.backdrop.strength`: `subtle`, `soft` or `vivid`;
  - `sys.f.backdrop.direction`: `down` (vertically inverted) or `up`. A
    backdrop with no directions ignores it.

  The fourth, `sys.f.backdrop.art`, is text (**The art setting**, below).
  The fifth, `sys.f.backdrop.variant`, holds any number of refs to its own
  children (**Variants**, below).

  The same fields on a node choose for that node's page. Each setting is read
  from the node shown first, then from core's node (`backdropChoice` in
  `@kb/model`, `usePageBackdrop` in `@kb/ui-sdk`).
  - Where neither says, the head shows the backdrop the shown design
    system pairs with (Themes), else the first contributed, at the
    strength its variant declares, else `subtle` (`shownStrength`), facing
    `down`.
  - A choice whose backdrop nobody contributes (its plugin not loaded, its
    declaration gone) is no choice: it falls through to the next node, as
    an unknown strength does, so a page's stale choice shows core's.
  - Field rows hide `sys.*` fields, so no gesture writes a page's own choice
    yet (gap 01M54CEM0Z5SMAS7KABS7QZ67C).
  - The three settings were device preferences once (`headerBackdrop`,
    `backdropStrength`, `backdropDirection`). A stale key is ignored on read
    and dropped on the next write.

- **The art setting.** `sys.f.backdrop.art` names a file of kb's own
  assets (`assets/…`, DESIGN.md → Assets) naming the art the backdrop
  draws in place of its own, where it has art to replace. It is how an
  owner's own picture reaches a backdrop without entering the repository:
  a file in their `.kb/assets/` is theirs, and the backdrop's code is the
  same for it as for its own art. The file is one of two forms, and both
  read as one `BackdropArt` (`@kb/model`'s `backdrop-art.ts`), whose parts a
  backdrop takes where it has them and draws its own for the rest:
  - **An image** is the hero picture alone.
  - **An art manifest** (`.json`) names several parts: `image`, the hero
    picture, and `glyphs`, up to eight, each a `color` (`#rrggbb`) and a
    shape: SVG `path` data in a `viewBox` (default `[0, 0, 100, 100]`),
    stroked `stroke` wide with round caps and joins, or filled with none;
    or an `image` whose alpha is its shape. References are files beside
    the manifest, named plainly (no scheme, root or `..`), and must be
    images, so a manifest can only name kb's own assets. A part left out
    or named wrongly is the backdrop's own, a glyph with no colour takes
    the colour of the backdrop's own glyph in its place, and a manifest
    that will not load leaves the backdrop all its own.

    ```json
    {
      "image": "medallion.png",
      "glyphs": [
        {
          "name": "first",
          "color": "#7cc4ff",
          "viewBox": [0, 0, 100, 100],
          "path": "M 50,13 L 12,84 L 88,84 Z",
          "stroke": 7
        }
      ]
    }
    ```

  - A backdrop's own glyphs are the default implementation of the same
    part: the Wolf medallion's runes are a `BackdropGlyph` list
    (`RUNES`), drawn by the one path an owner's glyphs take (`gpu/glyph-atlas.ts`).
  - It is read as the others are, the page's node first, then core's
    (`BackdropChoice.art`). Anything that is not an image or an art
    manifest of kb's assets is no value and falls through, so a setting can
    never make the page fetch from elsewhere.
  - The slot hands every backdrop its URL (`BackdropProps.art`, null for
    none); a backdrop with no art to replace ignores it, as one with no
    directions ignores direction.
  - The Wolf medallion replaces its relief with the art's image: red is
    height, green where it glows (its eyes, each sunk into a socket and lit
    from inside), alpha its silhouette, square, its round
    body 0.4 of its width about its centre. The chain leaves from the top of
    its silhouette on the centre column. It replaces its circle's runes with
    the art's glyphs, one to a slot round the circle, the first at the top.
    An image that will not load leaves kb's sigil, and glyphs that will not
    load leave its runes.
  - Set it in Settings → Appearance (the `art` row under Page head), or
    `kb set sys.extension.core sys.f.backdrop.art assets/<file>.png` (or
    `.json`). An asset route serves a manifest as `application/json`; the
    upload takes media only, so a manifest is a file the owner places in
    `.kb/assets/` themselves.
- **Variants.** A backdrop may come in variants: compositions of one
  backdrop that share its look, its code and its card, such as Astral's
  Movement, Orrery, Planisphere and Armillary, or the Black hole's
  Gargantua and Warp. Each head shows one of them
  for the load, drawn at random from the ones it may show.
  - **Declared on the key.** A backdrop's key lists its variants
    (`SeedBackdrop.variants`: a local id, a label, the schemes it is made
    for, both unless it says, and the strength it is shown at where no
    setting chooses one, the default unless it says). Its family declares them as options of
    the variant kind (`backdropVariantOptions`, `BACKDROP_VARIANT_OPTIONS`),
    so the seed derives one option per variant under
    `sys.f.backdrop.variant`, `sys.backdrop-variant.<backdrop>.<variant>`,
    labelled `<Backdrop> · <Variant>`. Each variant's option chooses its
    backdrop (`SeedOption.chooses`), as a theme's backdrop chooses its
    theme.
  - **Pinned as a set.** `sys.f.backdrop.variant` holds any number of refs,
    so an owner pins none, one or several. It is read as the other settings
    are, the page's node first, then core's; the nearest node that pins any
    holds the set whole (`BackdropChoice.variants`).
  - **What a head may show** (`shownVariants`, decided once, in
    `BackdropFrame`): the shown backdrop's pinned variants, or all of them
    where none of its own is pinned (a pin of another backdrop's is none of
    this one's); of those, the ones made for the page's scheme. Where none
    of the pinned ones is made for it, the pinned ones still, each drawn in
    its look for the other scheme: a pin is the owner's word, so it is kept
    over the scheme.
  - **One drawn per load.** The backdrop shows one of them, drawn by the
    load's seed (Variation, below), so every load may show another and the
    cards and the head of one load agree. The frame draws it, beside
    deciding which it may show (`drawVariant`, in `BackdropFrame`), and the
    component hears the one drawn by local id (`BackdropProps.variant`,
    null for a backdrop with none; the GPU host hands it its scenes as
    `GpuLook.variant`). The draw is the load's under reduced motion too,
    so a still is composed at random as well. A change of scheme keeps the
    one shown while it is still among those the head may show, and draws
    again, in the running scene, when it is not.
  - **Its own strength.** Where no setting chooses a strength, the frame
    shows the drawn variant at the one it declares, else at its backdrop's,
    else the default (`shownStrength`): Warp declares `vivid`, the owner's
    pick. A strength a setting chooses holds over the declared ones.
  - Set them in Settings → Appearance (the `variants` row under Page head),
    or `kb set sys.extension.core sys.f.backdrop.variant
sys.backdrop-variant.backdrops.astral.orrery`; `set` appends, so
    another pins a second, and `kb unset` takes one back out.
- **Knobs.** A backdrop's knobs are its live parameters, declared on its
  key, each with its default: `Knob` (`@kb/model`'s `knob.ts`), the one
  schema the lab's study parameters use too (The lab), drawn by the one
  `KnobControl` (`@kb/ui-sdk`). A knob is a `number` in a range and step
  (with a unit), a `boolean`, an `enum` of options, a `color` (`#rrggbb`),
  or a `seed`: a whole number pins the backdrop's variation (Variation,
  below), none draws a new one each load. A backdrop has at most one seed.
  - **Per backdrop and per variant.** A knob on the backdrop's key is
    shown whatever variant is drawn. A variant's own knobs
    (`BackdropVariant.knobs`) are shown only with it, after its backdrop's
    (`knobsOf`).
  - **Well formed where declared.** `knobSchemaError` refuses a schema
    with an id twice, a default its own knob does not accept (out of its
    range, off its step, none of its options, not `#rrggbb`, a seed that is
    not whole), or a second seed.
  - **Values are fields on the backdrop's own node.** The fold derives one
    field per knob a declared option declares (`SeedOption.knobs`,
    `knob-fields.ts`), `<option node>.knob.<knob id>`, a child of that
    option's node: typed by its kind (a number or a seed is `number`, a
    boolean `checkbox`, a colour `text`, an enum a `ref` to its options,
    which are the field's children, `<field>.<option id>`), holding one
    value, and configuring that node (`sys.f.configures`), so its values
    are a person's to write (DESIGN.md → write protection). A backdrop's
    values sit on `sys.backdrop.<id>`, a variant's own on
    `sys.backdrop-variant.<id>.<variant>`. The fold seeds no value: an
    absent value is the knob's default, and taking it out resets it.
  - **Read against the knob.** `knobValues` reads each held value as its
    knob accepts it: a number held to its range and on its step, a colour
    lower-cased, a seed whole, an enum by its option's ref; anything else
    reads as the default. A number knob's range is not data on its field,
    so a write accepts a number outside it, which reads held to the range
    (GAP [[01M6RVVZTP0BF2364BF8J1BFQB]]).
  - **Live.** The frame reads them from the backdrop's node and the drawn
    variant's (`useBackdropKnobs`, live, one object while nothing it reads
    changes) and hands them to the component (`BackdropProps.knobs`). The
    GPU host passes them on through `setLook`, which reaches the running
    scene, so a value written anywhere (the studio, the CLI, an agent)
    changes every head and card that shows it with no reload. A scene reads
    its own by the knob itself (`knobValue`), so a default is stated once.
    A pinned seed is a new composition: the scene mounts again with it.
  - **Set them from the CLI or an agent.** A knob is a field like any
    setting:

    ```bash
    kb set sys.backdrop.backdrops.black-hole sys.backdrop.backdrops.black-hole.knob.speed 1.5
    kb set sys.backdrop.backdrops.black-hole sys.backdrop.backdrops.black-hole.knob.seed 42
    kb unset sys.backdrop.backdrops.black-hole sys.backdrop.backdrops.black-hole.knob.speed
    ```

    An enum knob takes its option's id
    (`<field>.<option id>`); a variant's own knob is set on the variant's
    node. Over MCP it is `node.update` with the same node and field (a
    `{t:"num"}`, `{t:"bool"}`, `{t:"str"}` or `{t:"ref"}` value by the
    knob's kind), and `kb unset` is its `unset`. A field holds one value,
    so a second `set` replaces the first.

  - **Speed and seed.** Every moving backdrop of the backdrops family
    lists the family's two knobs first (`MOVING_KNOBS`, `@kb/backdrops`):
    `speed` scales the picture's time, 0 a held frame (`sceneClock`, the one
    clock both hosts read; the reactions to the owner keep their own time),
    and `seed` pins the variation its composition is drawn from
    (`backdropSeed`: a pin holds moving or still). Each is implemented once,
    by the family's GPU host and its 2D stage.
  - **Camera sway.** A backdrop whose camera follows the pointer says how
    far with one setting, `cameraSway` (`@kb/backdrops`), the same id and
    name in each: 0 holds the camera where it is, and the default is how far
    it goes as the backdrop was drawn. Whether a camera should follow at all
    is the picture's to ask for (`docs/backdrops.md`, Believable interaction).
    Where the lean is a plain one it is `pointerLean` (`scene/lean.ts`).
  - **Each its own.** After those, each moving backdrop declares the
    knobs of its own picture (`packages/extension/backdrops/src/knobs/`):
    what its art direction lets vary, a lens's star mass, a sea's wave
    height, a sky's flock. A backdrop's knobs at their defaults draw it as
    it was drawn before it had any, and none raises what a frame does
    beyond that (no more steps, samples or instances than its default
    draws), so its budget holds across its range. A scene reads its knobs
    where it reads the rest of its look: a GPU scene in its `setLook` (a
    uniform or a value its frame reads, never a new shader), a 2D scene's
    composition in `configure` (`SceneConfig.knobs`, the backdrop's values
    but speed and seed, which the stage keeps), so a change lays the scene
    out again as a resize does and a look equal to the one drawn does not.
- **A page at rest.** A moving backdrop pauses while the tab is hidden, the
  frame is scrolled out of view, or the page rests, and never moves while it
  stands still: the owner asked for reduced motion, or the processor draws it
  (`standsStill`; **Drawn by the processor**, below). One file states these
  reasons (`playback.ts`, `@kb/appearance-kit`) and every backdrop moves by
  its watch (`watchPlayback`): the 2D stage, the GPU host, the Unicorn scene
  and YoRHa's Arena ask it, and a loop a sheet runs plays on
  `--kb-ambient-play`, which the watch sets on the backdrop's frame and on a
  theme's planes (`holdAmbient`).
  - The page rests 30 seconds after anything last stirred it
    (`REST_AFTER_MS`, `page-rest.ts`). A person stirs it by a move or a press
    of the pointer, a key, the wheel, a finger's drag or a scroll.
  - What happens on the page stirs it the same, for the same 30 seconds: its
    activity (`PageActivity`: an edit begun or ended, a write, a change from
    elsewhere, an error, a turn the agent finished), a move to another page,
    a look that changed, a backdrop whose frame, or the content in it, is
    given another size (by the window, by the sidebar, by a setting changed in
    another window), its tab shown again, a backdrop newly drawn and a scene
    that has just arrived. So an agent's
    change is answered on a page nobody touches, whole, since no reaction
    lasts as long, and a picture is never left resting at an old size or in
    old colours.
  - At rest a backdrop holds its picture and asks for no frame, and neither
    a loop nor a timer runs for it. It goes on from that picture: the same
    scene, on the same clock, with no leap over the time it rested. One that
    stands still draws nothing when the page wakes, since nothing of it
    changed.
  - The page is listened to once, passively, however many backdrops it
    draws. A stir writes down the time and nothing more; one timer a stretch
    reads it.
  - A passing gesture (a wipe, a ping) is not held, so none is ever left half
    drawn.
  - A repository extension's backdrop has the CSS half of this only
    (GAP [[01MATT9XHR6FSBC687V0AZSQ7M]]).
- **Drawn by the processor.** With no graphics card (a virtual machine, a
  remote desktop, a CI runner, a driver the browser refuses) the browser draws
  WebGL and WebGPU on the processor. A shader over a page's head then takes
  all of it, every frame, and the page answers a key seconds late. So a
  backdrop drawn that way (a GPU scene, the Unicorn scene, YoRHa's Arena)
  stands still, as under reduced motion: one good frame, and another when its
  size, its look or its content changes.
  - Who draws is read once, before the first loop, from what the scene
    already draws on, so no context is made to ask: a WebGPU device whose
    adapter says it is a fallback, or a WebGL context whose renderer goes by
    a name that is no card's (`drawnInSoftware`, `@kb/scene`). A browser that
    hides the name is taken to have a card.
  - The 2D scenes and the loops a sheet runs go on moving. They cost a tenth
    to two thirds of one processor (Chromium with no card), but a key is
    answered within about a tenth of a second of how soon it is over a
    still, and nothing blocks the page's thread for long.
- **Its actions.** A double-click on the backdrop's own area shows what
  it offers, in a small corner of the head (`BackdropCorner`, top right):
  each action contributed to `BackdropActionPoint` (a label, an icon, and
  what it does for the backdrop shown), as Backdrop Studio contributes
  _Open in Studio_. The slot owns the gesture and the corner and names no
  action; with none contributed a double-click shows nothing.
  - A scene can mark a small target as accepting repeated taps. On that
    target each blank-space press reaches the scene immediately, even
    during a double-click. The action corner remains available elsewhere.
  - **Never the page's double-click.** The frame takes no pointer events,
    so the slot hears the double-click on what covers it, as it hears the
    pointer (`watchBackdropDoubleClick`), and it is the backdrop's only
    over the frame and where the page has no use for it: not on anything
    editable, a control, a link or a label, not one that selected the text
    under the pointer (a word is selected before the double-click is
    heard), and not one the page already handled. It never takes the
    default. A browser double-clicked in empty space may select the
    nearest word, beside the pointer: that double-click is still the
    backdrop's, and the word it selected is let go. A selection that stood
    before the double-click began is the person's, and stays.
  - **Clear of the title, and of the header.** The corner stands inside
    the frame's top edge (`cornerTop`), unless that would bring it down on
    the title, as for a backdrop with little or no breathing room; then it
    is lifted until it clears the title, above it. It never stands above
    the breathing room's own top, inset: a frame that starts higher, behind
    the page's header, would otherwise put it under the header's edge.
    Where the room is too short for both, the inset wins.
  - **Asks for nothing.** The corner fades after a few seconds unless the
    pointer or focus is on it, Escape dismisses it, it takes no focus, and
    running an action closes it. It is a positioned layer beside the
    frame's, not in it, so it paints and is clicked above the page.
- **Its interactions.** A backdrop's contribution says what it answers
  (`Backdrop.interactions`): each a cue and a line on what it does when
  the cue moves ("birds scatter from the cursor"). A cue is the pointer
  over its frame, a move to another page, or one of the things its
  activity says the owner does (`PageActivity`: typing is `editing`; a
  write; a change from elsewhere, an error, an agent's turn), so the
  activity's fields name them (`BackdropCue`), and one table names each
  for a person (`BACKDROP_CUE_LABELS`). It is stated for every backdrop,
  empty for one that answers nothing, kb's, a theme's and a plugin's
  alike; the contract holds each to a known cue, said in one line.
  Backdrop Studio lists them and lets a person try them (Backdrop Studio
  → Interact).
- **Read once, checked.** A repository extension's page half is
  third-party code built against whichever SDK it was, and will lag the
  contract. So the page never draws what `BackdropPoint` holds as the
  kernel holds it: every reader (a head, the pane's host, a card,
  Settings, the studio) reads it through one check (`useBackdrops`,
  `decodeBackdrop`), once for each version of the kernel whoever reads it,
  so a head and the host that draws it hold the same backdrop. A list
  the contract has since required and a contribution left out is its
  empty value (`interactions`, none). Anything else that is not what the
  contract says (a field missing or of the wrong shape, its key's variants,
  knobs and credit with them) refuses that one backdrop, with where and
  why, and leaves every other drawn. The check is a `Schema` of the
  contract; a component is any React draws, a function or a `memo` or
  `forwardRef`. Reading a page half's value may run its code (a getter):
  what that throws refuses it too, and what the page keeps is a copy. A page head whose
  choice was refused falls through as for one nobody contributes, and the
  studio shows it as a card that says it can't be shown, and why. kb's
  own backdrops pass the same check, and the contract holds them to it.
- **One picker.** Settings draws core's settings with the page's
  field editor, as it draws any field, so the backdrop field's own options
  are the one list of backdrops, laid out as a gallery of cards, each the
  backdrop drawn still (Option previews). It draws direction whatever the backdrop,
  as it draws every setting it lists, and says so under it when the shown
  backdrop faces no way.
- **The contract** (`app/ui/src/backdrop-point.contract.test.tsx`) runs over
  every contributed backdrop: the page's families' backdrops, one from a
  test plugin, and the example repository extension's, its page half
  bundled from its files and loaded as the page loads a trusted one.
  - Each backdrop answers to its declared id.
  - Each declares a well-formed knob schema, its variants' with it, and a
    budget within the page head's frame budget (6 ms).
  - The slot hands each its budget and its knobs' values, its drawn
    variant's with them, as their nodes hold them (held to their range),
    and a strength its backdrop declares where nothing chooses one.
  - The seed holds one field per knob of each backdrop and each variant,
    configuring the node its values sit on.
  - The seed holds each backdrop's option, labelled, under the backdrop
    field.
  - The slot shows each backdrop, framed by its presentation, at every
    strength and direction.
  - Settings draws each backdrop as a card of the gallery, by its own
    renderer, still, at core's strength, hearing no owner; choosing a card
    writes core's setting, and the row and the slot then show it.
  - A page's own node chooses for that page over core's.
- **The continuity contract** (`app/ui/src/backdrop-continuity.contract.test.tsx`)
  renders the page head in a pane with each declared backdrop chosen. It
  types 30 keys into a node and makes an edit, and it moves between pages
  that show the same backdrop, the home's region and a node page's among
  them: the host keeps the instance it mounted, and a GPU backdrop's scene
  mounts once, with one renderer, and its clock only moves forward. A page
  that shows another backdrop crossfades to it and lets the old scene go
  once the fade's time is up, though no frame drew it on, at once under
  reduced motion, and at once when its
  family is unloaded on the way; reducing motion during a crossfade or a
  hold cuts it, and the next page swaps without a fade. On a page at rest
  each asks for no frame, and goes on from its picture on the same clock at
  a move and at a write. One on the scene kit's stage that stands still
  is drawn once, and not again for typing, a move to another page or a change
  from elsewhere (but the medallion, whose eyes light for one). Where the
  processor draws it (each backdrop that has a GPU context) it asks for no
  frame from the start, and neither typing nor the pointer has it drawn again.

#### Variation

Every load of the page shows a backdrop a little differently, as a
reference picture would be redrawn rather than replayed: where its subject
sits, how large, a few degrees of its hue, where in its cycle its motion
starts. The variation is the art direction's, never dice: each way a
backdrop may differ is a named draw within a range that still reads as its
picture.

- **One seed a load** (`useLoadSeed`, `@kb/ui-sdk`), from which the frame
  draws the variant, and the scenes their variation (`scene/seed.ts`,
  `useBackdropSeed`), the 2D stage and the GPU one alike: a backdrop
  mounted again in the same load (Settings' cards, the head) shows the same
  variant and variation. A backdrop that stands still shows the one curated
  still.
- **Draws by name** (`variation(seed)`): `range`, `pick`, `sign`, `phase`,
  and a `stream` for a layout that draws many. Each name has a stream of its
  own, so adding a draw never moves another, and a fixed seed draws the same
  every time. A hue offset turns a colour about the grey axis (`turnHue`).
- **Pinned for pictures.** `?backdrop-seed=<n>` in the page's address pins
  the seed, so a screenshot shows the same variation each time; a test
  passes its own seed.

#### 2D scenes

Sky (and Roost) are compositions over one scene kit, `@kb/backdrops-ui`'s
`scene/`: nothing about light, bodies, flight or time is stated twice.

- **The silhouette trick.** Every actor is filled with the page's own
  background tone (`--background`, so Paper and Terminal paint their own),
  and a soft glow behind them is the only thing that reveals one: an outline
  where it crosses the light, nearly nothing away from it. A thin rim, the
  figure laid a hair toward the light under its body, catches the edge that
  faces the glow, and a far actor is veiled toward the haze. The palette is
  derived from the tokens and the head's colour (`paletteOf`), never
  authored.
- **No frame.** The glow is computed per pixel with the frame's feather
  baked in and rounded with noise (`paintGlow`), so no edge shows and a dark
  page does not band; actors fade by the same feather where they stand.
- **Bodies are poses.** A bat or swallow is built from a wing beat in three
  dimensions (`wing.ts`, `gait.ts`): a planform swung about the body's axis,
  tip lagging root, seen from slightly above, so fingers fold on the
  up-stroke and a far wing rises over the back. Gliding and beating are one
  continuous parameter.
- **Flight** is a light flocking model with a wander of each flier's own
  (`flock.ts`), over three depths, with rare moments (a chase, a straggler
  catching up) on exponentially spaced waits (`moments.ts`).
- **The stage** (`stage.ts`) owns the canvas, a time-based loop (`dt`
  clamped, so any frame rate moves the same and a stall resumes without a
  leap), the pause (**A page at rest**, above), the declared pointer and
  activity, and the frame meter (`meterFrames`): over its budget
  (`Backdrop.budget`, 2 ms for Sky and Roost) it lowers detail rather than
  costing the page. Under reduced motion it draws one still composition.
- **Reactions** are eased signals (`reactions.ts`): the pointer scatters
  fliers locally and they regather; typing calms the scene; a write is a
  small stir (none while typing); a move to another page re-forms the flock.
- **Input is an impulse, never a restart.** Every write adds energy to one
  running `impulse`: at most one lands every 150 ms (writes in between merge
  into the next), it adds to the energy under way rather than starting a
  pulse again, and it decays by itself. Typing writes on every keystroke, so
  a keystroke adds a little: continuous typing is a gentle sustained
  response that eases away when it stops. `stir` is the impulse without
  typing's share, for a scene that keeps still while the owner types.
- **What happens is noticed.** A page event that moved (`PageEvents`: a
  change from elsewhere, an error, a turn the agent finished) is a
  `notice`: a short `startle` pulse, and `noticed`, the kind last noticed
  and how many have been, for a scene that answers each kind its own way
  or holds what it noticed while it cannot move. Both stages' hosts tell
  the owner to their reactions through one bridge (`scene/owner.ts`): a
  count that moved is one event, a page change a navigation, editing a
  state.

Roost is the same kit with another layout:

- **The house is the light's silhouette.** Roof, post, brace and the
  wall's right edge are the page's tone, so they are drawn by the glow that
  sits under the overhang (wide and low, `GlowSpec.squash`). The wall
  dissolves downward, so nothing has a foot. By night one window glows warm;
  `direction` raises the eave (`down`) or lowers it (`up`).
- **Hanging is a pose of the flying wing** (`hangState`, blended by `hold`
  with the flight pose), so letting go and taking hold are one body at every
  point between. A bat is asleep wrapped in its wings, breathing, and now and
  then stretches, shuffles along the beam, or re-wraps; by night some keep a
  watch with open eyes, and some peel off, circle the house and return to
  the same perch (`perch` task: it slows to arrive). By day a bat rarely
  drops, flutters and re-hangs, and a swallow rarely darts by (`cross`).
- **Reactions are physical and local.** The pointer near a bat is a shiver
  and an eye cracking (fully open by night, a glint by day); a write makes
  one bat shuffle; navigating sends a ripple of shivers along the row;
  typing keeps every bat still and asleep.

The exported scene and matching runtime are served from `public/vendor/unicorn`;
its README records their sources. Preserve those upstream assets unmodified.
The canvas retains the reference scene's aspect ratio. Dark pages blend its
light with screen. Light pages turn the flowing rays into warm sunlight, with a
soft solar core and halo painted by `--header-sun`; multiply blending keeps the
canvas ground transparent on the page. It has no pointer targets,
pauses and stands still as every backdrop does (**A page at rest**, above),
and is released when the header unmounts or the choice changes. A paused scene asks for no
frames: the runtime draws every scene from one loop, which ends when none
plays (`playScene`). One that stands still is drawn once when it has started
and once at each new size, where the runtime would draw it four times over
(`drawOnce`): on a processor each of those is a second in which the page
answers nothing. A scene is handed over only once
the runtime has started it: `addScene` resolves before the scene's planes are
made, and a scene destroyed sooner leaves the rest of its start reading what
`destroy` took. So a scene whose header goes while it starts cold is destroyed
the moment it has started (`unicorn-cold-start.e2e.ts`). Failed loading or unavailable
WebGL leaves the wash it paints over. Rendering needs no external requests.

#### GPU scenes

Lens, Black hole, Toon sea, Silk, Floating geometry, Gradient orbs, Wolf medallion, Light trails, Astral, Astral schematic, Later, Down Is the Line and Disc field are shaders on the scene kit (`@kb/scene-gpu`, T1: TSL,
WebGPU with three's WebGL2 fallback), hosted by `@kb/backdrops-ui`'s `gpu/`.

- **Two lazy boundaries.** The GPU host renders its empty element once,
  marked `loading`, and starts the selected scene from its mount effect.
  React never has to reveal a suspended placeholder before work can start.
  The first import loads the registry (`gpu/scenes.ts`), the second loads
  just the selected scene. Three stays out of the initial bundle
  (`LAZY_FENCES.ui`). The head and cards share one retryable code load
  per scene (`keptLoad`), each with its own renderer. The same host
  element lasts through reveal (`tests-render/backdrop-load.e2e.ts`).
- **Samples start in turns** (`gpu/sample-turns.ts`). A scene's start
  compiles its materials on the main thread, in its first frame. A sample
  (`HeldStill`: an option card, a gallery's) starts once the sample before
  it has settled, in a task of its own, so a gallery of a dozen cards never
  holds the page for all of their compiles in a row, and the page's own
  timers (a crossfade letting its old backdrop go) run between any two. A
  sample waits for browser idle time after its assets arrive, just before
  the hidden draw builds pipelines on its own renderer. A 250 ms timeout
  keeps a busy gallery progressing. Without idle callbacks it yields one task.
  Removing the sample cancels that wait and passes its turn on even if its
  start hangs. Any late scene is disposed. The page head starts immediately.
  The renderer owns its pipelines until disposal. No extra device or hidden
  scene is kept alive for reuse.
- **One mount** (`gpu/gpu-scene.ts`'s `mountBackdrop`) gives every GPU
  backdrop the same stage and the same promises; a backdrop is its shader
  and its `BackdropParts`.
  - The stage curves with the shoulder (`tone.ts`: identity below a knee, a
    soft roll-off above), so a dark page's ground is the page's to the level.
    The frame's sides, top and bottom feather into that ground; a feather of
    0 leaves that edge unfaded, for a frame whose sides are the scroll
    region's own.
  - A dark page's scene is light over the stage's ground. A light page's
    picture is composed in the page's own terms (the ground times a shade)
    and painted through the curve (`stage.paint`, `Grounds`), or the curve
    would wash it to white.
  - The frame is opaque, so a theme's ground art would show a rectangle
    (gap 01M5STYVFCKQ7TZ8XBSGSRHRH9).
  - **Art dissolves by its own shape** (`gpu/dissolve.ts`). Anything still
    on the frame where the side feather begins reads as a box, however soft
    the feather. So a scene keeps its art to a reach about its composition:
    a superellipse (fuller than an ellipse, so art that fills the frame
    keeps its corners) slid inward until it clears every side, whose rim
    noise eats into (only ever inward, so nothing is left past it). How much
    of it is whole is the scene's: a subject in the open keeps little, a
    field that fills the frame keeps more. A field lit by its subject (the
    air round a glass piece, the glow round an orb) is a round glow about
    that subject (`glowAbout`): it stays on the subject and shrinks as a
    whole until it clears the frame's sides and bottom (its top may run on
    under the app's bar), so however near a side the subject stands the
    field fades by its own round shape, never by a band along the side.
    Every pixel of a field dissolves by the ragged rim (`dissolve`). A scene
    that does so asks the stage for only a thin feather, as a last guard.
  - **A far layer across the region** (`farField`). A frame that spans the
    scroll region carries its far layers (distant shards, plumes of
    smoke, sparks, glyph haze) across its whole width, seeded one to a cell
    in heights, so a wider frame adds more of the same. A far shape is never
    cut by a reach: it fades whole by where its centre stands, toward the
    frame's sides as far as the scene asks (not at all for a full-bleed
    field), toward its bottom and under the head's text, each a little sooner
    or later by its own draw, so the layer thins out shape by shape and no
    line marks where.
  - **Objects stand in front of their field.** Where a scene has whole objects
    (glass, a medallion), only the field behind them dissolves; the
    objects are whole and in focus, kept inside the frame by their
    composition or cut only by its top. In **Gradient orbs** the rising
    sphere emerges partway through mist. What sets them in front is the
    scene's: a back light on their edges, a shadow they cast on the field,
    parallax against it, and the farther ones hazier. The text scrim quiets
    the field under the head's text, never an object.
- **One load, one reveal.** A load mounts a backdrop's scene once and
  shows it once: one GPU context, configured at the frame's own size, a
  first frame already laid out and in the page's look, then one fade-in.
  What a flicker on load is made of, and where each is closed:
  - the host (`gpu/gpu-backdrop.tsx`) mounts again only for another
    backdrop: reduced motion reaches the scene it mounted
    (`setReducedMotion`), and the seed is the mount's;
  - the renderer takes its host's size before its context is configured, so
    no frame is drawn at the canvas's default 300×150 (`mountRenderer`);
  - `mountScene` lays the view out at its host's size, waits for what it
    needs before its first frame (`SceneParts.ready`: the medallion's art,
    so the sigil never shows before the image), then reveals;
    `mountBackdrop` gives the scene its look before that frame;
  - a resize redraws in the same task (`redraw`), so a cleared canvas is
    never shown;
  - the head's wash is the fallback of a machine that cannot start the
    scene, never a placeholder while it loads: the load's one change is
    the scene fading in over the page's ground.

  `render-tests/tests-render/backdrop-load.e2e.ts` loads every GPU
  backdrop in a fresh tab and holds each load to this: one adapter, one
  canvas never replaced, no context at 300×150, no wash, ready once, faded
  in once.

- **Framing by width** (`framing.ts`). The head keeps one height
  whatever its width, so a hero is composed from the height and an anchor,
  never from the width: its size is a share of the height, and its place
  is so many heights right of the centre of the head's content, the column
  the title stands in (`anchorIn`). A wider frame adds field at the sides;
  the hero stays where it was, as large as it was. The host measures where
  the content lies across the frame (`ContentBox`, the part of the frame
  its holder covers) and tells the scene when it moves (`setContent`); the
  text scrim is laid out from it too. Each backdrop has a panel composition
  and a wide one: where its hero sits, its scale and how present it is. A
  frame 480px wide and below (a side panel, a phone) takes the first, one
  900px wide the second, and the widths between ease from one to the
  other. In a panel the hero is smaller, set high and right, away from the
  title and the list, and quieter. A scene's layout returns where it drew
  its hero (an `Anchor`, moved or made smaller only where the frame obliged,
  so it stays whole; null for a field with no one hero, as Silk is), and
  the canvas carries it as `data-hero`: heights right of the content's
  centre, heights up from the frame's middle, and its scale.
- **A frame that spans the region.** A backdrop whose field should reach
  past the content (Floating geometry, Gradient orbs, Wolf medallion, Astral,
  Astral schematic, Later, Down Is the Line) has
  the span `reach: "region"`: its
  frame is a breakout (`BREAKOUT_CLASS`, `useBreakoutShift`), as wide as the
  scroll region whatever the content width, and the hero is still placed
  from the content (`ContentBox`), so both content widths at one window
  width draw the same hero, and a wider window adds field at the sides.
  A scrollbar takes no room ([Cross-surface
  polish](#cross-surface-polish-i5)), so the frame fills the layer under the
  thumb, while the content never sits there: every column the region shows
  keeps a right inset of at least 1rem, wider than the 12px the thumb is
  drawn in, which `scrollbars.e2e.ts` holds at both content widths and on a
  phone.
  `backdrop-width.e2e.ts` proves it under reduced motion (one piece per
  load): through both content widths and windows from 1280 to 2560px
  wide, resized while it runs, the reported hero holds within a rounding,
  the frame spans the region's whole width without scrolling the page sideways, the
  canvas is never replaced and no frame is blank; on a phone it is drawn
  in its panel composition. Below a frame about 1000px wide the glass is
  slid in and made smaller to stay whole.
- **Cost.** It pauses as every backdrop does (**A page at rest**, above), and
  where the processor would draw it, it stands still (**Drawn by the
  processor**).
  Each frame's GPU time is metered against its budget
  (`Backdrop.budget`, 6 ms for every GPU backdrop kb ships); while it
  runs over, the backdrop steps its quality down (the offscreen pass's
  resolution; a ray's steps are never cut, or the photon ring goes first). On WebGPU the meter reads
  the stage's `gpuMs` (queue completion; gap 01M5STYVVX474T8WBT4FY341CM); on
  WebGL2 it reads the frame interval. The meter is the kit's frame meter
  (`meterFrames`, floor 0.4), so the canvas carries `data-quality` and
  `data-gpu-ms`.
- **Standing still**, for reduced motion or because the processor draws it, a
  scene shows one frame, of the curated seed (**Variation**).
  A still is drawn once, and again only for what changes its picture: its
  size, its look (each part of its art as that arrives), its knobs and where
  the content lies. What passes, a keystroke, a write, a move to another page
  or something that happens on it, shows only in the frames a moving scene goes
  on drawing, so it costs a still nothing. A scene whose still does show what
  happened asks for that frame itself (`BackdropParts.noticed`): the medallion,
  whose eyes light.
- **One scene for the life of the head.** The host mounts a scene once for
  its head: an edit, a keystroke, a new colour or theme reaches it as a
  call (`setLook`, `write`, `setEditing`), never as a remount, and its
  clock (`data-clock`) only moves forward. Writes reach the frame as the
  reactions' `impulse` and `stir` (see **2D scenes**).
- **Lens.** The nebula is drawn offscreen (`offscreenPass`) a few times a
  second at a fraction of the frame's pixels, since it changes over minutes;
  the lens equation, the stars, the shadow and the photon ring are per
  pixel.
  - Each load seeds its own nebula: a palette, its structure, its star
    density and where the star rests.
  - The star follows the pointer on a critically damped spring and circles
    where it rests without one.
  - Typing barely eases its pull, and each keystroke swells its mass a
    little. A write is a supernova beside it, lensed into two images, which
    a further write brightens rather than starts again.
  - A light page shows the plate's negative, split-toned: thin gas a breath
    of the filaments' warmth, denser gas the rim's own hue, the hot cores
    ink. The star is the plate's clearest place, a pearl in a dark ring, and
    the light it bends gathers about it. It thins a little under the head's
    text (`textScrim`).
- **Black hole.** One backdrop, two looks (its variants, `LOOKS` in
  `black-hole-scene.ts`), seen through one rig (`hole-rig.ts`): the
  camera's dolly, the flare's orbit, and the offscreen picture's density
  and sharpened upscale. A pin that changes while the page is open swaps
  the look on the same stage.
  - The pointer swings the camera slowly, as far as its Camera sway lets it.
    Typing dims the disk a little and each keystroke breathes into it. A
    write sets a hot flare orbiting in it, which a further write brightens
    rather than starts again.
- **Black hole · Gargantua.** Rays are traced through a Schwarzschild field into a
  volumetric disk, drawn offscreen with history.
  - The gas streams on Keplerian shear. Two copies of its pattern, half a
    period apart, crossfade, so the shear never winds it into rings.
  - The disk is sampled at a jitter that moves each frame, and the history
    settles the jitter; most of each new frame enters, so the stream is not
    smeared.
  - Crisp first: the hole is drawn at 1.5 texels a CSS pixel at full
    quality and never under 1, however long frames run, and a ray's
    steps are never cut short (the rays that wind round the hole are the
    photon ring). A frame taller than a head (the studio's, full-size)
    shows the hole larger, never finer: it is drawn with a head's texels
    and scaled up (`pastHead`), so its cost is a head's, whatever its
    size on screen. Each frame's rays leave from a new point in their texel,
    so the history antialiases the ring and the filaments' edges; a step
    through the slab near the inner edge takes three samples, so the ring's
    thin crossings are not missed. The upscale is sharpened
    (contrast-adaptive), and the stage adds fine grain.
  - Cheap where nothing changes. The gas's noise is a fixed field of
    where it is round the disk and how far out (its stream only moves
    where it is read), so it is baked once as the look is built, periodic
    round the disk (`bakedGas`), and a sample reads it rather than
    computing it. Past the disk (r > 15) space is all but flat and holds
    no gas, so a ray crosses it in one step, its bend added in closed form
    (the weak field's first order on the way in and out, and
    Schwarzschild's second to infinity); a ray that passes wide of it
    never marches. Within it the march runs as ever.
  - A light page is an eclipse by day: a charcoal shadow, the disk
    threads of amber lit from the front, burnt far out and gilt at its hot
    inner edge, the dense threads the darker, and dense enough that the arcs
    over and under the shadow keep their contour on white.
- **Black hole · Warp.** The lens-warp black hole after the demo in Bruno
  Simon's Awwwards 2022 workshop, made to match its picture. The demo is
  unlicensed, so it was studied and measured, never copied: the code is
  kb's own, and the ramp is re-created from samples of the picture
  (docs/research/2026-10-31-3d-quality-bar.md §6).
  - **The hole is a pull, not a body.** Each pixel shows what lies nearer
    the hole than it does, by a strength that is whole within the horizon's
    reach and gone beyond the lens's. The strength is measured where the
    pixel's ray meets the nearer of a sheet square to the view through the
    hole and the disk's own plane, which fades out toward its edge. Where
    the strength is whole, every pixel shows the hole's own point, which is
    empty: the shadow is a collapsed lookup, with no sphere and no ring to
    outline it. The same pull bends the far side of the disk over the
    shadow as an arch, folds a small whole image of the disk under the near
    side as an echo with its own dark eye, and draws the stars round the
    shadow out into thin arcs.
  - **The disk is a flat ring of streaming light.** Five octaves of
    periodic noise, each drifting round and inward at its own speed, give a
    turbulence that pushes a ramp coordinate up the ring's radius. The
    ramp sets colour and opacity alike: hot streaks are solid, the faint
    outer gas is clear. Its stops are colours sampled from the reference
    (white-hot, cream, peach, orange, red, crimson, violet, plum, into a
    near-black purple sky), each placed where it covers the reference's
    share of the frame.
  - **The camera** rests a little above the disk's plane, rolled, as in the
    reference, and the shared rig moves it.
  - One offscreen pass with no history, at up to two texels a CSS pixel,
    lowered by the meter; the upscale is lightly sharpened. Next to no
    bloom, as in the reference, so the shadow stays the sky's colour. The
    look retunes the stage's lens: a colour split toward the edges, and
    grain that sparkles with the gas's light, so the hot streaks speckle and
    the dark stays clean.
  - A light page is an ink drawing: an indigo wash pooled where the pull is
    whole and thinning over its reach, with no edge; the gas inked by its
    heat, violet, crimson, orange and amber, so its streaks show; the stars
    fine ink arcs. Its lens has even grain and no sparkle.
- **Toon sea.** A low view across the open water. A warm sun lights the
  day sea. At night a crescent shines over indigo swells and luminous
  plankton gathers along the crests.
  - Above the horizon, light filters through banks of billowing cumulus
    beneath high cirrus. The clouds have volume and cast shadows inside
    their folds. Cloud height changes the shape of the bank while the
    small billows keep their roundness. A hand parts the vapour and lifts
    loose tufts that turn and drift up as the opening fills in again.
    Cloud brush controls the radius of the gesture, starting at 0.25×,
    with zero disabling it. Touching the sun or moon sends a pulse down
    its broken reflection. Each tap on the moon brings the light around
    to the opposite crescent. The first transition passes through new
    moon, the next through full moon. The disc, lens and water share
    the same light. The phase holds between taps for the life of the
    scene. Hover only lights it.
  - A perspective grid carries six trains of swells. Their heights move the
    vertices and their slopes turn the reflection of the same sky. A near
    crest can hide the next. Foam breaks along thin lips and the foreground
    dissolves by the height of the water under the first rows.
  - A tap dents the surface and a stroke pushes up a wake. Both change
    the water's height and slope, bending the light along the moving fronts.
    Toward the horizon the footprint narrows, its spread slows in screen
    space and its foam grows fainter. Foam lingers after the hand lifts.
    Plankton glow controls the luminous night crests and the light left
    in the wake. Plankton stars sets the strength of four-point glints
    in those patches separately from the reflection. Typing eases the
    swell and quiets the glitter. A write brings light toward the viewer.
    Camera sway, lens flare, glitter path and wake have independent controls
    alongside wave height, cloud height and foam.
- **Silk.** Silk ribbons in three depths on a stage that opens onto a faint
  cosmos, drawn offscreen at a share of the frame's pixels; the cosmos's
  slow fields (gas, a galactic band and its dust lane) in a pass of their
  own, a few times a second.
  - Each ribbon is solved analytically per pixel: a twisted strip whose
    across-coordinate and normal each pixel finds exactly, so there are no
    meshes and the one edge is filtered, widened per layer for depth of
    field. BG ribbons are soft in the haze, the MG hero (a double-faced
    satin and a sheer organza) is in focus, and two large defocused FG
    edges frame the right-hand corners, clear of the title. The layers
    slide at their own parallax rates, and the focus breathes now and then.
  - Silk's material: anisotropic GGX, thin-film interference (Belcour and
    Barla), transmission for the sheer one, a woven warp only in focus.
  - A key spot, a cool back gel, and a strip light that sweeps across,
    reaching each layer in turn and shadowed by every nearer ribbon; the
    hero casts a coloured shadow and a caustic on the backdrop.
  - The pointer is a breath of wind that lifts and flips the ribbons and
    stirs the dust (summed on the CPU into a strip the shader reads). Typing
    slows everything and rests the sweep. A shimmer runs along every
    ribbon without end, as bright as the reactions' `impulse`, and `stir`
    quickens the ribbons' twist.
  - The same scrim sits under the head's text, the cosmos keeps clear of
    it, and in a panel the ribbons rise above the title.
  - A light page is the paper itself, with a pastel breath of gas.
- **Floating geometry.** One elongated glass octahedron hangs at the
  centre of the head. Four vertices at its waist meet the two tips in
  eight triangular faces. A narrow champagne reflection catches the
  front ridge. The back facets show through the smoky sapphire. On
  paper the glass casts blue and lavender shadows with copper along
  the cuts. Single panes of triangular and four-sided glass float
  among larger folded shards, the nearest pieces soft at the margins.
  Smaller, softly defocused fragments turn more slowly behind the
  crystal, in front of the long planes that recede into the smoke.
  Both tips stay in frame on a
  phone and a wider head reveals more of the field. The seed sets the
  pose, cut, positions, shard shapes, light and colour.
  - All the glass in `web.ts` shares one projection. Each corner moves
    once, each pair of adjacent faces shares one rim. A pointer passing
    across the octahedron spins it about the line joining its tips. It
    can turn through full revolutions. A brush near a loose shard turns
    it about an axis set by the direction and offset of the stroke.
    Speed sets the impulse. Each piece coasts under its own drag, keeps
    its orientation and tumbles slowly at rest. A counterstroke brakes
    and reverses the spin. Typing slows motion and quiets reflections.
  - A write sends a brief gold pulse from the front of the waist to
    adjacent corners, then out through the shards, delayed by 110 ms per
    step at normal speed. Navigation lifts the amber light.
  - **Shard count** sets the number of near and in-focus pieces.
    Each pair adds one distant fragment. Changing the count keeps
    the position, orientation and momentum of the pieces that remain.
    **Camera sway** sets the pointer parallax, strongest on near shards.
    At zero the camera stays still and the brush still spins the glass.
    **Cut depth** sets the radius at the waist and the depth of the
    broken glass. **Drift** sets idle motion, **Gold light** the warmth
    and **Sweep** the strength of travelling reflections. **Speed**
    controls scene time.
  - Draw the field and foreground in depth order, each in two instanced
    draws, faces then seams. The back cuts of the crystal draw first
    through every turn. Each face refracts the smoky ground along
    its normal. Bands of reflected sky cross it at different angles and
    the warm light pools at corners and along selected bevels. The text
    scrim holds the picture back behind the words. Only the smoke pass
    runs at reduced resolution as the meter steps down.
  - Faces and hairlines use the actual drawing buffer's pixel footprint.
    Padded strips leave room for the filter even beyond a sharp tip.
    Each face combines the coverage of the sides meeting at a corner.
    As a face turns edge on, subtract the outside fractions so a thin
    wedge disappears continuously. Integrate a
    Gaussian along each finite rim with a smooth falloff at both ends.
    Its area per unit length is independent of slope and subpixel phase.
    A broader footprint softens glass outside the focal plane. Moving
    reflections change the brightness of the cuts at constant width.
- **Gradient orbs.** Two downy orbs form a diagonal in the middle
  distance. One rises through the mist, the other leaves through the top.
  The seed chooses which side each occupies, their centres and how much
  of each arc shows. Both follow the content centre in frame heights.
  In a panel the pair draws together. The Seed knob pins the whole
  composition through changes in width, quality and settings.
  - **Light.** Each sphere carries its own source. Distance along and
    across the light sets the gradient from indigo through violet and
    coral to cream. Blue returns below the warm limb. Light grazes the
    departing orb from underneath. A close glow and a longer diagonal
    plume scatter into the air. On paper the shadows are periwinkle and
    the light runs through peach into the page's own white. Hue turns
    the air and both bodies, with a smaller turn in the coral and none
    at the cream source.
  - **Depth.** Some seeds leave the pair alone. Others add up to two
    smaller orbs behind them and up to two broad, heavily defocused
    arcs cropped by the sides in front. The distant orbs drift slowly
    into the flanks of a wide head. The foreground enters below the
    departing orb first, then above the rising one. It moves farther
    with the pointer and gives both moving silhouettes room so only
    its soft fringe crosses them. Only the middle pair responds to pressure. All three
    planes share one pass. The air spans the scroll region and drifts
    at two scales. A broad, gently inclined bank of mist softens the lower
    arc into the page independently of the moving light. The scene kit draws the
    soft light into one filtered half-float picture, at a texel per CSS
    pixel or less as the frame meter lowers quality. The stage composites
    it over the page with grain and dither at device resolution.
  - **Surface.** Short, curled tufts catch the light along each limb
    and thin out across the face and into the mist. The fibres move
    with the sphere and soften as their spacing approaches a texel.
    Brushing either face or tapping blank space over it compresses the
    down under the pointer. A shadow faces the source and the opposite
    side catches light. Towards the edge the hollow turns into a dent
    in the silhouette, displacing material to either side. On release
    the patch springs back, with its neighbours following a little later.
  - **Motion.** A seed sets separate paths (20–28 seconds), breaths
    (about 3% over 8–14 seconds) and travelling light on each sphere.
    A smaller rise on a shorter cycle gives each path a second rhythm.
    A longer arc draws them together on wider heads. Two slower colour
    cycles overlap. As the gap closes, light crosses
    it and the facing surfaces pull gently toward each other, relaxing
    as they part. Pointer motion bends the light and shifts the nearer
    layers farther. Typing slows the clocks and eases out the pull and pressure.
    A write warms the rising source, spreads through the air and reaches
    the departing orb last. Reduced motion holds the composition still.
  - **Knobs.** Alongside Speed and Seed, the scene exposes Hue, Orb size
    and Glow. Motion groups Drift, Breathing, Colour shift, Light flow
    and Atmosphere. Interaction groups Light bridge, Pointer pull and
    Write pulse. Surface groups Fluff (depth of the down), Squish
    (compression) and Rebound (spring overshoot). Each amount in these
    groups runs from zero to 2× with a default of 1×. Zero Rebound
    gives a smooth return without overshoot.
- **Wolf medallion.** kb's own sigil, never another work's emblem: a round
  steel disk with a raised, notched rim, and on it a front-facing wolf mask
  cut in straight planes (pointed ears, a ruff in two steps, a long closed
  muzzle), gabled down its middle, its eyes engraved slits (`medallion.ts`).
  Behind it a faint circle of five glyphs turns once in two minutes, each
  kb's own evocation of one Sign by its nature, in a few straight strokes:
  a force pushed out, a flame, a ward, a shield, a mind turned. Each glows
  faintly as light leaking from a groove, more light than colour: a warm
  pale white tinted by the colour of its nature (a pale cold blue, ember,
  violet, amber, a soft green), a little in its stroke and more in the
  soft bloom round it, breathing on
  a slow clock of its own with a faint flicker, never in step (still under
  reduced motion), and the circle keeps
  clear of the head's text and fades before it reaches the rows' tags low
  at its right. Smoke curls close round it and embers climb, and a warm
  back light stands behind it, glowing in the air and the smoke about it,
  so all its warmth is the medallion's own, never a stain beside it. Its frame
  spans the scroll region (**A frame that spans the region**), and the
  medallion is placed from the content. The near smoke keeps to a round
  glow about the disk (`glowAbout`), little of it whole, and dissolves at
  its ragged rim (`gpu/dissolve.ts`), so it tapers out by its own folds,
  never a box or a side of the frame. The far layers cross the whole frame
  (`farField`): the far smoke in soft banks one to a cell in heights, each
  a broad, low puff wider than tall, drifting and swelling on its own
  clock and torn by the far smoke's folds, which are drawn out across
  rather than up, so nothing stands as a column or a streak (rising
  plumes from a narrow foot, and a far fold drawn upward, read as faint
  vertical streaks across a wide frame);
  sparks, fewer than about the disk; and glyph haze, faint out-of-focus
  glyphs one to a cell, rising a little and breathing, clear of the
  medallion's circle. Each bank, spark and glyph fades whole where it
  stands, toward the frame's sides, its bottom and the text.
  - **The relief is baked once** (`medallion/relief.ts`), in passes run
    only when its source changes: the source as height, where it glows and
    its silhouette; its edge cleaned, the silhouette eroded past any matte
    its edge carries and the height run on flat past the cut (the highest
    round each point there), so no cliff at the cut lights as an outline or
    a halo, an image's or the sigil's; its sockets, a bowl sunk into the
    height wherever it glows (**Its eyes**, below); the material's maps,
    height, cavity (how far a point lies below the relief round it, near
    for engraving and far for recesses) and heat; and the sockets' light.
    The source is kb's sigil (disk, a rim
    a few thousandths out of round and notched, the gabled mask, the
    engraving, and a bail for the chain), or an image the backdrop's art
    setting points at (**The art setting**, above). The maps keep their mip
    chain and are read over the pixel's footprint by explicit derivatives
    (`offscreenPass`'s `mipmapped`: a frame is a scene's background, which
    three reads at one fixed level), so the silhouette, the engraving's
    edges and the casting's grain are filtered at their source, never
    read at their finest level into stairs at a fifth of their size. The frame takes
    the slope from the baked height over the same footprint (never finer
    than a texel), so its normals are smooth and never the screen's 2×2
    derivatives, and a grain finer than a pixel is averaged away rather
    than sparkling.
  - **Worn steel**, physically motivated: a metal's reflectance (Schlick
    Fresnel) over its surroundings reflected (a warm floor the embers
    light, a cool sky, a soft window up left), and a brushed anisotropic
    highlight (Ward), since it was turned on a lathe and the brushing runs
    round the centre, so the highlight stretches across it. The key falls
    across the face from its upper left, a gradient, so the relic is lit
    rather than printed, and a bevel facing it square takes a pin-hot
    highlight. A glint circles its bevels, a broad, bright specular sheen
    sweeps across the face every 9 seconds, and the bevels on the smoke's
    side catch a hot, narrow rim from below. The cavity puts grime and a
    brown-black patina deep in the recesses and occludes them; convex edges
    are rubbed bright; fine scratches score it and catch the key; casting
    pits are rare small hollows. Scratches and pits fade out where they
    grow finer than a pixel. Every highlight is antialiased by the
    normal's own variance across the pixel (geometric specular AA): each
    lobe widens by it and dims as it widens, so a bevel's pin-hot highlight
    never sparkles as the medallion swings.
  - **Its eyes are lights deep in sockets** (`medallion/eye-shader.ts`),
    never a glow painted on the face; an owner's image and kb's sigil
    alike, from where they glow and nothing else:
    - The bake sinks a socket round each glow: a bowl whose walls fall
      smoothly from the metal past it to a floor under the glow (the glow
      blurred, so no ring of the blur shows as a terrace).
    - The core is the glow on the socket's floor, hottest where it lies
      deepest inside the glow (its heat, measured in from the glow's edge
      in medallion units, so a thin slit and a broad almond both have a
      heart), near white there and the light's own colour at its edge. It
      lies below the face: it shows low in the socket's mouth, the brow over
      it hiding its top, and it shifts against the mouth as the medallion
      twists a little on its chain while it swings.
    - Its light is baked as a flux at every point near it: the glow
      gathered on a coarse grid, each cell a point light a little above
      the floor, its light falling with the square of distance and hidden
      where the relief between them stands above the line to it, so a brow
      shades what lies past it. The frame lights the steel by it as by any
      light: through the steel's reflectance (Schlick Fresnel), a GGX lobe
      as rough as its grime and widened by the pixel's own spread (the
      specular AA), and a little diffuse in the patina. The socket's walls
      facing the core take its light, the rims catch it from inside, and a
      face turned from it or above it stays dark.
    - Its halo is that light's strength from every side, so it bleeds out
      of the socket where the light reaches and is hidden where it is
      hidden; on a dark page the stage's bloom carries the core further.
      Awake, the light wavers a little on the scene's clock, more as the
      eyes wake, so a still frame is still. On a light page the core is
      light on the paper, covering it as far as its light runs.
    - A flat glowing ellipse on the face was tried first, a core and a
      halo added where the relief glowed: it read as a texture in front of
      the eye, not a light inside it.
  - **The chain** (`medallion/chain-shader.ts`) is three-dimensional: oval
    links of round wire (a stadium swept by the wire), interlocking, every
    other one turned a quarter about the chain's line, from the bail up past
    the frame's top. Each is solved where the eye's ray meets it,
    analytically for the pixel (a face-on link a stadium torus seen from the
    front, an edge-on one its straight runs and the half tori at its ends
    seen from the side), so it costs two links a pixel and no geometry;
    where two cross the nearer shows, softened over the pixel's footprint,
    and where one passes close by another's wire it is shadowed. It is the
    medallion's own metal under the same lights (`medallion/metal-shader.ts`,
    one model for both), brushed along its wire, its lobes widened by the
    same specular AA; the eyes' light ends long before it. A flat chain, a
    ring and a bar drawn by turns with a tube's shading, was tried first.
  - **It hangs.** The medallion and its chain are one pendulum from a pivot
    above the frame (`swingOn`, `HANGING`, in `medallion.ts`): slow (7.5 s),
    lightly damped, kept swaying by two slow breaths of air just off its own
    swing, so its sway is very small (about a hundredth of a radian each
    way) and drifts; something happening on the page pushes it a little
    further, and the swing dies back. It twists a little on its chain as it
    swings, which only the depth of its eyes shows. It never moves toward
    the pointer: a pendant that leaned to follow a cursor read as physically
    wrong, so the pointer stirs the air instead, the embers drifting and
    swirling away from a gust that follows the pointer with a lag and
    settling back once it has passed (`AIR`). Under reduced motion it hangs
    straight and the embers are never stirred.
  - **Glyphs are one atlas** (`gpu/glyph-atlas.ts`): every glyph, a rune or
    the art's, is drawn once into a cell, its coverage and its glow (the
    coverage blurred), and the atlas keeps its mip chain. The circle reads
    the glyph of the slot a pixel falls in, and the far haze a glyph's glow,
    one read each, with explicit derivatives, so a glyph is antialiased at
    device pixels at any size and the slots' seams pick no wrong level. A
    glyph's colour tints its light on a dark page (a warm white, the colour
    taken at its own brightest so every glyph tints alike) and its ink, sepia
    faintly tinted, on a light one. Glyphs in their full colours were tried
    first and read as coloured paint, not light. The rings are lines covered by the
    pixel's footprint (`hairline`), broken into arcs;
    the smoke is two layers, a far slow fold and a near one curled by a
    slow fold of its own into eddies and wisps, thickest close about the
    medallion, lit by the embers from below and by the back light behind
    it, brightest just past its silhouette; the embers are sparks on a
    grid's cells, mostly specks and a few large and bright.
  - **It stands in front of its field.** The field stays a local glow of
    smoke and embers; the medallion over it is whole, never cut by the
    smoke's dissolve. Dark steel on a near-black ground needs light behind
    it: a warm back light glows in the air behind the medallion, round it
    and a little toward the smoke's side, kept within the near smoke's
    reach so it is gone before the frame's bottom; it hugs the silhouette
    just past its edge all round, the shadow side too, broader on the
    smoke's side; and it grazes the medallion's own edge as a thin rim of
    light all round (an image's lower jaw parts from the ground), wrapping
    further in on the smoke's side (a back light, never a line drawn round
    it); its shadow cast on the smoke,
    and a darker contact where the chain meets the bail set it in front. Its halo, edge light and shadow are its own
    silhouette softened, so they follow its shape, a sigil's or an
    image's.
  - Light over the page's ground, never under it: the text scrim and the
    disk's shadow quiet the field, never the ground itself, and never the
    medallion or its chain.
  - **It senses the page, by light.** On a `notice` its eyes flare in that
    event's colour (and its swing is pushed a little), their light on the
    sockets' walls with them (silver for a change
    from elsewhere, red for an error, gold for a finished agent turn), with
    a halo round the disk, and settles back to its faint amber. Under
    reduced motion it never moves: the eyes light, still, and go dark again
    a few seconds later, two still frames the scene asks the stage for.
  - The pointer near the disk wakes its eyes a little and stirs the embers;
    typing slows the smoke; writes (`stir`) turn the circle faster for a
    while.
  - A light page is the same scene on paper, the medallion a real object
    on the page: polished darker steel, its light exposed for the day on a
    curve that keeps its darks, so its engraving lies in deep shadow and
    its bevels and glints are brightest, never a flat grey disc; the soft
    window's reflection partly held back, or it is a fog over the steel;
    the smoke's rim laying gold in its bevels as on a dark page, a thin
    warm rim on the smoke's side and a warm glint sweeping its bevels; its
    edge darkening where it turns away and its silhouette taken from its
    solid part, so no pale fringe rings it, an image's spikes included; the
    chain the same metal, exposed alike; and a soft contact shadow on the paper just below and
    right (the one it casts on the smoke), with a wider, softer one past it,
    so it rests on the page. The
    lens draws no aberration on this backdrop, so no colour fringes an
    edge. It fades into the page in display values
    (`fadeSpace: "display"`), so a strength's veil leaves the steel its
    darks. The same holds for kb's sigil and for an image the art setting
    names. Then a smoke wash, sepia rings, glyphs in sepia faintly tinted by their colours and rust specks. An engraving in
    faint ink was tried first and all but vanished on white; a steel toned
    between a light and a shade by its luminance read as a grey pewter
    ghost.
- **Light trails.** A long exposure: light that swept across the head from
  the upper left down to the right while the shutter was open, after the
  owner's reference tile 09 (`light-trails/`). In Classic, gold comes in along the
  hero, blue falls to it from above; they run together into a white-hot
  burn right of the title and part again, gold to the right, ultramarine
  below, with a counter curve holding the dark open beside them. In a
  panel or on a phone the burn rests high and right, above the title's
  row. Each load winds the strands differently and turns the hue a few
  degrees (**Variation**).
  - **Palette** sets the colours across rays, motes, veils and the air
    around them. Each choice pairs a seven-stop light gradient with inks
    selected for paper. **Shuffle** draws one pair from the scene seed,
    so pinning the seed keeps the same colours through theme changes and
    reloads. Changing palettes leaves the paths and motion alone.
  - **Three things, all light** (`paths.ts`, `trails.ts`). A **trail** is a
    path, a B-spline in the hero's own units (heights from the burn at its scale),
    so a wider frame shows more of each trail and never a larger one. Its
    **strands** wind about it on a turning circle, so they cross and come
    forward as they pass; each is a principal line and finer ones beside
    it, every one exposed over a stretch of its own, so lines begin and end
    all along the sweep. **Veils** are the soft sheets a strand drew
    sideways, an edge on the trail and a brushed falling off to one side.
    A few strands are showers of **motes** strewn beside a trail. At a **throat** a trail's
    strands draw together and burn: nothing is painted there, their light
    adds up. It gathers fast and cools slowly.
  - **Two plates, then development.** Light only ever adds up, on plates
    in linear half floats: the veils' at a share of the frame's pixels,
    which the frame meter lowers, and the strands' at the canvas's own
    pixels at every quality, so a slow machine loses softness and never an
    edge. A dark page takes the plate as light. A light page takes it as
    the density of ink (`exp(-density)`), so crossings multiply, and where
    the plate is burnt through the ink is gone and the paper itself is the
    white core.
  - **A line never crawls.** It is a gaussian across its trail, no finer
    than the pixel can hold (0.62 device pixels), whose area is the light it
    carries: as bright at any angle and any subpixel place. Out of focus it
    widens and thins out by the same area, and one that carries more than a
    pixel can show spreads, as film halates, where clipping would leave a
    stair. The frame has no bloom, streak or colour fringe: a line's glow
    is its own skirt.
  - **It fades by its own shapes.** Each strand dies out down the frame at
    a height of its own, so the sweep thins strand by strand; under the
    head's text all but goes, so the title and the first rows stand clear.
    The trails run past the frame's top and sides.
  - **The pointer moves three things, each by a physics of its own** and
    none by another's; the picture as a whole never follows it.
    **Rays** (`strings.ts`): each is a taut string. A stroke catches it, it
    comes along to its own reach, clings a moment and snaps back, so a slow
    stroke bends it as far as a flick. Reach, lag, tension and pitch are
    each ray's own, and the nearer ones come farther, so a sheaf never
    answers as one; a bend is round, stays local and is over in a couple of
    seconds, and letting go sends a glint down that ray alone. **Motes**
    (`motes.ts`): each is a body with a mass. A stroke near it throws it off
    on a curve, drawn out by its speed and catching the light, and the light
    takes it up again. **Veils** (`slipstream.ts`): the air they hang in, a
    slow flow kept free of divergence. A stroke drags a broad stream of it
    that runs on after the pointer, curls behind itself, mixes, and is home
    within about three seconds, the last of the three. The frame looks the
    veils' plate up along how far the air was carried: softer the farther
    it went, and thinner where it is stretched or folded, so a disturbed
    veil is light in smoke and never a sheet with creases. A pointer that
    rests, or arrives, moves nothing.
  - **A write's light** (`echo.ts`) runs out from the head's text through all
    three, each at its own pace: the rays first, then the motes, the veils
    last as a swell. Typing slows the clock and hushes the pointer. The
    trails slide past each other by their depth as the eye drifts. Under
    reduced motion it is one still frame.
  - **Knobs.** Alongside Speed and Seed: Strands (fewer is the same picture
    drawn with less, the lines it is built on last to go), Fan (how far
    they stand apart), Knot (how hot the throats burn), and six amounts
    from zero to 2×, 1× by default: Veils, Depth (focus and parallax),
    Light flow (what still runs along the strands), and one for each thing
    the pointer moves: Ray pluck, Particle scatter and Veil slipstream.
- **Astral.** A moving orthographic drawing of a celestial instrument
  (`astral/`). Flat fields of colour, engraved hatching and hairline scales
  suggest brass, enamel and blued steel. Fine strokes shine against navy at
  night and print as ink and gilt on warm paper by day. A four-point needle
  star marks the hub. Each load shows one of four compositions (**Variants**).
  What an instrument is apart from how it is drawn (its train clock and
  meshing, its sky's clock, its tuning, its variants) it shares with Astral
  schematic (`astral-shared/`).
  **Movement** exposes the train behind a dial, a blue hairspring and a
  ruby pivot. **Orrery** carries enamel planets on rods around a gilt
  column. A small moon orbits the blue planet. **Planisphere** shows a
  turning chart through a fixed circular window in a graduated plate.
  **Armillary** interleaves graduated hoops around a geared meridian.
  - **Compositions are data** (`astral.ts`, `compositions.ts`): a list of
    parts (a wheel, an arm, a rod, a star, a group), each in its parent's
    frame, turning by its drive; `astral-scene.ts` builds whatever a list
    holds, one builder per kind. A composition may name its own dark sky
    (the night it pools to, its nebula the same colour thickened, its
    hub's glow), a graduated great circle behind it and where the stage
    focuses (`Mechanism.focus`: the plane, the depth kept sharp, the
    falloff, in the instrument's units, and the widest blur, which scales with the hero, so a panel's smaller picture is no blurrier for its size), and names the constellation far behind it in open sky
    (`Constellation`: its stars and the links between them). Each load composes anew from its variation: ring and
    pointer counts, radii, ratios, where the wheels mesh (`meshed`, so
    teeth fall in gaps), where the stars stand.
  - **Real solids, projected as a drawing.** A wheel is its outline
    (teeth, spoke windows or a bore) extruded with a fine bevel
    (`astral-geometry.ts`), drawn with MSAA through an orthographic camera
    (`Projection`), so nothing is distorted by perspective and parts still
    turn, tilt and occlude one another as the eye drifts. Depth shows by
    motion, occlusion, tilt, haze, line weight and focus, never by size:
    the haze is read per pixel from how far behind the hero's plane a
    surface stands, past a little band so a front plate's own tilt stays
    clear, so the far halves of rings and orbits and the trains behind
    are drawn finer, cooler and dimmer; a composition with a focus
    softens what lies before and behind it through the stage's depth of
    field, the front layer crisp.
  - **Cel-shaded, inked.** A face is flat colour in a few bands with crisp
    edges: a lit crescent toward the key light, a shade away from it, a
    darker band when the face turns from it, and the hub star's light on
    the plates about it in two steps. Its edges are inked from the outline
    the solid was cut from (`wheelLayout`, `armProfile`), measured in
    pixels. The outer contour is heavier than the fine cuts in a face.
    The engraving turns with its plate and the hatching softens as a
    band turns edge-on. Walls are the ink, dimmed, lit or not by their turn.
    A far part's ink cools to steel, dims and thins; a part set behind the
    hero's plane lies in the front parts' soft shadow. No reflections, no
    brushing, no specular.
  - **Stars and glow, sharp and layered.** The stars are self-luminous,
    their light in the concept pictures' layers rather than one glow: a
    hard white core; two crossed needle tapers, broad at the heart and
    box-filtered so they stay crisp at any width, white near the core
    and their tone further out; a soft bloom along them; a tight inner
    halo and a separate faint wide outer one, ice about the hub; and the
    hub's short diagonals and hairline needles. They are drawn
    instanced, facing the eye, in two layers: the field stars among the
    solids, so a part in front hides them, and the hub star and its
    flare over every part, as the concepts draw it, marking its own depth
    where its spikes and core cover (`starMark`), so the depth of field
    keeps it as sharp as its plane; the frame's bloom is small and close, so
    a glow never washes. On paper a star is printed: a crisp gilt or ink
    silhouette. Ink does not fade as light does, so where a spike's light
    thins toward its tip or runs on as a needle, the line is still printed,
    and the hub's cross reads whole over a white face as it does over the
    dark.
  - **Ticking.** The trains tick in eased steps with a little escapement
    recoil (`trainClock`, `tickEase`), every wheel by its ratio and some
    only every few ticks; a balance swings a little off the tick, so the
    two drift in and out of phase. The clock is elapsed time, so where a
    wheel stands is the same at any frame rate.
  - **Constellations.** The composition's constellation stands faint in
    the open sky, in cool silver: four-point glints, each in a small hairline ring,
    joined by hairlines. A constellation drawing itself (below) is drawn
    by the same means, its links growing star to star.
  - **A sky that lives** (`ambient`): each on a clock of its own, a few a
    minute between them, a shooting star, a constellation drawing itself
    and fading, a far train engaging a while (in a composition with one),
    a gleam across the lines; the great circle turns very slowly, the
    stars breathe. The gleam is a gesture, not a swipe (`gleamAt`), after
    bb's ZZZ theme: it gathers at the instrument's rim, builds speed and
    light toward the hub, strikes (a flash on every line, and its colours
    split cyan and magenta in two held steps, swapped, then gone), and
    dies away as it leaves, the flash ringing down on an underdamped
    spring (overshoot 0.42). A warm white band, thin cyan and magenta
    edges either side, drawn on the lines alone, on a dark page.
  - **The owner.** A write, a move to another page or something noticed
    on the page ticks every train one notch at once and flares the hub
    star. A lamp swings toward the pointer (attack 0.3 s, release 0.55 s)
    and nearby stars glint. A brush along an orbit or hoop turns it in
    the direction of the stroke. Where rims cross, the nearer one catches
    first. A stroke across Movement winds its spring in either direction
    and the ratchet releases the stored work a tick at a time.
    Planisphere opens on one of six figures. A tap on the dial advances
    the chart one sector, and dragging around it turns the chart and its
    pinion together. Each part declares its grip (`handling.ts`).
  - **A light page** draws the same solids as a printed plate: the page
    warmed to paper (`PAPER`, one tint for the sky and every face, so a
    face blurred by the depth of field melts into the paper rather than
    fogging it), a face washed in its metal, its shade band hatched,
    its edges and cuts in ink a little heavier than light, gilt for the
    stars and the hub, and the instrument's shadow cast on the paper.
  - **A frame's passes**: the sky's slow fields (the nebula, the warmth
    about the hub, the paper's fibre) offscreen at half the CSS pixels,
    four times a second (`slowSky`); one MSAA scene pass (the solids, then
    the sky on a screen quad, `screenFill`, shaded only where no solid
    covers it, its stars and events per pixel, then the instanced stars);
    the stage's depth of field where the composition focuses; its bloom
    mips; and its composite (lens, feather, tone,
    dither). Glints, the constellations, the shooting star and the great
    circle are branches only drawn where they are on: a constellation
    only inside its box.
  - Reduced motion is one still: the variant drawn by the load's seed, the
    rest from the curated still's (**Variation**).
- **Astral schematic.** Four instruments as a drawing office projects them,
  moving (`astral-schematic/`): one orthographic picture made of line, light
  ink on a navy night, ink and gilt on warm paper by day. It declares Astral's
  knobs and variants and runs on the same works (`astral-shared/`); how it is
  drawn, worked by hand and composed is its own. Each load shows one
  (**Variants**), and each has a silhouette of its own. **Movement** is a
  watch drawn apart along its arbor, its train, balance and plate in the
  order they go together. **Orrery** is a planetary machine seen from above,
  its planets geared to one shaft, with the ephemeris it writes streaming
  off to its left. **Planisphere** is an astrolabe face on, the real stars
  rising over a latitude's horizon, beside the same instrument seen edge on.
  **Armillary** is the sky as one globe of rings, its far half dashed.
  - **Compositions are data** (`schematic.ts`, `parts.ts`, a file a variant): a
    list of parts (a wheel, a hoop, an arm, a rod, a globe, engraved
    strokes, a bare line, a star, a pen, a group), each in its parent's
    frame, with what turns it (`Drive`), how a hand moves it (`Bearing`,
    `Grip`) and where it stands with the instrument closed. `schematic-scene.ts`
    builds whatever a list holds. Teeth mesh and ratios are the teeth's
    (`meshed`); the sky is computed, not drawn (`heavens.ts`: the
    stereographic projection, the ecliptic, the star chart); hours and signs
    are strokes (`figures.ts`), so no font is loaded. Each load composes
    anew from its variation: the hour, the date and latitude, where planets
    stand, how the globe leans.
  - **Line is the material.** A solid is real geometry
    (`schematic-geometry.ts`) seen through an orthographic camera
    (`Projection`), so parts turn, tilt and cover one another and nothing is
    ever smaller for being far. Its face is the page itself raised a shade;
    its contour is inked from the outline it was cut from, measured in
    pixels along each edge's own normal, so a line is as wide on any slope,
    size or pixel ratio. Bare lines (orbits, axes, projection lines) are
    drawn at a constant width in the drawing's own conventions: whole,
    dashed for hidden, long and short for an axis, dotted for a projection
    (`lines.ts`).
  - **Depth is said as an engraver says it**: a line breaks before what
    passes over it (a halo of page about every solid), a covered wheel goes
    on as a hidden line, far ink is finer and cooler, and the globe's far
    half is dashed. Shade is ruled strokes, on the side toward the lamp by
    night and away from it on paper. No gradient shading, no cast shadow, no
    depth of field, no lens.
  - **The star** at the hub is a compass's, each point split down its
    middle, one side lit, with a soft glow by night that falls to nothing
    inside its own quad. Planets show their day to it. Every falloff in the
    shaders is defined for every input (`ink.ts`): no `pow` of a value that
    may be negative, no `smoothstep` with its edges reversed, no branch that
    cuts a glow off, because a phone's driver draws each of those as a hard
    shape over the picture.
  - **Ticking.** Trains tick in eased steps with a little recoil
    (`trainClock`, `tickEase`), every wheel by its ratio; a balance swings a
    little off the tick; orbits and the globe turn on slowly. The clock is
    elapsed time, so where a wheel stands is the same at any frame rate. The
    eye drifts a few degrees round the instrument on two unrelated periods.
  - **The hand** (`handling.ts`, `stack.ts`). A stroke moves the bearing
    under it by the share that runs the way the caught point would go.
    Movement: brushing a wheel winds the spring, which pays out as ticks;
    the layers part about the pointer; a tap closes the watch, and it opens
    again. Orrery: pushing one planet turns the shaft, so all of them go, on
    or back, and the sheet runs with them, because the same shaft feeds it
    (`ephemeris.ts`). Planisphere: a drag turns the sky, stars lighting as
    they rise over the horizon; a tap brings the next sign round (30°).
    Armillary: brushing the globe turns it on its poles; its outline, the
    meridian, slides and settles back. Where rims cross, the nearer catches.
    The lamp and the eye lean to the pointer.
  - **The page.** A write, a move to another page or something noticed ticks
    the train a notch, runs the orbits on a little and brightens the star;
    the watch draws in a breath, and the ephemeris is marked on its middle
    line, the mark riding off with the sheet.
  - **A sky that lives** (`ambient`): rarely, each on a clock of its own, a
    shooting star, a constellation drawing itself star to star and fading, a
    light passing once along the lines.
  - **A frame's passes**: the page's slow fields (cloud, paper fibre)
    offscreen at half the CSS pixels, four times a second (`slowSky`); one
    MSAA scene pass (the solids, then the sky on a screen quad, `screenFill`,
    then lines and stars); the stage's bloom, a breath on a dark page and
    none on a light one; and its composite (feather, tone, dither). A slow
    frame gives up the sky's glints first.
- **Later.** A railway stop on a platform in still water, and great white
  rings standing about it (`later/`). One law holds: through a ring it is an
  hour later, and through two, two. Everything seen keeps the hour it is seen
  at: the sky, the light on the water, the train, who is on the bench. So an
  afternoon has tonight standing in it, and the line runs out through a dozen
  hours to the horizon.
  - **The law is one function** (`hourAt`, `air.ts`). It follows the line of
    sight from the eye to a point and adds an hour for each ring it goes
    through, or takes it back where it goes through from behind. Every part
    is painted at the hour that answers, and its reflection goes the way the
    light did: to the water, then on. A ring therefore needs no picture of
    its own, and rings through rings cost no more than one.
  - **A page's part of the day.** A light page has the afternoon, a dark one
    goes on from there, from sundown to the last train (`nowAt`, `plan.ts`).
    The clock has one even pace (`PACE`), which people walk at and trains run
    at as they do, so nothing is ever hurried. What ends a day is the law again:
    one great ring comes up the line, the other half of the day across, and
    passes over the eye. The next day has already begun inside it, so nothing
    cuts.
  - **The story is told once** (`clock.ts`), as data: who comes when, where
    they walk, when they sit and what they do with their hands. How long a
    walk takes is how far it is. Everything that moves by the hour asks
    there, so what a ring shows an hour on is what the picture comes to. She
    comes in the early afternoon with a case, sets it down and waits beside
    the cat. He comes off the train before five and she goes to meet him; they
    stand at the rail, sit as the sun goes down and take the last train home,
    he holding back at the door for her. A child with a balloon is everywhere
    till supper, and the stationmaster winds the clock, empties the post box
    and sees to the lamps.
  - **Somebody is nearly always seen twice.** The gate in the deck is an hour
    across, so whoever goes through it on the half hour and comes back an hour
    later is on both sides of it at once. The four of them go by turns, two
    against two. Before they go through they wave, and an hour on they wave
    back. `posture.test.ts` holds both.
    **Nobody and nothing comes or goes but by a way one can see**: on foot,
    through the door of a train, through a ring, or in somebody's hand.
  - **It is reckoned in numbers, once a frame** (`almanac.ts`), for each of
    the hours that can be seen at once: a dozen or so, before the keeper and
    past it. A shader finds which of them a point is seen at and looks up
    where the train is and how somebody holds themselves. None of it is
    worked out in a pixel.
  - **They walk as people do** (`posture.ts`). A foot comes down on its heel,
    rolls off over its ball and does not move between; the knees go where hip
    and ankle put them; the body rides over a straight leg and sways to it;
    hips and shoulders turn against each other, and the arms hang from
    those, late. They set off on a short step, bring their feet together
    where they stop, and lift them to turn on the spot. Each has a stride, a
    build and a drift of their own (`Gait`, `Build`), and no step is quite the
    next, so the two are never in step.
  - **The timetable** (`timetable.ts`) sends trains both ways: out of the rings
    and past the eye, from behind the eye into the rings, and two that stop.
    `timetable.test.ts` holds each to the speed of a train.
  - **What stands there is solid** (`mould.ts`, `solid.ts`). The station, the
    train and the line are moulded from slabs, rods and balls, painted by the
    one painter at the hour each point is seen at. Each face knows its edges,
    which turn over a little and take a rim, and a rod is never drawn thinner
    than a pixel.
  - **The four of them and the cat are moulded in Blender** (`folk.py`, which
    writes `folk.glb`), all but the cat hung on bones. `posture.ts` says where the joints are and
    `rig.ts` turns the bones there; what hands do is a table of arms (`DOING`);
    `rig.test.ts` holds the model's joints to
    the ones the posture counts on. What is loose on them, hair, the skirt of
    a coat, the end of a scarf and a balloon, is carried by the legs and the wind in the
    shader (`folk.ts`), and they are painted by the one painter like
    everything else (`figure.ts`). Each is drawn for every hour the deck can be seen at and
    shows only where that hour is, so somebody going through a ring is there
    as far as they have gone. Her case is one thing with them: in her hand, or
    standing where she put it down.
    To change their shape, change `folk.py`, run it as its head says and keep
    what it writes.
  - **Where two hours meet, a thing lets go** (`seam.ts`). A ring may stand
    across anything. Near its plane the deck's boards lift off one another,
    what else is solid comes apart in flakes lit at their edges by the hour
    they are bound for, and it is whole again a step to either side. Sparks
    rise where the ring goes through the deck. All of it is read from where
    the rings stand now, so it follows a ring that is turned.
  - **The train is drawn to go by an arm's length away** (`livery.ts`). Its
    glass mirrors the sky, the water and the rings as they slide past, each
    pane hung a little unlike the next, and behind it are only lamps, blinds
    and the glass of the far side: nobody is ever seen in there. What goes by
    too fast to be seen is drawn out along its way. Where a ring's edge cuts
    it, it shows an end of a car and not that it is hollow.
  - **The water** (`water.ts`) shows the scene as an eye under it sees it,
    drawn at about a third of the frame's pixels, then drawn out and broken by
    wavelets and rings of ripples. Toward the page it thins into ripples that
    are the page in the end.
  - **The hand.** Brushing a ring swings it, and it settles back. A press
    turns it right over, and the hours through it turn back while it does.
    The water rings where it is touched, and now and then on its own. A
    write, a move to another page or something noticed runs light out along
    the rings to the horizon.
  - **Knobs.** Hours through a ring (0 to 4, 1 by default; at 0 the rings are
    only rings), Ripples, Lamp light, **Pointer brush** (how hard the pointer
    swings a ring it passes and ripples the water; a press is the same at any
    setting) and Camera sway.
- **Down Is the Line.** A world that lies round one bright line
  (`down-line/`). One law holds: down is toward the line, from every side. So
  a street's far end hangs over its near one, towers stand out all round like
  the spokes of a wheel, a sea goes over its rim and falls in from all round
  at once, rain falls inward and lanterns rise outward. The line closes on
  itself: the far side is overhead, a year's ride off.
  - **Every place is told by the line** (`line.ts`): how far along it, how far
    round from up, and how far out. Nothing in the scene knows another up.
  - **The lands are laid out and modelled in Blender, by script**
    (`blender/`, which writes `line.glb`). `land.py` shapes the ground, its
    shores, terraces and peaks, and no land of it is round: each bulges, tapers
    and bends off into the haze. The land on the left is one
    long even run that comes in slantwise, so the sea at its end faces the eye,
    falling in from all round; `kit.py` models what stands on it, a house to
    a train's nose; `plan.py` says where each of some ten thousand copies
    stands; `span.py` builds the mast and the two railways. The model carries
    the ground as maps (height, colour, sky seen, lamplight) and each thing
    once, with its places. To change the world, change a script, run
    `export.py` as its head says and keep what it writes.
  - **A wall counts its windows** and the shader draws them (`stand.ts`), as
    fine as the frame can show, each with a light of its own at night.
  - **Light.** Surfaces take the open sky's coats (**Drawn three ways**). Over
    those the bare line throws its own gold on what stands near it, a town's
    lamps light its streets from before the sun is down, and one shadow
    picture of both lands follows the sun (`shade.ts`).
  - **Below is a sea of cloud** (`cloudSea`, `billows.ts`), part of the one
    sky: a second strip of billows under the horizon. Toward the page it is
    the page.
  - **The city is busy on every side.** Signs and tower tops are lit in
    colours, a great wheel turns by the bay, and balloons hang over the land
    with their silk away from the line, so under it they are upside down. At
    night searchlights feel about outward, drawn as the lighthouse's beams
    are (`shafts`, `aloft.ts`). A plane goes once round the land with its
    belly to the line (`flight.ts`), and its trail shows the way it went.
  - **The story.** Trains ride out across the gap, one line on the upper side
    and one on the under side. At dusk somebody sends a light the long way
    round to the far side, and it takes half the night to get there; before
    morning one comes back (`round.ts`).
  - **The line is a string** (`string.ts`). A pointer that crosses it, or a
    press, plucks it where it was touched, and it swings in its tones, the
    high ones gone first, sending a light both ways. At night a press on a
    town has somebody there let a lantern go. What is written here sends a
    light over to the far land; what comes from elsewhere comes from there.
  - **Knobs.** Rain, Lamp light, **Pointer brush** (how hard a pointer that
    crosses the line plucks it; a press is the same at any setting) and
    Camera sway.
- **Drawn three ways** (`open-sky/`). The three variants of Later and of Down Is
  the Line are each one world,
  lit once and drawn by three hands (`DRAWN_VARIANTS`, `HANDS`): **Painted**,
  **Cel** and **Pixel art**. A backdrop drawn by every hand declares them as
  its variants, so a load draws one and an owner may pin any.
  - **A hand says how a light ends** (`hand.ts`): turned softly or cut clean,
    a wash or steps of flat tone, a line round things, how much of a cloud's
    small shapes its light follows, a seam of colour where the light meets its
    shade, a sun with rays or a star of four points. It also mixes the day's
    inks: a cel draws its blues toward ultramarine and its warm ones toward
    rose, and sets lit and shade farther apart. Every light falls off through
    the hand, so no style has shaders of its own.
  - **The day is stated once** (`day.ts`): what colour the sky, the light and
    the clouds are at each key hour, and where the sun and the moon stand,
    baked into one small texture a shader reads at any hour.
  - **The clouds are drawn once and lit at any hour** (`cloudscape.ts`). Each
    billow goes into a strip round the sky as what it faces, how far off it
    is and how much of it there is, so a frame shades billow on billow with
    three reads.
  - **Coats of light** (`painter.ts`). A surface is its shade with the sky in
    it, the bounce, the key in two steps, the sky along its grazing edges, a
    cool rim away from the light, and toward it a rim in two bands, a thin
    one nearly white inside a softer, redder one. A low light's red goes
    last, so every edge of it passes through a richer colour than either
    side. On a band that bends along its length, as a ring does, the light
    turns slowly in every hand, or a clean cut would run across it.
  - **Pixel art is drawn live** (`pixels.ts`). The world is drawn small, one
    sample to a dot of whole device pixels, and each dot takes the nearest of
    56 colours chosen from the day's own inks and the few the day lacks. Dots
    take turns in Bayer's order only where a wash falls about evenly between
    two near colours, never at the edge of a thing. It moves fifteen times a
    second.
  - Reduced motion is one still: the variant drawn by the load's seed, the
    rest from the curated still's (**Variation**).
- **Disc field.** A vineyard lane painted in overlapping discs, the
  pointillist look of a painted wine estate (the owner's reference, and
  the pointillism lab it was worked out in): rows of vines converging down
  a peach dust path, great masses of leaves at the front, grapes and wild
  flowers tucked in, all dissolving into the page by its own spray
  (`disc-field/`). Each load lays the vineyard out anew (**Variation**).
  - **The picture is data** (`disc-field.ts`). Nothing is a mesh: the lane
    is a set of surfaces (clumps of leaves in rows, stems, grapes, blooms,
    the path and the lanes' grass), each sampled into points that carry
    their own colour, lit once at bake by a low sun and darkened toward
    each clump's foot. Colour comes from authored ramps, never from a lit
    material. The cloud is shuffled, so a frame over budget draws a fair
    prefix of it, never a corner of the lane.
  - **A disc is flat and hard-edged**: one instanced sprite per point, its
    edge antialiased by alpha to coverage over the scene pass's MSAA,
    never blurred; discs overlap by depth alone. Its size is a random draw
    (most small, a few large) times perspective, never under a device-pixel
    floor nor over a share of the frame's height.
  - **The silhouette** is a noise-warped ellipse about the hero. Inside it
    every disc stands; across its spray band discs drop out at random
    thresholds and shrink; past it a few specks are left, most of them
    about the painting's foot. The page itself takes a cream wash under the
    painting on a light page, after the plain ellipse, so no noise is read
    for every pixel of the frame.
  - **Framing**: the lane is seen through the stage's 40° camera and moved
    to the hero's anchor by a lens shift (the camera's view offset), so
    its size comes from the frame's height alone. Wide, a broad vignette
    right of the title, its spray reaching under it; in a panel, smaller
    and high at the right. Under the title's block (`textScrim`) discs are
    smaller and paler.
  - **Life**: the camera stands on a dolly that leans toward the pointer
    on a critically damped spring, so the near masses slide against the
    far rows; with no pointer it drifts on slow, unrelated swings. The
    leaves stir, each disc on its own slow motions; a write is a breath
    of wind through them, eased in and out. Reduced motion is one still.
  - **A frame's passes**: one MSAA scene pass (the page's wash on the
    background, then the discs, one instanced draw), and the stage's
    composite (feather, tone, dither, a little grain); no bloom.
- **Painted scenes keep their colour.** Toon sea, Silk and Disc field were drawn as
  high-key pictures, and the page must show them as drawn (Gradient orbs
  takes the frame and the fade too, with its own palette for each page):
  - a strength barely veils them (`sceneFrame`: 0.95, 0.98, 1), since a
    veil toward a light page is a wash;
  - they fade into the page in display values (`fadeSpace: "display"`), as
    a CSS mask over the page would: halfway to white in linear light reads
    nearly white;
  - a dark page grades them by ACES above the ground (`gpu/dark-grade.ts`),
    the contrast they were drawn under, while the ground meets the page to
    the level.
- **The head's rows paint above the frame.** The frame is absolute and
  reaches below the title, so every row of the head is positioned, the
  fields row too, or it paints under the scene.
- **The contract.** `@kb/backdrops-ui` runs the scene contract over every
  GPU scene, each on a dark page and a light one.

#### Backdrop Studio

The backdrops family's one view (`BackdropStudioView`, `backdrops.studio`),
where each backdrop is a scene of its own, as each of the lab's studies is
(The lab). It is every backdrop's, not the family's own: it lists what
`BackdropPoint` holds now, so a backdrop another family contributes is in
it as kb's own are, and a family switched off takes its backdrops out.

- **Routes.** `/backdrops` is the gallery, `/backdrops/<id>` one backdrop
  by its declared id (`matchStudio`, `studioPath`); a full-frame page. An
  id nothing contributes now says so.
- **The gallery** draws each backdrop with the card Settings draws
  (`BackdropCard`, Option previews): a still, mounted once it is on
  screen, under its name, its credit, its count of knobs, and whether it
  is the one the owner's pages show.
  - **From plugins.** Backdrops whose family is a repository extension
    (`extension.list`'s rows with an `origin`: own, linked or installed)
    are a section of their own below kb's, each card saying
    _from <extension>_; the scene's header says it too. The report is
    a reading that follows the server (`BrowserHost.serverReading`,
    [Delivery](#delivery)), so installing, trusting, switching or removing
    one is drawn, even when no plugin of the page moves.
  - **Refused.** A backdrop the page's check refused (Page-head
    backdrops → Read once, checked) is a card with no picture where its
    own would be: its name, its extension, and why, so one malformed
    backdrop is a warning on its own card only; its page says the same.
  - **Needing approval.** Each repository extension that has a page half
    and is not trusted is listed in that section as a card with no
    picture: its name, its source, and that kb runs none of its code until
    a person trusts it, so the backdrops it may bring are unknown, with
    the way to trust it (`kb ext trust <name>`, or Settings → Extensions).
    Trusting it loads it with no reload (DESIGN.md → Trust is read on
    every load), and its card gives way to its backdrops. A card shows its backdrop vivid,
    whatever the page's strength: the gallery shows what each one is, where
    Settings' card previews what its setting sets. On a dark page a card is
    exposed (`GalleryExposure`): what a backdrop lays over the card's ground
    counts four times over, so a wash or a dusk scene, made to sit quietly
    behind a page's text, reads as itself; a scene that paints its own
    ground is opaque and shows as it is. Pages never see it.
- **One backdrop** is its scene in the frame every head draws
  (`BackdropFrame`), under a thin header and the framing bar, so what the
  studio shows is what a head shows, and it is the only scene running: the
  gallery is not mounted under it.
  - The header: back to the gallery, its name and credit, a variant
    switcher (it pins the one shown; the studio opens on the variant a
    head would draw now), a strength preview (the studio's own, written
    nowhere), the perf readout, and **Use as my page backdrop**, which
    writes core's backdrop setting as Settings does.
  - The **knob panel** draws the backdrop's knobs and the shown variant's
    with the one knob control (`KnobControl`), each labelled and reached by
    keyboard, each with a reset to its default, and a reset for all. The
    controls share one column whatever a name's length: a name with no room
    is cut short, whole in its tooltip (a `fieldset`, in any panel, is no
    wider than the panel). A value is a setting on its holder's node
    (Knobs, above), written through the page's writes (`knobPropValue`, the
    inverse of reading it back): it reaches every head that shows it, and a
    control that moves continuously settles first, so a drag is one write
    and one undo.
    Leaving the studio writes what is still settling.
  - The **perf readout** is what the scene's own frame meter reported on
    its canvas (`readFrameMeter`: `data-gpu-ms`, else `data-frame-ms`;
    `data-quality`; `data-backend`), against the budget its contribution declares; a
    backdrop no host meters says so (GAP [[01M6RT9R6AXGVYZWCSTG26EET8]]).
    A scene over its budget is warned of in words, not in colour alone:
    _over budget_, and _over budget at its lowest quality_ once its meter
    has nothing left to step down.
  - **Framing.** The scene is laid out at its own size and scaled on
    screen (`framing.ts`), so at 1:1 a pixel of it is a pixel of a page
    and its meter measures what a page would pay. Its size is a
    preview: the **page head**'s strip (the studio's width at its
    presentation's height), the **full page** (the studio's viewport, as
    it opens), or an **aspect** of chosen proportions across the width.
    Its zoom is **Fit** (the whole scene, whatever the viewport's size,
    below the smallest step if that is what it takes; how it opens),
    **1:1**, or a step in or out, about the viewport's centre; a scene larger than the viewport is panned by dragging it,
    held so no edge comes inside, and **Reset** fits and centres it
    again. Choosing a preview fits it. The panels over the scene are
    never scaled, and a press on one is the panel's, not a pan.
  - **Interact.** The backdrop's interactions (Its interactions, above)
    are a panel over the scene, each its cue in words and its line. The
    **Interact** switch hands the scene the person's pointer: outside it
    the scene's pointer answers none, and dragging pans. It is one pointer
    source for the scene's life (`gatedPointer`), so switching restarts
    nothing set up around it. A scene whose runtime reads the mouse itself
    is held to that source too (Unicorn, `followPointer`). In it, each cue that is
    not the pointer can be tried: the studio stands in for the page's
    owner (`useStudioActivity`), so **Try** on a write or one of the
    page's events counts it once more in the activity the scene is
    handed, on typing plays a burst of keystrokes (editing, a write each,
    then a pause and no longer editing), and on another page hands it a
    page of its own, so a scene hears a move. The scene reads them as it
    reads a page's, so what it does here is what a page would make it do.
- **Reached** from a page head: a double-click on its backdrop offers
  _Open in Studio_ (Its actions, above), which opens the backdrop shown.
- **Lazy.** The page's module and everything under it load only when the
  studio is opened, and a scene's own code only when it is shown.

### Inks

Words and marks are drawn in one of four inks. Each is solid, and each is a
step quieter than the one before it. None is ever taken by the share
(`text-foreground/40`): how loud a share is depends on what lies under it.

| ink                  | for                                                                                                   |
| -------------------- | ----------------------------------------------------------------------------------------------------- |
| `--foreground`       | what is read first: a row's words, a title, a name, the option chosen                                 |
| `--muted-foreground` | second words: a field's value, an option not chosen, a line under a title                             |
| `--faint-foreground` | a label, a heading over a group, a hint, a count, a placeholder, an option that cannot be taken now   |
| `--mark-foreground`  | what is seen and not read: an icon at rest, a separator, a padlock, the dash of a field with no value |

- **The role picks the ink.** A design system says how loud each ink is, so
  a page keeps its order in every look. The least contrast each keeps is by
  the level of [text contrast](#text-contrast) a person chose, and it is held
  on every ground the ink is drawn on (_contrast_, under Design systems).
- **What a system says, and what the page draws in, have two names.** A
  system's sheet says its inks as `--ink-foreground`, `--ink-muted`,
  `--ink-faint` and `--ink-mark`, and nothing else reads those. The page
  draws in the four of the table, which layer 1 derives from them. The words
  of a card, a floating panel and the sidebar (`--card-foreground`,
  `--popover-foreground`, `--sidebar-foreground`) are `--foreground`, unless
  a system gives one of them its own, as YoRHa does its sidebar.
- **An icon that stands with its words takes their ink**: the caret beside a
  section's heading is as faint as the heading. An icon that stands alone,
  or leads words louder than itself, is a mark.
- **Pointing at a thing takes its ink up**, by one step at least: a mark and
  a hint to the muted ink, second words to the foreground.
- **A chip fades under the pointer**, the one thing that does. Its ink is its
  tag's, which has no step up, so the whole pill goes to 70%. The remove in it
  shows at 60% of what the pill does, and as much as the pill when it is
  pointed at. At rest a chip's ink
  is whole, its mark's too. While the pointer is on it, its name may stand
  under 4.5:1: the owner chose the fade over an edge drawn in the ink.
- **A control that cannot act now keeps its ink and fades whole**, to 40%, so
  it stands apart from the working one beside it. A quieter ink would say a
  quieter button. The amount is one utility's, worn under the condition that
  says so: `disabled:kb-idle`, or `has-disabled:kb-idle` on the box around a
  select. Several controls off for one reason are a `<fieldset disabled>`,
  which fades with its words, and nothing in it fades again. One that is only
  spent, with nothing to say until it is needed, hides and keeps its place
  (`disabled:invisible`). One that still takes a press, to say what it needs,
  does not fade, since a fade would take its focus ring with it. A picker's
  option that cannot be taken has words to read, its name and why, and is
  faint instead.

#### Text contrast

How far the words stand from the page is the person's: a setting of core's
node, `sys.f.text-contrast`, with three options, `soft`, `standard` and
`strong` (`sys.text-contrast.<level>`). Settings shows it under the theme. It
belongs to the knowledge base, as the theme does, not to the device.

One rule moves the four inks, and it is the same in every design system,
light and dark. `design-system.css` states it once, after layer 1: a block
per level, `[data-text-contrast="<level>"]`, mixes the ink the system says
with something else, in sRGB, by one amount per ink. So a new system has
the levels and says nothing about them, one that is dark on a light page
too: what `strong` mixes toward is worked out from the system's own ground.

| level      | mixes the inks toward                                                       | words | hints | marks |
| ---------- | --------------------------------------------------------------------------- | ----- | ----- | ----- |
| `soft`     | the page's ground, a mark the most and a row's words the least              | 4.5:1 | 3:1   | 2:1   |
| `standard` | nothing: the inks as the system says them                                   | 4.5:1 | 4.5:1 | 3:1   |
| `strong`   | black, or white on a dark ground (`--ink-limit`): a row's words all the way | 7:1   | 7:1   | 4.5:1 |

- **Words** are `--foreground` and `--muted-foreground`, **hints** are
  `--faint-foreground`, **marks** are `--mark-foreground`, and an icon in any
  of them. The least is held on every ground the ink is drawn on, tints
  included.
- **Soft goes under WCAG AA.** Its hints and labels keep 3:1 where AA asks
  4.5:1 of text this small, and its marks keep 2:1 where AA asks 3:1. They
  are seen, and a person chose them quiet. What a row says keeps AA.
- **The order stays.** At every level each ink is louder than the next, by
  1.2:1 or more.
- **What says something of its own keeps its colour**: a link, a warning, a
  filled button, a theme's own label ink, YoRHa's own sidebar words. A tag
  chip's ink is pulled toward the page's words, `--tag-ink-toward`. It
  follows them to `strong`, and at `soft` stays where the system says it,
  since its colour already spends what the pull would give away. So a chip
  keeps 4.5:1 at every level.
- **Unset follows the device**: `standard`, or `strong` while the device asks
  for more contrast (`prefers-contrast: more`, `moreContrast` in
  `prefs.store.ts`). A level a person chose holds whatever the device asks.
- **Forced colours win** ([Forced colours](#forced-colours)): every ink is
  the device's, and a level changes nothing.
- **What paints outside CSS follows it.** The level is part of the
  appearance's `key`, so a canvas in 2D and 3D, the picture taken of it, a
  graph's labels and a chart read the inks again. A mix computes to
  `color(srgb …)`, which `toRenderableColor` reads as it reads `oklch()`. A
  canvas exported as an SVG file carries the default system's inks at the
  standard level, whatever is chosen (GAP [[01M54QTGRJYJZ7W5SXDP4356QW]]).

### Type scale

One step per font size the UI sets. A step sets font-size only; leading stays
with the element (`leading-*`, or the `.kb-text` role's `--kb-text-leading`).

| step      |   px | typical use                                      |
| --------- | ---: | ------------------------------------------------ |
| `micro`   |    9 | count badges                                     |
| `caption` |   10 | mono ids, micro labels                           |
| `label`   |   11 | chrome labels, buttons, uppercase section labels |
| `tag`     | 11.5 | tag chips (`.kb-tag`)                            |
| `meta`    |   12 | secondary text, menu rows, toasts                |
| `ui`      |   13 | inputs, palette rows, breadcrumbs                |
| `note`    |   14 | empty-state notes                                |
| `body`    | 14.5 | node and field text (`.kb-text`)                 |
| `lead`    |   16 | lead paragraphs, sub-headings                    |
| `heading` |   18 | section headings                                 |
| `title`   |   20 | the zoomed-root and page titles                  |

- **The names are ordered roles, one size each,** like Apple's text styles
  (caption, footnote, body, title). They are not t-shirt sizes. Tailwind's
  `xs`/`sm` already mean 12px/14px with a paired line-height, and kb's steps
  sit between them (11, 11.5, 13, 14.5px), so reusing those names would make
  `text-sm` mean something other than what every Tailwind reader expects. Nor
  are they a pure semantic set: several roles share a size, and the scale
  maps each px to exactly one step. "Typical use" says where a step is used;
  it does not restrict it.
- **Body text is a step, not a variable beside the scale.** `.kb-text` and
  `--kb-text-line` read `--type-body`. The tag chip likewise reads
  `--type-tag`.
- **tailwind-merge learns the names** (`lib/cn.ts`, `TYPE_STEPS`). Without
  that it reads an unknown `text-<name>` as a colour, and
  `cn("text-label", "text-muted-foreground")` would drop the size.
  `lib/tokens.test.ts` fails if `TYPE_STEPS`, the bridge and the layer-1
  values ever list different names.

### Long text

A node's text wraps, all of it, wherever it is the content: a row, a field's
value, and the zoomed page's title, in view and in edit alike (`.kb-text-row`:
pre-wrap, and a word longer than its line breaks inside it).
A title is never cut short on the page it heads: the page is where a person
reads it whole, as Notion, Logseq, Workflowy and Tana all wrap a page
heading. Text clamps to one line with an ellipsis (`truncate`, or
`.kb-text-clamp`) only where room is the constraint and the text is a
pointer to somewhere else: breadcrumbs, sidebar entries, chips, picker
rows. A clamped label carries its full text in a `title` tooltip.
`outline-layout.e2e.ts` measures the title in a real engine at a desktop
and a phone width.

A field's value is content too, but a value is read beside its node, not
as the page. A value at rest shows at most six lines (`line-clamp-6`,
`useLongValue` in `field-value`): one that overflows them draws "Show
more" under it, which shows it whole and turns to "Show less". Whether it
overflows is measured on the drawn value, again when its text or width
changes. Reading it whole is the drawn value's passing state, written
nowhere, and is not editing it: editing shows the whole value, as it always
does. So a pasted log, or a canvas's document under Show properties,
stays a few lines in the outline until it is asked for.

### Markdown documents

A node a tag makes a markdown document (DESIGN.md → Data model → tag
behaviours, document) is read on its page as a document. Its text fills the
title's place (`EditableTitle`, outline-ui; core's read view the same),
drawn in blocks by `MdDocument` (`@kb/ui-sdk`: `md-blocks.ts` turns the
block grammar into the element tree inline markdown uses, `MdNode`, so a
reference, a link, inline code and media read as they do in a row). Its
first heading is the page's visible title; nothing is drawn above it, so
the title is never shown twice and the body is never cut short of it.

- **Blocks on the type scale.** `.kb-md-doc` and its classes in
  `tokens.css` (the role layer): `h1` at the title step, `h2` at heading,
  `h3` at lead, the rest at body; lists, quotes, rules and tables in the
  design system's border and ink. Fenced code, here as in a row, is
  verbatim in the mono face, scrolling sideways rather than wrapping, so
  an ASCII diagram keeps its columns; kb has no highlighter, so a fence's
  language is named in its corner (`data-lang`), not coloured. A
  paragraph's line breaks are soft, as in GFM. Frontmatter is folded metadata (`details`), muted and
  closed: there to read, never what the page leads with.
- **Safety is the inline grammar's.** Nothing is drawn but the grammar's
  elements, never raw HTML or `innerHTML`; a link is an anchor only where
  `isSafeHref` passes it, and an unsafe one stays text.
- **Read, then edit the text as written.** A click on a reference or link
  follows it, a click on the folded frontmatter opens it, and any other
  click opens the source, its caret at the start of the block clicked
  (`data-md-from`). The source is the node-text editor over the whole
  text, in the mono face so a table's pipes line up. In it Enter is a line
  break (the row's soft break) and ⌘/Ctrl+Enter or Escape ends the edit;
  leaving it unchanged writes nothing. A row that shows a document is a
  row: it draws the title at rest, as a title template's row does.

### Elevation

How far a surface floats above the page, lowest first. `--elevation-<level>`
in layer 1 is bridged as `shadow-<level>`, and Tailwind's `shadow-*` scale is
reset.

| level      | used by                                                              |
| ---------- | -------------------------------------------------------------------- |
| `edge`     | the active segment of a segmented control                            |
| `raised`   | canvas cards, ports and handles, a toggle's knob, small status chips |
| `lifted`   | toasts, the ref autocomplete dropdown                                |
| `floating` | floating toolbars and legends over a canvas, graph tooltips          |
| `overlay`  | popovers and pickers (the popover anatomy of DESIGN-RESKIN §1.5)     |
| `modal`    | the command palette                                                  |

The levels are ordered and name a height, not a component. A new surface
picks the level it floats at. It does not get a level named after itself.
`ELEVATIONS` in `lib/cn.ts` is held to the bridge the same way `TYPE_STEPS`
is.

A panel that floats is solid: `bg-popover`, over a page, a canvas, a graph
or a backdrop alike. Words are read against the ground the contrast guard
measured, and what is behind stays behind. Only a scrim lets the page
through, since it holds no words.

### Radius, borders, faces, colour

- **Radius** derives from one layer-1 value, `--radius` (the `md` step). The
  bridge computes `xs` (−4px), `sm` (−2px), `lg` (+4px), `xl` (+10px) and
  `2xl` (×2) from it, after resetting Tailwind's steps. Bare `rounded`
  (Tailwind's fixed 4px) is `rounded-xs`, and `.kb-md-media` applies the
  same step. `rounded-full` is a shape, not a step. Every corner is on a
  step: a canvas resize handle and the inline-code chip (`.kb-md-code`) are
  `xs`, and a segment inside a padded `md` track is `sm`, the track's radius
  less its padding, so the two curves stay concentric.
- **Borders.** `--border-width` is what a bare `border` and `divide-*`
  draw: the bridge maps it onto Tailwind's `--default-border-width`, so it
  is read, not merely declared (an earlier unread `--border-width` was
  deleted for exactly that reason). Explicit widths (`border-2`) stay
  Tailwind's.
- **Density** is one multiplier, `--density`. The bridge sets Tailwind's
  spacing unit to `0.25rem × --density`, so every `p-*`, `gap-*`, `w-*`
  and `inset-*` step scales with it, and `tokens.css` derives the outline
  row metrics (`--kb-row-h`, `--kb-indent`, 24px each at density 1) from it.
  Density 1 is Tailwind's own unit, so it reproduces the unscaled layout
  exactly.
- **Faces.** `--app-font` is the UI face, a design-system value like any
  other (Design systems, above).
  `--app-font-mono` sets ids, code and EDN (`font-mono`, `.kb-md-code`).
  `--app-font-graph` sets graph labels: `font-graph` in the DOM, and on
  canvas through `graphLabelFont()` (`lib/graph-label.ts`), because a canvas
  `font` string cannot hold a `var()`. No `font-family` outside layer 1 names
  a family.
- **Colour** is the oklch palette, bridged as `--color-*`. Two
  theme-independent tokens cover what used to be Tailwind's `black` and
  `white`: `scrim` (the dimming layer behind a modal) and `knob` (a toggle's
  knob). Canvas renderers read colour through `readTokenColor`
  (`lib/css-color.ts`). Each token's no-document fallback is a contract
  (`COLOR_TOKEN_FALLBACKS`, `@kb/contracts` `design-tokens.ts`), so a
  painter with no document, a server's included, reads the same value, and
  no component carries a colour literal. The lab's palette (`--lab-*`, Lab
  principles L1) is layer 1 too, read the same way by `lab/kit/palette.ts` through `@kb/scene`'s `palette.ts`.
- **Canvas renderers re-read on one signal.** A DOM utility follows a token
  change by itself; a renderer that copied a value out (a colour, the
  graph label face) does not. `useAppearance()` (the kit's, over the host's
  `appearance`, which `appearanceIn` in `stores/prefs.store.ts` answers)
  resolves everything that changes what the tokens hold, and its `key`
  changes exactly when that does. The graph page hands the key to every
  renderer (`appearanceKey`), and the lab's scene host re-reads the lab
  palette when the appearance changes. Nothing listens to the `.dark` class
  or a preference directly.
- **Canvas-drawn values are outside the Tailwind scale, on purpose.** What a
  renderer paints on canvas or WebGPU is not a class: the graph label sizes
  (11–12px in `sigma-labels.ts`, `cluster-hulls.ts`, `tree-graph.tsx`,
  `force3d-graph.tsx`) and the lab scenes' geometry, light and bloom
  values belong to their renderers. Their colours and faces still come from
  layer 1 (`readTokenColor`, `graphLabelFont()`). Their sizes are scene
  parameters, and no type step names them. The lab's DOM chrome (info card,
  curve panel, scene switcher) is ordinary UI and uses the scale.

### Focus

What holds the keyboard focus wears one ring: 2px of `--ring`, a pixel clear
of its box and cut to its corner. The page draws it on `:focus-visible`
(`kb-ring`, `index.css`), so every control has it and none draws its own.
`--ring` is the look's accent: the hue of `--primary` and at least half its
colour, so a selected row's ring and the tint inside it are one colour. It is
opaque and at least 3:1 on every ground a control stands on, in every design
system, light and dark. kb's own is a step quieter than its `--primary`, so a
row that is only selected does not shout. The contrast guard
(`lib/design-systems.test.ts`) measures both.

- **A box around the element that holds the focus** wears the same ring by
  the same name: `has-focus-visible:kb-ring`. A box that holds buttons too
  wears it for its text alone (`has-[textarea:focus-visible]:kb-ring`).
- **Where something cuts what stands outside a control** (a full-width row
  in a scroller, a control with its neighbour against it), the ring is drawn
  inside it: `-outline-offset-2`. In text held to some lines
  (`.kb-text-clamp`, `line-clamp-*`) every control's is (`tokens.css`). A
  scroller of controls too small for that, checkboxes say, keeps the ring's
  three pixels inside itself: `-m-0.75 p-0.75`.
- **What the focus scrolls into view brings its ring**: a focused control
  has a scroll margin past its ring.
- **Text being written shows its caret instead.** `outline-none` is for an
  editor that is its own surface: a row's text, a title, the box that heads
  a picker and takes the focus as it opens. A field of a form keeps the
  ring.

### Forced colours

A device can force its own palette on every page (Windows high contrast).
The browser then paints words, grounds and borders itself, and takes away
tints and shadows. `forced-colors.css` says, once for every component, what
only kb knows:

- **Every colour token is the device's.** So what the browser does not
  repaint, a graph, a chart or a canvas, reads its ink and its ground from the
  same palette (`readTokenColor`), and reads them again when a person turns
  it on or off (`useAppearance`).
- **What is chosen is filled as the device fills a selection.** The rule
  reads what an element says of itself: `aria-selected`, `aria-pressed`,
  `aria-checked`, or `aria-current`: on a link or a button whatever it says,
  and on anything that says `true`, the current one of a set (the row whose
  detail is shown). Its words and the marks inside it take the ink of that
  fill. A control that shows it is
  chosen says so in one of these, and draws nothing of its own for forced
  colours.
- **A colour that is data keeps its colour**: an empty box painted in place,
  such as a swatch, a legend's dot or a bullet, and a theme's sample, which
  shows that theme. So does a mark after a name (a link's, and that of a node in
  Trash), which is cut out of the name's own ink.

### Enforcement

Two questions, two mechanisms, one owner each.

**Policy — "don't bypass the tokens."** `design-tokens/no-raw-design-value`
(oxlint, `harness/lint/design-tokens/`, at `error`) reads every string a UI
module writes. It rejects the forms that do compile but skip the design
system:

- an arbitrary font size, in any data type Tailwind reads as a size (length,
  percentage, absolute-size, relative-size), untyped or typed, in `[…]` or
  `(…)` form, with or without a leading modifier: `text-[11px]`,
  `text-[large]/5`, `text-[length:11px]`, `text-(percentage:--x)`. An
  arbitrary colour (`text-[color:…]`, `text-(--x)`) is not a size and
  passes;
- an arbitrary shadow (`shadow-[…]`), and the shadow families the bridge
  does not own (`drop-shadow-*`, `inset-shadow-*`, `text-shadow-*`);
- an arbitrary radius (`rounded-[5px]`, `rounded-t-[2px]`);
- a Tailwind palette colour (`bg-amber-500`, `text-white`);
- a focus mark of a component's own: a ring, an outline, a border or a shadow
  under a focus variant (`focus-visible:ring-2`, `focus-within:border-primary`);
- a fade of a component's own for what cannot act: any opacity under a
  `disabled` condition (`disabled:opacity-50`, `has-disabled:opacity-50`);
- a see-through panel, a surface that words are read on (`bg-popover/95`,
  `bg-card/90`, `bg-sidebar/80`). The page's own ground may be a share: it is
  a scrim, and what is read stands on a panel over it;
- a see-through ink: words or a mark in a share of a colour, by name or by its
  variable (`text-foreground/40`, `fill-foreground/60`, `stroke-foreground/40`,
  `text-(--foreground)/40`), or in none of it (`text-transparent`). A ground,
  a border, an underline and a caret may be a share of one. So may a shape
  filled in any colour not named an ink, as the area under a line is
  (`fill-primary/15`). A hairline that is a stroke is `stroke-border`;
- in `components/`, and in a `.tsx` module of a family's browser half, a hex
  colour literal.

It runs in `bun run lint`. Test and tooling files are exempt — the one
override class in `.oxlintrc.json`: tests, render specs, the harness and the
runner configs, whose hex strings are tag-colour fixtures or rule cases, not
styling. Stories are not in it: a story is UI and is held to the tokens.

**Liveness — "this class emits CSS."** Resetting Tailwind's namespaces
leaves every default step (`text-sm`, `text-sm/6`, `shadow-xl`, bare
`rounded`, `rounded-3xl`) reading like a class while compiling to nothing.
`harness/tests/ui-utilities-live.test.ts` asks Tailwind itself. Its own
`Scanner` extracts the class candidates from each non-test UI module, with
comments blanked, and each candidate is compiled against stock Tailwind and
against `index.css`. A candidate that stock Tailwind turns into CSS and kb's
stylesheet does not is dead, and the test names its file and line.
Comparing against stock Tailwind is what separates a dead class from the
scanner's noise, which emits nothing under either. A fixture test pins the
comparison itself: `text-sm/6` is dead and `rounded-md` is not.
`NOT_CLASSES` exempts the few scanned occurrences that are not classes.
Today there are two, both the word `shadow`: tailwind-merge's theme key in
`lib/cn.ts`, and prose in the lab's Light study description. Each entry
exempts one occurrence, the candidate inside an exact snippet of its file,
so the same word written as a class elsewhere in that file is still checked.
An entry that no longer covers any occurrence fails as stale.

The lint rule does not ask the liveness question, and the harness does not
ask the policy one. Both run in `bun run verify`, so pre-commit and CI apply
them. They are two `#rule` nodes, "Design tokens: no bypass" (lint) and
"Design tokens: every class is live" (harness), each with its `#check`. A
rule's enforcement is derived from one shared check surface, so two
surfaces make two rules.

A sanctioned exception is the soft-rule mechanism for few sites (root
`CLAUDE.md` → Drift markers and gaps): a pinpoint
`oxlint-disable-next-line design-tokens/no-raw-design-value -- GAP [[id]]`
and a `#gap` node. No site uses it today: the last three, corners off the
radius scale, were put on steps (see Radius above), and the graph's
query-error chip reads the `warning` token. A stylesheet cannot carry a
lint disable, so a CSS site would carry a bare `GAP [[id]]` comment, which
the harness's gap-marker check resolves like any other.

### A dead token is a duplicate

`lib/tokens.test.ts` fails when a layer-1 property is read by nothing, which
is how `--border-width`, `--font-weight-emphasis` and the one-use radius
aliases were found and deleted. It also fails when the scale lists in
`lib/cn.ts`, the bridge and layer 1 disagree.

## Layout

```
./
  packages/app/server/src/index.ts              # stable facade (re-exports startUi / runUiCli / …)
  packages/app/server/src/
    server.ts                    # Bun.serve boundary + Effect Scope stop + fs-watch
    http.ts                      # Effect REST/API + asset GET + SPA fallback
    delivery.ts                  # 304 revalidation + the coding of every answer
    session.ts                   # Effect SubscriptionHub (WS protocol)
    assets.ts                    # Effect ui/dist static + .kb/assets
    saved-queries.ts             # Effect .kb/queries listing / virtual nodes
    paths.ts                     # KB_PKG_ROOT, UI_DIST
  packages/contract/contracts/src/protocol.ts        # WS/HTTP message types (zod) — shared contract
  ui/                            # Vite app (own package.json)
    src/{stores,components,ds}/ ...
    dist/                        # built assets, committed? → no: built on demand
```

`kb ui` with no `ui/dist`: auto-builds on first run and caches — the command
shells out to `bun install && bun run build` (`vp build`) in `ui/` when the
SPA is missing or **stale** (a source fingerprint written to
`ui/dist/.kb-build-hash` at build time vs the current sources; a rebuilt
install that touches lockfiles cannot loop). Fresh build = fast no-op.
`kb ui --dev`: spawns the Vite dev server (`vp dev` on 5173, `--dev-port` to
override) as a child of the kb backend and proxies `/api`, `/assets`, `/ws` to
it via `KB_UI_API_PORT`; the child is killed on SIGINT/SIGTERM and the backend
stops when the child exits. No new global deps.

## Milestones (max parallel)

Contract first, then two independent tracks, then join:

- **U0 (me, small)**: `packages/contract/contracts/src/protocol.ts` — zod types for HTTP/WS
  messages + written API contract in DESIGN-UI.md. Everything else codes
  against this.
- **U1 server (cursor)**: `kb ui` command — Bun.serve static+API, fs-watch,
  SubscriptionHub v1, tests via WS client. Depends on U0 only.
- **U2 frontend shell (cursor)**: Vite app, graph load → client index,
  read-only outline (fork nxus components), search, collapse/zoom. Talks to
  a mock server built from protocol.ts fixtures. Depends on U0 only. ∥ U1.
- **U3 editing (cursor)**: mutations pipeline (optimistic tx → action POST),
  props/tags editors, [[ref]] autocomplete, backlinks. After U2; runs ∥ U4.
- **U4 query page + live wiring (claude)**: datalog/saved-query page, WS
  client, tx-delta ingestion, persistence polish. After U1+U2; ∥ U3.
- **U5 (me)**: integrate on main, e2e smoke (playwright against `kb ui`),
  docs (AGENTS.md note), commit.

Cursor:claude stays ≈3:1. Same orchestration recipe as last wave
(explicit `cursor-agent --trust -f` terminals, inject, verify, review each
diff with cavecrew-reviewer, I fix and merge).

## MCP Apps backbone (this wave), apps later

New module `packages/application/operations/src/render.ts`: `render(queryRows, template, format: "html" | "md")`
— pure functions, no deps. Consumed by three surfaces from day 1:

1. md materializer (existing templates migrate onto it),
2. web UI's rendered-view panel (saved query → html block),
3. kb MCP registers `ui://kb/view/<name>` resources (MCP Apps extension
   shape); the `render_view` tool is the `render.view` registry action,
   projected like every other action.
   Later "apps" = new template + query pair, registered by name. On-the-fly
   generative UI (model writes the template at answer time) also lands on this
   API — the client just passes a template string instead of a name.

## Packaging ("app like other apps") and dist

Decision: **don't commit `ui/dist`** — built artifacts in git churn every
diff. Instead, two install shapes:

- Now: checkout-based (global `kb` wrapper already installed by HM); first
  `kb ui` run builds `ui/dist` into a gitignored dir, cached until sources
  change (source fingerprint vs `ui/dist/.kb-build-hash`). Fresh machine cost:
  one `vp build` (~seconds), automatic.
- Clean "like other apps" shape, when the tool stabilizes: a **nix package
  in `pkgs/`** (buildable derivation: bun deps pinned via lockfile hash, vp
  build in the sandbox, wrapper binary), installed from `home.packages` like
  chat2db/logseq-nightly. Then `rebuild` ships kb+UI as a versioned unit and
  no checkout is needed. Homebrew cask adds nothing over that for a personal
  tool. Backlogged as a kb todo, not in this wave.

## Workspace motion and exploration

`WorkspaceState` owns loading, empty and cannot-draw presentation across the
app. Its decorative node companion uses CSS shading and vector curves, stays
sharp at any pixel ratio, and performs one finite arrival and glance. Readiness never waits
for animation. Loading copy is a live status; decorative shapes are hidden from
assistive technology. `motion.css` owns these gestures and the shared palette /
toast entrance; the global reduced-motion rule applies to all of them. Editing
rows and text do not move.

`WorkspaceBoundary` unifies explicit data loading and lazy module loading.
Ready content fades in over 280ms using opacity only; it mounts and accepts input
immediately, with no minimum loading time. Ordinary data updates preserve the
mounted content and any active edit. The catalog includes a loading-to-ready
study to inspect this transition.

Explicit device-theme changes use a single browser View Transition around the
preference commit, so text, DOM surfaces, and canvas snapshots crossfade together.
The shared theme glyph turns between sun, moon, and system icons. Reduced motion
and browsers without the snapshot API apply the preference immediately. Rapid
choices supersede earlier pending transitions; boot and cross-tab synchronization
stay immediate.

The component catalog's `Workspace/WorkspaceState/Study` is the isolated motion
preview: replayable light/dark examples, with no workspace data access. This is
the first place to review visual experiments.

Proposed in-app playground: an ordinary canvas named Playground, reached through
existing canvas navigation (and existing pinning if desired). Contents remain
nodes and assets, with the same editing and deletion model as other canvases.
Future interactive 3D scenes need a reusable asset/view contract before adding a
renderer; a bespoke playground datastore or app-wide pet overlay is not part of
this direction. (Technique studies live in the lab — see The lab — and reach
working views only through its shared kit.) Three.js WebGPU/TSL and Blender glTF assets are candidates for
that renderer. TypeGPU requires a measured compute use case. Smooth silhouettes,
antialiasing, readable text, and no accidental polygon faceting are acceptance
criteria. See `docs/graph-audit-2026-09-06.md` at the repository root for the
graph interaction and rendering repair proposal.

Milestone direction (proposal): **a new bridge**. After a successful, deliberate
relationship creation joins two previously disconnected groups in the current
graph perspective, the new edge receives one short pulse and its endpoints
respond. This marks a structural event rather than guessing that more nodes or
completed tasks mean progress. All relation forms participate according to the
perspective's semantics. Loading, imports, filtering, failed writes, undo/redo,
and remote changes must not trigger a celebration. Keep it transient and local
to the relationship; do not add a parallel achievement datastore or a universal
task/streak model. Implementation is deferred until the shared relationship
creation path exposes the confirmed gesture and before/after graph consistently.

Art direction for future graph atmospheres (proposal): Observatory (nodes as
stars, relationships as constellations), Porcelain (smooth ceramic forms in
daylight), and Ink (precise points and fine lines). Atmosphere belongs to the
existing perspective as a relationship to an allowed-value node. A curated
shuffle may change this presentation without changing node identity, query,
semantic color mapping, selection, or camera. It must use the renderer's supported
settings contract and preserve readable labels, smooth silhouettes, and a clear
distinction between real graph elements and decoration. This is not implemented
by the current graph repair.

## Port

Fixed default `4321`, `--port` override, auto-open browser on start, bind
127.0.0.1 only. `--port 0` binds any free port: the server prints the URL it
bound, and `.kb/ui.json` records it, so a process that starts a server for
another root reads its address back from presence. **Portless later** (noted
as backlog): unix-domain-socket transport for local subscriber apps; the
browser still needs a TCP port, everything else can go UDS.

### Field-based graph perspectives (2026-09-07)

The graph-first product principle lives in
[AGENTS.md → Rule 1](AGENTS.md#rule-1--abstraction-before-addition).
A graph perspective is a view node whose view is a renderer (DESIGN.md →
Kinds, roles and options → View nodes): its `sys.f.view` names the renderer,
and its lens props are that renderer's params. Its query selects nodes; its
relationship sources select edges; its encodings map fields to label, color,
size/area and group. The graphs the page's picker and the sidebar's Graph
section list are a query over view nodes whose view is in the renderer family
(`familyViewNodesQuery`), not a tag. The UI edits the existing lens fields,
the renderer switch replaces the node's view, and “Save as new perspective”
creates a new view node, filed in the Views list, through the shared action
pipeline. It does not create a separate preset store. New source values
reference field nodes or the seeded source options. The ten sources are one
`sys.graph.sources` list that each source-selecting lens field narrows by
`kind` through a `targetQuery` (DESIGN.md → Kinds, roles and options).
Legacy string settings remain readable and existing values are not rewritten by
seeding. A pinned graph stays pinned: the node keeps its id, so its pin (a
reference to it) still resolves. Search, selection, legend dimming and camera position are transient.
Ontology membership remains a separate scope on the same projection.

Each renderer is a view in `ViewPoint` (UI points: routes and views →
Families of views). Its key, in `@kb/graph` (`views.ts`), owns its settings
(its `params`), its supported encodings and its interaction capabilities; the
graph plugin provides its component. The shared frame disables unsupported
camera operations with a reason, and the settings panel disables every
setting the renderer's params do not declare. A new renderer contributes a
view under such a key and draws the same extracted nodes and edges. The
stable source/renderer vocabulary lives in `@kb/model`; browser components never
reach into backend files through aliases.

Tree is a deterministic spanning projection of the chosen directed edges. Each
node occurs once, including in graphs with cycles or shared descendants; this
never changes the stored relationships. Collapse preserves scale and anchors
the clicked branch at its prior screen position. Treemap uses the selected group
and area encodings. Numeric fields sum finite values, clamped to zero; zero and
missing measures receive no area and are counted explicitly. Equal size shows
all nodes. Category and label fields use their displayed values, resolving node
references to human text. Legend toggles dim the chosen category; overlapping
search/filter/focus constraints preserve a readable minimum opacity.

Engine direction: retain Sigma/Graphology for 2D networks, d3-hierarchy for tree
and treemap, and three's WebGPU renderer on the scene kit, laid out by
d3-force-3d, for 3D (3d-force-graph was retired in wave 2026-09-24 g: its
WebGL renderer and composer could not take the kit's stage and post chain).
This change does not add another rendering dependency. [Cytoscape.js](https://js.cytoscape.org/) and
[AntV G6](https://github.com/antvis/G6/tree/v5) are viable graph-engine alternatives,
but adopting either would require a measured capability/performance advantage.
Borrow [G2's](https://github.com/antvis/G2/tree/v5) separation of data, transforms,
and encoding channels, and [Bloom perspectives](https://neo4j.com/docs/bloom-user-guide/current/bloom-perspectives/bloom-perspectives/)
as a product precedent for saved views of one graph.
[Neo4j NVL](https://neo4j.com/docs/nvl/current/) accepts node/relationship data
through adapters; using a Cypher ecosystem renderer would not require changing
kb's datastore or query model.

### Phone pairing deep link

A pairing link is `kb://pair?url=<encoded-origin>&code=<code>`,
reusing the Android app's existing `kb://` scheme (`apps/android/README.md` →
Pair a store; `DESIGN.md` → Phone app). `url` must be an `https://` origin
(`http://` is accepted only in debug builds, matching the app's network
security policy) with no path, query, fragment or userinfo, and `code` must be
a 32-character hex code from `capture.pairCode`. [Settings → Devices](#settings)
makes the link. Opening it prefills the
app's Stores pair form and never pairs silently: the person confirms with
**Pair**.
