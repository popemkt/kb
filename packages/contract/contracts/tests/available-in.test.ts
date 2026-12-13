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
  entry("ext.a.writes", { mode: { kind: "write" } }),
];
const PERSON = { actor: "human" } as const;

describe("availableIn", () => {
  test("is true for a listed action, by its id or an alias, even one a person must approve", () => {
    expect(availableIn(LISTED, "node.get", PERSON, "write")).toBe(true);
    expect(availableIn(LISTED, "agent.complete", PERSON, "write")).toBe(true);
    expect(availableIn(LISTED, "ext.a.asks", PERSON, "write")).toBe(true);
  });

  test("is false for an action this host does not offer, one denied, or one that does not admit the caller", () => {
    expect(availableIn(LISTED, "ext.ledger.draft", PERSON, "write")).toBe(false);
    expect(availableIn(LISTED, "ext.a.denied", PERSON, "write")).toBe(false);
    expect(availableIn(LISTED, "ext.a.devices", PERSON, "write")).toBe(false);
  });

  test("at read scope, a write is not available, as the invoke core refuses it there", () => {
    expect(availableIn(LISTED, "ext.a.writes", PERSON, "write")).toBe(true);
    expect(availableIn(LISTED, "ext.a.writes", PERSON, "read")).toBe(false);
    expect(availableIn(LISTED, "node.get", PERSON, "read")).toBe(true);
  });

  test("a program's call is refused what admits only a person, and a device's what admits no device", () => {
    const program = { actor: "agent", caller: "program" } as const;
    const device = { actor: "agent", caller: "capture-device" } as const;
    expect(availableIn(LISTED, "ext.a.devices", device, "write")).toBe(true);
    expect(availableIn(LISTED, "node.get", device, "write")).toBe(false);
    expect(availableIn(LISTED, "node.get", program, "write")).toBe(true);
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
