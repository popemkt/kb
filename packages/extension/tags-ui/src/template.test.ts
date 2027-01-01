import { expect, test } from "vitest";
import { TAG_IDS } from "@kb/tags";
import type { OutlineNode, TagBadge } from "@kb/ui-sdk";
import { chooseTemplate } from "./template";
import { question } from "./question";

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

test("the question names only the changes in this preview", () => {
  const one = { fingerprint: "plan", filled: 0, added: 0, changed: 0, removed: 0, affected: 1 };
  expect(question({ ...one, added: 1, blocked: [{ id: "Unnamed", text: "" }] })).toBe(
    "Add 1 row to 1 note? Unnamed is locked and stays as it is.",
  );
  expect(question({ ...one, filled: 2, affected: 3 })).toBe("Fill in 2 fields on 3 notes?");
  expect(question({ ...one, added: 1 })).toBe("Add 1 row to 1 note?");
  expect(question({ ...one, changed: 3 })).toBe("Change 3 rows in 1 note?");
  expect(question({ ...one, removed: 2, affected: 2 })).toBe("Delete 2 rows from 2 notes?");
  expect(question({ ...one, added: 1, removed: 2 })).toBe("Add 1 row and delete 2 in 1 note?");
});
