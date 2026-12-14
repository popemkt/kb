/**
 * The inline form's line (DESIGN-UI.md → Field values → inline fields):
 * each value read-only at rest, reading as its type reads at rest, named
 * by its field for readers, and a press opening its field. A pure view, so
 * it is asserted without a store.
 */
import { type NodeMap, schemaOfGraph, syncUiPlugins } from "@kb/ui-sdk";
import { FIELD_TYPE_OPTION_IDS, SYSTEM_IDS } from "@kb/model";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { InlineFieldValues, type InlineField } from "./inline-field-values";
import { outlineValueKindsPlugin } from "./slot-kind";

beforeAll(() => syncUiPlugins([outlineValueKindsPlugin]));
afterAll(() => syncUiPlugins([]));

const AT = "";

/** A field node with its declared type, as a schema holds it. */
function fieldNode(id: string, text: string, type: string = "") {
  return {
    id,
    text,
    children: [],
    props: {
      [SYSTEM_IDS.typeField]: [{ t: "ref" as const, v: SYSTEM_IDS.field }],
      ...(type === "" ? {} : { [SYSTEM_IDS.fieldTypeField]: [{ t: "ref" as const, v: type }] }),
    },
    parentId: null,
    collapsed: false,
    tags: [],
    createdAt: AT,
    updatedAt: AT,
  };
}

const nodes = new Map() as unknown as NodeMap;
(nodes as Map<string, unknown>).set("f.payer", fieldNode("f.payer", "payer"));
(nodes as Map<string, unknown>).set(
  "f.amount",
  fieldNode("f.amount", "amount", FIELD_TYPE_OPTION_IDS.number),
);
(nodes as Map<string, unknown>).set("f.day", fieldNode("f.day", "day", FIELD_TYPE_OPTION_IDS.date));
(nodes as Map<string, unknown>).set("n.me", {
  id: "n.me",
  text: "Me",
  children: [],
  props: {},
  parentId: null,
  collapsed: false,
  tags: [],
  createdAt: AT,
  updatedAt: AT,
});
const schema = schemaOfGraph(nodes);

function render(fields: readonly InlineField[]) {
  return renderToStaticMarkup(
    createElement(InlineFieldValues, { fields, schema, onOpen: () => undefined }),
  );
}

describe("inline field values", () => {
  it("draws each value as a button named by its field and its reading, separated by middots", () => {
    const html = render([
      {
        fieldId: "f.payer",
        fieldName: "payer",
        values: [
          { t: "str", v: "Me" },
          { t: "ref", v: "n.me" },
        ],
      },
      { fieldId: "f.amount", fieldName: "amount", values: [{ t: "str", v: "€360.00" }] },
    ]);
    expect(html.match(/data-inline-value="f.payer"/g)?.length).toBe(2);
    expect(html.match(/data-inline-value="f.amount"/g)?.length).toBe(1);
    // A ref reads as its target's label.
    expect(html).toContain('aria-label="payer: Me"');
    expect(html).toContain('aria-label="amount: €360.00"');
    expect(html).toContain("·");
  });

  it("reads a number grouped and a date labelled near today, as their slots do at rest", () => {
    const today = new Date();
    const iso = [
      today.getFullYear(),
      `${today.getMonth() + 1}`.padStart(2, "0"),
      `${today.getDate()}`.padStart(2, "0"),
    ].join("-");
    const html = render([
      { fieldId: "f.amount", fieldName: "amount", values: [{ t: "num", v: 3600 }] },
      { fieldId: "f.day", fieldName: "day", values: [{ t: "str", v: iso }] },
    ]);
    expect(html).toContain("3,600");
    expect(html).toContain("Today");
  });

  it("cuts a long value short rather than widening the row", () => {
    const html = render([
      {
        fieldId: "f.note",
        fieldName: "note",
        values: [{ t: "str", v: "a very long value that must not widen the node's line" }],
      },
    ]);
    expect(html).toContain("whitespace-nowrap");
    expect(html).toContain("overflow-hidden");
    expect(html).toContain("max-w-40");
  });

  it("draws nothing for no fields", () => {
    expect(render([])).toBe("");
  });
});
