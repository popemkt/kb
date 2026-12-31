import { Effect } from "effect";
import { z } from "zod";
import type { PushProvider, PushTransport, SecretStore } from "@kb/contracts";
import { domainError } from "@kb/model";
import { processSecrets } from "./secrets.ts";

const configSchema = z.object({
  origin: z.string().refine((value) => {
    const url = URL.parse(value);
    return (
      url !== null &&
      url.origin === value &&
      (url.protocol === "https:" ||
        (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))
    );
  }),
  token: z
    .string()
    .regex(/^[!-~]+$/)
    .optional(),
});
type Config = z.infer<typeof configSchema>;

function address(secrets: SecretStore, root: string, device?: string) {
  const key = Bun.CryptoHasher.hash("sha256", JSON.stringify([root, device]), "hex");
  return secrets.place("ntfy-" + key);
}

export const configureNtfy = Effect.fn("ntfy.configure")(function* (
  root: string,
  config: Config | undefined,
  secrets: SecretStore = processSecrets(),
) {
  const sink = secrets.sink(address(secrets, root));
  if (config === undefined) return yield* sink.erase;
  const parsed = configSchema.safeParse(config);
  if (!parsed.success)
    return yield* domainError(
      "invalid_input",
      "Use a bare HTTPS origin or loopback HTTP origin and a nonempty token if supplied.",
    );
  return yield* sink.write(JSON.stringify(parsed.data));
});

function accepts(config: Config, endpoint: string) {
  return (
    endpoint.startsWith(config.origin + "/") &&
    /^up[A-Za-z0-9_-]{1,62}\?up=1$/.test(endpoint.slice(config.origin.length + 1))
  );
}

function ntfy(config: Config, root: string, secrets: SecretStore): PushTransport {
  const read = (device: string) =>
    secrets.resolve(address(secrets, root, device)).pipe(Effect.orElseSucceed(() => undefined));
  const send = Effect.fn("ntfy.send")(function* (device: string) {
    const endpoint = yield* read(device);
    if (endpoint === undefined || !accepts(config, endpoint)) return;
    const sent = yield* Effect.tryPromise({
      try: (signal) =>
        fetch(endpoint, {
          method: "POST",
          body: "refresh",
          headers: config.token !== undefined ? { authorization: "Bearer " + config.token } : {},
          signal,
          redirect: "error",
        }).then((response) => response.body?.cancel().then(() => response.ok) ?? response.ok),
      catch: () => domainError("internal", "ntfy did not answer"),
    }).pipe(
      Effect.timeout("5 seconds"),
      Effect.orElseSucceed(() => false),
    );
    if (!sent) yield* Effect.logWarning("ntfy wakeup failed");
  });
  return {
    subscribe: Effect.fn("ntfy.subscribe")(function* (device: string, endpoint: string) {
      if (!accepts(config, endpoint)) return false;
      if ((yield* read(device)) === endpoint) return true;
      return yield* secrets
        .sink(address(secrets, root, device))
        .write(endpoint)
        .pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
    }),
    wake: (devices) =>
      Effect.forEach([...new Set(devices)], send, { concurrency: 4, discard: true }),
  };
}

export function ntfyWith(secrets: SecretStore): PushProvider {
  return Effect.fn("ntfy.open")(function* (root: string) {
    const saved = yield* secrets
      .resolve(address(secrets, root))
      .pipe(Effect.orElseSucceed(() => undefined));
    if (saved === undefined) return undefined;
    const config = yield* Effect.try(() => configSchema.parse(JSON.parse(saved))).pipe(
      Effect.orElseSucceed(() => undefined),
    );
    return config === undefined ? undefined : ntfy(config, root, secrets);
  });
}

export const ntfyProvider: PushProvider = (root) => ntfyWith(processSecrets())(root);
