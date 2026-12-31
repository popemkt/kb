import { listedOn, type DecidedEntry } from "@kb/contracts";
import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { present } from "@kb/model";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { addDocsView } from "@kb/test-kit";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ACTION_META_KEY, createMcpServer, MCP_WIRE } from "../src/mcp.ts";
import { Effect } from "effect";
import { bunFileSystemLayer } from "@kb/runtime";

const run = <A, E, R>(effect: Effect.Effect<A, E, R>): Promise<A> =>
  Effect.runPromise(effect.pipe(Effect.provide(bunFileSystemLayer)) as Effect.Effect<A, E>);

async function tempRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), "kb-mcp-"));
}

/** An MCP client connected to a fresh server over `root`, and how to close both. */
async function connect(root: string): Promise<{ client: Client; close: () => Promise<void> }> {
  const server = await run(createMcpServer(root));
  const client = new Client({ name: "kb-mcp-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

/** A tool call's one text content, parsed as the JSON it carries. */
async function callJson(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; body: unknown }> {
  const result = await client.callTool({ name, arguments: args });
  const [first] = result.content as { type: string; text: string }[];
  return {
    isError: result.isError === true,
    body: JSON.parse(present(first, "a text content").text),
  };
}

function expectActionToolsListed(
  names: ReadonlySet<string>,
  actions: readonly DecidedEntry[],
): void {
  for (const entry of actions) {
    const tool = entry.id.replaceAll(".", "_");
    expect({ tool, listed: names.has(tool) }).toEqual({
      tool,
      listed: listedOn(MCP_WIRE, entry),
    });
  }
}

describe("MCP surface", () => {
  let root: string;

  beforeEach(async () => {
    root = await tempRoot();
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("a call answers over the saved query files as they stand, not as the server found them", async () => {
    const { client, close } = await connect(root);
    try {
      const file = join(root, ".kb", "queries", "asks.edn");
      const found = async () => {
        const { body } = await callJson(client, "graph_search", { text: "asks" });
        return JSON.stringify(body).includes("sys.query.asks");
      };
      expect(await found()).toBe(false);
      await mkdir(join(root, ".kb", "queries"), { recursive: true });
      await writeFile(file, "[:find ?id :where [?n :node/id ?id]]");
      expect(await found()).toBe(true);
      await rm(file);
      expect(await found()).toBe(false);
    } finally {
      await close();
    }
  });

  test("offers extension impact as a read tool", async () => {
    const { client, close } = await connect(root);
    try {
      const listed = await client.listTools();
      expect(
        listed.tools.find((tool) => tool.name === "extension_impact")?.annotations?.readOnlyHint,
      ).toBe(true);
      expect(await callJson(client, "extension_impact", { name: "code", on: false })).toMatchObject(
        {
          isError: false,
          body: { pauses: [{ plugin: "canvas/scripts", source: "registry" }] },
        },
      );
    } finally {
      await close();
    }
  });

  test("lists the action tools an agent may call; node_add then graph_query", async () => {
    const server = await run(createMcpServer(root));
    const client = new Client({ name: "kb-mcp-test", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);

    const listed = await client.listTools();
    const names = new Set(listed.tools.map((t) => t.name));
    expect(names.has("kb_manifest")).toBe(true);
    expect(listed.tools.find((tool) => tool.name === "ontology_members")).toMatchObject({
      _meta: { [ACTION_META_KEY]: { id: "ontology.members", mode: { kind: "read" } } },
    });
    // A tool cannot carry a person's approval, and an alias is not listed beside its action.
    const manifest = await callJson(client, "kb_manifest", {});
    const actions = (
      manifest.body as {
        actions: DecidedEntry[];
      }
    ).actions;
    expectActionToolsListed(names, actions);
    expect(names.has("notifications_subscribe")).toBe(false);
    expect(names.has("notifications_upcoming")).toBe(true);
    // Locking and unlocking require a person's approval, so an agent's MCP
    // listing leaves them out even though the manifest names them.
    expect(actions.find((entry) => entry.id === "node.lock")?.decision).toBe("ask");
    expect(names.has("node_lock")).toBe(false);

    const nodeAddTool = listed.tools.find((t) => t.name === "node_add");
    expect(nodeAddTool?.annotations?.destructiveHint).toBe(true);
    expect(nodeAddTool?.annotations?.readOnlyHint).toBe(false);
    expect(nodeAddTool?.annotations?.idempotentHint).toBe(false);
    expect(nodeAddTool?.annotations?.openWorldHint).toBe(false);
    // An action that reaches past its root (the person's home store) is MCP's open world.
    const listLocations = listed.tools.find((t) => t.name === "ext_locations_list");
    expect(listLocations?.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: true });

    const graphQueryTool = listed.tools.find((t) => t.name === "graph_query");
    expect(graphQueryTool?.annotations?.readOnlyHint).toBe(true);
    expect(graphQueryTool?.annotations?.destructiveHint).toBe(false);
    expect(graphQueryTool?.annotations?.idempotentHint).toBe(true);
    expect(graphQueryTool?._meta?.[ACTION_META_KEY]).toEqual({
      id: "graph.query",
      mode: { kind: "read" },
    });

    const add = await client.callTool({
      name: "node_add",
      arguments: { text: "hello-mcp" },
    });
    expect(add.isError).toBeFalsy();
    const addText = present(
      (add.content as { type: string; text: string }[])[0],
      "expected (add.content as { type: string; text: string }[])[0]",
    ).text;
    const added = JSON.parse(addText) as { id: string };
    expect(typeof added.id).toBe("string");

    const q = await client.callTool({
      name: "graph_query",
      arguments: {
        query: '[:find ?id :where [?e :node/id ?id] [?e :node/text "hello-mcp"]]',
      },
    });
    expect(q.isError).toBeFalsy();
    const qText = present(
      (q.content as { type: string; text: string }[])[0],
      "expected (q.content as { type: string; text: string }[])[0]",
    ).text;
    const queried = JSON.parse(qText) as { rows: unknown[][] };
    expect(queried.rows.some((r) => r[0] === added.id)).toBe(true);

    const man = await client.callTool({ name: "kb_manifest", arguments: {} });
    expect(man.isError).toBeFalsy();
    const manText = present(
      (man.content as { type: string; text: string }[])[0],
      "expected (man.content as { type: string; text: string }[])[0]",
    ).text;
    const manBody = JSON.parse(manText) as { actions: { id: string }[] };
    expect(manBody.actions.some((a) => a.id === "node.add")).toBe(true);
    expect(manBody.actions.some((a) => a.id === "kb.manifest")).toBe(true);

    await client.close();
    await server.close();
  });

  test("an alias is listed once, under its action's id, and runs by its own name", async () => {
    const { client, close } = await connect(root);
    const names = (await client.listTools()).tools.map(({ name }) => name);
    expect(names).toContain("ext_locations_list");
    expect(names).not.toContain("location_list");
    const byAlias = await callJson(client, "location_list", {});
    const byId = await callJson(client, "ext_locations_list", {});
    expect(byAlias).toEqual({ isError: false, body: byId.body });
    await close();
  });

  test("kb_manifest lists the view catalog, each view's settings as JSON Schema", async () => {
    const { client, close } = await connect(root);
    const { body } = await callJson(client, "kb_manifest", {});
    const { views } = body as {
      views: { id: string; option: string; settings: { properties?: object } }[];
    };
    const board = views.find((v) => v.id === "outline.board");
    expect(board?.option).toBe("sys.view.outline.board");
    expect(Object.keys(board?.settings.properties ?? {})).toContain("groupFieldId");
    await close();
  });

  test("a view node's ui:// resource is an MCP App snapshot with a refresh", async () => {
    const { client, close } = await connect(root);
    const read = await client.readResource({ uri: "ui://kb/view/lens.all-mentions" });
    const [content] = read.contents;
    expect(content?.mimeType).toBe("text/html;profile=mcp-app");
    expect(content?._meta).toEqual({ ui: { prefersBorder: true } });
    const page = content !== undefined && "text" in content ? content.text : "";
    expect(page).toContain('<main id="kb-view">');
    expect(page).toContain("<h1>All connections</h1>");
    expect(page).toMatch(/Snapshot as of <time id="kb-as-of" datetime="\d{4}-/);
    // The refresh asks the host to read this same resource again.
    expect(page).toContain('"ui/initialize"');
    expect(page).toContain('"resourcesRead":"resources/read"');
    expect(page).toContain("send(methods.resourcesRead, read)");
    expect(page).toContain('const read = { uri: "ui://kb/view/lens.all-mentions" };');
    expect(page).toContain('<button id="kb-refresh" type="button" hidden>');
    // The same view as text, for a host that renders no ui:// resource.
    const { body } = await callJson(client, "render_view", {
      id: "lens.all-mentions",
      format: "md",
    });
    expect((body as { content: string }).content).toContain("# All connections");
    await close();
  });

  test("failed action returns isError with code+message, never throws", async () => {
    const server = await run(createMcpServer(root));
    const client = new Client({ name: "kb-mcp-test", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);

    const result = await client.callTool({
      name: "node_get",
      arguments: { id: "missing-node-id" },
    });
    expect(result.isError).toBe(true);
    const text = present(
      (result.content as { type: string; text: string }[])[0],
      "expected (result.content as { type: string; text: string }[])[0]",
    ).text;
    const body = JSON.parse(text) as { code: string; message: string };
    expect(body.code).toBe("not_found");
    expect(body.message.length).toBeGreaterThan(0);

    await client.close();
    await server.close();
  });

  test("graph_query and graph_search say which of what they answer is in Trash, and node_get how", async () => {
    const { client, close } = await connect(root);
    try {
      const call = async (name: string, args: Record<string, unknown>) => {
        const { isError, body } = await callJson(client, name, args);
        expect(isError).toBe(false);
        return body as Record<string, unknown>;
      };
      await call("node_add", { id: "n.kept", text: "pear, kept", parent: null });
      await call("node_add", { id: "n.gone", text: "pear, gone", parent: "n.kept" });
      await call("node_add", { id: "n.gone.child", text: "pear, under it", parent: "n.gone" });
      const query =
        '[:find ?id ?text :where [?n :node/id ?id] [?n :node/text ?text] [(clojure.string/starts-with? ?text "pear")]]';
      const kept = ["n.kept", "pear, kept"];
      const all = [["n.gone", "pear, gone"], ["n.gone.child", "pear, under it"], kept];
      // Nothing is there: nothing is said of it.
      expect(await call("graph_query", { query })).toEqual({ rows: all });
      await call("node_update", { id: "n.gone", parent: "sys.trash" });

      const trashed = ["n.gone", "n.gone.child"];
      expect(await call("graph_query", { query })).toEqual({ rows: all, trashed });
      expect(await call("graph_query", { query, shown: true })).toEqual({ rows: [kept] });
      expect(await call("graph_search", { text: "pear" })).toEqual({ rows: [kept] });
      expect(await call("graph_search", { text: "pear", trashed: true })).toEqual({
        rows: all,
        trashed,
      });
      expect((await call("node_get", { id: "n.gone.child" })).inTrash).toEqual({
        root: "n.gone",
        at: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
        from: "n.kept",
      });

      // What says so is in the tools as an agent reads them, before it asks.
      const { tools } = await client.listTools();
      const described = (name: string) => tools.find((tool) => tool.name === name)?.description;
      expect(described("graph_query")).toContain(
        "trashed lists the ids among them of nodes in Trash",
      );
      expect(described("node_get")).toContain(
        "Of a node in Trash, inTrash says which node went there",
      );
    } finally {
      await close();
    }
  });

  test("node_add explains why an impossible reminder cannot be stored", async () => {
    const { client, close } = await connect(root);
    try {
      const reply = await callJson(client, "node_add", {
        text: "Dentist",
        parent: null,
        props: [{ field: "sys.f.remindAt", value: { t: "str", v: "2027-02-29T15:00:00Z" } }],
      });
      expect(reply.isError).toBe(true);
      expect(JSON.stringify(reply.body)).toContain("real date and time");
    } finally {
      await close();
    }
  });

  test("graph_query with malformed EDN returns isError invalid_input", async () => {
    const server = await run(createMcpServer(root));
    const client = new Client({ name: "kb-mcp-test", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);

    const result = await client.callTool({
      name: "graph_query",
      arguments: { query: "not [valid" },
    });
    expect(result.isError).toBe(true);
    const text = present(
      (result.content as { type: string; text: string }[])[0],
      "expected (result.content as { type: string; text: string }[])[0]",
    ).text;
    const body = JSON.parse(text) as { code: string };
    expect(body.code).toBe("invalid_input");

    await client.close();
    await server.close();
  });

  test("node_add minting a sys.* id returns isError forbidden", async () => {
    const server = await run(createMcpServer(root));
    const client = new Client({ name: "kb-mcp-test", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);

    const result = await client.callTool({
      name: "node_add",
      arguments: { text: "evil", id: "sys.evil" },
    });
    expect(result.isError).toBe(true);
    const text = present(
      (result.content as { type: string; text: string }[])[0],
      "expected (result.content as { type: string; text: string }[])[0]",
    ).text;
    const body = JSON.parse(text) as { code: string };
    expect(body.code).toBe("forbidden");

    await client.close();
    await server.close();
  });

  test("views are ui:// resources and render_view returns html", async () => {
    await Effect.runPromise(
      addDocsView(root, "todos", {
        output: "docs/kb/todos.md",
        query:
          '[:find ?id :where [?n :f/sys.f.type ?tag] [?tag :node/text "todo"] [?n :node/id ?id]]',
        template: "todos",
      }),
    );
    // A docs view that cannot be read leaves the others listed and readable.
    await Effect.runPromise(
      addDocsView(root, "bare", { output: "docs/kb/bare.md", query: "[:find ?id]", template: "" }),
    );

    const server = await run(createMcpServer(root));
    const client = new Client({ name: "kb-mcp-test", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);

    const resources = await client.listResources();
    const uris = resources.resources.map((r) => r.uri);
    // Docs views by name (the unreadable one left out), then view nodes by id.
    expect(uris).toContain("ui://kb/view/todos");
    expect(uris).not.toContain("ui://kb/view/bare");
    expect(uris).toContain("ui://kb/view/lens.all-mentions");
    expect(new Set(resources.resources.map((r) => r.mimeType))).toEqual(
      new Set(["text/html;profile=mcp-app"]),
    );

    const read = await client.readResource({ uri: "ui://kb/view/todos" });
    const first = present(read.contents[0], "expected read.contents[0]");
    expect(first.mimeType).toBe("text/html;profile=mcp-app");
    expect("text" in first && first.text).toContain("<h1>Todos</h1>");

    const rendered = await client.callTool({
      name: "render_view",
      arguments: { name: "todos", format: "md" },
    });
    const text = present(
      (rendered.content as Array<{ text: string }>)[0],
      "expected (rendered.content as Array<{ text: string }>)[0]",
    ).text;
    expect((JSON.parse(text) as { content: string }).content).toContain("# Todos");

    // One in Trash is offered no more, and is read by its uri still.
    const uri = "ui://kb/view/lens.all-mentions";
    const threw = await client.callTool({
      name: "node_update",
      arguments: { id: "lens.all-mentions", parent: "sys.trash" },
    });
    expect(threw.isError).not.toBe(true);
    const left = (await client.listResources()).resources.map((r) => r.uri);
    expect(left).toEqual(uris.filter((each) => each !== uri));
    expect((await client.readResource({ uri })).contents).toHaveLength(1);

    await client.close();
    await server.close();
  });
});
