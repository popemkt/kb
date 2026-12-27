import { describe, expect, it } from "vitest";
import type { WireNode } from "@kb/contracts";
import { derivedWith, type EdnRunner, schemaOf } from "@kb/ui-sdk";
import { SYSTEM_IDS } from "@kb/model";
import { GraphIndex } from "@kb/ui-test-kit";
import { bundledSeed } from "@kb/bundled";
import { listPerspectiveNavItems } from "./perspective-nav";
import { GRAPH_IDS } from "@kb/graph";

/** The datalog of `nodes`, read as the page reads its query answers. */
function runOver(nodes: ConstructorParameters<typeof GraphIndex>[0]): EdnRunner {
  const index = new GraphIndex(nodes, { derived: derivedWith({}) });
  return (edn) => index.runDatalog(edn);
}

const wireNode = (id: string, text: string, props: WireNode["props"] = {}): WireNode => ({
  id,
  text,
  props,
  children: [],
  createdAt: "",
  updatedAt: "",
});

/** The props of a view node naming `option`. */
const view = (option: string) => ({
  [SYSTEM_IDS.viewField]: [{ t: "ref" as const, v: option }],
});

describe("the Graph section's selector", () => {
  it("lists graph-perspective nav items", () => {
    // The seed's view options and families: a graph is a view node whose view is a renderer.
    const wire: WireNode[] = [
      ...bundledSeed(),
      wireNode("p1", "Lens A", view("sys.view.graph.tree")),
      wireNode("t1", "A table", view("sys.view.outline.table")),
      wireNode("other", "nope"),
    ];
    const schema = schemaOf({ wireNodes: wire });
    expect(listPerspectiveNavItems(runOver(wire), schema)).toEqual([
      { id: GRAPH_IDS.lensAllMentions, label: "All connections" },
      { id: "p1", label: "Lens A" },
    ]);
    expect(listPerspectiveNavItems(() => [], schema)).toEqual([]);
  });
});
