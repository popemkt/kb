import type { Locator, Page } from "playwright/test";

/** Where the part whose options are open goes: the way that needs no drag. */
export const placeOf = (editor: Locator) => editor.getByRole("combobox", { name: "Place" });

/** Put the part whose options are open in `place`, by its name. */
export const putIn = (editor: Locator, place: string) =>
  placeOf(editor).selectOption({ label: place });

/** Once what a change moved has glided into place: before that a part is still under way. */
export const glided = (page: Page) =>
  page.evaluate(async () => {
    const moving = document.getAnimations().filter(({ effect }) => {
      const el = effect instanceof KeyframeEffect ? effect.target : null;
      return el?.closest("[data-row-line], [data-arrange]");
    });
    await Promise.allSettled(moving.map((animation) => animation.finished));
  });

/** Open Arrange rows from ⌘K. */
export async function openArrange(page: Page) {
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("combobox", { name: "Search and open" }).fill("arrange rows");
  await page.getByRole("option", { name: /Arrange rows/ }).click();
}

/** A place of the example row, or "out" for the list of what is off it. */
export const placeAt = (page: Page, place: string) =>
  page.locator('[data-arrange] [data-row-destination="' + place + '"]');

/** A part in the editor, on the example row or off it. */
export const partOf = (page: Page, id: string) =>
  page.locator('[data-arrange] [data-row-part="' + id + '"]').first();

/** Take what is in the hand on to a place. */
export async function toPlace(page: Page, place: string) {
  const box = await placeAt(page, place).boundingBox();
  if (!box) throw new Error("Missing place " + place);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 3 });
}

/** Take a part by the mouse to a place, and hold it there. */
export async function carry(page: Page, id: string, place: string) {
  await glided(page);
  await partOf(page, id).hover();
  await page.mouse.down();
  await toPlace(page, place);
}

/** The part of that name in a place: on the example row a part shows its face, not its name. */
export const held = (place: Locator, name: string) =>
  place.getByRole("button", { name, exact: true });

/** The names of the parts found, in order. */
export const namesIn = (parts: Locator) =>
  parts.evaluateAll((all) => all.map((el) => el.getAttribute("aria-label")));
