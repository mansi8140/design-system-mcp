import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { loadCatalog, toIntent, type Catalog, type CatalogEntry } from './componentSources.js';
import { candidatesFor, findUse, placeOf, readExport, type Candidate, type CodeLocation, type PackageComponent, type Place } from './componentUse.js';
import { ENV, loadConfig, MissingConfigError, packagesFrom, type ComponentMapping, type ConfigSource } from '../config.js';
import { ResolveError } from '../shared/errors.js';
import { redactUrl } from '../shared/fetchUrl.js';
import { findInPackage, LibraryError, type ExportedDeclaration, type PackageDeclarations } from './npmLibrary.js';
import { getInstalledVersion } from './packages.js';
import { declarationText, followImport, parseSource, rendered, splitPackage } from './sourceImports.js';

type Opts = ConfigSource;

interface ComponentBase {
  intent: string;
  component: string;
  package: string;
  import: string;
  /** The config file (relative to the project root) or catalog URL the mapping came from. */
  source: string;
  description?: string;
  /** The component's page in the library's Storybook. */
  docs?: string;
}

export interface ResolvedComponent extends ComponentBase {
  /** Absent for a hosted project, which knows its configured versions and has no installation. */
  installed?: true;
  versionSource?: 'project-configured';
  version: string;
  /** How the code in question names it, when it was found from an import. */
  usedAs?: UsedAs;
  /** Folder the package was looked up from, when that was not simply the project root. */
  resolvedFrom?: string;
  /** An assumption or a difference from the project's settings that the answer should mention. */
  note?: string;
}

/** A mapped component whose package is not installed in the project, so its version cannot be known. */
export interface UninstalledComponent extends ComponentBase {
  installed: false;
  version: null;
  note: string;
}

export type ListedComponent = ResolvedComponent | UninstalledComponent;

export interface ComponentList {
  count: number;
  components: ListedComponent[];
  message?: string;
}

function listKnown(names: string[], max = 20): string {
  if (!names.length) return '(none)';
  const shown = names.slice(0, max).join(', ');
  return names.length > max ? `${shown}, and ${names.length - max} more (see list_components)` : shown;
}

function importStatement(mapping: ComponentMapping): string {
  return mapping.default
    ? `import ${mapping.export} from '${mapping.package}';`
    : `import { ${mapping.export} } from '${mapping.package}';`;
}

/** Resolves one catalog entry against the packages installed in the project. */
async function resolveEntry(intent: string, entry: CatalogEntry, opts: Opts): Promise<ListedComponent> {
  const { mapping, source } = entry;
  const { hosted } = opts;
  const projectRoot = packagesFrom(opts);
  const base: ComponentBase = {
    intent,
    component: mapping.export,
    package: mapping.package,
    import: importStatement(mapping),
    source,
    ...(mapping.description ? { description: mapping.description } : {}),
    ...(entry.docs ? { docs: entry.docs } : {}),
  };
  const installed = await getInstalledVersion(projectRoot, mapping.package, hosted && projectRoot);
  if (installed && hosted) return { ...base, version: installed.version, versionSource: 'project-configured' };
  if (installed) return { ...base, installed: true, version: installed.version };
  return {
    ...base,
    installed: false,
    version: null,
    note:
      `Installed version unknown: ${mapping.package} is not installed in ${projectRoot}. ` +
      `Run npm install ${mapping.package} there before using this component.`,
  };
}

/** More than one library the app uses exports the name, and nothing says which one the team wants. */
export interface LibraryChoice {
  intent: string;
  status: 'choose-library';
  question: string;
  candidates: Candidate[];
  resolvedFrom: string;
  note: string;
}

/** A component written in the project itself, and the library components it is built from. */
export interface LocalComponent {
  intent: string;
  status: 'local-component';
  component: string;
  usedAs: UsedAs;
  declaration: { file: string };
  underlying: UnderlyingComponent[];
  resolvedFrom: string;
  note: string;
}

export interface UsedAs {
  /** The name the code uses. */
  name: string;
  /** The module the code imports it from; absent for a component declared in the same file. */
  from?: string;
  /** Project files that pass the export on. */
  through?: string[];
}

export interface UnderlyingComponent {
  component: string;
  package?: string;
  version?: string;
  import?: string;
  declaration?: { file: string };
  /** Why it could not be resolved, or that it is itself a component of the project. */
  note?: string;
}

/** What a lookup found. `decl` and `lib` are set when the component was read from its import or package directly. */
export type Found =
  | { kind: 'library'; resolved: ResolvedComponent; exportName: string; decl?: ExportedDeclaration; lib?: PackageDeclarations }
  | { kind: 'choice'; choice: LibraryChoice }
  | { kind: 'local'; local: LocalComponent; file: string; name: string; underlying: PackageComponent[] };

/** Resolves an intent, or a component name such as "ActionIcon" (looked up as "action-icon"). */
export async function resolveComponent(
  query: string,
  opts: Opts,
  pkg?: string,
  code: CodeLocation = {},
): Promise<ResolvedComponent | LibraryChoice | LocalComponent> {
  const found = await findComponent(query, opts, pkg, code);
  return found.kind === 'library' ? found.resolved : found.kind === 'choice' ? found.choice : found.local;
}

/**
 * The lookup behind resolve_component and get_component_props, so both answer about the same component.
 *
 * 1. Code that imports the component decides it, whatever the project configures.
 * 2. Otherwise the project's mapping or library preference.
 * 3. Otherwise the only library of the app that exports the name; with several, the developer is asked.
 *
 * `pkg` picks one package when several export the name.
 */
export async function findComponent(query: string, opts: Opts, pkg?: string, code: CodeLocation = {}): Promise<Found> {
  if (opts.hosted) return findConfigured(query, opts, pkg);
  const place = placeOf(code, opts);
  if (code.import !== undefined || code.file !== undefined) {
    const use = await findUse(query, code, place);
    if (use) return fromCode(query, use, opts, place, pkg);
  }

  const at: Opts = code.file ? { ...opts, lookupFrom: place.from } : opts;
  let catalog: Catalog | undefined;
  let unconfigured: MissingConfigError | undefined;
  try {
    catalog = await loadCatalog(at);
  } catch (err) {
    if (!(err instanceof MissingConfigError)) throw err;
    unconfigured = err;
  }
  const intent = catalog?.entries.has(query) ? query : toIntent(query);
  const first = catalog?.entries.get(intent);
  const mapped = first && [first, ...(catalog!.others.get(intent) ?? [])].some((c) => pkg === undefined || c.mapping.package === pkg);
  if (mapped) return findConfigured(query, at, pkg, catalog);

  if (pkg !== undefined) {
    const known = await findInPackage(place.from, pkg, (name) => toIntent(name) === toIntent(query)).catch((err) => {
      throw err instanceof LibraryError ? new ResolveError(err.message) : err;
    });
    if (!known.components.length) {
      if (first) return findConfigured(query, at, pkg, catalog);
      throw new ResolveError(`${pkg}@${known.version} is installed, but no component named "${query}" was found in its declarations.`);
    }
    return fromPackage(query, await readExport(pkg, known.components[0].name, query, place.from), place, `package ${pkg}`);
  }
  // A configured library that could not be read is named. Another one is not used in its place.
  if (catalog?.warnings.length) return findConfigured(query, at, pkg, catalog);

  const { app, candidates, missing } = await candidatesFor(query, place.from);
  const preferred = catalog?.config.library?.map((l) => l.package) ?? [];
  if (preferred.length) {
    const elsewhere = candidates.map((c) => c.package).join(', ');
    return findConfigured(query, at, pkg, catalog, elsewhere && ` ${elsewhere} exports it, but the project's configured library is ${preferred.join(', ')}. To use it anyway, pass package.`);
  }
  if (candidates.length > 1) {
    const packages = new Set(candidates.map((c) => c.package));
    return {
      kind: 'choice',
      choice: {
        intent,
        status: 'choose-library',
        question: `Which ${candidates[0].component} should I use?`,
        candidates,
        resolvedFrom: app,
        note:
          `${[...packages].join(' and ')} both export this name, and the project states no preference. ` +
          'Ask the developer this one question and wait for the answer before choosing; then call again with package.' +
          (missing.length ? ` Not checked, because not installed: ${missing.join(', ')}.` : ''),
      },
    };
  }
  if (missing.length) {
    throw new ResolveError(
      `${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} listed in ${path.join(app, 'package.json')} but not installed, so whether ${missing.length > 1 ? 'they export' : 'it exports'} "${query}" could not be checked. ` +
        `Run npm install there.${candidates.length ? ` ${candidates[0].package}@${candidates[0].version} does export it, but was not chosen in its place; pass package to use it.` : ''}`,
    );
  }
  if (candidates.length) {
    const [only] = candidates;
    return fromPackage(query, await readExport(only.package, only.component, only.component, app), { ...place, from: app }, `the only dependency of ${app} that exports it`);
  }
  if (unconfigured) {
    throw new ResolveError(`No installed dependency of ${app} exports a component named "${query}", and the project configures no library. ${unconfigured.message}`);
  }
  return findConfigured(query, at, pkg, catalog);
}

const fromPackage = (query: string, c: PackageComponent, place: Place, source: string, usedAs?: UsedAs, note?: string): Found => {
  const notes = [note, place.assumption].filter(Boolean).join(' ');
  return {
    kind: 'library',
    exportName: c.component,
    decl: c.decl,
    lib: c.lib,
    resolved: {
      intent: usedAs ? query : toIntent(query),
      component: c.component,
      package: c.package,
      import: c.import,
      source,
      installed: true,
      version: c.version,
      ...(usedAs ? { usedAs } : {}),
      resolvedFrom: place.from,
      ...(notes ? { note: notes } : {}),
    },
  };
};

/** The component that code already uses, from its import. */
async function fromCode(
  query: string,
  { origin, local, statement }: NonNullable<Awaited<ReturnType<typeof findUse>>>,
  opts: Opts,
  place: Place,
  pkg?: string,
): Promise<Found> {
  const shown = (file: string) => path.relative(opts.projectRoot, file).split(path.sep).join('/');
  if (origin.kind === 'unknown') {
    throw new ResolveError(`${local}${statement ? ` from '${statement.spec}'` : ''} could not be followed to a component: ${origin.reason}. Nothing was looked up in its place.`);
  }
  const through = origin.via.filter((file) => origin.kind !== 'local' || file !== origin.file);
  const usedAs: UsedAs = {
    name: local,
    ...(statement ? { from: statement.spec } : {}),
    ...(through.length ? { through: through.map(shown) } : {}),
  };
  if (origin.kind === 'package') {
    const name = splitPackage(origin.spec)!.name;
    if (pkg !== undefined && pkg !== name) {
      throw new ResolveError(`The code imports ${local} from '${origin.spec}', not from ${pkg}. Leave package out to ask about the code as it is.`);
    }
    // A file that passes the export on may belong to another workspace, with its own installed version.
    const last = origin.via.at(-1);
    const from = last ? path.dirname(last) : place.from;
    const found = await readExport(origin.spec, origin.exported, local, from);
    const preferred = await configuredLibraries(opts);
    const note =
      preferred.length && !preferred.includes(name)
        ? `The project's configured library is ${preferred.join(', ')}; the code imports this component from ${name}, so ${name} was checked.`
        : undefined;
    return fromPackage(query, found, { ...place, from }, `import in ${last ? shown(last) : place.assumption ? 'the snippet' : shown(place.file)}`, usedAs, note);
  }

  // Written in the project: its own props are not the library's.
  const mod = parseSource(await readFile(origin.file, 'utf8'));
  const from = path.dirname(origin.file);
  const underlying: PackageComponent[] = [];
  const listed: UnderlyingComponent[] = [];
  for (const used of rendered(declarationText(mod.code, origin.name), mod)) {
    if (used.spec === 'react') continue;
    const target = await followImport(origin.file, used.spec, used.exported);
    if (target.kind === 'local') listed.push({ component: target.name, declaration: { file: shown(target.file) }, note: 'Also written in the project; ask about it with this file.' });
    else if (target.kind === 'unknown') listed.push({ component: used.local, note: `Not resolved: ${target.reason}.` });
    else {
      try {
        const last = target.via.at(-1);
        const found = await readExport(target.spec, target.exported, used.local, last ? path.dirname(last) : from);
        underlying.push(found);
        listed.push({
          component: found.component,
          package: found.package,
          version: found.version,
          import: found.import,
          declaration: { file: await found.lib.displayPath(found.decl.abs) },
        });
      } catch (err) {
        if (!(err instanceof ResolveError)) throw err;
        listed.push({ component: used.local, note: err.message });
      }
    }
  }
  return {
    kind: 'local',
    file: origin.file,
    name: origin.name,
    underlying,
    local: {
      intent: query,
      status: 'local-component',
      component: origin.name,
      usedAs,
      declaration: { file: shown(origin.file) },
      underlying: listed,
      resolvedFrom: from,
      note:
        `${origin.name} is written in the project (${shown(origin.file)}), not exported by a library. Its own props are what callers can pass. ` +
        'underlying lists the library components it renders: their props apply only where this file passes them on.',
    },
  };
}

/** The libraries the project prefers, if its settings can be read. */
async function configuredLibraries(opts: Opts): Promise<string[]> {
  try {
    return (await loadConfig(opts)).library?.map((l) => l.package) ?? [];
  } catch {
    return []; // The import decides, so settings that cannot be read do not stop the answer.
  }
}

/** Looks a name up in the project's mapping and configured libraries, whose precedence decides between them. */
async function findConfigured(query: string, opts: Opts, pkg?: string, catalog?: Catalog, hint = ''): Promise<Found> {
  const { entries, others, warnings } = catalog ?? (await loadCatalog(opts));
  const intent = entries.has(query) ? query : toIntent(query);
  const first = entries.get(intent);
  const candidates = first ? [first, ...(others.get(intent) ?? [])] : [];
  const packages = candidates.map((c) => c.mapping.package).join(', ');
  if (opts.hosted && pkg === undefined && candidates.length > 1) {
    throw new ResolveError(`"${query}" is exported by more than one package: ${packages}. Pass package to say which one you mean.`);
  }
  const entry = pkg === undefined ? first : candidates.find((c) => c.mapping.package === pkg);
  if (!entry && first) {
    throw new ResolveError(`"${query}" is not available from package "${pkg}". It is available from: ${packages}.`);
  }
  if (!entry) {
    throw new ResolveError(
      `No component is mapped to "${query}". Known intents: ${listKnown([...entries.keys()].sort())}.${hint}` +
        (warnings.length ? ` Note: ${warnings.join(' ')}` : ''),
    );
  }
  const resolved = await resolveEntry(intent, entry, opts);
  if (resolved.installed === false) {
    throw new ResolveError(
      `"${intent}" maps to ${resolved.package}, but that package is not installed in ${packagesFrom(opts)}, ` +
        `so its installed version is unknown. Run npm install ${resolved.package} there.`,
    );
  }
  // A discovered component may stand in for one from a preferred library that could not be read, so say so.
  const note = entry.origin === 'library' && pkg === undefined && warnings.length ? { note: warnings.join(' ') } : {};
  return {
    kind: 'library',
    resolved: { ...resolved, ...(opts.lookupFrom ? { resolvedFrom: opts.lookupFrom } : {}), ...note },
    exportName: entry.mapping.default ? 'default' : entry.mapping.export,
  };
}

/**
 * Lists every mapped intent with the same loader and resolution resolve_component
 * uses. A component whose package is not installed stays in the list with
 * installed: false and version: null, so it is visible without hiding the rest.
 */
export async function listComponents(query: string | undefined, opts: Opts): Promise<ComponentList> {
  const { config, entries, others, warnings } = await loadCatalog(opts);
  const note = warnings.length ? { message: warnings.join(' ') } : {};

  if (entries.size === 0) {
    const source = warnings.length
      ? warnings.join(' ')
      : config.tokens && 'url' in config.tokens
        ? `This project only configures a design-guide/token URL (${redactUrl(config.tokens.url)}), which supplies tokens, not components.`
        : 'This project maps no components.';
    return {
      count: 0,
      components: [],
      message:
        `${source} To connect a component library, pass --library <npm package> to the server, set ${ENV.library} in its environment, or add ` +
        `"library": "<npm package>" to ${opts.configPath} ` +
        `(for example "library": "@mantine/core") and install that package in ${opts.projectRoot}; its components are ` +
        'listed from its type declarations. To name design intents yourself, add a "components" section, e.g. ' +
        '"components": { "primary-action": { "package": "@acme/ui", "export": "Button" } }, or "catalog": { "url": "https://..." } ' +
        'pointing at JSON with such a "components" map. Changes are picked up on the next call; no restart is needed.' +
        ' Without any of these, resolve_component and get_component_props still read a component that code imports: pass import or file.',
    };
  }

  const q = query?.trim().toLowerCase();
  const intents = [...entries.keys()]
    .filter((i) => !q || i.includes(q) || entries.get(i)!.mapping.export.toLowerCase().includes(q))
    .sort();
  const components = await Promise.all(
    intents.flatMap((i) =>
      // A hosted project lists every package's version of a name, since resolving it needs the package.
      [entries.get(i)!, ...(opts.hosted ? (others.get(i) ?? []) : [])].map((entry) => resolveEntry(i, entry, opts)),
    ),
  );
  return { count: components.length, components, ...note };
}
