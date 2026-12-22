import { loadCatalog, toIntent, type CatalogEntry } from './componentSources.js';
import { ENV, type ComponentMapping, type ConfigSource } from '../config.js';
import { ResolveError } from '../shared/errors.js';
import { redactUrl } from '../shared/fetchUrl.js';
import { getInstalledVersion } from './packages.js';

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
async function resolveEntry(intent: string, entry: CatalogEntry, { projectRoot, hosted }: Opts): Promise<ListedComponent> {
  const { mapping, source } = entry;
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

/** Resolves an intent, or a component name such as "ActionIcon" (looked up as "action-icon"). */
export async function resolveComponent(query: string, opts: Opts, pkg?: string): Promise<ResolvedComponent> {
  return (await resolveComponentMapping(query, opts, pkg)).resolved;
}

/**
 * What resolve_component does, also returning the mapping it resolved, so
 * other tools (get_component_props) answer about exactly the same component.
 * `pkg` picks one package when several export the name. Without it, a hosted
 * project asks which one is meant; elsewhere the catalog's precedence decides.
 */
export async function resolveComponentMapping(
  query: string,
  opts: Opts,
  pkg?: string,
): Promise<{ resolved: ResolvedComponent; mapping: ComponentMapping }> {
  const { entries, others, warnings } = await loadCatalog(opts);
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
      `No component is mapped to "${query}". Known intents: ${listKnown([...entries.keys()].sort())}.` +
        (warnings.length ? ` Note: ${warnings.join(' ')}` : ''),
    );
  }
  const resolved = await resolveEntry(intent, entry, opts);
  if (resolved.installed === false) {
    throw new ResolveError(
      `"${intent}" maps to ${resolved.package}, but that package is not installed in ${opts.projectRoot}, ` +
        `so its installed version is unknown. Run npm install ${resolved.package} there.`,
    );
  }
  return { resolved, mapping: entry.mapping };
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
        'pointing at JSON with such a "components" map. Changes are picked up on the next call; no restart is needed.',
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
