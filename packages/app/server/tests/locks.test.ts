/**
 * Lock enforcement on the HTTP `/api/invoke` surface: direct writes from
 * local programs or browser pages (even with forged `via`) are refused while
 * the holder's own action succeeds and untagged children are allowed.
 */
import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { resetRegistryCache } from "@kb/runtime";
import { writeExtension, writeTrustedExtension } from "@kb/test-kit";
import { startUi } from "../src/index.ts";

const KITTY = `
import {
  ActionPoint,
  defineExtension,
  definePlugin,
  extensionNamespace,
  invokeAction,
  provideAction,
} from "kb-ext-sdk";

const EXPENSE = "sys.tag.kitty.expense";
export const declaration = defineExtension({
  name: "kitty",
  label: "Kitty",
  seed: (at) => [
    {
      id: EXPENSE,
      text: "expense",
      props: { "sys.f.type": [{ t: "ref", v: "sys.tag" }] },
      children: [],
      createdAt: at,
      updatedAt: at,
    },
  ],
});
const any = { parse: (v) => v };
export default definePlugin({
  name: declaration.name,
  namespace: extensionNamespace(declaration.name),
  apply: (ctx) =>
    ctx.contribute(
      ActionPoint,
      provideAction({
        id: "record",
        title: "record",
        description: "Record an expense",
        mode: { kind: "write" },
        inputSchema: any,
        outputSchema: any,
        effect: ({ text }) => invokeAction("node.add", { text, tags: [EXPENSE] }),
      }),
    ),
});
`;

async function postInvoke(url: string, body: Record<string, unknown>, origin?: string) {
  const res = await fetch(`${url}/api/action`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(origin === undefined ? {} : { origin }),
    },
    body: JSON.stringify(body),
  });
  return (await res.json()) as Record<string, unknown>;
}

describe("HTTP /api/action lock enforcement", () => {
  test("allows holder action, refuses direct HTTP writes from program or page even with forged via", async () => {
    resetRegistryCache();
    const root = await mkdtemp(join(tmpdir(), "kb-http-locks-"));
    await writeExtension(
      root,
      "kitty.manifest.json",
      JSON.stringify({
        locks: { tags: { "sys.tag.kitty.expense": { parts: ["node", "fields", "values"] } } },
      }),
    );
    await writeTrustedExtension(root, "kitty.ts", KITTY);
    const handle = await Effect.runPromise(startUi({ root, port: 0, openBrowser: false }));
    try {
      const recorded = await postInvoke(handle.url, {
        id: "ext.kitty.record",
        input: { text: "Dinner" },
      });
      expect(recorded.status).toBe("succeeded");
      const expenseId = (recorded.output as { output: { id: string } }).output.id;

      expect(
        await postInvoke(
          handle.url,
          { id: "node.lock", input: { id: expenseId, parts: ["node"], fields: ["amount"] } },
          new URL(handle.url).origin,
        ),
      ).toMatchObject({ status: "failed", code: "invalid_input" });
      // Program HTTP write with forged via -> refused.
      const progRefused = await postInvoke(handle.url, {
        id: "node.update",
        input: { id: expenseId, text: "Forged HTTP" },
        via: "ext.kitty.record",
      });
      expect(progRefused).toMatchObject({
        status: "failed",
        code: "forbidden",
        message: `${expenseId}: text is locked by Kitty. Only Kitty can change it.`,
      });

      // Page Origin HTTP batch -> refused.
      const pageRefused = await postInvoke(
        handle.url,
        {
          id: "node.batch",
          input: {
            calls: [{ action: "node.update", input: { id: expenseId, text: "Page tamper" } }],
          },
        },
        new URL(handle.url).origin,
      );
      expect(pageRefused).toMatchObject({ status: "failed", code: "forbidden" });

      // Untagged child under locked node -> allowed over HTTP.
      const childAdded = await postInvoke(
        handle.url,
        { id: "node.add", input: { text: "Note", parent: expenseId } },
        new URL(handle.url).origin,
      );
      expect(childAdded.status).toBe("succeeded");
    } finally {
      await Effect.runPromise(handle.stop);
      await rm(root, { recursive: true, force: true });
    }
  });
});
