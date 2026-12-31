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
      return el?.closest("[data-row-line], [data-slots]");
    });
    await Promise.allSettled(moving.map((animation) => animation.finished));
  });
