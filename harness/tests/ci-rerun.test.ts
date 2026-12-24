/**
 * `bin/ci-rerun` (docs/ci.md → Lost jobs): the jobs of a failed Validate run
 * that no runner took are started again, and nothing else is. A job that ran
 * and did not pass is an answer, so its run is never re-run. GitHub is a stub
 * `gh` that serves one run and records what is posted.
 */
import { afterAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WORKSPACE_ROOT } from "../src/workspace.ts";

const dir = mkdtempSync(join(tmpdir(), "kb-ci-rerun-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const TIP = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const FAILED = {
  path: ".github/workflows/validate.yml",
  conclusion: "failure",
  run_attempt: 1,
  head_branch: "feature/x",
  head_sha: TIP,
  head_repository: { full_name: "o/kb" },
  repository: { full_name: "o/kb" },
};
const PASSED = { name: "core", conclusion: "success", runner_id: 7 };
const LOST = { name: "nix (macos-15)", conclusion: "cancelled", runner_id: 0 };
const BROKE = { name: "ui (1/3)", conclusion: "failure", runner_id: 8 };
const STOPPED = { name: "verify", conclusion: "cancelled", runner_id: 9 };
const UNSELECTED = { name: "android", conclusion: "skipped", runner_id: null };
const AGGREGATE = { name: "validate", conclusion: "failure", runner_id: 10 };

const gh = join(dir, "gh");
writeFileSync(
  gh,
  `#!/bin/sh
# gh api -X POST <path>
if [ "$2 $3" = "-X POST" ]; then echo "$4" >> "${dir}/posted"; exit 0; fi
# gh api <path> --jq <filter>
case "$2" in
  repos/o/kb/actions/runs/9) body=run ;;
  "repos/o/kb/actions/runs/9/jobs?per_page=100") body=jobs ;;
  repos/o/kb/git/ref/heads/feature/x) body=ref ;;
  *) exit 1 ;;
esac
jq -r "$4" "${dir}/$body.json"
`,
);
chmodSync(gh, 0o755);

/** What `bin/ci-rerun 9` posts to GitHub when run 9 is `run` with `jobs`, its branch at `tip`. */
function posted(run: object, jobs: readonly object[], tip = TIP): string {
  rmSync(join(dir, "posted"), { force: true });
  writeFileSync(join(dir, "run.json"), JSON.stringify(run));
  writeFileSync(join(dir, "jobs.json"), JSON.stringify({ jobs: [...jobs, AGGREGATE] }));
  writeFileSync(join(dir, "ref.json"), JSON.stringify({ object: { sha: tip } }));
  const result = Bun.spawnSync([join(WORKSPACE_ROOT, "bin/ci-rerun"), "9"], {
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, GITHUB_REPOSITORY: "o/kb" },
  });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  return existsSync(join(dir, "posted")) ? readFileSync(join(dir, "posted"), "utf8").trim() : "";
}

test("a run that failed only for want of a runner has its lost jobs started again", () => {
  expect(posted(FAILED, [PASSED, UNSELECTED, LOST])).toBe(
    "repos/o/kb/actions/runs/9/rerun-failed-jobs",
  );
});

test("a run with a job that ran and did not pass is left as it is", () => {
  expect(posted(FAILED, [PASSED, BROKE])).toBe("");
  expect(posted(FAILED, [LOST, BROKE])).toBe("");
  expect(posted(FAILED, [LOST, STOPPED])).toBe("");
  expect(posted(FAILED, [PASSED])).toBe("");
});

test("a run that is not this branch's failed Validate run, with a try left, is left as it is", () => {
  expect(posted({ ...FAILED, run_attempt: 4 }, [LOST])).toBe("");
  expect(posted({ ...FAILED, conclusion: "cancelled" }, [LOST])).toBe("");
  expect(posted({ ...FAILED, path: ".github/workflows/nightly.yml" }, [LOST])).toBe("");
  expect(posted({ ...FAILED, head_repository: { full_name: "fork/kb" } }, [LOST])).toBe("");
  expect(posted({ ...FAILED, head_branch: "gone" }, [LOST])).toBe("");
  expect(posted(FAILED, [LOST], "0000000000000000000000000000000000000000")).toBe("");
});
