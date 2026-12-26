import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { Point, definePlugin, makeKernel, type Plugin } from "../src/index.ts";

const Names = Point<string>()("test.names", {
  cardinality: "list",
  combine: "all in contribution order",
  kernel: "registry",
  tier: "T0",
});

/** A plugin contributing its own name, with `child` loaded under it when given. */
function named(name: string, child?: Plugin): Plugin {
  return definePlugin({
    name,
    apply: (ctx) =>
      Effect.gen(function* () {
        yield* ctx.contribute(Names, { id: name, value: name });
        if (child !== undefined) yield* ctx.plugin(child);
      }),
  });
}

const broken = definePlugin({ name: "broken", apply: () => Effect.die(new Error("boom")) });

describe("Kernel.sync", () => {
  test("loads what is listed and unloads what is not, with everything it registered", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const kernel = makeKernel({ host: "registry" });
        expect(yield* kernel.sync([named("a"), named("b", named("b-child"))])).toEqual([]);
        expect(kernel.contributions(Names).map(({ value }) => value)).toEqual([
          "a",
          "b",
          "b-child",
        ]);
        expect(yield* kernel.sync([named("a")])).toEqual([]);
        expect(kernel.plugins().map(({ name }) => name)).toEqual(["a"]);
        expect(kernel.contributions(Names).map(({ value }) => value)).toEqual(["a"]);
      }),
    ));

  test("a plugin already held is left as it is, so a converged kernel does not move", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const kernel = makeKernel({ host: "registry" });
        const plugins = [named("a"), named("b")];
        yield* kernel.sync(plugins);
        const version = kernel.version();
        expect(yield* kernel.sync(plugins)).toEqual([]);
        expect(kernel.version()).toBe(version);
      }),
    ));

  test("a plugin listed as another value than the one held under its name replaces it", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const kernel = makeKernel({ host: "registry" });
        const failing = definePlugin({ name: "a", apply: () => Effect.die(new Error("boom")) });
        expect((yield* kernel.sync([failing])).map(({ verb }) => verb)).toEqual(["load"]);
        expect(kernel.plugins().map(({ status }) => status)).toEqual(["failed"]);
        // A working value under the same name: the failed one gives way.
        const working = named("a");
        expect(yield* kernel.sync([working])).toEqual([]);
        expect(kernel.contributions(Names).map(({ value }) => value)).toEqual(["a"]);
        // And back: the working one gives way to a failing value.
        expect((yield* kernel.sync([failing])).map(({ verb }) => verb)).toEqual(["load"]);
        expect(kernel.contributions(Names)).toEqual([]);
        expect(kernel.plugins().map(({ status }) => status)).toEqual(["failed"]);
      }),
    ));

  test("what counts is the value the kernel holds now, however it came to hold it", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const kernel = makeKernel({ host: "registry" });
        const applied: string[] = [];
        const valued = (value: string): Plugin =>
          definePlugin({ name: "a", apply: () => Effect.sync(() => applied.push(value)) });
        const first = valued("first");
        const second = valued("second");
        yield* kernel.sync([first]);
        // Moved outside a sync: it now holds `second`.
        yield* kernel.unload("a");
        yield* kernel.load(second);
        yield* kernel.sync([first]);
        expect(applied).toEqual(["first", "second", "first"]);
        // Loaded outside a sync first: a different listed value still replaces it.
        const other = makeKernel({ host: "registry" });
        yield* other.load(first);
        yield* other.sync([second]);
        expect(applied.slice(3)).toEqual(["first", "second"]);
        yield* other.sync([second]);
        expect(applied).toHaveLength(5);
      }),
    ));

  test("a plugin that fails is returned, and the rest still converge", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const kernel = makeKernel({ host: "registry" });
        const failures = yield* kernel.sync([broken, named("a")]);
        expect(failures.map(({ name, verb }) => ({ name, verb }))).toEqual([
          { name: "broken", verb: "load" },
        ]);
        expect(kernel.contributions(Names).map(({ value }) => value)).toEqual(["a"]);
      }),
    ));

  test("subscribers are told once, when every plugin has moved", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const kernel = makeKernel({ host: "registry" });
        yield* kernel.sync([named("a"), named("b")]);
        const told: string[][] = [];
        kernel.subscribe(() => told.push(kernel.contributions(Names).map(({ value }) => value)));
        yield* kernel.sync([named("b"), broken, named("c", named("c-child"))]);
        expect(told).toEqual([["b", "c", "c-child"]]);
      }),
    ));
});
