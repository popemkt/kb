/**
 * What a repository extension's page half reads of the graph and calls, as
 * `kb-ext-sdk/page` serves it (`PAGE_EXTENSION_SDK`): a node and a query's
 * rows, live as the graph moves; a call through the page's one invoke path;
 * and whether an action the server may not offer is available, from the
 * server's manifest, live as it is read again. The surface's types are held
 * to these values by `page-surface-bridge.test.ts`.
 */
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DecidedEntry, WireNode } from "@kb/contracts";
import { SYSTEM_IDS } from "@kb/model";
import { derivedWith, syncUiPlugins, wireToOutlineMap } from "@kb/ui-sdk";
import {
  answersOver,
  DatascriptIndex,
  installDomGlobals,
  testBrowserHost,
  testHostPlugin,
  type InstalledDom,
} from "@kb/ui-test-kit";
import { PAGE_EXTENSION_SDK } from "./page-extension-sdk";

const { useNode, useQuery, invokeAction, useActionAvailable } = PAGE_EXTENSION_SDK;

const AT = "2026-12-13T00:00:00.000Z";
const GROUP_TAG = "t.group";
const AMOUNT = "f.amount";
const wire = (id: string, text: string, props: WireNode["props"] = {}): WireNode => ({
  id,
  text,
  props,
  children: [],
  createdAt: AT,
  updatedAt: AT,
});
const GRAPH: readonly WireNode[] = [
  wire(GROUP_TAG, "group", { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }] }),
  wire(AMOUNT, "amount"),
  wire("n.trip", "Trip", {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: GROUP_TAG }],
    [AMOUNT]: [{ t: "num", v: 1250 }],
  }),
];
/** Every node tagged with the group tag, named by the tag's id. */
const GROUPS = `[:find ?id :where [?t :node/id "${GROUP_TAG}"] [?n :f/${SYSTEM_IDS.typeField} ?t] [?n :node/id ?id]]`;

const entry = (id: string, decision: DecidedEntry["decision"] = "allow"): DecidedEntry => ({
  id,
  title: id,
  description: id,
  mode: { kind: "read" },
  inputSchema: {},
  outputSchema: {},
  decision,
});

let actions: readonly DecidedEntry[] | null = null;
const manifestReaders = new Set<() => void>();
const serve = (next: readonly DecidedEntry[] | null) => {
  actions = next;
  for (const reader of manifestReaders) reader();
};
const calls: { readonly id: string; readonly input: unknown }[] = [];
const queries = answersOver(new DatascriptIndex([...GRAPH], { derived: derivedWith({}) }));
const host = testBrowserHost({
  queries: () => queries,
  invoke: (id, input) => {
    calls.push({ id, input });
    return Promise.resolve({ status: "succeeded", id, output: { drafted: true } });
  },
  actions: () => actions,
  subscribeManifest: (listener) => {
    manifestReaders.add(listener);
    return () => manifestReaders.delete(listener);
  },
});
host.setNodes(wireToOutlineMap([...GRAPH]).values());

const turns = async () => {
  for (let turn = 0; turn < 4; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

describe("kb-ext-sdk/page's graph reads and calls (component)", () => {
  let dom: InstalledDom;
  let container: HTMLElement;
  let root: Root;

  beforeAll(() => {
    dom = installDomGlobals();
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    syncUiPlugins([testHostPlugin(host)]);
  });
  afterAll(() => {
    syncUiPlugins([]);
    dom.restore();
  });
  beforeEach(() => {
    container = document.body.appendChild(document.createElement("div"));
    root = createRoot(container);
    calls.length = 0;
    serve(null);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const draw = async (element: ReactElement) => {
    await act(async () => {
      root.render(element);
      await turns();
    });
  };

  it("reads a node by id, its tags and fields by id, and again when the graph moves", async () => {
    function Trip() {
      const node = useNode("n.trip");
      return createElement(
        "p",
        null,
        node === undefined
          ? "none"
          : `${node.text}|${node.tags.join(",")}|${JSON.stringify(node.props[AMOUNT])}`,
      );
    }
    await draw(createElement(Trip));
    expect(container.textContent).toBe(`Trip|${GROUP_TAG}|[{"t":"num","v":1250}]`);
    await act(async () => {
      host.setNodes(
        wireToOutlineMap([
          ...GRAPH.filter(({ id }) => id !== "n.trip"),
          wire("n.trip", "Weekend", { [SYSTEM_IDS.typeField]: [{ t: "ref", v: GROUP_TAG }] }),
        ]).values(),
      );
      await turns();
    });
    expect(container.textContent).toBe(`Weekend|${GROUP_TAG}|undefined`);
  });

  it("answers a query over the graph the page runs on", async () => {
    function Groups() {
      const { rows, error } = useQuery(GROUPS);
      return createElement("p", null, error ?? (rows === null ? "…" : rows.flat().join(",")));
    }
    await draw(createElement(Groups));
    expect(container.textContent).toBe("n.trip");
  });

  it("calls an action through the page's invoke path, and answers its receipt", async () => {
    const receipt = await invokeAction("ext.kitty.draft", { text: "pizza 30" });
    expect(calls).toEqual([{ id: "ext.kitty.draft", input: { text: "pizza 30" } }]);
    expect(receipt).toEqual({
      status: "succeeded",
      id: "ext.kitty.draft",
      output: { drafted: true },
    });
  });

  it("says whether an action is available, unknown until a server answers, and again as it composes anew", async () => {
    function Agent() {
      const available = useActionAvailable("ext.agent.complete");
      return createElement("p", null, String(available));
    }
    await draw(createElement(Agent));
    expect(container.textContent).toBe("null");
    await act(async () => serve([entry("node.get")]));
    expect(container.textContent).toBe("false");
    await act(async () => serve([entry("node.get"), entry("ext.agent.complete")]));
    expect(container.textContent).toBe("true");
    await act(async () => serve([entry("ext.agent.complete", "deny")]));
    expect(container.textContent).toBe("false");
  });
});
