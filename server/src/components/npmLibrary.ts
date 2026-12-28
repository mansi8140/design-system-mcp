import { readdir, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { getInstalledVersion } from './packages.js';

/**
 * Discovers the React components an installed npm package exports, by reading
 * its TypeScript declaration files (.d.ts). The package's code is never run:
 * the walker follows `export *` / `export { X } from` chains from the package's
 * types entry point, into other installed packages when the library re-exports
 * from them (as @fluentui/react-components does), and keeps the PascalCase
 * value exports whose declared type is a React component. Components are named
 * as the library exports them, so imports stay on the library's public path.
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
const DECLARATIONS = /\.d\.[mc]?ts$/;
const PASCAL_CASE = /^[A-Z](?=[A-Za-z0-9]*[a-z])[A-Za-z0-9]*$/;

/** Removes comments, keeping string and template literals intact. */
export function stripComments(src: string): string {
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

/**
 * Parses `a, b as C, type D` into [local, exported] pairs. Type-only names are
 * skipped unless `withTypes` is set (they can name a type alias, never a value).
 */
function parseNameList(list: string, withTypes = false): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];
  for (const raw of list.split(',')) {
    let part = raw.trim();
    if (part.startsWith('type ')) {
      if (!withTypes) continue;
      part = part.slice(5).trim();
    }
    if (!part) continue;
    const m = /^([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(part);
    if (m) pairs.push([m[1], m[2] ?? m[1]]);
  }
  return pairs;
}

interface Scope {
  local: Map<string, ExportInfo>;
  /** Value imports: local name → where it comes from. */
  imported: Map<string, { spec: string; name: string }>;
  /** Value and type-only imports, for finding the package a type alias is declared in. */
  importedTypes: Map<string, { spec: string; name: string }>;
}

export interface TypeAlias {
  /** The alias's own name where it is declared (an import may rename it). */
  name: string;
  /** The aliased type, e.g. `NamedExoticComponent<Props & ...>`. */
  type: string;
  /** Declaration file the alias is in: the scope its own names are looked up in. */
  abs: string;
}

/** Splits `@scope/name/sub/path` into the package name and a subpath (`.` for the root). */
function splitSpecifier(spec: string): { name: string; subpath: string } | null {
  const parts = spec.split('/');
  const n = spec.startsWith('@') ? 2 : 1;
  if (parts.length < n || parts.slice(0, n).some((p) => !p)) return null;
  const rest = parts.slice(n).join('/');
  return { name: parts.slice(0, n).join('/'), subpath: rest ? `./${rest}` : '.' };
}

/** `@scope/name` → `@types/scope__name`, `name` → `@types/name`. */
function typesPackageFor(name: string): string {
  return `@types/${name.startsWith('@') ? name.slice(1).replace('/', '__') : name}`;
}

async function fileExists(file: string): Promise<boolean> {
  try {
    await readFile(file, { flag: 'r' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads declaration files the way TypeScript resolves them, without running any
 * code. Re-exports are followed within the package and into the packages it
 * depends on (`export { X } from 'other'`, `import { X } from 'other'; export { X }`,
 * `export * from 'other'`), resolved from the importing file's own location as
 * Node would. Every name a module exposes comes from its own export statements,
 * so a dependency's other exports never leak into the package's list.
 */
class DtsWalker {
  private modules = new Map<string, Promise<Map<string, ExportInfo>>>();
  private scopes = new Map<string, Scope>();
  private roots = new Map<string, Promise<{ root: string; name: string } | null>>();
  private aliasCache = new Map<string, Promise<Map<string, TypeAlias>>>();
  private fileAliasCache = new Map<string, Promise<Map<string, TypeAlias>>>();

  /** `boundary`: no declaration outside this folder is read. Without it, packages are found as Node finds them. */
  constructor(
    private readonly packageRoot: string,
    private readonly boundary?: string,
    /** Finds the source file an import in a project's own source file means. Declaration files never use it. */
    private readonly localFile?: (fromFile: string, spec: string) => Promise<string | null>,
  ) {}

  private outside(file: string): boolean {
    return this.boundary !== undefined && path.relative(this.boundary, file).split(path.sep)[0] === '..';
  }

  /** Where a declaration file is shown from: relative to the library, or `<package>/<path>` for a dependency's file. */
  async displayPath(file: string): Promise<string> {
    const rel = path.relative(this.packageRoot, file);
    if (!rel.startsWith('..') && !path.isAbsolute(rel) && !rel.split(path.sep).includes('node_modules')) return rel.split(path.sep).join('/');
    const pkg = await this.packageOf(file);
    if (!pkg) return file;
    return `${pkg.name}/${path.relative(pkg.root, file).split(path.sep).join('/')}`;
  }

  /** The installed package a file belongs to: the nearest folder up with a named package.json. */
  private packageOf(file: string): Promise<{ root: string; name: string } | null> {
    const dir = path.dirname(file);
    let pending = this.roots.get(dir);
    if (!pending) {
      pending = (async () => {
        for (let d = dir; ; d = path.dirname(d)) {
          try {
            const manifest = JSON.parse(await readFile(path.join(d, 'package.json'), 'utf8')) as { name?: unknown };
            if (typeof manifest.name === 'string') return { root: d, name: manifest.name };
          } catch {
            // No package.json here, or a nested one without a name (e.g. dist/package.json with only "type").
          }
          if (path.basename(d) === 'node_modules' || path.dirname(d) === d || d === this.boundary) return null;
        }
      })();
      this.roots.set(dir, pending);
    }
    return pending;
  }

  /** Every type alias of the package that `file` belongs to. */
  private aliasesFor(file: string): Promise<Map<string, TypeAlias>> {
    return this.packageOf(file).then((pkg) => {
      const root = pkg?.root ?? this.packageRoot;
      let pending = this.aliasCache.get(root);
      if (!pending) {
        pending = collectTypeAliases(root);
        this.aliasCache.set(root, pending);
      }
      return pending;
    });
  }

  /**
   * The type alias `name` means in `file`: one declared in the file's own
   * package, else the one it imports from another package (e.g. Fluent's
   * `import type { ForwardRefComponent } from '@fluentui/react-utilities'`).
   */
  async typeAlias(file: string, name: string, depth = 0): Promise<TypeAlias | undefined> {
    // As TypeScript scopes names: the file's own declaration, then what it imports, then (for
    // aliases only reachable through type-only exports) any declaration in the same package.
    const local = (await this.fileAliases(file)).get(name);
    if (local) return local;
    if (!this.scopes.has(file)) await this.exportsOf(file);
    const from = this.scopes.get(file)?.importedTypes.get(name);
    if (from) {
      const resolved = await this.resolve(file, from.spec);
      const found = resolved
        ? ((await this.fileAliases(resolved)).get(from.name) ??
          // The package may itself import the type from another, as @fluentui/react-components does.
          (depth < 5 ? await this.typeAlias(resolved, from.name, depth + 1) : undefined))
        : undefined;
      if (found) return found;
    }
    // A name in a project's own source is only what that file declares or imports.
    if (!DECLARATIONS.test(file)) return undefined;
    return (await this.aliasesFor(file)).get(name);
  }

  /** The type aliases and interfaces declared in one file. */
  private fileAliases(file: string): Promise<Map<string, TypeAlias>> {
    let pending = this.fileAliasCache.get(file);
    if (!pending) {
      pending = readFile(file, 'utf8').then(
        (src) => aliasesInSource(stripComments(src), file, new Map()),
        () => new Map<string, TypeAlias>(),
      );
      this.fileAliasCache.set(file, pending);
    }
    return pending;
  }

  /** Where a package folder really is. pnpm and workspaces link packages, whose own dependencies are beside the target. */
  private real(dir: string): Promise<string> {
    return this.boundary === undefined ? realpath(dir).catch(() => dir) : Promise.resolve(dir);
  }

  /** Maps a bare specifier to the declaration file of the installed package it names, as Node finds it from `fromFile`. */
  async resolveBare(fromFile: string, spec: string): Promise<string | null> {
    const parsed = splitSpecifier(spec);
    if (!parsed || parsed.name.startsWith('node:')) return null;
    for (const name of [parsed.name, typesPackageFor(parsed.name)]) {
      for (let dir = path.dirname(fromFile); ; dir = path.dirname(dir)) {
        const found = path.join(dir, 'node_modules', name);
        const root = await this.real(found);
        let manifest: Record<string, unknown> | null = null;
        try {
          manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')) as Record<string, unknown>;
        } catch {
          // Not installed at this level.
        }
        if (manifest) {
          const entry = typesEntry(manifest, parsed.subpath);
          if (entry) {
            const file = path.resolve(root, entry);
            if (!this.outside(file) && (await fileExists(file))) return file;
          }
          // A subpath without an "exports" entry: resolve it as a path inside the package.
          if (parsed.subpath !== '.') {
            const file = await this.resolveRelative(path.join(root, 'index.d.ts'), parsed.subpath);
            if (file) return file;
          }
          break; // The package Node finds ships no declarations; try its @types package.
        }
        if (path.dirname(dir) === dir || dir === this.boundary) break;
      }
    }
    return null;
  }

  /** Maps a specifier to the declaration file TypeScript would use: relative, or in an installed package. */
  private async resolve(fromFile: string, spec: string): Promise<string | null> {
    const local = this.localFile && !DECLARATIONS.test(fromFile) ? await this.localFile(fromFile, spec) : null;
    if (local) return local;
    if (!spec.startsWith('.')) return this.resolveBare(fromFile, spec);
    return this.resolveRelative(fromFile, spec);
  }

  private async resolveRelative(fromFile: string, spec: string): Promise<string | null> {
    const base = path.resolve(path.dirname(fromFile), spec);
    const stem = base.replace(/\.(?:js|mjs|cjs|jsx|ts|mts|cts|tsx)$/, '');
    const ext = /\.mjs$/.test(base) ? ['.d.mts', '.d.ts'] : /\.cjs$/.test(base) ? ['.d.cts', '.d.ts'] : ['.d.ts', '.d.mts', '.d.cts'];
    const candidates = [
      ...(/\.d\.[mc]?ts$/.test(base) ? [base] : []),
      ...ext.map((e) => stem + e),
      ...['index.d.ts', 'index.d.mts', 'index.d.cts'].map((f) => path.join(base, f)),
    ];
    for (const file of candidates) {
      if (this.outside(file)) continue;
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
    if (this.outside(file)) return new Map();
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
    // Type aliases can also arrive through `import type { A } from 'm'` or `import { type A } from 'm'`.
    const importedTypes = new Map(imported);
    for (const m of src.matchAll(/^import\s+(type\s+)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/gm)) {
      for (const [name, alias] of parseNameList(m[2], true)) importedTypes.set(alias, { spec: m[3], name });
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

    // `export { A } from 'm'` and `export type { A } from 'm'` pass a type on without importing it.
    for (const m of src.matchAll(/^export\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/gm)) {
      for (const [name, alias] of parseNameList(m[1], true)) if (!importedTypes.has(alias)) importedTypes.set(alias, { spec: m[2], name });
    }

    this.scopes.set(file, { local, imported, importedTypes });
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
    // `export *` never re-exports a module's default export.
    for (const spec of star) {
      for (const [name, info] of await target(spec)) if (name !== 'default' && !out.has(name)) out.set(name, info);
    }
    return out;
  }

  /** What `name` refers to in a parsed declaration file: a local declaration or an import. */
  async lookup(file: string, name: string): Promise<ExportInfo | undefined> {
    if (!this.scopes.has(file)) await this.exportsOf(file);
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
  walker: DtsWalker;
  /** File whose scope names are looked up in. */
  abs: string;
  /** Aliases and declarations already being followed, to stop on cycles. */
  seen: Set<string>;
}

/** Splits a type at top-level `&` and `|`, ignoring those inside brackets and generics. */
export function splitTopLevel(type: string): string[] {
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
export function firstTypeArg(part: string): string | null {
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
 * component types, `typeof` a component, or a type alias for any of these:
 * the package's own (including generic wrappers such as
 * `WithSlotMarker<typeof Checkbox>`) or one imported from another package.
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
    const alias = await ctx.walker.typeAlias(ctx.abs, name);
    const key = alias ? `${alias.abs}#type ${name}` : '';
    if (alias === undefined || ctx.seen.has(key)) continue;
    // The alias's own names are looked up where it is declared, which may be another package.
    if (await isComponentType(alias.type, { ...ctx, abs: alias.abs, seen: new Set(ctx.seen).add(key) })) return true;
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
  // Any namespace name: declaration bundlers rename `React` (e.g. `import type * as React_2 from 'react'`).
  if (info.kind === 'class') return /\bextends\s+(?:[\w$]+\.)?(?:Pure)?Component\b/.test(info.decl);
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
/** Adds the type aliases and interfaces declared in one file's source (comments removed); the first of a name wins. */
function aliasesInSource(src: string, file: string, aliases: Map<string, TypeAlias>): Map<string, TypeAlias> {
  for (const m of src.matchAll(/^(?:export\s+)?(?:declare\s+)?type\s+([\w$]+)\s*(?:<[^=]*?>)?\s*=/gm)) {
    if (!aliases.has(m[1])) aliases.set(m[1], { name: m[1], type: statementAt(src, m.index! + m[0].length).trim(), abs: file });
  }
  for (const m of src.matchAll(/^(?:export\s+)?(?:declare\s+)?interface\s+([\w$]+)[^{]*?(?:\bextends\s+([^{]+))?\{/gm)) {
    if (aliases.has(m[1])) continue;
    const body = statementAt(src, m.index! + m[0].length - 1);
    const heads = m[2] ? m[2].split(/,(?![^<]*>)/).map((x) => x.trim()) : [];
    aliases.set(m[1], { name: m[1], type: [...heads, `{${body.slice(1)}}`].join(' & '), abs: file });
  }
  return aliases;
}

async function collectTypeAliases(packageRoot: string): Promise<Map<string, TypeAlias>> {
  const aliases = new Map<string, TypeAlias>();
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
        aliasesInSource(stripComments(await readFile(full, 'utf8')), full, aliases);
      }
    }
  };
  await walk(packageRoot);
  return aliases;
}

/**
 * Finds the types entry in package.json for the package root (`.`) or a
 * subpath such as `./unstable`, preferring "exports" conditions like TypeScript
 * does. A subpath the "exports" map doesn't list gives null.
 */
function typesEntry(manifest: Record<string, unknown>, subpath = '.'): string | null {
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
  const map = exp && typeof exp === 'object' && !Array.isArray(exp) && Object.keys(exp).some((k) => k.startsWith('.'));
  if (subpath !== '.') return map ? fromCondition((exp as Record<string, unknown>)[subpath]) : null;
  const root = map ? (exp as Record<string, unknown>)['.'] : exp;
  const conditioned = typeof root === 'object' ? fromCondition(root) : null;
  if (conditioned) return conditioned;
  for (const key of ['types', 'typings']) if (typeof manifest[key] === 'string') return manifest[key] as string;
  return 'index.d.ts';
}

const cache = new Map<string, Promise<DiscoveredComponent[]>>();

export class LibraryError extends Error {}

interface Opened {
  version: string;
  packageRoot: string;
  entry: string;
  walker: DtsWalker;
}

/** An installed package's declaration entry, with a reader for it. `subpath` is "." or, for "pkg/Button", "./Button". */
async function openPackage(projectRoot: string, pkg: string, notInstalled: string, boundary?: string, subpath = '.'): Promise<Opened> {
  const installed = await getInstalledVersion(projectRoot, pkg, boundary);
  if (!installed) throw new LibraryError(notInstalled);
  const linked = path.dirname(installed.packageJsonPath);
  const packageRoot = boundary === undefined ? await realpath(linked) : linked;
  const manifest = JSON.parse(await readFile(installed.packageJsonPath, 'utf8')) as Record<string, unknown>;
  const walker = new DtsWalker(packageRoot, boundary);
  if (subpath === '.') {
    const entry = path.resolve(packageRoot, typesEntry(manifest)!);
    if (await fileExists(entry)) return { version: installed.version, packageRoot, entry, walker };
  }
  // A subpath, or a package whose types are in @types.
  const spec = subpath === '.' ? pkg : `${pkg}/${subpath.slice(2)}`;
  const entry = await walker.resolveBare(path.join(projectRoot, 'index.ts'), spec);
  if (entry) return { version: installed.version, packageRoot, entry, walker };
  const looked = subpath === '.' ? path.relative(packageRoot, path.resolve(packageRoot, typesEntry(manifest)!)) : spec;
  throw new LibraryError(`${pkg}@${installed.version} has no TypeScript declarations to read (looked for ${looked}).`);
}

/**
 * Lists the components an npm package installed in the project exports. Cached
 * per installed version, so reinstalling a different version is picked up.
 */
export async function discoverNpmLibrary(projectRoot: string, pkg: string, boundary?: string): Promise<DiscoveredLibrary> {
  const missing = `library ${pkg} is not installed in ${projectRoot}, so its components cannot be listed. Run npm install ${pkg} there.`;
  const installed = await getInstalledVersion(projectRoot, pkg, boundary);
  if (!installed) throw new LibraryError(missing);
  const key = `${installed.packageJsonPath}@${installed.version}#${boundary ?? ''}`;
  let pending = cache.get(key);
  if (!pending) {
    pending = (async () => {
      const { walker, entry, packageRoot } = await openPackage(projectRoot, pkg, missing, boundary).catch((err) => {
        if (!(err instanceof LibraryError)) throw err;
        throw new LibraryError(`library ${err.message} Map its components in "components" or a catalog instead.`);
      });
      const exports = await walker.exportsOf(entry);
      if (exports.size === 0) {
        throw new LibraryError(
          `library ${pkg}@${installed.version} exports no values that could be read from ${path.relative(packageRoot, entry)}, including through the packages it re-exports from. ` +
            'Map its components in "components" or a catalog instead.',
        );
      }
      const components: DiscoveredComponent[] = [];
      // Sequential: lookups may parse more files, and the walker's cache is not built for concurrent parses.
      for (const [name, info] of exports) {
        if (await isComponent(name, info, { walker, abs: info.abs, seen: new Set() })) {
          components.push({ name, file: await walker.displayPath(info.abs) });
        }
      }
      return components.sort((a, b) => a.name.localeCompare(b.name));
    })();
    cache.set(key, pending);
    pending.catch(() => cache.delete(key));
  }
  return { package: pkg, version: installed.version, components: await pending };
}

/**
 * The components of an installed package whose name passes `matches`. Unlike discoverNpmLibrary it only examines
 * those, so asking about one name stays quick for a package with thousands of exports.
 */
export async function findInPackage(projectRoot: string, pkg: string, matches: (name: string) => boolean): Promise<DiscoveredLibrary> {
  const { version, walker, entry } = await openPackage(projectRoot, pkg, `${pkg} is not installed for ${projectRoot}. Run npm install ${pkg} there.`);
  const components: DiscoveredComponent[] = [];
  for (const [name, info] of await walker.exportsOf(entry)) {
    if (matches(name) && (await isComponent(name, info, { walker, abs: info.abs, seen: new Set() }))) {
      components.push({ name, file: await walker.displayPath(info.abs) });
    }
  }
  return { package: pkg, version, components };
}

/** One export of a package, as declared: where it is and what its declaration says. */
export interface ExportedDeclaration {
  kind: 'const' | 'function' | 'class' | 'enum';
  /** Declaration text without comments, e.g. `export declare const Button: ForwardRefComponent<ButtonProps>`. */
  decl: string;
  /** Absolute path of the declaration file, which may be in a package the library re-exports from. */
  abs: string;
}

/** Read-only access to an installed package's declarations, for questions about one export. */
export interface PackageDeclarations {
  version: string;
  /** The export named `name` (or 'default'), followed through re-exports into other packages. */
  exportOf(name: string): Promise<ExportedDeclaration | undefined>;
  /** What a value name used in `file` (e.g. in `typeof X`) refers to. */
  lookup(file: string, name: string): Promise<ExportedDeclaration | undefined>;
  /** The type alias or interface a type name used in `file` refers to, in its own package or one it imports from. */
  typeAlias(file: string, name: string): Promise<TypeAlias | undefined>;
  /** A declaration file shown relative to the package, or as `<package>/<path>` for a dependency's file. */
  displayPath(file: string): Promise<string>;
}

function readerOf(walker: DtsWalker): Omit<PackageDeclarations, 'version' | 'exportOf'> {
  return {
    lookup: async (file, name) => pick(await walker.lookup(file, name)),
    typeAlias: (file, name) => walker.typeAlias(file, name),
    displayPath: (file) => walker.displayPath(file),
  };
}

const pick = (info: ExportInfo | undefined): ExportedDeclaration | undefined => info && { kind: info.kind, decl: info.decl, abs: info.abs };

/**
 * Opens an installed package's declarations with the same reader component
 * discovery uses. Nothing is executed; files are read as text when needed.
 */
export async function openDeclarations(projectRoot: string, pkg: string, boundary?: string, subpath?: string): Promise<PackageDeclarations> {
  const missing = `${pkg} is not installed in ${projectRoot}, so its declarations cannot be read. Run npm install ${pkg} there.`;
  const { version, walker, entry } = await openPackage(projectRoot, pkg, missing, boundary, subpath);
  return { version, exportOf: async (name) => pick((await walker.exportsOf(entry)).get(name)), ...readerOf(walker) };
}

/** Reads the types a project's own source files use, following their imports into the project and its packages. */
export function openSources(
  projectRoot: string,
  localFile: (fromFile: string, spec: string) => Promise<string | null>,
): Omit<PackageDeclarations, 'version' | 'exportOf'> {
  return readerOf(new DtsWalker(projectRoot, undefined, localFile));
}
