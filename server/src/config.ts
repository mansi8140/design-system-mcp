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

const TokenUrl = z.strictObject({
  /** HTTPS URL that returns one W3C design-token JSON document. */
  url: z
    .string()
    .refine((s) => URL.canParse(s) && new URL(s).protocol === 'https:', {
      message: 'tokens.url must be an absolute https:// URL',
    }),
});

const TokenSources = z.union([TokenFiles, TokenUrl], {
  error: 'tokens must be either { "files": [...] } or { "url": "https://..." }, not both',
});

const DesignSystemConfig = z.object({
  $schema: z.string().optional(),
  name: z.string().optional(),
  /** Optional: a token-only setup needs no component mapping. */
  components: z.record(z.string(), ComponentMapping).default({}),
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
