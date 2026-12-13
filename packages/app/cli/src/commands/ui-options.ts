/**
 * `kb ui`'s option parsers: where it listens, the origins it answers for and
 * whom it believes. Each turns one argument into its value or throws the
 * usage error (exit {@link EXIT_USAGE}) commander reports for it. They load
 * with `kb ui`, never with another command.
 */
import { CommanderError } from "commander";
import { EXIT_USAGE } from "../arguments.ts";

/** A TCP port, 0 meaning any free one; anything else is a usage error, never NaN. */
export const toPort = (value: string): number => {
  const port = Number(value);
  if (/^\d+$/.test(value) && port <= 65535) return port;
  throw new CommanderError(
    EXIT_USAGE,
    "commander.invalidArgument",
    `a port is a whole number from 0 to 65535 (0: any free port), not ${value}`,
  );
};
/** `option`'s value as a bare HTTP(S) origin, or a usage error naming `option`. */
const originOf = (option: string, value: string): string => {
  try {
    const url = new URL(value);
    if (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.username === "" &&
      url.password === "" &&
      url.pathname === "/" &&
      url.search === "" &&
      url.hash === ""
    ) {
      return url.origin;
    }
  } catch {
    // Report malformed URLs through the same CLI usage error as non-origin URLs.
  }
  throw new CommanderError(
    EXIT_USAGE,
    "commander.invalidArgument",
    `${option} must be an HTTP(S) origin, e.g. https://kb.example.com`,
  );
};
export const toPublicOrigin = (value: string): string => originOf("--public-origin", value);

/**
 * One `--identity-header <header>=<login>`: a header a trusted reverse proxy
 * names the person in, and a login that is them.
 */
const toIdentity = (value: string): { header: string; login: string } => {
  const at = value.indexOf("=");
  const header = value.slice(0, at).trim();
  const login = value.slice(at + 1).trim();
  if (at > 0 && /^[A-Za-z0-9-]+$/.test(header) && login !== "") return { header, login };
  throw new CommanderError(
    EXIT_USAGE,
    "commander.invalidArgument",
    `--identity-header is <header>=<login>, e.g. Tailscale-User-Login=you@github, not ${value}`,
  );
};

/**
 * An `--embed-script`: an absolute HTTP(S) URL with no credentials in it,
 * which a framed page loads as a classic script.
 */
const toScriptUrl = (value: string): string => {
  try {
    const url = new URL(value);
    if (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.username === "" &&
      url.password === ""
    ) {
      return url.href;
    }
  } catch {
    // Report malformed URLs through the same CLI usage error as other non-script URLs.
  }
  throw new CommanderError(
    EXIT_USAGE,
    "commander.invalidArgument",
    `--embed-script must be an HTTP(S) URL, e.g. https://bb.example/bridge.js, not ${value}`,
  );
};

/** Every `--embed-script` given, each a script URL. */
export const collectScripts = (value: string, held: readonly string[] = []): readonly string[] => [
  ...held,
  toScriptUrl(value),
];

/** Every `--embed-origin` given, each an origin. */
export const collectEmbedOrigins = (value: string, held: readonly string[] = []) => [
  ...held,
  originOf("--embed-origin", value),
];

/** Every `--alias-origin` given. */
export const collectAliasOrigins = (value: string, held: readonly string[] = []) => [
  ...held,
  originOf("--alias-origin", value),
];

/** Every `--identity-header` given, as the one header they name and its logins. */
export const collectIdentity = (
  value: string,
  held: { header: string; people: readonly string[] } | undefined,
): { header: string; people: readonly string[] } => {
  const { header, login } = toIdentity(value);
  if (held === undefined) return { header, people: [login] };
  if (held.header.toLowerCase() !== header.toLowerCase()) {
    throw new CommanderError(
      EXIT_USAGE,
      "commander.invalidArgument",
      `--identity-header names one header, not both ${held.header} and ${header}`,
    );
  }
  return { header: held.header, people: [...held.people, login] };
};

/** What `kb ui` was told about where it listens. */
export interface UiListenArguments {
  readonly port?: number;
  readonly socket?: string;
  readonly dev?: boolean;
  readonly devPort?: number;
  readonly publicOrigin?: string;
  readonly embedOrigin?: readonly string[];
  readonly embedScript?: readonly string[];
}

/** What `kb ui` was told about whom it believes, and where it listens. */
export interface UiIdentityArguments {
  readonly socket?: string;
  /** The identity configuration file (`--identity-config`). */
  readonly identityConfig?: string;
  readonly identityHeader?: { header: string; people: readonly string[] };
}

/** A `kb ui` told two things that cannot both hold: a usage error. */
const usage = (message: string): never => {
  throw new CommanderError(EXIT_USAGE, "commander.conflictingOption", message);
};

/**
 * The identity configuration `kb ui` was given, as JSON for the server to
 * decode (`identityConfigOf` in `@kb/server`): the file `--identity-config`
 * names, read by `read`, or the one `header` provider `--identity-header`
 * is shorthand for, or none. Both at once is a usage error: a deployment
 * names its providers in one place.
 */
export const identityConfigJson = (
  args: UiIdentityArguments,
  read: (path: string) => string,
): unknown => {
  const { identityConfig: file, identityHeader: header } = args;
  if (file !== undefined && header !== undefined) {
    usage("name identity providers in --identity-config or with --identity-header, not both");
  }
  if (header !== undefined) {
    return { providers: [{ kind: "header", header: header.header, people: header.people }] };
  }
  if (file === undefined) return { providers: [] };
  try {
    return JSON.parse(read(file));
  } catch (error) {
    return usage(`--identity-config ${file} is not a JSON file kb can read: ${String(error)}`);
  }
};

/**
 * Refuse a provider that believes a proxy's header off a socket: anything
 * that reaches a TCP port can send the header, while only the socket's
 * owner and root can connect to a socket (DESIGN.md → Action registry →
 * Hosted behind a proxy). `trustsProxy` is whether the configuration names
 * one (`trustsProxy` in `@kb/server`).
 */
export const checkUiIdentity = (args: UiIdentityArguments, trustsProxy: boolean): void => {
  if (args.socket === undefined && trustsProxy) {
    usage(
      "a provider that believes a proxy's header (--identity-header, or one --identity-config names) is believed only on a --socket its proxy is the one way into",
    );
  }
};

/** Refuse an identity configuration the server cannot decode, naming where it came from. */
export const invalidIdentity = (args: UiIdentityArguments, invalid: string): never =>
  usage(
    `${args.identityConfig === undefined ? "--identity-header" : `--identity-config ${args.identityConfig}`}: ${invalid}`,
  );

/**
 * Refuse a `kb ui` that listens one way and is told another. `--socket` is
 * a hosted listener: its proxy is the way in, so it names that proxy's
 * `--public-origin`, and a port or the dev server does not apply.
 */
export const checkUiListen = (args: UiListenArguments): void => {
  // A script is loaded only for a page some other origin frames.
  if (args.embedScript !== undefined && (args.embedOrigin ?? []).length === 0) {
    usage("--embed-script is loaded for the pages that frame kb; name them with --embed-origin");
  }
  if (args.socket === undefined) return;
  if (args.port !== undefined || args.dev === true || args.devPort !== undefined) {
    usage("--socket listens instead of a port; it takes no --port, --dev or --dev-port");
  }
  if (args.publicOrigin === undefined) {
    usage("--socket is reached through its proxy; name the proxy's --public-origin");
  }
};
