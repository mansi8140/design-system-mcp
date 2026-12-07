import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { loadConfig, type TokenSources } from './config.js';
import { parseDesignMd } from './designMd.js';
import { ResolveError } from './resolve.js';

export interface ResolvedToken {
  name: string;
  value: string | number | boolean;
  /** Where the token is defined: a file relative to the project root, or the configured URL. */
  source: string;
  type?: string;
  description?: string;
}

export interface TokenSummary {
  name: string;
  type?: string;
}

export interface TokenList {
  /** The configured sources the tokens were read from. */
  sources: string[];
  count: number;
  tokens: TokenSummary[];
}

interface TokenEntry {
  value: unknown;
  type?: string;
  description?: string;
  source: string;
}

interface Opts {
  projectRoot: string;
  configPath: string;
}

const MARKDOWN_PATH = /\.(md|markdown)$/i;

/** How long to wait for a token URL before giving up. */
const FETCH_TIMEOUT_MS = 10_000;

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
  source: string,
  out: Map<string, TokenEntry>,
): void {
  const type = typeof node.$type === 'string' ? node.$type : inheritedType;
  if ('$value' in node) {
    const name = prefix.join('.');
    const existing = out.get(name);
    if (existing) {
      throw new ResolveError(`Token "${name}" is defined in both ${existing.source} and ${source}.`);
    }
    out.set(name, {
      value: node.$value,
      type,
      description: typeof node.$description === 'string' ? node.$description : undefined,
      source,
    });
    return;
  }
  for (const [key, child] of Object.entries(node)) {
    if (key.startsWith('$') || !isObject(child)) continue;
    collect(child, [...prefix, key], type, source, out);
  }
}

/** True if any object in the tree has a plain `value` key (pre-W3C Style Dictionary format). */
function hasLegacyValue(node: unknown): boolean {
  if (!isObject(node)) return false;
  if ('value' in node) return true;
  return Object.values(node).some(hasLegacyValue);
}

/**
 * Adds one token document to `out`. Files and URLs go through the same checks,
 * so a source in an unsupported format fails loudly instead of yielding no tokens.
 */
function addDocument(json: unknown, source: string, out: Map<string, TokenEntry>): void {
  if (!isObject(json)) {
    throw new ResolveError(`${source} must contain a JSON object of design tokens.`);
  }
  const before = out.size;
  collect(json, [], undefined, source, out);
  if (out.size > before) return;
  const hint = hasLegacyValue(json)
    ? ' It uses "value" keys; only the W3C design-token format, where each token has "$value", is supported.'
    : ' Expected W3C design-token JSON, where each token has a "$value".';
  throw new ResolveError(`${source} is not in a supported token format: it defines no tokens.${hint}`);
}

async function loadFiles(files: string[], opts: Opts, out: Map<string, TokenEntry>): Promise<string[]> {
  const base = path.dirname(opts.configPath);
  const sources: string[] = [];
  for (const rel of files) {
    const abs = path.resolve(base, rel);
    const source = path.relative(opts.projectRoot, abs).split(path.sep).join('/');
    let text: string;
    try {
      text = await readFile(abs, 'utf8');
    } catch (err) {
      throw new ResolveError(`Could not read token file ${abs}: ${(err as Error).message}`);
    }
    // Markdown design guides keep their tokens in YAML front matter; everything else is token JSON.
    let json: unknown;
    if (MARKDOWN_PATH.test(abs)) {
      json = parseDesignMd(text, source);
    } else {
      try {
        json = JSON.parse(text);
      } catch (err) {
        throw new ResolveError(`Token file ${abs} is not valid JSON: ${(err as Error).message}`);
      }
    }
    addDocument(json, source, out);
    sources.push(source);
  }
  return sources;
}

async function loadUrl(url: string, out: Map<string, TokenEntry>): Promise<string[]> {
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { accept: 'application/json, text/markdown;q=0.9, text/plain;q=0.8' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    const e = err as Error & { cause?: Error };
    const reason = e.name === 'TimeoutError' ? `no response within ${FETCH_TIMEOUT_MS / 1000}s` : (e.cause?.message ?? e.message);
    throw new ResolveError(`Could not fetch design tokens from ${url}: ${reason}`);
  }
  if (new URL(res.url || url).protocol !== 'https:') {
    throw new ResolveError(`${url} redirected to ${res.url}, which is not HTTPS. Point tokens.url at an HTTPS address.`);
  }
  if (!res.ok) {
    throw new ResolveError(`Could not fetch design tokens from ${url}: HTTP ${res.status} ${res.statusText}`.trimEnd());
  }

  const contentType = res.headers.get('content-type') ?? '(none)';
  const body = await res.text();
  if (/html/i.test(contentType) || /^\s*</.test(body)) {
    throw new ResolveError(
      `${url} returned an HTML page (Content-Type: ${contentType}), not design-token JSON or a Markdown design guide. ` +
        'It looks like a documentation or login page. Set tokens.url to the address of the raw file.',
    );
  }
  // A Markdown guide is recognized by its media type or by a .md path (raw hosts serve it as text/plain).
  const isMarkdown = /markdown/i.test(contentType) || MARKDOWN_PATH.test(new URL(res.url || url).pathname);
  let json: unknown;
  if (isMarkdown) {
    json = parseDesignMd(body, url);
  } else {
    try {
      json = JSON.parse(body);
    } catch {
      throw new ResolveError(
        `${url} returned Content-Type ${contentType}, which is not a supported token format. ` +
          'tokens.url must return W3C design-token JSON or a Markdown design guide (.md).',
      );
    }
  }
  addDocument(json, url, out);
  return [url];
}

async function load(
  tokens: TokenSources,
  opts: Opts,
): Promise<{ sources: string[]; tokens: Map<string, TokenEntry> }> {
  const out = new Map<string, TokenEntry>();
  const sources = 'url' in tokens ? await loadUrl(tokens.url, out) : await loadFiles(tokens.files, opts, out);
  return { sources, tokens: out };
}

async function loadConfigured(opts: Opts) {
  const config = await loadConfig(opts.configPath);
  if (!config.tokens) {
    throw new ResolveError(
      `No token source is configured. Add "tokens": { "files": ["path/to/tokens.json"] } or ` +
        `"tokens": { "url": "https://..." } to ${opts.configPath}.`,
    );
  }
  return load(config.tokens, opts);
}

function listKnown(names: string[], max = 20): string {
  if (!names.length) return '(none)';
  const shown = names.slice(0, max).join(', ');
  return names.length > max ? `${shown}, and ${names.length - max} more` : shown;
}

/** All token names the project defines, sorted. Empty if no token source is configured. */
export async function listTokenNames(opts: Opts): Promise<string[]> {
  const config = await loadConfig(opts.configPath);
  if (!config.tokens) return [];
  return [...(await load(config.tokens, opts)).tokens.keys()].sort();
}

/** Token names and types, optionally only those under a dotted prefix such as "color". */
export async function listDesignTokens(prefix: string | undefined, opts: Opts): Promise<TokenList> {
  const { sources, tokens } = await loadConfigured(opts);
  const p = prefix?.trim().replace(/\.$/, '');
  const matches = [...tokens]
    .filter(([name]) => !p || name === p || name.startsWith(`${p}.`))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, e]): TokenSummary => (e.type ? { name, type: e.type } : { name }));
  return { sources, count: matches.length, tokens: matches };
}

export async function getDesignToken(name: string, opts: Opts): Promise<ResolvedToken> {
  const { tokens } = await loadConfigured(opts);
  const entry = tokens.get(name);
  if (!entry) {
    throw new ResolveError(
      `No design token is named "${name}". Known tokens: ${listKnown([...tokens.keys()].sort())}. ` +
        'Use list_design_tokens to see them all.',
    );
  }

  const { value } = entry;
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
    throw new ResolveError(
      `Token "${name}" in ${entry.source} has a composite $value, which get_design_token does not support yet.`,
    );
  }

  return {
    name,
    value,
    source: entry.source,
    ...(entry.type ? { type: entry.type } : {}),
    ...(entry.description ? { description: entry.description } : {}),
  };
}
