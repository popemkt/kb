import { expect, it, vi } from "vitest";
import type { WireNode } from "@kb/contracts";
import { present, SYSTEM_IDS, viewOptionId } from "@kb/model";
import { rowTitle } from "./contextual-ref";
import { schemaOf } from "./schema";

const ISO = "2026-01-01T00:00:00.000Z";
const TABLE = viewOptionId("frame.table");
const ref = (v: string) => ({ t: "ref" as const, v });
const node = (id: string, text: string, props: WireNode["props"] = {}): WireNode => ({
  id,
  text,
  props,
  children: [],
  createdAt: ISO,
  updatedAt: ISO,
});

it("a title asks who names a view node for a view node only", () => {
  const schema = schemaOf({
    wireNodes: [
      node("library", "Library", { [SYSTEM_IDS.viewsField]: [ref("v.table")] }),
      node("v.table", "", { [SYSTEM_IDS.viewField]: [ref(TABLE)] }),
      node(TABLE, "Table"),
      node("plain", "Plain [[library]]"),
    ],
  });
  const naming = vi.spyOn(schema, "naming");
  const title = (id: string) => rowTitle(present(schema.get(id), id), schema);
  expect(title("plain")).toBe("Plain [[library]]");
  expect(title("library")).toBe("Library");
  expect(naming).not.toHaveBeenCalled();
  expect(title("v.table")).toBe("Table · [[library]]");
  expect(naming.mock.calls).toEqual([[SYSTEM_IDS.viewsField]]);
});

it("a view node is one of a node in Trash only where no other names it", () => {
  const names = { [SYSTEM_IDS.viewsField]: [ref("v.table")] };
  const titled = (trash: WireNode["children"]) => {
    const schema = schemaOf({
      wireNodes: [
        { ...node(SYSTEM_IDS.trash, "Trash"), children: trash },
        { ...node("shelf", "Shelf"), children: ["old"] },
        node("old", "Old", names),
        node("library", "Library", names),
        node("v.table", "", { [SYSTEM_IDS.viewField]: [ref(TABLE)] }),
        node(TABLE, "Table"),
      ],
    });
    return rowTitle(present(schema.get("v.table"), "v.table"), schema);
  };
  expect(titled([])).toBe("Table · [[old]]");
  // Neither host is written here: what one is under went in.
  expect(titled(["shelf"])).toBe("Table · [[library]]");
  expect(titled(["shelf", "library"])).toBe("Table · [[old]]");
});
