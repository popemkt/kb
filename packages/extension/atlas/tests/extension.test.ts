/** The atlas family declares its page, and only that: it reads the points others hold. */
import { describe, expect, test } from "bun:test";
import { BUNDLED_CAPABILITIES, BUNDLED_DECLARATIONS } from "@kb/bundled";
import { CALL_STAGES } from "@kb/contracts";
import { AtlasView, atlasExtension, atlasPlugin } from "@kb/atlas";

describe("atlas family", () => {
  test("is bundled, on by default, and declares its page and no point", () => {
    expect(BUNDLED_DECLARATIONS).toContain(atlasExtension);
    expect(atlasExtension.optional).toEqual({ byDefault: "on" });
    expect(atlasExtension.views?.map((view) => view.key)).toEqual([AtlasView]);
    expect(atlasExtension.points).toBeUndefined();
    expect(atlasPlugin().name).toBe("atlas");
  });

  test("every point kb ships says what it is, and names a real step when it names one", () => {
    const stages = new Set<string>(CALL_STAGES.map(({ id }) => id));
    const silent = BUNDLED_CAPABILITIES.points
      .filter(({ spec }) => spec.about === undefined || !stages.has(spec.about.at ?? "run"))
      .map(({ name }) => name);
    expect(silent).toEqual([]);
  });
});
