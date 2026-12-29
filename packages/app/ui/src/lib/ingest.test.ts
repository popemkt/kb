// @vitest-environment happy-dom
/**
 * A text host's paste and drop port (DESIGN-UI.md → Paste and drop): what a
 * claim makes is written at the row through the page's writes; what every
 * handler declines is the browser's; a write that fails is told.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SYSTEM_IDS } from "@kb/model";
import {
  ATTACH_FILE,
  ingestPort,
  PASTE_TEXT,
  setToastSink,
  syncUiPlugins,
  type AddedTree,
  type Ingested,
  type IngestHandler,
  type MadeRows,
  type PropValue,
} from "@kb/ui-sdk";
import { testBrowserHost, testHostPlugin } from "@kb/ui-test-kit";

const file = new File(["x"], "photo.png", { type: "image/png" });
const dropped: Ingested = { gesture: "drop", types: ["Files"], text: "", data: {}, files: [file] };
const pasted: Ingested = {
  gesture: "paste",
  types: ["text/plain"],
  text: "a",
  data: {},
  files: [],
};

/** The row every gesture here lands on. */
const site = () => ({ nodeId: "n.row", text: "a row" });
/** A text host's insertion where no claim here makes text. */
const refuseText = (text: string) => {
  throw new Error(`no text was to go in, but ${JSON.stringify(text)} did`);
};

describe("a text host's port", () => {
  const attached: { nodeId: string; file: File }[] = [];
  const told: string[] = [];
  let refuses = false;
  const base = testBrowserHost();
  const host = testBrowserHost({
    writes: {
      ...base.writes,
      attachFileToNode: (nodeId, attachedFile) => {
        if (refuses) return Promise.reject(new Error("no"));
        attached.push({ nodeId, file: attachedFile });
        return Promise.resolve(true);
      },
    },
  });

  beforeAll(() => {
    syncUiPlugins([testHostPlugin(host)]);
    setToastSink((message) => told.push(message));
  });
  afterAll(() => syncUiPlugins([]));
  beforeEach(() => {
    attached.length = 0;
    told.length = 0;
    refuses = false;
  });

  it("accepts a drop over it while a handler takes its types, before its data is read", () => {
    const port = ingestPort(() => [ATTACH_FILE], site);
    expect(port.accepts("drop", ["Files"])).toBe(true);
    expect(port.accepts("drop", ["text/plain"])).toBe(false);
    expect(port.accepts("paste", ["Files"])).toBe(true);
  });

  /** A handler before the outline's own that takes every drop of files, and makes nothing of it. */
  const declining: IngestHandler = { ...ATTACH_FILE, priority: 9, ingest: () => null };

  it("leaves to the browser what nothing claims", () => {
    expect(ingestPort(() => [ATTACH_FILE], site).offer(pasted, refuseText)).toBe(false);
    expect(ingestPort(() => [], site).offer(dropped, refuseText)).toBe(false);
  });

  it("leaves to the browser what every handler declines, and writes nothing", async () => {
    expect(ingestPort(() => [declining], site).offer(dropped, refuseText)).toBe(false);
    await Promise.resolve();
    expect(attached).toEqual([]);
    expect(told).toEqual([]);
  });

  it("asks the next handler when one before it declines", async () => {
    expect(ingestPort(() => [declining, ATTACH_FILE], site).offer(dropped, refuseText)).toBe(true);
    await expect.poll(() => attached).toEqual([{ nodeId: "n.row", file }]);
  });

  it("writes what the claim makes at the row: a dropped file, attached", async () => {
    expect(ingestPort(() => [ATTACH_FILE], site).offer(dropped, refuseText)).toBe(true);
    await expect.poll(() => attached).toEqual([{ nodeId: "n.row", file }]);
  });

  it("attaches the first pasted image and leaves non-image pastes to the next handler", async () => {
    const port = ingestPort(() => [ATTACH_FILE], site);
    const document = new File(["x"], "report.pdf", { type: "application/pdf" });
    expect(port.offer({ ...pasted, types: ["Files"], files: [document] }, refuseText)).toBe(false);
    expect(port.offer({ ...pasted, types: ["Files"], files: [document, file] }, refuseText)).toBe(
      true,
    );
    await expect.poll(() => attached).toEqual([{ nodeId: "n.row", file }]);
  });

  it("puts text a claim makes in through the text host, while the gesture runs", () => {
    const inserted: string[] = [];
    const port = ingestPort(() => [ATTACH_FILE, PASTE_TEXT], site);
    expect(port.offer({ ...pasted, text: "hello\n" }, (text) => inserted.push(text))).toBe(true);
    expect(inserted).toEqual(["hello"]);
    expect(attached).toEqual([]);
  });

  it("tells the person when the write fails", async () => {
    refuses = true;
    expect(ingestPort(() => [ATTACH_FILE], site).offer(dropped, refuseText)).toBe(true);
    await expect.poll(() => told).toEqual(["Nothing was made of that drop: no"]);
    expect(attached).toEqual([]);
  });
});

/**
 * Where a pasted outline goes: after the row, under the row's parent. A
 * top-level row's outline names `parent: null`, the top level, since an
 * omitted parent would mean the capture target (today, with days on).
 */
describe("a pasted outline's place", () => {
  const AT = "2026-11-11T00:00:00.000Z";
  const wire = (id: string, children: readonly string[]) => ({
    id,
    text: id,
    props: {},
    children: [...children],
    createdAt: AT,
    updatedAt: AT,
  });
  const added: unknown[] = [];
  const base = testBrowserHost();
  const host = testBrowserHost({
    wireNodes: () => [
      wire("n.parent", ["n.first", "n.nested"]),
      wire("n.top", []),
      wire(SYSTEM_IDS.trash, ["n.deleted"]),
      wire("n.deleted", ["n.under"]),
    ],
    writes: {
      ...base.writes,
      addTree: (tree, format, place) => {
        added.push({ tree, format, place });
        return Promise.resolve({ ids: ["n.made"], text: [] });
      },
    },
  });
  const outline: IngestHandler = {
    match: { gestures: ["paste"], types: ["text/plain"] },
    priority: 0,
    ingest: ({ text }) => ({ tree: text, format: "md" }),
  };

  beforeAll(() => syncUiPlugins([testHostPlugin(host)]));
  afterAll(() => syncUiPlugins([]));
  beforeEach(() => {
    added.length = 0;
  });

  it("is after the row, under its parent", async () => {
    const port = ingestPort(
      () => [outline],
      () => ({ nodeId: "n.nested", text: "n.nested" }),
    );
    expect(port.offer({ ...pasted, text: "- one" }, refuseText)).toBe(true);
    await expect
      .poll(() => added)
      .toEqual([{ tree: "- one", format: "md", place: { parent: "n.parent", position: 2 } }]);
  });

  it("is the top level for a top-level row, named as null, never the capture target", async () => {
    const port = ingestPort(
      () => [outline],
      () => ({ nodeId: "n.top", text: "n.top" }),
    );
    expect(port.offer({ ...pasted, text: "- one" }, refuseText)).toBe(true);
    await expect
      .poll(() => added)
      .toEqual([{ tree: "- one", format: "md", place: { parent: null } }]);
  });

  it("is under what a row in Trash holds, never beside it: there the outline is its text", async () => {
    const inserted: string[] = [];
    const pasteAt = (nodeId: string) =>
      ingestPort(
        () => [outline, { ...PASTE_TEXT, priority: -1 }],
        () => ({ nodeId, text: nodeId }),
      ).offer({ ...pasted, text: "- one" }, (text) => inserted.push(text));
    expect(pasteAt("n.deleted")).toBe(true);
    expect(inserted).toEqual(["- one"]);
    expect(pasteAt("n.under")).toBe(true);
    await expect
      .poll(() => added)
      .toEqual([{ tree: "- one", format: "md", place: { parent: "n.deleted", position: 1 } }]);
    expect(inserted).toEqual(["- one"]);
  });
});

/**
 * A paste into an empty row: the tree takes the row's place
 * (`actions/paste.test.ts`), and the caret goes to the last row the server
 * answered once that row reaches the page (GAP 01M7XMM97Q7Q251R5GGZGACGC9,
 * closed).
 */
describe("a pasted outline's source row", () => {
  const AT = "2026-11-11T00:00:00.000Z";
  const wire = (id: string, text: string, children: readonly string[] = []) => ({
    id,
    text,
    props: {},
    children: [...children],
    createdAt: AT,
    updatedAt: AT,
  });
  const outline: IngestHandler = {
    match: { gestures: ["paste"], types: ["text/plain"] },
    priority: 0,
    ingest: ({ text }) => ({ tree: text, format: "md" }),
  };
  const places: unknown[] = [];
  let shown: ReturnType<typeof wire>[] = [];
  let accept: PromiseWithResolvers<AddedTree>;
  const base = testBrowserHost();
  /** Each row the caret was put in, and where in its text. */
  const carets: Array<readonly [string, number | undefined]> = [];
  /** Each row the page was asked to draw, the rows above it open. */
  const opened: string[] = [];
  const host = testBrowserHost({
    wireNodes: () => shown,
    expandAncestors: (...ids) => void opened.push(...ids),
    activateNode: (nodeId, at) => void carets.push([nodeId, at]),
    writes: {
      ...base.writes,
      addTree: (_tree, _format, place) => {
        places.push(place);
        return accept.promise;
      },
    },
  });
  /** Show `nodes` as the page's graph, and tell whoever listens. */
  const show = (...nodes: ReturnType<typeof wire>[]) => {
    shown = nodes;
    host.setNodes([]);
  };
  const paste = (made?: MadeRows) =>
    ingestPort(
      () => [outline],
      () => ({ nodeId: "n.source", text: "" }),
      made,
    ).offer({ ...pasted, text: "- one" }, refuseText);

  beforeAll(() => syncUiPlugins([testHostPlugin(host)]));
  afterAll(() => syncUiPlugins([]));
  beforeEach(() => {
    places.length = 0;
    carets.length = 0;
    opened.length = 0;
    accept = Promise.withResolvers();
    show(wire("n.parent", "parent", ["n.source"]), wire("n.source", ""));
  });

  it("is given to the tree as the row it takes the place of", () => {
    expect(paste()).toBe(true);
    expect(places).toEqual([
      { parent: "n.parent", position: 0, over: { id: "n.source", madeWith: [] } },
    ]);
  });

  it("is one with the values it was made with alone, and none with any other", () => {
    const doing: PropValue = { t: "ref", v: "o.doing" };
    const madeWith = [{ field: "f.status", value: doing }];
    const made: MadeRows = { madeWith: () => madeWith, retain: () => undefined };
    const row = { ...wire("n.source", ""), props: { "f.status": [doing] } };
    show(wire("n.parent", "parent", ["n.source"]), row);
    paste(made);
    paste();
    expect(places).toEqual([
      { parent: "n.parent", position: 0, over: { id: "n.source", madeWith } },
      { parent: "n.parent", position: 1 },
    ]);
  });

  it("gives the caret to the server's last row once that row reaches the page", async () => {
    expect(paste()).toBe(true);
    accept.resolve({ ids: ["n.server-made"], text: [] });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(carets).toEqual([]);
    show(wire("n.parent", "parent", ["n.server-made"]), wire("n.server-made", "one"));
    // At the end of its text, as typing on would continue it.
    await expect.poll(() => carets).toEqual([["n.server-made", 3]]);
  });

  it("draws every row it made, and tells which of its words stayed text", async () => {
    const told: [string, string][] = [];
    setToastSink((message, kind) => told.push([message, kind]));
    show(
      wire("n.parent", "parent", ["n.a"]),
      wire("n.a", "a #123", ["n.b"]),
      wire("n.b", "b #design"),
    );
    expect(paste()).toBe(true);
    accept.resolve({
      ids: ["n.a", "n.b"],
      text: [
        { kind: "tag", text: "#123" },
        { kind: "tag", text: "#design" },
      ],
    });
    await expect.poll(() => carets).toEqual([["n.b", 9]]);
    expect(opened).toEqual(["n.a", "n.b"]);
    expect(told).toEqual([
      ["Pasted 2 nodes. #123 and #design are not tags here, so they stayed as text.", "info"],
    ]);
  });

  it.each([
    { went: "typed on in the same row", by: "keydown", caret: [] },
    { went: "dictated on in the same row", by: "beforeinput", caret: [] },
    { went: "pressed another row", by: "pointerdown", caret: [] },
    {
      went: "done nothing, though the page moved the focus,",
      by: "focusin",
      caret: [["n.made", 3]],
    },
  ])(
    "moves the caret for a person who has $went before the server answered to: $caret",
    async ({ by, caret }) => {
      expect(paste()).toBe(true);
      document.body.dispatchEvent(new Event(by, { bubbles: true }));
      accept.resolve({ ids: ["n.made"], text: [] });
      show(wire("n.parent", "parent", ["n.made"]), wire("n.made", "one"));
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(carets).toEqual(caret);
    },
  );
});
