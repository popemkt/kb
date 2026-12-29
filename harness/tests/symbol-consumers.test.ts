import { readFileSync } from "node:fs";
import { BASELINE_PATH, baselineAtRatchetBase, type BaselineLanes } from "../src/snapshot.ts";
import { ratchetMismatches, ratchetRises } from "../src/ratchet.ts";
import { afterAll, expect, test } from "bun:test";
import {
  collectSingleFamily,
  restrictedSymbolViolations,
  symbolConsumers,
} from "../src/symbol-consumers.ts";
import {
  fixtureWorkspace,
  removeFixtureWorkspaces,
  type FixturePackage,
} from "./fixture-workspace.ts";

afterAll(removeFixtureWorkspaces);
const core: FixturePackage = {
  dir: "domain/core",
  name: "@kb/core",
  scope: "shared",
  files: {
    "src/index.ts": 'export { x as publicX } from "./x.ts"; export type { T } from "./x.ts";',
    "src/x.ts": "export const x = 1; export type T = string;",
  },
};
const user = (name: string, source: string, family = "one"): FixturePackage => ({
  dir: `extension/${name}`,
  name: `@kb/${name}`,
  scope: "shared",
  tags: [`family:${family}`],
  files: { "src/index.ts": source },
});

test("barrel aliases and type imports reach the declaring file; tests are not consumers", () => {
  const root = fixtureWorkspace([
    core,
    user("a", 'import { publicX as local } from "@kb/core"; import type { T } from "@kb/core";'),
    {
      ...user("b", ""),
      files: { "src/index.ts": "", "src/x.test.ts": 'import {publicX} from "@kb/core";' },
    },
  ]);
  expect(collectSingleFamily(root)).toEqual({ "domain/core/src/x.ts": 1 });
  const symbols = symbolConsumers(root);
  expect(symbols.find((symbol) => symbol.name === "x")?.importers).toEqual(
    new Set(["extension/a/src/index.ts"]),
  );
  expect(symbols.find((symbol) => symbol.name === "T")?.importers).toEqual(
    new Set(["extension/a/src/index.ts"]),
  );
});

test("another family or an internal production consumer makes a file shared", () => {
  expect(
    collectSingleFamily(
      fixtureWorkspace([
        core,
        user("a", 'import {publicX} from "@kb/core";'),
        user("b", 'import {publicX} from "@kb/core";', "two"),
      ]),
    ),
  ).toEqual({});
  expect(
    collectSingleFamily(
      fixtureWorkspace([
        { ...core, files: { ...core.files, "src/use.ts": 'import {x} from "./x.ts";' } },
        user("a", 'import {publicX} from "@kb/core";'),
      ]),
    ),
  ).toEqual({});
});

test("namespaces and dynamic imports conservatively consume all exposed names", () => {
  for (const source of ['import * as core from "@kb/core";', 'const core = import("@kb/core");']) {
    const root = fixtureWorkspace([core, user("a", source)]);
    const symbols = symbolConsumers(root).filter((symbol) => symbol.owner === "@kb/core");
    expect(symbols.every((symbol) => symbol.importers.has("extension/a/src/index.ts"))).toBe(true);
  }
});

test("an imported local name re-exported by a barrel resolves to its original declaration", () => {
  const root = fixtureWorkspace([
    {
      ...core,
      files: {
        ...core.files,
        "src/index.ts": 'import {x as local} from "./x.ts"; export {local as publicX};',
      },
    },
    user("a", 'import {publicX} from "@kb/core";'),
  ]);
  expect(symbolConsumers(root).find((symbol) => symbol.name === "x")?.importers).toContain(
    "extension/a/src/index.ts",
  );
});

test("single-family lane matches production imports and cannot grow against its base", () => {
  const ledger = (JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as BaselineLanes).lanes;
  const current = collectSingleFamily();
  const base = baselineAtRatchetBase();
  expect(base.ok, base.ok ? "" : base.reason).toBe(true);
  if (!base.ok) return;
  const previous = base.lanes["single-family"];
  const problems = ratchetMismatches(ledger["single-family"], current, "single-family");
  if (previous !== undefined) problems.push(...ratchetRises(previous, current, "single-family"));
  expect(problems, problems.join("\n")).toEqual([]);
});

test("host-only restricted symbols may be imported only by their allowed packages", () => {
  const hostCore: FixturePackage = {
    dir: "application/ops",
    name: "@kb/ops",
    scope: "shared",
    files: {
      "src/index.ts": 'export { secretHook } from "./hook.ts";',
      "src/hook.ts": "export const secretHook = () => {};",
    },
  };
  const runtimePkg: FixturePackage = {
    dir: "app/runtime",
    name: "@kb/runtime",
    scope: "backend",
    files: {
      "src/index.ts": 'import { secretHook } from "@kb/ops"; export const ok = secretHook;',
    },
  };
  const otherPkg: FixturePackage = {
    dir: "app/other",
    name: "@kb/other",
    scope: "backend",
    files: {
      "src/index.ts": 'import { secretHook } from "@kb/ops"; export const bad = secretHook;',
    },
  };
  const root = fixtureWorkspace([hostCore, runtimePkg, otherPkg]);
  expect(restrictedSymbolViolations(root, { "@kb/ops": { secretHook: ["@kb/runtime"] } })).toEqual([
    "app/other/src/index.ts (@kb/other) imports restricted @kb/ops:secretHook (allowed: @kb/runtime)",
  ]);

  // File-level restriction catches aliased imports from both other packages and the same package.
  const opsWithInternal: FixturePackage = {
    dir: "application/ops",
    name: "@kb/ops",
    scope: "shared",
    files: {
      "src/index.ts": 'export { persistPlannedEffect } from "./session.ts";',
      "src/session.ts": "export const persistPlannedEffect = () => {};",
      "src/allowed.ts":
        'import { persistPlannedEffect } from "./session.ts"; export const ok = persistPlannedEffect;',
      "src/raw-probe-alias.ts":
        'import { persistPlannedEffect as write } from "./session.ts"; export const bad = write;',
    },
  };
  const externalAlias: FixturePackage = {
    dir: "app/rogue",
    name: "@kb/rogue",
    scope: "backend",
    files: {
      "src/index.ts":
        'import { persistPlannedEffect as write } from "@kb/ops"; export const bad = write;',
    },
  };
  const aliasRoot = fixtureWorkspace([opsWithInternal, externalAlias]);
  expect(
    restrictedSymbolViolations(aliasRoot, {
      "@kb/ops": { persistPlannedEffect: ["application/ops/src/allowed.ts"] },
    }),
  ).toEqual([
    "app/rogue/src/index.ts (@kb/rogue) imports restricted @kb/ops:persistPlannedEffect (allowed: application/ops/src/allowed.ts)",
    "application/ops/src/raw-probe-alias.ts (@kb/ops) imports restricted @kb/ops:persistPlannedEffect (allowed: application/ops/src/allowed.ts)",
  ]);

  const live = restrictedSymbolViolations();
  expect(live, live.join("\n")).toEqual([]);
});

test("raw storage-method uses stay within their file allowlist", () => {
  const ops: FixturePackage = {
    dir: "application/ops",
    name: "@kb/ops",
    scope: "shared",
    files: {
      "src/index.ts": "",
      "src/allowed.ts":
        'export const allowed = (store: any) => { store.commitEffect(); store["fillEffect"](); const { removeEffect } = store; return removeEffect; };',
      "src/commit-probe.ts": "export const bad = (store: any) => store.commitEffect();",
      "src/computed-probe.ts": 'export const bad = (store: any) => store["fillEffect"]();',
      "src/binding-probe.ts":
        "export const bad = (store: any) => { const { removeEffect: rm } = store; return rm; };",
      "src/extra-probe.ts": "export const bad = (store: any) => store.writeEffect();",
      "src/no-use.ts": '// store.commitEffect()\nexport const text = "store[\\"fillEffect\\"]()";',
    },
  };
  const root = fixtureWorkspace([ops]);
  const allowed = "application/ops/src/allowed.ts";
  expect(
    restrictedSymbolViolations(root, {
      "@kb/contracts": {
        commitEffect: [allowed],
        fillEffect: [allowed],
        removeEffect: [allowed],
        writeEffect: [allowed],
      },
    }),
  ).toEqual([
    `application/ops/src/binding-probe.ts (@kb/ops) uses restricted @kb/contracts:removeEffect (allowed: ${allowed})`,
    `application/ops/src/commit-probe.ts (@kb/ops) uses restricted @kb/contracts:commitEffect (allowed: ${allowed})`,
    `application/ops/src/computed-probe.ts (@kb/ops) uses restricted @kb/contracts:fillEffect (allowed: ${allowed})`,
    `application/ops/src/extra-probe.ts (@kb/ops) uses restricted @kb/contracts:writeEffect (allowed: ${allowed})`,
  ]);
});
