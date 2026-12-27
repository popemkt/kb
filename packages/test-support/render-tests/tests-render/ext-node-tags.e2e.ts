// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// `NodeTags` from `kb-ext-sdk/page`, rendered on a real repository extension
// page (`EXAMPLE_EXTENSION`'s `BoardView` at `/node/<id>/sys.view.example.board`):
// plain click, Shift-click, Cmd/Ctrl-click, Remove + Undo, Tab + Enter,
// omitting "Open in …" when the page already shows that tag's own view, a
// locked node, a read-only system node, and a node with no tags.
import type { APIRequestContext } from "playwright/test";
import { LOCK_KEEPS_OPTION_IDS, present, SYSTEM_IDS } from "@kb/model";
import { expect, test } from "./harness-test.ts";

test.use({ harnessOptions: { example: true } });

const ROOT = "render.fixture.root";
const BOARD_VIEW = "sys.view.example.board";
const ref = (v: string) => ({ t: "ref", v });

async function ok(request: APIRequestContext, id: string, input: Record<string, unknown>) {
  const response = await request.post("/api/action", { data: { id, input } });
  const receipt = (await response.json()) as {
    status: string;
    message?: string;
    output?: Record<string, unknown>;
  };
  expect(receipt.status, receipt.message).toBe("succeeded");
  return receipt.output ?? {};
}

async function tagsOf(request: APIRequestContext, id: string): Promise<string[]> {
  const out = await ok(request, "node.get", { id });
  const node = out["node"] as { props?: Record<string, { v: string }[]> } | undefined;
  return (node?.props?.[SYSTEM_IDS.typeField] ?? []).map((p) => p.v);
}

test("NodeTags on an extension page: click, Shift/Mod-click, remove + undo, Tab + Enter, own-view action, locked, read-only, untagged", async ({
  page,
  request,
}) => {
  // Seed tags: one whose default view is `example.board`, and one plain tag.
  await ok(request, "tag.define", { id: "ent.board-tag", name: "board-tag" });
  await ok(request, "node.update", {
    id: "ent.board-tag",
    setProps: [{ field: SYSTEM_IDS.viewDefaultField, value: ref(BOARD_VIEW) }],
  });
  await ok(request, "tag.define", { id: "ent.extra", name: "extra" });

  // Regular tagged nodes, untagged node, and locked node.
  await ok(request, "node.add", {
    id: "ent.item",
    text: "Board Item",
    parent: ROOT,
    tags: ["ent.board-tag", "ent.extra"],
  });
  await ok(request, "node.add", {
    id: "ent.item-b",
    text: "Board Item B",
    parent: ROOT,
    tags: ["ent.board-tag", "ent.extra"],
  });
  await ok(request, "node.add", {
    id: "ent.untagged",
    text: "Plain Item",
    parent: ROOT,
  });

  await ok(request, "node.add", { id: "ent.ext", text: "Demo", parent: null });
  await ok(request, "node.add", { id: "ent.lock", text: "Demo lock", parent: null });
  await ok(request, "tag.define", { id: "ent.locked-tag", name: "locked-tag" });
  await ok(request, "node.add", {
    id: "ent.locked",
    text: "Locked Item",
    parent: ROOT,
    tags: ["ent.locked-tag"],
  });
  await ok(request, "node.update", {
    id: "ent.locked-tag",
    setProps: [{ field: SYSTEM_IDS.locksTaggedField, value: ref("ent.lock") }],
  });
  await ok(request, "node.update", {
    id: "ent.lock",
    setProps: [
      { field: SYSTEM_IDS.typeField, value: ref(SYSTEM_IDS.lockTag) },
      { field: SYSTEM_IDS.lockHolderField, value: ref("ent.ext") },
      { field: SYSTEM_IDS.lockKeepsField, value: ref(LOCK_KEEPS_OPTION_IDS.node) },
    ],
  });

  // 1. On the node's own outline page, `#board-tag` shows "Open in Example board".
  await page.goto("/node/ent.item/sys.view.outline.main");
  const outlineBoardChip = page.locator(
    '[data-zoomed-root-header] [data-tag-chip]:has([aria-label="Go to tag board-tag"])',
  );
  await expect(outlineBoardChip).toBeVisible();
  await expect(outlineBoardChip.locator('[aria-label="Open in Example board"]')).toBeVisible();

  // 2. Open the node in its tag's default view (`example.board`): "Open in Example board" is omitted.
  await page.goto("/node/ent.item");
  const board = page.locator('[data-example="board"]');
  await expect(board).toBeVisible();
  const boardChip = board.locator('[data-tag-chip]:has([aria-label="Go to tag board-tag"])');
  const extraChip = board.locator('[data-tag-chip]:has([aria-label="Go to tag extra"])');
  await expect(boardChip).toBeVisible();
  await expect(extraChip).toBeVisible();
  await expect(boardChip.locator("[data-tag-action]")).toHaveCount(0);

  // 3. Plain click opens the tag page in the current pane.
  await extraChip.locator('[aria-label="Go to tag extra"]').click();
  await expect(page).toHaveURL(/\/node\/ent\.extra$/);

  // 4. Back on the extension page: Cmd/Ctrl-click reveals the tag in the outline.
  await page.goBack();
  await expect(board).toBeVisible();
  await extraChip.locator('[aria-label="Go to tag extra"]').click({ modifiers: ["ControlOrMeta"] });
  await expect(page.locator('[data-node-row="true"][data-node-id="ent.extra"]')).toBeVisible();

  // 5. Back on the extension page: hover Remove, click to untag, and Undo via ⌘K Undo command restores it.
  await page.goto("/node/ent.item");
  await expect(board).toBeVisible();
  const extraRemove = extraChip.locator("[data-tag-remove]");
  await page.mouse.move(8, 8);
  await extraChip.hover();
  await expect(extraRemove).toHaveCSS("pointer-events", "auto");
  await extraRemove.click();
  await expect(page).toHaveURL(/\/node\/ent\.item$/);
  await expect(extraChip).toHaveCount(0);
  await expect.poll(() => tagsOf(request, "ent.item")).toEqual(["ent.board-tag"]);

  await page.keyboard.press("ControlOrMeta+k");
  const paletteInput = page.locator('[role="dialog"] input');
  await expect(paletteInput).toBeVisible();
  await paletteInput.fill("Undo");
  await page
    .getByRole("option", { name: /^Undo\b/ })
    .first()
    .click();
  await expect(extraChip).toBeVisible();
  await expect.poll(() => tagsOf(request, "ent.item")).toEqual(["ent.board-tag", "ent.extra"]);

  // 5b. Press Remove on ent.item, switch the page to ent.item-b while the mouse
  // is held down, then release: neither node loses its tag.
  await page.mouse.move(8, 8);
  await extraChip.hover();
  await expect(extraRemove).toHaveCSS("pointer-events", "auto");
  const removeBox = present(await extraRemove.boundingBox(), "extra remove button");
  await page.mouse.move(removeBox.x + removeBox.width / 2, removeBox.y + removeBox.height / 2);
  await page.mouse.down();
  await ok(request, "ui.navigate", { node: "ent.item-b" });
  await expect(page).toHaveURL(/\/node\/ent\.item-b$/);
  await page.mouse.up();
  await page.waitForTimeout(150);
  expect(await tagsOf(request, "ent.item")).toEqual(["ent.board-tag", "ent.extra"]);
  expect(await tagsOf(request, "ent.item-b")).toEqual(["ent.board-tag", "ent.extra"]);
  await expect(extraRemove).toHaveCSS("pointer-events", "none");

  // Return to ent.item for keyboard checks.
  await page.goto("/node/ent.item");
  await expect(board).toBeVisible();

  // 7. Tab visits Go then Remove; Enter on Go navigates, Enter on Remove untags.
  const extraGo = extraChip.locator('[aria-label="Go to tag extra"]');
  await extraGo.focus();
  await page.keyboard.press("Tab");
  await expect(extraRemove).toBeFocused();
  await expect(extraRemove).toHaveCSS("pointer-events", "auto");
  await page.keyboard.press("Shift+Tab");
  await expect(extraGo).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/node\/ent\.extra$/);

  await page.goBack();
  await expect(board).toBeVisible();
  await extraGo.focus();
  await page.keyboard.press("Tab");
  await expect(extraRemove).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(extraChip).toHaveCount(0);
  await expect.poll(() => tagsOf(request, "ent.item")).toEqual(["ent.board-tag"]);

  // 8. Locked node: renders navigable pill, omits Remove.
  await page.goto(`/node/ent.locked/${BOARD_VIEW}`);
  await expect(board).toBeVisible();
  const lockedChip = board.locator('[data-tag-chip]:has([aria-label="Go to tag locked-tag"])');
  await expect(lockedChip).toBeVisible();
  await expect(lockedChip.locator("[data-tag-remove]")).toHaveCount(0);

  // 9. Read-only protected system node: renders navigable pill, omits Remove.
  await page.goto(`/node/sys.gallery.source.openverse/${BOARD_VIEW}`);
  await expect(board).toBeVisible();
  const sysChip = board.locator("[data-tag-chip]").first();
  await expect(sysChip).toBeVisible();
  await expect(sysChip.locator("[data-tag-remove]")).toHaveCount(0);

  // 10. Node with no tags: renders nothing.
  await page.goto(`/node/ent.untagged/${BOARD_VIEW}`);
  await expect(board).toBeVisible();
  await expect(board.locator("[data-tag-chip]")).toHaveCount(0);
  await expect(board.locator("[data-tag-chip-group]")).toHaveCount(0);

  // 11. Shift-click opens the tag beside in a second pane.
  await page.goto("/node/ent.item");
  await expect(board).toBeVisible();
  await boardChip.locator('[aria-label="Go to tag board-tag"]').click({ modifiers: ["Shift"] });
  await expect(page.locator('[data-pane-path="/node/ent.board-tag"]')).toBeVisible();
});
