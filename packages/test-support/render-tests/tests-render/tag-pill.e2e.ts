// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// Tag pills under a page title, on inline outline rows, and on collection views
// share one chip (`TagChip`) whose Go and Remove actions are sibling buttons
// with distinct hit targets, where Remove takes a press only once visible
// (DESIGN-UI.md → A quiet action shows and presses together), Tab reaches them
// in order, Undo restores a removed tag, and protected/system nodes refuse both
// the Remove affordance and direct writes.
import type { APIRequestContext, Locator, Page } from "playwright/test";
import { LOCK_KEEPS_OPTION_IDS, present, SYSTEM_IDS } from "@kb/model";
import { expect, test } from "./harness-test.ts";

const ROOT = "render.fixture.root";
const ref = (v: string) => ({ t: "ref", v });

async function postAction(request: APIRequestContext, id: string, input: Record<string, unknown>) {
  const response = await request.post("/api/action", { data: { id, input } });
  return (await response.json()) as {
    status: string;
    message?: string;
    output?: Record<string, unknown>;
  };
}

async function ok(request: APIRequestContext, id: string, input: Record<string, unknown>) {
  const receipt = await postAction(request, id, input);
  expect(receipt.status, receipt.message).toBe("succeeded");
  return receipt.output ?? {};
}

async function tagsOf(request: APIRequestContext, id: string): Promise<string[]> {
  const out = await ok(request, "node.get", { id });
  const node = out["node"] as { props?: Record<string, { v: string }[]> } | undefined;
  return (node?.props?.[SYSTEM_IDS.typeField] ?? []).map((p) => p.v);
}

/** Seed a page node, inline row, cards frame, detail frame, and a locked node. */
async function seed(request: APIRequestContext) {
  await ok(request, "tag.define", { id: "tp.group", name: "group" });
  await ok(request, "tag.define", { id: "tp.member", name: "member" });
  await ok(request, "tag.define", { id: "tp.extra", name: "extra" });

  await ok(request, "node.add", {
    id: "tp.stuff",
    text: "Stuff",
    parent: ROOT,
    tags: ["tp.group", "tp.extra"],
  });
  await ok(request, "node.add", {
    id: "tp.inline",
    text: "Inline row",
    parent: "tp.stuff",
    tags: ["tp.member", "tp.extra"],
  });

  // Cards frame & Detail frame each holding one tagged item.
  await ok(request, "node.add", {
    id: "tp.cards.view",
    text: "",
    parent: null,
    props: [{ field: "sys.f.view", value: ref("sys.view.outline.cards") }],
  });
  await ok(request, "node.add", {
    id: "tp.cards",
    text: "Cards",
    parent: ROOT,
    props: [{ field: "sys.f.views", value: ref("tp.cards.view") }],
  });
  await ok(request, "node.add", {
    id: "tp.card",
    text: "Card A",
    parent: "tp.cards",
    tags: ["tp.group"],
  });

  await ok(request, "node.add", {
    id: "tp.detail.view",
    text: "",
    parent: null,
    props: [{ field: "sys.f.view", value: ref("sys.view.collections.detail") }],
  });
  await ok(request, "node.add", {
    id: "tp.detail",
    text: "Detail",
    parent: ROOT,
    props: [{ field: "sys.f.views", value: ref("tp.detail.view") }],
  });
  await ok(request, "node.add", {
    id: "tp.detail.item",
    text: "Detail A",
    parent: "tp.detail",
    tags: ["tp.group"],
  });
}

interface QuickPressCase {
  readonly selector: string;
  readonly nodeId: string;
  readonly tagId: string;
}

/** Element label hit at `dxRatio` across `loc`'s box. */
function hitAt(loc: Locator, dxRatio: number) {
  return loc.evaluate((el, ratio) => {
    const box = el.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width * ratio, box.y + box.height / 2);
    return hit?.closest("button")?.getAttribute("aria-label") ?? null;
  }, dxRatio);
}

/**
 * Move from outside the pill straight onto the visible `#` mark and press
 * after `waitMs` (0 ms or 33 ms): Remove must NOT be the hit target while
 * unarmed, the tag must stay on the node, and pressing the visible `#` must
 * navigate to the tag. When `returnBack` is true, returns via `page.goBack()`
 * so the caller stays on the same page without paying another full SPA boot.
 */
async function assertQuickHashPressNeverRemoves(
  page: Page,
  request: APIRequestContext,
  target: QuickPressCase,
  waitMs = 0,
  returnBack = true,
) {
  const { selector, nodeId, tagId } = target;
  const chip = page.locator(selector);
  await expect(chip).toBeVisible();
  // Sibling buttons only — never a nested <button> inside a <button>.
  await expect(chip.locator("button button")).toHaveCount(0);

  // Move pointer away and let any reveal transition settle to rest.
  await page.mouse.move(8, 8);
  const remove = chip.locator("[data-tag-remove]");
  await expect(remove).toHaveCSS("pointer-events", "none");

  const markBox = present(await chip.locator("[data-tag-mark]").boundingBox(), "tag mark");
  await chip.evaluate((el) => {
    const hits: { isRemove: boolean; revealOpacity: string; revealPE: string }[] = [];
    (window as unknown as { __tpHits: typeof hits }).__tpHits = hits;
    el.addEventListener(
      "pointerdown",
      (e) => {
        const hitTarget = e.target as Element;
        const rev = el.querySelector("[data-tag-remove]")?.closest("[data-reveal]");
        hits.push({
          isRemove: hitTarget.closest("[data-tag-remove]") !== null,
          revealOpacity: rev ? getComputedStyle(rev).opacity : "",
          revealPE: rev ? getComputedStyle(rev).pointerEvents : "",
        });
      },
      { capture: true },
    );
  });

  const cx = markBox.x + markBox.width / 2;
  const cy = markBox.y + markBox.height / 2;
  if (waitMs === 0) {
    await page.mouse.click(cx, cy);
  } else {
    await page.mouse.move(cx, cy);
    await page.waitForTimeout(waitMs);
    await page.mouse.down();
    await page.mouse.up();
  }

  await expect(page).toHaveURL(new RegExp(`/node/${tagId}$`));
  expect(await tagsOf(request, nodeId)).toContain(tagId);
  const hits = await page.evaluate(
    () => (window as unknown as { __tpHits?: { isRemove: boolean }[] }).__tpHits ?? [],
  );
  for (const hit of hits) expect(hit.isRemove).toBe(false);
  if (returnBack) await page.goBack();
}

for (const motion of ["no-preference", "reduce"] as const) {
  test(`quick press on title and inline hash navigates instead of removing under ${motion} motion, and visible remove + Undo work`, async ({
    page,
    request,
  }) => {
    await page.emulateMedia({ reducedMotion: motion });
    await seed(request);
    const errors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    const targets: readonly QuickPressCase[] = [
      {
        selector: '[data-zoomed-root-header] [data-tag-chip]:has([aria-label="Go to tag group"])',
        nodeId: "tp.stuff",
        tagId: "tp.group",
      },
      {
        selector: '[data-node-id="tp.inline"] [data-tag-chip]:has([aria-label="Go to tag member"])',
        nodeId: "tp.inline",
        tagId: "tp.member",
      },
    ];

    // Both immediate (0 ms) and 33 ms presses land on Go, never Remove, even with reduced motion.
    await page.goto("/node/tp.stuff");
    for (const target of targets) {
      await assertQuickHashPressNeverRemoves(page, request, target, 0);
      await assertQuickHashPressNeverRemoves(page, request, target, 33);
    }

    // Already back on `/node/tp.stuff`: hovering past the safety delay makes Remove
    // and Go distinct hit targets, removes the tag without navigating, and Undo puts it back.
    const titleChip = page.locator(
      '[data-zoomed-root-header] [data-tag-chip]:has([aria-label="Go to tag group"])',
    );
    await expect(titleChip).toBeVisible();
    const remove = titleChip.locator("[data-tag-remove]");
    const go = titleChip.locator('[aria-label="Go to tag group"]');
    await page.mouse.move(8, 8);
    await titleChip.hover();
    await expect(remove).toHaveCSS("pointer-events", "auto");

    // Hit-testing while visible: mark hits Remove, label hits Go.
    expect(await hitAt(remove, 0.5)).toBe("Remove tag group");
    expect(await hitAt(go, 0.75)).toBe("Go to tag group");

    await remove.click();
    await expect(page).toHaveURL(/\/node\/tp\.stuff$/);
    await expect(titleChip).toHaveCount(0);
    await expect.poll(() => tagsOf(request, "tp.stuff")).toEqual(["tp.extra"]);

    // Undo restores the removed tag.
    await page.keyboard.press("ControlOrMeta+z");
    await expect(titleChip).toBeVisible();
    await expect.poll(() => tagsOf(request, "tp.stuff")).toEqual(["tp.group", "tp.extra"]);

    expect(errors.filter((e) => e.includes("cannot be a descendant of <button>"))).toEqual([]);
  });

  test(`quick press on card and detail hash navigates instead of removing under ${motion} motion`, async ({
    page,
    request,
  }) => {
    await page.emulateMedia({ reducedMotion: motion });
    await seed(request);

    const card: QuickPressCase = {
      selector: '[data-node-id="tp.card"] [data-tag-chip]:has([aria-label="Go to tag group"])',
      nodeId: "tp.card",
      tagId: "tp.group",
    };
    const detail: QuickPressCase = {
      selector:
        '[data-detail-page="tp.detail.item"] [data-tag-chip]:has([aria-label="Go to tag group"])',
      nodeId: "tp.detail.item",
      tagId: "tp.group",
    };

    await page.goto("/node/tp.cards");
    await assertQuickHashPressNeverRemoves(page, request, card, 0, true);
    await assertQuickHashPressNeverRemoves(page, request, card, 33, false);

    await page.goto("/node/tp.detail");
    await assertQuickHashPressNeverRemoves(page, request, detail, 0, true);
    await assertQuickHashPressNeverRemoves(page, request, detail, 33, false);
  });
}

test("Tab visits Go then Remove as sibling stops, and Enter activates each", async ({
  page,
  request,
}) => {
  await seed(request);
  await page.goto("/node/tp.stuff");

  const titleGo = page.locator('[data-zoomed-root-header] [aria-label="Go to tag group"]');
  const titleRemove = page.locator('[data-zoomed-root-header] [aria-label="Remove tag group"]');
  await titleGo.focus();
  await expect(titleGo).toBeFocused();

  // Tab moves directly from Go to its sibling Remove button, making × visible.
  await page.keyboard.press("Tab");
  await expect(titleRemove).toBeFocused();
  await expect(titleRemove).toHaveCSS("pointer-events", "auto");

  // Shift+Tab returns to Go; Enter navigates to the tag page.
  await page.keyboard.press("Shift+Tab");
  await expect(titleGo).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/node\/tp\.group$/);

  // Back on Stuff: Tab to Remove and press Enter to untag without leaving.
  await page.goto("/node/tp.stuff");
  await titleGo.focus();
  await page.keyboard.press("Tab");
  await expect(titleRemove).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(titleGo).toHaveCount(0);
  await expect(page).toHaveURL(/\/node\/tp\.stuff$/);
  await expect.poll(() => tagsOf(request, "tp.stuff")).toEqual(["tp.extra"]);

  // Inline row chip: roving Tab reaches Go then Remove, and Enter removes.
  const inlineGo = page.locator('[data-node-id="tp.inline"] [aria-label="Go to tag member"]');
  const inlineRemove = page.locator('[data-node-id="tp.inline"] [aria-label="Remove tag member"]');
  await inlineGo.focus();
  await expect(inlineGo).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(inlineRemove).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(inlineGo).toHaveCount(0);
  await expect.poll(() => tagsOf(request, "tp.inline")).toEqual(["tp.extra"]);
});

test("protected system nodes and locked nodes omit Remove and refuse direct untag writes", async ({
  page,
  request,
}) => {
  // 1. Seeded system nodes (`isWritableField` closed on `sys.f.type`).
  for (const sysId of ["sys.gallery.source.openverse", "sys.role.ui.date-target"]) {
    await page.goto(`/node/${sysId}`);
    const chip = page.locator("[data-zoomed-root-header] [data-tag-chip]").first();
    await expect(chip).toBeVisible();
    await expect(chip.locator("[data-tag-remove]")).toHaveCount(0);

    const existingTags = await tagsOf(request, sysId);
    expect(existingTags.length).toBeGreaterThan(0);
    const firstTag = present(existingTags[0], `tag on ${sysId}`);
    const refusal = await postAction(request, "node.update", {
      id: sysId,
      unsetProps: [{ field: SYSTEM_IDS.typeField, value: ref(firstTag) }],
    });
    expect(refusal.status).not.toBe("succeeded");
    expect(await tagsOf(request, sysId)).toEqual(existingTags);
  }

  // 2. Active lock hides Remove on title and inline pills and refuses direct untagging.
  await ok(request, "node.add", { id: "tp.ext", text: "Demo", parent: null });
  await ok(request, "node.add", { id: "tp.lock", text: "Demo lock", parent: null });
  await ok(request, "tag.define", { id: "tp.locked-tag", name: "locked-item" });
  await ok(request, "node.add", {
    id: "tp.locked-node",
    text: "Locked Stuff",
    parent: ROOT,
    tags: ["tp.locked-tag"],
  });
  await ok(request, "node.add", {
    id: "tp.locked-child",
    text: "Locked Child",
    parent: "tp.locked-node",
    tags: ["tp.locked-tag"],
  });
  await ok(request, "node.update", {
    id: "tp.locked-tag",
    setProps: [{ field: SYSTEM_IDS.locksTaggedField, value: ref("tp.lock") }],
  });
  await ok(request, "node.update", {
    id: "tp.lock",
    setProps: [
      { field: SYSTEM_IDS.typeField, value: ref(SYSTEM_IDS.lockTag) },
      { field: SYSTEM_IDS.lockHolderField, value: ref("tp.ext") },
      { field: SYSTEM_IDS.lockKeepsField, value: ref(LOCK_KEEPS_OPTION_IDS.node) },
    ],
  });

  await page.goto("/node/tp.locked-node");
  const lockedTitle = page.locator("[data-zoomed-root-header] [data-tag-chip]").first();
  const lockedInline = page.locator('[data-node-id="tp.locked-child"] [data-tag-chip]').first();
  await expect(lockedTitle).toBeVisible();
  await expect(lockedTitle.locator("[data-tag-remove]")).toHaveCount(0);
  await expect(lockedInline).toBeVisible();
  await expect(lockedInline.locator("[data-tag-remove]")).toHaveCount(0);

  const lockedRefusal = await postAction(request, "node.update", {
    id: "tp.locked-node",
    unsetProps: [{ field: SYSTEM_IDS.typeField, value: ref("tp.locked-tag") }],
  });
  expect(lockedRefusal.status).not.toBe("succeeded");
  expect(await tagsOf(request, "tp.locked-node")).toEqual(["tp.locked-tag"]);
});

test.describe("touch phone width", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("tapping the visible hash on title and inline pills navigates and never removes", async ({
    page,
    request,
  }) => {
    await seed(request);
    for (const [selector, nodeId, tagId] of [
      [
        '[data-zoomed-root-header] [data-tag-chip]:has([aria-label="Go to tag group"])',
        "tp.stuff",
        "tp.group",
      ],
      [
        '[data-node-id="tp.inline"] [data-tag-chip]:has([aria-label="Go to tag member"])',
        "tp.inline",
        "tp.member",
      ],
    ] as const) {
      await page.goto("/node/tp.stuff");
      const chip = page.locator(selector);
      await expect(chip).toBeVisible();
      await expect(chip.locator("[data-tag-remove]")).toHaveCSS("pointer-events", "none");
      const markBox = present(await chip.locator("[data-tag-mark]").boundingBox(), "tag mark");
      await page.touchscreen.tap(markBox.x + markBox.width / 2, markBox.y + markBox.height / 2);
      await expect(page).toHaveURL(new RegExp(`/node/${tagId}$`));
      expect(await tagsOf(request, nodeId)).toContain(tagId);
    }
  });
});

for (const motion of ["no-preference", "reduce"] as const) {
  test(`first hittable frame of Remove already has final opacity and hidden hash (${motion} motion)`, async ({
    page,
    request,
  }) => {
    await page.emulateMedia({ reducedMotion: motion });
    await seed(request);
    await page.goto("/node/tp.stuff");

    const chip = page.locator(
      '[data-zoomed-root-header] [data-tag-chip]:has([aria-label="Go to tag group"])',
    );
    await expect(chip).toBeVisible();
    await page.mouse.move(8, 8);
    await expect(chip.locator("[data-tag-remove]")).toHaveCSS("pointer-events", "none");

    const markBox = present(await chip.locator("[data-tag-mark]").boundingBox(), "tag mark");
    const chipBox = present(await chip.boundingBox(), "title chip");
    const cx = markBox.x + markBox.width / 2;
    const cy = markBox.y + markBox.height / 2;
    const labelX = chipBox.x + chipBox.width * 0.75;

    // Sample every animation frame and capture the exact first frame Remove can be hit.
    const firstHitPromise = chip.evaluate(
      (el, pt) =>
        new Promise<{
          revealOpacity: number;
          removeOpacity: number;
          hashOpacity: number;
          revealPE: string;
          animations: number;
        }>((resolve, reject) => {
          const deadline = performance.now() + 3000;
          const tick = () => {
            const hit = document.elementFromPoint(pt.cx, pt.cy);
            if (hit?.closest("[data-tag-remove]") !== null) {
              const remove = el.querySelector("[data-tag-remove]");
              const reveal = remove?.closest("[data-reveal]");
              const hash = el.querySelector("[data-tag-mark] svg");
              const revealStyle = reveal ? getComputedStyle(reveal) : null;
              const removeStyle = remove ? getComputedStyle(remove) : null;
              const hashStyle = hash ? getComputedStyle(hash) : null;
              const animations = [reveal, remove, hash]
                .filter((node): node is Element => node !== null && node !== undefined)
                .flatMap((node) => node.getAnimations()).length;
              resolve({
                revealOpacity: revealStyle ? Number(revealStyle.opacity) : -1,
                removeOpacity: removeStyle ? Number(removeStyle.opacity) : -1,
                hashOpacity: hashStyle ? Number(hashStyle.opacity) : -1,
                revealPE: revealStyle?.pointerEvents ?? "",
                animations,
              });
              return;
            }
            if (performance.now() > deadline) {
              reject(new Error("Remove never became hittable"));
              return;
            }
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }),
      { cx, cy },
    );

    // Move onto the pill label so Remove reveals without a separate hover fade.
    await page.mouse.move(labelX, cy);

    const frame = await firstHitPromise;
    await page.waitForTimeout(150);
    const settled = await chip.evaluate((el) => {
      const remove = el.querySelector("[data-tag-remove]");
      const reveal = remove?.closest("[data-reveal]");
      const hash = el.querySelector("[data-tag-mark] svg");
      return {
        revealOpacity: reveal ? Number(getComputedStyle(reveal).opacity) : -1,
        removeOpacity: remove ? Number(getComputedStyle(remove).opacity) : -1,
        hashOpacity: hash ? Number(getComputedStyle(hash).opacity) : -1,
      };
    });
    expect(frame.revealPE).toBe("auto");
    expect(frame.revealOpacity).toBe(1);
    expect(frame.removeOpacity).toBe(settled.removeOpacity);
    expect(frame.removeOpacity).toBeGreaterThanOrEqual(0.6);
    expect(frame.hashOpacity).toBe(0);
    expect(frame.revealOpacity).toBe(settled.revealOpacity);
    expect(frame.hashOpacity).toBe(settled.hashOpacity);
    expect(frame.animations).toBe(0);
  });
}

test("removing the first of two neighbouring tags with a still pointer does not arm the second", async ({
  page,
  request,
}) => {
  await seed(request);
  await page.goto("/node/tp.stuff");

  const firstChip = page.locator(
    '[data-zoomed-root-header] [data-tag-chip]:has([aria-label="Go to tag group"])',
  );
  const secondChip = page.locator(
    '[data-zoomed-root-header] [data-tag-chip]:has([aria-label="Go to tag extra"])',
  );
  await expect(firstChip).toBeVisible();
  await expect(secondChip).toBeVisible();

  const markBox = present(await firstChip.locator("[data-tag-mark]").boundingBox(), "first mark");
  const cx = markBox.x + markBox.width / 2;
  const cy = markBox.y + markBox.height / 2;

  await page.mouse.move(8, 8);
  await page.mouse.move(cx + 6, cy);
  await page.mouse.move(cx, cy);
  await expect(firstChip.locator("[data-tag-remove]")).toHaveCSS("pointer-events", "auto");

  // Click to remove #group without moving the pointer.
  await page.mouse.down();
  await page.mouse.up();
  await expect(firstChip).toHaveCount(0);
  await expect.poll(() => tagsOf(request, "tp.stuff")).toEqual(["tp.extra"]);

  // #extra slid under the stationary pointer: wait well past 200 ms.
  const underPointer = await page.evaluate(
    (pt) => document.elementFromPoint(pt.cx, pt.cy)?.closest("[data-tag-chip]")?.textContent ?? "",
    { cx, cy },
  );
  expect(underPointer).toContain("extra");

  await page.waitForTimeout(450);
  await expect(secondChip.locator("[data-tag-remove]")).toHaveCSS("pointer-events", "none");

  // Pressing again at the same coordinates navigates to #extra and keeps the tag.
  await page.mouse.down();
  await page.mouse.up();
  await expect(page).toHaveURL(/\/node\/tp\.extra$/);
  expect(await tagsOf(request, "tp.stuff")).toEqual(["tp.extra"]);
});

test("hovering pen reveals Remove after the wait and removes the tag", async ({
  page,
  request,
}) => {
  await seed(request);
  await page.goto("/node/tp.stuff");

  const chip = page.locator(
    '[data-node-id="tp.inline"] [data-tag-chip]:has([aria-label="Go to tag member"])',
  );
  await expect(chip).toBeVisible();
  const remove = chip.locator("[data-tag-remove]");
  const markBox = present(await chip.locator("[data-tag-mark]").boundingBox(), "inline mark");
  const cx = markBox.x + markBox.width / 2;
  const cy = markBox.y + markBox.height / 2;

  const cdp = await page.context().newCDPSession(page);
  // Isolate Chromium pen input from Blink's synthetic mouse boundary events.
  await page.evaluate(() => {
    for (const type of ["pointerover", "pointerenter", "pointermove", "mouseover", "mouseenter"]) {
      window.addEventListener(
        type,
        (e) => {
          if (e instanceof PointerEvent && e.pointerType === "mouse") {
            e.stopImmediatePropagation();
          }
        },
        true,
      );
    }
  });
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: cx + 8,
    y: cy,
    pointerType: "pen",
  });
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: cx,
    y: cy,
    pointerType: "pen",
  });

  await expect(remove).toHaveCSS("pointer-events", "auto");
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: cx,
    y: cy,
    button: "left",
    buttons: 1,
    clickCount: 1,
    pointerType: "pen",
  });
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: cx,
    y: cy,
    button: "left",
    buttons: 0,
    clickCount: 1,
    pointerType: "pen",
  });

  await expect(chip).toHaveCount(0);
  await expect(page).toHaveURL(/\/node\/tp\.stuff$/);
  await expect.poll(() => tagsOf(request, "tp.inline")).toEqual(["tp.extra"]);
});

test("Tab to Remove keeps Remove visible when mouse moves in and out, and Enter removes the tag", async ({
  page,
  request,
}) => {
  await seed(request);
  await page.goto("/node/tp.stuff");

  const chip = page.locator(
    '[data-zoomed-root-header] [data-tag-chip]:has([aria-label="Go to tag group"])',
  );
  const go = chip.locator('[aria-label="Go to tag group"]');
  const remove = chip.locator("[data-tag-remove]");
  const reveal = chip.locator("[data-reveal]");
  const hash = chip.locator("[data-tag-mark] svg");

  await go.focus();
  await page.keyboard.press("Tab");
  await expect(remove).toBeFocused();
  await expect(remove).toHaveCSS("pointer-events", "auto");
  await expect(reveal).toHaveCSS("opacity", "1");
  await expect(hash).toHaveCSS("opacity", "0");

  // Move mouse into the pill and then out of it: keyboard focus keeps Remove visible.
  const box = present(await chip.boundingBox(), "title chip");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.move(8, 8);

  await expect(remove).toBeFocused();
  await expect(remove).toHaveCSS("pointer-events", "auto");
  await expect(reveal).toHaveCSS("opacity", "1");
  await expect(hash).toHaveCSS("opacity", "0");

  await page.keyboard.press("Enter");
  await expect(chip).toHaveCount(0);
  await expect(page).toHaveURL(/\/node\/tp\.stuff$/);
  await expect.poll(() => tagsOf(request, "tp.stuff")).toEqual(["tp.extra"]);
});
