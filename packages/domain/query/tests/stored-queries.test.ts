/**
 * The queries kb stores, and those this repository holds, are ones kb can
 * edit: each parses into the IR, inside its canonical domain, and what it is
 * printed as prints back to itself. Each can also be shown without what is in
 * Trash (`shownQuery`).
 */
import { isCanonicalIr, type Ir } from "@kb/datalog";
import {
  LIST_ALL_NODES_QUERY,
  LIST_FIELDS_QUERY,
  LIST_TAGS_QUERY,
  backlinksQuery,
  parseEdn,
  printEdn,
  shownQuery,
} from "@kb/query";
import { describe, expect, test } from "bun:test";
import { KB_DIALECT } from "../src/ir/kb-dialect.ts";
import { ednCorpus } from "./edn-corpus.ts";

const isCanonical = (ir: Ir) => ir.kind === "query" && isCanonicalIr(ir, KB_DIALECT);

/** Stored-query shapes enumerated for the migration wave. */
const STORED_QUERIES: { name: string; edn: string }[] = [
  {
    name: "sys.f.query All todos live",
    edn: '[:find ?id ?text :where [?n :f/sys.f.type ?t] [?t :node/text "todo"] [?n :node/id ?id] [?n :node/text ?text]]',
  },
  {
    name: ".kb/queries/todos.edn",
    edn: `[:find ?id ?text
 :where
 [?n :f/sys.f.type ?tag]
 [?tag :node/text "todo"]
 [?tag :f/sys.f.type ?tagType]
 [?tagType :node/id "sys.tag"]
 [?n :node/id ?id]
 [?n :node/text ?text]]`,
  },
  {
    name: "docs view todos",
    edn: '[:find ?id :where [?n :f/sys.f.type ?tag] [?tag :node/text "todo"] [?tag :f/sys.f.type ?tagType] [?tagType :node/id "sys.tag"] [?n :node/id ?id]]',
  },
  {
    name: "docs view rules",
    edn: '[:find ?id :where [?n :f/sys.f.type ?tag] [?tag :node/text "rule"] [?tag :f/sys.f.type ?tagType] [?tagType :node/id "sys.tag"] [?n :node/id ?id]]',
  },
  {
    name: "sys.f.targetQuery onto.extends",
    edn: '[:find ?id :where [?n :f/sys.f.type ?t] [?t :node/id "sys.tag.ontology"] [?n :node/id ?id]]',
  },
  { name: "LIST_FIELDS_QUERY", edn: LIST_FIELDS_QUERY },
  { name: "LIST_TAGS_QUERY", edn: LIST_TAGS_QUERY },
  { name: "LIST_ALL_NODES_QUERY", edn: LIST_ALL_NODES_QUERY },
  { name: "backlinksQuery(sys.tag)", edn: backlinksQuery("sys.tag") },
];

const VIEW_FILTER = '{:field sys.f.type :eq "todo"}';

describe("a query kb stores", () => {
  test("parses as structured IR", () => {
    for (const q of STORED_QUERIES) {
      const ir = parseEdn(q.edn);
      expect(ir.kind).toBe("query");
    }
  });

  test("parses to a canonical IR", () => {
    for (const q of STORED_QUERIES) expect(isCanonical(parseEdn(q.edn))).toBe(true);
  });

  test("is no sys.f.view.filter map, which is raw (not datalog)", () => {
    expect(parseEdn(VIEW_FILTER)).toEqual({ kind: "raw", edn: VIEW_FILTER });
  });
});

describe("a query this repository holds", () => {
  const corpus = ednCorpus();

  test("the corpus is the repo's queries, not an empty list", () => {
    const from = (part: string) => corpus.filter((e) => e.source.includes(part)).length;
    expect(from("seed.golden.jsonl")).toBeGreaterThan(0);
    expect(from(".kb/nodes.jsonl")).toBeGreaterThan(0);
    expect(from(".test.ts")).toBeGreaterThan(10);
    expect(from("/src/")).toBeGreaterThan(0);
  });

  test("each that kb or this repository keeps can be shown without what is in Trash", () => {
    const kept = corpus.filter(({ source }) => !/\/tests?\/|\.test\./.test(source));
    expect(kept.length).toBeGreaterThan(20);
    for (const { source, edn } of kept)
      expect({ source, edn, asIs: shownQuery(edn) === edn }).toEqual({ source, edn, asIs: false });
  });

  test("over the corpus: every query's printed form prints back to itself", () => {
    for (const { source, ir } of corpus) {
      const printed = printEdn(ir);
      const again = parseEdn(printed);
      if (again.kind !== "query") throw new Error(`does not parse: ${printed}`);
      expect({ source, printed: printEdn(again) }).toEqual({ source, printed });
      expect({ source, canonical: isCanonical(ir) }).toEqual({ source, canonical: true });
    }
  });
});
