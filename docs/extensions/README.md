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

## Seeding tags, fields and settings

A repository extension seeds its own nodes the way a bundled family does:
its declaration's `seed` returns them under frozen ids, and the root's fold
folds them in once a person has trusted the extension (DESIGN.md →
Extension families). A field whose `sys.f.configures` names its node,
`sys.extension.<name>`, is one of its settings. Until it is trusted, only
its own node is seeded.

### Keep the outliner clean

The outline draws every node's rows, and a family's seed decides how its own
rows start out. These rules keep them clean; the
[kb-extension-author skill](../../skills/kb-extension-author/SKILL.md) states
them for an agent.

- **Every seeded field says where it is drawn** — `sys.f.show`, one of
  `sys.show.always` · `sys.show.filled` · `sys.show.hidden` · `sys.show.tucked`
  · `sys.show.never` (the rule: [DESIGN.md → Data model → field
  display](../../DESIGN.md#data-model--everything-is-a-node)). What a person
  reads or edits stays visible — `always`, or `filled` for a value a node of
  the kind may or may not carry, empty shown as a chip; `hidden` shows a chip
  in the node's one line of hidden fields. Ids, timestamps and audit records
  a person reads only when something is wrong are `tucked`, behind the chips'
  "…"; `never` is for a node's structure and fields a surface of their own
  draws, only. A show a person chose is theirs: the seed never rewrites it.

  ```ts
  import { FIELD_SHOW_OPTION_IDS } from "kb-ext-sdk";

  seed: (at) => [{
    id: "kitty.favorite",
    text: "favorite",
    props: {
      "sys.f.type": [{ t: "ref", v: "sys.field" }],
      "sys.f.fieldType": [{ t: "ref", v: "sys.ft.checkbox" }],
      "sys.f.show": [{ t: "ref", v: FIELD_SHOW_OPTION_IDS.filled }],
    },
    children: [],
    createdAt: at,
    updatedAt: at,
  }]
  ```

- **Never re-render the outliner.** kb draws `#your-tag` rows as normal rows.
  Rich UI goes in your page (`tagDefaultViews`), a dock, or an `inline` view.
  `tagRowViews` draws the row's text itself — a `#callout` whose text sits in
  a tinted box — never a restyle of the whole row.

- **Tuck away what a person does not read.** Beyond the fields above: machine
  child rows — shares, line items, audit records — are children of the node
  they belong to, which the outline draws collapsed by default (a node with
  children starts closed, one press opens it), never top-level rows to scroll
  past. Any row that does show carries text a person reads, never a raw id or
  a stored blob.

>>>>>>> 07265a689 (Teach extension authors the outliner rules and serve the show vocabulary)

## Declaring locks

When an extension owns data that should only change through its own actions
(synced external ids, ledger records), declare locks in `defineExtension`:

```ts
export const declaration = defineExtension({
  name: "kitty",
  label: "Kitty",
  seed: (at) => [/* own tags and fields */],
  locks: {
    expense: {
      keeps: ["node", "fields", "values"], // omit "children" so people can add notes underneath
      fields: ["sys.f.kitty.amount"],      // optional; absent locks every field's values
      tags: ["sys.tag.kitty.expense"],     // attaches sys.f.locks.tagged on own tags
      edit: "edit",                        // local action id -> ext.kitty.edit invoked with { id }
    },
    externalId: {
      keeps: ["values"],
      values: ["sys.f.kitty.externalId"],  // attaches sys.f.locks.values on own fields (every node)
    },
  },
});
```

- Each declared lock seeds `sys.lock.<name>.<lock>` under `sys.extension.<name>`,
  held by that extension node. A family may only attach `tags` and `values`
  locks to tags and fields it seeds itself, and `fields` must name known
  seeded field definitions.
- Upgrading a declaration's `keeps`, `fields`, or `edit`, or adding new
  `tags` / `values` attachments on seeded tags or fields, propagates
  automatically to existing stores on the next open (`ensureSystemSeed`,
  keeping person-edited labels; manual `--force` edits to those four
  policy fields revert on the next open while the family is installed).
  Removing a lock or detaching an existing lock attachment from a seeded
  tag or field is done through an explicit family migration
  (`MigrationPoint`, which holds its own locks) or `SeedRetirement`.
- Writes covered by a lock succeed only inside the holder's own actions,
  including nested `invokeAction` calls (checked via the sealed
  `RunningCall.within` / `family` stack, also exposed read-only on
  `GuardCall` and `CommitCall`), and inside the holder's own migrations.
  Reactions run outside any action call and must go through one of the
  family's own actions to write locked data.
- To lock or unlock a single node from an action, write `sys.f.locks` via
  `invokeAction("node.update", { id, setProps: [{ field: "sys.f.locks", value: { t: "ref", v: "sys.lock.<name>.<lock>" } }] })`
  (or `unsetProps` to release it). Attaching and detaching are holder-only;
  extensions, reactions, and migrations may attach `sys.f.locks.tagged` /
  `sys.f.locks.values` only to nodes they own, and `sys.f.locks` cannot
  target another family's `sys.*` node or a node already locked by another
  holder.
- Switching an extension off (`extension.switch` / Settings) releases its
  locks so the owner can always reach their data; switching it back on
  re-engages them. Extensions, reactions, and migrations cannot switch
  any extension, delete another family's lock-carrying tag/field nodes,
  or alter another family's lock nodes (even with `force`).
- Page views contributed with `provideView` from `kb-ext-sdk/page` may pass
  `frame: "scroll" | "fixed" | "full"` (default `"fixed"`) to control how
  the pane frames the full-page view.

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
