import { Effect } from "effect";
import { AGENT_ACTOR, actorKind, domainError } from "@kb/model";
import type { GuardCall, GuardVerdict } from "./interception.ts";
import { CurrentActor } from "./graph-writes.ts";

/** Guard listings and dispatch, then check the actor the host actually stamped for the handler. */
export function personOnly(match: string, subject: string, extensions: "holder" | "none" = "none") {
  const allowExtension = extensions === "holder";
  const requireCaller = Effect.gen(function* () {
    const actor = yield* CurrentActor;
    if (actor === null) {
      return yield* domainError(
        "forbidden",
        `${subject} needs a live person${allowExtension ? " or holder" : ""} call`,
        { rule: "lock-approval" },
      );
    }
    const { family, person } = actor;
    if (allowExtension && family !== null) return family;
    if (person === "direct") return null;
    if (person === "unapproved") {
      return yield* domainError("approval_required", `${subject} needs a person's approval`, {
        rule: "lock-approval",
      });
    }
    return yield* domainError(
      "forbidden",
      `${subject} needs a person${allowExtension ? " or the holder's own action" : " or an approved agent"}`,
      { rule: "lock-approval" },
    );
  });

  return {
    match,
    require: requireCaller,
    before: (call: GuardCall): Effect.Effect<GuardVerdict> => {
      const rule = "lock-approval";
      const inExt = call.within.some((frame) => frame.family !== null);
      if (inExt) {
        return Effect.succeed(
          extensions === "holder"
            ? { decision: "allow" }
            : {
                decision: "deny",
                rule,
                message: `${subject} is not something an extension may do`,
              },
        );
      }
      const actor = actorKind(call.invocation.actor);
      if (
        actor === "human" ||
        actor === "cli" ||
        (actor === AGENT_ACTOR && call.invocation.approved === true)
      )
        return Effect.succeed({ decision: "allow" });
      return Effect.succeed(
        actor === AGENT_ACTOR
          ? { decision: "ask", rule, message: `${subject} needs a person's approval` }
          : { decision: "deny", rule, message: `${subject} is not something a ${actor} may do` },
      );
    },
  };
}
