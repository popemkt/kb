/**
 * The person a call is made for (`ActionInvocation.person`, DESIGN.md →
 * Surfaces → Who the person is): the surface stamps the one it vouches for
 * behind a request (`onWire`), a wire that relays a call made in this
 * process keeps its person, no request can name one, and a call made
 * inside another is made for the outer call's person, whatever it says,
 * a script's included (`callWithin`).
 */
import { describe, expect, test } from "bun:test";
import {
  PAGE_WIRE,
  onWire,
  requestOf,
  type ActionInvocation,
  type Person,
  type RunningCall,
  type SurfaceWire,
} from "@kb/contracts";
import { callWithin } from "@kb/sandbox";

const PROGRAM_WIRE: SurfaceWire = { carriesApproval: false, actor: "agent" };
const ANA: Person = { id: "tailscale:ana@example.com", name: "Ana", provider: "tailscale" };
const BO: Person = { id: "tailscale:bo@example.com", name: "Bo", provider: "tailscale" };

function running(invocation: ActionInvocation): RunningCall {
  return {
    invocation,
    action: { id: invocation.id, mode: { kind: "write" } },
    family: null,
    within: [],
    scope: "write",
  };
}

describe("the person a surface vouches for", () => {
  test("is stamped on the call its request makes, and absent when it vouches for nobody", () => {
    const request = { id: "node.add", input: {} };
    expect(onWire(PAGE_WIRE, request, ANA).person).toEqual(ANA);
    expect(onWire(PROGRAM_WIRE, request, ANA).person).toEqual(ANA);
    expect("person" in onWire(PROGRAM_WIRE, request)).toBe(false);
  });

  test("is no request's to name: an envelope that names one has it dropped", () => {
    const made = requestOf({ id: "node.add", input: {}, person: BO });
    if (!("request" in made)) throw new Error(made.invalid);
    expect("person" in made.request).toBe(false);
    expect("person" in onWire(PAGE_WIRE, made.request)).toBe(false);
  });

  test("a wire that relays a call made in this process keeps its person; any other stamps its own", () => {
    const made = onWire(PAGE_WIRE, { id: "node.add", input: {} }, ANA);
    expect(onWire(PAGE_WIRE, made, BO).person).toEqual(ANA);
    expect(onWire(PROGRAM_WIRE, made, BO).person).toEqual(BO);
    expect("person" in onWire(PROGRAM_WIRE, made)).toBe(false);
  });
});

describe("a call made inside another", () => {
  test("is made for the outer call's person, whoever it names", () => {
    const outer = running({ id: "test.outer", input: {}, actor: "human", person: ANA });
    expect(callWithin(outer, { id: "node.get", input: {} })?.person).toEqual(ANA);
    const claimed: ActionInvocation = { id: "node.get", input: {}, actor: "human", person: BO };
    expect(callWithin(outer, claimed).person).toEqual(ANA);
    const nobodys = running({ id: "test.outer", input: {}, actor: "agent" });
    expect("person" in callWithin(nobodys, claimed)).toBe(false);
  });

  test("a script's is made for the person whose call runs it, under its own grant", () => {
    const run = running({
      id: "ext.code.script.run",
      input: {},
      actor: "script",
      person: ANA,
      script: { subject: null, grant: {} },
    });
    const inner = callWithin(run, { id: "node.get", input: {} });
    expect(inner).toMatchObject({ actor: "script", person: ANA });
  });

  test("one made while nothing runs keeps the person it was made for", () => {
    const made: ActionInvocation = { id: "node.get", input: {}, actor: "cli", person: ANA };
    expect(callWithin(null, made).person).toEqual(ANA);
  });
});
