// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// A tab whose server goes away keeps working and loses nothing (DESIGN-UI.md
// → Replica sync → Push lane, "A server that is away"; → Delivery, "A tab
// outlives its build"). What is typed stays and is saved once, in order, when
// the server is back. What the page has not loaded yet waits where it goes,
// and never takes away what is on screen; a page that has loaded nothing says
// so, and shows nothing that is not kb's.
import type { APIRequestContext, Page, WebSocketRoute } from "playwright/test";
import { expect, test } from "./harness-test.ts";

const ROOT = "render.fixture.root";

async function invoke<T>(request: APIRequestContext, id: string, input: unknown): Promise<T> {
  const response = await request.post("/api/action", { data: { id, input } });
  const receipt = (await response.json()) as { status: string; message?: string; output?: T };
  expect(receipt.status, receipt.message).toBe("succeeded");
  return receipt.output as T;
}

const add = async (request: APIRequestContext, text: string, parent: string): Promise<string> =>
  (await invoke<{ id: string }>(request, "node.add", { text, parent })).id;

async function childTexts(request: APIRequestContext, id: string): Promise<string[]> {
  const { node } = await invoke<{ node: { children: Array<{ text: string }> } }>(
    request,
    "node.get",
    { id, depth: 1 },
  );
  return node.children.map(({ text }) => text);
}

interface Board {
  readonly nodes: readonly { readonly id: string; readonly x: number; readonly y: number }[];
}

const board = (...ids: string[]) => ({
  nodes: ids.map((id, at) => {
    const [x, y, width, height] = [100 + at * 300, 100, 200, 90];
    return { id, type: "text", text: id, x, y, width, height };
  }),
  edges: [],
});

/** Write the document of canvas `canvasId` whole, as an agent does. */
const draw = (request: APIRequestContext, canvasId: string, doc: ReturnType<typeof board>) =>
  invoke(request, "ext.canvas.tx.apply", { canvasId, doc });

async function newCanvas(
  request: APIRequestContext,
  text: string,
  doc: ReturnType<typeof board>,
): Promise<string> {
  const added = await invoke<{ id: string }>(request, "node.add", {
    text,
    parent: ROOT,
    tags: ["sys.tag.canvas"],
  });
  await draw(request, added.id, doc);
  return added.id;
}

/** Where each item of a canvas is, as the server has it. */
async function places(request: APIRequestContext, id: string): Promise<Record<string, number[]>> {
  const { node } = await invoke<{ node: { props: Record<string, { v: string }[]> } }>(
    request,
    "node.get",
    { id },
  );
  const doc = JSON.parse(node.props["sys.f.canvas"]?.[0]?.v ?? "{}") as Board;
  return Object.fromEntries(doc.nodes.map((item) => [item.id, [item.x, item.y]]));
}

const cardOf = (page: Page, id: string) => page.locator(`[data-card-id="${id}"] .group\\/card`);

/** Put the server of `page` out of its reach, and back, without stopping it for `request`. */
async function reachOf(page: Page): Promise<(reachable: boolean) => Promise<void>> {
  let away = false;
  const live = new Set<WebSocketRoute>();
  await page.routeWebSocket("**/ws", (socket) => {
    if (away) {
      void socket.close();
      return;
    }
    socket.connectToServer();
    live.add(socket);
  });
  await page.route("**/*", (route) => (away ? route.abort("connectionrefused") : route.fallback()));
  return async (reachable) => {
    away = !reachable;
    if (away) for (const socket of live) await socket.close();
    live.clear();
  };
}

const status = (page: Page) => page.locator("header [role=status]");
const row = (page: Page, text: string) =>
  page.locator("#kb-main .kb-text", { hasText: text }).first();

/** Edit the row that says `text` from its end. */
async function editEnd(page: Page, text: string): Promise<void> {
  await row(page, text).click();
  await page.keyboard.press("End");
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("keeps what is typed, pasted and chosen while its server is away, and saves it once", async ({
  page,
  request,
  context,
}) => {
  // The tab asks again for up to 10 s apart, and types on until it hears.
  test.setTimeout(120_000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const parent = await add(request, "outage page", ROOT);
  await add(request, "first", parent);
  await add(request, "last", parent);
  const reach = await reachOf(page);
  await page.goto(`/node/${parent}`);
  await expect(status(page)).toHaveText("live");

  await editEnd(page, "first");
  await page.keyboard.type(" be");
  await reach(false);
  await page.keyboard.type("fore and after");
  await page.keyboard.press("Enter");
  await expect(status(page)).toHaveText(/^offline · \d edits? waiting$/);
  await page.evaluate(() => navigator.clipboard.writeText("- pasted one\n- pasted two"));
  await page.keyboard.press("ControlOrMeta+v");
  await expect(row(page, "pasted two")).toBeVisible();
  // The paste is answered when the server is back; the caret is the person's by then.
  await editEnd(page, "last");
  await page.keyboard.type(" words");
  await reach(true);
  await expect(async () => {
    await page.keyboard.type(".");
    // Heard, not saved: typing this fast leaves the page no pause to save in.
    await expect(status(page)).toHaveText(/^(saving|live)/, { timeout: 200 });
  }).toPass({ timeout: 60_000, intervals: [100] });
  await page.keyboard.type(" END");

  const saved = [
    "first before and after",
    "pasted one",
    "pasted two",
    expect.stringMatching(/^last words\.+ END$/),
  ];
  await expect.poll(() => childTexts(request, parent), { timeout: 15_000 }).toEqual(saved);
  await expect(status(page)).toHaveText("live");
});

test("draws what it holds while its server is away, and opens the rest by itself after", async ({
  page,
  request,
}) => {
  const parent = await add(request, "outage panes", ROOT);
  await add(request, "a row", parent);
  const reach = await reachOf(page);
  await page.goto(`/node/${parent}`);
  await expect(status(page)).toHaveText("live");
  await reach(false);
  await expect(status(page)).toHaveText("offline");

  // The grid that draws two panes is a chunk of its own: until it arrives, the focused pane stays.
  await page
    .locator('#kb-main [data-node-row="true"]', { hasText: "a row" })
    .getByRole("button")
    .first()
    .click({ modifiers: ["Shift"] });
  const trail = page.getByRole("navigation", { name: "Breadcrumb" });
  await expect(trail).toHaveCount(1);
  await expect(trail.getByRole("button", { name: "a row" })).toBeVisible();
  await expect(status(page)).toHaveText("offline");

  // A view with nothing to draw yet says so in its own place.
  await page.getByRole("button", { name: /^Settings/ }).click();
  await expect(page.getByText("This page opens when kb is back.")).toBeVisible();

  await reach(true);
  await expect(page.getByRole("searchbox", { name: "Filter settings" })).toBeVisible({
    timeout: 20_000,
  });
  await expect(row(page, "a row")).toBeVisible();
  await expect(status(page)).toHaveText("live");
});

test("says that what is in Trash cannot be asked about while its server is away, and asks nothing after", async ({
  page,
  request,
}) => {
  const old = await add(request, "an old plan", ROOT);
  await invoke(request, "node.update", { id: old, parent: "sys.trash" });
  const reach = await reachOf(page);
  await page.goto("/node/sys.trash");
  await expect(row(page, "an old plan")).toBeVisible();
  await reach(false);
  await expect(status(page)).toHaveText("offline");
  const empty = page.getByRole("button", { name: "Empty Trash" });
  await empty.click();
  await expect(page.locator(".kb-toast")).toContainText("kb is not reachable");
  await reach(true);
  await expect(status(page)).toHaveText("live", { timeout: 20_000 });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await empty.click();
  await expect(page.getByRole("dialog", { name: "Delete for good" })).toContainText("an old plan");
});

test("adds a row to a table while its server is away, and saves it with its words", async ({
  page,
  request,
}) => {
  const table = await add(request, "outage table", ROOT);
  await add(request, "a row", table);
  const { id: view } = await invoke<{ id: string }>(request, "node.add", {
    text: "",
    parent: null,
    props: [{ field: "sys.f.view", value: { t: "ref", v: "sys.view.outline.table" } }],
  });
  const setProps = [{ field: "sys.f.views", value: { t: "ref", v: view } }];
  await invoke(request, "node.update", { id: table, setProps });
  const reach = await reachOf(page);
  await page.goto(`/node/${table}`);
  await expect(status(page)).toHaveText("live");
  await expect(page.locator("#kb-main [data-add-row]")).toBeVisible();

  await reach(false);
  await page.locator("#kb-main [data-add-row]").click();
  // Its text is open for the next key: a person types on.
  await expect(page.locator("#kb-main [contenteditable='true']")).toBeFocused();
  await page.keyboard.type("call Sam");
  await expect(status(page)).toHaveText(/^offline · \d edits? waiting$/);
  await reach(true);
  await expect
    .poll(() => childTexts(request, table), { timeout: 30_000 })
    .toEqual(["a row", "call Sam"]);
});

test("keeps what another writer made meanwhile, and says which of its own writes that refused", async ({
  page,
  request,
}) => {
  const parent = await add(request, "two writers", ROOT);
  const list = await add(request, "buy milk and eggs", parent);
  const old = await add(request, "an old row", parent);
  const first = await add(request, "a first row", parent);
  const reach = await reachOf(page);
  await page.goto(`/node/${parent}`);
  await expect(status(page)).toHaveText("live");

  // An empty row, there on the server too, that the page cleans up when it is left.
  await editEnd(page, "a first row");
  await page.keyboard.press("Enter");
  await expect.poll(() => childTexts(request, parent)).toHaveLength(4);
  const { node } = await invoke<{ node: { children: Array<{ id: string; text: string }> } }>(
    request,
    "node.get",
    { id: parent, depth: 1 },
  );
  const empty = node.children.find(({ text }) => text === "")?.id;

  await reach(false);
  await row(page, "buy milk and eggs").click();
  await page.keyboard.press("Home");
  for (const _ of "buy milk") await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await row(page, "an old row").click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Delete");
  await expect(row(page, "an old row")).toHaveCount(0);

  await invoke(request, "node.update", { id: empty, text: "theirs, in the empty row" });
  await invoke(request, "node.update", { id: list, text: "buy milk and eggs and bread" });
  await add(request, "theirs, under the old row", old);
  await invoke(request, "node.update", { id: first, text: "a first row, theirs" });
  await reach(true);
  await expect(status(page)).toHaveText("live", { timeout: 30_000 });

  const told = (text: string) => page.locator(".kb-toast", { hasText: text });
  await expect(told("“theirs, under the old row” was added after you last saw it")).toBeVisible();
  const words = told("“buy milk");
  await expect(words).toContainText("The node’s text changed.");
  await expect(words.getByRole("button", { name: "Copy text" })).toBeVisible();
  // The empty row stays without a word: nobody asked for it to go.
  await expect(page.locator(".kb-toast")).toHaveCount(2);

  const kept = [
    "buy milk and eggs and bread",
    "an old row",
    "a first row, theirs",
    "theirs, in the empty row",
  ];
  await expect.poll(() => childTexts(request, parent)).toEqual(kept);
  expect(await childTexts(request, old)).toEqual(["theirs, under the old row"]);
  for (const text of kept) await expect(row(page, text)).toBeVisible();
});

test("gives a row's next letters to no other row once another writer deletes it", async ({
  page,
  request,
}) => {
  const parent = await add(request, "a row taken away", ROOT);
  await add(request, "above", parent);
  const taken = await add(request, "written in", parent);
  await page.goto(`/node/${parent}`);
  await expect(status(page)).toHaveText("live");
  await editEnd(page, "written in");
  await page.keyboard.type(" now");
  await expect.poll(() => childTexts(request, parent)).toEqual(["above", "written in now"]);

  await invoke(request, "node.delete", { id: taken });
  const told = page.locator(".kb-toast", { hasText: "The row you were writing in was deleted." });
  await expect(told.getByRole("button", { name: "Copy text" })).toBeVisible();
  await expect(row(page, "written in now")).toHaveCount(0);
  await page.keyboard.type("more");
  await expect.poll(() => childTexts(request, parent)).toEqual(["above", "more"]);
});

test("opens by itself when kb is back, and shows nothing of its own until then", async ({
  page,
  request,
}) => {
  const parent = await add(request, "outage first load", ROOT);
  await add(request, "a first row", parent);
  // The page arrives and its graph does not: kb went away in between.
  let away = true;
  await page.route("**/api/graph", (route) =>
    away ? route.abort("connectionrefused") : route.fallback(),
  );
  await page.goto(`/node/${parent}`);
  const main = page.locator("#kb-main");
  await expect(main.getByText("kb is not reachable")).toBeVisible();
  await expect(main.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(main.locator("[data-node-row]")).toHaveCount(0);
  await expect(main.getByText("not found")).toHaveCount(0);

  away = false;
  await expect(row(page, "a first row")).toBeVisible({ timeout: 20_000 });
  await expect(status(page)).toHaveText("live");
  await editEnd(page, "a first row");
  await page.keyboard.type(" is saved");
  await expect
    .poll(() => childTexts(request, parent), { timeout: 15_000 })
    .toEqual(["a first row is saved"]);
});

test("keeps what is done on a canvas while its server is away, and undoes it across the outage", async ({
  page,
  request,
}) => {
  const canvas = await newCanvas(request, "outage canvas", board("a", "b"));
  const reach = await reachOf(page);
  await page.goto(`/canvas/${canvas}`);
  await expect(status(page)).toHaveText("live");
  await cardOf(page, "a").click();
  await reach(false);
  for (let nudge = 0; nudge < 4; nudge++) await page.keyboard.press("ArrowRight");
  await expect(status(page)).toHaveText(/^offline · \d edits? waiting$/);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ControlOrMeta+z");
  expect(await places(request, canvas)).toEqual({ a: [100, 100], b: [400, 100] });

  await reach(true);
  await expect(status(page)).toHaveText("live", { timeout: 20_000 });
  // Live is the socket's word: what waited may still be on its way.
  await expect.poll(async () => (await places(request, canvas)).a?.[0]).toBeGreaterThan(100);
  expect(await places(request, canvas)).toEqual({ a: [expect.any(Number), 100], b: [400, 100] });
  // Each nudge is still a step of its own.
  for (let nudge = 0; nudge < 4; nudge++) await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => places(request, canvas)).toEqual({ a: [100, 100], b: [400, 100] });

  // The next canvas opened has a history of its own.
  const next = await newCanvas(request, "outage canvas, next", board("c"));
  await page.getByRole("button", { name: "outage canvas, next" }).first().click();
  await expect(cardOf(page, "c")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(cardOf(page, "a")).toHaveCount(0);
  expect(await places(request, next)).toEqual({ c: [100, 100] });
});

test("keeps a canvas edit made while its server is away, and one made elsewhere meanwhile", async ({
  page,
  request,
}) => {
  const canvas = await newCanvas(request, "shared canvas", board("a", "b"));
  const reach = await reachOf(page);
  await page.goto(`/canvas/${canvas}`);
  await expect(status(page)).toHaveText("live");
  await cardOf(page, "a").click();
  await reach(false);
  await page.keyboard.press("ArrowRight");
  await expect(status(page)).toHaveText("offline · 1 edit waiting");
  await draw(request, canvas, board("a", "b", "theirs"));

  await reach(true);
  const theirs = { b: [400, 100], theirs: [700, 100] };
  await expect(cardOf(page, "theirs")).toBeVisible({ timeout: 20_000 });
  await expect.poll(async () => (await places(request, canvas)).a?.[0]).toBeGreaterThan(100);
  expect(await places(request, canvas)).toEqual({ a: [expect.any(Number), 100], ...theirs });
  await expect(page.getByText("Not saved")).toHaveCount(0);

  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => places(request, canvas)).toEqual({ a: [100, 100], ...theirs });
});

test("saves a run of nudges as one write", async ({ page, request }) => {
  const canvas = await newCanvas(request, "nudged canvas", board("a"));
  const writes: string[] = [];
  page.on("request", (sent) => {
    if (sent.url().endsWith("/api/action") && (sent.postData() ?? "").includes("sys.f.canvas"))
      writes.push(sent.url());
  });
  await page.goto(`/canvas/${canvas}`);
  await expect(status(page)).toHaveText("live");
  await cardOf(page, "a").click();
  for (let nudge = 0; nudge < 12; nudge++) {
    await page.keyboard.press("Shift+ArrowRight");
    // A person's pace: the run is longer than the pause that would end it.
    await page.waitForTimeout(90);
  }
  await expect.poll(() => places(request, canvas)).toEqual({ a: [220, 100] });
  expect(writes).toHaveLength(1);
});
