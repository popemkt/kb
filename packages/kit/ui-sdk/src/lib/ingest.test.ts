/**
 * Paste and drop (DESIGN-UI.md → Paste and drop): by priority, the first
 * handler whose match holds and that makes something claims a gesture.
 */
import { testBrowserHost, testHostPlugin } from "@kb/ui-test-kit";
import { syncUiPlugins } from "./plugins";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  ATTACH_FILE,
  claimOf,
  type Ingested,
  type IngestHandler,
  type IngestMatch,
  PASTE_KB_TEXT,
  PASTE_TEXT,
  pastedNotice,
  pastedText,
  ingestedOf,
  provideIngest,
} from "./ingest";
import { KB_TEXT_TYPE } from "./text-copy";
import { setToastSink } from "./toast";

const pasted = (text: string): Ingested => ({
  gesture: "paste",
  types: ["text/plain"],
  text,
  data: {},
  files: [],
});
const file = new File(["x"], "photo.png", { type: "image/png" });
const dropped: Ingested = { gesture: "drop", types: ["Files"], text: "", data: {}, files: [file] };

/** A handler that makes a tree of its own name, or declines when `declines`. */
function handler(name: string, match: IngestMatch, priority = 0, declines = false): IngestHandler {
  return { match, priority, ingest: () => (declines ? null : { tree: name, format: "tana" }) };
}
const lines = handler("lines", { gestures: ["paste"], types: ["text/plain"], pattern: "\\n" });
const urls = handler(
  "urls",
  { gestures: ["paste"], types: ["text/plain"], pattern: "^https?://" },
  5,
);
const words = handler("words", { gestures: ["paste"], types: ["text/plain"] });
const site = { nodeId: "n", text: "" };
/** What claims `ingested` among `handlers`: the tree the claim makes, or null when none does. */
function claimed(handlers: readonly IngestHandler[], ingested: Ingested) {
  const claim = claimOf(handlers, ingested, site);
  if (claim === null) return null;
  const { outcome } = claim;
  if ("tree" in outcome) return outcome.tree;
  return "attach" in outcome ? outcome.attach : outcome.text;
}

/** A place no row can be made. */
const noRows = (outcome: object) => !("tree" in outcome);

describe("who claims a paste or a drop", () => {
  const told: string[] = [];
  beforeEach(() => {
    told.length = 0;
    setToastSink((message) => told.push(message));
  });

  it("is the first whose match holds and that makes something, by priority, then as listed", () => {
    expect(claimed([lines, urls, words], pasted("https://kb.example"))).toBe("urls");
    expect(claimed([lines, urls, words], pasted("a\nb"))).toBe("lines");
    expect(claimed([words, lines], pasted("a\nb"))).toBe("words");
  });

  it("asks the next when one before it makes nothing", () => {
    const declining = handler("declining", { gestures: ["paste"], types: ["text/plain"] }, 9, true);
    expect(claimed([words, declining], pasted("a"))).toBe("words");
  });

  it("is no one when every handler makes nothing, so the browser's own runs", () => {
    const declining = handler("declining", { gestures: ["paste"], types: ["text/plain"] }, 9, true);
    expect(claimOf([declining], pasted("a"), site)).toBeNull();
    expect(claimOf([ATTACH_FILE], { ...dropped, files: [] }, site)).toBeNull();
  });

  it("is the next one's when what a handler makes does not fit where it goes", () => {
    const claim = claimOf([lines, PASTE_TEXT], pasted("a\nb"), site, noRows);
    expect(claim?.outcome).toEqual({ text: "a\nb" });
    expect(claimOf([lines], pasted("a\nb"), site, noRows)).toBeNull();
  });

  it("skips one that throws, and tells the person", () => {
    const throwing: IngestHandler = {
      match: { gestures: ["paste"], types: ["text/plain"] },
      priority: 9,
      ingest: () => {
        throw new Error("no");
      },
    };
    expect(claimed([throwing, words], pasted("a"))).toBe("words");
    expect(told).toEqual(["A paste handler failed and was skipped: no"]);
  });

  it("takes only its gestures and its data's types", () => {
    expect(claimed([lines, urls, words], dropped)).toBeNull();
    expect(claimed([ATTACH_FILE], pasted("a"))).toBeNull();
    expect(claimed([ATTACH_FILE], dropped)).toBe(file);
  });

  it("takes nothing by a pattern that is no regular expression", () => {
    const broken = handler("broken", { gestures: ["paste"], types: ["text/plain"], pattern: "(" });
    expect(claimed([broken], pasted("("))).toBeNull();
  });
});

describe("a handler written as a transform", () => {
  beforeAll(() => syncUiPlugins([testHostPlugin(testBrowserHost())]));
  afterAll(() => syncUiPlugins([]));
  const form = {
    match: { gestures: ["paste"], types: ["text/plain"], pattern: "^- " },
    priority: 10,
    transform: (text: string) => (text.includes("skip") ? null : text.toUpperCase()),
  } as const;

  it("makes the tree its transform returns, and declines for null", () => {
    const { id, value } = provideIngest("shout", form);
    expect(id).toBe("shout");
    expect(value.match).toBe(form.match);
    expect(value.priority).toBe(10);
    expect(value.ingest(pasted("- a"), site)).toEqual({ tree: "- A", format: "tana" });
    expect(value.ingest(pasted("- skip"), site)).toBeNull();
  });

  it("throws where its plugin applies when its pattern is no regular expression", () => {
    expect(() =>
      provideIngest("broken", { ...form, match: { ...form.match, pattern: "(" } }),
    ).toThrow(/paste handler broken: its pattern is no regular expression/);
  });
});

describe("a paste of text", () => {
  it("drops one trailing line break, the one a copied line carries", () => {
    expect(pastedText("hello\n")).toBe("hello");
    expect(pastedText("hello\r\n")).toBe("hello");
    expect(pastedText("hello\n\n")).toBe("hello\n");
    expect(pastedText("\n")).toBe("");
  });

  it("keeps every inner line, each break as \\n", () => {
    expect(pastedText("one\r\ntwo\rthree\nfour")).toBe("one\ntwo\nthree\nfour");
  });

  it("reads a non-breaking space as a space", () => {
    expect(pastedText("bold\u00A0and plain")).toBe("bold and plain");
  });

  it("is claimed last, by any paste of text a handler before it leaves", () => {
    const declining = handler("declines", { gestures: ["paste"], types: ["text/plain"] }, 0, true);
    expect(claimed([PASTE_TEXT, words], pasted("a"))).toBe("words");
    expect(claimed([PASTE_TEXT, declining], pasted("a\n"))).toBe("a");
    expect(claimed([PASTE_TEXT], dropped)).toBeNull();
  });
});

describe("ingestedOf", () => {
  it("reads text/plain as its text and every other string type as data, never files", () => {
    const transfer = {
      types: ["text/plain", "text/html", "application/x-kb-outline", "Files"],
      files: [file],
      getData: (type: string) => `<${type}>`,
    } as unknown as DataTransfer;
    expect(ingestedOf("paste", transfer)).toEqual({
      gesture: "paste",
      types: ["text/plain", "text/html", "application/x-kb-outline", "Files"],
      text: "<text/plain>",
      data: {
        "text/html": "<text/html>",
        "application/x-kb-outline": "<application/x-kb-outline>",
      },
      files: [file],
    });
  });
});

/** A paste of what a text selection's copy put: its words, and its source as kb's own flavour. */
const copied = (source: string): Ingested => ({
  gesture: "paste",
  types: ["text/plain", KB_TEXT_TYPE],
  text: "Ask Ada about it\n",
  data: { [KB_TEXT_TYPE]: source },
  files: [],
});

describe("a paste of kb's own text", () => {
  it("goes in as the source it copied, references as tokens, unnormalised", () => {
    const source = "Ask [[n.ada|Ada]] about it\n";
    expect(claimed([PASTE_TEXT, PASTE_KB_TEXT], copied(source))).toBe(source);
  });

  it("leaves any other paste to the text paste", () => {
    expect(claimed([PASTE_TEXT, PASTE_KB_TEXT], pasted("Ask Ada\n"))).toBe("Ask Ada");
  });
});

const tag = (text: string) => ({ kind: "tag", text }) as const;

describe("what a paste says of the words that stayed text", () => {
  it("says one of a kind as one, each word once, and each kind by its name", () => {
    expect(pastedNotice(1, [tag("#design"), tag("#design")])).toBe(
      "Pasted 1 node. #design is not a tag here, so it stayed as text.",
    );
    expect(
      pastedNotice(3, [
        tag("#design"),
        { kind: "field", text: "owner:: Sam" },
        { kind: "ref", text: "Project Apollo" },
      ]),
    ).toBe(
      "Pasted 3 nodes. #design is not a tag here; owner:: Sam fits no field here; Project Apollo is not a link here, so they stayed as text.",
    );
  });

  it("counts the rest of a long list, and clips a long line", () => {
    const many = ["#1", "#2", "#3", "#4", "#5"].map(tag);
    expect(pastedNotice(5, many)).toBe(
      "Pasted 5 nodes. #1, #2, #3 and 2 more are not tags here, so they stayed as text.",
    );
    expect(pastedNotice(4, many.slice(0, 4))).toContain("#1, #2, #3 and #4 are");
    expect(pastedNotice(1, [{ kind: "field", text: `note:: ${"x".repeat(80)}` }])).toContain(
      `note:: ${"x".repeat(33)}… fits no field here`,
    );
  });
});
