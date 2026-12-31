import { expect, it, vi } from "vitest";
import { fieldsSectionProps } from "@kb/ui-sdk";
import { installDomGlobals } from "@kb/ui-test-kit";
import { enterFields, landInFieldsOf, neighbourSlot, registerSlot } from "./value-slot-nav";

const add = (root: Element, key: string, place: string, field: string) => {
  const section = document.createElement("div");
  for (const [k, v] of Object.entries(fieldsSectionProps("n", key)))
    if (v !== undefined) section.setAttribute(k, v);
  section.dataset.rowPlace = place;
  const holder = document.createElement("div");
  holder.dataset.field = field;
  const slot = document.createElement("button");
  slot.dataset.valueSlot = "text";
  holder.append(slot);
  section.append(holder);
  root.append(section);
  const control = { add: vi.fn(), editAtEnd: vi.fn(), focus: vi.fn() };
  registerSlot(slot, control);
  return { slot, section, control };
};

it("lands in the requested section of one instance, skipping child rows and other copies", async () => {
  const dom = installDomGlobals();
  try {
    const row = document.createElement("div");
    row.dataset.nodeBlock = "true";
    row.dataset.instanceKey = "row";
    document.body.append(row);
    const copy = add(document.body, "copy", "under", "amount");
    const right = add(row, "row", "right", "fare");
    const first = add(row, "row", "after", "due");
    const child = add(first.section, "child", "under", "amount");
    const land = landInFieldsOf("row", "n");
    const last = add(row, "row", "under", "amount");
    expect(neighbourSlot(first.slot, 1)).toBe(right.slot);
    expect(neighbourSlot(right.slot, -1)).toBe(first.slot);
    expect(enterFields("row", "last")).toBe(true);
    expect(last.control.focus).toHaveBeenCalledOnce();
    land("amount", "add");
    await vi.waitFor(() => expect(last.control.add).toHaveBeenCalledOnce());
    expect(copy.control.add).not.toHaveBeenCalled();
    expect(child.control.add).not.toHaveBeenCalled();
  } finally {
    dom.restore();
  }
});
