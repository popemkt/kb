import type { CDPSession, Page } from "playwright/test";
import { present } from "@kb/model";

export interface Finger {
  readonly x: number;
  readonly y: number;
}

/**
 * Fingers on the glass, sent the way a real screen's are (CDP
 * `Input.dispatchTouchEvent`): each call is the fingers down now, by id; a
 * finger left out has lifted, and none lifts all.
 */
export class Fingers {
  private readonly cdp: CDPSession;

  private constructor(cdp: CDPSession) {
    this.cdp = cdp;
  }

  static async on(page: Page): Promise<Fingers> {
    return new Fingers(await page.context().newCDPSession(page));
  }

  private down = 0;

  async touch(...fingers: Finger[]): Promise<void> {
    const touchPoints = fingers.map((finger, id) => ({ ...finger, id }));
    const type =
      fingers.length === 0 ? "touchEnd" : fingers.length > this.down ? "touchStart" : "touchMove";
    this.down = fingers.length;
    await this.cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
  }

  /** Fingers moved from where `from` holds them to `to`, in `steps` frames. */
  async slide(from: readonly Finger[], to: readonly Finger[], steps = 8): Promise<void> {
    for (let step = 1; step <= steps; step += 1) {
      const t = step / steps;
      await this.touch(
        ...from.map((f, i) => {
          const end = present(to[i], "a finger to slide to");
          return { x: f.x + (end.x - f.x) * t, y: f.y + (end.y - f.y) * t };
        }),
      );
    }
  }

  async lift(): Promise<void> {
    await this.touch();
  }

  /** The platform takes the touch away: a call comes in, or the page's scroll does. */
  async cancel(): Promise<void> {
    this.down = 0;
    await this.cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
  }
}
