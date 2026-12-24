import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import {
  BASELINE_PATH,
  baselineAtRatchetBase,
  collectEffectWarnings,
  collectKnipFindings,
  collectLinterWarnings,
  collectOxlint,
  type BaselineLanes,
} from "../src/snapshot.ts";
import {
  renamedBaseLanes,
  ratchetMismatches,
  ratchetRises,
  unpromotedWarnRules,
  type OxlintRuleSetting,
} from "../src/ratchet.ts";
import { WORKSPACE_ROOT } from "../src/workspace.ts";
import { join } from "node:path";

/**
 * Harness check 2: deterministic-debt ratchet.
 *
 * Blocking lint warnings and Knip findings use one mechanism: the committed
 * ledger must equal complete collector output. Any change requires an explicit
 * `bun run harness:snapshot`; a zero count disappears from the regenerated
 * ledger — and a `warn` rule with no debt left is promoted to `error`, so the
 * ledger never hides an unchecked lane. A snapshot records reality, so it
 * would record new debt too: the ledger is therefore also held to the one at
 * the commit the change forked from, and any count above it fails. Advisory
 * lint diagnostics remain non-blocking.
 */

/** A git that knows only the answers it is given, and fails like git on any other question. */
function scriptedGit(history: Record<string, string>): (args: string[]) => string {
  return (args) => {
    const answer = history[args.join(" ")];
    if (answer === undefined) throw new Error(`git ${args.join(" ")}`);
    return answer;
  };
}

describe("lint-warn-ratchet", () => {
  test("baseline file exists and contains valid lanes", () => {
    expect(existsSync(BASELINE_PATH)).toBe(true);
    const baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as BaselineLanes;

    expect(typeof baseline.lanes).toBe("object");
    expect(typeof baseline.lanes.blocking).toBe("object");
    expect(typeof baseline.lanes.advisory).toBe("object");
    expect(typeof baseline.lanes.knip).toBe("object");

    for (const lane of [baseline.lanes.blocking, baseline.lanes.advisory, baseline.lanes.knip]) {
      for (const [identity, count] of Object.entries(lane)) {
        expect(identity.length).toBeGreaterThan(0);
        expect(Number.isInteger(count) && count > 0).toBe(true);
      }
    }
  });

  test("a partial improvement fails until the baseline is updated", () => {
    expect(ratchetMismatches({ "eslint/example": 3 }, { "eslint/example": 1 }, "lint")).toEqual([
      "lint eslint/example count changed from 3 to 1; run bun run harness:snapshot",
    ]);
  });

  test("a count above the base, or an identity the base never held, is a rise", () => {
    expect(ratchetRises({ "react/refs": 22 }, { "react/refs": 26 }, "lint")).toEqual([
      "lint react/refs rose from 22 to 26 against the base; drain it instead of raising the baseline",
    ]);
    expect(ratchetRises({}, { "exports:a.ts:X": 1 }, "knip")).toEqual([
      "knip exports:a.ts:X rose from 0 to 1 against the base; drain it instead of raising the baseline",
    ]);
    expect(ratchetRises({ "react/refs": 26 }, { "react/refs": 22 }, "lint")).toEqual([]);
  });

  test("the ratchet base is the fork point, or HEAD's parent on the base branch itself", () => {
    const ledger = JSON.stringify({ lanes: { blocking: {}, advisory: {}, knip: {} } });
    const onBranch = baselineAtRatchetBase(
      scriptedGit({
        "rev-parse HEAD": "head",
        "merge-base HEAD main": "fork",
        "show fork:./lint-warn-baseline.json": ledger,
        "diff --name-status -z --find-renames --diff-filter=R fork": "",
      }),
    );
    expect(onBranch.ok && onBranch.rev).toBe("fork");
    const onMain = baselineAtRatchetBase(
      scriptedGit({
        "rev-parse HEAD": "head",
        "merge-base HEAD main": "head",
        "rev-parse HEAD^": "parent",
        "show parent:./lint-warn-baseline.json": ledger,
        "diff --name-status -z --find-renames --diff-filter=R parent": "",
      }),
    );
    expect(onMain.ok && onMain.rev).toBe("parent");
    // Without a base the check cannot pass by default: it reports why.
    expect(baselineAtRatchetBase(scriptedGit({ "rev-parse HEAD": "head" })).ok).toBe(false);
  });

  test("no ledger count rises against the ratchet base", () => {
    const base = baselineAtRatchetBase();
    expect(base.ok, base.ok ? "" : base.reason).toBe(true);
    if (!base.ok) return;
    const current = (JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as BaselineLanes).lanes;
    const rises = [
      ...ratchetRises(base.lanes.blocking, current.blocking, "lint"),
      ...ratchetRises(base.lanes.knip, current.knip, "knip"),
    ];
    expect(rises, `against ${base.rev}:\n${rises.join("\n")}`).toEqual([]);
  });

  test("a warn rule with no debt left must be promoted to error", () => {
    expect(unpromotedWarnRules({ "eslint/example": "warn" }, {})).toEqual([
      'eslint/example is "warn" with no debt in the ledger; promote it to "error" in .oxlintrc.json',
    ]);
    expect(
      unpromotedWarnRules({ "eslint/example": ["warn", {}] }, { "eslint/example": 3 }),
    ).toEqual([]);
    expect(unpromotedWarnRules({ "eslint/example": "error" }, {})).toEqual([]);
  });

  test("every warn rule in .oxlintrc.json still has debt in the blocking lane", () => {
    const baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as BaselineLanes;
    const config = JSON.parse(readFileSync(join(WORKSPACE_ROOT, ".oxlintrc.json"), "utf8")) as {
      rules?: Record<string, OxlintRuleSetting>;
    };
    const unpromoted = unpromotedWarnRules(config.rules ?? {}, {
      ...baseline.lanes.blocking,
      ...baseline.lanes.advisory,
    });
    expect(unpromoted, unpromoted.join("\n")).toEqual([]);
  });

  test("a collector whose output it cannot read is unhealthy, not an empty finding set", () => {
    const unhealthy = { ok: false, findings: {} };
    expect(collectOxlint(undefined, () => "not-json")).toEqual({ ...unhealthy, errors: [] });
    expect(collectEffectWarnings(undefined, () => "")).toEqual(unhealthy);
    expect(
      collectEffectWarnings(undefined, () => {
        throw new Error("a project does not typecheck");
      }),
    ).toEqual(unhealthy);
  });

  test("a lint error is reported where it is, and never counted as debt", () => {
    const output = JSON.stringify({
      diagnostics: [
        { severity: "warning", code: "react(refs)", message: "m", filename: "a.tsx", labels: [] },
        {
          severity: "error",
          code: "eslint(no-var)",
          message: "Unexpected var",
          filename: "packages/x/y/src/a.ts",
          labels: [{ span: { line: 3, column: 7 } }],
        },
      ],
    });
    expect(collectOxlint(undefined, () => output)).toEqual({
      ok: true,
      findings: { "react/refs": 1 },
      errors: ["packages/x/y/src/a.ts:3:7 eslint(no-var): Unexpected var"],
    });
  });

  // The gate's one lint: `verify` runs no `bun run lint` beside this, which
  // would compile the workspace for the type-aware rules twice. The typecheck
  // it reads is Nx's kept one, unless this runs alone on a tree it has none of.
  test("the lint has no error, and the blocking lint and Knip lanes exactly match", () => {
    const baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as BaselineLanes;
    const lint = collectLinterWarnings();
    const knip = collectKnipFindings();

    expect(lint.ok, "oxlint or the typecheck failed to execute or decode").toBe(true);
    expect(knip.ok, "Knip failed to execute or decode").toBe(true);

    expect(lint.errors, lint.errors.join("\n")).toEqual([]);

    const mismatches = [
      ...ratchetMismatches(baseline.lanes.blocking, lint.findings, "lint"),
      ...ratchetMismatches(baseline.lanes.knip, knip.findings, "knip"),
    ];
    expect(mismatches, mismatches.join("\n")).toEqual([]);
    // This collector starts a compiler per project. The limit only ends a hung
    // run: under two minutes on an idle host, over five at nice 15 on a busy one.
  }, 900_000);
});

test("Git-detected moves carry path debt without admitting a new hit", () => {
  const moved = renamedBaseLanes(
    {
      family: { "domain/model/src/backdrop.ts": 2 },
      knip: { "exports:packages/domain/model/src/backdrop.ts:backdrop": 1 },
    },
    "R90\0packages/domain/model/src/backdrop.ts\0packages/domain/appearance/src/backdrop.ts\0",
  );
  expect(
    ratchetRises(moved["family"], { "domain/appearance/src/backdrop.ts": 2 }, "family"),
  ).toEqual([]);
  expect(
    ratchetRises(moved["family"], { "domain/appearance/src/backdrop.ts": 3 }, "family"),
  ).toHaveLength(1);
  expect(moved["knip"]).toEqual({
    "exports:packages/domain/appearance/src/backdrop.ts:backdrop": 1,
  });
});

test("the default base prefers fetched main over a stale checked-out local main", () => {
  const ledger = JSON.stringify({ lanes: { blocking: {}, advisory: {}, knip: {} } });
  const base = baselineAtRatchetBase(
    scriptedGit({
      "rev-parse HEAD": "head",
      "merge-base HEAD origin/main": "fresh",
      "merge-base HEAD main": "stale",
      "show fresh:./lint-warn-baseline.json": ledger,
      "diff --name-status -z --find-renames --diff-filter=R fresh": "",
    }),
  );
  expect(base.ok && base.rev).toBe("fresh");
});
