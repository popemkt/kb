/** The nodes the datalog cases run over: each is here for one quirk, named beside it. */
import type { ClockSample, KbNode, PropValue } from "@kb/model";

const AT = "2026-01-01T00:00:00.000Z";
const node = (id: string, over: Partial<KbNode> = {}): KbNode => ({
  id,
  text: id,
  props: {},
  children: [],
  createdAt: AT,
  updatedAt: AT,
  ...over,
});
const ref = (v: string): PropValue => ({ t: "ref", v });
const str = (v: string): PropValue => ({ t: "str", v });
const num = (v: number): PropValue => ({ t: "num", v });
const bool = (v: boolean): PropValue => ({ t: "bool", v });

/** The clock every clocked case runs with: 2026-10-20T22:30Z, which is the 21st in Amsterdam. */
export const CLOCK: ClockSample = {
  nowMs: Date.UTC(2026, 9, 20, 22, 30),
  timeZone: "Europe/Amsterdam",
};

/** More values than DataScript pulls of one attribute unasked. */
export const MANY: readonly number[] = Array.from({ length: 1001 }, (_, i) => i);

export const FIXTURE: readonly KbNode[] = [
  // tags: #task extends #item, so `:node/is` closes over it
  node("t.item", { text: "item" }),
  node("t.task", { text: "task", props: { "sys.f.extends": [ref("t.item")] } }),
  node("s.doing", { text: "Doing" }),
  node("s.done", { text: "Done" }),
  // ordered children, one of them dangling ("gone"), and one more listed after it
  node("a", {
    text: "Draft plan",
    children: ["a2", "gone", "a1", "a3"],
    props: {
      "sys.f.type": [ref("t.task")],
      status: [ref("s.doing")],
      est: [num(3)],
      due: [str("2026-10-21")],
      flag: [bool(true)],
    },
  }),
  // a multi-valued ref, a number that is also fractional elsewhere, false
  node("b", {
    text: "retro notes",
    props: {
      "sys.f.type": [ref("t.task")],
      status: [ref("s.done"), ref("s.doing")],
      est: [num(5)],
      due: [str("2026-11-04")],
      flag: [bool(false)],
    },
    createdAt: "2026-10-18T09:00:00.000Z",
  }),
  // a dangling ref beside a live one; a field that holds a string, a number and a bool; mentions a in text
  node("c", {
    text: "Other, see [[a]]",
    props: {
      "sys.f.type": [ref("t.item")],
      status: [ref("s.gone"), ref("s.done")],
      mix: [str("x"), num(3), bool(true), ref("a")],
      est: [num(-2.5)],
    },
  }),
  // a field whose every value is a string, one of them a node's id; an empty string
  node("d", {
    text: "",
    props: { status: [str("Doing")], mix: [str("a"), str("3"), str("")], est: [num(0)] },
  }),
  // a duplicate value in one field, and the same target by two carriers
  node("e", {
    text: "[[a]] and [[b]] and [[a]]",
    props: { dup: [str("x"), str("x")], rel: [ref("a"), ref("a")], est: [num(3)] },
  }),
  node("a1", { text: "step one" }),
  node("a2", { text: "step two", children: ["a21"] }),
  node("a3", { text: "Step three" }),
  node("a21", { text: "leaf" }),
  // a ref-field lineage p0 -> p1 -> p2 -> p0 (a cycle), with junk beside each step
  node("p0", { props: { parent: [ref("p1"), num(7), bool(false), str("p2"), ref("ghost")] } }),
  node("p1", { props: { parent: [ref("p2")] } }),
  node("p2", { props: { parent: [ref("p0"), ref("p2")] } }),
  // an acyclic lineage
  node("q0", { props: { up: [ref("q1")] } }),
  node("q1", { props: { up: [ref("q2")] } }),
  node("q2", { props: { up: [ref("q3")] } }),
  node("q3"),
  // small integers, which an engine that numbers its nodes could mistake for one
  node("n1", { props: { count: [num(1), num(2), num(3)], many: MANY.map(num) } }),
  // a child listed under two parents, and one listed twice under one
  node("w1", { text: "shared", children: ["a1", "a1"] }),
  // a children list equal to another parent's (a2), as two arrays
  node("w2", { text: "same list", children: ["a21"] }),
  // twelve ordered children, ids in no useful order: the answer's order is the list's
  node("opts", {
    text: "options",
    children: ["k7", "k1", "k9", "k3", "k11", "k5", "k2", "k12", "k4", "k10", "k6", "k8"],
  }),
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((i) => node(`k${i}`, { text: `option ${i}` })),
  // the same text as another node; text with quotes, a backslash and a newline
  node("x1", { text: "step one" }),
  node('x"q', { text: 'say "hi"\\\nbye' }),
];
