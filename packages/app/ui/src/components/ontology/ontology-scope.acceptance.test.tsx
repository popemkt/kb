/**
 * End-to-end acceptance for the ontology core, driven through the real App:
 * enter an ontology, see ONLY member nodes and their internal structure, then
 * leave and confirm non-member nodes render exactly as they did before.
 *
 * Needs a real DOM (store hooks + routing + lazy pages), so it lives beside the
 * other `*.component`-class tests and is excluded from the recursive `bun test`.
 */
import { viewOptionNodes } from "@/fixtures/view-fields";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CANVAS_IDS } from "@kb/canvas";
import type { GraphSnapshot, WireNode } from "@kb/contracts";
import { present, SYSTEM_IDS } from "@kb/model";
import { setFetchGraphSnapshot } from "@/api/graph";
import { setPostAction } from "@/api/action";
import { App } from "@/components/App";
import { navigate } from "@kb/ui-sdk";
import { useGraphStore } from "@/stores/graph.store";
import { outlineNodes, useOutlineStore } from "@kb/outline-ui";

const ISO = "2026-08-23T00:00:00.000Z";

function node(
  id: string,
  text: string,
  props: WireNode["props"] = {},
  children: string[] = [],
): WireNode {
  return { id, text, props, children, createdAt: ISO, updatedAt: ISO };
}

const SVC = "t.service";
const ONTO = "o.infra";

/**
 *  #service: "tailscaled" (children: "caddy" [member], "acl file" [NOT])
 *            "caddy"
 *  pinned:   "tunnel notes"
 *  query:    "old vpn doc"
 *  outside:  "shopping list", which is in the Pinned list, "acl file", and
 *            the canvas "office map"
 *  seeded:   the view types, which name the default the scope opens in
 */
function snapshot(): GraphSnapshot {
  return {
    rev: 11,
    nodes: [
      node(SVC, "service", {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
      }),
      node("n.tailscaled", "tailscaled", { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SVC }] }, [
        "n.caddy",
        "n.acl",
      ]),
      node("n.caddy", "caddy", {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: SVC }],
      }),
      node("n.acl", "acl file"),
      node("n.notes", "tunnel notes"),
      node("n.oldvpn", "old vpn doc"),
      node("n.shopping", "shopping list"),
      ...viewOptionNodes,
      node(SYSTEM_IDS.pinnedRoot, "Pinned", {}, ["n.pin"]),
      node("n.pin", "", { [SYSTEM_IDS.refTargetField]: [{ t: "ref", v: "n.shopping" }] }),
      node("n.office", "office map", {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: CANVAS_IDS.canvasTag }],
      }),
      node(ONTO, "Infrastructure", {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.ontologyTag }],
        [SYSTEM_IDS.ontoIncludeField]: [{ t: "ref", v: SVC }],
        [SYSTEM_IDS.ontoMemberField]: [{ t: "ref", v: "n.notes" }],
        [SYSTEM_IDS.ontoQueryField]: [
          {
            t: "str",
            v: '[:find ?id :where [?n :node/text "old vpn doc"] [?n :node/id ?id]]',
          },
        ],
      }),
    ],
  };
}

/** Flush pending microtasks (async effects, Suspense commits). */
async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

describe("ontology scope (acceptance)", () => {
  let dom: Window;
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    dom = new Window({ url: "http://localhost/" });
    const g = globalThis as Record<string, unknown>;
    g.window = dom;
    g.document = dom.document;
    g.HTMLElement = dom.HTMLElement;
    g.KeyboardEvent = dom.KeyboardEvent;
    g.MouseEvent = dom.MouseEvent;
    g.PointerEvent = dom.MouseEvent;
    g.Node = dom.Node;
    g.ResizeObserver = dom.ResizeObserver;
    g.CSS = { escape: (s: string) => s };
    g.IS_REACT_ACT_ENVIRONMENT = true;
    g.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    // Never open a socket from a test; the store is driven directly.
    g.WebSocket = class {
      close(): void {}
      send(): void {}
      addEventListener(): void {}
      removeEventListener(): void {}
    };
    setFetchGraphSnapshot(() => Promise.resolve(snapshot()));
    setPostAction(() => Promise.resolve({ status: "succeeded", id: "stub", output: {}, rev: 2 }));
  });

  afterAll(() => {
    setFetchGraphSnapshot(null);
    setPostAction(null);
  });

  beforeEach(async () => {
    dom.history.pushState({}, "", "/");
    container = dom.document.createElement("div") as unknown as HTMLDivElement;
    dom.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
    await act(async () => {
      root.render(<App />);
    });
    // Settle the async loadGraph() effect.
    await settle();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function goto(path: string): Promise<void> {
    await act(async () => {
      navigate(path);
    });
    await settle();
  }

  function rowTexts(): string[] {
    return [...container.querySelectorAll("[data-instance-key]")].map((el) =>
      el.textContent.trim(),
    );
  }

  it("loads the workspace unscoped, showing member and non-member nodes alike", () => {
    const store = useGraphStore.getState();
    expect(store.loadSource).toBe("api");
    expect(store.rev).toBe(11);
    expect(store.ontologyId).toBeNull();
    const texts = rowTexts().join("\n");
    expect(texts).toContain("tailscaled");
    expect(texts).toContain("shopping list");
    expect(texts).toContain("old vpn doc");
  });

  it("entering an ontology shows only members and their internal structure", async () => {
    await goto("/o/o.infra/outline");

    const store = useOutlineStore.getState();
    const graph = useGraphStore.getState();
    expect(graph.ontologyId).toBe(ONTO);
    const members = present(graph.ontologyMembers, "ontology members");
    expect([...members].toSorted()).toEqual(["n.caddy", "n.notes", "n.oldvpn", "n.tailscaled"]);

    // Every rendered row is a member (the ontology itself is the scope root).
    for (const id of store.getVisibleNodes()) {
      expect(members.has(id)).toBe(true);
    }

    const texts = rowTexts().join("\n");
    expect(texts).toContain("tailscaled");
    expect(texts).toContain("tunnel notes");
    expect(texts).toContain("old vpn doc");
    // Non-members are gone — including a member's non-member child.
    expect(texts).not.toContain("shopping list");
    expect(texts).not.toContain("acl file");

    // The scope chip states identity, size, and an exit path.
    const bar = present(container.querySelector("[data-ontology-scope-bar]"), "scope bar");
    expect(bar.textContent).toContain("Infrastructure");
    expect(bar.textContent).toContain("4 members");
    expect(bar.textContent).toContain("Exit");
  });

  it("keeps a member's internal parent/child link inside the scope", async () => {
    await goto("/o/o.infra/outline");
    const nodes = outlineNodes();
    // caddy was tailscaled's child and both are members: the link survives.
    const tailscaled = present(nodes.get("n.tailscaled"), "n.tailscaled");
    const caddy = present(nodes.get("n.caddy"), "n.caddy");
    expect(tailscaled.children).toEqual(["n.caddy"]);
    expect(caddy.parentId).toBe("n.tailscaled");
    // The non-member child is not merely hidden — it is absent.
    expect(nodes.has("n.acl")).toBe(false);
  });

  it("scopes search and the graph projection to members", async () => {
    await goto("/o/o.infra/outline");
    expect(useGraphStore.getState().search("shopping")).toEqual([]);
    expect(
      useGraphStore
        .getState()
        .search("caddy")
        .map((r) => r.id),
    ).toEqual(["n.caddy"]);

    const { extractLensGraph } = await import("@kb/graph-ui");
    const s = useGraphStore.getState();
    const graph = await present(s.queries, "replica queries").settle((run) =>
      extractLensGraph(
        run,
        s.wireNodes,
        {
          id: "p",
          label: "p",
          query: "",
          renderer: "force2d",
          colorBy: "tag",
          sizeBy: "degree",
          edgeKinds: ["child"],
          maxNodes: 500,
          clusterBy: "none",
          focus: null,
          hops: null,
          layout: "force",
          spread: 150,
          linkDistance: 60,
          showLabels: true,
          edgeLabels: false,
          autorotate: false,
          labelDensity: "medium",
          theme: "matte",
          linkStyle: "straight",
          traceFrom: null,
          traceTo: null,
          tracePaths: null,
        },
        { restrictTo: present(s.ontologyMembers, "ontology members") },
      ),
    );
    expect(graph.nodes.map((n) => n.id).toSorted()).toEqual([
      "n.caddy",
      "n.notes",
      "n.oldvpn",
      "n.tailscaled",
    ]);
    // Only the internal edge survives (tailscaled → acl file is dropped).
    expect(graph.edges).toEqual([
      { source: "n.tailscaled", target: "n.caddy", kind: "child", weight: 1 },
    ]);
  });

  it("keeps the sidebar's pins and canvases inside a scope that holds none of them", async () => {
    const pinned = () => container.querySelector('[role="group"][aria-label="Pinned"]');
    const canvas = () => container.querySelector('button[title="office map"]');
    expect(pinned()?.textContent).toBe("Pinnedshopping list");
    expect(canvas()).not.toBeNull();

    await goto("/o/o.infra/outline");
    expect(outlineNodes().has("n.shopping")).toBe(false);
    expect(pinned()?.textContent).toBe("Pinnedshopping list");
    expect(canvas()).not.toBeNull();

    // Following a pin that is no member leaves the scope.
    const pin = pinned()?.querySelector<HTMLElement>('button[title="shopping list"]');
    await act(async () => present(pin, "the pin").click());
    await settle();
    expect(useGraphStore.getState()).toMatchObject({ ontologyId: null, rootNodeId: "n.shopping" });
  });

  it("leaving the ontology renders non-members exactly as before", async () => {
    const pageContent = () => present(container.querySelector("main"), "page content").innerHTML;
    const before = pageContent();
    const beforeRows = rowTexts();

    await goto("/o/o.infra/outline");
    expect(container.querySelector("[data-ontology-scope-bar]")).not.toBeNull();

    await goto("/");
    expect(useGraphStore.getState().ontologyId).toBeNull();
    expect(container.querySelector("[data-ontology-scope-bar]")).toBeNull();
    expect(rowTexts()).toEqual(beforeRows);
    expect(pageContent()).toBe(before);
  });

  it("renders the ontology page and the ontology list route", async () => {
    // Warm the lazy chunks, then let Suspense commit: the first act() pass
    // renders the fallback, the second the resolved page.
    await import("@/components/ontology/ontology-page");
    await import("@/components/ontology/ontology-list-page");
    await goto("/o/o.infra");
    await settle();
    expect(container.textContent).toContain("include");
    expect(container.textContent).toContain("#service");
    expect(container.textContent).toContain("via #service");
    expect(container.textContent).toContain("pinned");
    expect(container.textContent).toContain("via query");

    await goto("/o");
    await settle();
    expect(useGraphStore.getState().ontologyId).toBeNull();
    expect(container.textContent).toContain("Ontologies");
    expect(container.textContent).toContain("Infrastructure");
  });
});
