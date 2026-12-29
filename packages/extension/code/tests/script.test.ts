/**
 * A script is a node: its code and grant in the code view's fields, named
 * on the node it runs for by `sys.f.scripts`.
 */
import { describe, expect, test } from "bun:test";
import { SYSTEM_IDS, canonicalJson, type KbNode } from "@kb/model";
import { CODE_IDS, DEFAULT_GRANT, scriptOf, scriptsNamedBy } from "@kb/code";

const str = (v: string) => [{ t: "str" as const, v }];
/** Tagged `#script`, as every script is. */
const TAGGED = { [SYSTEM_IDS.typeField]: [{ t: "ref" as const, v: CODE_IDS.scriptTag }] };

/** A node read as a script, in a graph that holds only it, with `trashed` in Trash. */
const scriptOfNode = (node: Read & { id: string }, trashed: readonly string[] = []) =>
  scriptOf(node.id, {
    getNode: (id) => (id === node.id ? node : undefined),
    trashed: new Set(trashed),
  });

/** What a script is read from of a node. */
type Read = Pick<KbNode, "text" | "props">;
/** A node that names the scripts `ids`. */
const names = (...ids: string[]): Read => ({
  text: "",
  props: { [CODE_IDS.scriptsField]: ids.map((v) => ({ t: "ref", v })) },
});

describe("scripts", () => {
  test("a node names its scripts in order, those kb can run", () => {
    const script = { text: "", props: { ...TAGGED, [CODE_IDS.codeField]: str("x()") } };
    const nodes = new Map<string, Read>([
      ["s1", script],
      ["s2", script],
      ["binned", script],
      ["one", names("s2", "binned", "gone", "s1")],
      ["two", names("s1")],
      ["none", { text: "", props: {} }],
    ]);
    const named = scriptsNamedBy(["one", "none", "two"], {
      getNode: (id) => nodes.get(id),
      trashed: new Set(["binned"]),
    });
    expect(named.map(({ subject, script: { id } }) => [subject, id])).toEqual([
      ["one", "s2"],
      ["one", "s1"],
      ["two", "s1"],
    ]);
  });

  test("a script runs its code as stored, under its grant or the default", () => {
    const grant = { reads: "subject" as const, actions: ["ext.canvas.place"] };
    const code = "  kb.on('canvas.page', () => {});\n";
    expect(
      scriptOfNode({
        id: "s",
        text: "Badges",
        props: {
          ...TAGGED,
          [CODE_IDS.codeField]: str(code),
          [CODE_IDS.codeGrantField]: str(canonicalJson(grant)),
        },
      }),
    ).toEqual({ id: "s", label: "Badges", code, grant });
    expect(
      scriptOfNode({ id: "s", text: "", props: { ...TAGGED, [CODE_IDS.codeField]: str("x()") } }),
    ).toEqual({
      id: "s",
      label: "s",
      code: "x()",
      grant: DEFAULT_GRANT,
    });
  });

  test("a script in Trash is no script", () => {
    const node = { id: "s", text: "", props: { ...TAGGED, [CODE_IDS.codeField]: str("x()") } };
    expect(scriptOfNode(node)).not.toBeNull();
    expect(scriptOfNode(node, ["s"])).toBeNull();
  });

  test("a node not tagged #script, with no code, or with a grant that is none, is no script", () => {
    expect(
      scriptOfNode({ id: "s", text: "", props: { [CODE_IDS.codeField]: str("x()") } }),
    ).toBeNull();
    expect(scriptOfNode({ id: "s", text: "", props: TAGGED })).toBeNull();
    expect(
      scriptOfNode({
        id: "s",
        text: "",
        props: {
          ...TAGGED,
          [CODE_IDS.codeField]: str("x()"),
          [CODE_IDS.codeGrantField]: str('{"reads":"all"}'),
        },
      }),
    ).toBeNull();
  });
});
