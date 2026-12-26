// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// Paste into a row, end to end (DESIGN-UI.md → Paste and drop). A pasted
// list is the outline's: its items become nodes after the row, through
// `node.addTree`, in one transaction. A pasted list of ratings is claimed
// first by the test kit's example extension, installed and trusted in the
// scratch root, whose handler sits before the outline's: each item becomes
// a node rated as it says, its guard holding the ratings to their form.
// Anything else goes into the row as text at the caret, normalised
// (`PASTE_TEXT`). A top-level row's outline stays at the top level
// with days on, never landing in today, the capture target. The store is
// read back over the API.
import type { APIRequestContext, Page } from "playwright/test";
import { expect, test } from "./harness-test.ts";

test.use({ harnessOptions: { example: true } });

const ROOT = "render.fixture.root";
const RATING = "example.f.rating";

interface Stored {
  readonly text: string;
  readonly props: Record<string, unknown>;
  readonly children: readonly string[];
}

/** Run kb action `id` over the API; its output. */
async function call(request: APIRequestContext, id: string, input: unknown): Promise<unknown> {
  const response = await request.post("/api/action", { data: { id, input } });
  const receipt = (await response.json()) as { status: string; message?: string; output?: unknown };
  expect(receipt.status, receipt.message).toBe("succeeded");
  return receipt.output;
}

/** A node as the store holds it now, its children by id. */
async function stored(request: APIRequestContext, id: string): Promise<Stored> {
  const { node } = (await call(request, "node.get", { id })) as {
    node: { text: string; props: Record<string, unknown>; children: readonly { id: string }[] };
  };
  return { text: node.text, props: node.props, children: node.children.map((child) => child.id) };
}

/** The texts of the root's children from `from` on, each with its own children's texts. */
async function rowsFrom(request: APIRequestContext, from: string): Promise<unknown[]> {
  const { children } = await stored(request, ROOT);
  const rows = children.slice(children.indexOf(from));
  return Promise.all(
    rows.map(async (id) => {
      const row = await stored(request, id);
      const nested = await Promise.all(
        row.children.map(async (c) => (await stored(request, c)).text),
      );
      return nested.length === 0 ? row.text : [row.text, nested];
    }),
  );
}

/** Add a row of `text` as the root's last child, open the root's page, and edit the row. */
async function editNewRow(page: Page, request: APIRequestContext, text: string): Promise<string> {
  const { id } = (await call(request, "node.add", { text, parent: ROOT })) as { id: string };
  await page.goto(`/node/${ROOT}`);
  await expect(page.locator('[data-example="section"]')).toBeVisible();
  await page.locator(`[data-node-id="${id}"] .node-content`).first().click();
  await expect(page.locator(`[data-node-id="${id}"][data-active="true"]`)).toBeVisible();
  return id;
}

/** Paste `text` as plain text into the row being edited, as the browser hands it to the page. */
async function paste(page: Page, id: string, text: string): Promise<void> {
  await page
    .locator(`[data-node-id="${id}"] [role="textbox"][contenteditable]`)
    .first()
    .evaluate((editor, pasted) => {
      const data = new DataTransfer();
      data.setData("text/plain", pasted);
      editor.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    }, text);
}

test("a pasted list becomes nodes after the row, nested as it nests @webkit", async ({
  page,
  request,
}) => {
  const row = await editNewRow(page, request, "A host row");
  await paste(page, row, "- one\n  - nested\n* two");
  await expect
    .poll(() => rowsFrom(request, row))
    .toEqual(["A host row", ["one", ["nested"]], "two"]);
});

test("a list that names tags, fields and nodes kb does not have lands, and says so", async ({
  page,
  request,
}) => {
  const row = await editNewRow(page, request, "Issues");
  await paste(
    page,
    row,
    "- Fix login #123\n  - owner:: Sam\n- Colours #design\n- See [[Project Apollo]]",
  );
  await expect
    .poll(() => rowsFrom(request, row))
    .toEqual([
      "Issues",
      ["Fix login #123", ["owner:: Sam"]],
      "Colours #design",
      "See Project Apollo",
    ]);
  await expect(
    page.getByText(
      "Pasted 4 nodes. #123 and #design are not tags here; owner:: Sam fits no field here; Project Apollo is not a link here, so they stayed as text.",
    ),
  ).toBeVisible();
  // The row with rows under it lands open, and the caret is at the end of the last row.
  await expect(page.getByText("owner:: Sam", { exact: true })).toBeVisible();
  const last = (await stored(request, ROOT)).children.at(-1) ?? "";
  await expect(page.locator(`[data-node-id="${last}"][data-active="true"]`)).toBeVisible();
  await page.keyboard.type("!");
  await expect.poll(async () => (await stored(request, last)).text).toBe("See Project Apollo!");
});

test("a list pasted into an empty row takes its place", async ({ page, request }) => {
  const before = (await stored(request, ROOT)).children.length;
  const row = await editNewRow(page, request, "");
  await paste(page, row, "- first\n- second");
  await expect.poll(async () => (await stored(request, ROOT)).children.length).toBe(before + 2);
  const { children } = await stored(request, ROOT);
  expect(children).not.toContain(row);
  expect((await stored(request, children.at(-2) ?? "")).text).toBe("first");
});

test("an extension's handler claims its own pastes first, and kb writes what it makes", async ({
  page,
  request,
}) => {
  const row = await editNewRow(page, request, "Books");
  await paste(page, row, "- Dune (4/5)\n- Piranesi (5/5)");
  await expect.poll(() => rowsFrom(request, row)).toEqual(["Books", "Dune", "Piranesi"]);
  const { children } = await stored(request, ROOT);
  const rated = children.slice(-2);
  const ratings = await Promise.all(
    rated.map(async (id) => (await stored(request, id)).props[RATING]),
  );
  expect(ratings).toEqual([[{ t: "num", v: 4 }], [{ t: "num", v: 5 }]]);
});

/** Edit a new row of `text` with the caret at its end. */
async function editAtEnd(page: Page, request: APIRequestContext, text: string): Promise<string> {
  const row = await editNewRow(page, request, text);
  await page.keyboard.press("End");
  return row;
}

test("prose goes into the row as text, each line kept, and no node is made of it", async ({
  page,
  request,
}) => {
  const row = await editAtEnd(page, request, "Notes ");
  const before = (await stored(request, ROOT)).children.length;
  await paste(page, row, "Issue #12\nis fixed");
  await expect
    .poll(async () => (await stored(request, row)).text)
    .toBe("Notes Issue #12\nis fixed");
  expect((await stored(request, ROOT)).children.length).toBe(before);
});

test("a copied line's trailing break goes nowhere: typing goes on on the same line", async ({
  page,
  request,
}) => {
  const row = await editAtEnd(page, request, "x");
  await paste(page, row, "hello\r\n");
  await page.keyboard.type("!");
  await expect.poll(async () => (await stored(request, row)).text).toBe("xhello!");
});

test("a non-breaking space pastes as a space", async ({ page, request }) => {
  const row = await editAtEnd(page, request, "x");
  await paste(page, row, "bold\u00A0and plain");
  await expect.poll(async () => (await stored(request, row)).text).toBe("xbold and plain");
});

test("text undo takes a paste back", async ({ page, request }) => {
  const row = await editAtEnd(page, request, "kept");
  await paste(page, row, " pasted");
  await expect.poll(async () => (await stored(request, row)).text).toBe("kept pasted");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => (await stored(request, row)).text).toBe("kept");
});

/** The ids of the nodes whose text is `text`, and of each one's parent, if any. */
async function placed(
  request: APIRequestContext,
  text: string,
): Promise<{ readonly ids: readonly string[]; readonly parents: readonly string[] }> {
  const query = async (q: string) =>
    ((await call(request, "graph.query", { query: q })) as { rows: string[][] }).rows.map(
      ([id]) => id ?? "",
    );
  const ids = await query(`[:find ?id :where [?n :node/text "${text}"] [?n :node/id ?id]]`);
  const parents = await query(
    `[:find ?pid :where [?n :node/text "${text}"] [?p :node/children ?cs] [(identity ?cs) [?c ...]] [(= ?c ?n)] [?p :node/id ?pid]]`,
  );
  return { ids, parents };
}

test("a top-level row's pasted list stays at the top level with days on, not in today", async ({
  page,
  request,
}) => {
  await call(request, "extension.switch", { name: "days", on: true });
  const { id } = (await call(request, "node.add", { text: "Loose row", parent: null })) as {
    id: string;
  };
  // Days is on in the page once its Today row shows. The page opens on a
  // node rather than the root, so no landing on today is pending to move it
  // after Home is chosen (one only answers a load at the root, in its own
  // time); Home is the top level.
  await page.goto(`/node/${ROOT}`);
  await expect(page.getByRole("button", { name: "Today" }).first()).toBeVisible();
  await page.getByRole("button", { name: "Home" }).first().click();
  await page.locator(`[data-node-id="${id}"] .node-content`).first().click();
  await expect(page.locator(`[data-node-id="${id}"][data-active="true"]`)).toBeVisible();

  await paste(page, id, "- Loose one\n- Loose two");
  await expect.poll(async () => (await placed(request, "Loose two")).ids.length).toBe(1);
  for (const text of ["Loose one", "Loose two"]) {
    expect((await placed(request, text)).parents).toEqual([]);
  }
  // The query sees a parent where there is one.
  expect((await placed(request, "Loose row")).parents).toEqual([]);
  await call(request, "node.add", { text: "A placed child", parent: ROOT });
  expect((await placed(request, "A placed child")).parents).toEqual([ROOT]);
});
