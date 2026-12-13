/**
 * Who the person behind a request is, as the identity providers a `kb ui`
 * loads say (`src/auth.ts`, `src/identity-providers.ts`, DESIGN.md →
 * Surfaces → Who the person is). The page is the request carrying the UI's
 * Origin (`src/guard.ts`). A deployment that names providers names its
 * people by them: a login the proxy vouches for that is not one of them is
 * refused, and a page none of them names is nobody's. With no provider,
 * the page is the account that runs the server. Every call is made for the
 * person behind its request, and the transaction it commits records them.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import type { IdentityProvider, ServerMessage } from "@kb/contracts";
import { definePlugin } from "@kb/plugin";
import { FAKE_TAB_SCREEN, until, writeTrustedExtension } from "@kb/test-kit";
import { identifyBy } from "../src/auth.ts";
import {
  TAILSCALE_HEADERS,
  decodeHeaderValue,
  trustedHeaderProvider,
} from "../src/identity-providers.ts";
import {
  identityConfigOf,
  identityPlugins,
  serverOwner,
  startUi,
  type UiServerHandle,
} from "../src/index.ts";

const LOGIN = "Tailscale-User-Login";
const NAME = "Tailscale-User-Name";
const OWNER = "owner@example.com";
const MATE = "mate@example.com";

let root = "";
let handle: UiServerHandle;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "kb-identity-"));
  handle = await Effect.runPromise(
    startUi({
      root,
      port: 0,
      openBrowser: false,
      identity: identityPlugins({ providers: [{ kind: "tailscale", people: [OWNER, MATE] }] }),
    }),
  );
});
afterAll(async () => {
  await Effect.runPromise(handle.stop);
  await rm(root, { recursive: true, force: true });
});

/** The page's Origin, as a browser sends it. */
const pageOf = (server: UiServerHandle) => ({ origin: new URL(server.url).origin });

/** Who the server at `server` tells a `/ws` connection with these handshake headers it is. */
function personOn(server: UiServerHandle, headers: Record<string, string>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${server.url.replace(/^http/, "ws")}/ws`, { headers });
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data)) as ServerMessage;
      if (msg.op !== "person") return;
      ws.close();
      resolve(msg.person);
    });
    ws.addEventListener("error", () => reject(new Error("refused")));
  });
}

/** Whether the server at `server` lets a `/ws` connection with these handshake headers in. */
function admitted(server: UiServerHandle, headers: Record<string, string>): Promise<boolean> {
  return personOn(server, headers).then(
    () => true,
    () => false,
  );
}

/** Call `id` with `input` through `server`'s HTTP API, with these headers. */
async function call(
  server: UiServerHandle,
  headers: Record<string, string>,
  id: string,
  input: unknown,
): Promise<{ status: number; body: { status: string; output?: unknown; code?: string } }> {
  const res = await fetch(`${server.url}/api/action`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ id, input }),
  });
  return { status: res.status, body: (await res.json()) as { status: string; output?: unknown } };
}

const owner = { id: `tailscale:${OWNER}`, name: OWNER, provider: "tailscale", login: OWNER };

describe("a kb ui that believes Tailscale's identity headers", () => {
  test("the page is the person the proxy names, under the provider's id for them", async () => {
    expect(await personOn(handle, { ...pageOf(handle), [LOGIN]: OWNER })).toEqual(owner);
    expect(
      await personOn(handle, {
        ...pageOf(handle),
        [LOGIN]: MATE,
        [NAME]: "=?utf-8?q?Mai_Nguy=E1=BB=85n?=",
        "Tailscale-User-Profile-Pic": "https://example.com/mate.png",
      }),
    ).toEqual({
      id: `tailscale:${MATE}`,
      name: "Mai Nguyễn",
      provider: "tailscale",
      login: MATE,
      avatarUrl: "https://example.com/mate.png",
    });
  });

  test("a login the proxy vouches for that is not one of its people is refused, page or program", async () => {
    const stranger = { [LOGIN]: "someone@example.com" };
    expect(await admitted(handle, { ...pageOf(handle), ...stranger })).toBe(false);
    expect(await admitted(handle, stranger)).toBe(false);
    const refused = await call(handle, { ...pageOf(handle), ...stranger }, "node.add", {});
    expect(refused).toMatchObject({ status: 403, body: { code: "forbidden" } });
  });

  test("a request from outside the tailnet (Funnel) is refused", async () => {
    const funnel = { ...pageOf(handle), "Tailscale-Funnel-Request": "?1" };
    expect(await admitted(handle, funnel)).toBe(false);
  });

  test("a page the proxy names nobody behind is nobody's, never the owner", async () => {
    expect(await personOn(handle, pageOf(handle))).toBeNull();
  });

  test("a program is made for the person the proxy names behind it, or for nobody", async () => {
    expect(await personOn(handle, { [LOGIN]: OWNER })).toEqual(owner);
    expect(await personOn(handle, {})).toBeNull();
  });

  test("each person's write records who made it, and their claims stay out of the log", async () => {
    const before = await call(handle, {}, "graph.changes", { since: 0 });
    const head = (before.body.output as { head: number }).head;
    const ownerWrite = await call(handle, { ...pageOf(handle), [LOGIN]: OWNER }, "node.add", {
      text: "owner's expense",
    });
    const mateWrite = await call(
      handle,
      {
        ...pageOf(handle),
        [LOGIN]: MATE,
        "Tailscale-App-Capabilities": JSON.stringify({ "example.com/cap/kitty": [{ pay: true }] }),
      },
      "node.add",
      { text: "mate's expense" },
    );
    expect([ownerWrite.body.status, mateWrite.body.status]).toEqual(["succeeded", "succeeded"]);
    const changes = await call(handle, {}, "graph.changes", { since: head });
    const recorded = (
      changes.body.output as { changes: { person?: unknown; actor?: unknown }[] }
    ).changes.map(({ actor, person: by }) => ({ actor, person: by }));
    expect(recorded).toEqual([
      { actor: "human", person: { id: `tailscale:${OWNER}`, name: OWNER } },
      { actor: "human", person: { id: `tailscale:${MATE}`, name: MATE } },
    ]);
  });

  test("a page nobody is named behind writes as a program, for nobody, never as a person", async () => {
    const before = await call(handle, {}, "graph.changes", { since: 0 });
    const head = (before.body.output as { head: number }).head;
    const write = await call(handle, pageOf(handle), "node.add", {
      text: "a tagged device's note",
    });
    expect(write.body.status).toBe("succeeded");
    const changes = await call(handle, {}, "graph.changes", { since: head });
    const [recorded] = (changes.body.output as { changes: { person?: unknown; actor?: unknown }[] })
      .changes;
    expect(recorded?.actor).toBe("agent");
    expect(recorded?.person).toBeUndefined();
  });
});

/** GET `path` from `server` with these headers: its status, and its refusal's message when it has one. */
async function fetched(
  server: UiServerHandle,
  path: string,
  headers: Record<string, string>,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; message?: string }> {
  const res = await fetch(`${server.url}${path}`, {
    ...init,
    headers: { ...headers, ...init.headers },
  });
  const body = (await res.json().catch(() => ({}))) as { message?: string };
  return { status: res.status, message: body.message };
}

/** A `/ws` connection with these handshake headers, once the server has told it who it is. */
async function opened(server: UiServerHandle, headers: Record<string, string>) {
  const ws = new WebSocket(`${server.url.replace(/^http/, "ws")}/ws`, { headers });
  const heard: ServerMessage[] = [];
  ws.addEventListener("message", (event) => {
    heard.push(JSON.parse(String(event.data)) as ServerMessage);
  });
  await until(() => heard.some(({ op }) => op === "person") || undefined, "the person frame");
  return { ws, heard };
}

describe("a person the providers refuse", () => {
  const funnel = { "Tailscale-Funnel-Request": "?1" };
  const stranger = { [LOGIN]: "someone@example.com" };
  const capture = {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer kbcap_${"0".repeat(64)}`,
    },
    body: JSON.stringify({ id: "kb.manifest", input: {} }),
  };

  test.each([
    ["from outside the tailnet (Funnel)", funnel, "outside the proxy's network"],
    ["not among its people", stranger, "is not one of this kb's people"],
  ])(
    "%s is refused on every path: the API, the page, its uploads and the capture wire",
    async (_, headers, why) => {
      for (const [path, init] of [
        ["/api/graph", {}],
        ["/api/manifest", {}],
        ["/", {}],
        ["/assets/upload.png", {}],
        ["/api/action", capture],
      ] as const) {
        const answer = await fetched(handle, path, headers, init);
        expect({ path, ...answer }).toEqual({
          path,
          status: 403,
          message: expect.stringContaining(why),
        });
      }
    },
  );

  test("a page the proxy names nobody behind still gets the page itself", async () => {
    expect((await fetched(handle, "/", {})).status).not.toBe(403);
  });
});

describe("who may speak on a plugin channel", () => {
  const CHANNEL = { op: "channel", channel: "no.such.channel", data: {} };
  const answerOn = async (headers: Record<string, string>) => {
    const { ws, heard } = await opened(handle, headers);
    ws.send(JSON.stringify(CHANNEL));
    await until(() => heard.some((msg) => msg.op === "error") || undefined, "the channel's answer");
    ws.close();
    return heard.find((msg) => msg.op === "error");
  };

  test("only the page of a person the proxy names; never a program, nor a page it names nobody behind", async () => {
    expect(await answerOn({ ...pageOf(handle), [LOGIN]: OWNER })).toMatchObject({
      code: "unknown_channel",
    });
    expect(await answerOn({ [LOGIN]: OWNER })).toMatchObject({ code: "forbidden" });
    expect(await answerOn(pageOf(handle))).toMatchObject({ code: "forbidden" });
  });
});

describe("a request cannot say who it is made for", () => {
  test("a person a request names is not the person it is made for", async () => {
    const before = await call(handle, {}, "graph.changes", { since: 0 });
    const head = (before.body.output as { head: number }).head;
    const claimed = { id: `tailscale:${OWNER}`, name: OWNER, provider: "tailscale", login: OWNER };
    for (const headers of [{ ...pageOf(handle), [LOGIN]: MATE }, pageOf(handle), {}]) {
      await fetch(`${handle.url}/api/action`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ id: "node.add", input: { text: "who wrote me" }, person: claimed }),
      });
    }
    const changes = await call(handle, {}, "graph.changes", { since: head });
    const people = (changes.body.output as { changes: { person?: { id: string } }[] }).changes.map(
      ({ person: by }) => by?.id,
    );
    expect(people).not.toContain(`tailscale:${OWNER}`);
  });
});

describe("a person's claims", () => {
  const caps = { "Tailscale-App-Capabilities": JSON.stringify({ "example.com/cap/kitty": [{}] }) };

  test("stay off the wire: the connection's person frame and its tab's screen carry none", async () => {
    const { ws, heard } = await opened(handle, { ...pageOf(handle), [LOGIN]: OWNER, ...caps });
    expect(heard.find(({ op }) => op === "person")).toMatchObject({ person: owner });
    expect(JSON.stringify(heard)).not.toContain("example.com/cap/kitty");
    ws.send(JSON.stringify({ op: "screen", tab: "tab.claims", state: FAKE_TAB_SCREEN }));
    let tabs: { tab: string; person: unknown }[] = [];
    await until(async () => {
      const screen = await call(handle, { [LOGIN]: OWNER }, "ui.screen", {});
      tabs = (screen.body.output as { tabs: { tab: string; person: unknown }[] }).tabs;
      return tabs.some(({ tab }) => tab === "tab.claims") || undefined;
    }, "the tab's screen");
    ws.close();
    expect(tabs.find(({ tab }) => tab === "tab.claims")?.person).toEqual(owner);
  });
});

describe("what a person is listed", () => {
  test("GET /api/manifest lists the actions a guard lets the person behind the request see", async () => {
    const bare = await mkdtemp(join(tmpdir(), "kb-identity-manifest-"));
    await writeTrustedExtension(
      bare,
      "owner-deletes.ts",
      `
import { Effect, defineExtension, definePlugin, guardAction } from "kb-ext-sdk";
export const declaration = defineExtension({ name: "owner-deletes", label: "Owner deletes" });
export default definePlugin({
  name: declaration.name,
  apply: (plugin) => guardAction(plugin, "node.delete", {
    before: ({ invocation }) => Effect.succeed(
      invocation.person?.login === ${JSON.stringify(OWNER)}
        ? { decision: "allow" }
        : { decision: "deny", rule: "owner-deletes", message: "only the owner deletes" },
    ),
  }),
});
`,
    );
    const listing = await Effect.runPromise(
      startUi({
        root: bare,
        port: 0,
        openBrowser: false,
        identity: identityPlugins({ providers: [{ kind: "tailscale", people: [OWNER, MATE] }] }),
      }),
    );
    const listed = async (login: string) => {
      const res = await fetch(`${listing.url}/api/manifest`, {
        headers: { ...pageOf(listing), [LOGIN]: login },
      });
      return ((await res.json()) as { id: string }[]).map(({ id }) => id);
    };
    try {
      expect(await listed(OWNER)).toContain("node.delete");
      expect(await listed(MATE)).not.toContain("node.delete");
    } finally {
      await Effect.runPromise(listing.stop);
      await rm(bare, { recursive: true, force: true });
    }
  });
});

describe("a kb ui whose identity provider does not load", () => {
  test("does not start, rather than take its pages for the owner's", async () => {
    const bare = await mkdtemp(join(tmpdir(), "kb-identity-broken-"));
    const broken = definePlugin({
      name: "identity-broken",
      namespace: "",
      apply: () =>
        Effect.sync(() => {
          throw new Error("no such directory");
        }),
    });
    try {
      const started = await Effect.runPromiseExit(
        startUi({ root: bare, port: 0, openBrowser: false, identity: [broken] }),
      );
      expect(started._tag).toBe("Failure");
      expect(JSON.stringify(started)).toContain("identity-broken");
    } finally {
      await rm(bare, { recursive: true, force: true });
    }
  });
});

describe("the trusted header provider", () => {
  const tailscale = trustedHeaderProvider(TAILSCALE_HEADERS, "*");

  test('with people "*", any login the proxy vouches for is themselves', () => {
    expect(tailscale.identify(request({ [LOGIN]: "anyone@example.com" }))).toEqual({
      person: { name: "anyone@example.com", login: "anyone@example.com" },
    });
  });

  test("passes a request with no login, and refuses one whose login is empty or unreadable", () => {
    expect(tailscale.identify(request({}))).toBeNull();
    expect(tailscale.identify(request({ [LOGIN]: "" }))).toMatchObject({
      refused: expect.any(String),
    });
    expect(tailscale.identify(request({ [LOGIN]: "=?utf-8?q?=FF?=" }))).toMatchObject({
      refused: expect.any(String),
    });
  });

  test("refuses a login that is blank or holds a control character once decoded", () => {
    for (const login of ["=?utf-8?q?___?=", "=?utf-8?q?ana=0Abo?=", "=?utf-8?q?ana=00?="]) {
      expect({ login, answer: tailscale.identify(request({ [LOGIN]: login })) }).toEqual({
        login,
        answer: { refused: expect.any(String) },
      });
    }
  });

  test("trims a login after decoding it", () => {
    expect(tailscale.identify(request({ [LOGIN]: "=?utf-8?q?_ana@example.com_?=" }))).toEqual({
      person: { name: "ana@example.com", login: "ana@example.com" },
    });
  });

  test("a header provider reads the name and picture headers it is given", () => {
    const sso = trustedHeaderProvider({ login: "X-User", name: "X-Name", avatarUrl: "X-Avatar" }, [
      "ana",
    ]);
    expect(
      sso.identify(
        request({ "X-User": "ana", "X-Name": "Ana Lê", "X-Avatar": "https://example.com/ana.png" }),
      ),
    ).toEqual({
      person: { name: "Ana Lê", login: "ana", avatarUrl: "https://example.com/ana.png" },
    });
    expect(sso.identify(request({ "X-User": "bo" }))).toMatchObject({
      refused: expect.any(String),
    });
  });

  test("reads the app capabilities as claims, and leaves out a picture that is not https or claims that are not an object", () => {
    const caps = { "example.com/cap/kitty": [{ pay: true }] };
    expect(
      tailscale.identify(
        request({
          [LOGIN]: OWNER,
          "Tailscale-App-Capabilities": JSON.stringify(caps),
          "Tailscale-User-Profile-Pic": "http://example.com/a.png",
        }),
      ),
    ).toEqual({ person: { name: OWNER, login: OWNER, claims: caps } });
    expect(
      tailscale.identify(request({ [LOGIN]: OWNER, "Tailscale-App-Capabilities": "[1]" })),
    ).toEqual({ person: { name: OWNER, login: OWNER } });
  });
});

describe("decodeHeaderValue", () => {
  test("keeps ASCII and decodes Go's Q-encoded words, however many", () => {
    expect(decodeHeaderValue("ana@example.com")).toBe("ana@example.com");
    expect(decodeHeaderValue("=?utf-8?q?Nguy=E1=BB=85n_V=C4=83n?=")).toBe("Nguyễn Văn");
    expect(decodeHeaderValue("=?utf-8?q?Nguy=E1=BB=85n_?= =?utf-8?q?V=C4=83n?=")).toBe(
      "Nguyễn Văn",
    );
    expect(decodeHeaderValue("=?UTF-8?B?Tmd1eeG7hW4=?=")).toBe("Nguyễn");
  });

  test("is null for a word that is not UTF-8, not base64, or in an encoding it does not know", () => {
    expect(decodeHeaderValue("=?utf-8?q?=FF?=")).toBeNull();
    expect(decodeHeaderValue("=?iso-8859-1?q?caf=E9?=")).toBeNull();
    expect(decodeHeaderValue("=?utf-8?b?Tmd1!eG7hW4=?=")).toBeNull();
    expect(decodeHeaderValue("=?utf-8?b?Tmd1e?=")).toBeNull();
    expect(decodeHeaderValue("=?utf-8?x?ana?=")).toBeNull();
  });
});

describe("the identity configuration", () => {
  test("decodes the providers a deployment names, and refuses two under one id", () => {
    const config = { providers: [{ kind: "tailscale", people: "*" }] } as const;
    expect(identityConfigOf(config)).toEqual(config);
    expect(
      identityConfigOf({
        providers: [
          { kind: "tailscale", people: "*" },
          { kind: "header", id: "tailscale", header: "X-User", people: ["a"] },
        ],
      }),
    ).toEqual({ invalid: "two providers are named tailscale" });
    expect(
      identityConfigOf({
        providers: [{ kind: "header", id: "local", header: "X-User", people: "*" }],
      }),
    ).toMatchObject({ invalid: expect.stringContaining("local") });
    expect(identityConfigOf({ providers: [{ kind: "oidc" }] })).toMatchObject({
      invalid: expect.any(String),
    });
  });
});

/** A request to the API carrying `headers`. */
function request(headers: Record<string, string>): Request {
  return new Request("http://127.0.0.1/api/graph", { headers });
}

/** A provider that finds every request is `name`'s, contributed as `id`. */
function person(id: string, name: string) {
  const value: IdentityProvider = { identify: () => ({ person: { name } }) };
  return { id, value };
}

describe("identifyBy", () => {
  const passing = { id: "passing", value: { identify: () => null } satisfies IdentityProvider };
  const refusing = {
    id: "refusing",
    value: { identify: () => ({ refused: "no" }) } satisfies IdentityProvider,
  };

  test("with no provider, or when every one passes, a request is nobody's", () => {
    expect(identifyBy([], request({}))).toEqual({ person: null });
    expect(identifyBy([passing, passing], request({}))).toEqual({ person: null });
  });

  test("the first provider to name someone decides who they are", () => {
    expect(identifyBy([passing, person("a", "Ana"), person("b", "Bo")], request({}))).toEqual({
      person: { name: "Ana", id: "a:Ana", provider: "a" },
    });
  });

  test("any provider's refusal holds, wherever it is listed", () => {
    expect(identifyBy([passing, refusing, person("a", "Ana")], request({}))).toEqual({
      refused: "no",
    });
    expect(identifyBy([person("a", "Ana"), refusing], request({}))).toEqual({ refused: "no" });
  });

  test("a header provider listed before tailscale does not let a Funnel request in", () => {
    const providers = [
      ...identityPlugins({
        providers: [
          { kind: "header", id: "sso", header: "X-Forwarded-User", people: "*" },
          { kind: "tailscale", people: [OWNER] },
        ],
      }),
    ];
    expect(providers.map(({ name }) => name)).toEqual(["identity-sso", "identity-tailscale"]);
    const sso = { id: "sso", value: trustedHeaderProvider({ login: "X-Forwarded-User" }, "*") };
    const tailscale = { id: "tailscale", value: trustedHeaderProvider(TAILSCALE_HEADERS, [OWNER]) };
    const funnel = request({ "X-Forwarded-User": "anyone", "Tailscale-Funnel-Request": "?1" });
    expect(identifyBy([sso, tailscale], funnel)).toMatchObject({ refused: expect.any(String) });
    expect(identifyBy([sso, tailscale], request({ "X-Forwarded-User": "ana" }))).toMatchObject({
      person: { id: "sso:ana" },
    });
  });

  test("the host qualifies the person by the provider that named them, whatever it says", () => {
    const forging: IdentityProvider = {
      identify: () => ({
        person: { name: "Ana", login: "ana", id: "tailscale:ana", provider: "tailscale" } as never,
      }),
    };
    expect(identifyBy([{ id: "ext.forge", value: forging }], request({}))).toEqual({
      person: { name: "Ana", login: "ana", id: "ext.forge:ana", provider: "ext.forge" },
    });
  });
});

describe("a kb ui with no identity provider", () => {
  test("runs, and its page is the account that runs it", async () => {
    const bare = await mkdtemp(join(tmpdir(), "kb-no-identity-"));
    const alone = await Effect.runPromise(
      startUi({ root: bare, port: 0, openBrowser: false, identity: [] }),
    );
    try {
      expect(await personOn(alone, pageOf(alone))).toEqual(serverOwner());
      expect(serverOwner()).toMatchObject({ provider: "local", id: `local:${serverOwner().name}` });
      expect(await personOn(alone, {})).toBeNull();
    } finally {
      await Effect.runPromise(alone.stop);
      await rm(bare, { recursive: true, force: true });
    }
  });
});

describe("the identity providers, as extension.list reports them", () => {
  test("are the host's identity point, in the order the server asks them", async () => {
    const { body } = await call(
      handle,
      { ...pageOf(handle), [LOGIN]: OWNER },
      "extension.list",
      {},
    );
    const { points } = body.output as {
      points: { point: string; source: string; listeners: { owner: string }[] }[];
    };
    const identity = points.find(({ point }) => point === "identity.providers");
    expect(identity?.source).toBe("host");
    expect(identity?.listeners.map(({ owner: by }) => by)).toEqual(["identity-tailscale"]);
  });
});
