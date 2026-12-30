import { ONTOLOGY_GRAPH_VIEW, ONTOLOGY_IDS } from "@kb/ontologies";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WireNode } from "@kb/contracts";
import { present, SYSTEM_IDS } from "@kb/model";
import { browserHost, syncUiPlugins, wireToOutlineMap, derivedWith } from "@kb/ui-sdk";
import {
  installDomGlobals,
  type InstalledDom,
  testHostPlugin,
  testBrowserHost,
  answersOver,
  GraphIndex,
} from "@kb/ui-test-kit";
import { OntologyScopePicker } from "./surfaces";
import { OntologyPage } from "./ontology-page";

const ISO = "2026-08-23T00:00:00.000Z";

function node(id: string, text: string, props: WireNode["props"] = {}): WireNode {
  return { id, text, props, children: [], createdAt: ISO, updatedAt: ISO };
}

const TAG = "t.svc";

function wire(): WireNode[] {
  return [
    node(TAG, "service", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
    }),
    node("n.a", "tailscaled", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: TAG }],
    }),
    node("n.p", "cloudflare tunnel notes"),
    node("n.x", "old vpn doc"),
    node("o.parent", "Networking", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: ONTOLOGY_IDS.ontologyTag }],
    }),
    node("o.1", "Infrastructure", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: ONTOLOGY_IDS.ontologyTag }],
      [ONTOLOGY_IDS.ontoIncludeField]: [{ t: "ref", v: TAG }],
      [ONTOLOGY_IDS.ontoMemberField]: [{ t: "ref", v: "n.p" }],
      [ONTOLOGY_IDS.ontoExcludeField]: [{ t: "ref", v: "n.x" }],
      [ONTOLOGY_IDS.ontoExtendsField]: [{ t: "ref", v: "o.parent" }],
    }),
  ];
}

function load(nodes: WireNode[]) {
  const queries = answersOver(new GraphIndex(nodes, { derived: derivedWith({}) }));
  const host = testBrowserHost({ wireNodes: () => nodes, queries: () => queries });
  host.setNodes(wireToOutlineMap(nodes).values());
  syncUiPlugins([testHostPlugin(host)]);
}

describe("OntologyPage (component)", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    dom = installDomGlobals();
    load(wire());
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    syncUiPlugins([]);
    dom.restore();
  });

  async function render(id: string): Promise<string> {
    await act(async () => {
      root.render(<OntologyPage ontologyId={id} />);
    });
    return container.innerHTML;
  }

  it("chooses a scope from the graph's all nodes menu", async () => {
    await act(async () => root.render(<OntologyScopePicker view={ONTOLOGY_GRAPH_VIEW} />));
    const trigger = present(
      container.querySelector<HTMLButtonElement>('button[aria-label="Ontology"]'),
      "picker",
    );
    expect(trigger.textContent).toContain("all nodes");
    expect(trigger.getAttribute("aria-haspopup")).toBe("listbox");
    act(() => trigger.click());
    const options = [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    expect(options.map((option) => option.textContent)).toEqual(["Infrastructure", "Networking"]);
    act(() => present(options[0], "first scope").click());
    expect(window.location.pathname).toBe("/o/o.1/graph");
    expect(container.querySelector('[role="listbox"]')).toBeNull();
  });

  it("writes the chosen include tag as a reference", async () => {
    const update = vi.spyOn(browserHost().writes, "updateProp");
    await render("o.parent");
    const trigger = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "tag",
    );
    act(() => present(trigger, "include tag").click());
    const option = present(
      container.querySelector<HTMLElement>('[aria-label="Include tag"] [role="option"]'),
      "service tag",
    );
    act(() => option.click());
    expect(update).toHaveBeenCalledWith("o.parent", ONTOLOGY_IDS.ontoIncludeField, {
      t: "ref",
      v: TAG,
    });
  });

  it("trims a padded query on commit", async () => {
    const update = vi.spyOn(browserHost().writes, "updateProp");
    await render("o.1");
    const editor = present(
      container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Ontology query (EDN)"]'),
      "query",
    );
    act(() => editor.focus());
    act(() => {
      Reflect.set(Object.getPrototypeOf(editor) as object, "value", "   [:find ?e]   ", editor);
      editor.dispatchEvent(new window.Event("input", { bubbles: true }));
      editor.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
    });
    act(() => editor.blur());
    expect(update).toHaveBeenCalledWith(
      "o.1",
      ONTOLOGY_IDS.ontoQueryField,
      { t: "str", v: "[:find ?e]" },
      undefined,
    );
  });

  it("renders a provenance label per member row", async () => {
    const html = await render("o.1");
    expect(html).toContain("tailscaled");
    expect(html).toContain("via #service");
    expect(html).toContain("cloudflare tunnel notes");
    expect(html).toContain("pinned");
  });

  it("offers inline rename of the ontology itself", async () => {
    await render("o.1");
    const input = present(
      container.querySelector<HTMLInputElement>('input[aria-label="Ontology name"]'),
      "name input",
    );
    expect(input.value).toBe("Infrastructure");
  });

  it("renders include and extends chips from the definition props", async () => {
    const html = await render("o.1");
    expect(html).toContain("include");
    expect(html).toContain("#service");
    expect(html).toContain("extends");
    expect(html).toContain("Networking");
    expect(html).toContain("closure");
  });

  it("renders excluded rows with a restore affordance", async () => {
    const html = await render("o.1");
    expect(html).toContain("Excluded");
    expect(html).toContain("old vpn doc");
    expect(html).toContain("Restore old vpn doc");
  });

  it("teaches the empty state instead of rendering a blank page", async () => {
    const html = await render("o.parent");
    expect(html).toContain("Nothing here yet");
    expect(html).toContain("no tags yet");
  });

  it("degrades to a named not-found state for an unknown id", async () => {
    const html = await render("o.nope");
    expect(html).toContain("Ontology not found");
    expect(html).toContain("o.nope");
  });

  it("surfaces resolution warnings on the page", async () => {
    load([
      ...wire(),
      node("o.bad", "Broken", {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: ONTOLOGY_IDS.ontologyTag }],
        [ONTOLOGY_IDS.ontoQueryField]: [{ t: "str", v: "[:find ?id :where" }],
      }),
    ]);
    const html = await render("o.bad");
    expect(html).toContain('data-ontology-page-warnings="true"');
    expect(html).toContain("onto.query failed");
  });
});
