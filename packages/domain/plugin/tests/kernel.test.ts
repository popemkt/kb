import { describe, expect, spyOn, test } from "bun:test";
import { Cause, Effect, Exit } from "effect";
import {
  Point,
  contributionKey,
  Service,
  definePlugin,
  makeKernel,
  type ContributionEntry,
  type Kernel,
  type Plugin,
  type PluginContext,
  PluginError,
} from "../src/index.ts";

const Greetings = Point<string>()("test.greetings", {
  cardinality: "list",
  combine: "all in contribution order",
  kernel: "registry",
  tier: "T0",
});
const Counter = Service<{ readonly next: () => number }>()("test.counter");

test("an injected canonical contribution adds a dependency, pends on loss, and rebinds", () => {
  const hello = contributionKey(Greetings, "hello", "hello.world");
  const reader = definePlugin({
    name: "reader",
    inject: [hello],
    apply: Effect.fnUntraced(function* (ctx) {
      yield* ctx.contribute(Greetings, { id: "copy", value: yield* ctx.get(hello) });
    }),
  });
  const kernel = makeKernel({ host: "registry" });
  run(kernel.load(reader));
  expect(statusOf(kernel, "reader")).toBe("pending");
  const provider = greeter("hello", "world");
  const first = run(kernel.load(provider));
  expect(kernel.dependencies()).toEqual([
    { from: "reader", to: "hello", kind: "contribution", name: hello.name },
  ]);
  expect(kernel.lookup(Greetings, "reader.copy")?.value).toBe("world");
  run(first.unload);
  expect(ids(kernel)).toEqual([]);
  expect(statusOf(kernel, "reader")).toBe("pending");
  run(kernel.load(provider));
  expect(kernel.lookup(Greetings, "reader.copy")?.value).toBe("world");
});

function greeter(name: string, ...words: string[]): Plugin {
  return definePlugin({
    name,
    apply: (ctx) =>
      Effect.forEach(words, (word) => ctx.contribute(Greetings, { id: word, value: word }), {
        discard: true,
      }),
  });
}

const counterProvider = definePlugin({
  name: "counter",
  apply: (ctx) => {
    let n = 0;
    return ctx.provide(Counter, { next: () => ++n });
  },
});

const counterUser = definePlugin({
  name: "user",
  inject: [Counter],
  apply: Effect.fnUntraced(function* (ctx) {
    const counter = yield* ctx.get(Counter);
    yield* ctx.contribute(Greetings, { id: "count", value: String(counter.next()) });
  }),
});

function run<A>(effect: Effect.Effect<A, PluginError>): A {
  return Effect.runSync(effect);
}

function failure(effect: Effect.Effect<unknown, PluginError>): PluginError | null {
  const exit = Effect.runSyncExit(effect);
  if (Exit.isSuccess(exit)) return null;
  const error = Cause.squash(exit.cause);
  return error instanceof PluginError ? error : null;
}

function ids(kernel: Kernel): string[] {
  return kernel.contributions(Greetings).map((c) => c.id);
}

function statusOf(kernel: Kernel, name: string): string | undefined {
  return kernel.plugins().find((p) => p.name === name)?.status;
}

describe("a move", () => {
  /** What a subscriber sees at each telling: every greeting then. */
  function watched(): { readonly kernel: Kernel; readonly told: string[][] } {
    const kernel = makeKernel({ host: "registry" });
    const told: string[][] = [];
    kernel.subscribe(() => told.push(ids(kernel)));
    return { kernel, told };
  }

  test("a load, its children included, is told once, when it is done", () => {
    const { kernel, told } = watched();
    const handle = run(
      kernel.load(
        definePlugin({
          name: "parent",
          apply: (ctx) =>
            Effect.gen(function* () {
              yield* ctx.contribute(Greetings, { id: "own", value: "" });
              yield* ctx.plugin(greeter("child", "a", "b"));
            }),
        }),
      ),
    );
    expect(told).toEqual([["parent.own", "parent.a", "parent.b"]]);
    run(handle.unload);
    expect(told.slice(1)).toEqual([[]]);
  });

  test("a load that fails is told, and one that changes nothing is not", () => {
    const { kernel, told } = watched();
    run(kernel.load(greeter("hello", "a")));
    expect(failure(kernel.load(greeter("hello", "b")))?.reason).toBe("name-taken");
    run(kernel.configureRoles(new Map()));
    expect(told).toEqual([["hello.a"]]);
    failure(kernel.load(definePlugin({ name: "bad", apply: () => Effect.die("boom") })));
    expect(told).toHaveLength(2);
    expect(statusOf(kernel, "bad")).toBe("failed");
  });

  test("what an active plugin adds later is told each time", () => {
    const { kernel, told } = watched();
    let late: PluginContext | undefined;
    run(
      kernel.load(
        definePlugin({ name: "late", apply: (ctx) => Effect.sync(() => void (late = ctx)) }),
      ),
    );
    if (late === undefined) throw new Error("the plugin did not apply");
    run(late.contribute(Greetings, { id: "a", value: "" }));
    run(late.provide(Counter, { next: () => 1 }));
    run(late.plugin(greeter("child", "b", "c")));
    expect(told).toEqual([[], ["late.a"], ["late.a"], ["late.a", "late.b", "late.c"]]);
    // One that is refused changes nothing, and tells nobody.
    failure(late.contribute(Greetings, { id: "a", value: "" }));
    expect(told).toHaveLength(4);
  });

  test("a subscriber that throws fails no move, and the others still hear it", () => {
    const kernel = makeKernel({ host: "registry" });
    const stop = kernel.subscribe(() => {
      throw new Error("a broken reader");
    });
    const told: string[][] = [];
    kernel.subscribe(() => told.push(ids(kernel)));
    const logged = spyOn(console, "log").mockImplementation(() => {});
    try {
      expect(run(kernel.sync([greeter("first", "a"), greeter("second", "b")]))).toEqual([]);
      expect(told).toEqual([["first.a", "second.b"]]);
      expect(String(logged.mock.calls[0])).toContain("a broken reader");
    } finally {
      logged.mockRestore();
    }
    stop();
    run(kernel.unload("first"));
    expect(told).toHaveLength(2);
  });

  test("a subscriber may move the kernel, and every subscriber hears where it ended", () => {
    const kernel = makeKernel({ host: "registry" });
    const told: string[][] = [];
    kernel.subscribe(() => {
      if (statusOf(kernel, "second") === undefined) run(kernel.load(greeter("second", "b")));
    });
    kernel.subscribe(() => told.push(ids(kernel)));
    run(kernel.load(greeter("first", "a")));
    expect(told).toEqual([
      ["first.a", "second.b"],
      ["first.a", "second.b"],
    ]);
  });
});

describe("loading and unloading", () => {
  test("a plugin's contributions exist exactly while it is loaded, namespaced by it", () => {
    const kernel = makeKernel({ host: "registry" });
    const handle = run(kernel.load(greeter("hello", "a", "b")));
    expect(ids(kernel)).toEqual(["hello.a", "hello.b"]);
    expect(kernel.lookup(Greetings, "hello.b")?.owner).toBe("hello");

    const before = kernel.version();
    run(handle.unload);
    expect(ids(kernel)).toEqual([]);
    expect(kernel.plugins()).toEqual([]);
    expect(kernel.version()).toBeGreaterThan(before);
    run(handle.unload);
  });

  test("the root namespace leaves ids bare; aliases are taken as written", () => {
    const kernel = makeKernel({ host: "registry" });
    run(
      kernel.load(
        definePlugin({
          name: "core",
          namespace: "",
          apply: (ctx) =>
            ctx.contribute(Greetings, { id: "node.add", aliases: ["add"], value: "" }),
        }),
      ),
    );
    expect(ids(kernel)).toEqual(["node.add"]);
    expect(kernel.lookup(Greetings, "add")?.id).toBe("node.add");
  });

  test("two plugins cannot share a name", () => {
    const kernel = makeKernel({ host: "registry" });
    run(kernel.load(greeter("dup", "a")));
    expect(failure(kernel.load(greeter("dup", "b")))?.reason).toBe("name-taken");
    expect(ids(kernel)).toEqual(["dup.a"]);
  });

  test("resources acquired in apply are released on unload", () => {
    const kernel = makeKernel({ host: "registry" });
    const log: string[] = [];
    const handle = run(
      kernel.load(
        definePlugin({
          name: "res",
          apply: () =>
            Effect.acquireRelease(
              Effect.sync(() => log.push("open")),
              () => Effect.sync(() => log.push("close")),
            ),
        }),
      ),
    );
    expect(log).toEqual(["open"]);
    run(handle.unload);
    expect(log).toEqual(["open", "close"]);
  });

  test("shutdown unloads everything, newest first", () => {
    const kernel = makeKernel({ host: "registry" });
    const log: string[] = [];
    const tracked = (name: string): Plugin =>
      definePlugin({
        name,
        apply: () => Effect.addFinalizer(() => Effect.sync(() => log.push(name))),
      });
    run(kernel.load(tracked("first")));
    run(kernel.load(tracked("second")));
    run(kernel.shutdown);
    expect(log).toEqual(["second", "first"]);
    expect(kernel.plugins()).toEqual([]);
  });
});

describe("failure is atomic", () => {
  test("a clashing contribution fails the plugin and undoes what it registered first", () => {
    const kernel = makeKernel({ host: "registry" });
    run(kernel.load(greeter("owner", "x")));
    const clashing = definePlugin({
      name: "clash",
      namespace: "owner",
      apply: Effect.fnUntraced(function* (ctx) {
        yield* ctx.provide(Counter, { next: () => 0 });
        yield* ctx.contribute(Greetings, { id: "fine", value: "" });
        yield* ctx.contribute(Greetings, { id: "x", value: "" });
      }),
    });
    const error = failure(kernel.load(clashing));
    expect(error?.reason).toBe("contribution-conflict");
    expect(error?.plugin).toBe("clash");
    expect(ids(kernel)).toEqual(["owner.x"]);
    expect(kernel.service(Counter)).toBeUndefined();
    expect(statusOf(kernel, "clash")).toBe("failed");
  });

  test("a defect in apply is a failed plugin, not a crashed kernel", () => {
    const kernel = makeKernel({ host: "registry" });
    const broken = definePlugin({
      name: "broken",
      apply: (ctx) =>
        ctx
          .contribute(Greetings, { id: "half", value: "" })
          .pipe(Effect.andThen(Effect.die("boom"))),
    });
    expect(failure(kernel.load(broken))?.reason).toBe("apply-failed");
    expect(ids(kernel)).toEqual([]);
    run(kernel.load(greeter("next", "ok")));
    expect(ids(kernel)).toEqual(["next.ok"]);
  });

  test.each<[string, unknown, string]>([
    ["nothing", undefined, "a contribution is { id, value }"],
    ["one with no id", { value: "" }, "a contribution needs an id"],
    ["one with no value", { id: "x", text: "" }, "contribution x has no value"],
    [
      "aliases that are no list",
      { id: "x", aliases: "y", value: "" },
      "its aliases must be a list",
    ],
  ])("contributing %s is refused, with its point", (_what, item, message) => {
    const kernel = makeKernel({ host: "registry" });
    const broken = definePlugin({
      name: "broken",
      apply: (ctx) => Effect.asVoid(ctx.contribute(Greetings, item as ContributionEntry<string>)),
    });
    const error = failure(kernel.load(broken));
    expect(error?.reason).toBe("invalid-contribution");
    expect(error?.message).toStartWith(`${Greetings.name}: `);
    expect(error?.message).toContain(message);
    expect(ids(kernel)).toEqual([]);
  });

  test.each<[string, () => unknown, string]>([
    [
      "throws",
      () => {
        throw new Error("boom");
      },
      "boom",
    ],
    ["returns nothing", () => undefined, "apply must return an Effect, and returned undefined"],
    [
      "returns a function",
      () => () => Effect.void,
      "apply must return an Effect, and returned function",
    ],
    [
      "returns a promise",
      () => Promise.reject(new Error("unheard")),
      "apply must return an Effect, and returned a promise",
    ],
  ])("an apply that %s is a failed plugin, not a crashed kernel", (_what, returns, message) => {
    const kernel = makeKernel({ host: "registry" });
    // As JavaScript no compiler checked.
    const broken = definePlugin({ name: "broken", apply: () => Effect.void });
    Reflect.set(broken, "apply", returns);
    const error = failure(kernel.load(broken));
    expect([error?.plugin, error?.reason, error?.message]).toEqual([
      "broken",
      "apply-failed",
      message,
    ]);
    expect(statusOf(kernel, "broken")).toBe("failed");
    run(kernel.load(greeter("next", "ok")));
    expect(ids(kernel)).toEqual(["next.ok"]);
  });

  test.each<[string, object, string]>([
    ["injects a key that is not there", { inject: [undefined] }, "inject must be a list of keys"],
    ["injects a point", { inject: [Greetings] }, "inject must be a list of keys"],
    ["injects a name", { inject: "clock" }, "inject must be a list of keys"],
    ["has tags that are no text", { tags: [1] }, "tags must be a list of text"],
  ])("a plugin that %s is not loaded, and the next one is", (_what, says, message) => {
    const kernel = makeKernel({ host: "registry" });
    // As JavaScript no compiler checked.
    const broken = Object.assign(definePlugin({ name: "broken", apply: () => Effect.void }), says);
    expect(failure(kernel.load(broken))?.message).toStartWith(message);
    expect(statusOf(kernel, "broken")).toBeUndefined();
    run(kernel.load(greeter("next", "ok")));
    expect(ids(kernel)).toEqual(["next.ok"]);
  });
});

describe("services and injection", () => {
  test("a plugin waits for what it injects, and runs once it is provided", () => {
    const kernel = makeKernel({ host: "registry" });
    run(kernel.load(counterUser));
    expect(statusOf(kernel, "user")).toBe("pending");
    expect(kernel.plugins().find((p) => p.name === "user")?.missing).toEqual(["test.counter"]);
    expect(ids(kernel)).toEqual([]);

    run(kernel.load(counterProvider));
    expect(statusOf(kernel, "user")).toBe("active");
    expect(ids(kernel)).toEqual(["user.count"]);
  });

  test("losing a provider sends dependents back to pending; its return brings them back", () => {
    const kernel = makeKernel({ host: "registry" });
    const provider = run(kernel.load(counterProvider));
    run(kernel.load(counterUser));
    expect(ids(kernel)).toEqual(["user.count"]);

    run(provider.unload);
    expect(statusOf(kernel, "user")).toBe("pending");
    expect(ids(kernel)).toEqual([]);

    run(kernel.load(counterProvider));
    expect(statusOf(kernel, "user")).toBe("active");
    expect(kernel.lookup(Greetings, "user.count")?.value).toBe("1");
  });

  test("one provider per service", () => {
    const kernel = makeKernel({ host: "registry" });
    run(kernel.load(counterProvider));
    const second = definePlugin({ ...counterProvider, name: "counter2" });
    expect(failure(kernel.load(second))?.reason).toBe("service-conflict");
  });

  test("get of a service not declared in inject is refused", () => {
    const kernel = makeKernel({ host: "registry" });
    run(kernel.load(counterProvider));
    const sneaky = definePlugin({
      name: "sneaky",
      apply: (ctx) => Effect.asVoid(ctx.get(Counter)),
    });
    expect(failure(kernel.load(sneaky))?.reason).toBe("not-injected");
  });

  test("two different keys with one name are a conflict, not an alias", () => {
    const kernel = makeKernel({ host: "registry" });
    run(kernel.load(counterProvider));
    const Impostor = Service<{ readonly next: () => number }>()("test.counter");
    const impostor = definePlugin({
      name: "impostor",
      apply: (ctx) => ctx.provide(Impostor, { next: () => 0 }),
    });
    expect(failure(kernel.load(impostor))?.reason).toBe("key-mismatch");
    expect(kernel.service(Impostor)).toBeUndefined();
  });
});

describe("composition", () => {
  test("children share the parent's namespace and unload with it", () => {
    const kernel = makeKernel({ host: "registry" });
    const parent = definePlugin({
      name: "canvas",
      namespace: "ext.canvas",
      apply: Effect.fnUntraced(function* (ctx) {
        yield* ctx.plugin(greeter("ui", "surface"));
        yield* ctx.plugin(
          definePlugin({
            name: "store",
            apply: (child) => child.contribute(Greetings, { id: "tx", value: "" }),
          }),
        );
      }),
    });
    const handle = run(kernel.load(parent));
    expect(ids(kernel)).toEqual(["ext.canvas.surface", "ext.canvas.tx"]);
    expect(kernel.plugins().map((p) => [p.name, p.parent])).toEqual([
      ["canvas", null],
      ["canvas/ui", "canvas"],
      ["canvas/store", "canvas"],
    ]);
    run(handle.unload);
    expect(ids(kernel)).toEqual([]);
    expect(kernel.plugins()).toEqual([]);
  });

  test("a plugin's contributions, at every point, are its children's too, and only while loaded", () => {
    const Farewells = Point<string>()("test.farewells", {
      cardinality: "list",
      combine: "all in contribution order",
      kernel: "registry",
      tier: "T0",
    });
    const kernel = makeKernel({ host: "registry" });
    const parent = definePlugin({
      name: "canvas",
      apply: Effect.fnUntraced(function* (ctx) {
        yield* ctx.contribute(Farewells, { id: "bye", aliases: ["ciao"], value: "" });
        yield* ctx.plugin(greeter("ui", "surface"));
      }),
    });
    const handle = run(kernel.load(parent));
    run(kernel.load(greeter("canvasish", "other")));
    expect(kernel.contributionsOf("canvas")).toEqual([
      { point: "test.farewells", id: "canvas.bye", aliases: ["ciao"], owner: "canvas" },
      { point: "test.greetings", id: "canvas.surface", aliases: [], owner: "canvas/ui" },
    ]);
    expect(kernel.contributionsOf("canvas/ui").map((c) => c.id)).toEqual(["canvas.surface"]);
    expect(kernel.contributionsOf("nobody")).toEqual([]);
    run(handle.unload);
    expect(kernel.contributionsOf("canvas")).toEqual([]);
  });
});

describe("a plugin's contributions appear and go as one", () => {
  test("none is visible while its apply runs; all are once it has applied", async () => {
    const kernel = makeKernel({ host: "registry" });
    const seen: string[][] = [];
    const halfway = definePlugin({
      name: "halfway",
      apply: Effect.fnUntraced(function* (ctx) {
        yield* ctx.contribute(Greetings, { id: "first", value: "first" });
        seen.push(kernel.contributions(Greetings).map(({ value }) => value));
        yield* ctx.contribute(Greetings, { id: "second", value: "second" });
      }),
    });
    await Effect.runPromise(kernel.load(halfway));
    expect(seen).toEqual([[]]);
    expect(kernel.contributions(Greetings).map(({ value }) => value)).toEqual(["first", "second"]);
  });

  test("none is visible once it starts to unload, while its finalizers still run", async () => {
    const kernel = makeKernel({ host: "registry" });
    const seen: string[][] = [];
    const going = definePlugin({
      name: "going",
      apply: Effect.fnUntraced(function* (ctx) {
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => seen.push(kernel.contributions(Greetings).map(({ value }) => value))),
        );
        yield* ctx.contribute(Greetings, { id: "a", value: "a" });
        yield* ctx.contribute(Greetings, { id: "b", value: "b" });
      }),
    });
    await Effect.runPromise(kernel.load(going));
    await Effect.runPromise(kernel.unload("going"));
    expect(seen).toEqual([[]]);
  });

  test("a child's contributions wait for the plugin that loaded it", async () => {
    const kernel = makeKernel({ host: "registry" });
    const seen: string[][] = [];
    const parent = definePlugin({
      name: "parent",
      apply: Effect.fnUntraced(function* (ctx) {
        yield* ctx.plugin(greeter("child", "hi"));
        seen.push(kernel.contributions(Greetings).map(({ value }) => value));
      }),
    });
    await Effect.runPromise(kernel.load(parent));
    expect(seen).toEqual([[]]);
    expect(kernel.contributions(Greetings).map(({ value }) => value)).toEqual(["hi"]);
  });
});

describe("organisation: tags and derived dependencies", () => {
  test("dependencies are inject joined to provide, and follow the provider", () => {
    const kernel = makeKernel({ host: "registry" });
    run(kernel.load(counterUser));
    // Injected but unprovided is the plugin's `missing`, not an edge.
    expect(kernel.dependencies()).toEqual([]);

    const provider = run(kernel.load(counterProvider));
    expect(kernel.dependencies()).toEqual([
      { from: "user", to: "counter", kind: "service", name: "test.counter" },
    ]);
    expect(kernel.plugins().find((p) => p.name === "counter")?.provides).toEqual(["test.counter"]);

    run(provider.unload);
    expect(kernel.dependencies()).toEqual([]);
  });

  test("contributing to a point is no dependency on whoever reads it", () => {
    const kernel = makeKernel({ host: "registry" });
    run(kernel.load(greeter("a", "hi")));
    run(kernel.load(greeter("b", "yo")));
    expect(kernel.dependencies()).toEqual([]);
  });

  test("tags are reported as given, a child's defaulting to its parent's, and change nothing", () => {
    const kernel = makeKernel({ host: "registry" });
    const parent = definePlugin({
      name: "parent",
      tags: ["core"],
      apply: (ctx) =>
        Effect.asVoid(
          Effect.all([
            ctx.plugin(greeter("inherits", "x")),
            ctx.plugin({ ...greeter("own", "y"), tags: ["lab"] }),
          ]),
        ),
    });
    run(kernel.load(parent));
    run(kernel.load(greeter("untagged", "z")));
    const tagsOf = (name: string) => kernel.plugins().find((p) => p.name === name)?.tags;
    expect(tagsOf("parent")).toEqual(["core"]);
    expect(tagsOf("parent/inherits")).toEqual(["core"]);
    expect(tagsOf("parent/own")).toEqual(["lab"]);
    expect(tagsOf("untagged")).toEqual([]);
    expect(ids(kernel)).toEqual(["parent.x", "parent.y", "untagged.z"]);
  });
});

describe("point specifications", () => {
  test("rejects the wrong host atomically", () => {
    const point = Point<string>()("page.only", {
      cardinality: "list",
      combine: "all",
      kernel: "page",
      tier: "T3",
    });
    const kernel = makeKernel({ host: "registry" });
    const result = Effect.runSyncExit(
      kernel.load(
        definePlugin({
          name: "wrong",
          apply: (ctx) => ctx.contribute(point, { id: "one", value: "one" }).pipe(Effect.asVoid),
        }),
      ),
    );
    expect(Exit.isFailure(result)).toBe(true);
    expect(kernel.plugins()[0]?.error?.reason).toBe("wrong-kernel");
    expect(kernel.points()).toEqual([]);
  });

  test.each(["single", "keyed"] as const)(
    "%s conflicts and releases its cell on unload",
    (cardinality) => {
      const point = Point<{ scene: string }>()("test.cells", {
        cardinality,
        combine: "lookup",
        kernel: "registry",
        tier: "T0",
        ...(cardinality === "keyed" ? { keyBy: "scene" } : {}),
      });
      const kernel = makeKernel({ host: "registry" });
      const plugin = (name: string) =>
        definePlugin({
          name,
          apply: (ctx) =>
            ctx.contribute(point, { id: "cell", value: { scene: "shared" } }).pipe(Effect.asVoid),
        });
      run(kernel.load(plugin("first")));
      expect(Exit.isFailure(Effect.runSyncExit(kernel.load(plugin("second"))))).toBe(true);
      expect(kernel.plugins()[1]?.error?.reason).toBe("contribution-conflict");
      run(kernel.unload("first"));
      run(kernel.load(plugin("third")));
      expect(kernel.contributions(point).map((item) => item.owner)).toEqual(["third"]);
    },
  );
});

test("an old point key without a spec is refused clearly", () => {
  const kernel = makeKernel({ host: "registry" });
  // @ts-expect-error old extension code can call the runtime without the required spec
  const point = Point<string>()("legacy.point");
  Effect.runSyncExit(
    kernel.load(
      definePlugin({
        name: "legacy",
        apply: (ctx) => ctx.contribute(point, { id: "one", value: "one" }).pipe(Effect.asVoid),
      }),
    ),
  );
  expect(kernel.plugins()[0]?.error?.reason).toBe("invalid-point");
});
