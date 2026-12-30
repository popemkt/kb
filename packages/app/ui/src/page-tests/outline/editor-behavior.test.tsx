/**
 * r1-editor §5.3 — end-to-end behavioral scenarios for the defect table.
 * D05 collapsed-indent · D08 first-child backspace · D10 wrapped-line
 * vertical nav · D14 autocomplete dismissal · §3.3 transient auto-prune.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { present } from "@kb/model";
import {
  getCaretSerializedOffset,
  outlineInstanceKey,
  setCaretSerializedOffset,
  syncUiPlugins,
  WORKSPACE_ROOT_ID,
} from "@kb/ui-sdk";
import { fixtureGraph } from "@/api/fixture-graph";
import { REF_SEED_WIRES, ctxRefWire } from "@/fixtures/contextual-ref";
import { mutations } from "@/actions/mutations";
import { useGraphStore } from "@/stores/graph.store";
import { mountActiveTextHost } from "@/test-support/active-text-host";
import { resetOutlineStore, rowClosed, rowKey } from "@/test-support/outline-store";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { createTransientNode, NodeBlock, outlineNodes, useOutlineStore } from "@kb/outline-ui";
import { outlineUiPlugin } from "@/test-support/outline-plugin";

// Gallery is absent from the page's plugins. Its formats still belong to the build.
vi.mock(import("@kb/gallery"), async (original) => {
  const gallery = await original();
  const { VERSE_FORMAT } = await import("@kb/extension-test-kit");
  return {
    ...gallery,
    galleryExtension: { ...gallery.galleryExtension, textFormats: [VERSE_FORMAT] },
  };
});

// The outline runs as the app boots it: its frame views provided, and the
// store's row walk wired to them.
beforeAll(() => syncPagePlugins([outlineUiPlugin]));
afterAll(() => syncUiPlugins([]));

function seed() {
  resetOutlineStore();
  useGraphStore
    .getState()
    .hydrateFromWire(structuredClone(fixtureGraph.nodes), fixtureGraph.rev, "fixtures");
}

function fireKey(el: Element, key: string): boolean {
  const ev = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
  });
  el.dispatchEvent(ev);
  return ev.defaultPrevented;
}

describe("editor behavior scenarios (r1 §5.3)", () => {
  let dom: Window;
  let container: HTMLDivElement;
  let root: Root;
  let unmountTextHost: () => void;

  beforeAll(() => {
    dom = new Window();
    const g = globalThis as Record<string, unknown>;
    g.window = dom;
    g.document = dom.document;
    g.HTMLElement = dom.HTMLElement;
    g.KeyboardEvent = dom.KeyboardEvent;
    g.MouseEvent = dom.MouseEvent;
    g.Node = dom.Node;
    g.CSS = { escape: (s: string) => s };
  });

  beforeEach(() => {
    seed();
    container = dom.document.createElement("div") as unknown as HTMLDivElement;
    dom.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
    // These scenarios activate rows they never render. In the app every visible
    // row mounts a text host; without one the store drops the active row 250 ms
    // later, which on a loaded machine lands before the assertion.
    unmountTextHost = mountActiveTextHost();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    act(() => root.unmount());
    container.remove();
    unmountTextHost();
  });

  function editorEl(instanceKey: string): HTMLElement | null {
    return container.querySelector(`[data-instance-key="${instanceKey}"] [contenteditable="true"]`);
  }

  /** Type `char` as the browser does: into the text at the caret, then an input event. */
  function typeAtCaret(editor: HTMLElement, char: string): void {
    const selection = present(document.getSelection(), "selection");
    const range = selection.getRangeAt(0);
    range.insertNode(document.createTextNode(char));
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
    editor.dispatchEvent(new dom.Event("input", { bubbles: true }) as unknown as Event);
  }

  function paste(editor: HTMLElement, content: string | InstanceType<Window["File"]>[]): boolean {
    const event = new dom.Event("paste", { bubbles: true, cancelable: true });
    const clipboardData =
      typeof content === "string"
        ? { files: [], types: ["text/plain"], getData: () => content }
        : { files: content, types: content.length === 0 ? [] : ["Files"], getData: () => "" };
    Object.defineProperty(event, "clipboardData", { value: clipboardData });
    editor.dispatchEvent(event as unknown as Event);
    return event.defaultPrevented;
  }

  it("offers a disabled family's format through the editor's paste port", async () => {
    const id = "n.root-c";
    const instanceKey = outlineInstanceKey(id, outlineNodes());
    const write = vi.spyOn(mutations, "addTree").mockResolvedValue(null);
    await act(async () => {
      useOutlineStore.getState().activateNode(id, 4, instanceKey);
      root.render(<NodeBlock nodeId={id} instanceKey={instanceKey} depth={0} />);
    });
    await act(async () => {
      expect(paste(present(editorEl(instanceKey), "editor"), "> Dawn")).toBe(true);
    });
    expect(write).toHaveBeenCalledWith("> Dawn", "gallery.verse", expect.anything());
  });

  it("pastes a clipboard image into the active row", async () => {
    const id = "n.root-c";
    const instanceKey = outlineInstanceKey(id, outlineNodes());
    const initialText = present(outlineNodes().get(id), "row").text;
    const path = "assets/picture.png";
    const upload = vi.spyOn(mutations, "uploadAsset").mockResolvedValue(path);

    await act(async () => {
      useOutlineStore.getState().activateNode(id, 4, instanceKey);
      root.render(<NodeBlock nodeId={id} instanceKey={instanceKey} depth={0} />);
    });
    const editor = present(editorEl(instanceKey), "editor");
    expect(upload).not.toHaveBeenCalled();

    const image = new dom.File(["picture"], "picture.png", { type: "image/png" });
    await act(async () => {
      expect(paste(editor, [image])).toBe(true);
    });

    expect(upload).toHaveBeenCalledWith(image);
    expect(outlineNodes().get(id)?.text).toBe(`${initialText}\n![picture](${path})`);
    expect(editor.querySelector("img")?.getAttribute("src")).toBe(`/${path}`);
    expect(document.activeElement).toBe(editor);
    expect(getCaretSerializedOffset(editor)).toBe(4);

    await act(async () => {
      editor.prepend(document.createTextNode("Edited "));
      editor.dispatchEvent(new dom.Event("input", { bubbles: true }) as unknown as Event);
    });
    expect(outlineNodes().get(id)?.text).toBe(`Edited ${initialText}\n![picture](${path})`);
  });

  it("keeps a blank row when an image upload is still pending as focus moves", async () => {
    const upload = Promise.withResolvers<string>();
    vi.spyOn(mutations, "uploadAsset").mockReturnValue(upload.promise);
    let id = "";
    await act(async () => {
      id = present(await createTransientNode("n.root-c", null), "minted node");
    });
    const instanceKey = outlineInstanceKey(id, outlineNodes());
    await act(async () => {
      root.render(<NodeBlock nodeId={id} instanceKey={instanceKey} depth={0} />);
    });
    const editor = present(editorEl(instanceKey), "editor");
    const image = new dom.File(["picture"], "picture.png", { type: "image/png" });

    await act(async () => {
      expect(paste(editor, [image])).toBe(true);
      useOutlineStore.getState().activateNode("n.root-b", 0);
    });
    expect(outlineNodes().get(id)?.text).toBe("");

    await act(async () => {
      upload.resolve("assets/picture.png");
      await upload.promise;
    });
    expect(outlineNodes().get(id)?.text).toBe("![picture](assets/picture.png)");
  });

  it.each([
    ["an empty row", ""],
    ["plain text", "plain"],
    ["a row ending in a reference", "see [[n.root-b|Search]]"],
    ["a row ending in hidden markup", "is **bold**"],
  ])("types over a selected row at the end of the text it holds then: %s", async (_name, text) => {
    const id = "n.root-c";
    const instanceKey = outlineInstanceKey(id, outlineNodes());
    await act(async () => mutations.updateNodeContent(id, text));
    act(() => useOutlineStore.getState().selectNode(id, instanceKey));
    await act(async () => {
      root.render(<NodeBlock nodeId={id} instanceKey={instanceKey} depth={0} />);
    });
    await act(async () => {
      useOutlineStore.getState().activateNode(id, "end", instanceKey, "x");
    });
    const editor = present(editorEl(instanceKey), "editor");
    expect(outlineNodes().get(id)?.text).toBe(`${text}x`);
    expect(getCaretSerializedOffset(editor)).toBe(text.length + 1);
    // The next letter is typed by the browser where the caret is: after it.
    await act(async () => typeAtCaret(editor, "y"));
    expect(outlineNodes().get(id)?.text).toBe(`${text}xy`);
    // One undo takes the typing back, and the row is still edited.
    await act(async () => {
      editor.dispatchEvent(
        new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true, cancelable: true }),
      );
    });
    expect(outlineNodes().get(id)?.text).toBe(text);
    expect(useOutlineStore.getState().activeNodeId).toBe(id);
    expect(getCaretSerializedOffset(present(editorEl(instanceKey), "editor"))).toBe(text.length);
  });

  it.each([
    ["a row", "n.root-c"],
    ["a reference, in the text of what it points at", "n.ref"],
  ])("writes a line break once, as typing: %s", async (_name, id) => {
    useGraphStore
      .getState()
      .hydrateFromWire(
        [
          ...structuredClone(fixtureGraph.nodes).map((node) =>
            node.id === "n.root-a" ? { ...node, children: [...node.children, "n.ref"] } : node,
          ),
          ...REF_SEED_WIRES,
          ctxRefWire("n.ref", "n.root-c"),
        ],
        fixtureGraph.rev,
        "fixtures",
      );
    const { text } = present(outlineNodes().get("n.root-c"), "row");
    const instanceKey = outlineInstanceKey(id, outlineNodes());
    await act(async () => {
      useOutlineStore.getState().activateNode(id, 4, instanceKey);
      root.render(<NodeBlock nodeId={id} instanceKey={instanceKey} depth={0} />);
    });
    const editor = present(editorEl(instanceKey), "editor");
    const writes = vi.spyOn(mutations, "updateNodeContent");
    const press = () =>
      act(async () => {
        editor.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            shiftKey: true,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
    await press();
    const broken = `${text.slice(0, 4)}\n${text.slice(4)}`;
    expect(writes.mock.calls).toEqual([["n.root-c", broken]]);
    expect(outlineNodes().get("n.root-c")?.text).toBe(broken);
    expect(getCaretSerializedOffset(editor)).toBe(5);
    // One at the end opens a line too, and the caret is on it.
    act(() => setCaretSerializedOffset(editor, broken.length));
    await press();
    expect(outlineNodes().get("n.root-c")?.text).toBe(`${broken}\n`);
    expect(getCaretSerializedOffset(editor)).toBe(broken.length + 1);
    expect(outlineNodes().get("n.ref")?.text).toBe("");
  });

  it("D05: Tab into a collapsed sibling expands it and keeps focus", async () => {
    // n.root-a starts collapsed (default) and precedes n.root-b.
    expect(rowClosed("n.root-a")).toBe(true);

    const bKey = outlineInstanceKey("n.root-b", outlineNodes());
    act(() => {
      useOutlineStore.getState().activateNode("n.root-b", 4, bKey);
    });

    await act(async () => {
      await mutations.indentNodes(["n.root-b"]);
    });

    const s1 = useOutlineStore.getState();
    // Reparented under the previously collapsed sibling…
    expect(outlineNodes().get("n.root-b")?.parentId).toBe("n.root-a");
    // …which auto-expanded so the row stays visible…
    expect(rowClosed("n.root-a")).toBe(false);
    expect(s1.getVisibleNodes()).toContain("n.root-b");
    // …and focus remains on the indented node.
    expect(s1.activeNodeId).toBe("n.root-b");
  });

  it("D08: Backspace at index 0 of a first child outdents instead of swallowing", async () => {
    act(() => {
      useOutlineStore.getState().toggleCollapse(rowKey("n.root-a"));
    });
    const nodes = outlineNodes();
    const childKey = outlineInstanceKey("n.child-a1", nodes);

    act(() => {
      useOutlineStore.getState().activateNode("n.child-a1", 0, childKey);
    });
    await act(async () => {
      root.render(<NodeBlock nodeId="n.child-a1" instanceKey={childKey} depth={0} />);
    });

    const freshEditor = present(editorEl(childKey), "editor");
    let prevented = false;
    await act(async () => {
      prevented = fireKey(freshEditor, "Backspace");
    });

    const s = useOutlineStore.getState();
    // Key handled (not swallowed)…
    expect(prevented).toBe(true);
    // …node outdented to forest-root level (virtual workspace parent)…
    expect(outlineNodes().get("n.child-a1")?.parentId).toBe(WORKSPACE_ROOT_ID);
    expect(present(outlineNodes().get(WORKSPACE_ROOT_ID), "workspace root").children).toContain(
      "n.child-a1",
    );
    // …still present, still focused.
    expect(outlineNodes().has("n.child-a1")).toBe(true);
    expect(s.activeNodeId).toBe("n.child-a1");
  });

  it("D10: ArrowUp crosses rows without requiring offset 0", async () => {
    const cKey = outlineInstanceKey("n.root-c", outlineNodes());
    // Caret parked mid-text (index 4 of "Read-only props panel…").
    act(() => {
      useOutlineStore.getState().activateNode("n.root-c", 4, cKey);
    });

    await act(async () => {
      root.render(<NodeBlock nodeId="n.root-c" instanceKey={cKey} depth={0} />);
    });
    const el = present(editorEl(cKey), "editor");

    let prevented = false;
    await act(async () => {
      prevented = fireKey(el, "ArrowUp");
    });

    const s = useOutlineStore.getState();
    expect(prevented).toBe(true);
    // Previous visible row activated even though cursor ≠ 0.
    expect(s.activeNodeId).toBe("n.root-b");
  });

  it("D14: Escape dismisses autocomplete without leaving edit mode", async () => {
    await act(async () => mutations.updateNodeContent("n.root-c", "[["));
    const cKey = outlineInstanceKey("n.root-c", outlineNodes());
    act(() => {
      useOutlineStore.getState().activateNode("n.root-c", 2, cKey);
    });

    await act(async () => {
      root.render(<NodeBlock nodeId="n.root-c" instanceKey={cKey} depth={0} />);
    });

    // Popup open with candidates.
    expect(container.querySelector('[role="listbox"]')).toBeTruthy();
    const el = present(editorEl(cKey), "editor");

    await act(async () => {
      fireKey(el, "Escape");
    });
    await act(async () => {
      root.render(<NodeBlock nodeId="n.root-c" instanceKey={cKey} depth={0} />);
    });

    const s = useOutlineStore.getState();
    // Popup dismissed…
    expect(container.querySelector('[role="listbox"]')).toBeNull();
    // …but the row never dropped to selection mode.
    expect(s.activeNodeId).toBe("n.root-c");
    expect(s.selectedNodeId).toBe("n.root-c");
  });

  it("§3.3: an empty transient node prunes when focus moves on", async () => {
    const before = useGraphStore.getState().wireNodes.length;
    const newId = await createTransientNode("n.root-c", null);
    const id = present(newId, "minted node");
    expect(useOutlineStore.getState().activeNodeId).toBe(id);
    expect(useGraphStore.getState().wireNodes.length).toBe(before + 1);

    // Focus elsewhere → silent prune.
    await act(async () => {
      useOutlineStore.getState().activateNode("n.root-b", 0);
    });

    const s = useOutlineStore.getState();
    const graph = useGraphStore.getState();
    expect(graph.wireNodes.length).toBe(before);
    expect(outlineNodes().has(id)).toBe(false);
    expect(s.activeNodeId).toBe("n.root-b");
  });
});
