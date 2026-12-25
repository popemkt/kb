import { describe, expect, test, afterEach } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Result, Schema } from "effect";
import { FileSystem } from "effect/FileSystem";
import { runWithKb, kbRuntimeLayer } from "../src/layers.ts";
import { openKbEffect } from "../src/open.ts";
import { openKb, reload } from "../src/session.ts";
import { KbCtx, KbStore, onWire } from "@kb/contracts";
import { JsonlStore } from "@kb/store-jsonl";
import { bunFileSystemLayer } from "../src/platform.ts";
import {
  DomainError,
  domainError,
  isDomainError,
  ActionSchemaError,
  isActionSchema,
  isStandardSchemaV1,
  parseBySchema,
  schemaToJsonSchema,
} from "@kb/model";
import { DocsError, mapRenderErr } from "@kb/operations";
import { IN_PROCESS_WIRE, invoke } from "../src/invoke.ts";
import { invokeEffect, invokeReceiptEffect } from "../src/registry.ts";
import { persist } from "@kb/test-kit";
import { z } from "zod";

/** The `at` a test commit records; the tail wants one and none of these assert on it. */
const TX_AT = "2026-01-01T00:00:00.000Z";

async function tempRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), "kb-effect-"));
}

describe("Effect services + layers", () => {
  let root: string;
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  test("openKbEffect seeds system nodes", async () => {
    root = await tempRoot();
    const ctx = await Effect.runPromise(
      openKbEffect(root).pipe(Effect.provide(bunFileSystemLayer)),
    );
    expect(ctx.nodes.some((n) => n.id === "sys.tag")).toBe(true);
    expect(ctx.store).toBeTruthy();
  });

  test("runWithKb provides KbCtx, KbStore, and Bun FileSystem", async () => {
    root = await tempRoot();
    const ctx = await openKb(root);
    const result = await runWithKb(
      ctx,
      Effect.gen(function* () {
        const live = yield* KbCtx;
        const store = yield* KbStore;
        const fs = yield* FileSystem;
        const exists = yield* fs.exists(join(live.root, ".kb", "nodes.jsonl"));
        return {
          root: live.root,
          exists,
          sameStore: store === live.store,
        };
      }),
    );
    expect(result.root).toBe(root);
    expect(result.exists).toBe(true);
    expect(result.sameStore).toBe(true);
  });

  test("reload/persist consume provided KbStore layer", async () => {
    root = await tempRoot();
    const ctx = await openKb(root);
    const before = ctx.nodes.length;
    await persist(ctx, {
      upserts: [
        {
          id: "n.effect-store",
          text: "via KbStore",
          props: {},
          children: [],
          createdAt: new Date(0).toISOString(),
          updatedAt: new Date(0).toISOString(),
        },
      ],
      deletes: [],
    });
    expect(ctx.nodes.some((n) => n.id === "n.effect-store")).toBe(true);
    expect(ctx.nodes.length).toBe(before + 1);

    // Write behind the session's back, then reload through the KbStore port.
    const external = new JsonlStore(root);
    await Effect.runPromise(
      external.commitEffect(
        {
          upserts: [
            {
              id: "n.external",
              text: "written by someone else",
              props: {},
              children: [],
              createdAt: new Date(0).toISOString(),
              updatedAt: new Date(0).toISOString(),
            },
          ],
          deletes: [],
        },
        { at: TX_AT },
      ),
    );
    await reload(ctx);
    expect(ctx.nodes.some((n) => n.id === "n.effect-store")).toBe(true);
    expect(ctx.nodes.some((n) => n.id === "n.external")).toBe(true);
  });

  test("DomainError maps to typed invoke receipts", async () => {
    root = await tempRoot();
    const ctx = await openKb(root);
    const err = domainError("not_found", "missing node", { id: "n.x" });
    expect(isDomainError(err)).toBe(true);
    expect(err).toBeInstanceOf(DomainError);

    const receipt = await Effect.runPromise(
      invokeEffect(
        ctx,
        onWire(IN_PROCESS_WIRE, { id: "node.get", input: { id: "n.missing" } }),
      ).pipe(
        Effect.catch((e) =>
          Effect.succeed({
            status: "failed" as const,
            id: "node.get",
            code: isDomainError(e) ? e.code : "internal",
            message: e instanceof Error ? e.message : String(e),
          }),
        ),
        Effect.provide(kbRuntimeLayer(ctx)),
      ),
    );
    // Prefer the public Promise boundary for exact receipt shape.
    const publicReceipt = await invoke(ctx, {
      id: "node.get",
      input: { id: "n.missing" },
    });
    expect(publicReceipt.status).toBe("failed");
    if (publicReceipt.status === "failed") {
      expect(publicReceipt.code).toBe("not_found");
      expect(publicReceipt.message).toContain("n.missing");
    }
    expect(receipt.status).toBe("failed");
  });

  test("invokeReceiptEffect matches invoke Promise boundary", async () => {
    root = await tempRoot();
    const ctx = await openKb(root);
    const viaEffect = await Effect.runPromise(
      invokeReceiptEffect(
        ctx,
        onWire(IN_PROCESS_WIRE, {
          id: "node.get",
          input: { id: "n.missing" },
        }),
      ).pipe(Effect.provide(kbRuntimeLayer(ctx))),
    );
    const viaPromise = await invoke(ctx, {
      id: "node.get",
      input: { id: "n.missing" },
    });
    expect(viaEffect).toEqual(viaPromise);
    expect(viaEffect.status).toBe("failed");
    if (viaEffect.status === "failed") {
      expect(viaEffect.code).toBe("not_found");
    }

    const addEffect = await Effect.runPromise(
      invokeReceiptEffect(
        ctx,
        onWire(IN_PROCESS_WIRE, {
          id: "node.add",
          input: { text: "receipt-ok" },
        }),
      ).pipe(Effect.provide(kbRuntimeLayer(ctx))),
    );
    expect(addEffect.status).toBe("succeeded");
  });
});

describe("render DomainError path", () => {
  test("mapRenderErr keeps DomainError via runtime instanceof", () => {
    const domain = domainError("internal", "render boom", { where: "test" });
    expect(mapRenderErr(domain)).toBe(domain);
    expect(mapRenderErr(domain)).toBeInstanceOf(DomainError);

    const docs = new DocsError("not_found", "missing view", { viewName: "x" });
    expect(mapRenderErr(docs)).toBe(docs);

    const mapped = mapRenderErr(new Error("unexpected"));
    expect(mapped).toBeInstanceOf(DomainError);
    expect(mapped.code).toBe("internal");
    expect(mapped.message).toBe("unexpected");
  });

  test("render.view unknown view stays DocsError not ReferenceError", async () => {
    const root = await tempRoot();
    try {
      const ctx = await openKb(root);
      const receipt = await invoke(ctx, {
        id: "render.view",
        input: { name: "no-such-view", format: "html" },
      });
      expect(receipt.status).toBe("failed");
      if (receipt.status === "failed") {
        expect(receipt.code).toBe("not_found");
        expect(receipt.message).toContain("no-such-view");
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("ActionSchemaError override", () => {
  test("name override is ActionSchemaError", () => {
    const err = new ActionSchemaError("bad", [{ message: "bad" }]);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("ActionSchemaError");
  });
});

/** A schema library's converter for a schema it has no JSON Schema for. */
const refuses = () => {
  throw new Error("no JSON Schema for this");
};

describe("Standard Schema v1 seam", () => {
  test("zod schemas satisfy Standard Schema v1 and parseBySchema", async () => {
    const schema = z.object({ name: z.string() });
    expect(isStandardSchemaV1(schema)).toBe(true);
    expect(isActionSchema(schema)).toBe(true);
    const value = await Effect.runPromise(parseBySchema(schema, { name: "kb" }));
    expect(value).toEqual({ name: "kb" });
    expect(schemaToJsonSchema(schema, "input")).toMatchObject({ type: "object" });
  });

  test("Standard JSON Schema converters publish the same codec's input and output", async () => {
    const schema = Schema.toStandardSchemaV1(
      Schema.toStandardJSONSchemaV1(Schema.NumberFromString.check(Schema.isFinite())),
    );
    expect(schemaToJsonSchema(schema, "input")).toMatchObject({ type: "string" });
    expect(schemaToJsonSchema(schema, "output")).toMatchObject({ type: "number" });
    expect(await Effect.runPromise(parseBySchema(schema, "42"))).toBe(42);
  });

  test("a defaulted field is optional to send and present in what comes out", () => {
    const schema = z.object({ name: z.string(), format: z.enum(["html", "md"]).default("html") });
    expect(schemaToJsonSchema(schema, "input")).toMatchObject({ required: ["name"] });
    expect(schemaToJsonSchema(schema, "output")).toMatchObject({ required: ["name", "format"] });
  });

  test("a schema JSON Schema cannot say whole is published as far as it can", () => {
    const schema = z.object({
      name: z.string(),
      due: z.date(),
      long: z.string().transform(Boolean),
    });
    expect(schemaToJsonSchema(schema, "output")).toMatchObject({
      type: "object",
      properties: { name: { type: "string" }, due: {}, long: {} },
      required: ["name", "due", "long"],
    });
    const converted = {
      "~standard": {
        ...schema["~standard"],
        vendor: "test",
        jsonSchema: { input: refuses, output: refuses },
      },
    };
    expect(schemaToJsonSchema(converted, "input")).toEqual({ type: "object" });
  });

  test("pure Standard Schema v1 (no zod) is accepted", async () => {
    const schema = {
      "~standard": {
        version: 1 as const,
        vendor: "test",
        validate: (input: unknown) => {
          if (
            typeof input === "object" &&
            input !== null &&
            typeof (input as { n?: unknown }).n === "number"
          ) {
            return { value: input };
          }
          return { issues: [{ message: "expected { n: number }" }] };
        },
      },
    };
    expect(isActionSchema(schema)).toBe(true);
    expect(await Effect.runPromise(parseBySchema(schema, { n: 1 }))).toEqual({ n: 1 });
    await expect(Effect.runPromise(parseBySchema(schema, { n: "x" }))).rejects.toThrow(/expected/);
    // Non-zod vendors emit a permissive JSON Schema for manifests.
    expect(schemaToJsonSchema(schema, "input")).toEqual({ type: "object" });
  });

  test("Effect Standard Schema values use the same action contract", async () => {
    const schema = Schema.toStandardSchemaV1(Schema.String);
    expect(await Effect.runPromise(parseBySchema(schema, "kb"))).toBe("kb");
    const failure = await Effect.runPromise(Effect.result(parseBySchema(schema, 1)));
    expect(Result.isFailure(failure)).toBe(true);
    if (Result.isFailure(failure)) expect(failure.failure).toBeInstanceOf(ActionSchemaError);
  });

  test("a Standard Schema failure remains a failure without issue details", async () => {
    const schema = {
      "~standard": {
        version: 1 as const,
        vendor: "test",
        validate: () => ({ issues: [] }),
      },
    };
    const failure = await Effect.runPromise(Effect.result(parseBySchema(schema, "kb")));
    expect(Result.isFailure(failure)).toBe(true);
    if (Result.isFailure(failure)) expect(failure.failure).toBeInstanceOf(ActionSchemaError);
  });

  test("parse-only (legacy) schemas still work", async () => {
    const schema = {
      parse: (input: unknown) => {
        if (typeof input !== "string") throw new Error("need string");
        return input.toUpperCase();
      },
    };
    expect(isActionSchema(schema)).toBe(true);
    expect(await Effect.runPromise(parseBySchema(schema, "hi"))).toBe("HI");
  });
});
