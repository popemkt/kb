import { describe, expect, test } from "bun:test";
import { ATLAS_PATH, atlasPath, matchAtlas, NOBODY } from "@kb/atlas";

describe("the atlas's address", () => {
  test("opens at what it was made for, and is the atlas alone for nothing", () => {
    expect(atlasPath()).toBe(ATLAS_PATH);
    for (const params of [
      {},
      { by: "outline" },
      { by: NOBODY },
      { at: "act/guard" },
      { by: "my kit", at: "ext.recipes.beside" },
    ])
      expect(matchAtlas(atlasPath(params))).toEqual(params);
  });

  test("is its own path alone", () => {
    expect(matchAtlas("/atlas/")).toEqual({});
    for (const path of ["/atlases", "/atlas/by", "/atlas/at/a/by/b", "/node/atlas"])
      expect(matchAtlas(path)).toBeNull();
  });
});
