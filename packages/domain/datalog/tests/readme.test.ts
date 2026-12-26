/** The README's example is `example.ts`, and answers what it says. */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { rows } from "./example.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("the README's example is the one this runs", () => {
  expect(read("../README.md")).toContain(`\`\`\`ts\n${read("./example.ts")}\`\`\``);
  expect(rows).toEqual([["bob", 20.5]]);
});
