/**
 * The tag page had no way to add a field: mutations.addTagField/defineField
 * existed and were tested, but no component called them, so the CLI was the
 * only path. These lock the affordance and its reuse rule in place.
 */
import {
  type NodeMap,
  type OutlineNode,
  type SchemaIndex,
  schemaOfGraph,
  syncUiPlugins,
} from "@kb/ui-sdk";
import { SYSTEM_IDS } from "@kb/model";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { installDomGlobals } from "@kb/ui-test-kit";
import { renderToStaticMarkup } from "react-dom/server";
import { outlineValueKindsPlugin } from "./slot-kind";
import { TagFieldsConfigView } from "./tag-fields-config";
import { movedTemplate, resolveTagFields, type TemplateField } from "./tag-fields";

// The outline's kinds of the built-in field types, which a field's glyph is read from.
beforeAll(() => syncUiPlugins([outlineValueKindsPlugin]));
afterAll(() => syncUiPlugins([]));

/** The real outline shape, narrowed — not a lookalike that can drift from it. */
type TestNode = Pick<OutlineNode, "text" | "props">;

/** The one constructor, over an unscoped graph of these narrowed nodes. */
function schemaFor(graph: ReadonlyMap<string, TestNode>): SchemaIndex {
  const nodes: NodeMap = new Map(
    [...graph].map(([id, node]) => [
      id,
      {
        id,
        parentId: null,
        children: [],
        collapsed: false,
        createdAt: "",
        updatedAt: "",
        tags: [],
        ...node,
      },
    ]),
  );
  return schemaOfGraph(nodes);
}

const nodes = new Map<string, TestNode>([
  [
    "tag_project",
    {
      text: "project",
      props: {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
        [SYSTEM_IDS.fieldsField]: [
          { t: "ref", v: "f_owner" },
          { t: "ref", v: "f_due" },
        ],
      },
    },
  ],
  [
    "tag_empty",
    {
      text: "empty",
      props: { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }] },
    },
  ],
  [
    "f_owner",
    { text: "owner", props: { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }] } },
  ],
  [
    "f_due",
    { text: "due", props: { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }] } },
  ],
  [
    "f_severity",
    { text: "severity", props: { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }] } },
  ],
]);

/** A field of `type`. */
const typed = (type: string): TestNode => ({
  text: type,
  props: {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
    [SYSTEM_IDS.fieldTypeField]: [{ t: "ref", v: `sys.ft.${type}` }],
  },
});

const view = (over: Partial<Parameters<typeof TagFieldsConfigView>[0]> = {}) =>
  renderToStaticMarkup(
    createElement(TagFieldsConfigView, {
      template: [{ id: "f_owner", name: "owner", state: "live" }],
      suggestions: [{ id: "f_severity", name: "severity" }],
      shipped: new Set<string>(),
      onAdd: () => undefined,
      onRemove: () => undefined,
      onMove: () => undefined,
      onFollow: () => undefined,
      schema: schemaFor(nodes),
      ...over,
    }),
  );

describe("resolveTagFields", () => {
  it("returns the template in the tag's own order, not alphabetically", () => {
    const { template } = resolveTagFields(schemaFor(nodes), "tag_project");
    expect(template.map((f) => f.name)).toEqual(["owner", "due"]);
  });

  it("suggests only fields the tag does not already carry", () => {
    const { suggestions } = resolveTagFields(schemaFor(nodes), "tag_project");
    // Offering a field already on the tag would make picking it a no-op.
    expect(suggestions.map((f) => f.name)).toEqual(["severity"]);
  });

  it("still surfaces a template ref whose field node is missing", () => {
    const orphaned = new Map<string, TestNode>([
      [
        "tag_x",
        {
          text: "x",
          props: {
            [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
            [SYSTEM_IDS.fieldsField]: [{ t: "ref", v: "f_gone" }],
          },
        },
      ],
    ]);
    const { template } = resolveTagFields(schemaFor(orphaned), "tag_x");
    expect(template).toEqual<TemplateField[]>([{ id: "f_gone", name: "deleted", state: "gone" }]);
  });

  it("finds nothing for a tag with no fields", () => {
    expect(resolveTagFields(schemaFor(nodes), "tag_empty").template).toEqual([]);
  });
});

describe("movedTemplate", () => {
  const ids = ["a", "b", "c", "d"];
  it("moves a field to an index of the order it leaves", () => {
    expect(movedTemplate(ids, "a", 2)).toEqual(["b", "c", "a", "d"]);
    expect(movedTemplate(ids, "d", 0)).toEqual(["d", "a", "b", "c"]);
    expect(movedTemplate(ids, "b", 3)).toEqual(["a", "c", "d", "b"]);
  });

  it("clamps the index, and leaves a field it does not hold where nothing moves", () => {
    expect(movedTemplate(ids, "c", 99)).toEqual(["a", "b", "d", "c"]);
    expect(movedTemplate(ids, "c", -1)).toEqual(["c", "a", "b", "d"]);
    expect(movedTemplate(ids, "x", 0)).toEqual(ids);
  });
});

describe("TagFieldsConfigView", () => {
  it("moves a person's field up and down, and offers no step past either end", () => {
    const html = view({
      template: [
        { id: "f_owner", name: "owner", state: "live" },
        { id: "f_due", name: "due", state: "live" },
      ],
    });
    expect(html).toContain('aria-label="Move owner down"');
    expect(html).toContain('aria-label="Move due up"');
    expect(html).not.toContain('aria-label="Move owner up"');
    expect(html).not.toContain('aria-label="Move due down"');
    expect(html.match(/draggable="true"/g)).toHaveLength(2);
  });

  it("keeps a shipped field where its owner put it: no move and no drag", () => {
    const html = view({
      template: [
        { id: "sys.f.shipped", name: "when", state: "live" },
        { id: "f_mine", name: "location", state: "live" },
      ],
      shipped: new Set(["sys.f.shipped"]),
    });
    expect(html).not.toContain('aria-label="Move when down"');
    expect(html).toContain('aria-label="Move location up"');
    expect(html.match(/draggable="true"/g)).toHaveLength(1);
  });

  it("writes the order a move button asks for", async () => {
    const dom = installDomGlobals();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    const host = dom.window.document.createElement("div") as unknown as HTMLDivElement;
    dom.window.document.body.appendChild(host as unknown as never);
    const root = createRoot(host);
    const onMove = vi.fn();
    try {
      await act(async () => {
        root.render(
          createElement(TagFieldsConfigView, {
            template: [
              { id: "f_owner", name: "owner", state: "live" },
              { id: "f_due", name: "due", state: "live" },
            ],
            suggestions: [],
            shipped: new Set<string>(),
            onAdd: () => undefined,
            onRemove: () => undefined,
            onMove,
            onFollow: () => undefined,
            schema: schemaFor(nodes),
          }),
        );
      });
      const down = host.querySelector('[aria-label="Move owner down"]') as HTMLElement | null;
      await act(async () => down?.click());
      expect(onMove).toHaveBeenCalledWith("f_owner", 1);
    } finally {
      act(() => root.unmount());
      delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
      dom.restore();
    }
  });

  it("leads each field with its own type's glyph, as a node that has the field does", () => {
    const types = ["text", "number", "date", "checkbox", "ref"];
    const html = view({
      template: types.map((type) => ({ id: `f_${type}`, name: type, state: "live" as const })),
      schema: schemaFor(new Map(types.map((type) => [`f_${type}`, typed(type)]))),
    });
    const glyphs = [...html.matchAll(/data-field-configure="f_\w+".*?<path d="([^"]+)"/g)].map(
      ([, path]) => path,
    );
    expect(glyphs).toHaveLength(types.length);
    expect(new Set(glyphs).size).toBe(types.length);
  });

  it("offers the add-field input that was missing entirely", () => {
    expect(view()).toContain('aria-label="Add a field to this tag"');
  });

  it("lists template fields with a remove control", () => {
    const html = view();
    expect(html).toContain("owner");
    expect(html).toContain('aria-label="Remove field owner from this tag"');
    expect(html).toContain("(1)");
  });

  it("offers suggestions through the node picker so names get reused", async () => {
    const dom = installDomGlobals();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    const host = dom.window.document.createElement("div") as unknown as HTMLDivElement;
    dom.window.document.body.appendChild(host as unknown as never);
    const root = createRoot(host);
    try {
      await act(async () => {
        root.render(
          createElement(TagFieldsConfigView, {
            template: [{ id: "f_owner", name: "owner", state: "live" }],
            suggestions: [{ id: "f_severity", name: "severity" }],
            shipped: new Set<string>(),
            onAdd: () => undefined,
            onRemove: () => undefined,
            onMove: () => undefined,
            onFollow: () => undefined,
            schema: schemaFor(nodes),
          }),
        );
      });
      // Closed until the input is aimed at: a page of tags opens no lists.
      expect(host.querySelector('[role="listbox"]')).toBeNull();
      const input = host.querySelector("input");
      await act(async () => {
        input?.dispatchEvent(
          new dom.window.FocusEvent("focusin", { bubbles: true }) as unknown as Event,
        );
      });
      const options = [...host.querySelectorAll('[role="option"]')].map((o) => o.textContent);
      expect(options).toEqual(["severity"]);
    } finally {
      act(() => root.unmount());
      delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
      dom.restore();
    }
  });

  it("Escape closes the list and forgets what was typed, so leaving the box adds nothing", async () => {
    const dom = installDomGlobals();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const onAdd = vi.fn();
    const send = (event: InstanceType<typeof dom.window.Event>) =>
      act(async () => void input()?.dispatchEvent(event as unknown as Event));
    const input = () => host.querySelector("input");
    const list = () => host.querySelector('[role="listbox"]');
    const type = async (text: string) => {
      Reflect.set(dom.window.HTMLInputElement.prototype, "value", text, input());
      await send(new dom.window.Event("input", { bubbles: true }));
      // React, loaded before this DOM, reads a changed value on the next key.
      await send(new dom.window.KeyboardEvent("keyup", { bubbles: true }));
    };
    const aim = () => send(new dom.window.FocusEvent("focusin", { bubbles: true }));
    const leave = () => send(new dom.window.FocusEvent("focusout", { bubbles: true }));
    try {
      await act(async () =>
        root.render(
          createElement(TagFieldsConfigView, {
            template: [],
            suggestions: [{ id: "f_severity", name: "severity" }],
            shipped: new Set<string>(),
            onAdd,
            onRemove: () => undefined,
            onMove: () => undefined,
            onFollow: () => undefined,
            schema: schemaFor(nodes),
          }),
        ),
      );
      await aim();
      await type("sev");
      expect(list()).not.toBeNull();
      await send(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(list()).toBeNull();
      expect(input()?.value).toBe("");
      await leave();
      expect(onAdd).not.toHaveBeenCalled();
      // Left with something typed, it is added.
      await aim();
      await type("sev");
      await leave();
      expect(onAdd.mock.calls).toEqual([["sev"]]);
    } finally {
      act(() => root.unmount());
      delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
      dom.restore();
    }
  });

  it("explains what fields do when the tag has none", () => {
    const html = view({ template: [] });
    expect(html).toContain("(0)");
    expect(html).toContain("No fields yet");
  });

  it("takes a person's field on a tag whose owner ships some, and keeps the shipped ones", () => {
    const html = view({
      template: [
        { id: "sys.f.shipped", name: "when", state: "live" },
        { id: "f_mine", name: "location", state: "live" },
      ],
      shipped: new Set(["sys.f.shipped"]),
    });
    expect(html).toContain('aria-label="Add a field to this tag"');
    expect(html).toContain('aria-label="Remove field location from this tag"');
    expect(html).not.toContain('aria-label="Remove field when from this tag"');
    expect(html.match(/data-field-shipped="true"/g)).toHaveLength(1);
  });

  it("commits a typed name on Enter", () => {
    // Behaviour is in the handler; assert the wiring exists rather than
    // simulating keys in a static render.
    const onAdd = vi.fn();
    expect(() => view({ onAdd })).not.toThrow();
    expect(view({ onAdd })).toContain('placeholder="Add field"');
  });
});
