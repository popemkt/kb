/**
 * A choice from a closed set (DESIGN-UI.md → Cross-surface polish, "A choice
 * out of many is searched"): how many options there are decides whether it is
 * the platform's menu or the searched panel, and the panel is moved through
 * as it is drawn, in lines of tiles or down a list.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EnumSelect } from "@kb/ui-sdk";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";

const optionsOf = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    value: `o${i}`,
    label: `Option ${i}`,
    hint: `What ${i} is`,
  }));

const open = () => act(async () => document.querySelector<HTMLElement>("[aria-haspopup]")?.click());
const press = (key: string) =>
  act(async () => {
    document
      .querySelector("[data-option-panel] input")
      ?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
const active = () =>
  document.querySelector('[role="option"][aria-selected="true"]')?.getAttribute("data-picker-id");

describe("a choice from a closed set", () => {
  let dom: InstalledDom;
  let root: Root;
  let chosen: string[];

  beforeEach(() => {
    dom = installDomGlobals();
    chosen = [];
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    dom.restore();
  });

  const draw = (count: number) =>
    act(async () =>
      root.render(
        <EnumSelect
          label="Which one"
          value="o0"
          options={optionsOf(count)}
          onChange={(next) => chosen.push(next)}
        />,
      ),
    );
  it("is the platform's menu up to ten options, and searched past them", async () => {
    await draw(10);
    expect(document.querySelector("select")).not.toBeNull();
    await draw(11);
    expect(document.querySelector("select")).toBeNull();
    await open();
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(11);
  });

  it.each([10, 11])("is drawn as one control, however it opens (%i options)", async (count) => {
    await draw(count);
    const control = document.querySelector<HTMLElement>('select, [role="combobox"]');
    if (control === null) throw new Error("no control to choose with");
    expect(control.getAttribute("aria-label")).toBe("Which one");
    // What is seen is the box: the control itself, or the box laid under the platform's one.
    const box = control.matches("select") ? control.parentElement : control;
    expect(box?.querySelector(".truncate")?.textContent).toBe("Option 0");
    expect(box?.querySelectorAll("svg")).toHaveLength(1);
  });

  it("opens as a grid of names, moved through by the line", async () => {
    await draw(11);
    await open();
    await press("ArrowDown");
    expect(active()).toBe("o3");
    await press("ArrowRight");
    expect(active()).toBe("o4");
    await press("ArrowDown");
    await press("ArrowDown");
    // The last line is short: it ends at the last option, and stays there.
    expect(active()).toBe("o10");
    await press("ArrowDown");
    expect(active()).toBe("o10");
    await press("Enter");
    expect(chosen).toEqual(["o10"]);
    expect(document.querySelector("[data-option-panel]")).toBeNull();
  });

  it.each(["Escape", "Enter"])(
    "types into the search box as it opens, and gives the focus back when %s closes it",
    async (key) => {
      await draw(11);
      const trigger = document.querySelector<HTMLElement>("[aria-haspopup]");
      trigger?.focus();
      await open();
      expect(document.activeElement).toBe(document.querySelector("[data-option-panel] input"));
      await press(key);
      expect(document.querySelector("[data-option-panel]")).toBeNull();
      expect(document.activeElement).toBe(trigger);
    },
  );

  it("says what each option is when asked for the list, one below the other", async () => {
    await draw(11);
    await open();
    expect(document.querySelector("[data-picker-hint]")).toBeNull();
    await act(async () =>
      document.querySelector<HTMLElement>('[aria-label="With descriptions"]')?.click(),
    );
    expect(document.querySelectorAll("[data-picker-hint]")).toHaveLength(11);
    await press("ArrowDown");
    expect(active()).toBe("o1");
  });
});
