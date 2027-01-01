# kb desktop (`@kb/desktop`)

kb as a desktop app: one window per store showing that store's own kb page,
a global quick-capture panel, a tray and app menu, and `kb://` links. This is
a first version to try out and change. The plan it follows is
`docs/research/2026-11-18-desktop-and-phone-apps.md` (branch
`research/apps-raw-capture`).

## Install it on a Mac (arm64)

```sh
curl -L https://github.com/popemkt/kb/releases/download/apps/kb-desktop-aarch64-darwin.tar.gz | tar -xz -C /Applications
open /Applications/kb.app
```

This is the build of main's newest nightly whose kb passed its smoke test on a
Mac (`docs/ci.md` → The apps), carrying that kb. The app is not signed. macOS
asks about an unsigned app only when a browser downloaded it, which `curl`
is not.

From then on it updates itself. It asks at launch and every six hours, and
fetches a newer build in the background. The menu says where it stands:
**Check for updates**, **Fetching an update…**, **kb is up to date** (choose
it to ask again) or **Restart to update**. Quitting puts a waiting build in
place too, for the next launch. With `stopStartedHostsOnQuit: false` it does
not, because the hosts left running run the kb inside the app; **Restart to
update** then stops the hosts this app started. The rule it follows is in
`DESIGN.md` → The apps update themselves.

The new build is kept beside the app, in `/Applications/.kb.app.update`, and
the replaced one stays there until the next launch. So the app has to be in a
folder you may write to, and it says so when it is not.

## Build it on a Mac (arm64)

Electrobun builds only for the OS it runs on, so the macOS app has to be
built on the Mac. From a checkout of this branch:

```sh
nix develop            # or any shell with bun 1.4.x
bun install
cd packages/app/desktop
bun run dev            # build and launch a dev build (logs in the terminal)
# or
bun run build:mac      # a kb release, then a stable app carrying it: build/stable-macos-arm64/kb.app
open build/*/kb.app    # unsigned, so the first open may need right-click → Open
```

The first build downloads Electrobun's macOS core (about 50 MB) from its
GitHub release into `node_modules/electrobun`.

**Which kb it runs.** The app does not include kb. When a command first
needs one, it tries these in order and runs the first whose
`kb --version --json` names the wire protocol the app was built with:

1. `"kb"` in `settings.json` (see below)
2. `KB_DESKTOP_KB`
3. the kb release a stable or canary build carries (`Resources/app/kb`):
   `build:mac` runs `sh bin/release-bundle` and copies `out/kb-<version>`
   in, and such a build stops with that advice when there is none
4. in a dev build (`bun run dev`, `build:app`), the `bin/kb` of the checkout
   it was built from, the one being changed
5. `kb` on the PATH

A kb that does not answer is passed over, never chosen, and so is one that
answers with another wire protocol: an older one is told to update kb, a
newer one to update the app. A kb from before `--json` was asked prints its
version alone and is passed over as older. The protocol is the one a page
and its server must agree on (DESIGN-UI.md → Delivery); it covers
`capture.submit` and `capture.pair`, so a kb that is chosen has the capture
calls this app makes. The ones passed over, and why, are logged and listed
under the store list, which also names the kb in use. A kb you named (1 or 2) that is missing is reported the same way, rather than skipped in silence.

The app keeps the kb it chose while the places above stay as they were. A
kb installed, updated or removed at one of them, or a command that ends
without a receipt, makes it choose again at the next command, so there is
nothing to restart. When the kb that ran the command is the one passed over
then, it stopped answering, and the kb chosen in its place runs the
command. When no kb answers, the app still starts: the store list says
which kbs it tried and why, and every command looks again.

Only a dev build records a path of the machine that built it: the checkout
it runs beside. A stable build carries its own kb and no path of the build
machine, so it runs on any Mac, and keeps running after the checkout it was
built from is gone.

**PATH.** An app opened from Finder inherits launchd's bare PATH, not your
shell's. Every kb the app runs (the probe, `kb locations`, `kb open`) gets
the same PATH, with the places Nix, Homebrew and bun install to added. A kb
(the carried release, the checkout's `bin/kb`) execs `bun` by name, and a
Mac may have none installed, so the directory of the app's own Bun
(`process.execPath`) goes last: an installed Bun wins, and the app's is
there when none is. That one is the Bun Electrobun ships (1.3.13 in
Electrobun 1.18.1), older than kb's. kb runs on it, and Electrobun's native
calls do not work on Bun 1.5.0. A `kb ui` that kb starts runs on the same Bun
as the kb that started it.

If the store list says it could not list your stores, its message names the
kb that ran. Set `"kb"` in `settings.json` to the full path of a kb that
runs (`command -v kb` in a terminal prints one) and reopen the app.

Quick capture sends to the store's host, which need not be the kb the app
runs: a `kb ui` already serving the root, or a remote store. A host without
`capture.submit` refuses the capture with "update kb" and keeps your text.
Against a host with it, the desktop's envelope was accepted, and a retry
with the same `captureId` returned the same receipt. Multi-line text arrived
intact, and URL text became a link node.

When the app runs from the checkout's kb, `kb ui` builds the UI on its first
start. That can take longer than the 10 seconds `location.open` waits. If
the first open fails, run `cd packages/app/ui && bun run build` once.

## Run it on Linux (how it was tested)

```sh
bun run build:app      # build/dev-linux-x64/kb-dev
build/dev-linux-x64/kb-dev/bin/launcher
```

It needs WebKitGTK 4.1, GTK 3, libsoup 3 and libayatana-appindicator.
For notifications it also needs `notify-send` on PATH and a running
notification daemon. On
NixOS, nix-ld has to be on, with those libraries in `NIX_LD_LIBRARY_PATH`.
It was tested under Xvfb against scratch stores (`KB_HOME`, `KB_DATA`,
`KB_DESKTOP_HOME` all pointed into `/tmp`).

## What works

- **Stores.** The store list (it opens when no store window does, and from
  the menu) shows your local stores, which are the locations in your home
  store (`kb locations`), and your remote stores, which are origins.
  - Add a local root by path and name. A directory that is not a store gets
    `kb init`.
  - Pair a remote store: its origin and a one-use pairing code, which its
    kb shows in Settings → Devices → Pair a device. The app calls
    `capture.pair`, keeps the device credential it returns in the macOS
    Keychain (service `kb-desktop`, account the store's key; the secret
    service on Linux), never in `settings.json`, and sends it as
    `Authorization: Bearer` with every capture. The row says which capture
    contract the store accepts ("Accepts v1 · in step with this app"). A
    host that refuses the credential asks you to pair again.
  - Forget a store, by clicking Forget twice. Its files are never touched;
    a remote's credential is erased from the keychain.
  - Choose which store quick capture sends to.
- **One window per store**, showing the page that store's own host serves.
  - Local stores open through `kb open <id>`, which reuses a `kb ui`
    already serving the root, or starts one on a free port.
  - Opening the same store twice focuses its window.
  - Windows remember their frame and page path per store. The ones open at
    quit reopen at launch.
- **Quick capture.** `Cmd+Shift+K` (set `hotkey` to change it) opens a small
  panel that stays on top. It shows the target store.
  - **Enter** sends the text as typed to that store's host, as one raw
    `capture.submit` call: `{version: 1, captureId, capturedAt (with your UTC
offset), source: {app: "kb desktop"}, text}`. The host maps the text to
    nodes and places them (today's day by default). On success the panel
    closes.
  - **Shift+Enter** adds a new line. **Escape** closes the panel.
  - When the panel closes, focus goes back to the app you were in (on macOS
    through `lsappinfo` and `open -b`, which need no permission).
  - On failure the text stays and the reason shows. Enter again resends the
    same capture (same `captureId`, time and store), so if the host saved it
    but the answer was lost, it still makes one node. Changing the text
    starts a new capture, and closing the panel drops it.
  - The target is the store you chose, else the store you last focused,
    else the first store.
- **Test notifications** in the kb menu or the tray
  [checks delivery](../../../DESIGN.md#testing-delivery) for each open
  local store and each paired remote store.
- **Menu** (the tray, and a "Stores" menu in the menu bar): Open store, Quick
  capture, Stores…, Quit. The standard Edit menu is there too, so ⌘C, ⌘V
  and ⌘Z work in the page.
- **Quit** (the menu, ⌘Q, SIGTERM or Ctrl-C) waits for captures in flight
  and closes the windows. It then stops only the `kb ui` hosts this app
  started, with SIGTERM and then SIGKILL after 5 s. A host that was already
  running is left alone, and so is one that replaced the host this app
  started (another pid or port in `.kb/ui.json`). Set `stopStartedHostsOnQuit: false` to keep the
  hosts running.
- **`kb://open/<store>/<node>`** opens the node in that store's window. The
  store is named by its key or its name. The link only navigates, and a
  store the app does not know opens nothing. The app registers the `kb`
  scheme on macOS.

## Stubbed or missing

- **macOS, partly run.** A stable build opened with launchd's bare PATH
  (as Finder opens it) on an arm64 Mac lists the stores, reopens the store
  windows it had open, shows the menu bar's Stores menu and renders the
  store list in WKWebView, with the installed kb and with the checkout's
  kb on the build's Bun. The tray, `open-url`, dock reopen and focus return
  are not run there yet.
- **The capture wire is declared twice.** The capture envelope and the
  `capture.pair` answer are written out in `src/core/capture.ts`, matching
  `@kb/contracts` by hand (GAP `01M7QTTTHGVFE32XRVV96A696K`).
- **The contract status is read at pairing.** A remote's accepted capture
  contracts come from its `capture.pair` answer and are not re-read from its
  `kb.manifest`, as the Android app does before it delivers
  (GAP `01M7WZGP3B84JK08R43Y642C7N`).
- **Remote stores are not locations.** They are kept in the desktop's own
  settings (GAP `01M7QTTRFKDF9B7F4M29Z84XJQ`).
- **Page storage across ports.** A local host that comes back on a new port
  starts the page with empty storage, so it loses its tab session and
  layout. The window still reopens at the right path
  (GAP `01M7QTTSVH7B0ND5PTVD0475SB`).
- **Capture is text only.** There are no files, URL fields or drag-in yet.
  The contract supports them.
- No icon, signing, notarization or DMG.
- **Updates are published for macOS on arm64 only**, the one platform with a
  runner that builds the app. An app built by hand (`build:mac`, `build:app`)
  follows no feed.
- On Linux, a deep link only arrives as a launch argument (there is no
  single-instance handoff). Electrobun has no application menu on Linux.

## Where things live

| Path                                        | What                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/core/`                                 | Everything that decides, independent of the shell: the store list (through one-shot `kb` commands), store windows, quick capture, menu, deep links, quit, and the control server that serves the desktop's own two pages                                                                             |
| `src/core/updates.ts`                       | The app's own updates: asking the feed, fetching a newer build beside the app, and putting it in place. Electrobun's own updater is not used: it deletes the app before the new one is in place, and applying needs the network and does nothing when a newer build was published since the download |
| `src/core/shell.ts`                         | The shell port: windows, hotkey, menu, OS events, exit                                                                                                                                                                                                                                               |
| `src/core/services.ts`                      | The services the composition root provides (shell, settings, kb CLI, focus return, capture client, credential keychain). `Desktop` and `StoreDirectory` are layers over them                                                                                                                         |
| `src/shell/electrobun/`                     | The Electrobun adapter and entry. Nothing in it decides anything                                                                                                                                                                                                                                     |
| `~/Library/Application Support/kb-desktop/` | `settings.json` (`kb`, `hotkey`, `captureStore`, `stopStartedHostsOnQuit`, `remotes`: key, name, origin, device id and accepted contracts, never a credential) and `windows.json`. On Linux it is under `$XDG_CONFIG_HOME/kb-desktop`. `KB_DESKTOP_HOME` overrides it                                |

**Swapping Electrobun for Tauri v2.** The core is plain TypeScript on Bun and
draws its own pages over a loopback control server. The swap would go like
this:

1. Run `src/core` as a Bun sidecar.
2. Write a Tauri adapter that implements `Shell` over its IPC: windows,
   global-shortcut, tray, deep-link and quit. That is about 150 lines of Rust
   glue plus a small TS bridge.
3. Point its webviews at the URLs the core hands out.

Nothing in `core/`, the pages or the kb side changes.
