import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ENV, loadConfig, type ConfigSource, type TokenSources } from '../config.js';
import { parseDesignMd } from './designMd.js';
import { fetchHttpsText, redactUrl } from '../shared/fetchUrl.js';
import { ResolveError } from '../shared/errors.js';

/** How an alias token's value was found. Present only when the token's $value is a reference. */
export interface TokenAlias {
  /** The token's own $value, as written, e.g. "{color.brand.600}". */
  reference: string;
  /** The token at the end of the alias chain, whose $value is the returned value. */
  resolvedName: string;
  /** Where that final token is defined: a file relative to the project root, or the configured URL. */
  resolvedSource: string;
}

export interface ResolvedToken {
  name: string;
  /** The token's value; for an alias, the value at the end of its alias chain. */
  value: string | number | boolean;
  /** Where the token is defined: a file relative to the project root, or the configured URL. */
  source: string;
  type?: string;
  description?: string;
  alias?: TokenAlias;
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

type Opts = ConfigSource;

const MARKDOWN_PATH = /\.(md|markdown)$/i;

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

async function loadUrl(url: string, opts: Opts, out: Map<string, TokenEntry>): Promise<string[]> {
  const { body, contentType, finalUrl } = opts.hosted
    ? { body: await opts.hosted.read(url), contentType: 'application/json', finalUrl: url }
    : await fetchHttpsText(url, {
        what: 'design tokens',
        key: opts.overrides?.names?.tokensUrl ?? 'tokens.url',
        accept: 'application/json, text/markdown;q=0.9, text/plain;q=0.8',
        expected: 'design-token JSON or a Markdown design guide',
      });
  // A Markdown guide is recognized by its media type or by a .md path (raw hosts serve it as text/plain).
  const isMarkdown = /markdown/i.test(contentType) || MARKDOWN_PATH.test(new URL(finalUrl).pathname);
  // The source named in results and errors: the configured URL without credentials or query values.
  const source = redactUrl(url);
  let json: unknown;
  if (isMarkdown) {
    json = parseDesignMd(body, source);
  } else {
    try {
      json = JSON.parse(body);
    } catch {
      throw new ResolveError(
        `${redactUrl(url)} returned Content-Type ${contentType}, which is not a supported token format. ` +
          `${opts.overrides?.names?.tokensUrl ?? 'tokens.url'} must return W3C design-token JSON or a Markdown design guide (.md).`,
      );
    }
  }
  addDocument(json, source, out);
  return [source];
}

async function load(
  tokens: TokenSources,
  opts: Opts,
): Promise<{ sources: string[]; tokens: Map<string, TokenEntry> }> {
  const out = new Map<string, TokenEntry>();
  const sources = 'url' in tokens ? await loadUrl(tokens.url, opts, out) : await loadFiles(tokens.files, opts, out);
  return { sources, tokens: out };
}

async function loadConfigured(opts: Opts) {
  const config = await loadConfig(opts);
  if (!config.tokens) {
    throw new ResolveError(
      `No token source is configured. Pass --tokens-url https://... to the server, set ${ENV.tokensUrl} in its environment, or add ` +
        `"tokens": { "files": ["path/to/tokens.json"] } or "tokens": { "url": "https://..." } to ${opts.configPath}.`,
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
  const config = await loadConfig(opts);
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

  const final = followAliases(name, entry, tokens);
  const { value } = final.entry;
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
    const via = final.name === name ? '' : ` (reached through the alias ${entry.value as string})`;
    throw new ResolveError(
      `Token "${final.name}" in ${final.entry.source}${via} has a composite $value, which get_design_token does not support yet.`,
    );
  }

  // An alias without its own $type takes the first $type along its chain, as in the W3C format.
  const { type } = final;
  return {
    name,
    value,
    source: entry.source,
    ...(type ? { type } : {}),
    ...(entry.description ? { description: entry.description } : {}),
    ...(final.name === name
      ? {}
      : { alias: { reference: entry.value as string, resolvedName: final.name, resolvedSource: final.entry.source } }),
  };
}

/** A whole-value reference such as "{color.brand.600}"; text around the braces makes it a plain string. */
const REFERENCE = /^\{([^{}\s]+)\}$/;

/**
 * Follows a chain of whole-value aliases ({a} → {b} → literal) across every loaded source
 * and returns the token at its end. A missing target or a cycle is an error naming the chain.
 */
function followAliases(
  name: string,
  entry: TokenEntry,
  tokens: Map<string, TokenEntry>,
): { name: string; entry: TokenEntry; type?: string } {
  const chain = [name];
  let current = { name, entry };
  let type = entry.type;
  for (;;) {
    const m = typeof current.entry.value === 'string' ? REFERENCE.exec(current.entry.value) : null;
    if (!m) return { ...current, type };
    const target = m[1];
    if (chain.includes(target)) {
      throw new ResolveError(
        `Token "${name}" has a circular alias: ${[...chain, target].join(' → ')}. ` +
          `Change one of these $values to a literal value.`,
      );
    }
    const next = tokens.get(target);
    if (!next) {
      const via = current.name === name ? '' : ` (reached through ${chain.join(' → ')})`;
      throw new ResolveError(
        `Token "${current.name}" in ${current.entry.source}${via} references {${target}}, but no token is named ` +
          `"${target}" in the configured sources. Use list_design_tokens to see the names.`,
      );
    }
    chain.push(target);
    current = { name: target, entry: next };
    type ??= next.type;
  }
}
