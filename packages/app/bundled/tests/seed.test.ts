/**
 * The bundled seed fold (DESIGN.md → Extension families → the seed is the
 * bundled fold): each declared view's option is derived from its key, in
 * declaration order, as is each declared option's under its kind's field
 * (a backdrop's under `sys.f.backdrop`, a design system's under
 * `sys.f.design-system`),
 * `sys.views` names the default view type, and an id two declarations claim
 * is refused.
 */
import { describe, expect, test } from "bun:test";
import { BACKDROP_OPTIONS, DESIGN_SYSTEM_OPTIONS } from "@kb/appearance";
import {
  SYSTEM_IDS,
  VIEW_FAMILY_OPTIONS,
  declaredOptionId,
  defaultViewTypeOf,
  type DeclaredOptions,
  extensionNodeId,
  viewOptionId,
} from "@kb/model";
import { foldSeed } from "@kb/seed";
import type { ExtensionDeclaration } from "@kb/contracts";
import {
  BUNDLED_DECLARATIONS,
  BUNDLED_TEXT_FORMATS,
  bundledOwners,
  bundledSeed,
} from "@kb/bundled";

const AT = "2026-01-01T00:00:00.000Z";
const declaredKeys = BUNDLED_DECLARATIONS.flatMap((declaration) =>
  (declaration.views ?? []).map((view) => view.key),
);

/** Every kind of declared option the bundled declarations name, once each, as `{ kind }` rows. */
const DECLARED_KINDS = [
  ...new Map(
    BUNDLED_DECLARATIONS.flatMap((declaration) => declaration.declaredOptions ?? []).map(
      ({ kind }) => [kind.field, kind] as const,
    ),
  ).values(),
].map((kind) => ({ kind }));

/** The things of `kind` that `declaration` names. */
const optionsOf = (declaration: ExtensionDeclaration, kind: DeclaredOptions) =>
  (declaration.declaredOptions ?? [])
    .filter((set) => set.kind.field === kind.field)
    .flatMap((set) => set.options);

/** The option nodes `declaration` owns, of every declared kind. */
const declaredOptionsOf = (declaration: ExtensionDeclaration) =>
  DECLARED_KINDS.flatMap(({ kind }) =>
    optionsOf(declaration, kind).map((option) => declaredOptionId(kind, option.id)),
  );

describe("bundled seed", () => {
  test("a required family says why in words, and never also says how it starts switched", () => {
    const required = BUNDLED_DECLARATIONS.filter((family) => family.required !== undefined);
    expect(required.map(({ name }) => name)).toEqual([
      "core",
      "governance",
      "docs",
      "check",
      "locks",
      "tags",
    ]);
    for (const family of required) {
      expect({ name: family.name, optional: family.optional }).toEqual({
        name: family.name,
        optional: undefined,
      });
      expect(family.required?.trim().length ?? 0).toBeGreaterThan(20);
    }
  });

  test("sys.views lists one option per declared view, in declaration order", () => {
    const seed = new Map(bundledSeed(AT).map((node) => [node.id, node]));
    expect(seed.get(SYSTEM_IDS.viewsRoot)?.children).toEqual(
      declaredKeys.map((key) => viewOptionId(key.id)),
    );
  });

  test("each option carries its key's label and its key's family", () => {
    const seed = new Map(bundledSeed(AT).map((node) => [node.id, node]));
    for (const key of declaredKeys) {
      const option = seed.get(key.option);
      expect(option?.text).toBe(key.label);
      const family = option?.props[SYSTEM_IDS.viewFamilyField]?.[0];
      expect(family?.v).toBe(
        key.family === undefined ? undefined : declaredOptionId(VIEW_FAMILY_OPTIONS, key.family),
      );
    }
  });

  test("Copy as… keeps the six stored ids, in order, each named by its format", () => {
    const seed = new Map(bundledSeed(AT).map((node) => [node.id, node]));
    const options = seed.get("sys.f.outline.copy.format")?.children;
    expect(options?.slice(0, 6)).toEqual(
      ["md", "plain", "html", "tana", "logseq", "json"].map(
        (id) => "sys.outline.copy.format." + id,
      ),
    );
    expect(options?.map((id) => seed.get(id)?.text)).toEqual(
      BUNDLED_TEXT_FORMATS.all.map((format) => format.label),
    );
  });

  test("backdrops and design systems are among the declared kinds", () => {
    expect(DECLARED_KINDS.map(({ kind }) => kind)).toEqual(
      expect.arrayContaining([BACKDROP_OPTIONS, DESIGN_SYSTEM_OPTIONS]),
    );
  });

  test.each(DECLARED_KINDS)(
    "$kind.field lists one option per declared thing after its own, labelled, by priority then declaration order",
    ({ kind }) => {
      const seed = new Map(bundledSeed(AT).map((node) => [node.id, node]));
      const declared = BUNDLED_DECLARATIONS.flatMap((declaration) =>
        optionsOf(declaration, kind),
      ).toSorted((a, b) => (a.order ?? 0) - (b.order ?? 0));
      expect(declared.length).toBeGreaterThan(0);
      // A field that seeds options of its own (the built-in field types) keeps them first.
      const own =
        BUNDLED_DECLARATIONS.flatMap((declaration) => declaration.seed?.(AT) ?? []).find(
          (node) => node.id === kind.field,
        )?.children ?? [];
      expect(seed.get(kind.field)?.children).toEqual([
        ...own,
        ...declared.map((option) => declaredOptionId(kind, option.id)),
      ]);
      for (const option of declared) {
        expect(seed.get(declaredOptionId(kind, option.id))?.text).toBe(option.label);
      }
    },
  );

  test("sys.views names the default view type: a declared view's option, the outline's", () => {
    const seed = new Map(bundledSeed(AT).map((node) => [node.id, node]));
    const named = defaultViewTypeOf(seed.get(SYSTEM_IDS.viewsRoot)) ?? "none";
    expect(declaredKeys.map((key) => key.option)).toContain(named);
    // The id is frozen data: whichever declaration provides the outline, it is this one.
    expect(named).toBe(viewOptionId("outline.main"));
  });

  test("a declaration files its own nodes among core's lists, and only its own", () => {
    const seed = new Map(bundledSeed(AT).map((node) => [node.id, node]));
    for (const declaration of BUNDLED_DECLARATIONS) {
      for (const [list, ids] of Object.entries(declaration.files ?? {})) {
        expect(seed.get(list)?.children).toEqual(expect.arrayContaining([...ids]));
      }
    }
    const stray = {
      name: "stray",
      label: "Stray",
      files: { [SYSTEM_IDS.pinnedRoot]: ["n.not-mine"] },
    };
    expect(() => foldSeed([...BUNDLED_DECLARATIONS, stray], AT)).toThrow("which it does not seed");
    const nowhere = {
      name: "nowhere",
      label: "Nowhere",
      seed: (at: string) => [
        { id: "n.mine", text: "", props: {}, children: [], createdAt: at, updatedAt: at },
      ],
      files: { "list.absent": ["n.mine"] },
    };
    expect(() => foldSeed([...BUNDLED_DECLARATIONS, nowhere], AT)).toThrow(
      "no seed source declares list.absent",
    );
  });

  test("an id two declarations claim is refused", () => {
    expect(() => foldSeed([...BUNDLED_DECLARATIONS, ...BUNDLED_DECLARATIONS], AT)).toThrow(
      /declared twice/,
    );
  });

  test("every node it seeds has one owner, the declaration it came from", () => {
    const owners = bundledOwners();
    expect([...owners.keys()].toSorted()).toEqual(
      bundledSeed(AT)
        .map((node) => node.id)
        .toSorted(),
    );
    for (const declaration of BUNDLED_DECLARATIONS) {
      const owned = [
        ...(declaration.seed?.(AT) ?? []).map((node) => node.id),
        ...(declaration.views ?? []).map((view) => viewOptionId(view.key.id)),
        ...declaredOptionsOf(declaration),
        extensionNodeId(declaration.name),
      ];
      expect(owned.map((id) => [id, owners.get(id)])).toEqual(
        owned.map((id) => [id, declaration.name]),
      );
    }
  });

  test("it is pure data: the same nodes every time", () => {
    expect(bundledSeed(AT)).toEqual(bundledSeed(AT));
  });
});
