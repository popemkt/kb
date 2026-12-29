/**
 * Settings → Devices (DESIGN-UI.md → Settings): it lists the devices that
 * may capture into the store and only those, a code waiting to be used and a
 * device let in no more left out; it issues a code and shows it as this
 * page's own link in a QR code and as text, says when the code has expired,
 * and says which device it let in once it has; opened by that link on a
 * phone, it offers the kb app the same code; and it removes a device once
 * the person says so.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ActionRequest, ActionResponse } from "@kb/contracts";
import { BUNDLED_DECLARATIONS } from "@kb/bundled";
import { present, type KbNode } from "@kb/model";
import { capturePairCodeDef, captureRevokeDef } from "@kb/operations";
import { foldSeed } from "@kb/seed";
import { getPath, replacePath } from "@kb/ui-sdk";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { setPostAction } from "@/api/action";
import { settingsPath } from "@/lib/settings-parts";
import { resetPushLaneForTests } from "@/session/runtime";
import { useGraphStore } from "@/stores/graph.store";
import { PAGE_FAMILIES } from "@/test-support/design-systems";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { until } from "@/test-support/until";
import { SettingsPage } from "./settings-page";

const AT = "2026-12-28T09:00:00.000Z";
const DEVICES = "sys.capture.devices";
const CODE = "0123456789abcdef".repeat(2);
const NEXT = "fedcba9876543210".repeat(2);

/** A device as the store holds it: paired with a digest, asked in while its code has an expiry. */
const device = (id: string, text: string, digest?: string, expiry?: string): KbNode => ({
  id,
  text,
  props: {
    ...(digest === undefined ? {} : { "sys.f.capture.digest": [{ t: "str", v: digest }] }),
    ...(expiry === undefined ? {} : { "sys.f.capture.expiry": [{ t: "str", v: expiry }] }),
  },
  children: [],
  createdAt: AT,
  updatedAt: AT,
});

const PHONE = device("n.phone", "Pixel", "a");
const WAITING = device("n.new", "Pending capture device", "b", "2026-12-28T09:10:00.000Z");
const REVOKED = device("n.old", "Old phone");

const holding = (devices: readonly KbNode[]): KbNode[] => [
  ...foldSeed(BUNDLED_DECLARATIONS, AT).nodes.map((node) =>
    node.id === DEVICES ? { ...node, children: devices.map(({ id }) => id) } : node,
  ),
  ...devices,
];

/** Press the button or link in `scope` named `name`. */
const press = (scope: ParentNode, name: string) =>
  act(async () => {
    present(
      [...scope.querySelectorAll<HTMLElement>("button, a")].find(
        (el) => (el.getAttribute("aria-label") ?? el.textContent) === name,
      ),
      `the button ${name}`,
    ).click();
  });

describe("Settings → Devices", () => {
  let dom: InstalledDom;
  let root: Root;
  let container: HTMLElement;
  let asked: ActionRequest[] = [];
  let rev = 0;
  let onPhone = false;
  /** The codes the server hands out, first to last, and when each stops working. */
  let codes: { code: string; expiresAt: string }[] = [];

  const answer = (request: ActionRequest): ActionResponse => {
    const { id } = request;
    // The page's other parts read the extensions; none of them is of concern here.
    if (id !== capturePairCodeDef.id && id !== captureRevokeDef.id)
      return { status: "failed", id, code: "forbidden", message: "not granted" };
    asked.push(request);
    if (id === captureRevokeDef.id)
      return { status: "succeeded", id, output: { deviceId: PHONE.id }, rev };
    const next = codes.shift();
    return next === undefined
      ? { status: "failed", id, code: "conflict", message: "Devices is in Trash" }
      : { status: "succeeded", id, output: { ...next, deviceId: WAITING.id }, rev };
  };
  const hold = (devices: readonly KbNode[]) =>
    act(() => useGraphStore.getState().hydrateFromWire(holding(devices), ++rev, "fixtures"));
  const open = (hash?: string) => {
    replacePath(settingsPath("devices", hash));
    act(() => root.render(createElement(SettingsPage, { part: "devices" })));
  };
  const page = (): ParentNode => dom.window.document.body as unknown as ParentNode;
  const dialog = () => page().querySelector<HTMLElement>('[role="dialog"]');
  const pair = async () => {
    await press(container, "Pair a device");
    await until(() => dialog() !== null);
    return present(dialog(), "the pairing dialog");
  };

  beforeAll(() => {
    dom = installDomGlobals("https://kb.test/");
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    Reflect.set(dom.window, "matchMedia", (media: string) => ({
      matches: onPhone && media === "(hover: none)",
      addEventListener() {},
      removeEventListener() {},
    }));
    syncPagePlugins(PAGE_FAMILIES);
    setPostAction((request) => Promise.resolve(answer(request)));
  });

  beforeEach(() => {
    resetPushLaneForTests();
    asked = [];
    onPhone = false;
    codes = [{ code: CODE, expiresAt: new Date(Date.now() + 600_000).toISOString() }];
    hold([PHONE, WAITING, REVOKED]);
    container = dom.window.document.createElement("div") as unknown as HTMLElement;
    page().append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  afterAll(() => {
    setPostAction(null);
    dom.restore();
  });

  it("lists the devices that may capture, and no code waiting or device let in no more", () => {
    open();
    const listed = [...container.querySelectorAll("[data-device]")];
    expect(listed.map((row) => row.getAttribute("data-device"))).toEqual([PHONE.id]);
    expect(listed[0]?.textContent).toContain("Pixel");
    hold([REVOKED]);
    expect(container.querySelector("[data-device]")).toBeNull();
    expect(container.textContent).toContain("None yet");
  });

  it("shows the code it issues as this page's link in a QR code, and as text to type", async () => {
    open();
    const shown = await pair();
    expect(asked.map(({ id }) => id)).toEqual([capturePairCodeDef.id]);
    expect(shown.querySelector("[data-qr]")?.getAttribute("data-qr")).toBe(
      `https://kb.test/settings/devices#pair=${CODE}`,
    );
    expect([...shown.querySelectorAll("dd")].map((dd) => dd.textContent)).toEqual([
      "https://kb.test",
      CODE,
    ]);
    expect(shown.querySelector('a[href^="kb:"]')).toBeNull();
    // The code is in no address of this page's, so no history or screenshot of the bar keeps it.
    expect(dom.window.location.hash).toBe("");
  });

  it("names the device the code let in, once it has", async () => {
    open();
    const shown = await pair();
    hold([PHONE, device(WAITING.id, "Tablet", "c")]);
    expect(shown.querySelector('[role="status"]')?.textContent).toBe("Tablet is paired");
    expect(shown.querySelector("[data-qr]")).toBeNull();
    expect(container.querySelectorAll("[data-device]")).toHaveLength(2);
  });

  it("says a code has expired, and issues another in its place", async () => {
    codes = [{ code: NEXT, expiresAt: new Date(Date.now() - 1).toISOString() }, ...codes];
    open();
    const shown = await pair();
    expect(shown.textContent).toContain("expired");
    expect(shown.textContent).not.toContain(NEXT);
    await press(shown, "New code");
    await until(() => dialog()?.textContent.includes(CODE) === true);
  });

  it("opens no dialog when the server issues no code", async () => {
    codes = [];
    open();
    await press(container, "Pair a device");
    await until(() => asked.length === 1);
    await until(() => container.querySelector("button[disabled]") === null);
    expect(dialog()).toBeNull();
  });

  it("offers the kb app the code of the link a phone opened, and lets the link go after", async () => {
    onPhone = true;
    open(`pair=${CODE}`);
    const shown = present(dialog(), "the pairing dialog");
    expect(asked).toEqual([]);
    expect(shown.querySelector("a")?.getAttribute("href")).toBe(
      `kb://pair?url=${encodeURIComponent("https://kb.test")}&code=${CODE}`,
    );
    expect(shown.querySelector("[data-qr]")).toBeNull();
    await press(shown, "Close");
    expect(dialog()).toBeNull();
    expect(getPath()).toBe("/settings/devices");
    expect(dom.window.location.hash).toBe("");
  });

  it("opens nothing for a hash that is no code", () => {
    open("pair=not-a-code");
    expect(dialog()).toBeNull();
  });

  it("removes a device once the person says so", async () => {
    open();
    await press(container, "Remove Pixel");
    const shown = present(dialog(), "the question");
    expect(asked).toEqual([]);
    await press(shown, "Cancel");
    expect(dialog()).toBeNull();
    await press(container, "Remove Pixel");
    await press(present(dialog(), "the question"), "Remove");
    await until(() => asked.length === 1);
    expect(asked).toMatchObject([{ id: captureRevokeDef.id, input: { deviceId: PHONE.id } }]);
  });
});
