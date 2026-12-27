/**
 * The shape of a node id, said once (`model.ts` → `isNodeIdShaped`): what a
 * log may name as a node without reading what anything else says.
 */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import {
  frameViewNodeId,
  freshId,
  isNodeIdShaped,
  isPlainlyNodeId,
  SYSTEM_IDS,
} from "../src/index.ts";

describe("a node id's shape", () => {
  test("is every id kb mints, and every reserved one", () => {
    expect(isNodeIdShaped(Effect.runSync(freshId))).toBe(true);
    for (const id of Object.values(SYSTEM_IDS)) expect(isNodeIdShaped(id)).toBe(true);
    const binding = "sys.shortcut.binding.canvas:canvas.rest:sys.cmd.keyboard.canvas.rest%3Aselect";
    expect(isNodeIdShaped(binding)).toBe(true);
    expect(isNodeIdShaped(frameViewNodeId(Effect.runSync(freshId)))).toBe(true);
  });

  test("is not text, even text that holds an id", () => {
    expect(isNodeIdShaped("private customer information")).toBe(false);
    expect(isNodeIdShaped("sys.f.type and more")).toBe(false);
    expect(isNodeIdShaped(`see [[${Effect.runSync(freshId)}]]`)).toBe(false);
    expect(isNodeIdShaped("01jbz8y3k4m5n6p7q8r9s0t1v2")).toBe(false);
    expect(isNodeIdShaped("Reading 01KX9GH0STN0DE000000000000")).toBe(false);
    expect(isNodeIdShaped("")).toBe(false);
  });

  test("a reserved id that is a word too is not plainly one", () => {
    expect(isPlainlyNodeId(Effect.runSync(freshId))).toBe(true);
    const words = Object.values(SYSTEM_IDS).filter((id) => !isPlainlyNodeId(id));
    expect(words.toSorted()).toEqual([SYSTEM_IDS.pinnedRoot, SYSTEM_IDS.viewsList]);
  });
});
