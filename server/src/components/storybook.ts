import path from 'node:path';
import { ResolveError } from '../shared/errors.js';
import { fetchHttpsText, redactUrl } from '../shared/fetchUrl.js';

/**
 * Reads a published Storybook's index (index.json, Storybook 7+; or
 * stories.json, Storybook 6.4+) and returns the components it documents, each
 * with a link to its docs page. Storybook does not say which npm package a
 * component comes from, so callers pair it with the library's package name.
 */

export interface StorybookComponent {
  /** Component name, e.g. "ActionList". */
  name: string;
  /** Link to the component's docs page, or its first story when it has no docs page. */
  docs: string;
}

interface IndexEntry {
  id: string;
  title: string;
  type?: string;
  componentPath?: string;
}

/** Title segments that group components rather than name one. */
const GROUP_SEGMENTS = new Set([
  'components', 'component', 'experimental', 'deprecated', 'drafts', 'draft', 'features', 'examples', 'patterns',
  'stories', 'playground', 'docs', 'guides', 'overview', 'recipes', 'internal', 'beta', 'alpha', 'labs',
  'hooks', 'helpers', 'utilities', 'utils', 'elements', 'foundations', 'tokens', 'icons',
]);
const COMPONENT_NAME = /^[A-Z][A-Za-z0-9]*$/;

/** How long a fetched index is reused; Storybook indexes can be several MB. */
const CACHE_MS = 5 * 60_000;
const cache = new Map<string, { at: number; value: Promise<StorybookComponent[]> }>();

/** The Storybook root for a link to its home page, a story (?path=...), iframe.html or index.json. */
export function storybookBase(url: string): string {
  const u = new URL(url);
  u.search = '';
  u.hash = '';
  u.pathname = u.pathname.replace(/\/(?:index\.json|stories\.json|iframe\.html|index\.html)$/, '/');
  if (!u.pathname.endsWith('/')) u.pathname += '/';
  return u.toString();
}

/** The component a story belongs to: from its component file, else from its title. */
function componentName(entry: IndexEntry): string | null {
  if (entry.componentPath) {
    const file = path.posix.basename(entry.componentPath).replace(/\.[cm]?[jt]sx?$/, '');
    const name = file === 'index' ? path.posix.basename(path.posix.dirname(entry.componentPath)) : file;
    if (COMPONENT_NAME.test(name)) return name;
  }
  for (const segment of entry.title.split('/')) {
    const s = segment.trim();
    if (COMPONENT_NAME.test(s) && !GROUP_SEGMENTS.has(s.toLowerCase())) return s;
  }
  return null;
}

async function fetchIndex(base: string, configured: string): Promise<IndexEntry[]> {
  const opts = {
    what: 'the Storybook index',
    key: 'library.storybook',
    accept: 'application/json',
    expected: "a Storybook index (index.json)",
  };
  let fetched;
  try {
    fetched = await fetchHttpsText(new URL('index.json', base).toString(), opts);
  } catch (err) {
    // Storybook 6.4–6.5 publishes stories.json instead.
    if (!(err instanceof ResolveError) || !/HTTP 404/.test(err.message)) throw err;
    fetched = await fetchHttpsText(new URL('stories.json', base).toString(), opts);
  }
  let json: { v?: number; entries?: Record<string, IndexEntry>; stories?: Record<string, IndexEntry> };
  try {
    json = JSON.parse(fetched.body);
  } catch {
    throw new ResolveError(`${redactUrl(configured)} did not return a Storybook index: ${redactUrl(fetched.finalUrl)} is not JSON.`);
  }
  const entries = json.entries ?? json.stories;
  if (!entries || typeof entries !== 'object') {
    throw new ResolveError(
      `${redactUrl(fetched.finalUrl)} is not a Storybook index: it has no "entries" (Storybook 7+) or "stories" (Storybook 6) map.`,
    );
  }
  return Object.values(entries).filter((e): e is IndexEntry => typeof e?.id === 'string' && typeof e?.title === 'string');
}

async function load(url: string): Promise<StorybookComponent[]> {
  const base = storybookBase(url);
  const entries = await fetchIndex(base, url);
  const ids = new Set(entries.map((e) => e.id));

  // For each component, the story with the shortest title is its main page (Components/ActionList, not .../Features).
  const main = new Map<string, IndexEntry>();
  for (const e of entries) {
    if (e.type && e.type !== 'story') continue;
    const name = componentName(e);
    if (!name) continue;
    const current = main.get(name);
    if (!current || e.title.length < current.title.length) main.set(name, e);
  }
  if (main.size === 0) {
    throw new ResolveError(`The Storybook at ${redactUrl(base)} lists no component stories.`);
  }

  return [...main]
    .map(([name, e]) => {
      const prefix = e.id.split('--')[0];
      const docsId = `${prefix}--docs`;
      const docs = ids.has(docsId) ? `${base}?path=/docs/${docsId}` : `${base}?path=/story/${e.id}`;
      return { name, docs };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The components a Storybook documents, cached for a few minutes per URL. */
export function loadStorybook(url: string): Promise<StorybookComponent[]> {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const value = load(url);
  cache.set(url, { at: Date.now(), value });
  value.catch(() => cache.delete(url));
  return value;
}
