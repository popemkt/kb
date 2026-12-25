/**
 * Whether the kb server is there, as the page's requests find it. A request
 * is answered by kb, whatever it says, or it is not answered at all
 * ({@link Unreached}): the page never takes the second for a refusal.
 */

const AWAY = "kb is not reachable. Try again when it is back.";
/** kb took the request, and what came of it did not arrive. */
export const MAY_BE_DONE =
  "kb did not finish answering, so this may have been done. Look before you do it again.";

/** The request got no answer from kb: it may have arrived there, or not. Its message is for the person. */
export class Unreached extends Error {
  constructor(cause: unknown, words: string = AWAY) {
    super(words, { cause });
    this.name = "Unreached";
  }
}

/**
 * `fetch`, whose failures are all {@link Unreached}. An answer above 500 is
 * one too: it is a gateway's in front of a kb that is away (502, 503), a
 * kb's that has no store to answer from (503), or says the outcome is not
 * known (504). A call kb itself failed is a 500.
 */
export async function reach(input: string, init?: RequestInit): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(input, init);
  } catch (cause) {
    throw new Unreached(cause);
  }
  const { status } = response;
  if (status > 500)
    throw new Unreached(`${input} → ${status}`, status === 504 ? MAY_BE_DONE : AWAY);
  return response;
}

/** How long the server has to answer {@link serverAnswers}; later is as good as never. */
const ANSWER_MS = 3000;

/**
 * Whether a reload now would get a page: the page's own document is asked
 * for afresh. A redirect is an answer (a sign-in in front of kb).
 */
export async function serverAnswers(): Promise<boolean> {
  try {
    await reach("/", {
      method: "HEAD",
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(ANSWER_MS),
    });
    return true;
  } catch {
    return false;
  }
}
