/**
 * A look, a picture, a style or an image source in Trash is offered by no
 * workflow (DESIGN.md → Removal → Out of sight), and is still found by its id,
 * as a look that holds one reads it. Red case: list the nodes as they come.
 */
import { expect, it } from "vitest";
import type { WireNode } from "@kb/contracts";
import { GALLERY_IDS, looksOf } from "@kb/gallery";
import { SYSTEM_IDS } from "@kb/model";
import { schemaOf } from "@kb/ui-sdk";
import { graphFrameOf } from "./frame";

const AT = "2026-12-28T00:00:00.000Z";
const node = (id: string, tag: string | null, children: string[] = []): WireNode => ({
  id,
  text: id,
  props: tag === null ? {} : { [SYSTEM_IDS.typeField]: [{ t: "ref", v: tag }] },
  children,
  createdAt: AT,
  updatedAt: AT,
});

const ids = (nodes: readonly { readonly id: string }[]) => nodes.map(({ id }) => id);

it("a workflow lists nothing in Trash, and reads what is there by its id", () => {
  const kinds = {
    look: GALLERY_IDS.lookTag,
    visual: GALLERY_IDS.visualTag,
    source: GALLERY_IDS.sourceTag,
  };
  const of = (place: string) =>
    Object.entries(kinds).map(([kind, tag]) => [`${kind}.${place}`, tag]);
  const gone = of("gone");
  const wireNodes = [
    ...[...of("live"), ...gone].map(([id = "", tag = null]) => node(id, tag)),
    node(SYSTEM_IDS.trash, null, ["old"]),
    node(
      "old",
      null,
      gone.map(([id = ""]) => id),
    ),
  ];
  const frame = graphFrameOf(schemaOf({ wireNodes }));
  expect(ids(looksOf(frame.listed))).toEqual(["look.live"]);
  expect(ids(frame.library.visuals)).toEqual(["visual.live"]);
  expect(ids(frame.sources)).toEqual(["source.live"]);
  expect(frame.node("visual.gone")?.text).toBe("visual.gone");
});
