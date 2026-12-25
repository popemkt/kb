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
