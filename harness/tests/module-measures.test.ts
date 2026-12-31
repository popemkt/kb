import { budgetExceeded, currentLedger } from "../src/budgets.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { CORE_NAME_LAYERS } from "../src/constraints.ts";
import {
  collectModuleMeasures,
  exportedNames,
  familyHits,
  coreGrowth,
  reportCoreGrowth,
} from "../src/module-measures.ts";
import { ratchetMismatches, ratchetRises } from "../src/ratchet.ts";
import { BASELINE_PATH, baselineAtRatchetBase, type BaselineLanes } from "../src/snapshot.ts";

function familyNameHits(file: string, source: string, words: readonly string[]) {
  return familyHits(file, source, words, new Set())[file] ?? 0;
}

test("the growth warning counts production changes in core and kit independently", () => {
  const files = CORE_NAME_LAYERS.map((layer) => `packages/${layer}/pkg/src/file.ts`);
  const rows = [
    ...files.map((file) => "3\t1\t" + file),
    "1\t5\tpackages/domain/model/src/old.ts",
    "12\t0\tpackages/domain/model/src/x.test.ts",
    "0\t9\tpackages/extension/locks/src/index.ts",
  ];
  const result = coreGrowth(rows.join("\0"));
  expect(result.Core.net).toBe(4);
  expect(result.Core.files).toHaveLength(5);
  expect(result.Kit.net).toBe(2);
  expect(result.Kit.files).toEqual(["packages/kit/pkg/src/file.ts +2"]);
});

test("a newly owned id can only keep the occurrences already in that file at the fork", () => {
  const ids = new Set(["sys.f.old", "sys.f.new"]);
  const scan = (source: string) => familyHits("x.ts", source, [], ids);
  const base = scan('const x="sys.f.old"');
  expect(base).toEqual({ "x.ts:sys.f.old": 1 });
  expect(ratchetRises(base, scan('const x="sys.f.old"'), "family-names")).toEqual([]);
  expect(ratchetRises(base, scan('const x="sys.f.new"'), "family-names")).toHaveLength(1);
  expect(
    ratchetRises(base, scan('const x=["sys.f.old","sys.f.old"]'), "family-names"),
  ).toHaveLength(1);
  expect(ratchetRises({}, base, "family-names")).toHaveLength(1);
});

test("surface names include aliases, types and namespaces without double counting", () => {
  expect(
    exportedNames(
      "x.ts",
      'export { A as B } from "./a"; export type { T } from "./t"; export * as ns from "./ns";',
    ),
  ).toEqual(["B", "T", "ns"]);
  expect(() => exportedNames("x.ts", 'export * from "./a"')).toThrow("unnamed star");
});

test("family names are exact ids or dotted members, with comments and substrings ignored", () => {
  expect(
    familyNameHits(
      "x.ts",
      '// canvas\nconst canvas = "canvas.view"; const canvasLike = "mycanvas";',
      ["canvas"],
    ),
  ).toBe(2);
  expect(familyNameHits("x.ts", "const canvas = 1; const obj = {canvas};", ["canvas"])).toBe(2);
  expect(CORE_NAME_LAYERS).toEqual(["domain", "kit", "contract", "application", "infrastructure"]);
});

test("keyboard code properties are not family references", () => {
  expect(
    familyNameHits(
      "x.ts",
      `
    function chord(event: KeyboardEvent) { return event.code + event?.code; }
  `,
      ["code", "graph"],
    ),
  ).toBe(0);
  expect(
    familyNameHits(
      "x.ts",
      `
    import * as graph from "@kb/graph";
    graph.render();
    const event = keyboardEvent; event.code;
  `,
      ["code", "graph"],
    ),
  ).toBe(2);
});

for (const [position, source] of Object.entries({
  "property signature": "interface Event { code: string }",
  "property declaration": "class Event { code = 1 }",
  "Exclude keyof key": 'type Key = Exclude<keyof Event, "code">',
  "Pick key": 'type Key = Pick<Event, "code">',
  "Omit key": 'type Key = Omit<Event, "code">',
  "indexed access key": 'type Key = Event["code"]',
})) {
  test(`${position} is vocabulary rather than a family reference`, () => {
    expect(familyNameHits("x.ts", source, ["code"])).toBe(0);
  });
}

test("plain object keys are vocabulary, shorthand and computed keys are uses", () => {
  expect(familyNameHits("x.ts", 'const x = { code: 1, "canvas": 2 };', ["code", "canvas"])).toBe(0);
  expect(familyNameHits("x.ts", 'const x = { code, ["canvas"]:2 };', ["code", "canvas"])).toBe(2);
});

test("family strings in values and ordinary string types remain counted", () => {
  expect(
    familyNameHits(
      "x.ts",
      'id === "code"; const x = { kind: "code" }; type Kind = "code"; type Other = Exclude<Kind, "code">;',
      ["code"],
    ),
  ).toBe(4);
});

test("module ledger equals reality, surfaces fit budgets, and family debt cannot grow", () => {
  const ledger = (JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as BaselineLanes).lanes;
  const base = baselineAtRatchetBase();
  expect(base.ok, base.ok ? "" : base.reason).toBe(true);
  if (!base.ok) return;
  reportCoreGrowth(base.rev);
  const measured = collectModuleMeasures(base.rev);
  const problems = budgetExceeded(measured.surface, currentLedger(), "surface");
  problems.push(
    ...ratchetMismatches(ledger["family-names"], measured["family-names"], "family-names"),
  );
  problems.push(...ratchetRises(measured.fork, measured["family-names"], "family-names"));
  expect(problems, problems.join("\n")).toEqual([]);
});

test("family-name growth remains debt with no exception", () => {
  expect(ratchetRises({ core: 1 }, { core: 2 }, "family-names")).toHaveLength(1);
});
