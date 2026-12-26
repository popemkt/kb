import { describe, expect, it, vi } from "vitest";
import { TOAST_LIMIT, useUiStore, withToast, type Toast } from "./ui.store";
import type { HeldText } from "@kb/ui-sdk";

function push(toasts: readonly Toast[], id: number, text: string, kind: Toast["kind"] = "error") {
  return withToast(toasts, { id, kind, text });
}

describe("toast list (closing audit P2-5)", () => {
  it("does not stack a message already on screen: it moves to newest with a count", () => {
    let toasts = push([], 1, "That node is not visible in this outline");
    toasts = push(toasts, 2, "something else");
    toasts = push(toasts, 3, "That node is not visible in this outline");
    expect(toasts.map((t) => [t.id, t.text, t.count])).toEqual([
      [2, "something else", 1],
      [3, "That node is not visible in this outline", 2],
    ]);
  });

  it("tells an error and an info with the same text apart", () => {
    const toasts = push(push([], 1, "saved", "info"), 2, "saved", "error");
    expect(toasts).toHaveLength(2);
  });

  it("keeps only the newest few", () => {
    let toasts: Toast[] = [];
    for (let i = 1; i <= TOAST_LIMIT + 2; i++) toasts = push(toasts, i, `message ${i}`);
    expect(TOAST_LIMIT).toBe(3);
    expect(toasts.map((t) => t.id)).toEqual([3, 4, 5]);
  });
});

const holding = (
  id: number,
  of: string,
  text = "words",
  what: HeldText["what"] = "Text",
): Omit<Toast, "count"> => ({
  id,
  kind: "error",
  text: "Not saved",
  action: {
    label: "Copy text",
    holds: { of, what, text },
    run: () => {},
    stands: () => true,
    subscribe: () => () => undefined,
  },
});

describe("a toast that holds words only it still has", () => {
  it("gives way only to a newer one of the same row", () => {
    let toasts: Toast[] = [];
    for (let i = 1; i <= TOAST_LIMIT + 2; i++) toasts = withToast(toasts, holding(i, `row ${i}`));
    for (let i = 10; i < 20; i++) toasts = push(toasts, i, `message ${i}`);
    toasts = withToast(toasts, holding(20, "row 2"));
    expect(toasts.map((t) => t.id)).toEqual([1, 3, 4, 5, 17, 18, 19, 20]);
  });

  it("never takes a word with it: the fuller words go on, and others stay beside them", () => {
    const words = (texts: readonly string[]) =>
      texts
        .reduce<Toast[]>((toasts, text, i) => withToast(toasts, holding(i, "row", text)), [])
        .map(({ id, action, count }) => [id, action?.holds?.text, count]);
    expect(words(["typed", "typed on"])).toEqual([[1, "typed on", 1]]);
    // The page went back to an older text of the row, and says that of it.
    expect(words(["typed on", "typed"])).toEqual([[1, "typed on", 1]]);
    expect(words(["typed on", "typed", "typed on"])).toEqual([[2, "typed on", 1]]);
    expect(words(["typed on", "another"])).toEqual([
      [0, "typed on", 1],
      [1, "another", 1],
    ]);
  });

  it("holds a document's last, which has all before it, beside the node's words", () => {
    let toasts = withToast([], holding(1, "node", "all of it, and more", "Document"));
    toasts = withToast(toasts, holding(2, "node", "all of it", "Text"));
    toasts = withToast(toasts, holding(3, "node", "all of it", "Document"));
    expect(toasts.map(({ id, action }) => [id, action?.holds?.what])).toEqual([
      [2, "Text"],
      [3, "Document"],
    ]);
  });

  it("stays until it is dismissed, while the rest leave", () => {
    vi.useFakeTimers();
    useUiStore.setState({ toasts: [] });
    const { pushToast, dismissToast } = useUiStore.getState();
    pushToast("error", "Not saved", holding(0, "row").action);
    pushToast("error", "said once");
    vi.advanceTimersByTime(3_600_000);
    const { toasts } = useUiStore.getState();
    expect(toasts.map((t) => t.text)).toEqual(["Not saved"]);
    for (const { id } of toasts) dismissToast(id);
    expect(useUiStore.getState().toasts).toEqual([]);
    vi.useRealTimers();
  });
});

describe("what has happened on the page, counted", () => {
  it("counts every error the owner is told of, no info, and each change from elsewhere and finished turn", () => {
    const store = useUiStore.getState();
    const before = useUiStore.getState().events;
    store.pushToast("error", "the write failed");
    store.pushToast("error", "the write failed");
    store.pushToast("info", "saved");
    store.noteEvent("arrivals");
    store.noteEvent("turns");
    store.noteEvent("turns");
    expect(useUiStore.getState().events).toEqual({
      arrivals: before.arrivals + 1,
      errors: before.errors + 2,
      turns: before.turns + 2,
    });
  });
});
