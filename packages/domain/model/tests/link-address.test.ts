/**
 * Which addresses a link in kb may open (`link-address.ts`): the one answer
 * a url field, node text and a canvas link all read.
 */
import { describe, expect, test } from "bun:test";
import { isLinkAddress, normalizeUrl } from "../src/index.ts";
import { addressScheme } from "../src/link-address.ts";

describe("addressScheme", () => {
  test("is the scheme an address begins with, lowercased", () => {
    expect(addressScheme("HTTPS://kb.test")).toBe("https");
    expect(addressScheme("mailto:a@kb.test")).toBe("mailto");
    expect(addressScheme("x-app+v1.2:go")).toBe("x-app+v1.2");
  });

  test("a host and its port, or no colon at all, is no scheme", () => {
    for (const text of ["localhost:3000", "kb.test:8080/a", "kb.test", "/a:b", "1x:y"]) {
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

  test("never script or data", () => {
    for (const text of ["javascript:alert(1)", "vbscript:x", "data:text/html,x"]) {
      expect(isLinkAddress(text)).toBe(false);
    }
  });

  test("is what a url value keeps as written", () => {
    for (const text of ["https://kb.test/a", "mailto:a@kb.test", "javascript:alert(1)"]) {
      expect(normalizeUrl(text) === text).toBe(isLinkAddress(text));
    }
  });
});
