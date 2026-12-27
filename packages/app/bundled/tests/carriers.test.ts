import { expect, test } from "bun:test";
import { BUNDLED_CARRIERS, BUNDLED_DECLARATIONS } from "@kb/bundled";

test("an engine reads values with the carriers the declarations name, and no others", () => {
  const declared = BUNDLED_DECLARATIONS.flatMap(({ refCarriers }) => refCarriers ?? []);
  expect(declared.length).toBeGreaterThan(0);
  expect(new Set(BUNDLED_CARRIERS)).toEqual(new Set(declared));
  expect(BUNDLED_CARRIERS).toHaveLength(declared.length);
  // The same objects, not two that look alike.
  for (const carrier of declared) expect(BUNDLED_CARRIERS).toContain(carrier);
});
