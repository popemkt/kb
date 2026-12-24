import { renamedBaseLanes } from "./ratchet.ts";
import { collectCohesion } from "./cohesion.ts";
import { collectSingleFamily } from "./symbol-consumers.ts";
import { collectOffGraph, offGraphCounts } from "./off-graph.ts";
import { collectCliFence } from "./cli-closure.ts";
/**
 * Generates the lint-warn-baseline.json ratchet ledger (plan A.9 #2 / spec 11).
 *
 * Captures all current warnings from:
 *   1. oxlint (type-aware, over the root `lint` script's own scopes)
 *   2. the Effect diagnostics `bun run typecheck` prints for every package
 *
 * Groups warnings into two lanes:
 *   - `blocking`: Tier R rules that fail if counts rise, and must be promoted
 *     when count drops to 0.
 *   - `advisory`: Tier A rules (typescript/no-deprecated) that are reported
 *     but never block.
 *
 * Deterministic: sorted keys, no timestamps.
 */
import { collectModuleMeasures, type ModuleMeasures } from "./module-measures.ts";
import { execFileSync, execSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { projectDirOf } from "./scopes.ts";
import {
  HARNESS_ROOT,
  WORKSPACE_ROOT,
  gitEnv,
  rootManifest,
  workspacePackages,
} from "./workspace.ts";

export const BASELINE_PATH = join(HARNESS_ROOT, "lint-warn-baseline.json");

const ADVISORY_RULES = new Set(["typescript/no-deprecated"]);

export interface BaselineLanes {
  lanes: Pick<ModuleMeasures, "family-names"> & {
    blocking: Record<string, number>;
    advisory: Record<string, number>;
    knip: Record<string, number>;
    "lazy-fence": Record<string, number>;
    "single-family": Record<string, number>;
    cohesion: Record<string, number>;
    "off-graph": Record<string, number>;
  };
}

/**
 * Where the ratchet counts from: the commit this change forked from. In
 * order, `KB_RATCHET_BASE`, `origin/main`, local `main`, merged with HEAD.
 * On the base branch itself the fork point is HEAD, and then the change
 * under test is HEAD's own commit, so the base is its first parent.
 */
export const RATCHET_BASE_REFS = ["origin/main", "main"] as const;

export type BaseLedger =
  | {
      ok: true;
      rev: string;
      lanes: Omit<
        BaselineLanes["lanes"],
        "family-names" | "lazy-fence" | "single-family" | "cohesion" | "off-graph"
      > &
        Partial<
          Pick<
            BaselineLanes["lanes"],
            "family-names" | "lazy-fence" | "single-family" | "cohesion" | "off-graph"
          >
        >;
    }
  | { ok: false; reason: string };

export function baselineAtRatchetBase(
  run: (args: string[]) => string = (args) =>
    execFileSync("git", args, {
      cwd: HARNESS_ROOT,
      encoding: "utf8",
      env: gitEnv(),
      stdio: ["ignore", "pipe", "ignore"],
    }),
): BaseLedger {
  const attempt = (args: string[]): string | null => {
    try {
      return run(args).trim();
    } catch {
      return null;
    }
  };
  const refs = [process.env.KB_RATCHET_BASE, ...RATCHET_BASE_REFS].filter(
    (ref): ref is string => ref !== undefined && ref !== "",
  );
  const head = attempt(["rev-parse", "HEAD"]);
  if (head === null) return { ok: false, reason: "HEAD does not resolve" };
  for (const ref of refs) {
    const fork = attempt(["merge-base", "HEAD", ref]);
    if (fork === null) continue;
    const rev = fork === head ? attempt(["rev-parse", "HEAD^"]) : fork;
    if (rev === null) continue;
    const text = attempt(["show", `${rev}:./lint-warn-baseline.json`]);
    if (text === null) return { ok: false, reason: `${rev} has no lint-warn-baseline.json` };
    const renames = attempt([
      "diff",
      "--name-status",
      "-z",
      "--find-renames",
      "--diff-filter=R",
      rev,
    ]);
    if (renames === null) return { ok: false, reason: `${rev}: Git rename detection failed` };
    const lanes = renamedBaseLanes((JSON.parse(text) as BaselineLanes).lanes, renames);
    return { ok: true, rev, lanes };
  }
  return {
    ok: false,
    reason: `no ratchet base: none of ${refs.join(", ")} shares history with HEAD (fetch it, or a CI checkout needs fetch-depth: 0)`,
  };
}

export interface CollectorResult {
  ok: boolean;
  findings: Record<string, number>;
}

export type CommandRunner = (
  command: string,
  options: { cwd: string; encoding: "utf8"; maxBuffer?: number },
) => string;

interface OxlintDiagnostic {
  severity?: string;
  code?: string;
  message?: string;
  filename?: string;
  labels?: ReadonlyArray<{ span?: { line?: number; column?: number } }>;
}

/** What the root `lint` script says: the warnings the ledger counts, and the errors nothing may add. */
interface LintResult extends CollectorResult {
  readonly errors: readonly string[];
}

/** One Effect diagnostic, as the patched `tsc` reports it. */
export interface EffectDiagnostic {
  severity: string;
  name: string;
  /** Workspace-relative. */
  file: string;
}

interface KnipNamedFinding {
  name: string;
  namespace?: string;
}

interface KnipIssue {
  file: string;
  dependencies: KnipNamedFinding[];
  devDependencies: KnipNamedFinding[];
  optionalPeerDependencies: KnipNamedFinding[];
  exports: KnipNamedFinding[];
  types: KnipNamedFinding[];
  nsExports: KnipNamedFinding[];
  nsTypes: KnipNamedFinding[];
  duplicates: KnipNamedFinding[][];
  files: Array<string | KnipNamedFinding>;
}

/** A file under some package's `src/`, i.e. `packages/<layer>/<package>/src/`. */
const PACKAGE_SRC_FILE = /(?:^|\/)packages\/[^/]+\/[^/]+\/src\//;

/**
 * Which Effect diagnostics the ratchet counts (DESIGN.md, "Ratchet scope").
 * Correctness-severity diagnostics count wherever they appear;
 * suggestion-severity ones (Effect-native preferences) count only under a
 * package's `src/`, because they describe how production code should be
 * written and a test callback is not that code.
 */
export function countsTowardRatchet({ severity, file }: EffectDiagnostic): boolean {
  return severity === "warning" || (severity === "suggestion" && PACKAGE_SRC_FILE.test(file));
}

/** Group diagnostics into `effect/<name>` ratchet counts. */
export function effectDiagnosticCounts(
  diagnostics: readonly EffectDiagnostic[],
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const d of diagnostics) {
    if (!countsTowardRatchet(d)) continue;
    const rule = `effect/${d.name}`;
    counts[rule] = (counts[rule] ?? 0) + 1;
  }
  return counts;
}

function normalizeRuleName(code: string): string {
  const m = /^([^()]+)\(([^()]+)\)$/.exec(code);
  if (m) {
    return `${m[1]}/${m[2]}`;
  }
  return code;
}

function stdoutOf(err: unknown): string {
  if (typeof err === "object" && err !== null && "stdout" in err) {
    const s = err.stdout;
    if (typeof s === "string") return s;
  }
  return "";
}

const defaultRunner: CommandRunner = (command, options) => execSync(command, options);

function commandOutput(
  command: string,
  root: string,
  run: CommandRunner,
  maxBuffer?: number,
): string {
  try {
    return run(command, {
      cwd: root,
      encoding: "utf8",
      ...(maxBuffer === undefined ? {} : { maxBuffer }),
    });
  } catch (err: unknown) {
    return stdoutOf(err);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

function isOxlintDiagnostic(value: unknown): value is OxlintDiagnostic {
  return (
    isRecord(value) &&
    optionalString(value.severity) &&
    optionalString(value.code) &&
    optionalString(value.message) &&
    optionalString(value.filename) &&
    (value.labels === undefined || Array.isArray(value.labels))
  );
}

function decodeDiagnostics<T>(
  output: string,
  isDiagnostic: (value: unknown) => value is T,
): readonly T[] | undefined {
  try {
    const parsed: unknown = JSON.parse(output);
    if (!isRecord(parsed) || !Array.isArray(parsed.diagnostics)) return undefined;
    if (!parsed.diagnostics.every(isDiagnostic)) return undefined;
    return parsed.diagnostics;
  } catch {
    return undefined;
  }
}

/**
 * The lint scope is authored once, in the root `lint` script — the same string
 * `lint-scope-coverage` proves covers every file. The ledger measures what the
 * gate lints, so it runs that script rather than restating its arguments.
 */
function oxlintCommand(): string {
  const lint = rootManifest().scripts?.lint;
  if (lint === undefined || lint === "") {
    throw new Error("root package.json has no scripts.lint to derive the ledger's scope from");
  }
  return `node_modules/.bin/${lint} --format json`;
}

/** An oxlint error as a person reads it: where, which rule, and what it says. */
function oxlintError(diagnostic: OxlintDiagnostic): string {
  const { line, column } = diagnostic.labels?.[0]?.span ?? {};
  const at = [diagnostic.filename, line, column].filter((part) => part !== undefined).join(":");
  return `${at} ${diagnostic.code ?? "oxlint"}: ${diagnostic.message ?? ""}`;
}

export function collectOxlint(
  root: string = WORKSPACE_ROOT,
  run: CommandRunner = defaultRunner,
): LintResult {
  const output = commandOutput(oxlintCommand(), root, run, 50 * 1024 * 1024);
  const diagnostics = decodeDiagnostics(output, isOxlintDiagnostic);
  if (diagnostics === undefined) return { ok: false, findings: {}, errors: [] };

  const findings: Record<string, number> = {};
  const errors: string[] = [];
  for (const diagnostic of diagnostics) {
    if (diagnostic.severity !== "warning") {
      errors.push(oxlintError(diagnostic));
    } else if (diagnostic.code !== undefined && diagnostic.code !== "") {
      const code = normalizeRuleName(diagnostic.code);
      findings[code] = (findings[code] ?? 0) + 1;
    }
  }
  return { ok: true, findings, errors };
}

/**
 * The line Nx prints above one project's typecheck output, fresh or from its
 * cache. On GitHub Actions it opens a log group (`::group::✅ > nx run …`).
 */
const TYPECHECK_TASK = /^(?:::group::\S+ )?> nx run (\S+):typecheck\b/;
/** The codes `@effect/tsgo` reports under, in a line of `tsc`'s output. */
const EFFECT_CODE = / TS377\d{3}: /;
/** An Effect diagnostic in either form `tsc` prints: plain, or pretty for a terminal. */
const EFFECT_DIAGNOSTIC =
  /^((\S+?)(?:\(\d+,\d+\):|:\d+:\d+ -)) (\w+) TS377\d{3}: .* effect\((\w+)\)$/;

/**
 * The Effect diagnostics in a typecheck's output, each once however many
 * projects compile its file, or undefined when the output does not answer for
 * the workspace: a package it never names, or an Effect diagnostic in a form
 * this cannot read.
 */
export function typecheckDiagnostics(
  output: string,
  packageDirs: ReadonlyMap<string, string>,
): readonly EffectDiagnostic[] | undefined {
  const found = new Map<string, EffectDiagnostic>();
  const compiled = new Set<string>();
  // The harness's project is the one outside packages/: its paths start at the root.
  let dir = "";
  for (const line of stripVTControlCharacters(output).split("\n")) {
    const project = TYPECHECK_TASK.exec(line)?.[1];
    if (project !== undefined) {
      compiled.add(project);
      dir = packageDirs.get(project) ?? "";
    } else if (EFFECT_CODE.test(line)) {
      const [, at, path, severity, name] = EFFECT_DIAGNOSTIC.exec(line) ?? [];
      if (at === undefined || path === undefined || severity === undefined || name === undefined)
        return undefined;
      found.set(`${join(dir, at)} ${name}`, { severity, name, file: join(dir, path) });
    }
  }
  if ([...packageDirs.keys()].some((name) => !compiled.has(name))) return undefined;
  return [...found.values()];
}

/**
 * What `bun run typecheck` prints of Effect's diagnostics. The typecheck
 * compiles every project with the patched `tsc` already, and Nx keeps what
 * each printed, so after one (`verify` runs it first) this reads its answer
 * and compiles nothing.
 */
export function collectEffectWarnings(
  root: string = WORKSPACE_ROOT,
  run: CommandRunner = defaultRunner,
): CollectorResult {
  const typecheck = rootManifest().scripts?.typecheck;
  if (typecheck === undefined || typecheck === "") {
    throw new Error("root package.json has no scripts.typecheck to read Effect diagnostics from");
  }
  let output: string;
  try {
    output = run(`node_modules/.bin/${typecheck} --output-style=static`, {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 50 * 1024 * 1024,
    });
  } catch {
    return { ok: false, findings: {} };
  }
  const diagnostics = typecheckDiagnostics(
    output,
    new Map(workspacePackages().map((pkg) => [pkg.name, projectDirOf(pkg)])),
  );
  if (diagnostics === undefined) return { ok: false, findings: {} };
  return { ok: true, findings: effectDiagnosticCounts(diagnostics) };
}

export function collectLinterWarnings(
  root: string = WORKSPACE_ROOT,
  run: CommandRunner = defaultRunner,
): LintResult {
  const oxlint = collectOxlint(root, run);
  const effect = collectEffectWarnings(root, run);
  const findings = { ...oxlint.findings };
  for (const [rule, count] of Object.entries(effect.findings)) {
    findings[rule] = (findings[rule] ?? 0) + count;
  }
  return { ok: oxlint.ok && effect.ok, findings, errors: oxlint.errors };
}

function knipCommand(): string {
  const knip = rootManifest().scripts?.knip;
  if (knip === undefined || knip === "") {
    throw new Error("root package.json has no scripts.knip to derive the ledger's scope from");
  }
  return `node_modules/.bin/${knip} --reporter json --no-config-hints --no-tag-hints`;
}

function isNamedFinding(value: unknown): value is KnipNamedFinding {
  return (
    isRecord(value) &&
    typeof value.name === "string" &&
    value.name !== "" &&
    optionalString(value.namespace)
  );
}

const KNIP_NAMED_CATEGORIES = [
  "dependencies",
  "devDependencies",
  "optionalPeerDependencies",
  "exports",
  "types",
  "nsExports",
  "nsTypes",
] as const;

function isKnipIssue(value: unknown): value is KnipIssue {
  if (!isRecord(value) || typeof value.file !== "string" || value.file === "") return false;
  for (const category of KNIP_NAMED_CATEGORIES) {
    const entries = value[category];
    if (!Array.isArray(entries) || !entries.every(isNamedFinding)) return false;
  }
  if (
    !Array.isArray(value.duplicates) ||
    !value.duplicates.every(
      (group) => Array.isArray(group) && group.length > 0 && group.every(isNamedFinding),
    )
  ) {
    return false;
  }
  return (
    Array.isArray(value.files) &&
    value.files.every((file) => typeof file === "string" || isNamedFinding(file))
  );
}

function namedIdentity(finding: KnipNamedFinding): string {
  return finding.namespace === undefined ? finding.name : `${finding.namespace}.${finding.name}`;
}

function incrementFinding(findings: Record<string, number>, identity: string): void {
  findings[identity] = (findings[identity] ?? 0) + 1;
}

export function collectKnipFindings(
  root: string = WORKSPACE_ROOT,
  run: CommandRunner = defaultRunner,
): CollectorResult {
  const output = commandOutput(knipCommand(), root, run, 50 * 1024 * 1024);
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return { ok: false, findings: {} };
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.issues) || !parsed.issues.every(isKnipIssue)) {
    return { ok: false, findings: {} };
  }

  const findings: Record<string, number> = {};
  for (const issue of parsed.issues) {
    for (const category of KNIP_NAMED_CATEGORIES) {
      for (const finding of issue[category]) {
        incrementFinding(findings, `${category}:${issue.file}:${namedIdentity(finding)}`);
      }
    }
    for (const group of issue.duplicates) {
      const names = group.map(namedIdentity).toSorted().join("|");
      incrementFinding(findings, `duplicates:${issue.file}:${names}`);
    }
    for (const file of issue.files) {
      const name = typeof file === "string" ? file : namedIdentity(file);
      incrementFinding(findings, `files:${issue.file}:${name}`);
    }
  }
  return { ok: true, findings };
}

function sortedRecord(record: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(record).toSorted(([a], [b]) => a.localeCompare(b)));
}

function buildBaseline(
  counts: Record<string, number>,
  knipFindings: Record<string, number>,
): BaselineLanes {
  const blocking: Record<string, number> = {};
  const advisory: Record<string, number> = {};

  const sortedRules = Object.keys(counts).toSorted();
  for (const rule of sortedRules) {
    const count = counts[rule];
    if (count === undefined) continue;
    if (ADVISORY_RULES.has(rule)) {
      advisory[rule] = count;
    } else {
      blocking[rule] = count;
    }
  }

  return {
    lanes: {
      "family-names": collectModuleMeasures()["family-names"],
      "lazy-fence": sortedRecord(collectCliFence()),
      "single-family": sortedRecord(collectSingleFamily()),
      cohesion: sortedRecord(collectCohesion()),
      "off-graph": offGraphCounts(collectOffGraph()),
      blocking,
      advisory,
      knip: sortedRecord(knipFindings),
    },
  };
}

if (import.meta.main) {
  console.log("Collecting warnings across oxlint, the typecheck, and Knip...");
  const lint = collectLinterWarnings();
  const knip = collectKnipFindings();
  if (!lint.ok || !knip.ok) {
    throw new Error("collector execution or JSON decoding failed; baseline was not written");
  }
  const baseline = buildBaseline(lint.findings, knip.findings);
  writeFileSync(BASELINE_PATH, JSON.stringify(baseline, null, 2) + "\n");
  console.log(
    `Wrote baseline to ${BASELINE_PATH}: ${Object.keys(baseline.lanes.blocking).length} blocking rules, ${Object.keys(baseline.lanes.advisory).length} advisory rules, ${Object.keys(baseline.lanes.knip).length} Knip identities.`,
  );
}
