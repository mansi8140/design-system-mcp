import { parse as parseYaml } from 'yaml';
import { ResolveError } from '../shared/errors.js';

/**
 * Token groups a design guide's YAML front matter can define, and the W3C
 * $type each group's tokens get. Other front-matter keys (name, description,
 * seo, components, ...) are metadata or component specs, not tokens.
 */
const TOKEN_GROUPS: Record<string, string> = {
  colors: 'color',
  typography: 'typography',
  rounded: 'dimension',
  spacing: 'dimension',
};

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** The YAML between the opening `---` line and the next `---` line, or undefined. */
function frontMatter(text: string): string | undefined {
  const m = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  return m?.[1];
}

/**
 * Descriptions from the guide's prose: list items shaped like
 *   - **Primary** (`{colors.primary}` — #2b6cb0): the color of primary buttons …
 * keyed by token name ("colors.primary"). The value in the prose is ignored;
 * the front matter is the source of truth.
 */
function proseDescriptions(text: string): Map<string, string> {
  const out = new Map<string, string>();
  const item = /^[ \t]*[-*][ \t]+\*\*(.+?)\*\*[ \t]*\(`\{([\w-]+\.[\w.-]+)\}`[^)]*\):[ \t]*(.+)$/gm;
  for (const [, label, name, rest] of text.matchAll(item)) {
    if (!out.has(name)) out.set(name, `${label.trim()}: ${rest.trim()}`);
  }
  return out;
}

/**
 * Reads a Markdown design guide whose YAML front matter defines token groups
 * (`colors:`, `typography:`, `rounded:`, `spacing:`), as in DESIGN.md files,
 * and returns them as a W3C design-token tree. Token names are the guide's own
 * reference names, e.g. `colors.primary` for `{colors.primary}`.
 */
export function parseDesignMd(text: string, source: string): Record<string, unknown> {
  const yaml = frontMatter(text);
  if (yaml === undefined) {
    throw new ResolveError(
      `${source} is not in a supported design-guide format: it has no YAML front matter ` +
        '(a block between "---" lines at the top of the file) defining token groups.',
    );
  }
  let data: unknown;
  try {
    data = parseYaml(yaml);
  } catch (err) {
    throw new ResolveError(`${source} has invalid YAML front matter: ${(err as Error).message}`);
  }
  if (!isObject(data)) {
    throw new ResolveError(`${source} front matter must be a YAML mapping.`);
  }

  const descriptions = proseDescriptions(text);
  const tree: Record<string, unknown> = {};
  for (const [group, type] of Object.entries(TOKEN_GROUPS)) {
    const entries = data[group];
    if (entries === undefined) continue;
    if (!isObject(entries)) {
      throw new ResolveError(`${source}: "${group}" in the front matter must be a mapping of token names to values.`);
    }
    const node: Record<string, unknown> = { $type: type };
    for (const [key, value] of Object.entries(entries)) {
      if (value === null || value === undefined) {
        throw new ResolveError(`${source}: ${group}.${key} has no value.`);
      }
      const description = descriptions.get(`${group}.${key}`);
      node[key] = description ? { $value: value, $description: description } : { $value: value };
    }
    tree[group] = node;
  }
  if (!Object.keys(tree).length) {
    throw new ResolveError(
      `${source} is not in a supported design-guide format: its front matter defines none of ` +
        `${Object.keys(TOKEN_GROUPS).join(', ')}.`,
    );
  }
  return tree;
}
