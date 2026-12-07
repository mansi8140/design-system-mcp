import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { loadConfig } from './config.js';
import { ResolveError } from './resolve.js';

export interface ResolvedToken {
  name: string;
  value: string | number | boolean;
  /** File the token is defined in, relative to the project root. */
  source: string;
  type?: string;
  description?: string;
}

interface TokenEntry {
  value: unknown;
  type?: string;
  description?: string;
  file: string;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Flattens a W3C design-token tree into dotted names. A node with `$value` is
 * a token; keys starting with `$` are metadata, not groups. `$type` set on a
 * group is inherited by the tokens under it.
 */
function collect(
  node: Record<string, unknown>,
  prefix: string[],
  inheritedType: string | undefined,
  file: string,
  out: Map<string, TokenEntry>,
): void {
  const type = typeof node.$type === 'string' ? node.$type : inheritedType;
  if ('$value' in node) {
    const name = prefix.join('.');
    const existing = out.get(name);
    if (existing) {
      throw new ResolveError(`Token "${name}" is defined in both ${existing.file} and ${file}.`);
    }
    out.set(name, {
      value: node.$value,
      type,
      description: typeof node.$description === 'string' ? node.$description : undefined,
      file,
    });
    return;
  }
  for (const [key, child] of Object.entries(node)) {
    if (key.startsWith('$') || !isObject(child)) continue;
    collect(child, [...prefix, key], type, file, out);
  }
}

async function loadTokens(files: string[], configPath: string): Promise<Map<string, TokenEntry>> {
  const out = new Map<string, TokenEntry>();
  const base = path.dirname(configPath);
  for (const rel of files) {
    const abs = path.resolve(base, rel);
    let json: unknown;
    try {
      json = JSON.parse(await readFile(abs, 'utf8'));
    } catch (err) {
      throw new ResolveError(`Could not read token file ${abs}: ${(err as Error).message}`);
    }
    if (!isObject(json)) throw new ResolveError(`Token file ${abs} must contain a JSON object.`);
    collect(json, [], undefined, abs, out);
  }
  return out;
}

function listKnown(names: string[], max = 20): string {
  if (!names.length) return '(none)';
  const shown = names.slice(0, max).join(', ');
  return names.length > max ? `${shown}, and ${names.length - max} more` : shown;
}

/** All token names the project defines, sorted. Empty if no token files are configured. */
export async function listTokenNames(opts: { configPath: string }): Promise<string[]> {
  const config = await loadConfig(opts.configPath);
  if (!config.tokens) return [];
  return [...(await loadTokens(config.tokens.files, opts.configPath)).keys()].sort();
}

export async function getDesignToken(
  name: string,
  opts: { projectRoot: string; configPath: string },
): Promise<ResolvedToken> {
  const config = await loadConfig(opts.configPath);
  if (!config.tokens) {
    throw new ResolveError(
      `No token files are configured. Add "tokens": { "files": ["path/to/tokens.json"] } to ${opts.configPath}.`,
    );
  }

  const tokens = await loadTokens(config.tokens.files, opts.configPath);
  const entry = tokens.get(name);
  if (!entry) {
    throw new ResolveError(
      `No design token is named "${name}". Known tokens: ${listKnown([...tokens.keys()].sort())}.`,
    );
  }

  const { value } = entry;
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
    throw new ResolveError(
      `Token "${name}" in ${entry.file} has a composite $value, which get_design_token does not support yet.`,
    );
  }

  return {
    name,
    value,
    source: path.relative(opts.projectRoot, entry.file).split(path.sep).join('/'),
    ...(entry.type ? { type: entry.type } : {}),
    ...(entry.description ? { description: entry.description } : {}),
  };
}
