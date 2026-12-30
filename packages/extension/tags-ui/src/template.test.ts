import { expect, test } from "vitest";
import { TAG_IDS } from "@kb/tags";
import type { OutlineNode, TagBadge } from "@kb/ui-sdk";
import { chooseTemplate } from "./template";

const badge = (id: string, state: TagBadge["state"] = "live"): TagBadge => ({
  id,
  state,
  name: id,
  color: "",
});
const row = (id: string, parentId: string | null, tags: TagBadge[] = []): OutlineNode => ({
  id,
  parentId,
  text: id,
  children: [],
  tags,
  props: {},
  collapsed: false,
  createdAt: "",
  updatedAt: "",
});
test("the picker lists the live tags of the parent in order and never offers to copy a template into itself", () => {
  const tags = [badge("day"), badge("gone", "gone"), badge("old", "trashed"), badge("journal")];
  const rows = [
    row("parent", null, tags),
    row("line", "parent"),
    row("copy", TAG_IDS.templates, tags),
    row("under", "copy"),
  ];
  const nodes = new Map(rows.map((node) => [node.id, node]));
  const candidates = (anchorId: string) =>
    chooseTemplate.candidates({ nodes, anchorId, wireNodes: [], targetNodeIds: [anchorId] });
  expect(candidates("line")).toEqual([
    { id: "day", label: "#day" },
    { id: "journal", label: "#journal" },
  ]);
  expect(candidates("under")).toEqual([]);
});
