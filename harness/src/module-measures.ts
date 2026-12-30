/** Module-design sensors; policy and ceilings live in constraints.ts. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CORE_NAME_LAYERS, isPackageTestFile } from "./constraints.ts";
import { renamePaths } from "./ratchet.ts";
import { declaredNames } from "./families.ts";
import {
  parseModule,
  sourceFilesUnder,
  stringLiteral,
  walkAst,
  isAstNode,
} from "./import-graph.ts";
import { execFileSync } from "node:child_process";
import { WORKSPACE_ROOT, gitEnv, PACKAGES_ROOT, workspacePackages } from "./workspace.ts";

/** Unique public names, including type-only exports; aliases count by their public name.
 * GAP [[01M787EFNSYXKT510HYDPGVB9A]]: A namespace is one exported name. Namespace-member width remains deferred; the consumer graph treats namespaces conservatively.
 */
export function exportedNames(file: string, source: string): string[] {
  const names = new Set<string>();
  for (const statement of parseModule(file, source).module.staticExports) {
    for (const entry of statement.entries) {
      if (entry.exportName.name === null) {
        throw new Error(`${file}: unnamed star export cannot be measured as a curated surface`);
      }
      names.add(entry.exportName.name);
    }
  }
  return [...names].toSorted();
}

/** Ask the composition root for the actual fold without importing product code into the harness. */
export function seedOwners() {
  const result = Bun.spawnSync(
    [
      process.execPath,
      "-e",
      `import { bundledFold } from "./src/index.ts";
       import { coreExtension } from "@kb/operations";
       const { owners, retired } = bundledFold();
       const core = new Set(coreExtension.retires.map(row => row.from));
       console.log(JSON.stringify({
         owners: [...owners],
         retired: retired.map(row => row.from).filter(id => !core.has(id))
       }));`,
    ],
    { cwd: join(PACKAGES_ROOT, "app/bundled") },
  );
  if (!result.success) throw new Error(result.stderr.toString());
  const data: { owners: [string, string][]; retired: string[] } = JSON.parse(
    result.stdout.toString(),
  );
  const ids = new Set([
    ...data.retired,
    ...data.owners.flatMap(([id, owner]) =>
      owner !== "core" && id.startsWith("sys.") ? [id] : [],
    ),
  ]);
  return { owners: new Map(data.owners), ids };
}

function span(node: Record<string, unknown>): string {
  return `${String(node["start"])}:${String(node["end"])}`;
}

/** Family ids and identifiers in semantic positions, once per source occurrence. */
export function familyHits(
  file: string,
  source: string,
  families: readonly string[],
  ids: ReadonlySet<string>,
) {
  const hits: Record<string, number> = {};
  const program = parseModule(file, source).program;
  const propertySpans = new Set<string>();
  const exclude = (node: unknown): void => {
    if (isAstNode(node)) propertySpans.add(span(node));
  };
  const excludeTypeKeys = (node: unknown): void => {
    walkAst(node, (child) => {
      if (child.type === "TSLiteralType") exclude(child["literal"]);
    });
  };
  walkAst(program, (node) => {
    // This misses a table keyed by family names. Computed keys and shorthand still count.
    if (node["computed"] !== true) {
      if (node.type === "Property" && node["shorthand"] !== true) exclude(node["key"]);
      if (node.type === "MemberExpression") exclude(node["property"]);
    }
    if (
      typeof node.type === "string" &&
      [
        "TSPropertySignature",
        "PropertyDefinition",
        "MethodDefinition",
        "TSMethodSignature",
      ].includes(node.type)
    ) {
      const key = node["key"];
      if (node["computed"] !== true || stringLiteral(key) !== undefined) exclude(key);
    }
    if (node.type === "TSIndexedAccessType") excludeTypeKeys(node["indexType"]);
    if (node.type !== "TSTypeReference") return;
    const name = node["typeName"];
    const args = node["typeArguments"];
    if (!isAstNode(name) || !isAstNode(args) || !Array.isArray(args["params"])) return;
    const [input, keys] = args["params"];
    if (
      name["name"] === "Pick" ||
      name["name"] === "Omit" ||
      (name["name"] === "Exclude" &&
        isAstNode(input) &&
        input.type === "TSTypeOperator" &&
        input["operator"] === "keyof")
    ) {
      excludeTypeKeys(keys);
    }
  });
  const spans = new Set<string>();
  walkAst(program, (node) => {
    const id = stringLiteral(node);
    if (id !== undefined && ids.has(id)) {
      const key = `${file}:${id}`;
      hits[key] = (hits[key] ?? 0) + 1;
      return;
    }
    if (propertySpans.has(span(node))) return;
    const name = node.type === "Identifier" ? node["name"] : stringLiteral(node);
    if (typeof name !== "string") return;
    if (!families.some((family) => name === family || name.startsWith(`${family}.`))) return;
    spans.add(span(node));
  });
  if (spans.size) hits[file] = spans.size;
  return hits;
}

export interface ModuleMeasures {
  fork: Record<string, number>;
  surface: Record<string, number>;
  "family-names": Record<string, number>;
}

/** Declarations are the authority, as in extension-families; never infer ids from folders. */
export function collectModuleMeasures(base?: string): ModuleMeasures {
  const packagesRoot = PACKAGES_ROOT;
  const fork: Record<string, number> = {};
  const { ids } = seedOwners();
  const previous = base !== undefined ? forkSources(base) : undefined;
  const packages = workspacePackages(packagesRoot);
  const families = new Set<string>();
  for (const pkg of packages.filter((candidate) => candidate.layer === "extension")) {
    for (const file of sourceFilesUnder(join(packagesRoot, pkg.dir, "src"))) {
      if (isPackageTestFile(file)) continue;
      for (const name of declaredNames(file, readFileSync(file, "utf8"))) {
        if (name !== undefined) families.add(name);
      }
    }
  }
  const surface: Record<string, number> = {};
  const names: Record<string, number> = {};
  for (const pkg of packages) {
    if (JSON.stringify(pkg.manifest.exports) !== "{}") {
      const barrel = join(packagesRoot, pkg.dir, "src/index.ts");
      const width = exportedNames(barrel, readFileSync(barrel, "utf8")).length;
      if (width > 0) surface[pkg.name] = width;
    }
    if (!CORE_NAME_LAYERS.includes(pkg.layer)) continue;
    for (const file of sourceFilesUnder(join(packagesRoot, pkg.dir, "src"))) {
      const key = `${pkg.dir}/${file.slice(join(packagesRoot, pkg.dir).length + 1)}`;
      if (isPackageTestFile(key.slice(pkg.dir.length + 1))) continue;
      const current = familyHits(key, readFileSync(file, "utf8"), [...families], ids);
      Object.assign(names, current);
      if (base === undefined || !previous || !Object.keys(current).length) continue;
      const old = previous.get("packages/" + key);
      if (old !== undefined)
        Object.assign(fork, familyHits(key, git(["show", `${base}:${old}`]), [...families], ids));
    }
  }
  return { fork, surface, "family-names": names };
}

const git = (args: string[]) =>
  execFileSync("git", args, { cwd: WORKSPACE_ROOT, env: gitEnv(), encoding: "utf8" });

function coreSource(path: string) {
  const [root, layer, , ...rest] = path.split("/");
  const file = rest.join("/");
  return (
    root === "packages" &&
    layer !== undefined &&
    CORE_NAME_LAYERS.includes(layer) &&
    file.startsWith("src/") &&
    /\.tsx?$/.test(file) &&
    !isPackageTestFile(file)
  );
}

/** Names at the fork use today's vocabulary, including ids that have just changed owner. */
function forkSources(base: string) {
  const previous = new Map(
    git(["ls-tree", "-r", "--name-only", base, "--", "packages"])
      .split("\n")
      .filter(coreSource)
      .map((file) => [file, file]),
  );
  const rows = git([
    "diff",
    "--name-status",
    "-z",
    "--find-renames",
    "--diff-filter=R",
    base,
    "--",
    "packages",
  ]);
  for (const [before, after] of renamePaths(rows)) {
    if (previous.has(before)) previous.set(after, before);
  }
  return previous;
}

export function coreGrowth(rows: string) {
  const totals = {
    Core: { net: 0, files: [] as string[] },
    Kit: { net: 0, files: [] as string[] },
  };
  for (const row of rows.split("\0")) {
    const [added, removed, path] = row.split("\t");
    if (path === undefined || !coreSource(path)) continue;
    const delta = Number(added) - Number(removed);
    if (!Number.isFinite(delta) || !delta) continue;
    const group = path.startsWith("packages/kit/") ? totals.Kit : totals.Core;
    group.net += delta;
    group.files.push(`${path} ${delta > 0 ? "+" : ""}${delta}`);
  }
  return totals;
}

export function reportCoreGrowth(base: string) {
  const totals = coreGrowth(
    git(["diff", "--numstat", "-z", "--no-renames", base, "--", "packages"]),
  );
  for (const [name, { net, files }] of Object.entries(totals))
    if (net > 0)
      console.warn(
        `::warning title=${name} growth::${name} grew by ${net} production lines. ${files.join(", ")}`,
      );
}
