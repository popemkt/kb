---
name: kb-extension-author
description: Use when building, changing or reviewing a kb extension — a repository extension in .kb/extensions, or a bundled family. States the rules that keep an extension's outliner clean and its refusals human: never re-render the outliner, tuck away what a person does not read (sys.f.show, machine child rows), refuse in words that name the extension and where to change it, and wait for kb's lock primitive instead of hand-rolling locks. Points at the authoring guide docs/extensions/README.md, its template, and the worked example, Kitty.
---

# kb extension author

An extension is a declaration (`defineExtension`) and one plugin per half,
written against the host's `kb-ext-sdk` (server) and `kb-ext-sdk/page` (page).
The authoring guide is `docs/extensions/README.md`; start from its template.
These rules keep an extension out of the way of the graph it extends.

## 1. Never re-render the outliner

**Why.** The outline owns a row — its bullet, chips, selection, caret, undo,
indent — and a second renderer beside it is two answers to "how is this node
drawn", drifting the moment the outline changes. kb draws nodes tagged
`#your-tag` as normal rows; leave them that way.

**Put rich UI elsewhere.**

- Your page: claim the tag in `tagDefaultViews`, so its node opens in your
  view.
- An `inline` view beside the outline: `provideView` from `kb-ext-sdk/page`.
- A dock: chrome, contributed to `DockPoint` from `kb-ext-sdk/page` —
  `ctx.contribute(DockPoint, { order, label, icon, Component })`
  (DESIGN-UI → Docks).
- A full-page view frames itself: `provideView` takes
  `frame: "scroll" | "fixed" | "full"` (default `"fixed"`) for how the pane
  frames it.

**`tagRowViews` shows the row's text, never a restyled row.** Use it only
when the row's text itself is the thing being shown: a `#callout` whose text
sits in a tinted box is the canonical case. The view at placement `row` is
handed the row's text and must draw it; while someone edits the row, kb draws
it (DESIGN-UI → Row views). Hiding the bullet, moving the chips or restyling
the whole row is re-rendering the outliner.

```ts
// Right: the row's text, set apart (kb-extensions → extensions/callout).
tagRowViews: { [CALLOUT]: CalloutView },

// Wrong: a view that draws the whole row to make it look important.
// That is the outline's row; rich UI belongs in your page or a dock.
```

## 2. Tuck away what a person does not read

**Why.** Where a field is drawn is its field node's to say: a field with no
`sys.f.show` is drawn as a row on every node (absent reads *always*), and
rows of ids, timestamps and audit fields bury the text a person reads. The
seed is where a family's show levels start — a level it changes later reaches
stores seeded earlier through the fill-absent pass. The same holds for rows
themselves: a machine row a person reads only when something is wrong must
not stand in the outline every time it opens.

**Bookkeeping fields: `sys.f.show`.** The five places and the one
vocabulary: `always`, `filled`, `hidden`, `tucked`, `never`
(`packages/domain/model/src/field-show.ts`; the option-node ids `sys.show.*`
in `packages/domain/model/src/model.ts`; the rule, DESIGN.md → Data model →
field display). Default each seeded field deliberately:

- what a person reads or edits on the node stays visible — `always`, or
  `filled` for a value a node of the kind may or may not carry (empty, it is
  a chip);
- `hidden` keeps the field as a chip in the node's one line of hidden
  fields: its name shows without a click, and there is no row;
- ids, timestamps and audit records a person reads only when something is
  wrong — machine and sync state — are `tucked`, behind the chips' "…", and
  stay columns of a table;
- `never` is for a node's structure (`sys.f.type`, `sys.f.fields`) and
  fields a surface of their own draws and writes, only: it drops a field
  from tables and view settings too, so nothing a person may need goes
  there.

A show a person chose is theirs: the seed never rewrites it. Show is the
seed's default, nothing more.

```ts
import { FIELD_SHOW_OPTION_IDS } from "kb-ext-sdk";

seed: (at) => [{
  id: "kitty.favorite",
  text: "favorite",
  props: {
    "sys.f.type": [{ t: "ref", v: "sys.field" }],
    "sys.f.fieldType": [{ t: "ref", v: "sys.ft.checkbox" }],
    // One press away while empty, a row once it is on — never a noise row.
    "sys.f.show": [{ t: "ref", v: FIELD_SHOW_OPTION_IDS.filled }],
  },
  children: [],
  createdAt: at,
  updatedAt: at,
}]
```

**Machine child rows: children, never top rows.** kb draws a node with
children collapsed by default — one press opens it — so shares, line items
and audit records are children of the node they belong to, tucked away until
someone asks. Never file them at the top level or under a row a person reads
every day. Any row that does show carries text a person reads: a row's
text is a label, never a raw id or a stored blob.

```ts
seed: (at) => [
  {
    // Box history hangs off Mittens, so her row starts closed around it.
    id: "kitty.mittens",
    text: "Mittens",
    children: ["kitty.box-42", "kitty.box-41"],
    props: {},
    createdAt: at,
    updatedAt: at,
  },
  {
    // A row a person opens only to audit; its text reads like a person.
    id: "kitty.box-42",
    text: "box 42 · 2026-12-10",
    props: {},
    children: [],
    createdAt: at,
    updatedAt: at,
  },
]
```

## 3. Guards refuse in human words

**Why.** A guard's `deny` is the message the person — or the agent acting for
them — actually reads. A refusal names the node it refused, the rule it broke,
and **your extension and where to change it**, so the person can act instead
of being told "no".

```ts
import { Effect, guardAction } from "kb-ext-sdk";

apply: (ctx) =>
  Effect.gen(function* () {
    // `guardAction` returns an Effect: it registers only when it runs.
    yield* guardAction(ctx, "every write", {
      commit: (call) =>
        Effect.sync(() => {
          const refusal = oneBoxRefusal(call.writes);
          return refusal === null
            ? { decision: "allow" }
            : { decision: "deny", rule: "kitty.one-box", message: refusal };
        }),
    }, "one-box");
  }),
// `oneBoxRefusal` answers like: “Mittens” holds two litter boxes, and a
// #kitty takes one. Remove one on its page, or change the limit in
// Settings → Kitty.
```

## 4. Locks

When an extension owns data that no constraint can validate — values that
mirror something outside kb (a synced id), or records kept exclusively
through its own actions (a ledger) — it protects them with a lock declared
in `defineExtension` and stored as ordinary nodes (the rule: DESIGN.md →
Data model → Locks; the authoring guide: docs/extensions/README.md →
Declaring locks):

```ts
locks: {
  expense: {
    keeps: ["node", "fields", "values"], // leave "children" out so a person can add notes under the row
    fields: ["sys.f.kitty.amount"],      // absent: "values" covers every field
    tags: ["sys.tag.kitty.expense"],     // own tags only: attaches sys.f.locks.tagged
    values: ["sys.f.kitty.externalId"],  // own fields only: attaches sys.f.locks.values
    edit: "edit",                        // local action id, invoked with { id } on edit gestures
  },
},
```

- A declared lock is a node `sys.lock.kitty.expense` under
  `sys.extension.kitty`; a single node is locked by writing `sys.f.locks`
  through `node.update` from inside the holder's own action.
- A write a lock keeps is admitted only inside the holder's own action
  calls — the sealed provenance a guard reads on `GuardCall` / `CommitCall`
  (`family`, `within`) — and refused for every other caller with the holder
  named.
- The owner's escape hatch: switching the extension off in Settings
  releases its locks, so a person can always reach their data.

## Worked example

Kitty, the shared-expenses extension
(https://github.com/popemkt/kb-extensions, `extensions/kitty`), is the
worked example of every rule here. Read it before writing a new extension.
