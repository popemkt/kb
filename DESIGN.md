# `kb` — repo-native outliner datastore (design doc)

A Bun/TS tool living in this repo that persists an outliner graph as
git-friendly JSONL, exposes a datalog query layer, and
materializes markdown from queries. One action registry drives CLI and MCP.

**What this actually is** (answering the "graph db?" question): yes — a tiny
graph database plus application features, which is exactly Tana's and Logseq's
architecture. Logseq _is_ DataScript in memory (classic parses md → datoms; the
new DB version persists datoms in SQLite). Tana is a proprietary node graph
with supertags/fields/views as app features on top. We build the same shape,
minimal: a datalog engine over the nodes = graph engine; our node/field/tag
model = app layer.
Reactivity (TanstackDB-style live queries) is how Logseq's UI works —
`d/listen!` on transactions → re-run affected queries. Irrelevant for a
per-invocation CLI (fresh db each run); if we later add watch-mode or a server,
`d.listen` is the hook. Door left open, nothing built.

## Decisions

| Decision  | Choice                                              | Why                                                                                                                                                       |
| --------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name      | **`kb`**                                            | confirmed                                                                                                                                                 |
| Storage   | Backend-agnostic `Store`; **JSONL backend v1**      | exact round-trip, line-per-node git diffs. git-lfs rejected (stores blobs, doesn't make them mergeable); dolt-on-branch possible later as another backend |
| Query     | **Datalog** in memory, on kb's own engine           | the dialect a person can already know (Datomic's, DataScript's), run over the nodes themselves: nothing to build before a question                        |
| Surfaces  | **CLI + MCP over one action registry**              | action is the abstraction (harman pattern)                                                                                                                |
| Runtime   | **Bun**, no build step                              | the production `kb` tool (CLI, `kb ui` server, MCP) runs under Bun and may use Bun APIs (`Bun.serve`, `Bun.file`, …) where appropriate                    |
| Toolchain | **TypeScript 7 + Vite+ (`vp` 0.2.8)**               | vp owns lint/check/fmt/UI test; authoritative typecheck is `tsc --noEmit` — see [Runtime/tooling boundary](#runtimetooling-boundary)                      |
| Model     | **Everything is a node** — fields and tags included | Tana model; Logseq DB does the same (properties are first-class entities)                                                                                 |

## Workspace shape

kb is a **Bun workspace**. Every concept is a package under
`packages/<layer>/<name>`, named `@kb/<name>`, private, `version 0.0.0`,
publishing one curated barrel of named exports at `src/index.ts` (or
`"exports": {}` when it has no importable surface). It has two axes, and each
axis is stated in exactly one place:

| Axis      | Where it lives                    | Values                                                                                           | Means                               |
| --------- | --------------------------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------- |
| layer     | the folder under `packages/`      | `domain`, `contract`, `infrastructure`, `application`, `kit`, `extension`, `app`, `test-support` | which way dependencies may point    |
| `scope:*` | one tag in the package's `nx` key | `shared`, `backend`, `browser`, `test-support`                                                   | which runtime the code must survive |

Placement carries the layer because the layer is the thing a reader wants to
see without opening a manifest, and a `layer:*` tag beside the folder would be
a second copy free to disagree with it. Scope stays a tag: which runtime the
code must survive is orthogonal to where the code sits, and one package's
answer does not group it with its neighbours. `packages/`'s subdirectories are
exactly the `LAYER_ALLOWS` keys — `workspace-shape` fails on a folder that is
not one, and on any manifest that still declares `layer:*`.

```
packages/
  domain/          model  appearance  seed  plugin  datalog  query  views
  contract/        contracts  sandbox  extension-source  ext-sdk
  infrastructure/  store-jsonl  store-sqlite  tx-log  workspace-fs  …
  application/     operations
  kit/             ui-sdk  appearance-kit  scene  scene-gpu
  extension/       one package per family half: canvas  ext-canvas  canvas-ui  …
  app/             bundled  client  runtime  server  cli  mcp  webmcp  ui  test-kit
  test-support/    render-tests  ui-test-kit
```

The direction rules live in exactly one place, `harness/src/constraints.ts`,
and the harness applies them to what the code imports. There is no alias map:
`@kb/*` resolve as workspace packages through each package's `exports`, and a
package name never encodes its layer — moving a package between folders is a
`git mv` plus one `extends` path.

An extension's parts are separate workspace packages by runtime, colocated
under `extension/`: `@kb/canvas` owns the shared JSON Canvas document,
`@kb/ext-canvas` owns its backend plugin, and `@kb/canvas-ui` its browser
half, built against `@kb/ui-sdk`. A package has one `scope:*` tag, never a
per-entry scope. An extension package builds on domain, contract and kit,
and on another package's public barrel only inside its own family
([Extension families](#extension-families)). Third-party `.kb/extensions` use
the generated ambient `kb-ext-sdk` declaration, not workspace package imports.
The layer and scope matrices admit only directions used by package imports;
an empty compatibility edge is not a contract. `app` is the composition
root, while `test-support` reaches only the domain and app surfaces its
render harness actually drives, and the scene kit whose handle the UI test
kit's scene contract holds. The UI's intra-package matrix is a separate
zone contract; unused zone edges await the R1 view-point work rather than
changing the surface imports under that branch.

Nothing in the harness reads the Nx project graph. It supplied the tags, and
its dependency edges were measured to be manifest-derived only; the workspace
reader answers both questions without spawning `nx graph`. Nx remains the task
runner (`nx run-many -t typecheck`, `nx affected`).

A native app that kb ships beside its packages, such as the Android share
receiver, is **not** one of them either. It lives under `apps/<platform>`
with its platform's own build (Gradle for `apps/android`), outside the
`packages/*/*` workspace glob, so Bun, Nx and the harness never read it.
It imports no `@kb/*` code: it speaks to a store only over that store's
action wire, as any program does. Its toolchain is a flake dev shell
(`nix develop .#android`), not a host install.

The harness is **not** one of these packages. It checks the workspace's shape,
so it lives at `harness/` — root tooling, outside `packages/`, typed by
the root `@types/bun`, typechecked by the root Nx project `kb-workspace`, and
named in the `lint` and `fmt` scopes. That is why neither axis carries a
`tooling` row: the harness was the only thing that would have held one, and a
row that exists so the checker can be a member is a special case, not a
constraint. `boundaries` asserts the reverse — no file under `harness/` imports
`@kb/*` or resolves out of `harness/` — so the checker stays outside what it
checks.

Import edges are extracted with a parser (`oxc-parser`), not a regex: a
side-effect `import "@kb/x"` and an `export … from "@kb/y"` are both edges, and
a scanner that keys on the word `from` sees the second by accident and the
first not at all — a fence you can cross by choosing a syntax is not a fence.
The installed TypeScript is 7, whose native port exports only `version` and
`versionMajorMinor`, so `ts.preProcessFile` is not available to do the job.
dependency-cruiser and `@nx/enforce-module-boundaries` were both rejected for
the fence itself: they take path-pattern rules, which would mean generating a
mirror of the tag matrix — the thing `4b63dff` removed.

One restriction the package graph cannot see is the **isomorphism fence** — a
`scope:shared` package runs in the browser too, so it may not import `node:*`,
`bun:*`, or `@effect/platform-bun`. It is stated once, beside the matrix in
`constraints.ts`, and the same `boundaries` check applies it to every import
under a shared package's `src/`. `.oxlintrc.json` carries no boundary knowledge:
it is categories plus the rules beyond them, and the only `overrides` are the
test-file and `.d.ts` file classes.

A package named in `STANDALONE`, beside the matrix too, is kept as a vendored
library is: it reaches no other `@kb/*` package, in its manifest or by any
import, a test's included. The datalog engine is the one
([Query layer](#query-layer-horizontal)).

## Runtime/tooling boundary

The backend runs on **Bun** in production; the toolchain around it is **Vite+
(`vp` 0.2.8) + TypeScript 7**. The two are deliberately separated:

- **Bun is the production runtime.** `bin/kb` is a bash shim
  (`#!/usr/bin/env bash`) that `exec`s Bun on `packages/app/cli/src/main.ts`, the
  one process entrypoint; the `kb ui` server uses
  `Bun.serve`/`Bun.ServerWebSocket` as the listen/WS/`Bun.file` boundary while
  routing, assets, and the subscription hub are Effect programs; the store
  streams with `Bun.file`/`Bun.write`; `Bun.hash` powers change detection.
  These are appropriate Bun APIs and stay.
- **Root scripts are the entrypoints.** A fresh shell can run each with no
  prior setup:
  - `bun run typecheck` → `nx run-many -t typecheck`, one `tsc --noEmit` per
    package against `tsconfig.base.json`. This is the authoritative typecheck,
    and the pre-commit hook runs it as part of `verify`.
  - `bun run lint` → one
    `oxlint --config .oxlintrc.json --type-aware packages harness` over the
    whole workspace. Type-aware linting is on: `oxlint-tsgolint` is a
    declared devDependency, which is what makes its platform binary
    (`@oxlint-tsgolint/darwin-arm64`) install.
  - `bun run test` → `bun test packages`
  - `bun run test:ui` → the Vitest `test` script of every `scope:browser`
    project (`nx run-many -t test --projects=tag:scope:browser`)
  - `bun run test:dst` → the deterministic simulation sweep
  - `bun run knip` → the hard, unbaselined dead-code report for cleanup work
  - `bun run harness` → repository constraints plus the shared lint/Knip debt
    ratchet
  - `bun run verify` → typecheck + format check + harness. The harness ratchet
    runs the lint, so its errors and its warnings come from one run, and holds
    Knip admission until its lane reaches zero
- **Two runners, split by package, not by file.** Every `scope:browser`
  package (`@kb/ui`, the kit, each family's UI half, and `@kb/ui-test-kit`,
  the DOM and GPU stand-ins their tests share) runs on Vitest, because
  its suite needs happy-dom, `vi.mock` hoisting and fake timers; everything
  else runs on `bun test`. `bunfig.toml`'s `pathIgnorePatterns` keeps the
  browser packages out of `bun test` by folder instead of naming files, and
  `harness/tests/browser-scope.test.ts` holds those folders to the scope
  tags.
- TypeScript 7 removed `baseUrl`. `tsconfig.base.json` holds the flags, two
  runtime presets hold the runtime keys, and each package declares only its
  `include` and no `paths` beyond `@kb/ui`'s intra-package `@/*`.

### Compiler strictness contract

Three files, three jobs. `tsconfig.base.json` owns compiler strictness and
nothing else — no `target`, `module`, `moduleResolution`, `lib`, `jsx`,
`paths`, `types`, or `include`. Two runtime presets extend it and own the
runtime keys: `tsconfig.bun.json` (Bun target/module/lib, `types: ["bun"]`,
`allowImportingTsExtensions`, `noEmit`, and the one authored copy of the
`@effect/language-service` plugin block) and `tsconfig.browser.json` (DOM lib,
`jsx`, no Effect plugin). A package tsconfig names its `include` and the preset
its `scope` tag selects — `scope:browser` gets the browser preset, every other
scope gets the Bun one — and declares a compiler option only when
`SANCTIONED_TSCONFIG_DELTAS` in the harness records why it cannot be
inherited (today: `@kb/render-tests`'s DOM `lib`, `@kb/ui`'s `@/*` `paths`).

#### Effect diagnostic severities and their file scope

The `@effect/language-service` plugin block in `tsconfig.bun.json` is the one
place both the Effect severities and their file scope are authored, and every
`effect/*` rule sits in exactly one of two lanes:

- **counted** — `suggestion` in `diagnosticSeverity`, tallied by the ratchet
  ledger, promoted when its count reaches 0;
- **promoted** — `error`, so a new occurrence fails `bun run typecheck`.

Promotion carries a file scope, because the claim does. The Effect-native
preference group says "model this control flow as an Effect", which is a
statement about how kb's production code is written; a `test("…", async () =>
…)` callback is a test-runner calling convention, not kb modelling anything. So
a promoted rule is an `error` under a package's `src/` and stays a `suggestion`
everywhere else, expressed as the plugin's single `overrides` entry:
`include: ["packages/*/*/src/**/*"]` and no `exclude`. The harness lives outside
`packages/`, so that file scope already excludes it; a carve-out beside the
include would be a second list to keep in sync. That is the same scope
`countsTowardRatchet` applies while a rule is still counted — see "Ratchet
scope" — so a rule keeps its meaning as it crosses lanes.

The alternative — a second `tsconfig.bun.test.json` preset with a
`tsconfig.test.json` per package — was rejected: `plugins` does not merge
across `extends`, so the test preset would have to restate the whole plugin
block, and two hand-synced copies of the severity map is exactly the mirror
[Rule 1](AGENTS.md#rule-1--abstraction-before-addition) forbids. The per-path `overrides` keep one authored
block, one tsconfig per package, and one `nx typecheck` target per project.

Harness check `effect-severity-lanes` holds the shape: exactly one override,
carrying an `include` and no `exclude`; an override that only ever promotes
`suggestion` to `error`, never relaxes; and no rule both promoted and present
in the ratchet ledger.

The contract only reaches a file some `tsc -p` project includes, so harness
check `typecheck-scope` asserts that every TypeScript file in the workspace
falls in exactly one typecheck project's `include` — one per package plus the
harness — the same question `lint-scope-coverage` asks of the lint scopes,
asked through the same reader.
A package that grows a directory and forgets to include it would otherwise
keep a green `bun run typecheck` over code nothing checks.

The table below is the single source of truth for strictness; harness check
`tsconfig-contract` parses it live and asserts `tsconfig.base.json` matches it
bit-for-bit, that neither preset redeclares a base flag, and that no package
redeclares a key its base or preset already owns.

| flag                               | value | status   |
| ---------------------------------- | ----- | -------- |
| strict                             | true  | active   |
| noImplicitOverride                 | true  | active   |
| noUncheckedIndexedAccess           | true  | active   |
| noFallthroughCasesInSwitch         | true  | active   |
| verbatimModuleSyntax               | true  | active   |
| noUnusedLocals                     | true  | active   |
| noUnusedParameters                 | true  | active   |
| noImplicitReturns                  | true  | active   |
| allowUnreachableCode               | false | active   |
| allowUnusedLabels                  | false | active   |
| noUncheckedSideEffectImports       | true  | active   |
| erasableSyntaxOnly                 | true  | active   |
| forceConsistentCasingInFileNames   | true  | active   |
| useUnknownInCatchVariables         | true  | active   |
| skipLibCheck                       | true  | active   |
| exactOptionalPropertyTypes         | true  | deferred |
| noPropertyAccessFromIndexSignature | false | rejected |

`exactOptionalPropertyTypes` is deferred to `d1`/`d2` code drains (17 backend +
31 UI violations recorded in `reports/measurements.md`).
`noPropertyAccessFromIndexSignature` is rejected (plan D9; 114 backend + 239 UI
violations, style-only with no soundness gain).

### Ratchet scope

The ratchet ledger (`harness/lint-warn-baseline.json`, harness check
`lint-warn-ratchet`) ingests oxlint, Effect diagnostics, and Knip. Every
collector reports health alongside findings; an execution or decode failure is
a gate failure, never an empty result. The lint collectors measure different
file sets on purpose.

- **oxlint** counts every warning over every linted file: the collector runs
  the root `lint` script itself, so the lint scope is authored once and the
  ledger cannot drift from what the gate lints. Where a rule means something
  different in a test, that is said once in `.oxlintrc.json` `overrides` — the
  file glob is the scope, and the ledger just follows it. An error fails the
  same check, so `verify` lints once.
- **Effect's diagnostics** are the ones `bun run typecheck` prints: the
  patched `tsc` already reports them for every project, and Nx keeps what each
  printed, so the ledger reads that answer and compiles nothing again. They
  have no per-file severity, so the scope lives in the collector instead.
  Correctness-severity diagnostics count wherever they appear.
  Suggestion-severity ones — the Effect-native preference group
  (`asyncFunction`, `globalConsole`, `globalDate`, `globalTimers`,
  `processEnv`, `globalRandom`) — count only under a package's `src/`, which
  is kb's production code.
- **Knip** contributes one stable identity per dead-code finding to the same
  blocking ledger. Its raw script remains a hard report for cleanup work;
  normal admission compares the complete decoded finding set with the
  committed lane, so both rises and partial improvements require an explicit
  `bun run harness:snapshot` update.

Path-keyed debt follows renames detected by `git diff --find-renames` at its
default similarity. The base count moves to the new path in every lane; a
move that gains debt still fails, and an undetected rename fails as before.

The module-design measures are two: `surface` counts distinct public
barrel names (type exports included, aliases by their exported name, a
namespace as one name); `family-names` counts AST string and identifier
occurrences equal to a declared family id or beginning with its dotted
prefix, under the core layers in `CORE_NAME_LAYERS`. Comments do not count.
Property access names and property declarations/signatures do not count.
Shorthand and computed names count. Plain object keys do not, so a
table keyed by family names can go undetected. String types used as indexed-access keys, Pick/Omit keys or the
excluded keys of an Exclude over keyof do not count; value strings still do. Family ids come from the same
declaration reader as `extension-families`. The same lane also checks the
`sys.*` ids that a family seeds or retires. It compares each file in the
five core layers with its source at the fork using the same words on
both sides. The harness warns about production line growth and names the
contributing files separately for core and the page toolkit (`kit`).
`surface` is a size, not debt, so it is not a ledger lane: a package's width
fits the `surface` budget ([Budgets](#budgets)), whose default for a package
without an entry is the budget's declared default.
`family-names` is debt: once present in the fork-point ledger, its counts may
only fall, with no exceptions. The introducing commit initializes debt lanes
against a base without them.
The `single-family` lane joins production imports (type imports included) to
the source declarations exposed by package barrels. Named exports and aliases
resolve through local re-exports; namespace and dynamic imports conservatively
consume all exposed names. Test files never contribute consumers. A file in
`SINGLE_FAMILY_LAYERS` with nonempty consumers belonging only to one extension
family contributes one debt entry. Internal production imports count, while
direct re-export statements forward identity without adding a consumer.
Namespace-member width and served SDK membership remain outside this minimal
graph. The `cohesion` lane measures excess disconnected importer groups in
files above `COHESION_MIN_LINES`. A group qualifies only at
`max(COHESION_MIN_IMPORTERS, ceil(total distinct file importers *
COHESION_IMPORTER_FRACTION))`; the constants live in `constraints.ts`.
The sensor uses the same production symbol-consumer graph and freezes its
current findings in the ledger. This is a calibrated heuristic, not a
semantic verdict: it passes stage/verbs and flags operations/actions, while
plugins/contracts-actions fall below its group threshold. That limitation
and the current flagged files are recorded as a gap.
The `off-graph` lane counts, per production file, the uses of the APIs
`OFF_GRAPH` names, read from the parsed module by `harness/src/off-graph.ts`.
What is off-graph, why the boundary stops at infrastructure, and the marker
each such file carries are stated in AGENTS.md → Rule 1.

The lazy-import policy is one entry-to-forbidden-closure table, `LAZY_FENCES`
in `harness/src/constraints.ts`. The UI row fences the issuer's chunk;
its meaning is stated in [DESIGN-UI](DESIGN-UI.md#extension-ui-halves).
The CLI row measures the command dispatcher (`cli.ts`): `main.ts` already
loads that dispatcher dynamically for launch validation, so using the launcher
would hide the command's eager imports. The dispatcher holds the command
table, every command by name with the module under `cli/src/commands/` that
declares it, and loads only the invoked command's module (every one for help);
the CLI row forbids an eager import into `commands/`, so a command's options
and parsers load with that command alone. The CLI row fences the dependency
itself. Its current violations form the `lazy-fence` ledger lane, keyed by
importing file and specifier. The `cli-closure` budget
([Budgets](#budgets)) holds total emitted bytes and
distinct source modules across the dispatcher's entire static output closure,
including shared chunks and excluding dynamic imports. A measurement build
uses Bun splitting, whitespace minification (removing path-bearing comments)
and its metafile; output filenames are not policy. The lazy-fence lane must
match reality, and its debt may only fall after its introducing commit.
`harness:snapshot` regenerates it; an unresolvable source import or missing
metafile output fails the collector. This check does not change release layout.

### Budgets

A budget is a reviewed ceiling on a size that may grow: a package's public
surface (`surface`), the CLI's eager graph and the cost of saving and querying
directly (`cli-closure`, whose `saveModules` counts all emitted inputs and
`saveBytes` counts their kb workspace bytes), what every visit
to the page downloads (`page-eager`: its eager bundle's `bytes` and
`files`, and its query engine's `worker`). It is not debt, so it is not a ratchet lane, and the
ledger holds no copy of what it measures; the measure is computed where it
is checked, and the ceiling is the one statement of the limit.

A ceiling is a sum, so that two changes that each raise it compose by
addition and merge by construction, with no merge driver and no setup in a
clone or in CI:

- `BUDGETS` in `harness/src/constraints.ts` names every budget and its
  default, the ceiling of a key with no base entry.
- `harness/budgets/<budget>.json` is the base: per key, a `limit` and the
  `reason` for it.
- `harness/budgets/changes/<date>-<slug>.json` is one change: a nonempty
  `reason`, an optional `pr`, and `raise`, the nonzero integer delta it adds
  per budget and key. Each change is its own file, so parallel changes add
  different files and never touch the same line.
- A key's limit is its base limit (or the default) plus the sum of every
  change's delta for it. `harness/src/budgets.ts` is the one reader;
  `bun harness/src/budgets.ts limit <budget> <key>` answers it for a
  measurement that runs outside the harness (`page-bundle.test.ts`).

The test that measures a size fails when the measure passes its limit. The
ledger does not read at all, and so fails every reader, when a base or
change file does not decode (a base entry is an integer `limit` and an
optional string `reason`) or a change names a budget `BUDGETS` does not
declare. The harness's `budgets` check also fails when a limit is higher than at the
ratchet's fork point by more than the changes added since: a ceiling rises
only through a new change file, never by editing the base or an earlier
change, and removing an entry cannot silently restore a higher default.
Folding changes into the base keeps every limit and so passes.

Rejected rules are recorded here with their measured count, like rejected
compiler flags: `oxc/no-map-spread` (14 sites) — a micro-optimisation for
`Array.prototype.map` callbacks that spread; kb's arrays are small, the
rewrite (`Object.assign` or field-by-field copies) is less readable, and
refrepo keeps it at `warn` only because it never measured it.

The reason is what the suggestion lane claims. `asyncFunction` says "model this
control flow as an Effect"; that is a statement about how kb is written, and a
`test("…", async () => …)` callback is a test-runner calling convention, not kb
modelling anything. Counting those made 235 of 303 `asyncFunction` hits
untouchable-by-design, so the ledger's largest number could only ever move by
re-snapshotting — a rule nothing can satisfy is a rule nothing enforces.
`countsTowardRatchet` in the harness states the split once, and
`ratchet-scope` is its red case.

Promotion carries the same scope. A suggestion rule that reaches 0 in `src`
but still has hits outside it _is_ promotable, because the severity flip in
`tsconfig.bun.json` is file-scoped too — see "Effect diagnostic severities and
their file scope". The collector and the plugin state one scope, not two: a
package's `src/`, with nothing carved out of it.

## Supply chain

Child process environments are owned by `@kb/child-process`; runtime and
source transport derive their environments from that one mechanism.

- Every internal dependency is `workspace:*`; every external dependency is
  `catalog:`. The catalog in the root `package.json` is the only file that
  names a version, with no exceptions; the vite alias twin lives in the catalog
  and the harness asserts it tracks `vite-plus`.
- One `bun.lock`. CI installs with `--frozen-lockfile`.
- `bunfig.toml` `[install]` sets `minimumReleaseAge` (3 days) and an explicit
  `trustedDependencies` allowlist, which is empty: nothing in this tree runs
  code at install time.

### Runtime launch contract

A repository's files are not authority over kb's runtime or private data: Bun
reads no dotenv file and no `bunfig.toml` for kb, whatever directory it starts
in. kb's CLI has one build, `bin/build-cli`, in two forms, and each keeps that
its own way:

- **JavaScript** (`cli.js` and its chunks) runs on any Bun on any supported
  platform. The checkout and the release's bundle run it through `bin/kb-bun`,
  which passes the exact arguments in
  `packages/infrastructure/child-process/src/kb-launch-flags.txt` and clears
  `BUN_OPTIONS`. An external wrapper that starts Bun itself must do both.
- **The program** (`kb.aot`) is the same CLI compiled to machine code by
  `bun compile`. It runs only on the Bun and the platform it was built with,
  so what ships it says which: the Nix package pins both, and a release has
  one archive for each platform it is for ([docs/ci.md](docs/ci.md#releases)),
  `kb-<version>-<platform>.tar.gz` with the platform named as Nix names it,
  whose `lib/kb/bun-version` holds the exact Bun version, alone on its line.
  Its launcher refuses any other version, exit 78, naming both; a wrapper that
  brings its own Bun compares the file when it is built. Its flags are
  compiled in from the same file, and it runs no preload. It may load code
  from disk, which is how a root's trusted extensions run.

Beside either form the build writes `lib/kb/launch-flags`, what a launcher
gives Bun before that file, one argument per line: the arguments above for
`cli.js`, `--aot-program-file` for `kb.aot`.

`@kb/child-process` holds the contract for both: `thisLaunch` is how this
process was started, `kbLaunchError` why it may not run so, and `kbCommand`
the command that starts the same kb again, which is how a surface serves a
root (`selfLaunch`). A package's launcher names its `lib/kb` in `KB_PKG_ROOT`:
that is where kb finds the UI it serves, and the program finds itself.

The CLI entry compares `process.execArgv` with the contract (no missing or
extra arguments) before importing the CLI or its runtime. A detectable
unprotected launch exits 78 with `kb: unsafe Bun launch` and the required
arguments. This cannot undo code a Bun preload ran before entry JS, or
authenticate process state that already-executed code forged: the launchers
provide prevention.

`KB startup contract` runs the same properties over every launcher (the
checkout's, and a release's in both forms): a hostile directory configures
nothing, a kb starts the same kb again, and a view's code runs in the sandbox.
Whoever builds a package adds it to that suite by naming its `kb` in
`KB_PACKAGE_BIN`: Nix's install check, and `bin/release-smoke` for each
archive.
It also proves that the hostile dotenv and preload fixture really runs without
protection, and that missing or extra startup flags refuse before a store
opens.

## Spec-first changes

This file is the spec; the code is one materialization of it. A change edits
the spec section first, in the same change and earlier in commit order, then
the code follows. If the section cannot be written, the code cannot be written:
vagueness in prose is the cheapest place to discover an under-specified
decision, and vagueness in code is the most expensive. When the implementation
wants something the spec does not authorize, that is a signal to revise the
spec — not a licence to expand intent quietly in the implementation.

When the spec must temporarily lag the code, the lag is written down first: a
`#gap` node and a `// GAP [[id]]` marker (see
[Drift markers and gaps](AGENTS.md#drift-markers-and-gaps)). The goal is
not zero drift; the goal is visible, intentional drift.

## Testing doctrine

The long form of the evidence behind this section is
`docs/waves/2026-09-03/reports/recon-refrepo.md` §4; what follows is the
part that governs kb.

**Properties are design artifacts, not test volume.** A property states a
falsifiable domain claim, and falsifiability runs from the **rejecting** side:
an accept-everything round-trip is not a property. Three anti-patterns are
named so a reviewer can cite them:

| anti-pattern       | shape                                                                                  | why it has no power                                    |
| ------------------ | -------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| TAUTOLOGY          | the oracle re-implements the function under test                                       | passes for every implementation, including a wrong one |
| STRUCTURAL         | asserts what the type system or `Schema` already guarantees                            | the negation is unrepresentable                        |
| quantifier theatre | `fc.constantFrom` over two or three values, or a filtered generator wearing a `forall` | claims coverage it does not have                       |

The keeper classes are metamorphic relations (idempotence, injectivity,
invariance, erasure — `store-roundtrip`, `order`, `mentions` are all of this
kind), fail-closed backstops, precedence, conservation/projection, and
cross-function agreement. Mutate one field and assert the rejection _names the
violated path_. Determinism is mandatory: no wall clock, no unseeded
randomness, fixed seed in CI, and a failure prints seed plus counterexample. A
pure function is not by itself a reason to write a property.

**A test reads no wall clock it does not hold.** The default lane runs its
files four at a time (the root `bunfig.toml`), so a file's wall time
includes whatever the other files took from the machine. What a test means
by time takes one of three forms:

- **A cost budget is CPU time.** An operation held to a budget, such as the
  canvas at D7's scale or a parse that must stay linear, is measured with
  `@kb/test-kit`'s `cpuCost`, which counts the CPU time the test's own
  thread spends and none of the time it waits for a core. A budget is set
  well clear of both today's cost and the regression it guards against.
- **"Before its timeout" is read off a clock the test drives.** A timeout
  that runs on Effect's `Clock` runs on `TestClock`, and a host that takes
  its timers (`RemoteIndex`'s `Timers`) gets the test's timers. A test then
  moves time to just short of the timeout, or ends the budget at once, and
  reads the result, so no outcome depends on load.
- **Across real processes, the line is half the timeout.** Where the
  timeout belongs to another process the test cannot reach, the test sets
  it far above anything else the test waits for and asserts on half of it.
  Waiting out the timeout still fails, and load does not.

Bench-lane files (`bun run bench`) print wall time and are held to nothing
but comparisons made within one run.

Bun tests waiting for an observable result use `until` from `@kb/test-kit`.
The probe retries on `undefined`. The runner owns the timeout and stops any
pending wait when the test finishes, reporting what it was waiting for.
An ended wait stays pending so the test body cannot resume during teardown.
Tests register resource cleanup with the runner before waiting.

**Coverage is a signal, never a gate.** It may be reported; there is no
"fail below N%" check and there will not be one. Chasing a percentage
manufactures exactly the noise this doctrine forbids.

**The mutation score is advisory.** Stryker runs weekly (`kb-mutation.yml`,
re-testing changed code; monthly in full) over `@kb/model`, `@kb/datalog`,
`@kb/query` and the CLI's argument mapper, with no `thresholds` block. A
mutant is run against its own package's tests, the only ones that can see it
(the lane's plan and why: `harness/src/mutation.ts`). The run seeds fast-check
(`KB_FAST_CHECK_SEED`), so its survivor list is reproducible. It is a sensor a
human reads to find a missing test, not a merge blocker: a gate that slow gets
routed around, and a score is not a claim about any one change. The harness's
`advisory-signals` check holds both halves.

**Size is a signal; boundaries and branching are the gate (L1/L2/L3).**

- **L1 — structural, hard (`error`).** Cross-unit coupling: import cycles,
  layer direction, a unit reaching past another's public surface. Mechanical
  and non-negotiable.
- **L2 — within-unit sensors, two tiers.** _Branching_ sensors (`complexity`,
  `max-depth`, `max-nested-callbacks`) are hard, because they measure shape
  directly; the caps are refrepo's (`complexity` 20, `max-depth` 5,
  `max-nested-callbacks` 4). _Size_ uses the hard line-count backstop and parameter
  limit in `.oxlintrc.json`, plus the function-length warning ratchet.
  Function-length and callback-nesting are measured over `src` only: a
  `describe`/`test`/`fc.property` body is the runner's structure, not a unit
  kb wrote. A long but flat body of well-named steps is good code.
- **L3 — cohesion, advisory.** "Is this one responsibility?" is a review
  judgement, never a merge blocker.

A unit may be long; it may not be tangled.

## Domain typing — Effect `Schema`

Once a domain value is parsed, narrowing on its discriminator hands back the
right field shape with no further checks: no `!`, no `as`, no field that
"exists for one variant but not another".

- **An id is never the empty string.** A `NodeId` — and every binding whose
  name or type says id or key (`nodeId`, `canvasId`, `afterSiblingId`,
  `focusId`, `instanceKey`) — is present or absent, never present-and-empty.
  So an id is tested with `!== undefined` / `!== null`, and `""` carries no
  meaning the code may branch on. Display text is the opposite: a label, a
  colour, a title or an error message can be present-and-empty, which is a
  state the UI decides about, so `@kb/ui`'s `lib/text.ts` (`hasText`,
  `textOr`) owns that test in one place.
- **No optional-where-discriminated.** If a field is sometimes present and the
  rule for when it appears is encodable, do not write `field?: T` — lift the
  rule into a discriminator. `KbNode.order?` is the case that looks like an
  exception and is not: absence is a real state with no rule to encode. A node
  is unranked until a commit writes its sibling group, and a node handed to the
  store without a rank, or written outside kb, is exactly that; the store ranks
  it on that commit ([Sibling ranks](#sibling-ranks)), so no reader waits for a
  migration to make the field total. What stays one test is the asking: no
  reader compares `order` against `undefined`; `rankOf` (a `NodeRank` union) is
  the one way, and `KbNodeSchema` declares `order: optionalKey(NonEmptyString)`
  so absence is the only way to be unranked.
- **Discriminators are literals**, never `Schema.String`. `PropValue.t`,
  `ActionReceipt.status`, `ServerMessage.op`, `MemberReason.kind` and
  `DomainError.code` are the model's discriminators and each is a literal
  union; a `switch` over one is exhaustive by construction.
- **One canonical schema, never re-declared inline.** A shared shape is
  declared once and referenced. An inline copy that drifts by one field is the
  classic way to drop data on a round trip.
- **Parse `unknown` at every boundary.** A boundary's parameter is `unknown`
  and its first act is a decode; that is validation, not a cast. Finding
  yourself writing `node.props[id]!` means the schema is too loose — tighten
  the schema, do not bypass the type.
- **A node-backed config decodes through one Schema, and says what it
  ignored.** A graph view node and a view frame are the same kind of
  thing — a node whose props configure a projection — so both decode through
  `@kb/model`'s `node-config` rather than a hand-written branch per field. A
  config declares a table of slots; a slot names the field node it reads, the
  **carrier reader** that projects the stored `PropValue[]` to one candidate,
  the **carrier writer** that stores a value back (`SlotWrite`: each field it
  reads, replaced whole), the `Schema` that says what is legal, and the value
  used when the store says nothing. Carrier and validity stay apart: "the
  first `num` value of `lens.max-nodes`" is a projection, "positive and
  whole" is the schema. A default has exactly one home — the slot, beside the
  shape it defaults to — never the ontology _and_ the function. A slot reads
  back what it writes, so a setting is written in no second place: a new
  graph view node's props (`encodeNodeConfig`) and a frame toolbar's edit
  (`frameSettingWrite`, through `encodeNodeSetting`) are the slots' writes,
  and every slot table's tests hold the round trip.

  The malformed-input policy is part of the mechanism, not per call site:

  - An **absent** prop is _unset_. The declared default applies, silently.
  - A **present** prop the slot cannot read — wrong carrier, or a value the
    schema rejects — falls back to that same default **and is reported**,
    naming the field node and what was expected. Nothing throws: a bad prop
    must never make a graph or an outline unopenable.
  - Props are multi-valued, so a **multi-valued** field decodes per value —
    one bad clause is reported by its index and the readable ones survive —
    while a **single-valued** field is one value and decodes whole.
  - An element that decodes to `null` contributes nothing and is _not_
    reported. That is how a documented sentinel says "explicitly empty": the
    `none` source option stored in `lens.edge-kinds` means no edges, and is a
    value, not a mistake.

  A decode reports to the sink its caller passes; `@kb/ui` passes its log
  seam (`lib/log`). Surfacing them in the
  UI the way `resolveOntology`'s warnings are surfaced is
  GAP [[01M1XF1NA2RBAX1E6NNX6PMZ6N]].

## Data model — everything is a node

```ts
type NodeId = string; // ULID, or "sys.*" for seeded system nodes

interface KbNode {
  id: NodeId;
  text: string;
  props: Record<NodeId, PropValue[]>; // key = FIELD NODE id, not a string
  children: NodeId[]; // ordered outline
  order?: string; // fractional sibling rank; absent until a commit ranks it (see Sibling ranks)
  createdAt: string;
  updatedAt: string;
}

type PropValue =
  { t: "str" | "num" | "bool" | "date"; v: string | number | boolean } | { t: "ref"; v: NodeId };
```

- **Fields are nodes.** A field is just a node typed `sys.field` (e.g. node
  `01J..X` text "status"). `props` keys are field-node ids, so fields are
  reusable anywhere, renameable in one place, and carry their own props
  (a description, allowed values) as every node does. Attaching any field to any node is
  legal — tags only _template_ fields, never restrict them (Tana semantics).
- **Tags (supertags) are nodes** typed `sys.tag`, holding a `sys.f.fields`
  prop listing field-node refs they template. Applying a tag = adding a
  `sys.f.type` ref prop. Multiple tags per node allowed.
- **A tag extends tags** (`sys.f.extends`, many, in order: a setting of
  every tag, and an additive list on a seeded one), and a node of it is a
  node of each. A node's _chips_ are its `sys.f.type` refs; its _kinds_ are
  those tags and their chains, and every question of membership is asked of
  the kinds (`kindsOf`, `isA` in `@kb/model`'s `tag-kinds.ts`, the one
  reader). A chain (`tagAncestors`, the field's `refChain`) is the tag, then its parents breadth
  first in declared order, each once, so a diamond reaches a shared tag once
  and a cycle ends where it closes; nothing graph-shaped throws. Nearer
  wins wherever a chain is read in order: a node shows its tags' own fields,
  then their ancestors' (`templateFieldsOf`; a tag cannot drop a field it
  inherits), opens in its own tag's view before an ancestor's (`tagViewsOf`),
  is a target of a field that targets an ancestor (`allowedRefIdsOf`), and a
  member of an ontology that includes one. Inheritance is read, never
  copied, so a field a family adds to its tag reaches every subtype at once
  (the seed unions what it ships into a seeded tag's additive lists, after
  the person's).
- **A tag shapes the nodes it is on** (tag behaviours). Six settings,
  fields like any other, say how; five are on every tag (`sys.tag`'s
  template) and one on every field (`sys.field`'s). Each is read along a
  node's kinds, nearest first (`kindsOf`), as templates are. Title and
  check are read where the node is drawn. The required `tags` family owns
  child tag and fill from.
- **On tagged.** A family's declaration can add values and child rows
  through `graph.onTagged`. Adds (including imports) and edits that change
  tags run each enabled family's rule once in declaration order. The
  initial edit decides whether the rules run. Each sees the original node
  and the preceding result, even if a rule restored the old tags. A family may also remove rows
  when a tag goes. The new rows do not trigger the rules themselves.
  The page and server plan with the same rules. Locks and other checks
  see the whole change, which saves and undoes together. Pasting existing
  rows and importing a canvas name their source as `import`. Adding an
  outline by command or action is an ordinary add. The planners leave
  complete records alone on undo, restore, merge and raw `@kb/client`
  commits. Undo or redo travels on the page's action envelope. Only
  a person's own history may replay a change of tags. An unidentified
  page can still undo ordinary edits. The update input cannot switch
  off the rules.
  - **child tag** (`sys.f.tag.childTag`, on a tag; many, its values tags).
    A node added under a node of the tag also gets these tags, after the
    ones the add names, each once. It is part of `planNodeAdd`, so every
    add gets it: `node.add`, `node.addTree` (an outline paste), a family
    planning its own (a day's periods, a canvas import) and the outline's
    Enter. Moving a node under one adds nothing.
  - **fill from** (`sys.f.fillFrom`, on a field; one, its value a field).
    When a node gains a tag, on an add or a `node.update` whose
    `sys.f.type` gains it, each field the gained tags template (their
    chains included, `templateFieldsOf`) that the node holds no value of
    and whose field node names a field to fill from takes the values of
    the nearest ancestor, parent first, that holds values of that field the
    field can hold (`conformsToType`: its kind and form), the first only
    for a one-valued field. A field that names itself copies its own value
    down; a date field that names days' period field
    (`sys.f.days.key`) takes the day the node sits under, since a week's
    or year's key is not a date and the walk goes on past it. Core names
    no family: it reads the field it is told to.
  - **Template rows** belong to the required `tags` family. A tag's
    template page (`ext.tags.template`) names the tag by id. It is an outline under
    `sys.tags.templates`. Its children keep their real tags. Shown queries
    and search leave this tree out. The tag's own children and field list
    stay where the person put them. Giving the action a row as `from`
    copies the row and its children onto the page. When the parent has
    the tag it remembers the originals as its own rows. Update leaves
    them alone and taking off the tag keeps them. Offering a supplied row
    makes it and its children personal across all tags.
    Gaining a tag appends its rows after the note's own. Ancestors come
    first, then direct tags in order. A contextual reference keeps its
    target, once across all the templates. Imports and rows under Templates
    do not expand templates. A template cannot supply itself again through
    its copies, even through a second tag.
    `ext.tags.preview` counts additions, edits, removals and affected
    notes. `ext.tags.update` takes those counts and checks again at the
    write, for one note or for all notes of one tag. It applies that tag
    and its ancestors, or every tag on the one note. An untouched copy follows
    the source’s text, fields, order and nesting, keeping its id. One whose
    source went away, as when its tag is taken off, goes through ordinary
    removal. A row the person added or changed keeps its
    place and its ancestors. Those headings still receive new children,
    and an untouched heading can still follow its own text and field changes.
    The note remembers source and copy ids in `sys.f.tags.supplied`, even
    when a person deleted the copy. That row stays gone. Each copy's
    `sys.f.tags.source` records the content and placement last supplied,
    including its own sibling rank but ignoring folding and commit stamps.
    These hidden text values keep no
    node alive. A mismatch never authorises overwriting the row.
  - **title** (`sys.f.tag.title`, on a tag; one, text). How a node of the
    tag is named on the page: a template whose `[[id]]` references name
    fields (`[[sys.f.node.text]]` is the node's own text) and whose other
    text is literal. A node's title (`nodeTitleOf`) is the template of its
    nearest kind that has one, each reference replaced by the node's
    values of that field as text (a ref value by its target's title, the
    values joined by ", "), once every field it names holds a value;
    until then, and with no template, it is the node's text. It is a
    display rule, never a write: the stored text stays the person's, and
    editing a row edits it. A row draws the title while no one edits it, a
    reference to the node is labelled by it, and search finds a node by
    its stored text or by its name, the title read as plain words
    (`nodeName`, so `with Rob` finds `Check up with [[id|Rob]]`), and
    answers with the title (`graph.search`,
    every index implementation alike; DESIGN-UI.md → Panes and layouts →
    titles from fields). A reference names a field by id, so renaming the
    field changes no title's meaning.
  - **checkbox** (`sys.f.tag.check`, on a tag; one, its value a field) and
    **checked value** (`sys.f.tag.checkedValue`, on a tag; one, its value
    a node, an option of that field). A node of the tag shows a box tied
    to that field: the box is checked when the node holds the checked
    value, or `true` for a checkbox field, which needs no checked value
    (`checkOf`, the nearest kind that names a check). The box is drawn
    from the field and holds no state of its own, so a value set
    anywhere (`kb set`, an agent, the field's own row, a family) checks
    it, and checking it writes the field: one `node.update` whose edit
    `checkEdits` plans (the checked value set; unchecked, `false` for a
    checkbox, which is what the checkbox's own toggle and the checklist
    family's `done` write, and the checked value unset for any other
    field). There is no check action: the box is the field's, and the
    field's write is `node.update`, which every surface reaches. A
    checkbox field of a family, such as checklist's `done`, is a box
    once a tag names it.
  - **document** (`sys.f.tag.document`, on a tag; one, checkbox). A node
    of the tag is a markdown document (`isDocumentOf`, the nearest kind
    that says either way, so a tag that extends a document tag may say it
    is not one). Its text is the whole document: one string, stored as
    written, and nothing reads it into child nodes, strips it or rewrites
    it. What it changes is read, never written:
    - **Its name is its title.** `nodeTitleOf` reads a document's own
      words as `documentTitle` (`@kb/model`'s `block.ts`): the first block
      of its text that has words, past a leading YAML frontmatter block
      and any rule, a heading's `#` marks dropped and a paragraph's first
      line taken, cut to 120 characters at a word. So a breadcrumb, a
      tab, a list, a search answer, a reference's pill and an outline row
      name a 270-line README by its first heading, and a title template on
      a nearer kind still wins, its `[[sys.f.node.text]]` reading as that
      title. A document with no words is named as any node without them.
      Search still finds it by any word of its text.
    - **Its page reads it whole.** The block grammar (`block.ts`: ATX
      headings, paragraphs, nested lists, block quotes, rules, fenced code
      with its language, GFM tables, the frontmatter; inline content is
      `inline.ts`'s) is what a page draws it in, in the place of its title,
      whose first heading is the title (DESIGN-UI.md → Markdown documents).
      Raw HTML is text, and what the grammar does not read (setext
      headings, indented code, reference definitions, hard breaks) stays
      paragraph text, so nothing is lost.
    - **It is written out as it is stored.** An export and an outline copy
      write a document's whole text (`nodeWrittenTextOf`), and a docs
      template writes it verbatim, with no heading of its title injected
      and no reference rewritten (a `[[` in its code is code). The CLI and
      MCP print the stored text, as they do every node's.

    Its option is a tag setting, so one tagging opts many nodes in and any
    view family reads the same fact; with the outline off, core's read
    view draws it the same way.
- **Ref targets are declared on the field node**, by exactly one of three
  carriers: `sys.f.targetQuery` (general form — parameter-free EDN whose rows
  name node ids), `sys.f.targetTag` (sugar — union of the listed tags'
  instances), or **the field node's own children** (the option-set shape — no
  field, no prop; the parent–child edge is the declaration). Precedence is
  query → tag → children, and the first present carrier is the only one
  consulted: two declarations would answer one question twice. The children
  carrier is derived into EDN (`childrenTargetQuery`) and run through the same
  injected runner, so the resolver is one shape — derive a query, run it —
  rather than a query path with a `children` branch bolted beside it.
  Resolution lives in `@kb/model`'s `field-type.ts` (`allowedRefIdsOf`, EDN
  runner injected) and is shared by CLI, MCP and the browser through
  `@kb/model` — same posture as the ontology resolver.
- **A ref field may declare itself acyclic** (`sys.f.acyclic`, a checkbox
  every field templates beside its target carriers): no node reaches itself
  by following it. A tag's `sys.f.extends` and an ontology's
  `sys.f.onto.extends` declare it. It constrains a value against the node
  holding it, not the target set, so it is not a fourth carrier: a value
  closes a cycle when its own chain through the field reaches the holder
  (`closesCycle`, over `refChain` in `@kb/model`'s `ref-chain.ts`, the one
  walk a tag's chain is read with too). The field picker shows such a value
  refused (DESIGN-UI.md → The one node picker); the commit does not refuse
  it yet, as it does not check a target carrier (GAP
  [[01M39YM7FQ9S231XW8JBA5MG0E]]).
- **Hiding `sys.*` is a display rule, never a resolution rule.** Resolution
  surfaces — ref-target constraints, ontology membership, datalog, validity
  checks — read the kind slot (`typeRefsOf`, i.e. `sys.f.type`, through the
  chains it names: `kindsOf`, and `:node/is` in datalog) and return
  everything it names, seeded ids included: `sys.f.fieldType` legitimately
  targets six `sys.ft.*` options and `sys.f.onto.include` legitimately targets
  every supertag. Display surfaces then decide what to _show_: an unconstrained
  ref picker hides infrastructure (`nodeCandidates` in `ui/src/lib/refs`),
  and the outline's `#tag` badge list omits the kind refs so a tag's own page
  shows no "#tag" chip. Those two lists are not interchangeable — reading the
  badge list back as membership reports every supertag as untagged, which is
  what once left `sys.f.onto.include` with an empty allowed set. Write
  protection is a third, separate concern (`isSysPrefixed` + `--force`);
  referencing a `sys.*` node as a _value_ is not a write to it. A person
  writes three things of a `sys.*` node without `--force`, as
  [data-plane freedom](AGENTS.md#data-plane-freedom) asks: its text (a
  label is cosmetic; the seed keeps an edited one), their own ids in its
  additive lists (its children, its tag's template, `sys.f.fields`, what its
  tag extends, and the views it is shown in, `sys.f.views`),
  where every `sys.*` id the list held stays, in its order (ownership
  follows the id, so the rule reads no record of what was seeded), and a
  value of a field that configures it (`sys.f.configures`, naming the
  node, the extensions' list for every extension's node, or a kind for
  every node of it — `sys.f.view.default` configures `sys.tag`; [Extension
  families](#extension-families) → configuration). Minting or removing
  one ([Removal](#removal)), its place, and any other field are its owner's. Its
  place is the list that holds it, a person's node's and Trash's as much as a
  `sys.*` node's, and its rank there. The rule is
  actor-neutral: "a person" is whoever makes the call, so an agent over MCP
  or HTTP, a family's action and a reaction get the same freedom as the
  page, and the rule only narrows what the commit refuses; every guard,
  intercept and approval a call passes through still applies to it. The
  rule is stated once in `@kb/model`'s `system-write.ts` and checked by the
  commit itself
  (`persistEffect`, the rule's one owner, over what every transaction writes
  and removes), so no action meets it by remembering to call a guard. Its
  refusal is data (`WriteRefusal` in `@kb/model`'s `write-refusal.ts`: the
  node, and the part of the rule the write broke; a removal is asked
  first, and a refused one names the node removed, as a refused move
  names the node moved, not the one whose list held it). The `forbidden` failure carries it as its details beside the
  sentence `writeRefusalMessage` makes of it for an agent or a command
  line, and each surface words it from the data, so a person is never
  told to use the override (DESIGN-UI.md → the commit decides). A
  commit that is not a person's write says which it is (`systemWrites`):
  `forced`, the owner's `--force`, or `system`, kb's own code writing the
  schema it owns (`views.migrate`, the locations family minting its nodes
  in the home store, a test fixture). The same commit refuses a person's
  write to a virtual node (`NodeIndex.isVirtual`: a saved query, read
  from its `.kb/queries/*.edn`), whatever its id, because it is
  file-backed: a stored copy would shadow the file and drift from it, so
  the file is where it changes. The page's index holds the same set: the
  graph snapshot names the virtual ids and a frame of the virtual set says
  so (`GraphSnapshot.virtual`, the tx frame's `virtual`), and the page
  keeps them out of its store, so its own commit refuses such a write
  before the server does. `force` is meant as the owner's:
  the governance family's force guard would refuse it from a caller that
  acts for the owner, and is not contributed for now ([Action
  registry](#action-registry) → Current stance).
- **A creation record.** When a commit creates a node while an extension is
  acting, kb writes the creator on the node in two hidden system fields
  (`sys.show.never`): `sys.f.createdBy` (weak ref, one — pointing to the
  creating node, for an extension its `sys.extension.<name>` node) and
  `sys.f.changedByOthers` (checkbox, one — omitted until set `true`). The
  model shapes the record as "created by `<node>`" without assuming the
  creator must be an extension; only extensions are recorded today, from the
  host-stamped acting family (`acting-family.ts`,
  [Locks](#data-model--everything-is-a-node)), never from anything a caller
  names. A node created by a person, the CLI, an agent, a script, a sync or
  the host gets no record, and a seeded node is not recorded again: its
  declaration already owns it (`:node/owner`). The record is a record of
  origin, not a lock or access control, and never refuses ordinary work.
  `creationOf(node)` in `@kb/model` is the one reader (`{ by, changed } | null`);
  when in doubt about `changed`, it answers `true` so uninstall keeps the
  node. `changed` speaks for its own node only, so deleting a subtree on
  uninstall checks every node under the one it deletes.

  `changed` is set the first time a write by anyone other than `by` changes
  the node's text, its tags, its fields, or adds a child whose own creator is
  not `by`; host upkeep (`seed.reconcile`, such as retiring an extension's
  own field) is not "someone else", and the mark never goes back by itself.
  "Changed by others" means changed by anything other than the extension's
  own actions — what a person types in the extension's own screens goes
  through its actions, so it counts as the extension's (the delete preview
  says so in plain words). A reaction runs with no holder (`withoutAuthority`),
  so its core actions get no record on nodes it adds and mark even its own
  family's nodes when it edits them. The creator's own later writes, and
  moving a node (or an extension's own child) to Trash and back, do not
  change the record. The record cannot see an edit made by hand in
  `nodes.jsonl` or by an older kb (merging such an edit gives a node with
  the person's new text and `changed: false`).

  In `@kb/model`, `COMMIT_FIELDS` combines `TRASH_FIELDS` and
  `CREATION_FIELDS` for undo, outline exports and `isEmptyRow`. The lock
  check ignores creation fields and the commit's own Trash changes. It
  still judges Trash fields a caller edits. The lock actions write their
  own `LOCK_FIELDS`, including the release mark. Outline exports omit both
  groups. `sys.f.createdBy` is weak and excluded from `:node/mentions`
  (`REF_PROPS`) and default graph `ref-prop` edges (`drawsEdgeKind`), so it
  never fills an extension's backlinks or shows up on a page, in an export,
  in a graph or in a search.
  The fields travel with the node through merge, store copy and backup, and
  only the commit writes them beside Trash provenance in `withCommitNotes`
  (`persistEffect`): any value a caller sends along is ignored, not refused,
  so undo, paste and migrations never fail over a record of origin — with
  one exception: when an extension's own action creates a new node and sends
  `sys.f.changedByOthers: true` along (for example copying a person-edited
  note to a new id), that mark is kept; everything else a caller sends
  (the creator, a missing mark, or a mark on an existing node) stays ignored.
  What each operation does:

  | Operation | What the node's record says |
  |---|---|
  | a duplicate, an import or an outline paste | a new node made by whoever copies or imports: the copier extension if one is acting (keeping `changed: true` if sent on create), else none (exports omit both fields) |
  | `node.merge` | the target keeps its creator; merging by someone else, or absorbing a node not untouched by the same creator, sets `changed` |
  | undo of a creation, then redo (`node.putBack`) | a put-back node comes from the caller, so it proves nothing: keeps `by`, always writes `changed: true` |
  | moving to Trash and back | unchanged; an extension's child moved to Trash and back also leaves its parent untouched |
  | host upkeep (`seed.reconcile`) | unchanged; retiring or renaming an extension's own field is not "someone else" |
  | a family migration | a node a migration creates is recorded as the family's, changed by others (`changed: true`), because it may be made from a person's words; edited nodes keep their records unless the migration also writes or deletes any stored node that has no record, another creator, or is marked changed, in which case every edited node is marked changed too. Creation fields are omitted from the migration's input graph and planned upserts so `migration.verify` compares only content |
  | `kb merge-jsonl` (and `mergeNodeSets`) | the more careful answer: same creator keeps `changed` true if either side has it; a record on one side only is kept with `changed` true; disagreeing creators leave the origin unknown (none), which uninstall keeps |
  | `store.restore` | the backup's record, as the backup held it |

  A person's plain write pays one lookup of `sys.f.createdBy` per node it
  writes (no record, no work); an extension's write pays that same lookup,
  writes `sys.f.createdBy` on each node it creates, and sets
  `sys.f.changedByOthers` on any recorded node another actor changes. For
  10,000 untouched nodes created by an extension (e.g. `kitty`), the JSONL
  store grows by 57 bytes per node (`sys.f.createdBy` only; `changed: false`
  omits `sys.f.changedByOthers`), 570,000 bytes in all (105 bytes per node
  when `changed: true`); SQLite stores the same canonical props per row with
  its page allocation on top.
- **A family may say it manages a field** (`sys.f.managedBy`, a ref to its
  extension's node, on the field node): the field holds data the family
  keeps, such as a day's period. Managing is a declaration, not a lock. The
  family keeps the data valid with constraints its checks enforce on
  every write, whoever makes it (data-plane freedom: constrain before you
  lock), and a person may still write the field, as a deliberate step: the
  page shows its values at rest under a note naming the family, with an
  Edit that unlocks the row (DESIGN-UI.md → Field values). The write rule
  reads it in one place, `fieldWriting` in `@kb/model`'s `system-write.ts`
  (`open`, `managed` or `closed`); `isWritableField` is whether it is not
  `closed`. A field or node whose writes belong solely to its holder uses a
  **lock** (below).
- **Locks** (`lock.ts` in `@kb/model`). When a family owns data that no
  constraint can validate — values mirroring something outside kb (a
  calendar sync's event id), or records kept exclusively through the
  family's actions (an expense ledger) — or a person wants to keep a node
  still, it protects them with a **lock** stored as ordinary data on the
  graph, read by one evaluator:
  - **Placed locks** live in one hidden system field on the locked node,
    `sys.f.lock` (text, many, `sys.show.never`), one canonical JSON entry
    per holder: `{ holder, parts, fields?, edit? }`. `holder` is `"people"`
    for a person's lock (held by people together, not one person) or an
    extension node id `sys.extension.<name>`; `parts` is a non-empty subset
    of `node`, `children`, `fields`, `values`; `fields` scopes `values` to
    those field ids (absent means every field); `edit` is the holder's
    local action id a surface invokes on an edit gesture (resolved to
    `ext.<family>.<edit>`). A node may carry one entry per holder.
  - **Declared locks** live in one hidden field on the extension's own node,
    `sys.f.extension.locks` (text, one, `sys.show.never`), one JSON record
    the host writes from the extension's manifest when a store opens:
    `{ tags: { <tagId>: { parts, fields?, edit? } }, fields: { <fieldId>:
{ edit? } } }`. A tag entry keeps the named parts of every node of
    that tag (extending tags inherit it through `tagChains`), scoping
    `values` by its `fields`; a field entry keeps that field's value on
    every node. The manifest is `<name>.manifest.json` beside the entry,
    read before the extension's code is trusted or runs; every id it names
    must belong to the longest matching extension namespace (`<name>.…`, or
    `sys.tag.<name>[.…]` / `sys.f.<name>[.…]`), and a bad manifest is
    refused when read. An absent `locks` key is _not declared_: the store
    keeps any record it already holds (so conversion or an uninstalled
    family stays protected). A manifest can only add protection, even if
    untrusted or its code cannot bundle. The host reports retained rules
    when the manifest narrows or drops them. An extension with a declaration
    stays directly under `sys.extensions`.
  - **Parts.** `node` keeps text, tags (`sys.f.type`), place among
    siblings (`keepsOrder`: moving the node itself or reordering protected
    siblings; an unprotected sibling may move past it) and deletion
    (putting a node in Trash counts as deleting it and everything under it,
    [Removal](#removal); taking a protected node out of Trash, including by
    undo, moves it, while a protected node that comes out inside something
    else keeps its parent). `children` keeps the direct child list (adding,
    removing, reordering). `fields` keeps the set of fields carried (`keys
with values ∪ templateFieldsOf(tags)`; filling or clearing a templated
    slot is a value change, not a field change; adding a template slot stays
    allowed as additive schema). `values` keeps the covered fields' values.
    Every part ignores `updatedAt`, the lock fields, and `sys.f.type` (which
    `node` owns). For the three Trash provenance fields (`TRASH_FIELDS`),
    the caller's writes are judged while the commit's own additions and
    clearing are not a change by the caller. **Removing a node — deleting
    it or moving it into Trash — is refused when any unheld lock protects
    any of its parts**, alone or in a cascade; a placed lock counts even over an empty field. A declared
    values rule counts only where there is a covered value. Only the
    holder may add or remove a tag when doing so starts or stops protecting
    existing content, including on creation and through inheritance. The four parts are `LOCK_PARTS`.
  - **One evaluator.** `locksOn(node, nodeOf)` answers, for a node and a
    graph, every active `LockRule` applying to it: its placed entries, the
    declared tag rules of its kinds, and declared field rules for fields it
    carries. `nodeLockOf`, `fieldValueLockOf`, `lockGestureRefusal`, the
    commit gate, the CLI summary and the page read that answer; no surface
    keeps a second rule. A rule's holder is active unless it is an
    extension node carrying a **release mark** (`sys.f.extension.lockRelease`);
    turning an extension off or uninstalling it leaves its data protected by default.
    The record lives in the graph, so the page's copy and the direct client
    read it without loading the extension or asking `kb.manifest`. A rule
    refusal says it is a lock (`rule: "kept"`), its part, holder, label
    `by`, field when one is involved, and the holder's edit action; when
    the holder is off, not installed, or installed but not running
    (`holderState: "off" | "gone" | "not_running"`), the refusal says so
    and names the way out (turn it on, reinstall, check `kb ext list`, or
    release its data). A person's lock refusal says to unlock it, and
    lock-field tampering says to use `node.lock` / `node.unlock`,
    `lock.release` / `lock.adopt`, or the host.
  - **The gate checks both graphs and both policies.** `lockTxRefusal`
    evaluates the write's finalized delta (`judgedWrite`, including Trash
    provenance and `rankTx` repairs) against the graph before and after,
    and unions both policies when a write changes one. **Schema changes**
    are checked on every node they affect, found through the graph's tags
    and field templates, not only on written nodes: shrinking a tag's
    template or dropping an `extends` edge that would take a field or a
    lock from a protected node is refused (adding a template slot stays
    allowed), and removing a tag/field carrier with an active declaration
    is refused. Deleting a field or changing its type also changes the
    protected slots and values using it. Moving a node into Trash is a removal for it and everything
    under it; `sys.trash` itself can be neither deleted nor put in Trash.
  - **Where only the host and lock actions write.** Only the host's
    session-open reconcile (`seed.reconcile`) and `node.lock` /
    `node.unlock` may change `sys.f.lock`; only `seed.reconcile` and
    `lock.release` (`scope: "dropped"`) may change `sys.f.extension.locks`;
    only `lock.release` and `lock.adopt` may change
    `sys.f.extension.lockRelease`, except for clearing it on full removal. These grants live in the private
    execution frame (`acting-family.ts` inside `@kb/operations`, never
    exported to extensions or the SDK); any other write, `--force`
    included, is refused at the gate. Because turning an extension off no
    longer releases its locks, `extension.switch` carries no special lock
    block — a person or an agent may switch any extension on or off, while
    an extension, script, reaction or migration may not, as on main —
    and `extension.switch` (off) / `extension.impact` / `extension.remove`
    report that protected data stays protected, with counts and the release
    command. Deleting an extension's node (or removing it from
    `sys.extensions`) while any lock declaration, release mark, or placed
    lock names it is refused unless the host is writing it; if a merge or
    older store still leaves a placed lock whose holder node is gone,
    `lock.release` handles it from the stored holder id alone.
  - **Uninstall.** `kb ext remove <name>` removes a scope's selection
    (`extension.remove`). Data and protection stay. `--release` first runs
    the release step below. `--preview` shows the deletion plan without
    uninstalling. `--delete` shows it and asks for separate approval.
    Only people and approved agents may uninstall. Source files, links,
    other scopes and cache collection are separate from this choice.
    - `extension.remove.preview` refuses kb-shipped families (by catalog origin
      or reconciled session seed) and unknown names with no stored data or
      selection (`not_found`), and starts with the creation record and
      `extension.footprint`'s seed ownership. A namespace helps list
      orphaned schema but never proves ownership. A person-created node
      and older data without a record both show as **origin unknown**
      when carrying the family's tags or fields. Neither is selectable.
      Customized seed content (ignoring the on/off switch), nodes already in
      Trash and other holders' locks stay. The holder stays while needed to
      protect retained data, including protected items in Trash. Every item
      carries a fixed reason `code` beside its `reason` text, and `facts`
      reports backup exclusions, backup retention count, the catalog
      origin and source when available, unseen-edit limits and whether
      locks remain.
    - From every survivor, follow fields, options of kept fields, and
      `:node/mentions` (including text and mirrors), and keep its parent.
      Repeat from each newly kept node. Cycles with no outside user can go
      together. Changed, referenced and containing notes stay unless
      individually selected (`--also <ids...>`; unknown or unselectable ids
      are refused with the reason). Kept children of a selected parent move
      to the top level with their subtrees. Bare pins of permanently deleted
      nodes appear as rows of `remove` and `permanent` and are checked by
      the gate alongside the rest. Selecting a referenced note for permanent
      deletion can break links. In-use fields, their options and tags stay.
    - `extension.remove.delete` requires the preview's confirmation digest.
      It checks the plan, runs `store.backup` and uses the validated backup
      under retention exclusion. It replans on the matching graph before a
      single conditional commit. A stale confirmation returns a new preview.
      Ordinary [removal](#removal) applies, including empty rows. The private
      grant covers this action's holder only and requires the exact finalized
      removal set. A complete removal clears the release mark so a fresh
      install protects data again. A surviving holder keeps its declaration.
      The uninstall result names only protected tags and fields still stored.
      Only then does the selection go. If the scope has no selection,
      `uninstalled` is `false`. For a local file the CLI names the file
      that stays. For a linked folder it gives the scoped `kb ext unlink`
      command, which leaves the source intact. The result gives the backup path and
      `kb store restore <backup>` for the graph. If removing the selection
      fails, retry `kb ext remove <name>` with the same scope. A graph
      restore leaves installations alone.
  - **Release and adopt.** `lock.release` and `lock.adopt` require approval.
    A person or an agent with a person's approval may run them. An extension,
    script or reaction cannot. The CLI shows the corresponding `.preview`
    before asking at the terminal, as for `kb trash empty`. A changed store
    invalidates the CLI preview. There is no force or noninteractive approval.
    - `kb ext release <holder>` shows how many notes are covered, the tags,
      fields and placed locks, and warns that the extension may no longer
      understand its data. It writes one mark on `sys.extension.<name>`,
      creating that node under `sys.extensions` for an orphaned placed lock.
      The hidden text field `sys.f.extension.lockRelease` holds JSON
      `{ at, count }` with the release time and covered note count. The
      notes and other holders' locks stay untouched. Reinstalling, updating
      (even adding locks) and switching on all respect the mark.
    - `--dropped` instead trims the stored declaration to the current
      manifest, keeping placed locks. The difference appears on update,
      impact, switch and list, without a warning on every open.
    - `kb ext adopt <holder>` removes the mark. Its preview lists covered
      notes added or updated since release, including moves into Trash,
      and estimates how many are gone from the original count less the
      surviving older notes. These timestamps and counts travel with a
      merge or restore, independently of the transaction log. If the
      manifest names a local `locks.adopt` action, the preview calls it
      in read scope and reports its per-note problems. The time limit requests interruption, so kb still waits for an uninterruptible review to finish. The person decides.
    - In three-way merge a holder's declaration and release mark merge as
      one lock: a release on one copy wins only when the other copy left
      that holder's declaration alone; otherwise both copies' protection
      holds and the merge reports `modified-both-lock`. Two conflicting
      releases keep the earlier time and greater count. A lock the other
      copy newly placed on a single note is not seen by this because the
      merge looks at one node at a time; it is then released with the rest
      until the person adopts the data.
  - **Actions and CLI.** `node.lock` locks a node (whole = all four parts,
    or named `parts`, with `fields` scoping `values`, and an extension's
    optional local `edit`); `node.unlock` releases the caller holder's entry
    whole, or named parts/field values. Locking again takes the union,
    with all values covering any narrower scope. Unlocking a named scope
    requires that scope to be held. A whole unlock may be retried. The caller never chooses the holder:
    the host stamps an extension action's family as the holder
    (`sys.extension.<name>`), while a person, CLI or approved agent locks
    for `"people"`. An extension action may lock only a node that is not a
    system node (`sys.*`) and that no other holder holds; a person may lock
    any node of theirs (and add a lock beside another holder's). A person's
    own lock stops that person until they unlock, `--force` never bypasses a
    lock; only the holder may release its lock, except that any person may
    release a person's lock, and the commit records who did it. An agent
    needs a person's approval through the existing approval path for locking
    and unlocking alike (`lockApprovalGuards`: ask for an unapproved agent,
    deny scripts/reactions, allow extension work and a person's own
    gesture/CLI); scripts and reactions never lock or unlock. `kb lock
<id>` / `kb unlock <id>` take repeatable `--part` and `--field` options
    (a field alone locks/releases the `values` part scoped to it); `kb get`
    (and `node.get`'s output) shows each active lock's parts, fields and
    holder label. Undo/redo of a person's lock/unlock replays
    `node.lock`/`node.unlock` from the graph diff. A holder extension's
    write is not replayed outside its authority.
  - **Existing stores.** Opening a store converts #311's lock nodes
    (`sys.tag.lock`, `sys.lock.*`), option nodes and attachment fields
    (`sys.f.locks`, `sys.f.locks.tagged`, `sys.f.locks.values`) in the same
    open transaction as seed reconciliation: a family's lock nodes become
    its declaration on its own tags and fields on the extension node (even when the extension is
    no longer installed), per-node refs become placed entries, and the old
    nodes and fields are retired. Anything not expressible (a holder that is
    not an extension, conflicting edit actions) is kept protected as placed
    entries and warned about. A non-extension holder becomes `people`. Opening twice changes nothing and a cut-off
    open is safe to repeat. A malformed lock record stops reconciliation before it writes anything
    and identifies the affected node. With unknown keys, opening warns
    and preserves the record. If conversion would overwrite it, the
    store opens for reading only and keeps the old attachments for a
    compatible version to convert.
    If one appears while a session is open, the gate protects the note and
    its place alongside any inherited rules. An unreadable extension record
    stops every gated write until the record is readable again, since its
    coverage is unknown.
  - **Holder-only writes via host-stamped acting family.** `RunningCall`
    carries `family` (derived from the action's registered `source` via the
    single helper `familyOfSource`, shared by `invokeCall` and `kb.manifest`
    so dotted extension names resolve identically everywhere) and `within`
    (the enclosing `ActionFrame[]`, outermost first) for observation by
    guards (`GuardCall` and `CommitCall`), never for lock authority. Lock
    authority, positive caller provenance (`direct`, `host`, `extension`,
    `automated`), host bypass grants, and the lock-field write grants live
    in one private execution frame (`acting-family.ts` inside
    `@kb/operations`, never exported to extensions or the SDK): each
    host-managed scope mints an opaque frozen token stored in a
    module-private `WeakMap` and bound to a private `Context.Reference`, and
    revokes it on exit. Structured children (`forkChild`, `forkScoped`,
    concurrent `Effect.all`) inherit the live frame automatically; legacy
    Promise handlers (`handler(ctx, input)`) bridge the same live token
    across `await` through an `AsyncLocalStorage` carrier installed once by
    `@kb/runtime` (`installAsyncFrameCarrier` and `reconcileSeedEffect` are
    host-only hooks restricted to `@kb/runtime` by `RESTRICTED_SYMBOLS` in
    `harness/src/constraints.ts`). Detached fibers, unawaited promises, and
    captured `Context` values lose authority immediately when the action
    exits; an action that hands its live context to other code while running
    lends its rights for as long as it runs, like calling that code itself,
    and no one can claim them without being handed them. Missing or revoked
    provenance is treated as neither a person nor the host and grants
    nothing. A nested core write call keeps the enclosing family (without
    forwarding any host bypass grant); entering another extension's action
    opens a fresh frame for that family without mutating outer frames, so
    concurrent sibling branches keep the outer authority; read actions,
    guards, interceptors, reactions, and scripts open fresh frames with no
    holder authority and no bypass grant. `migration.apply` runs stamped as
    its owning family through the single commit gate (with no duplicate lock
    check in migration planning). This guarantee holds for everything that
    goes through kb's API; code the owner trusted into the process is the
    existing trust boundary (Extensions → Approved means owner code), not
    something locks defend against. Every other caller (page replica, CLI,
    MCP, agent, HTTP, another extension, script, guard, interceptor,
    reaction, or a direct `node.batch` with a forged `via`) is refused with
    a `WriteRefusal` (`rule: "kept"`). The CLI and agents get the part and
    holder, with the fully qualified edit action when available, the command
    `kb unlock <id>` for people's locks, or who can make the change.
  - **One commit gate, named exceptions, force, switched-off holder, lock
    controls, merge driver, undo, edit action, and rank.** `persistAttempt`
    checks Trash, the confirmed uninstall set, extension switches and lock
    field grants through the permission checks in `KbContext.rules`.
    The same static graph declarations supply the page's gesture question,
    the fields omitted from outline exports, their three-way merges and
    the data held for each extension. Their open steps convert old data
    before retirement and apply manifests after seeding, in one commit.
    Only one merge rule may claim a field. Returning a field the rule
    did not claim throws. A throw stops the merge driver with a conflict.
    Each check reads the final nodes through the transaction overlay the
    store validates (deletes first, upserts last). An upkeep grant preserves
    the running action's name for any ordinary write in that scope, including
    the migration record after a rollback.
    `graphRulesOf` composes those checks from the build's declarations,
    independent of deployment and kernel loading. The page, direct client,
    CLI and server use the same list. A repository module cannot add one.
    The required `locks` family declares the lock check. Every required
    family that checks permissions has a hidden checkbox
    `sys.f.extension.required` on its extension node. Only host upkeep may
    change the mark or remove that node. If a check is missing, opening
    skips upkeep and the gate refuses writes with the name of the
    missing family. A person can still read the store.
    A permission check sees the stored graph, the final change (`judgedWrite`, including
    seed choices, Trash provenance and rank repairs), the resulting nodes,
    the caller's request and the live
    frame's rights. It may refuse, never grant. A missing list or a throwing
    check stops the write with `check-failed`. These checks run before
    guards and again inside `EffectStore.commitEffect` under the store's
    write exclusion with fresh rights, on every write whatever
    `systemWrites` says (`checked`, `forced`, or `system`). `--force` never
    bypasses a lock and a refusal never suggests it.

    Validation checks run once per attempt after the system and script
    rules, before the store takes its write lock. They judge writes without
    an action too. Each reads frozen copies of the final edits and can look
    up nodes before and after the write. A refusal or a failed check stops
    the write. Days checks periods, canvas checks run fields, and core
    requires a person’s confirmation for changes to Trash settings, including
    from the CLI. The switch as
    stored before the write decides whether a family participates.
    `kb ext list` lists each active check by family and kind.

    Trusted extensions can declare only `graph.check` with kind
    `validation`. Its synchronous `decide` returns null or a refusal.
    These run in the CLI and server while trusted and enabled. The page
    and direct client know the bundled rules only
    (GAP [[01M549TK1WP4E6T4QHNDRSDYQA]]). The server judges page writes
    again. Existing commit guards still run for calls.

    The only lock exceptions are one short, named, host-only list, each
    authorized by an operation-specific grant in the private execution frame
    and unreachable from an extension, script, reaction, or listener: at the
    commit gate, `store.restore` (replacing an existing store from a
    verified backup, used by `store.restore` and `migration.rollback`),
    `seed.reconcile` (session-open conversion, seed reconciliation and
    value-shape migrations in `reconcileSessionSchema`), and `views.migrate`
    (one-time migration of legacy view shapes; for a top-level unapproved
    agent outside any extension, script, or reaction, `views.migrate` runs
    without the exception so the commit gate checks it like any other
    write); outside the commit gate, `kb merge-jsonl` (the offline
    three-way git merge driver). `store.backup` (and `copyStore` /
    `migrateStore`) is an ordinary operation that copies a store image into
    an empty target and never replaces an existing store. In the browser
    replica, `BrowserStore.apply` and `BrowserStore.replace` ingest
    authoritative server frames whose commit already passed the server gate
    (local writes through `BrowserStore.commitEffect` validate through the
    same commit gate). `kb merge-jsonl` (the git merge driver) is a
    file-level three-way merge of two committed histories with no call
    provenance: one-sided edits to a locked node (such as the holder's own
    action having run on another device) merge cleanly without a lock check,
    while conflicting changes to a holder's lock keep the union and
    report a conflict. Locks merge per holder separately from content.
    Only whole-store copies carry placed locks. Outline copies and exports
    omit the lock records. Undoing a
    holder's write replays outside the holder's authority and is refused;
    reversals go through the holder's actions. In the UI, locked rows render
    identically to other rows (no owner chip), using the existing read-only
    path (`rowTextReadOnlyReason` → hover padlock and select-not-focus;
    `useFieldWrite` → read-only at rest with no Edit unlock), disabling
    delete, drag, untag, add-tag and add-field ahead of the write via
    `lockGestureRefusal`, and routing Enter or typing on a locked row to
    `edit` with `{ id }` (or showing the reason when absent). `rankTx`
    repairs ranks on the finalized delta before the gate and again inside the
    store before the same validator; a repair that preserves the visible
    sibling order is allowed, while one that moves a protected node is
    refused, and an unprotected sibling may still move past it. A store with
    no lock entries or declarations answers the gate's fast path in one look
    (`StoreState.hasLocks`).
- **System nodes**, seeded on init, are ordinary nodes with reserved ids:
  `sys.field` (the type of fields), `sys.tag` (the type of tags),
  `sys.f.type` (the "type/tag" field), `sys.f.fields` (tag→templated fields).
  That's the whole special set; everything else is user space.
- **Every seeded field declares its value type** (`sys.f.fieldType`), text
  ones included. `fieldTypeOf` reads an absent type as text, which is the
  right default for a user's untyped field and the wrong one for nearly every
  system field (`sys.f.type` holds refs, `sys.f.pinned` a bool), so no system
  field leans on it. The seed's fill-absent pass carries a declaration added
  later to stores seeded before it.
- **Whether and where a field is drawn is its field node's to say** (field
  display). Two settings of every field (`sys.field`'s template) say it,
  and `@kb/model`'s `field-display.ts` is their one reader:
  - **show** (`sys.f.show`, one, an option set of its own children:
    `sys.show.always`, `sys.show.filled`, `sys.show.hidden`,
    `sys.show.tucked`, `sys.show.never`; absent reads _always_). It places
    the field on a node that holds a value of it or has a tag that templates
    it:
    - _Always_: a row, the empty slot included.
    - _When filled_: a row where the node holds a value; empty, a chip.
    - _Hidden_: a chip, filled or not. A chip names the field in the
      node's one line of hidden fields, so its name shows without a click
      (DESIGN-UI.md → Field values → hidden fields chips).
    - _Tucked_: one step further. The field stays out of that line, grouped
      with the node's other tucked fields behind its one "…" chip.
    - _Never_: left out, unless the node asks for its debug fields. The
      seed writes it for a field that a node's structure or a surface of
      its own owns (below).

    Debug fields draw every field as a row, and so does a node's display
    for the fields it reveals. `fieldShowOf` reads show, and
    `resolveVisibleProps` in `@kb/ui-sdk`'s `field-visibility.ts` turns it
    into each field's place on a node. `isFieldHidden` (_never_) is what a
    row's collapse default and a table's columns ask. A table's columns
    and the view settings' field lists leave out _never_ only, since a
    column serves every row and some rows are filled.

  - **pinned** (`sys.f.pinned`, a checkbox, one). A pinned field comes first
    wherever fields are listed for a node or a frame: a node's field rows, a
    table's columns and a card's fields, the query builder's subjects and the
    view settings' fields (filter, group, display). `pinnedFirst` is the one
    order: pinned fields keep their order among themselves, as do the rest.

  A node's fields are listed in one order, `fieldsInOrder`: the fields its
  tags bring, held or not, in their templates' order (`templateFieldsOf`),
  then the others it holds, by id, with the pinned ones first. It is worked
  out from the graph alone, never from the order the values were written in,
  so a field keeps its place when it is given a value, emptied, edited, or
  read from disk again. A node's field rows and chips take it, and so do the
  relations a reference is listed by, `node.get` (what `kb get` and an agent
  read) and an export (`node.export`).
  A table or a board that names no fields lists those its rows' tags bring,
  the pinned ones first.

  Show and pinned apply to a system field as much as a person's. No list in
  the page names which system fields a person sees: a seed declares each field's
  show (`seededField`'s `show` option) by what the field holds, so a
  node's rows are what a person reads or edits there, and the node's text
  stays first.
  - _Always_ (the option left out) for what a person reads or edits on
    that node. That is the configuration of a field or a tag (a field's
    type, cardinality and inverse, a tag's child tag and title), a setting
    on the node it configures, a docs view's template, and the values that
    say what a node of a kind is: an event's start and time, an
    occurrence's day, a policy's match, actor and decision, a script's
    code and its grant.
  - _When filled_ for a value a node of the kind may or may not carry: an
    event's repeat, duration, until and calendar, an occurrence's state, a
    visual's prompt, credit and source, a canvas's run fields, where a
    shortcut applies. Empty, it is a chip, one press from a value.
  - _Tucked_ for machine and sync state, which kb writes and a person looks
    at only when something is wrong: a synced event's provider id, link,
    status, message and time, a calendar's adapter and calendar id, a
    migration record's id, digest, instant and backup, a backup's pin,
    which node a setting configures, which family manages a field, a
    command's context. It is left out of the chip line, behind "…", and
    stays a column of a table.
  - _Never_ on two kinds of field only. One is a node's structure
    (`sys.f.type`, `sys.f.fields`, which option set a node belongs to). The
    other is a field a surface of its own draws and writes: a query node's
    builder, a view's toolbar, a view's subject and the graph's lens
    settings, a layout view's arrangement, a canvas, a chart, an
    ontology's page, a reference row, and a Google account's secrets,
    project and setup, which the calendar's Sync services page writes.

  A level a family changes reaches a store seeded before it through the
  fill-absent pass, since a seeded field carried no show there before.
  A show a person chose is theirs and the seed never rewrites it. A prop whose field node the graph
  does not hold has nothing to say it is hidden, so it is drawn, named by
  its id: a store seeds every bundled family's fields, and the seed moves
  or drops the values of a field it retires (Extension families → the
  seed retires what it renames), so this is a family a build leaves out
  entirely, whose values then show as what they are. A setting
  (`sys.f.configures`) is a row on the node it configures however many
  other places draw it with the same field editor (the Settings page). A
  table that names no columns derives them from its rows' tag templates
  by the same rule, so a table of field nodes or of agent providers shows
  their settings as columns. Whether a drawn row may be written is the
  system-write rule's (`isWritableField`), never display's; a node's debug
  fields reveal the rows show leaves out, and they are written under the
  same rule.

  Show took over from a checkbox, `sys.f.hidden`, and reads it rather
  than migrating it. `fieldShowOf` takes the field's show when it names
  one of its options, else the checkbox's `true` as _hidden_, else
  _always_. So a store a person never touches works as it is: a field
  they hid is a chip, with no step pending. _Hidden_ is the nearest fit:
  the checkbox kept a field off the rows, and a chip keeps it off them
  while its name stays in view. The seed keeps `sys.f.hidden` as a
  field shown _never_ on no template, so its row leaves the
  field pages of a store seeded before show, and show is the one setting
  drawn. The seed's own fields carry show from the next open, as any
  prop the seed adds, and show beats the checkbox. A store seeded before
  _hidden_ and _tucked_ gains the two options as children appended to
  `sys.f.show`.

- **A node's own text is a field a view can name** — `sys.f.node.text`, the
  table's Name column. It holds no values (text is `KbNode.text`, not a prop);
  it exists so a view that sorts or sizes by name refers to a node, exactly as
  it does for every other column, instead of to a sentinel id no node has.
  Views saved with that old sentinel (`"__name__"`) are read through it: the
  view-config readers resolve the sentinel to the field in sort keys and in
  column widths, so the next write of either stores the real id, with no
  migration pass.
- **So is who refers to it** — `sys.f.node.referrers`, _referred to by_: the
  nodes outside a node that refer to it or to one under it
  ([What Trash is](#what-trash-is)). It holds no values either. A view that
  names it reads them off the graph where it draws them (`fieldValuesOf` in
  `@kb/ui-sdk`), so they are always the ones the graph has now.
- **A node may carry a description** (descriptions): a short text that says
  what the node is for, as Tana's does, held as the value of a core field,
  `sys.f.description` (text, one), on any node. It is a field because a
  node's words beside its text are a value like any other: the CLI sets it
  by name (`kb set <id> "node description" "…"`) or id, an agent writes it through
  `node.update`, a query matches it as `:f/sys.f.description`, and a
  family ships one on its own node as it ships any value. Its show is never:
  no field row draws it, because its place is under the node's name, on a
  row and on the page the node heads, and beside the node's name where a
  picker or a search offers it (DESIGN-UI.md → Outline editor,
  descriptions). `description.ts` (`@kb/model`) is its
  one reader: `descriptionOf` is the trimmed text or nothing, which every
  surface draws, and `descriptionValueOf` the value as stored, which an
  edit replaces and a removal takes out, whatever space it was written
  with. An empty description is no
  description: clearing it removes the value, so a node never holds a
  blank one. A person's own tags and fields are described as any node is,
  and the tag and field pickers show it. A family describes its seeded
  nodes in its seed; a person's description of a system node (a family's
  tag, field or command) is refused without force, as any value there is
  that is not one of its settings (GAP [[01M7ZP97P0FAAWC9NDQDWYAGK8]]). Its label is
  "node description" because the gallery's own `sys.f.gallery.description`
  (a look's brief, what a style looks like) already answers to
  "description", and a name resolves to one field
  (GAP [[01M7ZP9E60FSJZGBMZEBEFSNGQ]]).
- **A written value conforms to its field, or the write fails.** Tags never
  restrict which fields a node carries; a field's declared type does restrict
  what it holds. Each type accepts fixed value kinds (`acceptsValueKind` in
  `field-type.ts`, the one table the UI's mismatch hint also reads): text,
  time, url and secret → `str`, number → `num`, checkbox → `bool`, ref → `ref`, and
  date → `str` (a local `YYYY-MM-DD`; the legacy `{t:"date"}` carrier is
  rewritten on open). A value of the right kind must also be in its type's form
  (`field-value.ts`, the one statement of it: a url is a canonical link,
  `normalizeUrl`, to an address a link in kb may open — `link-address.ts`
  states which, once, for the url field, node text, canvas links and a link
  copied out as HTML alike: any scheme (a web page, a mail, a file, an app's
  deeplink such as `obsidian://` or `tel:`) except those that run script or
  render their own content in kb's origin (`javascript:`, `vbscript:`,
  `data:`, `blob:`), and a web address with its `//`; whether it then opens
  is the browser's call; a time is a local wall clock in strict `HH:MM` form
  (00:00–23:59), without a date or zone; a secret is a reference to where a
  key lives, `env:NAME`, `keychain:<service>[/<account>]`,
  `dotenv:/absolute/path#KEY` or `sealed:<name>` (`secret-ref.ts`;
  [Writable host secrets](#writable-host-secrets)), never the key, so a
  pasted key is refused before it can reach a committed store; only the
  process that needs the key reads it, through its `SecretSource`, as
  [Agent packages](#agent-packages) → providers states), and every
  surface parses raw input through the same `parseTypedValue`, a relative
  date (`today`, `next fri`) against the writer's today (`currentLocalDate`,
  the `Clock` in the zone in scope), so the CLI, an outline paste and the
  date editor read one phrase as one day. A `ref` must
  also name a node the graph stores. The check (`valueConformanceError`) is part of
  `txIntegrityError`, so it runs where outline integrity already runs —
  `persistEffect`, which every action on every surface (CLI, MCP, HTTP/WS, the
  browser's local replica) and `@kb/client`'s commit go through — and a
  violation is the same `invalid_input` DomainError. What it checks is the
  values a transaction _writes_: those an upserted node holds that its stored
  version did not. A field may also declare how many values it holds:
  `sys.f.cardinality`, a ref to one of its own children `sys.cardinality.one`
  / `sys.cardinality.many` (the option-set shape, like `sys.f.fieldType`), with
  absence meaning many — except that a type may cap it: a checkbox holds one
  value whatever it declares (`cardinalityOf`, the one reader). A write that leaves a `one` field holding two values
  — a duplicate of the held value included — is refused by the same check.
  What "set" means is the field's to say, in `node.update`'s one prop writer:
  setting a `one` field replaces its value in the same transaction (so `kb
set`, MCP and the UI all replace in one write), a many-valued field gains
  the value, and a replacement is never an unset and a set in two
  transactions. Every seeded setting declares `one`.
  **A field holds a reference once** (`withValue`). A reference says that a
  node is related to another, which it is or is not, so setting one the field
  holds already changes nothing, whichever write says it: a tag named twice,
  `kb set`, a picked value, an add that takes its parent's child tag. A
  literal is what was written down, so an equal one is added and a list of
  numbers may repeat. Only a write that sets a value applies this. A store
  that holds a reference twice opens and reads as it is, nothing rewrites it,
  and taking that value out takes both. A [merge](#merge) takes a node's
  values whole from one side, so it never joins two lists.
  Values already stored are not rechecked, so a legacy store
  stays editable and a node's unrelated edit never fails over an old value;
  the cost is that a retype or a delete can strand values (a recorded gap). A
  ref field's _target constraint_ (`allowedRefIdsOf`) is not part of the check
  yet — only the picker applies it (a recorded gap).
- **Name resolution**: CLI/actions accept field/tag _names_; resolver does a
  unique-text lookup among `sys.field`/`sys.tag` nodes (error on ambiguity).
  A write that sets values (`node.add`, `node.addTree`, `node.update`, and
  those calls in `node.batch`) takes `createFields`, the CLI's `--create`: each
  field it names that does not resolve is defined as `field.define` defines
  one, planned into the write's own transaction, so a write that fails leaves
  no field behind. A `sys.*` name is never minted. Resolution is dynamic at load — at our scale (\<\<100k
  nodes) caching is premature; revisit only if load profiling says so.
- **A CLI value is parsed as its field's declared type**, never guessed from
  its shape (`parseFieldValue` in `@kb/cli`'s `map.ts`): `kb set <n>
<field> 42` writes the string `"42"` into a text field and the number `42`
  into a number field, a ref field takes the argument as a node id, and a
  checkbox takes `true`/`false`. An argument the type cannot read (`abc` for a
  number) is a usage error, exit 2. A field that does not exist yet reads as
  text, which is what `--create` mints. There is no per-value type flag: the
  field already says what its values are, and a flag that disagreed with it
  would only be refused by the write check.
- **Refs / `:node/mentions` (the reference relationship, carrier-independent).**
  Three things carry a reference in this model, and `:node/mentions` is emitted
  from **each**:
  1. a wiki-link in **text** — `[[node-id|label]]` or bare `[[node-id]]`,
     read by the inline grammar, the token's one statement
     (`@kb/model`'s `inline.ts`, `refTokenAt`; `mention.ts`'s
     `mentionSpans` is its refs), so a mention is exactly a ref the page
     draws: a token inside inline or fenced code is code, and a ref binds
     tighter than emphasis, so `**[[id]]**` is a ref between literal marks —
     whether the text is the node's own `text` or a `{t:"str"}` value it
     holds (`nodeMentions` in `@kb/query`): a text field's value is written,
     rendered and followed exactly like node text (DESIGN-UI.md → Field
     values), so a token in it references exactly like one in node text;
  2. a `{t:"ref"}` **prop value** — a typed field pointing at a node;
  3. an id written in a **stored query or a view's filter**, so a saved
     query, a lens and a view are referrers of what they are about. A
     `{t:"str"}` value that is one datalog query is a stored query, in
     whichever field it is: the field that holds one is a text field, so
     only the value can say it. A query points at each node whose id it
     compares with `:node/id` (in a pattern, a lookup ref, or a predicate
     that compares for equality) and at each field it reads
     (`:f/<field id>`). A [view's filter](#view-nodes) points at its field,
     and at the value it asks for when that can only be an id: a ULID or a
     `sys.` id, not a label that is also one (`pinned`). Both are parsed,
     never searched: a query's other strings, a query that does not
     parse and a filter for words point at nothing. A node kb ships is no
     exception: `sys.f.type` lists the queries that read a node's tags,
     which are what a change to it would reach. A saved query file is a node
     of every session's graph ([Query layer](#query-layer-horizontal)), and
     so a referrer as a stored one is. So a query that asks what links
     to a node is one of its own answers, with every other stored query, lens
     and view that names the node (a view focused on it is one by its ref).
     `kb query`, a generated page, a graph lens and an ontology give that
     answer whole; only the outline leaves a query's own node out of the
     results it draws under it. A query that wants none of them says so:
     `(not [?n :f/sys.f.view _])` leaves out the view nodes and
     `(not [?n :f/sys.f.query _])` the query nodes.

  Each is a **carrier** (`RefCarrier`) of the derived attribute, and the
  index reads them through one table: the derived ref attributes
  (`DerivedRef`, `CORE_DERIVED` in `@kb/query`'s `index/derived.ts`), each
  named once with its cardinality and the carriers that feed it. Each
  distinct target any carrier names is one `:node/mentions` fact of the
  source (deduplicated per source→target, since the
  attribute is cardinality-many) — same shape as Logseq `:block/refs`
  (parse-at-transact). A new way of pointing at a node is a carrier added to
  that entry, and a new derived relation is an entry; there is no second
  pass beside the table. A family adds a carrier by declaring
  values that carry references (`refCarriers`, `ValueRefCarrier`;
  Extension families), which `derivedWith` adds to the mention entry: one
  field's values (`field`, as canvas reads its document field) or every
  field's (no `field`, as a date carrier reads any date-typed field). Core
  declares the third kind the same way (`QUERY_CARRIER` in `@kb/query`,
  `FILTER_CARRIER` in `@kb/views`). The
  carrier reads each value with the field it is in, the field's id and
  declared type (`ValueField`, typed by `fieldTypeOf`), because a date and
  a text are both stored as `{t:"str"}` and only the field says which. A
  value names its targets by id, or **by key** (`KeyRef`): the nodes whose
  key field holds a text value, whatever their ids (a day by its date,
  say), so a node a family finds by a key it manages is referenced under
  any id it was made with. What a carrier may
  read of the graph beyond its node is one object, `GraphReads` (each
  field's type, who holds a key), handed over by the index, so the index
  knows when to read a node again: when it changes, when a target it names
  starts or stops existing (the engine keeps, with what it read, the ids
  it looked up: `NodeFacts` in `index/node-facts.ts`), when a field it holds
  changes type, and when a key it asked about changes holders, a node
  taking it, giving it up or being deleted (`NodeTable.change`, which
  indexes a key field the first time a carrier asks about it). For the type:
  the node table remembers each field's type with every id its reading
  looked up, the field and the option it chooses (a person's own option
  may name the built-in type), so the option retyped, deleted or arriving
  retypes the field as surely as the field's own choice does. A
  field's other edits, its label say, read no holder again. The UI renders inactive text refs as
  accent links (click = zoom, ⌘/Ctrl-click = jump); the relationship itself is
  queryable, not UI-only. Example — nodes that reference a target:

  ```
  [:find ?from ?text
   :where [?e :node/mentions ?m]
          [?m :node/id "n.root-a"]
          [?e :node/id ?from]
          [?e :node/text ?text]]
  ```

  (`kb backlinks <id>` is the shorthand; `@kb/query`'s `queries.ts`
  `backlinksQuery` is the single owner of that EDN, and the browser reads it
  through the `@kb/queries` alias rather than keeping a copy.)

  **Why one attribute for every carrier.** A ref prop _is_ a relationship. When
  only text tokens made the reference, `kb backlinks` and the UI's References
  section silently missed every prop-borne reference — a status value did not
  know its tasks, a tag did not know its instances, and a contextual reference
  did not appear on the node it referenced. The alternative (ask twice and
  union at each call site) is the second `if` on one distinction that Rule 1
  forbids, so the fix belongs in the relation, not in the question. The carrier
  distinction survives exactly where it is a genuine lens: the graph's
  `mention` / `child` / `ref-prop` edge kinds label provenance, and each is
  therefore read from its own carrier (`collectEdges` in `@kb/graph`,
  `packages/extension/graph/src/edges.ts`, scans text tokens — `nodeMentions`,
  the same reader the index uses — children and ref props separately and
  never queries `:node/mentions`, which would double every prop edge); an id
  in a query or a filter has no edge kind, so a graph draws none for it. The
  field a reference comes through is the other lens: each carrier reads a
  reference with the field whose value holds it (none for the node's own
  text or its owner), and `NodeIndex.referenceFields(node, target)` answers
  it from those same carriers, so References lists a node "as due" for a
  date as it lists one "as owner" for a ref, and no surface scans props for a
  second copy of what a carrier reads. The
  one place two carriers meet is a **typed mention**: a source that both
  mentions a target and holds it in a ref field has said what the mention
  means, so the projection folds the mention into that relation's edge (its
  weight rises by the mention's). A lens that draws mentions but not that field keeps the
  mention; the rule lives in the one projection, never in a renderer.

- **`:node/owner` (who seeds a node), derived, never stored.** The second
  entry of the derived table: a seeded node's owner is the declaration whose
  seed holds its id (Extension families → the seed's provenance), and the
  fact points at that declaration's node under `sys.extensions`
  (`sys.extension.<name>`), cardinality one. Its one carrier closes over
  the owners the host hands the index (`derivedWith({owners})`, fed by
  `bundledSources()` on every host that builds an index: the runtime's
  open, the client, the page's replica, which tells them to its engine
  with the nodes), so an index handed none derives
  none, and a family node is never its own owner. It is never a prop:
  `node.get` shows nothing new, opening writes nothing, and a seed id that
  moves to another family's declaration answers its new owner on the next
  build with no migration. The same carrier feeds `:node/mentions`, because
  a seeded node points at its family as surely as a ref does: a family's
  node lists what it seeds among its References, and `kb backlinks
sys.extension.<name>` answers it.

  ```clojure
  ; who owns sys.f.canvas
  [:find ?label :where [?f :node/id "sys.f.canvas"] [?f :node/owner ?e] [?e :node/text ?label]]
  ; what canvas seeds
  [:find ?id :where [?e :node/id "sys.extension.canvas"] [?n :node/owner ?e] [?n :node/id ?id]]
  ```

- **`:node/is` (what a node is), derived, never stored.** The third entry
  of the derived table: each tag a node carries (`sys.f.type`) and every
  tag each of those extends (`sys.f.extends`, `tagAncestors`), so a node of
  `#meeting`, which extends `#event`, is an `#event` too. `[?n :f/sys.f.type
?t]` stays "tagged exactly", and `[?n :node/is ?t]` is "is a, subtypes
  included"; `isA` and `kindsOf` in `@kb/model` are the same reading
  outside datalog. Its carrier reads a tag's chain through the index
  (`GraphReads.ancestors`), which remembers every tag the walk looked up
  (`ReadMemo`), so a tag that changes what it extends, appears or vanishes
  restates the nodes it is on, however many hops away; a cycle a write let
  through ends the walk, each tag on it once.

  ```clojure
  ; every #event, each #meeting (a tag that extends it) included
  [:find ?id :where [?t :node/text "event"] [?n :node/is ?t] [?n :node/id ?id]]
  ```

  Optional Logseq-style `:node/path-refs` (ancestor mentions) is backlog —
  add only when a real query needs hierarchy-scoped reach.

- **Contextual references** (Tana references) are the node kind built
  on that relation: an ordinary node carrying `sys.f.ref.target`, a ref prop
  naming a target. The field is the whole declaration — there is no `#ref` tag,
  because a node with no target is not a reference at all (see
  [Kinds, roles and options](#kinds-roles-and-options)). Its row shows the
  target — current text, tags, fields and children — at the reference's place;
  the reference node owns only that place — a new node _kind_, not a new node
  _type_, exactly like a query node. Anatomy and the rendering and editing
  rules are in
  [DESIGN-UI.md → Contextual references](./DESIGN-UI.md#contextual-references-2026-08-27).
  Creating one needs no new action:

  ```bash
  kb action-invoke '{"id":"node.add","input":{"text":"","parent":"<host>",
    "props":[{"field":"sys.f.ref.target","value":{"t":"ref","v":"<target>"}}]}}'
  ```

- **Display text** is how a node's words reach a page, a list or a
  document. It is one projection, `@kb/model`'s `display-text.ts`, and
  every surface that shows a node's words reads it. Its source is the
  node's title (`nodeTitleOf`, under tag behaviours above), which still
  holds markup. That markup is the inline grammar of node text, and
  `@kb/model`'s `inline.ts` is its one home: emphasis, code (inline and
  fenced), links, bare urls, `assets/` media and references. The editor and
  every reader parse with it. The source has two readings:
  - **Rich**: the source drawn through the grammar, a reference as a
    pill. A surface uses it where it has room for a line of text: a row,
    the page's title, a text field's value.
  - **Plain** (`plainWords`, `nodeName`): words with no markup. Text and
    emphasis read as their words, code as its content, a link as its
    label, media as its alt text, and a run of whitespace (line breaks
    too) as one space. A surface uses it wherever only a string fits: a
    breadcrumb, the tab's title, a list (Recent, Pinned, ⌘K, search, a
    picker), a graph or canvas label, a tooltip, a toast, an accessible
    name.

  A reference reads the same in both. One a node stores (a value, a tag, a
  field, a card) is an id whatever it looks like, and `refName` says it: its
  target's name (the target's own plain reading), in Trash or not, or, its
  target gone (`refStateOf`), the word "deleted". A target with no words
  reads as "Untitled", and one that loops back to itself through its
  targets' text reads as its id. How a page draws the state is
  [DESIGN-UI.md → References to what is deleted](DESIGN-UI.md#references-to-what-is-deleted).

  A token in text, `[[id|label]]`, reads as its label, trimmed, when it has
  one, else as `refName` says. `mentionReading` answers for every reader, so
  a pill and the words beside it never disagree. Only
  text can hold a target that was never an id, `[[Reading list]]`: with no
  such node, a target that has no id's shape (`isNodeIdShaped`) names
  nothing. It reads as the words it was typed as, and its state is `words`,
  neither live nor deleted. So an id of a shape kb does not mint, typed in
  text, reads as itself once its node is deleted. Where kb writes a token
  into a text it makes, for a reference whose target is deleted (a title
  from a field, a reference's row, an ontology's warning), it labels it with
  the word (`goneMention`), so that one is never taken for words.

  The stored text takes no reading where it is source, meaning it is
  edited or read back. That covers the editor, and what the CLI and MCP
  print of a node (`kb get`, `kb children`, `kb search`, `--json`). Their
  output is pasted back (`kb add --outline`), and an id is how an agent
  names a node, so markup and ids stay intact.

  Text written out of kb names a reference in one of three forms
  (`RefForm`): its words (`label`, `mentionReading`), a `[[words]]` link
  (`link`; words holding `[`, `]` or `|` cannot sit in one and are written
  as words, and so is "deleted", which names no page), or its token as stored
  (`id`). In an export, the word "deleted" for a tag or a field would be read
  back as its name. So a tag that is deleted is left out, and a field that is
  deleted is written by its id, which keeps its values and keeps two such
  fields apart. A writer that keeps the markup, such as a markdown export,
  reads the source with each reference in its form and the rest as written
  (`markupWords`); plain text is the plain reading with each reference in its
  form. Both live in `display-text.ts`, so no writer names a reference itself ([Outline formats](#outline-formats--one-tree-one-codec-each)).
  A docs template's `renderText` reads every token as `:node/mentions`
  does, which is as the page draws it.

- As facts, which is how a query reads a node: `[id :node/text v]`,
  `[id :node/child child]` (+order), `[id :f/<fieldId> v]`, a ref value being
  the node it points at, so datalog joins and walks the graph
  ([Query layer](#query-layer-horizontal)).

### Order within a row slot

A [row layout](DESIGN-UI.md#outline-layout) stores a part’s place and
its optional position together on its rule. `sys.f.outline.rank` uses
[sibling ranks](#sibling-ranks). Moving a part writes only its own rule,
including when a tag places it among inherited neighbours. The first
rule to choose the place supplies its rank. Without one, contributions
retain their registration order. Equal ranks break ties by contribution
id. Where a slot limits what it shows, the padlock goes first.

### Sibling ranks

A sibling group is a parent's `children`, or the forest roots. A child's place
is its index in the parent's array; the forest roots have no array, so their
order is each root's `order` rank. Every node carries a rank all the same, kept
consistent with its group's visible order, so that a node moving between the
two kinds of group already has one that fits. The home of the mechanism is
`@kb/model`'s `order.ts`, and every writer goes through it: the create and
move operations, every store's commit (`rank-tx.ts`), the merge, and — through
the operations — the UI, which sends only a position.

- **A rank is a variable-length base-36 fraction.** `rankBetween(a, b)` is
  always strictly between its bounds, because a rank can always grow by a
  character; a head or tail insert steps instead of halving the gap. A tail
  step reads the `k + 1` digits after a rank's run of `k` leading `z`s as a
  counter and adds one, and when the counter would start with `z` the run
  grows and a wider counter starts (`y`, `z1`, `z11` … `zyz`, `zz1`); a head
  step is its mirror over leading `0`s. Each run holds 36 times the steps of
  the last, so n appends in a row grow a rank by about two characters per
  factor of 36: 3 characters at 1000, 7 at 50 000. No rank ends in `0` (it would tie with its own prefix);
  a bound that does is read without it. The property test beside it holds
  `a < between(a, b) < b` for any two ranks, long ones included.
- **A placement is a position, and the rank is derived.** `node.add` and
  `node.update` take `parent` and `position` — the index in the target group,
  the end when omitted — and never a rank. `rankForInsert(siblings, position,
current)` is the one derivation; it keeps a moved node's rank when it still
  fits, so re-placing a node where it is writes nothing. `compareRootOrder` is
  the one root comparator (ranked first by code units, then id), and
  `siblingSlots` the one group view a position indexes, on the server and in
  the UI alike.
- **The commit settles ranks; the store promises it.** Every `EffectStore`
  adapter passes each transaction through `rankTx` against the state it is
  about to merge into, inside its own exclusion, and applies, records and
  reports (`StoreCommit.tx`) that result. `rankTx` repairs every group the
  transaction touches — a member upserted, or the parent whose array it is —
  so that every member is ranked, ranks are well formed and at most 12
  characters, and they strictly increase along the visible order. It keeps
  what already fits, places the rest between their neighbours, and re-spreads
  a group only when it holds a rank no writer could have produced. A node
  committed without a rank therefore gets one, and two writers that appended
  from one read never leave two siblings on one rank: the second commit sees
  the first. Untouched groups are left exactly as stored. `storeContract`
  holds all of this for every backend. `rankTx` reads the state it settles
  against with the transaction laid over it (`TxOver`), and the state knows
  which groups are well ranked, so a group is settled again only when the
  transaction moves a member or a rank in it, and an edit of a node's text
  settles nothing.
- **A place kept in Trash is ranked with its group.** A node in Trash holds the
  rank it had among its siblings ([What Trash is](#what-trash-is)), and that
  says where it was only beside the ranks it was read among. So a re-spread
  counts the place in and writes its rank anew with theirs. A group no commit
  has ranked, from a hand edit or an older kb, gives a node that leaves it for
  Trash no rank to hold: the commit that takes it away ranks its place with
  the rest.
- **A merge settles ranks like a commit.** `mergeNodeSets` ends with the same
  `rankTx`, so two branches that each appended a root from one read never
  merge into a tie ([Merge](#merge)).
- **Opening is a read.** `openKb` writes only when a real migration runs (the
  seed adds or retires something, or a field-type value or a legacy
  `{t:"date"}` value is rewritten), and
  then commits exactly the nodes it changed. A node without a rank is ordered
  in memory by `compareRootOrder` and ranked by the next commit that writes its
  group, so reopening a store leaves its bytes, fingerprint and tail alone.
  A store written before view nodes is not one of those: opening only warns
  that it holds the old shapes, and `views.migrate` rewrites them
  ([View nodes](#view-nodes)).

### The plan graph

A write plan (`node.add`'s `planNodeAdd`, and every plan built from it) reads
and writes one port, `NodeGraph` in `@kb/model` (`node-graph.ts`). The port
answers a node by id, a type's nodes by text (name resolution:
`resolveFieldIn`, `resolveTagIn`), each node's parent, the nodes that list it
(`parentsOf`: more than one only after a hand edit), and every sibling group
by position (`slots`, a read-only view; the roots in visible order). A plan
writes a node whole (`put`) or files a new child under a parent
(`insertChild`), and every answer after that includes the write. A move is one
plan over it, `planNodeMove`: the node leaves every list that names it and
joins the group at its new place, with the rank that place implies, whoever
moves it (`node.update`, a batch, `node.restore`, a delete into Trash). The port
promises one precondition and one behaviour. The precondition is that the set
is a forest after every write; a child id may name no node. The behaviour is
that every answer equals a naive reading of the node set as it now stands,
and nothing a reader is handed can change the graph. A group view is valid
until the next write: it reads the graph's own lists, so reading it after a
write throws rather than answering from a group that has moved. The port has no
`delete`, because a plan only adds or moves nodes, and `node.delete` hands
its ids to the commit.

`IndexedNodes` is that graph, laid over a `StoreState`
(`IndexedNodes.over`): it holds what the plan wrote, and reads the rest from
the state, which it never writes. A plan therefore pays for the nodes it
asks for and writes, not for the size of the store. The state is the
session's own, not a copy, so a graph is good until that state moves, and
every question after that throws.

It holds each written node's own working list of children, so filing a child
appends to that list and the parent is rebuilt once, when it is next read,
not once per child. That list is the only record of a written node's
children: the node itself is held without them, and `get` is the one place
the two are joined, so no read sees children the graph no longer holds. The
roots are the state's until a plan moves one. From then it holds them in a
`SortedList` (a treap: a search tree on the visible order with each
subtree's size), so placing a node at the roots, taking one out and reading
a root by position each cost O(log R). Appending to one group within one
plan steps each rank after the last (`rankBetween`'s tail step), whose
growth is logarithmic ([Sibling ranks](#sibling-ranks)), so a plan of
thousands of siblings under one parent keeps every rank usable and reads a
constant number of neighbours per item.

A commit's plan (`persistPlannedEffect`, `GraphWrites.commit`, a capture
target) is handed the session's `StoreState` itself, and a plan that needs
no graph of its own reads names, parents and nodes from it. When another
call of the same session commits while a plan waits, that plan has read two
states: whatever it answered is dropped, a refusal too, and it is made
again. `node.batch` plans its calls over one working state that takes each
call's writes, so its calls share one set of indexes.

`node-graph.contract.test.ts` holds the graph to a naive reading of its
nodes, over a fresh state and over one that was asked and then moved, using
random forests with dangling children, and random renames, retags, re-ranks,
moves and additions by either write. The graph holds stored nodes only. The
index's virtual nodes are saved queries, never fields or tags, so name
resolution and a field's cardinality read the same as they would from the
index.

### Merge

`mergeNodeSets(base, ours, theirs, today, merges)` is the one three-way merge of two node
sets against their common ancestor; the git driver for `nodes.jsonl` is only
its boundary (AGENTS.md → merging `nodes.jsonl`). It resolves by node
id and, within a node, by **concern**: a concern that only one side changed
takes that side, whatever either side did to the node's other concerns. Given
two stores it never throws and always returns a store — a forest, every node
ranked — and whatever it could not decide it names as a conflict, keeping one
side's value so nothing is lost.

| concern   | what it is                                                                  | changed when                     | both sides changed it, differently                                                           |
| --------- | --------------------------------------------------------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------- |
| existence | the id is in the set                                                        | a side added or deleted it       | only a deletion can disagree — rule 1                                                        |
| content   | everything but `id`, position, `updatedAt` and the creation record: `text`, `props`, `createdAt` | its bytes differ from the base's | the newer `updatedAt` wins; an equal stamp keeps ours and reports `modified-both-same-stamp` |
| position  | the parent id, the rank and, in Trash, where it was before, **one value**   | any part differs from the base's | ours, reported `modified-both-position`                                                      |

A node's slot among its siblings is its rank, so a reorder, a reparent and a
re-rank are all the one position concern: one side's reorder and the other
side's reparent of the same node conflict rather than combine into a place
neither side wrote. Each side is read as the store would commit it — `rankTx`
over the whole side — so every rank agrees with its group's visible order; a
committed side reads back unchanged.

1. **Existence is decided from the three sides alone.** An id both sides
   hold, or that one side added, lives. An id one side deleted is gone when the
   other side's copy has the base's content and position — a stamp alone is
   not a change — and otherwise lives, reported `deleted-and-modified`.
2. **Content and position merge three-way** by the table. A node only one side
   holds takes that side whole. `updatedAt` is content's clock, not content:
   the merged node carries the stamp of the side whose content it took, or the
   later stamp when both sides' content agrees.
3. **Children are derived, never merged.** A parent's `children` are the
   living nodes whose merged parent it is, in rank order (then id); every
   other living node is a root. No side's `children` array is read after it
   has given each node its parent, so no child can dangle or have two parents.
4. **The forest is closed by two rules**, repeated until neither applies:
   - _A living node brings back its merged parent_ when that parent is gone,
     with the version of the side that kept it. The parent is reported
     `deleted-and-modified` unless the node that brought it back is itself
     reported or itself brought back — that report already names the
     decision, so an edited leaf against a deleted subtree is one conflict, on
     the leaf.
   - _A cycle adopts ours._ Each side is a forest, so a cycle can only join
     positions taken from different sides. Every node on it that ours holds
     elsewhere takes its whole position from ours, once, and is reported
     `modified-both-position`. Ours is a forest, so this ends; should a side
     not be one, the cycle's least id becomes a root instead.
5. **Ranks settle as a commit's do**: `rankTx` over the result. Order along
   each group is kept; only ties and unusable ranks are rewritten.

Swapping ours and theirs changes nothing unless a conflict is reported:
"ours" is only ever the tie-break of a reported conflict.

#### The creation record in a merge

The creation fields (`sys.f.createdBy` and `sys.f.changedByOthers`) are not
content: their sides merge by their own rule, so two branches that differ only
there do not conflict. Same creator: `changed` is true if either side has it.
A record on one side only: kept, with `changed` true (even when `base` held
it). Disagreeing creators: none (origin unknown, which uninstall keeps).
`changed` winning is the more careful answer: a node someone else changed is
never read as untouched.

#### Trash in a merge

Each side's own outline says what is in [Trash](#removal) there, and the
fields that say where a node was before go with its position: a node put in
Trash on one side and edited on the other keeps both. Six rules hold beside
the five above.

1. **In Trash on both sides is no conflict.** The position is the one of the
   later day. Of one day it is the greater by its bytes, whichever side has it.
2. **In Trash and unchanged on one side, deleted for good on the other: gone.**
3. **What one side deleted for good goes or comes back whole**, when the other
   has it in Trash or took it out of there: the highest such node, and all
   that was deleted under it. It comes back when a node of it entered or left
   Trash on that other side, or lives by any other rule. One report,
   `deleted-and-modified`, names the decision.
4. **Work is never put in Trash without a word.** What one side made, wrote or
   placed in a node the other put in Trash is in Trash with it. The node is
   reported `deleted-and-modified`; for one the other side does not have in
   Trash, the nearest above it that it does.
   A `modified-both-position` report covers the move alone.
5. **Gone by rule 2, but named by what the merge keeps**: it comes back by
   rule 3, and is reported, when a node names it in a way the side that deleted
   it does not hold. A reference that was there when it was deleted is not
   asked about again. `writtenIn` (`@kb/model`) looks for the id as plain text:
   in a text, in a value (so in a query too) and as a field in use, but not in
   the value of a field that keeps nothing (`sys.f.weak`).
6. **A root is in Trash since the day of the merge**, unless both sides had it
   there and no side had a node of it outside: then since the later of their
   days. So a branch merged late, and a node that comes back, do not say they
   were in Trash while a side had them elsewhere or not at all. The day is
   given to `mergeNodeSets`; the driver reads the clock. A root put in Trash
   without saying where it was says where the other side has it, and what the
   merge leaves outside Trash says nothing of it.

### Removal

A node is taken away in one of two ways. **Trash keeps**: a node in Trash
stays a node, and can be put back where it was. **Deleted for good is final**:
the node leaves the store. Which of the two `node.delete` does is the store's
own setting.

#### Deleting a node

Deleting is an action of its own, `node.delete`, because it is the write a
caller most needs to name on its own: a guard matches an action by its id
([Action registry](#action-registry) → Interception).

A node goes with everything under it. What should stay is moved out first. The
answer is `{id, outcome}`, and the first line that fits decides it. A batch and a
`node.merge` answer the same of each node they take away, as `removed`:

| The node                                              | What is written                                   | `outcome` |
| ----------------------------------------------------- | ------------------------------------------------- | --------- |
| is not there                                          | nothing, unless a list still names it (below)     | `absent`  |
| keeps nothing, and Trash is on or it is there already | it leaves the store                               | `deleted` |
| is in Trash already                                   | nothing                                           | `trashed` |
| any other, where Trash is on                          | it goes to the top of Trash                       | `trashed` |
| any other, where Trash is off                         | it leaves the store, and every list lets go of it | `deleted` |

A delete made twice is therefore no failure, and the second one writes nothing.
The page's undo takes one back, out of Trash or
[into the store again](#putting-a-node-back--nodeputback).

- **Whether Trash is on** is a setting of the store, `sys.f.trash.enabled` on
  `sys.extension.core`, shown as _trash_ in Settings and read by `isTrashOn`
  (`@kb/model`'s `trash.ts`). In a store that does not say, Trash is off
  (`TRASH_UNLESS_SAID` there). It stays off until what an extension made, and
  takes away again itself, leaves no copy there
  ([the plan](docs/research/2026-12-27-trash-plan.md), phase 7b). What is in
  Trash when it is switched off stays.
- **Keeping nothing** means that nobody loses anything: the node has no text but
  spaces, no children, and no value but its tags, what a reference row shows
  and where it was, it is not a `sys.*` node, and no other node
  [refers to it](#what-trash-is). Deletes that follow one another in a
  [batch](#batches-of-writes--nodebatch) are taken together: a row under it or
  one that refers to it, which goes with it and keeps nothing either, holds
  nothing back. So rows that only name each other go.
- **Taking back what was just made is no loss either.** A caller says what it
  put in the row when it made it (`made`: `{text?, props?}`), and a row that
  holds only that keeps nothing. The stored node is judged by it, so one that
  holds anything more, a tag put on its words since included, goes to Trash
  whole. It counts only when a person is behind the call (`hasPerson`); from
  anyone else it is ignored, or it would be a way to delete for good.
- **Automatic cleanup waits for an empty row.** With `when: "empty"`,
  `node.delete` checks the row at commit, including in a batch. A row
  with words, a child or a field value beyond its starting values stays
  in place (`kept`) and the rest of the batch goes ahead. A page that
  already removed the row offline undoes that removal with `node.putBack`
  and `when: "absent"`, so it leaves a row the server kept alone.
- **Only a person changes what is kept.** Core guards every commit
  (`trashSettingsGuard`, [Action registry](#action-registry) → Interception)
  and asks for one when a write changes the setting, or marks a field as
  keeping nothing (`sys.f.weak`, below). `--force` does not answer it, and MCP is
  refused with `approval_required`.
- **Trash is a safety net, not a security boundary.** Who is calling is
  declared, not proven (GAP [[01M413SP3QSSQJMKKDK3W3J6G8]]). A program that
  writes the store's files, or commits outside an action (`@kb/client`), is
  asked nothing. And an agent can blank a node's text and then delete the empty
  row.

A list may still name a node that is gone, after a hand edit or a text merge
that lost its line. The outline is then no forest, so the store takes no
write until the list is mended. Deleting the missing node mends it: the
answer is `absent`, and the list lets go of the id. When several nodes are
missing, one batch that deletes them all does it.

**A pin goes for good with its node.** A row of the Pinned list is a way to
the node it shows (`pinsOf`, `@kb/model`'s `pins.ts`), so a delete that is
final, `node.purge`'s or one where nothing is kept, takes the node's pins too
(`goingWith`). It answers for the node and what was under it, and does not
count them. While the node is in Trash its pins stay in the list, to show again
when it is back, and so does a pin someone wrote in or filed something under.

One planner says what a removal writes (`planRemoval`, `@kb/model`'s
`removal.ts`), for the action, for a call of it in a batch, for a location a
person forgets ([Locations](#locations)), and for the node a `node.merge` takes
in. That one is judged as the merge leaves it: its text and its children have
gone to the other. What it still holds, a tag too, or that something refers to
it, keeps it in Trash, with its own text to know it by.

#### What Trash is

**Trash is a node.** Core seeds `sys.trash`, named Trash, at the top level,
and what was put in Trash is what is under it. A node there keeps its id, its
text, its fields, its tags and its children, so a reference to it still
resolves, a tag there still types its nodes and a field there still reads its
values.

- **Being in Trash is read, never stored.** A node is in Trash when
  `sys.trash` is above it, and its _root_ is the child of `sys.trash` it is or
  is under. `@kb/model`'s `trash.ts` is the one owner of the reading:
  `trashRootOf` answers for one node, walking up, and `trashedIn` for every
  node at once, walking down. `sys.trash` is not in Trash itself.
- **A root says where it was**, in three fields that core manages
  (`sys.f.managedBy`): `sys.f.trash.at` (_in Trash since_), a day, since kb's
  dates are days; `sys.f.trash.from` (_was under_), the parent it left, where
  none beside a day means the top level; and `sys.f.trash.rank` (_was at_),
  its [rank](#sibling-ranks) among its siblings there. They go with its place
  ([Trash in a merge](#trash-in-a-merge)). `trashProvenanceOf` reads the three
  as one, and `inTrashOf` answers the day and the parent for any node in Trash,
  with the root it reads them off. A root with no day, from a hand-edited file or
  an older kb, does not say where it was. The page over a node in Trash says the
  first two, and Trash's table has them as columns, so on the node itself they
  are _tucked_, and its rank, which is nobody's to read, is shown _never_.
- **The commit says it, not the caller** (`provenancesOf`, a step of
  `persistEffect`). It compares the graph before and after the write, so an
  action, a batch, a merge of two nodes, a raw transaction and the page's own
  copy of the store say it alike, and it adds a node the write left alone where
  only the lists around it changed. For a batch it is worked out call by call
  ([Batches of writes](#batches-of-writes--nodebatch)). A write that names
  nothing in Trash is committed as it is. The day is the commit's, whatever day the write gave.

  | A node goes                                                | The commit writes                                  |
  | ---------------------------------------------------------- | -------------------------------------------------- |
  | from outside Trash to be a root                            | the parent and the rank it had, and today          |
  | new to the store, as a root                                | today, beside the parent and the rank it came with |
  | out of Trash, with what is under it                        | none of the three, on every node that leaves       |
  | deeper into Trash, from place to place there, or elsewhere | nothing                                            |
  | anywhere, when a store is put back whole (`store.restore`) | nothing: the store says what the backup said (a backup from before Trash existed gains an empty `sys.trash`) |

  It runs after the seed choices and before the lock gate and guards.
  The system and virtual write checks judge the caller's transaction.
  Locks judge a caller's edits to these fields and leave the commit free
  to add or clear them. An action answers with the node as the commit left it.

- **A move into Trash is a removal.** `removedBy` names what a write takes:
  what it deletes, and what was outside Trash and is in it after the write,
  each with everything under it. Every rule about a removal is asked of that,
  as a `judgedWrite` (the nodes a write writes, and those it removes): the
  write protection of `sys.*` nodes, locks and lock controls, and a script's
  reach. So what may not be deleted may not be put in Trash, for the same
  reason and past the same `--force`.
- **Trash itself is never removed**: `sys.trash` is neither deleted nor put in
  Trash, and `--force` does not change that (`trashRemovalRefusal` in
  `@kb/operations`, which the commit gate asks before any lock exception, so
  a host bypass does not skip it). A restore of a backup made before Trash
  existed puts an empty `sys.trash` back as part of its transaction
  (`store.restore`), so a store always keeps Trash and moving a node there
  works right after the restore.
- **Where a node was is not copied.** Undo and redo leave it to the commit
  (DESIGN-UI.md → Undo/redo is action-level), and an outline is written
  without it ([Outline formats](#outline-formats--one-tree-one-codec-each)).
- **Trash opens in a table** of its roots, with where each was, since when and
  who refers to it (`sys.f.node.referrers`): the collections family's table is
  its default (`ViewKey.defaultFor`, [View nodes](#view-nodes)). With the
  family switched off it is a list, as any node is whose view is not here.
- **A field may say its values do not keep what they name** (`sys.f.weak`, a
  checkbox on the field node, read by `isWeakField`). Such a value is no
  reference that holds a node back when kb asks what refers to it. It is
  data on the field, so any family declares it and no code lists fields. _In
  Trash since_ (a date names its day) and _was under_ hold it: that a node came
  from a place is no reason to keep the place. So does a
  [capture receipt](#raw-capture)'s _Captured node_: a receipt says what was
  captured, and does not keep it.
- **What refers to a node** is one question every index answers,
  `NodeIndex.referrersOf(ids)`, of all the nodes a write or a list is about.
  A node refers to another when it points at it in
  the reference relation (`:node/mentions`, Refs in
  [Data model](#data-model--everything-is-a-node)), whichever carrier reads
  it, or when it holds a value of it as a field. Being its parent is no
  reference, and a weak value is none. `kb backlinks`, References and what
  switching a family off would reach (`seedReferences`) read the same relation
  for another question, what links here: they count a weak value and leave out
  who uses a field. An id asked about need not be a node's, so
  what still names a deleted node is found too. Who refers to a node or to one
  under it is that question asked of all that would go with it
  (`referrersInto`), its pins among them, so what is answered is who would miss
  it. That is what `trash.list` answers and the page shows. A row that only
  shows the node, with no words of its own, is known there by what it is under. `NodeIndex.refersTo(node)` is the
  same relation from the other end, asked of a node a plan has written and nobody
  has stored. The index keeps nothing for it, so no write pays for it and no
  first question waits for a map of the whole store. It looks at every node
  once, however many ids are asked about, for one of them written in a text or a
  value or held as a field, and works out what a node refers to only where it
  finds one. Two carriers name a node whose id is not written: a date, by its
  day's key, which is looked for beside the id, and a seeded node's owner, so
  every seeded node is worked out. A carrier a family declares says what its
  values write of a node, the id or a key (`ValueRefCarrier.writes`). One that
  does not say has every value it reads worked out, so leaving it unsaid costs
  time and never a referrer.

#### Taking a node out of Trash — `node.restore`

Any move from under `sys.trash` to somewhere else takes a node out of Trash
(`kb mv`, a drag, an undo), and the commit then clears what it said of where it
was. `node.restore` (`kb restore`) is the move that reads it first. It takes
`{id, to?, force?}` and answers `{id, parent, how}`, where `parent` is the node
it is under now, null at the top level, and `how` says why there:

- **`back`**: under the node it was under, wherever that is now, at the rank it
  had among its siblings there (`planReturn`), so a node put in Trash and
  restored leaves the store as it was.
- **`placed`**: the node it was under was deleted, or is inside it now, or
  nothing says what it was. It goes where a new node that names no parent goes,
  the [capture target](#provider-roles), and what comes out of Trash for that is
  in the answer's `restored`, as an add's is. When that place is inside the root
  itself, as today is inside this week, it goes to the top level.
- **`to`**: where the call said, null being the top level. Only this takes a
  node inside a root out alone.

It is refused, as `invalid_move`, when what the root was under is itself in
Trash, and when a node inside a root is asked for with no `to`. The refusal
names the root to restore first (`details.root`): whether that comes out too is
the caller's to decide. A node that is not in Trash is not restored, and nothing
is restored to a place that is there. `force` is for a `sys.*` node, whose place
is its owner's: what force put in Trash needs it to come out.
One planner says what a restore writes
(`planRestore`), for the action and for a call of it in a batch. The action
declares no `targets`, so a script cannot call it: where the node was is outside
what the script may reach ([Grants](#grants-and-the-script-actor)).

#### What is in Trash — `trash.list`

`trash.list` (`kb trash`) reads what is there, in its order: for each root its
name, how many nodes it is, the day it went in, the node it was under, and which
nodes refer to it or to one under it, how many and the first three by name. A
node of the same root is not among them, one of another root is. A day of null
means nothing says where it was, and a `from` whose text is null was deleted.
`refused` says why the item cannot be deleted for good, null when it can, and
`on` whether deletes go to Trash at all.

It can be asked for some of them: `ids`, each in Trash by itself or under one
that is, or `olderThanDays`, what went in more than that many days ago. One with
no day is not older than anything. The answer then also has what the call below
needs: `referrers`, who refers to one of these items from outside all of them,
and `seen`, what each of their nodes holds ([Action registry](#action-registry) →
What a call saw).

#### Deleting for good — `node.purge`

`node.purge` takes `{ids, force?}`, nodes that are in Trash, and deletes each with
everything under it. `deleted` is how many nodes went, and `referrers` which nodes
still refer to one of them. No other action deletes for good what is in Trash and
keeps something.

- **It takes a person's yes.** It declares `approval: "required"`, so an agent's
  call is refused with `approval_required`, whatever it forces. It is no call of
  a [batch](#batches-of-writes--nodebatch).
- **The server is asked**, for this and for the list, and never a page's own copy.
  What a person says yes to is then what the store holds, and no undo repeats a
  purge or takes it back.
- **What was shown is what goes.** The call carries the `seen` that `trash.list`
  gave with the ids; without one it is refused. It may tell of more than the
  call names, as when one of the items was taken out of Trash since: only `ids`
  go. A node changed since, or filed
  under one of them since, is a `conflict`, and nothing goes. What was taken out
  of Trash since stays out. So there is no action that empties Trash: one that
  worked out what is there after the person said yes would take what that person
  was never shown.
- **A purge is one removal.** The same [locks](#data-model--everything-is-a-node)
  apply to the whole request, including every descendant and any pins
  removed with them. If a lock refuses any part, nothing goes. The Trash
  page and `kb trash empty` name the roots whose own nodes must stay and why,
  and ask for approval to purge only the others; a lock on Pinned itself
  still refuses the purge at commit.
- **What is in use stays**, forced or not: a field that holds a value on a node
  that does not go with it, or a tag that such a node has. The value would have
  no field, and nobody could see it. Any other reference to a deleted node
  shows that it is gone.

`kb rm --purge` puts the node in Trash as `kb rm` does and then asks this of it
(where Trash is off the node is gone by then, and nobody is asked), and `kb
trash empty` asks it of everything there, or with `--older-than 30d` of what
went in before that. Both show the person at the terminal what would go and who
still refers to it, before the question every such call asks ([Action
registry](#action-registry) → Interception). What cannot go is said first, and
left where it is. On a no, or with no terminal, what was in Trash stays there,
and the command says so.

#### A place kb chooses is never in Trash

kb files some things without being told where: an add that names no parent, an
outline or a [capture](#raw-capture) goes where the capture target says, a pin
into the Pinned list, a view node into the Views list, a picture the gallery
keeps into its `save into`, a root that is opened into the Locations list. Any
of these places may be in Trash: today's node, or the week it is under.

- **It is brought out in the write that files something there**, by one step
  (`chosenPlace` in `@kb/contracts`; `placeOf` in `@kb/operations` asks it for
  the capture target's): the root it is there by, and before it the root that
  one's old place is there by, until the place is live (`outOfTrash`,
  `@kb/model`). Each goes back where it was, or to the top level when there is
  no such place, with everything it held. A family that finds a place itself
  asks for it the same way, as `ext.days.today` does.
- **The person is told what came out.** The answer names them, outermost first
  (`restored`, `RestoredSchema`), `kb` says a line for each, and the page a
  toast, whichever action answered it. A capture's receipt does not, since a
  phone has nowhere to say it.
- **Until then the list is out of sight whole**: what reads a standing list
  reads none in Trash, so the sidebar shows no pins and `location.list` no
  roots, and there is nothing in it to unpin or to forget.
- **The capture devices stay there.** Out of Trash, every device in their list
  may capture again, so `capture.pairCode` brings nothing out: it is refused
  until a person restores the list.
- **On the page** a pin and a view bring their list out in their own write, so
  their undo puts it back there (`placeBack`). A family's page asks for its
  place right before it files there (`PageWrites.readyPlace`), a write that is
  no step of the history. The capture target makes its place ready before it
  answers, and the server is told that place by name. Days asks
  `ext.days.today` and waits until the page holds the day out of Trash
  ([DESIGN-UI.md → Days](DESIGN-UI.md#days)). An answer that is in Trash all the
  same is taken as a refusal, so the node goes to the top level and the person is
  told why (`ui-sdk/src/lib/capture-target.ts`). Only a person's ask, or a
  capture, brings a place out: a page that loads restores nothing.
- **A place the caller names is taken as named**, in Trash or not. What kb
  keeps for itself is not a place in this sense: the receipts of captures and
  the record of migrations go to Trash only by force, and are read there still,
  so that no capture is filed twice and no migration runs again.

Each place is a row of one contract, over every store
(`standing-places.test.ts`) and for the page
(`standing-places.contract.test.ts`). An action that can answer `restored` and
has no row there fails it.

#### Out of sight

A bundled family may name roots in `graph.unlisted`. The contents below
each root stay out of shown queries, counts, lists and search, just as
the contents of Trash do. A shown query naming one root includes its
contents and still omits the others. Program queries and reads by id
always include them. Asking search for Trash includes only Trash in
addition to its ordinary results.

**What is in Trash turns up in no result.** Trash changes what is shown, never
what is meant: a list, a search and a query a person is shown leave it out,
and whatever names it still finds it.

- **A query shown to a person leaves it out inside the query.** `shownQuery`
  (`@kb/query`) has the query asked without what is in Trash (`leavingOut`,
  `@kb/datalog`), so a count, a sum and a `not` leave it out as rows do. While
  nothing outside Trash points into it, the answer is the one the graph would
  give if it were not there. Every runner whose rows a person sees asks
  through it (`graph.run`, a view's text, the docs views, an ontology's query,
  a chart, a drawn canvas, `kb`'s own lists and `kb backlinks`, and every
  answer the page reads), and nothing else makes a query know of Trash.
- **Which nodes it asks about**: each one the query answers with, and each one
  it reads something off on the way. A task in Trash does not make its project
  one with a task, and does not keep it from being one without. A node read
  only as a value of another is not asked about, nor is one the query names by
  its id: a task is listed though its tag or its status is in Trash, and is
  counted under that status. The rows of a list are of its first column, so a
  list of statuses leaves out one in Trash. The groups of a count are only its
  labels. What reads an attribute from its other end inside a call or a pull
  (`missing?`, `(pull ?p [:f/_project])`) is given nothing in Trash.
- **A query about Trash answers.** One that names `sys.trash`, or one of the
  fields that say where a root was, in its text or in an input, runs as
  written, so a person can ask what went in last week. A graph drawn of such a
  query draws what it answers.
- **A program gets what it asks.** `graph.query`, a program's subscription and
  a query an action asks for its own use run as written, over every node. A
  program whose rows a person will see says so with the request
  (`AskedQuery.shown`, `graph.query`'s `shown`), as `kb`'s own lists and a
  routine's do.
- **A list read by code leaves it out where it is made**, from one reading of
  what is in Trash, which stands until a write can have put a node there or
  taken one out (`movesTrash`): `NodeIndex.trashed` for a host, and for the
  page its rows' own (`GraphRows.trashed`, which `trashedOf`, `liveRows` and
  `rowsOfKind` read). The nodes a graph draws (`visibleNodes`) are given it. A
  scan that walks a whole graph as a plain map reads Trash in that walk
  (`trashedIn`), so it leaves it out for every caller: `nodesOfKind`, an
  ontology's members, the fields a relation may take, a canvas's comment
  threads and what the checks read.
- **Search leaves it out before its limit**, so what is in Trash takes no
  place of a hit, unless the search [asks for it too](#said-to-be-in-trash).
- **A name means a live node first** (`meantBy`). One in Trash is meant only
  when nothing else has the name, so a new field, tag or docs view may take
  the name of one in Trash. In the same way a view node with no text is named
  after a node that names it and is not in Trash, where there is one.
- **A docs template is given both**: the nodes it may show
  (`TemplateContext.shown`) and every node by its id, for the names of what
  they refer to.
- **By id it is always found.** `node.get`, a reference and a node's own page
  read it wherever it is, a view there is drawn when it is opened, a canvas
  with the comments that went there with it, and its own backlinks are
  answered. A tag there still types its nodes and a field there still reads
  its values, so a node that is not in Trash loses nothing by what is.
- **Nothing there acts by itself.** What kb reads and acts on without being
  asked is out of force while it is in Trash, and in force again once it is
  restored: a [script](#scripts) a node names, a shortcut, a routine and its
  copy in Google Calendar, a paired capture device, the child tag a tag gives
  and the value a field fills. Each is left out where it is read, so all that
  runs it agrees (`trash-acts.test.ts` holds them to it).

#### Said to be in Trash

**What shows a node in Trash says that it is there**, so that nobody goes on
with one unaware. It is one reading for every answer, `inTrashOf`: the root the
node is there by, the day that one went, and the parent it left.

- **An answer about one node carries it** as `inTrash`, `{root, at, from}`: that
  of `node.get`, and of a `node.add` or a `node.addTree` under a parent in Trash,
  which is [taken as named](#a-place-kb-chooses-is-never-in-trash). It is absent
  for a node that is not there. An `at` of null means that nothing says since
  when, nor from where; beside a day, a `from` of null is the top level. The
  answer of a `node.batch` has no place to say it of one of its adds.
- **It names nodes by id and says no words of them.** A script may read a node
  and not the root above it, and an id alone is what it may know of a node beyond
  its reach ([Grants](#grants-and-the-script-actor)).
- **`kb` says it in one line** under what `kb get`, `kb children` and `kb add`
  print, with the nodes by their names: `in Trash since 2026-12-27, from Plan for
spring`, and of a node inside a root, `under Old draft, which is in Trash since
2026-12-27, from Plan for spring`.
- **Rows carry which of the nodes they name are there**, as `trashed`, their ids,
  each once (`trashedAmong`): those of a `graph.query`, which leaves nothing out,
  and of a `graph.search` that asks for what is in Trash too (`trashed: true`).
  It is absent when there are none. The rows stay as they were found. A node is
  known by its id, in a column, a list or a pull, so a row that holds only a
  node's text, or a count, says nothing of Trash.
- **`kb query` says how many** (`2 of these are in Trash`), apart from its rows on
  stderr, so what reads them on stdout reads nothing else, and not under
  `--json`, where the ids are in the answer. `kb search --trashed` says it of each
  hit in the hit's own row, in the words of `kb get`.

### Kinds, roles and options

**A supertag says what a node _is_. A behaviour is a field. An option set is
children.**

Everything is a node, and a tag is a node too — but that is a statement about
_storage_, not a licence to express every distinction as one. Three carriers
exist and they are not interchangeable:

| carrier                                    | says                                                  | example                                                                                       |
| ------------------------------------------ | ----------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| supertag (`sys.f.type` → a `sys.tag` node) | this node **is a** thing of that kind                 | `#rule`, `#gap`, `#check`, `#ontology`, `#todo`                                               |
| field (a `props` key)                      | this node **does** something, or **has** an attribute | `sys.f.query` (a query node), `sys.f.ref.target` (a contextual reference)                     |
| children                                   | these nodes **are the values** the parent may take    | `sys.ft.text` … under `sys.f.fieldType`; `prose lint tsc harness hook ci` under `enforcement` |

**The strip test**, applied before minting a tag: remove the behaviour and ask
whether the node is still that thing. A `#gap` with no `expected` is still a
gap — badly filled in, but a gap — so `gap` is a kind and earns a tag. A node
with no `sys.f.ref.target` is not a reference, it is a plain node, so `ref` is
a _role_ the field already carries and a `#ref` tag would be a second carrier
for one distinction (Rule 1's second `if`). `lint` is not "a check-surface", it
is one of the values `surface` may take, so it is a child of that field.

Two consequences the code depends on:

- **A kind is read from its carrier, never from a display list.** `isQueryNode`
  asks whether `sys.f.query` is present; `contextualTargetOf` asks whether
  `sys.f.ref.target` names a node. Neither consults `node.tags`, which is a
  badge array that deliberately drops kind refs, and neither matches a tag by
  _name_ — a user tag called `query` is a user tag.
- **An option set needs no tag to group it.** Siblings under one parent are
  already a set, and `allowedRefIdsOf` derives the picker's candidates from
  exactly that (see the ref-targets bullet above). This is what "in Tana you
  just add a node" means: a user's own option list is a child added under the
  field, with no supertag minted and no bespoke editor.
- **One list, several fields: the parent is a list node and each field selects
  from it.** A node has one parent, so an option set used by more than one
  field cannot be all of their children. Then the options are children of an
  ordinary list node — no tag on it either, being the node those queries read
  is the whole of what it is — and each field declares the subset it accepts as
  a `targetQuery` over that list. `surface` does it by excluding a sibling
  (`enforcement`'s children minus `prose`); the five graph source fields do it
  by partitioning on a field the options carry (`sys.graph.sources`' children
  filtered by `sys.f.graph.source.kind`). This is still one mechanism — a
  declared query over the option nodes — not a fourth carrier: `targetQuery`
  is the general form and parenting is the sugar for the single-field case.

`#ontology`, `#rule`, `#gap`, `#check`, `#todo`, `#canvas` and
`#approval-policy` remain supertags because each names a thing that exists before any particular field
is filled in, and each templates a field set for its instances — which is the
job a supertag has. `#graph-perspective` was one and is retired: strip a
perspective's renderer and it is no graph, so what it is is the view it
names, a field (View nodes, below).

#### Field types

**A field's type is an option node, and a family may add one.** A field
node's `sys.f.fieldType` is a ref to one of that field's children. Core
seeds the built-in types. The
children are a declared-option kind, `FIELD_TYPE_OPTIONS` (prefix `sys.ft.`,
[Extension families](#extension-families) → Declared options), so a family
declares a type as it declares a backdrop, and its option `sys.ft.<name>.<local
id>` is filed beside them.

**An instant** (`sys.ft.instant`) names a moment anywhere on the clock.
It is built in because any field can need a fixed moment and its form
must hold even with every family switched off. A date and a time each
lack the offset needed to identify that moment. The shared write check
requires a real ISO date and time with Z or an explicit offset
(`2027-01-15T15:00:00+07:00`) and explains a refusal. An empty field
schedules nothing. The page resolves local input in the browser's time
zone at edit time. It refuses a skipped clock time and chooses the earlier
of two repeated times unless given an explicit offset. Travelling changes
the displayed local time and leaves the stored moment fixed.

- **A family's type stores as a built-in one.** Its option chooses the
  built-in type its values are stored as (`chooses: [{ kind:
FIELD_TYPE_OPTIONS, id: "number" }]`, which the fold writes as the option's
  own `sys.f.fieldType`). `fieldTypeOf(props, nodeOf)` reads a field of it
  as that type, one hop and never another family's, so the write check (a
  value's kind and form), cardinality, `kb set`'s parse and datalog read a
  rating as a number, and the store changes nothing. The option outlives
  its family: uninstalled, untrusted or switched off, or its declaration
  dropping the type, opening never deletes a node the fold no longer names
  (only a retirement the declaration states moves one), so its fields keep
  reading as the type they store as, and their values stay what they are.
  Only the family's guard and drawing go with it. A field whose option node
  is itself gone (deleted, or retired with no successor) reads as text, as
  any unknown option's does: it degrades, never breaks.
- **Its own form is its family's to hold, on every surface.** kb's write
  check holds a value to the kind the type stores as; what more the type
  asks (a rating is a whole number from 1 to 5) is a commit guard the
  family's server entry contributes ([Action registry](#action-registry) →
  Interception), so the CLI, MCP and the page refuse the same writes.
- **How it is drawn is its page half's.** It contributes the type's value
  kind to `ui.value-kinds`, by the option
  ([DESIGN-UI → Field values](DESIGN-UI.md#field-values-one-slot-grammar)),
  as the outline does each built-in type's. A type no kind is contributed
  for draws as the type it stores as. The kind is page code
  (`kb-ext-sdk/page`'s `provideValueKind`: its row of data, its glyph by
  name and its surface); no kind is offered as data alone.

#### View nodes

**A view someone chose is a node.** A view is a projection of the graph
rendered in a box its host owns (DESIGN-UI.md → UI points: routes and
views); which view, with which settings, shown for which node, is data, so
it persists, syncs, answers queries and outlives the plugin that draws it.
The vocabulary is `@kb/model`'s `view-node.ts`; the plan it comes from is
`docs/waves/2026-09-24/briefs/plugin-composition.md` §3, phase A1.

- **The view is a field, not a tag.** A node carrying `sys.f.view` (ref, one)
  is a _view node_; strip the field and it is a plain node, so there is no
  `#view` supertag (the strip test above). Its other props are that view's
  params: the view's key reads them (`ViewKey.config.read`), writes them
  (`config.write`, the inverse) and its params schema
  decodes them, so a prop the view cannot read is reported by the field it
  names, never guessed around.
- **Views are option nodes.** `sys.f.view` targets the children of the list
  node `sys.views`, one option per view kb provides, with id
  `sys.view.<view id>` — derived from the view's id, so a key and its option
  cannot disagree. An option of a family (`graph.renderer`, `outline.frame`)
  carries `sys.f.view.family`, a ref to one of that field's option children,
  which is what a query partitions the options by: the graph sources' shape
  (one list, several fields). Each option is derived from a declared view's
  key — its id, `label` and `family` — when the bundled seed is folded
  ([Extension families](#extension-families)), so no option is declared
  twice, and the view contract holds every provided view's key to a seeded
  option in its own family. Core's declaration lists core's views only; a
  feature's views are its family's declaration's.
  Each family declares its view-family options through `declaredOptions` of
  `VIEW_FAMILY_OPTIONS`; the same option fold derives their nodes and ownership.
  Core holds the field and id namespace, with no closed list of family keys.
  An unloaded plugin never deletes an option: the data outlives the code.
  A family can claim the default for one of these groups through
  `familyDefaultViews`. The fold writes `sys.f.view.default` on the
  corresponding group option node. The view must be one the claimant
  provides in that group, and each group has at most one claimant. Reads
  and edits of a frame with no explicit frame view use that group's default.
  Existing stores gain it through the seed's fill-absent pass.
- **View commands belong to the view's declaration.** A view key can name
  its command node by id. The fold derives that node from the same key
  under the declaration's ownership. The palette uses that id for the
  command's registration. Previously seeded ids keep their identity, and
  a switched-off family keeps its nodes while its registrations are absent.
- **The view catalog is the keys.** Every view's key — its id, option,
  label, family, its settings as an Effect `Schema` (annotated with what the view
  shows and what it is shown for) and how a view node's props are read into
  them — is data (core's views in `@kb/views`, a feature's in its family's
  shared package), held by the UI that draws the view and the server alike. A host's catalog is the keys its loaded plugins contributed
  to `ViewKeyPoint`, read through the `ViewCatalog` service
  ([Extension families](#extension-families)); the UI's view contract holds
  every view a plugin provides to a key in the page's catalog. `kb.manifest`
  publishes the catalog beside the actions: per view its id, option, label, family, its
  settings as the JSON Schema the key's params derive
  (`Schema.toJsonSchemaDocument`, the JSON they decode from), and the
  settings a view node holding none reads as, where one can be read. The
  catalog states nothing a key does not, so an agent reading it reads what a
  host decodes.
- **A proposed view is checked by its key, in one place** (generative UI
  mode A: the model writes one view node). `view.propose` — a write with no
  approval that needs only the store and the index, like `node.add`, so it
  runs wherever the caller's store is — takes a view from the catalog (its
  id or its option), settings for it and, optionally, the node it is shown
  for. Its whole check is `@kb/views`' `viewNodeFor`: the settings decode
  strictly by the view's params (every setting legal, none it does not
  declare), are written by the key's `config.write`, and must read back
  through `config.read`, for that host, as the same settings with nothing
  reported. A setting the view takes from its host or its route, which a
  view node therefore cannot hold, is refused by its path. On success the
  node is filed at the end of the Views list and named in the host's
  `sys.f.views` (first when `default`). If the store changes before commit,
  the action replans on the current graph and refuses a claimed view ID.
  On failure nothing is written and the receipt carries every issue as
  `{path, message}`. Any other entry that
  makes a view node from settings is to call the same function. The write
  check does not yet: a view node written through `node.add` or
  `node.update` is not checked against its view's settings
  (GAP [[01M40X308W34T0PGSN12S9K2K2]]). The frame toolbar's edits need no check of their
  own, because each writes one setting through its slot (`frameSettingWrite`),
  which reads back what it writes. A graph view's params are its renderer's:
  the lens every renderer draws through (`@kb/graph`'s `LensParams`: the
  query, focus and hops, the edge kinds, the node budget and the mappings),
  then the settings that renderer reads, so a proposed graph view sets which
  nodes it draws as it sets how. The graph page saves a copy of a
  perspective the same way: proposed as a view node of its renderer, with
  the params that renderer declares (`rendererParamsOf`).
- **A view node renders as markdown where a surface shows text only.**
  `render.view` takes a docs view by name or any view node by id (exactly
  one), shown for `host` (by default the one node naming it). A docs view
  renders through its template whichever way it is asked for; any other view
  node renders as its text (`viewText` in `@kb/operations`): a heading naming
  the view and the host, then a body, and on an html page a figure above it.
  A view that can say itself in text draws its own body (and figure), the
  `ViewDef.text` its contribution carries, found in the host's view catalog
  ([Extension families](#extension-families)); any other view's body is the settings its key reads from the node for that
  host, and the nodes it shows — its lens query's when it holds one, else
  the host's children. One function (`renderViewNodeEffect`) serves the
  action and MCP's `ui://kb/view/*` resources (Surfaces). That generic body
  lists the view's subject; it does not lay it out the way the view does —
  filtered, sorted, grouped, a column per field, drawn as a graph
  (GAP [[01M40X30G92A0E57C02JHQ9A1G]]).
- **A host names its views by ref.** `sys.f.views` (ref, many) on any node
  targets every view node (`VIEW_NODE_TARGET_QUERY`). Scope is per node:
  a view shown for every node of a tag would be a new model rule
  (tag-level inheritance), which this does not add. Many hosts may name one
  view node, which makes it a template: an empty focus means the node it is
  shown for.
- **One of a host's views is its default: the first it names.** Order in
  `sys.f.views` is the one mechanism (`defaultViewIdOf`); making another view
  the default is moving it first, in one replacement of the field
  (`viewsWithDefault`; the node menu's "Make default view", offered on a
  host for each later view and on a view node for each host naming it
  later). An
  explicit `default` ref was the alternative and is refused: it is a second
  field that can name a view the host does not list, and it would have to be
  kept in step with the list by hand — a mirror.
- **A node opens in the first view of a chain that can be shown**
  (`resolveNodeView`):
  1. the node's default view node (above);
  2. the view that says it is the node's by default (`ViewKey.defaultFor`,
     below);
  3. its tags' default view types, in the order it carries them;
  4. the store's default view type;
  5. core's read view.

  One this host holds no key for (its family switched off, or not bundled) is
  passed over quietly. One that is broken (a view node that is gone, or names no
  view a node opens in) is passed over and reported. So no view and no family is
  one a node needs to open. The rows of a frame follow the same chain among the
  frame views (`frameViewOf`, DESIGN-UI.md): its frame view node's view, the one
  that is the frame's by default, the group's default, and the outline's list.
  Only a location that asks for a view by name is told that it cannot be shown
  here ([Layout views](#layout-views)).

- **A view may be the default of a seeded node**, its own family's or another's:
  its key says so (`defaultFor`: by the node's id, what a view node would hold
  to show it that way). It is what the node opens in while it names no view of
  its own, and nothing stores it, so no store can lose it and none has to gain
  it. A person who sorts such a view makes the node a view node of its own, as
  for any node that names none, and what that one leaves unsaid still reads as
  the default says. It is judged as a tag's claim is (below): a node two views
  are the default of, or one no source seeds, does not fold.
- **A node that names no view opens in the default view type, which is
  data.** `sys.views` names it in `sys.f.view.default` (ref, one), which
  targets the list's own options (`VIEW_OPTION_TARGET_QUERY`), so it selects
  from the list rather than mirroring it; `defaultViewTypeOf` reads it.
  - **Who names it.** The seed names the outline (`sys.view.outline.main`, a
    frozen id). The fold writes it from the one declaration that provides
    it: `defaultView`, a key of that declaration's own `views`. So core's
    seed names no view. The fold refuses a second provider, and a provider
    that names a view it does not provide (Extension families).
  - **Existing stores.** A store seeded before the field gets it once, on
    its first open, by the seed's own passes (a new node, a fill-absent
    prop), like every seed addition. The store contract holds that over
    every backend.
  - **Opening through it.** Opening a node through the default is opening it
    through that view type by name, and no code names the default.
  - **Core's read view is the floor.** A default this host holds no key
    for, or a store that names
    none (a bundle in which no family provides one), opens the node in
    core's read view instead (`layout.read`, `NodeReadView`): its text and
    its descendants, read-only, saying which view it is read in place of.
    So the outline, which
    provides the default, is optional. The floor is the resolver's, not the
    data's: opening never writes, so a store seeded with the outline as its
    default keeps it, and reads its nodes while the outline is off. A
    default that names no view type is a broken definition (Layout views,
    below), reported and opened as one, never thrown.
  - **Not order.** Order is not the mechanism here, as it is for a host's
    views: the order of `sys.views` is the fold's, and a store seeded earlier
    may hold it otherwise.
- **A tag names the view type its nodes open in, before the store's.** The
  same field, `sys.f.view.default`, on a tag node (`tagViewsOf` in the role
  `default`), and opening a node through it is opening it through that view
  type by name. A view node shown for every node of a
  tag stays out of scope (above): a tag names a view _type_, which takes no
  settings from the tag.
  - **Who names it.** A family claims a tag in its declaration
    (`tagDefaultViews`: by the tag's id, one of its own views' keys; the
    canvas claims `#canvas` for its canvas view, the events `#event` for
    an event's own box), and the fold writes the
    claim as the tag node's `sys.f.view.default`, as it writes the store's
    on `sys.views` (one claim per carrier node). A tag two declarations
    claim, a claim on a tag no source seeds, or one naming a view its
    family does not provide does not fold: a bundling defect for bundled
    families, and for a repository extension a declaration that does not
    fold, refused as a unit and reported (Extension families). Never
    resolved by order.
  - **One table of roles.** A tag names a view in more than one part
    (`TAG_VIEWS`, `@kb/model`): `default`, the view type its nodes open
    in, and `row`, the view an outline draws their rows as
    (`sys.f.view.row`, DESIGN-UI → Row views). Each role is a field of the
    tag node and a table of the declaration (`TAG_VIEW_CLAIMS`), read by
    `tagViewsOf` and `heldTagViewOf` with the role and folded by one claim
    rule, so a role is a row of the table, never a parallel path.
  - **The person overrides it on the tag.** `sys.f.view.default` is a
    setting of the kind `sys.tag` (`sys.f.configures` naming a kind: every
    node of it), and the kind templates it, so every tag's page shows the
    row and a seeded tag's is the person's to write without `force`, in
    the editor or through `node.update`. Clearing it records the choice
    described in [Extension families](#extension-families).
  - **The ways a node opens are one list.** `nodeOpenings` (`@kb/views`)
    lists them in order — its default, each view node it names, each view
    type a node is shown in with its tags' defaults first (each with its
    tag) — and marks the one the default resolves to. The UI's pane
    switcher and "Open with…" read it (DESIGN-UI → Opening a node), and
    `view.openings {node}` answers it for an agent or `kb action-invoke`,
    each opening with the `/node/<id>/<view>` path `ui.navigate` takes
    (`nodePath`, `@kb/views`).
- **A tag's view sets how its nodes show.** The view a node's tag opens it
  in is the node's _tag opening_ (`tagOpeningOf`, `@kb/ui-sdk`: the
  resolver's own rule `heldTagViewOf` over the page's view catalog, when
  the page draws that view as a page). Such a node is still a node: in the
  outline it is a row like any other, and a small set of _display options_
  says what more its row shows (`@kb/model` `display.ts`, the one home of
  the options, their settings' ids, values and defaults):
  - **`preview`**: the view draws the node small under its row. It is a
    placement of the view the family already provides (`preview`), never a
    second renderer. Only a view whose key says so offers it, and the key
    says which kind: `ViewKey.preview` (`viewKey(…, { preview: "still" })`
    or `"live"`) is the one statement, and a page contribution of the view
    is offered at placement `preview` because of it (`provideView`), never
    by listing it.
    - **Still**: a compact picture that pressing opens the node in the
      view. The canvas's is a still picture of its board (`canvasSvg`, the
      export's painter), which goes live only when the canvas is opened.
    - **Live**: the view's own controls at work under the row, acting
      through the family's actions as they do where the view is opened;
      an event's line is one (DESIGN-UI → The routines calendar). Since a
      press is the view's, the node opens through its tag's "Open in …"
      instead.

    The row's host draws the preview's box by its kind, so no view asks
    for a box of its own (DESIGN-UI → Opening a node).

  - **`properties`**: the node's fields show as a plain node's do, the ones
    its tag hides because its view draws them included: the fields the
    tag templates (`sys.f.fields`) are revealed through the field-hiding
    path every surface reads (`resolveVisibleProps`'s `revealed`), drawn as
    any other field, not as debug rows.
  - **Two levels, one rule.** Each option is on for a node by its own toggle,
    and where the node says nothing, by its view's family's setting: "when a
    node asks" (off until it does) or "always". A view's opening offers no
    option it does not draw, and there is no implicit default beyond the
    seeded "when a node asks".
  - **The settings are the family's.** For each view a family claims as a
    tag's default view (`tagDefaultViews`), the fold derives one option
    field per option the view offers, `sys.f.display.<view>.<option>`,
    whose values are its children, `….asked` and `….always`; and, where it
    previews still, `sys.f.display.<view>.preview.height` (CSS pixels, held
    to 60–600; seeded 180). A live preview stands as tall as its controls
    draw, so its view has no height, and the fold retires the one a store
    seeded for it before (`displaySettingRetirements`). Each configures the family's node, so it is drawn
    and edited with the family's other settings (Settings → Extensions),
    and the fold seeds their values there, so the rows show what is in
    effect. They are read off the node their fields configure
    (`displaySettingsOf`), so nothing guesses which family a view is from;
    settings the store does not hold read as the defaults.
  - **The node's toggles are the editor's.** The outline family seeds
    `sys.f.outline.preview` and `sys.f.outline.properties` (checkbox, one,
    hidden), a node's own answer to each option. The editor reads and
    writes them in one place (`row-opening.ts`, `@kb/outline-ui`), and its
    node menu offers "Show …" / "Hide …" for each option the opening
    offers, after "Open in …" (DESIGN-UI → Opening a node). `kb set <id>
sys.f.outline.properties true` shows a node's properties, and `kb set
sys.extension.canvas sys.f.display.canvas.page.preview
sys.f.display.canvas.page.preview.always` previews every canvas, both
    without `force`.
  - **Family off.** No tag opening, so no option and no "Open in …": the
    node is a row like any other, never an error.
- **Placement is not stored yet.** Each view is shown at the placement its
  host offers. A stored placement arrives with the hosts that read it, in
  phase A2 (GAP [[01M3EZR20H0CDF5MD01M2S26C5]]); a field no host reads
  would be a dead seam.
- **A neighbourhood is a lens narrowed to a focus and a hop bound.**
  `sys.f.lens.hops` (number, one) bounds it, `lens.focus` roots it, and
  `lens.edge-kinds` says along what. A neighbourhood walks the edges it
  draws: the edges of those kinds among the visible nodes, outward from the
  root, each taken either way. So every node in it has a drawn way to the
  root of at most that many steps, one that changes direction (a→b←c)
  included. The root is always in it, scaffolding or not.
- **A graph's node cap keeps a connected picture.** A lens draws at most
  `lens.max-nodes` nodes. Over that, the nodes kept are grown along the
  edges the lens draws (`pictureOf` in `@kb/graph-ui`): outward from the focus
  where the lens has a hop bound, nearest first, and else from the best
  connected node, each next one the best connected of those joined to one
  already kept. A node brings what it joins a tenth of the picture at a
  time. Its second tenth waits until every node drawn has brought its first,
  and then takes turns with the parts of the graph not begun yet, the best
  connected first. So a capped graph is an overview: several hubs, each with
  some of what it joins, and the links between them. A store with more tags
  than the cap still draws edges, and a list with more children than the
  cap is one hub of the picture and not all of it. A node nothing joins is
  kept last.
- **A graph is a view node whose view is a renderer.** Its `sys.f.view`
  names the renderer, and its lens props are that renderer's params; the
  graphs a surface lists are the view nodes whose view is in the renderer
  family (`familyViewNodesQuery`). The seeded "All connections" graph
  (`lens.all-mentions`) is one, and stores no edge kinds, so it draws the
  default ones (Trace and suggest → The kinds). `lens.renderer` is kept for the one graph
  view that hosts another renderer — a neighbourhood — and targets the
  renderer views (`viewFamilyTargetQuery`).
- **A view node the UI makes is filed in the Views list** (`views`, seeded,
  user-editable like the Pinned list, because every new view writes a child
  into it). The next new view brings it back out of Trash, with what it held, or
  the page makes it again where it was deleted for good, in that view's own
  write ([A place kb chooses is never in
  Trash](#a-place-kb-chooses-is-never-in-trash)). Being a view node is its `sys.f.view`, never membership in
  that list; a view node filed anywhere else is as much one.
- **A frame's view is the first frame view node it names.** Which of the
  frame views (list, table, board, cards, list with detail) shows a frame's children, and with
  which settings (`sys.f.view.sort`, `…display`, `…colwidth`, `…pagesize`,
  `…group`, `…collapsed`, `…hideEmpty`, `…calc`, `…filter`), is the first view node in its `sys.f.views` whose
  view is of the frame family (`familyViewIdOf`, read from the option's
  `sys.f.view.family`): its `sys.f.view` and its params. That is the
  frame's default unless it names a view of another kind first (a snippet,
  a neighbourhood), which a frame edit never rewrites. A frame that names
  none is a list. The view node is read
  from the schema (the whole graph), not from an ontology's projection: how
  a frame is shown is what it means, so a scoped frame keeps a view node
  that is no member. The first edit of a frame with no view node (a view-as
  command, a sort, a filter) makes one — the list's, carrying the edit,
  filed in the Views list — and names it first; every later edit writes
  that node. Its text is empty: it is found from its frame and in the Views
  list, and a text naming its view or its frame would go stale.
- **A view node with no text is named by what it is**, derived on every
  read and never stored: its view's name and, as a reference, the node that
  names it among its views, `Table · [[library]]` (`nodeTitleOf`, so every
  reading of Display text takes it, and the reference is a pill that opens
  the frame). Who names a view node is the reverse of `sys.f.views`, read
  once per graph (`viewHostsOf`, `@kb/ui-sdk`'s `viewHostsIn` per schema)
  and handed to the title as `hostOf`. A surface without that read (a
  lookup by id alone) names it by its view alone; a view node no host names
  is named so too. Text written on a view node is its name and wins, as a
  docs view's does. So the Views list is a list of named links to the
  frames whose views it files, not of empty bullets, and stays an ordinary
  outline of nodes, as the Pinned list is.
- **A view's filter is a narrowing of its frame's rows by conditions** of
  the query layer's one model ([Query layer](#query-layer-horizontal) →
  Conditions), ANDed: the second placement of the vocabulary a query's
  `:where` holds, applied to the rows the frame shows, a query's result
  nodes or its children, and never appended to a query, so one that
  aggregates is narrowed by the node rows it shows as any other is. Each
  condition is one `sys.f.view.filter` text in the syntax views were
  written in before the model, which spells two rows: `{:field <id> :eq
<v>}` is `field-is` with a label value (the field holds a node whose id
  or text is `v`, or a literal whose text is), and `{:text "<s>"}` is
  `anywhere-contains` (the node's text or any value's label contains `s`,
  ignoring case), a row only the narrowing holds, as the IR cannot say "any
  field" (GAP [[01M5E7S398F4GM2490R3RZ3ZPP]]). `@kb/views`' `view-filter.ts` is
  the one reader and writer of the syntax, so stored filters read as they
  always did and nothing is migrated; a filter is written back in its
  canonical spelling. `frameRows` narrows in JS through the model's
  evaluator (`conditionsMatcher`), held to the query placement's answer by
  a shared contract property, until a narrowing runs in datalog with its
  frame's query (GAP [[01M5E7RM5EQ2TSJZSMM330T5DH]]).
- **A store written before view nodes is migrated on purpose**, by the
  write action `views.migrate` (`migrateToViewNodes`), never by opening:
  opening only warns that a root still holds the old
  shapes (`legacyViewShapes`) or `.kb/views` files, and names the action. A
  `#graph-perspective` node becomes a view node: the renderer it named (an
  option ref or its name as text; none, or one kb does not know, was drawn
  in 2D and still is) becomes its `sys.f.view` — the tag marks the old
  shape, so that renderer wins over a view the seed's fill-absent pass put
  beside it — the tag goes and its other tags stay, and every other lens
  prop stays as a param. A node with the old `sys.f.view.*` frame props (and
  no `sys.f.view` of its own) gets a view node, `view.<frame id>`: the view
  its `sys.f.view.mode` named (the list for none, or one kb does not know),
  carrying its other settings as stored and dated as the frame was last
  written, filed at the end of the Views list (at the forest root when a
  store has none), and named first in the frame's `sys.f.views`. When
  `view.<frame id>` is taken, the frame's view node is the first free
  `view.<frame id>.<n>` and the action warns, so no frame is left in the
  old shape. The tag, `sys.f.view.mode`, the unread placement field and its
  options, and `lens.renderer`'s old option children are retired, and a
  `lens.renderer` ref to one of them elsewhere names that renderer's view.
  The root's `.kb/views/*.json` specs are imported as docs views
  ([Materialization](#materialization)) and their files removed once the
  nodes are committed; a spec it cannot read, whose `docs.<name>` a node
  already holds, or whose name another docs view goes by, is named in a
  warning and its file stays. The migration is a pure function of the node
  set and what the action passes in (the specs and the one stamp an
  imported docs view is dated at) — no fresh ids — so two stores migrated
  apart write the same nodes and merge cleanly, and a second run changes
  nothing. It runs over the store port, so the store
  contract holds it for every backend. A view node its host stops naming is
  not deleted with it (GAP [[01M3YM5Y5XYDZ1C7G0PCQ1RMK8]]).
- **Transient views stay out of the graph.** A hover card or a selection
  preview passes its params from code, which the compiler checks; only a
  view someone chose is stored.

#### Layout views

**Windowing is a view type, not a second system** (roadmap decision 12 in
`docs/brainstorms/2026-09-29-kb-genui-canvas-agents/README.md`). The layout
view, `layout.grid` (`@kb/views`' `layout.ts`), arranges panes as splits
and tabs. Shown inside a pane it is a dashboard (generative UI mode B);
opened as the whole screen it is the workspace. It is the one tree either
way, and only the chrome around it differs (DESIGN-UI.md → Panes and
layouts).

- **The params are the tree.** `{root}`, where a layout is tabs
  (`{tabs: [pane, …], active?}`) or a split (`{split: row | column,
children: [≥2 layouts], sizes?}`). A split inside a row is a column and
  the other way round, so one arrangement has one spelling. `sizes` are
  fractions summing to 1, and are left out when the shares are even. Pane
  ids are unique in the tree and hold no `/`. The schema refuses any other
  shape, and every edit in `layout.ts` (`openBeside`, `closePane`,
  `withPanePath`, `normalizeLayout`) returns a tree it accepts.
- **A pane holds a location.** A pane is `{id, path}`, and its path is a
  kb location that the UI's route table resolves: any page's path, or
  `/node/<id>`, which shows a node in its default view, or
  `/node/<id>/<view>`, which shows it through one of its view nodes or
  through a view type named by its option. The URL names the focused pane
  by being that pane's path. Ephemeral pane state (scroll, selection) is
  not part of a layout.
- **A node opens by one rule** (`resolveNodeView`, the `layout.node` view):
  through a named view type, read for the node from an empty view node;
  through a named view node, read for the node; as the view node itself
  when the node is one; otherwise by the chain of [View nodes](#view-nodes).
  A view whose page is another view's says so
  in its key (`ViewKey.page`), so the resolver names no view: a frame view's
  page is the outline at the frame, and a graph renderer's page is the graph
  page drawing that view node. A page this host holds no key for (the
  outline at a frame, with the outline off) is the node read in its place,
  as the default is. The UI's links, a pane, a dashboard's panes and
  `ui.navigate` all open nodes this way.
- **The home is core's.** `/` and `/outline/<id>` are where the page stands
  (its zoom, `outlineLocationOf`), owned by core's `layout.home`
  (`HomeView`), which shows the zoom in the store's default view type for
  no node (`resolveDefaultViewType`), as an ontology's scope shows its
  nodes. With the outline loaded the home is the outline at the zoom; with
  it off, the zoom read. The sidebar's Home row is core's too.
- **A broken definition opens; only a wrong location fails.** A broken view
  of the node's own is reported through the caller's `ConfigReport` and passed
  over ([View nodes](#view-nodes)). A store whose default view type names no
  view type resolves to a broken target carrying that warning
  (`BrokenViewTarget`), which the node route
  draws as the one "cannot be shown here" state with the warning as its
  reason. Only a node that is not there, or a `view` in the location that
  names no view, fails, and is drawn as not found. A `view` in the location
  whose family is off draws that same state, named by its label.
- **A layout node holds its tree as one prop.** `sys.f.layout` holds the
  tree as canonical JSON, the shape a canvas keeps its layout in, so a drag
  writes one prop atomically. "Save workspace" proposes the live
  arrangement through `view.propose`, the one check of a proposed view, so
  the UI saves exactly what an agent could propose. A pane at the zoomed
  outline is saved as the node it is zoomed to. The node is filed in the
  Views list and can be pinned. An agent builds a dashboard the same way,
  from the catalog entry: it can name a host, whose default view it then
  is. The nodes a layout's panes open live inside that JSON, and are
  mentions of the layout all the same: core declares the field a carrier of
  the reference relation (`refCarriers`, `LAYOUT_CARRIER`), so a node's
  References list every layout that shows it.
- **A layout that contains itself stops at the first repeat.** Each pane
  of a dashboard draws its page through a slot shown for its location, and
  the node route draws through a slot shown for the view node, so opening
  a layout inside itself repeats a link that the slot refuses
  (DESIGN-UI.md → the slot's promise 6).

#### Chart views

**A chart is a query node's rows drawn by a Vega-Lite spec** (roadmap
decision 10). The chart view, `chart.vega-lite`, is the chart family's
(`@kb/chart`, [Extension families](#extension-families)): its key, its
spec, the rows it draws, its text and its seed field. It is a projection
like a table: the table lays a query's rows out as cells,
the chart as marks. How the browser draws it is DESIGN-UI.md → Chart views.

- **The params are a source and a spec.** `{source?, spec}`: `source` is
  the query node whose rows the chart draws, stored as `lens.focus`, else
  the node the chart is shown for, so one chart view node named by many
  query nodes draws each, and a proposal with no source is such a template.
  `spec` is a Vega-Lite spec as plain JSON, held as canonical JSON in one
  text prop, `sys.f.chart`, the way a layout holds its tree; a view node
  holding none draws the count of its rows (`starterChartSpec([])`, the
  catalog's default). Settings are JSON, never code, which is why the spec
  is Vega-Lite: TanStack Charts' accessor functions cannot be stored, and
  it may become a renderer behind the same stored spec.
- **The spec is checked for its shape, and holds no data.** `ChartSpec`
  declares Vega-Lite's top-level keys, each checked for its shape (a mark
  Vega-Lite draws, arrays of objects for `layer`, `transform`, …, a
  Vega-Lite `$schema` when it names one), and must draw something (a mark
  or a composition); what lies inside them is Vega-Lite's to read. It holds
  no `data`, `datasets` or `url` anywhere, at any depth: a chart's data is
  its query's rows, and a stored spec fetches nothing. A proposal that
  breaks this is refused at the path (`view.propose`); a stored one that
  breaks it does not decode, so it is never drawn. The catalog publishes the
  shape as JSON Schema, `additionalProperties: false`, with no `data` key.
- **The rows are records named by the query.** `@kb/query`'s
  `queryRecords` makes each row an object keyed by the query's `:find`
  names (`?status` is `status`, `(count ?n)` is `count_n`, a repeat gets
  `_2`), read from the `:find` section alone, so a query outside the IR
  subset is named too; columns it cannot name are `col_1`, `col_2`, ….
  The query's limit caps them, and `chartRecords` caps every chart at
  `MAX_CHART_ROWS` (5000) whatever its limit. `chartSpecWithData` makes them the spec's
  data (`data.values`, named `CHART_DATA` so a host swaps new rows in) and
  fits a spec that fills its box (one view or a layer, unsized:
  `fillsChartBox`) to the box it is drawn in. These are the only data a
  chart draws, on every surface.
- **On a text surface a chart is its encoding and its data.** Its body
  (`viewText`, View nodes above) is what it draws — mark and channels,
  layer by layer (`describeChartSpec`) — then its rows as a markdown table,
  or why it has none: no source, a source that is no query node, a query
  that fails. On an html page (`render.view` as html, a `ui://kb/view/<id>`
  snapshot) its SVG sits above that text, drawn in a fixed 560 × 300 box
  by a `ChartPainter` (`@kb/chart`): it draws a Vega-Lite spec with inline
  data as one SVG document, fetching nothing and compiling no code. The
  painter is handed to the family's shared plugin by the host's entry
  (`chartPlugin({painter})`): the server's, `chartServerPlugin`
  (`@kb/chart-vega`), hands it Vega, headless under Bun with no canvas,
  whose tests hold the promise; the page's hands it none, so the browser's
  isomorphic actions draw the text alone. The snapshot is unthemed, Vega's
  own look, like the page around it.
- **How kb runs Vega is one place, `@kb/chart-vega`.** A Vega-Lite spec compiles
  to Vega, parsed to an AST (`ast: true`) that `vega-interpreter`
  evaluates, so no expression in a stored spec becomes `new Function` and a
  strict CSP holds; the loader refuses every load, sanitize, http and file
  request (`NO_NETWORK`), so a URL that slipped past the check, an image or
  a link reaches nothing. The browser and the server both run specs
  through it.
- **A chart view node is written like any view node.** An agent proposes
  one through `view.propose` from the catalog entry; the UI's "Add chart"
  proposes one for a query node, and its spec editor writes `sys.f.chart`
  through the same check. Like every view node, one written through
  `node.update` is not checked (GAP [[01M40X308W34T0PGSN12S9K2K2]]).

#### Code views

**A code view is code that draws something, as a view node's settings**
(generative UI mode C, roadmap decisions 4 and 5). The code view,
`code.view`, is the code family's (`@kb/code`,
[Extension families](#extension-families)): its key, its settings, its
text, its page's snapshot and its two seed fields. It runs in the sandbox
([Sandbox](#sandbox)), which is core.

- **The params are a source, the code and a grant.** `{source?, code,
grant}`: the code is one text prop, `sys.f.code`, held and read
  untrimmed, because what runs is what a person trusts; the grant
  (`{reads, actions}`, [Sandbox → Grants](#grants-and-the-script-actor)) is
  canonical JSON in `sys.f.code.grant`, absent meaning the default (read the
  subject, call nothing); `source` is `lens.focus`, else the node the view
  is shown for, and the code reads it as `kb.subject`. A view node holding
  no code runs `STARTER_CODE`, which lists its subject's children.
- **Agents write code views through `view.propose`**, from the catalog
  entry, whose description is the guest's whole API. Like every view node,
  one written through `node.update` is not checked
  (GAP [[01M40X308W34T0PGSN12S9K2K2]]).
- **On a text surface it is shown, not run**: where it runs, what its grant
  lets it ask, and its code in a fence no backtick in it can close. On a
  page it is that text under what the code draws as of the render
  ([Sandbox → Snapshots](#snapshots)).

## Storage (horizontal)

An open store exposes an idempotent `closeEffect` on the persistence port.
The owner waits for its operations and subscriptions to settle, then closes
the store on success, failure or interruption. An adapter without a held
resource completes that effect without writing. An embedded `KbClient`
offers `close()`, which waits for earlier client operations to finish and
releases the client's store. Operations admitted after close fail.

The port is `EffectStore` in `packages/contract/contracts/src/store.ts`; that
file is its canonical statement and this section does not restate its members.
What matters here is that there are **two adapters behind it**, that the choice
between them is a fact about the tree rather than a setting, and that
everything above the port — operations, query, surfaces — sees only
`EffectStore` + `KbNode`.

Both adapters answer the same three questions and are proven by the same
tests: `storeContract(name, factory)` in `@kb/test-kit` is one `describe`
block that each adapter's test file calls with its own factory. A property
that holds for one backend and not the other is not a store property, and the
contract is where that gets found out. The contract also holds what a session
over the port promises because of it — opening is a read, and a node created
without a rank gets one and keeps it — since a session guarantee that held on
one backend alone would be that backend's property.

A commit settles sibling ranks before it writes ([Sibling ranks](#sibling-ranks)).
That is a port promise, not an adapter habit: each adapter runs `rankTx` inside
its exclusion and reports the result as `StoreCommit.tx`, which is what the
tail records and what a session's index applies.

**A commit reads what it lands on, not the whole store.** The node set between
commits is one thing, a `StoreState` (`@kb/model`): the nodes by id, each
node's parent and the roots, moved by the transactions a store commits. What
it knows beyond the nodes is read off them when first asked and kept by every
write after. Only where a hand edit left a child listed twice, or one that is
no node, are the places read again after each write, until one mends it. An
index keeps one as the stored half of its nodes (`NodeIndex.stored`), which
readers get without `apply` (`StoredGraph`), and an adapter keeps one of the
state it last read or wrote, under the fingerprint that names that state. A
commit whose base is that fingerprint settles its ranks against the kept state
instead of decoding every node. A commit on any other base brings the kept
state forward through the transactions other writers committed since, when the
adapter can show its tail recorded every write between (SQLite, below); a base
it cannot explain — a hand edit, a compacted tail, an earlier kb's write — is
read in full. A commit that fails keeps nothing. The kept state is never the
truth: the fingerprint decides which state a commit lands on, so "a commit
after another writer's merges into what it left and settles against it" is a
contract property every adapter runs, and dropping the kept state costs one
read.

**A write is checked against what it reaches.** The checks every commit
passes (`txIntegrityError`) read the state with the transaction laid over it
(`TxOver`: what applying it would leave, read in place). A `StoreState` knows
whether its outline is a forest, asked once and kept by every write that keeps
one, so a transaction is checked by the nodes it writes, the subtrees it
deletes and the ancestors of what it places. Only a transaction that breaks
the forest, or a set that was never one (a hand edit), is read whole, to name
what is wrong. What was under a node the transaction deletes goes with it, or is
written by it: a row a batch takes to the top level before it deletes the tree
stands. `forest.property.test.ts` holds the answer to the one a
reading of every node gives.

**A guard asks for the nodes it is about.** A `StoreState` also answers the
nodes of a type by text (`typedNamed`), the nodes that list a child
(`parentsOf`) and the nodes that hold a field (`holding`). A commit guard or
an interceptor asks for these through `ctx.index.stored` and does not walk
`ctx.nodes`, so it costs an unrelated write next to nothing. A guard runs on
every commit, so one that walks the store makes every edit cost the store.
`write-reach.test.ts` counts the nodes each kind of write reads, with every
bundled family's guards on, and holds the count under one bound in a store
of thousands.

`storeBenchmark(name, makeStore)` sits beside it and is measured the same way:
the 50k-node first write, cold load, index build, query, `kb set`-shaped commit
and interactive edit, printed and never asserted on — measured gates belong to
Phase 4. Its phases are port-level, so the two adapters produce two columns of
one table instead of two tables. The JSONL adapter's old read-versus-decode
split went with that: it was measuring two halves of `JsonlStore.loadEffect`,
which the port does not have. `briefs/p1-persistence.md` picks incremental
reading up against that adapter's own internals when it gets there; keeping
`decodeNodes` exported for a benchmark nobody runs yet would be a dead seam.

**The session retries commit conflicts.** Across backends, a retryable write
starts with one 15-second deadline for lock acquisition and any retries,
which a caller's `WriteLockDeadline` may bring forward but never extend.
Conflicts retry with capped, jittered exponential backoff. A transaction
authored independently of the graph is checked again against the refreshed
graph. Writes derived from it run their planner again, including decisions
about whether to write at all. When the store has moved since a write was
planned, that conflict is answered before anything else is asked of the
write: over another state a sound plan can look broken (it lists a sibling
another writer has just deleted), so it is planned again, never refused for
it. An exhausted lock wait returns its conflict to the caller.
A caller that supplies its own expected fingerprint gets one attempt against
that state. A refusal from the planner reaches the caller immediately.

**A store can go.** It can be removed, converted to another backend, or have
another file put in its place between operations of a running `kb ui` or
`kb mcp`. Among kb writers a commit that succeeds is in the store that
is there. An instance whose store is gone refuses every load and commit in
words (`goneStoreError`), its fingerprint is null and its tail does not
describe a store, and it never makes the store anew: the host is started
again to open what is there now. A file that comes back is the store again,
or is refused still where that cannot be so (below). Each adapter keeps the
promise its own way, and `storeContract` runs it over a removal, a
replacement, a conversion, one there and back, a store put back in its
replacement's place, and a commit that waits for its turn while the store is
removed. An instance knows that a store was there from the moment one was
found at its path, and `selectStore` tells it so, so a store that goes while
a command is starting is not made anew either.

A host answers a call it has no store for as being away, never as a refusal,
since nothing was judged: `kb ui` answers 503, before the call or after a
failure the missing store explains, and the page keeps what was written until
kb is back ([`DESIGN-UI.md`](DESIGN-UI.md) → Replica sync). The reason is
written once in the server's log, where the person who started it reads it.

A tool outside kb's surfaces reaches the graph through `@kb/client`
(`packages/app/client/README.md`): a fresh read, a query over it, and a commit
conditioned on the fingerprint that read returned — the port's own members,
behind a Promise boundary, with no second notion of revision. It opens
whichever store `selectStore` finds, like every other surface, and commits
through the one commit owner (`persistEffect`, its `expected` the caller's
revision) in a session over what it read, so the system-write rule and
integrity hold for it as for every surface. It never seeds: opening a root
through kb does.

The candidate second backends are **not** an open field:
`briefs/p1-persistence.md` §0 is the canonical record of what was measured and
rejected (Logseq's own fork — opaque Transit blobs, and their answer to git is
"export markdown" — plus Cozo, Kuzu, Mentat, Datahike/XTDB, the server-backed
graph databases, and the CRDT stores). Of those, `bun:sqlite` is the one that
survived, and it survives twice over: as the store below, and — still
unbuilt — as a derived, gitignored, deletable **index** that is never
authoritative. Those are different things wearing the same library; the store
is authoritative and committed, the index would not be.

### JsonlStore — `.kb/nodes.jsonl`

One canonical-JSON node per line, sorted by id, sorted keys → stable bytes,
mergeable diffs. This is the adapter a repo gets by default, because a text
file is the format git already understands.

- **Performance is a stated requirement**, and what the code does today is:
  read the whole file into one string, split on newlines, decode each line
  through `Schema`; durable whole-file replace (below). A commit reads and hashes the whole file, since its `base` must name
  those bytes, and replaces it whole; when the bytes are the ones this store
  last read or wrote, it merges into its kept state (above) and serialises only
  the nodes it writes, each node's line kept beside that state. What is left
  grows with the file's bytes, not its nodes: at 50k gallery visuals (42 MB),
  hashing and rewriting the file is about 0.2 s of a 0.4 s commit. Incremental file reading is a target owned by
  `briefs/p1-persistence.md`, not a description of the current implementation.
  `.bak`, `nodes.jsonl.lock`, `nodes.jsonl.*.tmp`, and `.kb/cache/` are
  gitignored — only the live `nodes.jsonl` is committed.
- **Write hardening** (r4 Stage-0 — on-disk format unchanged), two modules
  in `@kb/file-write`:
  - `write-lock.ts` — an exclusive `.kb/nodes.jsonl.lock` carrying the holder
    pid wraps the _whole_ commit via `Effect.acquireRelease` inside
    `Effect.scoped`, so reload → merge → replace is one critical section and
    concurrent CLI / MCP / `kb ui` writers cannot silently clobber each other
    (previously last-writer-wins). Contention waits as every kb writer
    waits (`takeWriteLock` in `@kb/contracts`: a try that never blocks, then
    `Effect.sleep` for up to `WRITE_LOCK_RETRY`, 25ms, between tries).
    `WriteLockDeadline` lets a caller supply one absolute deadline across
    attempts. The default `WRITE_LOCK_WAIT` is 15s when there is no supplied
    deadline. JSONL reports a `conflict` naming the holder pid when time runs
    out. The lock is
    the kernel's: the holder opens `<file>.lock` and takes `flock(2)` on it
    (`LOCK_EX | LOCK_NB`, retried on the spin), and the kernel releases it
    when the holder unlocks, closes it or dies. So a dead holder's lock is
    free the moment it dies, and among writers that take it there is no stale
    detection and no takeover. The holder removes the file while it still
    holds it, so no lock file outlives a write; an acquirer that locked a file
    then finds it is no longer the one at the path (by device and inode) lets
    it go and tries again, so two writers never lock two different files. A
    dead holder leaves its file behind, unlocked, for the next writer to lock
    and remove. The file carries the holder's pid, for the `conflict` error
    and for an older kb (below). `flock` comes from libc through `bun:ffi`,
    which every writer can reach: the CLI, `kb mcp`, `kb ui` and the test
    harness's servers all run on Bun, on Linux and macOS. Two acquirers in one
    process conflict too, since each opens its own file description. No step
    follows a symbolic link: the lock file and the temp file it is created
    from open with `O_NOFOLLOW`, and the path is compared by `lstat`. A
    repository can ship a link at the lock path, and a write would otherwise
    put a pid into the file it names; instead the write fails, saying to
    remove the link.

    _Older writers._ A kb from before the kernel lock is still running
    for hours after an update (a shared host and a laptop run different
    releases), and it takes no `flock`. It holds the lock by keeping its
    pid in the file, waits while that pid is alive, and takes a file
    whose pid is dead or missing. So the two exclude each other through
    the pid, both ways, and fail closed:
    - _A writer toward an older kb:_ the file always has a live pid in it.
      It is created whole: the pid goes into a temp file that is
      hard-linked to the path, failing if a file is there. A holder writes
      its pid over the one in the file without emptying it first. The
      older kb reads a live pid and waits.
    - _An older kb toward a writer:_ holding the `flock` is not enough to
      enter, because the older kb never takes it. A writer stores its pid
      right-aligned in a fixed 12-character field. The older kb writes
      its pid bare, so a pid in any other form is the older kb's.
      - A live pid in that form is a holder the `flock` cannot see. The
        writer lets the `flock` go and spins.
      - An empty file younger than 2 s is an older writer between creating
        the file and writing its pid. The writer spins.
      - A dead pid, or an empty file older than that, is a lock nobody
        holds. The writer writes its own pid over it and never removes it.
        It then checks that the file is still the one at the path, and
        only then enters.

      A writer that times out on an older kb's lock says so: it names the
      pid and asks for that process to be stopped.

    - _What remains:_ the older kb's own takeover window. An older writer
      may judge a lock stale because its holder died. If a writer takes
      that lock in the same moment, both may enter, just as two older
      writers could before. This needs a crash and that coincidence. It
      ends with the older kb, and the gap `01M7K7RWGW47P9WY09SZTAEP4B` records it.
    - _Removal:_ this is transitional. When one release with the kernel
      lock has shipped, and no older kb can still be writing a store, the
      field form, the empty-file grace and the pid check go. The pid is
      then only for the `conflict` error again. The todo
      `01M7K50TFYFRWRJBTQ8V76489P` holds it.

  - `durable-replace.ts` — write the candidate to a tmp fd + `fsync`, copy the
    live file to `nodes.jsonl.bak` (+fsync), `rename` tmp → live, best-effort
    parent-directory fsync. Ordering-safe; **not** crash-injection tested
    (no `F_FULLFSYNC`). A conditional commit is checked under the same
    lock, against the fingerprint of the bytes it is about to merge into.
- **Load is all-or-nothing**: a malformed or schema-invalid line fails the load
  with a line-numbered error and returns no nodes; load never rewrites the file
  (same fail-closed posture as the pre-Schema `JSON.parse` loader).
- **A node keeps the keys this kb does not know**, its own and its values',
  so an older kb that edits a node a newer one wrote writes it back whole.
  `KbNodeSchema` says so itself, not the caller that decodes with it, so it
  holds wherever a node is read: a store's rows, a tail's recorded
  transactions, a client's commit, a migration's plan. `storeContract` holds
  every backend to it, with the node read from the tail. The wire carries a
  node with them too (`WireNodeSchema`), so a page that puts a deleted
  node back puts all of it back.
- **Fingerprint is the SHA-256 of the file's bytes** (`content-mark.ts`). The
  question is about content, so the answer is too: a same-length write inside
  one mtime tick — invisible to the size+mtime stat this used to be — moves it,
  and so does any byte a decoder would ignore. A file that is missing is the
  empty store, with the empty store's mark, until there was one; then the
  store is gone and has none, as a file that cannot be read has none. Another
  file in its place is a hand edit, and is read as one. Load and commit both
  start from one read, so the `base` a commit reports names exactly the bytes
  it merged into. The cost is a hash where a stat was: measured by the store
  benchmark at roughly +10% on a 50k-node commit, and noise at this repo's
  size.

### SqliteStore — `.kb/kb.sqlite`

`@kb/store-sqlite` over `bun:sqlite`. Same nodes, same canonical JSON, a
different container.

```sql
CREATE TABLE nodes (id TEXT PRIMARY KEY, body TEXT NOT NULL);
CREATE TABLE meta  (key TEXT PRIMARY KEY, value TEXT);   -- schema_version, rev
-- plus nodes_rev_{insert,update,delete}: AFTER triggers that move meta.rev
```

- `body` is **the same `canonicalJson(node)` string the JSONL writes**, one row
  per node instead of one line per node. Not a column per field: the row is a
  node's bytes, and the only thing the store promises is to give them back. A
  column per field would be a second, partial copy of the node schema living in
  DDL — the exact mirror Rule 1 forbids — and it would have to grow every time
  the model does. `id` is the primary key because it is the identity the model
  already has.
- **Decode is the JSONL decoder.** `decodeStoredNode` lives in `@kb/model`
  beside `KbNodeSchema`, and both adapters call it; the
  JSONL loader adds line numbers, the sqlite loader adds the row id. "How a
  stored node becomes a `KbNode`" is one function, so unknown-key preservation
  and correlated `PropValue` validation cannot drift between backends. Load is
  all-or-nothing here too: one bad row fails the whole load with an
  `invalid_input` naming that row's id. A node in the form kb writes decodes to
  itself, so it is taken without being built again. That form is read off
  `KbNodeSchema` once (`decodedForm`), never written beside it, and a node in
  any other form goes to the schema's decode, which builds it or refuses it.
  `node-schema.property.test.ts` holds the two to one answer. The tails decode
  the nodes of a recorded transaction the same way.
- `.kb/kb.sqlite` is the committed file, the way `nodes.jsonl` is; `-wal` and
  `-shm` are derived and gitignored. A session opens a read-only handle until
  its first write. Closing that handle leaves a crashed writer's WAL available
  for the next reader without checkpointing it into `kb.sqlite`.
- `PRAGMA journal_mode = WAL` lets readers proceed while a writer holds the lock.
  `synchronous = NORMAL` makes the same durability trade as JSONL. All handles
  use `busy_timeout = 0` so a contended operation leaves the host responsive,
  and both kinds wait their turn asynchronously by one rule (`waitForLock` in
  `@kb/contracts`). A write waits for `BEGIN IMMEDIATE`, through
  `takeWriteLock`. A load waits where another process shuts readers out for a
  moment: the first to open a store reads a killed writer's log back, the last
  to close it folds the log in, and a legacy rollback-journal database is
  locked by every writer.
- **No `.lock` file.** `BEGIN IMMEDIATE … COMMIT` takes sqlite's own write lock
  for the whole deletes → upserts → tail-record transaction. A second lock beside
  it would be two mechanisms for one concept, and the weaker one would be the
  one that lies.
- **Fingerprint is `meta.rev`, and the database keeps it.** It is a count of
  row changes and, after it, a few digits drawn at random for each
  (`12-9f3a61c0`; schema 10), since the count alone would name two states
  alike once a store is copied, converted or checked out. Triggers on `nodes`
  (one per insert, update and delete) move it, so it moves for every writer —
  this store, another process, a hand-run `sqlite3` — and on
  every commit that touches a row, including one whose content is
  byte-identical to what was there, where JSONL's content hash deliberately
  does not. It is also the tail's `mark`: one name for the state, as on JSONL.
  The database keeps it rather than the store because the name must be the
  state's, not the reader's — the store contract asserts that every instance
  over a root gives one state one name, which is what lets a revision read in
  one process condition a commit in another. `PRAGMA data_version`, the other
  way to see a foreign writer, is a per-connection counter and fails exactly
  that. Null when the file does not exist, so an
  unopened store compares equal to nothing.
- **A database file that moved is a store that is gone** (`DatabaseFile`).
  SQLite writes on to a database, or a write-ahead log, that was removed or
  replaced under it and says nothing. So the connection asks whether both are
  still at their paths before use, after a commit, before removal and on close.
  These checks cover a swap while kb is idle. Another program moving the
  database or its log during a save or conversion is outside this guarantee.
  If a session detects a move with its log still in place, it stops and
  leaves `kb.sqlite.moved` before attempting a copy. That warning blocks
  opens even if the database is absent. The database and log stay in place.
  If SQLite can still read the old handle, kb publishes one complete
  `kb.sqlite.bak-<id>` without replacing earlier copies. Apple SQLite can
  invalidate that handle, leaving the log as the only record of recent saves.
  With all sessions closed, move the old log and shared-memory index aside
  to keep the new file, or put the original file back with its log. Remove
  the warning last. SQLite cannot detect a swap no session witnessed.
  See [Backing up a store](README.md#backing-up-a-store).
- **Each tail row names the mark it began on** (`tx.base`; schema 7), beside
  the `mark` it left. A commit whose base is not the mark its kept state names
  brings the state forward through the rows the tail can show it committed
  since (`TxTail.committedSince`, below, read inside the commit's own
  transaction), and reads every row when it cannot: a hand write moves
  `meta.rev` with no row. So a commit after another writer's costs what
  that writer wrote, and a 50k-node store's commit after a foreign one holds
  the write lock for milliseconds rather than the second a full decode took.
  The load reads its mark and its rows in one read transaction, so the kept
  state is exactly the state its mark names.
- **The store owns the connection.** It opens lazily on first `load` or
  `commit` and stays open for the store's lifetime; `close()` exists for tests.
  Reads can open current and older schemas while a writer holds the lock.
  Schema creation and upgrades run in the first write transaction. Reads of
  older transaction records omit metadata columns that were added later.
  The caller cannot own it: `EffectStore` is constructed once per session and
  handed to layers, actions and the watcher as a value, and none of them has a
  lifetime to hang a connection off — `KbContext` is not scoped. Making the
  connection the caller's problem would push a resource into every host that
  today constructs a store and forgets about it, to buy nothing: one process,
  one session, one connection.

### Choosing an adapter — presence, not configuration

`selectStore(root)` in `@kb/runtime` (the one composition root) answers by
looking:

| `.kb/kb.sqlite` | `.kb/nodes.jsonl` | store                         |
| --------------- | ----------------- | ----------------------------- |
| absent          | either            | `JsonlStore`                  |
| present         | absent            | `SqliteStore`                 |
| present         | present           | `conflict`, naming both paths |

Presence rather than a config key because there is nothing else to configure —
the answer is a single bit, the file that holds the data is the least
surprising place to keep it, and a config file that disagreed with the tree
would be a second source of truth for which store is real. Presence reads
only each adapter's own path (`sqliteStorePath`); the SQLite adapter and
`bun:sqlite` load when a root selects it (`loadSqliteStore`), so a command on a
JSONL root parses neither. Both present is an
error rather than a precedence rule: a precedence rule would silently pick one
and leave the other's writes stranded, which is the failure mode worth being
loud about. The code is `conflict` — two stores claiming the same root is
exactly that — because `DomainError` has no `invalid_state`, and inventing one
would widen `FailureCode`, the receipt mapping and the wire protocol for a
single call site.

### The store announces its own changes

Noticing that another writer moved the store is a store property, like
reading and committing, so it is a member of the port: `EffectStore.changes`,
a stream of fingerprints. What it promises, for every adapter:

- **Armed, then news.** The first element is the current fingerprint, once the
  subscription is live; every later element is a fingerprint that differs from
  the one before it. A consumer that reconciles on the first element misses
  nothing that landed before it subscribed.
- **Another writer is announced unasked, within a bound.** A commit by any
  other instance over the same root — another process, a hand edit — appears
  within `STORE_CHANGES_POLL` (`@kb/contracts`, one second) plus one sample.
- **States, not writers; deduplicated.** One state is announced once, however
  many platform events it took. This instance's own commits are announced too
  when the platform reports them; a consumer treats that as a no-op, because
  its commit already returned a `StoreCommit` and the session's fingerprint
  memory (`reloadEffect`) recognises the state.

`storeContract` proves all three against every adapter, with a second
instance over the same root standing in for the other process;
`app/server/tests/cross-process-sync.test.ts` proves the same end to end,
with a real second process, `kb ui` and a WS frame.

Both file-backed adapters get `changes` from one function,
`fingerprintChanges` (`@kb/contracts`), and differ only in the directory they
name and the fingerprint they sample. Both halves of what it does are there
because a platform cannot be trusted to say what changed:

- **Watch directories, not names.** A watch on the file is stranded by the
  atomic replace, and the name a directory event carries is not the file that
  changed: macOS reports a rename under its source name, so the `tmp` →
  `nodes.jsonl` replace that ends every JSONL commit arrives as the temp file,
  and a burst coalesces to one name the platform picked (for sqlite, usually
  `-shm`). An event means only "sample now", and the fingerprint decides.
- **Poll as the bound.** A write through a file descriptor that stays open
  produces no event at all, which is how a long-lived sqlite connection writes
  its WAL. Events keep the common case prompt; the poll keeps the promise.

The consumer never names a file: the `kb ui` server runs the stream and
ingests each element.

### A copy is not an edit

What a store holds may be what no write of today could make: a value naming
a node that was deleted since, or a list a hand edit left with a child
twice. Copying it is not writing it. So a copy (a backup, a migration
between adapters) is taken as it stands: `RootStore.fillEffect`, which each
file-backed adapter has beside the port, puts every node and the tail's
records into a store that holds nothing, in one act inside the adapter's
exclusion, and checks, ranks and records nothing. `copyStore(from, to)`, each
end a root and a backend, reads one state, fills an empty target with it and
reads the target back. It keeps the copy only when it holds what the source
held and the source is still in that state.

Putting a backup back is a commit on the live store, but of a state a store
held, so it is not judged as a new write is (`PersistOptions.putsBack`):
only the sibling ranks are settled, as by every commit. `storeContract` holds
every backend to all of it, over any set of nodes at all: any state a store
holds can be copied, backed up and restored.

### Migrating between adapters

`kb store migrate --to <jsonl|sqlite>`: copy the store that is present into the
other backend (`copyStore`, above), then remove the source's files
(`nodes.jsonl` + `.bak`, or `kb.sqlite` + `-wal`/`-shm`) so that presence stays
unambiguous the moment the command returns. It refuses when the target already
exists — that is the "both present" state the selector rejects, and the
migration is not entitled to resolve it. If both stores remain, close kb
and compare them for newer notes before choosing which one to keep. Move
the other store aside with its sidecars.
SQLite reserves its own exclusive file lock before copying and keeps it
through removal. It checkpoints without leaving WAL mode, so even after
an interruption an idle kb session still blocks a retry until it closes.
JSONL can still be converted while open. The removal is the source's own act
(`RootStore.removeEffect`): under its write lock, and only while it holds what
was copied. A later write to the source keeps it. A write still waiting
for the lock finds the store gone. If verification or removal fails, kb
takes the copy back only while the source is still there and the copy still
matches the fingerprint returned under the fill lock. If another session
saved to the copy, kb keeps both stores and reports the conflict.

It is a CLI command in `@kb/cli`, not an action in `@kb/operations`, and the
reason is structural rather than a preference: `@kb/operations` is
`scope:shared` and sits in the `application` layer, so it may import neither
`bun:`/`node:` nor an infrastructure package. Migration is defined by
constructing _both concrete adapters_ and deleting _their_ files; written
against `EffectStore` alone it cannot name a single one of those things. The
one place that legitimately knows both adapters exist is the composition root,
so `migrateStore` lives beside `selectStore` in `@kb/runtime` and the CLI
command is a thin surface over it. A backup is the same copy into another
root.

### Backups

A **graph backup** is a copy of a root's store as one state, in the same backend,
kept on this machine: `<KB_DATA>/backups/<root's name>-<hash of its path>/<id>`,
never under the root (a repository's `.kb` is committed; a backup is what a
person had here, not a revision of it). Each is **a kb root of its own** —
`kb --root <backup>` opens it — with a `backup.json` beside its `.kb` naming
the root it copied, when, its node count and the source's **fingerprint at the
copy**: the state it is. A directory without a readable manifest is not a
backup, so a copy that dies half-way is never listed.

Graph backups exclude queries, pages, ui.json and extension source; they also
exclude `.kb/assets`, whose backup belongs to Mackup. Manifests and CLI output
state this scope. Root text state awaits a coordinated graph-and-files restore
transaction (gap [[01M75ASR5TB03NYPW1G057TTY8]]).

Backup payloads are read through `KbRoots.useBackup`: their backend must be
present and their graph must match the manifest's content digest. An empty
payload is valid; an absent or altered payload is refused and never reused as
a safety copy. Directory reservation is exclusive and the manifest is published
by atomic rename only after the payload completes. Publication and retention share a cross-process lock per root, and retention selects the globally newest `keep` copies. `useBackup` holds that same lock through validation and the caller's use, so restore cannot commit while its safety payload is pruned. Retention reads pins from the authoritative stored graph inside this boundary, never from a session snapshot. A migration preview holds protected use through its pin transaction; later pruning observes the committed pin. Restore commits conditionally
on the safety backup's source fingerprint; a concurrent write refuses the
restore without erasing the write, rather than replanning over unprotected data.

The mechanism is the runtime's, behind `KbRoots` (`backup`, `backups`, and
`snapshot`, a raw read of a root that composes and seeds nothing); the policy
is three core actions:

- **`store.backup`** answers the newest backup when the store's fingerprint is
  still its fingerprint (a state is copied once), else copies, then keeps the
  newest **`backups kept`** — a number setting of core's node
  (`sys.f.backups.kept`; unset is 3, at least 1), so it is set as any setting
  is, `kb set sys.extension.core "backups kept" 5`.
- **A pinned backup outlives retention.** Any node may hold `backup pin`
  (`sys.f.backup.pin`, text, many): each value a backup's id, kept beside
  the newest `backups kept`, however old. A pending migration's record pins
  the backup taken before it (Plugin data migrations).
- **`store.backups`** lists them newest first, each marked `current` when the
  store is still its state, and `pinned` when a node pins it. "Is there a backup of the store as it is now" is
  therefore read, never recorded — what a procedure's backup step asks.
- **`store.restore <id>`** (approval required, so never from MCP) reads the
  backup, backs up the state it is about to replace, and commits
  `diffTx(now, backup)` as **one transaction** on the live store through the
  planned-commit path. It does not stop or swap a served store: a served page
  sees the restore as any write, and the tail keeps going. Restoring the
  backup it took undoes it. It reads the backup before taking that one, as
  retention may remove the oldest. A backup from before Trash existed has no
  `sys.trash`; the restore adds an empty one to the transaction, so Trash is
  never left removed and moving a node there works right away.

`kb store backup`, `kb store backups` and `kb store restore <id>` are those
actions. `store-backup-contract.test.ts` proves them over every backend.

### The transaction tail — the store records what changed, in order

`KbTxLog` (`contracts/src/tx-log.ts`) is the one producer of "what changed, in
order". Its _sequence_ is not in the log: it is `EffectStore.txTail`, a
`TxTail` the store owns. That is where it has to be, because the node write and
the record have to be one act, and only the store is inside the exclusion that
makes them one. The log is the session's **view** of that tail — the head it
has caught up to, the subscribers it notifies, and two ways a transaction
enters the sequence:

- `refresh()` adopts whatever the tail gained past head. That is how a
  session's own commit is recorded (the store appended it inside
  `commitEffect`) _and_ how another process's commit arrives — the tail is
  shared, so a CLI write is already in it when `changes` announces it, and reading
  it beats re-deriving it by diffing node sets.
- `append(ops, at, origin)` records a transaction the store did _not_ commit.
  There is exactly one: the saved-query virtual set (below). The
  hand-edited-file fallback uses it too, because no transaction was ever
  recorded for that write.

`StoreTxLog` holds **no window**. The bounded in-process ring it replaces
existed only because there was nothing durable to read; keeping it beside a
durable tail would be two records of one sequence, and the shorter one would be
the one that answered `snapshot-required` first. `rev` is therefore the
**store's** counter, durable across a restart — `protocol.ts` says so — so a
client that reconnects after `kb ui` restarts is caught up with frames instead
of refetching the graph.

**The two tails.**

Both adapters publish the node write and its tail record as one commit,
with one writer exclusion for graph and virtual transactions. SQLite inserts
the record in its node transaction. JSONL keeps the history in `.kb/tx.jsonl`
and stages the next record durably in `.kb/tx.jsonl.pending` before replacing
`.kb/nodes.jsonl`. The replacement's content hash publishes the staged
record. Readers see it only when that hash matches. The writer then folds
the published record into the history under the node lock. If archiving is
interrupted, the next writer must finish it before reusing the pending file.
A restart can read a published record directly, and a prepared record whose
node replacement failed stays invisible. An unchanged node image publishes
at the journal write itself.

The existing history and node file formats still open directly. The pending
file is write-ahead state created by new commits, so there is no conversion
of existing data. Keep it with the history when moving a store's replay state.
A version that predates the journal cannot recover a pending record
(GAP [[01M7Q21QJJWSB6JBZPW3EWT6K8]]).

Each record also carries `actor`, who made the call that committed it, when
an invocation did (`persistEffect` takes it from `CurrentCall`; `recordedTx`
in `@kb/model` builds the entry for both tails). JSONL writes it on the line
when set; SQLite keeps it in a column schema 4 added (`ALTER TABLE` on an
older database, whose rows read with none). It is recorded for later use
only: nothing decides by it (Action registry → Current stance).

And `person`: the person that call was made for, when one was known
(Action registry → A call is made for a person), as `{id, name}` only:
`recordedTx` keeps nothing else of them (`personRef`), so a provider's
claims never reach the log. It is how history says which of several people
on one server made a change, where every page's actor is `human`. SQLite
keeps it as JSON in a column schema 8 added the same way; `graph.changes`
answers it beside the actor.

Beside them, `session`: the tab session that call was made in, when it named
one (Action registry → A call made in a tab session) — the same path, and a
column schema 5 added the same way. It is not `origin`, which names the
producer (`@kb/client`, the virtual set); a tab's commit names its tab here.

And `via`: the caller's own label for the work the call belonged to, when it
stated one (Action registry → The caller's via), in a column schema 6 added
the same way. The tail is read past a rev by `graph.changes`, which a caller
uses to find the writes made for its via; compaction bounds how far back it
reaches, so a reader that wants every one keeps up.

And `callId`: the call's own id, when its caller gave it one (Action registry
→ A call that is repeated), in a column schema 9 added the same way, with an
index over it. `TxTail.holdsCall(callId)` answers whether a record here was
committed by that call, and it is the one field the invoke core decides by.
The tail contract holds both tails and the memory tail to it.

**Reading past a rev in pages.** `TxTail.since(rev, page?)` reads the records
after a rev, oldest first, and a `TxPage` bounds one read: at most `limit`
records and `maxBytes` of their recorded ops, but never fewer than one, so a
reader paging past a record larger than a page still moves (`pageLength`, the
rule's one statement). SQLite reads the sizes first (`length(ops)`) and decodes
only the rows the page takes; JSONL pages its parse cache; the memory tail its
array. `KbTxLog.since` takes the same page, and `refresh` reads only what is
past head instead of the whole tail. The log answers what it has caught up to,
so `graph.changes` refreshes first and answers the store's sequence, a commit
another process made included; it says how far a page read (`through`) for the
caller to read on from. A caller that names `fields` hears the values each
written node held for them in that transaction, which is how a reader derives
what a node used to say (routines reads a calendar's former Google calendars
so; docs/research/2026-11-02-kb-routines-gcal.md). A reader that wants all the
tail still holds reads from `head − TX_TAIL_KEEP_ENTRIES`, which every
backend's tail keeps. The shared tail contract (`tailContract` in
`@kb/test-kit`) runs over all three tails.

Both records carry `mark`: the store's own durable commit mark as of that
append (`nodes.jsonl`'s content hash; sqlite's `meta.rev`) — on both, the
store's fingerprint. `TxTail.isCurrent()`
compares the newest mark to the store's current one, which is what makes the
next paragraph a detection rather than a hope.

An out-of-band write still has no corresponding record. When the tail's
newest published mark differs from the current store mark, `StoreTxLog` at
open sets its floor to `head + 1`. A reader at or below that head needs a
snapshot. This covers hand edits, backup restores and writes by older kb
versions.

Each record also carries `base`, the mark its transaction began on: a
commit moved the store from `base` to `mark`, and a record of a
transaction the store did not commit (the virtual set's) begins and ends
on one mark. So the tail can say what the store committed since a state
(`TxTail.committedSince`): the records from the last one that began on that
state's mark, when each begins on the mark the one before it left and the
last ends on the store's current mark (`committedSpan` in `@kb/contracts`,
the rule's one statement). A write the tail did not record breaks the
chain, as does a compacted tail or an older tail or record without
`base`, and the answer is null. Two readers use it. A session catching up
with another writer's commits (`reloadEffect`) applies them to its index as
it applies its own, and reads and indexes the whole graph only on null. The
SQLite store brings its kept state forward through it under the write lock
(SqliteStore, above). A session marks the state it holds with the
fingerprint read _before_ its nodes, so a write landing between the two is
applied again, which leaves the nodes as they were, rather than claimed and
never applied. The memory tail has no marks and always answers null.

**Compaction.** Both tails keep their newest 2048 records and drop to 1024 when
they pass it — the bound the ring used to impose, moved to the file so an
unbounded sequence costs one rewrite instead of unbounded disk. A reader
further behind than the tail reaches gets `"snapshot-required"`, which is the
answer the port already had.

**Rev allocation is the store's exclusion.** Graph commits, virtual
appends and a copy's tail take the same adapter-owned write exclusion. The
tail allocates a revision only after entering it. Tail readers can still open
a store without writing.

**A copy carries the tail.** The source's records go into the target with the
nodes, revs preserved and marked with the target's own state (the source's
marks describe another store). A copy changes nothing a client can see, so it
must not be the thing that forces every client into a snapshot. Records that
did not describe the source (it was edited by hand since) are carried without
a mark, so they do not claim to describe the copy, and a source with no tail
leaves a target with none.

**One contract test.** `logContract(name, adapter)` in `@kb/test-kit`, beside
`storeContract`, run by both adapters: the empty tail, a commit's record, rev
across a reopen, `since` from a durable tail, `since` beyond head, an empty
commit recording nothing, a failed append leaving head unchanged, a store ahead
of its tail detected, a stale tail refusing frames, and a virtual transaction
recorded without touching the nodes. Two of those need a state that is only
reachable past the port — the tail one record behind, and a tail that refuses
writes — so `LogAdapter` carries the one line that injects each (a line off the
file / a row out of the table; a chmod / an aborting trigger), the way `s1`
left the mid-write abort in the sqlite package.

**Saved queries are a logged transaction.** The saved query files a session
holds as nodes ([Query layer](#query-layer-horizontal)) never reach the store.
They used to be handed to the hub once at construction and never
appear in a frame, so a client catching up with `since` ended with a graph a
fresh snapshot disagreed with. `SavedQuerySet` (`app/server`) records them now:
it starts from what the session was opened with (the snapshot carries it, so
logging it would spend a rev saying what the client already has), and `sync`
diffs and appends with `origin: "virtual"`. `.kb/queries/` is watched with the same
`directorySignals` the store's `changes` is built on, and ingested through the
same lane. One path to a client, whatever a node's provenance.

### What is still true of both

- No leases. The JSONL lock is advisory, filesystem-local and process-scoped;
  sqlite's is real but equally process-local. Either serializes writers; neither
  makes a _reader's_ snapshot binding. Conditional writes (an `expect`
  precondition carrying graph identity / node hash, returning the existing
  `conflict` receipt) are designed in
  `docs/waves/2026-08-23/reports/r8-zerolang.md` §1 and **parked** — no
  action input accepts `expect` today.
- The index is `GraphIndex` in memory on both, and the transaction log is
  `StoreTxLog` over the store's own tail on both — durable on both, and the one
  thing sqlite buys there is atomicity with the node write rather than an
  ordering argument. An SQL-backed `KbIndex` still needs a compiler from
  a query to SQL and is still a gap.

## Query layer (horizontal)

- **kb's own datalog engine** is a package that stands alone, `@kb/datalog`:
  the language, from text to `Program`, and the runs. It knows entities,
  attributes and values, and none of kb's nodes. A host hands it the facts of
  a graph, one relation for each attribute (`Facts`), functions of its own
  (`Host`), and what it adds to the language (`Dialect`): which of those
  functions a stored query may call, and the two attributes that list an
  entity's members in their order. One check says what the facts promise
  (`brokenPromises`), and each host's tests run it. Its
  [README](packages/domain/datalog/README.md) says how to be a host, and how to
  test it alone, swap it or take it out. A source file named below with no
  folder is the package's.
- **kb is its host** in `@kb/query`: its facts are the nodes (`NodeFacts`,
  `index/node-facts.ts`), and its functions the `kb/` ones. The engine has no
  database of its own, so nothing is copied into one. A relation reads a
  node's values off the node, and keeps who holds a value only once a query
  has looked a value up; a transaction moves the relations some query has read
  and no others. So opening a store builds nothing, the first query pays only
  for what it reads, and a write costs what it touches.
- `kb query '<edn datalog>'` for raw power; pull API via `kb get <id> --depth N`.
- **One engine, two ways in.** Every datalog surface — `kb query`, `kb run`,
  MCP `graph_query`, `rows` subscriptions over `/ws`, the page's engine
  worker — hands its EDN to `answerDatalog` on a `GraphIndex`. `parseEdn`
  reads the subset below into the IR (`ir.ts`), the part kb stores, edits
  and prints back; anything else is `raw`, kept as written. `programOf`
  reads either, over the inputs it is asked with, into the one `Program` the
  engine runs, so a query is planned and answered the same whichever it is.
- **What is read** (`edn.ts`) is EDN, with the values a query can hold. A `#_`
  drops the value after it; a character (`\a`, `\newline`) is the text of that
  one character; and a number is one however it is written (`12N`, `1.5M`,
  `0x1F`, and `3/2`, which is 1.5). What has no value here is refused by name:
  a tag (`#inst`), `##Inf`, a number with a 0 in front, and what Clojure's
  reader adds to EDN (`'x`, `::x`, `#"x"`). So is a value more than 256 deep
  in others: every text in the store is asked whether it is a query
  ([Data model](#data-model--everything-is-a-node) → Refs), and none may cost
  the asker its stack. A text that is not one value is told what is wrong and
  at which line and column, in the same words on every surface; the query
  builder's EDN tab says them while a person types.
- **Beside its clauses**, a query says what it is given and what a row is.
  `:in` names the inputs, each once, and a query of what they bind needs no
  `:where`. One of them may be a pull's pattern, `(pull ?n ?p)`, as a list
  (`[":node/id", {":node/child": 2}]`) or as its text, or the `n` of
  `(min n ?x)`. `$` is the graph; `:in $g` calls it `$g`, and there is no
  second one. `:with` names variables `:find` does not, which keep rows apart.
  `:keys`, `:strs` or `:syms`, one of the three, names the values of a row,
  which is then an object.
- **What an answer is.** The distinct bindings of what `:find` names that
  make every clause true, by datalog's definition and whatever order the
  clauses are written in: the planner (`plan.ts`) runs the clause that
  narrows most next, asks a clause that binds nothing wanted only whether it
  holds, and waits to run a call, a rule, a `not` or an `or` until what they
  read is bound. Clauses no order can satisfy are a `DatalogError`.
- **One order.** An answer's rows stand in one order, which the graph and the
  query decide and nothing else does: not the plan, nor how the graph came to
  be as it is, nor which host answers. So a limit keeps the same rows
  everywhere, and an edit moves no row it does not say something about. Of
  two rows, the first difference decides (`rows.ts`):
  1. The place of a listed child, for each `children` clause of `:where`
     itself, as written: its parent, by id, then where the parent lists it.
  2. The nodes `:find` names, left to right, by id (code units, as ids are
     compared everywhere). A name is a node's when a pattern of `:where`
     itself reads a fact of it (`?n` in `[?n :attr v]`) or is given its
     `:node/id`. They come before other values, so a column of texts or of a
     field's values, wherever it is added, and an edit of one leave the rows
     where they are.
  3. The other values `:find` names, left to right: `false` before `true`,
     numbers by size, texts by code unit, a vector by its length and then
     item by item, and a set or a map as the vector of what it holds, which
     it keeps in this order. Where kinds differ: nothing, booleans, numbers,
     texts, nodes, vectors, sets, maps, patterns.

  A row found more than once stands where it stands first, and a find of one
  row or one value (`[?a ?b]`, `?x .`) is the first row. Rows with an
  aggregate stand by what each agrees on, after the place of the first
  listed child it sums up; the values it reads are in this order too, so
  `collect` lists them so. Inside a pull, an attribute's values are in the
  order their node states them, derived ones (`:node/mentions`) and the
  nodes a reverse attribute finds (`:node/_child`) by id. A reader that
  shows rows in an order of its own (a view's sort) sorts them, and the rows
  it holds equal keep this one.

- **Values.** A node is a value of its own kind, never equal to a number or
  a text, and a caller gets it as its id. A ref to no node is its id as
  text. A lookup ref, `[:node/id "x"]`, is the node it names where a clause
  writes a value, and matches nothing when there is none. An input is read as
  if written in its variable's place, an object as a map, null as nil. What
  `:in` or a call's answer is taken apart into has to fit it: `[?a ?b]` takes
  a list no shorter than itself, and `[?x ...]` a list, a set, a map as its
  pairs, or nothing; either may stand inside the other. An input that does
  not fit is refused, and so is the answer of a call of constants alone.
  Texts, numbers and booleans compare within their kind; two values of
  different kinds are not equal and in no order, so a comparison of them
  does not hold and is not an error. A keyword is its text, `":node/id"`. A
  vector, a set or a map is told from another by what it holds, and a caller
  gets a set as a list and a map as an object. A function given what it has no answer
  for (a number where it reads text, a division by zero) gives none, and the
  clause does not hold; one written wrong (an unknown name, an argument too
  few or too many) is a `DatalogError`, and is told how the call is written.
- **Rules** (`%`) are tabled (`rules.ts`): a call keeps the rows found for its
  arguments and is asked again when a call it reads gains one, so recursion
  ends on any graph, cycles included, in either order of a rule's clauses. A
  head names its arguments, each once. One a body only reads, as `(> ?a 2)`
  does, has to be bound where the rule is asked, and `(up [?a] ?b)` says so of
  `?a`, as `(or-join [[?a] ?b] …)` does. A rule that negates itself has no
  answer to grow to and is refused.
- **Pull.** `(pull ?n […])` answers a node as a tree of what the pattern
  names: an attribute, from either end; `*`, each attribute the pattern does
  not name itself; `{attr […]}`, the nodes it holds, each by a pattern of its
  own; and `{attr ...}` or `{attr 2}`, each by the same pattern, as far as
  they lead or so many times. What a node has one of, as its `:node/text`, is
  answered as it is, and what it may have more of as a list. A recursion that
  meets a node again under itself stops at its id. `(attr :as "name" :limit 2
:default 0)` says what the answer calls it, how many values are read (every
  one, unless it says) and what stands where there is none; of two items
  answered under one name, the later that finds something stands. An option
  that is written wrong is refused.
- **The dialect** is datalog as DataScript and Datomic write it: a query a
  person writes from what they know of either is answered, and a form kb
  does not take is refused by name. It was checked against DataScript 1.8.1,
  whose own tests say 441 things of queries, rules, pulls and how each is
  read that one graph of nodes can be asked. kb answers 361 of them as
  DataScript does, counting a row of one value, and a field's list of one,
  as that value; and each of the other 80 as a row here says. That is a
  record of what was tested and no promise to follow DataScript, which kb
  does not depend on. What kb promises is its own: a query a released kb
  answered goes on being answered the same, a function that has shipped
  stays, and one that has to change is a migration a person previews
  ([Data-plane freedom](CLAUDE.md#data-plane-freedom)).

  kb adds the attributes of a node (`:node/child`, `:node/mentions`,
  `:node/is` …), one order of an answer's rows, `collect`, `(reach …)` and the
  kb functions. Where the two differ, each with a case in the corpus that
  `design.test.ts` holds this table to:

  | in a query                                                     | here                                                                                                                |
  | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
  | `[(> ?n 0)]`                                                   | a node is no number, and an answer gives it as its id                                                               |
  | `(pull ?n [:node/text]) :in $ ?n`                              | nor is a text a node: `[:node/id "a"]` names one, and as an input `[":node/id", "a"]`, which is answered as its id  |
  | `[[:node/id "zz"] :node/text ?t]`                              | a lookup ref that names no node matches nothing, and is not refused                                                 |
  | `[(< 1 "a") ?v]`                                               | values of two kinds are not equal and in no order, and `sum` and its like read the numbers alone                    |
  | `[?n :f/est nil]`                                              | nil is no value, and a clause that asks for it is refused                                                           |
  | `[?n :f/parent ?n]`                                            | a variable is one value, in one clause as in two                                                                    |
  | `[(/ 12 0 3) ?x]`                                              | a function has no answer for some values, and the clause does not hold for them                                     |
  | `[(quot 7 2 3) ?x]`                                            | a call of too few arguments or too many is refused, and none is dropped                                             |
  | `[(?p ?v)]`                                                    | a call names its function: a variable holds none                                                                    |
  | `[?n ?a _ _]`                                                  | a pattern has three places: a fact does not say which transaction it came with (GAP [[01MASQV3F8CXQ39HRS0PHAKDJR]]) |
  | `:in $ $old`                                                   | there is one graph, and no second source (GAP [[01MASQTYMYMRPVNNKW1NVGE4RE]])                                       |
  | `(or-join [[?n]] [?n :f/est 3] [?n :f/est 5]) [?n :node/id _]` | clauses wait for what they need, in whatever order they are written                                                 |
  | `(not [_ :f/est 99])`                                          | an `or`, a `not` or a rule may name no variable, and is asked whether it holds                                      |
  | `(up _ ?b)`                                                    | a rule is refused without what its head says has to be bound                                                        |
  | `(nope ?a)`                                                    | a rule that is not given, or a variable nothing binds, is refused whatever the graph holds                          |
  | `:limit 1`                                                     | a section the dialect does not have is refused, and not passed over                                                 |
  | `?id .`                                                        | an answer is rows: one value is one row, and so is `[?id ?t]`                                                       |
  | `[?c :node/_child ?p]`                                         | a clause names an attribute from its other end too, as `missing?`, `get-else` and a pull do                         |
  | `(pull ?n [:f/status])`                                        | a node that is not followed is its id, and no map                                                                   |
  | `[:f/_est (:node/text :limit 1)]`                              | a pull is not held to what a field may hold                                                                         |
  | `(pull ?n [:f/many])`                                          | a pull without a limit reads every value, and not the first 1000                                                    |
  | `{:f/parent ...}`                                              | a recursion stops at a node it meets again under itself                                                             |
  | `[* (:node/id :as "id")]`                                      | an id is an attribute like another, so `*` leaves it out where it has an alias                                      |
  | `(:node/text :as "title") (:node/text :as "name")`             | an attribute is answered under each alias it is given                                                               |
  | `(:node/text :as 1)`                                           | an alias is a text or a keyword                                                                                     |
  | `((:f/count :limit 2) :default 0)`                             | a pull's options stand side by side, not around one another                                                         |
  | `(:node/text :xform count)`                                    | a pull has no `:xform`: a clause can compute from what it finds                                                     |
  | `["*"]`                                                        | a text is a text, in a pull too: `*`, `...` and `limit` are written bare                                            |

- **Proof.** Each quirk of the dialect is a case of a `datalog-*corpus.ts`,
  with the reason wherever kb answers otherwise than DataScript, whose answers
  the cases were recorded from. The law is `datalog.test.ts`'s property: any
  query over any graph answers what datalog's definition gives, in the one
  order (`reference-datalog.ts`: every fact tried against every binding, no
  index and no plan). That kb's graph is still such a graph after any edits is
  `@kb/query`'s `facts.property.test.ts`.
- The index definition (`IndexOptions`: derived references and clock) belongs
  to the query port. Adapters and hosts read that one type. A full query
  index can replace its derived references with `setDerived`: it keeps its
  stored and virtual nodes, forgets the facts and references it read by the
  old definition, advances its
  generation and forgets cached answers. Session seed reconciliation belongs
  to the runtime, shared by opening and refreshing a running session.
- **Two halves, one owner.** An index is its node set and point reads
  (`NodeIndex`: `getNode`, `referencesOf`, `stored`, text search, the
  generation), and the datalog engine over them (`KbIndex extends
NodeIndex`). Every session holds the first half where its writes run
  (`KbContext<NodeIndex>`, the `KbCtx` service), so a write reads the nodes it
  touches synchronously. An action that runs on the page as well as on the
  server asks datalog of `QueryEngineService`, which a host whose engine is in
  process answers at once (`engineOf`); a pure reader that takes a
  synchronous runner (`resolveOntology`, `allowedRefIdsOf`) runs against any
  engine through `answered`. A surface that only runs where the engine is in
  process (render, docs, the server's subscriptions) reads `KbIndexService`.
  The page's index is the one whose engine is not in process: a
  `RemoteIndex` keeps the node table and asks a worker for datalog, each
  run under a budget (`DESIGN-UI.md` → Replica queries).
- **The subset.** `:find` (variables, `count`/`collect`, `pull`), `:in`
  (`$` first, then `%` and variables) and `:where` over: patterns
  `[?e :attr v]`, whose value is a variable, a string, a number, a boolean
  or `_`; rule calls; `reach` (below); the ordered-children idiom
  `[?p :node/child ?c] [?p :node/child-order ?o]`, one `children` clause
  that projects one row per child (its `?o` is not bound, so a find naming
  it has no column); calls `[(f arg…)]` and `[(f arg…) ?out]` to a closed
  set: `PREDICATES`, which is `=`, `not=`, `<`, `<=`, `>`, `>=`,
  `clojure.string/includes?`, `clojure.string/starts-with?`,
  `clojure.string/ends-with?` and `missing?` (whose `$` and attribute keyword
  are arguments of their own), and the functions the host's `Dialect` names,
  which are the kb functions (below); and `(or …)`/`(or-join [?v…] …)`, whose
  branches are conjunctions written `(and …)` when they are more than one
  form, and `(not …)`/`(not-join [?v…] …)`, over the same clauses at any
  depth. Scope (`scope.ts`): a plain `or`'s branches share the variables
  around them, an `or-join` shares its join vector (what a branch says of a
  join variable reaches the scope; its other variables stay private to the
  branch), a `not` or `not-join` binds nothing outside it. The find spec is
  kept as written.
- **What a query may call**: the forms below and the kb functions after them,
  written as here. An `[argument]` may be left out, an `argument…` is any
  number of them, none included, and a `[key value]…` any number of pairs.
  Each is stated once, beside its code (`functions.ts`, `aggregates.ts`), and
  `design.test.ts` holds this table to it.

  | written                                                                                                                                                                                                                                                                                             | answers                                                                                                                                          |
  | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
  | `(= x more…)` `(== x more…)` `(not= x more…)` `(!= x more…)` `(identical? a b)`                                                                                                                                                                                                                     | whether they are all one value; for `not=` and `!=`, whether they are not                                                                        |
  | `(< x more…)` `(<= x more…)` `(> x more…)` `(>= x more…)` `(compare a b)` `(min x more…)` `(max x more…)`                                                                                                                                                                                           | their order; `compare` is a number below, at or above 0, and `min` and `max` are the least and the greatest                                      |
  | `(+ n…)` `(- n more…)` `(* n…)` `(/ n more…)` `(quot n by)` `(rem n by)` `(mod n by)` `(inc n)` `(dec n)`                                                                                                                                                                                           | arithmetic, as Clojure folds it: `(/ 12 2 3)` is 2 and `(/ 2)` is 0.5                                                                            |
  | `(zero? n)` `(pos? n)` `(neg? n)` `(even? n)` `(odd? n)` `(true? x)` `(false? x)` `(nil? x)` `(some? x)` `(not x)` `(and x…)` `(or x…)`                                                                                                                                                             | tests; only `false` and `nil` are false                                                                                                          |
  | `(identity x)` `(ground x)` `(untuple xs)`                                                                                                                                                                                                                                                          | the value itself, to bind it or take it apart                                                                                                    |
  | `(vector x…)` `(list x…)` `(tuple x…)` `(range [start] end [step])` `(set xs)` `(hash-map [key value]…)`                                                                                                                                                                                            | a vector, the set of what is in one, or a map of the pairs                                                                                       |
  | `(count xs)` `(empty? xs)` `(not-empty xs)` `(contains? xs key)` `(get xs key [otherwise])`                                                                                                                                                                                                         | about a text, a vector, a set or a map; the key of a text or a vector is a place in it, from 0, and of a set what it holds                       |
  | `(str x…)` `(pr-str x…)` `(print-str x…)` `(subs s start [end])` `(clojure.string/blank? s)` `(clojure.string/includes? s sub)` `(clojure.string/starts-with? s sub)` `(clojure.string/ends-with? s sub)` `(clojure.string/lower-case s)` `(clojure.string/upper-case s)` `(clojure.string/trim s)` | texts; `pr-str` writes a value as EDN, `print-str` with its texts bare                                                                           |
  | `(keyword [ns] name)` `(name s)` `(namespace s)`                                                                                                                                                                                                                                                    | a keyword, and its parts: `(name :f/status)` is `"status"`                                                                                       |
  | `(re-pattern pattern)` `(re-find pattern s)` `(re-matches pattern s)` `(re-seq pattern s)`                                                                                                                                                                                                          | the first match, the whole text as one, or every match; with groups, a match is a vector. A pattern is a text, its flags in front (`"(?i)step"`) |
  | `(missing? $ node attr)` `(get-else $ node attr otherwise)` `(get-some $ node attr more…)`                                                                                                                                                                                                          | what a node holds, or by `:node/_child` what holds it; of several values, the least                                                              |
  | in `:find`: `(count ?x)` `(count-distinct ?x)` `(distinct ?x)` `(collect ?x)` `(sum ?x)` `(avg ?x)` `(median ?x)` `(variance ?x)` `(stddev ?x)` `(min [n] ?x)` `(max [n] ?x)`                                                                                                                       | one value of each group: the variables found outside an aggregate                                                                                |

  Left out on purpose, and refused with the reason: `rand`, `rand-int` and
  `sample`, since an answer is remembered and given again, so a question has
  one; `complement`, since a function is no value; `type` and `meta`, since
  a value has neither; `array-map`, `prn-str`, `println-str` and `-differ?`,
  since another function says the same. Any other name is unknown, and the
  refusal says the nearest one kb knows, if one is near.

- **kb functions** are the predicates kb adds to datalog, namespaced `kb/` and
  written as ordinary calls, so a stored query reads as datalog:
  `(kb/includes? s sub)` and `(kb/includes-ci? s sub)` (substring, keeping
  case and ignoring it); `(kb/today)` and `(kb/date-in-days n)`, a civil date
  `YYYY-MM-DD` in the run's time zone, as date fields hold them; and
  `(kb/instant-now)` and `(kb/instant-days-ago n)`, an instant in UTC as
  `currentIso` writes `created`/`edited`. Offsets are whole days. Only that
  closed registry (`KB_DIALECT`, `ir/kb-dialect.ts`) resolves a `kb/` name, so
  a stored query cannot call a function kb did not register; an unknown one
  keeps the query `raw`. The engine knows none of them by name: a run is
  handed them (`kbFunctions`).
- **One clock sample per run.** The index builds the functions for each run
  (`kbFunctions`) over one `ClockSample` (`nowMs`, `timeZone`), taken when
  the first of them asks, so every condition in a query agrees on "now".
  The sample comes from the index's `clock` (`IndexOptions`), which the host
  binds to Effect's `Clock` and `DateTime.CurrentTimeZone` through
  `@kb/model`'s `clockSampler`: the runtime's session (`sessionOver`, so the
  server and the CLI), the client, and the page's engine worker (its
  person's zone). The index never reads a wall clock: a run that calls no
  clocked function takes no sample, and an index built without a clock
  refuses a clocked one by name. The server answers a thin client's query
  in its own zone (GAP [[01M5E2YBN75HF5C8HZPG62CAJH]]).
- **A clocked answer holds for a while.** A function a host lends the engine
  may say until when its answer holds (`HostFunction.until`), and an answer
  holds as long as the least of those it called (`answerDatalog`'s
  `holdsUntilMs`). For kb's it is until the sample's next local midnight when
  it read a civil date, `INSTANT_REFRESH_MS` (a minute) on when it read an
  instant, the earlier when both; an answer that read none holds until the
  graph moves. A reader that keeps answers (the page's, `DESIGN-UI.md` →
  Replica queries) asks again then.
- **A run's read set.** An index remembers each answer it gives
  (`GraphIndex.answerDatalog`, by query text and by whether it is shown to a
  person) with what the run that made it read (`readSetOf`, `read-set.ts`),
  and runs the query again only when a transaction since then touched that, or
  a clocked answer's time is up. Every host's reader is served by it: the
  page's engine worker, the server's `rows` subscriptions, the CLI.
  - _What is read._ A read set is patterns of facts, not rows: each clause of
    the query (`[?e :attr v]`, a `children` clause's
    `:node/child`, a `reach` edge, a `missing?` attribute, a pull's
    attributes), narrowed to the nodes and values the rest of its
    conjunction allows. `[?t :node/id "x"]` narrows `?t` to that node; a
    test between a variable and constants (`=`, `not=`, `<` …, the string
    tests, `kb/includes?`, `kb/includes-ci?`) narrows its values. So a
    node's text, a children list, a tag's members (`sys.f.type` valued at the
    tag) and a node's backlinks (`:node/mentions` valued at it) are each a
    narrowed pattern.
  - _Walks._ A `reach` with a named node at either end is narrowed to where
    it went: it reads the edges of that node and of each node it met less
    than its hops away. Along any way a change adds or cuts, the first edge
    that changed is one of these, so no other can lead the walk elsewhere. A
    query for what is, or is not, under a node runs again when a row goes
    there or leaves, at any depth, and not when one is made anywhere else. A
    run that leaves nodes out (`leavingOut`) reads the walk that finds them.
    The nodes are those the run itself met (`Walks`, `reach.ts`). With
    neither end named, a walk reads every fact of its edge. A walk from a
    named node is kept for the runs after it (`KeptWalks`), until a change
    touches an edge it read. So the queries on a page walk into Trash once
    between them, and again only when something goes in or comes out.
  - _Negative reads._ Because the set is the clauses and not what they
    found, "no node has X" (`not`, `missing?`, a constant naming a node
    that does not exist) is a pattern like any other, and the fact that
    would make it true matches it.
  - _Matching._ A transaction's change set is the facts it adds and
    retracts, by attribute, and the index's relations report them as they
    move; an answer whose read set one of them matches is forgotten. A value
    whose place among its node's values changes is a changed fact too, since
    an answer lists them in that order: a child moved under its parent. A ref
    whose target appears or goes is a changed fact of the node that holds
    it. The virtual set's delta (`withVirtual`, a saved-query file added,
    edited or removed) is matched as a transaction is. Replacing the node
    set (`rebuild`, `setDerived`) forgets every answer.
  - _Soundness._ A narrowing holds wherever it is written, since a
    conjunction has no order. `[?n :node/id ?id]` is dropped when another
    clause of its conjunction already has `?n` as its entity, or as an end of
    a walk: a node's id comes and goes with all of its other facts, and with
    every edge that leads to it. The law — after any edits, a remembered
    answer is what a fresh run answers, errors included — is
    `read-set.test.ts`'s property, over the builder's conditions, the
    repository's queries, hand-written edge cases, and walks over an outline
    whose tree moves.
  - _Everything._ A caller's rules (`%`), an attribute that is a variable, a
    pull of `*`, or more than `MAX_READS` clauses reads everything: any
    transaction forgets it. A query with inputs is never remembered.
  - _Bounds._ `KEPT_ANSWERS` (256) answers, least recently asked forgotten
    first, none over `KEPT_ROWS` rows; a read set is the size of its query
    and of the walks it keeps, and a walk over `MAX_WALKED` (50,000) nodes
    reads every fact of its edge. Kept walks are at most `KEPT_WALKS` (64)
    and `KEPT_NODES` (200,000) nodes together, but for the last one asked for.
    A live reader can retain its answer for the duration of the
    subscription, outside these eviction bounds, with the same read-set
    invalidation. A retained answer keeps its identity until it runs again.
    Rows are shared between askers and never changed.
  - _Budget and clock._ A run's budget is the host's (`answerOf`,
    `RemoteIndex`); a remembered answer costs no run, and a run that was
    stopped is never remembered, as a restarted engine starts with none.
    A clocked answer is given again only before `holdsUntilMs`, read from the
    index's clock.
  - _Not narrowed._ A read set is derived from the query and the ids it
    names, not from the rows a run found: `[?n :f/sys.f.type ?t] [?t
:node/text "todo"] [?n :node/text ?x]` reads every node's text, so any
    typing runs it again. `bun run bench` (`read-set.benchmark.test.ts`)
    replays a page's watched queries over seeded edits and prints runs per
    edit, per query.
- **Printed back canonically.** `printEdn` writes an IR as stored EDN, the
  inverse of `parseEdn` on the IR's canonical domain (`isCanonicalIr`: the
  values `parseEdn` produces): the head on one line, each `:where` clause on a
  line of its own in IR order, one space between forms, strings escaped as EDN
  escapes them, numbers as `String(n)` prints them. Its laws are
  `@kb/datalog`'s print-then-parse and parse-then-print properties. It is for
  storage and for showing a person a query; running one never prints it, and a
  `raw` query is never printed.
- **Conditions** (`ir/conditions.ts`) are what a person can say about which
  nodes a query answers, without writing datalog: one vocabulary over the
  IR, owned here and not by any UI. The subject of every condition is the
  result node `?n`; a list is ANDed; a group is `any-of`, `all-of` or
  `none-of` (not any of its branches, each branch a conjunction). The rows:
  `has-tag` / `lacks-tag` (is a node of the tag, subtypes included:
  `[?a :node/id "t"] [?n :node/is ?a]`; `field-is` on `sys.f.type` is
  "tagged exactly"), `field-set` / `field-unset`,
  `field-is` / `field-is-not` over values that are a node, a literal, or a
  `label` (the text a person typed, matching a literal whose text it is or
  a node whose id or text it is), `field-contains` and `text-contains`
  (`kb/includes-ci?` by default, `kb/includes?` for exact case),
  `field-compares` (`<` `<=` `>` `>=` against a number or a civil date),
  `instant-within` (`created`/`edited` in the last n days, ending now),
  `date-within` (a civil-date field within the next or last n days, both
  ends included), `under` / `above` (`reach` from or to a node along the
  outline, the reference relation or a ref field, optionally within n
  levels), `child-of`, `has-children`, `links-to`, `linked-from`.
  `lowerIr` writes the canonical query, `[:find ?id :where [?n :node/id
?id] …]`: `?n` bound first so every negation finds it bound, every `or`
  and `not` the `-join` form over `[?n]` with variables of its own, a
  negated row `not-join` over its positive one, and a node value matched
  from the node (`[?v :node/id "x"] [?n :f/status ?v]`). `lift` is all or nothing: it reads a
  query as `lowerIr` would write it (`arranged`, `ir/arrange.ts`): each
  condition's clauses together and in the order its row lowers to, whatever
  order they were typed in, a value nothing reads as `_`, a plain `or` or
  `not` that shares only `?n` as the `-join` over it, and no clause that only
  asks for what every node has (its text, its dates). The clauses of a
  conjunction hold together in any order, so a query that runs answers the
  same nodes arranged. Lift then reads it by structure, whatever its
  variables are called, and accepts the
  reading only when lowering it back is alpha-equivalent to the arranged
  query (`alphaEquivalent`: a scope-respecting bijection of variables, the
  same clauses in the same order, the same constants), so lifting a query and
  writing it back never changes what it asks; otherwise it says why.
  Different trees can lower to one query, so lift answers the canonical one
  (`canonicalConditions`: an `all-of` is spliced into its parent, an empty
  group, branch or value list is dropped, a one-branch `any-of` is its
  branch, branches that are each one `is` on one field are one multi-value
  row, a `none-of` of one row with an operator form is that form). Its
  laws — lower then lift is the identity on canonical conditions, lift is
  blind to renaming and to the order of the clauses, lift loses nothing — are `@kb/query`'s
  `conditions.test.ts` properties, with a semantic example per row on kb's
  index. The model has a second placement, a view's
  narrowing of its frame's rows ([View nodes](#view-nodes) → a view's
  filter), answered in JS by `conditionsMatcher` (`ir/evaluate.ts`) over a
  `ConditionGraph` (a node lookup, each derived relation as the index
  derives it — the references, what a node is — and the run's clock
  sample); `evaluate.test.ts` holds it to
  the query `lowerIr(…)` on generated graphs, node for node. The design and
  its review:
  [`docs/brainstorms/2026-10-20-query-builder`](docs/brainstorms/2026-10-20-query-builder/README.md).
- **What a match requires** (`ir/requirements.ts`) is
  the conditions read the other way: not which nodes hold them, but what a
  new node must carry to hold them. `requirementsOf` reads the canonical
  list's top-level
  rows, ANDed, and nothing else, because only those say one thing a write
  can do: `has-tag` gives the tag; `field-is` with one value gives the
  value (a node or a literal as it is; a `label` read by the field: one of
  its options or a node whose id it is, for a field that holds nodes, else
  the literal of the field's type); `child-of` gives the parent. It proposes
  nothing for any other row or group, nor for two rows that ask for different
  single values of a one-value field, or two parents. Then the node made with
  that is asked whether it holds every condition (`unheld`, over
  `conditionsMatcher`). It holds more than it was given: a negation, a field
  left empty, a text or a value its own input has. A condition it does not
  hold is one a write cannot choose for a person (a choice between values or
  branches, a range, a text, a reach), so the node is not made and the
  refusal names it: nothing is guessed at, and nothing is added that its query
  would not answer. A query that shows more than the node (`[:find ?id ?text
…]`) is read by its first column, which its rows are (`readMatch`); one
  whose conditions cannot be read is refused too. The laws, in
  `requirements.test.ts`: a node made of tags, one value of each field and
  one parent holds the conditions that ask for them, and `unheld` names
  nothing exactly when the query answers the node.
  `node.add`'s `matching` (a query node) adds what its query requires,
  so `kb add "…" --matching <query>`, an MCP call and the page's add row
  in a query's results or a view's group make one node one way
  (DESIGN-UI.md → Adding to a frame).
- **Transitive reach** is a `:where` clause in that subset, written as a rule
  call so the EDN stays valid datalog:

  ```clojure
  (reach ?from <edge> ?to)           ; 1..∞ hops — no cap
  (reach ?from <edge> ?to <max>)     ; 1..max hops, max a positive integer
  ```

  `<edge>` is any node-valued attribute: `:node/mentions` (the reference
  relation, any carrier), `:node/owner` (who seeds it), `:node/is` (each
  tag it is), `:node/child`, or `:f/<fieldId>` for a ref field.
  A list headed `reach` with a keyword in the edge slot is this form, in any
  query. Malformed (an end that is not a variable, a bound that is not a
  positive integer, extra arguments), it is a `DatalogError` naming `reach`
  (`invalid_input`). Without the keyword it is an ordinary rule call.
  `?from` and `?to` are variables, and either end may be the bound one:
  `(reach ?me :f/parent ?anc)` walks up a lineage, `(reach ?d :f/parent ?me)`
  walks down it. Each step and each result is a node: a dangling ref (kept
  as its id string, see Data model), a string, a bool or a number stored
  in the field is neither followed nor returned. It is a breadth-first walk
  (`reach.ts`) that visits a node once, so a cycle terminates and a lineage
  costs its length.
  Path reconstruction and a minimum hop count are not in the form: a path is
  not a datalog relation, and a hop counter on the unbounded form would not
  terminate on a cycle. Paths are the graph family's, over the edge
  projection ([Trace and suggest](#trace-and-suggest)). `reach` works
  wherever a clause may stand, inside `or` and `not` too.

  ```bash
  kb query '[:find ?id :where [?r :node/id "n.root-a"] (reach ?r :node/mentions ?n) [?n :node/id ?id]]'
  ```

- Query failures are typed at the action boundary: a `DatalogError` is the
  caller's query (→ `invalid_input`); any other error is a defect of the
  engine's own and stays a plain `Error` (→ `internal`), so a bug is never
  hidden behind "invalid datalog".
- **Saved queries are data, not code** (portability): `.kb/queries/*.edn`
  files, run via `kb run <name>` or the first-class `graph.run` action.
  The tool stays generic; repo-specific
  queries travel with the repo's data dir. Any repo adopting `kb` brings its
  own `.kb/queries/`. Shell-script wrappers optional on top, zero baked-in.
- **A saved query file is a node of the graph a session reads.** Opening a
  session reads the root's files into the index, `sys.query.<name>` for each
  under `sys.queries` (`holdSavedQueries` in `@kb/runtime`), as virtual nodes
  that never reach the store. So `kb query`, `kb search` and `kb backlinks`
  find a file, and what it names, whether a host answers or a one-shot
  command does. A session that outlives a call reads the files again: `kb ui`
  when their folder changes, `kb mcp` before each request. `@kb/client`
  reads the store alone.
- Built-in shorthands limited to structural ones: `kb backlinks <id>`,
  `kb children <id>`, `kb search <text>` — `kb search` delegates to the
  first-class `graph.search` action. The node index matches case-insensitive
  literal substrings of stored text or display title, sorts by node id, then
  limits the results. Stored and virtual nodes participate, less
  [what is in Trash](#out-of-sight), which `kb search --trashed` finds too.
- **Text candidates.** The server's node index lazily builds an in-memory
  SQLite FTS5 trigram index over the current text and names, for either
  store backend. It updates documents when the node or any lookup in its
  title changes. A graph replacement discards the projection and the next
  indexed search builds it again. Candidate matches go through the same
  substring test as a scan. A bounded lookup hands dense matches to the
  scan, which also handles short or unsupported needles and runtimes
  without the tokenizer. Opening a session and reading
  anything other than search need no text index.

## Trace and suggest

The graph family's reads of connections (`@kb/graph`), over the edge
projection rather than the index: a path is not a datalog relation (Query
layer), so neither is computed by the query engine. Plan and prior art:
`docs/brainstorms/2026-10-17-kb-trace-and-label/README.md`.

- **The projection, walked.** `projectionOf(nodes, kinds)` is
  `collectEdges` over a node set and the tags each node carries (the
  non-system targets of its `sys.f.type`, read whatever the kinds). Both
  reads walk its undirected view (`adjacencyOf`) and keep each edge whole,
  so a hop crosses an edge either way and still says which way it points.
- **The kinds have one default.** Every graph draws text references,
  containment and every reference field but the tag unless it stores its own
  kinds (`DEFAULT_EDGE_KINDS`): the graph page, a neighbourhood and the
  page's trace alike, so a relation one shows is one the others know. A tag
  is already a node's colour, and as a link it makes a hub of every tag, so
  it is a kind of its own (`prop:sys.f.type`) that `ref-prop` leaves out and
  the settings offer beside the reference fields. A read that looks for
  connections (`graph.trace`, `graph.suggest`, `graph.edges`) and names no
  kinds takes every one, the tag included (`ALL_EDGE_KINDS`).
- **The caller picks the nodes.** A read walks the nodes it is given
  (`within`) and the nodes it is anchored at (a trace's ends, a
  suggestion's subject) whatever they are, and its adjacency and every
  degree are of those nodes. Which nodes the graph shows is `visibleNodes`
  (`@kb/model`'s `isScaffolding` — `sys.*` nodes, commands and field
  nodes — elided unless `includeSystem`; a tag is drawn as any node is, so
  the `tag` edge reaches it; what is in Trash is elided either way), the one
  function the renderers' node set reads too. The page reads over the nodes it drew; `graph.trace` and
  `graph.suggest` over the visible nodes. Keeping the anchors is the read's
  own rule (`traceOf`, `suggestOf`), so a trace from a node the graph
  elides starts there on both hosts, a hub the graph elides costs nothing
  on either, and both rank paths alike.
- **Trace** (`trace`) is the k shortest simple paths between two nodes
  (Yen over a Dijkstra). Cost is hops; a tie goes to the lower sum of
  `log(degree)` over the intermediates, so a specific connector beats a hub
  (every `#todo` meets in its tag). `k` (3), `maxHops` (6) and a visit cap
  bound it; hitting the cap returns the paths found so far with a warning,
  and no path is a reason (`same-node`, `unreached`, or `capped` when the
  cap came before any path, which proves nothing about the rest), never a
  failure. The read words the reason as it words a hop: by names, and a node
  with no name is Untitled, never its id. The sentence names every limit the
  walk was held to, so it is true as it stands: the steps, the kinds unless
  all were walked, and that system nodes were left out when some were
  ("Nothing connects Rule 1 and Chip remove by a reference field within 6
  steps, not counting system nodes.").
  Where several edges join a pair the hop names the most specific: a typed
  relation over a mention over containment, one pointing the walk's way over
  one pointing back.
- **Suggest** (`suggest`) is the nodes two hops from one node and not one:
  Adamic-Adar over the neighbours they share (Σ 1/log deg z), plus the tags
  they share weighted by rarity (log(1 + tagged / carrying it)), plus
  co-citation (a shared neighbour pointing at both, Σ 1/log(1 + out z)). A
  shared tag scores once, as a tag. Each term is non-negative, so a
  candidate's score never falls as its evidence grows; each carries its
  reasons (`shared`, `tags`, `citedBy`); the order is score, then id. No
  text similarity and no embeddings.
- **A hop in words** (`explainHop`). A built-in kind is a verb ("A mentions
  B", "B contains C", read back "is mentioned by", "is inside"); a typed
  relation is its field, drawn as an arrow ("C —influences→ D"), and read
  against its edge by the field's inverse label when it names one ("E
  —influences→ D, read back as D ←influenced by— E"). The label of a typed
  relation is its field node's text; the inverse is `sys.f.relation.inverse`,
  plain text on the field node that core seeds and `sys.field` templates,
  read by `@kb/model`'s `relationInverseOf` (the outline's References words
  a relation from the target's side by it too). No inverse or implied edge
  is ever written.
- **One answer on both hosts.** `read.ts`'s `traceOf` and `suggestOf` word
  every hop and name every node over a node set. The server's actions run
  them over the store, and the page runs them over the nodes it draws (trace
  mode, "Related, not connected", a saved trace's node set, all through
  `graph-lens.ts`'s `nodesWithin`), so over one node set the two answer the
  same; `runtime/tests/graph-trace.test.ts` holds the action to the local
  read. The node sets differ by what the page leaves undrawn: a degree
  counts only drawn edges there, so a hub tie-break or a suggestion's score
  can differ from the server's, never a path's length.
- **Actions.** The family's server entry (`graphServerPlugin`) contributes
  `ext.graph.trace`, `ext.graph.suggest`, `ext.graph.edges` (reads) and
  `ext.graph.relation.type` (a write), aliased `graph.trace`,
  `graph.suggest`, `graph.edges` and `graph.relation.type` beside core's
  `graph.query` and `graph.search`. `graph.edges {ids, kinds?,
includeSystem?}` is the projection itself as a host answers it
  (`edgesAmong`): the edges among the ids the graph shows, each with its
  kind, weight and relation label, and which of the ids it kept. Another
  family that draws a set's connections (a canvas diagram) asks for them
  through it rather than importing the projection. The CLI's `kb trace <a> <b> [--kinds …] [--k n]`,
  `kb suggest <id> [--kinds …]` and `kb relate <source> <target> <field>`
  are sugar over them (`cli/src/commands/relations.ts`), as `kb backlinks` is over
  `graph.query`; MCP, WebMCP and the agent list them as they list every
  action.
- **Typing a relation** (`graph.relation.type {source, target, field}`) is
  saying what a connection means: it adds one ref prop of `field` from
  source to target in one transaction and leaves the text, mention and all,
  as it was (`typedRelation`). Which fields can type a relation to a target
  is `@kb/model`'s one rule, `relationFieldFit`: a person's own field (not
  a `sys.*` one), a ref field, that allows the target (through
  `allowedRefIdsOf`, the one resolver; the write check does not enforce it
  yet, as Data model records). Every relation write refuses what it refuses,
  in its words (`relationMisfit`): this action, and a canvas edge's native
  bind (`ext.canvas.connect`'s `bind`, the edge inspector's field). Every
  picker offers what it accepts (`relationFieldsFor`): the graph's "Link
  as…" and the edge inspector's field menu, so nothing is offered that a
  write refuses. A full one-valued field is a `conflict`, never a silent
  replace; typing a relation already held writes nothing. The action
  declares delegated approval (Action registry → Mode), which no guard that
  ships reads for now, so every caller types one relation per call.
- **A saved trace is a graph view node.** Its lens params `lens.trace-from`,
  `lens.trace-to` (refs) and `lens.trace-paths` (a number, the trace's own
  default when absent) are extraction's, like the query, so every renderer
  draws one: the node set is the union of the paths among the nodes the
  lens's query names, drawn whole, so no hop bound cuts them. An unsaved
  trace is transient selection state (DESIGN-UI.md → Graph).
- **The family's setting** `graph.suggest-relations` (a checkbox field that
  configures `sys.extension.graph`, off when absent, read by
  `suggestsRelations`) decides whether the UI offers relations to type.

## Ontologies — a lens over the graph

The bundled `ontologies` family is optional and on by default. It owns
the tag, its six fields, three commands, and both view options. Switching
it off removes its commands, tools, sidebar section and routes. Its nodes
stay in the graph, and an `/o/…` link then opens the usual missing page.

An **ontology** is an ordinary node tagged `#ontology` that names a subset of
the graph. It is a new node _kind_, not a new node _type_: nothing in the data
model changes, and membership bookkeeping lives on the ontology, never on the
member — a node that never joins one carries zero ontology props. Full design
(including the parts deliberately left out) is
`docs/waves/2026-08-23/reports/r5-ontology.md`.

Six seeded fields carry the definition, all templated by the `#ontology` tag:

| Field                | Type                                               | Means                                              |
| -------------------- | -------------------------------------------------- | -------------------------------------------------- |
| `sys.f.onto.include` | ref (→ `sys.tag`), multi                           | tags whose instances are members                   |
| `sys.f.onto.member`  | ref, multi                                         | explicit pins                                      |
| `sys.f.onto.exclude` | ref, multi                                         | vetoed nodes — absolute                            |
| `sys.f.onto.extends` | ref (→ `#ontology` via `sys.f.targetQuery`), multi | parent ontologies whose members are inherited      |
| `sys.f.onto.query`   | text                                               | parameter-free EDN datalog; first column = node id |
| `sys.f.onto.closure` | text: `none` (default) \| `descendants`            | structural pull of members' subtrees               |

**Membership algebra — core is union + veto:**

```
members(O) =  ⋃ members(P)  for P ∈ O.extends      -- inheritance
           ∪  { n | ∃t ∈ O.include . n tagged t }  -- supertag sets
           ∪  O.member                             -- explicit pins
           ∪  ids(run(O.query))                    -- query-defined
           ⊕  closure(O.closure)                   -- structural pull
           ∖  O.exclude                            -- absolute veto
           ∖  { O } ∪ extends-ancestors(O)         -- definitions never members
```

Precedence is the whole rule a human has to remember: **union everything, then
subtract**. `exclude` is applied last and beats tag-, pin-, query-, extends-
and closure-derived membership, which is what makes "remove this from my
ontology" always work. Set algebra _over_ ontologies (`intersect` / `subtract`,
so "Infrastructure ∩ Open work" would itself be a node) is specified in r5 §1.2
and is out of core — the resolver signature leaves them as extra passes rather
than a rewrite.

**Nothing graph-shaped throws.** `extends` is a DAG by intent and cycle-safe by
implementation: DFS with a `visiting` set, back-edges ignored _and reported_,
depth capped at 32 (`DEFAULT_MAX_DEPTH`). Cycles, malformed EDN, unknown refs,
a missing query runner, and the soft size cap (`DEFAULT_WARN_ABOVE` = 5000
members) all surface as `warnings` on the resolution instead of failing it,
each naming the nodes it is about by reference (`[[id]]`), so a page draws
them and an agent reads their ids —
a broken definition must never make a page unopenable. Same posture as
`buildTreeForest` in the graph lens.

**One resolver, three surfaces.** `@kb/ontologies` exports `resolveOntology`.
The CLI and MCP action supply the query engine's answers, and the page
supplies answers from its replica. Resolution is deterministic
(input node order, then prop order) and carries per-member provenance —
`reasons: MemberReason[]` with `kind: "member" | "tag" | "query" | "extends" |
"closure"` and an optional `via` — which is what the Members list renders.

**Surface.** `ontology.members` (read) is the only registry action the feature
adds: everything mutating is already expressible as `node.add` / `node.update`,
and the resolver is the one thing not expressible as a single datalog query.
CLI sugar:

```bash
kb ontology list                        # #ontology nodes
kb ontology members <id> --reasons      # members + provenance + excluded + warnings

# defining one is plain node.update; the onto.* fields are declared ref, so
# the argument is written as a ref to that node.
kb set <onto> onto.include <tagId>
kb set <onto> onto.member  <nodeId>
kb set <onto> onto.exclude <nodeId>
```

So the UI's scope is _exactly_ reachable through data — the standing rule in
INSPIRATIONS.md ("anything the UI can do must be reachable through data").

**Scoped reading mode** is the UI consumption of the same resolver and is
specified in DESIGN-UI.md. The one invariant that belongs here: scope is a
**projection over the wire snapshot, not a sandbox** — the query db stays built
over the full graph, so backlinks, `#query` nodes, and WS subscriptions keep
honest reach while the outline/graph/search render members only.

Parked by design (r5 §2.9, none of it in core): an ontology's _schema_
vocabulary (which fields members carry) and _relation_ vocabulary (which
ref-fields count as internal edges), inference, auto-classification, validation
enforcement, tag inheritance, and auto-admission of nodes created inside a
scope.

## Action registry

Harman-lite (zod) + Effect-native handlers for owned actions:

- `ActionDefinition { id, title, description, mode, callers?, callerOutput?, requestEnvelope?, inputSchema, outputSchema, effect? }` — JSON Schemas from each schema's Standard JSON Schema converter or `z.toJSONSchema`, never hand-written; the inputSchema is published as the side a caller sends, the outputSchema as the side the action returns. A part JSON Schema has no word for (a date, what a transform returns) is published as any value, so one action's schema never keeps the others from being listed. Optional `effect` is the Effect-native handler seam for built-ins / bundled extensions.
- **Callers.** An action's `callers` declaration lists the caller kinds that
  may invoke it. Every invocation has a caller, stamped by its surface.
  Nested calls inherit their outer caller. The core checks admission before a
  nested call's read or write scope. The in-process default is
  `person` for a human actor and `program` for other actors. An action without
  a `callers` declaration admits those two kinds. The capture caller kinds
  are `capture-device` for a paired device with a valid bearer credential and
  `capture-pairing` for a request without a credential on a capture-only
  listener. Both use the same registry admission as other calls and can only
  reach actions that explicitly admit their kind. Their HTTP wire takes only
  the action ID and input.

  `callerOutput` declares the per-caller schema the invoke core applies after
  the output schema on every call, including nested calls. A relay applies
  both the effective caller's projection and the caller ceiling's projection
  to the same validated result. A missing projection adds no restriction.
  When both declare projections, the receipt keeps only common JSON fields
  and values. Arrays intersect by position when lengths agree and elements
  can be intersected. Capture calls and calls with an output projection get
  a generic internal failure if an output interceptor or schema fails. The
  host logs its diagnostics.
  `kb.manifest` admits both capture caller kinds and projects their output
  to `CaptureVersion`.

- **Request envelope.** An action can declare `requestEnvelope: "input-only"`
  to drop the tab session and `via` label and run without person approval on
  every wire. `capture.pair` uses this envelope to exchange the one-use code.
- **Mode**: every action states once, as a required field, what invoking it does.
  `{kind: "read"}` changes nothing.
  `{kind: "write", approval?: "required" | "delegated"}` may change the
  graph, the workspace, or what a UI tab shows
  ([Screen state](#screen-state)). Approval can only be declared on a
  write, so there is no read-with-approval state. `required` declares that
  a person approves every call. `delegated` declares a governing write:
  the owner's own calls need no approval, and anyone acting for them does.
  Typing a relation (`graph.relation.type`) declares it, since what a
  connection means is the owner's to say. Either kind may add
  `outsideRoot: true`: the action reaches past its kb root, to another
  store on this machine or a process it starts. Without it, an action
  touches only its root, and a write that reaches outside counts as
  `delegated`. **Core enforces declared required approval**, including a batch's
  parts, in every deployment; no deployment turns it off. Governance may add
  policy on top (Current stance below). The manifest publishes the
  mode, and each surface derives its behaviour from it and keeps no list of
  its own:
  - MCP: a read is `readOnlyHint` and `idempotentHint`; a write is
    `destructiveHint`; a tool is `openWorldHint` exactly when its mode is
    `outsideRoot`. Hints cannot express approval, and a tool name cannot
    be mapped back to an id, so every tool also carries `{id, mode}` under
    `_meta["kb/action"]`.
  - WebMCP: a read is `readOnlyHint`, a write is `consequentialHint`, and an
    `outsideRoot` mode adds `openWorldHint`, as over MCP
    ([Surfaces](#surfaces)).
  - `kb ext list` prints the mode.
  - The browser answers a local read without pushing it (DESIGN-UI.md →
    Architecture, Mutations). Where an action runs, locally or on the
    server, depends on what its handler needs, not on its mode.
- **Interception.** Every call passes two kinds of listener that plugins
  contribute. They are the one place policy decides or changes a call.
  Beside them the core keeps three invariants that no deployment turns off,
  because they protect kb's own model, not anyone's policy: the commit's
  system-write rule (`systemTxRefusal`, unless the call carries the
  owner's `force`), a script's reach (`scriptRefusal` before it runs,
  `scriptWriteRefusal` at its commit), and the commit's integrity check. Contracts in `@kb/contracts` (`interception.ts`); the one runner is
  `@kb/operations` (`interception.ts`).
  - **Guards decide; interceptors transform. They are two contracts.**
    - A guard (`ActionGuardPoint`, `action/guard`; `guardAction(plugin,
match, {before, commit})`) answers `allow`, `ask` or `deny`. It is
      asked before an action runs (`before`) and again before the call
      commits (`commit`, with the commit's actual writes). A commit lands
      only on the state its `commit` guards, integrity check and
      system-write rule were asked over (`persistEffect` commits
      conditionally, and catches up and asks again when the store moved),
      so a verdict such as days' one node per key holds against every
      concurrent writer, on every store backend. The invoke core
      holds the call as sealed data from the start — the invocation and
      its input, and the action, a copy of the definition's id, mode and
      batch parts — and `CurrentCall` carries that, so no reader can
      change what the guards decide about, what runs, or the registry. A
      guard is also handed sealed copies of the writes and of every node
      `nodeOf` answers. A call is plain data — plain objects, arrays and
      primitives, since freezing cannot stop a `Map`, a `Date` or a typed
      array changing — and one that is not is refused as its input. The
      record `CurrentCall` carries is frozen too.
    - An interceptor (`ActionInterceptorPoint`, `action/intercept`;
      `onAction(plugin, match, {input, output})`) gives the input a call
      runs with and the output a succeeded call answers with. It cannot
      refuse a call: it has no verdict to return.
    - **Why two, not one waterfall.** A single `(call, next)` chain, as in
      Cordis's `waterfall` or Koa, lets any listener both rewrite a call and
      stop it. A policy could then hide inside a transform: one listener
      that "normalises" the input into something another guard would have
      denied, or that never calls `next()`. NestJS separates the two for
      that reason (guards, then interceptors), and so does Envoy, whose
      authorisation filter decides while other filters mutate. kb's
      interceptors run first, on the input, and **the guards then decide
      about the call exactly as it will run**. So a transform cannot smuggle
      a call past policy, and policy never transforms.
    - **Hooks, not middleware.** Each interceptor phase is a hook, as in
      Fastify's `preHandler`/`onSend`, not an around-middleware. Each phase
      can then be given a budget and an abort signal of its own.
  - **Order is deterministic and visible.** A point's listeners run in the
    order their plugins applied. The kernel applies a plugin only once every
    service it injects is provided, so its dependencies' listeners come
    first, then load order. There is no ordering configuration, priority,
    `prepend` (Cordis) or wrapping. Interceptors transform the input in that
    order and the output in reverse; guards are asked in that order.
    `extension.list` reports each interception point's listeners in that
    order, as it reports the `kb ui` host's identity providers
    (`ORDERED_POINTS`).
  - **The strictest verdict holds.**
    - A `deny` is final: no guard after it is asked (Cordis's `bail`).
    - Otherwise the first `ask` holds, and the call runs only with a person
      behind it (`hasPerson`).
    - With no contributed guard, core invariants still decide the call.
    - Both refusals carry `details.decidedBy: {plugin, rule}` beside what
      the guard said.
    - `kb.manifest` lists each action by the same guards' answer about the
      caller's call (`phase: "list"`, with no input), so a listing and a call
      never disagree.
  - **Failures are never skipped.**
    - A guard that fails, dies, or overruns its budget **denies**
      (`guard-failed`, `guard-timeout`), naming its plugin: it fails closed.
    - An interceptor that fails or overruns **aborts** the call as
      `internal` (`interceptor-failed`, `interceptor-timeout`).
    - Each listener gets an `AbortSignal`, aborted when its budget runs out
      (before it is interrupted) or when the call is.
    - The budgets are per point (`DEFAULT_BUDGET_MS`, 2 s each).
    - Each run is a span (`kb.guard`, `kb.interceptor`, under `kb.guards`
      and `kb.intercept.*`), attributed to its plugin.
  - **Lifecycle.**
    - A plugin's contributions appear only once its `apply` has finished,
      and go before any of its finalizers run (`@kb/plugin`): the kernel
      moves as the plugin is marked inactive, so a reader that keeps what
      it read until the kernel moves lets go of it then too. There is
      therefore no moment when a guard is half there.
    - A deployment may name plugins whose guards it requires
      (`interceptionFrom(kernel, {required})`). While one is not there —
      loading, failed, or going, itself or a plugin that loaded it, the
      same visibility its guards have — every call is denied
      (`required-guard-missing`) rather than run unguarded.
  - **Reentrancy.** A call made inside another (a handler invoking, or a
    listener with a way to) goes through the same points again. Each stage
    of a call, its listeners as much as its handler, runs as that call
    (`CurrentCall`), so a call any of them makes is made as its caller's
    (`callWithin`), and it is refused past `MAX_CALL_DEPTH` (16) nested
    calls.
  - **Matching is indexed.**
    - A listener's `match` uses approval's grammar: an action id, a pattern
      with `*`, or a mode word (`matchSpecificity`, `@kb/model`).
    - A batch is matched by its parts too.
    - Which listeners match an action is worked out the first time it is
      called and kept until the kernel moves. A call never scans every
      listener.
    - `bun run bench` prints the cost beside a scan: 2 000 listeners and
      200 000 calls take milliseconds, against more than a minute for the
      scan.
  - **Where the listeners come from.**
    - The registry provides its kernel's listeners to every call through it
      (`CurrentInterception`), and so does `kbRuntimeLayer`. A commit made
      under the runtime is therefore guarded whoever planned it.
    - The page provides its own listeners for local calls.
    - Without a provider, a call has no listeners.
- **Current stance: core enforces required approval; graph policies are deferred.**
  The invoke core owns this invariant for invocation and listing, with no
  dependency on governance or contributed guards. `--governance off` omits
  policy, never declared required approval. An approved call passes approval
  to its inner calls; an inner call cannot mint approval, even by labelling itself human,
  and entering a script narrows authority and strips approval.
  The CLI JSON envelope cannot approve. The CLI asks on `/dev/tty`, showing
  actor, title and input, accepts `y` or `yes`, and declines after 120 seconds.
  An explicit decline overrides a human gesture. MCP carries no approval.
  This stops an agent that follows kb's surface and prompt-injected calls;
  it does not stop a process with a shell, which can allocate a fake pty,
  forge the page's Origin or write `trust.json`. Governance is not a security
  boundary; accounts are. GAP [[01M413SP3QSSQJMKKDK3W3J6G8]]
- **Approval** is the answer to a guard that asks. A call a guard answers
  `ask` runs only with a person behind it (`hasPerson`): it carries
  `approved: true`, or its actor is `human`, a person's own gesture,
  with no explicit decline (`approved: false`).
  Otherwise it fails `approval_required`, and a denied call fails
  `forbidden`. The code family's own
  guard denies a script's run of a script (Sandbox → Scripts).
  - **The governance family** holds the policy vocabulary. Its interpreter
    and policy guards are deferred under GAP [[01M5E2DAVRH5CWKM27BVDYW19T]];
    no unread resolver or guard implementation is retained.
  - **Policies are managed in a pinned query.** The family seeds no policy.
    Its query node `approval.policies` ("Approval policies") lists every
    `#approval-policy` node, and the Pinned list's seeded reference
    (`pin.approval.policies`) puts it in the sidebar. The query opens through
    the store's default view until its owner chooses one. The
    `governance.policies-default-view` migration removes the query's link to
    an unchanged copy of the formerly seeded table view. The saved view
    and any edited views stay in the store. The seed respects removal of
    the query and its pin as described in [Extension families](#extension-families).
    A store seeded when defaults were seeded keeps those policy nodes as
    data, which no guard reads.
  - The flag goes on the invocation envelope, not in the input, so a surface
    can carry approval only if its wire format has an envelope.
    Only a trusted in-process call can carry a positive approval assertion.
    An external action envelope may carry a decline. The server ignores
    its positive approval claims and recognises the page's own gesture
    from its wire. A person who accepts an agent's approval prompt makes
    the call as their own page gesture. A call that asks is refused over
    MCP and WebMCP.
  - The wire also names its **actor**, who a call on it is made by: `human`
    (a gesture in the UI), `agent` (the sidebar agent, MCP, WebMCP, and any
    program that calls over HTTP), `cli`, or `script` (code in the sandbox,
    [Sandbox](#sandbox)). The actor is a record, the author the call's
    transaction carries
    ([The transaction tail](#the-transaction-tail--the-store-records-what-changed-in-order)),
    and grants nothing by its name; only a script's call is held to more,
    its grant (`madeByScript`). **The surface says who calls, never the call.**
    A request (`ActionRequest`) has no actor: a caller that sends one has it
    dropped with any other key the envelope lacks, never refused
    (`requestOf` reads an HTTP body or `kb action-invoke`'s JSON). Every
    surface hands the invoke core its calls through `onWire`, which makes
    each its wire's actor's and keeps of it only what the wire carries
    (`carries`): that a person approved it, where the wire carries
    approval, and a script's reach, where the wire relays calls others
    make; what it does not carry is dropped. A call carrying a script's
    reach is the script's. Two wires relay. The page's (`PAGE_WIRE`)
    carries the person's gestures and, inside the page, the calls it makes
    for others (the agent sidebar's call the person approved, WebMCP's
    tools, the scripts it hosts). kb's own code calling in process through
    the runtime's `invoke` edge (`IN_PROCESS_WIRE`, as `cli`) relays too: a
    call already made on another wire in the process (an
    `ActionInvocation`, `madeBy`) keeps who made it. Over HTTP and `/ws`
    the request guard says which wire a request is on (Surfaces → Who the
    person is): the kb page in a browser is the page's, anything else a
    local program's (`HTTP_WIRE`, an agent's). The envelope the page sends
    (`envelopeOf`) states no actor. The receiving wire stamps identity
    and applies the caller ceiling described below. **Every call names
    its actor** in the core: what the invoke core takes is an
    `ActionInvocation`, whose actor the type requires. A call an action
    makes while another runs (`CoreInvoke`) is made by that one's actor
    (`callWithin`, [Grants](#grants-and-the-script-actor)).
  - **A call is made for a person, when one is known.** Beside its actor,
    an invocation carries the person behind it (`ActionInvocation.person`):
    the one the `kb ui` server's identity providers named for its request
    (Surfaces → Who the person is). The surface stamps it (`onWire`'s
    `person`), as it stamps the actor; it is never part of a request, so
    no caller names one (`requestOf` drops it, and a wire that does not
    relay drops one an invocation carried, `withoutPerson`). A wire that
    relays a call already made in this process keeps its person, and a
    call made inside another is made for the outer call's person, whatever
    it says, a script's included (`callWithin`). A reaction's own call is
    made for nobody, and its change names whose commit it follows. The
    person reaches everything the call does: its guards
    (`GuardCall.invocation.person`, before it runs and at its commit), its
    handler (`currentPerson`, which `kb-ext-sdk` serves), the channel a
    person speaks on (`ChannelPeer.person`, so the agent sidebar's calls
    are made for the person who asked), and the transaction it commits,
    which records their id and name (`KbTx.person`; never their claims).
    Like the actor, it grants nothing by itself; a guard may decide by it.
    The CLI, MCP and capture devices make calls for nobody.
  - **Listings are honest.** Each surface declares what its wire carries
    once, as a `SurfaceWire` (`MCP_WIRE`, `HTTP_WIRE`, …), and lists by
    calling `kb.manifest` on that wire. `kb.manifest` lists every action and
    says of each what is decided about the caller's own call
    (`decision`). One rule in `@kb/contracts`, `listedOn`, then leaves out an
    action whose declaration excludes a caller required by the wire, whose guard
    denies the call, or whose guard asks on a wire that cannot carry approval
    (`listingOf`). A call by its id or tool name still reaches the invoke
    core and is refused. The same rule lists each action once, under its
    id: an alias the manifest lists (`aliasOf`) stays callable by its id or
    tool name but is not listed again, so a tool list never pays twice for
    one action (on a fresh store, ten aliases were about 8.5 KB of every
    MCP `tools/list`). MCP's `tools/list` and each agent turn read it
    afresh, and the page's WebMCP lists again when its replica's graph
    settles, since a guard may decide by graph data.
  - **Who the person is.** A request from the kb page in a browser is the
    person's; anything else (the CLI's relay, MCP, curl, another program)
    is a local program's. The request guard tells them apart the same way
    on every deployment (local TCP, TCP behind a proxy, a socket): it
    refuses another site's page by its `Origin` (below), so a request that
    carries an `Origin` it lets through is the UI's own page, on the page's
    wire (`PAGE_WIRE`), and one that carries none is a local program's
    (`HTTP_WIRE`, an agent's). A browser sends `Origin` on every
    WebSocket handshake and every `POST`. The page may narrow its action
    envelope to the `program` caller kind. When a relay changes identity,
    the server keeps the original caller as the ceiling. An action and its
    guards must admit both identities, including at commit and in nested
    calls. The relay carries no implicit person approval. Same-origin
    `GET`s carry no `Origin` and use the program's wire. **The trade-off,
    chosen plainly:** a local program can send the UI's `Origin` and pass
    as the page. That is accepted, because governance is not a security
    boundary here (Action registry → Current stance): who can reach the
    server at all is, by the tailnet's grants, the host's Unix accounts
    (`--socket`, mode 0600), and the guard's `Host` and `Origin` checks
    against other sites. On a host where another account can reach a TCP
    `kb ui`, that account can act as the page; a deployment that must keep
    it out listens on a socket.
    Who stands behind a request (`Person` in `@kb/contracts`) comes from
    the deployment's identity providers, plugins that contribute to
    `IdentityPoint` (`identity.providers`). A person is a stable
    principal: an `id`, the `provider` that named them, the `name` they go
    by, and, where the provider has them, their `login`, an `avatarUrl`
    and `claims`, what the provider vouches for beyond who they are (a
    tailnet's app capabilities). A provider answers about a request it can
    vouch for (who it is, at that provider) or must refuse (a credential
    that is not good here), and passes on any other. Every provider is
    asked: any refusal holds, so one listed earlier cannot admit what a
    later one keeps out, and otherwise the first to name someone holds
    (`identifyBy` in `app/server/src/auth.ts`). The host qualifies the answer: the provider is the contribution's id,
    and the person's id is that id and their login there
    (`tailscale:ana@example.com`), so no provider names another's people.
    A provider's refusal refuses the request. A deployment that loads no
    provider is the owner's alone, so its page is the server's owner, by
    the account that runs it (`local:<user>`). One that loads any is
    reached by several people, so a page none of them names is nobody's,
    on a program's wire, never the owner, and it does not start unless
    every provider it names loads. The person and the wire are
    apart: the wire is the surface's (the page's, or a program's), and the
    person is the request's, so a program a provider names someone behind
    calls for them on a program's wire. Which providers a deployment loads
    is its configuration, never a graph write: the composition root that
    starts the server names them (`identity` on `startUi`), and `kb ui`
    selects them with `--identity-config` (`docs/identity-providers.md`),
    or `--identity-header`, shorthand for one `header` provider. Hosted
    behind a proxy, at the end of [Action registry](#action-registry), is
    the recipe. A `/ws` connection is told who it is after `hello`
    (`{op: "person"}`), without the provider's `claims`, which stay on the
    server.
  - **What needs the person.** Decided per operation:
    - Reading (subscribe, watch, catch up, `GET /api/*`) and calling
      actions: every wire. Nothing asks or refuses a call for who makes it
      (Action registry → Current stance); the wire's actor is recorded.
    - Publishing a tab's screen and answering its commands (`screen`,
      `screen-ack`): every wire. A screen changes neither the graph nor
      the workspace, a command to it is one a person undoes with one
      gesture ([Screen state](#screen-state) → No approval), and a tab id
      already belongs to the connection that published it, so no
      connection takes over another's tab. The record names the person
      (`person`), and `ui.screen` lists their tabs before nobody's, so a
      command that names no tab goes to a page's tab, not to a screen a
      program made up.
    - Speaking on a plugin channel (`channel`): the page only. A channel's
      plugin acts for the person: the agent sidebar runs turns on their
      model, with their secrets, as their agent, and hands its asks to
      them. A program's connection is refused on the channel (`forbidden`,
      naming it).
  - **The tab session.** Each tab mints its own session id in the browser
    (`api/tab-session.ts` in the UI) and keeps it in the tab's
    sessionStorage, so a reload keeps it and another tab has its own. It is
    nothing the server issues, no URL carries it, and it proves nothing: it
    is the tab's name, stated in the envelope of every call the tab makes
    (and so recorded on each transaction it commits, `session` on the tail)
    and published as its screen's tab id, so an agent's screen command (`ui.screen`,
    `ui.navigate`, …) reaches the tab session it names. A duplicated tab
    starts with a copy of it; the server refuses the second publisher of a
    tab id (`screen-refused`), and that tab mints and keeps a fresh one.
    `kb ui` opens and prints the bare page URL.
  - **A call made in a tab session.** A call may name the tab session it
    is made in: `session` on its envelope (`ActionRequest`), beside
    `approved` and `script`. Because the session is a name, not a grant,
    every wire carries it. A call made inside another is made in the outer
    call's session (`callWithin`); a script's call is always made in its
    run's session. A screen command made in a session goes to that tab,
    so an agent working in the person's tab moves that tab, not whichever
    is most recently active (Screen state → Which tab a command goes to is
    the call's to say). Each surface says it its own way:
    - the page makes every call in its own tab session, on both lanes
      (`inTabSession`), so its WebMCP tools and the calls the agent
      sidebar's person approves do too;
    - kb's agent makes its tool calls in the tab session of the person who
      asked (the tab their connection publishes as);
    - `POST /api/action` and `kb action-invoke` take `session` on the
      envelope they decode;
    - an MCP `tools/call` names it under `_meta["kb/session"]`, MCP's own
      envelope, so the tool's arguments stay the action's input. A server
      started with `kb mcp --session follow` makes a call that names none
      in the person's most recently active tab, resolved per call (tab
      ids are minted in the browser and renewed, so a fixed id would go
      stale). That is the hands-on mode for an agent that has only MCP;
      without the flag, its calls are made in no session.

    The plan this follows is
    `docs/brainstorms/2026-10-22-kb-tab-sessions/README.md`.

  - **The caller's via.** A call may also state `via` on its envelope: the
    caller's own label for the work it belongs to (an agent's session, a
    job, a script run outside kb), at most `VIA_MAX` (256) characters. kb
    records it on the transaction the call commits (`via` on the tail) and
    never reads it: it is a name like `session`, granting and deciding
    nothing, so every wire carries it, and a call made inside another is
    made for the outer call's (`callWithin`; a script's always). A wire
    whose process is started for one caller states it for every call that
    names none (`SurfaceWire.via`): the CLI and `kb mcp` read `KB_VIA` from
    their environment (`viaOn`), so a harness that starts them can label
    every write an agent makes without the agent saying so. A caller asks
    which writes were its own with `graph.changes` (`viaPrefix`, which holds
    a label and its parts past a separator — `:`, `/`, `.` — so `job:a`
    holds `job:a:1` but not `job:ab`; `viaWithin`). It is **advisory**: any
    caller that can reach kb can state any via, so a reader treats a via as
    the caller's claim about whose work a write was, never as proof. It is
    not `session` — a tab is where a call acts, a via is whose work it is —
    and not `origin`, which names the producing client.
  - **A call that is repeated.** A caller that gets no answer cannot know
    whether its call ran. It may give a call an id of its own (`callId`, at
    most 64 characters) and send it again under that id. kb records the id
    on what the call commits, and on what the calls inside it commit,
    which carry it whatever id they name. A call whose id the store's tail
    already holds succeeded: it is answered so, with no output, and nothing
    runs (`isRepeat`, in the invoke core). The same is asked at the commit,
    on the state the commit lands on, so two sendings that run at the same
    time commit once. This holds across sessions and processes, since the
    tail is the store's: a server started since the first sending knows it
    too.
    - It reaches as far back as the tail does, which is a caller waiting
      for a server to come back, not an archive.
    - A call that committed nothing is run again, whether it failed or had
      nothing to write.
    - A call that commits more than once is known by its first commit. When
      the server dies between two of them, the repeat does not make the
      second.

    The page sends every write this way (DESIGN-UI.md → Replica sync → Push
    lane).

  - **What a call saw.** A write may be decided on a graph that has moved on
    by the time it lands: a tab's, made while kb was away. A call may say
    what its write takes the place of, as its caller saw it (`seen`, made
    by `seenOf` in `@kb/model`):
    - `texts`: each node it edits, with a digest of the text that had. A
      text written as the caller read it is an edit too.
    - `values`: each field it changes on a node that stays, with a digest of
      every value that held, none where it was empty. A node written again
      as it was says every field it has.
    - `gone`: each node it deletes, with a digest of its text and its
      values.

    The commit is refused whole, as a `conflict` that names the node, and
    the field when it is about one, when it would replace a text that is
    another one now, take away a value its field did not hold then, or
    delete a node that changed since or that the caller never saw, such as a
    row another writer added under a deleted one. A move into Trash loses
    nothing, so it is refused only where the caller said the node goes (`gone`):
    a row it drops for being empty is not put away with what another writer has
    put in it since. One the caller itself puts there goes there whatever became
    of what it was under, and is refused where Trash is off by now, since it
    would be deleted. It is judged on the state
    the write lands on (`persistPlannedEffect`), so a write racing it is
    judged too.
    - What the write does not take away does not count: a node's place, its
      children (each is a node of its own), a text it leaves, a value it
      leaves beside the one it adds or takes away, a row it would have
      deleted that is gone or was moved out.
    - A field the caller's own write did not change, and the action changes
      as it lands (an interceptor's doing), is not judged.
    - It is about the call's own write. A call made inside it is decided on
      the graph as it finds it, and carries none.
    - A call that says nothing is not judged: a command or an agent decides
      on the graph it reads as it runs. Only `node.purge` is refused without it
      ([Removal](#removal)). A text read before the call was made
      is said in the action's input
      ([Conditional text edits](#conditional-text-edits)).

    The page says it for every write it makes, from what its own commit
    edited and deleted (DESIGN-UI.md → Replica sync → Push lane).

  - **What a session fills.** A call made in a tab session may leave out
    an input that means "this": the node the person is focused on, the
    canvas they have open. The action says which, on its definition:
    `context`, each key of its input with the _context reference_ that
    fills it (`{ canvasId: "ext.canvas.open" }`).
    - **Only required inputs.** The registry refuses a `context` key the
      input schema does not require, as it refuses a broken batch: a
      family whose action declares one does not load, and core declaring
      one dies (`contextRefusal`, `unloadBrokenActions`). A key whose
      absence already means something (`node.add` without `parent` is a
      forest root) is therefore never filled, and every call that works
      without a session means the same with one.
    - **References are a family's.** A reference
      (`ContextReference`: a description and `resolve(pane)`) is what a
      pane holds under it, and the family that understands that pane
      resolves it. A declaration carries its family's references by full
      id (`ExtensionDeclaration.context`) and `declarationPlugin`
      contributes them to `ContextReferencePoint`, so both hosts resolve
      them alike. Core's are `focused` and `subject`, which every pane
      reports; the canvas family's are `ext.canvas.open`, the canvas a
      canvas pane shows, and `ext.canvas.selection`, its selected item
      ids. A selection is read as item ids only on a canvas pane.
    - **Who declares one.** `node.update` fills `id` from `focused`
      ("rename this"), and `graph.trace` fills `from` from it. The canvas
      verbs fill `canvasId` from `ext.canvas.open`, and those over items
      (`arrange`, `group`, `ungroup`) fill `ids` from
      `ext.canvas.selection`. `node.add`'s `parent` is optional, so it is
      never filled: an agent that means "here" passes it, read from the
      screen.
    - **The fill.** The invoke core fills before the interceptors
      (`fillFromSession`, `context-fill.ts`), so a listener, a guard, the
      input schema and a script's grant all see the input as it will run.
      It reads the session's tab through `Screens`, and only a person's
      tab: a nobody's is a screen any program may publish. It reads the
      tab's active pane, the one the person last worked in; a canvas open
      only in another pane is not open. A given input is never replaced,
      and a reference that reads nothing fills nothing: the schema then
      refuses the call, and the refusal names what to pass and what could
      have filled it. Only the outermost call is filled; a handler's own
      calls and a script's are made in the session but never change with
      where the person is looking.
    - **Filled once, in the browser.** The page's own calls fill from its
      live screen, not the copy the server holds: the screen plugin serves
      the tab's screen as the `Screens` its local calls read
      (`setLocalScreens`), under the id it publishes as. A local write that
      filled pushes the input as filled, so the server fills nothing and
      commits what the replica did, and the settled receipt carries the
      local receipt's `context`. A call the page sends straight to the
      server is filled there, from the server's copy.
    - **The receipt says what "this" was.** A succeeded receipt carries
      `context`, each filled key with the reference it was read from and
      its value. HTTP and `kb action-invoke --json` return it as part of
      the receipt; MCP and kb's agent add it as a second text block
      (`mcpToolResult`); WebMCP's tools resolve to it; the CLI prints it
      to stderr. `kb.manifest` lists each action's `context` with what
      each reference is on a pane, and every tool listing says it in the
      input's description (`toolInputSchema`). Where a surface's calls
      are made in a session — WebMCP's, the page's own, and
      `kb mcp --session follow`'s — the input is no longer required there;
      elsewhere it stays required.
  - **What binds a caller.** Nothing kb decides by actor binds anyone while
    policies are deferred. What does bind is who can reach `kb ui`'s HTTP
    and `/ws` at all, decided by the request guard, applied before `/ws`
    and every `/api/*` route. A request passes only when its `Host` names
    this server, which stops DNS rebinding. It must also carry no `Origin`
    (a local program) or the UI's own, which keeps other sites' pages out.
    A `POST /api/action` must also be `application/json`, so a page on
    another site cannot reach it at all. Nor does kb prove a gesture: the
    page's word that a person approved a call, or made it, is declared,
    not proven (`// GAP [[01M413SP3QSSQJMKKDK3W3J6G8]]` in `approval.ts`).
  - The browser's one invoke path takes the whole envelope, on the local
    replica and on the push lane. Its callers that set `approved` are the
    two places a person answers a call a guard asks about: the agent
    sidebar's approval card, which makes the call as the agent's with the
    person's answer (DESIGN-UI.md → Docks), and a code view's, for a call
    its script made ([Sandbox](#sandbox)). They show when a guard asks.
- **A batch is decided as what it batches.** An action whose every call is a
  batch of another action's calls declares the parts' ids (`batchOf` on its
  definition; `node.addTree` is a batch of `node.add`). A part's mode is stated once, on the part's own definition:
  the registry reads it from there (`batchPartsOf`), into the manifest
  entry and into what the invoke core decides. A part must be a registered
  action that is not itself a batch, so a batch is decided one level deep. A
  plugin that declares a batch breaking this is a plugin that cannot load:
  it is unloaded as a unit and reported where a failed load is
  (`kb ext list`). Core breaking it is a programming error
  (`unloadBrokenBatches`). A guard is matched to the batch as itself and
  as each part (Interception → Matching is indexed), so a guard on an
  action governs every batch of it, and the governance resolver decides
  each part with its own declared mode, the stricter decision holding.
- `ActionReceipt` = `succeeded | failed` discriminated union, typed failure codes, never throws across boundary.
- **One contract, every surface.** The CLI (`action-invoke`), MCP, HTTP,
  WebMCP and the sidebar agent each list the registry's action ids with
  their declared modes, from their own listing: `kb.manifest`, the MCP tool
  list's `_meta`, `GET /api/manifest`, the tools registered on the page's
  model context, and the tools a turn hands the agent's model, less what
  `listedOn` leaves out for its declared wire and actor. For the same call,
  each returns the invoke core's receipt for that call made by its actor,
  from the composition it reaches (a `kb ui` also reports the extensions it
  hosts, so its `kb.manifest` lists the agent), unless its wire cannot make the
  call at all, which only an action it leaves out may be (WebMCP cannot call
  a tool it never registered). Every surface holds every action to the
  commit's system-write rule; no call states who makes it, the wire does;
  and every surface writes an extension's setting on its node, and nothing
  else of that node (Extension families → configuration). These are
  properties of `surfaceContract` in `@kb/test-kit`
  (`surface-contract.ts`). They run over all surfaces at once, the map in
  `packages/app/cli/tests/surfaces.ts`, and a new surface joins that map.
  The suite runs in each governance mode over each way the root's `kb ui`
  listens, a TCP port and a Unix socket, so a surface that reaches the
  server through presence keeps every promise over either. Each of those
  cells (`SURFACE_CONTRACT_CELLS`) runs from a test file of its own, so a
  parallel run runs them side by side, and a test holds the files to the
  cells.
- `registryFor(root, nodeOf)` builds a handler table per kb root, of the
  families the store `nodeOf` reads has on (cached for the process);
  `invoke(ctx, invocation)` / `invokeReceiptEffect` dispatch through it.
- Dispatch prefers `effect` and composes it under `Effect.scoped` (finalizers / interrupt). Legacy Promise `handler`s (third-party `.kb/extensions`) are the only path lifted via `tryPromise`.
- Skipped from harman (YAGNI): profiles, pagination cursors, idempotency
  replay, A2A surfaces. Contracts leave room; Fiber interrupt covers cancellation for native handlers.

When a reverse proxy serves the UI, `kb ui --public-origin <http(s)-origin>`
declares its browser origin. The same guard derives the accepted Host authority
and Origin from that address, in production and development; local addresses
remain valid. The CLI accepts an origin URL with an optional trailing slash,
not credentials, a path, a query, or a fragment. Undeclared hosts and unrelated
browser origins remain forbidden.

The public origin is also kb's address: what a link that leaves the page
names, such as a synced calendar event's backlink, or the redirect URI an
OAuth client registers (the routines extension's `origin`). Without one it is
the listener's own address. A proxy may serve the same UI at more addresses
than one, such as a tailnet name and a local `https://kb.localhost`; each other
address is a `kb ui --alias-origin <http(s)-origin>` (repeatable, validated as
the public origin is). The guard admits an alias's Host and Origin as it does
the public origin's, matched exactly, scheme and port included; nothing else
of its name (another `*.localhost`, another port) is admitted. An alias is
never kb's address: links keep the public origin, so a page opened at an
alias works there, and only a step that leaves for that address on purpose,
such as the routines extension sending the person to Google to sign in, comes
back at the public origin, which its setup page says before it starts. An
alias needs no public origin; a socket still does, since its page is the
proxy's.

### Hosted behind a proxy

A hosted page works as a local one does: the
page is the person's by its `Origin` (Surfaces → Who the person is), with
nothing to open it by. A proxy that authenticates people can also tell
`kb ui` who each request is, through the providers its identity
configuration names (`kb ui --identity-config <file>`,
`docs/identity-providers.md`): `tailscale` believes Tailscale Serve's
identity headers, and `header` any proxy's one login header, which
`kb ui --identity-header <header>=<login>` (repeatable, one header) is
shorthand for. A request whose login is one of the provider's `people` is
theirs, under the provider's id for them; one whose login is anyone else is
refused; one that carries none is nobody's (`trustedHeaderProvider` in
`app/server/src/identity-providers.ts`).

A header is believed from whatever reaches the server, so it is sound
only where the proxy is the one way in, and `kb ui` loads a provider that
believes one (`TRUSTS_PROXY`) only with `--socket <path>` (`checkUiIdentity`
in `app/cli/src/commands/ui-options.ts`): the
server listens on a Unix socket instead of a TCP port, created with mode
0600 under a matching umask, so only its owner and root can connect
(`listen` in `@kb/listener`). A socket is reached through its
proxy, so it needs `--public-origin`, which is where its page is, and takes
no `--port` or `--dev`. The socket's path must be one no other account
can change. Its directory must already be canonical, its own `realpath`;
a path through a link is refused with the real path to use instead, since
a link could later point elsewhere while the server reports the path it
was given. Every directory from there up to `/`
must be a real directory, not a link, that no group or other can write.
The socket's own directory belongs to the server's user. A directory above
it belongs to that user or to root, and may be root's and sticky, as `/tmp`
is, since then no one else can rename what the user made in it. Then no
other account can put a link or a socket of its own at the path while the
server checks, binds or removes it. The socket is bound
at a private name beside the path and renamed into place, under
`<path>.lock` (flock(2)), so two starts never both win. A socket a stopped
server left behind, which refuses a connection, is replaced by that
rename. One anything accepts a connection on, a link, or a path that is not
a socket is refused. When the server stops, the socket is removed under
the lock, and only while the path still holds the socket this server made
(the same device and inode), never one a later start put there. The request guard admits
`Host: localhost`, as the proxy names a socket, and the public origin's
host; `http://localhost` is no origin of a socket's, since no browser loads
the page from it. A socket server is present as a TCP one is: `.kb/ui.json`
names its listener, the socket's absolute path and the public origin, and
the CLI and `kb mcp` reach it over the socket (`requestUi`), naming
`localhost` as the proxy does and sending no Origin, so the guard takes
them as a local program, on HTTP's wire, as on a port. So the screen
actions reach the person's tabs, and `kb open` and the locations list
answer the public origin, where the page is, once the server, asked
through the socket, says that origin is its own. Only a process of the
account that serves the socket can connect to it, so only that account's
CLI finds the server; another account's finds none, as it would find no
presence it cannot read.

The recipe behind Tailscale, on Linux, as a service account `kb` whose
systemd unit has `RuntimeDirectory=kb` and `RuntimeDirectoryMode=0700`. The
account is the store's only writer and owns `/srv/kb`; the people who use it
are the logins in `/etc/kb/identity.json`, and every write records which of
them made it (`KbTx.person`):

```json
{ "providers": [{ "kind": "tailscale", "people": ["ana@github", "bo@github"] }] }
```

```bash
kb ui --root /srv/kb --no-open --socket /run/kb/kb.sock \
  --public-origin https://kb.<tailnet>.ts.net \
  --identity-config /etc/kb/identity.json
sudo tailscale serve --service=svc:kb --https=443 unix:/run/kb/kb.sock
```

The `tailscale` provider (`app/server/src/identity-providers.ts`) reads
`Tailscale-User-Login`, `-Name` and `-Profile-Pic`, and
`Tailscale-App-Capabilities` into `claims` when `serve --accept-app-caps`
names capabilities; Tailscale Q-encodes a value that is not ASCII (RFC 2047),
and kb decodes it before it compares a login. A login that is not among
`people` is refused, page or program, never taken for the owner; `"*"`
admits every login the tailnet's grants let reach the Service, each as
themselves, and then those grants are the whole of who may write. A request
Funnel forwards from the internet (`Tailscale-Funnel-Request`) is refused. A
request with no login, which is the owner's CLI or `kb mcp` on the socket
or a tagged device through the Service, is nobody's: it runs on a program's
wire, with a local agent's power and recorded as one, never as a person's. Who
may reach the Service at all, a tagged device included, is the tailnet's
grants, not kb.

What Tailscale does, read at v1.104.1 (tailscale/tailscale):

- `serve` takes a `unix:<path>` target, for a Service as for the node
  (`cmd/tailscale/cli/serve_v2.go:143,155-156,1280,1289`;
  `ipn/serve.go:776-788`, Windows refused at `:782`). It came in with
  `f4d34f38` ("cmd/tailscale,ipn: add Unix socket support for serve"),
  released in v1.94.0; v1.98.9 restricted such targets to root (TS-2026-005),
  so use v1.100 or later. A path or socket target needs root or the
  operator (`ipn/localapi/serve.go:80-104`).
- `tailscaled`, as root, dials the socket (`ipn/ipnlocal/serve.go:883-902`,
  `:1020-1029`), so mode 0600 keeps every other account's process out
  without keeping the proxy out.
- Each proxied request has `Host` rewritten to `localhost` (the original is
  in `X-Forwarded-Host`) and gets the identity headers
  (`ipn/ipnlocal/serve.go:970-1003`). `addTailscaleIdentityHeaders`
  deletes any copy the client sent, then sets `Tailscale-User-Login` from
  the tailnet's WhoIs, and sets none for a tagged device or for Funnel
  (`:1098-1125`); those reach kb as nobody's, or refused for Funnel. It
  also deletes `Tailscale-App-Capabilities` and sets it only for the
  capabilities `--accept-app-caps` names (`:1144-1171`). A Service's HTTP endpoint
  reaches the same handler (`tcpHandlerForVIPService` →
  `tcpHandlerForServeTCP` → `serveWebHandler`, `:608-638,665`); its
  `--tcp`/`--tun` endpoints bypass the proxy and set no header.

What it does not cover: root on the host can connect to the socket and
claim to be anyone, as root can do anything there. A `/ws` connection is
identified once, at upgrade, so a person taken off `people` or the
tailnet, or whose app capabilities changed, keeps the person and claims
the socket opened with until it closes: the graph it is sent, and the
agent sidebar's tool calls made for them, follow the old answer, while
every new request is identified again. Restarting `kb ui` cuts every
socket. A request from an untagged device carries its owner's login, so a
person is whoever owns the devices that reach the Service as them. A Service is hosted by
tagged nodes, so a process on the host itself that goes through the
Service's address is a tagged device's and gets no header.

### Procedures

A **procedure** is an ordered list of steps that a person or an agent walks
through on any surface: a wizard page, `kb procedure`, MCP. It is data over
actions, contributed to `ProcedurePoint` (`kb.procedures`, keyed):

- **A step offers actions.** With one, doing the step runs it. With several,
  the step is a **decision** (keep or roll back): the caller names the
  action it means, and nothing takes it for a person.
- **A step's done-ness is read, never recorded.** Each step names a `check`,
  a read action whose output's `done` answers whether it is done. The answer
  comes from the store, or from what the store's machine holds, such as a
  backup. There is no progress state to drift, so a procedure resumes
  wherever it was left, on whichever surface. A check may also name the
  step action it **recommends** and give **notes** to show beside the step
  (roll back, listing what a migration's verify found). A recommendation
  that names none of the step's actions is dropped, and none is ever taken
  for the person.
- **Order is one rule** (`walkedSteps`): a step counts as done when its own
  check says so **or a later step's does**. Steps are walked in order, so a
  later step done means this one was passed, whatever its check reads now
  (a migration's backup step stays behind it after the apply changes the
  store). The **current** step is the first one not done.
- **A step may show the changes it is about.** A step may name a
  `changes` call: a read action whose output is a **plan reading**
  (`PlanReadingSchema`, [Plugin data migrations](#plugin-data-migrations)),
  what a write the step leads to would do, node by node. A migration's
  preview and apply steps name `migration.plan`. `procedure.status`
  passes the call through and never runs it, so reading a status costs no
  plan. A surface reads it for one step, the first not done that names it,
  so the person sees the changes before reaching the step and before
  running it.

The core actions are `procedure.list` and `procedure.status` (read), and
`procedure.step {procedure, step, action?}`. `procedure.step` refuses any
step but the current one. It then invokes the step's action through the
invoke core (`CoreInvoke`) as its own caller, so that action is decided as
it would be on its own. An action needing approval needs it on the call
that walks it: `callWithin` lends the nested call only its caller's
approval. MCP, which carries no approval, is refused there as it is anywhere.

The browser route `/procedure/<id>` is the same walker: it reads
`procedure.status`, offers only the current step’s actions, shows recommendations
and notes without choosing for the person, and invokes `procedure.step` through
the page’s normal approval path. It draws the `changes` of the first step
not done that names them, in that step's card
([DESIGN-UI → Procedure page](DESIGN-UI.md#procedure-page)). It shows the nested action receipt’s result or
failure, and never automatically repeats a step whose check did not advance.

`kb procedure [id]` lists the procedures or shows one's status.
`--run` walks a procedure from its current step, asking before each step;
`--yes` skips that question but not an approval. `--run` stops at a
decision, so `--yes` never takes one. Before it asks to run a step that
names `changes`, it prints that reading, capped as `--plan` caps it.
`--action <id>` is the person's decision at the current step. `procedure-contract.test.ts` proves this
through the invoke core. The routines Google setup wizard predates the
primitive and keeps its own walker for now (`#gap`
01M74NN86YC7HP65R2JVYMM27F).

### Plugin data migrations

A family migrates the data it owns, meaning the values on a person's nodes,
with a **migration**: a script it ships and declares on its declaration
(`migrations: [{ id, title, run, check? }]`, `ExtensionMigration`). Seeds
and their retirement table still cover the family's own system nodes; a
migration is for what a person wrote.

- **The script plans and never writes.** `run(graph)` returns the
  transaction that moves the data, `{upserts, deletes}`. `graph` holds the
  nodes, `nodeOf`, and the instant `at` to stamp writes with. It is pure,
  and idempotent: on a migrated graph it plans nothing, which is how kb knows
  a migration has nothing to do. The script is the family's own code, so it
  runs under the trust its family already has: kb's build, or a repository
  extension a person trusted, whose module imports it (by convention from
  `./migrations/<name>.ts`). `check(graph)` names, one line each, what is
  wrong with a migrated graph.
- **kb applies only what it previewed.** kb holds every plan to the node
  shape. It drops writes that change nothing, and refuses a write to the
  migrations' own ledger. A plan's digest covers exactly what it writes.
  Applying it plans again at the instant the preview recorded and refuses a
  different digest, so the transaction that lands is the one a person saw.
  It lands as one transaction with the record's update, so every surface
  sees before or after and never between.
- **Running one is a procedure** ([Procedures](#procedures)).
  `declarationPlugin` contributes each migration to `MigrationPoint`
  (`kb.migrations`) as `<family>.<id>`, and contributes the procedure
  `migration.<family>.<id>` (`migrationProcedure`), whose five steps are
  core actions:
  1. **Back up** (`store.backup`).
  2. **Preview** (`migration.preview`). It needs a backup of the store as it
     is now, and records the plan's digest, its instant and that backup.
  3. **Apply** (`migration.apply`, approval required).
  4. **Verify** (`migration.verify`). It runs the family's check, and also
     checks that planning the migration again writes nothing.
  5. **Keep or roll back**, a decision taken after a **trial** of living
     with the result. **Keep** (`migration.keep`) makes it final.
     **Roll back** (`migration.rollback`, approval required) is
     `store.restore` of the backup from step 1, after which the migration is
     offered again.

  Every step's done-ness is `migration.progress`, read from the record and
  the machine's backups. The preview and apply steps show the plan
  (`changes`: `migration.plan`).

- **A plan is read node by node, and exactly.** `migration.plan` and
  `migration.preview` answer one **plan reading** (`PlanReadingSchema`):
  how many nodes the plan creates, changes and deletes, and each write
  (`writes`, all of them unless the call gives a `limit`, with `more`
  counting the rest). A write is its node's id, its **name** (the plain
  display text, `nodeName`, as the node will read, or as it read for a
  delete), what it does (create, change, delete), and its **parts**: the
  text, each field whose values differ, and the children, each with its
  label and its values before and after (none on the side where it has
  none). A value is the value the store holds, typed and by id
  (`PropValue`: the text is a `str`, a child a `ref`), and a reference
  carries its target's name beside its id. A field or a target with no node
  in the store is named by its id, never by the word "deleted", which would
  not say which one the plan is about. A reading never reduces a value
  to words, so two values that read alike (two nodes named Alex, the number
  3 and the text "3") stay two values for an agent as for a person. The
  node's timestamps are bookkeeping and are not parts. The reading is `@kb/model`'s `writeChange` over a `NodeWrite`, so
  every surface reads the same write; none builds a second diff.
- **A change is drawn so every difference shows.** `partDiff` reads a
  part as what it keeps, removes and adds. One text on each side is diffed
  by character, its shared runs cut around the change; any other part is
  diffed value by value in order, the values joined by `, `. A value reads
  as its words (a reference its target's name, an empty text `""`), and
  where two different values in the part read alike, each says what tells
  it apart: a reference its id, any other value its kind. So a reference
  moved between two nodes of one name, or children of one name reordered,
  still shows what moved. `visibleText` draws a line break as `⏎`, a tab as `⇥`, and,
  in what is removed or added, a space as `·`, so a change that is only
  whitespace still shows. The CLI marks what changes `[-removed-]`
  and `{+added+}`; the page marks it with colour and a strike, and names
  it for a screen reader.
- **A failed verify is never left silently applied.** When verify finds
  problems, the migration is recorded `failed` and the procedure stops at the
  decision. The decision's check recommends roll back and lists the problems
  (a step check's `recommended` and `notes`). Whatever verify found, the
  choice states what rolling back costs. It names the backup it restores and
  how many nodes changed since the migration, which roll back undoes too. It
  also names the backup that keeps those edits: the current one, or the one
  `store.restore` takes first, which `migration.rollback` returns with the
  count (`undone`). A loss is never silent. A person may still keep it,
  with the problems on its record. `--yes` and any other walk in order stop
  before the decision, so nothing keeps a migration for a person.
- **The record is a node.** Each migration has one record, tagged
  `migration`, under the Migrations list (`sys.migrations`, core's, under its
  own node), at `sys.migration.<family>.<id>`. It holds the migration's id,
  its **state** (an option set: previewed, applied, verified, failed, kept,
  rolled back), the plan digest and its instant, the backup taken before it,
  and the problems verify found. Only kb's `migration.*` actions write it
  (`systemWrites: "system"`), and a script never sees it. Until the
  migration is kept or rolled back, the record **pins** its backup
  (`backup pin`, [Backups](#backups)), so retention cannot remove what a roll
  back needs. To planning, a rolled-back record counts as never run, so
  the migration is pending again whenever it would change something. So
  does a store opened from a backup taken before the migration. The list
  (`migration.list`) still reports a rolled-back migration's state as
  _rolled back_, so every surface can say why it is offered again; its
  state is null only when it was never run.

**Core's own migration** is `core.trim-trailing-breaks`, "Trim stray
trailing line breaks". Until kb read a `<br>` that ends node text as
nothing ([DESIGN-UI → Outline editor](DESIGN-UI.md#outline-editor-i1), "Node text is one surface"),
and until a paste dropped the break a copied line carries
([DESIGN-UI → Paste and drop](DESIGN-UI.md#paste-and-drop)), the editor
stored line breaks nobody typed at the end of a node's text, and each
drew an empty last line. The migration takes every line break off the end
of every node's text. Inner line breaks stay, and a text that is only line
breaks becomes empty. Its check names any node whose text still ends in
one. It rewrites what a person's node holds, which a migration otherwise
leaves alone ([Data-plane freedom](CLAUDE.md#data-plane-freedom)), because
the editor wrote those breaks, not the person. Before anything is
applied, its preview shows each node it changes and the break that
comes off it (`⏎`), as `kb migrate core.trim-trailing-breaks --plan`
does. A store with no such text plans
nothing, so the migration is not pending there.

**Routines' migration** is `routines.repeat-type`, "Read an event's repeat
in words". The family declares a type for a series' rule,
`routines.repeat`, stored as text ([Field types](#field-types)), and its
seed names it on the repeat field. A store seeded before has that field
typed text, which the seed never rewrites, so the migration gives the field
the type. The values stay the rules they are, and a store whose field has
the type already plans nothing.

The surfaces are `kb migrate`, which lists the migrations with their
states and whether each is pending, and `kb migrate <id>`, which walks
one. The page lists the same `migration.list` in Settings → Extensions →
Migrations and says in the header when any is pending; each opens its
procedure page ([DESIGN-UI → Settings](DESIGN-UI.md#settings)). `--status` shows where a migration
stands and `--plan` shows what it would write: the counts, then each
write and its parts, the first 20 unless `--all`. `--keep` and `--rollback`
take the decision, and `--yes` runs every step but that decision. MCP and
agents call the same actions, and the steps that need approval are refused
there as anywhere a call carries none.
`migration-contract.test.ts` proves the contract over every store backend.
A roll back restores the whole store, so edits made during the trial survive
only in the backup the restore takes first (`#gap`
01M74SGAXQNMA8CME3GEG09EVF).

### Core boundary & extensions

Core ships mechanism only: store (JSONL), datalog, the action
registry, subscription hub, render backbone (docs views, template resolution,
`renderView`), and the CLI/MCP/UI surfaces. Policy — what markdown to write
where, how rows become markdown, repo-specific output of any kind — lives in
**extensions**:

- **A repository extension is a family, from another source.** A bundled
  family is a declaration and the plugin each host loads for it, from the
  build ([Extension families](#extension-families)); a repository extension
  is the same two from trusted bytes in the root, and may declare and
  contribute whatever a bundled family may, through the keys `kb-ext-sdk`
  exports (a point it has no key for, it cannot reach). Its module,
  `.kb/extensions/<name>.ts`, exports its `declaration`
  (`defineExtension({name, label, optional?, seed?, views?, …})`, the
  contracts' `ExtensionDeclaration`, whose name must be its file's) and
  default-exports its server entry, a plugin (`definePlugin`) named by that
  declaration, which provides and injects services, mints points,
  contributes to any point and loads children. A module with no default
  export is a family with no server-only package: its entry is its
  declaration's plugin (`declarationPlugin`). What it imports from kb is
  the host's own objects (`kb-ext-sdk`, `EXTENSION_SDK` in
  `@kb/contracts`: the plugin model, the points and keys, `Effect` and
  `Schema`, and `currentPerson`, who the call its code runs in is made
  for), since the kernel compares keys by identity. Its code reads the
  person read-only, wherever it runs: an action's `effect` through
  `currentPerson()`, a guard through `call.invocation.person`, a reaction
  through `change.tx.person` (Action registry → A call is made for a
  person). The module is
  decoded once (`decodeExtensionModule`, `@kb/ext-sdk`), its entry paired
  with its declaration by the one rule a bundled family's is
  (`serverEntriesFor`), and its seed's nodes are checked as a store's are.
  Its declared options are checked too: each is named in its own
  namespace (`<name>.<local id>`), and each knob schema is one
  `knobSchemaError` accepts, so a repository extension can neither answer
  to another family's option nor seed a malformed knob field.
  So `rootFamilies` (`app/runtime`) lists the bundled families, then each
  repository extension, and the registry switches, loads and reports them
  all by the one rule. No plugin takes over what another holds: a service
  it provides that is held already is a `service-conflict`, and a
  contribution whose id is held a `contribution-conflict`, so the plugin is
  refused as a unit. DeepSeek Harness's Cordis holds the same rule (a
  second `provide` of a name in one scope throws, and `set` from another
  fiber throws: `vendor/cordis/src/reflect.ts` at `dsh-v0.2.1-rc.2`), and
  kb extends a service the same three ways it does. **Another
  implementation is another provider, chosen by configuration**: the one a
  deployment loads is the one that holds the service, so consumers never
  change (the identity providers, [Action registry](#action-registry) →
  Who the person is). **Interception is a point**: plugins contribute to
  it and the host combines the contributions, rather than one wrapping
  another's service (identity, and the guard and interceptor points). **Isolation**,
  a sub-scope with its own implementation of a name, kb does not have; it
  is a later design if something needs it.
- Discovery reads an ordered list of extension folders, each with a directory
  and origin, nearest first. A nearer server entry reserves its name before
  bundling and trust; farther entries with the same name are reported as
  shadowed, including when the nearer entry is untrusted or broken. Failures
  name their folder and origin. A folder also declares whether resolution is
  contained: contained folders reject any bundle input outside their real
  directory, checked from Bun's input inventory. The root supplies its own
  `.kb/extensions/` folder with ordinary package and link resolution.
- **Installed extension state.** `ExtensionStorage` owns one lock schema in
  three scopes: `.kb/extensions.lock.json` (store, default),
  `<data>/extensions/local/<sha256(realpath root)>.json` (local), and
  `<data>/extensions/lock.json` (user). The local record includes its canonical
  `root`; a record that does not match its key is ignored, and a moved root starts
  empty. Repository `.kb/extensions.local.json` is never read or migrated; the
  catalog reports it once as ignored, and selections are re-added with `--scope local`. Discovery order is own, local links/installs, store links/installs,
  user links/installs. Store links are relative and must resolve inside their
  repository, including through symlinks; only local/user links may reach
  siblings or outside paths. The lock reader returns valid links and a failure for each rejected link, so one bad link never hides other links, installs or marketplaces in that lock. Writers validate the complete proposed lock before replacing it. Locks record original sources and full pinned commits
  with file-set hashes. `ExtensionStorage.mutate` gives one cross-process
  mutation capability for publishing source trees and changing scope locks,
  held through the lock write so another mutation cannot collect a newly
  published tree before it is selected. Fetching happens before the mutation;
  publication rechecks its source-selection snapshot and refuses a conflict.
  Reads never acquire or write the mutation lock.
  `ExtensionStorage.changes(root)` announces its armed state, then changes to
  the three effective locks from any process, including locks created after
  subscription. It shares `STORE_CHANGES_POLL` with the store change contract,
  never creates directories/files, and does not watch linked folders. The
  shared trust ledger has the same read-only change capability. Every call,
  on every surface, runs on what the disk and the store say at that call
  ("What a call reads again", below), so all of them notice another process's
  selection. A server also follows changes
  proactively, reconciles its trusted schema and
  registry from one family snapshot, and announces that its manifest changed; old registries retire
  only after their in-flight calls settle. Pages read the manifest again when
  a connection or that notification names another one than they hold
  ([Delivery](DESIGN-UI.md#delivery)), then converge their plugin families.
  Only the latest requested catalog may replace the current one. Install and
  update receipts report the live reload policy (`EXTENSION_RELOAD`).
  Trees live at `<data>/extensions/store/<hash-first-32>-<name>`, copied into
  private temporary directories using exclusive regular-file writes, made
  read-only and renamed into place. A version-1 pin index reuses verified trees without
  a second download. A tree is loaded only whole, checked against its
  file-set hash; missing/tampered trees are refused and a source-less install
  repairs them from their pins.
  `extension.install` resolves/fetches, stores, compiles without importing,
  refuses bundled names and escaping/unresolved imports, then writes its lock.
  It never trusts. One root owns its lock-selection snapshot and compiled file
  readings, which are invalidated together; immutable imports stay keyed by digest.
  Admission imports only own code; it checks lock
  schemas, bundled names, store-relative links and present tree integrity
  without fetching, importing or executing installed/linked code.
- **What a call reads again.** A call takes the registry its root has at that
  moment, so a trust withdrawn, a lock changed, an extension switched off or
  an installed tree edited, by any process, holds from the next call on. A
  call that is running finishes on the registry it took, and one that was
  replaced is released once the last such call has settled.
  - **Asked every time.** The three locks, the trust record and each selected
    tree are asked after on every call, by where they stand: the inode, the
    size and the two times of each file (`file-state.ts` in
    `@kb/workspace-fs`). What was read of a file is used again only while it
    stands where it did, and never within two seconds of its last change, as
    a clock too coarse could give the next change the same time. The switches
    and settings are the session's own nodes.
  - **Kept for the session.** The services no registry decides (the workspace
    ports, the store, the graph, the other roots) are made once a session and
    data directory. They hold nothing that is released: what one opens for a
    call belongs to the scope that asked for it (`kbRuntimeLayer`).
  - **Only kept.** Dropping any of it changes no answer.
- **Watching the root's own extensions.** A lock moves when a selection does,
  so the readings above follow every installed and linked extension. The
  root's own `.kb/extensions/` has no lock: its files are read once per root
  reading, and an edit to one is seen when something else invalidates that
  reading, or at the next start. A `kb ui` server can also watch the folder.
  It watches while `kb ui --watch-extensions` asked it to, or while core's
  setting `sys.f.extensions.watch` (a checkbox, `extensionsWatched` in
  `@kb/server`) is on, so a person can leave it on. The flag is per run and
  the setting is the store's, committed with it.
  - **What watching does.** `ownExtensionEdits` (`app/server`) watches the
    folder and every folder under it, creating it when it is initially missing.
    Its parent-directory signal follows removal and recreation, replacing the
    scoped recursive watch when the directory identity changes. Disabling
    watching or stopping the server closes both watches. After
    each burst of edits it drops the root's reading, and the server's follower
    then announces a changed manifest, as it does for a lock.
  - **Trust is not skipped.** Saving a file gives its closure a new digest, so
    the extension is untrusted until a person trusts it again, and the page
    shows it refused with that digest. No flag, setting or agent path imports
    unreviewed bytes.
  - **Module instances accumulate.** A module cannot be un-imported, so each
    trusted save leaves the previous instance in the process until it
    restarts. That is why watching is opt-in, for a person developing an
    extension, and not the default.
  - **The page is told.** The server says whether it watches, and which
    folder, in an `extension-watch` message: once when a connection is
    greeted, and again whenever that changes. The page shows the note
    (DESIGN-UI.md → Panes and layouts).
- **Pinned extension sources.** `SourceReader` (`@kb/extension-source`) resolves
  GitHub sources to full 40-hex commits and reads regular files from that pin.
  The reader returns a checked, sorted file set independent of product
  layouts; `extensionTree` derives an extension projection from those bytes.
  Paths are bounded by `SOURCE_LIMITS` in the source grammar (bytes, segment
  bytes and depth), before prefix/collision validation or local copying.
  A pasted GitHub tree URL normalizes to the same source. Abbreviated commit
  ids are refused. The git and memory adapters keep one shared contract.
  Git reads objects in a scratch bare repository, never a checkout or archive.
  Every pin must be a commit reachable from the named repository's own branch
  or tag; an object merely served through a fork network is refused. Metadata
  fetches request blobless filtering. Paths, modes and counts are checked before fetching
  only the selected blobs, whose combined bytes remain bounded; one batch
  reader consumes them. Child git processes have file/output budgets and a
  deadline, and cannot prompt or fetch objects implicitly. A non-tip ancestry
  proof that exceeds its 32 MiB metadata budget is refused with a suggestion to
  pin a branch or tag tip. All commands, including ref discovery, run in a private
  bare repository and never read the caller root's git configuration.
  All selected paths must be relative, free of traversal and unique under
  NFC/case folding; symlinks and submodules are refused. Limits are 512 files
  and 8 MiB. Exactly one top-level server entry determines the name; only its
  page half, helper subtree, README and licenses are retained. Other files
  are reported as ignored. The `kb.source/1` digest frames each sorted path,
  mode and byte sequence; it hashes files, never transport bytes. Source
  transport disables hooks and restricts protocols; it never installs packages.
- **Explicit lifecycle actions.** `extension.outdated` resolves original sources
  without changing cache, locks or trust; `extension.update` stages checked new
  bytes and rewrites the selected lock. With no name it updates every entry in
  the scopes in effect; an explicit scope restricts it. An update retains the
  last approved source as `previous` while its replacement is untrusted. Discovery
  reports the candidate and the running digest in one row, and continues to run
  only the previously approved closure until the replacement is approved. Both
  sources stay referenced for collection. Reverting the lock restores that pin.
  `extension.link`/`unlink` edit the same locks: local/user links may reach outside
  the root; store links must resolve inside it. Linking discloses that shared
  trust enables code already approved in another store.
- **Collection is explicit and serialized with installation.** `extension.gc`
  reads the user lock, store locks for the current root, home and registered
  locations, and every valid private local lock whose recorded root exists,
  whether registered or not. That snapshot is read without composing families or
  seeding stores; unreadable lock schemas stop collection. It retains candidate,
  previous and marketplace file sets. Under the same cross-process
  mutation lock it first retires this machine's unreferenced provenance trust,
  then sweeps unreferenced cache trees, pin indexes and abandoned publication
  stages. Its output lists every approval record retired. It lists orphaned local
  locks whose roots no longer resolve to their recorded canonical identity,
  leaving those records for the person to review. Records without provenance and other machines' records stay. Source
  symlinks are never followed during collection. Nodes are never removed.
- **Marketplaces are pinned source projections.** A strict version-1
  `kb-marketplace.json` has one name per entry; only this regular file is fetched,
  so neighboring extensions do not consume the index budget. A marketplace name
  bound to different repository/path identities across scopes is ambiguous and
  refused. Adding a different identity over a name in one scope requires explicit
  `replace`. It is cached through the same
  source/cache contract as extensions. Relative entries resolve inside the
  index directory at its commit; external GitHub entries must name full commits.
  Locked indexes are read offline for listing and installation by name. Bare
  names offered by multiple indexes are refused with qualified alternatives.
  Installing a name writes its index pin beside its canonical `name@index`
  source. Updates refresh that index from its original source before resolving
  the entry. Adding, updating and removing indexes are explicit actions; nothing
  grants trust or executes install scripts.
- **kb ships its own marketplace.** `popemkt/kb-extensions`, named `kb`,
  is a marketplace selection kb's build carries (`BUNDLED_MARKETPLACES` in
  `@kb/bundled`, beside `BUNDLED_FAMILIES`), with the exact
  `kb-marketplace.json` bytes it pins. It is the lowest layer under the
  three scopes, `bundled`, read by the same selection reader: listing,
  install by name, update and the ambiguity rule treat it as any selected
  index, and a scope that selects the same repository and path under its
  name overrides it. Every store can browse it with nothing fetched and
  nothing written. A listing names each index's origin (a scope, or
  `bundled`), which is where it comes from, not where a write goes.
  - _Its pin_ moves with each kb release: `bin/refresh-kb-marketplace` reads
    the index at a commit and writes the bytes and pin it ships, and a test
    holds the bytes to the pin's file-set hash. `kb ext marketplace update
kb` pins a newer index in a scope (store by default) the way `add` does,
    which then overrides the bundled one there until removed.
  - _Installing_ from it is the first write and is otherwise the same:
    fetch the entry's commit, select it in the chosen scope, trust nothing.
    The index pin is not copied into the scope's lock, as an added
    index's is: every kb that reads the lock ships this index, so the lock
    would only freeze the catalog the person browses at the install's pin.
    The extension's own pin is self-contained, so restoring it needs no
    index.
  - _It cannot be removed_ or hidden: browsing it does nothing, and a lock
    field to hide it would make an older kb refuse the lock.
    `kb ext marketplace remove kb` removes only a scope's own override, and
    says that the bundled one remains.
  - _Samples_ that prove a contract live in a second index of the same
    repository, `kb-samples` (`github:popemkt/kb-extensions/samples`),
    which a person adds when they want it.
- **Review is part of the extension catalog.** Discovery reserves each selected name
  before reading bytes, including missing installed trees. The catalog reports
  visible and shadowed entries without importing them: origin and scope, original
  source and pin, file-set hash, closure digest, trust, and the bundler's file/size,
  host-module and builtin inventory for both halves. Hidden entries never load.
  `extension.diff` compares the locked source with this machine's latest trusted
  provenance for that name, entirely offline. `kb ext trust` prints that review
  and invokes the ordinary required-approval `sandbox.trust`; installed provenance
  is derived from that catalog's digest and selected file set; an explicit review
  identity must still match when approval arrives.
- **Repository extensions** run as owner code, on the server and in the
  page, like a DeepSeek Harness plugin, so a root's extension runs only once
  a person has trusted it on this machine. What a person trusts is its
  **closure**: each half (the server entry `<name>.ts`, and the page entry
  `<name>.page.tsx` when it has one) bundled from its files into one module
  by Bun's own bundler (`extensionClosure`, `app/runtime`), and its
  manifest, `<name>.manifest.json` when it keeps one. The manifest is data:
  kb reads and validates it without running anything, so its row shows what
  the extension says about itself before anyone trusts it; a manifest that
  does not parse, or whose page tier contradicts whether the extension ships
  a page half, refuses the extension, and one with no `<name>.ts` beside it
  is a failure. Its bytes are part of the closure, so an edited manifest is
  new code to trust. A repository declaration that says these things in
  code (`description`, `manifest`) is refused, so the file is their one
  home; an install carries it from the source with the code. The compiler
  disables Bun macros before any module is parsed, for own and installed
  folders alike: closure compilation never executes source code. So every file it
  loads at any depth is inlined, however it is reached: a relative import, a
  literal `require` or `import()`, a tsconfig path or a package import the
  root configures, a package in the root's `node_modules` or outside the
  root, a link to a helper, or the extension itself a link. What it imports
  from kb is not inlined but read from the host at run time (`HOST_MODULES`,
  `@kb/contracts`: `kb-ext-sdk`, `zod`, and in the page `kb-ext-sdk/page`,
  which is `PAGE_EXTENSION_SDK` assembled by `@kb/ui`, and React), so it holds
  the host's one copy, through the one global each host installs its modules under
  (`installHostModules`). The bundle carries no comment and no whitespace,
  so the closure is its files and nothing of where the process runs. Its
  digest is `extensionDigest` (`@kb/sandbox`, both halves in a format of
  its own), and trust is the user's code trust, the one record sandboxed
  code is trusted in (`CodeTrust`; [Sandbox](#sandbox) →
  Trust), granted by the same gesture, `sandbox.trust`. An untrusted
  extension is skipped and reported with its digest; an edit to any file of
  its closure, either half, is new code, untrusted until trusted again. So
  whoever opens a root someone else wrote (a clone, a location an agent
  asked to open) runs none of its code before they have read it, and an
  untrusted extension's declaration is neither seeded nor loaded. Its own
  node, `sys.extension.<name>`, named by the name it is selected under and
  holding nothing, is seeded all the same, as for every extension the root
  selects (one failing to load too): the switch is a setting of that node,
  so `extension.switch` turns an extension off before anyone has trusted it,
  and the off holds once it is trusted. Trusted later, its declaration seeds
  the rest; the node keeps its text, as the seed never rewrites a seeded
  node's text, so a surface names an extension by its row's label.
  - **Approved means owner code.** The digest guarantees that the static
    closure kb imports is exactly the approved bytes: no static import it
    does not hash, no file read again between the check and the import (the
    server imports its closure's server half from those bytes themselves, a
    `data:` module, never from disk), and no link or path alias reaching
    past what was hashed. It cannot stop approved code from loading more at
    run time, and does not try: a person reviewing the closure reads that
    code, which runs with the owner's power on the server and with the
    page's in the page. What it reaches by reflection (`globalThis[name]`,
    `[].constructor.constructor`), a process it starts, or a file it reads
    and acts on, is not caught, by design. The guards still decide every
    invocation of every action, whoever contributed it (Action registry →
    Interception). Sandboxed code (code views, snapshots, scripts) is
    unchanged: it runs in QuickJS or a Worker under its grant
    ([Sandbox](#sandbox)).
  - **Trust is read on every load.** `rootFamilies` bundles a root's
    closures once and reads which of them are trusted each time it is
    asked, importing only those, so `sandbox.trust` and `sandbox.untrust`
    take effect in the running process: an untrusted family is not in the
    next registry, as a family switched off is not, and a newly trusted
    one's declaration seeds the store opened after. The `kb ui` server
    serves a page half at the path its closure's digest addresses
    (`extensionPagePath`), which the extension's manifest row names
    (`page`), only while its family is trusted and on, read again on every
    request; as a script for this origin alone, kept for good since its
    path names its bytes. The page imports it there (DESIGN-UI.md →
    Extension UI halves).
  - **A text check guards against mistakes**, read over the bundled output
    before any of it runs. An import left for the host that is not a
    builtin (in the page, none is left), or is one that loads code
    (`module`, `vm`, `worker_threads`), is refused, and so is an import that
    does not resolve, which does not bundle (a query Bun reads past its
    runtime hooks, `./x.ts?a:b`, is one). Then, as plain text with no
    tokenizer (`LOADS_CODE`), every name of a way to load code at run time
    is refused: `import(` followed by anything but one string literal,
    `eval`, `Function`, `getBuiltinModule`, `createRequire`, `Worker`,
    `import.meta.require` and `import.meta.resolve` (what a `require` the
    bundler does not follow becomes, a builtin's among them, so a builtin
    needs `import`), `bun:ffi`, `bun:jsc`, and a timer given a string. An
    import names a file, so one with a query (`./a.ts?x`) is refused too. It
    over-approximates: a match in a string or a comment is refused too,
    which an author fixes by rewording. It is not containment (above).
    `extension-trust.test.ts` pins each route: in the closure, or refused.
  - **The host and the bundler are outside the digest.** What an extension
    imports from `HOST_MODULES` is the host's at run time, and its closure
    is Bun's output, so a kb upgrade can change what approved code does,
    and a Bun upgrade that prints a bundle differently changes its digest,
    which leaves it untrusted until it is trusted again.
  - **A switch does not stop module code.** Importing a trusted closure
    runs its module's top level, whether its family is switched on or off;
    the switch decides whether its plugin is loaded, as it does for a
    bundled family, whose module kb imports at start. Switching a family
    off or untrusting it releases its plugin's effects (a root has one
    registry at a time, and the one replaced is shut down, every plugin's
    scope closed, once the calls running on it have settled), but a module
    cannot be un-imported: its top level's effects, and the module, stay
    until the process restarts. GAP [[01M7WXS4712B6AC2Q6TE43T7CA]]
  - **A family's channels are its host's.** `kb.ui.channels` accepts only
    the server kernel. A registry contribution is refused with `wrong-kernel`.
    GAP [[01M579MHGHVT2FNGJJRK81J9GY]]
- **Everything loads as a plugin into one kernel** (`@kb/plugin`,
  `packages/domain/plugin`, `scope:shared`; the model is DeepSeek Harness's
  Cordis). A plugin is `{ name, namespace?, inject?, uses?, apply(ctx) }`; through
  `ctx` it provides and injects typed services, contributes to typed points,
  and loads children. Everything it registers hangs off its Effect `Scope`,
  so unload closes the scope; a plugin waits as `pending` until what it
  requires exists, and returns to pending when a provider or declarer leaves. A failing
  `apply` is atomic: nothing it registered survives. One that throws, or
  returns something other than an Effect, has failed too, and a plugin that
  injects something other than keys is not loaded; neither stops the host.
- **The kernel has no events.** A change to its plugins, services or
  contributions is observed one way: `subscribe` and `version`, read
  against `plugins()` and the points, which is how the page renders and how
  `kb ui` reports. Cordis's `on`/`emit` was carried over and never had a
  caller outside the kernel's own tests, so it was deleted rather than kept
  as a second notification path. A typed event key comes back with its
  first consumer, emitted by the kernel, not added beside `subscribe`.
  Each call that changes the kernel is one move, however many plugins it
  loads: subscribers are told once, when it ends, and see the kernel as it
  settled. So converging on a set of plugins (`Kernel.sync`) reads the page
  once and not once per plugin. What a subscriber throws is logged, and
  fails neither the move nor another subscriber.
- Actions and templates are two points of that kernel, `ActionPoint` and
  `TemplatePoint` in `@kb/contracts`. Core's actions are a plugin in the root
  namespace (bare ids like `node.add`). The kernel qualifies each action
  and template with its plugin's namespace, normally `ext.<name>`
  (`extensionNamespace`), with optional bare-id `aliases`. A bundled entry
  that takes over a published action retains its public namespace. For
  example, `ontologies` contributes `ontology.members` in `ontology` so
  clients that list canonical names still see `ontology_members`. A
  family's plugin contributes each under its local id (`provideAction`,
  `provideTemplate`), so the bundled extensions and the repo's load the
  same way. `registryFor` loads
  them and derives the handler table, the manifest and the template map from
  the points. A module that fails to import, or a plugin that clashes, is
  reported and skipped as a unit — extension errors never crash core.
  `kb ext list` shows what loaded (and what didn't).
- Skipping is the runtime's answer, not a gate's. **Admission**
  (`admitExtensions`, `kb ext validate`) composes a root's families as
  `registryFor` does, with every repository extension vouched for by the
  caller (its trust record is neither read nor written) and every family
  on, and answers every failure: an extensions directory it cannot read,
  code there that is no entry discovery would run (`hello.tsx`,
  `hello.page.js`), a half that does not bundle, a server half that does
  not import or decode, a declaration that does not fold, a plugin that
  clashes, an action that breaks a rule every action keeps, a module that
  calls `process.exit` as it loads. A page half is bundled, not imported
  or decoded: that happens only in the page (GAP
  [[01M5ZC6V2ZAVDG9972PADX58S0]]). `kb ext validate` exits non-zero on
  any, so `verify` (`check:ext`), and through it the pre-commit hook and
  CI, refuses a repository extension that would silently disappear. It
  runs the extensions' code without trust, so it admits only the root it
  is run inside, never one `--root` names elsewhere: it belongs where the
  checkout's own tests run.
- Templates are handed to the render backbone through the `TemplateRegistry`
  service, provided once by `kbRuntimeLayer`. Core registers **no** template
  of its own: `renderViewEffect` resolves `view.spec.template` against the
  registry and fails `invalid_input` (listing the registered ids) when the
  name is unknown.
- `@kb/ext-docs` / `@kb/ext-canvas` / `@kb/ext-check` export their plugin
  (`docsPlugin`, …) and are Effect-native bundled examples (`effect` handlers using `KbCtx` / `FileSystem` /
  `KbStore` Layers). Docs owns `ext.docs.materialize` / `ext.docs.check` and
  the templates `ext.docs.todos` / `ext.docs.rules` / `ext.docs.document`,
  with the bare ids `docs.materialize`, `docs.check`, `todos`, `rules` and
  `document` as aliases. Core keeps only the render mechanism the extension
  calls into (`packages/application/operations/src/docs/`).
  - What the templates read of the graph (tags, the nodes a tag types, a
    field's value as text, a node's fields as a list) is said once, in
    `ext-docs/src/nodes.ts`.
  - `document` is the general one: a node and its children read as a
    document. The node is the title; a child nothing types is a paragraph;
    a tagged child is a section headed by its text, listing its tags'
    fields in each tag's order, then its own children. A checklist or
    framework kept as nodes renders through it with no template of its own,
    so `docs/backdrops.md` (the backdrop framework, DESIGN-UI.md →
    Page-head backdrops) is the `backdrops` docs view over its root node.
- The canvas document format is extension-owned (`@kb/canvas`,
  `packages/extension/canvas`) even though it is shared between the backend
  plugin and the browser. It does not belong to the core node model.
- The registry's kernel is not the only host. The browser page and the
  `kb ui` server each run their own kernel of the same `@kb/plugin`, loaded
  by their composition root ([Plugin channels](#plugin-channels)). This is
  how a package outside core, such as an agent package, plugs into a
  surface without core importing it.
- **Extension SDK:** external `.kb/extensions/*.ts` authors get types from
  the running binary — `kb ext sdk --write` emits `.kb/sdk.d.ts` (ambient
  module `kb-ext-sdk`), then `import { definePlugin, defineExtension, … }
from "kb-ext-sdk"`. Types are generated from
  `packages/contract/ext-sdk/src/surface.ts` and embedded in the CLI bundle;
  `bun run gen:ext-sdk` refreshes the committed string (freshness-tested),
  and `surface-bridge.test.ts` holds the surface to `EXTENSION_SDK` and to
  the plugin model. It also compares the public declaration's keys, data
  and view keys in both directions. The fixture names the runtime-only
  declaration fields and view callbacks excluded from the public projection.
  The plugin model is Effect's, so its types are
  `effect`'s, a dev dependency of the extension's repository; its values
  are always the host's. A page half's types are `.kb/sdk-page.d.ts`
  (module `kb-ext-sdk/page`, from `page-surface.ts`: the UI points —
  views, routes, sidebar sections, docks, overlays, commands, picker
  steps, field types' value kinds, paste and drop handlers, keybindings,
  design systems, backdrops
  with their budgets and the kit's frame meter — and
  React's own types), written beside it. `kb-ext-sdk` carries the
  declared-option kinds a declaration names its backdrops and field types
  by (`BACKDROP_OPTIONS`, `BACKDROP_VARIANT_OPTIONS`,
  `backdropVariantOptions`, `FIELD_TYPE_OPTIONS`) and the knob schema (DESIGN-UI.md → Page-head
  backdrops → A plugin's backdrop is a backdrop). Its values are the
  page's `PAGE_EXTENSION_SDK` object (assembled by `@kb/ui`), so
  `page-surface-bridge.test.ts` holds the restatement to them as `surface-bridge.test.ts` holds
  `kb-ext-sdk`'s, by the one set of comparisons (`bridge.ts`): the
  surface and served object have exactly the same value names; a point,
  static (`PointKey`) or declared (`PointName`), is held by what it is
  contributed; a value is
  the page's own exactly, member for member in every variant and through
  optional members, so the
  host can neither drop nor change what the surface advertises, and a
  projection stated on purpose is named as one; a contribution's data
  names no member the host does not read; and code (a component, a
  callback, a provider) is held one way, since an author's contribution
  and a provider's arguments and result are what the page reads. A
  repository extension's knobs are decoded against the model's one knob
  schema (`KnobSchema`), whose types the knob types are. That is why `@kb/ext-sdk` is `scope:shared`, the strings and
  the surfaces alone; writing them into a root is the CLI's
  (`sdk-files.ts`). The surfaces are still a restatement held by the
  bridge, not a derivation: generating them from their owners' types
  waits on type-first schema types and named author-facing projections
  (GAP [[01M79MBMJQKDBBGJ2HG8Z6QEG2]];
  [the spike](docs/research/2026-11-13-ext-sdk-declaration-spike.md)).
  Schemas may be zod, Standard Schema v1, or a bare `{ parse }`.
  **Migrating to kb 0.2.0:** replace `mode: "read"` with `mode: { kind: "read" }`
  and `mode: "apply"` with `mode: { kind: "write" }` (add
  `approval: "required"` if a person must approve each call). The loader
  skips an extension that still uses the old strings.
- **What extension code asks of its host while it runs.** Both modules
  serve it, over what bundled families already use, and nothing an
  author passes widens it (docs/extensions/README.md shows each):
  - `invokeAction(id, input)` (`kb-ext-sdk`, `invoke-within.ts` in
    `@kb/contracts`) is a call made inside the running one, through the
    host's `CoreInvoke`: as its caller (`callWithin`, so approval is only
    the running call's), and at the running call's scope
    (`RunningCall.scope`). The invoke core sets that scope to the action's
    mode while its handler runs, and to `read` while interceptors and
    guards decide about the call and while its commit is checked, so a read
    action's code, and any code deciding about a call before it is
    allowed, reaches reads alone. It answers a receipt. Outside a running
    call it fails; a reaction keeps `kb.invoke`.
  - `actionAvailable(id)` and the page's `useActionAvailable(id)` ask one
    rule, `availableIn` (`@kb/contracts`): the action is listed by
    `kb.manifest` for this caller, under its id or an alias, the caller's
    scope reaches its mode, it admits the caller, and is not denied. The server asks the manifest as a read
    inside the running call; the page reads the manifest it already
    follows (`BrowserHost.actions`), null until a server answers. It is
    how a family falls back where an action only some hosts offer
    (`ext.agent.complete`, [Agent packages](#agent-packages)) is absent;
    an available action may still refuse a call.
  - `readSecret(ctx, name)` (`secrets.ts` in `@kb/contracts`) reads the
    key a family's trusted manifest declares under `name`
    (`capabilities.secrets`, each with its `ref`), from exactly that
    reference, through `HostSecrets`, which `kbRuntimeLayer` binds to the
    process's one secret store (`processSecrets`, the store `kb ui` also
    hands its bundled families). The manifest's secrets reach it as the
    plugin's host-bound authority (`manifestAuthority`), and `ctx` must be
    one a kernel handed a live plugin (`contextAuthority`, `@kb/plugin`),
    so a family cannot name another's. An undeclared name, a secret with
    no `ref`, or a manifest with no secrets is refused; a failure
    (`SecretError`, code `not_found`) names the reference, never a value.
    Keys are read inside a call, an action's effect or a reaction, where
    `kbRuntimeLayer` is bound; `apply`, a channel and the page bind no
    source and read none.
  - `kb-ext-sdk/page` adds the graph, tag pills and the invoke path: `useNode(id)` (a
    node by id, its tags and fields by id, `PageNode`), `useQuery(edn)`
    (the replica's rows, `useQueryRows`), `NodeTags` (`{ nodeId }`, drawing a
    node's own tags with kb's shared pill, with no handlers or removal toggle),
    and `invokeAction(id, input)`, the page's one invoke path
    (`BrowserHost.invoke`), as the person whose page it is.

#### Governance

Declared required approval is a core invariant (Action registry → Current
stance). Governance is the required bundled policy family `@kb/governance`.
Its vocabulary remains available, but its policy interpreter and guards
remain deferred. It currently contributes no guard.

**Whether calls are governed is the deployment's, never the graph's.**

- `kb --governance required` is the default. The family is composed, and
  the registry requires its guards (`interceptionFrom(kernel, {required:
["governance"]})`). While its plugin is not applied (loading, failed, or
  gone), every call is denied (`required-guard-missing`), never run
  unguarded.
- The family is required, so no store can switch it off: `extension.switch`
  refuses it as it refuses every required family.
- `kb --governance off` leaves the family out of the composition, its seed
  included, so a store it opens holds none of its nodes. It is meant for a
  single-user tool where every caller is the owner anyway. Declared required approval remains enforced by core.
- The setting is process-wide, set by the CLI before any registry is
  composed (`deployGovernance`, `app/runtime/src/deployment.ts`).

**The family owns policy vocabulary** (`GOVERNANCE_IDS`, actor and decision
option ids, policy reader and policy seed). Leaving it out omits that seed;
existing nodes remain ordinary graph data. Policy enforcement is deferred,
not a parallel implementation of core's declared-approval invariant.

**The approval card** is drawn where a person answers a call a guard asks
about: the agent dock and the sandbox runner. It answers any guard's ask,
governance's or another plugin's, and shows nowhere while none asks.

##### Plugin organisation — tags and derived dependencies

kb has many first-party plugins, and so will any third party with a large
extension set. The mechanism is the kernel's, the same for every plugin,
and it adds no field an extension author must fill in.

- **Dependencies are derived, never declared.** A plugin says what it reads
  (`inject` and `uses`), and the kernel knows each service's provider and
  each declared point's owner. An injected contribution key names a canonical
  registration at a typed point. The registry can resolve imported action
  contributions through the host kernel that supplies those same actions to
  invocation. Optional capabilities live on child plugins that wait for
  their own requirements while the family stays active.
  Readiness, missing requirements and dependency
  edges all derive from those requirement states (`kernel.dependencies()`:
  `{from, to, kind, name}`, `@kb/plugin`). A requirement nobody supplies is
  the plugin's `missing`, not an edge. Contributing to a declared point depends on its
  declarer, through `uses`, rather than on any reader. Plugins reach each
  other through the kernel; the static import matrix (`familyEdgeViolation`,
  `EXTENSION_ROOTS`) enforces the import half.
- **Tags are optional labels**, `tags?: readonly string[]` on `Plugin`, for
  organisation only. The kernel reports them (`PluginState.tags`, a child
  taking its parent's unless it names its own) and never reads them. A
  family's tags have one home, its declaration (`defineExtension({tags})`):
  `declarationPlugin` and every other plugin of the family carry them
  (`familyTags(declaration, ...own)`, a browser half adding `ui`).
  `extension.list` reports, for each family, its tags, each service it
  injects and from whom (`nobody yet` while it is missing), what it
  provides and why a plugin of it failed, over every kernel the host holds
  families in (`organisationOf`, `@kb/contracts`). It is the one report:
  `kb ext list` prints it, MCP serves it, and the page's Settings draws it
  (DESIGN-UI.md → Settings).
- **The direction rule is a harness check over kb's own compositions, not
  a load-time rule.** `TAG_ALLOWS` in `harness/src/constraints.ts` has the
  shape of `LAYER_ALLOWS`, over plugin tags: `core` depends only on `core`,
  and `governance` and `identity` on `core`; a tag it does not name (an
  optional family's, `ui`) restricts nothing. The harness reads code, not
  packages, so `harness/src/compositions.ts` reads each composition through
  a probe Bun runs inside the package that composes it: the session
  registry over a fresh root with every optional family switched on, the
  `kb ui` server's kernel with both identity providers and the hosted
  agent, and the page's kernel with the shell's plugins and every browser
  entry. `harness/tests/plugin-organisation.test.ts` fails on an untagged
  plugin, on an edge the table does not allow, and on a restricted plugin
  that injects what its composition leaves unprovided. A third party may
  run the same check over its own set; the kernel imposes nothing.
- **The core-only run.** `app/runtime/tests/core-only.test.ts` opens a root
  with governance not deployed and every optional family switched off. The
  registry it composes holds `core`-tagged plugins only, all active; every
  read it holds answers without an internal failure;
  and nodes are written, updated and deleted. So a run-time dependency of
  core on a family a deployment may leave out fails CI.
- **kb's tags:**
  - `core`: `coreExtension`, the required families (`docs`, `check`), the
    server's host plugin and the page's shell plugins;
  - `governance`;
  - `identity`: the proxy-header provider;
  - `ui`: every browser half, beside its family's tag, and the shell's;
  - one tag per optional family for the rest (`outline`, `collections`, `graph`,
    `canvas`, `lab`, `code`, `chart`, `locations`, `backdrops`, `themes`,
    `agent`), except that the families of the whole themes (`zzz`,
    `transistor`, `yorha`) carry `themes` too: the tag says what they are.

  `docs` and `check` are `core`: they are required, so every composition
  has them, and the core-only run holds them to standing on core alone.

#### Extension families

This is the contract for every feature kb bundles, such as the outline,
the collections, chart, code, lab, gallery, agent, canvas, docs and check. **Core names no feature.** The reasons and
the order of the move are in the
[extension-boundaries plan](docs/brainstorms/2026-10-04-kb-extension-boundaries/README.md).
Where the code does not meet this contract yet, a gap says so (listed at the
end).

- **An extension is a family of packages, one scope each.** It is never one
  package with two entries, because the scope fence, the tsconfig preset and
  the isomorphism fence are per package. A family has up to three packages,
  each flat under `packages/extension/`:

  | Package                  | Scope                            | Holds                                                                                                                                                 |
  | ------------------------ | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `@kb/<family>`           | shared                           | ids, view keys, seed nodes, text bodies, the family's declaration and its **shared plugin**                                                           |
  | `@kb/<family>-ui`        | browser                          | views, routes, sidebar sections, docks and commands, built against `@kb/ui-sdk` ([DESIGN-UI → Extension UI halves](DESIGN-UI.md#extension-ui-halves)) |
  | `@kb/<family>-<adapter>` | backend (shared when isomorphic) | actions, and adapters such as Vega or the Claude SDK                                                                                                  |

- **A family declares itself once.** `defineExtension({name, label,
manifest?, optional?, required?, seed?, views?, defaultView?, tagDefaultViews?, tagRowViews?, refCarriers?, textFormats?, declaredOptions?})` in `@kb/<family>` is the one home of its name,
  of what it says about itself (`manifest`, `ExtensionManifestSchema` in
  `@kb/contracts`: the one line Settings shows under its label, its author,
  links, licence and capabilities; what each field means is
  [docs/extensions](docs/extensions/README.md)),
  of how it starts (`optional: {byDefault: "on" | "off"}`, its state in a
  store where no one has switched it; `on` when it says nothing), and of
  whether it is required (`required`: why kb cannot run without it, in the
  words Settings shows beside its lock), for the one
  family that provides it, of the default view type, and of the tags whose
  nodes open in one of its views (View nodes):
  - every entry plugin takes its `name` from the declaration;
  - so do the manifest row and the browser resolver's key;
  - the package's `family:<name>` tag is checked equal to it.
- **Each host loads one entry per family, built from the shared plugin.**
  The server entry and the browser entry are each a call to the shared
  plugin factory plus that host's own contributions, so a key, a seed node
  or a text body cannot differ between hosts. A family with no server-only
  package uses its shared plugin as the server entry.
- **One list decides what is on, and the browser follows it.**
  `BUNDLED_FAMILIES` (`@kb/bundled`) is the list of bundled families, by
  declaration, so every bundled family declares itself in its shared
  package. The server resolves each one's entry by the name the entry takes
  from it (`BUNDLED_EXTENSIONS`, `app/runtime`), and fails at load on a
  family with no entry or an entry with no family. `kb.manifest.extensions` reports each one as `{name, label, manifest?, required?,
enabled, source, origin}`: `origin` is how it came to be composed (`bundled`, `host`, the store's `own` folder, a `link`, or an `install`
  with its selection, through which a marketplace's name is read: `installMarketplace`), so no reader infers it from `source`. The `kb ui` server adds the host plugins it loaded,
  such as the agent, to the same report. The browser loads the browser
  entry of each family the manifest reports as enabled, through a resolver
  keyed by family name ([DESIGN-UI → Extension UI halves](DESIGN-UI.md#extension-ui-halves)).
  **Optional is a server-side load decision:** a family switched off is not
  loaded by its host, so its actions and views leave the registry, the
  catalog, MCP's tools and the agent's, and the page drops its browser
  half. There is never a second switch in the browser.
  - **Which families can be switched.** Every family but a required one.
    The outline, the collections (the
    table, board, cards and list-with-detail frame views), canvas, chart, code, the page-head
    backdrops (DESIGN-UI.md → Page-head backdrops), the themes (DESIGN-UI.md
    → Design tokens → Design systems) and the agent are
    on by default; the lab and the gallery
    (DESIGN-UI.md → The gallery) are off by default. Core, governance, docs and check are required, each saying why.
    **Required is kb's own claim:** a repository extension, whether the store's own, linked or installed, can always be
    switched off, and one whose declaration says `required` is refused (`decodeExtensionModule`). Switched off, it
    contributes nothing; its lock entry and its trust stay, so switching it on again needs no new approval. The outline is the default
    editing mode and provides the default view type, the view a node opens
    in when it names none; switched off, a node is read in core's read view
    instead (View nodes → core's read view is the floor), and the home is
    core's, so nothing else needs it. Docs owns the templates core's
    `docs.markdown` views render with, so with docs off a core view would
    break rather than read as unavailable, and docs and check run the
    repository's gates (`docs.check`, `check:audit`). A required family is on wherever it
    is composed whatever its node says, and `extension.switch` refuses it,
    so no gate can read as clean because its family was switched away.
  - **The family is the unit.** Every package of a family follows the one
    switch: the server's entry, the `kb ui` host's entry and the browser
    half. A family depends only on its own packages (the family fence), so
    switching one off never breaks another.
    The switch matrix composes the registry, the `kb ui` host and the page
    with each optional family omitted in turn. The other plugins stay
    active or wait for a requirement lost with that family. Registry reads
    continue to answer and no plugin fails to load.
  - **Switch impact is a read.** `extension.impact {name, on}` reports the
    effects of a proposed switch in the kernels this host composes. It reads
    the current dependency edges to report which plugins pause and what they
    wait for. When turning a family on it reports pending plugins whose missing
    requirements that family's typed contribution addresses can satisfy, and calls
    out unresolved requirements whose providers only become known at apply.
    The report comes from the same switch decision as the host and needs
    neither an earlier run with the family on nor a trial activation. `kb ext
impact <name> [--on]` prints it, and MCP and the agent offer the same read.
    The switch remains the action that writes.
  - **The switch is a node.** A family that is not required is on while the store's
    `sys.extension.<name>` node carries `true` in the checkbox field
    `sys.f.extension.enabled`, and by its declared default where the node
    holds no switch (`familyOn`, `@kb/contracts`). The node is seeded for
    every declaration in the fold, core's included, and the field by core
    (below), but no switch is: `extension.switch` writes the field on the
    node the first time a person switches the family (`switchWrites`), so
    opening a store never writes one. A switch that does not read as a
    checkbox reads as the default. The field is a setting of every
    extension's node (its `sys.f.configures` names the list
    `sys.extensions`), so the switch is written by the same rule as any
    setting (below), and `extension.switch` is the checked verb over that
    write: it refuses an unknown or required family and commits under the
    system-write rule like every other write.
    Before turning a family on, the action checks its entry's top-level
    requirements against the kernel and names any blockers. Optional
    children wait for their own requirements after the entry loads.
  - **Every host makes the one decision.** A host has one registry for a
    root, composed again when the set of families on or the hosted
    contributions it resolves change. A switch takes effect on the
    next call, and the registry it replaces is released
    (Core boundary & extensions → A switch does not stop module code).
    The `kb ui` server composes the extensions it hosts (the agent) the
    same way: `composeHosted` converges its kernel on the ones `familyOn`
    admits (`Kernel.sync`, `@kb/plugin`, the convergence the page uses
    too), whenever its log carries a write to their switch and before each
    report, so switching the agent takes effect live and switching it back
    restores it. There is no flag: `kb ui` always hands the agent over,
    and the store says whether it is hosted. A family the host composes is
    switched where that host runs (the page's Settings, or a call to
    the `kb ui` server); a process that composes no agent does not list it.
  - **The data stays.** Switching a family writes only its switch node: its
    nodes and its seed are untouched, and a view of it opens as
    unavailable, by its option (below).
- **An extension's configuration is fields on its node** (gap 1 of the
  [Cordis survey](docs/brainstorms/2026-10-16-kb-cordis-layers/README.md)).
  - **The field nodes are the schema.** A setting is a system field node
    that carries `sys.f.configures`, a ref to the extension's node (one of
    `sys.extensions`' children), or to that list for a setting every
    extension's node has (the switch). Only a system field is a setting:
    minting or retargeting one takes the owner's `force`, so a field anyone
    may add cannot declare itself a setting of a node it does not own
    (`configures`, `@kb/model`). The family seeds it with its declaration's
    other nodes, and reads it with `ConfigSlots` (`decodeNodeConfig`), the
    mechanism its switch is read with (`familyOn`). There is no second
    registry of settings: which fields configure the agent is a query.
  - **The query has one home, and an action answers it.** `settingsOf`
    (`@kb/model`) reads a node's settings out of the graph: every system
    field that configures it, in id order, with its type, how many values
    it takes and its option set, the switch left out (the switch is
    `extension.switch`'s to write and `extension.list`'s to report).
    `extension.settings {name?}` answers it for every node under
    `sys.extensions` that has a setting, core's included, or for the one
    named, with the values each node holds; `kb ext settings [name]` prints
    it, and MCP and the agent have it as a tool like any read action. It
    repeats nothing `extension.list` reports. The page reads the same
    `settingsOf` over its replica wherever it lists a family's settings
    (DESIGN-UI.md → Settings). `extensionContract` holds every family to it: what the action lists for
    a family is exactly the fields its fold declares to configure that
    family's node, each writable there.
    Core's node has settings too, seeded by core: the page-head backdrop,
    its strength and its direction (DESIGN-UI.md → Page-head backdrops), and
    the design system the page is painted in (DESIGN-UI.md → Design tokens
    → Design systems).
  - **A setting is written like any field.** `node.update`, the page's field
    rows and `kb set` write its values on the extension's node,
    though the node is `sys.*`, because the write rule
    (`systemWriteRefusal`, `@kb/model`) admits exactly the values of fields
    that configure the node being written, beside its text and a person's
    additions to its lists ([Data model](#data-model--everything-is-a-node)
    states the rule). Its rank and every other field stay its owner's. The page
    offers title edits and additive edits under the same rule.
    The invoke core checks
    every commit against the rule, on the server and on the page's replica,
    and the page's field rows read the rule (`fieldWriting`, through
    `useFieldWrite`) to offer an edit only where it would land. `surfaceContract` holds every surface to it.
  - **Two classes of setting**, after DeepSeek Harness's "volatile" split:
    - _Read per call._ The plugin reads its node when it needs the value
      (the agent's provider, at the start of each turn), so a change applies
      to the next call and nothing re-applies. Every setting today is of
      this class.
    - _Read at apply._ A value a plugin reads only in `apply` holds until it
      is applied again. The one such value today is the switch, which every
      host re-applies by unloading and loading the family (`Kernel.sync`,
      the registry composed again per set of families on); `composeHosted`
      already converges on any write to an extension's node. A kernel
      `reconfigure(name)` for any other setting of this class, re-applying
      a held plugin and keeping the old one when the new `apply` fails, is
      not built, because no setting needs it. It is built with the first
      setting that does, together with a contract property over the
      registry, the `kb ui` host and the page.
- **A family's fields can carry references** (`refCarriers`): each names
  a field and reads what its values point at, node ids or keys the nodes
  hold (`KeyRef`), beyond `[[id]]` tokens and ref values. The reference relation reads them as carriers
  (Data model → Refs). Like the seed it is the bundled fold:
  `bundledDerived()` (`@kb/bundled`) is every bundled declaration's
  carriers on top of `CORE_DERIVED`, and every index a host builds is built
  with it — the server's (`openKbEffect`), the client's and the page's —
  so References answer alike on both hosts. The page's query engine runs in
  a worker, which loads the carriers alone (`BUNDLED_CARRIERS`), not the
  declarations; a test holds that list to what they declare.
- **The seed is the root's fold, never a loaded registry.**
  `ensureSystemSeed(nodes, fold)` runs at open, before any registry
  exists. `openKbEffect` passes it the fold of the root's declarations
  (`rootFamilies(root).declarations`): the bundled ones, which
  `bundledSeed(at)` folds alone (`@kb/bundled`, a `scope:shared` package
  so the page folds the same seed), then each repository extension's. The
  bundled fold is:
  - each declaration's `seed` in `BUNDLED_DECLARATIONS` order, including
    core and hosted families. This order preserves the published order of
    view options. A host composes a hosted family's code separately, while
    every store receives its seed. `sys.views` names the default
    view type its one provider declares (`defaultView`), and each claimed
    tag names the view its one claimant declares in each role
    (`TAG_VIEW_CLAIMS`: `tagDefaultViews` for the view type it opens in,
    `tagRowViews` for the view its rows are drawn as, DESIGN-UI → Row views);
  - each declaration's own node, `sys.extension.<name>`, derived from it as
    a view's option is derived from its key: named by its label, holding
    the defaults of the settings the fold derives for it (the display
    settings of each view it claims as a tag's default, View nodes), and filed
    under core's list node `sys.extensions` ("Extensions"), in declaration
    order, so every extension is a node of the graph, the hub its switch
    and its configuration hang off. Being one of that list's children is
    what such a node is (Kinds, roles and options), so it carries no tag;
  - no approval policy: policies are the person's, written in the
    governance family's vocabulary ([Governance](#governance)). A family's
    own rule about its own actions is a guard its plugin contributes
    (`guardAction`), held whether or not the deployment governs calls; the
    code family's `script-run` guard, which denies `ext.code.script.run` to
    `script`, is one;
  - pure data: it opens nothing and fails on an id declared twice, or on a
    default view type provided twice or naming a view its provider does
    not provide;
  - its own provenance: the fold (`foldSeed`, `@kb/model`) yields each
    node's **owner**, the declaration whose seed holds its id (its view
    options and its own node included), read as `bundledOwners()`. It is
    known only there, where every id is already proven to have one;
  - its **retirement table**: each declaration's `retires` rows, in
    declaration order (`FoldedSeed.retired`), below. Opening a store
    applies the rows of the fold it seeds from, its repository
    extensions' declarations included.

  A repository extension's declaration folds after the bundled ones, so
  the store it lives in carries its node, its switch and its settings as
  that store's own nodes, and owns them (`:node/owner`), as a bundled
  family's are every store's. One whose declaration does not fold beside
  the others (its name a bundled family's, a seed id another holds) is
  refused at discovery like a module that fails to import: it is neither
  seeded nor loaded, and the store still opens. A host's own family seeds
  through its declaration in the fold, never through the plugin, so every
  surface seeds the same set whatever it loads, and a failed extension load
  never shrinks the seed. Opening a store with a family switched off
  neither deletes nor rewrites that family's nodes: the data outlives the
  code. The page and the client fold and derive ownership from the bundled
  declarations alone, so a repository extension's seed shows no owner
  there.

- **A deliberate removal suppresses its seed default.** When a regular
  commit removes an editable seeded node or clears a non-structural field on
  a seeded node, the same transaction records a seed choice as a system
  node. Its id names the removed node or the node and field by id. The seed
  uses those choices when it fills missing nodes and prop keys, and follows
  direct retirement aliases when it reads them (GAP
  [[01M7QBJAHEMMDACN92CF68XRP8]]). A choice prevents replanting while the
  slot is absent. The owner can still write a value or restore the node: an
  undo of the removal restores it and leaves the choice, which is the
  commit's record and not part of the gesture (`isSeedChoiceId`).
  Family writes that reconcile or migrate the seed do not record
  removal choices. Older stores continue to fill defaults that have no
  recorded choice. This does not rewrite any existing values.

- **The seed retires what it renames.** A seeded id is frozen data, so a
  family that renames or removes one declares a row of the retirement
  table (`retires: [{from, to?, text?, values?}]`, `SeedRetirement`,
  `@kb/model`): the id a store may still hold, the seeded id that replaced
  it, if any, and, where the seed changed the label or a value too, the text
  or the values it wrote before.
  `ensureSystemSeed` applies the fold's immediate rows before it seeds
  (`retireSeeded`). A row can name the built-in migration that must
  first read the old values (`after: "views.migrate"`). That migration
  consumes the rows after translating those values and commits the
  translation with the retirements in one transaction. Applying a row
  means:
  - a retired node is deleted. Where its replacement is not in the store
    yet it is renamed in place, so an edit made on the old id survives
    (its text included); where it
    is, the replacement keeps its own and gains the props and children it
    lacks;
  - on every node, a prop keyed by a retired field is keyed by its
    replacement (the replacement's own value wins where a node holds
    both), a ref value naming a retired id names its replacement, a child
    list names the replacement in its place, and a `[[ref]]` in text
    follows when the text contains the reference opener `[[`. A renamed
    field and each of its options are rows of their
    own, so a value that chose an old option chooses the new one. Where
    nothing replaced an id, its keys, values and child entries are
    dropped; a mention in text is left, and shows as missing;
  - a retired label is the one text the seed rewrites: where the node,
    under its replacement (its own id, for a label changed in place: a row
    whose `to` is its `from`), still reads the label the row names, nobody
    edited it, so it takes the text the seed writes now; any other text is
    the owner's and stays. So a command, field or option renamed for people
    reaches every store on its next open;
  - retired values (`values`, by field) follow the same rule: where the node
    holds exactly what the row names, it takes what the seed writes there
    now, and anything else is the owner's. So a field the seed shows
    another way is shown that way in every store;
  - it is idempotent, applying wherever a retired id is present, so a
    store a build without the rows opened (which re-seeds the old node,
    as the seed adds what is missing, but chooses nothing with it) and a
    store merged from a clone that still held the old nodes both converge
    on the next open, and a migrated store opens as a no-op;
  - the fold refuses a row it cannot honour, as a bundling defect: an id
    retired twice, a retired id it still seeds (each open would retire
    what it then seeds again), a replacement it does not seed, a label or
    values with no replacement to carry them or that it still writes there,
    or a row that renames nothing and retires neither.

  The graph's default perspective, `sys.lens.all-mentions` →
  `lens.all-mentions`, is the graph family's row, and ⌘K's
  `sys.cmd.preferences` → `sys.cmd.settings`, its label _Preferences_
  retired for _Settings_, is core's; each whole theme's family retires the
  `themes.*` options it took over (`retiredOption`, `@kb/model`: a
  declared option renamed, one row; DESIGN-UI.md → Design systems). A row retires only
  a reserved `sys.` id: a store's other ids are its owner's, so the fold
  refuses a row that could delete a node a person made under the same id.
  Two retired fields one replacement took over pool their values under it.
  `views.migrate` still deletes seeded ids of its own (`#graph-perspective`,
  `lens.view-mode`, the old renderer options, the withdrawn placement
  field): it reads their values into the view nodes that replace them
  first, so retiring them on open would drop those values before it ran.
  That second list is a gap until the table can wait on a migration.
  `domain/model/tests/seed-retirement.test.ts` holds the table, an older
  build's open and a merge with an unmigrated clone to it.

- **A family's footprint is read, never stored.** What a family adds is
  two readings of what already exists (`FootprintRow`, `@kb/contracts`:
  `{family, kind, id, enabled, source}`):
  - **data rows** (`source: "seed"`): the nodes its declaration seeds, as
    the index answers `:node/owner` (Data model), each with its kind (its
    `sys.f.type`, else `node`). They are there whether the family is
    loaded or not, because its seed is;
  - **runtime rows**: what its plugins, children included, contributed to
    a kernel (`Kernel.contributionsOf`), each with the point's name as its
    kind (`kb.actions`, `kb.views`, `ui.routes`, …), from each kernel the
    host holds families in (`FamilyKernels`): the registry's
    (`registry`), and the one the `kb ui` server hosts its families in
    (`host`). The page reads its own kernel the same way (`page`,
    `pageFootprint` in `@kb/ui-sdk`), for the plugin view to join with
    the server's. A family switched off has none.

  `extension.footprint {name?}` returns them for every node under
  `sys.extensions`, core's included, or for one; `enabled` says whether a
  kernel of this host holds the family. `kb ext footprint <name>` prints
  it, `kb ext list` counts it per family, and MCP and the agent get it as a
  tool like any action. `extensionContract` holds every family to it: its
  data rows are what it owns, loaded or not, and while its host holds it
  its runtime rows are exactly what that kernel holds of it, each action in
  its server entry’s namespace. A declared action list for a family that
  is off (owner question 3) and a write footprint are not built.

  The reverse data footprint, `referencedBy` on each `extension.list` row,
  reads `:node/mentions` into that family's `:node/owner` seed from nodes
  outside the family. Switch impact groups these references by the kind of
  seed they target (view, backdrop, design system, or other), counting each
  referencing node once per group. The same data is available while the
  family is off.

- **Ids are frozen data.** `sys.f.chart`, `sys.views` options and the rest
  keep their spelling when their declaring package changes, so no store
  migrates and opening still never writes. A rename goes through an explicit
  action, never through open.
- **Declared options are declared as views are.** Some things a family
  contributes to the page are chosen by a field: page-head backdrops,
  design systems and a graph's themes. Each is a declared option
  (`declared-option.ts` in `@kb/model`): the declaration lists its key
  (`SeedOption`, an id and a label) under its kind (`declaredOptions:
[{kind, options}]`), and the fold derives one option node per key, owned
  by the family, under the field of its kind (`DeclaredOptions`: the field
  and the prefix of its options' ids). Options are collected across contributors
  by ascending `SeedOption.order` (default zero); equal priorities retain source
  and declaration order. Priority is declaration metadata, not a stored node
  rank. A kind is owned by whoever seeds its
  field, which exports it:
  - `BACKDROP_OPTIONS` (core) → `sys.f.backdrop`, options
    `sys.backdrop.<id>`
    ([DESIGN-UI → Page-head backdrops](DESIGN-UI.md#page-head-backdrops));
  - `DESIGN_SYSTEM_OPTIONS` (core) → `sys.f.design-system`, options
    `sys.design-system.<id>`
    ([DESIGN-UI → Design systems](DESIGN-UI.md#design-systems));
  - `GRAPH_THEME_OPTIONS` (the graph family) → `lens.theme`, options
    `sys.graph.theme.<id>`
    ([DESIGN-UI → Graph](DESIGN-UI.md#graph-i2));
  - `COPY_FORMAT_OPTIONS` (the outline family) → `sys.f.outline.copy.format`,
    options `sys.outline.copy.format.<id>`. When the build includes Outline,
    each family's [text formats](#outline-formats--one-tree-one-codec-each)
    supply its declared options under this field;
  - `FIELD_TYPE_OPTIONS` (core) → `sys.f.fieldType`, options
    `sys.ft.<id>` ([Field types](#field-types)).

  A key is `<family>.<local id>`; a key of the kind's own owner has no
  family part (core's `kb` design system). The fold files every kind any
  source declares (`declaredKinds`), and two prefixes on one field are a
  bundling defect. The family's page plugin contributes each one to its
  point under the same key, so the option and the contribution are one id.
  A choice is a ref to an option, read by `declaredChoice` nearest source
  first, and one whose thing nobody contributes now is no choice, so it
  falls through. A new kind is a `DeclaredOptions` its field's owner
  exports, not a second mechanism.

- **The view catalog is a point.** `ViewKeyPoint` (`kb.views`, in
  `@kb/contracts`) holds one `ViewDef<P> = {key, text?}` per view, keyed by
  view id. A family's shared plugin contributes the `views` its declaration
  lists. `ViewKey` carries the `label` and `family` that name the view's
  option node under `sys.views`, and that option is derived inside
  `bundledSeed()`, never declared again. A `ViewCatalog` service is the only
  reading of the catalog:
  - the server provides it from the registry kernel;
  - the page derives it from `kb.manifest.views`: the page kernel's keys
    restricted to the ids the manifest lists. A view the manifest lists
    that no plugin on the page holds stays listed by its entry
    (`listedOf`), so a location that asks for it resolves to that listing and
    opens as "cannot be shown here", named by the server's label.
  - a view of a family switched off is listed by no catalog, but its option
    node is seeded whatever loads. So `viewNamed` (`@kb/views`) names a view
    by its listing, else by its option node's text, which the seed wrote
    from the key's label; a location that asks for it opens as the same
    "cannot be shown here" state, and the pane switcher names it the same way.

  So `view.propose`, `render.view` and the manifest see only what is loaded,
  on both hosts.

- **A view's text is part of its contribution.** `ViewDef.text(ctx, params,
host)` answers `{body, figure?}`, so a view reads its data once for both
  halves; the figure is an effect that runs only when a page draws it.
  `viewText` looks the view up in the catalog and falls back to the generic
  body. `renderViewNodeEffect` stays the one function behind
  `render.view` and `ui://kb/view/*`.
- **A painter belongs to the view that paints with it; an engine belongs to
  the core port it implements.**
  - A figure (a chart's SVG, a code view's snapshot) is supplied by the
    family's server entry. The browser entry supplies none, so the page's
    isomorphic actions draw text only.
  - Sandbox engines are adapters of the core sandbox port. Composition roots
    bind them as they bind stores, and `sandboxContract` is their shared
    suite.
  - A family that needs an engine asks for a core reference such as
    `UntrustedEngine`. It never binds one itself.
  - No generic "runtime layer point" exists: nothing needs one.
- **Core's write path and render backbone reach a family as contract
  services, never as use cases.** A docs view's bytes reach the docs
  family through `CoreInvoke` as a read, as `render.view` in md, which is the
  backbone every surface asks; which docs views a graph holds is
  `docsViewsOf` and `docsViewNamed` (`@kb/views`). `GraphWrites`
  (`@kb/contracts`) is the write path, and `kbRuntimeLayer` binds it:
  - `commit(plan)` is `persistPlannedEffect`: the family plans its
    transaction over the graph as the session has caught it up, and it
    lands only on that state, planned again when another process wrote in
    between, so a node a family rewrites from what it read never loses a
    concurrent write. The transaction's integrity is checked, the approval
    resolver is asked again with what it writes when it runs inside a call,
    and the index and the transaction log move with it. It answers the
    write as the plan answered it, so a plan may carry what it decided (the
    day it found) alongside the nodes. A plan may refuse in its family's
    own words (a canvas verb's relation error), and may read the services
    its action runs with, the session among them, caught up to the nodes it
    is handed.

  `graph-writes.test.ts` (`app/runtime`) holds this over the binding. What
  a write means is pure and below the port, so a family plans exactly what
  core's action would, with or without services (a capture target, an
  interceptor): one add is `planNodeAdd` and an update's props are
  `projectPropEdits` (`@kb/model`), a view proposal is `planViewProposal`
  (`@kb/views`), and `node.update`'s input is `NodeUpdateInputSchema`
  (`@kb/contracts`). A family reads the graph through `datalogRows`
  (`@kb/query`), and as a script's call may read it through `readableNodes`
  and `readableQuery` (`@kb/sandbox`). So an extension package imports no
  use case: `LAYER_ALLOWS.extension` names no `application`, and the
  fence's sanctioned rows (`LAYER_BREACHES`) each name their gap.

- **What stays core** is mechanism, plus the projections the shell is built
  from:
  - the store, datalog, kernel, subscriptions and the render backbone;
  - the ontology family. The graph is a family of its own (`@kb/graph`,
    `@kb/graph-ui`), optional and on by default;
  - layout (`layout.grid`, `layout.node`, `sys.f.layout`), because the pane
    tree is the workspace;
  - the docs view type (`docs.markdown`). `@kb/ext-docs` owns the templates
    and actions, not the view type;
  - the interception points, `view.propose`, `render.view`, `ui://`, the sandbox
    port, engines and frame host;
  - the generic UI points.
- **Enforcement.** The harness checks the boundary in
  `harness/src/constraints.ts`:
  - each extension package carries one `family:` tag, equal to the literal
    `name` of its family's one `defineExtension` declaration. Any other
    reference to `defineExtension` (an alias, a member call, a computed or
    spread key) fails, because only a direct literal call can be read;
  - an extension package imports another extension package only of its own
    family;
  - production source spells a bundled family's seeded ids only inside that
    family. The harness reads the actual ownership fold and checks string
    literals, including strings without substitutions in backticks. Tests
    and test-support packages may name those ids as fixture data. A known
    production copy carries a gap marker at its site;
  - an `app` package imports an extension package only from its composition
    root's bundled-extensions file (`EXTENSION_ROOTS`), and a root
    re-exports none. Tests (the package's `tests/` folder, `*.test.*`
    files, and the helpers in its `src/test-support/` folder, every importer
    of which the harness holds to a test, `testSupportBreaches`) are exempt. A breach that is known and deferred is a file named
    in `EXTENSION_ROOT_BREACHES`, under a gap: a file not named fails, and a
    named file that no longer imports the feature fails;
  - every extension package is loaded, by a value import, by the root of
    each host its scope runs in. A `scope:shared` package runs in no host on
    its own, so it is loaded by a root or by a loaded package of its own
    family;
  - a family's browser half is its one `@kb/<family>-ui` package: a
    `scope:browser` extension package is named for its family, a `-ui`
    package is `scope:browser`, and a surface of `@kb/ui` named for a
    family fails unless it is a deferred breach listed in
    `CORE_BROWSER_HALVES`, under a gap. The list can only shrink, and is
    empty since the canvas's half became `@kb/canvas-ui`.

  One contract suite, `extensionContract` (`@kb/test-kit`), runs over
  `BUNDLED_EXTENSIONS`, the registry their host; over the host-composed
  agent, `kb ui`'s composition its host; and over a repository fixture (a
  `.kb/extensions` module that declares a switch and a setting), the
  registry over a root that holds it its host. Each host hands the suite
  a root it opens the family in. A family passes when:
  - it loads and unloads cleanly;
  - its entry contributes exactly the views its declaration lists;
  - its seed ids have one owner, it owns them, a store of every backend
    answers `:node/owner` so when reopened, and an id its seed hands to
    another declaration answers that one with no write;
  - its footprint is its seed's rows, loaded or not, and, only while its
    host holds it, exactly what that host's kernel holds of it;
  - its settings, as `extension.settings` lists them, are exactly the
    fields its fold declares to configure its node, each writable there;
  - its own node is in the fold, named by its label and filed under
    `sys.extensions`, and switching it writes the switch on that node and
    nothing else;
  - every view key it contributes has an option in the fold;
  - its fold has one provider of the default view type, which provides that
    view, and the fold refuses a default it would provide beside another
    provider, or name without providing the view;
  - every text body renders its key's defaults;
  - its host composes it as its declaration has it by default where no
    switch is written; an optional family switched off is neither held nor
    reported on, and switched back on is both again on the same host; a
    required family written off by hand is still held and reported on;
  - every view it gives the UI has a key in the page's catalog.

  The registry, UI server and page each run the same coverage property over
  the families assigned to their composition. Every assigned declaration
  has its owned node under `sys.extensions` and exactly one entry in that
  composition. The page records browserless families explicitly in its
  resolver.

  The page's half of switching (a family reported off leaves the page
  kernel with everything it contributed, and returns when reported on) is
  a case over every switchable family in `ui-plugins.test.ts`.

  The rule node "Core names no feature" records how far that enforcement
  has landed.

Today's drift from this contract is marked where it sits:

- a family a host composes (the agent) is switched only where that host
  runs, because only there does `ExtensionCatalog` list it:
  GAP [[01M43H3T8XEMTNBARC024PZD2W]];
- the CLI's report bins, which import their family's output schema:
  GAP [[01M41H30Y60D3G9WJJX6NFQD2T]];
- the outline's canvas bullet, which the kit names by the canvas tag's
  frozen id: GAP [[01M436DVSEHKNYWSF2MR07HPMR]];
- the offline demo's graph seed references: GAP [[01M7WXS470A29JEH2DHDGEWJD6]];
- the core migration's graph renderer field: GAP [[01M7WXS471S9B2FYXWQZV52PKD]].

### Canvas documents

A `#canvas` node keeps its layout as one [JSON Canvas 1.0](https://jsoncanvas.org/spec/1.0/)
document in `sys.f.canvas`, written whole. The canvas page writes it as every
value on a page is written, with `node.update`
(DESIGN-UI.md → [Replica sync](./DESIGN-UI.md#replica-sync), Push lane); the
CLI and an agent send it through `ext.canvas.tx.apply`, or edit it by
relation with the canvas verbs, and are answered with its lints.
`@kb/canvas` (`packages/extension/canvas/src/doc.ts`) parses and writes it;
item types and fields it does not know survive a round trip untouched, and
so does a known field holding a value it cannot read (a `z` that is not a
finite number, a `rotation` that is not an object of finite angles, a
`fromSide` that names no side) until
kb writes that field itself. The record wins: a field a record holds is
written over the unread value of the same name it was read with, however
the record came to hold it (`writeUnread`). Each item kind reads only its
own fields (`ITEM_KINDS`): a `link`'s `label` is the link's, kept, not a
shape's; a kind whose field it cannot be without is unreadable (a `shape`
of `heart`, a `kb-node` with no `nodeId`) is kept as an item of a kind kb
does not know, every key as written. A record kb cannot place at all — no
`id` or `type`, a box that is not numbers, an edge without its ends — is
kept unread by the document (`CanvasDoc.unread`) and written back after the
ones it reads, so an edit of the rest never drops it. Every record's optional fields — an item's, an
edge's, a `style`'s, the document's and its camera's — are one table each,
read and written by one reader (`@kb/canvas` `fields.ts`), which is the only
place that rule is applied. The `#canvas` tag
(`sys.tag.canvas`), the field it templates, and the `canvas.list` and
`canvas.page` view keys are the canvas family's too (`CANVAS_IDS` and its
declaration, [Extension families](#extension-families)).

A canvas references what it shows. The family declares `sys.f.canvas` as
a field that carries references (`refCarriers`, `CANVAS_CARRIER` in
`@kb/canvas` `references.ts`): each card's `nodeId`, the node each item's
`link` leads to, and both ends of each edge's `kbLink`. So the reference relation (`:node/mentions`, Data model → Refs) holds
"this canvas references that node" exactly as it holds a `[[id]]` in
words, and a node's References and `kb backlinks` list every canvas that
shows it with no question of their own. A value that is no canvas document
carries none.

**Two writers.** Each edit on the canvas page says which document it was made
from, as every write of the page says what it replaces ([Action
registry](#action-registry) → What a call saw), so it never writes over one it
has not shown. A document written elsewhere is shown at once, or when
the gesture that holds the canvas ends. An edit that meets one, during a
gesture, on its way to the server or after kb was away, is made again on it
(`rebaseCanvasDoc`): each property of an item or an edge is as the one who
changed it left it, and one both changed is as the page's edit has it. Words
both changed (a text item's, a label) keep what each put in them; where both
rewrote the same words, theirs come first and the page's follow on a line of
their own. What one removed and the other changed stays. A card or a label
removed while it is being written in goes, and a toast on the page holds its
words. The page's undo takes back the page's own edits and leaves the other
writer's ([DESIGN-UI.md](DESIGN-UI.md) → Canvas → Undo/redo).
`ext.canvas.tx.apply` says no document it was made from, so it writes over
what it has not read (GAP [[01M7YE61HDBDA0TRFCYBPRYE4W]]).

**Pages** are nodes (`@kb/canvas` `pages.ts`). A board is a `#canvas` node
whose parent is no canvas; its pages are itself and the canvases under it
in the outline, reached through canvases only, in outline order
(`canvasPages`). A page is named by its node's text and moved, ordered and
nested as any node is, so the outline lists a board's pages with nothing of
its own, and pages need no format change. The canvas page shows the
board's pages as a strip (`canvas-page-strip.tsx`): a tab opens a page,
⌥← and ⌥→ turn to the one before or after (tldraw's keys; they no longer
nudge), and "New page" adds an empty canvas under the board. What leads
from one page to another is an item's `link`, so a drill-down is a card
linked to a page, and a way back is a card linked back: usage, not a
widget. A locked item that leads somewhere is a control, which a press
follows (`controlLead`, DESIGN-UI.md → Canvas → Item links), so a badge
needs no script. The inspector's link row offers the board's other pages as
picks. A board's page graph is read, not drawn: `boardPages` gives each
page with the ways its items lead to other pages (the item, the page, the
item shown there) and the pages that lead to it, which `describe` answers
as `pages` and `unreachable-page` walks. A convention over it — a back
badge for every page that drills in — is checked by whoever keeps the
convention, against `pages`; kb lints no one's convention.

An item's or an edge's JSON Canvas `color` is one of the palette's
(`CANVAS_PALETTE`): the format's presets `1`–`6` (red, orange, yellow,
green, cyan, purple) and the colours kb names, written by name (`blue`,
`pink`, `grey`); or a hex, painted as written. A palette colour is drawn
through its design token (`--canvas-color-<id>`), so it follows light and
dark and is the same in every skin. A name stands for its preset when read,
and kb writes a preset by its number, so other readers keep it. One reader,
`styleOf` (`@kb/canvas` `style.ts`), gives every renderer, the inspectors
and `describe` an item's colour and looks with its kind's defaults.

The canvas plane is the floor: x runs to the right and y down the page as
the top view (2D) shows them, and z points up off the floor, all in the same
units. kb's extension fields:

| On   | Field                                    | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| item | `nodeId`                                 | what the item means: the store node it stands for. Any item may carry one; a `kb-node` card needs one, and its text and tags render live from the store                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| item | `shape`                                  | what fills a `shape` item's box: `rect`, `ellipse`, `diamond`, `triangle`, `hexagon`, `star`, `cloud`, `arrow-left`, `arrow-right`, `arrow-up`, `arrow-down`, `check-box`, `sphere` or `cone`. Flat, its outline, one row of a table of outlines (`CANVAS_FOOTPRINTS`, `shapes.ts`) that every question of the shape reads; a check box is a rectangle wearing a tick, a mark of its own (`itemMarks`). With depth, the prism its outline stands as (a box, an elliptic cylinder, a diamond prism, a star block…), an ellipsoid or a cone. Any other item fills its box as a `rect`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| item | `z`                                      | elevation: the height of the item's base above the floor. Absent is 0, the canvas plane, and 0 is written as absent                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| item | `depth`                                  | how far the item rises from its base. Absent is 0, flat, and 0 is written as absent; extruding sets this and nothing else                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| item | `rotation`                               | `{ x?, y?, z? }`: how the item's box is turned about its centre, in degrees about x, then y, then z, each about the canvas's fixed axes (Blender's XYZ Euler; `@kb/canvas` `rotation.ts` owns the order). Right-handed in canvas coordinates, so with y down the page a positive `z` turns clockwise from the top, as CSS `rotate` does. An absent angle is 0, kb writes only the angles that are not 0 and each within (-180, 180], and an unturned item has no `rotation`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| item | `parent`                                 | the group the item belongs to: a `group` item's id. Groups nest, and a group carries its members — what moves, turns, scales, deletes or copies it does so to them, rewriting their world coordinates. One that names no group, or would make the item its own member, is not honoured (the item belongs to the canvas) and is kept as written. kb sets it where an item is placed or let go: of the frames no smaller than it whose face holds its centre seen face-on (carried along the frame's normal onto its plane: a frame on the floor holds what stands over it, one stood up as a wall what is laid on its face), the one nested deepest (then the one drawn on top), or none (`@kb/canvas` `membership.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| item | `link`                                   | where the item leads when it is followed: `{ url }`, an address outside kb that a link may open (`@kb/model`'s `isLinkAddress`: a web page, a mail, a file or an app's deeplink, never script or data), or a place in kb — `{ node }` (a canvas, so a page, or any other node), `{ node, item }` (an item on that canvas, shown and selected as it opens) or `{ item }` (an item on this canvas). Any other value is kept as written, unread. A link to a node is a reference (below). Followed with ⌘↵, the inspector's Follow, or the link mark the item wears on the canvas; a canvas opens at `/canvas/<id>/<item>`, any other node as itself (`canvas-links.ts`). Absent, the item leads nowhere                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| item | `url`                                    | a `link` item's web page (JSON Canvas's link item). It is drawn as a card naming the page from its address alone — its last path segment as words over its host (`linkCard`, `links.ts`); kb never fetches the page — and it leads there: a link item's address and any item's `link` are one answer (`itemLead`), the item's own `link` first, an address no link may open (`isLinkUrl`) leading nowhere                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| item | `billboard`                              | `true`: in 3D the item's face turns to the camera. A flat item is drawn and picked standing square to the screen, rising from where it lies (from the top it is its footprint, so its `rotation` is not drawn); a solid keeps its body and shows its face in front of it, as a sphere's or a cone's always does (`faceStands`). Absent is false, and it is written only when set                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| item | `locked`                                 | `true`: the item is held where it is. No act that takes items takes it — a drag, a nudge, a turn, scale or resize, an arrangement, a group or ungroup, delete — and neither a marquee nor select-all gathers it; one question, `freeItems`, answers which items an act may take. It is still pressed, inspected, copied and unlocked (⇧L, or the inspector), and it rides with a frame that holds it, as any member does — but a frame deleted round it leaves it standing, with what it holds, settled into whatever still holds it (`deleteItems`). The inspector holds its place too: its height and turn are read-only while it is locked, and its looks, words and node stay editable. A verb that would take it is refused; `promote`, which changes what a card shows and not where it stands, takes it as the inspector does; `tx.apply` writes it as given. Absent is false, and it is written only when set                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| item | `style`                                  | `{ fill?, dash?, size?, font?, align?, valign?, opacity? }`: how the item looks beyond its colour. `fill` is its ground: `none`, `semi` (a wash of its colour over the page ground) or `solid`; `dash` its outline: `solid`, `dashed`, `dotted` or `none`; `size` (`s`, `m`, `l`, `xl`) how large its words are set and how heavy its outline is; `font` the face its own words are set in (`sans`, `serif`, `mono`: the design system's faces); `align` (`start`, `middle`, `end`) and `valign` (`top`, `middle`, `bottom`) where they sit; `opacity` how opaque the whole item is drawn, 0 to 1. An absent look is its kind's default — a frame is a dashed outline with no fill and small words, a shape's words sit in its middle, everything else is a solid outline over a washed ground at `m`, set from the top left — and kb writes a default as no look at all, and no `style` once none is left. Ground and outline apply to an item that draws its own (a text card, a shape, a frame, a card); face and alignment to words that are its own (not a card's, which are its node's). A key or a value kb cannot read stays in the object until kb writes that key (`@kb/canvas` `style-fields.ts`)                                                                                                                                                    |
| item | `file`                                   | a `file` item's picture (the JSON Canvas field, typed): the `assets/…` path `asset.upload` answers with, the same one markdown's `![](assets/…)` names, so a picture on a canvas and in a note are one asset. Only an `assets/…` image is drawn as a picture; any other file — a URL elsewhere included, which would make every viewer fetch it — shows its path. Its `subpath` round-trips as an unknown field                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| item | `points`, `closed`, `fromHead`, `toHead` | a `path` item, kb's own type: a line through `points` (two or more `{ x, y }` anchors of its box, 0–1 across and down it, in the order it runs), so it moves, resizes and turns as its box does. `closed: true` joins its last point to its first, and only a closed one is filled; an open one's ends wear `fromHead`/`toHead` (`arrow`, `open`, `dot`, `diamond`, `bar`; absent, none) — the heads an edge wears, read and written by the one reading of an end edges use (`headOf`, `withHead`). Its outline is its line, drawn as heavy as an edge at each size; it is picked by its box, and its points are set by the format or the `place` verb, not dragged (both named gaps in the parity plan). Points kb cannot read leave it an item of a type kb does not know, kept as written. `freehand: true` says it was drawn by hand: its line runs smoothly through its points (Catmull–Rom, `smoothThrough`, the one smoothing every painter and the export draw it by) rather than straight between them; a stroke becomes one over its bounds, its points kept a step apart (`freehandItem`). `highlight: true` makes it a highlighter's stroke: wide by size, translucent (its paint's opacity), yellow unless its paint names a colour, and painted before its siblings, behind what lies with it (`paintOrder`). A line's ends and corners are round |
| edge | `fromAnchor`, `toAnchor`                 | `{ x, y }`, each 0–1 across and down the item's box: where the end meets its item, carried out from the box's centre onto the outline its shape draws (`@kb/canvas` `edges.ts`). Absent, the end meets its side's middle (JSON Canvas's `fromSide`/`toSide`, right leaving and left arriving by default); kb writes the side nearest an anchor beside it, so other readers keep the coarse form                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| edge | `route`                                  | how the edge runs between its ends: `curve` (JSON Canvas's bezier out along each end's side; absent is this), `straight`, `arc`, or `elbow` along the canvas's axes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| edge | `bend`                                   | canvas units: how far an `arc`'s middle stands off the straight line, to the left of the way it runs (negative: to the right; absent, a fifth of the way across), or how far an `elbow`'s middle run is moved off centre (absent, halfway). Other routes ignore one read (`routeBends`); kb never writes one there: `connect` refuses it, and a reroute to such a route drops it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| edge | `fromHead`, `toHead`                     | which head an end wears when JSON Canvas's `fromEnd`/`toEnd` says it wears one: `arrow` (absent is this), `open`, `dot`, `diamond` or `bar`. kb writes `fromEnd`/`toEnd` as `arrow` for any head and `none` for none, and a head only when it is not the arrow, so other readers draw an arrow where kb draws another head                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| edge | `style`                                  | the item `style` object; an edge draws its `dash` (`none`: no line, its heads and label standing alone), its `size` (how heavy its line and how long its heads) and its `opacity`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| edge | `kbLink`                                 | the one-shot native bind of a drawn edge ([INSPIRATIONS](INSPIRATIONS.md): edges are drawings)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

A `pose` is `{ x, y, z, zoom, yaw, pitch, fov? }`: the point looked at,
screen pixels per canvas unit on the plane through it, the turntable orbit
about it in radians (yaw turns about z; pitch runs from 0, looking straight
down, to π/2, level with the floor), and the lens as a vertical field of view
in degrees, 0 orthographic. A pose without `fov` is seen in perspective.
Every item is a box — its footprint, its `z` and its `depth`, turned by its
`rotation` about its centre — and its shape
fills it (the shape table, `@kb/canvas` `shapes.ts`). In 3D, `z` is a real
axis; from the top, items paint by the height of their top surface
(`z + depth`, a turned item's highest corner) and then in document order,
which bring-to-front and send-to-back rearrange; at one height a group
paints before its members, whatever their order. An agent sets height,
volume and turn the way it moves a card: it writes `z`, `depth` and
`rotation` on the item and applies the document; a solid preset (box,
pillar, sphere, cone, slab, wall) is nothing but a shape item with depth.

#### Camera

How a canvas is looked at is view state, not content, so it is not the
document's: it is a setting of the canvas view node (`canvas.page`) that
shows the canvas (`camera.ts`). A view node holds it as two fields: the
projection it opens in, `sys.f.canvas.projection`, one of that field's two
option children (2d, 3d), and the 3D pose it was last looked at from,
`sys.f.canvas.pose`, one JSON value. No projection is 2D. Two views of one
canvas each keep their own, and writing a camera never rewrites the
document, so the undo history never holds it.

A view node names its canvas by being shown for it (the canvas view's `id`
is the node it is shown for, its item the route's). A canvas opened with no
view node named (`/canvas/<id>`, an agent's `ext.canvas.describe`) is looked
at through its own: the first of its views that is a canvas view
(`canvasViewIdOf`). The page writes the camera it is set to onto that view
node once gestures pause, only the fields that change; a canvas that names
no canvas view gets one proposed for it, as `view.propose` would, the first
time its camera is set. An agent sets it the same way: `view.propose` with
the canvas view, or a field write on the view node.

Documents written before the camera moved carry it under their own `camera`
key, which the document keeps as a field it does not read.
`ext.canvas.camera.migrate`, run on purpose as `views.migrate` is, moves each
onto the canvas's view node (proposing one where the canvas names none) and
takes the key out of the document in the same write, one planned write per
canvas; a view node that already holds a camera keeps its own, and running
it again writes nothing.

#### Comments

A comment is a node (`comments.ts`), as tldraw's comments are threads on
the canvas. A thread is a `#comment` node (`sys.tag.comment`, the canvas
family's) whose text is what it says; its replies are its children,
`#comment` nodes too, in order. It is placed under its canvas in the
outline, which shows it as it shows any child; what it is on is its fields.

- **Where it is pinned.** `sys.f.comment.canvas` (ref) names the canvas, so
  the thread is the canvas's backlink. Its pin is exactly one of: a node
  (`sys.f.comment.node`, ref), pinned on every card of the canvas that
  shows that node and a backlink of the node too; an item that is no card,
  by id (`sys.f.comment.item`); or a point on the canvas,
  `sys.f.comment.at` as `x,y`. A comment on a card is on the card's node, so
  no copy of the card's node is kept: the pin is found from the node.
  These are ref and text fields like any other, so the reference relation
  reads the thread through the ref-value carrier every field has, with no
  carrier of its own.
- **Resolved** is an option field, `sys.f.comment.state`, whose options
  (`open`, `resolved`) are its children; resolving or reopening is writing
  it, as any option field is written.
- **Who wrote it** is not recorded, since the store keeps no writer for a
  node: a comment shows what it says, and the thread panel, where a comment
  is shown, carries the gap (`01M54GBYH3K67TAW016HFCJHBC`).
- **Lost pins.** An open thread whose node is on no card of its canvas, or
  whose item is gone, has lost its pin: it stays on the canvas, pinned
  nowhere, and is linted `orphan-comment` until it is pinned again or
  resolved. A resolved thread is history and is not flagged; a point is
  never lost. A write that takes a pinned card away therefore answers the
  orphan in its `lints.new`.
- **Reading them.** `CanvasWorld.threadsOn` gives a canvas's threads with
  their pins, state and replies; `describe` lists them (`comments`).
- **Writing them.** `ext.canvas.comment` writes a comment, as the page's
  comment tool and thread panel (DESIGN-UI.md → Canvas → Comments), an
  agent and a script all do: a new thread `on` an item (a
  card's thread is on its node) or `at` a point, or a reply to any comment
  of a thread on the canvas (`replyTo`), under the comment it answers.
  `commentWrite` is the one statement of what that writes — the parent,
  the fields, the thread — and the verb writes it as `node.add` writes a
  node. It refuses an item the canvas does not hold and a reply to a
  comment of no thread on it. Resolving or reopening is `node.update` of
  `sys.f.comment.state`, as any option field is written. It is an ordinary
  write, not configuration: an agent comments, replies and resolves with no
  approval. A script comments only within its subject
  ([Grants](#grants-and-the-script-actor)): the verb's `targets` are the
  canvas and the comment it answers, the commit bounds what the comment
  points at, and the threads it answers are those it may read. So a thread
  a person filed elsewhere in the outline is past a script's reach even on
  the script's canvas, and so is a card whose node its subject does not
  hold, since a card's thread is a reference to that node.

#### Agent verbs

An agent that cannot see a canvas edits it by relation, never by working out
a coordinate (plan 2026-10-02, decision 16). The verbs are `ext.canvas.*`
actions (Operations), so every surface lists them and the guards decide
about them like any action's: a guard's `match` names one by its id, the
family by `ext.canvas.*`, or every write. Each is a pure function in
`@kb/canvas` over the document, resolved through the code a person's
gestures go through — the one transform (`transformItem`), surface snap
(`snap.ts`), membership and the drop rule (`membership.ts`), placing on a
frame's face (`placedOnFace`), the edge record the pointer's edge drag makes
(`connectItems`) — and each write is one `commitCanvasEffect`: one store
transaction, one step of an open canvas's history. A verb hands it a plan,
not a document: the plan reads the stored document (`readCanvasEffect`) and
every node it rewrites beside it (a bound edge's source, a promoted card's
node, another page that takes items) inside `GraphWrites.commit`, so it is
made again over each attempt's graph and a write another process made
meanwhile is kept (`canvas-concurrent.test.ts`, over every store backend).

- **Relations read both ways** (`relations.ts`). Directions are the canvas's
  own axes — left and right along x, north and south along y (north up the
  page), above and below along z — never the camera's or an item's own, and
  a turned item is compared by the box bounding it along them (`boxBounds`;
  `GAP [[01M42Q9GJKTE064D3SG8JEPA4M]]`). `describe` says "a is `side` of b, `gap`
  apart" exactly when `place` would have put a there: the side along which
  their bounds stand farthest apart (`directionFrom`), and two items that no
  direction parts overlap (`overlaps`). A flat item at a solid's base is in
  it; one on its top rests on it (`restingOn`, what surface snap stands it on).
- **`describe` names the scripts that run on the canvas**: its board's, then
  its own, each with its grant and whether a person trusts it, as the code
  family lists them (`ext.code.script.list`, asked through `CoreInvoke` as a
  read). While no family keeps scripts it names none (Sandbox → Scripts).
- **`place`** makes or moves items `near` another on a side with a gap
  (level with it, its base aligned with the target's), `on` one (centred,
  standing on its top), `in` a frame (row by row, clear of its members; on a
  frame that stands, laid on its face), or `at` plain coordinates (landing as
  a carry lands when no height is given). A spot that is taken steps further
  out by the grid until clear. A moved item carries its members (`editItem`)
  and belongs where the drop rule says; one placed `in` a frame that cannot
  hold it is refused. A new item is a preset with words (`makeItem`), and
  may be made in a colour (a palette name, a preset or a hex) and looks
  (`style`); a `line` or an `arrow` may be given its points and heads
  (`line`).
- **`arrange`** lays items out as a row, column, grid, ring or stack, or as
  layers whose height follows a field's value on each item's node; lines
  their edges up on the box round them (`layout: "align"`, `edge`: `left`,
  `centre`, `right`, `top`, `middle`, `bottom`) or spreads them so the room
  between neighbours is even (`layout: "distribute"`, `axis`: three items
  or more, the ones reaching furthest each way standing still, so the set
  keeps its extent); moves them
  in the paint order (`order`: `front`, `back`, `forward`, `backward`,
  `orderItems`); or mirrors them through the middle of their box (`flip`:
  `x` or `y`, `flipItems`: each centre, turn and line's points mirrored, and
  the edges they meet kept on the mirrored side or anchor, and an edge
  mirrored whole bowed the mirrored way: an arc's `bend`, and an elbow's
  along the flipped axis, negated, `mirroredEdge`). One call is
  exactly one of a layout, an order or a flip, and a layout is refused a
  param it does not read or fewer items than it lays out (`LAYOUT_TAKES`)
  rather than ignoring them; an item a layout leaves where it stands is not
  touched. A frame carries its members through each, and the keys (⌥A,
  ⌥⇧H, `]`, ⇧H and the rest) reach the same functions; a key asking an
  arrangement the selection cannot take does nothing.
- **`connect`** draws an arrow between the sides facing each other, or
  between the sides or precise anchors it is given; routed as JSON Canvas's
  curve, straight, an arc or an elbow (`route`, `bend`), each end bare or
  wearing a head (`fromHead`, `toHead`: `arrow`, `open`, `dot`, `diamond`,
  `bar`, or `none`), in a colour and line looks (`style`: `dash`, `size`,
  `opacity`). `bind` also sets a ref field on the source's node, once, in
  the same transaction: a field a relation to the arrival's node can be
  typed as (`relationFieldFit`), and nothing else. What the format would not read back is refused
  before any write: a colour that is no palette name, preset or hex
  (`canvasColor`), a line's points the format would not read
  (`parseLinePoints`, through `withLine`), a card with no node or a picture
  with no asset named.
  **`group`** gathers items into a frame a grid step round them, as ⌘G does;
  **`ungroup`** takes frames apart. **`promote`** makes a node of a text
  card's words (no parent, node first: D6), and the card shows it.
  **`comment`** starts a thread on an item or at a point, or replies to
  one ([Comments](#comments)).
- **`edit`** changes items in place by id, as tldraw's `updateShapes`,
  `deleteShapes`, `translateShapes` and `moveShapesToPage` do, so an
  agent or a script never sends a whole document to change one card
  (`@kb/canvas` `edit.ts`). An `update` sets an item's words (a text
  card's text, a shape's or frame's label; a card's words are its node's,
  and are refused), colour, looks, link, lock, node or size, each by the
  writer the inspector uses, `null` taking a value away (`patchItem`); a
  `move` is the nudge, by a delta, its groups' members carried and what it
  lets go of settled by the drop rule (`nudgeItems`, the one the arrow
  keys make); a `delete` takes items as Delete does, with their members
  and the edges that meet them, and edges by id (`deleteItems`); a
  `toPage` takes items to another canvas where they stand, with their
  members and the edges among them, an edge to one left behind going with
  them (`takeItems`, `landItems`, which refuses an id the page holds).
  Edits are made in order against the stored document and written as one
  canvas write, with the other page beside it in the same transaction. A
  move, a delete, a move to a page and a resize refuse a locked item
  (`requireItems`, the one refusal every verb that takes items makes);
  its words, looks, link and node stay editable, as the inspector's are.
  Making an item is `place`'s, which takes the new item's id.
  `place` (moving), `arrange`, `group` and `ungroup` refuse an item that is
  `locked`, naming it; `promote` takes a locked card, since it changes what
  the card shows and not where it stands; `describe` reports it
  (`locked: true`).
- **Lints** (`lint.ts`): `overlap` (one of the two a solid), `floating`
  (raised with nothing under it and no frame face it lies on),
  `missing-end`, `missing-node`, `dead-link` (a `link` to a node the store
  does not hold, or to an item its canvas does not hold),
  `unreachable-page` (a page of the canvas's board that no chain of links
  leads to from the board; every page of the board says so),
  `missing-group`, `outside-frame`, `orphan-comment` (an open comment
  thread whose pin is gone from the canvas, [Comments](#comments)). A lint
  reads kb only through a `CanvasWorld` (`world.ts`: a node's text, a
  canvas's document, the outline round it, the comment threads on it),
  which both hosts build from the nodes they hold with
  `canvasWorld`; a write lints the document before it in the kb before it,
  and the one it writes in the kb it leaves. Every
  canvas write — `tx.apply` included — answers `lints: {new, resolved}`,
  and `ext.canvas.lint` reads them.
- **`describe`** gives each item's kind, words and box (in focus, also its
  link, its colour by name, the looks it draws that are not its kind's defaults, and
  a line's points, closing and heads in the shape `make.line` takes) and
  the relations — a `linked` one with the edge's sides or anchors, route
  and bend, heads, colour and looks where they are not JSON Canvas's
  defaults, in the words `connect` takes —
  `on`, `in`, `linked` and `near`, at three levels of detail: the items in
  focus (the `focus` asked for, else the open tab's selection, else what it
  shows) in full, the rest on screen blurred to what and where, and what is
  off screen counted per frame. With no tab showing the canvas, every item
  is in full. It also gives the lints, the board's page graph (`pages`),
  the camera and the tab's screen.

#### Export

`ext.canvas.export {canvasId, format}` answers a canvas as a file another
tool opens: `{format, mediaType, text}`. It is a read, and writing the text to
a file is the caller's.

- **`json-canvas`** is the stored document (`stringifyCanvasDoc`): JSON
  Canvas 1.0, with kb's extension fields and every field kb does not read
  kept as they are, so it reads back whole.
- **`svg`** is the canvas's top view as one standalone SVG, painted by the
  family's SVG painter (`canvasSvg`, `@kb/canvas` `svg.ts`). The painter
  lives in the family's shared package, not in core: a painter belongs to
  the view that paints with it. It paints from the model both projections
  paint from (`itemPaint`, `edgePaint`, each tone said as CSS by `toneCss`)
  and places things by the rules they place by (`itemOutline`, `topFace`,
  `edgeRoute`, `edgeHead`, `paintOrder`). The look contract holds it beside
  the 2D and 3D projections (DESIGN-UI.md → Canvas → Looks are one paint), so
  the export cannot drift from what people see.
  - Colours, type steps and faces are said through the design tokens, as the
    DOM says them. The file's own `<style>` gives each token its
    default-system value (`COLOR_TOKEN_FALLBACKS`, `TYPE_STEP_FALLBACKS`), so
    it renders anywhere, and a page that defines the tokens repaints it.
  - A card's words are its node's name (`nodeName`), as every surface that
    takes only a string says it. A card with nothing to show says what it
    is (`barePaint`). A picture is referenced by its asset
    path, not embedded, since the asset port does not read. Only kb's own
    pictures are drawn, by the rule the page draws by (`isPictureFile`:
    `assets/…` and an image extension); any other file is never fetched by
    whoever opens the file. Words are broken into lines by an estimate of
    their width, which the DOM measures instead, and a character XML 1.0
    may not hold is dropped, so the file always parses.
- **`png`** is not offered. No SVG rasteriser runs under Bun without a native
  dependency (GAP 01M54EPF1QB5MKA6WRK9DF2X1Y); rasterise the SVG, or use
  `ui.capture` on an open tab.

#### Import

`ext.canvas.import {path, name?, parent?}` brings a tldraw board into kb,
one way: nothing of tldraw's format is kept, and there is no export back
(research `docs/research/2026-10-28-canvas-tldraw-parity.md`, D4). The file
is a `.tldraw` archive (a ZIP holding tldraw-sync's `db.sqlite`, whose
`documents` table keeps each record's JSON) or a `.tldr` file (JSON whose
`records` they are); reading it is `ext-canvas`'s `tldraw-file.ts`, and the
lowering is `@kb/canvas`'s pure `tldrawBoard`, so any source of tldraw's
store records can use it.

- The first page by tldraw's page order is the board, filed under `parent`;
  the others are its pages. Everything is one transaction, planned inside
  `GraphWrites.commit` over each attempt's graph (the parent's children, the
  fields kb already has), and the answer
  names each page, the record nodes and fields it made, its lints (each
  once), and `reported`: what kb drew differently or not at all.
- A `frame` is a frame; a tldraw `group` is no item, its members standing
  where they stand; coordinates relative to a parent become the canvas's.
  A `geo` is a shape (forms kb lacks drawn as a rect, and reported), a
  `text` a text item with no outline or ground, a `note` a text card, and an
  arrow bound at both ends an edge (anchors, heads, label and bend kept);
  one that is not is a line, and reported. Other shapes are counted in
  `reported`.
- A shape carrying `meta` beyond `drill` is a record (D1): it becomes a node
  under its page whose text is the shape's rich text as markdown and whose
  props are its meta keys, and it is drawn as a card showing that node (a
  frame keeps its frame and stands for the node through `nodeId`). A key
  is written in the field of that name when there is exactly one, it is
  the person's (no `sys.*` field: a record's key never writes kb's schema)
  and its type holds every value the board gives it. Otherwise the board
  takes its own field, named for the key and the board (`pri (Overview)`,
  then numbered), joined by the same rule, so a board imported again
  writes in the fields it made, and a family's field of a common name
  (`source`) never refuses a board. A field kb has none of is made, typed
  `number` or `checkbox` when every value is one and `text` otherwise; the
  answer names each key's field.
- `meta.drill {to, focus?}`, the owner's drill-down convention, is the
  item's link to that page and item; a locked badge with one is a control
  (Item links), so the drill-down works as it did in tldraw, and `describe`
  answers it in `pages`.
- Colours, fill, dash, size, font and alignment map to kb's nearest looks;
  black and white are kb's own ink and ground. `isLocked` is `locked`; a
  `url`, or a lone link in the words, is the item's link.
- It takes no targets: a script cannot read files, so cannot call it.

#### Run

`ext.canvas.run {canvasId, from?, rounds?}` runs a canvas as a computer,
tldraw computer's model built from kb's parts (research
`docs/research/2026-10-28-canvas-tldraw-parity.md`, D6).

- **Field bindings.** Each canvas names its input and output field definitions
  through ordinary references, `sys.f.canvas.run.inputField` and
  `sys.f.canvas.run.outputField`. They must name distinct multi-value text
  fields. Runtime writes, script setup and stored-output reads use those IDs.
  On the deliberate first run, absent bindings adopt the legacy `input` and
  `output` labels once, creating missing definitions when needed. Both bindings
  and any definitions publish in one conditional transaction before any
  component executes; contention replans against the current graph. Ambiguous
  discovery, or a present malformed, missing or incompatible reference, refuses
  without writes or execution and asks the person to choose the references.
  Existing values and custom field IDs remain intact. Later label changes and
  unrelated same-label fields cannot change an adopted binding.
- **Components and wires.** Every item that stands for a node and is an
  end of an edge between two such items is a component; each such edge
  carries the output of the one it leaves into the one it enters. `from`
  narrows a run to one component and what its outputs reach.
- **The engine is pure** (`@kb/canvas` `flow.ts`). `flowPlan` orders the
  components upstream first, ties in document order. `runFlow` hands each
  one, through a performer it is given, its inputs' latest outputs in edge
  order (an input not yet made this run reads its node's stored output). A
  component after one that failed or was skipped is skipped, naming it, as
  the workflow kit's `STOP_EXECUTION`. A flow whose outputs loop back runs
  `rounds` rounds (default 1, at most `MAX_FLOW_ROUNDS`, 8), so a loop
  ends and spends a bounded amount; an acyclic one runs once.
- **The node says how it performs**, each performer the family that owns
  the work, called through the invoke core as `describe` calls the code
  family:
  - a node that names scripts (`sys.f.scripts`, as `ext.code.script.list`
    lists them) runs them through `ext.code.script.run`, its node the
    subject: the run first writes its inputs to its `input` field, and its
    output is what they leave in its `output` field;
  - one with no inputs is a constant, its output its words;
  - any other is an instruction, its node's text, which the agent family
    performs on its inputs with one tool-less turn of the selected
    provider ([`ext.agent.complete`](#agent-packages), where `kb ui`
    hosts the agent). The instruction is the system prompt, after a
    preamble that says it is one component of a run and answers with its
    output alone; its inputs, in edge order and set apart by a line of
    three dashes, are the message; the reply is its output. The
    completion's bounds are the step's: an instruction or inputs past
    them fail it, naming why. Where no agent is hosted (`kb` CLI,
    `kb mcp`, a `kb ui` with the agent off) an instruction fails, naming
    the action, and what follows it is skipped.
- **Outputs are fields.** Each output is written to its node's `output`
  field (made at the first run, text) as its step ends, one write each, so
  every step shows on the card, reads in datalog and undoes like any edit.
  The answer is the order, the rounds, the steps performed and each
  component's last outcome.
- It takes no targets: a script cannot start a run, which runs scripts and
  spends a model. A script a run performs cannot ask the model either: the
  completion takes no targets, so its grant refuses it whatever it names.
  `canvas-run-model.test.ts` (`@kb/cli`) holds both over `kb ui`, with a
  scripted provider.

#### Scale

A canvas is built for 10x the owner's tldraw board (research D7): one
board of 40 pages, 2,000 items on a page, 1,000 record cards whose nodes
carry 10 fields, 200 pictures. `canvas-scale.test.ts` (`@kb/runtime`)
builds that board by `ext.canvas.import` and times import, a whole-page
commit, parse and stringify, `describe` (with the board's page graph),
`lint`, an `edit` and reopening the store, each against a budget four to
ten times what it measures; `bun run bench` prints the table. Whatever
reads every item against every other item goes through an index instead:
`describe`'s near neighbours through a grid of squares, the stood-on
search only over items with depth, and the import's children, arrows and
bindings by their owner.

#### Diagram

`ext.canvas.diagram {query | mermaid, flow?, name?, parent?}` draws a new
`#canvas` from structure, through the write path (`createCanvasEffect`), and
answers `{canvasId, items, edges, reported}`.

- **From a query.** Each node the datalog query's first column names is a
  `kb-node` card showing it. The edges among them are the graph family's own
  projection, asked for as a read through the host's `CoreInvoke`
  (`ext.graph.edges`, with the query's `kinds` and `includeSystem`), so a
  diagram draws the connections the graph draws and elides the scaffolding
  it elides; an elided id is reported. A typed relation's edge is labelled
  by its field and bound to it (`kbLink` native); a mention or a child edge
  is drawn bare.
- **From mermaid.** Flowchart text (`flowchart`/`graph` with TD, TB, BT, LR
  or RL) is a second parser into the same spec (`mermaidDiagram`, `@kb/canvas`
  `mermaid.ts`). A rectangle, rhombus, circle and hexagon are a rect, a diamond,
  an ellipse and a hexagon; every other box shape is drawn as its nearest, and reported. A
  link's label, heads (`o` a dot, `x` a bar, reported) and line (dotted is
  dashed, thick is heavy) are kept. Statements kb draws nothing for — a
  subgraph, a class, a style, a click — are reported by line. The text is
  read in one pass: each pattern is matched in place, and a labelled link's
  label runs to the first space a closer follows. Reading is bounded: text
  past `MERMAID_TEXT_LIMIT` (64 KiB, the action's input schema states the
  same bound; a bound on what a read costs, not on what a diagram holds,
  so a diagram within `DIAGRAM_LIMITS` whose labels are long can pass it)
  is refused unread, and reading stops the moment the boxes it
  names or the links it draws pass `DIAGRAM_LIMITS`, so two long groups
  joined by one link are refused before they multiply into their every
  pair. A box named twice in one group is one box.
- **One layout.** Both sources are one `DiagramSpec`, drawn by `diagramDoc`
  (`@kb/canvas` `diagram.ts`), which refuses a spec past `DIAGRAM_LIMITS`
  (200 boxes, 400 links) whichever source made it; a query is refused by
  the same cap before its edges are asked for. A box's rank is one past the furthest box
  linking into it, so links run with the flow; a link closing a cycle is
  drawn but does not rank. Each rank is laid out across the flow by
  `arrangeItems` (a row, or a column when the flow runs across), its boxes
  ordered by where those linking into them stand, and centred on the widest
  rank. A flow up or to the left is the flow down or to the right mirrored
  (`flipItems`). Each link is then an edge bound to its two boxes
  (`connectItems`). There is no second layout engine.

## Operations (verticals)

| Action                                                                       | Mode  | Does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------------------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `node.add`                                                                   | write | create (text, props by field name/id, parent, position, tags, and `matching`: what a query node requires, [What a match requires](#query-layer-horizontal))                                                                                                                                                                                                                                                                                                                                 |
| `node.addTree`                                                               | write | create a whole outline from text in an outline format (Tana Paste unless `format` says otherwise) in one transaction (`kb add --outline [--format]`; [Outline paste](#outline-paste--nodeaddtree))                                                                                                                                                                                                                                                                                          |
| `node.export`                                                                | read  | write nodes, and what is under them, as text in an outline format (`kb export`; [Outline formats](#outline-formats--one-tree-one-codec-each))                                                                                                                                                                                                                                                                                                                                               |
| `node.batch`                                                                 | write | node writes and field definitions in one transaction ([Batches of writes](#batches-of-writes--nodebatch))                                                                                                                                                                                                                                                                                                                                                                                   |
| `node.update`                                                                | write | edit text / set-unset props / move                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `node.delete`                                                                | write | put a node in Trash with everything under it, or delete it for good where Trash is off or it keeps nothing (`kb rm`; [Removal](#removal))                                                                                                                                                                                                                                                                                                                                                   |
| `node.restore`                                                               | write | take a node out of Trash, back where it was or to a place the call names (`kb restore`; [Removal](#removal))                                                                                                                                                                                                                                                                                                                                                                                |
| `trash.list`                                                                 | read  | what is in Trash: where each was, since when, who refers to it, and whether it can be deleted for good (`kb trash`; [Removal](#removal))                                                                                                                                                                                                                                                                                                                                                    |
| `node.purge`                                                                 | write | delete for good what is in Trash, as it was shown; declares approval required (`kb rm --purge`, `kb trash empty`; [Removal](#removal))                                                                                                                                                                                                                                                                                                                                                      |
| `node.putBack`                                                               | write | put a deleted node back as the store held it, with what was under it ([Putting a node back](#putting-a-node-back--nodeputback))                                                                                                                                                                                                                                                                                                                                                             |
| `node.get`                                                                   | read  | pull subtree to depth N, and how the node is in Trash ([Said to be in Trash](#said-to-be-in-trash))                                                                                                                                                                                                                                                                                                                                                                                         |
| `field.define` / `tag.define`                                                | write | mint field/tag nodes (sugar over node.add)                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `graph.query`                                                                | read  | raw datalog → JSON rows, and which of the nodes they name are in Trash ([Said to be in Trash](#said-to-be-in-trash))                                                                                                                                                                                                                                                                                                                                                                        |
| `graph.run`                                                                  | read  | execute saved query from `.kb/queries/`                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `graph.search`                                                               | read  | the nodes whose text or name holds a text, those in Trash only when asked (`kb search [--trashed]`)                                                                                                                                                                                                                                                                                                                                                                                         |
| `graph.changes`                                                              | read  | one page of the transactions committed after a rev, oldest first: who made each (actor, tab session, via) and the nodes it wrote or deleted, `through` the rev to read on from; `complete: false` when the tail no longer reaches back ([The transaction tail](#the-transaction-tail--the-store-records-what-changed-in-order))                                                                                                                                                             |
| `ontology.members`                                                           | read  | resolve an `#ontology` node's membership, with provenance ([Ontologies](#ontologies--a-lens-over-the-graph))                                                                                                                                                                                                                                                                                                                                                                                |
| `asset.upload`                                                               | write | write bytes to `.kb/assets/<ulid>.<ext>`, at most `ASSET_MAX_BYTES` (25 MiB, the one limit a page also checks before reading a file); returns the `assets/…` markdown path. An `.svg` is markup that can carry script, so it is kept only as `sanitizeSvg` (`@kb/model`) writes it back: read token by token, drawing kept, scripts, handlers, foreign HTML and references outside the document left out, refused when it does not read as SVG; and it is served as an image, never inlined |
| `render.view`                                                                | read  | render a docs view (a `docs.markdown` view node, by name) to html or md                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `render.views`                                                               | read  | list the docs view names available to `render.view`                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `view.openings`                                                              | read  | every way a node opens, in order (its default, its view nodes, view types with its tags' defaults first), the default marked, each with its `ui.navigate` path                                                                                                                                                                                                                                                                                                                              |
| `views.migrate`                                                              | write | rewrite a store written before view nodes to them and import `.kb/views` ([View nodes](#view-nodes))                                                                                                                                                                                                                                                                                                                                                                                        |
| `kb.manifest`                                                                | read  | list every registered action as its manifest entry (MCP's `kb_manifest`), the view catalog and the extensions ([Extension families](#extension-families)). Each action says its input and output as JSON Schema, two thirds of the listing, unless the caller asks for none (`schemas: false`), as the page does                                                                                                                                                                            |
| `extension.switch`                                                           | write | turn an extension that is not required on or off for this kb: the registry loads it, or leaves it out, from the next call ([Extension families](#extension-families))                                                                                                                                                                                                                                                                                                                       |
| `ext.docs.materialize` (alias `docs.materialize`)                            | write | render the docs views → write md (bundled extension)                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `ext.docs.check` (alias `docs.check`)                                        | read  | materialize to memory, diff vs disk (bundled extension)                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `ext.canvas.tx.apply`                                                        | write | apply a JSON Canvas transaction to a `#canvas` node (bundled extension); answers the lints it made and cleared                                                                                                                                                                                                                                                                                                                                                                              |
| `ext.canvas.describe` / `ext.canvas.lint`                                    | read  | a canvas in words, at three levels of detail / its lints ([Agent verbs](#agent-verbs))                                                                                                                                                                                                                                                                                                                                                                                                      |
| `ext.code.script.list`                                                       | read  | the `#script` nodes some nodes name, each with its grant and whether a person trusts it (Sandbox → Scripts)                                                                                                                                                                                                                                                                                                                                                                                 |
| `ext.code.script.run`                                                        | write | run a trusted `#script` once against a node until it is quiet, its calls the script's (Sandbox → Scripts); declares approval required                                                                                                                                                                                                                                                                                                                                                       |
| `ext.canvas.place` / `arrange` / `connect` / `group` / `ungroup` / `promote` | write | edit a canvas by relation, one write each ([Agent verbs](#agent-verbs))                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `ui.screen`                                                                  | read  | the open UI tabs' screen state, most recently active first ([Screen state](#screen-state))                                                                                                                                                                                                                                                                                                                                                                                                  |
| `ui.navigate` / `ui.select`                                                  | write | open a node or route, or point a canvas camera / set the selection or focus in a UI tab ([Screen state](#screen-state))                                                                                                                                                                                                                                                                                                                                                                     |
| `ui.capture`                                                                 | read  | have a tab's canvas draw a view as a PNG, kept under `.kb/captures/`, the camera left where it is ([Screen state](#screen-state))                                                                                                                                                                                                                                                                                                                                                           |
| `sandbox.trust` / `sandbox.untrust`                                          | write | trust, or stop trusting, sandboxed code on this machine by its digest; trusting declares approval ([Sandbox](#trust))                                                                                                                                                                                                                                                                                                                                                                       |
| `sandbox.trusted`                                                            | read  | which of these code digests a person trusted on this machine ([Sandbox](#trust))                                                                                                                                                                                                                                                                                                                                                                                                            |

What a delete takes, and what Trash keeps, is stated in [Removal](#removal).

### Conditional text edits

A `node.update` may require `expectedText`, the complete source text the
edit was based on. The shared planner refuses the whole edit with a
`conflict` when the node holds different text. A planned commit checks
the same condition again each time the store moves and the edit is
planned again. A call in a batch reads the text left by its earlier calls.

It is for a text read before the call was made: an agent's that read a node
and then writes it, an undo step's, a command's that worked on the text for
a while. What a call finds and replaces as it commits is not said here but
in its `seen` ([Action registry](#action-registry) → What a call saw).

### Putting a node back — `node.putBack`

`node.putBack` takes back a delete that was final (its `outcome` was
`deleted`); what went to Trash comes back with
[`node.restore`](#taking-a-node-out-of-trash--noderestore). It takes `{nodes,
parent, position?, force?}`: the node, then every node that was under it, each
whole, as the store held it, and the place the node goes to. They come back as
they were: their values, their dates, their ranks where those still fit, and
the keys this kb does not know. Nothing is worked out of them, as `node.add`
does of what it is told: no name is resolved, no child tag or filled field is
added. A child that is not among `nodes` is left out of the list that names it,
since it is gone or stands somewhere else.

One of `nodes` that is in Trash was kept when the others went: someone had
written in it by then, or referred to it. It is moved out to the place it is
given, and is not written over: it holds what it holds by now, and what was put
under it since comes with it. So a page that thought all of them gone gets all
of them back.

What the nodes held is not judged, since it is not written now. A store may
hold what no write of today could make (a value that names a node deleted
since, a field and an older node that uses it, a form an earlier kb wrote), and
a delete of it must have a way back. Everything else about the write is judged
as any write is: the outline stays a forest, no id is taken twice (one of
`nodes` that is there and not in Trash is `ambiguous`), the parent is there,
and locks, the system-write rule and the commit guards hold. So a node that
holds a value under someone else's lock comes back only inside the holder's own
call, or once the holding extension is switched off. A value another call of
the same batch adds is a new one, and is judged as one (`txIntegrityError`'s
`putBack`).

kb keeps the ids a transaction deleted and not what they held, so it takes
its caller's word for it. The action declares no `targets`, so a script
cannot call it (Sandbox → Grants).

### Batches of writes — `node.batch`

`node.batch` takes `{calls, ids?, force?}`, where each call has an
`{action, input}` naming `node.add`, `node.update`, `node.delete`,
`node.restore`, `node.putBack`, `field.define` or `tag.define`. It commits the calls in one
transaction. The outline uses it to tag, move or delete a multi-row selection
(DESIGN-UI.md → Outline editor, "A selection is a range of rows"). An agent
can use it to retag query results, and a script can call it through
`kb action-invoke`. Each call's
input is that action's own input, read by its own schema, less `force`,
which the batch states once for the whole commit; a `node.add` names its
`parent` (`null` for the top level), since a batch decides the place of every
node it adds, and never asks the capture target for one. For the same reason a
`node.restore` that finds no place to go back to is refused there, unless `to`
names one. A batched `field.define` or
`tag.define` names its id so later calls can reference it, and is planned
by its action's own definition planner (`fieldDefinitionInput`,
`tagDefinitionInput`), so a tag made in a picker and the rows it tags are
one transaction: a refused tagging leaves no tag behind.

The calls are planned in order over one working state of the nodes, each by its
action's own planner, and it takes each call's writes before the next is
planned, so a later call sees an earlier one: two moves into one parent at
`position` and `position + 1` land in that order, and an update of a node an
earlier call deleted is refused as `not_found`, while a delete of a node
already gone deletes nothing, as `node.delete` does. The state takes with each
call what a commit of it alone would say of where a node in Trash was ([What
Trash is](#what-trash-is)), so the calls leave the nodes as they would one by
one: a node a call put in Trash is one a later call can put back. Whether a
deleted row keeps nothing is judged on that state too, together with the
deletes right after it ([Removal](#removal)). The rules about the commit judge
what the callers wrote, and the commit writes the rest (`PlannedWrite.says`). A
call finds a virtual node (a saved query, read from its file) as its action
does alone, so the commit refuses a batch that writes to one, as it refuses the
action. A failure names its call (`call N:` in the message, `details.call`,
0-based), with the call's own message beside it (`details.reason`), which is
what a page shows a person. Any failure writes nothing. The answer is `{ids,
removed}`: each call's node, and what became of each one a `node.delete` named
([Removal](#removal)), both in call order. The result is committed once
(`persistPlannedEffect`): one integrity check, one approval and guard decision
over all of it, one transaction-tail record, one undo step. Over a store that
moved while it was planned, the whole batch is planned again, as `node.addTree`
is.

A `node.update` can name fields in `requireUnset` to require that they
currently hold no values, or in `requireSet` to require that they hold one.
A failed precondition is a conflict, checked again over the current graph
whenever the batch replans.

The output is `{ ids }`, each call's node in call order. `ids` in the input
is the same list, one id per call: a `node.add` that names no id of its own
is created with its call's, and one is minted when the list is omitted; a
list of another length is refused. It is the batch's `mints` key, so a page
that commits a batch first pushes the ids its commit answered and the server
creates the nodes the page shows, as `node.addTree` does. The action declares itself a batch of its parts
(`batchOf`), so a guard on any of them governs it, decided with each part's
own mode ([Action registry](#action-registry)). It declares no `targets`,
since its nodes are inside its calls, so a script cannot call it (Sandbox →
Grants). It is in the isomorphic registry: the page's invoke, the CLI
(`kb action-invoke`), MCP (`node_batch`), WebMCP and the sidebar agent reach
the same handler.

### Outline paste — `node.addTree`

`node.addTree` takes `{outline, format?, parent?, position?, ids?,
createFields?, unresolved?, force?}` and
creates every item of the outline as one transaction. The text is read by
the reader of `format` (`tana`, Tana Paste, when omitted), and every format
that reads makes the same tree
([Outline formats](#outline-formats--one-tree-one-codec-each)), so what
follows holds whatever the text was written in. Each item is planned by
`node.add`'s own planner (`planNodeAdd`): the same tag and field resolvers, value parser
(`parseTypedValue`), cardinality, placement and sys.* guard. The plans fold
over one working graph ([The plan graph](#the-plan-graph): `IndexedNodes`,
kept current as each step puts its upserts in), so each add
sees the ones before it. Planning therefore costs the outline's size, not the
outline times the store, and each top-level item placed at the roots costs a
binary search. Two things go
beyond a `node.add`, and both happen before an item is planned. First, refs
in text and values are resolved and rewritten (below), and a dangling ref is
refused, which `node.add` never checks. Second, a field that holds one value
and is given a second by one item is refused at that line, where the commit's
integrity check would refuse it with no line. The result is committed once
through `persistEffect`, so the integrity check runs once over the whole
tree, the transaction tail gains one record, and undo takes it back in one
step. A failure that belongs to a line writes nothing, and its message
starts `outline line N:` (`details.line`). Only the commit's own checks, the
integrity check and approval, answer for the outline as a whole.

**`unresolved` says what a name that is not here does.** `"refuse"`, the
default, refuses the whole outline: a caller that wrote `#design` meant a tag,
and is told there is none. `"text"` is for text nobody wrote for kb, such as a
list a person pastes: a tag, a field or a ref that names nothing stays the text
it is written in, and the rest lands. Nothing is made for it.

- A `#tag` stays where it is in its item's text. So does one that names a
  node that is no tag.
- A `name:: value` line stays a line: an item of its own, the lines under it
  its children, or a further line of its item's text when it has no bullet. That holds for a
  field that is not here, for a value its field cannot hold, and for a line no
  field may be on (at the top level, with no value, under a value).
- A ref becomes its words: its label, or its target as written. So does one
  that two items share.
- A directive (`%%…%%`) is text.

What names something is read exactly as `"refuse"` reads it. The answer lists
what stayed text under `text`: each one's `kind` (`tag`, `field`, `ref`), its
line and its words. Lines that do not nest are refused either way, and so are
the tags and fields of a JSON tree, which are not written in a text they could
stay in. With `createFields` a missing field is made, not left.

The optional `ids` supplies one id per item in tree order (an item, then its
children). If omitted, the action mints them. The output gives these `ids`
and `lines` (each item's 1-based source line → its id). Top-level
items go under `parent` (the forest roots when omitted) at `position`,
`position + 1`, …, or at the end, where one `node.add` would put the first.
The action declares itself a batch of `node.add` (`batchOf`), so approval
decides it as `node.add` too ([Action registry](#action-registry)). The
syntax belongs to the format's pure reader, which a family may check an
outline it ships against. The action is in
the isomorphic registry, so the CLI (`kb add --outline <file> [--format
<id>]`, `-` for stdin), MCP (`node_addTree`), WebMCP, the sidebar agent and
the page's own invoke all reach the same handler.

The grammar is Tana Paste's format, a subset of Tana Paste:

- An optional first line `%%tana%%`. Blank lines are skipped. CRLF reads as LF.
- Every other line is a `- ` item (a bare `-` is an empty item). Indentation
  nests. Spaces, tabs or both work, provided every child of one line has the
  same indent. Any other indent is refused at its line: one between two
  levels, siblings that mix tabs and spaces, or a line indented less than the
  first item.
- `#tag` and `#[[multi word tag]]` at the start of the text or after
  whitespace are removed from the text and applied as tags by name or id, as
  `kb add --tag` does. A bare name is letters, digits, `_` and `-`, with `.`
  allowed inside it but not at its end (`#v1.2` is one tag, while `#todo.`
  is `todo` followed by a full stop). A tag that does not exist is refused,
  because no surface mints tags implicitly.
- An item whose text is `name:: value` is a field of the item above it, not a
  node. `name::` followed by nested `- value` items holds several values, and
  an inline value may be combined with nested ones. Each value is read as the
  field's declared type, as `--prop` does. A field that does not exist is
  refused, and `kb add --outline --create` (`createFields`) defines it in the
  outline's own transaction, as `kb add --create` does. `::` makes a field only when whitespace or the end
  of the line follows it, so `a::b` stays text.
- `[[id]]` and `[[id|label]]` in text and in values are the ordinary ref form
  ([Data model](#data-model--everything-is-a-node)). A target that is a stored
  node's id is kept as written. Otherwise it must be the exact text (tags
  removed) of one item of the same outline, earlier or later, and it is
  rewritten to `[[<new id>|label]]`. A ref field's value is one ref: a token
  on its own, or a bare id or item text (`owner:: Ada`). A field whose
  options are its children (an option set, [Kinds, roles and
  options](#kinds-roles-and-options)) also takes an option's text
  (`status:: doing`), as its picker names it, since the set is the field's
  own and closed; a text two of its options share is `ambiguous`. Text
  around a token is refused. **An unresolved ref fails the whole outline** (`not_found`), and
  a name two items share fails it (`ambiguous`), unless `unresolved` is
  `"text"`. No ref is guessed by
  searching existing nodes' text, and no ref creates a node.

Kept as text, because kb gives none of them a meaning: todo checkboxes
(`[ ]`, `[x]`; a task model is a choice, not universal), headings (`!! `,
`# `), inline markdown, and a `#tag` inside a field value. A `#` that does not
start a word (`C#`, a URL's `/#frag`) is also text.

Refused at their line (unless `unresolved` is `"text"`, above):

- Tana dates (`[[date:…]]`); write the date as a date field's value instead.
- Other `%%…%%` directives.
- Any line that is not a `- ` item: paragraphs, multi-line text, `*` or
  numbered bullets.
- A field with no value, a field directly under the top level, and a field
  used as another field's value.
- Children under a field value. Tana and Logseq let a value be a node, but kb
  does not.

Prior art. **Logseq and Roam** markdown outlines share this grammar's core
(`- ` nesting, `#tag`, `#[[tag]]`, `key:: value`, `[[ref]]`), so Markdown and
Logseq read it loosened rather than as a second grammar ([Outline
formats](#outline-formats--one-tree-one-codec-each)). Where they differ
beyond that, the difference is refused or kept as text, never translated.
`((block-uuid))` refs and Roam `{{macros}}` stay text, except that a macro
wrapping a ref, like `{{[[TODO]]}}`, is refused as an unresolved ref. A page
ref that names no item is refused instead of creating a page. **OPML** is
parked: it needs an XML parser in the isomorphic domain, and its attributes
map to nothing past `text`. When it is wanted, it is one more codec over the
same tree, not a second write path.

`--create` (`createFields`) defines missing fields in the outline's own
transaction, as it does for `kb add`, so the all-or-nothing promise covers
them too: an outline that fails leaves no field behind.

### Outline formats — one tree, one codec each

A family in the build declares `textFormats` on its shared declaration.
Each format has a unique `id`, a `label`, a `mediaType`, a writer and,
when it can be read, a reader. Both work on one interchange tree,
`@kb/outline-paste`'s `OutlineItem`, with the stored text (markup and ref
tokens kept), tags, fields with raw values, and children.

The build folds these declarations once for the CLI, the action schemas
and their tool descriptions, and the page. The choices survive a family
being switched off. A repository extension cannot add formats to the build.
Writers follow declaration order. Readers follow `readOrder` (lowest first,
zero if omitted), then declaration order. The first of each is the default.
The default reader supplies the grammar in the import tool's description.
A producer of fixed syntax names its format explicitly.
A request to read a write-only format is refused by name. A build with
no formats has no text to import or export.

The outline family supplies the following six. `node.addTree` reads through
a codec, `node.export` writes through one, and the page's paste, copy and
Copy as… use the same codecs (DESIGN-UI.md → [Outline editor](./DESIGN-UI.md#outline-editor-i1),
"Copy, cut and Copy as…").

| `id`     | Label      | Media type         | Reads                                                                                               | Writes                                                                                                                                |
| -------- | ---------- | ------------------ | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `tana`   | Tana Paste | `text/plain`       | the grammar above, strictly                                                                         | `%%tana%%`, then `- ` items; a field is a `- name:: value` child, several values nested under `- name::`                              |
| `md`     | Markdown   | `text/markdown`    | the grammar loosened (below): all Tana Paste reads, and more                                        | `- ` items; fields as Tana Paste writes them; a document at the top level as its text (below)                                         |
| `logseq` | Logseq     | `text/markdown`    | as Markdown                                                                                         | `- ` blocks; a field is a property line `name:: value` under the block's first line, without a bullet, several values comma-separated |
| `plain`  | Plain text | `text/plain`       | every non-blank line an item, nested by indent as in the grammar; nothing in it is a tag or a field | indented text, no bullets, no tags or fields                                                                                          |
| `html`   | Rich text  | `text/html`        | nothing: no HTML reader runs in the isomorphic domain                                               | a nested `<ul>`; a field is an item `name: value` before the children, tags follow the text                                           |
| `json`   | JSON       | `application/json` | the tree as JSON                                                                                    | the tree as JSON: `[{"text", "tags", "fields": [{"name", "values"}], "children"}]`                                                    |

- **The loosened grammar** adds two things to the strict one. A bullet may be
  `-`, `*` or `+`. A line with no bullet, indented deeper than the item
  above it, belongs to that item: `name:: value` is one of its fields with
  one value (Logseq's property line), and any other line is a further line
  of its text (a markdown list item's continuation). Tana Paste has neither,
  and still refuses both.
- **JSON** holds the same strings the grammar formats hold, so a value is
  read by its field's type as theirs are. On read every key but `text` may
  be left out. A JSON item has no source line, so a failure names the item
  by its place in tree order (1-based) as its `line`, and text that is not
  JSON of this shape is refused at line 1.
- **Writing takes options.** `refs` says how a reference is written, in
  one of three forms that Display text states once
  ([Data model](#data-model--everything-is-a-node) → Display text): its
  words (`label`), a `[[words]]` link that Tana, Logseq and Obsidian read
  (`link`), or its token as stored, `[[id]]` or `[[id|label]]` (`id`), which
  kb reads back to the same node. `indent` is two spaces a level or a tab,
  and JSON indents by it too. What goes in the tree is the projection's
  (below).
- **Text is written through the inline grammar**, walked segment by
  segment. The grammar formats and JSON keep the markup as written, so
  markdown stays markdown, and read each reference in its form. Plain text
  is Display text's plain reading, a reference in its form. Rich text draws
  emphasis and code as the editor's element tree draws them (the writer
  keeps its own table beside the editor's, held to the same answer by a
  test; GAP [[01M7HSNPHW2Z613ZR7CC8CM5TW]]), and a safe absolute link
  (`http(s):`, `mailto:`) as a link. Media and any other link are written as
  their words: an asset path means nothing outside the store. A line break
  in a text is a further line of its item in Markdown and Logseq, kept in
  JSON, a `<br>` in rich text, and a space in Tana Paste and plain text,
  which cannot say one.
- **A document is written as itself in Markdown.** A markdown document
  (`sys.f.tag.document`) among the rows exported is its text as stored,
  references included, as the `document` docs template writes one, and not
  an item: exporting a README gives the README, ended with a line break
  where its text has none, as all the command prints is. Its children follow
  it as items, set apart by a blank line. Its tags and fields are not written, since
  the text has nowhere to say them; JSON says them. A document under another
  item stays an item, as in every other format.
- **What reads back.** A document written as itself is no outline, so nothing
  below reads it back. For Markdown, Logseq, Tana Paste and JSON, reading
  what was written gives the tree written, when it was written with refs as
  `id`, and plain text gives its texts and their nesting. The grammar has no
  escape, so the formats built on it lose what it cannot say: a text with a
  `#word` at a word's start, a text that reads as `name:: value` or starts
  with `%%`, a line break in Tana Paste, and several values in Logseq, which
  come back as one. JSON loses nothing, which is why kb's own clipboard
  flavour is JSON.

**The projection: from nodes to the tree.** `outlineOfNodes(rows, graph,
{children, fieldsAndTags, names})` in `@kb/outline-paste`, pure and
isomorphic, is the one way nodes become the tree. `node.export` reads it, and
so does the page. It walks the graph, not a screen: a collapsed row's
children are written, and a node's children are its own, never what a view
or a query draws under it.

- **Children.** With children, the top rows of `rows` are written, each with
  every node under it. A row under another row in `rows` goes with it, by
  the rule that picks a selection's top rows (`selectionRoots`), whose one
  home is `@kb/model`. Without children, each row is written alone, flat,
  in the order given.
- **Names.** `labels` writes what a person reads. A row is the node it
  shows: a contextual reference is its target, and is written as a leaf, as
  Count words counts it (DESIGN-UI.md → Outline editor, "What rows hold,
  read and copied"). Its tags are the ones its chips show, and its fields the
  ones it draws (`fieldShowOf` not `never`), in the order it lists them
  (`fieldsInOrder`), each by its name (`#name`, `#[[two words]]`,
  `name:: value`). `ids` writes the source: each node as stored, a contextual
  reference as the reference it is (its `sys.f.ref.target` included), and
  every tag and field by id (`#[[id]]`, `id:: value`). The two are one choice
  with `refs`: `ids` exactly when `refs` is `id`. Neither writes where a node in
  Trash was, which the commit says of that node and is not true of a copy.
- **Values** are written in the text form `parseTypedValue` reads back
  (`valueSource`, beside it in `field-value.ts`), so a value written is the
  value read. A ref value is written as a ref token, which the writer then
  writes in its form.
- Without fields and tags, an item is its text and its children.

**`node.export`** `{ids, format?, children?, fieldsAndTags?, refs?,
indent?}` answers `{format, mediaType, text}`: the projection of `ids`,
written by the format's codec. It is a read in the isomorphic registry, so
the CLI (`kb export <id…> [--format <id>] [--refs label|link|id] [--indent
spaces|tabs] [--no-children] [--no-fields]`, the text to stdout), MCP
(`node_export`), WebMCP and the page reach the same handler. An id the store
does not hold is refused (`not_found`). Writing the text to a file is the
caller's, as with `ext.canvas.export`. Every option left out reads as
the build's export defaults (Markdown, children, fields and tags, refs as words, two
spaces): one statement, which the action's schema, the page's copy and the
Copy as… settings all read. The defaults are not the remembered Copy as…
choice: a command gives the same answer wherever it runs.

**A paste back makes copies.** An exported tree that `node.addTree` reads
makes new nodes with new ids. A ref to a node the store holds is kept as
written (Outline paste, above), so a ref between two copied nodes still
names the original, not its copy. A family's commit guard may refuse a
value a copy carries, such as a period key only one day may hold; the
paste then makes nothing and says why, as any outline does.

Other text kb writes is not an outline format. `kb get` prints a node with
its id and its raw props for an agent to read, and reads back nowhere.
`render.view` and the docs views write whole markdown documents of a view's
rows. A canvas exports its own document (`ext.canvas.export`).

## Materialization

- **A docs view is a view node** (Kinds, roles and options → View nodes): its
  `sys.f.view` names `docs.markdown`, and its params are its subject query
  — held (`lens.query`) or a saved query's name (`sys.f.view.saved-query`),
  exactly one, the name resolved when it renders — its template
  (`sys.f.view.template`) and its repo-relative output
  (`sys.f.view.output`). Those are the params of its view's key
  (`DocsMarkdownView` in `@kb/views`), and the render layer reads a docs
  view through that key like a host reads any view, so what a docs view
  cannot be read without is named by its path. Its text is the name `render.view`,
  `render.views`, `docs.materialize`/`docs.check` and MCP's `render_view` /
  `ui://kb/view/<name>` (the name URI-encoded) know it by, so those
  contracts keep their names. The name is a workspace name that no other
  docs view goes by (`docsViewNameError`): the write check refuses a write
  that makes or renames a docs view against it, as it refuses a value its
  field cannot hold. A docs view that still cannot be read — a name stored
  before the check, or a missing param — never stops the others: it is a
  warning in `docs.check` and `docs.materialize`, left out of
  `render.views` and MCP's resource list, and a failure naming what is
  wrong only when it is asked for by name. The `.kb/views/*.json` specs
  were a second store of the same concept — a chosen projection: which
  rows, through which template, to where — so they are retired rather than
  kept beside the nodes, and nothing reads them but `views.migrate`, which turns a root's
  leftover specs into docs view nodes (`docs.<name>`, filed in the Views
  list; GAP [[01M3YM5YCHGX6S04KN4G75B9RF]]). Templates are named TS functions
  (rows → md), no template-lang dep. They are contributed by extensions
  (core registers none) and referenced by their namespaced id
  `ext.<file>.<template>` or by an alias the extension declares.
- **v1 ships exactly one view: `docs/todos.md`** (nodes tagged `todo`,
  grouped by status). Curation of more views comes later, driven by tags.
- Generated files carry `<!-- generated by kb; do not edit -->`.
- **`docs.check` in pre-commit from day 1**: `.githooks/pre-commit` gains a
  `kb check` step in the same milestone that ships materialize (M4).

## Raw capture

Desktop quick capture and native share receivers send their original share to
`capture.submit` on the selected store's host. The registry contract lives in
`@kb/contracts` (`CaptureSubmitSchema`, `CaptureReceiptSchema`). The host
advertises `captureContract` in `kb.manifest` when it serves the action. Clients
compare the version before sending and keep the original share queued until the
host confirms delivery. Omitted `version` uses v1. On MCP, call `capture_submit`.

An explicit parent wins, including null for the top level. Otherwise the
store's [capture target](#provider-roles) decides, using the store's day at
delivery when Days is selected. A named parent that is in [Trash](#removal) is
refused by its name, where an add there is made and says so: nobody reads a
capture's answer, and a client keeps the share it could not deliver. A supplied
store key must match the serving store. The host maps URLs to the store's
configured URL field by ID, using a supplied title or the URL as node text and
preserving separate shared text. A sole HTTP(S) URL in text uses the link
mapping. Other text retains Unicode and line breaks. Files use the asset upload
rules and appear in input order.
An uploaded path must name a stored asset of this store. The host performs no
network fetch on submission.

The capture ID is a UUID. The receipt returns that ID, the committed node ID
and the serving store key. The receipt and the capture tree commit together.
A retry of the same capture returns that receipt. Reusing an ID with different
content or from a different device is refused. Failures use the action's
structured error receipt. A file refusal names the offending attachment.
Receipt nodes retain the original timestamp and source app when supplied.
The Core setting `sys.f.capture.urlField` names the site's URL field by ID.
An empty setting uses the seeded `sys.f.capture.url` field.

Bytes use the same validation and atomic asset write as `asset.upload`.
An inline capture asset takes its name from the digest of its stored bytes,
so competing deliveries and retries reuse it. A failed graph commit can leave
an unreferenced asset. GAP [[01M7QT8YBS8V0B97VWRP4D717F]] tracks reconciliation.

Any `kb ui` listener admits the capture wire: an unauthenticated
`capture.pair`, and any call with a `Bearer kbcap_…` credential, which
reaches only the actions whose declaration admits a capture caller. A phone
app that loads the store's UI pairs and delivers on that same URL. To serve
the UI and phone capture at one store URL, use the main `kb ui` listener over
HTTPS and apply the regular UI and program access controls described in
[Hosted behind a proxy](#hosted-behind-a-proxy). For an audience that only
needs phone capture, serve a dedicated `kb ui --capture-only` listener over
HTTPS. For HTTP, send the action envelope `{id, input}` to `POST /api/action`.
See [Action registry](#action-registry) for caller admission and receipts.

**A person lets a device in, and lets it in no more.** `capture.pairCode`
issues a ten-minute, one-use code and `capture.revoke` takes a device's
credential, or its unused code, back. Both declare `approval: "required"`, so
they are the person's from the page
([Settings → Devices](DESIGN-UI.md#settings)) and from a terminal, where the
CLI asks, and an agent's or a script's call is `approval_required`. A
capture-only listener serves neither the page nor these actions, so its codes
come from the terminal:

```sh
kb --root /path/to/store --json action-invoke '{"id":"capture.pairCode"}'
```

The device gives that `code` and its `deviceName` to `capture.pair`. The
response supplies its `token`, `deviceId`, `store` (key and name), and
`captureContract`. The device sends `Authorization: Bearer <token>` with
discovery and submission.
The store keeps a digest per device, and pairing returns the plaintext token
once. A code nobody used in time leaves its record, which the next code
takes, so records never pile up. The store key and credentials are bound to
the host's canonical root: GAP [[01M7QT8Z33KEHWZ5KNQXRWGYZ4]] tracks a
portable store identity. The broader actor proof remains
GAP [[01M413SP3QSSQJMKKDK3W3J6G8]].

## Surfaces

- **CLI** (`commander`, `#!/usr/bin/env bun`): human commands + `kb action-invoke <json>`; `--json` everywhere. `kb --version --json` says which kb this is (`KbVersionSchema` in `@kb/contracts`: its version and the [wire protocol](DESIGN-UI.md#delivery) it serves), and the launcher answers it without loading the command table. Internal command orchestration is Effect (`resolveRootEffect` → `openKbEffect` → `runPlanEffect` / `invokeReceiptEffect`) with an `Effect.runPromise` + exit-code boundary at each Commander surface action (not a claim that the whole process has a single runPromise). Commander itself stays the argv contract.
  - **When its output cannot be written, the command ends.** A reader that
    closes stdout early (`kb … | head`) ends it quietly with exit 141, which
    is what a shell reports of any program SIGPIPE ended. Any other failure,
    such as a full disk, is one line on stderr and exit 1. The process's
    entry answers this once (`endWithOutput`), so it holds for commander's
    help and `kb mcp` too. A slow reader is waited for, and gets all of it.
    When it is stderr that cannot be written, the command goes on and exits
    as it would have, so `kb ui` outlives what read its log.
- **MCP** (`kb mcp`, `@modelcontextprotocol/sdk` stdio): `kb.manifest` as an
  agent, read at each `tools/list` → one tool per action it may call → Effect
  handler (`callToolEffect` / resource Effects via `reloadEffect` + `invokeReceiptEffect`); tool hints from the mode ([Action registry](#action-registry)). SDK request handlers remain Promise-returning; CallTool maps Fail/Die to `isError`, resource Fail/Die to JSON-RPC `-32603`.
  - **It ends with its client.** A client on stdio is done when it closes
    stdin. `kb mcp` then answers every request it had read (one the client
    cancelled gets no answer), closes the store and exits 0. A message larger
    than the transport takes (10 MB) ends it with why, and exit 1.
  - **Over Streamable HTTP** (`kb mcp --listen <address>`, `app/mcp/src/http.ts`).
    It serves the same server over a second transport. One `McpSession`,
    the root opened once with its tools, answers every transport. stdio
    binds it to one SDK server; HTTP binds a fresh server and a stateless
    transport to it for each POST at `/mcp`, answered as JSON. So the
    tools, the resources, read and write, and every call's wire
    (`MCP_WIRE`, with the `via` from `KB_VIA`, see [The caller's
    via](#action-registry)) are stdio's, and the surface contract runs the
    `mcp-http` row beside `mcp`.
    - There is no session to resume and no stream from the server, so GET
      and DELETE on `/mcp` answer 405. Every other path is 404.
    - It checks no credentials and knows no caller, so it listens only
      where this machine alone reaches it: `unix:<path>`, a socket made by
      `listen` in `@kb/listener` with mode 0600 as `kb ui --socket` makes
      one (see [Hosted behind a proxy](#hosted-behind-a-proxy)), or a TCP
      port on a loopback address written as one (`127.0.0.1:<port>`,
      `[::1]:<port>`). Any other address, a name such as `localhost`
      included, is refused before anything opens (`onThisMachineOnly`).
    - On a TCP port a request must name the listener in `Host` (its
      address or `localhost`, with the port). Otherwise a page whose DNS
      name was rebound to the loopback address could call it. A socket
      takes any `Host`, since only its owner's processes (and the proxy
      they run) connect.
    - A request that carries an `Origin` comes from a browser, and kb mcp
      serves no page. So the only `Origin` taken is the listener's own
      (on a TCP port, its names over `http`; on a socket, none), and any
      other is answered 403 before the body is read. A request without
      one passes. That covers any program, including an edge that
      forwards a vendor's server-to-server call.
    - Each request is bounded before it reaches the store:
      - it carries one JSON-RPC message; a batch is a JSON-RPC
        `-32600` and a body that is not JSON a `-32700`, both with 400;
      - its body fits an `asset.upload` of the largest asset
        (`ASSET_BYTES_INPUT_MAX` and 64 KiB for the rest of the call),
        and Bun answers a larger one 413;
      - at most 8 run at once, and one more is answered 503 with a
        JSON-RPC `-32000`;
      - its work is held by kb ui's `requestHealth` (`@kb/listener`) to
        a 35 s deadline and tracked until it settles. `listen` binds
        every host with an idle timeout past that deadline, so a
        connection is not dropped under a call still running;
      - a caller told to retry knows nothing was written. A response
        the call finished is always the answer, however late. Past the
        deadline, a request none of whose writes took a write lock is
        answered 503 with `Retry-After`. Once one has
        (`WriteLockTaken`), a commit may have begun, and the answer is a
        JSON-RPC `-32001` for the request's id, without `Retry-After`,
        saying the outcome is unknown and to read `graph.changes`;
      - a write takes the lock in time to commit, or not at all. A
        request keeps the last 5 s of its deadline to commit and
        answer, and its calls take no write lock after that
        (`writesBy`, set as `WriteLockDeadline`). A write's own 15 s
        wait starts when the write begins, after the body is read, and
        `writesBy` only brings its end forward, so a slow upload does
        not spend it. A write still waiting fails before the deadline,
        saying it found the store busy, and the caller knows it did not
        land. A call runs under its request's own signal, so a
        cancellation, or the server closing at the deadline, interrupts
        it, and a write interrupted before it commits does not commit.
        This holds on stdio too, where a client cancels a call with
        `notifications/cancelled`.
    - Whatever puts it in front of anyone else, such as a proxy that
      authenticates, belongs to the deployment and not to kb
      (`docs/research/2026-11-24-public-mcp.md`).
  - **Breaking change (roadmap step 0), with no alias.** MCP no longer has
    hand-written tools; every tool is a registry action.
    - `render_view` is now `render.view`. Its argument is `name` (it was
      `view`), and it returns the action's output `{name, format, content}`
      as JSON, not the bare content.
    - `kb_manifest` is now `kb.manifest` and returns `{actions, views}` (the
      view catalog, Kinds, roles and options → View nodes), not a bare
      array.
    - A caller that used the old shapes has to switch to the new ones. The
      tool list (`tools/list`) states the new input schemas.
    - Since roadmap step 3, `render.view` also takes a view node's `id`
      instead of a `name`, and its output adds `id` and `view` (Kinds,
      roles and options → View nodes).
  - **Views are MCP App resources** (the MCP Apps extension, spec
    2026-01-26). `resources/list` lists every view at
    `ui://kb/view/<segment>` — a docs view by its name, any other view node
    by its id; a segment that is a docs view's name names that docs view —
    as `text/html;profile=mcp-app`. Reading one renders it through
    `render.view`'s path (`renderViewNodeEffect`) and returns a snapshot as
    of the read, with `_meta.ui.prefersBorder`: the page, the time it was
    rendered, and a refresh (`app/mcp/src/view-app.ts`). The refresh shows
    only once the host answers `ui/initialize`; it asks the host to read the
    same resource again (`resources/read`), so the fresh snapshot is stamped
    by the server that rendered it, and swaps it in. Outside a host it is
    never shown. There is no live push, because a remote host
    has no path back to a local kb server (roadmap decision 9). The page is
    kb's own render, never model-written HTML, and it needs no network, so
    it declares no CSP. A host that renders no `ui://` resource (Claude
    Code) reads the same view as markdown through `render_view`.
  - **Breaking change, with the old names still callable.** `tools/list`
    no longer lists an alias beside its action ([Listings are
    honest](#action-registry)), so these ten tools are listed only under
    their ids: `location_list`, `location_register`, `location_forget`,
    `location_open` (`ext_locations_*`), `docs_check`, `docs_materialize`
    (`ext_docs_*`), `graph_edges`, `graph_trace`, `graph_suggest` and
    `graph_relation_type` (`ext_graph_*`). A call by an old name still
    runs, and the CLI's commands are unchanged.
- **The agent skill** (`skills/kb/SKILL.md`) tells an agent how to work in
  kb: which store it acts on, the actions and commands grouped by job, and
  the rules a write keeps. It ships with kb, at
  `<prefix>/share/kb/skills/kb` beside `bin/` and `lib/`: the Nix package's
  `$out` and the release bundle's `kb-<version>/` both. That path is a
  contract, since a host links its agents to the copy in the kb it pins.
  The skill names actions and commands and leaves their inputs to
  `tools/list` and `kb.manifest`, never restating a schema.
  `packages/app/cli/tests/agent-skill.test.ts` holds every action id it
  names to an action a surface lists, and every `kb <command>` to a
  command.
- **WebMCP** (`@kb/webmcp`, loaded by the kb UI as the built-in `webmcp`
  plugin): the registry as tools of the open page, for an agent that drives
  the browser. It follows the WebMCP draft of 2026-09-29
  (`document.modelContext.registerTool(tool, {signal})`), which ships only
  behind a Chrome flag or origin trial.
  - Where the page has no `document.modelContext` the adapter does nothing.
    kb ships no polyfill: its tests use a spec-shaped fake, and a polyfilled
    context reaches no agent without a browser extension or relay beside it.
  - One tool per action `kb.manifest` lists to an agent, less what
    `listedOn` leaves out for `WEBMCP_WIRE`; it lists again when the
    replica's graph settles, since a guard may decide by graph data. The name is the action id (dotted ids are legal WebMCP
    names), the title and description are the manifest's, the `inputSchema` is
    the same object schema MCP publishes (`toolInputSchema`), less the
    inputs the page's tab session fills, since every WebMCP call is made in
    it, and the hints come from the mode ([Action registry](#action-registry)).
  - `execute` runs through the browser's one invoke path, which decides
    whether the call runs on the local replica or on the server
    (DESIGN-UI.md → Architecture). WebMCP reads a throw as the tool's error, so
    `execute` returns the receipt when it succeeded and otherwise throws
    `ToolCallFailed`, whose message is the receipt's and which carries the whole
    receipt. In the UI a local write answers only once the server has, so a
    write the server rejects is never reported as done.
  - Every tool of one listing shares one `AbortSignal`. Aborting it is how
    tools unregister: when the listing differs after the live socket opens
    again (the registry is cached per server process), when the page is
    hidden, and when the plugin unloads.
  - `execute` has no envelope for `approved`, and `consequentialHint` asks the
    agent to confirm a write without telling the page whether it did, so
    actions that ask an agent are left out (`GAP-WEBMCP-APPROVAL`).
- **Embedding the page.** Another app may show kb beside its own work (bb,
  the owner's agentic IDE, frames it next to a thread) and have its agent
  act in the tab the person sees there.
  - **Who may frame it.** `kb ui --embed-origin <origin>` (repeatable)
    names the pages allowed to; the page is served with
    `Content-Security-Policy: frame-ancestors 'self' <origins>`
    (`frameAncestors`, `server/assets.ts`). With none named only its own
    origin may, so no other page can lay kb under its gestures, which are
    the person's. `kb ui --dev` serves the page from Vite, which sends no
    such header.
  - **What crosses the frame.** Only the tab's session. The server names
    the allowed origins on the `person` frame (`embedding.origins`), and a framed
    page posts `{type: "kb.session", session}` to its parent once per
    origin, that origin as the target, so the browser delivers it only to
    a parent that is one (`app/ui/src/api/embed.ts`). It posts again when
    the id is renewed. The embedder's agent then calls kb's server with
    that session (Action registry → A call made in a tab session); calls
    never go through the frame, so there stays one route to a tab, and an
    agent's work does not depend on the frame being mounted.
  - **What an embedder adds.** `kb ui --embed-script <url>` (repeatable,
    and only beside an `--embed-origin`) names classic scripts a framed
    page loads for its embedder: once each, in a page another window
    frames, with the allowed origins as the script's `data-parent-origins`
    (`embedding.scripts` on the `person` frame; `app/ui/src/api/embed.ts`).
    kb knows nothing of what a script does. bb serves its keyboard hint
    bridge this way (bbim, `/api/v1/plugins/bbim/http/bridge.js`), which
    answers only those origins and takes a key only while bb's hints are up
    or for a bb chord the page did not handle itself; serving it from the
    embedder keeps its two halves the same version without a kb release.
    A script runs as the page does, with the person's session, so naming
    one trusts its origin as much as kb's own code. The page sends no
    `script-src` today; one added later must allow these scripts' origins.
- **Phone app** (`apps/android`): a Capacitor shell around kb's own web
  UI. A paired store is the URL of its `kb ui`. The shell loads that page
  as a browser would, so the UI is always the store's own kb version and
  never a second UI. It does so in a WebView of its own, which no bridge
  touches and which refuses any JavaScript interface. Capacitor's WebView
  shows only the shell's bundled page (Stores, the capture queue, Capture)
  and holds the bridge, so the store's page gets no native access even where
  Capacitor falls back to an origin-wide interface. A link may switch to
  one of the shell page's own views, and nothing else on its origin, where
  Capacitor also serves local files. Native code is kept for
  what only a device does:
  - the share receiver, and a durable queue delivered later, raw, to the
    paired store's `capture.submit` over `POST /api/action` with the device
    credential from `capture.pair` as a bearer token. A bearer `kbcap_`
    call is the capture wire on any `kb ui` listener, so one URL serves the
    UI and capture;
  - a home-screen widget and a quick-settings tile, which open `kb://capture`;
  - notifications when a capture is refused or a store stops accepting the
    phone;
  - the back button, and `kb://` links (`kb://capture`, `kb://queue`,
    `kb://stores`, `kb://pair?url=<origin>&code=<code>` — which validates the
    origin and 32-character hex code and prefills the Stores form without
    pairing silently — and `kb://open/<path>`).

  The phone does no graph writes of its own. It asks `kb.manifest` for
  `captureContract` when it pairs and before each run, and keeps a capture
  queued, with the reason, while the host does not accept the version it
  was encoded in. When a store's UI does not load, the shell shows the
  queue in its place. What the phone does with each answer is
  `apps/android/README.md` → How it behaves. The design is
  `docs/research/2026-11-20-phone-beyond-capture.md` §7, after
  `docs/research/2026-11-18-desktop-and-phone-apps.md` §3–4.

- **Desktop capture** (`packages/app/desktop`): settings keep a remote
  store's key, name and origin, plus its device id and accepted contracts
  after pairing. On load, the app removes any legacy pasted tokens from
  the settings file. A legacy remote stays listed as “Needs pairing” and
  cannot receive captures until paired. Pairing at the same origin keeps
  its key, so its window and capture settings still refer to it.
  Forget removes a remote from settings after its credential is erased.
  If erasure fails, the app shows the error and keeps the store listed
  for another attempt.
  The app runs only a kb whose `kb --version --json` names the wire
  protocol the app was built with, by the page's rule (DESIGN-UI.md →
  Delivery); one that names another, or predates the question, is passed
  over with which side to update (`packages/app/desktop/README.md` →
  Which kb it runs).
- **The apps update themselves.** Main's newest build of each app is an
  asset of one rolling GitHub release, tagged `apps`, beside its **feed**, a
  small JSON file at a fixed address: the version a person reads, a build
  number, and the file's name and SHA-256 (`bin/app-release`). An app
  carries its own build number and its feed's address, both stamped when it
  is published, and follows one rule on both platforms:
  - **Only forward.** A feed whose build number is not above the app's own is
    no update, whatever its version says.
  - **Fetched first, replaced later.** A newer build is downloaded, checked
    against the digest and kept whole on the device before anything is
    offered. What waits is read from the disk, so it survives a restart, and
    a broken download leaves the app, and an older build that waits, as they
    were.
  - **Never under the person.** Replacing an app closes it. The desktop is
    replaced when the person quits it or chooses **Restart to update**; the
    phone in the background while the app is not on screen, or when the
    person taps **Update**.
  - **A build nobody published follows no feed**, so a build made by hand
    is never replaced by a published one.

  What each trusts differs. Android installs an update only when the key that
  signed the installed app signed it too. The desktop app is not signed: it
  trusts GitHub over HTTPS, as its first download did, and the digest only
  shows that the file arrived whole. A store's own kb is not part of this: a
  host is updated where it is installed.

- **Agent onboarding**: CLAUDE.md/AGENTS.md section — node model, field/tag
  conventions, 5 example invocations.

### Remaining Effect surface boundaries

- `surface/ui/**` HTTP routing, assets, and SubscriptionHub are Effect programs;
  Bun.serve remains the listen/WS/`Bun.file` boundary (see Runtime/tooling
  boundary and DESIGN-UI.md). `/api/action` composes `invokeReceiptEffect`
  directly (no nested `invoke` Promise).
- Repository-owned / core / bundled action handlers are Effect-native end to
  end (`effect` + Layers). Third-party `.kb/extensions` may still export
  Promise `handler`s; those alone use `tryPromise` inside `invokeEffect`.
- Registry discovery still uses dynamic `import()` of extension modules
  (Promise at the load boundary). Standard Schema `validate` may return a
  Promise and is lifted once at parse time.
- Surface tips (`CLI` Commander actions, MCP SDK handlers, `Bun.serve`) still
  call `Effect.runPromise` / `runPromiseExit` at the process edge — not inside
  action handlers.
- No `@effect/cli` adoption (Commander preserved by design).

## Screen state

Agents know what is on the person's screen and can move it, through
ordinary registry actions and without a database (roadmap decision 7 in
`docs/brainstorms/2026-09-29-kb-genui-canvas-agents/README.md`). Every
shape is typed once, in `contracts/src/screen.ts`; the wire ops are in
`protocol.ts`.

- **The channel is `/ws`, per tab, in memory.** A UI tab is a `/ws`
  connection, on any wire, that has sent `{op: "screen", state}`: its
  route, whether it has the person's attention (`active`), and its panes,
  each with the open
  view (its view key id and the node it is shown for), the focused node,
  the selection in the view's own ids, and for a canvas the projection
  showing, its camera as a `pose` (Canvas documents; in 2D the top view,
  orthographic; in either as it last came to rest) and the ids of the items
  that camera shows. The message names its tab id, the tab session the page
  keeps in its sessionStorage ([Action registry](#action-registry) → The
  tab session).
  The id belongs to the first live connection that publishes it. Another
  connection naming a live tab's id gets `screen-refused`, picks a fresh id
  and publishes again, so no connection can take over another's tab. A
  connection's close forgets only the tab it owns. The tab sends its whole
  screen on connect and on every change, throttled (`src/screen.ts` in the
  UI). The `kb ui` server (`ScreenHub`) keeps the latest record per tab and
  forgets it when the owning connection closes.
  Nothing is written to the store, and a server restart forgets every tab
  until each republishes on reconnect.
- **Every pane is in the record.** `panes` lists the workspace's panes
  (Layout views above), each with its location (`route`) and the view that
  location resolves to. For a node opened at `/node/<id>` that is the view
  it opened in, and `node` names the view node it shows when it shows one.
  `activePane` is the focused pane, the one the URL names. A command may
  name its `pane`. Without one it goes to the focused pane, and it is
  refused for a pane the tab does not have. A dashboard's own panes are part
  of their pane's view, so they are not listed (GAP [[01M411FPSNN7B18JQ62RKB8ZXW]]).
- **`ui.screen`** (read) returns the live tabs, each naming whose it is
  (`person`: the person's, as its connection was authenticated, or `null`,
  nobody's). The person's come first, then nobody's, each most recently
  active first: the last tab to publish while it had attention comes
  first, and tabs that never had it follow in the order they arrived. A
  command made in no tab session goes to the first, so it reaches the
  person's screen before any other ([Action registry](#action-registry) →
  What needs the person). `session` narrows the list to that tab session's
  tab.
- **Which tab a command goes to is the call's to say.** A command goes to
  the tab session the call is made in ([Action registry](#action-registry)
  → A call made in a tab session), else to the first tab above. No `ui.*`
  input names a tab.

  **Breaking change, with no alias.** `ui.navigate`, `ui.select`,
  `ui.capture` and `ext.canvas.describe` no longer take `tab`, and
  `ui.screen`'s `tab` filter is now `session`. A caller that named a tab
  makes its call in that tab session instead (`session` on the envelope,
  `_meta["kb/session"]` over MCP).

- **`ui.navigate` and `ui.select`** (writes) are commands. The server sends
  `{op: "screen-command", id, command}` to one tab, and waits up to `timeoutMs` (default 2 s) for that
  tab's `{op: "screen-ack", id, result}`. The receipt is always a success
  whose output says what happened: `applied`, `rejected` with the tab's
  reason, `timeout`, or `no-tab` when no live tab could take the command,
  including a tab that closes before it answers or whose socket will not
  take the command (answered at once, not after the wait). `timeout` says only that
  no answer came in time: the tab may still carry the command out, and its
  late answer is dropped. `ui.navigate` takes a
  `node`, opened at its node route in the pane, or a `route`, and a
  `camera` target for the canvas the pane then shows (`CanvasViewTarget`:
  a pose as `ui.screen` reports one, or a view preset, items to frame, or
  both; a frame alone is looked at face-on, as "go to frame" does), or the
  camera alone for the canvas already open — so an agent can _show_ the
  person something (plan 2026-10-02, decision 16). Given a node or a route,
  the camera goes to the view the navigate opened once it reports, and a
  view with no camera refuses it. `ui.select`
  takes a `selection`, a `focus`, or both. Every command but a navigate's
  own move is the open view's to carry out or refuse, through the one
  handler it registers for its pane (`PaneCommand`), and its answer may come
  later than the command (a camera that waits for its view).
- **`ui.capture`** (read) has a tab's open canvas draw what its camera would
  see from a `view` (the same `CanvasViewTarget`; absent, as it looks now)
  without moving the person's camera, through its 3D scene: the scene draws
  the view for two frames (one to build it, one copied as a PNG in the task
  that drew it, since a WebGPU canvas lets go of a frame once shown), then
  the person's view again — in 3D the person glimpses those two frames
  (`GAP [[01M42Q9HYATJ1XEZNJGXAGMAKC]]`). 2D
  is that scene's top view, so a canvas showing 2D mounts its scene unseen
  for as long as the picture takes. The tab answers with the PNG (its ack's
  `picture`); the `kb ui` server keeps it under `.kb/captures/` — runtime
  state like `.kb/ui.json`, the newest 24 kept, never committed or backed
  up — and the receipt names the file (`capture.path`), which a local agent
  opens to see it. A capture waits 10 s by default. With no tab it answers
  `no-tab`, as every command does (plan "gaps": a capture needs an open
  tab). Tool results carry the file's path, not the picture
  (`GAP [[01M42Q9HJJ0H5GDGXKJ2CW5HEC]]`).
- **No approval.** The two commands change what one tab shows, never the
  graph or the workspace, and a person undoes either with one gesture.
  Approval would also keep them off MCP and WebMCP (`listedOn`), the
  surfaces an agent uses to follow and steer the screen.
- **Every process reaches the one server.** The actions ask for the
  `Screens` port, which `kbRuntimeLayer` takes as an input. The `kb ui`
  server passes its `ScreenHub`, so it never asks itself. Every other
  process gets the default, `remoteScreensLayer`, which reads
  `.kb/ui.json` and asks that server the same action. `kb ui` writes
  `{at, pid, root}` there (mode 0600) when it listens and removes it when
  it stops, if it is still its own: `at` is where it listens, its
  `UiListener` (`@kb/contracts`), and a reused port can name a later
  server, so the listener and the pid both have to match. It is runtime
  state, gitignored and not backed up. Every reader reaches the server
  where `at` says through one request, `requestUi` (`@kb/workspace-fs`).
  The file is only a file in the root, so a TCP listener is read only when
  its address is the bare `http` origin of a loopback host and port, and a
  socket only at an absolute path with a bare `http(s)` page origin (Action
  registry → Hosted behind a proxy); a server bound anywhere else writes
  none. Before it
  forwards anything, the reader asks the server named there which root it
  serves and where its page is (`GET /api/identity`, behind the request
  guard, with a short timeout): the file says only where to knock, and the
  server says what it is. A root that no server serves has no tabs. Neither
  has one whose file points at a server that has died, does not answer in
  time, serves another root, or names another page than the server's own,
  so a forged file cannot send `kb open` to a page of its choosing. That is an answer, not a failure. So `ui.*` reach MCP, HTTP,
  the CLI and WebMCP like any action, and `surfaceContract` runs them over
  every surface against one fake tab connected to the root's one `kb ui`,
  on a port and on a socket.
  `remoteScreensLayer` is kb's one mechanism for asking the `kb ui` that
  serves a root. It is written for the screens alone. When a second port
  needs the serving `kb ui`, generalize it into one forwarder rather than
  add a second.

## Plugin channels

A plugin can hold its own conversation with the connections of `kb ui`
(the agent sidebar's chat is the first). The shapes are typed once in
`contracts/src/channel.ts`, and the wire op is in `protocol.ts`.

- **The server is a plugin host.** `startUi` takes `extensions`. It makes
  its own `@kb/plugin` kernel, provides `UiHost` into it, and then composes
  each extension its store has on, in order, and again whenever a switch
  moves ([Extension families](#extension-families)). The browser page is a
  host in the same way. The server names no plugin itself: its caller, a
  composition root, does (the CLI's `kb ui`). A plugin that fails to load
  is reported and skipped, and so is one still waiting for a service.
  Neither stops the server. Each plugin's scope closes when it is switched
  off or the server stops.
- **`UiHost`** is what the server offers: the root, the manifest, and
  `invoke`, which runs an invocation as `POST /api/action` does
  (`serverInvoke`: reload, then the invoke core), approval included, and
  always answers a receipt.
- **A channel is a contribution to `ChannelPoint`**, under its namespaced
  id (`agent.chat`). Both the registry and the UI server kernel admit this
  point. The socket hub reads their contributions on each receive and
  drop and holds the registry lease until dispatch finishes, so a registry
  replacement cannot close the channel's scope during a callback.
  A single id routes to the registry contribution first if both kernels
  provide it. A repository family uses `ChannelPoint` from `kb-ext-sdk`.
  The frame is `{op: "channel", channel, data}` in both
  directions. `data` is the channel's own contract, which its plugin
  states. The hub hands it over untouched with the sending connection as
  the peer: its id, the tab it publishes its screen as, and a `send` back
  to it alone. A close reaches every channel's `drop`. A channel no loaded
  plugin owns is answered with an `error` of code `unknown_channel` whose
  `id` names it.
- **No new endpoint.** Every frame rides a `/ws` socket that the request
  guard already admitted, so a channel is as reachable as the screen is,
  and no more.
- **A hosted family's actions are its host's.** What a plugin the server
  hosts contributes to `ActionPoint` is reached beside the registry's
  actions. The server's kernel is the `host` entry of the runtime's
  `FamilyKernels`, and every call the server runs reaches the registry's
  actions and then those (`reachableActions`, `@kb/runtime`): a call over
  any of its wires (`serverInvoke`), and a call an action makes while it
  runs (`CoreInvoke`, which runs in the same host's runtime). `kb.manifest`
  lists them from the same table, so the page, HTTP and the agent's tools
  list and invoke them like any other, and the guards decide them like any
  other. A process that hosts nothing (the CLI, `kb mcp`) reaches none, as
  it lists no hosted family. A hosted action keeps every rule a registry
  action keeps: an id or alias the registry holds stays the registry's, and
  one that breaks a batch's or a context's rule is left out, each said on
  stderr. Its views are its host's the same way: the view catalog is every
  family kernel's `ViewKeyPoint` (`familyViews`, `@kb/runtime`), so
  `kb.manifest` lists a hosted family's views (the events' calendar) and
  the page resolves and opens them as it does the registry's. `hosted-actions.test.ts` (`@kb/server`) holds both.
- **A host entry declares what it hosts.** A family's declaration says
  what a running host adds to it (`host`): each capability only a host
  can serve, with a one-line reason and the actions it serves, by local
  id. Its host entry is built with `hostEntry` (`contracts/src/host-entry.ts`),
  whose handle has three members: a service it injects, a channel, and
  `serve`, which contributes a declared capability's actions, exactly the
  ones it lists. It has no member that contributes anything else, provides
  a service or loads a plugin, so a host entry cannot own an ordinary
  action or store truth. A capability the declaration does not name, or
  another set of actions, fails the entry's load. Only kb's build
  declares a host part; a repository extension that does is refused. The
  agent's `threads` and routines' `sync` are the two
  ([research](docs/research/2026-11-11-cli-host-modes.md#12-host-entries-declare-their-mode)).
- In the browser, `KbWsClient.listen` and `sendChannel` carry a channel. A
  frame sent while the socket is down is dropped rather than replayed,
  because the plugin forgets a connection that closes.

## Agent packages

The sidebar agent lives outside core, in packages that core never imports
(roadmap decision 8). They reach the surfaces through the hosts' kernels.

| Package            | Layer, scope       | Holds                                                                                                                                                                                                                           |
| ------------------ | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@kb/agent`        | extension, shared  | the runtime port, the adapter port, the provider nodes and the selection, the channel's protocol, the bridge plugin, the completion action, the prompt, the transcript the sidebar draws, the step loop, and a scripted runtime |
| `@kb/agent-claude` | extension, backend | the `claude-agent-sdk` adapter, over the Claude Agent SDK                                                                                                                                                                       |
| `@kb/agent-openai` | extension, shared  | the `openai-chat` adapter, a step over Chat Completions                                                                                                                                                                         |

- **The bridge is a plugin of `kb ui`.** `agentPlugin({adapters, secrets})`
  is the agent's host entry: it injects `UiHost`, owns the channel
  `agent.chat` and serves the `threads` capability
  ([Plugin channels](#plugin-channels)). Anywhere else it waits, pending,
  and does nothing.
- **The runtime is a port**, and each backend is an adapter of it.
  `AgentRuntime.turn(turn)` streams the reply's text and a `session`
  handle, and it ends when the turn does. Interrupting the stream cancels
  the turn, including a call that is waiting for the person. A turn
  carries the system prompt, the message (the text, the sender's screen,
  and the pictures it carries, `images`: each a media type of
  `AGENT_IMAGE_TYPES`, png, jpeg, gif or webp, and its bytes in base64;
  empty for most), `resume` (the runtime's last `session`, which the
  bridge never reads), the tools and `call`. A runtime declares whether
  its wire carries pictures (`sees`): one that does shows the model each
  picture with the text, and one that does not answers from the text
  alone, so a caller can say the model saw none. The bridge owns the
  conversation, the tools, approval and the prompt. A runtime owns only
  how one turn of a model runs. ACP or another provider would be a
  further adapter, not a fork. Tests run on `scriptedRuntime`.
- **Providers are nodes; adapters are code.**
  - An `#agent-provider` node is one model a person configured. Its fields
    are `adapter` (one of that field's own option children, one per id in
    `AGENT_ADAPTERS`), `endpoint` (url), `credential` (secret), `executable`
    and `model` (text), each single-valued. The agent family seeds the
    kind, its fields and the options; the seed is in the bundled fold
    (`HOSTED_FAMILIES` in `@kb/bundled`), so every store holds them,
    whichever process opens it. The kind and each of its fields configure
    the agent (`sys.f.configures`), so a provider, its settings wherever
    they are written, and the selection are configuration
    metadata. Configuration policy evaluation is deferred
    ([Action registry](#action-registry) → Current stance).
  - The selection is a setting of the agent's own node:
    `sys.f.agent.provider`, a ref to a provider, which configures
    `sys.extension.agent` and is written like any field
    ([Extension families](#extension-families)). Nothing selected is the
    default: `claude-agent-sdk` with nothing written, which is kb's agent as
    it always ran.
  - The selection is read per call, at the start of each turn
    (`chooseProvider`, which reads kb as whoever runs the provider: the
    bridge as the agent), so nothing re-applies when it changes. The bridge
    builds one runtime per provider as written and keeps it, so a `resume`
    handle keeps its meaning. When the provider a conversation ran on
    changes, its selection or any of its settings, the next turn starts
    afresh and the bridge says so with a `notice`. Only a node tagged
    `#agent-provider` is read as a provider: a selection naming no node, or
    a node that is not a provider, fails the turn, so settings written on a
    node nobody made a provider never run. A setting that does not read (each read as its default, with a
    notice) and an adapter the host lacks are said in the turn too, not
    hidden.
  - An adapter (`AgentAdapter`) turns a provider's settings into a runtime.
    The host's composition implements every id in `AGENT_ADAPTERS`, and its
    test holds it to that list.
  - **kb stores no key.** It reads one only through a reference a person
    wrote, in the process that needs it. A credential is resolved when a
    turn starts (`resolveCredential`), through the `SecretSource`
    (`@kb/contracts`) the composition root binds. `kb ui` binds
    `systemSecrets` (`@kb/runtime`): `env:` reads its environment,
    `sealed:` opens its file in kb's data directory ([Writable host
    secrets](#writable-host-secrets)), and `keychain:` asks `security` on
    macOS or `secret-tool` on Linux, whose
    process is killed if it has not answered within 30 s (the keychain may
    ask the person first), so a turn never hangs on a lookup, and is given
    only what a lookup needs of the environment
    (`childProcessEnv("lookup")`), never the keys `env:` reads. A failure
    names the reference, never a value, and the page never holds a key.
  - **A provider's binding is trusted, per machine.** What a provider
    binds when its turns run (the key its `credential` names, the
    `endpoint` it is sent to, the `executable` it starts, and its adapter)
    is a binding a person trusts on this machine, by its digest
    (`providerDigest`, `@kb/sandbox`, a format of its own), in the one code
    trust (`CodeTrust`, [Sandbox](#sandbox) → Trust), granted by the same
    gesture, `sandbox.trust`. A provider that binds any of them runs a turn
    only once its binding is trusted here (`chooseProvider`); until then
    the turn fails naming the key and where it goes, together, what it
    runs, the person's own login it is handed, and the digest to trust,
    which is what the person approves. Which login a provider is handed is
    its adapter's one answer (`AgentAdapter.login`), which its runtime
    keeps and the refusal states, so the two cannot differ. A provider that
    binds nothing (the adapter as it runs with no settings, the person's
    own Claude login) needs none. A provider node is data, and a store a
    root carries may hold one someone else wrote (a clone pointing a key
    at their host), and no guard that ships decides who writes one through
    kb (Action registry → Current stance), so it is the trust, not the
    write, that decides what a key is sent to. Its adapter
    is handed a secret source bound to that one reference, so a resolved
    value is that key alone: a reference names any variable or keychain
    item, as a person's own shell would, and which ones a machine sends,
    and where, is the trusted bindings. The value goes only to that
    provider (Claude Code's `ANTHROPIC_API_KEY`, or the bearer of the
    request to its endpoint); it is never written to a node, returned by a
    tool or sent to the page, and a failure reports a status and a code,
    never a body.
  - **The chooser is field editing.** Under the dock's header the agent's
    settings strip draws the agent node's `provider` field and the selected
    provider's `model`, each with the page's field editor
    (`useFieldEditor`, DESIGN-UI.md → Outline editor → frames), as any field
    is drawn anywhere: a ref picker over `#agent-provider` nodes, and a text
    value. Choosing writes the field through the page's one write path, and
    the next turn reads it. With no field editor provided (the outline
    switched off) the strip draws nothing, and the default still runs.
  - Not built: `ext.agent.models` (a provider's model ids, as suggestions
    for `model`) and `ext.agent.check` (whether a provider can run: its
    binary, its endpoint, its credential's reference), read actions of the
    hosted family ([Plugin channels](#plugin-channels) → hosted actions):
    GAP [[01M5ZF97R8ZK857GS29QGVD3EN]].
- **One contract, every adapter.** `agentRuntimeContract` (`@kb/agent`)
  states what the port promises once, and each adapter's tests run it with
  a model double behind the adapter's own wire, so no network and no login
  is needed. For each: text arrives in order and the turn ends; a `session`
  is emitted; the model is offered exactly the turn's tools, by their
  `kb mcp` names; a call reaches `turn.call` once, by action id with its
  input, and its receipt reaches the model; a tool not in the turn's
  answers `unknown_action` and is never invoked; a message's pictures
  reach the model in order with its text when the runtime `sees`, and
  none do when it does not, which still answers, and a message with no
  pictures shows the model none; a backend error is an
  `AgentRuntimeError`; a loop that never stops ends at `MAX_STEPS` with
  one; `resume` carries the conversation into the next turn;
  interrupting the turn while the model is mid-step cancels the step on
  the adapter's wire (the SDK's abort, the request's signal), which the
  backend hears; and interrupting the turn while a call waits interrupts
  the call. The Claude
  adapter runs it over a fake `query` that drives its in-process tool
  server as Claude Code would; `openai-chat` over a fake `fetch` that
  reads its request bodies and streams server-sent events back, text in
  pieces and arguments split across chunks; and the step loop over a step
  played in memory, once over a wire that carries pictures and once over
  one that does not. `scriptedRuntime` is the bridge's double, a script rather than a
  model behind a wire, so it is no subject.
- **The step loop** (`stepRuntime`, `@kb/agent`) is the tool loop for an
  adapter whose wire runs one model step and leaves the tools to its
  caller. The adapter supplies only the step: one request over the
  conversation so far, streaming text and the calls the model asks for.
  The loop offers the turn's tools under their `kb mcp` names and schemas,
  runs each call through `turn.call` in order (an approval waits per
  call), hands the receipt back as `kb mcp` answers it, stops at
  `MAX_STEPS`, and keeps the history a `resume` handle names in memory, a
  new handle per turn. The adapter says whether its step carries a user
  message's pictures (`sees`); a step that does not is handed none.
- **The `openai-chat` adapter** (`openAiChatAdapter`, `@kb/agent-openai`)
  is a step for the step loop over any endpoint that speaks OpenAI's Chat
  Completions, such as CLIProxyAPI (`http://127.0.0.1:8317/v1`, the
  `ai-agents` stack's) or Ollama's `/v1`. A provider names the endpoint
  (the base, ending `/v1`) and the model, and lacking either fails the
  turn saying which. A step is one streamed POST to
  `<endpoint>/chat/completions`, with the turn's tools as functions; a
  credential that resolves is a bearer token, read as each step starts.
  It `sees`: a user message with pictures is sent as content parts, its
  text and then each picture as an `image_url` holding a
  `data:<type>;base64,…` URL, the form OpenAI and the servers that speak
  its wire read; a model behind the endpoint that takes no pictures
  answers with an error, which fails the turn.
  The server-sent events are decoded with Schema: text is passed on as it
  arrives, a call's pieces are joined by index and handed to the loop when
  the step ends, and a failed response or an error event ends the turn.
  - The endpoint is `https`, or plain `http` only on this machine
    (`localhost`, `127.0.0.0/8`, `::1`), and it carries no credentials of
    its own. Otherwise the turn fails before anything is sent, so neither
    the key nor the conversation crosses a network in the clear. A
    redirect is refused, never followed (`redirect: "error"` is part of the
    request a step hands `fetch`), so a server cannot send either to
    another origin or down to `http`.
  - A failure names the endpoint's origin, the status and, at most, a short
    error code the server sent (`model_not_found`). It never repeats what
    the server said, which may echo what it was sent.
  - Every wait and read is bounded. A server that does not start
    answering within 60 s, or sends nothing for 60 s mid-reply, ends the
    step. An error body is read no further than 16 KiB, for its code, and a
    server-sent line no longer than 1 MiB. The request is aborted whenever
    the step ends (finished, failed, timed out or the turn cancelled), so
    its connection never outlives the step.
  - `fetch` is the platform's unless a test hands it one.
- **Every message carries the sender's screen.** The bridge asks
  `ui.screen` for the tab that the sending connection publishes as. It
  names the nodes that screen mentions (the open view's subject, the
  focus and the selection, at most 12, through `node.get`) and hands the
  result to the runtime as JSON. A runtime sends it as a `<screen>` block
  before the text (`userTurnText`). A sender that is not a tab sends a
  screen that says so, since the system prompt promises one; a message
  that carries no screen at all is sent as its text alone.
- **The tools are the registry**: what `kb.manifest` lists to the agent,
  filtered by `listedOn(AGENT_WIRE)` (`listingOf`), read at each turn. The
  agent's wire carries approval, because a call that needs approval reaches
  a person before it runs, so the agent lists every action not denied to
  it.
- **A call runs through the invoke core, which decides it.**
  - Every call runs at once through `UiHost.invoke`, as the agent's
    (`AGENT_WIRE`), and the bridge sends `tool-call`.
  - When the invoke core answers `approval_required`, the bridge sends
    `approval` for that call, with the ask the refusal makes
    (`approvalAsk`: its message and what a configuration write runs with),
    and waits. The sidebar asks the person. It
    then makes the call itself, through the browser's one invoke path,
    as the agent's, with `approved` set to the person's answer, and
    replies with that call's receipt. Declining is the same call without
    approval, so the invoke core answers it `approval_required` again.
  - The bridge never predicts which calls ask, so whatever the invoke
    core decides is what the person sees. A refusal for want of approval
    comes before anything is written, so the first attempt costs nothing.
  - The bridge never declares approval. It takes only a receipt of the
    same action, for a call that is waiting on that connection. Like
    `approved`, the receipt is what the caller reports, not a proof
    ([Action registry](#action-registry)).
- **Conversations are ephemeral.** The sidebar mints the id. A
  conversation belongs to the connection that started it and runs one
  turn at a time. Closing that connection stops its turn and forgets it.
  A connection holds at most `MAX_CONVERSATIONS_PER_CONNECTION` (8):
  starting another closes its least recently spoken-in one the same way
  (its turn ends `cancelled`, a call waiting for the person is dropped),
  so a connection cannot grow the bridge without bound.
  Nothing is written to the store. Threads kept as nodes are the
  canonical shape (GAP [[01M40WSVNKVH3ZY8QE0GN5DY8X]]). A backend may keep its own record
  of a session, as Claude Code does.
- **`kb ui` hosts the agent over its adapters** (`hostAgentAdapters` in
  `cli/src/host-plugins.ts`) while its store has the agent on, which it is
  by default; `extension.switch` turns it off like any optional family.
  The CLI is the composition root that names it, and it loads the agent
  packages only for `kb ui`. The server reports the agent in
  `kb.manifest.extensions`, and the page offers the agent's dock only
  while it is reported on ([Extension families](#extension-families)).
- **The completion is kb's one way to ask a model for text.**
  `ext.agent.complete {system?, message, images?} → {text, truncated, provider, saw}`
  (`complete.ts`) is contributed by the bridge's child plugin
  (`agent/actions`, in `ext.agent`), so it is a hosted action
  ([Plugin channels](#plugin-channels) → hosted actions): every surface of
  a `kb ui` hosting the agent lists and invokes it, and a family's action
  reaches it through `CoreInvoke`. A process that hosts no agent has none,
  and a caller that finds none fails by name. A family that needs a model
  holds no model client of its own (it may not import the agent family
  anyway: the family fence). A server-side action calls it by id (a
  canvas run's instruction; GAP [[01M63BZRZ4RDTCE1ZFVGRNEXGR]]); a page
  half injects `ModelCompletionService`, which the agent's half
  (`@kb/agent-ui`, `completion.ts`) provides over it while it is loaded
  (DESIGN-UI.md → Extension UI halves).
  - It is one turn of the provider the agent's node selects, chosen by the
    one chooser (`chooseProvider`) with the same trust, read through
    `CoreInvoke` as the caller reads: a provider whose binding nobody
    trusted here fails the call naming its digest, before anything runs.
    The turn carries the caller's system prompt (a plain answerer's,
    `COMPLETION_SYSTEM`, when it names none), the message as its text (no
    screen) with the pictures `images` names, no tools and no `resume`, on
    a runtime built for the call, so nothing of it outlives the call.
  - A picture is one of kb's assets, by the `assets/…` path `asset.upload`
    answers with (`isAssetPath`), read through the `Assets` port, which
    keeps a path and any link it follows inside the assets; its media type
    is its extension's (`assetMediaType`, `@kb/model`, the one map the
    asset route serves by too), and must be one a model takes. `saw` is
    how many the model was shown: all of them on a runtime that `sees`,
    0 on one that does not, which answered from the text alone.
  - Its mode is a read that reaches outside the root (`outsideRoot`): it
    changes nothing in kb, and it sends what it is given to the provider's
    endpoint, or starts the provider's process.
    A guard may ask about it like any action; none that ships does.
  - Every call is bounded (`COMPLETION_LIMITS`): a system prompt of at
    most 20 000 characters, a message of at most 100 000, and at most 4
    pictures of at most 5 MiB each, refused before anything runs
    (`invalid_input` past a bound or for a type no model takes, `not_found`
    for an asset there is none of, `forbidden` for a path that leaves the
    assets); the reply kept to
    32 000 characters, where the turn is stopped and `truncated` set; and
    the whole reply within 180 s. A provider's failure is the call's
    `internal` failure, with its message.
  - **The grant: no code's to call.** It declares no node it acts on
    (`targets`), so the grant refuses it to sandboxed code whatever the
    grant names (`grantRefusal`, [Grants](#grants-and-the-script-actor)),
    and a call an action makes while a script's call runs is the script's
    (`callWithin`), so code cannot reach the model through another action
    either: a canvas run a script starts performs no model step. Trusting
    a script changes its engine, not this. Letting code spend the person's
    model would be a grant of its own (what it may send, and how often),
    designed with its first need. A repository extension, once trusted, is
    owner code and calls it as owner code calls any action; an untrusted
    one never loads.
  - `agent-complete.test.ts` (`@kb/cli`) holds all of it over `kb ui`,
    with a scripted provider.
- **The `claude-agent-sdk` adapter** (`claudeAdapter`, `@kb/agent-claude`) runs Claude Code
  through the Claude Agent SDK.
  - With nothing written on its provider, it runs under the login the
    person already has, and kb reads no key. A provider's `model` and
    `executable` are Claude Code's; its `endpoint` is `ANTHROPIC_BASE_URL`,
    a gateway to Claude (Claude Code over another vendor's models is not
    supported), and its resolved `credential` is `ANTHROPIC_API_KEY`.
  - **Claude Code's environment is explicit, never this process's.** It
    is what kb gives an agent runtime (`childProcessEnv("agent")`, the one
    owner of a child's environment, handed over by the composition root):
    what a process needs to run (paths, user, locale, temporary
    directory, terminal), and what the adapter declares Claude Code reads
    (`CLAUDE_VARIABLES`, kept as `declared`: proxy and CA settings, the
    `XDG_*` directories, `CLAUDE_CONFIG_DIR`, and the person's Claude
    login), nothing else. The adapter passes on the login variables only while the
    provider names neither an endpoint nor a key (`loginFor`, its `login`). With either named, it
    holds exactly what the provider names. So no key the owner keeps in
    the `kb ui` environment reaches Claude Code, and a key goes only to
    the endpoint the provider names or to Claude's default. Which endpoint
    that is, is the owner's: a provider's binding runs only once a person
    trusted it here (providers, above).
  - It uses the provider's `executable`, which a person trusted with its
    binding, else the `claude` the runtime's `PATH` finds: the person's
    own, as their shell's is, except that one inside the root is the
    root's, so the turn fails rather than run it. Failing both, it uses
    the SDK's bundled binary, which only a checkout's `node_modules`
    holds.
  - A turn sends one user message as a stream of one `SDKUserMessage`
    (the SDK sends it, then waits for the turn to end): each picture as a
    base64 image block, then the text, so it `sees`.
  - The model's only tools are the turn's, served by an in-process MCP
    server built for each turn. They have the names, hints and results
    of `kb mcp` (`mcp-tool.ts` in contracts), and none is deferred behind
    tool search.
  - Claude Code's own tools, settings, CLAUDE.md files and MCP servers are
    all left out. Claude Code runs in the kb root, and its permission mode
    lets kb's tools run without asking, because approval is kb's decision,
    made by mode.
  - `resume` is Claude Code's session id. Claude Code keeps that session
    in its own store, so the transcript lives in Claude Code's files, not
    in kb's.
- `surfaceContract` runs the agent as one more surface (`agent`) over a
  scripted model. It covers the listing, every receipt, and an approved
  call made by the person.

### Writable host secrets

A host that keeps a secret for a person (a refresh token an OAuth flow
returns, a client secret pasted into a setup page) keeps it through one
port, `SecretStore` (`@kb/contracts`): a `SecretSource` that also answers
where it would keep a new secret (`place(name)`, a reference), how to write
and erase the one a reference names (`sink(ref)`, a `SecretSink` with
`write` and `erase`), and in words what that store is (`describe`, which a
setup page shows beside the field). `kb ui` binds `systemSecrets`
(`@kb/runtime`), which serves every reference kind:

- **Where a new secret goes.** `place` answers the macOS Keychain on macOS
  (`keychain:kb/<name>`) and the sealed store everywhere else
  (`sealed:<name>`). The host chooses the name, never a node: a node is
  data anyone may have written, so it cannot steer a write. A name a host
  derives from a node id is a digest of the whole id, so two nodes never
  share a secret.
- **`sealed:<name>`** is the file `<data>/secrets/<name>.sealed` in kb's
  per-user data directory ([Locations](#locations)), 0600 in a 0700
  directory, never in a root. Its first line, `kb-sealed/1 <cipher>`, names
  the cipher that sealed it, so a file opens with the cipher that made it;
  a new write seals with the first cipher the host can use:
  - `systemd-creds` on Linux, when `systemd-creds encrypt --user` works for
    this user without root (systemd ≥ 256, probed once per process). The
    key is the host's credential secret, readable by root only, and its
    TPM2 when it has one, with no PCR policy so a firmware update keeps the
    secret. A copied file opens on no other machine.
  - `aes-256-gcm` otherwise: WebCrypto, a random 96-bit nonce per seal, and
    a random 256-bit key in `<data>/secrets/key` (0600). The key is made
    on the first seal and published whole and only where none is
    (`durableCreateFile`, `@kb/file-write`: written and synced beside it,
    then linked into place, which fails rather than replaces), so of two
    writers making one at once exactly one key wins and both use it, no
    reader sees part of one, and a crash leaves no key rather than a
    broken one; an existing key, even a malformed one, is never replaced.

  Both bind the name into the seal (the name is systemd-creds' `--name`,
  and AES-GCM's additional data is `kb-sealed/1\0<name>`), so a file
  renamed to another reference, or tampered with, does not open.

- **`keychain:`** writes go to `security` on macOS through its interactive
  mode on stdin (`security -i`), and to `secret-tool store` on Linux, with
  the value on stdin, so no value is ever on a command line; a value
  `security -i` cannot quote is refused. Erasing succeeds when the item is
  deleted or confirmed absent. On Linux, the keychain checks for any
  remaining matches after a clear because locked matches can survive it.
  A helper failure is reported to the caller.
- **`dotenv:`** references read their file on each use, with no shell
  expansion. Files must be private (0600) and regular, and symlinks are
  refused. Writes and erases serialize through an exclusive lock, preserve
  other variables, and replace the file atomically with mode 0600, using
  the shared whole-file write primitives without a backup.
- **`env:`** is read-only: writing or erasing one is refused.

What each store protects against is stated, not implied. The Keychain and
systemd-creds keep a secret from a copy of kb's files, a backup and a
commit; any process running as the same user on the same host can still
ask them for it (the Keychain may ask the person first). The AES-GCM
fallback keeps it from a copied sealed file alone, a backup that leaves the
key out, and a commit; whoever can read this user's files can read the key
beside it. Losing the host's credential key or TPM, or the key file, loses
what they sealed, and reconnecting writes it again.

A sink is a capability bound to one reference. A host writes through one
only for a person's own approved action (`approval: "required"`, so an
agent's call is refused) at a reference it placed, or after checking the
owning binding's machine-local trust when the reference is a node's. Values
and underlying filesystem errors never appear in errors, which name the
reference. The sealed store's promise is one property suite,
`sealed-contract.ts` in `@kb/runtime`, run over every cipher.

## Locations

A **location** is a kb root, a directory holding `.kb/`, that a person has
opened. The known locations are nodes in the person's **home store**, an
ordinary kb root of its own; the picker is a view of those nodes; and
**opening** a location means going to the `kb ui` that serves that root,
starting one when none does. The plan and its prior art (Logseq, Obsidian)
are `docs/brainstorms/2026-10-17-kb-locations/README.md`.

| Package            | Layer, scope       | Holds                                                                                                                                                            |
| ------------------ | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@kb/locations`    | extension, shared  | the declaration (optional, on by default), `LOCATION_IDS`, the planned writes (`registerWrites`, `forgetWrites`), the row schema and the four action definitions |
| `@kb/locations-fs` | extension, backend | home resolution and the handlers, all through the `KbRoots` port                                                                                                 |
| `@kb/locations-ui` | extension, browser | the Locations sidebar section and ⌘K "Open location…" (DESIGN-UI.md → [Locations](./DESIGN-UI.md#locations))                                                     |

- **One root per process.** `startUi` binds one root for its life: its
  store, hub, plugin kernel, query watcher and presence file. Switching is
  therefore navigation to the process that serves the other root, never a
  rebind. A started server binds any free port (`kb ui --port 0`) and its
  presence records the port it bound, which is how a starter reads its URL
  back.
- **The per-user data directory**, owned by `dataPath` in `@kb/workspace-fs`,
  is `$KB_DATA`, else `~/Library/Application Support/kb` on macOS, else
  `${XDG_DATA_HOME:-~/.local/share}/kb`. Effect code resolves it through
  `DataDirectory`, which reads the environment by default. A test run must
  name `KB_DATA` or provide a directory through the service. Each seeded
  simulation provides a private directory for the whole replay, so changes
  to the process environment leave its store bytes unchanged. Trust and
  installed extension state belong here.
- **The home store** is `$KB_HOME` when set, else `<data>/home`. It is a full root,
  seeded with the bundled fold like any store, so opening it gives tables,
  boards and queries over the locations with nothing of its own; opened, it
  lists itself, as any root does. It is state produced by use, so it is
  backed up and never committed (`docs/backup-strategy.md` → kb Home Store).
  A test run never reaches the person's: a process whose `NODE_ENV` is
  `test` — what `bun test` and Vitest give the process and every child it
  starts — must name its home in `KB_HOME`, and resolving the home without
  it is a defect, not a fallback. The test preload names one per run
  (`@kb/test-kit`'s `test-home.ts`, in its `preload.ts`, which the root's
  and every `bun test` package's `bunfig.toml` name), so a test that registers a root writes
  only there, and one that starts a kb child without passing that on fails
  instead of writing to the person's.
- **The data is nodes.** In the home store: the tag `sys.tag.kb-location`
  templating `sys.f.location.path` (text, one value: the canonical path,
  symlinks resolved), and the list node `locations`, whose children are the
  locations, most recently opened first. Recency is sibling order
  ([Sibling ranks](#sibling-ranks)) and pinning is `#pinned`; a location's
  label is its text, by default the directory's basename, or
  `parent/basename` when two collide. None of these is seeded: the fold
  seeds every store, and a `#kb-location` tag in every store would invite
  tagging nodes no location action reads. The first register mints them in
  the home store, as `extension.switch` mints its field. The family seeds
  only its ⌘K command node, `sys.cmd.location.open`. A location in Trash is
  forgotten ([Removal](#removal)), by itself or with the whole list, so it is
  no row. The next root that is opened or registered brings the list back, with
  the locations in it ([A place kb chooses is never in
  Trash](#a-place-kb-chooses-is-never-in-trash)), and `kb init`, `kb ui`, `kb
open` and `kb locations add` say so.
- **Status is derived, never stored.** A row is `served`, `closed`,
  `missing`, `not-a-store` or `broken`, with the URL when served, the
  backend when it is a store, and a reason otherwise. Each is read from the
  path (`KbRoots.probe`, the adapter chosen by presence as opening chooses
  it) and from the presence file (`KbRoots.served`, which trusts only a live
  server answering for that root). A location with no path or two paths is
  `broken`; two locations naming one root are both listed, the second with a
  warning. No backend, status or timestamp is kept.
- **Home writes land on what they read.** Registering and forgetting
  replace the list node whole, so a write planned from one state would
  merge over another process's write to it and lose it. Each is committed
  through `KbRoots.writeHome`, core's planned write path on the home store
  and on no other root: planned from the home
  session as it has caught up, committed on the condition that the store
  is still in that state, and planned again on a conflict as described in
  [Storage](#storage).
- **The actions** are namespaced `ext.locations.*`, aliased `location.*`,
  and every one's mode says `outsideRoot`, so MCP and WebMCP report them
  open-world ([Action registry](#action-registry) → Mode):

  | Action              | Mode  | Does                                                                                                                  |
  | ------------------- | ----- | --------------------------------------------------------------------------------------------------------------------- |
  | `location.list`     | read  | the rows, the home store's path, and warnings (no home yet, a duplicate). It writes to no listed store                |
  | `location.register` | write | `{path, label?}`: idempotent by canonical path, and ranks the location first; makes the home store when there is none |
  | `location.forget`   | write | `{id}`: removes the node and its pinned entries from home, as a delete does; the directory is never touched           |
  | `location.open`     | write | `{id}`, `{path}` or `{}` (the home store, made when there is none): the URL of the `kb ui` serving it                 |

- **Opening.** A served root answers its server's URL and ranks first. A
  closed one gets `kb --root <root> ui --port 0 --no-open` started for it
  (`KbRoots.serve`, `serveRoot` in `@kb/runtime`): detached, its stderr to a
  log file, running kb as this process runs it, with a kb child's
  environment (`childProcessEnv("kb")`: what a program needs and kb's own
  `KB_*` and `XDG_*` settings, never a key, since the root may name an
  `env:` credential). The start is done when the
  root's presence names a server answering for it, within about ten
  seconds; that server ranks its root first itself, so a start that fails
  ranks nothing. A start that exits first or does not answer in time fails
  `internal` with the log's tail, and a child that has not served by then
  is stopped with its process group (SIGTERM, then SIGKILL once a short
  grace has passed): until it serves it belongs to the
  start, so a failed or interrupted start leaves no server behind.
  Concurrent opens of one root are one start. In one process a second
  start waits for the first and gets its answer (`oneStartPerRoot`).
  Across processes, a start holds the root's start lock (`.kb/ui-start.lock`,
  the kernel lock the store's writers take, `@kb/file-write`), looks for a
  server again once it holds it, and spawns only when there is none, so a
  start that waited answers the server the other one started. A missing location, or one that is not a
  store, fails `not_found` with its reason and starts nothing. Started
  servers keep running with no supervisor, as a `kb ui` a person starts
  does; `kb locations` shows which are served.
- **Registering is automatic where a person opens a root.** `kb ui` (once
  it listens, and before it writes its presence, so a start that reads the
  presence as done finds the root ranked first) and `kb init` register their root
  (`registerOpenedRoot`): a `location.register` call on the wire of the
  surface that opened it, so its transaction records who made it like any
  call's. A
  server started with no `openedBy` (a test, a harness) registers nothing.
  A refusal is reported on stderr and the open goes on. No other command
  touches home, since hooks and pre-commit run `kb` constantly.
- **Registering, forgetting and opening reach outside the root**, so their
  mode says `outsideRoot` ([Action registry](#action-registry) → Mode),
  which counts as delegated approval, not a declared
  `approval: "required"` that a guard would hold the CLI's own `kb open`
  to. No guard that ships reads it for now, so every caller runs them. The
  agent can list locations; it never reads another store's content.
- **Surfaces.** `kb locations [--json]`, `kb locations add [path]
[--label]`, `kb locations forget <id|label|path>`, and `kb open
[location]` (by id, label or path; `--no-browser` prints the URL; with
  none it opens the home store, the picker as a page). MCP, the agent,
  WebMCP and `kb action-invoke` list the actions with no code of their own.
- **A location that cannot be opened never makes a surface unopenable.**
  The list still answers for a missing root; a stale presence file reads as
  closed; a home store that cannot be read is said in the picker and leaves
  the current root's page untouched.
- **One contract.** `locationsContract` (`runtime/tests`) runs over
  `STORE_BACKENDS` for the home store: register is idempotent by canonical
  path, symlinks included, and ranks first; forget leaves the directory
  byte-for-byte; status for a JSONL store, a SQLite store, a missing path, a
  plain directory and a served root; a malformed location is `broken`;
  listing writes no listed store; the tag and field are minted once; and
  open over a stand-in `serve`. `serve.test.ts` starts a real
  `kb ui --port 0` and reads its presence. The family joins
  `extensionContract` and `surfaceContract` as every bundled family does.

## Days

The days family gives every calendar day a node, made the first time it is
needed, and makes today the place a capture with no chosen place lands. It
is optional and on by default. Its browser half is DESIGN-UI.md →
[Days](./DESIGN-UI.md#days), and the proposal it comes from is
`docs/research/2026-11-10-data-plane-fields-events.md` → §8.

| Package       | Layer, scope       | Holds                                                                                                                                                                                                                                       |
| ------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@kb/days`    | extension, shared  | the declaration, `DAYS_IDS`, the period keys (`period.ts`), the plan (`planDay`), `ext.days.today` and the one-node-per-key guard: one plugin on both hosts, and the registry's capture target (`captureToday`, under `daysRegistryPlugin`) |
| `@kb/days-ui` | extension, browser | "made or edited" on a period's page, the Today row, ⌘K "Go to today", opening on today, and the capture target's provider                                                                                                                   |

- **A period is a node with a key.** `#day`, `#week` and `#year`
  (`sys.tag.day`, `sys.tag.week`, `sys.tag.year`) are tags the family
  seeds, and each templates `sys.f.days.key` (text, one value, hidden): the
  one field that says which period a node is, `2026-11-10`, `2026-W46` or
  `2026`. A period node is found by its key, never by its text or its place.
  So a person may rename "Tue, Nov 10", move it, tag it and fill it, and it
  stays that day ([data-plane freedom](AGENTS.md#data-plane-freedom)).
- **One node per key.** The key is the family's identity data, and three
  things keep it to one node:
  - `ext.days.today` commits only on the state it planned from (the
    store's conditional commit, `persistPlannedEffect`). A caller that
    planned the same day while another committed it is planned again,
    finds the day and writes nothing, in this process or another, on
    either store.
  - A period is made with an id derived from its key alone
    (`periodNodeId`: `days.2026-11-10`, `days.2026-W46`, `days.2026`,
    `days.journal`), or a fresh one when another node holds that id. Two
    clones that each make one day therefore hold one id, and their stores
    merge into one node ([Merge](#merge) resolves by id). The id is where
    a period is made, not how it is found.
  - A commit that would leave two nodes holding one key is refused, from
    every surface (`days.unique-key`).
    This is what stops a person hand-keying a duplicate.
  - A key is a real period of its node (`days.period-key`). Only a node that is one `#day`, `#week` or
    `#year` (or a tag extending one) holds a key, in that period's form, a
    date `2026-11-10`, an ISO week of its year `2026-W46` or a year `2026`.
    The key is judged as stored, never trimmed, so a blank or padded key
    is a malformed one. The check reads a write that changes a node's key
    or tags; a write that changes what a tag extends (or deletes a tag that
    extended one) has every holder judged again over the graph after it,
    so a tag that stops extending `#day` cannot leave its nodes keyed. A
    node that stays a period keeps a key: a write may change it but not
    take it off, since a day without its key is no longer found by its
    date and the family would make a second node for it. Untagging is
    the way out: a `node.update` that leaves a keyed period node no
    period also unsets its key, in the same write (`ext.days.untag-period`,
    an interceptor on `node.update`, on the server and in a tab alike), so
    the page's tag chip, the CLI and an agent each make a day an ordinary
    node by taking `#day` off.

  With the two guards, every key a store holds names one real period, so
  the key needs no lock. It is hidden, and managed by the family
  (`sys.f.managedBy`, [Data model](#data-model--everything-is-a-node)): a
  person who opens a day's debug fields sees it at rest and may re-key a
  mis-dated day to another free date, a correction the guards admit.

- **The hierarchy is made lazily, in one transaction.** `ext.days.today`
  (`{day?}` → `{id, made, restored?}`) answers a day's node, and in the same
  transaction makes whatever is missing above it: the journal root, the
  year, the ISO week and the day, each found by its key first, so a week a
  person moved keeps its new days. A week belongs to the year its Thursday
  falls in, so 2027-01-01 sits under 2026 › Week 53. Nothing is made ahead
  of time, and nothing existing moves but out of Trash: the family files only
  the nodes it makes.
- **A day a person asks for is never in Trash.** A period keeps its key there, so
  no second one can be made, and the `journal` setting still names a journal
  there. `ext.days.today` therefore brings the day it is asked for out of Trash,
  and the week, year or journal that holds it or is to hold it
  ([A place kb chooses is never in Trash](#a-place-kb-chooses-is-never-in-trash)),
  and its answer names what came out (`restored`).
- **A day carries the person's tag.** The family's settings `day tag`
  (`sys.f.days.dayTag`) and `week tag` (`sys.f.days.weekTag`), each a ref to
  one tag, choose the tag a new day or week gets: empty, it is `#day` or
  `#week`, and a person points it at a tag of theirs that extends the base
  (`sys.f.extends`, read through its chain). So with `#my day` extending
  `#day`, every new day carries the person's fields, and `#day`'s key and
  the sections a `#day`'s page shows come with it through the chain
  ([Data model](#data-model--everything-is-a-node), "A tag extends tags"). A commit that
  points a setting at a tag that does not reach its base is refused with
  why (`days.period-tag`). A chosen tag that later
  stops extending the base, or is deleted, reads as the base, as a
  `journal` naming a deleted node reads as empty. Existing days keep their
  tags; years stay `#year`.
- **The journal root is a setting.** `journal` (`sys.f.days.journal`, a ref
  on the family's node) names the node years go under. Empty, the first day
  makes a top-level "Daily notes" and points the setting at it, in the same
  transaction. A person may point it at any node to keep their days there.
- **The day is the caller's, else the store's.** `ext.days.today` takes
  the calendar date from its caller: the page passes its local day.
  Without one, the action uses today in the store's zone: the family's
  `time zone` setting (`sys.f.days.timeZone`, an IANA name), or the zone of
  the process that runs it when the setting is empty or names no zone. A
  process serving a store may run far from its person (a server in UTC for
  a person at UTC+7), so the zone is the store's to say. The page keeps
  its own day, so without the setting a capture made away from the page
  just after the person's midnight lands in the person's yesterday.
- **Captures land in today.** Where a node made with no chosen place goes
  is the role `ui.capture-target` ([Provider roles](#provider-roles)), on
  the page and the registry alike: the page's captures, every
  `node.add` or `node.addTree` that omits its parent, from `kb add`, MCP or
  a script, and a [`node.restore`](#taking-a-node-out-of-trash--noderestore)
  of a node with no place to go back to. Core owns it, and core's default answers the top level. The
  days manifest claims a replacement at priority 50 that answers today's
  node: on the page in the page's day, and on the registry in the store's
  (`captureToday`), planning the day and whatever is missing above it into
  the add's own transaction. Any of these run in a tab (by a
  WebMCP tool, a script) commits locally under the page's day and pushes
  the place the page's capture target chose, in the input its action
  declares for one (`places`), so the server commits it under the same day
  and nothing moves when the tab's day and the store's differ
  (`capture-zones.scenario.test.ts`); from `kb` or MCP it lands in the
  store's day. If
  days fails, the role's recovery demotes it and core's default answers.
  When today's node is refused, or kb is away and the page does not hold
  it, that one capture goes to the top level and a toast says why; the next
  one asks days again.
  With days off, or core chosen on the role's node, a capture goes to the
  top level as before. The family's `captures`
  setting (`sys.f.days.captures`: `today` or `top level`; empty reads as
  `today`) sends captures to the top level with days still on, as a store
  kept in a repository does so its agents' gaps and todos are not dated.
  Another family may claim the role the same way (an inbox, say).
- **A node is dated a day by any date field.** A value in a date-typed
  field, whichever field and family, dates its node that day: the field's
  type says a value is a date, and a date value is stored as its
  `YYYY-MM-DD` text, which is the day's key. There is no shared date
  field.
- **Date fields link to days.** The family declares a carrier over every
  field (`refCarriers`; [Refs](#data-model--everything-is-a-node)): a date
  value mentions its day's node, so the day's References and `kb backlinks
<day>` list every node dated it, with no stored link, and References
  lists it under the field that dates it ("as due"), as under any field a
  reference comes through. A value dated before its day exists is
  mentioned once the day is made. The carrier names the day by its key
  (a `KeyRef` on `sys.f.days.key`), not by an id, so a day is mentioned
  under whatever id it was made with: `days.<date>`, a fresh id when that
  one was taken, or the id of a day merged in from elsewhere.
  Following a date value opens its day, made if need be: days replaces the
  page role `ui.date-target` ([Provider roles](#provider-roles)).
- **A day's page is the node page.** What a family shows on a day is a
  section it contributes for `#day` to core's `ui.node-sections`
  (DESIGN-UI.md → [Node pages](./DESIGN-UI.md#node-pages)), never a
  page of its own; days contributes "made or edited", off by default.
- **No month nodes yet.** A month is not on the path to a day, and no view
  reads one, so the family seeds no `#month` until one does.

## Sandbox

Code that a model writes runs in a sandbox (roadmap decisions 4 and 5 in
`docs/brainstorms/2026-09-29-kb-genui-canvas-agents/README.md`). A code view
(View nodes → Code views) draws something; a script, attached to a view,
would add behaviour to it (GAP-SCRIPTS below). Both are one system: one
capability API, one bridge, two engines under one contract. The vocabulary
is `@kb/sandbox` (`packages/contract/sandbox`); the engines are
`@kb/sandbox-quickjs` and `@kb/sandbox-worker`.

### The capability API

- **One dialect on both hops.** Guest code talks to the frame that runs it,
  and the frame talks to the kb page, in the MCP Apps bridge's JSON-RPC
  (`MCP_APPS_METHODS` in `@kb/contracts`; the messages are
  `protocol.ts`). A graph read or a write is `tools/call` of a registry
  action, so a guest's call passes from hop to hop unchanged and reaches the
  invoke core like any other call. kb's own methods are `kb/draw`,
  `kb/event`, `kb/anchors`, `kb/fail` and `kb/status`. Everything a guest or
  a frame sends is decoded before anything reads it.
- **The guest's API is one prelude** (`prelude.ts`), run first in every
  engine above a bare string pipe (`__kb_post` out, `__kb_receive` in), so
  both engines offer the same API: `kb.subject`; `kb.node(id, depth)`
  (`node.get`); `kb.query(edn)` (`graph.query`); `kb.invoke(action, input)`,
  which resolves to the output or rejects with an error carrying the
  receipt's `code`; `kb.draw(drawing)`; `kb.on(type, handler)` for the
  events the view it runs for declares (`ViewKey.events`, carried to the
  run as `RunInput.events`; `runGuest` hands it no others) — a code view's
  are `click`, `input`, `change` on what it drew (`DRAWING_EVENTS`) and
  `data` when the graph changed;
  `kb.h`; and `console`. The code is the body of an async function, so it
  may `await` at its top level, and any error it throws, now or in a
  handler, ends the run with that error's message.
- **A drawing is data, never HTML** (`drawing.ts`): text, an element
  `[tag, attrs?, ...children]` or a list. The host builds it from an
  allowlist of HTML and SVG elements and attributes: nothing that runs
  script (`script`, `on*`), loads (`img`, `src`, `url(` in a style, an SVG
  paint server outside the drawing) or navigates (`a`, `href`, `form`,
  `formaction`) survives. The browser builds it element by element
  (`drawingToDom`, no parser); a snapshot writes it as escaped HTML
  (`drawingToHtml`).
- **`runGuest`** is the one driver every host uses: the frame in the
  browser, the snapshotter on the server and the contract suite. It starts
  the engine, decodes what the guest sends, draws through the allowlist,
  and answers calls through the host's capability host.
- **`answerToolCall`** is the host side: the grant decides whether a call
  may be made at all, then the invoke core decides it as the `script`
  actor. The guest's call has no envelope, so it can name no actor and
  approve nothing; only its host can bring a person's answer.

### Grants and the script actor

- **A grant** (`CodeGrant` in `@kb/sandbox`, a code view's setting) is
  `{reads: none | subject | graph, actions}`. `subject` reads the node the
  code is shown for and the nodes under it, through `node.get`; `graph`
  reads every node and may run the graph's reads (`graph.query`,
  `graph.search`); any other action must be named in `actions`. The
  default reads the subject and calls nothing. `grantSentence` (`@kb/code`)
  says a grant in words, as every surface that shows one shows it.
- **A grant bounds every call to its subject.** Each action declares the
  keys of its input whose values are the nodes a call acts on
  (`ActionDefinition.targets`: an id, ids, or null for the outline's root),
  and a code's call of any named action is made only when it names one and
  every one is the subject or under it, whatever the grant reads: a canvas
  verb acts on its `canvasId`, `tx.apply` on its canvas and its
  `propTargetId`, `node.update` on its node and the parent it moves it to.
  An action that declares none (`promote`, which makes a node at the root;
  `ext.agent.complete`, which spends the person's model) is no code's to
  call. The host stamps each call with its run's grant and
  subject (`ActionInvocation.script`, by `answerToolCall`, never the
  guest), and the invoke core decides it (`scriptRefusal` in
  `@kb/sandbox`, asking `grantRefusal` with `callTargets`): one place,
  which every script call reaches from the page and from the server alike.
  `sandboxContract` and `script-run.test.ts` pin it. What a call names is
  only where it starts; the bound holds on what it does, in three places:
  - **What it writes**, at the commit (`persistEffect` asks
    `scriptWriteRefusal`), which every write passes whichever action
    planned it: each node the transaction removes ([Removal](#removal); where
    one put in Trash goes is not asked), and each it writes as it
    was and as it will be, is the subject or under it, and so is each node a
    written node comes to point at (`KbIndex.referencesOf`: a child, a ref
    value, a `[[id]]` token, a canvas card — every carrier of the reference
    relation). A reference already there is the script's to keep, so it may
    move the card a person made for a node elsewhere and may not make one;
    and a reference to the vocabulary nodes are written in (`isVocabulary`:
    `sys.*`, a tag, a field, a field's option) is no reach, so a script tags
    what it writes. A move or reorder that writes a parent beyond the
    subject, a delete that detaches one, a bind that sets a field on a node
    beyond it and a card placed for one are each refused there.
  - **What it reads around what it names**, through `readableNodes`: for a
    script whose grant does not read the graph, what it reads in full
    (`readsInFull`) and every other node bare (its id, no words, fields or
    children), so what points at it still finds it and what it says stays
    unread. It reads in full its subject and what is under it, and the
    vocabulary: every tag, field and field option (`isVocabulary`), the one
    rule its writes already follow, where a reference to the vocabulary is
    no reach. The vocabulary is the schema every script reads, so text a
    person puts in a tag's, a field's or an option's name is readable to
    scripts. A query asked on its behalf answers only the rows that name no
    node it reads bare (`readableQuery`). A canvas action reads kb through
    these (`readableEffect`, `readableQueryEffect` in `@kb/ext-canvas`): a
    script's description, lints and picture of its canvas, and what a bind
    is refused for (the field, its target's tags, its target query), say
    nothing of a node beyond its subject. Two things stay readable, by
    design: whether an id exists, since a bare node keeps its id; and
    whether a target the script reads matches a person's target query whose
    answer depends on nodes it does not, since enforcing the constraint at
    all says that much.
  - **What an action calls for it.** A call made while another runs
    (`CoreInvoke`) is made as that one's caller (`callWithin`, in the invoke
    core): a call a script's call makes is that script's, with its reach,
    whatever it says, so its grant bounds it — `describe` lists a board's
    scripts through `ext.code.script.list` only for a grant that names it.
    `script-reach.test.ts` replays each escape through the real invoke core.
- **`script`** is the fourth actor (`ACTORS` in `@kb/model`): code in the
  sandbox, whoever wrote it, never a person. It is the one actor kb holds
  to something by its name (`madeByScript`): a script's call meets its
  grant, as above, and never starts a script run (the code family's
  `script-run` guard). `SCRIPT_WIRE` carries approval only as far as its
  host can put a person behind a call. In the kb UI a call a guard asks
  about shows a card in the code view: Approve once makes the same call as
  the script's with `approved`, Decline makes it without, and the invoke
  core refuses that again (DESIGN-UI.md → Code views). No guard that ships
  asks for now (Action registry → Current stance).

### Limits

`SandboxLimits` bound a run, per engine (`ENGINE_LIMITS`): time per turn
(500 ms in QuickJS, 5 s in a Worker), heap (32 MB in QuickJS; a Worker's
cannot be capped), stack, messages per second (200), message and result size
(512 Ki characters), calls waiting at once (16) and drawing size (10 000
nodes). A turn is one delivery to the guest with the promise jobs it leaves.
Crossing any bound ends the run with a reason (`GuestEnd`: `interrupted`,
`out-of-memory`, `flood`, `oversized`, `error`, `stopped`) and a sentence a
person can read; the host stays up. The page also cuts off a frame that
sends it more than 400 messages a second.

### Engines

- **QuickJS-wasm for untrusted code** (quickjs-emscripten 0.32.0, MIT). The
  host brings the WebAssembly in the form it can load: the page's frame has
  no connection, so its build embeds it (`singlefile-browser`); a kb process
  reads a `.wasm` file (`wasmfile`), which `bun compile` turns into machine
  code. Each run gets
  its own WebAssembly instance; the guest's realm holds the language and
  the prelude and nothing of the host. QuickJS enforces the bounds itself:
  an interrupt handler ends a turn past its deadline (and remembers it, so
  a guest that catches the interrupt in an async function is still
  stopped), and the runtime refuses an allocation past the heap and a frame
  past the stack.
- **A Worker for trusted code**, started from a blob holding a bootstrap,
  the prelude and the code (nothing fetched, nothing evaluated from a
  string). It runs at full speed. The bootstrap keeps the pipe's ends and
  removes every API that connects, stores, schedules or spawns, so the
  guest sees the same API; a watchdog terminates a turn past its bound.
  The removal is a courtesy; the boundary is the frame's CSP, which the
  Worker inherits.
- **One contract.** `sandboxContract` (`@kb/test-kit`) holds both engines,
  from each engine's tests, for every run kb hosts — one per bundled view
  that declares events (a code view's code, a canvas's scripts), each
  hearing that view's events (`ViewKey.events`) and no other — to the same
  properties: they draw, read as the
  script within the grant, a write that asks comes back
  `approval_required` and cannot be approved by the guest, no network,
  timers or raw pipe, an infinite loop (also in a handler) is interrupted, a
  memory bomb, a message flood, an oversized message and too many waiting
  calls are stopped, errors end the run with their message, and the host
  stays up after a run it cut off.

### The frame

- An iframe sandboxed with `allow-scripts` alone (`SANDBOX_IFRAME_FLAGS`),
  so its origin is opaque: no storage, cookies or DOM shared with the page.
  `kb ui` serves its document at `/sandbox` (`sandboxFrameDocument`) with
  `SANDBOX_FRAME_CSP`: `sandbox allow-scripts` (sandboxed even when opened
  directly), `default-src 'none'`, `script-src 'self' 'wasm-unsafe-eval'`,
  `worker-src blob:`, `connect-src`, images, fonts, media, objects, frames
  and `form-action` `'none'`, `frame-ancestors 'self'`. Its one script,
  `/sandbox/frame.js`, is built on its own (`vite.sandbox.config.ts`) into
  a classic file with every import inlined: a module script would need CORS
  from an opaque origin, and a second file a connection.
- It is an MCP Apps app whose host is the page: it sends `ui/initialize`,
  takes the run as `ui/notifications/tool-input` (`RunInput`: code,
  subject, events, engine, limits), runs it, reports `kb/status`, and forwards the
  guest's `tools/call`. It listens only to its parent window.
- The page's end (`lib/sandbox-host`) listens only to its own frame's
  window, answers the handshake with the theme's tokens, and answers tool
  calls through `answerToolCall` over the browser's one invoke path. A frame
  that loads a second document after it initialized — the one navigation a
  CSP cannot forbid — is cut off and sent nothing more.

### Trust

- **Where untrusted code runs.** Trust changes only the engine: untrusted
  code runs in QuickJS, trusted code in a Worker, and both get the same API
  and the same grant. So untrusted code runs only where its grant, the
  guards and its scope bound what it does. A code view runs
  untrusted, because it runs only when a person opens it, and it draws for
  them. A snapshot (Snapshots, above) runs untrusted on the server, in the
  read scope, so it writes nothing and, like every run, reaches no network.
  A script (Scripts, below) never runs untrusted. It runs on its own,
  whenever its view tells it something, and it may write, so a person
  trusts its digest first, and `ext.code.script.run` refuses an untrusted
  one before anything runs. This is the one statement of the model;
  `view-render.test.ts` pins the snapshot (no write, no network, no timer),
  and `script-run.test.ts` and the scripts host pin the script.
- **Untrusted by default; trusted by a person, per digest, per machine.**
  `codeDigest` is the SHA-256 of exactly what runs: the code as stored,
  untrimmed, and its grant (`kb.sandbox/1`). The page computes it from the
  code it shows and hands the frame, never reads it from the node or the
  guest; one changed character, or a wider grant, is code nobody trusted.
- `sandbox.trust` (write, declaring approval required), `sandbox.untrust` (write) and
  `sandbox.trusted` (read) reach the `CodeTrust` port (`@kb/contracts`),
  whose adapter (`@kb/workspace-fs`) keeps `<data>/trust.json`, shared by
  every root for this user. Each record names its machine; only this machine's
  records count. **Legacy `.kb/trust.json` is ignored by normal trust lookup.**
  Approvals are independent records. Approving the same digest for another
  source file set adds provenance without overwriting an earlier record or a
  bare own-code approval. Retiring one provenance does not withdraw another
  approval of that digest. Installing or updating code whose digest is already
  approved atomically attaches its verified source provenance; this operation
  cannot grant trust or revive a revoked digest. Explicit untrust withdraws all this machine's records
  for the digest.
  The same ledger holds [shortcut confirmations](DESIGN-UI.md#outline-editor-i1);
  their canonical content and interaction policy live there.
  Repository bytes are never a source of authority: `CodeTrust` has no root
  parameter, reads only the per-user file, and a read never writes or deletes.
  `extension.list` reports the old file as ignored when present.
  `kb trust import [root]` reviews that root's digests for this machine and
  returns without prompting when there are none;
  `sandbox.trust.import {root, digests}` declares required approval, displays that
  explicit digest list in the approval request and rechecks membership before
  trusting only that list. Import never modifies or removes the legacy file,
  including other machines' records. This is the opt-in path for existing
  approvals. The backup path is now `<data>/trust.json`.
  Installed trust records additionally name their extension and file-set hash.
  The trust port exposes this machine's records for offline review and collection;
  records without provenance retain their ordinary meaning.
  An undecodable shared file trusts nothing on reads; every trust/untrust write
  refuses it with its path and leaves its bytes unchanged. Writers serialize
  across processes; readers observe complete atomically replaced snapshots.
- Trust requires a person (Action registry → Current stance). A script cannot
  trust, since the action declares no `targets` and so is no code's to call
  (Grants). Trust changes the engine and
  its limits, never the capabilities: a trusted run has the same API and
  the same grant.
- **What trust approves.** Trusting a digest approves the behaviour of
  bytes a person read, and those bytes run with the reach they are given:
  sandboxed code's grant, a repository extension's, the owner's. For a
  repository extension the digest guarantees that the closure kb imports is
  the approved bytes, and approved code is owner code: what it loads or does
  when it runs is not checked ([Core boundary &
  extensions](#core-boundary--extensions) → Approved means owner code).
- Promoting a code view to a view type is writing it as a repository
  extension: its key, its settings and its drawing in a page half, approved
  by the same gesture over its closure ([Core boundary &
  extensions](#core-boundary--extensions)). No gesture writes that module
  from the view node; a person or an agent writes it, and the person
  approves what was written.

### Scripts

A script adds behaviour to a view, as a code view draws something: one
system, one runner, one trust.

- **A script is a node.** A `#script` node (`sys.tag.script`, the code
  family's) keeps its code and grant in a code view's two fields
  (`sys.f.code`, `sys.f.code.grant`); a node names its scripts in
  `sys.f.scripts` (ref, many), read by `scriptIdsOf` as `hostViewIds` reads
  `sys.f.views`, and `scriptOf` reads a script's code and grant
  (`@kb/code` `script.ts`). The `#script` tag and `sys.f.scripts` both
  configure the code family (`sys.f.configures`), so minting, editing or
  untagging a script, and attaching one to a node or taking it off, is
  configuration metadata. Configuration policy evaluation remains deferred
  (Action registry → Current stance, `// GAP [[01M5E2DAVRH5CWKM27BVDYW19T]]`),
  so any caller can attach a trusted script to any node in any store on this machine. Declared required
  approval on execution does not restrict editing or attachment.
- **A view declares what it tells a script** (`ViewKey.events`) and emits
  it on a channel (`createViewEvents`, `@kb/ui-sdk`); it mounts
  `ViewScripts` for the nodes it shows. The family that keeps scripts
  provides the host that runs them (`ScriptHostService`, `ScriptsHost` in
  `@kb/code-ui`), so the view names no script, field or runner, and the
  host names no view. The canvas is the first such view: its board's
  scripts run across its pages, and the page's own while it is shown.
- **A script runs as code views do, with one difference: never untrusted.**
  It runs on the page's one runner (`SandboxFrame`, `useSandboxTrust`,
  `useSandboxPorts`), with its node as `kb.subject`, its grant, the
  `script` actor and the view's events. A script reacts to a view
  on its own and may write, so it runs only once a person has trusted its
  `codeDigest` (and then in a Worker); until then it is listed with its
  code and grant and a Trust gesture, and nothing of it runs. A call that
  asks is the same card as a code view's.
- **What it draws lies over its view.** Its frame covers the view,
  see-through, and lets every gesture pass to the view beneath. An element
  it draws with `data-anchor` naming a thing of the view (a canvas item's
  id) stands on that thing's rectangle as the view draws it now: the view
  tells where its things are (`ViewLayout`, `createViewLayout`), the page
  passes it to the frame (`kb/anchors`, `SandboxAnchors`), and the frame,
  not the guest, keeps every anchored element there (`placeAnchored`,
  `@kb/sandbox` `anchors.ts`), so a drawing follows the camera without
  being drawn again; one whose thing is not drawn is hidden. The canvas's
  anchors are its items' screen bounds in whichever projection shows
  (`itemScreenRects`), which the projection contract holds to where each
  projection draws them (DESIGN-UI.md → Canvas → Projections).
- **It never lies over what takes a press.** A frame lets every gesture
  pass, so a drawing over a card or an edge could pass for a control and
  send the press to the card beneath. The view therefore also tells where
  it takes gestures (`ViewLayoutState.interactive`: boxes, and lines as
  wide as they reach), and the scripts host masks its overlay layer off
  every one of them (`overlayMask`): what a script draws shows only where
  the view takes no press, so a press always reaches what is drawn where
  it lands. The canvas's are everywhere its pointer reaches something
  (`pressRegions`): each item's rectangle grown by the chrome its
  projection draws round it (`PressChrome`: in 2D the ports on every card,
  and a selected card's corner and rotate handles, whose geometry is the
  one `canvas-chrome` states and the handles are drawn by), each edge's
  route projected through the camera (`edgeScreenLines`) and, in 2D, its
  label, and the 3D gizmo's handles, the bounds of the meshes its own
  picking hits (`SceneGizmo.reach`). The view's chrome above the scripts'
  layer (toolbars, inspectors) paints over any drawing already.
- **Once, on request** (tldraw's exec): `ext.code.script.run` runs a
  trusted `#script` against a node until it is quiet (`snapshotRun`, with
  `CoreInvoke` as `write`), on the host's engine, each call the script's.
  It declares required approval (Action registry → Current stance); an untrusted script is refused before anything runs.
  The scripts panel's Run once is the person's. Code never starts a run:
  the code family's guard denies it to `script` (`script-run`), so code
  cannot chain runs.
- **Listed with its trust**: `ext.code.script.list` tells the scripts some
  nodes name, each with its grant and whether a person trusts it; a view's
  agent verb says which scripts run on it through it (the canvas's
  `describe`), so a view never reads a script's fields.
- **It writes through the view's actions.** A canvas script reads with
  `kb.invoke("ext.canvas.describe", …)` and writes with the canvas verbs,
  within its grant, as the `script` actor: locks, lints, the guards and the
  sys-write rule hold because they hold for the path.

### Snapshots

A code view on a page (`render.view` as html, every `ui://kb/view/<id>`
resource) shows what its code draws as of the render, above its text. The
code runs on the server: MCP Apps lets a resource declare connect, resource,
frame and base-URI domains but no `'wasm-unsafe-eval'` or `worker-src`, so
neither engine could run inside a conformant host's iframe. The code view's
figure asks two core references, each a `Reference` that is null by
default, and draws nothing unless both are bound. `kbRuntimeLayer` binds
both:

- `UntrustedEngine` (`@kb/sandbox`) is the engine the code runs on. The
  runtime binds QuickJS, so a snapshot is untrusted whatever this machine
  trusts.
- `CoreInvoke` (`@kb/contracts`) is the invoke core, called with a scope; the
  figure calls it as a read (`read`). Every call is
  made as the script's, and a call to a write is refused before the invoke
  core, because drawing a page is a read.

`snapshotRun` waits until the run is quiet (no call
waiting, nothing unread), at most 2 s, and returns the last drawing with the
run's end. As text (`render.view` as md, Claude Code) a code view is its
code, its grant and where it runs.

### The threat model

Each threat, the fences against it, and the tests that pin them.

| Threat                 | Fences                                                                                                                                                                                                                                                                                     | Pinned by                                                                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Escape from QuickJS    | The guest realm is QuickJS's alone, in its own WebAssembly instance per run, reaching the host only through the string pipe; in the browser a second fence, the opaque-origin frame and its CSP; on the server (snapshots) the WebAssembly sandbox alone, with only read actions behind it | contract: no network, no timers, no raw pipe (`sandboxContract`); `kb ui` serves the frame sandboxed (`request-guard.test.ts`)                                            |
| Frame origin and CSP   | `sandbox="allow-scripts"` without `allow-same-origin`, repeated as the CSP's `sandbox`; `script-src 'self' 'wasm-unsafe-eval'`, no `'unsafe-inline'` script and no `'unsafe-eval'`; `frame-ancestors 'self'`                                                                               | `capability.test.ts` (the policy), `request-guard.test.ts` (served with it)                                                                                               |
| postMessage spoofing   | The page hears only its frame's own window and decodes every message; the frame hears only its parent; the page posts nothing to a frame that loaded a second document                                                                                                                     | `sandbox-host.test.ts`                                                                                                                                                    |
| Exfiltration           | `connect-src`, images, fonts, media, forms and frames `'none'`, inherited by the trusted Worker; the drawing allowlist drops every element and attribute that loads or navigates, so the one navigation a CSP cannot forbid has nothing to start it                                        | `drawing.test.ts`; contract: no network                                                                                                                                   |
| Prompt-injected writes | The grant names every action the code may call; each call is made as `script` and meets its grant at the call and at the commit; the guest cannot set `approved` or its actor; a snapshot refuses every write                                                                              | contract: outside the grant never reaches the invoke core, approval cannot be self-granted; `capability.test.ts`; `view-render.test.ts` (a snapshot's write is forbidden) |
| Denial of service      | Turn deadline (interrupt, watchdog), heap and stack caps in QuickJS, message rate and size, waiting-call bound, drawing bound, the page's own rate limit on the frame                                                                                                                      | contract: infinite loop, loop in a handler, memory bomb, flood, oversized, waiting calls; QuickJS heap and stack tests; `sandbox-host.test.ts` (flood)                    |
| Trust spoofing         | The digest is over exactly what runs, computed by the host from the code it runs; trust is local state, per machine, never committed; trusting is a call to `sandbox.trust`, which no guest can reach                                                                                      | `capability.test.ts` (digest covers every character and the grant); `trust.test.ts` (per machine)                                                                         |
| Trust by a non-person  | Core refuses unapproved required actions even with governance off. A shell can allocate a fake pty or write trust.json directly; accounts bound that power. GAP [[01M413SP3QSSQJMKKDK3W3J6G8]]                                                                                             | surfaceContract; CLI approval test                                                                                                                                        |
| Forged page Origin     | Origin alone selects the person's page wire. A local process can forge it; this is a known limit, not browser authentication. GAP [[01M413SP3QSSQJMKKDK3W3J6G8]]                                                                                                                           | server/guard.ts; page-wire surface contract                                                                                                                               |

What the sandbox does not promise: `approved` and the actor are declared,
not proven (GAP [[01M413SP3QSSQJMKKDK3W3J6G8]]); a Worker's heap is not
capped, only its time; QuickJS runs on the frame's main thread
(GAP-SANDBOX-THREAD); and a `graph.query` that the grant allows is bounded in
its result, not in what it costs to run (GAP-SANDBOX-QUERY-COST).

### Gaps

- `// GAP [[01M54DFMDJFYRDM8ZZXQB749PQ]]` (`@kb/code-ui`'s `scripts-host.tsx`).
  Expected: a control a script draws over its view takes a press, while a
  press anywhere else reaches the view. Current: the frame lets every
  gesture pass, so what a script draws over a view is a picture. Closes: the
  frame tells the page the boxes of what it drew that takes gestures, and
  the page lets presses through only there.
- `// GAP [[01M41DKVB5R21NRCE4T9R4KES1]]` (the frame, `src/sandbox/frame.ts`).
  Expected: untrusted code runs off the frame's main thread, so a turn that
  runs to its deadline never holds the page, even where the browser does
  not give a sandboxed frame its own process. Current: QuickJS runs on the
  frame's main thread, so a turn can hold it for up to 500 ms. Closes:
  QuickJS inside a blob Worker in the frame, with the same engine port.
- `// GAP [[01M41DKVSGG1R5A27Q49SBPHDD]]` (`grant.ts`). Expected: a guest's
  `graph.query` is bounded in time as well as result size. Current: the
  result is bounded; a query that is expensive to evaluate runs to its end
  on the replica (in the browser) or the server. Closes: a deadline in the
  query layer that the invoke core can pass down.
- `// GAP [[01M41DKW6PFA4FX6FRNWBV03ED]]` (`code-page.tsx`). Expected: a person
  edits a code view's code and grant in the view, checked by its key like
  the chart's spec editor. Current: code is written by `view.propose` (an
  agent), or by editing `sys.f.code` as a field. Closes: an editor beside
  the code panel that writes through the key's check.

## Repo integration

- Code at the repository root. Committed lockfile; `flake.nix` builds the
  `kb` package from it.
- Data `.kb/` (nodes.jsonl, queries/, views/). Generated docs `docs/rules.md`
  and `docs/todos.md`.
- A consuming repository installs the `kb` binary and runs it over its own
  `.kb/`; MCP registration is `kb mcp` from PATH.
- JSONL = intentional repo data → committed, not backed up as state.
- Seed: migrate current `TODO.md` items into tagged todo nodes (M5).

## Milestones

- **M1 Core**: model, system-node seed, JsonlStore (+50k benchmark), query index, contracts, registry, `node.*`, `graph.query`. bun tests.
- **M2 CLI**: commander wiring, name resolver UX, saved queries (`kb run`), shorthands.
- **M3 MCP**: stdio server, manifest-driven registration.
- **M4 Materialize**: view specs, todos.md view, `docs.check` + pre-commit hook wiring.
- **M5 Integration**: alias, ai-agents MCP wiring, CLAUDE.md section, TODO.md migration.

## Execution: orca orchestration, cursor:claude ≈ 3:1

- M1 first (everything depends on contracts + store). After M1 merges,
  **M2/M3/M4 run fully parallel** in separate orca worktrees — they touch
  disjoint dirs (surface/cli, surface/mcp, operations/docs-*). M5 last on main.
- Worker assignment: **cursor agents** implement M1, M2, M3 (3 workers);
  **claude agent** takes M4 (materialize + hook touches `.githooks`, closest
  to repo conventions). ≈3:1.
- I orchestrate via orca-cli: dispatch, wait on worker_done, run
  `cavecrew-reviewer` on each worktree diff, **fix findings myself**, merge
  sequentially (M1 → parallel trio → M5).

## What kinds of extension kb supports

What a plugin can add or change, and what it cannot, read from the code
as it is. Every kind below goes through the one kernel (`@kb/plugin`) as
a service a plugin provides and others inject, or a contribution to a
point. A plugin reaches another through an injected service or a declared point it lists in `uses`.

| Kind                             | How                                                                                                                                                               | Where it runs                          | Examples                          |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | --------------------------------- |
| Actions                          | `ActionPoint` (`provideAction`)                                                                                                                                   | every surface, through the invoke core | each family's verbs               |
| Policy over calls                | guards, `ActionGuardPoint` (`guardAction`)                                                                                                                        | before a call and before its commit    | governance's approval and `force` |
| Transforms of calls              | interceptors, `ActionInterceptorPoint` (`onAction`)                                                                                                               | around a call's input and output       | —                                 |
| Who the person is                | `IdentityPoint` (`identity.providers`)                                                                                                                            | the `kb ui` server's request guard     | proxy headers, Tailscale          |
| Views and templates              | `ViewKeyPoint`, `TemplatePoint`                                                                                                                                   | server text, docs, the page            | outline, collections, docs        |
| Page UI                          | `ui.routes`, `ui.views`, `ui.sidebar`, `ui.docks`, `ui.overlays`, `ui.commands`, `ui.palette-steps`, `ui.keybindings`, design systems, backdrops, option previews | the page                               | every `-ui` half                  |
| Conversations with the page      | `ChannelPoint`, beside `UiHost`                                                                                                                                   | the `kb ui` server                     | the agent sidebar                 |
| Seed, settings, declared options | the family's declaration                                                                                                                                          | the bundled fold, every store          | each family                       |
| Family-owned seams               | a point or service a family mints                                                                                                                                 | wherever that family reads it          | `graph.themes`, `lab.studies`     |
| Repository code                  | a trusted closure in `.kb/extensions/`                                                                                                                            | server and page, as owner code         | a repo's own family               |
| Untrusted code                   | scripts in the sandbox                                                                                                                                            | QuickJS or a worker, with a grant      | canvas and code scripts           |

**How extensibility works, by design.**

- **Another implementation is another provider, chosen by configuration.**
  [Provider roles](#provider-roles) own replacement and election.
- **Taking part is a point with a stated combination rule**, never a
  wrapped service:
  - interception: guards, strictest verdict, and interceptors, in order
    (NestJS's guards versus interceptors, Envoy's filter chain, Fastify's
    lifecycle hooks);
  - identity providers, a resolver rather than an interceptor: the first
    answer holds (Cordis's `bail`).

  Most other points are collections a reader lists or looks up by id. A
  review of every point against these rules, and of what a plugin author
  would expect and not find, is
  `docs/research/2026-10-20-extension-points-mece/`.

- **Order is the kernel's:** dependencies first, then load order. There is
  no `prepend` or priority.
- **Trust, not the plugin model, is the boundary.** A trusted extension
  runs in kb's process with the owner's power, unlike VS Code, whose
  extension host is a separate process the editor survives. kb isolates
  only code it does not trust: sandboxed scripts, with their grants
  ([Sandbox](#sandbox)).

**Not offered, by evidence.**

- **A storage backend from a plugin.**
  - The store is fixed when kb is assembled. `BACKENDS` in
    `app/runtime/src/store-selection.ts`, the composition root, is the one
    table of adapters (`STORE_BACKENDS`: `jsonl`, `sqlite`).
  - A root's store is selected and opened before any registry or kernel
    exists (`openKb` → `selectStore`), so no plugin is loaded early enough
    to provide one.
  - A new backend is a new `EffectStore` adapter package and a row in that
    table. It joins the shared store contract (`store-contract.ts` over
    `STORE_BACKENDS`), as One contract, every implementation asks.
- **Isolation scopes**: a sub-scope with its own implementation of a
  service name, as Cordis has. Nothing needs it yet.

### Point specifications

The [extensibility parity design](docs/research/2026-11-08-extensibility-parity.md#4-declared-points) motivates this contract. Every point key carries a spec: cardinality (`list`, `keyed`, `single`, or `chain`), reader combination prose, accepted kernels (`registry`, `server`, `page`), and minimum isolation tier. A point may accept multiple kernels; guards and interceptors accept registry and page, while shared declarations accept all hosts. Kernels require an explicit host and refuse contributions to another host with `wrong-kernel`. A plugin reads the host it is applied in (`ctx.host`), and one plugin consults it: the declaration plugin (`declarationPlugin`, which every host loads of a family's declaration) contributes each part of a declaration only to a kernel the part's point accepts, read from that point's own spec (`kernelHosts`), so a declaration's migrations reach the registry and the server and the page loads the rest. Every other contribution meets the strict check. Single points accept one contribution; keyed points refuse repeated ids, aliases, or the member path named by `keyBy`. Lists and chains retain contribution order. The effective extension report includes each live point’s spec and ordered contributions.

Point names and specifications live in shared `PointDefinition` values. Core's
are `CORE_POINT_DEFINITIONS`; a family's are exported by its shared package.
The page keys and owners read those values, so host metadata can be read
without importing page implementation code.

A contribution is checked before it is taken, and one that is refused refuses
its plugin whole. At every point the kernel asks that it is a contribution:
an id, a value, and aliases that are ids. A point's `contract`, a Standard
Schema, then decodes the value. The compiler holds what kb ships to its
point's type. A repository extension is code no compiler read, and a host
reads what it contributed on every call, so its authority also carries a
contract for each `kb.*`, `action/*` and `tx/*` point it reaches
(`extensionContracts` in `@kb/contracts`): the members that point's readers
use. The extension is reported by its file, with the point, the contribution
and the member that is wrong. Of the `ui.*` points, only colour tokens and
value kinds have a contract (GAP [[01MAP57GS7JYRPC9187KXGKAY0]]).

A spec may say what the point is for (`about`): its `title`, the `noun` for
what a plugin contributes to it, a one-sentence `summary`, and, for a point a
call goes through, the step it acts at (`at`, one of `CALL_STAGES`). A point
that is not drawn on every page says how a person gets to see it (`seen`): the
path of a page that draws it (`on`), what to do there first (`how`), or both.
It is said where the point is defined, so a point an extension declares says it the
same way kb's own do, and the extension report carries it to Settings and to
[the atlas](DESIGN-UI.md#the-atlas). Every point kb ships has one
(`packages/extension/atlas/tests/extension.test.ts`); one that has none is
shown by its name.

A spec may also say what a person calls one contribution: `nameBy` is a
member path into its value, as `keyBy` is, to its label or to the id of the
node that names it. The extension report carries what it finds with each
contribution (`name`), so whoever lists contributions reads a name and knows
no point's value type. A contribution a point's `nameBy` finds nothing in, or
a point without one, is shown by its id.

### Declared point lifecycle

A plugin declares one local identifier (`[\w][\w-]*`), or its typed name reference,
through `ctx.declare(name, spec)`. Repository and installed roots are bound by
their host to `ext.<extension-name>`; children inherit that declaration
authority even when their contribution prefix differs. Native roots use their
configured namespace. The kernel owns the resulting key. Point keys are frozen
host capabilities; the extension SDK serves no `Point` constructor, and
counterfeit or retired keys are refused. Other plugins list its full name in
`uses` and resolve the same key with `ctx.point(name)`; they wait before apply
until it exists, and return to pending when its owner leaves.
`ctx.contributions(point)` reads through the kernel's normal visibility rules,
so installed declarers can consume contributions without a kernel reference.
`Kernel.provenance(owner)` reads the visible owner's effective host-bound
code origin: its actual root plugin (following loaded parent links, never
parsing owner-name prefixes), bundled/extension source and, when bound, closure
digest. Children inherit the root authority even when their contribution
namespace differs; plugin object fields cannot manufacture it. The reading
uses the same whole-activation visibility as contributions, so applying,
pending, failed, closing or unloaded scopes supply no provenance. This is code
origin inspection, not proof that a particular target is registered and not a
replacement grant. A native source without an implementation digest does not
by itself authenticate an implementation for a persistent grant.

Typed point-name references resolve through that same reader. The extension
report shows declarations, their specs, contributors, and waiting point
requirements.

### Capability admission

An extension's digest-covered manifest can state `uses`, `replaces` and
`reacts` before code runs. `BUNDLED_CAPABILITIES` derives the current build's
point definitions, replaceable roles and reserved namespaces from shared
metadata and bundled declarations. Both import paths call
`extensionAdmissionIssue` against that same catalog. Compatibility asks for
capabilities, with no version ranges or exemptions.

A manifest point use names `{point, kernel}`. Admission refuses malformed
names, an unsupported kernel, a missing point in a native namespace (`kb`,
`ui`, a bundled family, or another namespace of a host point), a static SDK
key used as a declared point, and a known point unavailable at that kernel
or page tier. A native capability absent from this build cannot arrive by
installing another extension. A third-party `ext.<extension>.<local>` point
can: its absent owner is a waiting dependency, unless that owner name is
reserved by a bundled family and therefore cannot be installed. The host binds each manifest
use to its requested half's kernel requirements, so it does not also hold
up the other half. Settings and CLI show `waiting for <point> from
<extension>`, with no load error. Owner departure and arrival follow the
same kernel lifecycle as service injection.

A replacement must name a replaceable role, come from someone other than
its default owner, and have the host and page tier the role requires.
Reaction matches decode as `TxMatch`; a nonempty `reacts` list requires the
registry's `tx/after` capability. A declared `reacts` list is bound into
root authority: every descendant's reaction match must structurally equal an
entry, including array order; import the manifest match to keep one home for
that data. The decoded stored match is frozen so it cannot broaden later.
Omitted `reacts` remains undeclared for existing extensions. Uses and reaction conditions appear as data
on the trust sheet. These are compatibility and disclosure statements;
trusted T3 code still has the owner's process power.

Requirements belong in the manifest, not the code declaration. Existing
extensions with no manifest `uses` retain their code-level `Plugin.uses`
requirements, checked by the kernel after module decoding. Arbitrary code
metadata cannot be known before import; this compatibility path does not
claim otherwise. When `uses` is present in the manifest, the host binds it
and bounds every descendant's foreign point requirements by that list. A family's
own points remain in its declaration authority and do not block the root
before it can declare them. New
extensions can omit `Plugin.uses` and let that data be its only home.

### Provider roles

A replaceable service, single point, or cell of a keyed point is a role.
Its spec opts in with `replaceable: true`; all other registrations retain
one-provider conflict rules. A cell holds its bundled owner's default at
priority 100 and host-approved candidates at their declared priority (50
when omitted). Lower wins; ties retain registration order. Approval belongs
to host admission, never to a plugin's own fields. Installed code cannot
make itself a default or grant replacement authority. Host-defined role keys
reserve their address before a provider loads; installed code cannot mint
a lookalike key to occupy an absent owner's role. A plugin context belongs
to one activation and retires when its scope closes, including on re-election.

An installed family's replacement claims live in its digest-covered manifest
([manifest format](docs/extensions/README.md#replacing-provider-roles)).
[Capability admission](#capability-admission) checks compatibility before import.
The trust sheet shows each role, priority
and reason. Trust of those exact bytes binds the claims to both module halves;
code cannot grant its own authority. Changing the manifest requires trust of
its new digest. A default owner cannot replace itself.

The planned keybinding bridge will consume
`kernel.replacementApproved(owner, role)` and its native page SDK proxy. Both
inspect the same claim helper that live candidate registration uses. Their
production inspection consumer waits for the owner to merge the keybinding
step, then its editor follow-up.
GAP [[01M6YS6XH9XS4TX7S7AYWXJX3A]] tracks that prepared surface; election remains
`kernel.role` and the role consumers.

Each owner seeds `sys.role.<role>` as a role node. Core's `sys.f.provider`
ref field configures that kind and refers to an extension's ordinary node.
Empty means the best approved candidate. Hosts read that graph setting into
the kernel; a stored preference cannot admit a new candidate. Role inspection
reports the default, candidates, elected provider and any session faults.

Page consumers render through `useRole`, which shares the view error boundary.
A render failure reports `kernel.fault(role, provider, cause)`, names the
extension in a toast, and renders the next candidate. Service calls use
`roleCall`: a defect or budget overrun faults the candidate and retries once
with the next one; ordinary typed failures remain the caller's result.
A page provider makes one by rejecting with `Refused`, whose message is for
the person: it works, and what it asked for was refused, or kb is away. It
keeps its place, so it answers again as soon as it can, and the caller says
the words.
A fault demotes only replacements. The bundled default is the floor: its
failure stays in that rendered instance's error UI, or returns from that
service call, and never hides the role globally. A replacement fault lasts
for the page or process session, including registry rebuilds,
or until the provider's trusted code digest changes. A stale failure carries
its old identity and cannot demote new code. Roles must be defined beside their host key before providers load.
The first role is `ui.field-editor`, consumed by outline rows, tables and settings.
The second is `ui.capture-target`, where a node made with no chosen place
goes. It is one role on two kernels, which one role node chooses for: the
page's key (`CaptureTargetService`) answers the page's own captures, and
the registry's (`CapturePlannerService`) answers a write that omits its
parent. The registry's is its first live server role. Given the store's
nodes, it answers a place and what that place needs made first, and
`node.add`, `node.addTree` and `node.restore` commit both with the node in one
transaction, with the place out of Trash first ([Removal](#removal)).
A handler reaches it through the `CaptureTarget` service, which each
runtime gives at the invoke tip (the registry's role on the server, the
page's in a tab), so `kb add`, an MCP tool call and a script land where the
page's captures do. `parent: null` is the top level and never asks.
Core owns the role and answers the top level, and days replaces it
([Days](#days)). The third is `ui.landing`, the node a page that loads at
the root opens on, which the shell asks once per page load. Core owns it
and stays home, and days replaces it with today (DESIGN-UI.md →
[Days](./DESIGN-UI.md#days)). It is the official way for a family to say
where the page opens: a page half answers through `provideLanding`
(`kb-ext-sdk/page`), its manifest claims `ui.landing` in `replaces`, and
election picks the one answer, by the role node's `sys.f.provider` and
otherwise the claims' priority, so two families never both move the page.
It is asked only for a page that has stood at `/` since its load began,
with nothing in its URL: a link, an address or a press while the page loads
names its place, and that place wins. The shell draws
no workspace until the answer settles, so a page that lands elsewhere never
paints the root on the way. The answer is the page's, not the server's: it
is the page kernel's election, in the page's own day, so no bootstrap
payload carries it. Its budget is about 4 s: long enough for days to
make today's node and for the live connection to bring it, short enough
that a landing which never answers cannot hold the workspace. It is one
deadline over the whole election, not a budget per candidate: when the
elected provider is faulted and the next one is asked, that one gets what
is left of the same 4 s. A provider that fails, or overruns the deadline,
is faulted as any role provider is, for `ui.landing` alone (its family's
other roles stand), and the page stays home with a toast that says why
("Stayed home: the landing did not answer in time"). The fourth is `ui.date-target`, the node a
followed date value opens (a `date` follow target, DESIGN-UI.md → Field
values). Core owns it and leads nowhere, and days replaces it with the
date's day, made if need be. A text's `@` trigger asks it too
(DESIGN-UI.md → Triggers in the text): it offers a date only while a
provider other than core's is elected, and a pick references the node the
role answers.

### Transaction reactions

`tx/after` is a registry point: a list combined independently after the
committing outer invocation settles, with minimum tier T3. The SDK's
`onCommit` contributes a data match and an Effect callback. Matches name
added or removed tags, changed fields, creations or deletions; any named
condition can match. An empty match observes every committed node write.
The host matches before calling extension code, once per transaction, and
hands the callback transaction metadata and matching before/after writes;
`writes` is its only copy of node data. The metadata names who made the
commit, and the person it was made for (`change.tx.person`).

The store receipt carries the exact local tail record and before/after
writes from the state held under its commit exclusion. `persistEffect`
queues that receipt only after reconciling its session index and log.
Nested calls share one invocation frame. The outer call drains it after
settling, including when a handler committed before subsequently failing.
Only local commits made in that frame qualify: adopting another process's
transactions, virtual nodes and recovered hand edits never runs reactions.
Delivery is at most once in the committing process; a process exit before
delivery loses the reaction. There is no replay, durable cursor or page
kernel reaction.

A reaction receives no store or log. Its `ReactionHost.invoke` goes through
the ordinary invoke core, guards and checked commit path, with actor
`{kind: "reaction", id}` and no person's approval. Its ordinary nested calls cannot
manufacture approval or replace its reaction attribution; entering a sandbox
retains the script grant and its narrower attribution. Its checked-call capability retires when the callback settles or its budget
expires, including Effects constructed earlier but run later. A reaction is
not fed its own writes. Other reactions can see them, with the chain capped
at `MAX_REACTION_DEPTH = 4`, independently of the ordinary call-depth cap.
A refused continuation is reported and stops that chain.

Each matching listener runs independently with the same abortable budget
mechanism and default budget as interception. Failure or budget exhaustion
is logged and included in the effective extension report; neither changes
the outer call's receipt nor prevents another listener from running. The
CLI, MCP and page writes all wait for the local drain before receiving their
response. A chain can add four rounds of listener budgets, plus the checked
actions those listeners invoke. Page writes react in the server process. The
registry stays alive through the drain.

## Notifications

A family describes what someone should hear about in a time window through
the registry list point `kb.notifications`. Its pure reader takes the
live graph (Trash and its descendants excluded from targets), inclusive
`from` and exclusive `to` in Unix milliseconds. A past fact such as a failed
sync uses the instant recorded on the fact. There is no schedule in the
server. A hosted family can have a registry contribution in one-shot
commands too, under the same switch, without loading its host machinery.

`notifications.upcoming` reads that window (positive, at most seven days).
It returns the earliest 128 items ordered by time then id. Each carries
only `title` (up to 200 characters), `at`, `node` to open and an opaque
`id` derived from the contribution and its stable local key. A change of
time or title replaces a pending item. A new time can ring again. Clients
scope ids to a store and remember delivery by id and instant. A missing
item in a successful snapshot withdraws a pending alarm. A reader that
throws loses its own results, malformed items and missing targets drop
out, and the first valid item for a duplicate id wins. Readers run as
trusted synchronous extension code. A non-returning reader can block the
process. A failed request leaves the previous snapshot in place.

Every paired device for the store may read this projection, including
devices paired before this change. Everyone paired hears the same things.
Unlike the proposed graph-wide read grant in the
[phone record](docs/research/2026-11-20-phone-beyond-capture.md), this
adds one declared capture-device action without requiring re-pairing.
It grants no graph browsing or access to a node's fields. Titles are shared
content. Revoke a lost device to stop future reads. Already fetched content
can remain offline. Older apps ignore this additive action and newer ones
keep capture working if a host lacks it.

Core's **Remind at** (`sys.f.remindAt`) on any node holds one
[instant](#field-types). Its key is the node id. Events uses
the calendar's expansion, zone and DST rules. Repeats use the event and
original day, including when moved. A one-off uses the event id. Done,
skipped, removed and invalid events are silent. Google cancellations are
the calendar's skips or removals. Events settings choose lead minutes
(0–1440, default 10), an optional local time for all-day events (default
silent, no lead), and whether to include Google calendars with sync on
(default off). Lead is elapsed time before the projected start.

### Phone delivery

Android asks each paired store on opening, after pairing and through
WorkManager (15 minutes minimum, best effort). It looks seven days ahead
including a 30-minute lookback for recent facts. The device keeps a private
snapshot of pending items and recent deliveries per store. One wakeup for
the earliest item drains all due items, independent of connectivity. It
replaces that wakeup after every change and rebuilds it from disk after
boot, update or an exact-alarm grant. Removing a store removes its cache.
Taps route to the node in the original pairing. A capture-only listener
cannot serve that page.

On Android 13 and later the app asks to show notifications. Its calendar
reminders use [USE_EXACT_ALARM](https://developer.android.com/reference/android/Manifest.permission#USE_EXACT_ALARM),
granted on install. The separate Play distribution restrictions would
need review before publishing there. Android 12 and 12L use the special
Alarms & reminders access (`SCHEDULE_EXACT_ALARM`). Older versions need
neither. Without exact access kb uses inexact idle alarms. Revoking
access clears exact alarms until the next refresh.
Force-stop, Doze, vendor power limits and a phone kept offline can delay
or prevent delivery. See [Android setup](apps/android/README.md#notifications).

### Desktop delivery

While running, desktop asks each open local store and each paired remote
store for recent due items. It checks once a minute with a 30-minute
lookback for short sleeps. The device keeps recent delivery receipts
(store key, opaque id and instant) across restarts. A closed local store
stays closed. Electrobun 1.18.1 can show a native alert with the store
name but has no callback for a notification click.

### Optional push

The registry role `notifications.push` chooses one provider per store.
The provider accepts a return address for one authenticated device and
can wake the currently paired devices. It receives no notification
content. Core supplies ntfy, off until configured on this host. Use
`kb push --ntfy https://your-server` in the store, adding `--token-stdin`
to supply a bearer token on standard input. `kb push --off` removes the
configuration. Restart the serving host after changing setup. The host
keeps the origin and token together and each endpoint separately in
[writable host secrets](#writable-host-secrets), scoped to the root.
There is no built-in server. Use an origin you trust with wakeup timing.

Only a paired key may call `notifications.subscribe`. With no endpoint
it asks whether push is enabled. With one it updates only its own
registration. No call returns a destination or unlocks graph reads.
ntfy accepts only its configured origin (HTTPS, or HTTP on loopback),
a UnifiedPush topic and the fixed query. Redirects are refused. Only
currently paired devices participate in sends. Revocation leaves an
inert endpoint in host secrets.

A running UI or capture host observes store changes, including writes
by other processes. It compares successive answers to the phone's
window and sends a fixed wakeup on change. The window moves between
reads, so a boundary crossing can also prompt a refresh. This is a
best-effort accelerator. A stopped host misses changes, restarts start
a fresh comparison and multiple hosts can send redundant wakeups.
Polling recovers the current answer and the same device receipts cover
all paths. No job queue or deadline depends on the host.

On Android install [ntfy](https://docs.ntfy.sh/subscribe/phone/), enable
[UnifiedPush](https://unifiedpush.org/developers/spec/android/) and use
that same server as its default. Each paired store gets its own
registration. The distributor keeps the network connection and may
need background and auto-start permission too. kb ignores message
content and asks the paired hosts again. Without this app, with an
older host, or during an outage, refresh and offline alarms still work.
