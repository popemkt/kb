/**
 * Which addresses a link in kb may open (`link-address.ts`): the one answer
 * a url field, node text and a canvas link all read.
 */
import { describe, expect, test } from "bun:test";
import { isLinkAddress, isWebAddress, normalizeUrl } from "../src/index.ts";
import { addressScheme } from "../src/link-address.ts";

describe("addressScheme", () => {
  test("is the scheme an address begins with, lowercased", () => {
    expect(addressScheme("HTTPS://kb.test")).toBe("https");
    expect(addressScheme("mailto:a@kb.test")).toBe("mailto");
    expect(addressScheme("x-app+v1.2:go")).toBe("x-app+v1.2");
  });

  test("a host and its port, or no colon at all, is no scheme", () => {
    for (const text of ["localhost:3000", "kb.test:8080/a", "kb.test", "/a:b", "1x:y", "C:\\a"]) {
      expect(addressScheme(text)).toBeNull();
    }
  });
});

describe("isLinkAddress", () => {
  test("a web address with its host, or a mail", () => {
    expect(isLinkAddress("https://kb.test/a")).toBe(true);
    expect(isLinkAddress("http://kb.test")).toBe(true);
    expect(isLinkAddress("mailto:a@kb.test")).toBe(true);
    expect(isLinkAddress("http:kb.test")).toBe(false);
  });

  test("an app's deeplink, a file, a phone: any scheme with something after it", () => {
    for (const text of [
      "obsidian://open?vault=kb",
      "vscode://file/a.ts:3",
      "spotify:track:4uLU6hMCjMI75M1A2tKUQC",
      "tel:+15550100",
      "file:///home/me/a.pdf",
      "x-devonthink-item://8A1F",
    ]) {
      expect(isLinkAddress(text)).toBe(true);
    }
    expect(isLinkAddress("obsidian:")).toBe(false);
  });

  test("never script, or content rendered in kb's origin", () => {
    for (const text of [
      "javascript:alert(1)",
      "JavaScript://x.test/%0aalert(1)",
      "vbscript:x",
      "data:text/html,x",
      "blob:https://kb.test/1",
    ]) {
      expect(isLinkAddress(text)).toBe(false);
    }
  });

  test("a web address is http or https, with its host", () => {
    expect(isWebAddress("https://kb.test")).toBe(true);
    expect(isWebAddress("http:kb.test")).toBe(false);
    expect(isWebAddress("obsidian://open")).toBe(false);
  });

  test("is what a url value keeps as written", () => {
    for (const text of [
      "https://kb.test/a",
      "mailto:a@kb.test",
      "obsidian://open?vault=kb",
      "javascript:alert(1)",
    ]) {
      expect(normalizeUrl(text) === text).toBe(isLinkAddress(text));
    }
  });
});
