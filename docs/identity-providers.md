# Identity providers

Who stands behind each request to a `kb ui` server is the business of its
identity providers. Each one names a person or refuses the request. The
rules are stated once, in [DESIGN.md → Who the person is](../DESIGN.md#action-registry)
(Surfaces) and [Hosted behind a proxy](../DESIGN.md#hosted-behind-a-proxy).
This page covers configuring the providers kb ships and adding a new one.

## Configuring them

A deployment selects its providers in a JSON file, which it names with
`kb ui --identity-config <file>`:

```json
{
  "providers": [
    { "kind": "tailscale", "people": ["ana@github", "bo@github"] },
    { "kind": "header", "id": "sso", "header": "X-Forwarded-User", "people": "*" }
  ]
}
```

- The server asks every provider. A refusal from any one of them refuses
  the request, so a provider listed earlier cannot admit a request a later
  one keeps out, such as a Funnel request. Otherwise the first provider in
  this order to name someone holds.
- `people` lists the logins that are people here, each as themselves. A
  login the proxy vouches for that is not listed is refused, whether it
  comes from a page or a program.
- `"*"` admits every login the proxy vouches for. The proxy's own access
  rules, such as a tailnet's grants, then decide alone who may write.
- `id` is the provider's name. It defaults to the kind, and it prefixes
  every person id the provider names (`tailscale:ana@github`). Two
  providers cannot share an id, and none may be `local`, which names the
  account that runs the server.
- `kb ui --identity-header <header>=<login>` (repeatable) is shorthand for
  one `header` provider, and cannot be used together with
  `--identity-config`.

| Kind        | Reads                                                                                                                      | Options                                                         |
| ----------- | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `tailscale` | Tailscale Serve's `Tailscale-User-Login`, `-Name`, `-Profile-Pic` and `Tailscale-App-Capabilities` (as `claims`). Funnel requests are refused. | `people`, `id`                                                  |
| `header`    | one login header a trusted reverse proxy sets, with optional name and picture headers                                      | `header`, `nameHeader`, `avatarHeader`, `people`, `id`          |

Both kinds believe a header that any client could send, so `kb ui` loads
them only with `--socket`, where the proxy is the only way in.

With no provider, every page belongs to the account that runs the server
(`local:<user>`). With any provider, a page that no provider names belongs
to nobody.

## Reading the person

The person a call is made for travels with the call:

- An action's `effect` reads `currentPerson()` from `kb-ext-sdk`, which is
  null when nobody is known.
- A guard reads `call.invocation.person`, so it can decide by `id` or by
  `claims`.
- A reaction reads `change.tx.person`.
- The transaction tail and `graph.changes` record `{id, name}`.

A provider's `claims` stay on the server. The page and the log never see
them.

## Adding a provider

A provider is an `IdentityProvider`, defined in `@kb/contracts` (`person.ts`).
Its `identify(req)` returns one of three answers:

- `{ person: { name, login?, avatarUrl?, claims? } }`: the person, as this
  provider knows them. The host adds `id` and `provider`, so a provider
  cannot name another provider's people.
- `{ refused: "<why>" }`: the request carries a credential that is not valid
  here. Never pass on such a request, or it would be treated as nobody's.
- `null`: the provider has nothing to say about the request.

A new kind that kb ships, such as a bearer token or OIDC, takes three steps
in `packages/app/server/src/identity-providers.ts`:

1. Add its options to `ProviderConfigSchema`, as a struct with
   `kind: Schema.Literal("<kind>")` and an optional `id`.
2. Add a case to `providerOf` that builds the provider from those options.
3. Add its entry to `TRUSTS_PROXY`. Set it to `true` only if the provider
   believes something a proxy asserts. A provider that checks a credential
   itself, such as a signed token, sets `false` and works on a TCP port.

Nothing else changes. `identityPlugins` turns each configuration entry into
a plugin that contributes to `IdentityPoint` under the entry's id. The
guard, the call path and the log all read the qualified person.

An extension could contribute an `IdentityPoint` provider from its own
plugin. The server already asks every contribution to that point, so a
person it names would carry the extension's contribution id as their
provider. The configuration does not select such a provider, and the
`identity` namespace is core's (`CORE_POINT_NAMESPACES`). Before an
extension's provider can be trusted to say who people are, two questions
need answers: which trust tier may do that, and how a deployment opts in.

## Not covered yet

- MCP over HTTP has no identity. Its calls are made for nobody.
- Capture devices are not mapped to people. A paired device's calls are
  made for nobody.
- A `/ws` connection learns who it is once, at upgrade, and keeps that
  person, their `claims` included, until it closes. That has three effects:
  - A person removed from `people`, or from the tailnet, keeps receiving
    the graph on a socket that is already open.
  - The agent sidebar's tool calls on that socket are still made for them,
    with the claims they had when it opened. Each new HTTP request is
    identified again and refused.
  - A provider whose credential expires would need to identify again.

  Restart `kb ui`, or close the person's tabs, to cut them off at once.
- The page SDK has no hook for the person. The page learns who it is from
  the `person` frame, but `kb-ext-sdk/page` does not expose it yet.
