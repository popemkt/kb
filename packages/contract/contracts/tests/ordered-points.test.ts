/** What a host reports of a point's contributions (`extension.list`), read back through its wire schema. */
import { expect, test } from "bun:test";
import { definePlugin, makeKernel, Point } from "@kb/plugin";
import { Effect } from "effect";
import { ExtensionReportSchema, orderedPoints } from "../src/index.ts";

interface Shelf {
  readonly key?: { readonly label: unknown };
  readonly match?: string;
}

const listenersAt = (nameBy?: string) => {
  const ShelfPoint = Point<Shelf>()("test.shelf", {
    cardinality: "list",
    combine: "all in contribution order",
    kernel: "registry",
    tier: "T0",
    ...(nameBy === undefined ? {} : { nameBy }),
  });
  const kernel = makeKernel({ host: "registry" });
  Effect.runSync(
    kernel.load(
      definePlugin({
        name: "books",
        apply: (ctx) =>
          Effect.all(
            [
              ctx.contribute(ShelfPoint, { id: "named", value: { key: { label: "Cookbooks" } } }),
              ctx.contribute(ShelfPoint, { id: "bare", value: { match: "node.*" } }),
              ctx.contribute(ShelfPoint, { id: "odd", value: { key: { label: 7 } } }),
            ],
            { discard: true },
          ),
      }),
    ),
  );
  const [point] = ExtensionReportSchema.shape.points.parse(
    orderedPoints([{ source: "registry", kernel }]),
  );
  expect(point?.spec.nameBy).toBe(nameBy);
  return point?.listeners;
};

test("a contribution is reported by the name its point finds, where it has one", () => {
  expect(listenersAt("key.label")).toEqual([
    { owner: "books", id: "books.named", name: "Cookbooks" },
    { owner: "books", id: "books.bare", match: "node.*" },
    { owner: "books", id: "books.odd" },
  ]);
});

test("a point that says nothing of names reports none", () => {
  expect(listenersAt()?.some((listener) => "name" in listener)).toBe(false);
});

test("a page still reads extension.list from a server predating the checks list", () => {
  expect(
    ExtensionReportSchema.parse({ extensions: [], points: [], roles: [], failures: [] }).checks,
  ).toEqual([]);
});
