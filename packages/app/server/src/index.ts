/**
 * Public surface of the `kb ui` server.
 *
 * Implementation modules, none of which are public:
 * - `assets` — Effect FileSystem static SPA + `.kb/assets` serving
 * - `build` — fresh-checkout UI build decision + execution (fingerprint/marker)
 * - `dev` — `--dev` Vite child orchestration (spawn / exit / port)
 * - `auth` — who the person behind a request is, from the identity providers a deployment loads, else the server's owner
 * - `identity-providers` — the providers kb ships (a trusted proxy's headers, Tailscale's) and the configuration that selects them
 * - `guard` — who may reach the API, and whose wire a request is
 * - `listener` — where the server listens: a TCP port, or a socket only its owner can connect to
 * - `http` — Effect REST/API request routing + failure mapping
 * - `invoke` — how the server runs an invocation it is handed (reload, then the invoke core)
 * - `plugins` — the server as a plugin host: the `UiHost` it provides, and its channels
 * - `session` — Effect SubscriptionHub (message/publish/cleanup)
 * - `server` — Bun.serve / Effect runtime boundary, fs-watch, CLI entry
 * - `saved-queries` — the saved query files: their listing, and what became of them, logged
 * - `paths` — the one place `process.env` is read for kb's install layout
 */
export { openBrowser, runUiCli, startUi } from "./server.ts";
export type { UiServerHandle, UiServerOptions } from "./server.ts";
export { serverOwner } from "./auth.ts";
export { identityConfigOf, identityPlugins, trustsProxy } from "./identity-providers.ts";
export type { IdentityConfig } from "./identity-providers.ts";
export { HTTP_WIRE } from "./guard.ts";
export { composeHosted } from "./plugins.ts";
export type { HostedExtensions } from "./plugins.ts";
export { kbDataRoot } from "./paths.ts";
export { markUiBuilt } from "./build.ts";
