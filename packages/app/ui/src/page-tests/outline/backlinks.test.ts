import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseInlineSource, present, SYSTEM_IDS } from "@kb/model";
import { derivedWith, queryBacklinks, schemaOf } from "@kb/ui-sdk";
import { GraphIndex } from "@kb/ui-test-kit";
import { fixtureGraph } from "@/api/fixture-graph";
import type { WireNode } from "@kb/contracts";
import { unlinkedMentionsOf } from "@kb/outline-ui";

describe("queryBacklinks", () => {
  let nodes: WireNode[];

  beforeEach(() => {
    nodes = structuredClone(fixtureGraph.nodes);
    const a = present(
      nodes.find((n) => n.id === "n.root-b"),
      "n.root-b",
    );
    a.text = `See [[n.root-a|Ship]] for context`;
  });

  it("finds nodes that mention the target via :node/mentions", () => {
    const db = new GraphIndex(nodes, { derived: derivedWith({}) });
    const hits = queryBacklinks((edn) => db.runDatalog(edn), "n.root-a");
    expect(hits.map((h) => h.id)).toContain("n.root-b");
  });
});

const row = (id: string, text: string, children: string[] = []): WireNode => ({
  id,
  text,
  props: {},
  children,
  createdAt: "2026-08-08T00:00:00.000Z",
  updatedAt: "2026-08-08T00:00:00.000Z",
});

describe("unlinkedMentionsOf", () => {
  it("links a plain span even if earlier occurrences are inside inline markup", () => {
    const wireNodes = [
      row("n.spec", "Write spec"),
      row("n.code", "`write spec`"),
      row("n.bold", "**write spec**"),
      row("n.italic", "*write spec*"),
      row("n.link", "[write spec](https://example.com)"),
      row("n.mixed", "`write spec`, then WRITE SPEC"),
    ];
    const db = new GraphIndex(wireNodes, { derived: derivedWith({}) });
    const matches = unlinkedMentionsOf("n.spec")(
      (edn) => db.runDatalog(edn),
      schemaOf({ wireNodes }),
    );
    expect(matches.map(({ node }) => node.id)).toEqual(["n.mixed"]);
    const linked = present(matches[0], "plain occurrence");
    expect(linked.linkedText).toBe("`write spec`, then [[n.spec|WRITE SPEC]]");
    expect(parseInlineSource(linked.linkedText).map(({ seg }) => seg)).toContainEqual({
      t: "ref",
      id: "n.spec",
      label: "WRITE SPEC",
    });
  });

  it("requires the title at word boundaries and excludes the target tree, existing edges and scaffolding", () => {
    // A field is scaffolding, and no mention is offered in it; a tag is a node like any.
    const schemaNode = row("n.schema", "Write spec");
    schemaNode.props[SYSTEM_IDS.typeField] = [{ t: "ref", v: SYSTEM_IDS.field }];
    const wireNodes = [
      row("n.ancestor", "Write spec planning", ["n.parent"]),
      row("n.parent", "Write spec [[n.spec]]", ["n.spec"]),
      row("n.spec", "Write spec", ["n.child"]),
      row("n.child", "Write spec [[n.spec]]", ["n.grandchild"]),
      row("n.grandchild", "Write spec every day"),
      row("n.valid", "we should write spec soon"),
      row("n.plural", "we should write specs soon"),
      row("n.fused", "rewrite spec soon"),
      row("n.linked", "write spec is [[n.spec|here]]"),
      row("n.other-link", "we should [[n.other|write spec]] soon"),
      row("n.other", "An unrelated node"),
      row("sys.n.internal", "Write spec"),
      schemaNode,
      row("n.proto", "proto"),
      row("n.prototype", "prototype"),
      row("n.proto-match", "A proto."),
      row("n.short", "AI"),
      row("n.short-match", "Try AI"),
    ];
    const db = new GraphIndex(wireNodes, { derived: derivedWith({}) });
    const run = (edn: string) => db.runDatalog(edn);
    const schema = schemaOf({ wireNodes });
    const matches = unlinkedMentionsOf("n.spec")(run, schema);
    expect(matches.map(({ node }) => node.id)).toEqual(["n.valid"]);
    expect(matches.map(({ linkedText }) => linkedText)).toEqual([
      "we should [[n.spec|write spec]] soon",
    ]);
    expect(unlinkedMentionsOf("n.proto")(run, schema).map(({ node }) => node.id)).toEqual([
      "n.proto-match",
    ]);
    expect(unlinkedMentionsOf("n.short")(run, schema)).toEqual([]);
  });

  it("offers none in Trash", () => {
    const wireNodes = [
      row("n.spec", "Write spec"),
      row("n.live", "to write spec"),
      row("n.gone", "once write spec", ["n.under"]),
      row("n.under", "under write spec"),
      row(SYSTEM_IDS.trash, "Trash", ["n.gone"]),
    ];
    const db = new GraphIndex(wireNodes, { derived: derivedWith({}) });
    const matches = unlinkedMentionsOf("n.spec")(
      (edn: string) => db.runDatalog(edn),
      schemaOf({ wireNodes }),
    );
    expect(matches.map(({ node }) => node.id)).toEqual(["n.live"]);
  });

  it("offers a mention in a tag as in any node", () => {
    const tag = row("n.tag", "Things to write spec for");
    tag.props[SYSTEM_IDS.typeField] = [{ t: "ref", v: SYSTEM_IDS.tag }];
    const wireNodes = [row("n.spec", "Write spec"), tag];
    const db = new GraphIndex(wireNodes, { derived: derivedWith({}) });
    const matches = unlinkedMentionsOf("n.spec")(
      (edn: string) => db.runDatalog(edn),
      schemaOf({ wireNodes }),
    );
    expect(matches.map(({ node }) => node.id)).toEqual(["n.tag"]);
  });

  it("scans only the texts a write changed, and answers as a first read does", () => {
    const scans = vi.spyOn(String.prototype, "matchAll");
    const read = unlinkedMentionsOf("n.spec");
    const ask = (wireNodes: WireNode[], reader: typeof read) => {
      const db = new GraphIndex(wireNodes, { derived: derivedWith({}) });
      const schema = schemaOf({ wireNodes });
      scans.mockClear();
      const rows = reader((edn) => db.runDatalog(edn), schema);
      const scanned = scans.mock.calls.filter(([pattern]) => String(pattern).includes("spec"));
      return { rows, scanned: scanned.length };
    };
    const spec = row("n.spec", "Write spec");
    const plain = Array.from({ length: 20 }, (_, i) => row(`n.p${i}`, "nothing to see here"));
    const a = row("n.a", "write spec now");
    const b = row("n.b", "then write spec");
    const typed = { ...row("n.t", "a row being typed in") };
    const moves: { readonly nodes: WireNode[]; readonly scans: number }[] = [
      { nodes: [spec, a, ...plain, typed, b], scans: 24 },
      { nodes: [spec, a, ...plain, { ...typed, text: "a row being typed in." }, b], scans: 1 },
      { nodes: [spec, { ...a, text: "write spec now!" }, ...plain, typed, b], scans: 2 },
      { nodes: [spec, { ...a, text: "write nothing" }, ...plain, typed, b], scans: 1 },
      { nodes: [spec, ...plain, typed], scans: 0 },
      // A row that comes to name it takes its place among the others.
      { nodes: [spec, { ...a, text: "write spec again" }, ...plain, typed, b], scans: 25 },
      // Another title is another question of every row.
      { nodes: [{ ...spec, text: "nothing" }, a, ...plain, typed, b], scans: 24 },
    ];
    for (const [step, { nodes, scans: expected }] of moves.entries()) {
      const { rows, scanned } = ask(nodes, read);
      expect(rows, `move ${step}`).toEqual(ask(nodes, unlinkedMentionsOf("n.spec")).rows);
      expect(scanned, `move ${step}`).toBeLessThanOrEqual(expected);
    }
    scans.mockRestore();
  });
});
