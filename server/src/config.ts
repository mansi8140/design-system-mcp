import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

export const CONFIG_FILENAME = 'design-system.json';

const ComponentMapping = z.object({
  package: z.string().min(1),
  export: z.string().min(1),
  default: z.boolean().optional(),
  description: z.string().optional(),
});

const TokenFiles = z.strictObject({
  /** Token files (W3C design-token JSON), relative to the config file. */
  files: z.array(z.string().min(1)).min(1),
});

const httpsUrl = (key: string) =>
  z.string().refine((s) => URL.canParse(s) && new URL(s).protocol === 'https:', {
    message: `${key} must be an absolute https:// URL`,
  });

const TokenUrl = z.strictObject({
  /** HTTPS URL that returns one W3C design-token JSON document. */
  url: httpsUrl('tokens.url'),
});

const ComponentMap = z.record(z.string(), ComponentMapping);

const CatalogSource = z.strictObject({
  /** HTTPS URL that returns a JSON document with a "components" map in the same format as design-system.json. */
  url: httpsUrl('catalog.url'),
});

/**
 * What a catalog URL must return: the same "components" map design-system.json
 * uses. Other keys are ignored, so a company can host its whole
 * design-system.json as the catalog.
 */
export const ComponentCatalogDocument = z.object({ components: ComponentMap });

const LIBRARY_HELP =
  'library must be an npm package name such as "@mantine/core", ' +
  'or { "package": "@primer/react", "storybook": "https://primer.style/react/storybook" } (or a list of these)';

/** An npm package name, e.g. "@mantine/core" or "antd". */
const NpmPackageName = z.string().regex(/^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/, {
  message: LIBRARY_HELP,
});

const LibraryObject = z.strictObject({
  package: NpmPackageName,
  /** The library's published Storybook: its home page, any story link, or its index.json. */
  storybook: httpsUrl('library.storybook').optional(),
});

/** One library: its npm package, and optionally where its Storybook is published. */
export type LibrarySource = z.infer<typeof LibraryObject>;

const LibraryItem = z.union([NpmPackageName.transform((pkg): LibrarySource => ({ package: pkg })), LibraryObject], {
  error: LIBRARY_HELP,
});

const TokenSources = z.union([TokenFiles, TokenUrl], {
  error: 'tokens must be either { "files": [...] } or { "url": "https://..." }, not both',
});

const GuidancePage = z.strictObject({
  /** The project's own name for the component, e.g. "button". */
  component: z.string().trim().min(1),
  /** The project's own name for the platform, e.g. "web" or "ios". */
  platform: z.string().trim().min(1),
  /** HTTPS URL of the documentation page (HTML) with that platform's guidance. */
  url: httpsUrl('guidance url'),
});

const GuidancePages = z.array(GuidancePage).min(1);

/**
 * What --guidance-url must return: the same "guidance" list design-system.json
 * uses. Other keys are ignored, so a team can host its whole design-system.json.
 */
export const GuidanceCatalogDocument = z.object({ guidance: GuidancePages });

const DesignSystemConfig = z.object({
  $schema: z.string().optional(),
  name: z.string().optional(),
  /** Optional: a token-only setup needs no component mapping. Inline entries override the catalog. */
  components: ComponentMap.default({}),
  /** Optional: a shared component catalog served over HTTPS. */
  catalog: CatalogSource.optional(),
  /** Optional: component libraries whose components are discovered from their installed type declarations. */
  library: z
    .union([LibraryItem.transform((v) => [v]), z.array(LibraryItem).min(1)], { error: LIBRARY_HELP })
    .optional(),
  tokens: TokenSources.optional(),
  /** Optional: documentation pages with usage guidance, one per component and platform. */
  guidance: GuidancePages.optional(),
});

export type ComponentMapping = z.infer<typeof ComponentMapping>;
export type TokenSources = z.infer<typeof TokenSources>;
export type GuidancePage = z.infer<typeof GuidancePage>;
export type DesignSystemConfig = z.infer<typeof DesignSystemConfig>;

/**
 * Reads the project's mapping file. Read on every call so edits to the
 * mapping take effect without restarting the server.
 */
/** Settings given as command-line flags or environment variables. Each one replaces only its own setting from the config file. */
export interface ConfigOverrides {
  /** --tokens-url: replaces "tokens". */
  tokensUrl?: string;
  /** --library: replaces "library". */
  library?: string;
  /** --guidance-url: replaces "guidance" with a shared catalog, fetched when guidance is asked for. */
  guidanceUrl?: string;
  /** DESIGN_GUIDANCE_PAGE_URL: replaces "guidance" with one documentation page, asked by question alone. */
  guidancePageUrl?: string;
  /** What to call a setting in messages, when it came from an environment variable and not a flag. */
  names?: { tokensUrl?: string; library?: string };
}

/** Environment variables an MCP client can set in its "env" block. Each is optional and sets one source. */
export const ENV = {
  guidancePageUrl: 'DESIGN_GUIDANCE_PAGE_URL',
  tokensUrl: 'DESIGN_TOKENS_URL',
  library: 'DESIGN_COMPONENT_LIBRARY',
} as const;

/**
 * Adds the environment's settings to the flags. A flag wins over the variable for the same source, and
 * either wins over the config file. An empty variable counts as not set.
 */
export function withEnvironment(flags: ConfigOverrides, env: Record<string, string | undefined>): ConfigOverrides {
  const read = (name: string) => env[name]?.trim() || undefined;
  const tokensUrl = flags.tokensUrl === undefined ? read(ENV.tokensUrl) : undefined;
  const library = flags.library === undefined ? read(ENV.library) : undefined;
  // Both replace the same source: --guidance-url with a catalog, the variable with a page.
  const guidancePageUrl = flags.guidanceUrl === undefined ? read(ENV.guidancePageUrl) : undefined;
  return {
    ...flags,
    ...(tokensUrl !== undefined ? { tokensUrl } : {}),
    ...(library !== undefined ? { library } : {}),
    ...(guidancePageUrl !== undefined ? { guidancePageUrl } : {}),
    names: {
      ...(tokensUrl !== undefined ? { tokensUrl: ENV.tokensUrl } : {}),
      ...(library !== undefined ? { library: ENV.library } : {}),
    },
  };
}

/**
 * A project whose settings and sources are bundled with a hosted server (demo/projects.ts) instead of
 * read from a developer's disk. Nothing is fetched, and packages are only read inside `projectRoot`.
 */
export interface HostedProject {
  /** The project, as named in messages. */
  name: string;
  /** Validated settings. URLs are the sources' public addresses, returned as citations. */
  config: DesignSystemConfig;
  /** Returns the bundled source with this public address, read directly instead of requested. */
  read: (url: string) => Promise<string>;
  /** Where a library's components come from, for `source` in results. */
  librarySource: (pkg: string) => string;
}

/** Where the server's settings come from: the project, its config file, and any flags. */
export interface ConfigSource {
  projectRoot: string;
  configPath: string;
  overrides?: ConfigOverrides;
  /** Set for a hosted project: replaces the config file, the flags and every fetch. */
  hosted?: HostedProject;
}

const hasOverrides = (o: ConfigOverrides | undefined): o is ConfigOverrides =>
  !!o && (o.tokensUrl !== undefined || o.library !== undefined || o.guidanceUrl !== undefined || o.guidancePageUrl !== undefined);

/** Applies flags to a config object, before validation, so flags are checked by the same schema as the file. */
function applyOverrides(json: Record<string, unknown>, o: ConfigOverrides): Record<string, unknown> {
  return {
    ...json,
    ...(o.tokensUrl !== undefined ? { tokens: { url: o.tokensUrl } } : {}),
    ...(o.library !== undefined ? { library: o.library } : {}),
    // The catalog or page is remote, so it is read by guidance.ts; here the file's own list is only set aside.
    ...(o.guidanceUrl !== undefined || o.guidancePageUrl !== undefined ? { guidance: undefined } : {}),
  };
}

function describeFlags(o: ConfigOverrides): string {
  return [
    o.tokensUrl !== undefined ? (o.names?.tokensUrl ?? '--tokens-url') : null,
    o.library !== undefined ? (o.names?.library ?? '--library') : null,
    o.guidanceUrl !== undefined ? '--guidance-url' : null,
    o.guidancePageUrl !== undefined ? ENV.guidancePageUrl : null,
  ]
    .filter(Boolean)
    .join(' and ');
}

/**
 * Checks the flags and variables on their own, so a bad one stops the server at startup with
 * a message naming it, instead of failing every tool call later.
 */
export function validateOverrides(o: ConfigOverrides): string | null {
  const parsed = DesignSystemConfig.safeParse(applyOverrides({}, o));
  const guidanceUrl = httpsUrl('--guidance-url').optional().safeParse(o.guidanceUrl);
  const pageUrl = httpsUrl(ENV.guidancePageUrl).optional().safeParse(o.guidancePageUrl);
  const issues = [...(parsed.error?.issues ?? []), ...(guidanceUrl.error?.issues ?? []), ...(pageUrl.error?.issues ?? [])];
  const tokensName = o.names?.tokensUrl ?? '--tokens-url';
  const libraryName = o.names?.library ?? '--library';
  if (!issues.length) return null;
  return issues
    .map((issue) => {
      if (issue.path[0] === 'library') {
        return `${libraryName} must be an npm package name installed in the project, such as "@mantine/core"`;
      }
      return issue.path[0] === 'tokens' ? issue.message.replace('tokens.url', tokensName) : issue.message;
    })
    .join('; ');
}

/**
 * Reads the project's settings: its config file, with any flags applied on top.
 * The file is optional when flags are given. Read on every call so edits take
 * effect without restarting the server.
 */
export async function loadConfig(source: ConfigSource): Promise<DesignSystemConfig> {
  const { configPath, overrides, hosted } = source;
  if (hosted) return hosted.config;
  let json: unknown = {};
  let raw: string | undefined;
  try {
    raw = await readFile(configPath, 'utf8');
  } catch (err) {
    const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
    if (!missing || !hasOverrides(overrides)) {
      throw new Error(
        `Could not read design system config at ${configPath}: ${(err as Error).message}` +
          (missing ? `. Create it, or pass --tokens-url, --library and/or --guidance-url to the server, or set ${ENV.tokensUrl}, ` +
              `${ENV.library} and/or ${ENV.guidancePageUrl} in its environment instead.` : ''),
      );
    }
  }
  if (raw !== undefined) {
    try {
      json = JSON.parse(raw);
    } catch (err) {
      throw new Error(`${configPath} is not valid JSON: ${(err as Error).message}`);
    }
  }
  if (hasOverrides(overrides) && json && typeof json === 'object' && !Array.isArray(json)) {
    json = applyOverrides(json as Record<string, unknown>, overrides);
  }
  const parsed = DesignSystemConfig.safeParse(json);
  if (!parsed.success) {
    const where =
      raw === undefined ? `The ${describeFlags(overrides!)} settings are` : `${configPath} is`;
    throw new Error(`${where} invalid: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

export function defaultConfigPath(projectRoot: string): string {
  return path.join(projectRoot, CONFIG_FILENAME);
}
