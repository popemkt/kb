/** `kb query`, `run`, `search`, `backlinks` and `children`: reading the graph. */
import type { Command } from "commander";
import { Predicate } from "effect";
import { inTrashOf } from "@kb/model";
import { graphQueryDef, graphSearchDef, nodeGetDef } from "@kb/operations";
import { kbAction, outputLines, runPlanEffect } from "../command.ts";
import { asObject, asString, formatOutput } from "../format.ts";
import { inTrashLines } from "../in-trash.ts";
import { mapBacklinks, mapChildren, mapQuery, mapRun, mapSearch } from "../map.ts";

/** A node and its direct children, a line each. */
function childrenLines(got: unknown): string[] {
  const node = asObject(got);
  const children = Array.isArray(node?.children) ? node.children.filter(Predicate.isObject) : [];
  return [
    `${asString(node?.text)}  [${asString(node?.id, "?")}]`,
    ...children.map((child) =>
      child.missing === true
        ? `  - [${asString(child.id)}] (missing)`
        : `  - ${asString(child.text)}  [${asString(child.id, "?")}]`,
    ),
    ...(children.length === 0 ? ["  (no children)"] : []),
  ];
}

/** How many of the nodes an answer's rows name are in Trash, said beside the rows, which stay as the query found them. */
function trashedNote({ trashed = [] }: { trashed?: readonly string[] | undefined }): string[] {
  const verb = trashed.length === 1 ? "is" : "are";
  return trashed.length === 0 ? [] : [`${trashed.length} of these ${verb} in Trash`];
}

export function readCommands(program: Command): void {
  program
    .command("query")
    .description("Run a raw EDN datalog query")
    .argument("<edn>", "EDN query string")
    .action(
      kbAction((ctx, globals, [edn]: [string]) =>
        runPlanEffect(
          ctx,
          mapQuery({ query: edn }),
          globals,
          undefined,
          outputLines(graphQueryDef, trashedNote),
        ),
      ),
    );

  program
    .command("run")
    .description("Execute a saved query from .kb/queries/<name>.edn")
    .argument("<name>", "saved query name (without .edn)")
    .action(
      kbAction((ctx, globals, [name]: [string]) => runPlanEffect(ctx, mapRun(name), globals)),
    );

  program
    .command("search")
    .description("Search node text and titles (case-insensitive substring)")
    .argument("<text>", "search text")
    .option("--trashed", "also find what is in Trash, and say how it is there", false)
    .action(
      kbAction((ctx, globals, [text, opts]: [string, { trashed: boolean }]) =>
        runPlanEffect(
          ctx,
          mapSearch(text, opts),
          globals,
          outputLines(graphSearchDef, ({ rows }) => {
            const said = rows.map(([id, title]) => [
              id,
              title,
              ...inTrashLines(ctx, id, inTrashOf(ctx.index.stored, id)),
            ]);
            return [formatOutput(graphSearchDef.id, { rows: said })];
          }),
        ),
      ),
    );

  program
    .command("backlinks")
    .description("Nodes that mention <id>")
    .argument("<id>", "node id")
    .action(
      kbAction((ctx, globals, [id]: [string]) => runPlanEffect(ctx, mapBacklinks(id), globals)),
    );

  program
    .command("children")
    .description("Direct children of a node")
    .argument("<id>", "node id")
    .action(
      kbAction((ctx, globals, [id]: [string]) =>
        runPlanEffect(
          ctx,
          mapChildren(id),
          globals,
          outputLines(nodeGetDef, (out) => [
            ...childrenLines(out.node),
            ...inTrashLines(ctx, id, out.inTrash),
          ]),
        ),
      ),
    );
}
