/**
 * The view widget: its gizmo looks from the side clicked, it names the view
 * it shows (the top view in 2D), and its menu sends the keymap's own view
 * commands.
 */
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { presetView, viewOfPan, type CanvasView } from "./canvas-camera";
import { CanvasCameraRig } from "./canvas-camera-rig";
import type { CanvasIntent, CanvasGroupNode } from "@kb/canvas";
import { TIMING_FALLBACK } from "@kb/ui-sdk";
import { CanvasViewWidget } from "./canvas-view-widget";

const size = { width: 800, height: 600 };
const flat = viewOfPan({ x: 0, y: 0 }, 1, size);

let root: Root;
let container: HTMLElement;

beforeAll(() => {
  const win = new Window({ url: "https://kb.test/" });
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    HTMLElement: win.HTMLElement,
    Node: win.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
});

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function mount(
  view: CanvasView,
  in3d: boolean,
  selectionEmpty = true,
  frames: readonly CanvasGroupNode[] = [],
) {
  const rig = new CanvasCameraRig(view, TIMING_FALLBACK, true);
  const onIntent = vi.fn<(intent: CanvasIntent) => void>();
  function Host() {
    const [open, setOpen] = useState(false);
    return createElement(CanvasViewWidget, {
      rig,
      in3d,
      pan: { x: 0, y: 0 },
      zoom: 1,
      ...size,
      projection: in3d ? "3d" : "2d",
      selectionEmpty,
      frames,
      menuOpen: open,
      onMenuOpenChange: setOpen,
      onIntent,
      compact: false,
    });
  }
  act(() => root.render(createElement(Host)));
  return { rig, onIntent };
}

const label = () =>
  container.querySelector<HTMLButtonElement>("[aria-haspopup=menu]")?.textContent ?? "";
const click = (el: Element | null | undefined) =>
  act(() => {
    (el as HTMLElement | null)?.click();
  });

describe("the canvas view widget", () => {
  it("in 2D shows the top view, and an axis end asks to look from that side", () => {
    const { onIntent } = mount(flat, false);
    expect(label()).toBe("Top · 2D");
    click(container.querySelector("[data-axis-end='+x']"));
    expect(onIntent).toHaveBeenCalledWith({ type: "look", preset: "right" });
    expect(container.querySelector<HTMLButtonElement>("[data-axis-end='-z']")?.disabled).toBe(true);
  });

  it("follows the 3D camera as it moves", () => {
    const deep = { ...flat, fov: 34, yaw: 0.3, pitch: 0.7 };
    const { rig } = mount(deep, true);
    expect(label()).toBe("Free · Perspective");
    act(() => rig.jump({ ...presetView(deep, "front"), fov: 0 }));
    expect(label()).toBe("Front · Orthographic");
  });

  it("opens a menu of the view commands, checking the current ones", () => {
    const { onIntent } = mount(flat, false);
    click(container.querySelector("[aria-haspopup=menu]"));
    const items = [...container.querySelectorAll<HTMLButtonElement>("[role^=menuitem]")];
    const named = (name: string) => items.find((item) => item.textContent.startsWith(name));
    expect(named("Top")?.getAttribute("aria-checked")).toBe("true");
    expect(named("2D")?.getAttribute("aria-checked")).toBe("true");
    expect(named("Frame selection")?.disabled).toBe(true);
    click(named("Front"));
    expect(onIntent).toHaveBeenCalledWith({ type: "look", preset: "front" });
    expect(container.querySelector("[role=menu]")).toBeNull();
  });

  it("stays as wide as its gizmo whatever its view is called, so nothing beside it moves", () => {
    const deep = { ...flat, fov: 34, yaw: 0.3, pitch: 0.7 };
    const { rig } = mount(deep, true);
    const width = () =>
      container.querySelector<HTMLElement>("[data-testid=canvas-view-widget]")?.style.width;
    const free = width();
    expect(free).toBe(
      container.querySelector<HTMLElement>("[data-testid=canvas-axis-gizmo]")?.style.width,
    );
    act(() => rig.jump({ ...presetView(deep, "right"), fov: 0 }));
    expect(label()).toBe("Right · Orthographic");
    expect(width()).toBe(free);
  });

  it("keeps its menu in view, as every floating panel is kept", () => {
    mount(flat, false);
    click(container.querySelector("[aria-haspopup=menu]"));
    const menu = container.querySelector<HTMLElement>("[role=menu]");
    expect(menu?.style.position).toBe("fixed");
    expect(menu?.style.maxHeight).not.toBe("");
  });

  it("lists the canvas's frames to go to, and presents them only when there are some", () => {
    const frames: CanvasGroupNode[] = [
      { id: "f1", type: "group", label: "Ideas", x: 0, y: 0, width: 100, height: 100 },
      { id: "f2", type: "group", x: 200, y: 0, width: 100, height: 100 },
    ];
    const items = () => [...container.querySelectorAll<HTMLButtonElement>("[role^=menuitem]")];
    const named = (name: string) => items().find((item) => item.textContent.startsWith(name));
    mount(flat, false);
    click(container.querySelector("[aria-haspopup=menu]"));
    expect(named("Present frames")?.disabled).toBe(true);
    expect(container.querySelector("[role=group][aria-label=Frames]")).toBeNull();
    act(() => root.unmount());
    root = createRoot(container);
    const { onIntent } = mount(flat, false, true, frames);
    click(container.querySelector("[aria-haspopup=menu]"));
    expect(named("Present frames")?.disabled).toBe(false);
    // A frame with no label goes by its place among the frames.
    expect(named("Frame 2")).toBeDefined();
    click(named("Ideas"));
    expect(onIntent).toHaveBeenCalledWith({ type: "viewpoint", id: "f1" });
  });
});
