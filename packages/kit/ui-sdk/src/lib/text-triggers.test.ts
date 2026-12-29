/**
 * The text's triggers (DESIGN-UI.md → Triggers in the text), as data: where
 * each opens, what it offers, and what a pick inserts in place of what was
 * typed for it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { CAPTURE_TARGET_ROLE } from "@kb/contracts";
import { present } from "@kb/model";
import { bindPluginAuthority, definePlugin } from "@kb/plugin";
import { BrowserHostService, type BrowserHost } from "../host";
import { CaptureTargetService, type PageCaptureTarget } from "./capture-target";
import type { PageWrites } from "./page-writes";
import { CREATE_ROW_ID } from "./picker";
import { syncUiPlugins } from "./plugins";
import { schemaOfGraph } from "./schema";
import { openTriggerAt, refTrigger } from "./text-triggers";
import { setToastSink } from "./toast";
import type { NodeMap, OutlineNode } from "./types";

const node = (id: string, text: string): OutlineNode =>
  ({ id, text, parentId: null, children: [], props: {}, tags: [] }) as unknown as OutlineNode;

const nodes: NodeMap = new Map([
  ["n.alpha", node("n.alpha", "Alpha project")],
  ["n.beta", node("n.beta", "Beta notes")],
]);

/** What a pick was typed as: "See [[Alp" at its end. */
const open = { start: 4, end: 9, query: "Alp" };

describe("[[", () => {
  it("opens after its brackets, its query what follows them", () => {
    expect(refTrigger.open("See [[Alp", 9)).toEqual({ start: 4, end: 9, query: "Alp" });
    expect(refTrigger.open("See [[Alpha]] done", 18)).toBeNull();
    expect(refTrigger.open("No trigger", 10)).toBeNull();
  });

  it("offers the nodes its query names, then a new one by that name", () => {
    expect(refTrigger.rows("alp", nodes).map((row) => row.id)).toEqual(["n.alpha", CREATE_ROW_ID]);
    expect(refTrigger.rows("Alice", nodes)).toMatchObject([{ kind: "create", name: "Alice" }]);
  });

  it("offers no new node by a name one has, or when nothing is typed", () => {
    expect(refTrigger.rows("alpha project", nodes).map((row) => row.id)).toEqual(["n.alpha"]);
    expect(refTrigger.rows("", nodes).some((row) => row.kind === "create")).toBe(false);
  });

  it("does not offer the edited row, nor another by its name", () => {
    expect(refTrigger.rows("beta notes", nodes, "n.beta")).toEqual([]);
    expect(refTrigger.rows("beta notes", nodes, "n.ctx", "n.beta")).toEqual([]);
  });

  it("inserts a reference for a pick", async () => {
    const [row] = refTrigger.rows("alp", nodes);
    expect(await refTrigger.pick(present(row, "a row"), open)).toEqual({
      insert: "[[n.alpha|Alpha project]]",
    });
  });
});

const page: Partial<BrowserHost> = { schema: () => schemaOfGraph(nodes) };

/** Captures go where `answer` says, as a family answers it, on a page that holds `nodes`. */
const capturesTo = (answer: PageCaptureTarget) =>
  syncUiPlugins([
    definePlugin({
      name: "page",
      apply: (ctx) => ctx.provide(BrowserHostService, page as BrowserHost),
    }),
    bindPluginAuthority(
      definePlugin({
        name: "captures",
        apply: (ctx) => ctx.provide(CaptureTargetService, answer),
      }),
      {
        pointNamespace: "captures",
        source: "bundled",
        replacements: [],
        defaults: [{ role: CAPTURE_TARGET_ROLE.role, provider: "captures" }],
      },
    ),
  ]);

describe("a pick of the create row", () => {
  const pickAlice = () => {
    const [row] = refTrigger.rows("Alice", nodes);
    return refTrigger.pick(present(row, "the create row"), open);
  };

  afterEach(() => syncUiPlugins([]));

  it("inserts a reference to a new node, made where captures go by the text's own write", async () => {
    capturesTo(() => Promise.resolve("n.day"));
    const pick = present(await pickAlice(), "the pick");
    if (!("insert" in pick)) throw new Error("the pick edits the text");
    const [, id] = present(/^\[\[([^|]+)\|Alice\]\]$/u.exec(pick.insert), pick.insert);
    const addChildNode = vi.fn(() => Promise.resolve(true));
    await pick.write?.({ addChildNode } as unknown as PageWrites);
    expect(addChildNode).toHaveBeenCalledExactlyOnceWith("n.day", "Alice", id);
  });

  it("is no pick when nothing answers where captures go, and the person is told", async () => {
    const told = vi.fn();
    setToastSink(told);
    capturesTo(() => Promise.reject(new Error("no day")));
    expect(await pickAlice()).toBeNull();
    expect(told).toHaveBeenCalledExactlyOnceWith(
      "Nothing answered where a new node goes, so nothing was written",
      "error",
      undefined,
    );
    setToastSink(() => {});
  });
});

describe("the trigger open at the caret", () => {
  it("is the first of the table that opens there", () => {
    expect(openTriggerAt([refTrigger], "See [[Alp", 9)?.trigger.id).toBe("ref");
    expect(openTriggerAt([refTrigger], "See Alp", 7)).toBeNull();
  });
});
