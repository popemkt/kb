import { expect, test } from "bun:test";
import { lazyDepths, lazyFenceBreaches } from "../src/import-closure.ts";
import { readFileSync } from "node:fs";
import { budgetExceeded, currentLedger } from "../src/budgets.ts";
import { CLI_LAUNCHER, LAZY_FENCES } from "../src/constraints.ts";
import { ratchetMismatches, ratchetRises } from "../src/ratchet.ts";
import { BASELINE_PATH, baselineAtRatchetBase, type BaselineLanes } from "../src/snapshot.ts";
import {
  collectCliFence,
  collectStaticClosure,
  collectStaticInputs,
  staticOutputClosure,
  staticOutputInputs,
} from "../src/cli-closure.ts";

const fence = {
  entry: "entry.ts",
  forbidden: /^host(?:\/|$)/,
  depth: 1,
  boundary: "dependency",
} as const;

test("dependency fences accept dynamic loads, ignore erased imports and reject an eager bypass", () => {
  const sites = [
    { file: "entry.ts", specifier: "./a", kind: "eager", target: "a.ts" },
    { file: "a.ts", specifier: "host", kind: "lazy", target: undefined },
    { file: "entry.ts", specifier: "host/types", kind: "type", target: undefined },
  ] as const;
  expect(lazyFenceBreaches(sites, fence)).toEqual([]);
  expect(
    lazyFenceBreaches(
      [...sites, { file: "a.ts", specifier: "host", kind: "eager", target: undefined }],
      fence,
    ),
  ).toEqual(["entry.ts -> a.ts -> host"]);
  expect(
    lazyDepths(
      [...sites, { file: "a.ts", specifier: "./entry", kind: "eager", target: "entry.ts" }],
      "entry.ts",
    ).size,
  ).toBe(2);
});

test("a relative import cannot bypass a forbidden target", () => {
  expect(
    lazyFenceBreaches(
      [{ file: "entry.ts", specifier: "../host", kind: "eager", target: "host/index.ts" }],
      fence,
    ),
  ).toEqual(["entry.ts -> ../host"]);
});

test("static emitted closure follows shared chunks once and excludes dynamic chunks", () => {
  const outputs = {
    "./entry.js": {
      entryPoint: "entry.ts",
      bytes: 10,
      inputs: { a: {} },
      imports: [
        { path: "./shared.js", kind: "import-statement" },
        { path: "./lazy.js", kind: "dynamic-import" },
      ],
    },
    "./shared.js": {
      bytes: 20,
      inputs: { b: {}, a: {} },
      imports: [{ path: "./entry.js", kind: "import-statement" }],
    },
    "./lazy.js": { bytes: 50, inputs: { c: {} }, imports: [] },
  };
  expect(staticOutputClosure(outputs, "entry.ts")).toEqual({ bytes: 30, modules: 2 });
  expect(staticOutputInputs(outputs, "entry.ts")).toEqual(["a", "b"]);
  expect(() => staticOutputClosure({}, "missing.ts")).toThrow("no entry");
});

test("CLI measurements match the ledger, fit budgets and retain the lazy fence", () => {
  const ledger = (JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as BaselineLanes).lanes;
  const base = baselineAtRatchetBase();
  expect(base.ok, base.ok ? "" : base.reason).toBe(true);
  if (!base.ok) return;
  const cliFence = collectCliFence();
  const problems = ratchetMismatches(ledger["lazy-fence"], cliFence, "lazy-fence");
  // Only the introducing commit may have a base without the lane.
  if (base.lanes["lazy-fence"] !== undefined)
    problems.push(...ratchetRises(base.lanes["lazy-fence"], cliFence, "lazy-fence"));
  problems.push(
    ...budgetExceeded(collectStaticClosure(LAZY_FENCES.cli.entry), currentLedger(), "cli-closure"),
  );
  expect(problems, problems.join("\n")).toEqual([]);
}, 30000);

test("what a direct save and query load fits the CLI closure budget", async () => {
  const { metafile } = await Bun.build({
    entrypoints: ["packages/app/runtime/tests/save-and-query.ts"],
    target: "bun",
    metafile: true,
  });
  if (!metafile) throw new Error("No save-and-query build manifest");
  // All modules Bun emitted, including dependencies. Bytes count only kb's code.
  const inputs = Object.values(metafile.outputs).flatMap((output) => Object.entries(output.inputs));
  const saveBytes = inputs.reduce(
    (sum, [file, part]) => sum + (file.startsWith("packages/") ? part.bytesInOutput : 0),
    0,
  );
  expect(saveBytes).toBeGreaterThan(0);
  expect(
    budgetExceeded({ saveModules: inputs.length, saveBytes }, currentLedger(), "cli-closure"),
  ).toEqual([]);
});

test("forbidden imports remain debt", () => {
  expect(ratchetRises({}, { "file imports forbidden engine": 1 }, "lazy-fence")).toHaveLength(1);
});

test("the launcher parses only the launch check, the version and its output's end before its import()", () => {
  expect(collectStaticInputs(CLI_LAUNCHER.entry)).toEqual([...CLI_LAUNCHER.eager]);
}, 30000);
