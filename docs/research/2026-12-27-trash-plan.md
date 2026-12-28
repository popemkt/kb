# Trash in kb: the plan

Status: **being built, one phase per pull request.** Nothing in it waits for
the owner: the five questions it raised are answered in section 15.

Read against the code at `2909c0e1` (2026-12-27). It replaces the parts of
[the November design](2026-11-17-safe-deletion.md) it differs from; section 13
lists each difference. The owner's four decisions of 2026-12-27 are taken as
given. Sizes are S, M and L, by the amount of code and tests.

Corrected the same day after two reviews. What was run, and what was only
read, is in section 14; what the owner decided since is in section 15;
what of the reviews was not taken, and why, is in section 16.

---

## 1. The model

**Trash is a node. Deleting a node moves it, with everything under it, into
that node. Deleting for good is a second act, on a node that is already in
Trash.**

- `sys.trash` is a node named "Trash" that core seeds at the top level. Its
  children are the things that were deleted, newest first.
- A node is **in Trash** when `sys.trash` is above it. That is worked out,
  never stored: one function answers it, by walking up the tree.
- Everything keeps its id, text, fields, tags and children. So every
  reference to it still resolves, a trashed tag still types its members, and a
  trashed field still reads its values.
- **Trash changes what is shown, never what is meant.** Lists, search,
  queries that a view shows and pickers leave trashed nodes out. Looking a
  node up by its id always finds it.
- A node that keeps nothing (an empty row nobody refers to) is not worth
  keeping. Deleting it removes it at once, as today.
- **A place kb chooses is never in Trash.** Where a note goes that names no
  place (today's day, a capture) is brought out of Trash first.
- **Deleting never asks.** Only deleting for good asks, and it names what
  still refers to the node.
- `sys.trash` itself cannot be deleted or put in Trash, `--force` included.

Three words are used with one meaning each, in code, docs and on every
surface: **in Trash**, **deleted for good**, **restored**. "For good" means
"from this store": backups, git history and the undo history may still hold
the node.

### Words for the code

Three modules of `packages/domain/model/src` own the concept: `trash.ts` what being
in Trash means, `trash-write.ts` what a write does there, and `removal.ts` what a
delete writes:

| Function | Answers |
|---|---|
| `trashRootOf(graph, id)` | the child of `sys.trash` that `id` is, or is under; undefined when it is not in Trash |
| `trashedIn(graph)` | the same for every node at once (id to root), walked down from `sys.trash`; the page keeps one per graph snapshot |
| `trashProvenanceOf(root)` | where a root (the node, not its id) came from and when, or that it is not known |
| `inTrashOf(nodes, id)` | how `id` is in Trash, for an answer about it: its root, the day that one went and the parent it left; undefined when it is not there |
| `removedBy(tx, before)` | every node a write takes from the person: those it deletes, and whole subtrees it moves into Trash |
| `planReturn(nodes, id, at)` | puts a root back where it was, into the graph a write is planned in; null when it has no place to go back to |
| `outOfTrash(nodes, id, at)` | brings `id` out of Trash there, root by root, for a place kb chose, and answers the roots |
| `isTrashOn(nodes)` | whether this store's deletes go to Trash. How many days it keeps comes with phase 8, the day something reads it |
| `planRemoval(nodes, id, keeps, at)` | takes a node away as section 2.5 says, and answers what became of it |
| `provenancesOf(tx, before)` | the commit step of section 4, an Effect: it lays the write over the graph itself, and reads the day only when a node goes in. `withProvenances` writes what it says |
| `keepsNothing(nodes, id, keeps)`, inside `planRemoval` | whether deleting it loses anything, `keeps` being what goes with it, what each was `made` with and who refers to a node; its row half is `isEmptyRow`, which exists |

---

## 2. Names

### 2.1 Nodes and fields that core seeds

| Id | Name shown | Type | What it is |
|---|---|---|---|
| `sys.trash` | Trash | node | the place. It opens in a table over `trash.at`, `trash.from` and `node.referrers`, which the collections family says is its default, since core's seed names no family's view (`DESIGN.md`, View nodes) |
| `sys.f.node.referrers` | referred to by | ref | who refers to a node or to one under it, as a column a view can name (phase 6). It holds no values: the page reads them off the graph, as `trash.list` does |
| `sys.f.trash.at` | in Trash since | date, tucked | the day it was put there. A day, not a moment: kb's date fields hold only `YYYY-MM-DD` |
| `sys.f.trash.from` | was under | ref, tucked | the parent it left. Absent while `at` is present means it was at the top level |
| `sys.f.trash.rank` | was at | text, never shown | its order among its old siblings |

With clean-up, in phase 8 and not before:

| Id | Name shown | Type | What it is |
|---|---|---|---|
| `sys.f.trash.since` | days count from | date, hidden | on `sys.extension.core`: no item's days start before this day. Section 5 |
| `sys.trash.removed` | Removed from Trash | node | a list filed under core's node beside Migrations: one ordinary node for each clean-up that removed something |

`at`, `from` and `rank` sit only on a child of `sys.trash`. They are
**managed by core** (`sys.f.managedBy`), and the commit step owns them: it
writes them when a node goes into Trash and clears them when it leaves. A
person can still edit them after the page's one deliberate step, for example
to aim a restore elsewhere. That cannot make a node go sooner: what is due
counts from the later of `at` and the last edit, and the edit itself is one.
They are not locked. A lock would refuse the page's own undo, would hold every
item in Trash back from clean-up, and could never be released, since core
cannot be switched off. A copy, a duplicate and a paste leave the three out.

A root in Trash without `at` (from a hand-edited file or an older kb) has no
known date. It is never cleaned up, and is restored by placement.

### 2.2 Settings, on `sys.extension.core`, listed in Settings

| Id | Name shown | Type | Unset means |
|---|---|---|---|
| `sys.f.trash.enabled` | trash | checkbox | off, until [phase 7b](#phase-7b-what-an-extension-made-then-on-by-default-s) turns it on in one line (`TRASH_UNLESS_SAID`, `trash.ts`) |
| `sys.f.trash.days` | days kept in Trash | number | 30 |

`days` is seeded in phase 8, with the code that reads it. `0` means never. Any
value that is not a whole number of 1 or more also means never: a bad setting
must remove nothing.

**Only a person changes them.** Otherwise an agent could switch Trash off, or
set one day, and so delete for good. Core contributes one commit guard at the
point that exists for this (`ActionGuardPoint`; days contributes three there).
It asks when a write changes a value of either setting, of `since`, or of the
mark in section 2.3 (`trashSettingsGuard`; phase 4 guards the two that exist by
then, `enabled` and the mark). The page's own gesture is the answer, the CLI asks on the
terminal, and MCP is refused with `approval_required`. A `--force` does not
pass it.

### 2.3 One mark on a field node

`sys.f.weak`, "does not keep what it names", a checkbox read by `isWeakField`
(`packages/domain/model/src/field-type.ts`). A value of a field marked so is
not counted as a reference that holds a node back. It is data on the field, so
any family can use it, and there is no list of ids in code. It is set on
`trash.from`, `trash.at` (a date also names its day) and the capture receipt's
`result`. Without it the owner's safety rule would hold back every captured
node for ever, since each capture leaves a receipt naming what it made
(`capture-submit.ts`).

### 2.4 Actions

| Action | Input | Needs a person | Answer |
|---|---|---|---|
| `node.delete` | `{id, made?, force?}` | no | `{id, outcome: "trashed" \| "deleted" \| "absent"}` |
| `node.restore` | `{id, to?, force?}` | no | `{id, parent, how: "back" \| "to" \| "placed", restored?}` |
| `node.purge` | `{ids, force?}`, and the call's `seen` | **yes** | `{deleted, referrers}` |
| `trash.list` | `{ids?, olderThanDays?}` | no (read) | per item: id, text, node count, from, at, the day it goes or why it stays, who refers to it (count and first names), whether it can be deleted for good; for the items asked for, the `seen` a purge must carry; plus the settings and what was last removed |
| `node.putBack` | as `node.restore` today | no | as today |

`trash.list` grows with what reads it. In phase 3 it takes nothing and answers
id, text, node count, from, at and who refers to the item. `ids`,
`olderThanDays`, the `seen` a purge must carry, why an item cannot be deleted for
good (`refused`), who refers to the items asked for taken together (`referrers`)
and whether Trash is on (`on`) come with phase 4, the day it goes and what was last
removed with phase 8.

**Emptying Trash is not an action.** `kb trash empty` and the page's Empty
Trash list what is there and call `node.purge` with those ids. An action that
worked the set out again after the person said yes would delete things they
were never shown.

**What was shown is what goes.** `node.purge` needs the call's `seen` (what a
call saw, `packages/domain/model/src/seen.ts`), which exists and says for each
node of the subtrees what it held. A node changed since, or filed under one of
them since, makes the call a `conflict` that names it, nothing goes, and the
person is asked again. A purge that says no `seen` is refused. What was taken out
of one of them since is not judged: it stays, and the rest goes.

**The `node.restore` clash.** Since 2026-12-26 `node.restore` means "put these
whole nodes back": it is what the page's undo calls after a hard delete. Its
title already says "Put a node back". It is **renamed `node.putBack`**, with
nothing else changed, in the first phase; `node.restore` is then free for the
thing a person calls restore. The two land in different pull requests with
the wire protocol raised (`WIRE_PROTOCOL` 15 to 16), so no two neighbouring
versions give one id two input shapes. No alias is left: only kb's own page
calls it.

**Changes to `node.delete`.** The `descendants` input goes. `reparent` has no
caller, and with Trash it would be a second meaning of delete. The answer's
`deleted: true` becomes `outcome`, which breaks a script that reads
`deleted` from `kb rm --json`; the release note says so.

**What agents get.** Over MCP: `node_delete`, `node_restore`, `trash_list`.
`node.purge` declares `approval: "required"`, and an MCP call never carries
approval, so it is refused there. `node.batch` takes `node.delete` and
`node.restore`, never `node.purge`. Neither the purge nor `trash.list` runs on the
page's local copy: the purge cannot enter the page's undo, and what a person is shown
before it is what the store holds.

**Limits to state in `DESIGN.md`.** Who is calling is declared, not proven
(GAP `01M413SP3QSSQJMKKDK3W3J6G8`), and an agent can still blank a node's
text, and then delete the empty row. Trash is a safety net, not a security
boundary.

### 2.5 The rules of each action

**Delete.** One planner, `planRemoval`, serves `node.delete`, `node.batch`,
the delete half of `node.merge` and `ext.locations.forget`.

1. The node is not there: `absent`. Nothing is written, unless a list still
   names it, which then lets go of it.
2. It keeps nothing: removed, `deleted`.
3. It is in Trash already: nothing written, `trashed`. Only a purge goes
   further, also in a store whose Trash is off.
4. Trash is off: removed, `deleted`.
5. Otherwise: moved to the top of `sys.trash`, `trashed`.

*Keeps nothing* means: no text, no children, no value other than its tags, the
target of a reference row and what the row was *made with*, not a `sys.*`
node, and nothing refers to it. The cheap parts are asked first, so "who
refers to it" is only worked out for a node that is truly empty.

A merge's source is judged as the merge leaves it, but goes to Trash with its
own text, so a person can recognise it there.

**Taking back what was just made** is not deleting. Undoing a creation (paste
20 lines, press Ctrl+Z), an empty row dropped by the page, a `>` draft that
was consumed, a gallery pin with no note and an unticked calendar occurrence
should vanish. The caller says what it put in the row when it made it: `made`,
`{text?, props?}`, which widens the `madeWith` that `isEmptyRow` takes today
(`packages/domain/model/src/node-like.ts`). The *stored* node is judged by it.
A row that holds only that is removed. A row that holds anything more, such as
notes under an occurrence, goes to Trash whole.

- Nothing is cleared before the delete, so what goes to Trash is what the
  person had.
- `made` counts only when a person is behind the call (`hasPerson`). From
  anyone else it is ignored and the row goes to Trash, so it is no way for an
  agent to delete for good.
- Undo deletes the rows it made deepest first. Deletes that follow one another
  in a batch are judged together, so rows that only name each other go.
  (Corrected in phase 4: judged alone, each held the other in Trash.)
- Only an undo of a creation says `made`. A redo of a delete says nothing, so
  that goes where a delete goes by then. (Corrected in phase 4: a delete made
  while Trash was off was final again when it was redone after Trash was on.)

**Restore.** The root goes under `from`, at its old place among its siblings.

- `from` moved: it goes under it, wherever that is now.
- `from` was deleted for good, or nothing says what it was, or it is inside the
  thing being restored: it goes where a new node would go (the capture target,
  `placeOf`), and the answer says where. If that place is inside the thing being
  restored, as today's day is inside this week, it goes to the top level.
- `from` is itself in Trash: refused, naming it and, in the details, the root to
  restore first (`from` may be inside one).
- `to` was given: it goes there, null being the top level. A node *inside* a
  trashed one can be restored only this way, and without `to` is refused, naming
  the root it is in.

In a batch no place is chosen, for a restore as for an add: one with no place to
go back to is refused there unless the call gives `to`.

The action's message states the fact. The CLI adds the two ways out, since they
are its commands.

Moving a node out of Trash by hand (`kb mv`, a drag) is also a restore.

**A place kb chooses.** `placeOf` (`operations/src/place.ts`) answers for every
add and capture that names no place. When the place it is given is in Trash,
its root is restored in the same write, and first the root its `from` is in,
until the place is live. The answer names what was restored (`restored`, with
each node's name), but not a capture's receipt: a phone has nowhere to say it.
`ext.days.today` asks for the day it found by the same function (`chosenPlace`).

The page decides its place itself and tells the server by name, so the server
takes it as named. The page asks `ext.days.today` for a day that is in Trash
before it names it, and shows what came out. This is a write of its own, so
undoing the capture leaves the day out.

**A place the person names** is taken as named. Adding under a node in Trash is
allowed, since additive edits always are, and the answer says so (`inTrash`,
section 7.1). It counts as an edit, so the 30 days start again. A capture is the
exception (section 8).

**Delete for good.** Refused for a node that is not in Trash. Refused as a
whole when a node in it is a field with values, or a tag with members, outside
it: a value would lose its field and nobody could see it. Force does not lift
that; the way past is to take the values off first. References by text or by
value do not refuse it. They are named, and then show the "deleted" look.
Emptying leaves out what would be refused and says so.

---

## 3. Who refers to it

Two things need one answer to "what refers to this node?": the question asked
before deleting for good, and the clean-up. `NodeIndex.referrersOf(ids)` gives
it, for any number of nodes at once. It counts:

- a mention in text, a reference value, a use as a field, membership of a tag
  (all in the index today);
- **an id written inside a stored query, a lens or a view's filter.** Nothing
  reads these today, so a node only a saved view names looks unused. One new
  core carrier reads them. Saved query files (`.kb/queries/*.edn`) are nodes
  of every session's graph, read through the `SavedQueries` service as it
  opens, so a one-shot command and a host give one answer.

It leaves out being someone's child, and values of a field marked `sys.f.weak`.

The index keeps nothing for it. Each question looks at every node once, however
many ids it asks about, so whoever has several asks for them together.
(Corrected in phase 4. The first design was a reverse map built on first need,
and building it froze the page at the first Backspace on an empty row; the
figures are in section 5.) `refersTo(node)` is
the same relation from the other end. A batch and a merge ask it of the nodes
they have planned and nobody has stored, so that a row is judged by what the
calls before it left.

**What no carrier reads.** Ids are also written in places nothing reads as
references: the input of a stored shortcut or command (`#call`, JSON text), a
view's code, a view's column sums (keyed by field id), a canvas written by a
newer kb than this one. The question a person is asked can live with that.
Clean-up cannot, since nobody is there to look. So it asks a second, plain
question, `writtenIn(nodes, ids)` in `@kb/model`: is this id written anywhere
in what stays (its text, any value, a field it uses), or in a saved query
file? A field marked `sys.f.weak` is left out. It can only hold back more. The
merge of section 4 asks the same function, so the answer says where each id is
written, not only whether.

---

## 4. The commit step

Where: `persistAttempt` in `packages/application/operations/src/session.ts`,
after the refusals and the seed choices, before `store.commitEffect`. There
every path passes (an action, a batch, a merge, `kb mv`, a drag, a migration,
`store.restore`), for the JSONL store, the SQLite store and the page's local
copy alike. It compares the graph before and after the write. A batch works it
out for each of its calls as it plans them, so a later call reads where an
earlier one took a node from, and hands the commit what came of it.

| A node goes | Then |
|---|---|
| from outside to a child of `sys.trash` | `from` and `rank` are what it had; `at` is **always today** |
| from outside to deeper in Trash | nothing; it comes back with its root |
| into this store, already in Trash (a migration, `node.putBack`) | `from` and `rank` are kept as carried; `at` is today |
| any of these, when the whole store is put back (`store.restore`) | nothing: the store is as the backup had it. Its days count from today by `since` (section 5) |
| from one place in Trash to another | nothing: a former root that goes under another keeps what it said, until it leaves |
| out of Trash | the three fields are cleared, on every node that leaves |
| from outside to outside | nothing |

It may write a node the caller did not: a raw write may move one by its
parents' lists alone.
It runs after the refusals are asked, so core's own stamp needs no exemption,
and after the seed choices are worked out, so clearing the fields is not
recorded as a person clearing a seeded value.

**Undo and redo** of a delete are moves (`restoreInvocations`,
`packages/app/ui/src/actions/restore.ts`). They leave the three fields out, as
they already leave out seed choices: what the commit wrote for itself is not
the gesture's to take back. The commit clears them on the way out and stamps
them again on the way in. A step that takes no node over Trash's edge still
holds them, so what a person writes in one by hand can be taken back.

**A move into Trash counts as a removal.** Five rules read only `tx.deletes`
today: the system-write rule, the lock rule, the lock-control rule, the page's
lock probe and a script's reach. All five are asked of `removedBy(tx, before)`
instead, which the first four get as a judged write: what is written, and what
is removed.
Without this, a move into Trash would be a way around every one of them.
`sys.*` in Trash is refused as its delete is; force allows it, except
`sys.trash`.

The fifth is asked of it since phase 4, as only a delete gives a script a way
into Trash: a script can name no place outside its subject, and `sys.trash` is
one. Trash taking in what the write removes is where a removed node goes, not a
node the script wrote. So a script may trash inside its subject, and only there.

**A stale view (`seen`).** Deleting for good keeps today's check. Moving to
Trash loses nothing, so it needs none, with one exception. A page that drops an
empty row says the row goes (`seen.gone`). If the stored row has got content
since, the store would trash it instead, and the write is refused as today, so
the row stays where its writer is. `seenError` reads `removedBy` for this
(phase 4, the first that has such a write), and nothing else changes in it.

**Merging two clones** (`mergeNodeSets`). Today `from`, `rank` and `at` would
merge as content, so trashing here and editing there would be a conflict or
lose the date. They belong to the node's *place*, and these rules are added:

1. In Trash on both sides: no conflict; the later day wins.
2. In Trash and unchanged on one side, deleted for good on the other: gone.
3. A node that enters or leaves Trash on one side and is gone on the other
   comes back whole, with what is under it, and is marked
   `deleted-and-modified`. Today's merge brings back only the node itself and
   loses its children, which clean-up would turn into real loss: restore a
   node in one clone, let the other clean it up, and its content is gone.
   Being in Trash is read off the outline, so this holds as well for a part of
   what one side trashed or restored that the other deleted for good alone.
   What was deleted together comes back together, also when only a part of it
   was changed or written under.
4. **Trashed on one side and worked in on the other** (its text or values
   changed, or something written or filed under it): in Trash with that work,
   and marked `deleted-and-modified`, as the same case is today. A merge never
   hides someone's new work without a word.
5. **Gone by rule 2, but the merge refers to it** in a way the side that
   deleted it did not hold: it comes back whole, in Trash, marked
   `deleted-and-modified`. A person who deleted it for good knowing what
   referred to it is not asked again: that reference was there.
6. **A node that was live on one side and ends in Trash gets today's date**,
   or its root does, which alone has one. So does a root that one side does not
   have, because it deleted it for good or never saw it: into that clone it is
   brought in, as in the table above. `mergeNodeSets` takes the day from the
   merge driver. A branch merged two months late does not bring items that are
   due at once, and an item a person is asked about has its days before it.

| One side | Other side | Result |
|---|---|---|
| trashed | untouched | in Trash since the day of the merge |
| trashed | edited, or written under | in Trash with that work, `deleted-and-modified` |
| trashed | trashed | in Trash, later day, no conflict |
| in Trash, untouched | deleted for good | gone, no conflict |
| in Trash, now referred to | deleted for good | whole, in Trash, `deleted-and-modified` |
| edited and trashed | deleted for good | in Trash with the edit, `deleted-and-modified` |
| in Trash, edited or written under | deleted for good | whole, in Trash with that work, `deleted-and-modified` |
| trashed or restored | a part of it deleted for good | with that part, which is `deleted-and-modified` |
| restored | cleaned up | restored whole, `deleted-and-modified` |
| trashed | moved elsewhere | `modified-both-position`, ours kept (today's rule) |

---

## 5. Clean-up after 30 days

### When it runs

**After a commit that put something in Trash has landed, while Trash is on.**
The commit owner starts it, so it covers a delete, a batch, a merge, a move and
a drag. There is no timer, and a host is not needed.

It is a second transaction, under the store's lock, with its own origin
(`trash`). It is not part of the person's write, so their undo does not touch
it, and if it fails it is logged and their delete still stands. Backup
retention works the same way. It is checked as a person's write is, not written
as kb's own schema is (`systemWrites: "system"`): so the locks hold it, and a
seeded node of a family that goes this way stays gone, because the removal is
recorded as any person's is.

It never runs when a store is opened or read, on a restore, on a seed or a
migration, or on `store.restore`. The page's local copy never runs it; the
server does, when the page's write reaches it.

What follows from that, and is said in the docs: a store in which nobody
deletes anything keeps its Trash longer. The words are "goes after 30 days",
never "on the 30th day".

### What is due

A child of `sys.trash` for which more than N days have passed since the
*latest* of three days:

- its `at`;
- the last edit anywhere inside it, so editing a trashed node keeps it;
- `sys.f.trash.since`, the day this store's days count from. The commit step
  writes it as today when a Trash setting changes, when a whole backup is
  restored, and when something goes into Trash and there is none yet.

So the days never run out while nobody could see them coming. Trash off for
months and then on, `days` from 0 to 30, a restored backup, and the first
version of kb that has clean-up all give the full N days from that day.

### What it never removes

1. **Anything that something staying refers to, into any part of it.** That is
   the owner's rule: a live node, or another trashed node that is not going in
   the same run. Both questions of section 3 are asked: what refers to it, and
   whether its id is written anywhere in what stays. Trashed nodes that refer
   only to each other go together. A node refused for this holds back what it
   refers to in turn.
2. A node without a date.
3. A `sys.*` node, a locked node, or one that holds a locked value.
4. **Anything at all, while kb cannot read what an extension of the store
   declares** (it is not trusted, or it failed to load). An extension can say
   that a value of its own names a node by something other than its id, as days
   does with a date. An extension that is only switched off is no reason: kb
   reads its declaration all the same (three of kb's own are off by default).
   `kb trash` says that this is why.

A node that is held back stays, does not block the others, and is asked again
next time.

### How a person sees it

- **Before:** `kb trash` and the Trash page show on every row either
  "goes after 26 January" or why it stays.
- **After:** each clean-up that removed something writes one ordinary node
  under "Removed from Trash", in the same transaction, with a line under it for
  each thing: `Old draft (4 nodes), was under Plan for spring`. They are plain
  words with no references, so they hold nothing back. The newest 50 are kept;
  the clean-up that writes one more removes the oldest. Two clones that each
  cleaned up keep both nodes when they merge. `graph.changes` shows the commit
  too.
- **To get one back:** a backup, or git for a store kept there. The page says
  so beside the list.

### Cost

The readers' measurements on 105,004 nodes: asking what is due 0.04 ms; the
whole-store look at references 120 to 143 ms, and only when something is due.
Looking for the ids in all text took me 18 to 40 ms for 1 to 2,000 due ids, on
105,000 made-up nodes. While something due is held back, each one-shot delete
pays both once.

Corrected when `referrersOf` was built: the first time a process asks costs far
more than that look, since every text is read and the map is made. On 101,000
made-up nodes, on a busy machine, it took 2 to 2.5 s of processor time in a
fresh process, a little less than the first `kb backlinks` does there, and the
map holds about 100 MB. Reading alone, with no map, is under half of the time.
A later question takes less than 0.01 ms, and a write in the page's index about
0.015 ms more than before someone asked. So phase 4 asks whether anything refers
to an empty row only after every cheaper part of *keeps nothing*, and phase 8
measures a one-shot delete again before it ships.

Corrected again in phase 4: the map is gone. In the page it was built on the
main thread by the first Backspace on an empty row, 0.25 s on a desktop and
1.1 s on a processor four times slower, at 100,000 nodes, and it held 22 to
49 MB there. Now each question reads the nodes once, looking for the id as it is
written, and asks `refersTo` only of a node that holds it. That takes 14 to
33 ms for up to 1,000 ids, on 100,000 made-up nodes, and 43 to 60 ms on as many
copied from this repository's own store; above 1,000 ids it asks `refersTo` of every node, 100 to
400 ms. A one-shot delete pays one such look where it paid for the map, and the
clean-up asks for all its due nodes in one look.

---

## 6. Trash switched off

With `sys.f.trash.enabled` unchecked:

- `node.delete` deletes for good, as today, with today's stale-view check. It
  does not ask, on any surface. Undo on the page puts the nodes back
  (`node.putBack`), as today. For a JSONL store in git, git is the way back.
- **What is already in Trash stays.** Switching off removes nothing. It can
  still be listed, restored, deleted for good or emptied, and deleting for good
  still asks.
- Nothing is cleaned up by itself, whatever enters Trash.
- A move into Trash by hand still works, and is still stamped and hidden. Off
  means "delete does not go there", not "the place is gone".
- The Trash entry on the page shows only while something is in it.
- Switching on again takes effect with the next delete, and the days count
  from that day.

Both settings need a person (section 2.2). An agent's delete in a store with
Trash off is then final, as the owner decided (section 15).

---

## 7. What each surface shows

### 7.1 CLI

Words on a terminal and in a pipe; `--json` gives the action's answer. A
refusal's details are printed after its line as JSON, as today; they are left
out here.

```
$ kb rm 01KX4…
moved to Trash: Old draft (4 nodes) · kb restore 01KX4…

$ kb rm 01KX5…
deleted 01KX5…: it was empty

$ kb rm 01KX4…
already in Trash: Old draft · kb restore 01KX4… or kb rm --purge 01KX4…

$ kb rm 01KXX…
nothing to delete: there is no node 01KXX…
```

With Trash off:

```
$ kb rm 01KX4…
deleted for good: Old draft (4 nodes) · Trash is off in this store
```

Restoring:

```
$ kb restore 01KX4…
restored Old draft, under Plan for spring

$ kb restore 01KX6…
restored Reading list, at the top level

$ kb restore 01KX7…
restored Call the bank, under Sunday 27 December: where it was is deleted

$ kb restore 01KX8…
error [invalid_move] Budget was under Plan for spring, which is in Trash. Restore that one (kb restore 01KP2…) or say where: kb restore 01KX8… --to <id>

$ kb add "Buy milk"
added 01KY1…  Buy milk
restored Sunday 27 December from Trash
```

A node with no known place says `nothing says where it was` in place of `where it
was is deleted`. `--top` names the top level, as it does for `kb add`.

Listing. Until phase 8 there is no day to say, so the first line is `4 in Trash`
and the last column names who refers to an item: `referred to by 2 nodes: Projects,
Meeting notes`. With Trash off, `kb trash` says so and how to turn it on, whether or
not something is there.

```
$ kb trash
4 in Trash · goes after 30 days
01KX4…  Old draft      4 nodes  2026-12-27  from Plan for spring  goes after 2027-01-26
01KX6…  Reading list   1 node   2026-12-20  from the top level    goes after 2027-01-19
01KP2…  Garden         9 nodes  2026-11-02  from Projects         stays: 2 nodes refer to it
01KM9…  Imported note  1 node   no date                           stays: no date

removed after 30 days:
2026-12-27  Shopping (3 nodes), was under Home

$ kb trash
Trash is empty

$ kb trash
Trash is off in this store: a delete is final. 2 in Trash.
Turn it on: kb set sys.extension.core sys.f.trash.enabled true
01KX4…  Old draft      4 nodes  2026-12-27  from Plan for spring  stays: Trash is off
…

$ kb trash
4 in Trash · nothing goes by itself: the extension reading-log is not trusted
…
```

Deleting for good. `kb rm --purge` first moves the node to Trash, then asks.
The last three lines before the answer are the prompt the CLI has today:

```
$ kb rm --purge 01KX4…
Old draft (4 nodes)
Still referred to by 2 nodes: Meeting notes, Plan for spring
They will show "deleted" where this was.
cli: Delete for good (node.purge) {"ids":["01KX4…"]}
action node.purge requires approval; this call has none
Approve this call? [y/N] y
deleted for good: Old draft (4 nodes)
```

On `n`, or with no terminal to ask on:

```
error [approval_required] action node.purge requires approval; this call has none
Old draft stays in Trash · kb restore 01KX4…
```

When a field or tag in it is still used:

```
error [conflict] Priority is used on 42 nodes. Take it off them first, or leave it in Trash.
Priority stays in Trash · kb restore 01KF3…
```

Emptying:

```
$ kb trash empty --older-than 30d
2 in Trash for more than 30 days: Garden (9 nodes), Old list (1 node)
Still referred to by 2 nodes: Projects, Meeting notes
They will show "deleted" where these were.
cli: Delete for good (node.purge) {"ids":["01KP2…","01KQ1…"]}
action node.purge requires approval; this call has none
Approve this call? [y/N] y
deleted for good: 2 (10 nodes)
```

An item that cannot go is left out and named under the first line: `Garden stays:
Priority is used on 42 nodes. Take it off them first, or leave it in Trash.` Where
nothing went in that long ago it says `nothing in Trash for more than 30 days`, and
asks nothing.

When something in it changed while the question stood:

```
error [conflict] “Seed list” was added after you last saw it, so it was not deleted.
Nothing was deleted · kb trash shows what is there now
```

One node, in the last line of `kb get` and `kb children`, and under what `kb
add` prints:

```
$ kb get 01KX4…
- Old draft  [01KX4…]
  - Costs  [01KX6…]
in Trash since 2026-12-27, from Plan for spring

$ kb add "Sums" --parent 01KX6…
added 01KX9…  Sums
under Old draft, which is in Trash since 2026-12-27, from Plan for spring
```

It ends as a line of `kb trash` does where there is no parent to name: `from the
top level`, or `where it was is deleted`. One that nothing dates is `in Trash,
no date`.

`kb query` is raw and hides nothing; when its rows name nodes in Trash it says so
on stderr, after them: `2 of these are in Trash`, `1 of these is in Trash`.

`kb search` finds nothing that is in Trash. With `--trashed` it does, in the
order any hit has, and says on the hit's own row what `kb get` says of it:

```
$ kb search draft --trashed
01KX4…  Old draft          in Trash since 2026-12-27, from Plan for spring
01KX7…  Draft of a letter
```

With `--json` nothing is said beside the answer, which carries it: `inTrash` for
one node, `trashed` for rows (section 7.2).

### 7.2 MCP

`node_delete`: "Move a node, with everything under it, to Trash. It can be
restored with node_restore. In a store whose Trash is off it is deleted for
good; the answer's outcome says which." `node_restore` and `trash_list` are
listed. `node.purge` says in its description that a person runs it.

`node_get`, `node_add` and `node_addTree` answer `inTrash: {root, at, from}` of
a node in Trash: the root it is there by, that one's day and the parent it left,
by their ids. A raw `graph_query` answer carries `trashed: [ids]`, those of its
rows that are in Trash, and so does a `graph_search` asked with `trashed: true`.
Neither field is there when there is nothing to say.

### 7.3 Page

- **No question on delete.** With a mouse, no toast, as `DESIGN-UI.md` decided;
  undo brings the node back. On touch, "Moved to Trash · Undo" where it says
  "Deleted X · Undo".
- **A reference to a trashed node** keeps the node's name, struck through,
  with a small trash mark; the mark's tooltip says "In Trash". It opens the
  node.
- **A reference to a node that is gone** has one look everywhere: struck, muted,
  its last known name when the reference stores one, else the word "deleted". A
  canvas card stores no name, so it reads "deleted".
- **A trashed node, opened,** has a banner over its page: "In Trash · Restore ·
  Delete for good". One that went there under another says with which, and
  Restore takes that one out. It offers no Delete for good, which would be of a
  node the page does not show.
- **The Trash page** is `sys.trash` opened: its table, with where each was, since
  when and who refers to it, Restore and Delete for good per row, Empty Trash
  above. When a row goes, or why it stays, comes with phase 8. It has a row in
  the sidebar, which with Trash off is there only while something is in it. It is
  an ordinary node with a view.
- **Delete for good** opens the review every approval has, for `node.purge`. It
  names what still refers to the node (the same `trash.list` answer as the CLI),
  and it is asked again, with what changed, where the answer is not what was
  approved. The delete key inside Trash opens it.
- **Dragging into Trash** is a drop on the sidebar's Trash row (the home outline
  leaves out every `sys.*` node), and dragging out is a drop on an outline in
  another pane. Both are moves, for the undo history too (section 4).
- Icons with tooltips; no helper lines (the owner's standing rule).

### 7.4 Where trashed nodes are hidden, and how

A query shown to a person is asked without what is in Trash. `shownQuery` in
`@kb/query` sees to it, and every runner that *shows* rows uses it: views,
docs, ontology, charts, the graph lens, backlinks, the page's queries. The
question goes into the query, not a filter over the rows after it, because
counts and sums would still count trashed nodes. It is asked of the nodes the
query answers with and of those it reads something off on the way, since a
task in Trash would otherwise still make its project one with a task. What
stands is in `DESIGN.md`, Removal, Out of sight.

`graph.query` and subscriptions stay raw: a program gets what it asks. So does
a check on a write, such as whether a value is one its field takes, since a
write may name a node in Trash by its id. Search filters before its limit. A
name typed by a person resolves to a live node first.

Lists read by code read the set of section 1, worked out once per version of
the graph, and leave it out where the list is made, not where it is drawn. A
scan that many lists share leaves it out for all of them: the nodes of a tag
(`nodesOfKind`), an ontology's members, the nodes a graph draws, the threads
on a canvas. The days themselves are not among them: a day in Trash keeps its
key and its place in the calendar, and asking for it brings it out (section 8).

The question is put to the query as the engine runs it (`Program`), not to its
text, so there is no query the engine runs that it cannot be put to.

**A query about Trash is left alone.** When the query itself names `sys.trash`
or one of its fields, or is given one, it runs as written, so a person can ask
what went in last week.

**What it costs.** An index runs a query again when a write touches what its
last run read. A walk down the tree (`reach`) used to be recorded as reading
every parent and child in the store, so with the walk into Trash each new row
anywhere would have run every shown query again. Phase 5 started with commits
that change no behaviour: a walk from a named node reads that node and the
nodes it reached (`DESIGN.md`, A run's read set). Measured with 20 subscribed
queries by tag and status, each asked so, over 5,000 rows and 200 in Trash: a
new row used to run all 20 again, which took 3.5 to 8 ms on a busy machine, and
now runs none. The runs that are left share one walk, which the index keeps
until something goes into Trash or comes out. Over 100,000 rows with 20,000 in
Trash, a write to the tags of 20 queries cost 190 to 290 ms with a walk each,
and costs 12 to 47 ms.

**Text made from the graph.** The docs templates do not only read query rows.
They walk every node for the gaps, and find a field by its name
(`ext-docs/src/nodes.ts`, `operations/src/docs/docs.ts`). `TemplateContext`
gets one reader of the shown nodes for both, and keeps the whole map for
resolving names, since a trashed node's name still shows.

---

## 8. Families

| Family | What it needs |
|---|---|
| days | A day, week or year in Trash keeps its key, so no second one can be made, and the family's setting still names a journal in Trash. Opening today or capturing to it restores it, and what it is under, with a notice (`chosenPlace`, section 2.5): deleting "Daily notes" and then capturing brings all of it back. Merely loading the app restores nothing, and stays home where today is in Trash |
| routines, Google | a trashed event, calendar or account reads as removed: its copy in Google goes, and a restore publishes it again. `routines-host/src/graph.ts` reads raw rows, so it filters. A tick, skip or move of a day whose own is in Trash takes that one out (`makeFact`), so the page cannot make a second. No commit guard says so for a command or a restore: the family is `kb ui`'s alone and has no part in what a command loads (gap `01MAXEN1T5X1VQ32H4Z138PKSA`). More than five endings in one pass are held, which the calendar says, in Trash too |
| shortcuts | one in Trash holds no key, and one it replaced has its own back |
| locations | `forget` goes through `planRemoval`; the register leaves trashed places out (both in phase 4, since a forgotten place would else stay listed). The list in Trash lists nothing, and comes out for the next root that is opened, which `kb` says |
| canvas | cards of trashed nodes stay, in the trashed look; canvas lists and comments leave them out (phase 5) |
| gallery, pins, Views | leave them out (phase 5); a dropped pin with no note vanishes, one with a note goes to Trash. A list itself in Trash (Pinned, Views, the gallery's `save into`) comes out for the next thing filed there, with a notice |
| capture | a parent named in advance that is in Trash is refused, naming it: the phone keeps the capture, and nobody would read a remark in the answer |
| check, docs | a rule in Trash is not in `docs/rules.md` and not audited |
| extensions, scripts | a script may trash inside its subject; a reaction that wants "trashed or restored" listens for `fields: ["sys.f.trash.at"]`, which exists today |

A reader that waits for a node to be *deleted* now hears it at purge or
clean-up instead. The release note names it.

---

## 9. What is proven over every store backend

Three new suites in `packages/app/test-kit/src`, over `STORE_BACKENDS` like their
neighbours, with one world to ask in (`trash-world.ts`): being in Trash and
coming out of it (`trash-contract.ts`), a delete (`trash-delete-contract.ts`) and
deleting for good (`trash-purge-contract.ts`). Properties that concern the page's
copy run there too.

**Moving and restoring**
1. After a delete of a node that keeps something, the store holds every node,
   text and value it held; only the place and the three fields changed. The
   same for a row given back with `made` that holds more than that.
2. A delete never adds a dangling reference.
3. Delete then restore gives the store back, position included, apart from
   `updatedAt`. So does the page's undo, for one node and for many in one
   batch; redo puts them in Trash again.
4. The table of section 4, each row through an action, a batch and a raw
   transaction. A write that carries its own `at` into Trash does not keep it.
5. `trashRootOf`, `trashedIn` and the query clause agree on every node after
   random moves.
6. Each part of *keeps nothing*, one case each; `made` from an agent is
   ignored.
7. A restore with `from` moved, gone, in Trash, or gone with the capture target
   inside what is restored; a nested node with and without `to`.
8. **A place kb chooses is never in Trash**: an add and a capture with no
   place, with the day, its week, its year and the journal each in Trash; and
   each list kb files into by itself, there by itself and with what holds it
   (`standing-places.test.ts`, and for the page
   `standing-places.contract.test.ts`).

**Rules**

9. `sys.*`, locked nodes and nodes outside a script's subject cannot be moved
   to Trash where they cannot be deleted. `sys.trash` cannot, even forced.
10. An earlier `at` written by hand does not make a node due sooner.
11. Delete for good: refused outside Trash; refused without approval on the
    CLI without a terminal, MCP and HTTP; refused as a batch item; refused for
    a field or tag in use, forced or not; refused without `seen`; and with
    `seen`, refused whole when a node in it changed or was added since.
12. No Trash setting and no `sys.f.weak` can be changed without a person,
    forced or not.
13. The stale-view rule of section 4.

**Clean-up**

14. It never removes a node that something staying refers to, over random
    graphs, with every carrier (mention, value, field, tag, query text, view
    filter) and with the id written as plain text: a shortcut's input, code, a
    canvas of a newer version.
15. Trashed nodes that refer only to each other go together.
16. Opening, reading, searching, restoring, seeding, migrating and
    `store.restore` never remove anything; the store's bytes are the same
    after an open.
17. Nothing is due in the first N days after a restored backup, a changed Trash
    setting, or the first delete of a store that had no `since`.
18. Trash off, a bad or zero `days`, a missing date, a locked node, a `sys.*`
    node and an extension that is not trusted or failed each remove nothing;
    of the last four only the extension stops the others. One that is only
    switched off stops nothing.
19. A clean-up that fails leaves the person's delete done.
20. One-shot commands and a host leave the same store, but for the ids they
    mint.
21. A seeded node that was cleaned up stays gone after a reopen.

**Off**

22. A delete is final and what is in Trash is byte for byte as it was.

**Merge** (in `packages/domain/model/tests`): the table of section 4, both
ways round.

---

## 10. The phases

Each is one pull request, green and useful alone. The setting's unset value is
**off** until phase 7b turns it on by one constant, so no one meets a half-built
Trash; a store can be switched on by hand from phase 4 to try it. Nothing is
seeded before the code that reads it.

### Phase 1. One removal, one deleted look (M, no new behaviour but the look)

Restructure first, as separate commits:

- `node.restore` becomes `node.putBack`; `WIRE_PROTOCOL` 16. Files:
  `operations/src/{node-restore,node-batch,isomorphic-actions,session}.ts`,
  `model/src/{node-write,tx}.ts`, `ui/src/actions/{restore,optimistic}.ts`,
  `ui/src/stores/graph.store.ts`, `contracts/src/protocol.ts`, `DESIGN.md`,
  `DESIGN-UI.md`, the rule node that names it, then `kb docs materialize`.
- `planRemoval` is the one planner for delete, batch and merge; `descendants`
  goes; `outcome` comes. Files: `operations/src/{actions,node-batch}.ts`.
- `RefLook.state` "live" or "gone", and one look for gone. Files:
  `ui-sdk/src/lib/ref-look.ts`, `ui/src/stores/ref-look.ts`,
  `ui-sdk/src/components/{node-text-host,node-link-row,md-view}.tsx`,
  `outline-ui/src/field-value.tsx`, `canvas-ui`.

*Useful alone:* a deleted node reads the same everywhere.
*Red without it:* `wire-protocol.test.ts`, `node-restore.test.ts` (renamed),
`node-merge.test.ts` for the planner, a new look test per surface.

### Phase 2. Ids inside queries are references (S)

- The carrier for ids in query text (`app/bundled/src/carriers.ts`).

*Useful alone:* `kb backlinks` and the References section list saved queries
and views that name a node.
*Red without it:* a backlinks test naming a node only from a stored query, a
lens and a view filter.

### Phase 3. The place (L)

- `model/src/trash.ts`; seed `sys.trash` and its three fields; the
  commit step (`operations/src/session.ts`); `removedBy` in
  `model/src/{system-write,lock}.ts`, `operations/src/write-refusal.ts`;
  `model/src/merge.ts` and the day in
  `cli/src/commands/merge-driver.ts`; `writtenIn` in `@kb/model`, read by the
  merge here and by clean-up later; `placeOf` (`operations/src/place.ts`);
  the three fields left out in `ui/src/actions/restore.ts`.
- `referrersOf` (`query/src/index/{index,node-table,derived}.ts`) and
  `sys.f.weak` (`model/src/model.ts`, `seed/src/seed.ts`, the capture seed);
  `node.restore` (`operations/src/trash.ts`) and `trash.list`
  (`operations/src/trash-list.ts`), which says who refers to each item; `kb trash`, `kb restore` (`cli/src/{cli,format}.ts`,
  `cli/src/commands/trash.ts`).
- `DESIGN.md` gets one "Removal" section, the home of these promises.

This repository's `.kb/nodes.jsonl` is committed with the new seed, or
`check:store` fails (also in phases 4 and 8).

*Useful alone:* `kb mv <id> sys.trash` puts a node in Trash and `kb restore`
brings it back where it was. Delete is unchanged. The page cannot drag there
until phase 6 gives Trash a row in the sidebar.
*Red without it:* properties 3, 4, 5, 7, 8 and 9, and of 10 that no day a write
or a hand gave outlasts a new move into Trash (what is due is phase 8's);
`merge.test.ts` cases; a
property test that `referrersOf` equals a plain scan; `seed.golden.jsonl`;
`surface-contract.ts` for the new actions.

### Phase 4. Delete goes there (M)

- `planRemoval` reads the setting; `sys.f.trash.enabled`, unset meaning off until
  phase 7b; core's commit guard
  (`app/runtime/src/registry.ts`, where core's plugin is); `node.purge` with
  `seen`; `kb rm --purge`, `kb trash empty`; the stale-view rule; a script's
  reach (`contract/sandbox/src/script-reach.ts`, section 4);
  `locations-fs/src/actions.ts`; MCP descriptions; `skills/kb/SKILL.md`.
- `trash.list` takes `ids` and `olderThanDays`, and says of the items asked for
  what a purge must carry (`seen`) and whether they can be deleted for good. It is
  one of the server's actions from here on, beside `node.purge`
  (`operations/src/{trash-list,node-purge}.ts`).
- `WIRE_PROTOCOL` 17: a page and a server that do not agree on what a delete
  does would show a node in Trash that is gone, or offer an undo that is refused.
- `made`: `model/src/node-like.ts`, and its callers
  `ui/src/actions/{restore,mutations,plan}.ts`, `gallery/src/look.ts`,
  `routines/src/calendar-edits.ts`.

*Useful alone:* a store with the setting on has a full Trash from the CLI and
over MCP.
*Red without it:* properties 1, 2, 6, 11, 12, 13, 22; `restore.test.ts` for an
undone paste; and the CLI output tests against section 7.1 word for word.

### Phase 5. Out of sight (L)

- First, alone and with no change in behaviour: the narrower read of `reach`
  (`datalog/src/read-set.ts`), held by `read-set.test.ts` with walks from a
  named node, and by a count of re-runs, since the benchmark asserts nothing.
  Done; section 7.4 has the numbers.
- Done: `shownQuery` in `@kb/query`, used by `operations/src/{actions,ontology,
  view-markdown}.ts`, `operations/src/docs/docs.ts`, `chart`, `canvas`,
  `graph`, and `ui-sdk`'s query hooks; the shown nodes in `TemplateContext`
  (`contracts/src/template.ts`, `ext-docs/src/{nodes,rules,todos}.ts`); search
  (`query/src/index/text-search.ts`); names that prefer live nodes; the page's
  snapshot set beside `schemaOf` (`ui-sdk/src/lib/schema.ts`), used by
  `refs.ts`, `palette-index.ts` and the tag and field pickers
  (`outline-ui/src/outline-steps.tsx`, `query-builder/conditions.tsx`);
  `routines-host/src/graph.ts`, `ext-check`, `extension-impact.ts`. The other
  lists of section 8 came with it, since each is the same reading: pins,
  canvas lists and comments, the gallery, a day's touched nodes. The Views
  list needs nothing: its rows are its children, and a view in Trash is not
  one of them.
- What a picker offers first is counted over the shown nodes too (`refUses`,
  `fieldUses` in `ui-sdk/src/lib/refs.ts`), or each root in Trash is a use of
  the three fields that say where it was.

*Useful alone:* what is in Trash stops turning up in results.
*Red without it:* one test per surface with a trashed node, its child and its
tag: rows, a count, a backlink, a search with a limit, a picker, the fields it
offers first, a trashed gap
in `docs/rules.md`, a duplicate field name; a query about Trash that answers;
a count of the runs an edit costs and of the walks into Trash. No benchmark
asserts anything, so `bun run bench` only shows the cost, of queries asked as a
person is shown them over an outline with a tenth of it in Trash.

### Beside phase 6. What kb says of a node in Trash (S)

- Done: a surface that does show a node in Trash says that it is there: `kb
  add` under a parent in Trash, `kb get`, `kb query` and the `trashed` ids of
  `graph_query`; and `kb search --trashed` (sections 2.5, 7.1 and 7.2). It
  stands on phases 4 and 5 and touches no page code.
- One reading for all of them, beside where Trash is defined: `inTrashOf`
  (`model/src/trash.ts`), which `trash.list` now reads through too. Which of an
  answer's rows are there is `trashedAmong` (`query/src/ir/shown-query.ts`),
  beside the reading that hides them.
- What was decided on the way, and is changed above:
  - `kb add` says it in a line under `added …`, as it says since phase 3 what it
    brought out of Trash, and names the root and not the parent: the parent is
    what the person just typed, and the root is what `kb restore` takes.
  - `inTrash` holds ids and no names. A script may read its subject and not what
    stands above it, and the words of a node beyond its reach are not its to
    read. The CLI, which reads the whole store, puts the names in.
  - `kb children` says what `kb get` says, since it is the same answer.
  - `kb search --trashed` says on each row how the hit is there, since a list that
    mixes the two would leave a person to ask of each.
- Left as they are: a query whose rows hold no id, but a text or a count, says
  nothing, since nothing in them names a node; and an add inside a `node.batch`,
  whose answer has no line for one step's place.

*Red without it:* the CLI output tests against section 7.1 word for word, and
the MCP tests of `graph_query`.

### Phase 6. The page (L)

- Done: the table `sys.trash` opens in. The family that provides the table says
  on the table's key that it is Trash's by default, and no store holds it, so it
  cannot be removed, and with that family switched off Trash opens as a list
  (`DESIGN.md`, View nodes).
- Done: the trashed look, the Trash page and sidebar row, the banner, the dialog,
  the delete key, drag, focus after a delete, undo and redo, touch words. What
  only Trash draws loads when it is drawn; what any page needs to have it
  (its row in the sidebar, the two commands) is a raise of the page-bundle
  budget. What stands is in `DESIGN-UI.md`, Trash.

*Useful alone:* everything the CLI does, on the page.
*Red without it:* component tests per item; `undo-trash.test.ts`;
`page-bundle.test.ts`; the render test `trash.e2e.ts`, end to end in a browser;
the whole UI suite, since `tokens.test.ts` reads every package.

### Phase 7. Families (M)

- Done: section 8. `ext.days.today` brings a day out of Trash, and the week, year
  or journal that holds it or is to hold it, as phase 3 does on the server for an
  add, an outline and a capture that name no place; the function that does it
  moved to `@kb/contracts`, where a family can ask for it.
- Done: the page's captures ask for the day first (`days-ui/src/today.ts`,
  `ui-sdk/src/lib/capture-target.ts`), the notice shows, and landing on today
  asks for nothing in Trash. A capture whose named parent is in Trash is refused.
- Done: a removed account, calendar or event leaves Google and comes back
  (`routines-host/src/{graph,engine}.ts`), one fact for one day of an event
  (`routines/src/calendar-edits.ts`), and a shortcut in Trash holds no key
  (`keybindings/src/stored.ts`).
- Done: nothing in Trash acts by itself: a script a node names, the child tag a
  tag gives, a field that fills itself and a paired device rest there with it.
- Done: every list kb files into by itself comes out of Trash for what is filed
  there, and says so: Pinned, Views, the gallery's `save into` and Locations, as a
  day does. One contract holds them all. The capture devices do not: bringing them
  out would let every device in the list back in, so no code is issued until a
  person restores it.

*Useful alone:* a store whose Trash is on can be used with every family. In one
that does not say, a delete is still final.
*Red without it:* `days-today.test.ts` with a day, a week, a year and the
journal in Trash, `day-navigation.test.ts`, `capture-target.test.ts`,
`raw-capture.test.ts`, `routines-trash.test.ts` (the engine over a store and a
calendar that is not Google's), `trash-acts.test.ts`, `standing-places.test.ts`
and `standing-places.contract.test.ts`, the families' own suites.

### Phase 7b. What an extension made, then on by default (S)

An extension that takes away what it made and writes it again, as a sync or a
report does, would leave a copy in Trash each time: `made` counts only with a
person behind the call, and nothing cleans up before phase 8. So before an unset
setting can mean on, one rule more:

> **What an extension made, and nobody else has touched or refers to, is gone
> when that extension deletes it.** It is not kept in Trash.

- Who made a node is read from the store, never from what the call says of
  itself: `creationOf`, the creation record of #355, which this waits for. The
  rule is one more reason that a node keeps nothing (`keepsNothing`,
  `model/src/removal.ts`), so a delete, a batch and a merge have it alike.
- The last commit: unset means on, and this repository's own store says off. The
  spec and Settings then say on for a store that does not say.

*Useful alone:* Trash is there for everyone, and holds only what somebody would
miss.
*Red without it*, over every store:
- an extension writes ten rows, deletes them and writes them again, five times:
  Trash is as it was;
- the same row with a word, a tag, a value or a child of a person's or of another
  extension's, one that a person moved, and one that something not going with it
  refers to: each goes to Trash whole;
- a row that a person or another extension made, deleted by this one: to Trash;
- a call that only claims to be the maker, and a node made before there was a
  record: to Trash;
- every removal test of the repository, in a store that does not say.

### Phase 8. Clean-up (M)

- `sys.f.trash.days`, `sys.f.trash.since` and "Removed from Trash", seeded
  here, with the first two added to core's guard; the due rule and planner
  (`operations/src/trash-clean.ts`), started by the commit owner through a
  service whose default does nothing, supplied by the server and one-shot hosts
  (`app/runtime`, beside `backups.ts` and `own-write.ts`); "goes after" in
  `trash.list`.

*Useful alone:* Trash does not grow without end. It is last on purpose: it is
the only part that deletes by itself, and it can be held back without losing
anything above.
*Red without it:* properties 14 to 21.

Until phase 8 lands, `trash.list` and `kb trash` say nothing about when an
item goes, and Settings offers no number of days.

---

## 11. What is left out, and why

- **A stored "trashed" mark, or a derived `:node/trashed` fact.** A stored
  mark is a second copy of a place. A derived one would have to be worked out
  again for a whole subtree on each move, and the index re-reads only the nodes
  a write names. One clause gives the same answer.
- **A placeholder node for what is gone.** The owner decided against it; the
  reference keeps its own words.
- **Writing the last name into every reference when deleting for good.** It
  would edit other people's nodes to record a deletion.
- **Redirecting references on a merge.** A good idea, separate from Trash. A
  merged-away node that is still referred to goes to Trash and keeps its name.
- **Erasing from backups, git and the undo history.** "For good" is from the
  store; the docs say so.
- **Trash for writes that are not deletes by a person.** Migrations, a seed
  retiring its own node and `store.restore` stay as they are, and so does a
  raw delete by a program through `@kb/client`. `DESIGN.md` names them.
- **A limit such as "ask when an agent trashes more than 20".** That is a
  policy over `node.delete` when policies arrive
  (GAP `01M5E2DAVRH5CWKM27BVDYW19T`).
- **Restoring from a script; a new reaction kind for Trash.** The first has no
  user yet, the second already exists.

---

## 12. Risks

| Risk | Answer |
|---|---|
| Two clones clean up at different times | the merge rules: same outcome, or the node comes back whole with a mark |
| More merges stop for a person | those that stop today (one side deletes what the other works in), and two new cases: today's merge leaves a reference to nothing, or takes a part out of what the other side trashed or restored whole |
| A runner that shows rows is missed in phase 5 | one test per surface, and `shownQuery` is the only thing that makes a query know of Trash |
| A stored reference kb does not know about, then a clean-up | an id written anywhere in the store holds the node back, and clean-up stops while an extension's declaration cannot be read. An id written outside the store, such as `GAP [[id]]` in source code, is not seen |
| An older kb opens the store | it leaves every `sys.*` node out of the home outline, so Trash and what is in it are not in view there. Nothing is lost: search finds the contents, and `/node/sys.trash` opens it. Its own delete is final, and it cleans nothing up. The release note says this |
| Restoring a week or the journal brings back more than one day | it is what was deleted, in one piece; the notice names it |
| Store growth | a JSONL commit rewrites the file, so what sits in Trash costs something until clean-up |
| A date written in one time zone, read in another | off by a day at most, and `updatedAt` also holds it back |

---

## 13. Where this differs from the design document

| Document | Here | Why |
|---|---|---|
| `trashed at` a moment | a day | date fields hold only a day |
| a write may carry its own provenance | `from` and `rank` yes, `at` only with a whole backup | an item brought in must not be due at once |
| `trash.empty`, an action | a list, then `node.purge` of what was shown | the set could change between the question and the answer |
| derived `:node/trashed` | a clause added to shown queries | section 11 |
| a query may say "include trashed" | it says so by naming Trash | no second syntax |
| automatic removal not decided | after 30 days, on by default, only what nothing refers to | owner's decision 2 |
| no switch | a setting per store | owner's decision 3 |
| a dialog when trashing a field or tag in use | none | owner's decision 4: deleting never asks |
| `node.restore` is free | renamed first | it was taken on 2026-12-26 |
| the outcome `purged` | `deleted`, and `absent` | plain words, and a repeated delete is not a failure |
| merge not covered | place, not content, and six rules | trash here and edit there would clash, lose the date or hide work |

---

## 14. What was checked

**Run, as prototypes in a scratch copy.** Not production code. Of the
repository's own tests only the two named below were run.

- The clause of section 7.4 against the real index: rows, counts, backlinks and
  pulled trees leave a trashed subtree out; a trashed tag still types its
  members; rows come back after a restore; it holds with no `sys.trash` node.
- The merge table of section 4, all six rules, both ways round, with rule 5
  over mentions, reference values and field keys. With three levels under the
  node, today's merge returns it without its children and the prototype returns
  all of them.
- The narrower read of `reach`: the kb query tests for read sets and walks pass
  with it (20 tests), and 12,000 random moves, tags and deletes with the Trash
  clause gave the same answer as a fresh index every time. 20 unrelated new
  rows: 20 re-runs without it, none with it.
- The refusal of the page's undo by a value lock; the docs template printing a
  trashed gap; a day planned under a trashed week and a trashed journal. Each
  is what the plan now avoids.
- The time to look for written ids (section 5).

**Measured by the readers before me, not repeated:** the other timings in
section 5.

**Read, not run:** everything else, in particular that the commit step placed
after the seed choices writes no choices, and that five rules are the only
readers of `tx.deletes` for removals. Phases 3 and 4 prove both.

---

## 15. The owner's decisions on this plan

The plan raised five questions, each with a recommended answer. On 2026-12-27
the owner agreed to the recommended answer to all five. The numbers below are
this plan's; "decision 1" to "decision 4" in section 13 are the four it was
written from.

| # | Question | Decision |
|---|---|---|
| 1 | With Trash off, may an agent's delete be final? The owner's first decision says an agent never deletes for good, the third says a delete is then final | Yes. Only a person can switch Trash off, and that is the person saying so. The other way was that an agent's delete asks a person there, which stops agents working on a store kept in git |
| 2 | When does clean-up ship? | On by default as decided before, but as the last release, after a few weeks of Trash without it. The first version that has it removes nothing for 30 days |
| 3 | Trash on or off for kb's own repository? | Off. Git is the way back there, agents delete often, and source code names gaps by id, which clean-up cannot see |
| 4 | Capturing after "Daily notes" or this week was deleted | It is brought back, whole, and kb says so. The other way was to refuse the capture |
| 5 | An event in Trash: does its copy in Google Calendar go at once? | Yes, and a restore publishes it again |

---

## 16. The two reviews: what was not taken

All eighteen objections held. These parts of the corrections they asked for
were not taken as written:

- **Refuse an add under a named parent that is in Trash.** Not taken.
  `CLAUDE.md` says additive edits are always allowed, on any node. The answer
  says the parent is in Trash, and the add starts its 30 days again. A capture
  is still refused, because nobody reads its answer.
- **A purge approved against the store's fingerprint.** `seen` is used instead.
  It exists for this, and it judges only the nodes that go; a fingerprint would
  ask again after any write anywhere, such as a calendar sync. Not covered: a
  new reference made while the question stands. The answer names it.
- **A batch judges emptiness on the node as it was before the batch.** Not
  taken. A batch plans each call on what the calls before it left, and the same
  two calls made one after the other do the same. kb's own writers no longer
  clear before they delete, which was the harm.
- **Keep the lock and leave its fields out of undo.** The other review's answer
  was taken, managed and not locked; undo leaves the fields out as well.
- **Count the days from the last change of core's settings node.** A look or a
  shortcut setting would move every date. A day of its own is kept, `since`,
  and it also covers the restored backup, so no root needs a new date there.
- **Mark `sys.f.weak` with a second mark, `needsPerson`.** That mark is gone;
  one guard covers it.
- **Bring a node back in a merge whenever the merge refers to it.** Only when
  the side that deleted it did not hold that reference. Otherwise every
  approved purge of a node still referred to would come back.
