import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ELEVATIONS, TYPE_STEPS } from "@kb/ui-sdk";
import { browserSource, browserSources, sharedSources } from "@/test-support/browser-packages";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const kit = browserSource("@kb/ui-sdk");

/** Every source file of the page, each named by its package and its path in `src`. */
function pageSourceFiles(): Array<{ readonly file: string; readonly rel: string }> {
  return browserSources().flatMap(({ name, src }) =>
    collectSourceFiles(src).map((file) => ({
      file,
      rel: path.join(name, path.relative(src, file)),
    })),
  );
}

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (name === "node_modules") continue;
      out.push(...collectSourceFiles(full));
    } else if (/\.(tsx?|css)$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

/** Declarations only — a rule about code must not be satisfied by prose. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

describe("kb tokens", () => {
  const tokens = readFileSync(path.join(root, "tokens.css"), "utf8");
  const tokenDecls = stripComments(tokens);
  const index = readFileSync(path.join(root, "index.css"), "utf8");
  const designSystem = readFileSync(path.join(root, "design-system.css"), "utf8");
  const content = readFileSync(path.join(kit, "components/node-text-host.tsx"), "utf8");

  it("defines row metric tokens from DESIGN-REFINE W1", () => {
    expect(tokens).toMatch(/--kb-indent:\s*calc\(24px \* var\(--density\)\)/);
    expect(tokens).toMatch(/--kb-row-h:\s*calc\(24px \* var\(--density\)\)/);
    expect(designSystem).toMatch(/--type-body:\s*14\.5px/);
    expect(tokens).toMatch(/--kb-text-leading:\s*1\.6/);
    expect(tokens).toMatch(/--kb-field-label:\s*120px/);
  });

  it("lets a group of controls truncate: a fieldset is no wider than its panel", () => {
    expect(stripComments(index)).toMatch(/\bfieldset\s*\{\s*min-width:\s*0;/);
  });

  it("tag typography is one token on .kb-tag/.kb-chip (i10 item 3)", () => {
    expect(tokens).toMatch(/\.kb-chip,\s*\n\s*\.kb-tag\s*\{/);
    expect(tokens).toMatch(/font-size:\s*var\(--type-tag\)/);
    expect(tokens).toMatch(/line-height:\s*var\(--tag-line\)/);
  });

  it("tag pill is sized from the line box, not a hardcoded chip height", () => {
    // Tana parity: the pill fills the line, so it is derived from the text
    // metric rather than re-stated as a magic px height per component.
    expect(tokens).toMatch(/--tag-h:\s*calc\(var\(--kb-text-line\)/);
    expect(tokens).toMatch(/--tag-line:\s*var\(--tag-h\)/);
    expect(tokens).toMatch(/\.kb-tag\s*\{[^}]*height:\s*var\(--tag-h\)/s);
    const chip = readFileSync(path.join(kit, "components/tag-chip.tsx"), "utf8");
    expect(stripComments(chip)).not.toMatch(/h-\[\d+px\]/);
  });

  it("content row type scale is applied, not merely declared", () => {
    // The previous form was `font: var(--kb-text) inherit`, which reads as
    // tokenized but is invalid: a CSS-wide keyword cannot be a shorthand
    // component, so the declaration was dropped whole and .kb-text inherited
    // the 16px body size for its entire life. Longhands only.
    expect(tokens).toMatch(/\.kb-text\s*\{[^}]*font-size:\s*var\(--type-body\)/s);
    expect(tokens).toMatch(/\.kb-text\s*\{[^}]*line-height:\s*var\(--kb-text-leading\)/s);
    expect(tokenDecls).not.toMatch(/\bfont:\s*var\(/);
    expect(tokenDecls).not.toMatch(/\binherit\b/);
    expect(content).toMatch(/KB_TEXT_CLASS|kb-text/);
    expect(content).not.toMatch(/text-\[14\.5px\]/);
  });

  it("type-scale classes sit in the components layer so utilities still win", () => {
    // font-medium on a .kb-text heading must beat the token's 400, and
    // tokens.css is imported after Tailwind — without a layer it would not.
    expect(tokens).toMatch(/@layer\s+components\s*\{/);
    const layerStart = tokens.indexOf("@layer components");
    expect(layerStart).toBeGreaterThan(-1);
    expect(tokens.indexOf(".kb-text {")).toBeGreaterThan(layerStart);
  });

  it("design-system.css carries the nxus oklch palette (DESIGN-RESKIN §1.1)", () => {
    expect(designSystem).toMatch(/:root,\s*\[data-theme="kb"\]\s*\{[^}]*--background:\s*oklch\(/s);
    expect(designSystem).toMatch(
      /\.dark,\s*\.dark \[data-theme="kb"\]\s*\{[^}]*--background:\s*oklch\(/s,
    );
    // Warm amber primary, light + dark: the hue is the identity; lightness and
    // chroma are tuned for contrast (design-systems.test.ts holds them to AA).
    expect(designSystem).toMatch(/--primary: oklch\([\d.]+ [\d.]+ 58\)/);
    expect(designSystem).toMatch(/--primary: oklch\([\d.]+ [\d.]+ 70\)/);
    expect(index).toMatch(/@custom-variant dark/);
    expect(index).toMatch(/\.kb-scroll-thumb/);
  });

  // The default only: Paper (@kb/themes-ui) chooses a serif on purpose.
  it("legacy skin is gone from the default: no serif stack, washed page ground, or --kb palette bridges", () => {
    for (const css of [tokens, index, designSystem]) {
      expect(css).not.toMatch(/\b(?:html|body)\b[^{}]*\{[^{}]*gradient\(/);
      expect(css).not.toMatch(/Iowan Old Style|Palatino|Georgia/);
      expect(css).not.toMatch(/--kb-bg|--kb-fg|--kb-accent|--kb-line/);
      expect(css).not.toMatch(/^\s*--bg:/m);
    }
  });

  it("the UI face is a design-system token (Inter Variable by default)", () => {
    expect(designSystem).toMatch(/--app-font:\s*"Inter Variable"/);
    // The face belongs to the design system; no pref overrides it beside one.
    expect(designSystem).not.toMatch(/data-font/);
    expect(index).toMatch(/--font-sans:\s*var\(--app-font\)/);
    expect(designSystem).toMatch(/font-family:\s*"Inter Fallback"/);
    expect(index).toMatch(/@fontsource-variable\/inter/);
    expect(designSystem).toMatch(/size-adjust:/);
  });

  it("every face is a design-system token: sans, mono and the graph label face", () => {
    expect(index).toMatch(/--font-mono:\s*var\(--app-font-mono\)/);
    expect(index).toMatch(/--font-graph:\s*var\(--app-font-graph\)/);
    // tokens.css composes the code role from the mono token, never a stack.
    expect(tokenDecls).toMatch(/\.kb-md-code\s*\{[^}]*font-family:\s*var\(--app-font-mono\)/s);
    for (const css of [tokenDecls, stripComments(index)]) {
      expect(css).not.toMatch(/font-family:(?!\s*var\()/);
    }
  });

  it("every design-system token is read somewhere (a dead token reads as covered)", () => {
    // Layer 1 declares values; a value nothing reads is a seam that looks
    // wired and is not — --border-width sat here for its whole life unused.
    const declared = [
      ...new Set(
        [...stripComments(designSystem).matchAll(/^\s*(--[a-z][\w-]*):/gm)].map(
          (m) => m[1] as string,
        ),
      ),
    ];
    // The page runs the shared packages too, so a token they read is read.
    const shared = sharedSources().flatMap(({ src }) => collectSourceFiles(src));
    const readers = [...pageSourceFiles().map(({ file }) => file), ...shared]
      // A design system restates layer 1 (its family keeps its sheets under
      // `design-systems/`); restating a token is not reading it.
      .filter(
        (file) =>
          !file.endsWith("design-system.css") &&
          !file.includes(`${path.sep}design-systems${path.sep}`) &&
          !/\.test\.tsx?$/.test(file),
      )
      .map((file) => stripComments(readFileSync(file, "utf8")))
      .join("\n");
    // A value worked out from another reads it, and is itself held to being read.
    const within = new Set(
      [...stripComments(designSystem).matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]),
    );
    const dead = declared.filter(
      (name) => !within.has(name) && !new RegExp(`${name}(?![\\w-])`).test(readers),
    );
    expect(dead).toEqual([]);
  });

  it("every loop a theme's art runs rests with the page (`holdAmbient`)", () => {
    const sheets = pageSourceFiles().filter(({ rel }) => /\/art\/[^/]+\.css$/.test(rel));
    expect(sheets.length).toBeGreaterThan(0);
    const restless = sheets.flatMap(({ file, rel }) => {
      const sheet = stripComments(readFileSync(file, "utf8"));
      // An endless loop says whose play it runs on, or that another rule does; none just runs.
      const loops = (sheet.match(/\{[^{}]*\}/g) ?? []).filter(
        (rule) =>
          (/\binfinite\b/.test(rule) && !/animation-play-state:/.test(rule)) ||
          /animation-play-state:\s*running/.test(rule),
      );
      return loops.map((rule) => `${rel} ${rule}`);
    });
    expect(restless).toEqual([]);
  });

  it("every checkbox is kb's own square, never the browser's (Checkbox, CheckMark)", () => {
    const native = pageSourceFiles().filter(
      ({ file }) =>
        file.endsWith(".tsx") &&
        !file.endsWith(".test.tsx") &&
        /<input\b[^>]*\btype="checkbox"/.test(stripComments(readFileSync(file, "utf8"))),
    );
    expect(native.map(({ rel }) => rel)).toEqual([]);
  });

  it("tokens declare body weight for Inter (Outfit 500 read heavy)", () => {
    expect(tokens).toMatch(/--kb-text-weight:/);
    expect(tokens).toMatch(/--tag-weight:/);
    expect(designSystem).toMatch(/--font-weight-body:\s*400/);
  });

  // Each scale kb owns is one list in three places. Tailwind's own steps are
  // reset, so the bridge is the only source of its utilities; each bridged
  // step reads a design-system value of the same name; and tailwind-merge
  // knows exactly those names (else it misfiles them, e.g. a size as a colour).
  it.each([
    { namespace: "text", source: "type", names: TYPE_STEPS },
    { namespace: "shadow", source: "elevation", names: ELEVATIONS },
  ])("the $namespace scale is one list: design system, bridge, tailwind-merge", (scale) => {
    const bridge = stripComments(index);
    expect(bridge).toContain(`--${scale.namespace}-*: initial;`);
    const bridged = [
      ...bridge.matchAll(
        new RegExp(`--${scale.namespace}-([a-z]+):\\s*var\\(--${scale.source}-([a-z]+)\\);`, "g"),
      ),
    ];
    expect(bridged.map((m) => m[1])).toEqual([...scale.names]);
    for (const m of bridged) expect(m[2]).toBe(m[1]);
    const values = [
      ...stripComments(designSystem).matchAll(new RegExp(`--${scale.source}-([a-z]+):`, "g")),
    ].map((m) => m[1]);
    expect(values).toEqual([...scale.names]);
  });

  it("the outline grid has exactly one owner (lib/indent.ts reads its tokens)", () => {
    // A token nothing reads is worse than no token. Every indent number in the
    // UI — row indent and guide-line offset alike — is computed in one module
    // from --kb-indent; nothing else multiplies the step or reads the var. The
    // grid's other columns (the glyph box, the text inset, the field label)
    // are read there too (DESIGN-UI.md → Outline layout).
    const grid = ["--kb-indent", "--kb-glyph", "--kb-text-inset", "--kb-field-label"];
    for (const token of grid) expect(tokens).toContain(`${token}:`);
    const offenders: string[] = [];
    for (const { file, rel } of pageSourceFiles()) {
      if (rel === path.join("@kb/ui-sdk", "lib", "indent.ts")) continue;
      if (/\.test\.(?:tsx?)$/.test(rel)) continue;
      const text = stripComments(readFileSync(file, "utf8"));
      if (/\*\s*24\b|\b24\s*\*/.test(text)) {
        offenders.push(`${rel}: hardcoded 24px indent step`);
      }
      for (const token of grid) {
        if (text.includes(`var(${token})`))
          offenders.push(`${rel}: reads ${token} outside lib/indent.ts`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
