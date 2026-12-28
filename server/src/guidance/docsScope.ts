/**
 * Which addresses belong to the design system configured with DESIGN_DOCS_URL. The configured URL
 * is both the place to start and the limit: its host, and the path it points at.
 */

const hostOf = (u: URL): string => `${u.hostname.replace(/^www\./, '')}:${u.port}`;

/** Files that are not documentation pages. */
const NOT_A_PAGE =
  /\.(?:pdf|zip|gz|tgz|dmg|exe|png|jpe?g|gif|svg|webp|avif|ico|mp4|webm|mp3|woff2?|ttf|otf|css|m?js|json|xml|rss|atom|txt|md|csv|fig|sketch)$/i;

/** Words in an address that mean signing in, compared with whole path segments and host labels. */
const SIGN_IN = /^(?:log-?in|sign-?in|sso|auth|oauth2?|authorize|saml2?|adfs|okta|auth0|accounts?|session|idp)$/i;

export class DocsScope {
  /** The path every page must be under, with a trailing slash. "/" is the whole site. */
  readonly prefix: string;

  constructor(readonly entry: URL) {
    // "/design/index.html" starts in "/design/"; "/design" and "/design/" both mean everything under it.
    const path = entry.pathname.replace(/\/[^/]*\.[a-z0-9]+$/i, '/');
    this.prefix = path.endsWith('/') ? path : `${path}/`;
  }

  /** The scope as shown to people. */
  get shown(): string {
    return `${this.entry.origin}${this.prefix}`;
  }

  /** The same host over HTTPS, with or without "www.". */
  sameSite(u: URL): boolean {
    return u.protocol === 'https:' && !u.username && !u.password && hostOf(u) === hostOf(this.entry);
  }

  contains(u: URL): boolean {
    return (
      this.sameSite(u) &&
      // The entry itself may be a file, such as "/design/index.html".
      (`${u.pathname}/`.startsWith(this.prefix) || u.pathname === this.entry.pathname)
    );
  }

  /** Why a redirect must not be followed, or null. Used before each redirect is requested. */
  refuseRedirect = (next: URL): string | null => (this.contains(next) ? null : `is outside the docs scope ${this.shown}`);
}

/** One key for the addresses of one page: "/a", "/a/", "/a/index.html" and "/a#b". */
export function pageKey(u: URL): string {
  return hostOf(u) + (u.pathname.replace(/\/index\.html?$/i, '/').replace(/\/+$/, '') || '/');
}

/** A link's page address without its query and #fragment, or null if it is not a page. */
export function pageUrl(href: string, base: URL | string): URL | null {
  if (!URL.canParse(href, base)) return null;
  const u = new URL(href, base);
  if (NOT_A_PAGE.test(u.pathname)) return null;
  // Filters, tabs and tracking values would make one page look like many.
  u.search = '';
  u.hash = '';
  return u;
}

/** True if an address looks like a sign-in page or service, such as "/login" or "acme.okta.com". */
export function looksLikeSignIn(u: URL): boolean {
  return [...u.hostname.split('.'), ...u.pathname.split('/')].some((part) => SIGN_IN.test(part.replace(/\.\w+$/, '')));
}
