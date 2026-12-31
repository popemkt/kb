/**
 * What every declared field type renders, and what a commit writes.
 *
 * `ValueSlot` picked its editor with a `switch` over `FieldType` and a
 * leading `if` on `fieldId`; `EmptyTypedEditor` repeated the `fieldId` half and
 * `FieldRow` repeated it a third time for the icon. This file is the matrix
 * those three shapes have to keep answering the same way once one registry
 * answers it: for each of the six `sys.ft.*` types, in each of {display,
 * editing, empty}, which editor mounts and what `onCommit` receives.
 *
 * Written before the registry, unchanged through it.
 *
 * One blind spot, stated rather than hidden: React's `onChange` does not fire
 * for an `<input>` under happy-dom (its `onInput` does), so the writes that
 * can only come from typing into a real input — the date editor's phrase, and
 * the ref picker's query — are pinned by what the editor *offers* here, and by
 * the pure readers (`parseDateInput`, the picker engine) elsewhere.
 */
import {
  emptyValueForType,
  type FieldContext,
  fieldContextOf,
  FieldRow,
  type QueryAnswers,
  type NodeMap,
  type PropValue,
  schemaOfGraph,
} from "@kb/ui-sdk";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { present, FIELD_TYPES, type FieldType, SYSTEM_IDS } from "@kb/model";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { stubOutlineNode } from "@/catalog/fixtures";
import { fieldGlyphOf, longDateLabel, relativeDateLabel, ValueSlot } from "@kb/outline-ui";

/** The one constructor, over an unscoped graph: the whole map is the schema. */
function contextFor(nodes: NodeMap, queries: QueryAnswers | null = null): FieldContext {
  return fieldContextOf({ schema: schemaOfGraph(nodes), nodes, queries });
}

const nodes: NodeMap = new Map([
  ["n.target", stubOutlineNode({ id: "n.target", text: "Target one" })],
  ["n.other", stubOutlineNode({ id: "n.other", text: "Target two" })],
]);

/** A filled value of the shape each type's editor expects to see. */
const FILLED: Record<FieldType, PropValue> = {
  text: { t: "str", v: "hello" },
  number: { t: "num", v: 42 },
  instant: { t: "str", v: "2027-01-15T08:00:00Z" },
  time: { t: "str", v: "07:30" },
  date: { t: "str", v: "2026-03-04" },
  url: { t: "str", v: "https://example.com" },
  checkbox: { t: "bool", v: true },
  ref: { t: "ref", v: "n.target" },
  secret: { t: "str", v: "env:KB_TEST_KEY" },
};

function editorHtml(
  fieldType: FieldType,
  value: PropValue,
  extra: { fieldId?: string; autoOpen?: boolean; display?: string } = {},
): string {
  return renderToStaticMarkup(
    createElement(ValueSlot, {
      value,
      display: extra.display ?? "",
      fieldType,
      fieldId: extra.fieldId ?? "f.value",
      autoOpen: extra.autoOpen ?? false,
      onCommit: () => undefined,
      context: contextFor(nodes),
      onFollow: () => undefined,
    }),
  );
}

function emptyHtml(fieldType: FieldType, fieldId = "f.value", autoOpen = false): string {
  return renderToStaticMarkup(
    createElement(ValueSlot, {
      value: null,
      fieldType,
      fieldId,
      autoOpen,
      onCommit: () => undefined,
      context: contextFor(nodes),
      onFollow: () => undefined,
    }),
  );
}

/**
 * The marker each type's editor puts in the DOM. One row per type, so a type
 * routed to the wrong editor is a failing row rather than a subtle diff.
 */
const EDITOR_MARKER: Record<FieldType, string> = {
  text: 'data-editable-text="true"',
  number: 'data-editable-text="true"',
  url: 'data-editable-text="true"',
  instant: 'data-value-slot="instant"',
  time: 'data-editable-text="true"',
  date: 'data-value-slot="date"',
  checkbox: 'aria-checked="true"',
  ref: 'data-node-row="true"',
  secret: 'data-editable-text="true"',
};

describe("every declared type routes to one editor (display)", () => {
  it("covers all declared types", () => {
    expect([...FIELD_TYPES].toSorted()).toEqual(
      ["checkbox", "date", "instant", "number", "ref", "secret", "text", "time", "url"].toSorted(),
    );
  });

  it("a secret shows its reference as a code chip, and never as a link", () => {
    const secret = editorHtml("secret", { t: "str", v: "keychain:kb/openai" });
    expect(secret).toContain("keychain:kb/openai");
    expect(secret).toContain("kb-md-code");
    expect(secret).not.toContain("underline");
  });

  for (const fieldType of FIELD_TYPES) {
    it(`${fieldType} renders its own editor`, () => {
      expect(editorHtml(fieldType, FILLED[fieldType])).toContain(EDITOR_MARKER[fieldType]);
    });
  }

  it("text shows the string plainly, url underlines it", () => {
    const text = editorHtml("text", { t: "str", v: "hello" });
    expect(text).toContain("hello");
    expect(text).toContain("text-muted-foreground");
    expect(text).not.toContain("underline");

    const url = editorHtml("url", { t: "str", v: "https://example.com" });
    expect(url).toContain("https://example.com");
    expect(url).toContain("underline");
    expect(url).toContain("text-primary");
  });

  it("number stringifies whatever it is handed", () => {
    expect(editorHtml("number", { t: "num", v: 42 })).toContain("42");
    // A str on a number field is a mismatch the UI hints at but still shows.
    expect(editorHtml("number", { t: "str", v: "7" })).toContain("7");
  });

  it("date shows its local calendar day by label, and opens closed", () => {
    // Relative to today, so pinned through the label function itself; the
    // full date is the title either way.
    const html = editorHtml("date", { t: "str", v: "2026-03-04" });
    expect(html).toContain(`>${relativeDateLabel({ year: 2026, month: 3, day: 4 })}<`);
    expect(html).toContain(longDateLabel({ year: 2026, month: 3, day: 4 }));
    expect(html).not.toContain("<input");
  });

  it("checkbox is a checkbox, off for anything that is not a true bool", () => {
    expect(editorHtml("checkbox", { t: "bool", v: true })).toContain('role="checkbox"');
    expect(editorHtml("checkbox", { t: "bool", v: true })).toContain('aria-checked="true"');
    expect(editorHtml("checkbox", { t: "bool", v: false })).toContain('aria-checked="false"');
    expect(editorHtml("checkbox", { t: "str", v: "true" })).toContain('aria-checked="false"');
  });

  it("a ref renders its target's row, and one whose target is deleted its name, or the word, struck", () => {
    const GONE = "01KX9GH0STN0DE000000000000";
    expect(editorHtml("ref", { t: "ref", v: "n.target" })).toContain("Target one");

    const missing = editorHtml("ref", { t: "ref", v: GONE });
    expect(missing).toContain('data-ref-state="gone"');
    expect(missing).toContain("deleted");
    expect(missing).not.toContain(GONE);

    const labelled = editorHtml("ref", { t: "ref", v: GONE }, { display: "Elsewhere" });
    expect(labelled).toContain('data-ref-state="gone"');
    expect(labelled).toContain("Elsewhere");
    expect(labelled).not.toContain(GONE);
  });
});

describe("the empty slot of each type", () => {
  /** What an unset slot shows: the CSS `:empty::before` placeholder, mostly. */
  const EMPTY_MARKER: Record<FieldType, string> = {
    text: 'data-empty-placeholder="true"',
    number: 'data-empty-placeholder="true"',
    url: 'data-empty-placeholder="true"',
    instant: 'data-empty-placeholder="true"',
    time: 'data-empty-placeholder="true"',
    date: 'data-empty-placeholder="true"',
    checkbox: 'aria-checked="false"',
    ref: 'data-ref-slot="closed"',
    secret: 'data-empty-placeholder="true"',
  };

  for (const fieldType of FIELD_TYPES) {
    it(`${fieldType} starts from its own empty value`, () => {
      expect(emptyHtml(fieldType)).toContain(EMPTY_MARKER[fieldType]);
    });
  }

  it('a ref slot the user minted with "+ value" opens focused', () => {
    const minted = emptyHtml("ref", undefined, true);
    expect(minted).toContain("autofocus");
    expect(minted).not.toContain('data-ref-slot="closed"');
  });

  it("a date slot minted by a gesture opens its date editor", () => {
    expect(emptyHtml("date", undefined, true)).toContain('data-date-editor="true"');
  });
});

describe("a field may name its own editor, whatever its type says", () => {
  it("sys.f.color takes the swatch editor filled, empty, and in the row icon", () => {
    expect(
      editorHtml("text", { t: "str", v: "#3b82f6" }, { fieldId: SYSTEM_IDS.colorField }),
    ).toContain('data-color-swatch-editor="true"');
    expect(emptyHtml("text", SYSTEM_IDS.colorField)).toContain('data-color-swatch-editor="true"');

    const row = renderToStaticMarkup(
      createElement(FieldRow, {
        label: "color",
        icon: fieldGlyphOf("text", SYSTEM_IDS.colorField),
        fieldId: SYSTEM_IDS.colorField,
        children: "value",
      }),
    );
    // The palette glyph, not the text glyph: PaletteIcon's path, matched by the
    // one attribute every phosphor icon renders — the accessible role is bare,
    // so pin the row instead of the SVG internals.
    expect(row).toContain('data-field-row="true"');
    expect(row).toContain("<svg");
  });

  it("the swatch is chosen by field id even when the declared type is ref", () => {
    expect(
      editorHtml("ref", { t: "ref", v: "n.target" }, { fieldId: SYSTEM_IDS.colorField }),
    ).toContain('data-color-swatch-editor="true"');
  });
});

describe("what a commit writes", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;
  let committed: PropValue[];

  beforeAll(() => {
    dom = installDomGlobals();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterAll(() => {
    delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    dom.restore();
  });

  beforeEach(() => {
    committed = [];
    container = dom.window.document.createElement("div") as unknown as HTMLDivElement;
    dom.window.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function mount(fieldType: FieldType, value: PropValue, fieldId = "f.value") {
    await act(async () => {
      root.render(
        createElement(ValueSlot, {
          value,
          display: "",
          fieldType,
          fieldId,
          autoOpen: false,
          onCommit: (next: PropValue) => committed.push(next),
          context: contextFor(nodes),
          onFollow: () => undefined,
        }),
      );
    });
  }

  const editable = () =>
    present(container.querySelector<HTMLElement>('[data-editable-text="true"]'), "editable");

  async function typeAndBlur(text: string) {
    await act(async () => {
      editable().click();
    });
    // Editing swaps the value at rest for its editor: type into that one.
    const el = editable();
    el.textContent = text;
    await act(async () => {
      el.dispatchEvent(
        new dom.window.FocusEvent("focusout", { bubbles: true }) as unknown as Event,
      );
    });
  }

  it("text writes the string it was given", async () => {
    await mount("text", { t: "str", v: "before" });
    await typeAndBlur("after");
    expect(committed).toEqual([{ t: "str", v: "after" }]);
  });

  it("url writes a plain string too — the underline is display only", async () => {
    await mount("url", { t: "str", v: "" });
    await typeAndBlur("https://kb.example");
    expect(committed).toEqual([{ t: "str", v: "https://kb.example" }]);
  });

  it("number coerces to num, and writes nothing when it cannot", async () => {
    await mount("number", { t: "num", v: 1 });
    await typeAndBlur(" 12 ");
    expect(committed).toEqual([{ t: "num", v: 12 }]);

    committed = [];
    await mount("number", { t: "num", v: 1 });
    await typeAndBlur("not a number");
    expect(committed).toEqual([]);
  });

  it("checkbox writes the flipped bool", async () => {
    await mount("checkbox", { t: "bool", v: false });
    const toggle = present(container.querySelector("button"), "checkbox");
    await act(async () => {
      toggle.click();
    });
    expect(committed).toEqual([{ t: "bool", v: true }]);
  });

  it("date offers its editor seeded with the stored day, in the one form", async () => {
    // An older timestamp form reads as its day; the write is `{t:"str"}`,
    // never `{t:"date"}` (one carrier), through the editor's commit.
    await mount("date", { t: "str", v: "2026-05-06T00:00:00.000Z" });
    const span = present(container.querySelector<HTMLElement>("span.cursor-text"), "date display");
    await act(async () => {
      span.click();
    });
    const input = present(
      container.querySelector<HTMLInputElement>('input[aria-label="Date"]'),
      "date input",
    );
    expect(input.value).toBe("2026-05-06");
    expect(emptyValueForType("date")).toEqual({ t: "str", v: "" });
  });

  it("ref writes the picked id", async () => {
    await mount("ref", { t: "ref", v: "" });
    const slot = present(
      container.querySelector<HTMLElement>('[data-ref-slot="closed"]'),
      "closed ref slot",
    );
    await act(async () => {
      slot.click();
    });
    const option = present(container.querySelector<HTMLElement>('[role="option"]'), "first option");
    // A row's mousedown only keeps the input focused; the click picks.
    await act(async () => {
      option.click();
    });
    expect(committed).toEqual([{ t: "ref", v: "n.target" }]);
  });

  it("ref offers the search itself, not a closed field, once it is open", async () => {
    // Manual entry ("commit the raw query when nothing matched") needs a typed
    // input; see the blind spot at the top of the file. What is observable here
    // is that the open state is a search box with its own placeholder.
    await mount("ref", { t: "ref", v: "" });
    const slot = present(
      container.querySelector<HTMLElement>('[data-ref-slot="closed"]'),
      "closed ref slot",
    );
    await act(async () => {
      slot.click();
    });
    const input = present(container.querySelector("input"), "ref input");
    expect(input.getAttribute("placeholder")).toBe("Search or create\u2026");
    expect(committed).toEqual([]);
  });

  it("the color swatch writes the hex it was clicked on", async () => {
    await mount("text", { t: "str", v: "" }, SYSTEM_IDS.colorField);
    const swatch = present(
      container.querySelector<HTMLElement>("[aria-label^='Set color ']"),
      "swatch",
    );
    const hex = present(swatch.getAttribute("aria-label"), "label").replace("Set color ", "");
    await act(async () => {
      swatch.click();
    });
    expect(committed).toEqual([{ t: "str", v: hex }]);
  });
});

const click = (el: HTMLElement) => act(async () => el.click());

describe("a value of a field that may not be written here", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    dom = installDomGlobals();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterAll(() => {
    delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    dom.restore();
  });

  beforeEach(() => {
    container = dom.window.document.createElement("div") as unknown as HTMLDivElement;
    dom.window.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const KINDS: readonly { kind: string; type: FieldType; fieldId: string; value: PropValue }[] = [
    ...FIELD_TYPES.map((type) => ({ kind: type, type, fieldId: "f.value", value: FILLED[type] })),
    {
      kind: "color",
      type: "text",
      fieldId: SYSTEM_IDS.colorField,
      value: { t: "str", v: "#112233" },
    },
  ];

  it.each(KINDS.flatMap((row) => [row, { ...row, kind: `an unset ${row.kind}`, value: null }]))(
    "$kind: no press and no key edits it, takes it out or reaches the row behind",
    async ({ type, fieldId, value }) => {
      const written: string[] = [];
      const write = (what: string) => () => void written.push(what);
      const leaked: string[] = [];
      await act(async () => {
        root.render(
          createElement(
            "div",
            { onKeyDown: (e: { key: string }) => leaked.push(e.key) },
            createElement(ValueSlot, {
              value,
              display: "",
              fieldType: type,
              fieldId,
              context: contextFor(nodes),
              onCommit: write("commit"),
              onRemove: write("remove"),
              onFollow: () => undefined,
              field: {
                holder: "n.holder",
                values: value === null ? [] : [value],
                many: true,
                readOnly: true,
                add: write("add"),
                remove: write("remove"),
                create: () => Promise.resolve(null),
                openPicker: write("openPicker"),
                addSlot: write("addSlot"),
                addValue: write("addValue"),
                leave: () => undefined,
                claimKeyboard: () => undefined,
                focusSlot: () => undefined,
              },
            }),
          ),
        );
      });
      const slot = present(container.querySelector<HTMLElement>("[data-value-slot]"), "slot");
      await click(slot);
      for (const control of slot.querySelectorAll<HTMLElement>("button")) await click(control);
      for (const words of slot.querySelectorAll<HTMLElement>("span, div")) {
        // What points somewhere is followed, which is no edit.
        if (words.closest("a, [data-kb-ref-id], .bullet-container") === null) await click(words);
      }
      for (const key of ["Enter", "F2", " ", "a", "Backspace", "Delete"])
        await act(async () => {
          slot.dispatchEvent(
            new dom.window.KeyboardEvent("keydown", {
              key,
              bubbles: true,
              cancelable: true,
            }) as unknown as Event,
          );
        });
      expect(written).toEqual([]);
      expect(slot.getAttribute("data-editing")).toBeNull();
      expect(slot.getAttribute("aria-label")).toBeNull();
      // A checkbox has nothing to open or to type in, so those keys are no value's.
      const taken = type === "checkbox" ? ["Enter", " ", "Backspace", "Delete"] : leaked;
      expect(leaked.filter((key) => taken.includes(key))).toEqual([]);
    },
  );

  it("still hands the keyboard on: arrows, Tab and Escape are read as on any value", async () => {
    const left: string[] = [];
    await act(async () => {
      root.render(
        createElement(ValueSlot, {
          value: { t: "str", v: "2026-03-04" },
          fieldType: "date",
          fieldId: "f.value",
          context: contextFor(nodes),
          onCommit: () => undefined,
          onFollow: () => undefined,
          field: {
            holder: "n.holder",
            values: [],
            many: false,
            readOnly: true,
            add: () => undefined,
            remove: () => undefined,
            create: () => Promise.resolve(null),
            openPicker: () => undefined,
            addSlot: () => undefined,
            addValue: () => undefined,
            leave: (way) => left.push(way),
            claimKeyboard: () => undefined,
            focusSlot: () => undefined,
          },
        }),
      );
    });
    const slot = present(container.querySelector<HTMLElement>("[data-value-slot]"), "slot");
    for (const key of ["ArrowUp", "ArrowDown", "Escape"])
      await act(async () => {
        slot.dispatchEvent(
          new dom.window.KeyboardEvent("keydown", { key, bubbles: true }) as unknown as Event,
        );
      });
    expect(left).toEqual(["up", "down", "back"]);
  });
});

describe("ref candidate keyboard navigation", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;
  let committed: PropValue[];

  beforeAll(() => {
    dom = installDomGlobals();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterAll(() => {
    delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    dom.restore();
  });

  beforeEach(() => {
    committed = [];
    container = dom.window.document.createElement("div") as unknown as HTMLDivElement;
    dom.window.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function openPicker() {
    await act(async () => {
      root.render(
        createElement(ValueSlot, {
          value: { t: "ref", v: "" },
          display: "",
          fieldType: "ref" as const,
          fieldId: "f.link",
          autoOpen: true,
          onCommit: (next: PropValue) => committed.push(next),
          context: contextFor(nodes),
          onFollow: () => undefined,
        }),
      );
    });
    return present(container.querySelector("input"), "ref input");
  }

  async function press(input: HTMLInputElement, key: string) {
    await act(async () => {
      input.dispatchEvent(
        new dom.window.KeyboardEvent("keydown", {
          key,
          bubbles: true,
          cancelable: true,
        }) as unknown as Event,
      );
    });
  }

  const selected = () =>
    [...container.querySelectorAll('[role="option"]')].findIndex(
      (el) => el.getAttribute("aria-selected") === "true",
    );

  it("opens with the first candidate active", async () => {
    await openPicker();
    expect(selected()).toBe(0);
  });

  it("ArrowDown and ArrowUp wrap around the list", async () => {
    const input = await openPicker();
    const count = container.querySelectorAll('[role="option"]').length;
    expect(count).toBe(2);

    await press(input, "ArrowDown");
    expect(selected()).toBe(1);
    await press(input, "ArrowDown");
    expect(selected()).toBe(0);
    await press(input, "ArrowUp");
    expect(selected()).toBe(1);
  });

  it("Enter commits the active candidate", async () => {
    const input = await openPicker();
    await press(input, "ArrowDown");
    await press(input, "Enter");
    expect(committed).toEqual([{ t: "ref", v: "n.other" }]);
  });

  it("Escape closes without committing", async () => {
    const input = await openPicker();
    await press(input, "Escape");
    expect(committed).toEqual([]);
    expect(container.querySelectorAll('[role="listbox"]').length).toBe(0);
  });

  it("keys never reach the outline row behind the picker", async () => {
    let leaked = 0;
    await act(async () => {
      root.render(
        createElement(
          "div",
          {
            onKeyDown: () => {
              leaked += 1;
            },
          },
          createElement(ValueSlot, {
            value: { t: "ref", v: "" },
            display: "",
            fieldType: "ref" as const,
            fieldId: "f.link",
            autoOpen: true,
            onCommit: () => undefined,
            context: contextFor(nodes),
            onFollow: () => undefined,
          }),
        ),
      );
    });
    const input = present(container.querySelector("input"), "ref input");
    await press(input, "ArrowDown");
    expect(leaked).toBe(0);
  });
});
