/**
 * The identity providers kb ships, and the configuration a deployment
 * selects them by (`DESIGN.md` → Surfaces → Who the person is; Action
 * registry → Hosted behind a proxy). A deployment names its providers in
 * an identity configuration ({@link IdentityConfigSchema}); each entry is
 * one kind of provider with its options, and becomes one plugin that
 * contributes to `IdentityPoint` under the entry's id, which is the
 * provider every person it names is qualified by (`identifyBy`).
 *
 * Both kinds kb ships believe a header a trusted reverse proxy sets:
 * `header`, any proxy's one login header, and `tailscale`, Tailscale
 * Serve's identity headers. A new kind (a bearer token, OIDC) is a new
 * member of {@link ProviderConfigSchema}, a case in {@link providerOf}, and
 * its entry in {@link TRUSTS_PROXY}; nothing else in kb changes
 * (`docs/identity-providers.md`).
 */
import { Effect, Option, Result, Schema } from "effect";
import { IdentityPoint, type IdentityProvider, type ProvidedPerson } from "@kb/contracts";
import { definePlugin, type Plugin } from "@kb/plugin";
import { LOCAL_PROVIDER } from "./auth.ts";

/**
 * Whom a provider names: the logins listed, each themselves, or `"*"`,
 * anyone the proxy vouches for. A login the proxy vouches for that is not
 * listed is refused, never taken for the owner or for nobody.
 */
const PeopleSchema = Schema.Union([
  Schema.Array(Schema.NonEmptyString).pipe(Schema.check(Schema.isMinLength(1))),
  Schema.Literal("*"),
]);
type People = typeof PeopleSchema.Type;

/** An HTTP header's name. */
const HeaderNameSchema = Schema.String.pipe(Schema.check(Schema.isPattern(/^[A-Za-z0-9-]+$/)));

/**
 * A provider's id: what it contributes to `IdentityPoint` under, and the
 * prefix of every person id it names (`tailscale:ana@example.com`), so it
 * holds no `:` or `.`.
 */
const ProviderIdSchema = Schema.String.pipe(Schema.check(Schema.isPattern(/^[a-z][a-z0-9-]*$/)));

/** `header`: one header a trusted reverse proxy names the person's login in, and optionally their name and picture. */
const HeaderProviderSchema = Schema.Struct({
  kind: Schema.Literal("header"),
  id: Schema.optionalKey(ProviderIdSchema),
  header: HeaderNameSchema,
  nameHeader: Schema.optionalKey(HeaderNameSchema),
  avatarHeader: Schema.optionalKey(HeaderNameSchema),
  people: PeopleSchema,
});

/** `tailscale`: Tailscale Serve's identity headers ({@link TAILSCALE_HEADERS}). */
const TailscaleProviderSchema = Schema.Struct({
  kind: Schema.Literal("tailscale"),
  id: Schema.optionalKey(ProviderIdSchema),
  people: PeopleSchema,
});

/** One provider a deployment selects: its kind, and that kind's options. */
const ProviderConfigSchema = Schema.Union([HeaderProviderSchema, TailscaleProviderSchema]);
type ProviderConfig = typeof ProviderConfigSchema.Type;

/**
 * A deployment's identity configuration: the providers it believes, every
 * one asked; any one's refusal holds, else the first in this order to name
 * someone (`identifyBy`). The file
 * `kb ui --identity-config` names holds it as JSON.
 */
const IdentityConfigSchema = Schema.Struct({
  providers: Schema.Array(ProviderConfigSchema),
});
export type IdentityConfig = typeof IdentityConfigSchema.Type;

const decodeIdentityConfig = Schema.decodeUnknownResult(IdentityConfigSchema);

/** A configuration decoded from JSON, or why it is not one. */
export function identityConfigOf(raw: unknown): IdentityConfig | { readonly invalid: string } {
  const decoded = decodeIdentityConfig(raw);
  if (Result.isFailure(decoded)) {
    return {
      invalid: decoded.failure.message
        .split("\n")
        .map((line) => line.trim())
        .join(" "),
    };
  }
  const ids = decoded.success.providers.map(providerId);
  if (ids.includes(LOCAL_PROVIDER)) {
    return {
      invalid: `${LOCAL_PROVIDER} names the account that runs the server; give the provider another id`,
    };
  }
  const twice = ids.find((id, at) => ids.indexOf(id) !== at);
  return twice === undefined ? decoded.success : { invalid: `two providers are named ${twice}` };
}

/**
 * Whether a kind believes what a reverse proxy says, and so is believed
 * only where that proxy is the one way in (`kb ui --socket`). A provider
 * that checks a credential itself (a token) would not.
 */
const TRUSTS_PROXY: Readonly<Record<ProviderConfig["kind"], boolean>> = {
  header: true,
  tailscale: true,
};

/** Whether `config` names a provider that believes a proxy ({@link TRUSTS_PROXY}). */
export function trustsProxy(config: IdentityConfig): boolean {
  return config.providers.some(({ kind }) => TRUSTS_PROXY[kind]);
}

/** The id a provider contributes under: its own, else its kind. */
function providerId(config: ProviderConfig): string {
  return config.id ?? config.kind;
}

/** The headers a trusted reverse proxy says who a request is in. */
interface TrustedHeaders {
  /** The person's login. A request without it is passed; one with it empty is refused. */
  readonly login: string;
  /** The name they go by. Their login when absent. */
  readonly name?: string;
  /** Their picture, an `https:` URL; anything else is left out. */
  readonly avatarUrl?: string;
  /** A JSON object the proxy vouches for about them (`Person.claims`); anything else is left out. */
  readonly claims?: string;
  /** A header the proxy sets on a request from outside the network it vouches for: refused. */
  readonly outside?: string;
}

/**
 * Tailscale Serve's identity headers, read at v1.104.1
 * (`ipn/ipnlocal/serve.go:1098-1182`). Serve deletes every one a client
 * sent, then sets the login, name and picture from the tailnet's WhoIs for
 * an untagged device, `Tailscale-App-Capabilities` with the peer's
 * capabilities a `--accept-app-caps` names, and only
 * `Tailscale-Funnel-Request` on a request from the internet. Login, name
 * and capabilities are RFC 2047 Q-encoded when not ASCII.
 */
export const TAILSCALE_HEADERS: TrustedHeaders = {
  login: "Tailscale-User-Login",
  name: "Tailscale-User-Name",
  avatarUrl: "Tailscale-User-Profile-Pic",
  claims: "Tailscale-App-Capabilities",
  outside: "Tailscale-Funnel-Request",
};

/** One RFC 2047 encoded-word: `=?charset?encoding?text?=`, whatever its encoding says. */
const ENCODED_WORD = /=\?([^?]+)\?([^?]*)\?([^?]*)\?=/g;
/** Base64 text, padded, as a `B` encoded-word holds it. */
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
/** Whether `value` holds a control character, which no login, name or picture does. */
function hasControl(value: string): boolean {
  for (let at = 0; at < value.length; at++) {
    const code = value.charCodeAt(at);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}
const UTF8 = new TextDecoder("utf-8", { fatal: true });

/** The bytes a `Q` encoded-word's text stands for: `_` a space, `=XX` a byte. */
function qBytes(text: string): Uint8Array | null {
  const bytes: number[] = [];
  for (let at = 0; at < text.length; at++) {
    const char = text[at];
    if (char === "_") bytes.push(0x20);
    else if (char === "=") {
      const hex = text.slice(at + 1, at + 3);
      if (!/^[0-9A-Fa-f]{2}$/.test(hex)) return null;
      bytes.push(Number.parseInt(hex, 16));
      at += 2;
    } else bytes.push(text.charCodeAt(at));
  }
  return Uint8Array.from(bytes);
}

/** The bytes an encoded-word's text stands for in `encoding`, or null when it is malformed or another encoding. */
function wordBytes(encoding: string, text: string): Uint8Array | null {
  switch (encoding.toUpperCase()) {
    case "Q":
      return qBytes(text);
    case "B":
      return BASE64.test(text) ? Buffer.from(text, "base64") : null;
    default:
      return null;
  }
}

/** What one encoded-word stands for, or null when it is malformed or not UTF-8. */
function wordText(charset: string, encoding: string, text: string): string | null {
  if (charset.toLowerCase() !== "utf-8") return null;
  const bytes = wordBytes(encoding, text);
  if (bytes === null) return null;
  try {
    return UTF8.decode(bytes);
  } catch {
    return null;
  }
}

/**
 * A header's value with its RFC 2047 encoded-words decoded, as Go's
 * `mime.QEncoding` writes them (`encTailscaleHeaderValue`): plain ASCII
 * as it is, and anything else as one or more UTF-8 words, the space
 * between two words dropped. Null when a word is malformed or not UTF-8.
 */
export function decodeHeaderValue(raw: string): string | null {
  const joined = raw.replaceAll(/\?=\s+=\?/g, "?==?");
  const parts: string[] = [];
  let from = 0;
  for (const word of joined.matchAll(ENCODED_WORD)) {
    const [whole, charset = "", encoding = "", text = ""] = word;
    const decoded = wordText(charset, encoding, text);
    if (decoded === null) return null;
    parts.push(joined.slice(from, word.index), decoded);
    from = word.index + whole.length;
  }
  parts.push(joined.slice(from));
  return parts.join("");
}

/**
 * A header's decoded value, trimmed, or absent when the request has none,
 * or it is blank, unreadable or holds a control character once decoded.
 */
function headerOf(req: Request, name: string | undefined): string | undefined {
  if (name === undefined) return undefined;
  const raw = req.headers.get(name);
  if (raw === null) return undefined;
  const value = decodeHeaderValue(raw)?.trim();
  return value === undefined || value === "" || hasControl(value) ? undefined : value;
}

/** An `https:` URL, as a person's picture may be; anything else is none. */
function avatarOf(value: string | undefined): string | undefined {
  if (value === undefined || !URL.canParse(value)) return undefined;
  return new URL(value).protocol === "https:" ? value : undefined;
}

const decodeClaims = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

/** A JSON object the proxy vouches for, or none when the header holds anything else. */
function claimsOf(value: string | undefined): ProvidedPerson["claims"] {
  if (value === undefined) return undefined;
  return Option.getOrUndefined(decodeClaims(value));
}

/**
 * A provider that believes what a trusted reverse proxy says in `headers`
 * about each request it forwards. A request without the login header is
 * passed: a local program (the CLI, `kb mcp`) reaching the socket itself,
 * or one the proxy vouches for nobody behind (a tagged device). One from
 * outside (`outside`), one whose login is empty or unreadable, and one
 * whose login is not among `people` are refused. Every program that
 * reaches the server can send these headers, so this is believed only
 * where the proxy is the one way in (`TRUSTS_PROXY`).
 */
export function trustedHeaderProvider(headers: TrustedHeaders, people: People): IdentityProvider {
  const known = people === "*" ? null : new Set(people);
  return {
    identify: (req) => {
      if (headers.outside !== undefined && req.headers.has(headers.outside)) {
        return {
          refused: `kb serves no request from outside the proxy's network (${headers.outside})`,
        };
      }
      const raw = req.headers.get(headers.login);
      if (raw === null) return null;
      const login = headerOf(req, headers.login);
      if (login === undefined) {
        return { refused: `the proxy's ${headers.login} header names no login kb can read` };
      }
      if (known !== null && !known.has(login)) {
        return { refused: `${login} is not one of this kb's people` };
      }
      const avatarUrl = avatarOf(headerOf(req, headers.avatarUrl));
      const claims = claimsOf(headerOf(req, headers.claims));
      return {
        person: {
          name: headerOf(req, headers.name) ?? login,
          login,
          ...(avatarUrl === undefined ? {} : { avatarUrl }),
          ...(claims === undefined ? {} : { claims }),
        },
      };
    },
  };
}

/** The provider one configuration entry selects. */
function providerOf(config: ProviderConfig): IdentityProvider {
  switch (config.kind) {
    case "header":
      return trustedHeaderProvider(
        {
          login: config.header,
          ...(config.nameHeader === undefined ? {} : { name: config.nameHeader }),
          ...(config.avatarHeader === undefined ? {} : { avatarUrl: config.avatarHeader }),
        },
        config.people,
      );
    case "tailscale":
      return trustedHeaderProvider(TAILSCALE_HEADERS, config.people);
    default:
      return config satisfies never;
  }
}

/**
 * The plugins `config` selects, in its order: each contributes its
 * provider to `IdentityPoint` under its id, in the root namespace, so the
 * id is the provider people it names are qualified by.
 */
export function identityPlugins(config: IdentityConfig): readonly Plugin[] {
  return config.providers.map((entry) => {
    const id = providerId(entry);
    return definePlugin({
      name: `identity-${id}`,
      tags: ["identity"],
      namespace: "",
      apply: (plugin) =>
        plugin.contribute(IdentityPoint, { id, value: providerOf(entry) }).pipe(Effect.asVoid),
    });
  });
}
