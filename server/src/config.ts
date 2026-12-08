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
});

export type ComponentMapping = z.infer<typeof ComponentMapping>;
export type TokenSources = z.infer<typeof TokenSources>;
export type DesignSystemConfig = z.infer<typeof DesignSystemConfig>;

/**
 * Reads the project's mapping file. Read on every call so edits to the
 * mapping take effect without restarting the server.
 */
export async function loadConfig(configPath: string): Promise<DesignSystemConfig> {
  let raw: string;
  try {
    raw = await readFile(configPath, 'utf8');
  } catch (err) {
    throw new Error(`Could not read design system config at ${configPath}: ${(err as Error).message}`);
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (err) {
    throw new Error(`${configPath} is not valid JSON: ${(err as Error).message}`);
  }
  const parsed = DesignSystemConfig.safeParse(json);
  if (!parsed.success) {
    throw new Error(`${configPath} is invalid: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

export function defaultConfigPath(projectRoot: string): string {
  return path.join(projectRoot, CONFIG_FILENAME);
}
