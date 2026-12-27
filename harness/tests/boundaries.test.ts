import { describe, expect, test } from "bun:test";
import {
  LAYER_BREACHES,
  RUNTIME_ONLY_SPECIFIERS,
  dependencyCycles,
  isIsomorphicScope,
  isTestWorldDevDependency,
  layerSanction,
  matrixViolation,
  STANDALONE,
  standaloneViolation,
  testMayImportTestWorld,
} from "../src/constraints.ts";
import { readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { importEdges, importSites, sourceFilesUnder, specifiersOf } from "../src/import-graph.ts";
import {
  dependencyEntries,
  HARNESS_ROOT,
  packageAxes,
  WORKSPACE_ROOT,
  workspacePackages,
} from "../src/workspace.ts";

/**
 * Layer and scope direction (plan D11), over what the code actually imports.
 *
 * Both axes come from the manifests and the tree: a package's layer is the
 * folder it sits in, its scope is the tag it carries. Edges come from the
 * import scanner. Manifest edges are checked too — a package must declare what
 * it imports — but they are not the fence.
 *
 * The Nx project graph used to supply the tags and the manifest edges. It
 * supplies neither now: layer moved into the tree, and Nx's edges were
 * measured to be manifest-derived only (see src/import-graph.ts), which is the
 * same list `dependencyEntries` returns without spawning `nx graph`.
 *
 * That every package has exactly one known layer and one known scope is
 * `workspace-shape`'s assertion, not this file's — this file is about
 * direction.
 *
 * Red case (w1 report): add `import { JsonlStore } from "@kb/store-jsonl"` to
 * @kb/operations.
 */
describe("boundaries", () => {
  const packages = workspacePackages();

  const axesOf = packageAxes(packages);

  /** Every `@kb/*` dependency a manifest declares: the edges packages claim. */
  function declaredEdges(): Array<{ source: string; target: string }> {
    return packages.flatMap(({ name, manifest }) =>
      dependencyEntries(manifest)
        .map(([, dep]) => dep)
        .filter((dep) => dep.startsWith("@kb/"))
        .map((target) => ({ source: name, target })),
    );
  }

  test("every cross-package import satisfies both axes of the matrix", () => {
    const violations: string[] = [];
    for (const edge of importEdges()) {
      if (testMayImportTestWorld(edge.file, edge.target)) continue;
      for (const axis of ["layer", "scope"] as const) {
        if (axis === "layer" && layerSanction(edge.source, edge.target, edge.file)) continue;
        const problem = matrixViolation(axesOf, edge.source, edge.target, axis);
        if (problem !== undefined) violations.push(`${problem}  [${edge.file}]`);
      }
    }
    expect(violations, violations.join("\n")).toEqual([]);
  });

  test("no sanctioned layer breach outlives its import", () => {
    // Red case: drop the `@kb/operations` import from a file LAYER_BREACHES names.
    const live = new Set(
      importEdges().map((edge) => `${edge.source} ${edge.file} -> ${edge.target}`),
    );
    const stale = Object.entries(LAYER_BREACHES)
      .flatMap(([source, rows]) =>
        rows.flatMap((row) => row.files.map((file) => `${source} ${file} -> ${row.target}`)),
      )
      .filter((site) => !live.has(site));
    expect(stale, stale.join("\n")).toEqual([]);
  });

  test("scope:shared source imports no runtime-only module (the isomorphism fence)", () => {
    // Red case: add `import { readFileSync } from "node:fs"` to
    // packages/domain/model/src.
    const violations: string[] = [];
    for (const { source, specifier, file } of importSites()) {
      const scope = axesOf.get(source)?.scope;
      if (scope === undefined || !isIsomorphicScope(scope)) continue;
      // `file` is package-relative, so the production tree is one prefix.
      if (!file.startsWith("src/")) continue;
      if (RUNTIME_ONLY_SPECIFIERS.test(specifier)) {
        violations.push(`${source} (scope:${scope}) -> ${specifier}  [${file}]`);
      }
    }
    expect(violations, violations.join("\n")).toEqual([]);
  });

  test("every declared dependency satisfies both axes of the matrix", () => {
    const violations: string[] = [];
    for (const edge of declaredEdges()) {
      if (isTestWorldDevDependency(edge.target)) continue;
      for (const axis of ["layer", "scope"] as const) {
        if (axis === "layer" && layerSanction(edge.source, edge.target)) continue;
        const problem = matrixViolation(axesOf, edge.source, edge.target, axis);
        if (problem !== undefined) violations.push(`${problem}  [manifest]`);
      }
    }
    expect(violations, violations.join("\n")).toEqual([]);
  });

  test("a package that stands alone reaches no other, from its tests either", () => {
    // Red cases: `import { own } from "@kb/model"` in packages/domain/datalog/src/own.ts,
    // or `"@kb/test-kit": "workspace:*"` in the package's devDependencies.
    const imported = importEdges().map((edge) => ({ ...edge, at: edge.file }));
    const declared = declaredEdges().map((edge) => ({ ...edge, at: "manifest" }));
    const violations = [...imported, ...declared].flatMap(({ source, target, at }) => {
      const problem = standaloneViolation(source, target);
      return problem === undefined ? [] : [`${problem}  [${at}]`];
    });
    expect(violations, violations.join("\n")).toEqual([]);
    expect(standaloneViolation("@kb/datalog", "@kb/test-kit")).toContain("@kb/datalog -> ");
    expect(standaloneViolation("@kb/query", "@kb/datalog")).toBeUndefined();
  });

  test("every package said to stand alone is in the workspace", () => {
    const missing = Object.keys(STANDALONE).filter((name) => !axesOf.has(name));
    expect(missing, missing.join("\n")).toEqual([]);
  });

  test("the declared package graph has no cycle", () => {
    // Red case: add `"@kb/graph": "workspace:*"` to @kb/views' devDependencies;
    // @kb/graph depends on @kb/views. The matrix allows both edges (domain to
    // domain, shared to shared), so only this check sees the loop.
    const cycles = dependencyCycles(declaredEdges()).map((cycle) => cycle.join(" -> "));
    expect(cycles, cycles.join("\n")).toEqual([]);
  });

  test("a cycle is found, and a test-world edge is not one", () => {
    expect(
      dependencyCycles([
        { source: "@kb/a", target: "@kb/b" },
        { source: "@kb/b", target: "@kb/a" },
      ]),
    ).toEqual([["@kb/a", "@kb/b", "@kb/a"]]);
    expect(
      dependencyCycles([
        { source: "@kb/a", target: "@kb/bundled" },
        { source: "@kb/bundled", target: "@kb/a" },
      ]),
    ).toEqual([]);
  });

  test("no harness file imports product code", () => {
    // The harness checks the workspace from outside it. An import of `@kb/*`,
    // or a relative path that climbs out of `harness/`, would make the checker
    // a member of the thing it checks — and would put it back in the matrix.
    // Red case: `import { present } from "../../packages/domain/model/src/present.ts"`.
    const violations: string[] = [];
    for (const file of sourceFilesUnder(HARNESS_ROOT)) {
      for (const specifier of specifiersOf(file, readFileSync(file, "utf8"))) {
        const rel = relative(WORKSPACE_ROOT, file);
        if (specifier.startsWith("@kb/")) {
          violations.push(`${rel} imports ${specifier}`);
        } else if (specifier.startsWith(".")) {
          const target = resolve(dirname(file), specifier);
          if (target !== HARNESS_ROOT && !target.startsWith(`${HARNESS_ROOT}${sep}`)) {
            violations.push(`${rel} imports ${specifier}, which resolves outside harness/`);
          }
        }
      }
    }
    expect(violations, violations.join("\n")).toEqual([]);
  });

  test("every imported workspace package is also declared", () => {
    // Hoisting makes an undeclared import work until it does not: the nix
    // build of @kb/ui failed on exactly this for `three`.
    const declared = new Set(declaredEdges().map(({ source, target }) => `${source} ${target}`));
    const missing = new Set<string>();
    for (const edge of importEdges()) {
      if (testMayImportTestWorld(edge.file, edge.target)) continue;
      if (!declared.has(`${edge.source} ${edge.target}`)) {
        missing.add(`${edge.source} imports ${edge.target} without declaring it`);
      }
    }
    const list = [...missing].toSorted();
    expect(list, list.join("\n")).toEqual([]);
  });
});
