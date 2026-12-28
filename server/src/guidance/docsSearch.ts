import type { Chunk } from './guidance.js';
import { componentsIn, platformsIn, squash } from './pageScope.js';
import { stem, wordList, wordsOf } from './search.js';

/**
 * Ranks what was found across a whole design system. A question about a task rarely uses the words
 * the guidance does ("pick several" / "checkbox"), so besides the question's own words this accepts
 * related ones from the short list below, at a lower value. It is still a word search: the agent
 * judges whether an excerpt answers the question.
 */

/** Interface words that stand for each other in questions and guidance. General English UI terms, not any one system's. */
const RELATED = [
  'delete deletion remove removal erase wipe destroy destructive destruction irreversible permanent danger dangerous',
  'confirm confirmation confirming acknowledge reconfirm',
  'choose choice pick select selection option checkbox radio tick check multiselect',
  'several multiple many various checkbox multiselect',
  'single exclusive radio',
  'on off enable toggle switch',
  'action button cta press click tap submit',
  'dialog modal popup popover overlay sheet drawer',
  'error invalid fail failure validation mistake problem',
  'message alert notification notify banner toast snackbar',
  'loading load progress wait spinner skeleton',
  'navigation navigate menu tab breadcrumb sidebar',
  'field input form textbox entry',
  'label wording copy text phrase write',
  'color colour hue tint',
  'spacing space gap margin padding distance',
  'disabled disable unavailable inactive',
  'primary main emphasis prominent important',
  'date calendar day',
  'icon glyph symbol pictogram',
  'image picture photo illustration',
  'accessibility accessible a11y contrast',
  'setting preference configuration',
  'empty blank nothing',
].map((group) => new Set(group.split(' ').map(stem)));

/** Words that describe the asker's situation and not what guidance is needed. Added to the usual filler words. */
const SITUATION = new Set(
  (
    'let lets letting someone somebody anyone people person user users customer screen page view app application product present ' +
    'show showing make makes making need needs want wants have having way ways best right correct thing things cite cited source ' +
    'sources guidance guideline guidelines design system rule rules say says tell work works handle like please help new add our setting settings control component pattern'
  )
    .split(' ')
    .map(stem),
);

/** Ways to say "several", whose own words ("number", "more") would find something else. */
const SEVERAL = /\b(?:any (?:number|amount|combination)|as many|(?:one|zero|none) or more|more than one|a few)\b/gi;

/** "Lay it out" asks about layout, which neither "lay" nor "out" would find. */
const LAY_OUT = /\b(?:lay|laid|laying)\s+(?:(?:it|them|this|these|that|those|everything)\s+)?out\b/gi;

/** A sentence that asks, as opposed to one that sets the scene for a question. */
const ASKS = /\?\s*$|^\s*(?:which|what|how|when should|where|why|should|can|do|does|is|are)\b/i;
/** What a question asks for: "which icon", "what kind of label", "how loud". */
const ASKED_FOR = /\b(?:(?:which|what)\s+(?:(?:kinds?|types?|sorts?)\s+of\s+)?|how\s+(?!many\b|much\b|long\b|often\b))([\p{L}-]+)/giu;
const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });

/** Reference tables for developers. They use the question's words without saying when or how to use anything. */
const REFERENCE = /^(?:props?|properties|attributes|api|css variables|installation|import|tokens?)\b/i;
const REFERENCE_VALUE = 0.4;

/** Component names that are more often ordinary words: "select several topics", "link two accounts". */
export const EVERYDAY = new Set(['select', 'link', 'input', 'switch', 'toggle', 'table', 'tab', 'rating', 'menu', 'card', 'alert'].map(stem));

/** An exact word counts fully, a related one this much. */
const RELATED_VALUE = 0.6;
/** What is asked for counts this much toward coverage where the text only mentions it once, in passing. */
const PASSING_VALUE = 0.5;
const HEADING_VALUE = 1.5;
/** How much of the question's weight an excerpt must cover to be evidence. */
const MIN_COVERAGE = 0.28;
/** An excerpt this far below the best one is left out. */
const MIN_OF_BEST = 0.45;

export interface Term {
  word: string;
  stem: string;
  related: Set<string>;
  /** Only a sentence that sets the scene has it: "Our signup form lists interests. Which control should we use?" */
  scene: boolean;
  /** It is what the question asks for: "which icon", "how loud". */
  askedFor: boolean;
}

/** The words of a question that say what guidance is needed. */
export function questionTerms(query: string): Term[] {
  const question = query.replace(SEVERAL, 'several').replace(LAY_OUT, 'layout');
  const all = [...wordsOf(question)];
  const specific = all.filter(([s]) => !SITUATION.has(s));
  const asking = [...sentences.segment(question)].map(({ segment }) => segment).filter((text) => ASKS.test(text)).join('\n');
  const asked = wordsOf(asking);
  const askedFor = wordsOf([...asking.matchAll(ASKED_FOR)].map(([, word]) => word).join(' '));
  return (specific.length ? specific : all).map(([s, word]) => ({
    word,
    stem: s,
    related: new Set(RELATED.filter((group) => group.has(s)).flatMap((group) => [...group])),
    scene: asking !== '' && !asked.has(s),
    askedFor: askedFor.has(s),
  }));
}

/** How well a set of words matches one term: 1 for the word itself, less for a related one, 0 for neither. */
function value(term: Term, words: { has(stem: string): boolean }): number {
  if (words.has(term.stem)) return 1;
  for (const r of term.related) if (words.has(r)) return RELATED_VALUE;
  return 0;
}

/** How promising a page looks from its link text and address alone. */
export function nameScore(name: string, terms: Term[]): number {
  const words = wordsOf(name);
  return terms.reduce((sum, t) => sum + value(t, words), 0);
}

export interface SiteChunk extends Chunk {
  /** Position of the chunk's page in the list of pages read. */
  page: number;
  /** What the page calls itself. */
  pageName: string;
  /** Platforms the page's name and address declare; none if it does not say. */
  platforms: string[];
}

export interface Evidence {
  chunk: SiteChunk;
  score: number;
  /** The question's words found, by themselves or as a related word. */
  matched: string[];
  /** Those of them that are only names in a list, such as an icon's. A name says nothing about when or how. */
  onlyNamed: string[];
}

/** Headings of change logs. A bare "history" is not one: "Order history" can be a pattern. */
const CHANGE_LOG = /\b(?:(?:recent|latest) (?:changes|updates)|change ?logs?|(?:change|version|revision|release) history|release notes|what['’]s new)$/i;

/** A question about what changed and when, as opposed to how something is used now. */
const ABOUT_CHANGES =
  /\b(?:change ?logs?|(?:change|version|revision|release) history|release notes|releases?|versions?|v\d+|(?:recent|latest) (?:changes|updates)|changed|changes (?:to|in|made|since)|what['’]s new|new in|introduced|deprecat\w+|(?:when|since when) (?:was|were|did)|migrat\w+|upgrad\w+)\b/i;

export const isChangeHistory = ({ path, pageName }: Pick<SiteChunk, 'path' | 'pageName'>): boolean =>
  [pageName, ...path].some((h) => CHANGE_LOG.test(h.trim()));
export const asksAboutChanges = (query: string): boolean => ABOUT_CHANGES.test(query);

/** True for a table of props or a code sample, as opposed to prose. */
const isReference = ({ path, text }: SiteChunk): boolean =>
  path.some((h) => REFERENCE.test(h)) || (text.match(/[{}<>=;%$]/g)?.length ?? 0) > text.length * 0.03;

/** Fewest lines, and the share of them that must be bare names, for a text to be a list of names. */
const MIN_NAMES = 8;
const NAMES_SHARE = 0.9;
const isName = (line: string): boolean => !/[.:;?!|]/.test(line) && wordList(line).length <= 4;

/**
 * The parts of a text in which words count as being together. That is all of it, unless it is a long list of
 * names, such as an icon library's: there "Retry failed" and "Video play" have nothing to do with each other.
 */
function partsOf(text: string): string[] {
  const lines = text.split('\n').filter((l) => l.trim());
  return lines.length >= MIN_NAMES && lines.filter(isName).length >= lines.length * NAMES_SHARE ? lines : [text];
}

/** The platforms a chunk is for: those its own headings name, else its page's. */
export function chunkPlatforms(chunk: SiteChunk): string[] {
  const own = platformsIn(chunk.path.filter((h) => h !== chunk.pageName).join('\n'));
  return own.length ? own : chunk.platforms;
}

/** The chunks that bear on a question, best first. Empty when none covers enough of it. */
export function rankEvidence(chunks: SiteChunk[], terms: Term[]): Evidence[] {
  const needed = Math.min(2, terms.length);
  const evidence = scoreChunks(chunks, terms).filter((e) => e.matched.length >= needed && e.coverage >= MIN_COVERAGE);
  const best = evidence[0]?.score ?? 0;
  return evidence.filter((e) => e.score >= best * MIN_OF_BEST);
}

/** Every chunk with at least one of the question's words, best first. */
function scoreChunks(chunks: SiteChunk[], terms: Term[]): Array<Evidence & { coverage: number }> {
  if (!terms.length || !chunks.length) return [];
  const indexed = chunks.map((chunk) => ({
    chunk,
    text: wordsOf(chunk.text),
    heading: wordsOf([chunk.pageName, ...chunk.path].join(' ')),
  }));
  const frequency = terms.map((t) => indexed.filter((i) => value(t, i.text) || value(t, i.heading)).length);
  // Rare words say more. A word found nowhere weighs the most, so a question the site does not cover stays uncovered.
  // The exception is a word that only sets the scene, which guidance has no reason to use. It is ignored, unless
  // what is asked for is itself found nowhere: then the rest of the scene must not pass for an answer.
  const askedForIsFound = terms.every((t, i) => !t.askedFor || frequency[i] > 0);
  const weights = terms.map((t, i) =>
    t.scene && !frequency[i] && askedForIsFound ? 0 : Math.min(3, Math.log(1 + chunks.length / Math.max(frequency[i], 0.5))),
  );
  const total = weights.reduce((a, b) => a + b, 0);
  if (!total) return [];
  return indexed
    .map(({ chunk, text, heading }) => {
      const parts = partsOf(chunk.text);
      const inOrder = wordList(chunk.text);
      const best = parts
        .map((part) => scorePart(terms, weights, parts.length > 1 ? wordsOf(part) : text, heading, inOrder))
        .reduce((a, b) => (b.score > a.score ? b : a));
      const onlyNamed = parts.length > 1 ? terms.filter((t) => best.matched.includes(t.word) && !value(t, heading)).map((t) => t.word) : [];
      return { chunk, matched: best.matched, onlyNamed, score: isReference(chunk) ? best.score * REFERENCE_VALUE : best.score, coverage: best.covered / total };
    })
    .filter((e) => e.matched.length > 0)
    .sort((a, b) => b.score - a.score);
}

function scorePart(terms: Term[], weights: number[], text: Map<string, string>, heading: Map<string, string>, inOrder: Array<{ stem: string }>) {
  const matched: string[] = [];
  let covered = 0;
  let score = 0;
  terms.forEach((t, i) => {
    const inText = value(t, text);
    const inHeading = value(t, heading);
    const best = Math.max(inText, inHeading);
    if (!best) return;
    matched.push(t.word);
    const inPassing = t.askedFor && !inHeading && inOrder.filter((w) => w.stem === t.stem || t.related.has(w.stem)).length < 2;
    covered += weights[i] * best * (inPassing ? PASSING_VALUE : 1);
    score += weights[i] * Math.max(inText, inHeading * HEADING_VALUE);
  });
  return { matched, covered, score };
}

/** True if one sentence has every word of a name of several words: "a file fails to upload" for "file upload". */
export function usesWordsOf(name: string, text: string): boolean {
  const wanted = [...wordsOf(name).keys()];
  return wanted.length > 1 && [...sentences.segment(text)].map(({ segment }) => wordsOf(segment)).some((words) => wanted.every((s) => words.has(s)));
}

/** The components some guidance refers to, most mentioned first: name as compared → name as written. */
export function componentsNamed(evidence: Evidence[]): Map<string, string> {
  const counts = new Map<string, { words: string; n: number }>();
  for (const { chunk } of evidence) {
    for (const [key, words] of componentsIn(chunk.text)) if (!EVERYDAY.has(key)) counts.set(key, { words, n: (counts.get(key)?.n ?? 0) + 1 });
  }
  return new Map([...counts].sort(([, a], [, b]) => b.n - a.n).map(([key, { words }]) => [key, words]));
}

/** True if a name is that of the component and nothing more: "Button", "Buttons" or "Button component", not "Button group". */
export const isNamed = (name: string, component: string): boolean =>
  squash(name.replace(/\b(?:components?|preview|usage|guidelines)\b/gi, '')) === component;

/**
 * What a component's own page adds to guidance that refers to it. A pattern says "use the outline button"
 * and the button page says what outline means, so a section counts when the guidance uses its heading's
 * words, or when it has two of the question's words itself.
 */
export function supporting(guidance: Evidence[], ofComponent: SiteChunk[], terms: Term[]): Evidence[] {
  const said = wordsOf(guidance.map((e) => e.chunk.text).join('\n'));
  const scored = new Map(scoreChunks(ofComponent, terms).map((e) => [e.chunk, e]));
  return ofComponent
    .map((chunk) => {
      const own = chunk.path.at(-1) ?? '';
      const referred = own !== chunk.pageName && [...wordsOf(own).keys()].some((s) => said.has(s));
      const { score = 0, matched = [], onlyNamed = [] } = scored.get(chunk) ?? {};
      return { chunk, matched, onlyNamed, score, referred };
    })
    .filter((e) => e.referred || e.matched.length >= 2)
    .sort((a, b) => Number(b.referred) - Number(a.referred) || b.score - a.score);
}
