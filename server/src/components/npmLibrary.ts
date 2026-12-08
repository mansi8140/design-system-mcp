import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { getInstalledVersion } from './packages.js';

/**
 * Discovers the React components an installed npm package exports, by reading
 * its TypeScript declaration files (.d.ts). The package's code is never run:
 * the walker follows `export *` / `export { X } from` chains from the package's
 * types entry point and keeps the PascalCase value exports whose declared type
 * is a React component.
 */

export interface DiscoveredComponent {
  /** Exported name, e.g. "Button". */
  name: string;
  /** Declaration file it was found in, relative to the package root. */
  file: string;
}

export interface DiscoveredLibrary {
  package: string;
  version: string;
  components: DiscoveredComponent[];
}

type Kind = 'const' | 'function' | 'class' | 'enum';

interface ExportInfo {
  kind: Kind;
  /** Declaration text, used to decide whether the export is a React component. */
  decl: string;
  /** Declaration file, relative to the package root. */
  file: string;
  /** Declaration file, absolute: the scope that names in `decl` (e.g. `typeof X`) are looked up in. */
  abs: string;
}

/** What a component renders: seen in the return type of a function type. */
const RENDERS = /\b(?:JSX\.Element|ReactElement|ReactNode|ReactPortal)\b/;
/** React's own component types, named at the head of a declared type. */
const REACT_COMPONENT_TYPES = new Set([
  'FC', 'FunctionComponent', 'VFC', 'ComponentType', 'ComponentClass', 'Component', 'PureComponent',
  'ExoticComponent', 'NamedExoticComponent', 'ForwardRefExoticComponent', 'MemoExoticComponent', 'LazyExoticComponent',
]);
/** Wrappers whose first type argument is the type that matters. */
const PASSTHROUGH_TYPES = new Set(['Omit', 'Pick', 'Readonly', 'Partial', 'Required', 'NonNullable']);
const PASCAL_CASE = /^[A-Z](?=[A-Za-z0-9]*[a-z])[A-Za-z0-9]*$/;

/** Removes comments, keeping string and template literals intact. */
function stripComments(src: string): string {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (c === '/' && n === '/') {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (c === '/' && n === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end === -1 ? src.length : end + 2;
    } else if (c === '"' || c === "'" || c === '`') {
      const start = i++;
      while (i < src.length && src[i] !== c) i += src[i] === '\\' ? 2 : 1;
      out += src.slice(start, ++i);
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** The statement starting at `from`, up to the first `;` outside brackets. */
function statementAt(src: string, from: number): string {
  let depth = 0;
  for (let i = from; i < src.length; i++) {
    const c = src[i];
    if (c === '(' || c === '{' || c === '[') depth++;
    else if (c === ')' || c === '}' || c === ']') depth--;
    else if (c === ';' && depth <= 0) return src.slice(from, i);
    else if (c === '\n' && depth < 0) return src.slice(from, i);
  }
  return src.slice(from);
}

/** Parses `a, b as C, type D` into [local, exported] pairs, skipping type-only names. */
function parseNameList(list: string): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];
  for (const raw of list.split(',')) {
    const part = raw.trim();
    if (!part || part.startsWith('type ')) continue;
    const m = /^([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(part);
    if (m) pairs.push([m[1], m[2] ?? m[1]]);
  }
  return pairs;
}

class DtsWalker {
  private modules = new Map<string, Promise<Map<string, ExportInfo>>>();
  private scopes = new Map<string, { local: Map<string, ExportInfo>; imported: Map<string, { spec: string; name: string }> }>();

  constructor(private readonly packageRoot: string) {}

  /** Maps a relative specifier to the declaration file TypeScript would use. */
  private async resolve(fromFile: string, spec: string): Promise<string | null> {
    if (!spec.startsWith('.')) return null; // Re-exports from other packages are not this library's components.
    const base = path.resolve(path.dirname(fromFile), spec);
    const stem = base.replace(/\.(?:js|mjs|cjs|jsx|ts|mts|cts|tsx)$/, '');
    const ext = /\.mjs$/.test(base) ? ['.d.mts', '.d.ts'] : /\.cjs$/.test(base) ? ['.d.cts', '.d.ts'] : ['.d.ts', '.d.mts', '.d.cts'];
    const candidates = [
      ...(/\.d\.[mc]?ts$/.test(base) ? [base] : []),
      ...ext.map((e) => stem + e),
      ...['index.d.ts', 'index.d.mts', 'index.d.cts'].map((f) => path.join(base, f)),
    ];
    for (const file of candidates) {
      try {
        await readFile(file, { flag: 'r' }).then(() => undefined);
        return file;
      } catch {
        // try the next candidate
      }
    }
    return null;
  }

  /** The value exports of one declaration file, following re-exports. */
  exportsOf(file: string, seen = new Set<string>()): Promise<Map<string, ExportInfo>> {
    if (seen.has(file)) return Promise.resolve(new Map()); // export * cycle
    const cached = this.modules.get(file);
    if (cached) return cached;
    const next = new Set(seen).add(file);
    const result = this.parse(file, next);
    this.modules.set(file, result);
    return result;
  }

  private async parse(file: string, seen: Set<string>): Promise<Map<string, ExportInfo>> {
    let src: string;
    try {
      src = stripComments(await readFile(file, 'utf8'));
    } catch {
      return new Map();
    }
    const rel = path.relative(this.packageRoot, file).split(path.sep).join('/');
    const out = new Map<string, ExportInfo>();
    const local = new Map<string, ExportInfo>();
    const imported = new Map<string, { spec: string; name: string }>();
    const localExports: Array<[string, string]> = [];
    const star: string[] = [];
    const named: Array<{ spec: string; pairs: Array<[string, string]> }> = [];

    // Top-level statements only: declaration emit indents anything nested.
    const stmt = /^(export\s+)?(?:declare\s+)?(const|let|var|function|class|abstract\s+class|enum)\s+([\w$]+)/gm;
    for (const m of src.matchAll(stmt)) {
      const kind: Kind = m[2] === 'let' || m[2] === 'var' ? 'const' : m[2].endsWith('class') ? 'class' : (m[2] as Kind);
      const info = { kind, decl: statementAt(src, m.index!).slice(0, 8000), file: rel, abs: file };
      local.set(m[3], info);
      if (m[1]) out.set(m[3], info);
    }
    // import { a, b as c } from 'm' | import X from 'm' | import X, { a } from 'm'
    const importStmt = /^import\s+(?!type\b)(?:([\w$]+)\s*(?:,\s*)?)?(?:\{([^}]*)\})?\s*from\s*['"]([^'"]+)['"]/gm;
    for (const m of src.matchAll(importStmt)) {
      if (m[1]) imported.set(m[1], { spec: m[3], name: 'default' });
      if (m[2]) for (const [name, alias] of parseNameList(m[2])) imported.set(alias, { spec: m[3], name });
    }
    // export default function X / export default class X
    for (const m of src.matchAll(/^export\s+default\s+(?:declare\s+)?(function|class|abstract\s+class)\s+([\w$]+)/gm)) {
      const kind: Kind = m[1] === 'function' ? 'function' : 'class';
      const info = { kind, decl: statementAt(src, m.index!).slice(0, 8000), file: rel, abs: file };
      local.set(m[2], info);
      out.set('default', info);
    }
    // export default X;
    for (const m of src.matchAll(/^export\s+default\s+([\w$]+)\s*;/gm)) localExports.push([m[1], 'default']);
    for (const m of src.matchAll(/^export\s*\*\s*from\s*['"]([^'"]+)['"]/gm)) star.push(m[1]);
    for (const m of src.matchAll(/^export\s+(?!type\b)\{([^}]*)\}(?:\s*from\s*['"]([^'"]+)['"])?/gm)) {
      const pairs = parseNameList(m[1]);
      if (m[2]) named.push({ spec: m[2], pairs });
      else localExports.push(...pairs);
    }

    this.scopes.set(file, { local, imported });
    const target = async (spec: string) => {
      const resolved = await this.resolve(file, spec);
      return resolved ? this.exportsOf(resolved, seen) : new Map<string, ExportInfo>();
    };

    for (const [name, alias] of localExports) {
      const info = local.get(name);
      if (info) out.set(alias, info);
      else if (imported.has(name)) {
        const from = imported.get(name)!;
        const found = (await target(from.spec)).get(from.name);
        if (found) out.set(alias, found);
      }
    }
    for (const { spec, pairs } of named) {
      const mod = await target(spec);
      for (const [name, alias] of pairs) {
        const found = mod.get(name);
        if (found) out.set(alias, found);
      }
    }
    // `export *` never overrides an explicit export of the same name.
    for (const spec of star) {
      for (const [name, info] of await target(spec)) if (!out.has(name)) out.set(name, info);
    }
    return out;
  }

  /** What `name` refers to in a parsed declaration file: a local declaration or an import. */
  async lookup(file: string, name: string): Promise<ExportInfo | undefined> {
    const scope = this.scopes.get(file);
    if (!scope) return undefined;
    const local = scope.local.get(name);
    if (local) return local;
    const from = scope.imported.get(name);
    if (!from) return undefined;
    const resolved = await this.resolve(file, from.spec);
    return resolved ? (await this.exportsOf(resolved)).get(from.name) : undefined;
  }
}

interface ClassifyContext {
  aliases: Map<string, string>;
  walker: DtsWalker;
  /** File whose scope names are looked up in. */
  abs: string;
  /** Aliases and declarations already being followed, to stop on cycles. */
  seen: Set<string>;
}

/** Splits a type at top-level `&` and `|`, ignoring those inside brackets and generics. */
function splitTopLevel(type: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let last = 0;
  for (let i = 0; i < type.length; i++) {
    const c = type[i];
    if ('([{<'.includes(c)) depth++;
    else if (')]}'.includes(c) || (c === '>' && type[i - 1] !== '=')) depth--;
    else if ((c === '&' || c === '|') && depth === 0) {
      parts.push(type.slice(last, i));
      last = i + 1;
    }
  }
  parts.push(type.slice(last));
  return parts.map((p) => p.trim()).filter(Boolean);
}

/** The first type argument of `Name<Arg, ...>`. */
function firstTypeArg(part: string): string | null {
  const open = part.indexOf('<');
  if (open === -1) return null;
  let depth = 0;
  for (let i = open; i < part.length; i++) {
    const c = part[i];
    if ('([{<'.includes(c)) depth++;
    else if (')]}'.includes(c) || (c === '>' && part[i - 1] !== '=')) depth--;
    if ((c === ',' && depth === 1) || depth === 0) return part.slice(open + 1, i);
  }
  return null;
}

/**
 * True if a type expression describes a React component: a function type that
 * returns an element, an object type with such a call signature, one of React's
 * component types, `typeof` a component, or one of the package's own type
 * aliases for any of these (including generic wrappers such as
 * `WithSlotMarker<typeof Checkbox>`).
 */
async function isComponentType(type: string, ctx: ClassifyContext): Promise<boolean> {
  for (const raw of splitTopLevel(type)) {
    let part = raw;
    while (part.startsWith('(') && part.endsWith(')') && !/=>/.test(part.slice(1, -1).replace(/\([^()]*\)/g, ''))) {
      part = part.slice(1, -1).trim();
    }
    // Function type, e.g. (<C>(props: P) => React.ReactElement)
    if (/^(?:<[^]*?>\s*)?\(/.test(part)) {
      const arrow = part.lastIndexOf('=>');
      if (arrow !== -1 && RENDERS.test(part.slice(arrow))) return true;
      continue;
    }
    // Object type with a call signature, e.g. { (props: P): JSX.Element; displayName?: string }
    if (part.startsWith('{')) {
      if (
        /[{;,]\s*(?:<[^>]*>\s*)?\([^)]*\)\s*:\s*[^;]*/.test(part) &&
        [...part.matchAll(/\)\s*:\s*([^;{}]+)/g)].some((m) => RENDERS.test(m[1]))
      ) {
        return true;
      }
      continue;
    }
    // typeof Checkbox: whatever Checkbox is declared as, in this file or the one it is imported from.
    const typeofName = /^typeof\s+([\w$]+)/.exec(part)?.[1];
    if (typeofName) {
      const key = `${ctx.abs}#${typeofName}`;
      if (ctx.seen.has(key)) continue;
      const info = await ctx.walker.lookup(ctx.abs, typeofName);
      if (info && (await isComponentInfo(info, { ...ctx, seen: new Set(ctx.seen).add(key) }))) return true;
      continue;
    }
    const head = /^(?:import\(\s*["'][^"']*["']\s*\)\.)?([\w$.]+)/.exec(part)?.[1];
    if (!head) continue;
    const name = head.split('.').pop()!;
    if (REACT_COMPONENT_TYPES.has(name)) return true;
    const arg = firstTypeArg(part);
    if (PASSTHROUGH_TYPES.has(name)) {
      if (arg !== null && (await isComponentType(arg, ctx))) return true;
      continue;
    }
    const alias = ctx.aliases.get(name);
    if (alias === undefined || ctx.seen.has(name)) continue;
    if (await isComponentType(alias, { ...ctx, seen: new Set(ctx.seen).add(name) })) return true;
    // A generic wrapper of the library's own, e.g. WithSlotMarker<T> = T & SlotMarker: check what it wraps.
    if (arg !== null && (await isComponentType(arg, ctx))) return true;
  }
  return false;
}

/** The declared type of `declare const X: T`. */
function declaredType(decl: string): string | null {
  const m = /\b(?:const|let|var)\s+[\w$]+\s*:/.exec(decl);
  return m ? decl.slice(m.index + m[0].length).trim() : null;
}

/** The return type of `declare function X<G>(params): R`, after the parameter list's closing paren. */
function returnType(decl: string): string {
  const head = /\bfunction\s+[\w$]+\s*(?:<[^(]*?>)?/.exec(decl);
  const open = decl.indexOf('(', head ? head.index + head[0].length : 0);
  let depth = 0;
  for (let i = open; open !== -1 && i < decl.length; i++) {
    if (decl[i] === '(') depth++;
    else if (decl[i] === ')' && --depth === 0) return decl.slice(i + 1);
  }
  return '';
}

/** True if a declaration is a React component, by its kind and declared type. */
async function isComponentInfo(info: ExportInfo, ctx: ClassifyContext): Promise<boolean> {
  if (info.kind === 'enum') return false;
  if (info.kind === 'class') return /\bextends\s+(?:React\.)?(?:Pure)?Component\b/.test(info.decl);
  if (info.kind === 'function') return RENDERS.test(returnType(info.decl));
  const type = declaredType(info.decl);
  return type !== null && isComponentType(type, { ...ctx, abs: info.abs });
}

async function isComponent(name: string, info: ExportInfo, ctx: ClassifyContext): Promise<boolean> {
  if (!PASCAL_CASE.test(name) || /Context$/.test(name)) return false;
  return isComponentInfo(info, ctx);
}

/**
 * Every type alias (and interface call/extends clause) declared anywhere in the
 * package, by name. Components are often typed through the library's own alias,
 * such as Mantine's MantineComponent<...>, which may be defined in a file that is
 * only reachable through type-only exports.
 */
async function collectTypeAliases(packageRoot: string): Promise<Map<string, string>> {
  const aliases = new Map<string, string>();
  const walk = async (dir: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== 'node_modules' && !e.name.startsWith('.')) await walk(full);
      } else if (/\.d\.[mc]?ts$/.test(e.name)) {
        const src = stripComments(await readFile(full, 'utf8'));
        for (const m of src.matchAll(/^(?:export\s+)?(?:declare\s+)?type\s+([\w$]+)\s*(?:<[^=]*?>)?\s*=/gm)) {
          if (!aliases.has(m[1])) aliases.set(m[1], statementAt(src, m.index! + m[0].length).trim());
        }
        for (const m of src.matchAll(/^(?:export\s+)?(?:declare\s+)?interface\s+([\w$]+)[^{]*?(?:\bextends\s+([^{]+))?\{/gm)) {
          if (aliases.has(m[1])) continue;
          const body = statementAt(src, m.index! + m[0].length - 1);
          const heads = m[2] ? m[2].split(/,(?![^<]*>)/).map((x) => x.trim()) : [];
          aliases.set(m[1], [...heads, `{${body.slice(1)}}`].join(' & '));
        }
      }
    }
  };
  await walk(packageRoot);
  return aliases;
}

/** Finds the types entry in package.json, preferring "exports" conditions like TypeScript does. */
function typesEntry(manifest: Record<string, unknown>): string | null {
  const fromCondition = (node: unknown): string | null => {
    if (typeof node === 'string') return /\.d\.[mc]?ts$/.test(node) ? node : null;
    if (!node || typeof node !== 'object' || Array.isArray(node)) return null;
    const o = node as Record<string, unknown>;
    for (const key of ['types', 'import', 'require', 'default', 'node']) {
      const found = key in o ? fromCondition(o[key]) : null;
      if (found) return found;
    }
    return null;
  };
  const exp = manifest.exports;
  const root = exp && typeof exp === 'object' && !Array.isArray(exp) && '.' in (exp as object) ? (exp as Record<string, unknown>)['.'] : exp;
  const conditioned = typeof root === 'object' ? fromCondition(root) : null;
  if (conditioned) return conditioned;
  for (const key of ['types', 'typings']) if (typeof manifest[key] === 'string') return manifest[key] as string;
  return 'index.d.ts';
}

const cache = new Map<string, Promise<DiscoveredComponent[]>>();

export class LibraryError extends Error {}

/**
 * Lists the components an npm package installed in the project exports. Cached
 * per installed version, so reinstalling a different version is picked up.
 */
export async function discoverNpmLibrary(projectRoot: string, pkg: string): Promise<DiscoveredLibrary> {
  const installed = await getInstalledVersion(projectRoot, pkg);
  if (!installed) {
    throw new LibraryError(
      `library ${pkg} is not installed in ${projectRoot}, so its components cannot be listed. Run npm install ${pkg} there.`,
    );
  }
  const packageRoot = path.dirname(installed.packageJsonPath);
  const key = `${installed.packageJsonPath}@${installed.version}`;
  let pending = cache.get(key);
  if (!pending) {
    pending = (async () => {
      const manifest = JSON.parse(await readFile(installed.packageJsonPath, 'utf8')) as Record<string, unknown>;
      const entry = path.resolve(packageRoot, typesEntry(manifest)!);
      const walker = new DtsWalker(packageRoot);
      const [exports, aliases] = await Promise.all([walker.exportsOf(entry), collectTypeAliases(packageRoot)]);
      if (exports.size === 0) {
        throw new LibraryError(
          `library ${pkg}@${installed.version} has no TypeScript declarations to read (looked for ${path.relative(packageRoot, entry)}). ` +
            'Map its components in "components" or a catalog instead.',
        );
      }
      const components: DiscoveredComponent[] = [];
      // Sequential: lookups may parse more files, and the walker's cache is not built for concurrent parses.
      for (const [name, info] of exports) {
        if (await isComponent(name, info, { aliases, walker, abs: info.abs, seen: new Set() })) {
          components.push({ name, file: info.file });
        }
      }
      return components.sort((a, b) => a.name.localeCompare(b.name));
    })();
    cache.set(key, pending);
    pending.catch(() => cache.delete(key));
  }
  return { package: pkg, version: installed.version, components: await pending };
}
