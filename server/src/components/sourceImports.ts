import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { stripComments } from './npmLibrary.js';

/**
 * Reads the static imports and exports of a project's own source files, as text. It answers one
 * question: which package export, or which component of the project's own, does a name in this file
 * stand for? Nothing is run, and forms it does not follow (require, dynamic import) are left to the caller to name.
 */

export interface ImportedName {
  /** The name the code uses, e.g. "SaveButton". */
  local: string;
  /** The name the module exports: "Button", "default", or "*" for a namespace import. */
  exported: string;
  /** The module as written, e.g. "@fluentui/react-components" or "./SaveButton". */
  spec: string;
}

export interface SourceModule {
  /** The source without comments. */
  code: string;
  imports: ImportedName[];
  /** `export { a as b }` of the file's own or imported names: exported → local. */
  exportedLocals: Map<string, string>;
  /** `export { a as b } from 'm'`: exported → where it comes from. */
  reexports: Map<string, { spec: string; exported: string }>;
  /** `export * from 'm'`. */
  stars: string[];
  /** Names declared at the top level of the file. */
  declared: Set<string>;
}

function names(list: string): Array<[string, string]> {
  return list.split(',').flatMap((raw): Array<[string, string]> => {
    const m = /^([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(raw.trim().replace(/\s+/g, ' '));
    return m && !/^type [\w$]/.test(raw.trim()) ? [[m[1], m[2] ?? m[1]]] : [];
  });
}

export function parseSource(source: string): SourceModule {
  const code = stripComments(source);
  const imports: ImportedName[] = [];
  // A snippet can hold several statements on a line, so an import may also follow a semicolon.
  for (const m of code.matchAll(/(?:^|;)[ \t]*import\s+(?!type\s+[\w${*])([\w$*{][^'"();]*?)\s*from\s*(['"])([^'"\n]+)\2/gm)) {
    const [, clause, , spec] = m;
    const braces = /\{([^}]*)\}/.exec(clause);
    const outside = clause.replace(/\{[^}]*\}/, '');
    const namespace = /\*\s*as\s+([\w$]+)/.exec(outside)?.[1];
    const byDefault = /^\s*([\w$]+)/.exec(outside)?.[1];
    if (byDefault) imports.push({ local: byDefault, exported: 'default', spec });
    if (namespace) imports.push({ local: namespace, exported: '*', spec });
    for (const [exported, local] of names(braces?.[1] ?? '')) imports.push({ local, exported, spec });
  }

  const exportedLocals = new Map<string, string>();
  const reexports = new Map<string, { spec: string; exported: string }>();
  for (const m of code.matchAll(/^[ \t]*export\s*\{([^}]*)\}(?:\s*from\s*(['"])([^'"\n]+)\2)?/gm)) {
    for (const [from, to] of names(m[1])) {
      if (m[3]) reexports.set(to, { spec: m[3], exported: from });
      else exportedLocals.set(to, from);
    }
  }
  const stars = [...code.matchAll(/^[ \t]*export\s*\*\s*from\s*(['"])([^'"\n]+)\1/gm)].map((m) => m[2]);

  const declared = new Set<string>();
  for (const m of code.matchAll(/^(export\s+)?(default\s+)?(?:async\s+)?(?:const|let|var|function|class)\s+([\w$]+)/gm)) {
    declared.add(m[3]);
    if (m[1]) exportedLocals.set(m[2] ? 'default' : m[3], m[3]);
  }
  const byName = /^export\s+default\s+([\w$]+)\s*;?\s*$/m.exec(code)?.[1];
  if (byName) exportedLocals.set('default', byName);
  // `export default memo(SaveButton)` still names one component of this file.
  const wrapped = /^export\s+default\s+(?:[\w$]+\.)?(?:memo|forwardRef|observer)\s*(?:<[^(]*>)?\(\s*([\w$]+)\s*\)/m.exec(code)?.[1];
  if (wrapped) exportedLocals.set('default', wrapped);
  return { code, imports, exportedLocals, reexports, stars, declared };
}

/** `@scope/name/sub` → the package `@scope/name` and the subpath `./sub` (`.` for the package itself). */
export function splitPackage(spec: string): { name: string; subpath: string } | null {
  const m = /^((?:@[a-z0-9~-][\w.~-]*\/)?[a-z0-9~-][\w.~-]*)(\/.+)?$/i.exec(spec);
  return m && !spec.startsWith('~/') ? { name: m[1], subpath: m[2] ? `.${m[2]}` : '.' } : null;
}

const EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js', '.mts', '.mjs'];
const isFile = (file: string) => stat(file).then((s) => s.isFile(), () => false);

/** The source file a path without an extension means: the file, or a folder's index. */
async function sourceAt(base: string): Promise<string | null> {
  const stem = base.replace(/\.(?:js|jsx|mjs)$/, '');
  for (const file of [base, ...EXTENSIONS.map((e) => stem + e), ...EXTENSIONS.map((e) => path.join(base, `index${e}`))]) {
    if (/\.[mc]?[jt]sx?$/.test(file) && (await isFile(file))) return file;
  }
  return null;
}

/** compilerOptions.paths of the nearest tsconfig.json or jsconfig.json, following relative `extends`. */
async function pathAliases(fromFile: string): Promise<{ base: string; paths: Record<string, string[]> } | null> {
  const read = async (file: string, depth = 0): Promise<{ base: string; paths: Record<string, string[]> } | null> => {
    let json: { extends?: unknown; compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> } };
    try {
      json = JSON.parse(stripComments(await readFile(file, 'utf8')).replace(/,(\s*[}\]])/g, '$1'));
    } catch {
      return null;
    }
    const { baseUrl, paths } = json.compilerOptions ?? {};
    if (paths) return { base: path.resolve(path.dirname(file), baseUrl ?? '.'), paths };
    if (depth > 4) return null;
    for (const parent of [json.extends].flat()) {
      if (typeof parent !== 'string' || !parent.startsWith('.')) continue;
      const target = path.resolve(path.dirname(file), parent);
      const found = await read(/\.json$/.test(target) ? target : `${target}.json`, depth + 1);
      if (found) return found;
    }
    return null;
  };
  for (let dir = path.dirname(fromFile); ; dir = path.dirname(dir)) {
    for (const name of ['tsconfig.json', 'jsconfig.json']) {
      if (await isFile(path.join(dir, name))) return read(path.join(dir, name));
    }
    if (path.dirname(dir) === dir) return null;
  }
}

/** The project source file an import means, or null when it names a package or nothing on disk. */
export async function localFile(fromFile: string, spec: string): Promise<string | null> {
  if (/^\.{1,2}(?:\/|$)/.test(spec)) return sourceAt(path.resolve(path.dirname(fromFile), spec));
  const aliases = await pathAliases(fromFile);
  for (const [pattern, targets] of Object.entries(aliases?.paths ?? {})) {
    const [before, after] = pattern.split('*');
    const matches = after === undefined ? spec === pattern : spec.startsWith(before) && spec.endsWith(after);
    if (!matches) continue;
    const rest = after === undefined ? '' : spec.slice(before.length, spec.length - after.length);
    for (const target of targets) {
      const file = await sourceAt(path.resolve(aliases!.base, target.replace('*', rest)));
      if (file && !file.includes(`${path.sep}node_modules${path.sep}`)) return file;
    }
  }
  return null;
}

/** Where a name leads: a package's export, or a component written in one of the project's own files. */
export type Origin =
  | { kind: 'package'; spec: string; exported: string; via: string[] }
  | { kind: 'local'; file: string; name: string; via: string[] }
  | { kind: 'unknown'; reason: string };

/** Follows an export of a project file through the project's re-exports to what it really is. */
export async function followExport(file: string, exported: string, via: string[] = []): Promise<Origin> {
  if (via.includes(file) || via.length > 10) return { kind: 'unknown', reason: `the re-exports of ${exported} go round in a circle` };
  const next = [...via, file];
  const mod = parseSource(await readFile(file, 'utf8'));
  const from = mod.reexports.get(exported);
  if (from) return followImport(file, from.spec, from.exported, next);
  const local = mod.exportedLocals.get(exported);
  if (local) return followLocal(file, mod, local, next);
  const maybe: string[] = [];
  for (const spec of exported === 'default' ? [] : mod.stars) {
    const target = await localFile(file, spec);
    if (!target) {
      maybe.push(spec);
      continue;
    }
    const found = await followExport(target, exported, next);
    if (found.kind !== 'unknown') return found;
  }
  // The caller checks that the package has the export.
  if (maybe.length === 1) return followImport(file, maybe[0], exported, next);
  return { kind: 'unknown', reason: maybe.length ? `it may come from any of ${maybe.join(', ')}` : `no export named ${exported} was found` };
}

/** What a name used inside a project file stands for. */
export async function followLocal(file: string, mod: SourceModule, name: string, via: string[]): Promise<Origin> {
  const from = mod.imports.find((i) => i.local === name);
  if (from) return followImport(file, from.spec, from.exported, via);
  if (mod.declared.has(name)) return { kind: 'local', file, name, via };
  return { kind: 'unknown', reason: `${name} is neither declared nor imported by a static import` };
}

export async function followImport(file: string, spec: string, exported: string, via: string[] = []): Promise<Origin> {
  const target = await localFile(file, spec);
  if (target) return followExport(target, exported, via);
  if (/^\.{1,2}(?:\/|$)/.test(spec)) return { kind: 'unknown', reason: `no source file was found for ${spec}` };
  if (/^(?:@\/|~|#|\/|[a-z]+:)/.test(spec) || !splitPackage(spec)) {
    return { kind: 'unknown', reason: `${spec} looks like a path alias, and the nearest tsconfig.json or jsconfig.json does not map it to a file` };
  }
  return { kind: 'package', spec, exported, via };
}

/** A top-level declaration's own text: up to the next statement that starts a line. */
export function declarationText(code: string, name: string): string {
  const start = new RegExp(`^(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?(?:const|let|var|function|class)\\s+${name.replace(/\$/g, '\\$')}\\b`, 'm').exec(code);
  if (!start) return '';
  const rest = code.slice(start.index + start[0].length);
  const end = /^(?:export|import|const|let|var|function|class|type|interface|async|declare)\b/m.exec(rest);
  return start[0] + (end ? rest.slice(0, end.index) : rest);
}

/** The imported components a declaration renders or wraps: `<Button`, `styled(Button)`, `createElement(Button`. */
export function rendered(text: string, mod: SourceModule): ImportedName[] {
  return mod.imports.flatMap((i) => {
    const local = i.local.replace(/\$/g, '\\$');
    if (i.exported === '*') {
      const members = [...text.matchAll(new RegExp(`(?:<|\\b(?:styled|createElement|memo|forwardRef)\\(\\s*)${local}\\.([A-Z][\\w$]*)`, 'g'))];
      return [...new Set(members.map((m) => m[1]))].map((name) => ({ ...i, local: `${i.local}.${name}`, exported: name }));
    }
    return new RegExp(`<${local}(?=[\\s/>])|\\b(?:styled|createElement|memo)\\(\\s*${local}\\b`).test(text) && /^[A-Z]/.test(i.local) ? [i] : [];
  });
}
