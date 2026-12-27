import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { thisLaunch } from "@kb/child-process";

// oxlint-disable-next-line node/no-process-env -- where a run names its data and its UI; a child's environment is the runtime's childProcessEnv
const PROCESS_ENV = process.env;

/**
 * The folder that holds `packages/`: the package kb runs from (its launcher
 * names it, so a built kb finds the UI beside it), or this checkout.
 */
const KB_ROOT_DIR =
  thisLaunch().packageRoot ?? resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

/** Source root of the `@kb/ui` package. */
export const UI_ROOT = join(KB_ROOT_DIR, "packages", "app", "ui");

/**
 * Built SPA assets directory (`$UI_ROOT/dist`).
 *
 * Optional `KB_UI_DIST` override for tests / odd layouts — not required for
 * the Nix package (wrapper sets `KB_PKG_ROOT` instead).
 */
export const UI_DIST =
  PROCESS_ENV.KB_UI_DIST !== undefined && PROCESS_ENV.KB_UI_DIST !== ""
    ? resolve(PROCESS_ENV.KB_UI_DIST)
    : join(UI_ROOT, "dist");

/** User data root (`KB_ROOT`), falling back to `process.cwd()`. */
export function kbDataRoot(): string {
  const value = PROCESS_ENV.KB_ROOT;
  return value !== undefined && value !== "" ? value : process.cwd();
}
