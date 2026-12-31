# Writing a kb extension: what it says about itself

This is the one home of kb's extension guidelines. It says what an
extension's manifest holds, what each field means, and what a marketplace
listing needs. The plugin standards (KB-10) extend this file; they do not
start a second one. How an extension is loaded, bundled and trusted is
[DESIGN.md → Core boundary & extensions](../../DESIGN.md#core-boundary--extensions).
The schema is `ExtensionManifestSchema` in
`packages/contract/contracts/src/extension-manifest.ts`.

Start from [the template](template/README.md).

## Where the manifest lives

An extension is a folder with its server entry `<name>.ts`, and its page
half `<name>.page.tsx` if it has one. The manifest is `<name>.manifest.json`
beside them:

```
extensions/hello/
  hello.ts
  hello.manifest.json
```

The manifest is data, not code:
- kb reads and validates it without running anything. So Settings and the
  review sheet show it _before_ a person trusts the extension.
- An install from GitHub carries it into the store along with the code.
- Its bytes are part of what a person trusts (the extension's digest). If
  you edit the manifest, the extension has to be reviewed again, just as
  when you edit its code.
- A declaration that says these things in code (`description`, `manifest`
  in `defineExtension`) is refused. The file is the only place they live.

A manifest is refused when:
- its manifest is not JSON;
- the manifest has a field the schema does not know;
- the manifest's page tier contradicts the files: a `drawing`, `scene` or
  `full` tier without a page half, or `none` or `data` with one.

[Capability admission](../../DESIGN.md#capability-admission) also checks its declared requirements before import.

It also reports a `<name>.manifest.json` with no `<name>.ts` beside it as a
failure.

kb's own built-in families declare the same shape in their declaration, and
kb's build fills in their author, repository and licence.

## Not declared is not "none"

Every field is optional, and leaving one out means **not declared**. That
is different from declaring nothing:

| Manifest says | Settings shows |
| --- | --- |
| no `network` key | Network: _not declared_ |
| `"network": { "hosts": [] }` | Network: no network access |
| `"network": { "hosts": ["api.github.com"] }` | Network: reaches api.github.com |

Declare an empty list when the answer is "none". A person reads _not
declared_ as "the author did not say", and should.

Descriptive reach fields are the author's word. kb shows them; it does not enforce them. A
trusted extension with a page half still has the page's full power until
the isolation tiers land (GAP `01M6WVFMGB5PP2AANF0E5R921V`), and the review
sheet says so beside it.

## Fields

| Field | Means | Example |
| --- | --- | --- |
| `description` | One line on what it adds, as a person would say it. Settings shows it under the name. | `"Adds one action, Say hello, that greets whoever you name."` |
| `author` | Who wrote it and answers for it: a person or an organisation. | `"popemkt"` |
| `homepage` | Where to read about it. An `https:` URL. | `"https://github.com/owner/repo/tree/main/extensions/hello"` |
| `repository` | Where its source lives. An `https:` URL. | `"https://github.com/owner/repo"` |
| `license` | An SPDX licence id. | `"MIT"`, `"Apache-2.0"` |
| `capabilities` | What it reaches beyond what kb gives every extension. See below. | |
| `replaces` | [Provider role claims](#replacing-provider-roles). | |
| `locks` | What the extension protects: its own tags (parts and optionally field values) and its own fields. See [Declaring locks](#declaring-locks). | `{ "tags": { "sys.tag.kitty.expense": { "parts": ["node", "fields"] } } }` |

kb works out two things itself, so a manifest never declares them:
- **origin**: built in, linked, the store's own folder, or installed;
- **source**: the marketplace, the GitHub path and the pinned commit.

## Capabilities

Each capability is one line on the review sheet and in the card's Details.

| Key | Shape | Declare | Reads as |
| --- | --- | --- | --- |
| `network` | `{ "hosts": string[] }` | Every host it calls, by name. | _reaches api.github.com_ |
| `storage` | `[{ "kind": "files" \| "database" \| "service", "what", "where" }]` | What it keeps outside kb's graph, and where. | _keeps its cache in its own files at ~/.cache/hello_ |
| `secrets` | `[{ "name", "why", "ref"? }]` | Each secret by the name it reads it under, why it needs it, and where the key lives (`ref`: `env:`, `keychain:`, `dotenv:` or `sealed:`). See [Reading a secret](#reading-a-secret). | _needs GITHUB_TOKEN (the environment variable GITHUB_TOKEN): to read private repositories_ |
| `data` | `{ "reads": string[], "writes": string[] }` | The kb data it reads and writes: tags, fields, node kinds, by name or id. | _reads #todo; writes status_ |
| `page` | `"none" \| "data" \| "drawing" \| "scene" \| "full"` | How much of the page its page half asks for. | _a canvas scene_ |
| `services` | `[{ "name", "what" }]` | What it runs in the background, without anyone asking. | _runs sync: pulls the calendar every 15 minutes_ |
| `approvals` | `string[]` | Its own actions that ask a person before they run. | _asks before hello.publish_ |

The page tiers come from the isolation research
([2026-11-08 §6](../research/2026-11-08-plugin-ui-isolation.md#6-recommendation-for-general-page-halves)):

| Tier | Means |
| --- | --- |
| `none` | It has no page half. |
| `data` | Declarations only: no code runs in the page. |
| `drawing` | It draws through kb's sandbox. |
| `scene` | A canvas scene, such as a backdrop. |
| `full` | Full page power: the page's DOM, storage and session. |

Declare the lowest tier the page half really needs. Today every page half
runs with `full` power whatever it declares (see above), so the tier is a
promise about what the code does, which a reviewer can check against it.

## What a marketplace listing needs

A listing needs:
- `description`, `author`, `license` and `repository`;
- **every** capability, declared, even when the answer is an empty list.

`homepage` is optional. `listingMissing` in the schema module is the one
statement of this list. Nothing checks a marketplace against it yet: that
check is KB-10's.

## Examples

An extension that calls one API with a token, and asks before it writes:

```json
{
  "description": "Files a GitHub issue from a node.",
  "author": "popemkt",
  "repository": "https://github.com/popemkt/kb-plugins-sample",
  "license": "MIT",
  "capabilities": {
    "network": { "hosts": ["api.github.com"] },
    "storage": [],
    "secrets": [{ "name": "GITHUB_TOKEN", "why": "to open issues as you", "ref": "env:GITHUB_TOKEN" }],
    "data": { "reads": ["#todo"], "writes": ["issue"] },
    "page": "none",
    "services": [],
    "approvals": ["github-issue.file"]
  }
}
```

A backdrop, which is a page half and nothing else:

```json
{
  "description": "A slow tide behind the page head.",
  "author": "popemkt",
  "repository": "https://github.com/popemkt/kb-plugins-sample",
  "license": "MIT",
  "capabilities": {
    "network": { "hosts": [] },
    "storage": [],
    "secrets": [],
    "data": { "reads": [], "writes": [] },
    "page": "scene",
    "services": [],
    "approvals": []
  }
}
```

## Replacing provider roles

`replaces` is an optional manifest array. Each entry names a `role` and a
nonempty `why`, and may set a finite numeric `priority`. The [provider role contract](../../DESIGN.md#provider-roles)
owns admission, approval, election and recovery.

```json
{
  "replaces": [{"role": "ui.field-editor", "priority": 50, "why": "One-line field rows"}],
  "capabilities": {"page": "full"}
}
```

Put the claim in `<name>.manifest.json`, which kb reads before importing code;
it is not a property of the code's `declaration` export. A field-row provider
imports `provideFieldEditor` from `kb-ext-sdk/page` and calls it with its plugin
context and a React component. Its `FieldRowProps` carry the row's values, type
and writeability. Its `parse` callback uses kb's field-value parser; `update`
and `remove` use the host's normal checked write path. Reference values are
node ids; providers may resolve or edit them as their interface requires. The component runs with full page power.

Where the page opens is the `ui.landing` role. A page half that claims it
imports `provideLanding` from `kb-ext-sdk/page` and calls it with its plugin
context and an async function answering a node id, or null to stay home.
The page asks the elected provider once per load, only when the address
names no place, and draws nothing until it answers, so the page opens
straight on that node. It waits about 4 s at most: a rejection, or no
answer by then, keeps the page home with a "Stayed home: …" toast.

```ts
// .kb/extensions/inbox.page.tsx, whose manifest claims
// {"role": "ui.landing", "why": "Open on the inbox"}
export default definePlugin({
  name: "inbox",
  apply: (ctx) => provideLanding(ctx, async () => "ext.inbox.inbox"),
});
```

## Reacting to commits

Use `onCommit` from `kb-ext-sdk` in the server plugin's `apply`. The
[transaction reaction contract](../../DESIGN.md#transaction-reactions) owns
delivery, matching, budgets and authority. For example:

```ts
onCommit(ctx, { tagged: ["ext.inbox-router.inbox-tag"] },
  Effect.fn("inbox-router.route")(function* (change, kb) {
    for (const { after } of change.writes) {
      if (after === undefined) continue;
      const receipt = yield* kb.invoke("node.update", {
        id: after.id, parent: "ext.inbox-router.inbox",
      });
      if (receipt.status === "failed") return yield* Effect.die(new Error(receipt.message));
    }
  }), "route");
```

`TxChange.tx` carries transaction metadata; `writes` carries matching frozen
before/after nodes. `ReactionHost.invoke` returns an action receipt, so a
reaction decides how to handle a refused checked call. See
[inbox-router](https://github.com/popemkt/kb-extensions/tree/main/samples/inbox-router)
for a complete extension, including its seed nodes and manifest.

## Calling actions from an action

An action's `effect` calls another action with `invokeAction` from
`kb-ext-sdk`. The call is made inside the one that runs: as its caller,
within its action's mode, so a read action reaches only reads, and an
action that needs approval has it only when the running call does. It
answers a receipt; a refusal is a failed receipt, never an error. A
Promise `handler` cannot use it, and neither can code outside a running
call: `apply` and a channel have no call, and a reaction has `kb.invoke`
(above).

A guard or interceptor that decides about a call may use it too, but
only to read: the call it decides about is not yet allowed, and its
commit guards run while it commits, so a write from either is refused as
`forbidden`. A write made from an `effect` commits as its own transaction
at once; it is not undone if the running action fails afterwards.

Some actions exist only where a host offers them. `ext.agent.complete`,
for one, is `kb ui`'s while the agent is on; the CLI and `kb mcp` have
none, and a call to it fails by name (`unknown_action`). Ask
`actionAvailable` first and fall back:

```ts
import { Effect, actionAvailable, invokeAction } from "kb-ext-sdk";

// In apply, where `ctx` is the plugin's own context:
effect: (input: { readonly text: string }) =>
  Effect.gen(function* () {
    if (!(yield* actionAvailable("ext.agent.complete"))) return draftByRules(input.text);
    const receipt = yield* invokeAction("ext.agent.complete", { message: input.text });
    return receipt.status === "succeeded" ? fromModel(receipt.output) : draftByRules(input.text);
  }),
```

An action is available to a call when this host offers it, the call's
scope reaches it (a write is not available to a read action, or to a
guard), its declaration admits the caller, and no guard denies it: what
`kb.manifest` lists for that caller. An available action may still refuse the call (a
guard that asks needs a person's approval).

## Reading a secret

The server half reads a key with `readSecret(ctx, name)`, `ctx` being its
plugin's own context from `apply`, inside a call: an action's `effect` or a
reaction. `apply` itself and a channel read no keys. kb reads exactly the
reference the manifest declares for `name`, and nothing else:

```json
"secrets": [{ "name": "fx", "why": "to fetch exchange rates", "ref": "keychain:kb/ledger-fx" }]
```

```ts
effect: ({ from, to }: { readonly from: string; readonly to: string }) =>
  Effect.gen(function* () {
    // A key that cannot be read fails the action (`not_found`), naming the reference, never a value.
    const key = yield* readSecret(ctx, "fx");
    return yield* fetchRate(key, from, to);
  }),
```

To fall back instead of failing, catch the `SecretError`:
`readSecret(ctx, "fx").pipe(Effect.orElseSucceed(() => null))`.

- The reference is part of the manifest, so it is part of what a person
  trusts. Changing it is new code to trust again.
- A name the manifest does not declare, one declared without a `ref`, or a
  manifest with no `secrets` at all is refused.
- Keys are read on the server only. The page half reads none.
- The person puts the key where the reference points: `env:NAME` in the
  environment of the process that runs kb, `keychain:<service>[/<account>]`
  in the platform keychain, `sealed:<name>` in kb's sealed store, or
  `dotenv:/absolute/path#KEY`.

## Reading the graph and calling actions from the page

A page half (a view, a dock, a route) reads the store the page runs on and
calls actions through `kb-ext-sdk/page`:

| Value | What it does |
| --- | --- |
| `useNode(id)` | The node `id`, live: its text, parent, children, tag ids and field values by field id. |
| `useQuery(edn)` | The rows a Datalog query answers, live. Name nodes by id in it, never by text. |
| `NodeTags` | `<NodeTags nodeId={id} />` — draws the node's own tags with kb's shared tag pill (click, Shift/⌘-click, keyboard, and kb-gated removal). Takes only `nodeId`. |
| `invokeAction(id, input)` | A call through the page's one invoke path, as the person, under every guard. Answers its receipt. |
| `useActionAvailable(id)` | Whether the action is available to the person's calls; `null` until a server has answered. |

```tsx
import { invokeAction, useActionAvailable, useNode, useQuery } from "kb-ext-sdk/page";

const GROUPS =
  '[:find ?id :where [?t :node/id "ext.ledger.group"] [?n :f/sys.f.type ?t] [?n :node/id ?id]]';

function Ledger() {
  const trip = useNode("ext.ledger.trip");
  const { rows } = useQuery(GROUPS);
  const ai = useActionAvailable("ext.agent.complete");
  const draft = () => invokeAction("ext.ledger.draft", { text: "pizza 30" });
  return <button onClick={() => void draft()}>{trip?.text} · {rows?.length ?? 0} · {ai ? "AI on" : "AI off"}</button>;
}
```

To leave an [outline row part](../../DESIGN-UI.md#outline-editor-i1) out
of the **…** count, return `null`, an empty `span` or `div`, or an element
with the `hidden` attribute. CSS alone can leave the part in the count.

## Seeding tags, fields and settings

A repository extension seeds its own nodes the way a bundled family does:
its declaration's `seed` returns them under frozen ids, and the root's fold
folds them in once a person has trusted the extension (DESIGN.md →
Extension families). A field whose `sys.f.configures` names its node,
`sys.extension.<name>`, is one of its settings. Until it is trusted, only
its own node is seeded.

## Declaring locks

When an extension owns data that should only change through its own actions
(synced external ids, ledger records), declare what it protects in its
manifest, `<name>.manifest.json`, beside its entry (<name>.ts). The manifest
is data: kb reads it before it trusts or runs any of the extension's code, and
refuses ids outside the extension's namespace.

```json
{
  "description": "Tracks expenses only through its own actions.",
  "author": "popemkt",
  "license": "MIT",
  "repository": "https://github.com/popemkt/kitty",
  "locks": {
    "tags": {
      "sys.tag.kitty.expense": {
        "parts": ["node", "fields", "values"],
        "fields": ["sys.f.kitty.amount"],
        "edit": "edit"
      }
    },
    "fields": {
      "sys.f.kitty.externalId": { "edit": "setExternal" }
    }
  }
}
```

- `tags` names the extension's own tags and which **parts** of every node of
  that tag are kept (`node`, `children`, `fields`, `values`; extending tags
  inherit them). `fields` inside a tag entry scopes `values` to those field
  ids; absent means every field's values. `fields` at the top level names the
  extension's own fields, whose value is kept on every node.
- `edit` is a local action id (`edit` means `ext.kitty.edit`), invoked with
  `{ id }` when a person chooses to edit a locked row, field or value.
- `adopt` (optional, on `locks`) is a local read action id (`adopt` means
  `ext.kitty.adopt`), invoked in read scope with `{ holder, releasedAt,
  changed, added, gone }` when a person previews taking released data back;
  it answers `{ problems: [{ id, message }] }` and never writes.
- Ids must be in your namespace: `<name>.…`, or `sys.tag.<name>[.…]` for tags
  and `sys.f.<name>[.…]` for fields. A manifest naming another namespace is
  refused when kb reads the manifest, before any code runs.
- There is no `locks` field in `defineExtension`: locks are declared in the
  manifest file. A declaration that keeps `locks` in code is refused.
- When kb opens a store with the extension installed, the host writes the
  manifest's declaration as one record on the extension's own node
  (`sys.f.extension.locks`). Every surface — the commit gate, the page's copy
  of the store, the direct client, the CLI — reads that record; nobody loads
  the extension or asks `kb.manifest` to learn about a lock. A manifest read
  on open only adds protection, even while untrusted or when code fails to
  bundle: what the store already holds stays protected when the extension is
  uninstalled or its manifest narrows or drops `locks`, and `kb ext list` shows retained rules and
  the release step (`kb ext release <name> --dropped` or
  `kb ext release <name>`).
- To lock or unlock a single node from an extension's own action, call the
  core actions (`invokeAction("node.lock", { id, parts?, fields?, edit? })`
  and `invokeAction("node.unlock", { id })`). The holder is never an input:
  the host stamps your family; you may lock only a node that is not a
  `sys.*` system node and that no other holder holds. Writing `sys.f.lock`,
  `sys.f.extension.locks`, or `sys.f.extension.lockRelease` directly is
  refused at the gate, `--force` included.
- A person can lock any of their nodes by hand (`kb lock <id>`, `kb unlock
  <id>`, with `--part` and `--field` options; whole means all four parts).
  Their lock is held by `"people"`, stops the person too until unlocked, and
  any person may release it. An extension, script or reaction never releases
  a lock it does not hold; an agent needs a person's approval through kb's
  existing approval path for locking and unlocking.
- Writes covered by a lock succeed only inside the holder's own actions
  (including nested `invokeAction` calls), its own migrations, and the host's
  session-open reconcile. A lock holder's data changes only through its
  actions; reactions run outside any action call and must go through one of
  the family's own actions to write locked data.
- Switching an extension off (`extension.switch` / Settings) or uninstalling
  it leaves its data protected by default; turning it back on works as before.
  A person releases an extension's data deliberately (`kb ext release <name>`
  or `lock.release`), or narrows dropped manifest locks with `--dropped`.
  Released data stays free even after turning the extension back on,
  reinstalling, or updating, until the person takes it back (`kb ext adopt
  <name>` or `lock.adopt`).
- Page views contributed with `provideView` from `kb-ext-sdk/page` may pass
  `frame: "scroll" | "fixed" | "full"` (default `"fixed"`) to control how the
  pane frames the full-page view.

## Declared capability requirements

`uses` lists named points reached through `ctx.point`, with the kernel of
the half that needs each one. The host binds those requirements; the entry
does not need a second `uses` list. For example, a server contributor to
quotes' installed point declares:

```json
{ "uses": [{ "point": "ext.quotes.sources", "kernel": "registry" }] }
```

A page contributor names `"kernel": "page"`. Static SDK keys such as
`ViewPoint` are used directly, without this named-point dependency.
An extension that declares a point says what it is for in its spec, and marks
where it draws the contributions, so the atlas shows it beside kb's own:

```tsx
const beside = yield* ctx.declare("beside", {
  cardinality: "list",
  combine: "all, in the order they load",
  kernel: "page",
  tier: "T3",
  about: {
    title: "Beside a recipe",
    noun: "panels",
    summary: "Add a panel next to the steps of the recipe being read.",
  },
});
// in the component that draws them, with pointMark from kb-ext-sdk/page:
<aside {...pointMark(beside)}>…</aside>;
```

The [admission contract](../../DESIGN.md#capability-admission) states when a
requirement is refused and when its absent owner remains a waiting dependency.

`reacts` lists the `TxMatch` data its `onCommit` callbacks use. Keep the match
in one place: an extension can import its own JSON manifest and pass a
match from `manifest.reacts` to `onCommit`. An empty object observes every
local node write; an empty list declares no reactions. For example:

```json
{ "reacts": [{ "tagged": ["ext.inbox-router.inbox-tag"] }] }
```

The [reaction contract](../../DESIGN.md#transaction-reactions) owns delivery
and matching. Existing code-only requirements remain supported; a manifest
field left out remains undeclared, while an empty list declares none.

## Notifications

Declare `{"point":"kb.notifications","kernel":"registry"}` in manifest
`uses`. Import `NotificationPoint` from `kb-ext-sdk` and contribute a
reader in the server plugin's apply function. For example, given a numeric
field storing the instant a run failed in Unix milliseconds, this returns
one item per failed run.

```ts
yield* ctx.contribute(NotificationPoint, {
  id: "failures",
  value(nodes, { from, to }) {
    return Array.from(nodes.values()).flatMap(node => {
      const value = node.props["ext.example.failedAt"]?.[0]
      if (value?.t !== "num" || value.v < from || value.v >= to) return []
      return [{ key: node.id, node: node.id, title: node.text, at: value.v }]
    })
  },
})
```

Use a stable key within the contribution. Every paired device can see the
title. See [the window and delivery contract](../../DESIGN.md#notifications).

To supply [optional push](../../DESIGN.md#optional-push), claim
`notifications.push` under [provider replacements](#replacing-provider-roles).
Use `ctx.provide(NotificationPushService, provider)` with the key from
`kb-ext-sdk`. A provider answers for one root with an Effect yielding
`undefined` when unconfigured, or a `PushTransport`. Its `subscribe` accepts
only destinations on the configured service and replaces that device's
previous destination. Its `wake` signals only the listed devices. Keep
destinations private, treat a bad destination independently and send no
content. The current Android connector supplies ntfy UnifiedPush URLs.
