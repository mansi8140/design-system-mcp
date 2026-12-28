import { FetchError, ResolveError } from "./errors.js";

/** How long to wait for a configured URL, redirects included, before giving up. */
export const FETCH_TIMEOUT_MS = 10_000;

/** Most redirects followed for one configured URL. */
export const MAX_REDIRECTS = 5;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export interface FetchedText {
  body: string;
  contentType: string;
  /** The URL the response came from, after redirects. */
  finalUrl: string;
}

/**
 * A URL as it may appear in an error message: any user name or password is
 * replaced, every query parameter keeps its name but loses its value, and the
 * #fragment is dropped. Signed links and API keys are often carried in the
 * query, and error text reaches the model and the user's logs.
 */
export function redactUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return "(an invalid URL)";
  }
  const hadCredentials = u.username !== "" || u.password !== "";
  u.username = "";
  u.password = "";
  u.hash = "";
  const names = [...u.searchParams.keys()];
  u.search = "";
  let out = u.toString();
  if (hadCredentials) out = out.replace("://", "://REDACTED@");
  if (names.length) out += "?" + names.map((n) => `${encodeURIComponent(n)}=REDACTED`).join("&");
  return out;
}

/** Replaces every occurrence of the given URLs in a message from Node or the network stack. */
function scrub(message: string, urls: string[]): string {
  let out = message;
  for (const url of urls) {
    if (url) out = out.split(url).join(redactUrl(url));
  }
  // Anything URL-shaped that is left over, such as a normalized form of a URL above.
  return out.replace(/\bhttps?:\/\/[^\s"'<>)]+/gi, (m) => redactUrl(m));
}

/** Why a URL must not be requested, or null if it may be. Checked before every request, redirects included. */
function refusal(u: URL): string | null {
  if (u.protocol !== "https:") return "is not HTTPS";
  if (u.username !== "" || u.password !== "") return "contains a user name or password";
  return null;
}

/**
 * Fetches a configured HTTPS URL as text. Shared by token, component-catalog,
 * Storybook and guidance URLs so all enforce the same rules: HTTPS only, no
 * credentials in the URL, each redirect checked before it is followed (at most
 * MAX_REDIRECTS), one timeout for the whole chain, and a successful status.
 *
 * Errors name URLs only through redactUrl, so a token in a query string or a
 * password in the URL is never repeated back.
 *
 * `what` names the content in errors, e.g. "design tokens"; `key` is the config
 * key to fix, e.g. "tokens.url". HTML is refused unless `html` is "require":
 * data URLs must not return a documentation or login page, while guidance URLs
 * must return a page. "allow" is for XML, which looks like HTML to that check.
 *
 * `refuseRedirect` can turn down a redirect the general rules allow, by returning why.
 * `signal` ends the request early, on top of the timeout.
 */
export async function fetchHttpsText(
  url: string,
  {
    what,
    key,
    accept,
    expected,
    html = "refuse",
    refuseRedirect,
    signal: stop,
  }: {
    what: string;
    key: string;
    accept: string;
    expected: string;
    html?: "refuse" | "require" | "allow";
    refuseRedirect?: (next: URL) => string | null;
    signal?: AbortSignal;
  },
): Promise<FetchedText> {
  const shown = redactUrl(url);
  let current: URL;
  try {
    current = new URL(url);
  } catch {
    throw new ResolveError(`Could not fetch ${what}: ${key} is not a valid URL.`);
  }
  const first = refusal(current);
  if (first) {
    throw new ResolveError(`Could not fetch ${what} from ${shown}: the URL ${first}. Point ${key} at a plain HTTPS address.`);
  }

  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const signal = stop ? AbortSignal.any([timeout, stop]) : timeout;
  let res: Response;
  for (let hops = 0; ; hops++) {
    try {
      res = await fetch(current, { headers: { accept }, redirect: "manual", signal });
    } catch (err) {
      const e = err as Error & { cause?: Error };
      const reason =
        e.name === "TimeoutError" || signal.aborted
          ? `no response within ${FETCH_TIMEOUT_MS / 1000}s`
          : scrub(e.cause?.message ?? e.message, [url, current.href]);
      throw new ResolveError(`Could not fetch ${what} from ${shown}: ${reason}`);
    }
    if (!REDIRECT_STATUSES.has(res.status)) break;

    // Validate the next hop before requesting it.
    await res.body?.cancel();
    const location = res.headers.get("location");
    if (!location) {
      throw new ResolveError(`Could not fetch ${what} from ${shown}: HTTP ${res.status} redirect without a Location.`);
    }
    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      throw new ResolveError(`Could not fetch ${what} from ${shown}: it redirected to an invalid URL.`);
    }
    const why = refusal(next);
    if (why) {
      throw new ResolveError(
        `${shown} redirected to ${redactUrl(next.href)}, which ${why}. It was not requested. Point ${key} at an HTTPS address.`,
      );
    }
    const outside = refuseRedirect?.(next);
    if (outside) {
      throw new FetchError(`${shown} redirected to ${redactUrl(next.href)}, which ${outside}. It was not requested.`, {
        refusedRedirect: next,
      });
    }
    if (hops + 1 > MAX_REDIRECTS) {
      throw new ResolveError(`Could not fetch ${what} from ${shown}: more than ${MAX_REDIRECTS} redirects.`);
    }
    current = next;
  }

  // As fetch reports it: without the #fragment, which is never sent.
  current.hash = "";
  const finalUrl = current.href;
  if (!res.ok) {
    throw new FetchError(
      `Could not fetch ${what} from ${shown}: HTTP ${res.status} ${scrub(res.statusText, [url, finalUrl])}`.trimEnd(),
      { status: res.status },
    );
  }

  const contentType = res.headers.get("content-type") ?? "(none)";
  const body = await res.text();
  if (html === "require") {
    if (!/html/i.test(contentType)) {
      throw new ResolveError(
        `${shown} returned Content-Type ${contentType}, not ${expected}. Set ${key} to the address of the page itself.`,
      );
    }
    return { body, contentType, finalUrl };
  }
  if (html === "refuse" && (/html/i.test(contentType) || /^\s*</.test(body))) {
    throw new ResolveError(
      `${shown} returned an HTML page (Content-Type: ${contentType}), not ${expected}. ` +
        `It looks like a documentation or login page. Set ${key} to the address of the raw file.`,
    );
  }
  return { body, contentType, finalUrl };
}
