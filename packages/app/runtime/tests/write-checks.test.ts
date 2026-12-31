import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { KbStore, type KbContext } from "@kb/contracts";
import { CANVAS_RUN_FIELDS } from "@kb/canvas";
import { DAYS_IDS } from "@kb/days";
import { extensionNodeId, present, SYSTEM_IDS, type KbNode } from "@kb/model";
import { persistEffect } from "@kb/operations";
import { CONTRACT_AT, trustExtension, writeExtension } from "@kb/test-kit";
import { invoke } from "../src/invoke.ts";
import { bunFileSystemLayer } from "../src/platform.ts";
import { resetRegistryCache } from "../src/registry.ts";
import { openKb } from "../src/session.ts";
import { STORE_BACKENDS, createStore, type StoreBackend } from "../src/store-selection.ts";

const roots: string[] = [];
afterEach(async () => {
  resetRegistryCache();
  for (const root of roots.splice(0)) await rm(root, { force: true, recursive: true });
});

async function fresh(backend: StoreBackend) {
  const root = await mkdtemp(join(tmpdir(), "kb-validation-"));
  roots.push(root);
  await Effect.runPromise(createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer)));
  return root;
}

function note(id: string, props: KbNode["props"] = {}): KbNode {
  return { id, text: id, props, children: [], createdAt: CONTRACT_AT, updatedAt: CONTRACT_AT };
}

/** No action, no call, and the system-node rule forced. */
function write(ctx: KbContext, upserts: KbNode[], deletes: string[] = []) {
  return Effect.runPromise(
    persistEffect(ctx, { upserts, deletes }, { systemWrites: "forced" }).pipe(
      Effect.provideService(KbStore, ctx.store),
      Effect.match({ onSuccess: () => null, onFailure: (error) => error }),
    ),
  );
}

for (const backend of STORE_BACKENDS)
  describe(`validation on ${backend}`, () => {
    test("days, canvas and Trash judge direct writes, without another required mark", async () => {
      const ctx = await openKb(await fresh(backend));
      const get = (id: string) => present(ctx.index.getNode(id), id);
      const core = get(extensionNodeId("core"));
      const days = get(DAYS_IDS.family);
      expect(core.props[SYSTEM_IDS.extensionRequiredField]).toBeUndefined();
      const key = { [DAYS_IDS.keyField]: [{ t: "str" as const, v: "2026-12-30" }] };
      const day = note("one", {
        ...key,
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: DAYS_IDS.dayTag }],
      });
      expect(await write(ctx, [day])).toBeNull();
      const revision = ctx.store.txTail.head();
      const rejects = async (node: KbNode, plugin: string, rule: string, code = "forbidden") => {
        expect(await write(ctx, [node])).toMatchObject({
          code,
          details: { decidedBy: { plugin, rule } },
        });
      };
      await rejects({ ...day, id: "two" }, "days/days", "days.unique-key");
      await rejects(
        note("plain", { [DAYS_IDS.keyField]: [{ t: "str", v: "nonsense" }] }),
        "days/days",
        "days.period-key",
      );
      await rejects(
        {
          ...days,
          props: { ...days.props, [DAYS_IDS.dayTagField]: [{ t: "ref", v: DAYS_IDS.weekTag }] },
        },
        "days/days",
        "days.period-tag",
      );
      await rejects(
        note("board", { [CANVAS_RUN_FIELDS.input.field]: [{ t: "ref", v: DAYS_IDS.dayTag }] }),
        "canvas/canvas",
        "canvas.run-fields",
      );
      await rejects(
        {
          ...core,
          props: { ...core.props, [SYSTEM_IDS.trashEnabledField]: [{ t: "bool", v: false }] },
        },
        "core",
        "trash-settings",
        "approval_required",
      );
      expect(ctx.store.txTail.head()).toBe(revision);
      expect(
        (await invoke(ctx, { id: "extension.switch", input: { name: "days", on: false } })).status,
      ).toBe("succeeded");
      expect(await write(ctx, [{ ...day, id: "two" }])).toBeNull();
    });

    for (const fault of ["refuses", "throws"]) {
      test(
        "a check that always " + fault + " explains how to recover when switching it off",
        async () => {
          const root = await fresh(backend);
          const decide =
            fault === "throws"
              ? 'throw new Error("broken")'
              : 'return {code:"forbidden",rule:"all",message:"No changes."}';
          await writeExtension(
            root,
            "stuck.ts",
            `
          export const declaration={name:"stuck",label:"Stuck",graph:{check:{
            kind:"validation",decide(){${decide}}
          }}};
        `,
          );
          const digest = await trustExtension(root, "stuck.ts");
          const ctx = await openKb(root);
          const add = () => invoke(ctx, { id: "node.add", input: { id: "entry", text: "A note" } });
          expect((await add()).status).toBe("failed");
          const result = await invoke(ctx, {
            id: "extension.switch",
            input: { name: "stuck", on: false },
          });
          expect(result.status).toBe("failed");
          if (result.status !== "failed") return;
          expect(result.message).toContain("stop trusting");
          expect(result.message).toContain("stuck");
          expect(ctx.index.getNode("entry")).toBeUndefined();
          const untrust = { id: "sandbox.untrust", input: { digest } };
          expect(result.message).toContain(`kb action-invoke '${JSON.stringify(untrust)}'`);
          expect((await invoke(ctx, untrust)).status).toBe("succeeded");
          expect((await add()).status).toBe("succeeded");
        },
      );
    }

    test("a trusted check follows trust and the store switch, on sealed final values once per attempt", async () => {
      const root = await fresh(backend);
      // Extension modules are cached by trusted digest. Each fixture starts untrusted.
      await writeExtension(root, "sample.ts", SAMPLE.replace("Sample", backend));
      const ctx = await openKb(root);
      const edit = (text: string) => ({ ...present(ctx.index.getNode("entry"), "entry"), text });
      expect(await write(ctx, [note("entry")])).toBeNull();
      expect(await write(ctx, [edit("denied")])).toBeNull();
      await trustExtension(root, "sample.ts");
      const list = () => invoke(ctx, { id: "extension.list", input: {} });
      const check = { family: "sample", kind: "validation" };
      expect(await list()).toMatchObject({
        status: "succeeded",
        output: { checks: expect.arrayContaining([check]) },
      });
      expect(await write(ctx, [edit("once")])).toBeNull();
      const revision = ctx.store.txTail.head();
      expect(await write(ctx, [edit("denied")], ["entry"])).toMatchObject({
        code: "forbidden",
        message: "once to denied",
        details: { decidedBy: { plugin: "sample", rule: "ledger" } },
      });
      for (const text of ["changeBefore", "changeWrite", "changeAfter", "throws", "malformed"]) {
        expect(await write(ctx, [edit(text)])).toMatchObject({
          code: "forbidden",
          details: { family: "sample", rule: "check-failed" },
        });
      }
      expect(ctx.store.txTail.head()).toBe(revision);
      expect(ctx.index.getNode("entry")?.text).toBe("once");
      expect(
        await invoke(ctx, { id: "node.update", input: { id: "entry", text: "denied" } }),
      ).toMatchObject({ status: "failed", message: "once to denied" });
      expect(
        (await invoke(ctx, { id: "extension.switch", input: { name: "sample", on: false } }))
          .status,
      ).toBe("succeeded");
      expect(await list()).toMatchObject({
        status: "succeeded",
        output: { checks: expect.not.arrayContaining([check]) },
      });
      expect(await write(ctx, [edit("denied")])).toBeNull();
    });
  });

const SAMPLE = `
let calls=0;
export const declaration={name:"sample",label:"Sample",graph:{check:{kind:"validation",
  decide({before,writes,after}){
    const entries=writes.filter(w=>w.after?.id==="entry" || w.before?.id==="entry");
    if(!entries.length)return null;
    if(entries.length!==1)throw new Error("two decisions on one node");
    const was=before.get("entry");
    const now=after("entry");
    if(now.text!==entries[0].after.text)throw new Error("different results");
    switch(now.text){
      case "once": if(++calls!==1)throw new Error("asked a second time"); break;
      case "denied": return {code:"forbidden",rule:"ledger",message:was.text+" to "+now.text};
      case "changeBefore": was.props.x=[];break;
      case "changeWrite": entries[0].after.text="wrong";break;
      case "changeAfter": now.children.push("child");break;
      case "throws": throw new Error("bad input");
      case "malformed": return {};
    }
    return null;
  }
}}};
`;
