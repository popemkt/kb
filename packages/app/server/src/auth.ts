/**
 * Who the person behind a `kb ui` request is (`DESIGN.md` → Surfaces → Who
 * the person is). Whether a request is the page's is the request guard's
 * (`guard.ts`, by its Origin); who stands behind it is this module's.
 * Plugins supply it: each identity provider a deployment loads contributes
 * to {@link IdentityPoint}, and the server combines their answers
 * ({@link identifyBy}); with none, the page is the server's owner
 * ({@link serverOwner}). The providers kb ships, and the configuration
 * that selects them, are `identity-providers.ts`.
 */
import { userInfo } from "node:os";
import type { Identification, IdentityProvider, Person } from "@kb/contracts";
import type { Contribution } from "@kb/plugin";

const NOBODY: Identification = { person: null };

/**
 * What a request is, every provider asked: refused when any one refuses it,
 * else the first in order to name someone, and nobody's when every one
 * passes, as it is when there is no provider at all. A refusal is a veto,
 * so a provider listed earlier cannot admit what a later one keeps out (a
 * `header` provider before `tailscale` does not let a Funnel request in).
 * The host qualifies the person a provider names: its provider is the
 * contribution's id, and their id is that provider's and their login there
 * (`tailscale:ana@example.com`), so no provider can name another's people.
 */
export function identifyBy(
  providers: readonly Pick<Contribution<IdentityProvider>, "id" | "value">[],
  req: Request,
): Identification {
  let named: Person | null = null;
  for (const { id: provider, value } of providers) {
    const answer = value.identify(req);
    if (answer === null) continue;
    if ("refused" in answer) return answer;
    const { person } = answer;
    named ??= { ...person, id: `${provider}:${person.login ?? person.name}`, provider };
  }
  return named === null ? NOBODY : { person: named };
}

/**
 * The provider that names the account that runs the server: the host's own
 * (`serverOwner`), so no configured provider may take its name.
 */
export const LOCAL_PROVIDER = "local";

/**
 * The person a page is when the deployment names no identity provider: the
 * account that runs the server, whose kb it serves. A deployment that
 * names any leaves a page none of them names nobody's (`guard.ts`).
 */
export function serverOwner(): Person {
  const login = userInfo().username;
  return { id: `${LOCAL_PROVIDER}:${login}`, name: login, provider: LOCAL_PROVIDER, login };
}
