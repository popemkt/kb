// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// Where the page opens, end to end (DESIGN.md → Provider roles, `ui.landing`;
// DESIGN-UI.md → Days, Node pages). A load at the root with days on draws
// today first: the workspace is held in its neutral state while the landing
// is asked, so no frame paints the root on the way. A link names its own
// place and wins. And a node found with ⌘K opens at its page, the keyboard
// on it, without the outline going home to reveal it. The harness's store
// has days switched off, so the specs switch it on over the API, as a
// person would.
//
// And the page a load draws is written without a mouse (DESIGN-UI.md →
// Outline editor, "The outline holds the keyboard when none of its rows
// does"): typing goes to a new row, and a page only looked at is not changed.
import type { APIRequestContext, Page } from "playwright/test";
import { expect, test } from "./harness-test.ts";

const ROOT = "render.fixture.root";
const LEAF = "render.fixture.node.17";

/** Run kb action `id` over the API; its output. */
async function call(request: APIRequestContext, id: string, input: unknown): Promise<unknown> {
  const response = await request.post("/api/action", { data: { id, input } });
  const receipt = (await response.json()) as { status: string; message?: string; output?: unknown };
  expect(receipt.status, receipt.message).toBe("succeeded");
  return receipt.output;
}

interface Frame {
  readonly path: string;
  readonly drawn: boolean;
}

/**
 * Record, from the document's first frame, each animation frame's path and
 * whether the workspace is drawn (`.kb-workspace-reveal`, which holds every
 * page once the shell draws it), read back with `framesOf`.
 */
async function recordFrames(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const frames: { path: string; drawn: boolean }[] = [];
    Object.assign(window, { __kbFrames: frames });
    const tick = () => {
      frames.push({
        path: location.pathname,
        drawn: document.querySelector(".kb-workspace-reveal") !== null,
      });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

function framesOf(page: Page): Promise<Frame[]> {
  return page.evaluate(
    () => (window as unknown as { __kbFrames: { path: string; drawn: boolean }[] }).__kbFrames,
  );
}

/** Record, from now on, each path the page takes, read back with `pathsOf`. */
async function recordPaths(page: Page): Promise<void> {
  await page.evaluate(() => {
    const paths: string[] = [];
    Object.assign(window, { __kbPaths: paths });
    const tick = () => {
      if (paths.at(-1) !== location.pathname) paths.push(location.pathname);
      requestAnimationFrame(tick);
    };
    tick();
  });
}

function pathsOf(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __kbPaths: string[] }).__kbPaths);
}

test("a days-on load at the root draws today first, never the root", async ({ page, request }) => {
  await call(request, "extension.switch", { name: "days", on: true });
  await recordFrames(page);
  await page.goto("/");
  await expect(page).toHaveURL(/\/node\/days\.\d{4}-\d{2}-\d{2}$/u);
  await expect(page.locator("[data-zoom-title]")).toBeVisible();
  const frames = await framesOf(page);
  // The workspace was held while the landing was asked, then drawn at today.
  expect(frames.some((f) => f.path === "/" && !f.drawn)).toBe(true);
  expect(frames.filter((f) => f.drawn && f.path === "/")).toEqual([]);
  // Back leaves the page rather than returning to a root that would land again.
  await expect(page.getByRole("button", { name: "Back", exact: true })).toBeDisabled();
});

test("what commits while the page's connection opens still reaches it", async ({
  page,
  request,
}) => {
  const text = "Renamed while the page connected";
  // The page asks to be told of changes (`watch-tx`) only once its socket is
  // open. A slow link is stood in for by a change made before that ask is
  // handed on: the server has greeted the page and does not watch for it yet.
  await page.routeWebSocket(/\/ws(\?|$)/u, (socket) => {
    const server = socket.connectToServer();
    /** Hand `message` on after `before`: a socket keeps its messages in order. */
    const handOn = async (message: string | Buffer, before: Promise<void>): Promise<void> => {
      await before;
      if (String(message).includes('"watch-tx"')) {
        await call(request, "node.update", { id: ROOT, text });
      }
      server.send(message);
    };
    let last = Promise.resolve();
    socket.onMessage((message) => {
      last = handOn(message, last);
    });
  });
  await page.goto(`/node/${ROOT}`);
  await expect(page.locator("[data-zoom-title]")).toHaveText(text);
});

test("a link names its own place, and wins over the landing", async ({ page, request }) => {
  await call(request, "extension.switch", { name: "days", on: true });
  await recordFrames(page);
  await page.goto(`/node/${ROOT}`);
  await expect(page.locator("[data-zoom-title]")).toHaveText("Fixture root");
  const frames = await framesOf(page);
  expect(frames.every((f) => f.path === `/node/${ROOT}`)).toBe(true);
});

test("Home, pressed while a page still loads elsewhere, opens Home", async ({ page, request }) => {
  await call(request, "extension.switch", { name: "days", on: true });
  // The sidebar is drawn from the graph, before what the server loaded is in.
  const pressed = Promise.withResolvers<void>();
  await page.route("**/api/action", async (route) => {
    if (route.request().postData()?.includes('"kb.manifest"') === true) await pressed.promise;
    await route.continue();
  });
  await page.goto(`/node/${ROOT}`);
  await page.getByRole("button", { name: "Home", exact: true }).first().click();
  await expect(page).toHaveURL(/\/$/u);
  await recordPaths(page);
  pressed.resolve();
  await expect(page.locator(`[data-node-id="${ROOT}"]`).first()).toBeVisible();
  expect(await pathsOf(page)).toEqual(["/"]);
});

test("Enter on a ⌘K hit opens the node's page, the keyboard on it", async ({ page, request }) => {
  // From another node's page, where revealing the hit in the outline used
  // to fail, and from which it used to go home first.
  await page.goto("/node/render.fixture.node.3");
  await expect(page.locator("[data-zoom-title]")).toBeVisible();
  await recordPaths(page);

  await page.keyboard.press("ControlOrMeta+k");
  const search = page.getByRole("dialog", { name: "Search and open" });
  await expect(search).toBeVisible();
  await page.keyboard.type("Fixture node 17");
  await expect(search.locator(`[data-picker-id="${LEAF}"]`)).toBeVisible();
  await page.keyboard.press("Enter");

  await expect(page).toHaveURL(new RegExp(`/node/${LEAF.replaceAll(".", "\\.")}$`, "u"));
  const title = page.locator("[data-zoom-title]");
  await expect(title).toContainText("Fixture node 17");
  await expect(title).toBeFocused();
  // The record is sampled once a frame, so it can trail the URL by a frame;
  // a path it took on the way would stay in it, and keep it from matching.
  await expect.poll(() => pathsOf(page)).toEqual(["/node/render.fixture.node.3", `/node/${LEAF}`]);

  // The keyboard is on the node: Enter edits its title, the caret at its end.
  await page.keyboard.press("Enter");
  await page.keyboard.type("!");
  await page.keyboard.press("Escape");
  await expect
    .poll(async () => {
      const { node } = (await call(request, "node.get", { id: LEAF })) as {
        node: { text: string };
      };
      return node.text;
    })
    .toMatch(/^Fixture node 17 .*!$/u);
});

/**
 * Open at node 3 in the main pane, focused, and at the leaf in a second one
 * beside it, as a person who opened it there left them.
 */
async function twoPanes(page: Page): Promise<void> {
  await page.addInitScript(
    ({ leaf }) => {
      window.localStorage.setItem(
        "kb-workspace",
        JSON.stringify({
          layout: {
            split: "row",
            children: [
              { tabs: [{ id: "main", path: "/node/render.fixture.node.3" }] },
              { tabs: [{ id: "p2", path: `/node/${leaf}` }] },
            ],
          },
          focused: "main",
        }),
      );
    },
    { leaf: LEAF },
  );
}

test("a ⌘K hit already open in another pane opens in the focused one, the keyboard on its title there", async ({
  page,
}) => {
  await twoPanes(page);
  await page.goto("/node/render.fixture.node.3");
  const main = page.locator('[data-pane="main"]');
  const beside = page.locator('[data-pane="p2"]');
  await expect(beside.locator("[data-zoom-title]")).toContainText("Fixture node 17");
  await expect(main.locator("[data-zoom-title]")).toContainText("Fixture node 3");

  await page.keyboard.press("ControlOrMeta+k");
  const search = page.getByRole("dialog", { name: "Search and open" });
  await page.keyboard.type("Fixture node 17");
  await expect(search.locator(`[data-picker-id="${LEAF}"]`)).toBeVisible();
  await page.keyboard.press("Enter");

  // The focused pane moved to it, and its title, not the other pane's, holds the keyboard.
  await expect(page).toHaveURL(new RegExp(`/node/${LEAF.replaceAll(".", "\\.")}$`, "u"));
  const title = main.locator("[data-zoom-title]");
  await expect(title).toContainText("Fixture node 17");
  await expect(title).toBeFocused();
  await expect(beside.locator("[data-zoom-title]")).not.toBeFocused();
  // The pane kept its place in the grid, and its tab names where it went.
  await expect(page.locator('[data-pane-tab="main"]')).toContainText("Fixture node 17");
  // And it stays there: nothing the other pane draws takes it back.
  await page.waitForTimeout(300);
  await expect(title).toBeFocused();
});

test("a press on a pane's empty space gives its page the keyboard, and closing it gives it back @webkit", async ({
  page,
}) => {
  await twoPanes(page);
  await page.goto("/node/render.fixture.node.3");
  const main = page.locator('[data-pane="main"] [data-page-keyboard]');
  const beside = page.locator('[data-pane="p2"] [data-page-keyboard]');
  await expect(main).toBeFocused();
  const room = await page.locator('[data-pane="p2"] [data-main-region]').boundingBox();
  if (room === null) throw new Error("the second pane is not drawn");
  await page.mouse.click(room.x + room.width / 2, room.y + room.height - 20);
  await expect(beside).toBeFocused();
  // One press on a row of the pane left opens it: entering a pane costs none.
  await page.locator('[data-pane="main"] [data-ghost-row]').click();
  await expect(page.locator('[data-pane="main"] [contenteditable="true"]')).toBeFocused();
  await page.mouse.click(room.x + room.width / 2, room.y + room.height - 20);
  await expect(beside).toBeFocused();
  await page.keyboard.type("beside");
  await expect(page.locator('[data-pane="p2"] [contenteditable="true"]')).toHaveText("beside");
  await page.locator('[data-pane-tab="p2"]').hover();
  await page
    .locator('[data-pane-tab="p2"]')
    .getByRole("button", { name: /^Close/u })
    .click();
  await expect(beside).toHaveCount(0);
  await expect(main).toBeFocused();
});

/** What today's page holds, as the store has it. */
async function todayRows(page: Page, request: APIRequestContext): Promise<string[]> {
  const id = new URL(page.url()).pathname.slice("/node/".length);
  const { node } = (await call(request, "node.get", { id })) as {
    node: { children: { text: string }[] };
  };
  return node.children.map(({ text }) => text);
}

test("a page just loaded is written from the keyboard alone", async ({ page, request }) => {
  // With no GPU, a backdrop that moves is redrawn in software and holds each key up past the poll's time.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await call(request, "extension.switch", { name: "days", on: true });
  await page.goto("/");
  await expect(page.locator("[data-page-keyboard]")).toBeFocused();
  // Looked at and left: nothing is written.
  const before = await todayRows(page, request);
  await page.goto(`/node/${ROOT}`);
  await expect(page.locator("[data-page-keyboard]")).toBeFocused();
  await page.goto("/");
  await expect(page.locator("[data-page-keyboard]")).toBeFocused();
  expect(await todayRows(page, request)).toEqual(before);

  await page.keyboard.type("a thought");
  await page.keyboard.press("Enter");
  await page.keyboard.type("another");
  await expect.poll(() => todayRows(page, request)).toEqual([...before, "a thought", "another"]);

  // Escape twice lets go of the row; down finds it again.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-page-keyboard]")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator('[data-node-row="true"][data-selected="true"]')).toContainText(
    "another",
  );
});

test("a page asked for in the sidebar, or by a crumb, takes the keyboard with it", async ({
  page,
}) => {
  await page.goto(`/outline/${ROOT}`);
  const column = page.locator("[data-page-keyboard]");
  await expect(column).toBeFocused();
  const sidebar = page.getByRole("complementary");
  await sidebar.getByRole("button", { name: "Home", exact: true }).click();
  await expect(page).toHaveURL(/\/$/u);
  await expect(column).toBeFocused();
  // Recent holds the page just left.
  await sidebar.getByRole("button", { name: "Fixture root", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/outline/${ROOT.replaceAll(".", "\\.")}$`, "u"));
  await expect(column).toBeFocused();
  const crumbs = page.getByRole("navigation", { name: "Breadcrumb" });
  await crumbs.getByRole("button", { name: "Home" }).click();
  await expect(page).toHaveURL(/\/$/u);
  await expect(column).toBeFocused();
});

test("down from the title a ⌘K hit opened selects the page's first row", async ({ page }) => {
  await page.goto("/node/render.fixture.node.3");
  await expect(page.locator("[data-zoom-title]")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  const search = page.getByRole("dialog", { name: "Search and open" });
  await expect(search).toBeVisible();
  await page.keyboard.type("Fixture root");
  await expect(search.locator(`[data-picker-id="${ROOT}"]`)).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-zoom-title]")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  const first = page.locator('[data-node-row="true"]').first();
  await expect(first).toBeFocused();
  await expect(first).toHaveAttribute("data-selected", "true");
  await page.keyboard.press("ArrowUp");
  await expect(page.locator("[data-zoom-title]")).toBeFocused();
});
