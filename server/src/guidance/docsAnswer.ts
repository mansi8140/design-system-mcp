import { redactUrl } from '../shared/fetchUrl.js';
import { asksAboutChanges, chunkPlatforms, componentsNamed, EVERYDAY, isChangeHistory, isNamed, questionTerms, rankEvidence, supporting, usesWordsOf, type Evidence, type SiteChunk } from './docsSearch.js';
import { chunksOf, MAX_PAGES, wordsInPath, type DocsSite, type SitePage, type SiteReading } from './docsSite.js';
import { toSection, type GuidanceSection } from './guidance.js';
import { componentsIn, platformArgument, platformsIn, type PageQuestion } from './pageScope.js';

/** Most text returned: from a few pages, so a pattern and the components it uses both fit. */
const MAX_PAGES_CITED = 4;
const MAX_PER_PAGE = 3;
const MAX_SECTIONS = 8;
/** Most component pages added because the matching guidance refers to them, and sections from each. */
const MAX_SUPPORTING_PAGES = 2;
const MAX_SUPPORTING_SECTIONS = 2;
/** Most unread pages listed. */
const MAX_UNREAD = 20;
/** The entry page introduces the others, so its summaries count less than the pages themselves. */
const ENTRY_VALUE = 0.6;

interface PageRef {
  url: string;
  title: string;
}

export interface SiteGuidance {
  query: string;
  component?: string;
  platform?: string;
  /** The pages the sections come from. */
  sources: Array<PageRef & { platforms?: string[] }>;
  count: number;
  sections: GuidanceSection[];
  searched: {
    scope: string;
    pagesFound: number;
    pagesRead: PageRef[];
    pagesNotRead: number;
    /** What ended the search while pages were left. Absent when every page found was read or tried. */
    stoppedBy?: SiteReading['stoppedBy'];
    /** Links that led outside the scope and were not followed. */
    linksOutsideScope: number;
  };
  /** Pages found in the documentation but not read for this question. */
  notRead?: PageRef[];
  message?: string;
}

const list = (names: Iterable<string>): string => [...new Set(names)].join(', ');
const inWords = (names: string[], type: 'conjunction' | 'disjunction'): string => new Intl.ListFormat('en', { type }).format(names);

/** The best excerpts, from a few pages and not only the best one, best page first. */
function select(evidence: Evidence[]): Evidence[] {
  const byPage = new Map<number, Evidence[]>();
  const texts = new Set<string>();
  let count = 0;
  for (const e of evidence) {
    const { page, text } = e.chunk;
    const ofPage = byPage.get(page);
    // Sites repeat callouts across pages; one copy is enough.
    if (count >= MAX_SECTIONS || texts.has(text) || (ofPage ? ofPage.length >= MAX_PER_PAGE : byPage.size >= MAX_PAGES_CITED)) continue;
    texts.add(text);
    count++;
    byPage.set(page, [...(ofPage ?? []), e]);
  }
  return [...byPage.values()].flat();
}

/** What could have kept the answer from being found. */
function limits(reading: SiteReading, found: boolean): string[] {
  const notes: string[] = [];
  if (reading.noScripts ? reading.unrendered.length || !found : reading.unrendered.length && !found) {
    notes.push(
      `Pages that build their navigation or text with JavaScript could not be read in full` +
        `${reading.unrendered.length ? ` (${reading.unrendered.slice(0, 5).join(', ')})` : ''}: ` +
        `${reading.noScripts ?? 'their scripts failed, or there were too many to run for one question'}.`,
    );
  }
  if (reading.refused.length) {
    notes.push(`The site refused ${reading.refused.length} of the pages, so fewer were read. For example: ${reading.refused[0]}`);
  }
  if (reading.signIn.length) notes.push(...reading.signIn.slice(0, 3));
  if (reading.failed.length) notes.push(`Could not read ${reading.failed.length} of the pages, for example: ${reading.failed[0]}`);
  if (reading.stoppedBy) {
    const why = {
      'page limit': `the limit of ${MAX_PAGES} pages for one question was reached`,
      'time limit': 'the time limit for one question was reached; asking again continues from the pages already read',
      'site refusals': 'the site refused further requests',
    }[reading.stoppedBy];
    notes.push(
      `${reading.left} more pages were found but not read: ${why}.` +
        (reading.unread.length ? ' notRead lists the most promising; ask again naming one of them if it fits.' : ''),
    );
  }
  return notes;
}

/** Excerpts from anywhere in the configured design system that bear on a question. */
export async function askDocsSite({ query, component, platform }: PageQuestion, site: DocsSite): Promise<SiteGuidance> {
  const asked = [...new Set([...(platform ? [platformArgument(platform)] : []), ...platformsIn(query)])];
  const question = [query, component].filter(Boolean).join(' ');
  const reading = await site.read(question, asked);
  const { pages } = reading;
  const notes: string[] = [];

  // Another platform's rules are not evidence. A page that names no platform may apply to any.
  let chunks = chunksOf(pages);
  if (asked.length) {
    chunks = chunks.filter((c) => {
      const declared = chunkPlatforms(c);
      return !declared.length || declared.some((p) => asked.includes(p));
    });
  }

  // What a component looked like before says nothing about how to use it now.
  const past = asksAboutChanges(query) ? [] : chunks.filter(isChangeHistory);
  chunks = chunks.filter((c) => !past.includes(c));

  // A named component that no page mentions cannot be answered from pages about something else.
  const named = new Map([...componentsIn(component ?? query)].filter(([key]) => component || !EVERYDAY.has(key)));
  if (component && !named.size) named.set(component.toLowerCase(), component);
  const mentions = (key: string, words: string, text: string) =>
    componentsIn(text).has(key) || (component === words && text.toLowerCase().includes(key));
  const textOf = (c: SiteChunk) => [c.pageName, ...c.path, c.text].join('\n');
  const unnamed = [...named].filter(([key, words]) => !chunksOf(pages).some((c) => mentions(key, words, textOf(c)))).map(([, words]) => words);
  // In a question, a name can be plain words: "after a file upload fails" is answered by "when a file fails to upload".
  const reworded = component ? [] : unnamed.filter((words) => chunks.some((c) => usesWordsOf(words, c.text)));
  const absent = unnamed.filter((words) => !reworded.includes(words));

  const entryPage = pages.findIndex((p) => redactUrl(p.url.href) === redactUrl(site.scope.entry.href));
  // Platforms are handled above; a page for iOS need not repeat the word in each section.
  const all = questionTerms(question);
  const withoutPlatforms = all.filter((t) => !platformsIn(t.word === 'windows' ? 'Windows' : t.word).length);
  const terms = asked.length && withoutPlatforms.length ? withoutPlatforms : all;
  const evidence =
    named.size && absent.length === named.size
      ? []
      : rankEvidence(chunks, terms)
          .map((e) => (e.chunk.page === entryPage ? { ...e, score: e.score * ENTRY_VALUE } : e))
          .sort((a, b) => b.score - a.score);
  const chosen = select(evidence);

  // A pattern refers to components; their own pages say how to use them.
  const cited = new Set(chosen.map((e) => e.chunk.page));
  const direct = [...chosen];
  for (const [key, words] of componentsNamed(direct)) {
    if (cited.size >= MAX_PAGES_CITED || cited.size >= new Set(direct.map((e) => e.chunk.page)).size + MAX_SUPPORTING_PAGES) break;
    if ([...cited].some((i) => isNamed(pages[i].name, key))) continue;
    const ofComponent = chunks.filter((c) => isNamed(c.pageName, key) && !cited.has(c.page));
    const added = supporting(direct, ofComponent, terms).filter((e, _, all) => e.chunk.page === all[0].chunk.page);
    if (!added.length) continue;
    chosen.push(...added.slice(0, MAX_SUPPORTING_SECTIONS));
    cited.add(added[0].chunk.page);
    notes.push(`The page "${added[0].chunk.pageName}" is included because the matching guidance refers to ${words}.`);
  }

  if (chosen.length) {
    if (absent.length) notes.push(`No page read mentions ${list(absent)}; the excerpts do not cover that part.`);
    if (reworded.length) notes.push(`No page read names ${list(reworded)}, but some use those words in one sentence. Check that the excerpts are about it.`);
    if (asked.length && !chosen.some((e) => chunkPlatforms(e.chunk).length)) {
      notes.push(`The pages cited do not say which platform they are for, so nothing here is specific to ${list(asked)}.`);
    }
    const platforms = new Set([...cited].flatMap((i) => pages[i].platforms));
    if (!asked.length && platforms.size > 1) {
      notes.push(`The excerpts are for different platforms (${list(platforms)}). Use only those for the platform in question, or ask again with platform.`);
    }
    const missing = terms.filter((t) => !chosen.some((e) => e.matched.includes(t.word))).map((t) => t.word);
    if (missing.length) notes.push(`The excerpts do not mention: ${missing.join(', ')}. If the answer depends on that, the documentation read does not establish it.`);
    const onlyNamed = terms.filter((t) => !missing.includes(t.word) && !chosen.some((e) => e.matched.includes(t.word) && !e.onlyNamed.includes(t.word))).map((t) => t.word);
    if (onlyNamed.length) {
      notes.push(`The excerpts have these words only as names in a list: ${onlyNamed.join(', ')}. A name does not say when or how to do something; if the answer depends on that, the documentation read does not establish it.`);
    }
  } else {
    if (absent.length) notes.push(`No page read mentions ${list(absent)}.`);
    // A page for the platform asked about can share words with the question and still not answer it.
    const others = [...new Set(rankEvidence(chunksOf(pages), terms).flatMap((e) => chunkPlatforms(e.chunk)))].filter((p) => !asked.includes(p));
    if (asked.length && others.length) {
      notes.push(`The pages checked provided ${inWords(others, 'conjunction')} guidance. I couldn’t find ${inWords(asked, 'disjunction')} guidance in those pages.`);
    }
    notes.push(
      `Insufficient evidence: ${pages.length} pages under ${site.scope.shown} were searched (listed in searched.pagesRead) and none establishes an answer. ` +
        'The search compares words, so if the title of a listed page fits, ask once more using its words. ' +
        (reading.stoppedBy
          ? 'Otherwise say that the pages searched do not answer it. The pages not read may still cover it. '
          : 'Otherwise say that no answer was found; every page found was read or tried. ') +
        'Do not answer from another source as if the documentation said it.',
    );
    if (reading.scriptsNotRun) {
      notes.push(`${reading.scriptsNotRun} of the pages were read without running their scripts, which can add text.`);
    }
    if (rankEvidence(past, terms).length) {
      notes.push('Only change history mentions this, and it was left out because the question is about usage. Ask what changed to see it.');
    }
    if (reading.found <= 1 && reading.outside) {
      notes.push(
        `Every link on the entry page leads outside ${site.scope.shown}. If the design system is larger than that, set DESIGN_DOCS_URL to the address above it.`,
      );
    }
  }
  notes.push(...limits(reading, chosen.length > 0));

  const ref = (p: SitePage): PageRef => ({ url: redactUrl(p.url.href), title: p.name });
  const unread = reading.unread.slice(0, MAX_UNREAD).map(({ url, text }) => ({ url: redactUrl(url.href), title: text || wordsInPath(url) }));
  return {
    query,
    ...(component ? { component } : {}),
    ...(platform ? { platform } : {}),
    sources: [...cited].map((i) => ({
      ...ref(pages[i]),
      ...(pages[i].platforms.length ? { platforms: pages[i].platforms } : {}),
    })),
    count: chosen.length,
    sections: chosen.map((e) => toSection(e.chunk, e.matched)),
    searched: { scope: site.scope.shown, pagesFound: reading.found, pagesRead: pages.map(ref), pagesNotRead: reading.left, ...(reading.stoppedBy ? { stoppedBy: reading.stoppedBy } : {}), linksOutsideScope: reading.outside },
    ...(unread.length ? { notRead: unread } : {}),
    ...(notes.length ? { message: notes.join(' ') } : {}),
  };
}
