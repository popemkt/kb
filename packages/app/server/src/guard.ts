/**
 * Who may reach the `kb ui` server's API, and on whose wire it calls: the
 * one request guard, applied to the `/ws` upgrade and every `/api/*` route
 * before anything else runs (`DESIGN.md` → Surfaces → Who the person is).
 *
 * The server listens on loopback, but a web page in the same browser can
 * still send it requests, so loopback alone does not keep other sites out.
 * Three checks do:
 *
 * - **Host** must name this server (`127.0.0.1:<port>`, `localhost:<port>`,
 *   or the host it was bound to; `localhost` for a socket, as its proxy
 *   names it; the host of each origin a proxy serves it at). A page on another
 *   site that rebinds its own DNS name to 127.0.0.1 sends its own name
 *   here, so this is what stops DNS rebinding.
 * - **Origin**, when there is one, must be the UI's own. A browser always
 *   sends it on a cross-origin request and on every WebSocket handshake. A
 *   local program (the CLI, `kb mcp`, curl) sends none and is let through.
 * - **`POST /api/action`** must be `application/json`. A page may send a
 *   form or `text/plain` POST to any origin without a preflight; JSON needs
 *   one, which the Origin check then refuses.
 *
 * A request that passes them and carries the UI's Origin is the page's: a
 * browser sets Origin on every request a page makes but a same-origin GET,
 * and no site but the UI's gets past the Origin check. It is on the page's
 * wire, the person's, as the deployment's identity providers name them
 * (`auth.ts`). A deployment that names no provider is the server's
 * owner's alone, so its page is the owner; one that names any is
 * reached by several people, so a page none of them names is nobody's, on a
 * program's wire. A provider that refuses a request refuses it on every
 * path and wire, a page's files and the capture wire included. Any other
 * request is a local program's, an agent's, made for the person a provider
 * names behind it, or for nobody. A local program may send the UI's Origin
 * too, and
 * then passes as the page: kb's actors are a record of who made a call, not
 * a security boundary, which is who can reach the server at all (the
 * machine's accounts, a tailnet's grants; DESIGN.md → Surfaces → Who the
 * person is). The same holds on every deployment, a TCP port, a proxy or a
 * socket.
 */
import {
  PAGE_WIRE,
  type CallerKind,
  type Identification,
  type Person,
  type SurfaceWire,
  type UiListener,
} from "@kb/contracts";

/**
 * HTTP's wire for a local program: a request that carries no Origin (the
 * CLI's relay, curl, another app). Its calls are an agent's, and it cannot
 * say a person approved one. The page's requests are the page's wire
 * (`PAGE_WIRE`).
 */
export const HTTP_WIRE: SurfaceWire = { carriesApproval: false, actor: "agent", caller: "program" };

/** Where the server listens, and where the browser loads the UI from. */
export interface GuardSite {
  /** Where the server listens. */
  readonly at: UiListener;
  /**
   * The port the UI page is served from, when another server serves it (the
   * Vite dev server's). Default: the TCP listener's own.
   */
  readonly uiPort?: number;
  /**
   * Every browser origin a reverse proxy serves this UI at: the public
   * origin and its aliases (`UiServerOptions`). Which one is canonical is
   * not the guard's business; each is admitted alike. Default: none.
   */
  readonly proxyOrigins?: readonly string[];
  /** Who a request is, by every identity provider the server holds (`identifyBy`). */
  readonly identify: (req: Request) => Identification;
  /**
   * Who the page is when no provider names them: the server's owner
   * (`serverOwner`) while the deployment names no provider, else nobody.
   */
  readonly owner: () => Person | null;
  /** This listener admits only the capture wire. */
  readonly captureOnly?: boolean;
}

/**
 * Who a request the guard lets through comes from: the page (`person`), a
 * local program (`program`), a paired capture device (`capture-device`), or an
 * unpaired capture client (`capture-pairing`), together with its wire, and
 * the person a provider names behind it. The wire is the surface's; the
 * person is the request's, and every call it makes is made for them
 * (`onWire`).
 */
export interface Caller {
  readonly kind: CallerKind;
  readonly wire: SurfaceWire;
  readonly person: Person | null;
  readonly capture?: { readonly token: string | undefined };
}

/** A local program's request: nobody's, on HTTP's wire. */
export const PROGRAM: Caller = { kind: "program", wire: HTTP_WIRE, person: null };

/** What the guard makes of a request: refused, or let through from its caller. */
type Admission = { readonly refused: Response } | { readonly caller: Caller };

export interface RequestGuard {
  readonly admit: (req: Request, url: URL) => Admission;
}

const LOOPBACK_NAMES = ["127.0.0.1", "localhost"];

function refusal(status: number, message: string): Response {
  return Response.json({ status: "failed", id: "unknown", code: "forbidden", message }, { status });
}

function isJson(contentType: string | null): boolean {
  const media = contentType?.split(";")[0]?.trim().toLowerCase();
  return media === "application/json";
}

/**
 * The origins a browser may load the UI from, and the hosts a request may
 * name, as `requestGuard` admits them. A TCP listener answers to each name
 * it is reached by, on its own port and the UI's, and a page loaded from
 * any of them is the UI's. A socket is reached through its proxy alone,
 * which names it `localhost` (`tailscale serve` rewrites `Host` so for a
 * `unix:` target), and its page is the proxy's public origin. Each origin a
 * proxy serves the UI at is the UI's too, and its host is a host.
 */
function addressesOf(site: GuardSite): { origins: Set<string>; hosts: Set<string> } {
  const { at } = site;
  const own =
    at.kind === "tcp"
      ? {
          origins: [...new Set([...LOOPBACK_NAMES, at.hostname])].flatMap((name) =>
            [at.port, site.uiPort ?? at.port].map((port) => `http://${name}:${port}`),
          ),
          hosts: [],
        }
      : { origins: [at.origin], hosts: ["localhost"] };
  const origins = new Set([
    ...own.origins,
    ...(site.proxyOrigins ?? []).map((origin) => new URL(origin).origin),
  ]);
  const hosts = new Set([...own.hosts, ...[...origins].map((origin) => new URL(origin).host)]);
  return { origins, hosts };
}

/**
 * Who an admitted request is from: a local program's, without an Origin,
 * made for the person a provider names behind it or for nobody; else the
 * page's, the person's, or the owner's when no provider is loaded to name
 * them, and nobody's otherwise, on a program's wire.
 */
function callerOf(person: Person | null, origin: string | null, owner: GuardSite["owner"]): Caller {
  if (origin === null) return { ...PROGRAM, person };
  const named = person ?? owner();
  return named === null ? PROGRAM : { kind: "person", wire: PAGE_WIRE, person: named };
}

function captureAdmission(authorization: string, origin: string | null): Admission {
  if (origin !== null) {
    return { refused: refusal(403, "the capture wire takes no browser Origin") };
  }
  const token = /^Bearer (kbcap_[a-f0-9]{64})$/i.exec(authorization)?.[1];
  if (authorization !== "" && token === undefined) {
    return { refused: refusal(403, "capture device credential is invalid") };
  }
  const kind: CallerKind = token === undefined ? "capture-pairing" : "capture-device";
  return { caller: { ...PROGRAM, kind, wire: { ...HTTP_WIRE, caller: kind }, capture: { token } } };
}

export function requestGuard(site: GuardSite): RequestGuard {
  const { origins, hosts } = addressesOf(site);
  const refused = (status: number, message: string): Admission => ({
    refused: refusal(status, message),
  });
  return {
    admit: (req, url) => {
      const authorization = req.headers.get("authorization") ?? "";
      const captureWire = site.captureOnly === true || /^Bearer\s+kbcap_/i.test(authorization);
      if (captureWire && (req.method !== "POST" || url.pathname !== "/api/action")) {
        return refused(403, "this listener or credential only admits capture actions");
      }
      // A person the deployment's providers refuse is refused everywhere: a
      // page's files and uploads, and the capture wire, as much as the API.
      const identified = site.identify(req);
      if ("refused" in identified) return refused(403, identified.refused);
      if (url.pathname !== "/ws" && !url.pathname.startsWith("/api/")) return { caller: PROGRAM };
      const host = req.headers.get("host");
      if (host === null || !hosts.has(host)) {
        return refused(403, `host ${host ?? "(none)"} is not this kb ui`);
      }
      const origin = req.headers.get("origin");
      if (origin !== null && !origins.has(origin)) {
        return refused(403, `origin ${origin} is not this kb ui`);
      }
      if (
        ["/api/action", "/api/client-failure"].includes(url.pathname) &&
        req.method === "POST" &&
        !isJson(req.headers.get("content-type"))
      ) {
        return refused(415, `POST ${url.pathname} takes application/json`);
      }
      if (captureWire) return captureAdmission(authorization, origin);
      return { caller: callerOf(identified.person, origin, site.owner) };
    },
  };
}
