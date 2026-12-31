import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeTrustedExtension } from "@kb/test-kit";
import { openKb } from "../src/session.ts";
import { invoke } from "../src/invoke.ts";

const set = (field: string, v: string) => ({ field, value: { t: "str", v } });
test("all readers share the window, identity, live targets and bounded projection", async () => {
  const root = await mkdtemp(join(tmpdir(), "kb-notices-"));
  try {
    await writeTrustedExtension(
      root,
      "news.ts",
      `
 import {defineExtension,definePlugin,Effect,NotificationPoint} from "kb-ext-sdk";
 export const declaration=defineExtension({name:"news",label:"News"});
 export default definePlugin({name:"news",namespace:"ext.news",apply:Effect.fn("news")(function*(ctx){
 yield* ctx.contribute(NotificationPoint,{id:"broken",value:()=>{throw Error("oops")}});
 yield* ctx.contribute(NotificationPoint,{id:"updates",value:nodes=>Array.from(nodes.values()).filter(n=>n.text==="Dentist").flatMap(n=>Array.from({length:150},(_,i)=>({key:String(i),node:n.id,title:"News",at:1800000000000+i,extra:"private"})))});
 })});`,
    );
    const ctx = await openKb(root);
    async function call(id: string, input: Record<string, unknown>) {
      const reply = await invoke(ctx, { id, input, approved: true });
      if (reply.status !== "succeeded") throw new Error(JSON.stringify(reply));
      return reply.output as {
        id: string;
        items: { id: string; at: number; title: string; node: string }[];
      };
    }
    await call("node.update", {
      id: "sys.extension.routines",
      setProps: [{ field: "sys.f.extension.enabled", value: { t: "bool", v: true } }],
    });
    const { id } = await call("node.add", {
      text: "Dentist",
      parent: null,
      tags: ["sys.tag.routine"],
      props: [
        set("sys.f.routines.starts", "2027-01-15"),
        set("sys.f.routines.at", "15:10"),
        set("sys.f.routines.timezone", "Asia/Ho_Chi_Minh"),
        set("sys.f.remindAt", "2027-01-15T08:00:00Z"),
      ],
    });
    const at = 1800000000000;
    const read = async (from: number, to: number) =>
      (await call("notifications.upcoming", { from, to })).items;
    const items = await read(at, at + 1);
    expect(items.map((x) => x.title).toSorted()).toEqual(["Dentist", "Dentist", "News"]);
    expect(new Set(items.map((x) => x.id)).size).toBe(3);
    for (const item of items)
      expect(item).toEqual({ title: item.title, node: id, id: expect.any(String), at });
    expect(await read(at - 1, at + 1)).toEqual(items);
    expect(await read(at - 1, at)).toEqual([]);
    expect(await read(at, at + 1000)).toHaveLength(128);
    expect(
      (await invoke(ctx, { id: "notifications.upcoming", input: { from: 0, to: 604800001 } }))
        .status,
    ).toBe("failed");
    await call("node.delete", { id });
    expect(await read(at, at + 1)).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
