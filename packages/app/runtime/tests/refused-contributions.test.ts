/**
 * A repository extension whose contribution is not what its point takes is
 * refused as a unit, by its file and with what was wrong (DESIGN.md → Point
 * specifications), and kb and the extensions beside it go on. Each case is
 * written as the JavaScript a person runs, which no compiler read.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { EXTENSION_SDK, NO_SWITCHES, extensionContracts } from "@kb/contracts";
import { extensionModule, writeTrustedExtension } from "@kb/test-kit";
import { invoke } from "../src/invoke.ts";
import { bunFileSystemLayer } from "../src/platform.ts";
import { registryFor, resetRegistryCache } from "../src/registry.ts";
import { openKb } from "../src/session.ts";

const roots: string[] = [];
afterEach(async () => {
  resetRegistryCache();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const ANY_SCHEMA = "{ parse: (value) => value }";
const ACTION = `title: "Hi", description: "Says hi", mode: { kind: "read" }, inputSchema: ${ANY_SCHEMA}, outputSchema: ${ANY_SCHEMA}, handler: async () => ({ hi: true })`;

/** The module `bad`, whose plugin applies `apply`; `declares` is the rest of its declaration. */
const applying = (apply: string, declares = "") => `
import * as sdk from "kb-ext-sdk";
export const declaration = sdk.defineExtension({ name: "bad", label: "Bad", ${declares} });
export default sdk.definePlugin({ name: "bad", namespace: "ext.bad", apply: ${apply} });
`;
const contributing = (point: string, item: string) =>
  applying(`(ctx) => ctx.contribute(sdk.${point}, ${item})`);
const declaring = (part: string) =>
  applying("(ctx) => ctx.plugin(sdk.declarationPlugin(declaration))", part);
/** `hi` with `wrong` over it, through `provideAction`. */
const action = (wrong: string) =>
  contributing("ActionPoint", `sdk.provideAction({ id: "hi", ${ACTION}, ${wrong} })`);

const CASES: Readonly<Record<string, readonly [module: string, why: string]>> = {
  // Any point.
  "one with no value": [
    contributing("ActionPoint", `{ id: "hi", ${ACTION} }`),
    "kb.actions: contribution hi has no value; a contribution is { id, value }",
  ],
  "one with no id": [
    contributing("TemplatePoint", '{ value: () => "" }'),
    "kb.templates: a contribution needs an id",
  ],
  "nothing at all": [
    contributing("TemplatePoint", "undefined"),
    "kb.templates: a contribution is { id, value }",
  ],
  "aliases that are no list": [
    contributing("TemplatePoint", '{ id: "t", aliases: "u", value: () => "" }'),
    "kb.templates: contribution t: its aliases must be a list of ids",
  ],
  // Each point a repository extension has a key for, or its declaration reaches.
  "an action whose mode is a word": [
    action('mode: "read"'),
    "kb.actions: contribution hi: mode: Invalid input: expected object, received string",
  ],
  "an action with no input schema": [
    action("inputSchema: undefined"),
    "kb.actions: contribution hi: inputSchema: expected a schema: zod's, or any Standard Schema",
  ],
  "an action with nothing to run": [
    action("handler: undefined"),
    "kb.actions: contribution hi: expected an effect or a handler",
  ],
  "a batch of a word": [
    action('batchOf: "node.add"'),
    "kb.actions: contribution hi: batchOf: Invalid input: expected array, received string",
  ],
  "a template that is text": [
    contributing("TemplatePoint", '{ id: "t", value: "# hi" }'),
    "kb.templates: contribution t: expected a function",
  ],
  "a view's key where its view goes": [
    contributing("ViewKeyPoint", '{ id: "v", value: sdk.viewKey("bad.v", "V", sdk.NoParams) }'),
    "kb.views: contribution v: key: expected a view's key, which viewKey(…) makes",
  ],
  "a guard that names no calls": [
    contributing("ActionGuardPoint", '{ id: "g", value: { before: () => sdk.Effect.void } }'),
    "action/guard: contribution g: match: Invalid input: expected string, received undefined",
  ],
  "an interceptor that names no calls": [
    contributing("ActionInterceptorPoint", '{ id: "i", value: { input: () => sdk.Effect.void } }'),
    "action/intercept: contribution i: match: Invalid input: expected string, received undefined",
  ],
  "a channel that never drops": [
    contributing("ChannelPoint", '{ id: "c", value: { receive: () => sdk.Effect.void } }'),
    "kb.ui.channels: contribution c: drop: expected a function",
  ],
  "a reaction to a word": [
    contributing("TxAfterPoint", '{ id: "r", value: { match: { tagged: "x" }, react: () => {} } }'),
    "tx/after: contribution r: match.tagged: Invalid input: expected array, received string",
  ],
  "a declared context reference with no reading": [
    declaring('context: { "bad.item": { description: "the item" } }'),
    "kb.context: contribution bad.item: resolve: expected a function",
  ],
  "a declared migration with no script": [
    declaring('migrations: [{ id: "m", title: "Move" }]'),
    "kb.migrations: contribution bad.m: run: expected a function",
  ],
  "a declared migration whose check is a word": [
    declaring('migrations: [{ id: "m", title: "Move", run: () => {}, check: "ok" }]'),
    "kb.migrations: contribution bad.m: expected its check to be a function",
  ],
  // The plugin itself.
  "one that injects a service kb has no key for": [
    applying("() => sdk.Effect.void").replace("apply:", "inject: [sdk.NoSuchService], apply:"),
    "inject must be a list of keys",
  ],
  "an apply that forgot its return": [
    applying(`(ctx) => { ctx.contribute(sdk.TemplatePoint, { id: "t", value: () => "" }); }`),
    "apply must return an Effect, and returned undefined",
  ],
};

test("every point the extension module serves says what it takes", () => {
  const asked = new Set<unknown>(extensionContracts().map(({ point }) => point));
  const silent = Object.values(EXTENSION_SDK).flatMap((served) =>
    typeof served === "object" &&
    "kind" in served &&
    served.kind === "point" &&
    !asked.has(served) &&
    served.spec.contract === undefined
      ? [served.name]
      : [],
  );
  expect(silent).toEqual([]);
});

describe("an extension is refused by its file, and nothing else is, for", () => {
  test.each(Object.entries(CASES))("%s", async (_what, [module, why]) => {
    const root = await mkdtemp(join(tmpdir(), "kb-refused-"));
    roots.push(root);
    const file = await writeTrustedExtension(root, "bad.ts", module);
    await writeTrustedExtension(
      root,
      "good.ts",
      extensionModule("good", { actions: `[{ id: "hi", ${ACTION} }]` }),
    );

    const { failures } = await Effect.runPromise(
      registryFor(root, NO_SWITCHES).pipe(Effect.provide(bunFileSystemLayer)),
    );
    expect(failures).toEqual([{ file, error: expect.stringContaining(why) }]);

    const ctx = await openKb(root);
    // `kb.manifest` lists every action, so it is what one that is no action would break.
    for (const id of ["ext.good.hi", "kb.manifest"])
      expect(await invoke(ctx, { id, input: {} })).toMatchObject({ id, status: "succeeded" });
  });
});
