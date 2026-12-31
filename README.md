# kb

kb is a graph datastore that lives in your repository. Every fact is a node
in `.kb/nodes.jsonl`, committed beside the code it is about: todos, gaps,
rules, notes, and the fields and tags that describe them, which are nodes
too. You read and write it from the command line, an MCP server, or a
browser UI that projects the same graph as an outline, tables, boards, a
canvas and visual graphs, and you query it with datalog.

Because the store is a file in git, it branches, merges and reviews with
the code. kb ships its own merge driver, which merges `nodes.jsonl` by node
id rather than by line. Generated markdown views keep a readable copy of
selected data (this repository's [`docs/rules.md`](docs/rules.md) and
[`docs/todos.md`](docs/todos.md)), and checks hold the data honest: every
rule's home resolves, and every `GAP [[id]]` marker in the code names an
open gap.

This repository is kb's code and its first user: kb's own design
decisions, gaps and rules are in its `.kb/`.

## Install

kb runs on [Bun](https://bun.sh). Pick one of three ways:

- **A release bundle.** Download `kb-<version>.tar.gz` from
  [Releases](https://github.com/popemkt/kb/releases), check it against its
  `.sha256`, unpack it, and put `kb-<version>/bin` on your `PATH`. The
  launcher runs the bundled CLI on the `bun` already on your `PATH`. A
  [compiled archive](#the-archives) starts faster, and needs one exact Bun.
- **Nix.** `nix profile install github:popemkt/kb` installs `kb` with its own
  Bun. In a flake, add `inputs.kb.url = "github:popemkt/kb"` and use
  `kb.packages.${system}.kb`. It is built for aarch64-darwin, x86_64-linux
  and aarch64-linux.
- **From source.** Clone this repository, run `bun install`, and use
  `bin/kb`, which runs the CLI from the checkout.

## Use

```bash
kb init                          # create .kb/ here (--bare: no example content)
kb add "Fix drift audit" --tag todo --prop status=doing
kb search "drift"
kb query '[:find ?id ?text :where [?n :node/text ?text] [?n :node/id ?id]]'
kb ui                            # the browser UI on 127.0.0.1:4321
kb mcp                           # the MCP server, on stdio
kb mcp --listen unix:/run/kb/mcp.sock  # the same, over Streamable HTTP at /mcp
kb --help                        # everything else
```

**Agents.** `kb mcp` serves one store, the one its `--root` or working
directory names, as one tool per action. An alias is not listed beside its
action, so `location_*`, `docs_check`, `docs_materialize` and
`graph_{edges,trace,suggest,relation_type}` are listed only as their `ext_*`
tools. Their old names still run. `kb mcp --listen` serves the same tools
over Streamable HTTP, on a socket (mode 0600) or a loopback port only; it
checks no credentials, so anything that exposes it further must
authenticate in front of it (DESIGN.md → Surfaces → MCP). The skill that teaches an agent
to work in kb, [`skills/kb`](skills/kb/SKILL.md), ships with every install at
`<prefix>/share/kb/skills/kb` (`$out/share/kb/skills/kb` in Nix). Link your
agents' skills directory to it.

Every command finds its store by walking up from the working directory to
the nearest `.kb/`, or takes `--root <path>`. `--json` gives machine output.

A repository that keeps a store gates it with:

```bash
kb docs check                    # generated docs match the data (kb docs materialize rewrites them)
kb check audit                   # every #rule's home resolves and every #check is wired
git ls-files -z | kb check gaps --files-from -   # every GAP [[id]] marker names an open gap
```

Register the merge driver once per clone:

```bash
git config merge.kb-jsonl.name "kb node store (three-way by node id)"
git config merge.kb-jsonl.driver "kb merge-jsonl %O %A %B %P"
echo '.kb/nodes.jsonl merge=kb-jsonl' >> .gitattributes
```

### Backing up a store

Use `kb store backup` to save the graph and `kb store backups` to find a
copy. To copy files yourself, close every kb session first. If
`.kb/kb.sqlite-wal` exists, copy it with `.kb/kb.sqlite` or leave both
alone. The log may contain the latest saves. Restore the pair together
in a clean folder. SQLite cannot tell when another program has put a
different database beside an old log while kb was away.

## Develop

```bash
direnv allow       # or `nix develop`: the dev shell, with `kb` from this checkout's source on PATH
bun install        # one lockfile for the whole workspace
bun run setup      # once per clone: the pre-commit hook and the merge driver
```

Inside the checkout `kb` is `bin/kb`, this source tree run by Bun, so the
store's own commands (`kb add`, `kb ui`, `kb check audit`) use the code you
are editing. `.mcp.json` registers the same binary as an MCP server for
agents working here.

Then:

```bash
bun run verify      # the gate: typecheck, format, harness (lint and dead code too), check audit, gap markers
bun run test        # bun test, every package but the browser ones
bun run test:ui     # Vitest, the scope:browser packages
bun run test:dst    # deterministic simulation sweep
bun run test:render # real-browser render specs (bunx playwright install chromium webkit first; on NixOS, docs/ci.md → Safari)
```

`verify` is the one name for the toolchain gate; what it runs is its
definition in `package.json`. The pre-commit hook runs it, and the
generated-docs check, against the staged index rather than the working
tree. CI runs the same, plus the suites and the Nix build; what triggers
what is in [`docs/ci.md`](docs/ci.md).

kb is a Bun workspace: every concept is a package under
`packages/<layer>/<name>`, named `@kb/<name>`. Bun is the production
runtime; the toolchain is TypeScript 7, Vite+, oxlint and Nx, and the code
is written in Effect v4. Two test runners split by package: every
`scope:browser` package runs on Vitest, everything else on `bun test`.

Before changing code, read [`AGENTS.md`](AGENTS.md): it holds the
engineering rules this repository is held to (Rule 1, one contract for
every implementation, canonical statements, drift markers and gaps) and the
working notes for agents and people alike.

### External extension types

```bash
kb ext sdk --write   # writes .kb/sdk.d.ts matching this kb binary
```

An extension is one module, such as `.kb/extensions/greet.ts`. It exports a
`declaration` and default-exports the plugin that contributes what it adds:

```ts
/// <reference path="../sdk.d.ts" />
import {
  ActionPoint,
  Effect,
  defineExtension,
  definePlugin,
  extensionNamespace,
  provideAction,
} from "kb-ext-sdk";

// A schema is anything with a `parse` that throws on what it will not take.
const inputSchema = {
  parse(input: unknown) {
    const { name } = input as { readonly name?: unknown };
    if (typeof name !== "string") throw new Error("name must be text");
    return { name };
  },
};
const outputSchema = { parse: (output: unknown) => output };

export const declaration = defineExtension({ name: "greet", label: "Greet" });

export default definePlugin({
  name: declaration.name,
  namespace: extensionNamespace(declaration.name),
  apply: (ctx) =>
    ctx.contribute(
      ActionPoint,
      provideAction({
        id: "greet",
        title: "Greet",
        description: "Says hello to a name",
        mode: { kind: "read" },
        inputSchema,
        outputSchema,
        effect: ({ name }: { readonly name: string }) =>
          Effect.succeed({ message: `hello ${name}` }),
      }),
    ),
});
```

It runs once you trust its code on this machine, in a terminal:

```bash
kb ext trust greet
kb action-invoke '{"id":"ext.greet.greet","input":{"name":"kb"}}'
```

[DESIGN.md → Core boundary & extensions](DESIGN.md#core-boundary--extensions)
says what else an extension can add, and
[docs/extensions](docs/extensions/README.md) how one is packaged and shared.

No repo-relative imports, no npm install of kb. Regenerate the embedded
string after changing `packages/contract/ext-sdk/src/surface.ts`: `bun run gen:ext-sdk`.

## Documentation

- [DESIGN.md](DESIGN.md): the model, the store, the query layer, the plugin
  kernel, extensions, and the workspace's shape and tooling.
- [DESIGN-UI.md](DESIGN-UI.md): the browser UI and its interaction contracts.
- [DESIGN-REFINE.md](DESIGN-REFINE.md) and [DESIGN-RESKIN.md](DESIGN-RESKIN.md):
  the refinement and reskin passes.
- [AGENTS.md](AGENTS.md): the engineering rules and the working notes.
- [docs/ci.md](docs/ci.md): what the hook and CI check, and why.
- `docs/waves/`, `docs/research/`, `docs/brainstorms/`: the records of how kb
  got here.

## History

kb was developed inside [`popemkt/mac-backup`](https://github.com/popemkt/mac-backup)
until 2026-10-18, under `tools/kb/`, and moved here with its history. A
commit SHA cited in a record from before that date refers to
`popemkt/mac-backup`'s history, not this repository's.

## Releasing

`package.json`'s `version` is the one source of a stable version: `kb
--version` prints it, and every release is built, smoke-tested on Linux (a
stable one on macOS too), attested and published by one reusable workflow,
`.github/workflows/publish.yml`. Release notes and [`CHANGELOG.md`](CHANGELOG.md)
come from one generator, `bin/release-notes`, which groups the conventional
commits since the previous stable tag by type, breaking changes first.

### Stable

**Actions → Release → Run workflow**, with `bump` set to `patch`, `minor`,
`major` or an explicit `major.minor.patch`. The workflow refuses unless
Validate is green at main's tip. It then runs `bun run release <bump>` there:
the new version goes into `package.json`, the SDK module that embeds it is
regenerated, and the release's section goes into `CHANGELOG.md`. It commits
`chore: release vX.Y.Z` to main, tags `vX.Y.Z`, and publishes the release.
Tick `dry_run` to see the computed version and notes in the run's summary,
with the archives built and smoke-tested. A dry run commits, tags and publishes
nothing.

By hand, the same script runs locally, and pushing the tag publishes:

```bash
bun run release --dry-run minor  # print the version and notes, change nothing
bun run release minor            # version, SDK module, CHANGELOG.md, commit, tag
git push origin HEAD:main v0.3.0 # the tag push runs the Release workflow
```

A tag pushed by hand must equal `v<package.json version>` at a commit on main.

### Nightly

Every commit Validate passes on main is published by the Nightly workflow as
a prerelease, `v<next patch>-nightly.<YYYYMMDDHHMMSS>`, stamped with the
commit's committer time in UTC, for example `v0.3.1-nightly.20261021093015`.
It runs when Validate completes green on a push to main, and publishes only a
commit that no nightly already holds; merges that land close together are
queued, and the newest is published. Earlier nightlies carry the date alone
(`-nightly.20261018`) and sort below every stamped one of the same version. A nightly has the same bundle and provenance as a stable release, but a
compiled archive for Linux alone; it meets a Mac once it is out (the Validate
Macs workflow), and its notes list the changes since the previous nightly.
Its version is derived (`bin/release-version nightly`) and stamped into the
build, so `kb --version` prints it, and nothing is committed. Because it is a
prerelease, GitHub's latest release stays the last stable one. Nightlies
older than 14 days are deleted daily, the release and its tag. Actions →
Nightly → Run workflow publishes main's tip on demand.

To install a nightly:

```bash
gh release download v0.3.1-nightly.20261021093015 --repo popemkt/kb --pattern 'kb-0.3.1-nightly.20261021093015.tar.gz*'
shasum -a 256 -c kb-0.3.1-nightly.20261021093015.tar.gz.sha256
tar -xzf kb-0.3.1-nightly.20261021093015.tar.gz   # then put kb-0.3.1-nightly.20261021093015/bin on PATH
```

`gh release list --repo popemkt/kb` shows which nightlies exist.

### Verifying a download

Every release asset carries build provenance from the workflow that built it:

```bash
gh attestation verify kb-0.2.2.tar.gz --repo popemkt/kb
```

The command passes only for an archive built by this repository's publish
workflow, and it names the commit that archive was built from.

### The archives

A release has kb in two forms, each archive with its `.sha256`:

| Archive | In | Runs on |
|---|---|---|
| `kb-<version>.tar.gz`, the bundle: JavaScript | every release | any platform, with the `bun` on PATH |
| `kb-<version>-x86_64-linux.tar.gz`: the same kb compiled to machine code | every release | that platform, with exactly the Bun its `lib/kb/bun-version` names |
| `kb-<version>-aarch64-darwin.tar.gz`: compiled | stable releases | the same |

Each unpacks to a directory of its own name: `bin/kb`, a launcher that runs
the CLI on the `bun` on PATH, beside `lib/kb/` (the CLI and the UI it serves)
and `share/kb/skills/kb/` (the agent skill). A compiled archive's launcher
says which Bun it needs when it finds another.

`bun run release:bundle [--program] [<version>]` builds one into `out/`, with
`--program` the compiled archive for the machine it runs on. `bun run
release:smoke out/<archive>` runs the same smoke test CI runs.

## License

MIT; see [`LICENSE`](LICENSE).
