import { missingWords, wordList } from './search.js';

/**
 * Decides which parts of one configured page may answer a question. The page was configured by its
 * address alone, so what it covers is read from its own heading, title and text, never from the URL.
 * Like the search, this compares words: it can refuse a question the page does answer in other words,
 * and says how to ask again.
 */

/** Names that usually mean one component. Left out: words with an everyday meaning, such as "label", "icon" or "form". */
const COMPONENTS = new Set(
  (
    'accordion,action sheet,alert,alert dialog,app bar,autocomplete,avatar,badge,banner,bottom sheet,breadcrumb,button,button group,' +
    'calendar,card,carousel,checkbox,chip,color picker,combobox,command palette,context menu,data grid,data table,date picker,' +
    'date range picker,dialog,drawer,dropdown,dropdown menu,empty state,fab,file upload,floating action button,icon button,input,link,' +
    'link button,listbox,menu,menu button,modal,nav bar,navigation bar,navigation drawer,number field,number input,pagination,' +
    'password field,popover,progress bar,progress ring,radio,radio button,radio group,rating,scrollbar,search bar,search box,' +
    'search field,segmented control,select,side nav,sidebar,skeleton,slider,snackbar,spinner,split button,stepper,switch,tab,tab bar,' +
    'table,text area,text field,text input,time picker,toast,toggle,toggle button,toolbar,tooltip,tree view'
  )
    .split(',')
    .map(squash),
);
const LONGEST_NAME = 3;

/** Platforms with their own conventions. "Windows" needs its capital: in lower case it is also an ordinary word. */
const PLATFORMS: Array<[name: string, pattern: RegExp]> = [
  ['iOS', /\b(?:ios|ipados|iphones?|ipads?|swiftui|uikit)\b/i],
  ['Android', /\b(?:android|jetpack compose)\b/i],
  ['macOS', /\b(?:macos|macs?|appkit)\b/i],
  ['Windows', /\b(?:Windows|WinUI)\b/],
  ['watchOS', /\b(?:watchos|apple watch)\b/i],
  ['Wear OS', /\bwear ?os\b/i],
  ['tvOS', /\b(?:tvos|apple tv)\b/i],
  ['visionOS', /\bvisionos\b/i],
  ['React Native', /\breact[ -]native\b/i],
  ['Flutter', /\bflutter\b/i],
  ['web', /\b(?:web|websites?|browsers?)\b/i],
];

/** "date pickers" and "DatePicker" are both "datepicker". */
export function squash(name: string): string {
  return wordList(name.replace(/([a-z0-9])([A-Z][a-z])/g, '$1 $2').replace(/-/g, ' ')).map((w) => w.stem).join('');
}

/** The components a text names: squashed name → the words as written. The longest name wins: "split button" is not "button". */
export function componentsIn(text: string): Map<string, string> {
  const words = wordList(text.replace(/([a-z0-9])([A-Z][a-z])/g, '$1 $2').replace(/-/g, ' '));
  const found = new Map<string, string>();
  for (let i = 0; i < words.length; i++) {
    for (let n = Math.min(LONGEST_NAME, words.length - i); n > 0; n--) {
      const run = words.slice(i, i + n);
      const name = run.map((w) => w.stem).join('');
      if (!COMPONENTS.has(name)) continue;
      found.set(name, run.map((w) => w.word).join(' '));
      i += n - 1;
      break;
    }
  }
  return found;
}

export const platformsIn = (text: string): string[] => PLATFORMS.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);

/** A platform given as an argument: a known one under any of its names, else the name itself. */
export function platformArgument(platform: string): string {
  return platformsIn(platform)[0] ?? PLATFORMS.find(([name]) => name.toLowerCase() === platform.toLowerCase())?.[0] ?? platform;
}

const list = (names: Iterable<string>): string => [...new Set(names)].join(', ');

export interface PageQuestion {
  query: string;
  component?: string;
  platform?: string;
}

interface Section {
  path: string[];
  text: string;
}

export interface PageScope<T> {
  /** What the page calls itself, or null. */
  pageName: string | null;
  /** The sections that may be searched for an answer. Empty when the page is not about what was asked. */
  sections: T[];
  /** Words every section is about, which say nothing about which one answers. */
  subject: string;
  /** Words of the question the page never uses. */
  notOnPage: string[];
  /** Why there are no sections, or what the sections do not establish. */
  notes: string[];
}

export function scopePage<T extends Section>(
  page: { heading: string | null; title: string | null; sections: T[] },
  { query, component, platform }: PageQuestion,
): PageScope<T> {
  const { heading, title, sections } = page;
  const inHeading = componentsIn(heading ?? '');
  const subjects = inHeading.size ? inHeading : componentsIn(title ?? '');
  // A heading such as "Usage" says less than a <title> such as "Button usage".
  const pageName = (!inHeading.size && subjects.size ? title : heading) ?? title;
  const name = pageName ?? 'without a title';
  const pageText = [heading, title, ...sections.flatMap((s) => [...s.path, s.text])].join('\n');
  const notOnPage = missingWords(query, pageText);
  const notes: string[] = [];
  const refuse = (reason: string): PageScope<T> => ({ pageName, sections: [], subject, notOnPage, notes: [reason] });

  // Platform: what the question or the argument names must be named by the page too.
  let allowed = sections;
  const asked = [...new Set([...(platform ? [platformArgument(platform)] : []), ...platformsIn(query)])];
  const onPage = platformsIn(pageText);
  const subject = list([...subjects.values(), ...wordList(heading ?? '').map((w) => w.word), ...asked]);
  const declared = platformsIn([heading, title].join('\n'));
  const mentions = (text: string, p: string) =>
    PLATFORMS.some(([known]) => known === p) ? platformsIn(text).includes(p) : !missingWords(p, text).length;
  for (const p of asked) {
    if (mentions(pageText, p)) continue;
    if (p !== 'web' || declared.length) {
      return refuse(
        `The page never mentions ${p}${onPage.length ? ` (it mentions ${list(onPage)})` : ''}, so it is not evidence for ${p}.`,
      );
    }
    notes.push('The page does not say which platform it is for.');
  }
  // One platform's note on another platform's page: only the sections that name it. Most pages are about the web anyway.
  const narrow = asked.filter((p) => p !== 'web' && !declared.includes(p) && mentions(pageText, p));
  if (asked.length && narrow.length === asked.length) {
    allowed = allowed.filter((s) => narrow.some((p) => mentions([...s.path, s.text].join('\n'), p)));
  }

  // Component: the page's own subject, or a section that covers the one asked about.
  const named = component ? componentsIn(component) : componentsIn(query);
  if (component && !named.size) named.set(squash(component), component);
  const others = [...named].filter(([key]) => !subjects.has(key));
  const asksSubject = others.length < named.size || (!!component && !!heading && squash(heading) === squash(component));
  if (named.size && !asksSubject) {
    const covers = (s: Section) =>
      others.some(([key, words]) => {
        const compound = [...subjects.keys()].some((sub) => key !== sub && key.endsWith(sub));
        const text = !subjects.size || compound ? [...s.path, s.text] : s.path;
        return COMPONENTS.has(key) ? componentsIn(text.join('\n')).has(key) : !missingWords(words, text.join('\n')).length;
      });
    allowed = allowed.filter(covers);
    if (!allowed.length) {
      return refuse(
        `The page is headed "${name}" and has no section about ${list(others.map(([, words]) => words))}, so it is not evidence for that component.`,
      );
    }
    notes.push(`The page is headed "${name}". Only sections that name ${list(others.map(([, words]) => words))} are returned.`);
  } else if (others.length && !component) {
    notes.push(`The page is about "${name}", not ${list(others.map(([, words]) => words))}. It supports only the part about "${name}".`);
  } else if (!named.size && subjects.size && notOnPage.length) {
    // Nothing ties the question to this page's component, and part of it is foreign to the page.
    return refuse(
      `The page is headed "${name}", the question does not name ${list(subjects.values())}, and the page never uses: ${notOnPage.join(', ')}. ` +
        `Ask again naming ${list(subjects.values())} only if that is what the question is about.`,
    );
  }
  if (notOnPage.length) {
    notes.push(`The page never uses these words from the question: ${notOnPage.join(', ')}. If the answer depends on them, the page does not establish it.`);
  }
  return { pageName, sections: allowed, subject, notOnPage, notes };
}
