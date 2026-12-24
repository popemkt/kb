import { describe, expect, test } from "bun:test";
import {
  countsTowardRatchet,
  effectDiagnosticCounts,
  typecheckDiagnostics,
} from "../src/snapshot.ts";

/**
 * Harness check: ratchet scope for Effect's diagnostics
 * (DESIGN.md, "Ratchet scope"), and how they are read from the typecheck.
 *
 * Correctness-severity diagnostics are counted wherever they appear.
 * Suggestion-severity ones — the Effect-native preference lane — are counted
 * only under a package's `src/`, because they state how production code should
 * be written. A test callback that says `async () => { ... }` is a test-runner
 * contract, not a claim about how kb models control flow, so it does not move
 * the ledger.
 *
 * Red cases: drop the `src/` test from `countsTowardRatchet` and the
 * "test-file suggestion is not counted" expectations below fail; read a line
 * that names no rule as nothing and "an answer that is not whole" fails.
 */
describe("ratchet-scope", () => {
  const srcFile = "packages/app/server/src/server.ts";
  const testFile = "packages/app/server/tests/ui.test.ts";
  const rootFile = "packages/test-support/render-tests/playwright.config.ts";

  test("suggestion under src/ is counted", () => {
    expect(
      countsTowardRatchet({ severity: "suggestion", name: "asyncFunction", file: srcFile }),
    ).toBe(true);
  });

  test("suggestion outside src/ is not counted", () => {
    for (const file of [testFile, rootFile, "harness/src/mutation.ts"]) {
      expect(countsTowardRatchet({ severity: "suggestion", name: "asyncFunction", file })).toBe(
        false,
      );
    }
  });

  test("correctness severity is counted everywhere", () => {
    expect(
      countsTowardRatchet({ severity: "warning", name: "floatingEffect", file: testFile }),
    ).toBe(true);
  });

  test("an error is the typecheck's to refuse, and is never counted", () => {
    expect(countsTowardRatchet({ severity: "error", name: "floatingEffect", file: srcFile })).toBe(
      false,
    );
  });

  test("counts group by effect/<name> over the scoped subset", () => {
    const counts = effectDiagnosticCounts([
      { severity: "suggestion", name: "asyncFunction", file: srcFile },
      { severity: "suggestion", name: "asyncFunction", file: srcFile },
      { severity: "suggestion", name: "asyncFunction", file: testFile },
      { severity: "warning", name: "floatingEffect", file: testFile },
    ]);
    expect(counts).toEqual({ "effect/asyncFunction": 2, "effect/floatingEffect": 1 });
  });
});

describe("Effect diagnostics in the typecheck's output", () => {
  const dirs = new Map([
    ["@kb/server", "packages/app/server"],
    ["@kb/ui", "packages/app/ui"],
  ]);
  const output = [
    "> nx run @kb/server:typecheck  [existing outputs match the cache, left as is]",
    "$ tsc --noEmit -p tsconfig.json",
    "src/server.ts(3,7): suggestion TS377081: This code declares an async function. effect(asyncFunction)",
    "tests/ui.test.ts:16:65 - \u001B[33mwarning\u001B[0m TS377001: This Effect is never run. effect(floatingEffect)",
    "tests/ui.test.ts:16:65 - warning TS377001: This Effect is never run. effect(floatingEffect)",
    "src/server.ts(9,1): error TS2322: Type 'string' is not assignable to type 'number'.",
    "> nx run kb-workspace:typecheck",
    "harness/src/mutation.ts(226,16): suggestion TS377081: This code declares an async function. effect(asyncFunction)",
    "> nx run @kb/ui:typecheck",
  ].join("\n");

  test("both of tsc's forms are read, each diagnostic once, by its workspace path", () => {
    expect(typecheckDiagnostics(output, dirs)).toEqual([
      { severity: "suggestion", name: "asyncFunction", file: "packages/app/server/src/server.ts" },
      {
        severity: "warning",
        name: "floatingEffect",
        file: "packages/app/server/tests/ui.test.ts",
      },
      { severity: "suggestion", name: "asyncFunction", file: "harness/src/mutation.ts" },
    ]);
  });

  test("the log groups Nx opens on GitHub Actions name the same projects", () => {
    const grouped = output.replaceAll("> nx run", "::group::✅ > nx run");
    expect(typecheckDiagnostics(grouped, dirs)).toEqual(typecheckDiagnostics(output, dirs));
  });

  test("an answer that is not whole is no answer", () => {
    expect(typecheckDiagnostics("", dirs)).toBeUndefined();
    expect(typecheckDiagnostics(output, new Map([...dirs, ["@kb/cli", "x"]]))).toBeUndefined();
    expect(
      typecheckDiagnostics(`${output}\nsrc/a.ts(1,1): warning TS377001: On two lines,`, dirs),
    ).toBeUndefined();
  });
});
