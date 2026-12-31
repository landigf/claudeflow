/** Node's fetch gives up on a silent server after 300 seconds, even when a step allows more. */
const DEFAULT_TIMEOUT_MS = 300_000;

/** Check the address and drop final slashes, so that a path can follow. */
export function cleanBaseUrl(address: string): string {
  // The messages do not repeat the address, because it can hold a password.
  const url = URL.canParse(address) ? new URL(address) : undefined;
  if (url?.protocol !== "http:" && url?.protocol !== "https:") {
    throw new Error("The base URL is not a valid address that starts with http:// or https://");
  }
  if (url.username || url.password) {
    throw new Error("The base URL cannot contain a user name or a password.");
  }
  return url.href.replace(/\/+$/, "");
}

/** POST a JSON body and return the JSON reply. Error messages never contain a header. */
export async function postJson<T>(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  timeoutMs?: number,
): Promise<T> {
  // fetch quotes a header it cannot send in its error, and that would show the key.
  if (Object.values(headers).some((value) => /[^\x20-\x7e]/.test(value))) {
    throw new Error("The API key contains a line break or a character that cannot be sent.");
  }
  const { host } = new URL(url);

  let response: Response;
  let text: string;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      // The timer needs a whole number, and 0 would stop the call at once.
      signal: AbortSignal.timeout(Math.ceil(timeoutMs || DEFAULT_TIMEOUT_MS)),
    });
    text = await response.text();
  } catch (error) {
    // The message is only "fetch failed". The reason is in the cause.
    const cause = (error as Error).cause as { message?: string; code?: string } | undefined;
    throw new Error(
      `No answer from ${host}: ${cause?.message || cause?.code || (error as Error).message}`,
    );
  }

  if (!response.ok) {
    throw new Error(`Error ${response.status} from ${host}: ${text.slice(0, 200)}`);
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`${host} did not answer with JSON: ${text.slice(0, 200)}`);
  }
}
