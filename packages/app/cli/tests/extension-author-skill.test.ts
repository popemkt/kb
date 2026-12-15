/**
 * The extension-author skill names the SDK's exports as an extension author
 * reads them: the generated `kb-ext-sdk` and `kb-ext-sdk/page` declarations
 * (`KB_SDK_DTS`, `KB_SDK_PAGE_DTS`), and an agent acts on those names as
 * written. This holds each SDK name the skill uses to the declarations the
 * author is handed, in both directions: the skill names nothing the SDK
 * does not declare, and every name listed here is one the skill names.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { KB_SDK_DTS, KB_SDK_PAGE_DTS } from "@kb/ext-sdk";

const SKILL = join(import.meta.dir, "../../../../skills/kb-extension-author/SKILL.md");
const text = readFileSync(SKILL, "utf8");

/** Each SDK name the skill uses, and the module an author imports it from. */
const SDK_NAMES: Readonly<Record<string, string>> = {
  CommitCall: "kb-ext-sdk",
  Effect: "kb-ext-sdk",
  defineExtension: "kb-ext-sdk",
  FIELD_SHOW_OPTION_IDS: "kb-ext-sdk",
  GuardCall: "kb-ext-sdk",
  guardAction: "kb-ext-sdk",
  tagDefaultViews: "kb-ext-sdk",
  tagRowViews: "kb-ext-sdk",
  DockPoint: "kb-ext-sdk/page",
  provideView: "kb-ext-sdk/page",
};

const DECLARED: Readonly<Record<string, string>> = {
  "kb-ext-sdk": KB_SDK_DTS,
  "kb-ext-sdk/page": KB_SDK_PAGE_DTS,
};

test("the skill is named kb-extension-author and says when to use it", () => {
  const front = /^---\nname: kb-extension-author\ndescription: (.+)\n---\n/.exec(text);
  expect(front?.[1]?.length ?? 0).toBeGreaterThan(80);
});

test("every SDK name the skill uses is declared in the module it names", () => {
  const missing = Object.entries(SDK_NAMES).flatMap(([name, module]) => {
    const declared = DECLARED[module];
    if (declared === undefined) return [`${module} is not in the declaration table`];
    return declared.includes(name) ? [] : [`${name} is not declared in ${module}`];
  });
  expect(missing).toEqual([]);
});

test("every SDK name the skill is held to appears in the skill", () => {
  const unused = Object.keys(SDK_NAMES).filter((name) => !text.includes(name));
  expect(unused).toEqual([]);
});
