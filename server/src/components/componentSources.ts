import path from 'node:path';
import { z } from 'zod';
import {
  ComponentCatalogDocument,
  loadConfig,
  packagesFrom,
  type ComponentMapping,
  type ConfigSource,
  type DesignSystemConfig,
} from '../config.js';
import { fetchHttpsText, redactUrl } from '../shared/fetchUrl.js';
import { discoverNpmLibrary, LibraryError } from './npmLibrary.js';
import { loadStorybook, storybookBase, type StorybookComponent } from './storybook.js';
import { ResolveError } from '../shared/errors.js';

export interface CatalogEntry {
  mapping: ComponentMapping;
  /** Where the mapping came from: the config file (relative to the project root), the catalog URL, or "library <package>". */
  source: string;
  /** How it was configured: an intent written by hand (inline or catalog), or a component discovered from a library. */
  origin: 'inline' | 'catalog' | 'library';
  /** The component's page in the library's Storybook, when one is configured and documents it. */
  docs?: string;
}

export interface Catalog {
  config: DesignSystemConfig;
  /**
   * Intent → mapping. Discovered library components are keyed by their name in
   * kebab-case ("ActionIcon" → "action-icon"). Precedence, lowest first:
   * library, catalog, inline.
   */
  entries: Map<string, CatalogEntry>;
  /** Intent → the library components of the same name that `entries` leaves out, from other packages. */
  others: Map<string, CatalogEntry[]>;
  /** Problems that hid part of the catalog without failing the call, e.g. a library that is not installed. */
  warnings: string[];
}

/** "ActionIcon" → "action-icon", "QRCode" → "qr-code". */
export function toIntent(componentName: string): string {
  return componentName
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
    .toLowerCase();
}

type Opts = ConfigSource;

async function fetchCatalog(url: string): Promise<Record<string, ComponentMapping>> {
  const { body, contentType } = await fetchHttpsText(url, {
    what: 'the component catalog',
    key: 'catalog.url',
    accept: 'application/json, text/plain;q=0.8',
    expected: 'component catalog JSON',
  });
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    throw new ResolveError(
      `${redactUrl(url)} returned Content-Type ${contentType}, which is not JSON. ` +
        'catalog.url must return JSON with a "components" map, as in design-system.json.',
    );
  }
  const parsed = ComponentCatalogDocument.safeParse(json);
  if (!parsed.success) {
    throw new ResolveError(
      `${redactUrl(url)} is not a valid component catalog. It must be JSON with a "components" map, as in design-system.json: ` +
        z.prettifyError(parsed.error),
    );
  }
  if (Object.keys(parsed.data.components).length === 0) {
    throw new ResolveError(`${redactUrl(url)} is a component catalog with no components in its "components" map.`);
  }
  return parsed.data.components;
}

/**
 * The single place component mappings are read from, used by resolve_component,
 * list_components and the review prompt. Reads the config (and fetches the
 * catalog URL, if any) on every call, so changes apply without a restart.
 */
export async function loadCatalog(opts: Opts): Promise<Catalog> {
  const config = await loadConfig(opts);
  const entries = new Map<string, CatalogEntry>();
  const others = new Map<string, CatalogEntry[]>();
  const warnings: string[] = [];
  const setAside = (intent: string, entry: CatalogEntry) => others.set(intent, [...(others.get(intent) ?? []), entry]);
  /** Puts a hand-written mapping over a discovered component, which stays available by package. */
  const override = (intent: string, entry: CatalogEntry) => {
    const replaced = entries.get(intent);
    if (replaced?.origin === 'library' && replaced.mapping.package !== entry.mapping.package) setAside(intent, replaced);
    entries.set(intent, entry);
  };

  for (const lib of config.library ?? []) {
    const pkg = lib.package;
    // Both sources are read together; either can fail without hiding the other.
    const [npm, storybook] = await Promise.allSettled([
      discoverNpmLibrary(packagesFrom(opts), pkg, opts.hosted && opts.projectRoot),
      lib.storybook ? loadStorybook(lib.storybook) : Promise.resolve<StorybookComponent[]>([]),
    ]);
    for (const r of [npm, storybook]) {
      if (r.status === 'rejected' && !(r.reason instanceof LibraryError || r.reason instanceof ResolveError)) {
        throw r.reason;
      }
    }
    if (npm.status === 'rejected') {
      warnings.push(
        storybook.status === 'fulfilled' && storybook.value.length
          ? `library ${pkg} is not installed in ${packagesFrom(opts)} (or has no type declarations), so its components ` +
              `are listed from its Storybook with unknown versions. Run npm install ${pkg} there.`
          : npm.reason.message,
      );
    }
    if (storybook.status === 'rejected') warnings.push(storybook.reason.message);
    const docs = new Map(storybook.status === 'fulfilled' ? storybook.value.map((c) => [c.name, c.docs]) : []);

    // The installed package's type declarations are the source of truth for what can be imported.
    // Without them (package not installed), the Storybook's components are listed with an unknown version.
    const names =
      npm.status === 'fulfilled'
        ? npm.value.components.map((c) => c.name)
        : [...docs.keys()];
    const source =
      npm.status === 'fulfilled' || !lib.storybook
        ? (opts.hosted?.librarySource(pkg) ?? `library ${pkg}`)
        : `storybook ${storybookBase(lib.storybook)}`;
    for (const name of names) {
      const intent = toIntent(name);
      const doc = docs.get(name);
      const entry: CatalogEntry = {
        mapping: { package: pkg, export: name },
        source,
        origin: 'library',
        ...(doc ? { docs: doc } : {}),
      };
      // With several libraries, the first one listed wins a name clash; the others are found by package.
      const first = entries.get(intent);
      if (!first) entries.set(intent, entry);
      else if (first.mapping.package !== pkg) setAside(intent, entry);
    }
  }

  if (config.catalog) {
    const remote = await fetchCatalog(config.catalog.url);
    for (const [intent, mapping] of Object.entries(remote)) {
      override(intent, { mapping, source: redactUrl(config.catalog.url), origin: 'catalog' });
    }
  }

  const configSource = path.relative(opts.projectRoot, opts.configPath).split(path.sep).join('/');
  for (const [intent, mapping] of Object.entries(config.components)) {
    override(intent, { mapping, source: configSource, origin: 'inline' });
  }

  return { config, entries, others, warnings };
}
