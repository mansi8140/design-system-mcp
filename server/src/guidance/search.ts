/** Question and filler words, which say nothing about which section answers a query. */
const STOPWORDS = new Set(
  (
    'a about all also an and any are as at be been both but by can could did do does each either for from get go goes ' +
    'had has have how i if in into is it its me my of on one or our recommend recommended should so than that the their ' +
    'them then there these they this those to together use used uses using versus vs want was we were what when where ' +
    'which while who why will with would you your'
  ).split(' '),
);

const segmenter = new Intl.Segmenter('en', { granularity: 'word' });

/** Text as it is compared: lower case, and without the possessive ending, so "a button's label" names the button. */
const plain = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/(\p{L})['’]s\b/gu, '$1');

/** Cuts common English endings so "submitting" finds "submit" and "navigation" finds "navigate". */
export function stem(word: string): string {
  const base = word.replace(/i(?:es|ed)$/, 'y');
  const cut = base.replace(/(?:ions?|ings?|ed|es|s|e)$/, '');
  return (cut.length >= 3 ? cut : base).replace(/([^aeiou])\1$/, '$1');
}

/** The distinct words of a text: stem → the word as first written, in lower case. */
export function wordsOf(text: string, keepStopwords = false): Map<string, string> {
  const words = new Map<string, string>();
  for (const { segment, isWordLike } of segmenter.segment(plain(text))) {
    if (!isWordLike || (!keepStopwords && STOPWORDS.has(segment))) continue;
    if (!words.has(stem(segment))) words.set(stem(segment), segment);
  }
  return words;
}

/** The words of a text in order, each with its stem, question and filler words included. */
export function wordList(text: string): Array<{ word: string; stem: string }> {
  return [...segmenter.segment(plain(text))]
    .filter((s) => s.isWordLike)
    .map(({ segment }) => ({ word: segment, stem: stem(segment) }));
}

/** The query's words, without question and filler words, that a text never uses in any form. */
export function missingWords(query: string, text: string): string[] {
  const present = wordsOf(text);
  return [...wordsOf(query)].filter(([s]) => !present.has(s)).map(([, word]) => word);
}

export interface Match<T> {
  item: T;
  /** Query words found in the item. */
  matched: string[];
}

/**
 * Ranks items by how many query words they contain, rare words counting more and
 * words in the headings more again. Matches words, not meaning. An item needs a third
 * of the query's words and 40% of the best score, so one stray word is not evidence.
 * Once some item passes, an item whose own heading has a query word is kept too: a
 * question about styling something in some place is not only about the place.
 * `common` holds words every item is about, such as the component's own name; they
 * are ignored unless the query has no others.
 */
export function search<T extends { path: string[]; text: string }>(items: T[], query: string, common: string): Match<T>[] {
  const commonWords = wordsOf(common);
  let terms = [...wordsOf(query)];
  const specific = terms.filter(([s]) => !commonWords.has(s));
  if (specific.length) terms = specific;
  // A query of only filler words ("when to use") is searched as written.
  const fillerOnly = !terms.length;
  if (fillerOnly) terms = [...wordsOf(query, true)];

  const indexed = items.map((item) => ({
    item,
    text: wordsOf(item.text, fillerOnly),
    heading: wordsOf(item.path.join(' '), fillerOnly),
    ownHeading: wordsOf(item.path.at(-1) ?? '', fillerOnly),
  }));
  const weights = new Map(
    terms.map(([s]) => {
      const found = indexed.filter((i) => i.text.has(s) || i.heading.has(s)).length;
      return [s, Math.log(1 + items.length / Math.max(found, 1))];
    }),
  );
  const ranked = indexed
    .map(({ item, text, heading, ownHeading }) => {
      const hits = terms.filter(([s]) => text.has(s) || heading.has(s));
      const score = hits.reduce((sum, [s]) => sum + weights.get(s)! * (heading.has(s) ? 1.5 : 1), 0);
      return { item, matched: hits.map(([, word]) => word), score, named: hits.some(([s]) => ownHeading.has(s)) };
    })
    .filter(({ matched }) => matched.length > 0)
    .sort((a, b) => b.score - a.score);
  const isEvidence = ({ matched }: { matched: string[] }) => matched.length >= terms.length / 3;
  const best = ranked.find(isEvidence);
  if (!best) return [];
  return ranked.filter((r) => r.named || (isEvidence(r) && r.score >= best.score * 0.4)).map(({ item, matched }) => ({ item, matched }));
}
