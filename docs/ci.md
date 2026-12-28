# CI

Eight workflows: one gates the repository, one asks a Mac about each nightly
once it is out, one builds the apps from it, one restarts what GitHub lost of
those, one grades the tests, and three release it.

| Workflow | Trigger | What it answers |
|---|---|---|
| `validate.yml` | PR, push to `main` | Is the repo green? |
| `validate-macs.yml` (Validate Macs) | A nightly was published, manual | Does it build and run on a Mac? |
| `apps.yml` (Apps) | A nightly was published, manual | Publish the desktop app that carries it, and the Android app when it changed |
| `rerun.yml` (Rerun lost jobs) | A Validate, Validate Macs or Apps run failed | Did it fail only for want of a runner? Then start those jobs again |
| `kb-mutation.yml` | Weekly (Mon 04:00 UTC, incremental), monthly (full), manual | Which mutants does the test suite fail to kill? |
| `release.yml` (Release) | Manual with a bump, or a hand-pushed `v<major.minor.patch>` tag | Cut a stable release: version, CHANGELOG, commit and tag, then publish |
| `nightly.yml` (Nightly) | Validate green on a push to `main`, manual; daily 03:00 UTC retries green main and prunes | Publish that commit as a `-nightly.<UTC YYYYMMDDHHMMSS>` prerelease, unless a nightly holds it |
| `publish.yml` (Publish) | Called by Release and Nightly only | Build, smoke-test, attest and publish one release, then start the dotfiles' kb update |

`validate.yml` is the single answer to "does this change land". Its jobs run
in parallel because they share nothing but setup, the composite action
`.github/actions/setup` (Nix, `bun install`, and for the `nix` job the Nix
store `nix flake check` builds, restored from the Actions cache). Every step
runs inside `nix develop`, so the tool versions — Bun included, the same one
the pre-commit hook and `packages.kb` use — are the flake's. The `nix` job
is the exception: it runs only `nix`, so it waits for no dev shell.

- **`nix`** — `nix flake check`, which builds `packages.kb`, on
  `ubuntu-24.04`. On Darwin it is Validate Macs' to build
  ([What waits for a Mac](#what-waits-for-a-mac)).
- **`verify`** — `bun run verify`, then the lints of what `verify` does not
  read (`shellcheck` over the hook and every `bin/` script, `actionlint`,
  `nixfmt --check`) and the generated-docs check.
- **`core`** — `bun run test`, half of its files on each of two runners. One
  then runs the Git source contract in its own time-bounded step, the other
  `bun run test:dst`.
- **`ui`** — `bun run test:ui`, a third of every browser package's files on
  each of three runners.
- **`render`** — `bun run test:render`, as three Playwright projects of the
  render config, split into shards by measured duration: `macos` (the specs
  that need a GPU or macOS's fonts and scrollbars) in two on `macos-15`,
  `portable` (every other spec) in six on `ubuntu-24.04`, and `webkit` (the
  tests tagged `@webkit`, once more in Safari's engine) in one on
  `ubuntu-24.04`. `MACOS_SPECS` in the render config names which specs are
  `macos`, with the reason for each group; what `webkit` proves is under
  [Safari](#safari).
- **`android`** — the Android app (`apps/android`, a Gradle project the Bun
  workspace does not see): `gradle testDebugUnitTest assembleDebug` in the
  flake's `android` dev shell, so its JVM unit tests run and the debug APK
  builds with the JDK, Gradle and SDK a person builds with. On
  `ubuntu-24.04` only, and only when a change reaches the app (below). A
  failed run keeps its test report as the `android-test-report` artifact.
  Gradle's dependency cache is kept in the Actions cache, keyed by the
  Gradle files, and the tests fetch nothing while they run: Robolectric's
  framework jar is a Gradle dependency it runs offline on.
- **`validate`** — aggregate result of every selected gate; the single required check.

## Pre-commit: the same questions, one commit earlier

`.githooks/pre-commit` is admission for this clone, installed with
`bun run setup` (`bin/setup`, which also registers the node-store merge
driver). It runs the checks CI runs, and it runs them against a
**reconstructed index snapshot** — a detached linked worktree of
`git write-tree` — never against the working tree. That is the point of it:
an unstaged fix must not be able to mask a staged defect. Stage a defect, fix
it in the working copy only, and the hook fails on the staged content, which
is what will be committed.

Two mechanics worth knowing, both learned the hard way:

- **A `git checkout-index` directory is not enough.** The harness reads the
  tree through `git ls-files` and `git check-ignore`, so a snapshot that is
  not a git repository fails its own checks for the wrong reason. (`git stash
  --keep-index` is not a candidate at all — it moves the user's tree, which is
  the one thing a hook must not do.)
- **git exports `GIT_DIR` and `GIT_INDEX_FILE` into a hook**, and they name the
  committing repository. `git worktree add` that inherits `GIT_INDEX_FILE`
  checks the files out but leaves the new worktree's index *empty*, and then
  every tree-reading check passes on no files at all — a green hook that
  checked nothing. The hook scrubs those variables for every snapshot-directed
  git command and then asserts the snapshot's index equals its HEAD.

The snapshot borrows the checkout's `node_modules` rather than installing: the
content-addressed store and the caches by absolute symlink, every other entry
copied as the symlink it already is. That last part matters — a package's
`node_modules/@kb/<member>` link is relative to a sibling source directory, so
copied it resolves inside the snapshot, and shared it would resolve back into
the working tree.

### What triggers what

A check runs when the staged paths include one of its own inputs. Unstaged
edits are invisible in the snapshot, so a check whose every input is unchanged
there has a known answer already:

| Check | Runs when the commit stages |
|---|---|
| generated docs (`kb docs check`) | `.kb/**`, `docs/rules.md`, `docs/todos.md`, `packages/**` |
| `bun run verify` | anything |

`verify` has no narrower row because the workspace is the repository, and
`verify` runs `bun run check:audit`, and `ext.check.audit` reads every
`#rule`'s `home` file and every `#check`'s `evidence` file, wherever they
live, plus each surface's files — the `files` its `enforcement` option node
declares, here this hook, `package.json`, the lint and tsc configs and the
workflows. The audit reads commands from package scripts, shell hook files
and workflow `run` steps. An invocation names the first words of one
command, including any wrapper that runs it. A shell parser identifies
commands. Literal words compare after quote removal, and words containing
expansions compare by their original spelling. Comments, here-document
text and test operands supply no commands.
Lint invocations name complete enabled rule keys in the lint config.
Other file formats supply no invocations.

A fresh clone without `bun install` fails the hook with the command to run,
rather than passing on checks it could not make.

## Scheduling and selection

Every tree that reaches main passes every gate before publication, and each
gate runs once per tree. A push to main runs every gate except those a green
pull-request run already passed on the same tree: when main did not move
between that run and the merge, the merge commit's tree is the one the pull
request tested. The PR run's final job records the gates it passed as the
artifact `validated-<tree>` (14 days); the push's `scope` job reads it with
`bin/ci-passed`, which counts only a finished, green, same-repository
Validate run, and hands the names to `bin/ci-scope` as `PASSED`. A gate the
PR did not select still runs on the push; a tree no green run tested runs
everything. `android`, which most pull requests do not select, names every
file it reads, so a run that passes it records it under the hash of those
files too (`bin/ci-scope --inputs`), and a push that changed none of them
does not build the app again for 14 days. It was the whole of what a merge
waited for, about 3 minutes before each nightly. A push
that skips `nix` saves no Nix store snapshot, so pull requests restore the
one the last push that ran it saved. A PR's gates are selected
by the paths its diff touches, in `bin/ci-scope`, which the `scope` job runs
and which prints one answer per gate. PRs whose entire diff is
Markdown under `docs/` or `README.md` run verify (including rule-home audits)
and generated-doc checks only. All other paths conservatively select all
suites: shared graph packages, extensions, assets and build configuration can
all affect browser rendering. Unknown paths select everything. `android` is
the one gate selected the other way round, by the paths it reads: the app's
own tree, its dev shell and the flake, the files its Gradle build names
outside it, the scripts that publish it, and its own selection and job.
Nothing else in the repository reaches the APK. The final `validate` job is the single required check. It
reads every job result and fails for failed or cancelled gates. A gate is
skipped only by its `if`, which reads the scope's answer for it, so once
`scope` has passed, a job may be skipped only where the scope did not select
its gate; any other skip fails, as does a job the check maps to no gate.
`verify` is a gate every change selects.

### What waits for a Mac

**A change waits for a Mac only for what a person sees in a browser there.**
Those are the two `macos` render shards, before a merge: the page kb serves is
drawn on a Mac whatever host serves it. Whether kb builds and runs on a Mac is
asked of each nightly once it is out (`validate-macs.yml`, one runner for the
Nix package and the published bundle). The hosts a nightly reaches first run
Linux, and a Mac takes one only when a person installs it, by which time the
answer is there. Until 2026-12-27 both came before: a pull request waited for
the package build and a nightly for the smoke test, and GitHub had no runner
for 7 of the 17 smoke tests asked for from 12-24 to 12-27, 15 minutes each. A
stable release still passes on both platforms before it is published, and so
has a compiled archive for both ([Releases](#releases)): nothing waits for one
but the person who started it.

**A macOS job is the expensive one, so a run asks for as few as it can.** The
account runs five at once, and GitHub does not always have one to give: in
the week to 2026-12-15 a runner came 5 to 13 minutes late for 15 of the 40
macOS jobs measured, and of the 60 failed runs to 12-24, 10 had failed only
because none came at all ([Lost jobs](#lost-jobs)). So a spec runs on macOS only for
something it reads there, and everything else runs on Ubuntu. The two `macos`
render shards were also the longest jobs of every run, 15 to 16 minutes
against 6 to 7 for the next. A probe ran that whole project on GPU-less
Ubuntu runners (run 51637089147): SwiftShader gives Chromium a WebGPU adapter
there, and `head-band-contrast`, `backdrop-stacking`, `backdrop-width` and
`gallery` pass, none of their tests skipped, at about macOS's speed, as do
the graph's 2D renderers. They were 1,000 s of the project's 1,432 s of
tests. Specs that ran 5 to 8 times slower (`query-builder`, `view-settings`)
or over the frame limit of the time, 250 ms (`query-budget`), stay on macOS, as does what
draws a three.js scene or reads the platform's text and scrollbars;
`--disable-gpu` made no difference to the slow ones. What stays is 430 s of
tests in two shards. A Linux job is cut until it is shorter than a macOS
shard, and no further: past that another runner buys nothing. Core passed there in run
42249947516; UI's first Linux result is recorded in the performance record.
Each backdrop option is a separate isolated render test. CI assigns whole
spec files within each project by descending measured duration, placing
each file on the lightest shard so far. The render config reads the
project's `render-durations.json` weights and the matrix's
`KB_RENDER_SHARD` selection. A new file takes its project's median
measured duration until a new timing sample is recorded. CI pins
`workers: 1`; local runs use the default and collect the whole project
unless a shard is selected. Two
workers on the three-core macOS runner were tried (run 43371012192): every
test slowed, shard 2's tests summed 956 s against 396 s at one worker and
the shard took longer, and a frame-time assertion failed under the load.
Each test still
gets its own harness process and scratch store; a worker starts the next
test's while the current one runs (`HarnessPool` in
`tests-render/harness-server.ts`), so a test no longer waits out a process
start. `core` runs its files in four isolated workers, the reason stated
in the root `bunfig.toml`. The measurements behind both are in
[the 2026-11-13 record](research/2026-11-13-test-suite-speed.md).
Superseded PR runs cancel; publishing is serialized and never cancelled.

**Render timing.** The render step runs with `KB_RENDER_TIMING=1`, so each
test logs one `[timing]` line: the wait for its harness, the harness's boot
(it boots while the test before runs), the first `page.goto`, and the rest.
The sum of a shard's lines against its test step says what the harness, the
page load and the specs each cost on the macOS runner, which is where the
suite's time is spent; read them from the job log before changing the suite's
shape. The duration ledger starts with Validate run 44377439682. To update
it, sum `wait + goto + test` from each project's successful shard logs per
path relative to `tests-render`. The harness boots alongside another test,
so the weight includes the wait it caused and excludes the separate
`boot` measurement.

The setup action owns Nix installation and dependency setup, including the
flake-check store snapshot, which only Validate's `nix` job restores. On
`macos-15` the snapshot cost as much as it saved (run 44014077446: restore 170
s then a 52 s check, against 223 s with no snapshot, where cache.nixos.org
serves most of the ~3,700 bun2nix packages), and it is a 1.5 GB cache entry.
The browser is cached by its name, OS,
architecture and lockfile; installation still runs to verify its presence.
Dev shells continue to use Nix's binary substituter: a previous snapshot
experiment took 67 seconds versus 45 seconds to substitute, so restoring a
large store in every job would slow this pipeline. The dev shell carries no C
toolchain for the same reason (`flake.nix`): each job downloads the shell. Cache misses never bypass
an install, build or test. Bun downloads remain uncached: a hit plus install took 16.2s versus
10.3s for an uncached install (saving the cache added 14s). Chromium cache
hit plus install took 6.5s versus 11s on a miss, so it remains enabled.

The [dated performance record](research/2026-11-06-ci-baseline.md) holds
baseline and after-run numbers, cache evidence, and the failure audit.

## Safari

The `webkit` project runs one test of each thing a person does that a browser
does its own way: typing, Enter and Tab, undo, a trigger and its list, a
value's picker, copy and paste, a drag, a press between rows, a phone's page
under a finger, and the graph and a canvas in 2D. A test joins by `@webkit` in
its title. The set stays small: what no browser does its own way is proven
once, in Chromium, which runs these too.

It is WebKit as Playwright builds it for Linux. It shares Safari's layout,
styles, script, editing and events, so a fault there is one of kb's. It is
not Safari:

- **Focus.** Safari gives a pressed button, link or box no focus; WebKit on
  Linux does. `tests-render/apple-focus.ts` lays Safari's rule over every
  press, from WebKit's source.
- **The phone.** The keyboard on the screen, the zoom to what is edited, a
  long press's own menu and selection, pinch, a finger's scroll and what it
  takes from a drag, and the bars that come and go are the phone's own, not
  WebKit's. No test here has them.
- **The clipboard.** A real paste there carries plain text only, and ⌘C
  copies only what is being edited. So a paste of anything richer is made by
  the test, and a copy of rows is tested in Chromium only.
- **Drawing.** It has no GPU, so motion is off, and no WebGPU. Fonts are the
  runner's.
- **Typing through an input method** (Telex, Pinyin) is tested in Chromium
  only.

So a change to typing, touch or the page's frame is also tried on an iPhone:

1. Tap a row and type. The keyboard opens, the page does not zoom, and the
   row stays in sight.
2. Make a word bold with `**`, undo, and type. The letter is where the caret
   was.
3. Swipe up from a bullet. The page scrolls, and no row moves.
4. Hold a bullet, then move. The row comes along, and no text is selected.
5. Copy a list of two lines in Notes and paste it in a row. It makes two rows.
6. Tap an empty reference, then the name in a routine's editor. The picker,
   and the dialog with its Save, stand above the keyboard.
7. Pinch a canvas, then the graph. Each zooms, and the page does not.
8. In a graph's settings, tap "Label links" twice. It ends as it began.
9. Pinch a page of rows. It zooms in and out again, and a tap lands where it
   was made.

Playwright's own download of WebKit starts on macOS and on Ubuntu. Elsewhere,
`KB_WEBKIT` names one that starts; on NixOS:

```bash
KB_WEBKIT="$(nix build --no-link --print-out-paths --inputs-from . nixpkgs#playwright-driver.components.webkit)/pw_run.sh" \
  bun run test:render --project=webkit
```

## Lost jobs

A job GitHub finds no runner for within 15 minutes is cancelled with no
runner and no step, and the run fails though nothing in it did. Most macOS
jobs measured waited a few seconds, 5 minutes or 10, as if GitHub looked for
a runner when asked and then every 5 minutes; one started again is looked for
at once. A newer image is no quicker: of six times both were asked for
together, `macos-26` came at once in one and `macos-15` in none (CI probe
51669841420), and a run that asked only for `macos-26` lost a job too
(51673766885). `rerun.yml`
starts after each failed run of Validate, which a pull request waits for, and
of Validate Macs and Apps, whose answer would otherwise not come, and asks
`bin/ci-rerun`, which
starts those jobs again, up to three times, and keeps the results of the jobs
that passed. It re-runs nothing else: a run in which any job ran and did not
pass is left as it is, since a second try would hide the fault. A run whose
branch has moved on is left too, because the newer commit has a run of its
own.

## Batches

Use one PR per related, reviewable batch, with separate commits for structural
refactors and behavior additions (Rule 1). Agents stack work on that batch
branch, run local admission, then push a completed batch together. Mark its
body `Batch:` with the included changes and validation. Avoid merging partial
stacks one PR at a time: every main merge correctly triggers full validation
and publication. Unrelated changes remain separate PRs. This uses ordinary
PRs without a paid merge-queue dependency or repository-setting changes.

## kb-mutation

Mutation testing is not part of Validate — see the header comment in
`kb-mutation.yml`. It is slow, and its score is a signal rather than a gate
(the harness holds that no threshold breaks the run). It covers `@kb/model`,
`@kb/datalog`, `@kb/query` and the CLI's argument mapper, and the run seeds
fast-check, so its survivor list is reproducible. `harness/src/mutation.ts`
plans the shards and merges the JSON reports Stryker writes for that run. The
packages it covers read nothing of the platform, so it runs on Ubuntu, a few
shards at a time (`max-parallel` in the workflow, with the reason). A shard's
working baseline stays separate from its upload. The merge warns about
unreadable or invalid shard reports and uses the valid ones. A run with no
valid reports produces no new baseline. The merged report drops what each
killed mutant's run printed (`withoutKillOutput`), so a shard can load it as
its baseline. The survivor report is the artifact.

The weekly mutation report saves its baseline cache whenever the baseline
file exists, including after an earlier step fails. The next run can reuse
the results represented in that file.

## Releases

Release and Nightly each decide *what* to release, and both refuse unless
Validate passed at that commit (`bin/validate-green`). Neither builds
anything itself: both call `publish.yml`, the one path to a GitHub release.
A published release then starts the dotfiles' `update-kb` workflow
(`popemkt/mac-backup`), which bumps their kb pin to the newest release,
builds it and merges, so shared-server runs it minutes later (one that moved
kb's Bun waits for the dotfiles' pin, `nix/bun.nix`). That
workflow's hourly schedule ran with a median gap of 8 hours (100 runs,
2026-11-06 to 12-11), the longest wait between a merge here and the hosts.

**A release waits for every platform it is for**, which its caller names by
runner (`smoke-on`): a nightly is for Linux, a stable release for Linux and
macOS. On each, one job tests the bundle and builds and tests kb compiled for
that platform, because Bun compiles for no other, and `publish` waits for all
of them. So a release never lacks the archive of a platform it is for: a Linux
host can take the compiled archive of every release, a Mac that of stable
ones, and a Mac that follows nightlies takes the bundle. Nothing restarts a
stable release's job that GitHub found no runner for
([Lost jobs](#lost-jobs)): re-run the failed jobs from the run's page.

The README's [Releasing](../README.md#releasing) section is the owner-facing
account, covering the stable flow, nightlies, the archives, and `gh
attestation verify`.

### The apps

The desktop and Android apps are published apart from the versioned releases,
on one rolling release tagged `apps` that always holds main's newest build of
each. A nightly is deleted after 14 days, and an app that has not changed
since must still be there. `bin/app-release` is the one script that writes to
it and names its addresses; how an installed app follows it is in `DESIGN.md`
→ The apps update themselves.

**Nothing waits for an app.** They are built by a workflow of their own
(`apps.yml`) once a nightly is out. A merge, the next nightly and a Mac's answer
about this one come whether or not an app builds, and a build that fails is red
there alone. The next nightly tries again.

- **Android** is built only when a file it reads has changed since the
  published build: the app shows the store's own page, so most commits do not
  reach it, and every update closes it on the phone.
- **Desktop** (`aarch64-darwin`) carries the nightly's bundle, which has to pass
  the smoke test on the Mac that builds the app. That is one more macOS runner
  for each nightly, the price of not tying it to Validate Macs.

## Still manual

**The Android signing key.** Apps' `android` job signs the app with the
key in the repository secrets `KB_ANDROID_KEYSTORE` (a PKCS12 keystore in
base64, its key named `kb`) and `KB_ANDROID_KEYSTORE_PASSWORD`. Without them
the job fails, saying so. Keep a copy of the
keystore and its password outside GitHub, which never shows a secret again:
Android updates an app only with the key it was installed with, so a lost key
means installing the app anew on every phone.

```bash
umask 077
key=~/kb-android-key   # outside the checkout: neither file may be committed
mkdir "$key"
od -An -N24 -tx1 /dev/urandom | tr -d ' \n' > "$key/password"
nix develop .#android -c keytool -genkeypair -storetype PKCS12 -keystore "$key/kb.p12" \
  -alias kb -keyalg RSA -keysize 4096 -validity 36500 -dname CN=kb \
  -storepass:file "$key/password"
base64 < "$key/kb.p12" | gh secret set KB_ANDROID_KEYSTORE --repo popemkt/kb
gh secret set KB_ANDROID_KEYSTORE_PASSWORD --repo popemkt/kb < "$key/password"
```

**The dotfiles dispatch token.** `publish.yml`'s `installs` job starts
`update-kb.yml` in `popemkt/mac-backup`, which the workflow's own token
cannot reach. It reads the repository secret `DOTFILES_DISPATCH_TOKEN`: a
fine-grained personal access token, resource owner `popemkt`, repository
access `popemkt/mac-backup` only, permission Actions read and write. Without
it the job fails after the release is published, saying so; the release
itself stands.

```bash
gh secret set DOTFILES_DISPATCH_TOKEN --repo popemkt/kb
```

**Branch protection is not enabled.** CI runs on every push to `main`, but
nothing stops a push that fails it. Making the checks required means:

```bash
gh api -X PUT repos/popemkt/kb/branches/main/protection \
  --input - <<'JSON'
{
  "required_status_checks": {
    "strict": true,
    "contexts": ["validate"]
  },
  "enforce_admins": false,
  "required_pull_request_reviews": null,
  "restrictions": null
}
JSON
```

That makes a direct push to `main` that fails CI impossible, which is the
point, but a red run then blocks until it is fixed or admin-overridden.
Enable it deliberately.
It also stops the Release workflow: that workflow pushes its
`chore: release vX.Y.Z` commit to `main` with the workflow token, and that
commit has no checks of its own. Protection turned on therefore means letting
`github-actions[bot]` bypass it, or cutting stable releases by hand (`bun run
release`, then push).
