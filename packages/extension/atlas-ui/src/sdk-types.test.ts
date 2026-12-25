import { KB_SDK_DTS, KB_SDK_PAGE_DTS } from "@kb/ext-sdk";
import { describe, expect, it } from "vitest";
import { takenAt } from "./sdk-types";

/** Every point key a module's declarations offer an extension. */
const pointKeys = (dts: string) =>
  [...dts.matchAll(/^ {2}export const (\w+): Point(?:Key|Name)</gmu)].map(([, key]) => key ?? "");

describe("takenAt", () => {
  it("says what every point the SDK offers takes", () => {
    for (const dts of [KB_SDK_DTS, KB_SDK_PAGE_DTS]) {
      const keys = pointKeys(dts);
      expect(keys.length).toBeGreaterThan(5);
      expect(keys.filter((key) => takenAt(dts, key) === null)).toEqual([]);
    }
  });

  it("is the value's type where an extension writes the value itself", () => {
    expect(takenAt(KB_SDK_PAGE_DTS, "DockPoint")).toMatch(/^interface Dock \{\n[^]*\n\}$/u);
  });

  it("is the helper that makes a contribution, with the types it is handed", () => {
    const taken = takenAt(KB_SDK_PAGE_DTS, "RoutePoint");
    expect(taken).toMatch(/^function provideRoute</u);
    expect(taken).toContain("\n\ninterface Route<P> {");
  });

  it("is nothing for a key the SDK does not declare", () => {
    expect(takenAt(KB_SDK_PAGE_DTS, "NoSuchPoint")).toBeNull();
  });
});
