import { ENV } from '../config.js';
import { FetchError, ResolveError } from '../shared/errors.js';
import { fetchHttpsText, redactUrl } from '../shared/fetchUrl.js';
import { DocsScope, looksLikeSignIn, pageKey, pageUrl } from './docsScope.js';
import { asksAboutChanges, componentsNamed, isChangeHistory, isNamed, nameScore, questionTerms, rankEvidence, type SiteChunk, type Term } from './docsSearch.js';
import { toChunks } from './guidance.js';
import { readPage } from './htmlSections.js';
import { platformsIn } from './pageScope.js';
import { Renderer } from './render.js';

/** Most pages read for one question. The rest are listed by name, so the agent can ask about them. */
export const MAX_PAGES = 25;
/** How many of those are held back for components that the matching guidance turns out to refer to. */
const HELD_BACK = 5;
/** Most pages whose scripts are run for one question, and how many at once. */
const MAX_RENDERS = 12;
/** Running the best pages' scripts must add this share of text for the next ones to be worth it too. */
const WORTH_MORE = 0.05;
const RENDER_BATCH = 4;
const FETCH_BATCH = 4;
/** After this many refusals (HTTP 403, 429 or 503) the site is left alone for this question. */
const MAX_REFUSALS = 3;
/** Longest one question may take. MCP clients commonly give up after 60 seconds. */
const MAX_MS = 40_000;
/** How long a page is reused, so follow-up questions do not request it again. */
const KEEP_MS = 10 * 60_000;
/** Most addresses remembered from navigation and sitemaps. */
const MAX_KNOWN = 3_000;
const MAX_SITEMAPS = 4;
/** With less text than this, a page with scripts is taken for one that builds its content with them. */
const THIN_TEXT = 400;

/** Address and link words of pages that list other pages, and of pages that hold no guidance. */
const HUBS = /\b(?:components?|patterns?|guidelines?|guidance|foundations?|principles|usage|overview|documentation|docs|library)\b/i;
const ASIDE =
  /\b(?:blog|news|changelog|releases?|release notes|what s new|careers?|jobs|legal|privacy|terms|cookies?|press|events?|community|support|contact|downloads?|roadmap|contribut\w+|history|open this example)\b/i;
/** Pages for looking up code. Read after the pages that say when and how to use something. */
const REFERENCE = /\b(?:code|api|props|specs?|specifications|nunjucks|tutorials?|migration|getting started|playground|demo|internal)\b/i;
const LOCALE = /^[a-z]{2}(?:-[a-z]{2,4})?$/i;

/** One documentation page that was read. */
export interface SitePage {
  /** The address the text came from, after redirects. */
  url: URL;
  name: string;
  chunks: SiteChunk[];
  platforms: string[];
  hasScripts: boolean;
  rendered: boolean;
  links: Link[];
  /** The HTML as fetched, kept until its scripts are run. */
  html?: string;
}

interface Link {
  url: URL;
  text: string;
}

interface Known extends Link {
  order: number;
}

export interface SiteReading {
  pages: SitePage[];
  /** Pages found but not read, most promising first. */
  unread: Link[];
  /** How many pages in scope were found, read or not. */
  found: number;
  /** Links that led outside the docs scope and were not followed. */
  outside: number;
  signIn: string[];
  /** Pages the site refused to give, which it may do when asked for many. */
  refused: string[];
  failed: string[];
  /** Why page scripts were not run, when some page has them. */
  noScripts?: string;
  /** Pages with almost no text until their scripts run, which were not run. */
  unrendered: string[];
  /** Pages found but neither read nor tried. */
  left: number;
  /** What ended the search while pages were left. */
  stoppedBy?: 'page limit' | 'time limit' | 'site refusals';
  /** Pages read from their HTML alone although they have scripts, which could add text. */
  scriptsNotRun: number;
}

/** A page's outcome: read, or why not. Kept, so a broken link is not requested for every question. */
type Outcome = SitePage | { problem: 'sign-in' | 'refused' | 'failed' | 'outside'; message: string };
const isPage = (o: Outcome): o is SitePage => !('problem' in o);

const signInProblem = (shown: string): Outcome => ({
  problem: 'sign-in',
  message: `${shown} needs signing in. Reading documentation behind a login is not supported yet.`,
});

const textLength = (page: { chunks: SiteChunk[] }): number => page.chunks.reduce((sum, c) => sum + c.text.length, 0);
/** "/components/split-button" as "components split button". */
export const wordsInPath = (u: URL): string => decodeURIComponentSafe(u.pathname).replace(/\.\w+$/, '').replace(/[/_.-]+/g, ' ').trim();

function decodeURIComponentSafe(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** What the last parts of an address may name: "/button/usage" is about "button" and "/split-button" about "split button". */
const nameInPath = (u: URL): string[] => u.pathname.split('/').filter(Boolean).slice(-2).map((s) => s.replace(/\.\w+$/, '').replace(/[_-]+/g, ' '));

/** The platforms a page's name and address declare. */
function platformsOf(name: string, url: URL): string[] {
  const address = `${url.hostname.replace(/\./g, ' ')} ${wordsInPath(url)}`;
  // In an address "windows" is always written in lower case, which platformsIn takes for the ordinary word.
  return platformsIn(`${name}\n${address.replace(/\bwindows\b/g, 'Windows')}`);
}

/** Every page's excerpts, each knowing which page it is from. */
export const chunksOf = (pages: SitePage[]): SiteChunk[] => pages.flatMap((p, page) => p.chunks.map((c) => ({ ...c, page })));

/** The browser for one question: started when first needed, and only once. */
class LazyRenderer {
  private started?: Promise<Renderer>;
  problem?: string;

  async get(): Promise<Renderer | null> {
    this.started ??= Renderer.start();
    try {
      return await this.started;
    } catch (err) {
      this.problem = (err as Error).message;
      return null;
    }
  }

  async close(): Promise<void> {
    await this.started?.then((r) => r.close()).catch(() => {});
  }
}

/** The design system at DESIGN_DOCS_URL. One per server, so pages already read are reused. */
export class DocsSite {
  readonly scope: DocsScope;
  private readonly kept = new Map<string, { at: number; outcome: Outcome }>();
  private sitemap?: { at: number; urls: URL[] };

  constructor(
    private readonly entryUrl: string,
    private readonly maxMs = MAX_MS,
  ) {
    this.scope = new DocsScope(new URL(entryUrl));
  }

  /**
   * Finds and reads the pages most likely to bear on a question: the entry page, then links and sitemap
   * addresses in the order their names match, following the links of each page read. Pages that need it,
   * and the best matches, are read again with their scripts run.
   */
  async read(query: string, platforms: string[]): Promise<SiteReading> {
    const terms = questionTerms(query);
    const signal = AbortSignal.timeout(this.maxMs);
    const endsAt = Date.now() + this.maxMs;
    const browser = new LazyRenderer();
    const { scope } = this;

    const read = new Map<string, SitePage>();
    const tried = new Set<string>();
    const known = new Map<string, Known>();
    const outside = new Set<string>();
    const signIn = new Set<string>();
    const failed = new Set<string>();
    const refused = new Set<string>();
    const aboutChanges = asksAboutChanges(query);
    let renders = 0;

    const learn = (links: Link[]) => {
      for (const { url, text } of links) {
        const key = pageKey(url);
        if (!scope.contains(url)) {
          outside.add(key);
          continue;
        }
        const seen = known.get(key);
        // The longest name says the most: "Button" over "Next".
        if (seen) seen.text = text.length > seen.text.length && text.length < 80 ? text : seen.text;
        else if (known.size < MAX_KNOWN) known.set(key, { url, text, order: known.size });
      }
    };
    const accept = (key: string, outcome: Outcome) => {
      if (!isPage(outcome)) {
        if (outcome.problem === 'outside') outside.add(key);
        else ({ 'sign-in': signIn, refused, failed })[outcome.problem].add(outcome.message);
        return;
      }
      learn(outcome.links);
      // Two addresses can redirect to one page.
      const finalKey = pageKey(outcome.url);
      tried.add(finalKey);
      // A client-side router can also change the address once its scripts run.
      if (outcome.rendered && finalKey !== key) read.delete(key);
      const before = read.get(finalKey);
      if (!before || (outcome.rendered && !before.rendered)) read.set(finalKey, outcome);
    };
    const canRender = () => renders < MAX_RENDERS && !signal.aborted;
    const visit = async (key: string, url: URL, isEntry = false) => {
      tried.add(key);
      let outcome = await this.load(key, url, signal, isEntry);
      if (!isPage(outcome) && outcome.problem === 'failed' && signal.aborted && !isEntry) {
        // Cut off by the time limit: the page was not read, but nothing is wrong with it.
        tried.delete(key);
        return outcome;
      }
      // A page that is only a shell has neither text nor links until its scripts run.
      const incomplete = isPage(outcome) && outcome.hasScripts && !outcome.rendered && (isEntry || textLength(outcome) < THIN_TEXT);
      if (incomplete && canRender()) {
        renders++;
        outcome = await this.runScripts(outcome as SitePage, browser, endsAt, isEntry);
      }
      accept(key, outcome);
      return outcome;
    };

    try {
      const entryKey = pageKey(scope.entry);
      const [entry, mapped] = await Promise.all([visit(entryKey, new URL(this.entryUrl), true), this.readSitemaps(signal)]);
      if (!isPage(entry)) throw new ResolveError(entry.message);
      learn(mapped.map((url) => ({ url, text: '' })));

      let referred: string[] = [];
      const rank = (k: Known) =>
        this.promise(k, terms, platforms) +
        (referred.some((c) => isNamed(k.text, c) || nameInPath(k.url).some((n) => isNamed(n, c))) ? 10 : 0);
      const next = () =>
        [...known]
          .filter(([key]) => !tried.has(key))
          .map(([key, k]) => ({ key, k, score: rank(k) }))
          .sort((a, b) => b.score - a.score || a.k.order - b.k.order);

      // Twice, because running scripts can reveal links, and what matches can refer to components, that the first
      // round did not know of.
      for (const limit of [MAX_PAGES - HELD_BACK, MAX_PAGES]) {
        while (read.size < limit && !signal.aborted) {
          const batch = next().slice(0, Math.min(FETCH_BATCH, limit - read.size));
          // Failed pages count against a budget of their own, so a site of broken links ends too.
          if (!batch.length || tried.size > MAX_PAGES * 2 || refused.size >= MAX_REFUSALS) break;
          await Promise.all(batch.map(({ key, k }) => visit(key, k.url)));
        }
        const best = this.worthRendering([...read], terms);
        for (let i = 0; i < best.length && canRender(); i += RENDER_BATCH) {
          let added = false;
          await Promise.all(
            best.slice(i, i + RENDER_BATCH).map(async ([key, page]) => {
              renders++;
              const after = await this.runScripts(page, browser, endsAt, false);
              added ||= isPage(after) && textLength(after) > textLength(page) * (1 + WORTH_MORE);
              accept(key, after);
            }),
          );
          // Most sites have their whole text in the HTML. Once the best matches show that, the rest need no browser.
          if (!added) break;
        }
        const usable = chunksOf([...read.values()]).filter((c) => aboutChanges || !isChangeHistory(c));
        referred = [...componentsNamed(rankEvidence(usable, terms).slice(0, 5)).keys()].slice(0, 4);
      }

      const pages = [...read.values()];
      const left = next();
      const stoppedBy =
        refused.size >= MAX_REFUSALS ? 'site refusals' : signal.aborted ? 'time limit' : 'page limit';
      const withScripts = pages.filter((p) => p.hasScripts && !p.rendered);
      return {
        pages,
        left: left.length,
        ...(left.length ? { stoppedBy } : {}),
        scriptsNotRun: withScripts.length,
        unread: left.filter(({ k, score }) => score > 0 && !ASIDE.test(`${k.text} ${wordsInPath(k.url)}`)).map(({ k }) => ({ url: k.url, text: k.text })),
        found: new Set([...known.keys(), ...read.keys()]).size,
        outside: outside.size,
        signIn: [...signIn],
        refused: [...refused],
        failed: [...failed],
        ...(browser.problem && withScripts.length ? { noScripts: browser.problem } : {}),
        unrendered: withScripts.filter((p) => textLength(p) < THIN_TEXT).map((p) => redactUrl(p.url.href)),
      };
    } finally {
      await browser.close();
    }
  }

  /** How likely a page is to help, from its link text and address: the question's words, then pages that list others. */
  private promise({ url, text }: Known, terms: Term[], platforms: string[]): number {
    const inScope = new URL(url.pathname.slice(this.scope.prefix.length - 1) || '/', url);
    const name = `${text} ${wordsInPath(inScope)}`;
    let score = 2 * nameScore(name, terms);
    if (HUBS.test(name)) score += 1.5;
    if (ASIDE.test(name)) score -= 4;
    if (REFERENCE.test(name)) score -= 1.5;
    if (platforms.length) {
      const declared = platformsOf(name, url);
      if (declared.length) score += declared.some((p) => platforms.includes(p)) ? 2 : -3;
    }
    // Translations repeat the same pages. The entry's own language is part of the scope or of its links.
    if (inScope.pathname.split('/').some((s) => LOCALE.test(s) && !/^(?:en(?:-.*)?|ui|ux|js|ai|qa)$/i.test(s))) score -= 2;
    return score - inScope.pathname.split('/').filter(Boolean).length * 0.1;
  }

  /** The pages to read again with their scripts run: those that match the question as far as can be seen. */
  private worthRendering(pages: Array<[string, SitePage]>, terms: Term[]): Array<[string, SitePage]> {
    const all = pages.map(([, p]) => p);
    const best = new Map<number, number>();
    for (const { chunk, score } of rankEvidence(chunksOf(all), terms)) best.set(chunk.page, Math.max(best.get(chunk.page) ?? 0, score));
    return pages
      .map((entry, i) => ({ entry, score: (best.get(i) ?? 0) + nameScore(`${entry[1].name} ${wordsInPath(entry[1].url)}`, terms) }))
      .filter(({ entry: [, p], score }) => score > 0 && p.hasScripts && !p.rendered)
      .sort((a, b) => b.score - a.score)
      .map(({ entry }) => entry);
  }

  private keep(key: string, outcome: Outcome): Outcome {
    this.kept.set(key, { at: Date.now(), outcome });
    return outcome;
  }

  /** The addresses in the site's sitemap that are in scope. A site without one is normal, so problems are ignored. */
  private async readSitemaps(signal: AbortSignal): Promise<URL[]> {
    if (this.sitemap && Date.now() - this.sitemap.at < KEEP_MS) return this.sitemap.urls;
    const { scope } = this;
    const { origin } = scope.entry;
    const locations = async (url: string): Promise<{ index: boolean; urls: URL[] } | null> => {
      try {
        const { body } = await fetchHttpsText(url, {
          what: 'the sitemap',
          key: ENV.docsUrl,
          accept: 'application/xml, text/xml',
          expected: 'a sitemap',
          html: 'allow',
          // A sitemap for the whole host may sit above the docs path; the pages it lists are still held to the scope.
          refuseRedirect: (next) => (scope.sameSite(next) ? null : 'is on another site'),
          signal,
        });
        const urls = [...body.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)/gi)]
          .map(([, loc]) => loc.replace(/&amp;/g, '&'))
          .filter((loc) => URL.canParse(loc))
          .map((loc) => new URL(loc));
        return { index: /<sitemapindex\b/i.test(body), urls };
      } catch {
        return null;
      }
    };
    let found: URL[] = [];
    for (const url of new Set([`${origin}${scope.prefix}sitemap.xml`, `${origin}/sitemap.xml`])) {
      const map = await locations(url);
      if (!map) continue;
      const lists = map.index
        ? await Promise.all(
            map.urls
              .filter((u) => scope.sameSite(u))
              .sort((a, b) => Number(scope.contains(b)) - Number(scope.contains(a)))
              .slice(0, MAX_SITEMAPS)
              .map((u) => locations(u.href)),
          )
        : [map];
      found = lists.flatMap((l) => (l && !l.index ? l.urls : []));
      if (found.length) break;
    }
    const urls = found.flatMap((u) => pageUrl(u.href, u) ?? []).filter((u) => scope.contains(u));
    if (!signal.aborted) this.sitemap = { at: Date.now(), urls };
    return urls;
  }

  /** A page as its HTML has it, or as it was already read within KEEP_MS. */
  private async load(key: string, url: URL, signal: AbortSignal, isEntry: boolean): Promise<Outcome> {
    const kept = this.kept.get(key);
    if (kept && Date.now() - kept.at < KEEP_MS) return kept.outcome;
    const shown = redactUrl(url.href);
    try {
      const { body, finalUrl } = await fetchHttpsText(url.href, {
        what: 'the design documentation',
        key: ENV.docsUrl,
        accept: 'text/html, application/xhtml+xml;q=0.9',
        expected: 'an HTML documentation page',
        html: 'require',
        refuseRedirect: this.scope.refuseRedirect,
        signal,
      });
      const outcome = this.toPage(body, new URL(finalUrl), url, false, isEntry);
      return isEntry && !isPage(outcome) ? outcome : this.keep(key, outcome);
    } catch (err) {
      const outcome = this.explain(err as Error, shown, isEntry);
      // The entry is always tried again, and running out of time says nothing about the page.
      const passing = !isPage(outcome) && outcome.problem === 'refused';
      return isEntry || passing || signal.aborted ? outcome : this.keep(key, outcome);
    }
  }

  /** Why a page could not be read, in words that say what to do about it. */
  private explain(err: Error, shown: string, isEntry: boolean): Outcome {
    const { status, refusedRedirect } = err instanceof FetchError ? err.reason : {};
    if (status === 401 || (refusedRedirect && looksLikeSignIn(refusedRedirect))) return signInProblem(shown);
    if (status === 403 || status === 429 || status === 503) {
      return {
        problem: 'refused',
        message:
          `${shown} refused access (HTTP ${status}). ` +
          (status === 403 ? 'It may need signing in, which is not supported yet, or the site may limit automated readers.' : 'Try again in a few minutes.'),
      };
    }
    if (refusedRedirect) {
      return {
        problem: 'outside',
        message: isEntry
          ? `${err.message} If your design system is there, set ${ENV.docsUrl} to ${redactUrl(refusedRedirect.href)}.`
          : err.message,
      };
    }
    return { problem: 'failed', message: err.message };
  }

  private toPage(html: string, url: URL, requested: URL, rendered: boolean, isEntry: boolean): Outcome {
    const page = readPage(html);
    const name = page.heading ?? page.title ?? wordsInPath(url);
    const platforms = platformsOf(name, url);
    const cited = redactUrl(url.href);
    const chunks = page.sections
      .flatMap((s) => toChunks(s, cited))
      .map((c): SiteChunk => ({ ...c, page: 0, pageName: name, platforms }));
    // A design system may well document its own sign-in pattern, so a word in the address or heading is not enough.
    const length = textLength({ chunks });
    const wasSentThere = pageKey(url) !== pageKey(requested) && looksLikeSignIn(url);
    if (
      (page.hasPasswordField && length < 500) ||
      (wasSentThere && length < 1_000) ||
      (isEntry && length < 300 && /^(?:sign|log)[ -]?in\b/i.test(name))
    ) {
      return signInProblem(redactUrl(requested.href));
    }
    const base = page.base && URL.canParse(page.base, url) ? new URL(page.base, url) : url;
    const links = page.links.flatMap(({ href, text }) => {
      const target = /^\s*#/.test(href) ? null : pageUrl(href, base);
      return target && /^https?:$/.test(target.protocol) ? [{ url: target, text }] : [];
    });
    return { url, name, chunks, platforms, hasScripts: page.hasScripts, rendered, links, ...(rendered ? {} : { html }) };
  }

  /** The page after its scripts ran, or the page as it was if they could not be run. */
  private async runScripts(page: SitePage, browser: LazyRenderer, endsAt: number, isEntry: boolean): Promise<Outcome> {
    const renderer = await browser.get();
    const { html, ...withoutHtml } = page;
    if (!renderer || html === undefined) return page;
    // Later questions get this result under every address that led to the page.
    const replace = (outcome: Outcome): Outcome => {
      for (const [key, kept] of this.kept) if (kept.outcome === page) this.keep(key, outcome);
      return outcome;
    };
    try {
      const result = await renderer.render(page.url.href, html, endsAt - Date.now());
      const targets = result.navigations.filter((n) => URL.canParse(n)).map((n) => new URL(n));
      const url = new URL(result.url);
      const left = !this.scope.contains(url);
      if ((left && looksLikeSignIn(url)) || targets.some(looksLikeSignIn)) {
        return replace(signInProblem(redactUrl(page.url.href)));
      }
      url.hash = '';
      const outcome = this.toPage(result.html, left ? page.url : url, page.url, true, isEntry);
      if (!isPage(outcome)) return replace(outcome);
      const links = [...outcome.links, ...page.links, ...targets.map((t) => ({ url: pageUrl(t.href, t) ?? t, text: '' }))];
      // Scripts that fail can empty a page that was complete without them.
      const lost = textLength(outcome) < textLength(page) / 2;
      return replace({ ...(lost ? withoutHtml : outcome), links, rendered: true });
    } catch (err) {
      console.error(`Could not run the scripts of ${redactUrl(page.url.href)}: ${(err as Error).message.split('\n')[0]}`);
      return page;
    }
  }
}
