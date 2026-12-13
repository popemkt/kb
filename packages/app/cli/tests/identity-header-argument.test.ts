/**
 * `kb ui --identity-header <header>=<login>`: each one names the header a
 * trusted proxy names the person in and one login that is them; repeated,
 * they collect the logins under the one header, as the one `header`
 * provider of an identity configuration. `--identity-config` names a
 * configuration file instead; a provider that believes a proxy is believed
 * only on a socket.
 */
import { describe, expect, test } from "bun:test";
import { CommanderError } from "commander";
import { identityConfigOf, trustsProxy } from "@kb/server";
import {
  checkUiIdentity,
  checkUiListen,
  collectIdentity,
  identityConfigJson,
} from "../src/commands/ui-options.ts";

const unread = (path: string): string => {
  throw new Error(`read ${path}`);
};

describe("--identity-header", () => {
  test("collects the logins under the one header it names", () => {
    const first = collectIdentity("Tailscale-User-Login=a@github", undefined);
    expect(collectIdentity("tailscale-user-login=b@github", first)).toEqual({
      header: "Tailscale-User-Login",
      people: ["a@github", "b@github"],
    });
  });

  test.each(["no-login=", "=a@github", "Tailscale-User-Login", "Bad Header=a@github"])(
    "%s is a usage error",
    (value) => {
      expect(() => collectIdentity(value, undefined)).toThrow(CommanderError);
    },
  );

  test("two different headers are a usage error", () => {
    const first = collectIdentity("Tailscale-User-Login=a@github", undefined);
    expect(() => collectIdentity("X-Forwarded-User=a", first)).toThrow(CommanderError);
  });
});

describe("the identity configuration kb ui is given", () => {
  const header = { header: "Tailscale-User-Login", people: ["a@github"] };
  const file = JSON.stringify({ providers: [{ kind: "tailscale", people: "*" }] });

  test("--identity-header is the one header provider; --identity-config is the file's; neither names none", () => {
    expect(identityConfigJson({ identityHeader: header }, unread)).toEqual({
      providers: [{ kind: "header", header: "Tailscale-User-Login", people: ["a@github"] }],
    });
    expect(identityConfigJson({ identityConfig: "/etc/kb/identity.json" }, () => file)).toEqual(
      JSON.parse(file),
    );
    expect(identityConfigJson({}, unread)).toEqual({ providers: [] });
  });

  test("both at once, or a file that is not JSON, is a usage error", () => {
    expect(() =>
      identityConfigJson(
        { identityHeader: header, identityConfig: "/etc/kb/identity.json" },
        unread,
      ),
    ).toThrow(CommanderError);
    expect(() => identityConfigJson({ identityConfig: "/missing.json" }, unread)).toThrow(
      CommanderError,
    );
    expect(() => identityConfigJson({ identityConfig: "/bad.json" }, () => "{")).toThrow(
      CommanderError,
    );
  });

  test("a provider that believes a proxy is believed only on a socket", () => {
    const config = identityConfigOf(identityConfigJson({ identityHeader: header }, unread));
    if ("invalid" in config) throw new Error(config.invalid);
    expect(() => checkUiIdentity({}, trustsProxy(config))).toThrow(CommanderError);
    expect(() => checkUiIdentity({ socket: "/run/kb/kb.sock" }, trustsProxy(config))).not.toThrow();
    expect(() => checkUiIdentity({}, trustsProxy({ providers: [] }))).not.toThrow();
    const tailscale = identityConfigOf(
      identityConfigJson({ identityConfig: "/etc/kb/identity.json" }, () => file),
    );
    if ("invalid" in tailscale) throw new Error(tailscale.invalid);
    expect(() => checkUiIdentity({}, trustsProxy(tailscale))).toThrow(CommanderError);
    expect(() =>
      checkUiIdentity({ socket: "/run/kb/kb.sock" }, trustsProxy(tailscale)),
    ).not.toThrow();
  });
});

describe("where kb ui listens", () => {
  const origin = "https://kb.tailnet.ts.net";

  test("a TCP port, or a socket with its proxy's origin", () => {
    expect(() => checkUiListen({ port: 4321 })).not.toThrow();
    expect(() => checkUiListen({ socket: "/run/kb/kb.sock", publicOrigin: origin })).not.toThrow();
  });

  test.each([
    { socket: "/run/kb/kb.sock" },
    { socket: "/run/kb/kb.sock", publicOrigin: origin, port: 4321 },
    { socket: "/run/kb/kb.sock", publicOrigin: origin, dev: true },
    { socket: "/run/kb/kb.sock", publicOrigin: origin, devPort: 5173 },
  ])("%o is a usage error", (args) => {
    expect(() => checkUiListen(args)).toThrow(CommanderError);
  });
});
