/**
 * `bin/ci-passed` (docs/ci.md → Scheduling and selection): the gates a push
 * may skip because a green Validate run passed them on the same tree, or on
 * the same inputs. Only such a run counts; anything else, or no answer from
 * GitHub, means every gate runs. GitHub is a stub `gh` that serves fixed runs.
 */
import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WORKSPACE_ROOT } from "../src/workspace.ts";

const dir = mkdtempSync(join(tmpdir(), "kb-ci-passed-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const GREEN = {
  path: ".github/workflows/validate.yml",
  event: "pull_request",
  conclusion: "success",
  head_repository: { full_name: "o/kb" },
  repository: { full_name: "o/kb" },
};

/**
 * `bin/ci-passed`'s answer when GitHub has a record of run 9 for TREE, run 9
 * is `run`, and the record holds `gates`; `fail` makes every call fail, and
 * `names` are what is asked about.
 */
function passed(run: object, gates = "verify runtime", fail = false, names = [TREE]): string {
  writeFileSync(join(dir, "gates"), `${gates}\n`);
  writeFileSync(join(dir, "run.json"), JSON.stringify(run));
  writeFileSync(
    join(dir, "artifacts.json"),
    JSON.stringify({ artifacts: [{ expired: false, workflow_run: { id: 9 } }] }),
  );
  const gh = join(dir, "gh");
  writeFileSync(
    gh,
    `#!/bin/sh
${fail ? "exit 1" : ""}
# gh run download 9 --repo o/kb --name validated-<tree> --dir <dir>
if [ "$1 $2 $3 $6" = "run download 9 --name" ] && [ "$7" = "validated-${TREE}" ]; then
  mkdir -p "$9" && cp "${dir}/gates" "$9/gates"
  exit 0
fi
# gh api <path> [--jq <filter>]
case "$2" in
  "repos/o/kb/actions/artifacts?name=validated-${TREE}") body="${dir}/artifacts.json" ;;
  repos/o/kb/actions/runs/9) body="${dir}/run.json" ;;
  *) echo '{"artifacts": []}' | jq -r "$4"; exit 0 ;;
esac
jq -r "$4" "$body"
`,
  );
  chmodSync(gh, 0o755);
  const result = Bun.spawnSync([join(WORKSPACE_ROOT, "bin/ci-passed"), ...names], {
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, GITHUB_REPOSITORY: "o/kb" },
  });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  return result.stdout.toString().trim();
}

test("a green Validate run's gates are passed", () => {
  expect(passed(GREEN)).toBe("verify runtime");
});

test("a push's own green run counts, and each name asked about is answered for", () => {
  expect(passed({ ...GREEN, event: "push" })).toBe("verify runtime");
  expect(passed(GREEN, "android", false, ["android-0", TREE])).toBe("android");
  expect(passed(GREEN, "android", false, [TREE, TREE])).toBe("android android");
  expect(passed(GREEN, "android", false, ["android-0"])).toBe("");
});

test("a run that is not a green Validate run of this repository passes nothing", () => {
  expect(passed({ ...GREEN, conclusion: "failure" })).toBe("");
  expect(passed({ ...GREEN, conclusion: null })).toBe("");
  expect(passed({ ...GREEN, event: "schedule" })).toBe("");
  expect(passed({ ...GREEN, path: ".github/workflows/nightly.yml" })).toBe("");
  expect(passed({ ...GREEN, head_repository: { full_name: "fork/kb" } })).toBe("");
});

test("no answer from GitHub passes nothing, and does not fail", () => {
  expect(passed(GREEN, "verify runtime", true)).toBe("");
});
