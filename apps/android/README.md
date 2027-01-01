# kb for Android

A Capacitor shell around kb's own web UI, plus what only a phone can do.

- **Your store's kb, as it is.** A paired store is the address you open
  its kb at. The app loads that page, the same one a browser shows, so the
  UI is always the store's own kb version. Nothing in the app can drift
  from the web, and a UI change needs no new APK.
- **Capture that works offline.** Pick **kb** in any app's share sheet, or
  tap the home-screen widget or the quick-settings tile. The capture is
  copied into a queue on the phone straight away and delivered later,
  unchanged, to the store's `capture.submit`. The store decides what nodes
  the capture becomes and where they go.
- **The queue instead of a broken page.** When the store's UI does not load
  (offline, the host asleep), the app shows the queue in its place, says
  why, and offers to try again.
- **Told when it matters.** A capture the store refused, or a store that
  stopped accepting this phone, posts a notification.

The design is
[`docs/research/2026-11-20-phone-beyond-capture.md`](../../docs/research/2026-11-20-phone-beyond-capture.md)
§7. The wire contract is the host's `capture.submit` and `capture.pair`
(`DESIGN.md` → Raw capture).

## Build

Everything comes from the repository's flake, so nothing is installed on the
host. The `android` dev shell brings a JDK (21, which Capacitor 8 needs),
Gradle and an Android SDK (platform 36, build-tools 35), with the SDK
licence accepted for that shell only. It is defined for `x86_64-linux` and
`aarch64-darwin`.

```sh
nix develop .#android -c gradle -p apps/android assembleDebug
# → apps/android/app/build/outputs/apk/debug/app-debug.apk
nix develop .#android -c gradle -p apps/android testDebugUnitTest
```

The build needs no npm package and no Capacitor CLI:

- Capacitor's Android runtime is the Maven artifact `com.capacitorjs:core`,
  which ships the JS bridge.
- The shell's own page is static HTML, CSS and JS in
  `app/src/main/assets/public`, beside `capacitor.config.json`.
- Its colours are kb's: Gradle copies `packages/app/ui/src/design-system.css`
  next to the page at build time (`kbDesignSystem`).

The debug APK is signed with the SDK's generated debug key, which is enough
for `adb install`. `bin/release-android` builds the published APK, signed with
kb's own key; the Apps workflow runs it when something the app is built from has
changed ([`docs/ci.md`](../../docs/ci.md#the-apps)). Nothing is published to
an app store. The Gradle project is not part of the Bun workspace
(`packages/*/*`): `bun install`, `bun run verify` and Nx do not see it.
Validate's `android` job runs the two commands above, in the same shell, on
every change that reaches the app ([`docs/ci.md`](../../docs/ci.md)).

### On an emulator

`bin/android-smoke` runs the capture lifecycle on a headless emulator
against a scratch store, and keeps a screenshot of each step. The
`android-emulator` shell adds the emulator and an AOSP system image of the
same platform to the build's SDK. It needs KVM on Linux, and the
workspace's dependencies (`bun install`) for the store's host:

```sh
nix develop .#android-emulator -c bin/android-smoke [out-dir]
# → <out-dir>/shots/*.png, receipts.jsonl, host.log, emulator.log
```

It shares a multiline text and a link before any store is paired, then
kills the app. It pairs the store through the Stores form, as a person
does. It checks that an image the app may not read is refused whole. It
shares to a sleeping host, kills the app and wakes the host. It shares
while offline and lets the background worker deliver after reconnecting,
with the app closed. Then it compares the store's receipts with what was
shared. The script's header lists what it does not reach yet.
Nothing runs it on a schedule (GAP [[01M7YGA1ZSD4MARTYMA8K0KJVA]]).

## Install

Open
<https://github.com/popemkt/kb/releases/download/apps/kb.apk> on the phone
and install the file, allowing installs from the browser when Android asks. A
debug build has another key, so uninstall one first; that drops its queue and
its pairings.

From then on the app updates itself. Twice a day, on any network, it asks for
a newer build and fetches it. Android wants your word for the first update
(a notification, or **Update** under Stores, asks for it) and for the right to
install apps. From Android 12 on, later ones install by themselves while the
app is not on screen; before that, Android asks each time. **Stores** shows the
version you have and checks at once. The rule it follows is in `DESIGN.md` →
The apps update themselves.

A published build reaches stores over HTTPS only.

### A debug build

1. On the phone, turn on Developer options, then **USB debugging** (or
   **Wireless debugging**).
2. Install the APK:

   ```sh
   nix develop .#android -c adb install -r apps/android/app/build/outputs/apk/debug/app-debug.apk
   ```

   Or copy `app-debug.apk` to the phone and open it, allowing installs from that
   source.

## Pair a store

1. Serve the store's kb where the phone can reach it, the way you would
   open it in the phone's browser. For example, behind HTTPS on a private
   network, with `--public-origin` naming that address. Debug builds also
   accept plain `http://`. Release builds accept HTTPS only.
2. Open the store's kb on another screen, choose **Settings → Devices →
   Pair a device**, and point the phone's camera at the QR code. The phone
   opens the same page, where **Open in the kb app** follows the pairing link
   `kb://pair?url=<encoded-origin>&code=<code>`. Or open **Stores** in the
   app and type the address and the code the page shows. A code works once,
   for 10 minutes. A store served with `kb ui --capture-only` has no page;
   issue its code in a terminal on its host
   ([DESIGN.md → Raw capture](../../DESIGN.md#raw-capture)).
3. Tap **Pair** to confirm. A `kb://pair` link validates that `url` is an
   `https://` origin (`http://` is accepted only in debug builds) and `code`
   is 32 hex characters, then opens the Stores form prefilled without pairing
   silently. The app trades the code for this phone's credential (`capture.pair`), which
   it keeps encrypted with an Android Keystore key. The card then shows
   whether the host accepts this app's capture contract version
   (`Accepts v1 · in step with this phone`). Tap **Open** to load the store's
   kb.

The credential is for capture. The store's page is admitted by the same
rules that admit a browser. A store served with `kb ui --capture-only`
pairs and takes captures, but has no UI to open, so the app shows the queue
for it.

Pairing another store makes that store the one new shares go to. Each queued
capture stays pinned to the store that was current when you shared it, so
switching stores never redirects a pending share. A share made before any
pairing waits and goes to the first store you pair.

## The app

- **Launch** opens the current store's kb. **Back** walks the page's own
  history, then returns to Stores, then leaves the app.
- **Stores** lists the paired stores, with each one's contract status. A
  store whose credential was refused shows as paused until you pair it
  again.
- **Queue** holds what this phone captured:
  - **Pending**: not delivered yet, with the reason once it has tried
    (`Waiting for Personal: it did not answer in time.`). **Retry now**
    starts a delivery run.
  - **Sent**: the host committed it. The row shows the node id, and the
    copied bytes have been released.
  - **Failed**: the host refused it for a reason of its own, such as a
    missing inbox or a file that is too large. **Retry** puts it back in the
    queue, and **Discard** drops it.
- **Capture**: a note typed into the queue for the current store. The
  widget, the quick-settings tile and `kb://capture` open it.
- **Links**: `kb://capture`, `kb://queue`, `kb://stores`,
  `kb://pair?url=<origin>&code=<code>` (prefills the Stores pair form after
  validating the origin and 32-character hex code; never pairs silently), and
  `kb://open/<path>`, which opens `<path>` in the current store's kb.

Delivery runs when you share, when you open the app, and in the background
whenever the phone has a network. It retries with exponential backoff from
30 s. A sleeping host or a lost network only delays it.

## How it behaves

| Situation | What the phone does |
| --- | --- |
| Share | Copies the bytes and writes the raw capture into `staging/`. It syncs the files and their directories, renames the capture into `entries/`, and syncs both directories. Only then does it show the toast. A power cut leaves the whole capture or none of it, and a capture that was acknowledged survives. |
| Disk full, unreadable file | Shows `Not queued: …` while the receiver is open, and leaves nothing half-written. |
| A store's UI does not load | Shows the queue in its place, with the store and the reason, and **Try again**. |
| Before each run | Asks the store's `kb.manifest` which `captureContract` versions it accepts. On a mismatch, or when the store names none, the capture stays pending with that reason. |
| Committed | Marks the capture Sent durably and keeps the receipt. Only then does it delete the copied bytes, so a crash never leaves a pending capture without its bytes. |
| `invalid_input`, `not_found`, `conflict`, … | Marks the capture Failed with the host's reason. |
| `unknown_action` | Keeps it pending: this kb has no `capture.submit` yet. |
| `forbidden`, HTTP 401/403 | Pauses the store. Its captures wait until you pair it again. |
| Offline, timeout, 5xx, `internal` | Keeps it pending, counts the attempt, retries later. The reason says what failed in words (`NoAnswer`): nothing listening, the connection dropped, no network, a certificate it does not trust. It shows only the host's own message or HTTP status, never the exception's. |

The host is idempotent on `captureId`, so a capture whose answer was lost is
simply sent again.

## What a capture carries

The raw share, as the source app supplied it. The phone maps nothing:

```json
{
  "version": 1,
  "captureId": "1b4e…",
  "capturedAt": "2026-11-19T08:30:00.000+07:00",
  "source": { "app": "com.android.chrome" },
  "text": "https://example.com/article",
  "title": "Article title",
  "files": [{ "name": "IMG_1.jpg", "mime": "image/jpeg", "bytes": "<base64>" }],
  "target": { "store": "<paired store key>" }
}
```

Android supplies a shared link as text (`EXTRA_TEXT`), so it travels as
`text`. The host recognises a text that is a sole HTTP(S) URL and maps it as
a link, with the title as the node's text. It refuses a `target.store` that is
not its own key. The source app is present
only when Android names the referrer.

## Code

| Path | Holds |
| --- | --- |
| `capture/` | The raw capture, its contract version, and the streaming request body writer |
| `storage/` | The `Disk` port and `Durable`, the one crash-durable write path, used by the queue and the pairings |
| `queue/` | The on-device queue |
| `pairing/` | Paired stores and the Keystore-sealed credential |
| `delivery/` | The host client, the delivery decisions, `Notices`, and the WorkManager worker |
| `share/` | The share-sheet receiver |
| `shell/` | The activity and its two WebViews (Capacitor's for the shell's page, `StoreWebView` for a store's UI, with no bridge), `Routes` (which pane shows a URL: launch, links, back, offline), `Shell` (the page's moves over the core) and the `KbShell` plugin |
| `device/` | The widget, the quick-settings tile and the notifications |
| `update/` | The app's own updates: the feed and what waits, the background worker, and handing an APK to Android |
| `assets/public/` | The shell's page: Stores, Queue and Capture |

The unit tests (`app/src/test`) run on the JVM, with no emulator. They cover:

- payload building;
- queue durability: restart, a crash before publish, a failed copy, and
  atomic state;
- power cuts before every step, against a disk that models what a crash
  keeps (`CrashDisk`);
- every delivery outcome, and what it notifies, against a scripted host;
- the shell's routing and its page's moves;
- the app's updates: what is fetched, what is refused, and what waits across
  a restart. What Android does with the APK is not reached;
- the real activity, Capacitor included, on Robolectric: a store's UI loads
  only in the WebView with no bridge, even where Capacitor falls back to an
  origin-wide interface.

No test reaches the network. Robolectric's Android framework jar
(`robolectricAndroidAll` in `gradle/libs.versions.toml`) is a Gradle
dependency like the rest, fetched and cached when the build resolves, and
the tests run Robolectric offline on it (`robolectricRuntime` in
`app/build.gradle.kts`). A Robolectric upgrade names its new jar there.

The page's JS is not typechecked or linted: the `android` job builds the
APK and runs these tests, and neither parses it
(GAP [[01M7YBRZ6F5DVBKD0EXA16XG73]]).

## Notifications

On Android 13 or later, allow notifications when kb asks. Installing kb
already enables exact alarms. On Android 12 and 12L check **Alarms &
reminders** under special app access if reminders arrive late.
On a POCO or Xiaomi, allow background autostart and choose
**No restrictions** under battery use for kb. Reopen kb after force-stop
or changing permissions. WorkManager can run much later than requested.

Tap the bell beside **Open** on a paired store to
[test delivery](../../DESIGN.md#testing-delivery). You can lock the phone
while you wait. Pair the UI address to open the right store on a tap. See
[phone delivery](../../DESIGN.md#phone-delivery) for offline behaviour.

For [optional push](../../DESIGN.md#optional-push), install ntfy, enable
UnifiedPush, set the configured ntfy server as default and open kb.
Allow background activity for both apps. The ntfy app holds the connection.
A wakeup only requests a refresh. The phone can still ring offline.
