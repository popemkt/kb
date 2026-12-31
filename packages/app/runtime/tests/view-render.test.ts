/**
 * `render.view` renders a view node by its id through the one render path a
 * docs view's name also takes: a docs view through its template, any other
 * view node as its markdown (the view, its settings, the nodes it shows).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { SYSTEM_IDS, present } from "@kb/model";
import {
  callerRefusal,
  type DecidedEntry,
  ViewCatalog,
  viewDef,
  type KbContext,
  type ViewDef,
} from "@kb/contracts";
import { renderViewNodeEffect } from "@kb/operations";
import { CodeView, codeExtension } from "@kb/code";
import { viewCatalogOf, type ViewCatalogOf } from "@kb/views";
import { kbRuntimeLayer } from "../src/layers.ts";
import { openKb } from "../src/session.ts";
import { IN_PROCESS_WIRE, invoke } from "../src/invoke.ts";

const FRAME = "n.render-frame";
const STATUS = "f.render-status";
const BOARD = {
  filters: [],
  sort: [],
  display: [],
  groupFieldId: STATUS,
  collapsed: [],
  hideEmpty: false,
};

/** What links to "Ship it", and the same without the view nodes among it. */
const LINKS_TO_SHIP =
  '[:find ?id :where [?to :node/id "n.ship"] [?n :node/mentions ?to] [?n :node/id ?id]]';
const NOTES_ON_SHIP = `[:find ?id :where [?to :node/id "n.ship"] [?n :node/mentions ?to] (not [?n :f/${SYSTEM_IDS.viewField} _]) [?n :node/id ?id]]`;

let root: string;
let ctx: KbContext;

async function mustInvoke(id: string, input: unknown): Promise<unknown> {
  const receipt = await invoke(ctx, { id, input });
  if (receipt.status !== "succeeded") throw new Error(`${id}: ${receipt.message}`);
  return receipt.output;
}

async function render(input: Record<string, unknown>): Promise<{ name: string; content: string }> {
  return (await mustInvoke("render.view", input)) as { name: string; content: string };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "kb-view-render-"));
  ctx = await openKb(root);
  await mustInvoke("field.define", { name: "status", id: STATUS });
  await mustInvoke("node.add", { id: FRAME, text: "Todos" });
  await mustInvoke("node.add", { id: "n.ship", text: "Ship it", parent: FRAME });
  await mustInvoke("node.add", { id: "n.test", text: "Test it", parent: FRAME });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("render.view by view node id", () => {
  test("a frame view renders as its view, its settings and its host's rows", async () => {
    await mustInvoke("view.propose", {
      view: "outline.board",
      params: BOARD,
      host: FRAME,
      id: "v.b",
    });
    const md = await render({ id: "v.b", format: "md" });
    expect(md.name).toBe("Board view");
    expect(md.content).toContain(
      "Board view (outline.board), view node v.b, shown for Todos (n.render-frame).",
    );
    expect(md.content).toContain(`- groupFieldId: "${STATUS}"`);
    expect(md.content).toContain("## Rows\n\n- Ship it (n.ship)\n- Test it (n.test)\n");
    const html = await render({ id: "v.b" });
    expect(html.content).toContain("<h2>Rows</h2>");
    expect(html.content).toContain("<li>Ship it (n.ship)</li>");
  });

  test("a graph view renders the nodes its lens query finds", async () => {
    await mustInvoke("node.add", {
      id: "v.graph",
      text: "Shipping",
      props: [
        { field: SYSTEM_IDS.viewField, value: { t: "ref", v: "sys.view.graph.tree" } },
        {
          field: SYSTEM_IDS.lensQueryField,
          value: { t: "str", v: '[:find ?id :where [?n :node/id "n.ship"] [?n :node/id ?id]]' },
        },
      ],
    });
    const md = await render({ id: "v.graph", format: "md" });
    expect(md.content).toContain("# Shipping\n\nTree view (graph.tree), view node v.graph.");
    expect(md.content).toContain("## Nodes\n\n- Ship it (n.ship)\n");
  });

  test("a docs view renders the same by its id as by its name", async () => {
    // A docs view proposed like any other view: its text is its name.
    await mustInvoke("view.propose", {
      view: "docs.markdown",
      params: {
        query: '[:find ?id :where [?n :node/id "n.ship"] [?n :node/id ?id]]',
        template: "todos",
        output: "docs/kb/x.md",
      },
      text: "todos-by-id",
      id: "v.docs",
    });
    const byName = await render({ name: "todos-by-id", format: "md" });
    expect(byName.content).toContain("Ship it");
    expect(await render({ id: "v.docs", format: "md" })).toEqual(byName);
  });

  // DESIGN.md → Refs: an id in a lens is a reference, so the lens is an answer to its own question.
  test("a view of what links to a node shows every view that names it, itself too, unless it says not", async () => {
    await mustInvoke("node.add", { id: "n.note", text: "about [[n.ship]]" });
    const view = async (id: string, option: string, query: string) => {
      const props = [
        { field: SYSTEM_IDS.viewField, value: { t: "ref", v: option } },
        { field: SYSTEM_IDS.lensQueryField, value: { t: "str", v: query } },
      ];
      await mustInvoke("node.add", { id, text: `Shows ${id}`, props });
    };
    const shown = async (id: string) => {
      const { content } = await render({ id, format: "md" });
      return [...content.matchAll(/^- .*\((\S+)\)$/gm)]
        .flatMap(([, node]) => node ?? [])
        .toSorted();
    };
    await view("v.links", "sys.view.graph.tree", LINKS_TO_SHIP);
    expect(await shown("v.links")).toEqual(["n.note", "v.links"]);
    await view("v.others", "sys.view.graph.tree", NOTES_ON_SHIP);
    expect(await shown("v.others")).toEqual(["n.note"]);
    expect(await shown("v.links")).toEqual(["n.note", "v.links", "v.others"]);

    // A generated page gives its template the same rows.
    const page = async (text: string, query: string) => {
      const params = { query, template: "todos", output: `docs/kb/${text}.md` };
      await mustInvoke("view.propose", { view: "docs.markdown", params, text });
      const { content } = await render({ name: text, format: "md" });
      return content.match(/^- .*$/gm)?.toSorted();
    };
    expect(await page("links-page", LINKS_TO_SHIP)).toEqual([
      "- Shows v.links",
      "- Shows v.others",
      "- about Ship it",
      "- links-page",
    ]);
    expect(await page("notes-page", NOTES_ON_SHIP)).toEqual(["- about Ship it"]);
  });

  test("a chart renders as its encoding and its query's rows, and its page as SVG", async () => {
    await mustInvoke("node.add", {
      id: "q.todos",
      text: "Todo texts",
      props: [
        {
          field: SYSTEM_IDS.queryField,
          value: {
            t: "str",
            v: '[:find ?id ?text :where [?f :node/id "n.render-frame"] [?f :node/child ?n] [?n :node/id ?id] [?n :node/text ?text]]',
          },
        },
      ],
    });
    await mustInvoke("view.propose", {
      view: "chart.vega-lite",
      params: {
        spec: {
          mark: "bar",
          encoding: {
            x: { field: "text", type: "nominal" },
            y: { aggregate: "count", type: "quantitative" },
          },
        },
      },
      host: "q.todos",
      id: "v.chart",
    });
    const md = await render({ id: "v.chart", format: "md" });
    expect(md.content).toContain(
      "Chart view (chart.vega-lite), view node v.chart, shown for Todo texts (q.todos).",
    );
    expect(md.content).toContain(
      "## Chart\n\n- mark: bar\n- x: text (nominal)\n- y: count (quantitative)\n",
    );
    expect(md.content).toContain("The rows of Todo texts (q.todos).");
    expect(md.content).toContain("| id | text |\n| --- | --- |\n");
    expect(md.content).toContain("| n.ship | Ship it |");
    expect(md.content).toContain("| n.test | Test it |");
    const html = await render({ id: "v.chart" });
    expect(html.content).toContain("<figure");
    expect(html.content).toContain("<svg");
    expect(html.content).toContain("<td>Ship it</td>");
  });

  test("a chart shown for no query node says it draws nothing, and draws no figure", async () => {
    await mustInvoke("view.propose", {
      view: "chart.vega-lite",
      params: { spec: { mark: "point" } },
      host: FRAME,
      id: "v.lost",
    });
    const md = await render({ id: "v.lost", format: "md" });
    expect(md.content).toContain("Todos (n.render-frame) is no query node with a query");
    expect((await render({ id: "v.lost" })).content).not.toContain("<figure");
  });

  test("a code view an agent proposes renders as its code, its grant and where it runs", async () => {
    const code = 'kb.draw(["p", {}, "```", kb.subject]);';
    await mustInvoke("view.propose", {
      view: "code.view",
      params: { code, grant: { reads: "subject", actions: ["node.update"] } },
      host: FRAME,
      id: "v.code",
    });
    const md = await render({ id: "v.code", format: "md" });
    expect(md.content).toContain("Code view (code.view), view node v.code, shown for Todos");
    expect(md.content).toContain("It runs only in the kb UI, sandboxed");
    expect(md.content).toContain(
      "It reads the node it runs for and the nodes under it, and may call node.update, each only on the node it runs for and the nodes under it.",
    );
    expect(md.content).toContain(`\`\`\`\`js\n${code}\n\`\`\`\``);
  });

  test("a view says itself in the text its catalog contribution carries, else generically", async () => {
    await mustInvoke("view.propose", {
      view: "code.view",
      params: { code: "kb.draw([]);", grant: { reads: "none", actions: [] } },
      host: FRAME,
      id: "v.code",
    });
    const renderWith = (catalog: ViewCatalogOf<ViewDef<unknown>>) =>
      Effect.runPromise(
        renderViewNodeEffect({ id: "v.code" }, "md").pipe(
          Effect.provideService(ViewCatalog, catalog),
          Effect.provide(kbRuntimeLayer(ctx)),
        ),
      );
    // The code view as its family contributes it, its text included, and the same key bare.
    const declared = present(
      codeExtension.views?.find((view) => view.key === CodeView),
      "the code family declares the code view",
    );
    const contributed = (await renderWith(viewCatalogOf([declared]))).content;
    expect(contributed).toContain("It runs only in the kb UI, sandboxed");
    const bare = (await renderWith(viewCatalogOf([viewDef(CodeView)]))).content;
    expect(bare).not.toContain("It runs only in the kb UI");
    expect(bare).toContain("## Settings");
  });

  test("a code view's page draws what its code draws, read-only, as of the render", async () => {
    const code = [
      "const host = await kb.node(kb.subject, 1);",
      "let wrote;",
      'try { await kb.invoke("node.update", { id: kb.subject, text: "changed" }); wrote = "wrote"; }',
      "catch (e) { wrote = e.code; }",
      'kb.draw(["ul", { class: "kids" }, ...host.children.map((c) => ["li", {}, c.text]),',
      '  ["li", { onclick: "x" }, wrote]]);',
    ].join("\n");
    await mustInvoke("view.propose", {
      view: "code.view",
      params: { code, grant: { reads: "subject", actions: ["node.update"] } },
      host: FRAME,
      id: "v.snap",
    });
    const html = await render({ id: "v.snap" });
    expect(html.content).toContain(
      '<figure style="margin:0 0 1rem"><ul class="kids"><li>Ship it</li><li>Test it</li><li>forbidden</li></ul></figure>',
    );
    expect(ctx.index.getNode(FRAME)?.text).toBe("Todos");
  });

  test("a code view's page refuses a write its grant names, and runs a read its grant covers", async () => {
    const code = [
      "let added;",
      'try { await kb.invoke("node.add", { id: "n.sneak", text: "sneak" }); added = "added"; }',
      "catch (e) { added = e.code; }",
      // Spelled in two parts, so the view node holding this code is no match.
      'const found = await kb.invoke("graph.search", { text: "Sh" + "ip it" });',
      'kb.draw(["ul", {}, ["li", {}, added], ["li", {}, String(found.rows.length)]]);',
    ].join("\n");
    await mustInvoke("view.propose", {
      view: "code.view",
      params: { code, grant: { reads: "graph", actions: ["node.add"] } },
      host: FRAME,
      id: "v.guard",
    });
    const before = ctx.nodes.length;
    const html = await render({ id: "v.guard" });
    // The write is refused before the invoke core, so the store gains nothing;
    // the read the grant names runs, and finds the one node it searches for.
    expect(html.content).toContain("<ul><li>forbidden</li><li>1</li></ul>");
    expect(ctx.index.getNode("n.sneak")).toBeUndefined();
    expect(ctx.nodes.length).toBe(before);
  });

  test("a code view's page reaches no write: every write action is refused as its run calls it", async () => {
    const manifest = (await mustInvoke("kb.manifest", {})) as {
      actions: DecidedEntry[];
    };
    const entries = manifest.actions.filter((a) => a.mode.kind !== "read");
    const writes = entries.map((a) => a.id);
    expect(writes.length).toBeGreaterThan(10);
    // Caller admission precedes the read-only check. Every write must hit the right refusal.
    const reasons = Object.fromEntries(
      entries.map((entry) => [entry.id, callerRefusal(entry, IN_PROCESS_WIRE) ?? "may only read"]),
    );
    const code = [
      `const said = [];`,
      `for (const [id,reason] of Object.entries(${JSON.stringify(reasons)})) {`,
      `  try { await kb.invoke(id, { id: kb.subject, parent: kb.subject, canvasId: kb.subject, text: "x" }); said.push(id + ":ran"); }`,
      `  catch (e) { said.push(id + ":" + e.code + ":" + e.message.includes(reason)); }`,
      `}`,
      `kb.draw(["p", {}, said.join(" ")]);`,
    ].join("\n");
    await mustInvoke("view.propose", {
      view: "code.view",
      params: { code, grant: { reads: "graph", actions: writes } },
      host: FRAME,
      id: "v.writes",
    });
    const before = JSON.stringify(ctx.index.storedNodes());
    const html = await render({ id: "v.writes" });
    const said = /<p>([^<]*)<\/p>/.exec(html.content)?.[1]?.split(" ") ?? [];
    expect(said).toEqual(writes.map((id) => `${id}:forbidden:true`));
    // Proposing the view wrote it; the render wrote nothing.
    expect(JSON.stringify(ctx.index.storedNodes())).toBe(before);
  });

  test("a code view's page runs its code untrusted: it reaches no network and no timer", async () => {
    await mustInvoke("view.propose", {
      view: "code.view",
      params: {
        code: 'kb.draw([typeof fetch, typeof XMLHttpRequest, typeof WebSocket, typeof setTimeout].join(","))',
        grant: { reads: "none", actions: [] },
      },
      host: FRAME,
      id: "v.net",
    });
    const html = await render({ id: "v.net" });
    expect(html.content).toContain("undefined,undefined,undefined,undefined");
  });

  test("a code view whose code loops says so on its page", async () => {
    await mustInvoke("view.propose", {
      view: "code.view",
      params: { code: "while (true) {}", grant: { reads: "none", actions: [] } },
      host: FRAME,
      id: "v.loop",
    });
    const html = await render({ id: "v.loop" });
    expect(html.content).toContain("ran longer than 500 ms in one turn and was interrupted");
  });

  test("a node that is no view node, a missing one, or two refs at once are refused", async () => {
    expect(await invoke(ctx, { id: "render.view", input: { id: FRAME } })).toMatchObject({
      status: "failed",
      code: "invalid_input",
    });
    expect(await invoke(ctx, { id: "render.view", input: { id: "n.nobody" } })).toMatchObject({
      status: "failed",
      code: "not_found",
    });
    expect(
      await invoke(ctx, { id: "render.view", input: { id: "v.x", name: "todos" } }),
    ).toMatchObject({ status: "failed", code: "invalid_input" });
  });
});
