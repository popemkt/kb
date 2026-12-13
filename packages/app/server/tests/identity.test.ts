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

  test("is null for a word that is not UTF-8", () => {
    expect(decodeHeaderValue("=?utf-8?q?=FF?=")).toBeNull();
    expect(decodeHeaderValue("=?iso-8859-1?q?caf=E9?=")).toBeNull();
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

  test("the first provider that answers decides, a refusal as much as a person", () => {
    expect(identifyBy([passing, person("a", "Ana"), person("b", "Bo")], request({}))).toEqual({
      person: { name: "Ana", id: "a:Ana", provider: "a" },
    });
    expect(identifyBy([passing, refusing, person("a", "Ana")], request({}))).toEqual({
      refused: "no",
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
