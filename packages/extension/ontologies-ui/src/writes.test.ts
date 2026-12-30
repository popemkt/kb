import { afterEach, expect, it, vi } from "vitest";
import { testBrowserHost, testHostPlugin } from "@kb/ui-test-kit";
import { syncUiPlugins, wireToOutlineMap } from "@kb/ui-sdk";
import { ONTOLOGY_IDS as ids } from "@kb/ontologies";
import { defineOntology, excludeMember, extendOntology, setDefinition } from "./writes";

afterEach(() => syncUiPlugins([]));

it("creates an ordinary top-level tagged node", async () => {
  const { writes } = testBrowserHost();
  const add = vi.spyOn(writes, "addMatchingNode").mockResolvedValue("o");
  expect(await defineOntology(writes)).toBe("o");
  expect(add).toHaveBeenCalledWith({
    text: "New ontology",
    parent: null,
    tags: [ids.ontologyTag],
    props: [],
  });
});

it("writes a veto and removes the pin together, and refuses an extends cycle", async () => {
  const host = testBrowserHost();
  const value = { t: "ref", v: "b" } as const;
  const node = {
    id: "a",
    text: "A",
    children: [],
    createdAt: "now",
    updatedAt: "now",
    props: { [ids.ontoMemberField]: [value], [ids.ontoExtendsField]: [value] },
  };
  host.setNodes(wireToOutlineMap([node, { ...node, id: "b", props: {} }]).values());
  syncUiPlugins([testHostPlugin(host)]);
  const { writes } = host;
  const set = vi.spyOn(writes, "updateProp");
  const remove = vi.spyOn(writes, "removeProp");
  const together = vi.spyOn(writes, "together").mockImplementation((fn) => fn(writes));
  await excludeMember("a", "b");
  expect(together).toHaveBeenCalledTimes(1);
  expect(set).toHaveBeenCalledWith("a", ids.ontoExcludeField, value);
  expect(remove).toHaveBeenCalledWith("a", ids.ontoMemberField, value);
  await setDefinition("a", ids.ontoQueryField, "[:find ?e]");
  expect(set).toHaveBeenCalledWith(
    "a",
    ids.ontoQueryField,
    { t: "str", v: "[:find ?e]" },
    undefined,
  );
  await extendOntology("b", "a");
  expect(set).toHaveBeenCalledTimes(2);
});
