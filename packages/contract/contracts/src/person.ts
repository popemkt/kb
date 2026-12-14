import { CORE_POINT_DEFINITIONS } from "./point-definitions.ts";
import { z } from "zod";
import { Point } from "@kb/plugin";

/**
 * A person: someone an identity provider vouched for (`DESIGN.md` →
 * Surfaces → Who the person is), as a stable principal. A connection is
 * someone's, or nobody's the server can vouch for; what it may do follows
 * from which (`PAGE_WIRE`, `HTTP_WIRE`). Every call they make carries them
 * (`ActionInvocation.person`), and every transaction it commits records
 * their id and name (`KbTx.person`).
 */
const PersonSchema = z.object({
  /**
   * Who they are, for good: the provider that named them and their login
   * there (`tailscale:ana@example.com`), so two providers never name one
   * id (`identifyBy`). What a guard or a record keys on.
   */
  id: z.string().min(1),
  /** What they go by: a display name, or their login when the provider has none. */
  name: z.string().min(1),
  /** The provider that named them: its contribution id to `IdentityPoint`. */
  provider: z.string().min(1),
  /** Their login at that provider, when it has one (a tailnet login, a local account). */
  login: z.string().min(1).optional(),
  /** Their picture, when the provider has one: an `https:` URL. */
  avatarUrl: z.url().optional(),
  /**
   * What the provider vouches for about them beyond who they are (a
   * tailnet's app capabilities), for a guard to decide by. It stays on the
   * server: the wire and the log carry a person without it ({@link
   * PersonOnWireSchema}, `personRef`).
   */
  claims: z.record(z.string(), z.unknown()).optional(),
});
export type Person = z.infer<typeof PersonSchema>;

/** A person as the server tells a page or a program who they are: without the provider's claims. */
export const PersonOnWireSchema = PersonSchema.omit({ claims: true });
export type PersonOnWire = z.infer<typeof PersonOnWireSchema>;

/** `person` as the wire carries it ({@link PersonOnWireSchema}). */
export function personOnWire(person: Person): PersonOnWire {
  const { claims: _kept, ...shown } = person;
  return shown;
}

/**
 * What one provider says of the person: who they are at it. The host
 * qualifies it, with the provider's id and the person's id under it
 * (`identifyBy`), so a provider names only its own people, and one that
 * knows only a name (`{ name }`) still names a person.
 */
export type ProvidedPerson = Omit<Person, "id" | "provider">;

/**
 * What one identity provider answers about a request: it is the person's,
 * or it is refused, because it presents a credential that is not good here
 * and so must not quietly be taken as nobody's.
 */
type IdentityAnswer<P> = { readonly person: P } | { readonly refused: string };

/** Who a request is, all providers asked: an answer, or nobody's (`person: null`) when every one passed. */
export type Identification = IdentityAnswer<Person> | { readonly person: null };

/**
 * One way a deployment authenticates the person. It answers about a request
 * it can vouch for or refuse, and passes (`null`) on any other.
 */
export interface IdentityProvider {
  readonly identify: (req: Request) => IdentityAnswer<ProvidedPerson> | null;
}

/**
 * The identity providers a `kb ui` server's plugins contribute. The server
 * asks them about each request in the kernel's order (each plugin's
 * dependencies first, then load order) and takes the first answer (Cordis's
 * `bail`); when every one passes, or there is none, the request is nobody's.
 */
export const IdentityPoint = Point<IdentityProvider>()(
  CORE_POINT_DEFINITIONS.identity.name,
  CORE_POINT_DEFINITIONS.identity.spec,
);
