/**
 * The view keys read their settings from props through the caller's report
 * sink: an unset prop is silent, a malformed one is reported and falls back.
 * The per-field carriers are characterised in the UI's node-config tests,
 * which drive these same decoders through the UI's log seam.
 */
import { describe, expect, test } from "bun:test";
import { Result } from "effect";
import {
  decodeFrameConfig,
  DEFAULT_VIEW_CONFIG,
  FILTER_CARRIER,
  OutlineSnippetView,
  paramsFromProps,
} from "@kb/views";

function collect(): { report: (w: string) => void; warnings: string[] } {
  const warnings: string[] = [];
  return { report: (w) => warnings.push(w), warnings };
}

describe("view config readers", () => {
  test("an unset frame decodes to the defaults and reports nothing", () => {
    const { report, warnings } = collect();
    expect(decodeFrameConfig(undefined, report)).toEqual(DEFAULT_VIEW_CONFIG);
    expect(warnings).toEqual([]);
  });

  test("a key reads its params from props for the node it is shown for", () => {
    const { report } = collect();
    const shownFor = paramsFromProps(OutlineSnippetView, {}, "n.host", report);
    expect(Result.getOrThrow(shownFor).root).toBe("n.host");
  });
});

/** What the stored filter `v` points at. */
const refs = (v: string) => FILTER_CARRIER.refsOf({ t: "str", v });

describe("what a view's filter points at", () => {
  const OPTION = "01KZFW1A5BT06QS7V6X6EBQMZ4";

  test("its field, and the value it asks for when that is an id", () => {
    expect(refs(`{:field f.status :eq "${OPTION}"}`)).toEqual(["f.status", OPTION]);
  });

  test("words name no node: a label is how an option reads, and a text filter searches", () => {
    expect(refs('{:field f.status :eq "doing"}')).toEqual(["f.status"]);
    // The Pinned and Views lists' ids are words, and so are labels here.
    expect(refs('{:field f.status :eq "pinned"}')).toEqual(["f.status"]);
    expect(refs("{:field f.status :eq views}")).toEqual(["f.status"]);
    expect(refs(`{:text "${OPTION}"}`)).toEqual([]);
  });

  test("a value the filter's syntax cannot read points at nothing", () => {
    expect(refs(`{:field f.status :eq`)).toEqual([]);
    expect(FILTER_CARRIER.refsOf({ t: "ref", v: OPTION })).toEqual([]);
  });
});
