import { expect, test } from "bun:test";
import { TextFormats } from "../src/index.ts";

test("a second writer cannot take another format's id", () => {
  const first = { id: "sample", label: "Sample", mediaType: "text/x-sample", write: () => "first" };
  const second = { ...first, write: () => "second" };
  expect(() => new TextFormats([{ textFormats: [first] }, { textFormats: [second] }])).toThrow(
    "duplicate text format sample",
  );
});

test("with no families the build claims no paste and offers no formats", () => {
  const formats = new TextFormats([]);
  expect(formats.paste("- a\n- b")).toBeNull();
  expect(formats.ids).toEqual([]);
  expect(formats.choices("read", "ids")).toBe("");
  expect(formats.choices("write", "ids")).toBe("");
});

test("a malformed paste pattern names its provider before any paste", () => {
  const bad = {
    id: "broken.poem",
    label: "Poem",
    mediaType: "text/plain",
    pastePattern: "[",
    read: () => ({ ok: true as const, words: [], items: [] }),
    write: () => "",
  };
  expect(() => new TextFormats([{ textFormats: [bad] }])).toThrow("broken.poem");
});
