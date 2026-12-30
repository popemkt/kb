import { mapOntologyList } from "../src/bundled.ts";
import { describe, expect, test } from "bun:test";
import {
  LIST_ALL_NODES_QUERY,
  LIST_FIELDS_QUERY,
  LIST_TAGS_QUERY,
  backlinksQuery,
} from "@kb/query";
import { mapBacklinks, mapFieldList, mapSearch, mapTagList } from "../src/map.ts";

const shown = (query: unknown) => ({ id: "graph.query", input: { query, shown: true } });

describe("foundation/query/queries", () => {
  test("list queries target the expected type nodes", () => {
    expect(LIST_FIELDS_QUERY).toContain(':node/id "sys.field"');
    expect(LIST_TAGS_QUERY).toContain(':node/id "sys.tag"');
    expect(LIST_ALL_NODES_QUERY).toContain("[?n :node/id ?id]");
    expect(LIST_ALL_NODES_QUERY).not.toContain("sys.field");
  });

  test("backlinksQuery embeds the target id", () => {
    expect(backlinksQuery("sys.tag")).toContain(':node/id "sys.tag"');
    expect(backlinksQuery("n.root-a")).toContain(':node/id "n.root-a"');
  });

  test("surface mappers ask kb's own queries, as a person is shown them", () => {
    expect(mapFieldList()).toEqual(shown(LIST_FIELDS_QUERY));
    expect(mapTagList()).toEqual(shown(LIST_TAGS_QUERY));
    expect(mapOntologyList()).toEqual(shown(expect.stringContaining("sys.tag.ontology")));
    expect(mapBacklinks("sys.tag")).toEqual(shown(backlinksQuery("sys.tag")));
    // Text search delegates to the graph.search action (native substring
    // filtering), not a CLI-side LIST_ALL_NODES_QUERY + filter.
    expect(mapSearch("todo")).toEqual({
      id: "graph.search",
      input: { text: "todo" },
    });
  });
});
