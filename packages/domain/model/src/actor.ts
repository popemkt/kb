/**
 * Who made a call (DESIGN.md → Action registry): the author every
 * invocation names and every transaction it commits records (`KbTx.actor`),
 * so the vocabulary is core's. Core grants no actor anything by its name;
 * what a policy would decide about one is the governance family's
 * (`@kb/governance`).
 */

import { Schema } from "effect";

/**
 * Who made a call, as the surface it arrived on says (`onWire`). `human` is
 * a person's own gesture in the UI, `agent` is a model acting for one (the
 * sidebar agent, MCP, WebMCP) or a local program, `cli` is the command line,
 * which a person and an agent both use, and `script` is code running in the
 * sandbox (a code view), whoever wrote it: its calls are held to its run's
 * grant (DESIGN.md → Sandbox). A reaction records its listener id with its kind.
 */
export const AGENT_ACTOR = "agent";
export const ACTORS = ["human", AGENT_ACTOR, "cli", "script", "reaction"] as const;
export type ActorKind = (typeof ACTORS)[number];

export const ActorSchema = Schema.Union([
  Schema.Literals(ACTORS.filter((kind) => kind !== "reaction")),
  Schema.Struct({ kind: Schema.Literal("reaction"), id: Schema.NonEmptyString }),
]);
export type Actor = typeof ActorSchema.Type;

/** The policy option for an actor; a reaction additionally records which listener made it. */
export function actorKind(actor: Actor): ActorKind {
  return typeof actor === "string" ? actor : actor.kind;
}

/**
 * Who a person is, as a transaction records them (`KbTx.person`): the
 * stable, provider-qualified id an identity provider named them by
 * (`tailscale:ana@example.com`), and the name they went by when they made
 * the call. The id is identity, the name a label (`Person` in
 * `@kb/contracts` is the whole principal a provider answers with).
 */
export const PersonRefSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
});
export type PersonRef = typeof PersonRefSchema.Type;

/**
 * The record of `person`: its id and name, and nothing else a wider
 * principal carries (a provider's claims stay with the call, never in the
 * log).
 */
export function personRef(person: PersonRef): PersonRef {
  return { id: person.id, name: person.name };
}
