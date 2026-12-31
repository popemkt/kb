import { describe, expect, test } from "bun:test";
import { Effect, Layer, Option, Stream } from "effect";
import * as FileSystem from "effect/FileSystem";
import { GraphIndex, derivedWith } from "@kb/query";
import { canonicalJsonl, fieldTypeValue, StoreState, SYSTEM_IDS, writesOf } from "@kb/model";
import {
  kbCtxLayer,
  SavedQueries,
  type EffectStore,
  type KbContext,
  type SavedQuery,
  type KbTxLog,
  type TxRecord,
  type TxTail,
} from "@kb/contracts";
import type { KbNode, KbTx, StoreTx } from "@kb/model";
import { checkAuditEffect } from "../src/audit.ts";
import type { Finding } from "../src/index.ts";
import { buildCheckModel } from "../src/model.ts";
import { checkGapsEffect } from "../src/gaps.ts";
import { enforcementSyncs } from "../src/sync.ts";

const ROOT = "/repo";
const AT = "2026-09-06T00:00:00.000Z";

function node(id: string, text: string, props: KbNode["props"] = {}): KbNode {
  return { id, text, props, children: [], createdAt: AT, updatedAt: AT };
}

function typed(id: string, text: string, type: string, props: KbNode["props"] = {}): KbNode {
  return node(id, text, { ...props, "sys.f.type": [{ t: "ref", v: type }] });
}

/** A field that holds refs, as the repo graph declares these. */
function refField(id: string, text: string): KbNode {
  return typed(id, text, "sys.field", { "sys.f.fieldType": [fieldTypeValue("ref")] });
}

function applyTx(nodes: readonly KbNode[], tx: StoreTx): KbNode[] {
  const byId = new Map(nodes.map((entry) => [entry.id, entry]));
  for (const id of tx.deletes) byId.delete(id);
  for (const entry of tx.upserts) byId.set(entry.id, entry);
  return [...byId.values()].toSorted((a, b) => a.id.localeCompare(b.id));
}

/**
 * The fake store's transaction tail, and a log over it.
 *
 * Hand-rolled rather than `@kb/tx-log`'s pair: this is an `extension` package,
 * which may not reach infrastructure, and the fixture's store is in a closure
 * anyway. Small enough that the alternative — widening the import matrix for a
 * test double — would cost more than it saves.
 */
class FixtureTail implements TxTail {
  private readonly recorded: KbTx[] = [];

  head(): number {
    return this.recorded.at(-1)?.rev ?? 0;
  }

  isCurrent(): boolean {
    return true;
  }

  entries(): KbTx[] {
    return [...this.recorded];
  }

  since(rev: number): KbTx[] {
    return this.recorded.filter((tx) => tx.rev > rev);
  }

  committedSince(): null {
    return null;
  }

  holdsCall(callId: string): boolean {
    return this.recorded.some((tx) => tx.callId === callId);
  }

  append(ops: StoreTx, record: TxRecord): Effect.Effect<KbTx> {
    return Effect.sync(() => this.record(ops, record));
  }

  private record(ops: StoreTx, record: TxRecord): KbTx {
    const rev = this.head() + 1;
    const tx: KbTx = {
      rev,
      ops,
      at: record.at,
      ...(record.origin === undefined ? {} : { origin: record.origin }),
    };
    this.recorded.push(tx);
    return tx;
  }

  adopt(): Effect.Effect<void> {
    return Effect.void;
  }
}

class FixtureLog implements KbTxLog {
  private readonly tail: FixtureTail;
  private rev = 0;

  constructor(tail: FixtureTail) {
    this.tail = tail;
  }

  get head(): number {
    return this.rev;
  }

  refresh(): KbTx[] {
    const caught = this.tail.entries().filter((tx) => tx.rev > this.rev);
    this.rev = this.tail.head();
    return caught;
  }

  append(ops: StoreTx, at: string, origin?: string): Effect.Effect<KbTx> {
    return Effect.tap(this.tail.append(ops, origin === undefined ? { at } : { at, origin }), (tx) =>
      Effect.sync(() => {
        this.rev = tx.rev;
      }),
    );
  }

  since(rev: number): KbTx[] | "snapshot-required" {
    return rev > this.rev ? "snapshot-required" : this.tail.entries().filter((tx) => tx.rev > rev);
  }

  subscribe(): () => void {
    return () => undefined;
  }
}

function fixtureContext(initial: readonly KbNode[]) {
  const tail = new FixtureTail();
  let stored = [...initial];
  let revision = 0;
  const store: EffectStore = {
    closeEffect: Effect.void,
    path: "/memory/nodes.jsonl",
    changes: Stream.never,
    loadEffect: Effect.sync(() => [...stored]),
    fingerprint: Effect.sync(() => `revision:${revision}`),
    txTail: tail,
    commitEffect: (tx, record) =>
      Effect.sync(() => {
        const base = `revision:${revision}`;
        const writes = writesOf(tx, (id) => stored.find((entry) => entry.id === id));
        stored = applyTx(stored, tx);
        revision += 1;
        return {
          base,
          fingerprint: `revision:${revision}`,
          tx,
          writes,
          record: Effect.runSync(tail.append(tx, record)),
        };
      }),
  };
  const index = new GraphIndex(initial, { derived: derivedWith({}) });
  const log = new FixtureLog(tail);
  const ctx: KbContext = {
    root: ROOT,
    rules: {
      checks: [],
      gesture: () => null,
      ownFields: [],
      held: [],
      merges: [],
      onOpen: [],
      onTagged: [],
      unlisted: [],
    },
    store,
    index,
    log,
    get nodes() {
      return index.storedNodes();
    },
  };
  return { ctx, log };
}

function matchGlob(path: string, pattern: string): boolean {
  if (!pattern.includes("*")) return path === pattern;
  const [prefix = "", suffix = ""] = pattern.split("*");
  return path.startsWith(prefix) && path.endsWith(suffix);
}

function relativePath(path: string): string {
  return path.startsWith(`${ROOT}/`) ? path.slice(ROOT.length + 1) : path;
}

function fileInfo(content: string): FileSystem.File.Info {
  return {
    type: "File",
    mtime: Option.none(),
    atime: Option.none(),
    birthtime: Option.none(),
    dev: 0,
    ino: Option.none(),
    mode: 0o644,
    nlink: Option.none(),
    uid: Option.none(),
    gid: Option.none(),
    rdev: Option.none(),
    size: FileSystem.Size(content.length),
    blksize: Option.none(),
    blocks: Option.none(),
  };
}

function fileLayer(files: ReadonlyMap<string, string>): Layer.Layer<FileSystem.FileSystem> {
  return FileSystem.layerNoop({
    exists: (path) => Effect.succeed(files.has(relativePath(path))),
    stat: (path) => Effect.succeed(fileInfo(files.get(relativePath(path)) ?? "")),
    glob: (pattern) => Effect.succeed([...files.keys()].filter((path) => matchGlob(path, pattern))),
    readFileString: (path) => Effect.succeed(files.get(relativePath(path)) ?? ""),
  });
}

interface Fixture {
  readonly nodes: KbNode[];
  readonly files: Map<string, string>;
  /** The saved queries under `.kb/queries`. */
  readonly queries: SavedQuery[];
}

function savedQueriesLayer(queries: readonly SavedQuery[]): Layer.Layer<SavedQueries> {
  return Layer.succeed(
    SavedQueries,
    SavedQueries.of({
      list: Effect.succeed(queries),
      read: (name) => Effect.succeed(queries.find((query) => query.name === name)?.edn ?? null),
    }),
  );
}

function auditLayer(ctx: KbContext, input: Fixture) {
  return Layer.mergeAll(kbCtxLayer(ctx), fileLayer(input.files), savedQueriesLayer(input.queries));
}

function fixture(): Fixture {
  const nodes = [
    typed("tag.rule", "rule", "sys.tag"),
    typed("tag.check", "check", "sys.tag"),
    typed("f.home", "home", "sys.field"),
    // Enforcement levels are the field's children — the option set shape.
    // No `#enforcement-level` / `#check-surface` supertag exists to mark them.
    { ...refField("f.enforcement", "enforcement"), children: ["v.prose", "v.harness"] },
    typed("f.gate", "gate", "sys.field"),
    refField("f.check", "check"),
    refField("f.surface", "surface"),
    typed("f.evidence", "evidence", "sys.field"),
    typed("f.invocation", "invocation", "sys.field"),
    typed("f.blocking", "blocking", "sys.field", {
      "sys.f.fieldType": [fieldTypeValue("checkbox")],
    }),
    typed("f.files", "files", "sys.field"),
    node("v.prose", "prose"),
    // A surface is a level that declares the files it reads.
    node("v.harness", "harness", { "f.files": [{ t: "str", v: "package.json" }] }),
    node("check.harness", "harness-check", {
      "sys.f.type": [{ t: "ref", v: "tag.check" }],
      "f.surface": [{ t: "ref", v: "v.harness" }],
      "f.evidence": [{ t: "str", v: "harness/tests/check.test.ts" }],
      "f.invocation": [{ t: "str", v: "bun run harness" }],
      "f.blocking": [{ t: "bool", v: true }],
    }),
    node("rule.one", "One rule", {
      "sys.f.type": [{ t: "ref", v: "tag.rule" }],
      "f.home": [{ t: "str", v: "AGENTS.md#one-rule" }],
      "f.enforcement": [{ t: "ref", v: "v.harness" }],
      "f.check": [{ t: "ref", v: "check.harness" }],
    }),
  ];
  return {
    nodes,
    files: new Map([
      ["AGENTS.md", "# One rule\n"],
      ["harness/tests/check.test.ts", "test"],
      ["package.json", '{"scripts":{"verify":"bun run lint && bun run harness"}}'],
    ]),
    queries: [],
  };
}

function updateNode(nodes: KbNode[], id: string, update: (node: KbNode) => KbNode): void {
  const index = nodes.findIndex((entry) => entry.id === id);
  const current = nodes[index];
  if (current !== undefined) nodes[index] = update(current);
}

function invocationFixture(path: string, source: string, invocation: string): Fixture {
  const input = fixture();
  input.files.set(path, source);
  updateNode(input.nodes, "v.harness", (level) => ({
    ...level,
    props: { "f.files": [{ t: "str", v: path }] },
  }));
  updateNode(input.nodes, "check.harness", (check) => ({
    ...check,
    props: { ...check.props, "f.invocation": [{ t: "str", v: invocation }] },
  }));
  return input;
}

function audit(input: Fixture): Promise<readonly Finding[]> {
  const { ctx } = fixtureContext(input.nodes);
  return Effect.runPromise(checkAuditEffect({}).pipe(Effect.provide(auditLayer(ctx, input)))).then(
    (output) => output.findings,
  );
}

/** Takes from `input` the file its rules name as their home. */
const homeless = (input: Fixture) => input.files.delete("AGENTS.md");

describe("ext.check.audit", () => {
  test("reports check-missing", () => {
    const input = fixture();
    updateNode(input.nodes, "rule.one", (rule) => ({
      ...rule,
      props: {
        ...rule.props,
        "f.check": [{ t: "ref", v: "check.absent" }],
        "f.enforcement": [{ t: "ref", v: "v.prose" }],
      },
    }));
    return audit(input).then((findings) => {
      expect(findings.map((finding) => finding.kind)).toContain("check-missing");
      return undefined;
    });
  });

  test("reports evidence-missing", () => {
    const input = fixture();
    input.files.delete("harness/tests/check.test.ts");
    return audit(input).then((findings) => {
      expect(findings.map((finding) => finding.kind)).toContain("evidence-missing");
      return undefined;
    });
  });

  test.each([
    ["package.json", '{"scripts":{"verify":"bun run lint && bun run test:ui"}}', "bun run test"],
    [
      "package.json",
      '{"description":"bun run harness","scripts":{"verify":"bun run lint"}}',
      "bun run harness",
    ],
    [".githooks/pre-commit", "# bun run harness\necho bun run harness\n", "bun run harness"],
    [".githooks/pre-commit", "cat <<-'EOF'\n\tbun run test\n\tEOF\n", "bun run test"],
    [".githooks/pre-commit", "[[ x < bun && run == test ]]\n", "bun"],
    [
      ".githooks/pre-commit",
      "'$repo_root/intent/gate.sh' record git-commit",
      '"$repo_root/intent/gate.sh" record git-commit',
    ],
    [
      ".github/workflows/validate.yml",
      "jobs:\n  verify:\n    steps:\n      - name: bun run test\n        run: bun run test:ui # bun run test\n",
      "bun run test",
    ],
    [".oxlintrc.json", '{"rules":{"typescript/no-explicit-any":"error"}}', "no-explicit-any"],
    [
      ".oxlintrc.json",
      '{"rules":{"typescript/no-explicit-any":"off"}}',
      "typescript/no-explicit-any",
    ],
  ])("reports a lookalike invocation in %s as unwired", (path, source, invocation) => {
    const input = invocationFixture(path, source, invocation);
    return audit(input).then((findings) => {
      expect(findings.map((finding) => finding.kind)).toEqual(["invocation-unwired"]);
      return undefined;
    });
  });

  test.each([
    [
      ".githooks/pre-commit",
      '(cd "$snapshot" && in_snapshot bin/kb docs check)',
      "in_snapshot bin/kb docs check",
    ],
    [
      ".githooks/pre-commit",
      '"$repo_root/intent/gate.sh" record git-commit',
      '"$repo_root/intent/gate.sh" record git-commit',
    ],
    [
      ".github/workflows/validate.yml",
      'jobs:\n  core:\n    steps:\n      - run: |\n          bun run test --shard="$SHARD"\n',
      "bun run test",
    ],
    [
      ".oxlintrc.json",
      '{"rules":{"typescript/no-explicit-any":"error"}}',
      "typescript/no-explicit-any",
    ],
    [
      "package.json",
      JSON.stringify({ scripts: { verify: '"bun" run harness' } }),
      "bun run harness",
    ],
    [".githooks/pre-commit", '"bu"n "run" test', "bun run test"],
  ])("recognizes an invocation in %s", (path, source, invocation) =>
    audit(invocationFixture(path, source, invocation)).then((findings) => {
      expect(findings).toEqual([]);
      return undefined;
    }),
  );

  test("a surface reads the files its option node declares, and only those", () => {
    const input = fixture();
    input.files.set("package.json", '{"scripts":{"verify":"bun run lint"}}');
    input.files.set(".githooks/pre-commit", "bun run harness");
    updateNode(input.nodes, "v.harness", (level) => ({
      ...level,
      props: { "f.files": [{ t: "str", v: ".githooks/pre-commit" }] },
    }));
    return audit(input).then((findings) => {
      expect(findings).toEqual([]);
      return undefined;
    });
  });

  test("a level that declares no files is no surface: a check on it is unwired", () => {
    const input = fixture();
    updateNode(input.nodes, "v.harness", (level) => ({ ...level, props: {} }));
    return audit(input).then((findings) => {
      expect(findings.map((finding) => finding.kind)).toContain("invocation-unwired");
      return undefined;
    });
  });

  test("reports enforcement-stale", () => {
    const input = fixture();
    updateNode(input.nodes, "rule.one", (rule) => ({
      ...rule,
      props: { ...rule.props, "f.enforcement": [{ t: "ref", v: "v.prose" }] },
    }));
    return audit(input).then((findings) => {
      expect(findings.map((finding) => finding.kind)).toContain("enforcement-stale");
      return undefined;
    });
  });

  test("reports gate-and-check", () => {
    const input = fixture();
    updateNode(input.nodes, "rule.one", (rule) => ({
      ...rule,
      props: { ...rule.props, "f.gate": [{ t: "str", v: "future gate" }] },
    }));
    return audit(input).then((findings) => {
      expect(findings.map((finding) => finding.kind)).toContain("gate-and-check");
      return undefined;
    });
  });

  test("reports home-broken", () => {
    const input = fixture();
    updateNode(input.nodes, "rule.one", (rule) => ({
      ...rule,
      props: { ...rule.props, "f.home": [{ t: "str", v: "AGENTS.md#missing" }] },
    }));
    return audit(input).then((findings) => {
      expect(findings.map((finding) => finding.kind)).toContain("home-broken");
      return undefined;
    });
  });

  test("a heading's anchor keeps its underscores, as GitHub's does", () => {
    const input = fixture();
    input.files.set("AGENTS.md", "# One rule\n\n## The `snake_case` rule — kept\n");
    updateNode(input.nodes, "rule.one", (rule) => ({
      ...rule,
      props: { ...rule.props, "f.home": [{ t: "str", v: "AGENTS.md#the-snake_case-rule--kept" }] },
    }));
    return audit(input).then((findings) => {
      expect(findings).toEqual([]);
      return undefined;
    });
  });

  test("an https home in another repository resolves by its form alone", () => {
    const input = fixture();
    updateNode(input.nodes, "rule.one", (rule) => ({
      ...rule,
      props: {
        ...rule.props,
        "f.home": [{ t: "str", v: "https://github.com/popemkt/kb/blob/main/AGENTS.md#one-rule" }],
      },
    }));
    return audit(input).then((findings) => {
      expect(findings).toEqual([]);
      return undefined;
    });
  });

  test("a URL home that is not https with a host is home-broken", () => {
    const homes = ["http://example.com/AGENTS.md", "https://", "mailto:someone@example.com"];
    return Promise.all(
      homes.map((home) => {
        const input = fixture();
        updateNode(input.nodes, "rule.one", (rule) => ({
          ...rule,
          props: { ...rule.props, "f.home": [{ t: "str", v: home }] },
        }));
        return audit(input).then((findings) => findings.map((finding) => finding.kind));
      }),
    ).then((kinds) => {
      expect(kinds).toEqual([["home-broken"], ["home-broken"], ["home-broken"]]);
      return undefined;
    });
  });

  test("sync followed by audit is clean", () => {
    const input = fixture();
    updateNode(input.nodes, "rule.one", (rule) => ({
      ...rule,
      props: { ...rule.props, "f.enforcement": [{ t: "ref", v: "v.prose" }] },
    }));
    // What sync writes goes through the host's `GraphWrites`; the decision
    // is this family's, so it is checked here on the graph it would leave.
    const upserts = enforcementSyncs(buildCheckModel(StoreState.of(input.nodes)), AT);
    expect(upserts.map((entry) => entry.id)).toEqual(["rule.one"]);
    const synced = { ...input, nodes: applyTx(input.nodes, { upserts, deletes: [] }) };
    return audit(synced).then((findings) => {
      expect(findings).toEqual([]);
      return undefined;
    });
  });

  test("an enforcement level is a CHILD of the field — a loose node is not one", () => {
    // The option set is the parenting, not a supertag. A node named "harness"
    // that is not the field's child cannot be the value sync writes back, so
    // sync must find nothing rather than pick a lookalike out of the graph.
    const input = fixture();
    updateNode(input.nodes, "f.enforcement", (field) => ({ ...field, children: ["v.prose"] }));
    updateNode(input.nodes, "rule.one", (rule) => ({
      ...rule,
      props: { ...rule.props, "f.enforcement": [{ t: "ref", v: "v.prose" }] },
    }));
    expect(enforcementSyncs(buildCheckModel(StoreState.of(input.nodes)), AT)).toEqual([]);
  });

  test("a saved query that matches node text is ref-by-text: the red case the repo is proved against", async () => {
    const input = fixture();
    input.queries.push({ name: "todos", edn: '[:find ?n :where [?n :node/text "todo"]]' });
    input.queries.push({
      name: "by-id",
      edn: '[:find ?n :where [?n :f/sys.f.type ?t] [?t :node/id "tag.check"]]',
    });
    expect(await audit(input)).toEqual([
      {
        kind: "ref-by-text",
        at: ".kb/queries/todos.edn",
        message: `.kb/queries/todos.edn matches node text against "todo"; name the node by :node/id`,
      },
    ]);
  });

  test("a query held in any node's value is read, a query node's and a check's alike", async () => {
    const input = fixture();
    input.nodes.push(
      node("q.todo", "Todos", {
        "sys.f.query": [{ t: "str", v: '[:find ?n :where [?n :node/text ?t] [(= ?t "todo")]]' }],
      }),
    );
    updateNode(input.nodes, "check.harness", (check) => ({
      ...check,
      props: {
        ...check.props,
        "f.invocation": [{ t: "str", v: '[:find ?n :where [?n :node/text "done"]]' }],
      },
    }));
    const found = (await audit(input)).filter((finding) => finding.kind === "ref-by-text");
    expect(found.map((finding) => finding.at)).toEqual(["check.harness", "q.todo"]);
  });

  // What the rule says it counts (AGENTS.md → Extensions), though a query compares by more.
  test("a pattern, `=` and `not=` name by text; a set, a value given and a lookup ref are not counted", async () => {
    const input = fixture();
    const asking = (id: string, where: string) =>
      node(id, id, { "sys.f.query": [{ t: "str", v: `[:find ?n :where ${where}]` }] });
    input.nodes.push(
      asking("q.pattern", '[?n :node/text "todo"]'),
      asking("q.equal", '[?n :node/text ?t] [(= ?t "todo")]'),
      asking("q.unequal", '[?n :node/text ?t] [(not= ?t "todo")]'),
      asking("q.set", '[?n :node/text ?t] [(contains? #{"todo" "gap"} ?t)]'),
      asking("q.given", '[(ground "todo") ?t] [?n :node/text ?t]'),
      asking("q.lookup", '[[:node/text "todo"] :node/child ?n]'),
    );
    const found = (await audit(input)).filter((finding) => finding.kind === "ref-by-text");
    expect(found.map((finding) => finding.at).toSorted()).toEqual([
      "q.equal",
      "q.pattern",
      "q.unequal",
    ]);
  });

  test("search, ids, and prose that quotes a clause are not ref-by-text", async () => {
    const input = fixture();
    input.nodes.push(
      node("q.search", "Search", {
        "sys.f.query": [
          {
            t: "str",
            v: '[:find ?n :where [?n :node/text ?t] [(clojure.string/includes? ?t "todo")]]',
          },
        ],
        "f.home": [{ t: "str", v: 'it used [?n :node/text "todo"] once' }],
      }),
    );
    expect(await audit(input)).toEqual([]);
  });

  test("a view filter that names its field, or a reference field's value, by text is ref-by-text", async () => {
    const input = fixture();
    const filtered = (edn: string, id: string) =>
      node(id, id, { [SYSTEM_IDS.viewFilterField]: [{ t: "str", v: edn }] });
    input.nodes.push(
      filtered('{:field surface :eq "v.harness"}', "frame.field-text"),
      filtered('{:field f.surface :eq "harness"}', "frame.value-text"),
      filtered('{:field f.surface :eq "v.harness"}', "frame.by-id"),
      filtered('{:field f.evidence :eq "harness/tests/check.test.ts"}', "frame.plain-value"),
      filtered('{:text "harness"}', "frame.contains"),
    );
    const found = (await audit(input)).filter((finding) => finding.kind === "ref-by-text");
    expect(found.map((finding) => finding.at)).toEqual(["frame.field-text", "frame.value-text"]);
  });

  test("a rule in Trash is not audited, and a check there holds no rule", async () => {
    const trashed = (id: string) => ({ ...node(SYSTEM_IDS.trash, "Trash"), children: [id] });
    const kinds = async (id: string, change: (input: Fixture) => void) => {
      const input = fixture();
      input.nodes.push(trashed(id));
      change(input);
      return (await audit(input)).map((finding) => finding.kind);
    };
    expect(await kinds("note", homeless)).toEqual(["home-broken"]);
    expect(await kinds("rule.one", homeless)).toEqual([]);
    expect(await kinds("check.harness", () => {})).toEqual(["check-missing"]);
    // The tag in Trash still says what is a rule.
    expect(await kinds("tag.rule", homeless)).toEqual(["home-broken"]);
  });

  test("a query by text in Trash is not ref-by-text, and a field there gives up its name", async () => {
    const byText = '[:find ?n :where [?n :node/text "todo"]]';
    const input = fixture();
    // They stand first, as what is older does.
    input.nodes.unshift(
      node("q.gone", "Old", { "sys.f.query": [{ t: "str", v: byText }] }),
      typed("f.gone", "home", "sys.field"),
    );
    expect((await audit(input)).map((finding) => finding.kind)).toContain("ref-by-text");
    input.nodes.push({ ...node(SYSTEM_IDS.trash, "Trash"), children: ["q.gone", "f.gone"] });
    expect(await audit(input)).toEqual([]);
  });

  test("audit is pure", () => {
    const input = fixture();
    const { ctx, log } = fixtureContext(input.nodes);
    const before = canonicalJsonl(ctx.nodes);
    return Effect.runPromise(
      checkAuditEffect({}).pipe(Effect.provide(auditLayer(ctx, input))),
    ).then(() => {
      expect(canonicalJsonl(ctx.nodes)).toBe(before);
      expect(log.head).toBe(0);
      return undefined;
    });
  });
});

// Built, not written out: this file is scanned too, and a literal marker
// here would name these fixture ids in the real store.
const mark = (id: string) => ["GAP ", "[[", id, "]]"].join("");

describe("ext.check.gaps", () => {
  const gapNodes = [
    typed("tag.gap", "gap", "sys.tag"),
    typed("f.status", "status", "sys.field"),
    typed("gap.open", "GAP: still deferred", "tag.gap", { "f.status": [{ t: "str", v: "todo" }] }),
    typed("gap.done", "GAP: closed", "tag.gap", { "f.status": [{ t: "str", v: "done" }] }),
    typed("gap.trashed", "GAP: thrown away", "tag.gap"),
    { ...node(SYSTEM_IDS.trash, "Trash"), children: ["gap.trashed"] },
    node("note", "a plain node"),
  ];

  function gaps(files: Record<string, string>, listed: readonly string[] = Object.keys(files)) {
    const { ctx } = fixtureContext(gapNodes);
    return Effect.runPromise(
      checkGapsEffect({ files: [...listed] }).pipe(
        Effect.provide(Layer.mergeAll(kbCtxLayer(ctx), fileLayer(new Map(Object.entries(files))))),
      ),
    );
  }

  test("a marker naming an open #gap is clean, and the scan counts what it read", async () => {
    const out = await gaps({ "a.ts": `// ${mark("gap.open")}\nconst x = 1;\n`, "b.nix": "{ }\n" });
    expect(out).toEqual({ clean: true, scanned: 2, markers: 1, findings: [] });
  });

  test("a missing, trashed, untagged or closed gap is a finding at its line", async () => {
    const out = await gaps({
      "a.ts": `x\n// ${mark("gap.absent")}\n`,
      "b.sh": `# ${mark("note")}\n`,
      "c.css": `/* ${mark("gap.done")} */\n`,
      "d.ts": `// ${mark("gap.trashed")}\n`,
    });
    expect(out.clean).toBe(false);
    expect(out.findings.map((f) => [f.kind, f.file, f.line, f.id])).toEqual([
      ["gap-missing", "a.ts", 2, "gap.absent"],
      ["gap-untagged", "b.sh", 1, "note"],
      ["gap-closed", "c.css", 1, "gap.done"],
      ["gap-missing", "d.ts", 1, "gap.trashed"],
    ]);
  });

  test("a store that defines no #gap tag fails every marker closed", async () => {
    const { ctx } = fixtureContext(gapNodes.filter((entry) => entry.id !== "tag.gap"));
    const out = await Effect.runPromise(
      checkGapsEffect({ files: ["a.ts"] }).pipe(
        Effect.provide(
          Layer.mergeAll(kbCtxLayer(ctx), fileLayer(new Map([["a.ts", mark("gap.open")]]))),
        ),
      ),
    );
    expect(out.findings.map((f) => f.kind)).toEqual(["gap-untagged"]);
  });

  test("a listed file that is not there is a finding, never a skip", async () => {
    const out = await gaps({ "a.ts": "" }, ["a.ts", "gone.ts", "../outside.ts"]);
    expect(out.findings.map((f) => [f.kind, f.file])).toEqual([
      ["file-unreadable", "gone.ts"],
      ["file-unreadable", "../outside.ts"],
    ]);
  });
});
