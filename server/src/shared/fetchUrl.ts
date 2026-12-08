import { ResolveError } from "./errors.js";

/** How long to wait for a configured URL before giving up. */
export const FETCH_TIMEOUT_MS = 10_000;

export interface FetchedText {
  body: string;
  contentType: string;
  /** The URL the response came from, after redirects. */
  finalUrl: string;
}

/**
 * Fetches a configured HTTPS URL as text. Shared by token and component-catalog
 * URLs so both enforce the same rules: HTTPS only (redirects included), a
 * timeout, a successful status, and no HTML documentation or login pages.
 *
 * `what` names the content in errors, e.g. "design tokens"; `key` is the config
 * key to fix, e.g. "tokens.url".
 */
export async function fetchHttpsText(
  url: string,
  {
    what,
    key,
    accept,
    expected,
  }: { what: string; key: string; accept: string; expected: string },
): Promise<FetchedText> {
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { accept },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    const e = err as Error & { cause?: Error };
    const reason =
      e.name === "TimeoutError"
        ? `no response within ${FETCH_TIMEOUT_MS / 1000}s`
        : (e.cause?.message ?? e.message);
    throw new ResolveError(`Could not fetch ${what} from ${url}: ${reason}`);
  }
  const finalUrl = res.url || url;
  if (new URL(finalUrl).protocol !== "https:") {
    throw new ResolveError(
      `${url} redirected to ${res.url}, which is not HTTPS. Point ${key} at an HTTPS address.`,
    );
  }
  if (!res.ok) {
    throw new ResolveError(
      `Could not fetch ${what} from ${url}: HTTP ${res.status} ${res.statusText}`.trimEnd(),
    );
  }

  const contentType = res.headers.get("content-type") ?? "(none)";
  const body = await res.text();
  if (/html/i.test(contentType) || /^\s*</.test(body)) {
    throw new ResolveError(
      `${url} returned an HTML page (Content-Type: ${contentType}), not ${expected}. ` +
        `It looks like a documentation or login page. Set ${key} to the address of the raw file.`,
    );
  }
  return { body, contentType, finalUrl };
}
