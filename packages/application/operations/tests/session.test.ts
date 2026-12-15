/**
 * The tab session a call is made in (DESIGN.md → Action registry → The tab
 * session): every wire carries it, the envelope sent to another process
 * keeps it, and a call made inside another is made in the outer call's.
 */
import { describe, expect, test } from "bun:test";
import {
  PAGE_WIRE,
  hasPerson,
  envelopeOf,
  onWire,
  type ActionInvocation,
  type RunningCall,
  type SurfaceWire,
} from "@kb/contracts";
import { callWithin } from "@kb/sandbox";

const PROGRAM_WIRE: SurfaceWire = { carriesApproval: false, actor: "agent" };

function running(invocation: ActionInvocation): RunningCall {
  return {
    invocation,
    action: { id: invocation.id, mode: { kind: "read" } },
    family: null,
    within: [],
    scope: "read",
  };
}

describe("the tab session a call is made in", () => {
  test("every wire carries it, and the envelope keeps it", () => {
    const request = { id: "ui.navigate", input: { route: "/graph" }, session: "tab.a" };
    expect(onWire(PAGE_WIRE, request).session).toBe("tab.a");
    expect(onWire(PROGRAM_WIRE, request).session).toBe("tab.a");
    expect(envelopeOf(onWire(PROGRAM_WIRE, request))).toEqual({ ...request, caller: "program" });
    expect(envelopeOf({ id: "ui.screen", input: {} })).toEqual({ id: "ui.screen", input: {} });
  });

  test("a call made inside another is made in its session unless it names its own", () => {
    const outer = running({ id: "node.add", input: {}, actor: "agent", session: "tab.a" });
    expect(callWithin(outer, { id: "node.get", input: {} })?.session).toBe("tab.a");
    expect(callWithin(outer, { id: "node.get", input: {}, session: "tab.b" })?.session).toBe(
      "tab.b",
    );
    const sessionless = running({ id: "node.add", input: {}, actor: "cli" });
    expect(callWithin(sessionless, { id: "node.get", input: {} })).toEqual({
      id: "node.get",
      input: {},
      actor: "cli",
      caller: "program",
      approved: false,
    });
  });

  test("a script's call is made in its run's session, whatever it names", () => {
    const run = running({
      id: "ext.code.script.run",
      input: {},
      actor: "script",
      session: "tab.a",
      script: { subject: null, grant: {} },
    });
    const call = callWithin(run, { id: "node.get", input: {}, session: "tab.b" });
    expect(call?.actor).toBe("script");
    expect(call?.session).toBe("tab.a");
  });
});

describe("approval on inner calls", () => {
  test("inherits approval, keeps declines, and never mints approval", () => {
    const request = { id: "sandbox.trust", input: {}, approved: true };
    const unapproved = running({ id: "outer", input: {}, actor: "agent" });
    expect(callWithin(unapproved, request)?.approved).toBe(false);
    expect(hasPerson(callWithin(unapproved, { ...request, actor: "human" }))).toBe(false);
    const approved = running({ ...unapproved.invocation, approved: true });
    expect(callWithin(approved, { id: request.id, input: {} })?.approved).toBe(true);
    expect(callWithin(approved, { ...request, approved: false })?.approved).toBe(false);
    const declined = running({ id: "outer", input: {}, actor: "human", approved: false });
    expect(callWithin(declined, request)?.approved).toBe(false);
    const script = running({ ...approved.invocation, actor: "script" });
    expect(callWithin(script, request)?.approved).toBeUndefined();
    const guest = callWithin(approved, {
      ...request,
      actor: "script",
      script: { subject: null, grant: {} },
    });
    expect(guest.actor).toBe("script");
    expect(guest.approved).toBeUndefined();
  });
});
