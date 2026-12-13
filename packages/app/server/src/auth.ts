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
 * What a request is: the first provider's answer, in order, and nobody's
 * when every one passes, as it is when there is no provider at all. The
 * host qualifies the person a provider names: its provider is the
 * contribution's id, and their id is that provider's and their login there
 * (`tailscale:ana@example.com`), so no provider can name another's people.
 */
export function identifyBy(
  providers: readonly Pick<Contribution<IdentityProvider>, "id" | "value">[],
  req: Request,
): Identification {
  for (const { id: provider, value } of providers) {
    const answer = value.identify(req);
    if (answer === null) continue;
    if ("refused" in answer) return answer;
    const named = answer.person;
    return {
      person: { ...named, id: `${provider}:${named.login ?? named.name}`, provider },
    };
  }
  return NOBODY;
}

/** The provider that names the account that runs the server: the host's own (`serverOwner`). */
const LOCAL_PROVIDER = "local";

/**
 * The person a page is when the deployment names no identity provider: the
 * account that runs the server, whose kb it serves. A deployment that
 * names any leaves a page none of them names nobody's (`guard.ts`).
 */
export function serverOwner(): Person {
  const login = userInfo().username;
  return { id: `${LOCAL_PROVIDER}:${login}`, name: login, provider: LOCAL_PROVIDER, login };
}
