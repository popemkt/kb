import type { Page } from "playwright/test";

/**
 * The keyboard an iPhone draws over the page. The window keeps its size
 * under it, and only the visual viewport says it has come, so that is what
 * this moves. A browser on a computer has no such keyboard to open.
 */
export class ScreenKeyboard {
  private readonly page: Page;
  private readonly size: { readonly width: number; readonly height: number };

  private constructor(page: Page, size: { readonly width: number; readonly height: number }) {
    this.page = page;
    this.size = size;
  }

  /** On `page`, before it opens at `size`. */
  static async on(
    page: Page,
    size: { readonly width: number; readonly height: number },
  ): Promise<ScreenKeyboard> {
    await page.addInitScript((seen) => {
      const viewport = Object.assign(new EventTarget(), { offsetTop: 0, offsetLeft: 0, ...seen });
      Object.defineProperty(window, "visualViewport", { value: viewport });
    }, size);
    return new ScreenKeyboard(page, size);
  }

  /** Open it, `tall` px of it. Answers where the page a person sees now ends. */
  async open(tall: number): Promise<number> {
    const height = this.size.height - tall;
    await this.page.evaluate((next) => {
      const seen = window.visualViewport;
      if (seen === null) throw new Error("no visual viewport");
      Object.assign(seen, { height: next });
      seen.dispatchEvent(new Event("resize"));
    }, height);
    return height;
  }
}
