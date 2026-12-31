/**
 * The CLI imports bundled families only here. A build without plugins
 * leaves out their commands and examples together with the hosted entries.
 * Only `kb ui` loads the agent adapters and calendar integrations.
 */
import { Effect } from "effect";
import {
  lockAdoptDef,
  lockAdoptPreviewDef,
  lockReleaseDef,
  lockReleasePreviewDef,
} from "@kb/locks";
import type { AccountConfig, CalendarBinding, SyncError } from "@kb/routines";
import type { AgentAdapter } from "@kb/agent";
import { familyOn, type ExtensionEntry } from "@kb/contracts";
import {
  bunFileSystemLayer,
  childProcessEnv,
  processSecrets,
  resolveRootEffect,
  storeSnapshot,
} from "@kb/runtime";
import type { Command } from "commander";
import { kbAction, runPlanEffect } from "./command.ts";
import { ontologiesExtension, LIST_ONTOLOGIES_QUERY, ONTOLOGY_IDS } from "@kb/ontologies";
import type { KbNode } from "@kb/model";
import { mapShown, type PlannedAction } from "./map.ts";
import type { EXAMPLE_IDS } from "./example.ts";

export const lockLifecycle = {
  release: { preview: lockReleasePreviewDef, action: lockReleaseDef },
  adopt: { preview: lockAdoptPreviewDef, action: lockAdoptDef },
};

/** Resolve one ontology's membership, optionally with provenance. */
function mapOntologyMembers(opts: { id: string; reasons?: boolean }): PlannedAction {
  return {
    id: "ontology.members",
    input: {
      id: opts.id,
      ...(opts.reasons === true ? { reasons: true } : {}),
    },
  };
}

export function exampleOntologies(
  ids: typeof EXAMPLE_IDS,
  mk: (id: string, text: string, props: KbNode["props"]) => KbNode,
  typed: (tag: string) => KbNode["props"],
): KbNode[] {
  return [
    /*
     * Two ontologies, because inheritance and veto are the parts worth seeing.
     * Work draws its members from two supertags plus one explicit pin; Active
     * inherits all of that and then vetoes one member. `exclude` is absolute —
     * it beats tag-, query-, extends- and closure-derived membership.
     */
    mk(ids.ontoWork, "Work", {
      ...typed(ONTOLOGY_IDS.ontologyTag),
      [ONTOLOGY_IDS.ontoIncludeField]: [
        { t: "ref", v: ids.taskTag },
        { t: "ref", v: ids.personTag },
      ],
      [ONTOLOGY_IDS.ontoMemberField]: [{ t: "ref", v: ids.note }],
    }),
    mk(ids.ontoActive, "Active work", {
      ...typed(ONTOLOGY_IDS.ontologyTag),
      [ONTOLOGY_IDS.ontoExtendsField]: [{ t: "ref", v: ids.ontoWork }],
      [ONTOLOGY_IDS.ontoExcludeField]: [{ t: "ref", v: ids.task3 }],
    }),
  ];
}

/** Help reads only the raw switch. Without a store it lists the commands supplied by this build. */
export function ontologyCommands(root?: string) {
  return Effect.runPromise(
    Effect.gen(function* () {
      const nodes = yield* storeSnapshot(yield* resolveRootEffect({ root }));
      return familyOn(
        ontologiesExtension,
        (id) => nodes.find((node) => node.id === id),
        () => {},
      );
    }).pipe(
      Effect.provide(bunFileSystemLayer),
      Effect.orElseSucceed(() => true),
    ),
  ).then((on) => (on ? declareOntology : null));
}

function declareOntology(program: Command): void {
  const ontology = program.command("ontology").description("Ontology operations (#ontology nodes)");
  ontology
    .command("list")
    .description("List #ontology nodes")
    .action(
      kbAction((ctx, globals) => runPlanEffect(ctx, mapShown(LIST_ONTOLOGIES_QUERY), globals)),
    );
  ontology
    .command("members")
    .description("Resolve an ontology's members (tags + pins + query + extends)")
    .argument("<id>", "ontology node id")
    .option("--reasons", "include per-member provenance")
    .action(
      kbAction((ctx, globals, [id, opts]: [string, { reasons?: boolean }]) =>
        runPlanEffect(ctx, mapOntologyMembers({ id, reasons: opts.reasons === true }), globals),
      ),
    );
}

/** The adapter for each of `AGENT_ADAPTERS`, running in `root`; the test holds it to every one. */
export const hostAgentAdapters = Effect.fn("kb.cli.hostAgentAdapters")(function* (
  root: string,
): Effect.fn.Return<readonly AgentAdapter[]> {
  const [{ CLAUDE_VARIABLES, claudeAdapter }, { openAiChatAdapter }] = yield* Effect.promise(() =>
    Promise.all([import("@kb/agent-claude"), import("@kb/agent-openai")]),
  );
  // Claude Code's environment is an agent's, with the person's login it declares it reads.
  const env = childProcessEnv("agent", {}, CLAUDE_VARIABLES);
  return [claudeAdapter({ cwd: root, env }), openAiChatAdapter()];
});

/** gcloud is the person's own tool, run as their shell would, never asked to prompt. */
function gcloud(argv: readonly string[]) {
  const child = Bun.spawn([...argv], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: childProcessEnv("tool", { CLOUDSDK_CORE_DISABLE_PROMPTS: "1" }),
    timeout: 120_000,
  });
  return Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]).then(([stdout, stderr, code]) => ({ code, stdout, stderr }));
}

export const hostExtensions = Effect.fn("kb.cli.hostExtensions")(function* (
  root: string,
  origin = "http://127.0.0.1:4321",
): Effect.fn.Return<readonly ExtensionEntry[]> {
  const { agentExtension, agentPlugin } = yield* Effect.promise(() => import("@kb/agent"));
  const adapters = yield* hostAgentAdapters(root);
  const [
    { routinesEntry },
    {
      authNeeded,
      makeGoogleCalendar,
      makeGoogleTokens,
      beginGoogleConnect,
      validateGoogleClient,
      revokeGoogle,
      gcloudStatus,
      gcloudSetup,
    },
    { parseSecretRef },
  ] = yield* Effect.promise(() =>
    Promise.all([import("@kb/routines-host"), import("@kb/routines-gcal"), import("@kb/model")]),
  );
  const runner = crypto.randomUUID();
  const secrets = processSecrets();
  const sink = (reference: string) => {
    const parsed = parseSecretRef(reference);
    if (parsed === null) throw authNeeded();
    return secrets.sink(parsed);
  };
  const oauth = (account: AccountConfig, trusted: Effect.Effect<boolean, SyncError>) => ({
    account,
    trusted,
    secrets,
    sink,
  });
  const accountOf = (calendar: CalendarBinding) => {
    if (calendar.account === null) throw authNeeded();
    return calendar.account;
  };
  return [
    {
      declaration: agentExtension,
      entry: agentPlugin({ adapters, secrets }),
    },
    routinesEntry({
      origin,
      runner,
      secrets,
      client: (calendar, trusted) =>
        makeGoogleTokens(oauth(accountOf(calendar), trusted)).pipe(
          Effect.map((tokens) => makeGoogleCalendar({ tokens, runner })),
        ),
      setup: {
        validate: (client, redirectUri) => validateGoogleClient(client, redirectUri),
        connect: (account, trusted, redirectUri) =>
          beginGoogleConnect(oauth(account, trusted), redirectUri),
        revoke: (account, trusted) => revokeGoogle(oauth(account, trusted)),
        automation: gcloudStatus(gcloud),
        automate: (project) => gcloudSetup(gcloud, project),
      },
    }),
  ];
});
