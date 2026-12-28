import { z } from 'zod';
import { ENV, GuidanceCatalogDocument, loadConfig, type ConfigSource, type GuidancePage } from '../config.js';
import { ResolveError } from '../shared/errors.js';
import { fetchHttpsText, redactUrl } from '../shared/fetchUrl.js';
import { readPage, type PageSection } from './htmlSections.js';
import { scopePage, type PageQuestion } from './pageScope.js';
import { search } from './search.js';

/** Longest excerpt, in characters. A longer section is split between paragraphs, never shortened. */
const MAX_EXCERPT = 1_500;
/** Most text returned without a query. */
const MAX_TOTAL = 12_000;
/** Most sections returned for a query. */
const MAX_MATCHES = 5;
/** A page with less text than this has no guidance in its HTML. */
const MIN_PAGE_TEXT = 40;

export interface GuidanceRequest {
  component: string;
  platform: string;
  query?: string;
}

export interface GuidanceSection {
  heading: string | null;
  path: string[];
  excerpt: string;
  source: string;
  matched?: string[];
}

export interface GuidanceSource {
  url: string;
  redirectedTo?: string;
}

export interface Guidance {
  component: string;
  platform: string;
  query?: string;
  sources: GuidanceSource[];
  count: number;
  sections: GuidanceSection[];
  message?: string;
}

/** A guidance page this process serves itself, read directly instead of fetched from its URL. */
export interface BundledPage extends GuidancePage {
  /** Returns the page's HTML. Called on every request, so edits to the page apply at once. */
  read: () => Promise<string>;
}

/** A fixed set of bundled pages, used by the hosted demo instead of a project's config. Nothing is fetched. */
export interface BundledGuidance {
  /** Where the pages come from, as named in error messages. */
  name: string;
  pages: BundledPage[];
}

/** The configured page's answer to one question, when a single page is configured by its URL alone. */
export interface PageGuidance {
  query: string;
  component?: string;
  platform?: string;
  /** The page read, with its own heading or title. */
  sources: Array<GuidanceSource & { title?: string }>;
  count: number;
  sections: GuidanceSection[];
  /** Words of the question the page never uses. */
  notOnPage?: string[];
  message?: string;
}

/** A page to read: one listed for a component and platform, or the single configured page, which has neither. */
interface ReadablePage extends Partial<Pick<BundledPage, 'read'>> {
  url: string;
  /** What is read, as named in errors, e.g. "button guidance for web". */
  what?: string;
  /** The setting to fix in errors. */
  setting?: string;
}
type ListedPage = GuidancePage & ReadablePage;

export interface Chunk {
  path: string[];
  text: string;
  source: string;
}

/** Compares names ignoring case, spaces and punctuation: "iOS" is "ios", "SplitButton" is "split-button". */
function key(name: string): string {
  const lower = name.normalize('NFKC').toLowerCase();
  return lower.replace(/[^\p{L}\p{M}\p{N}]/gu, '') || lower;
}

const unique = (names: string[]): string[] => [...new Map(names.map((n) => [key(n), n])).values()];

/** The page list a design-system team hosts for every project. Fetched on every call, so their edits apply at once. */
async function fetchGuidanceCatalog(url: string): Promise<GuidancePage[]> {
  const { body, contentType } = await fetchHttpsText(url, {
    what: 'the guidance catalog',
    key: '--guidance-url',
    accept: 'application/json, text/plain;q=0.8',
    expected: 'guidance catalog JSON',
  });
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch (err) {
    throw new ResolveError(
      `The guidance catalog at ${redactUrl(url)} (Content-Type: ${contentType}) is not valid JSON: ${(err as Error).message}. ` +
        '--guidance-url must return JSON with a "guidance" list, as in design-system.json.',
    );
  }
  const parsed = GuidanceCatalogDocument.safeParse(json);
  if (!parsed.success) {
    throw new ResolveError(
      `${redactUrl(url)} is not a valid guidance catalog. It must be JSON like ` +
        `{ "guidance": [{ "component": "button", "platform": "web", "url": "https://..." }] }: ` +
        z.prettifyError(parsed.error),
    );
  }
  return parsed.data.guidance;
}

/** The pages that may be read, and where that list came from: bundled pages, else --guidance-url, else the config file. */
async function loadPages(opts: ConfigSource | BundledGuidance): Promise<{ pages: ListedPage[]; listedIn: string }> {
  if ('pages' in opts) return { pages: opts.pages, listedIn: opts.name };
  // Read even when the flag replaces its guidance, so a broken config file is reported as it is for every tool.
  const config = await loadConfig(opts);
  const { hosted } = opts;
  if (hosted) {
    return { pages: (config.guidance ?? []).map((p) => ({ ...p, read: () => hosted.read(p.url) })), listedIn: hosted.name };
  }
  const catalogUrl = opts.overrides?.guidanceUrl;
  if (catalogUrl !== undefined) return { pages: await fetchGuidanceCatalog(catalogUrl), listedIn: redactUrl(catalogUrl) };
  if (config.guidance) return { pages: config.guidance, listedIn: opts.configPath };
  throw new ResolveError(
    `No guidance pages are configured. Pass --guidance-url https://... to the server, set ${ENV.docsUrl} to your design system's address or ${ENV.guidancePageUrl} to one page in its environment, or add ` +
      `"guidance": [{ "component": "button", "platform": "web", "url": "https://..." }] to ${opts.configPath}.`,
  );
}

/** The pages configured for exactly this component and platform. Never falls back to another platform. */
function selectPages(
  pages: ListedPage[],
  listedIn: string,
  { component, platform }: GuidanceRequest,
): ListedPage[] {
  const forComponent = pages.filter((p) => key(p.component) === key(component));
  if (!forComponent.length) {
    throw new ResolveError(
      `No guidance is configured for component "${component}" in ${listedIn}. Components with guidance: ` +
        `${unique(pages.map((p) => p.component)).join(', ')}.`,
    );
  }
  const selected = forComponent.filter((p) => key(p.platform) === key(platform));
  if (!selected.length) {
    throw new ResolveError(
      `No guidance is configured for "${forComponent[0].component}" on platform "${platform}" in ${listedIn}. ` +
        `Available platforms for this component: ${unique(forComponent.map((p) => p.platform)).join(', ')}. ` +
        `Guidance for one platform may not apply to another.`,
    );
  }
  return [...new Map(selected.map((p) => [p.url, p])).values()];
}

/** Splits a long section between its blocks (and, for a long list, between items), repeating its heading. */
export function toChunks(section: PageSection, source: string): Chunk[] {
  const pieces = section.blocks.flatMap((block) =>
    block.length <= MAX_EXCERPT
      ? [{ text: block, joiner: '\n\n' }]
      : block.split('\n').map((text, i) => ({ text, joiner: i ? '\n' : '\n\n' })),
  );
  const texts: string[] = [];
  for (const { text, joiner } of pieces) {
    const last = texts.at(-1);
    if (last !== undefined && last.length + joiner.length + text.length <= MAX_EXCERPT) {
      texts[texts.length - 1] = last + joiner + text;
    } else {
      texts.push(text);
    }
  }
  return texts.map((text) => ({ path: section.path, text, source }));
}

/** A page's HTML and the URL it came from, without a #fragment. */
async function loadHtml({ url, what = 'the guidance page', setting = 'the guidance url', read }: ReadablePage): Promise<{ body: string; finalUrl: string }> {
  if (!read) {
    return fetchHttpsText(url, {
      what,
      key: setting,
      accept: 'text/html, application/xhtml+xml;q=0.9',
      expected: 'an HTML documentation page',
      html: 'require',
    });
  }
  try {
    const finalUrl = new URL(url);
    finalUrl.hash = '';
    return { body: await read(), finalUrl: finalUrl.href };
  } catch (err) {
    // The reason can name a path on the host, so it goes to the log and not to the caller.
    console.error(`Could not read ${what}:`, err);
    throw new ResolveError(`Could not read ${what}.`);
  }
}

interface ReadPage {
  source: GuidanceSource;
  chunks: Chunk[];
  heading: string | null;
  title: string | null;
}

async function readGuidancePage(page: ReadablePage): Promise<ReadPage> {
  const { url } = page;
  const { body, finalUrl } = await loadHtml(page);
  const { sections, hasPasswordField, heading, title } = readPage(body);
  // `url` is fetched as configured; only its redacted form is returned to the client.
  const cited = redactUrl(url);
  const chunks = sections.flatMap((s) => toChunks(s, cited));
  const length = chunks.reduce((sum, c) => sum + c.text.length, 0);
  const requested = new URL(url);
  requested.hash = '';
  const via = finalUrl === requested.href ? '' : ` (redirected to ${redactUrl(finalUrl)})`;
  if (hasPasswordField && length < 500) {
    throw new ResolveError(`${redactUrl(url)}${via} returned what looks like a sign-in page. Pages behind a login are not supported.`);
  }
  if (length < MIN_PAGE_TEXT) {
    throw new ResolveError(
      `${redactUrl(url)}${via} has no readable guidance in its HTML. The page may build its content with JavaScript, ` +
        `which this server does not run. Configure a page whose HTML contains the text.`,
    );
  }
  return { source: { url: cited, ...(via ? { redirectedTo: redactUrl(finalUrl) } : {}) }, chunks, heading, title };
}

export const toSection = ({ path, text, source }: Chunk, matched?: string[]): GuidanceSection => ({
  heading: path.at(-1) ?? null,
  path,
  excerpt: text,
  source,
  ...(matched ? { matched } : {}),
});

const headingsOf = (chunks: Chunk[]): string => unique(chunks.map((c) => c.path.at(-1) ?? '').filter(Boolean)).join(', ');

/** Excerpts from the pages configured for one component on one platform, optionally only those matching a query. */
export async function getDesignGuidance(request: GuidanceRequest, opts: ConfigSource | BundledGuidance): Promise<Guidance> {
  const { pages: available, listedIn } = await loadPages(opts);
  const pages = selectPages(available, listedIn, request);
  const results = await Promise.allSettled(
    pages.map((p) => readGuidancePage({ ...p, what: `${p.component} guidance for ${p.platform}` })),
  );
  const read = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  const problems = results.flatMap((r) => (r.status === 'rejected' ? [(r.reason as Error).message] : []));
  if (!read.length) throw new ResolveError(problems.join('\n'));

  const chunks = read.flatMap((r) => r.chunks);
  const query = request.query?.trim();
  const { component, platform } = pages[0];
  const messages = problems.map((p) => `Incomplete: ${p}`);
  let sections: GuidanceSection[];

  if (query) {
    const matches = search(chunks, query, `${component} ${platform}`);
    sections = matches.slice(0, MAX_MATCHES).map((m) => toSection(m.item, m.matched));
    if (!matches.length) {
      messages.push(
        `No section of the configured ${component} guidance for ${platform} matches "${query}". The query matches words, ` +
          `so other wording may help. Sections on the page: ${headingsOf(chunks) || '(no headings)'}.`,
      );
    } else if (matches.length > MAX_MATCHES) {
      messages.push(`Showing the best ${MAX_MATCHES} of ${matches.length} matches. Use a more specific query to narrow them.`);
    }
  } else {
    let total = 0;
    const cut = chunks.findIndex((c, i) => (total += c.text.length) > MAX_TOTAL && i > 0);
    const shown = cut < 0 ? chunks : chunks.slice(0, cut);
    sections = shown.map((c) => toSection(c));
    if (cut >= 0) {
      messages.push(`Left out ${chunks.length - cut} later excerpts, under: ${headingsOf(chunks.slice(cut)) || '(no headings)'}. Pass query to find them.`);
    }
  }

  return {
    component,
    platform,
    ...(query ? { query } : {}),
    sources: read.map((r) => r.source),
    count: sections.length,
    sections,
    ...(messages.length ? { message: messages.join('\n') } : {}),
  };
}

/**
 * Excerpts from the one configured page that bear on a question. The page's component and platform are not
 * configured, so a question about another one gets no excerpts instead of the nearest match (see pageScope.ts).
 */
export async function askGuidancePage(question: PageQuestion, pageUrl: string): Promise<PageGuidance> {
  const query = question.query.trim();
  const { source, chunks, heading, title } = await readGuidancePage({ url: pageUrl, setting: ENV.guidancePageUrl });
  const scope = scopePage({ heading, title, sections: chunks }, { ...question, query });
  const matches = search(scope.sections, query, scope.subject);
  const messages = [...scope.notes];
  if (!matches.length) {
    if (scope.sections.length) messages.unshift('No section of the configured page matches the question.');
    messages.push(
      `The configured guidance does not establish an answer; say so instead of answering from another source as if it did. ` +
        `Sections on the page: ${headingsOf(chunks) || '(no headings)'}.`,
    );
  } else if (matches.length > MAX_MATCHES) {
    messages.push(`Showing the best ${MAX_MATCHES} of ${matches.length} matches. Use a more specific question to narrow them.`);
  }
  return {
    query,
    ...(question.component ? { component: question.component } : {}),
    ...(question.platform ? { platform: question.platform } : {}),
    sources: [{ ...source, ...(scope.pageName ? { title: scope.pageName } : {}) }],
    count: Math.min(matches.length, MAX_MATCHES),
    sections: matches.slice(0, MAX_MATCHES).map((m) => toSection(m.item, m.matched)),
    ...(scope.notOnPage.length ? { notOnPage: scope.notOnPage } : {}),
    ...(messages.length ? { message: messages.join(' ') } : {}),
  };
}
