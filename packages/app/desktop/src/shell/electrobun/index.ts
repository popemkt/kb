/**
 * The desktop app's entry under Electrobun (`electrobun.config.ts` names
 * it): the core over the Electrobun shell. Everything shell-agnostic is in
 * `core/`; this file only picks the shell, the kb to run and the focus
 * return for this platform.
 */
import { join } from "node:path";
import { homedir } from "node:os";
import { Effect, Layer } from "effect";
import { Desktop, DesktopLive } from "../../core/app.ts";
import { currentConfig } from "../../core/config.ts";
import { platformFocusReturn } from "../../core/focus.ts";
import {
  kbCandidates,
  kbEnvironment,
  kbProcessRunner,
  processProbe,
} from "../../core/kb-command.ts";
import {
  AppInstall,
  CaptureClient,
  CredentialKeychain,
  DeviceSettings,
  DesktopShell,
  FocusKeeper,
  KbCli,
} from "../../core/services.ts";
import type { Installed } from "../../core/updates.ts";
import { bundleOf, electrobunShell } from "./shell.ts";

/**
 * A build constant (`electrobun.config.ts` → `define`): the `bin/kb` of the
 * checkout a dev build was built from, "" in any other build. It is not an
 * environment variable, so nothing at run time can set or clear it.
 */
declare const KB_DESKTOP_CHECKOUT_KB: string;

/** A build constant too: the published build this is and its feed, null in a build nobody published. */
declare const KB_DESKTOP_RELEASE: Installed["release"];

/** The app's bundle id (`electrobun.config.ts`), so focus return skips kb itself. */
const BUNDLE_ID = "dev.kb.desktop";

const shell = electrobunShell();
const config = currentConfig();
// oxlint-disable-next-line node/no-process-env -- where an app run from a terminal is told which kb to use
const { KB_DESKTOP_KB, PATH, USER } = process.env;
const env = kbEnvironment({
  path: PATH,
  home: homedir(),
  user: USER,
  // The Bun the app runs on, which Electrobun ships.
  runtimes: [process.execPath],
});
const places = {
  setting: config.settings.kb,
  env: KB_DESKTOP_KB,
  // A kb release copied into the app by `build:mac` (Resources/app/kb).
  bundled: join(import.meta.dir, "..", "kb", "bin", "kb"),
  checkout: KB_DESKTOP_CHECKOUT_KB,
  path: env.PATH ?? "",
};
const services = Layer.mergeAll(
  Layer.succeed(DesktopShell, shell),
  Layer.succeed(DeviceSettings, config),
  Layer.succeed(AppInstall, {
    release: KB_DESKTOP_RELEASE,
    bundle: bundleOf(process.execPath, process.platform),
  }),
  // The kb is resolved when a command first needs it, and again when the
  // candidates change or the kb in use stops answering (kbProcessRunner).
  Layer.effect(
    KbCli,
    kbProcessRunner({
      candidates: () => kbCandidates(places),
      probe: processProbe(env),
      env,
      settingsFile: config.settingsFile,
    }),
  ),
  Layer.succeed(FocusKeeper, platformFocusReturn(process.platform, BUNDLE_ID)),
  CaptureClient.layer,
  CredentialKeychain.layer,
);
const main = Effect.gen(function* () {
  const desktop = yield* Desktop;
  yield* desktop.start;
});
Effect.runFork(main.pipe(Effect.provide(DesktopLive.pipe(Layer.provide(services)))));
