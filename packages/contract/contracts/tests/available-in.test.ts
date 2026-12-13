/**
 * Whether an action is available to a caller (`availableIn`): the one rule
 * a family's server code (`actionAvailable`) and a page half
 * (`useActionAvailable`) ask by, read from what `kb.manifest` listed for
 * the caller (`decidedActions`).
 */
import { describe, expect, test } from "bun:test";
import { availableIn, decidedActions, type DecidedEntry } from "@kb/contracts";

const entry = (id: string, extra: Partial<DecidedEntry> = {}): DecidedEntry => ({
  id,
  title: id,
  description: id,
  mode: { kind: "read" },
  inputSchema: {},
  outputSchema: {},
  decision: "allow",
  ...extra,
});

const LISTED: readonly DecidedEntry[] = [
  entry("node.get"),
  entry("ext.agent.complete"),
  entry("agent.complete", { aliasOf: "ext.agent.complete" }),
  entry("ext.a.asks", { decision: "ask" }),
  entry("ext.a.denied", { decision: "deny" }),
  entry("ext.a.devices", { callers: ["capture-device"] }),
];
const PERSON = { actor: "human" } as const;

describe("availableIn", () => {
  test("is true for a listed action, by its id or an alias, even one a person must approve", () => {
    expect(availableIn(LISTED, "node.get", PERSON)).toBe(true);
    expect(availableIn(LISTED, "agent.complete", PERSON)).toBe(true);
    expect(availableIn(LISTED, "ext.a.asks", PERSON)).toBe(true);
  });

  test("is false for an action this host does not offer, one denied, or one that does not admit the caller", () => {
    expect(availableIn(LISTED, "ext.kitty.draft", PERSON)).toBe(false);
    expect(availableIn(LISTED, "ext.a.denied", PERSON)).toBe(false);
    expect(availableIn(LISTED, "ext.a.devices", PERSON)).toBe(false);
  });
});

describe("decidedActions", () => {
  test("reads a manifest receipt's actions, and none from a failed or misshapen one", () => {
    const output = { actions: LISTED, views: [], extensions: [] };
    expect(decidedActions({ status: "succeeded", id: "kb.manifest", output })).toHaveLength(
      LISTED.length,
    );
    expect(
      decidedActions({ status: "failed", id: "kb.manifest", code: "forbidden", message: "no" }),
    ).toEqual([]);
    expect(decidedActions({ status: "succeeded", id: "kb.manifest", output: {} })).toEqual([]);
  });
});
