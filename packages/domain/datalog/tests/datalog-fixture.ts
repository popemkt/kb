/** The nodes the datalog cases run over: each is here for one quirk, named beside it. */
import { to } from "./memory-facts.ts";
import { node, outline } from "./outline.ts";

/** More values than DataScript pulls of one attribute unasked. */
export const MANY: readonly number[] = Array.from({ length: 1001 }, (_, i) => i);

export const FIXTURE = outline([
  // tags: #task extends #item, so what is a #task is an #item
  node("t.item", { text: "item" }),
  node("t.task", {
    text: "task",
    fields: { "sys.f.extends": [to("t.item")] },
    mentions: ["t.item"],
  }),
  node("s.doing", { text: "Doing" }),
  node("s.done", { text: "Done" }),
  // ordered children, one of them dangling ("gone"), and one more listed after it
  node("a", {
    text: "Draft plan",
    children: ["a2", "gone", "a1", "a3"],
    fields: {
      "sys.f.type": [to("t.task")],
      status: [to("s.doing")],
      est: [3],
      due: ["2026-10-21"],
      flag: [true],
    },
    mentions: ["s.doing", "t.task"],
    is: ["t.item", "t.task"],
  }),
  // a multi-valued ref, a number that is also fractional elsewhere, false
  node("b", {
    text: "retro notes",
    fields: {
      "sys.f.type": [to("t.task")],
      status: [to("s.done"), to("s.doing")],
      est: [5],
      due: ["2026-11-04"],
      flag: [false],
    },
    createdAt: "2026-10-18T09:00:00.000Z",
    mentions: ["s.doing", "s.done", "t.task"],
    is: ["t.item", "t.task"],
  }),
  // a dangling ref beside a live one; a field that holds a string, a number and a bool; mentions a in text
  node("c", {
    text: "Other, see [[a]]",
    fields: {
      "sys.f.type": [to("t.item")],
      status: [to("s.gone"), to("s.done")],
      mix: ["x", 3, true, to("a")],
      est: [-2.5],
    },
    mentions: ["a", "s.done", "t.item"],
    is: ["t.item"],
  }),
  // a field whose every value is a string, one of them a node's id; an empty string
  node("d", {
    text: "",
    fields: { status: ["Doing"], mix: ["a", "3", ""], est: [0] },
  }),
  // a duplicate value in one field, and the same target by two carriers
  node("e", {
    text: "[[a]] and [[b]] and [[a]]",
    fields: { dup: ["x", "x"], rel: [to("a"), to("a")], est: [3] },
    mentions: ["a", "b"],
  }),
  node("a1", { text: "step one" }),
  node("a2", { text: "step two", children: ["a21"] }),
  node("a3", { text: "Step three" }),
  node("a21", { text: "leaf" }),
  // a ref-field lineage p0 -> p1 -> p2 -> p0 (a cycle), with junk beside each step
  node("p0", { fields: { parent: [to("p1"), 7, false, "p2", to("ghost")] }, mentions: ["p1"] }),
  node("p1", { fields: { parent: [to("p2")] }, mentions: ["p2"] }),
  node("p2", { fields: { parent: [to("p0"), to("p2")] }, mentions: ["p0", "p2"] }),
  // an acyclic lineage
  node("q0", { fields: { up: [to("q1")] }, mentions: ["q1"] }),
  node("q1", { fields: { up: [to("q2")] }, mentions: ["q2"] }),
  node("q2", { fields: { up: [to("q3")] }, mentions: ["q3"] }),
  node("q3"),
  // small integers, which an engine that numbers its nodes could mistake for one
  node("n1", { fields: { count: [1, 2, 3], many: MANY } }),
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
]);
