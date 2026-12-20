import { readFile } from 'node:fs/promises';
import type { ConfigSource } from '../config.js';
import { ResolveError } from '../shared/errors.js';
import { resolveComponentMapping, type ResolvedComponent } from './components.js';
import {
  firstTypeArg,
  LibraryError,
  openDeclarations,
  splitTopLevel,
  stripComments,
  type ExportedDeclaration,
  type PackageDeclarations,
} from './npmLibrary.js';

/**
 * get_component_props: what an installed component's declarations say about its
 * props. It reads the .d.ts files as text, the same way component discovery
 * does, and never runs library code or a TypeScript compiler. It reads
 * plain object members of the props type and of non-generic aliases and
 * interfaces it is built from; anything else in the props type (generic
 * helpers such as Omit<...> or Fluent's ComponentProps<Slots>, conditional or
 * mapped types) is reported as unresolved, and the result is partial: a prop
 * not found then is unverified, never invalid.
 */

export type Choice = string | number | boolean;

export interface PropInfo {
  name: string;
  /**
   * declared: found in the declarations. not-declared: the whole props type was
   * read and the prop is not in it. unverified: the reader could not read all
   * of the props type, so it cannot say either way.
   */
  status: 'declared' | 'not-declared' | 'unverified';
  /** The declared type, as written in the declaration. */
  type?: string;
  /** True if the member has no `?`. */
  required?: boolean;
  /** Literal values the type allows, after following non-generic aliases (`ButtonSize` → 'small' | ...). */
  choices?: Choice[];
  /** True only if the type is a closed set: every member of the union is one of `choices` (or undefined/null). */
  exhaustive?: boolean;
  /** The `@default` the declaration's documentation states, as written. Absent when not documented. */
  default?: string;
  /** The first paragraph of the member's documentation. */
  description?: string;
  /** The type the member is declared in and its declaration file. */
  declaredIn?: { type: string; file: string };
  /** Why the prop is unverified or not declared. */
  reason?: string;
}

export interface ComponentProps extends ResolvedComponent {
  /** The component's own declaration, which may be in a package the public package re-exports from. */
  declaration: { file: string; type: string };
  /** How the props type was read. */
  propsType: {
    /** The types whose members were read, with their files. */
    readFrom: Array<{ type: string; file: string }>;
    /** Parts of the props type this reader does not evaluate. Empty when the whole props type was read. */
    unresolved: string[];
  };
  /** True if part of the props type could not be read: missing props are then unverified, not invalid. */
  partial: boolean;
  props: PropInfo[];
  note?: string;
}

/** React types whose first type argument is the component's props. */
const PROPS_CARRIERS = new Set([
  'FC', 'FunctionComponent', 'VFC', 'ComponentType', 'ComponentClass',
  'ExoticComponent', 'NamedExoticComponent', 'ForwardRefExoticComponent',
]);
const MAX_DEPTH = 8;

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/** A type expression and the declaration file its names are looked up in. */
interface Scoped {
  expr: string;
  scope: string;
}

/**
 * Index of the first character at or after `from` for which `stop` is true at
 * bracket depth 0, skipping comments and string literals. -1 if none.
 */
function scan(src: string, from: number, stop: (c: string, i: number) => boolean): number {
  let depth = 0;
  for (let i = from; i < src.length; i++) {
    const c = src[i];
    const n = src[i + 1];
    if (c === '/' && n === '/') {
      const end = src.indexOf('\n', i);
      i = end === -1 ? src.length : end - 1;
      continue;
    }
    if (c === '/' && n === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end === -1 ? src.length : end + 1;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      i++;
      while (i < src.length && src[i] !== c) i += src[i] === '\\' ? 2 : 1;
      continue;
    }
    if (depth === 0 && stop(c, i)) return i;
    if ('([{<'.includes(c)) depth++;
    else if (')]}'.includes(c) || (c === '>' && src[i - 1] !== '=')) depth--;
  }
  return -1;
}

/** Splits at top-level `sep`, keeping comments (so member docs survive). */
function splitRaw(src: string, sep: string): string[] {
  const parts: string[] = [];
  let last = 0;
  for (let at = scan(src, 0, (c) => c === sep); at !== -1; at = scan(src, last, (c) => c === sep)) {
    parts.push(src.slice(last, at));
    last = at + 1;
  }
  parts.push(src.slice(last));
  return parts.map((p) => p.trim()).filter(Boolean);
}

/** Every type argument of `Name<A, B>`. */
function typeArgs(part: string): string[] {
  const first = firstTypeArg(part);
  if (first === null) return [];
  const open = part.indexOf('<');
  const close = scan(part, open + 1, (c) => c === '>');
  return splitRaw(part.slice(open + 1, close === -1 ? undefined : close), ',');
}

interface RawDeclaration {
  /** Type parameter names; empty for a non-generic declaration. */
  params: string[];
  /** The aliased type, or for an interface its `extends` heads and body joined with `&`. Comments kept. */
  body: string;
}

const fileCache = new Map<string, Promise<string>>();
function readRaw(file: string): Promise<string> {
  let pending = fileCache.get(file);
  if (!pending) {
    pending = readFile(file, 'utf8');
    fileCache.set(file, pending);
    pending.catch(() => fileCache.delete(file));
  }
  return pending;
}

/** Finds `type Name<...> = ...;` or `interface Name<...> extends ... { ... }` in a file, with its comments. */
async function rawDeclaration(file: string, name: string): Promise<RawDeclaration | null> {
  let src: string;
  try {
    src = await readRaw(file);
  } catch {
    return null;
  }
  const re = new RegExp(`^[ \\t]*(?:export\\s+)?(?:declare\\s+)?(type|interface)\\s+${name.replace(/\$/g, '\\$')}\\b`, 'm');
  const m = re.exec(src);
  if (!m) return null;
  let at = m.index + m[0].length;
  while (/\s/.test(src[at])) at++;
  let params: string[] = [];
  if (src[at] === '<') {
    const close = scan(src, at + 1, (c) => c === '>');
    if (close === -1) return null;
    params = splitRaw(src.slice(at + 1, close), ',').map((p) => /^[\w$]+/.exec(stripComments(p).trim())?.[0] ?? p);
    at = close + 1;
  }
  if (m[1] === 'type') {
    const eq = src.indexOf('=', at);
    const end = scan(src, eq + 1, (c) => c === ';');
    return { params, body: src.slice(eq + 1, end === -1 ? undefined : end).trim() };
  }
  const open = scan(src, at, (c) => c === '{');
  if (open === -1) return null;
  const close = matchBrace(src, open);
  const header = stripComments(src.slice(at, open));
  const heads = /\bextends\b([^]*)$/.exec(header)?.[1];
  const parts = heads ? splitTopLevel(heads.replace(/,/g, ' & ')) : [];
  return { params, body: [...parts, src.slice(open, close + 1)].join(' & ') };
}

/** Index of the `}` matching the `{` at `open`. */
function matchBrace(src: string, open: number): number {
  const end = scan(src, open + 1, (c) => c === '}');
  return end === -1 ? src.length - 1 : end;
}

interface Member {
  name: string;
  type: string;
  required: boolean;
  doc?: string;
}

/** The members of an object type literal `{ ... }`, each with the JSDoc right before it. */
function objectMembers(literal: string): { members: Member[]; indexSignature?: string } {
  const inner = literal.slice(literal.indexOf('{') + 1, literal.lastIndexOf('}'));
  const members: Member[] = [];
  let indexSignature: string | undefined;
  let doc: string | undefined;
  let i = 0;
  while (i < inner.length) {
    if (/\s|[;,]/.test(inner[i])) {
      i++;
      continue;
    }
    if (inner.startsWith('/**', i)) {
      const end = inner.indexOf('*/', i + 3);
      doc = inner.slice(i + 3, end === -1 ? undefined : end);
      i = end === -1 ? inner.length : end + 2;
      continue;
    }
    if (inner.startsWith('//', i) || inner.startsWith('/*', i)) {
      const end = inner.startsWith('//', i) ? inner.indexOf('\n', i) : inner.indexOf('*/', i) + 1;
      i = end <= 0 ? inner.length : end + 1;
      continue;
    }
    const end = scan(inner, i, (c) => c === ';' || c === ',');
    const text = squash(stripComments(inner.slice(i, end === -1 ? undefined : end)));
    i = end === -1 ? inner.length : end + 1;
    if (text.startsWith('[')) {
      indexSignature = text;
    } else {
      const m = /^(?:readonly\s+)?(?:(['"])(.+?)\1|([\w$]+))\s*(\?)?\s*([:(<])/.exec(text);
      if (m) {
        const rest = text.slice(m[0].length - 1);
        members.push({
          name: m[2] ?? m[3],
          // A method `onClick(e: E): void` is shown as its signature.
          type: m[5] === ':' ? rest.slice(1).trim() : rest,
          required: !m[4],
          ...(doc !== undefined ? { doc } : {}),
        });
      }
    }
    doc = undefined;
  }
  return { members, ...(indexSignature ? { indexSignature } : {}) };
}

/** `@default` and the first paragraph of a JSDoc comment. */
function readDoc(doc: string | undefined): { default?: string; description?: string } {
  if (!doc) return {};
  const lines = doc.split('\n').map((l) => l.replace(/^\s*\*?\s?/, ''));
  const text = lines.join('\n');
  const def = /@default(?:Value)?\s+([^\n@]+)/.exec(text)?.[1]?.trim();
  const description = squash(text.split(/\n\s*@/)[0].split(/\n\s*\n/)[0].replace(/^@[^]*$/, ''));
  return { ...(def ? { default: def } : {}), ...(description ? { description } : {}) };
}

/** Literal choices of a member type, following non-generic aliases. */
async function choicesOf(
  type: string,
  scope: string,
  lib: PackageDeclarations,
  depth = 0,
): Promise<{ choices: Choice[]; exhaustive: boolean }> {
  const choices: Choice[] = [];
  let exhaustive = true;
  for (let part of splitRaw(stripComments(type).trim().replace(/^\|/, ''), '|')) {
    while (part.startsWith('(') && part.endsWith(')') && scan(part, 1, (c) => c === ')') === part.length - 1) {
      part = part.slice(1, -1).trim();
    }
    if (splitRaw(part, '|').length > 1 && depth < MAX_DEPTH) {
      const sub = await choicesOf(part, scope, lib, depth + 1);
      choices.push(...sub.choices);
      exhaustive &&= sub.exhaustive;
      continue;
    }
    if (splitRaw(part, '&').length > 1) {
      exhaustive = false; // e.g. (string & {}): any string, with editor hints for the literals
      continue;
    }
    const str = /^(['"])(.*)\1$/.exec(part);
    if (str) choices.push(str[2]);
    else if (/^-?\d+(?:\.\d+)?$/.test(part)) choices.push(Number(part));
    else if (part === 'true' || part === 'false') choices.push(part === 'true');
    else if (part === 'boolean') choices.push(true, false);
    else if (part === 'undefined' || part === 'null') continue;
    else if (/^[\w$]+$/.test(part) && depth < MAX_DEPTH) {
      const alias = await lib.typeAlias(scope, part);
      const raw = alias ? await rawDeclaration(alias.abs, alias.name) : null;
      if (raw && raw.params.length === 0) {
        const sub = await choicesOf(raw.body, alias!.abs, lib, depth + 1);
        choices.push(...sub.choices);
        exhaustive &&= sub.exhaustive;
      } else exhaustive = false; // e.g. string, number, or a type this reader cannot expand
    } else exhaustive = false; // e.g. (string & {}), template literal types, objects
  }
  return { choices: [...new Set(choices)], exhaustive };
}

/**
 * The props type of a component declaration: the first type argument of a
 * React component type (FC, NamedExoticComponent, ...), passed through the
 * package's own aliases such as Fluent's ForwardRefComponent<Props>; the first
 * parameter of a function component; or the props of a class component.
 * Returns the parts of the props type, each with the scope its names are
 * looked up in, or null when the declaration doesn't name its props in a form
 * this reader follows.
 */
async function propsOf(decl: ExportedDeclaration, lib: PackageDeclarations, depth = 0): Promise<Scoped[] | null> {
  if (depth > MAX_DEPTH) return null;
  if (decl.kind === 'function') {
    const open = decl.decl.indexOf('(', /\bfunction\s+[\w$]+\s*/.exec(decl.decl)?.index ?? 0);
    const close = scan(decl.decl, open + 1, (c) => c === ')');
    const first = splitRaw(decl.decl.slice(open + 1, close), ',')[0];
    const colon = first === undefined ? -1 : scan(first, 0, (c) => c === ':');
    return colon === -1 ? null : [{ expr: first.slice(colon + 1).trim(), scope: decl.abs }];
  }
  if (decl.kind === 'class') {
    const m = /\bextends\s+(?:[\w$]+\.)?(?:Pure)?Component\s*</.exec(decl.decl);
    const arg = m ? firstTypeArg(decl.decl.slice(m.index + m[0].length - 1)) : null;
    return arg ? [{ expr: arg, scope: decl.abs }] : null;
  }
  if (decl.kind !== 'const') return null;
  const colon = /\b(?:const|let|var)\s+[\w$]+\s*:/.exec(decl.decl);
  return colon ? propsOfType(decl.decl.slice(colon.index + colon[0].length).trim(), decl.abs, lib, depth) : null;
}

async function propsOfType(type: string, scope: string, lib: PackageDeclarations, depth: number): Promise<Scoped[] | null> {
  for (const part of splitTopLevel(type)) {
    const typeofName = /^typeof\s+([\w$]+)$/.exec(part)?.[1];
    if (typeofName) {
      const target = await lib.lookup(scope, typeofName);
      const found = target && (await propsOf(target, lib, depth + 1));
      if (found) return found;
      continue;
    }
    const head = /^(?:import\(\s*["'][^"']*["']\s*\)\.)?([\w$.]+)\s*</.exec(part)?.[1];
    if (!head) continue;
    const name = head.split('.').pop()!;
    if (PROPS_CARRIERS.has(name)) return [{ expr: firstTypeArg(part)!, scope }];
    // The package's own wrapper, e.g. ForwardRefComponent<Props> = NamedExoticComponent<Props & RefAttributes<...>>:
    // follow it when its first parameter is what it passes on as props.
    const alias = await lib.typeAlias(scope, name);
    const raw = alias ? await rawDeclaration(alias.abs, alias.name) : null;
    if (!raw || raw.params.length === 0) continue;
    const inner = await propsOfType(squash(stripComments(raw.body)), alias!.abs, lib, depth + 1);
    if (!inner) continue;
    const args = typeArgs(part);
    const out: Scoped[] = [];
    let passesFirst = false;
    for (const piece of inner) {
      if (piece.scope !== alias!.abs) {
        out.push(piece);
        continue;
      }
      for (const sub of splitTopLevel(piece.expr)) {
        if (sub === raw.params[0] && args[0] !== undefined) {
          passesFirst = true;
          out.push({ expr: args[0], scope });
        } else {
          // Other parts stay in the alias's scope, with its parameters replaced by what the caller passed.
          let expr = sub;
          raw.params.forEach((p, i) => {
            if (args[i] !== undefined) expr = expr.replace(new RegExp(`\\b${p.replace(/\$/g, '\\$')}\\b`, 'g'), args[i]);
          });
          out.push({ expr, scope: alias!.abs });
        }
      }
    }
    if (passesFirst) return out;
  }
  return null;
}

interface Collected {
  members: Map<string, Member & { declaredIn: { type: string; file: string }; scope: string }>;
  readFrom: Array<{ type: string; file: string }>;
  unresolved: string[];
  indexSignatures: string[];
}

/** Reads the members of a props type: object literals, and non-generic aliases and interfaces made of them. */
async function collect(
  piece: Scoped,
  typeName: string,
  lib: PackageDeclarations,
  acc: Collected,
  seen: Set<string>,
  depth = 0,
): Promise<void> {
  let expr = piece.expr.trim();
  while (expr.startsWith('(') && expr.endsWith(')') && scan(expr, 1, (c) => c === ')') === expr.length - 1) {
    expr = expr.slice(1, -1).trim();
  }
  if (splitRaw(expr, '|').length > 1) {
    acc.unresolved.push(squash(stripComments(expr)));
    return;
  }
  for (const part of splitRaw(expr, '&')) {
    if (part.startsWith('{')) {
      const file = await lib.displayPath(piece.scope);
      const { members, indexSignature } = objectMembers(part);
      if (!acc.readFrom.some((r) => r.type === typeName && r.file === file)) acc.readFrom.push({ type: typeName, file });
      for (const m of members) {
        // An earlier part wins, as for display; TypeScript intersects both declarations.
        if (!acc.members.has(m.name)) acc.members.set(m.name, { ...m, declaredIn: { type: typeName, file }, scope: piece.scope });
      }
      if (indexSignature) acc.indexSignatures.push(indexSignature);
      continue;
    }
    const plain = squash(stripComments(part));
    if (/^\(.*\)$/.test(plain)) {
      await collect({ expr: plain, scope: piece.scope }, typeName, lib, acc, seen, depth + 1);
      continue;
    }
    const name = /^[\w$]+$/.exec(plain)?.[0];
    const alias = name && depth < MAX_DEPTH ? await lib.typeAlias(piece.scope, name) : undefined;
    const key = alias ? `${alias.abs}#${alias.name}` : '';
    const raw = alias && !seen.has(key) ? await rawDeclaration(alias.abs, alias.name) : null;
    if (!alias || !raw || raw.params.length > 0) {
      acc.unresolved.push(plain);
      continue;
    }
    await collect({ expr: raw.body, scope: alias.abs }, alias.name, lib, acc, new Set(seen).add(key), depth + 1);
  }
}

export async function getComponentProps(
  query: string,
  requested: string[] | undefined,
  opts: ConfigSource,
  pkg?: string,
): Promise<ComponentProps> {
  const { resolved, mapping } = await resolveComponentMapping(query, opts, pkg);
  let lib: PackageDeclarations;
  try {
    lib = await openDeclarations(opts.projectRoot, resolved.package, opts.hosted && opts.projectRoot);
  } catch (err) {
    if (err instanceof LibraryError) throw new ResolveError(err.message);
    throw err;
  }
  const exportName = mapping.default ? 'default' : mapping.export;
  const decl = await lib.exportOf(exportName);
  if (!decl) {
    throw new ResolveError(
      `${resolved.package}@${resolved.version} has no value export named ${exportName} in its declarations, so its props cannot be read. ` +
        `${resolved.import} may not compile; check the mapping for "${resolved.intent}".`,
    );
  }
  const declFile = await lib.displayPath(decl.abs);
  const fullType = squash(decl.decl.replace(/^export\s+/, '').replace(/^declare\s+/, ''));
  const declType = fullType.length > 300 ? `${fullType.slice(0, 300)}…` : fullType;

  const acc: Collected = { members: new Map(), readFrom: [], unresolved: [], indexSignatures: [] };
  const pieces = await propsOf(decl, lib);
  if (!pieces) acc.unresolved.push(`the props of ${mapping.export}: its declared type (see declaration) is not a form this reader follows`);
  else for (const piece of pieces) {
    const head = /^[\w$]+$/.test(squash(stripComments(piece.expr))) ? squash(stripComments(piece.expr)) : `${mapping.export} props`;
    await collect(piece, head, lib, acc, new Set());
  }
  const partial = acc.unresolved.length > 0 || acc.indexSignatures.length > 0;

  const describe = async (name: string, m: Collected['members'] extends Map<string, infer V> ? V : never): Promise<PropInfo> => {
    const { choices, exhaustive } = await choicesOf(m.type, m.scope, lib);
    return {
      name,
      status: 'declared',
      type: m.type,
      required: m.required,
      ...(choices.length ? { choices, exhaustive } : {}),
      ...readDoc(m.doc),
      declaredIn: m.declaredIn,
    };
  };

  const props: PropInfo[] = [];
  const names = requested?.length ? [...new Set(requested)] : [...acc.members.keys()];
  for (const name of names) {
    const m = acc.members.get(name);
    if (m) props.push(await describe(name, m));
    else if (partial) {
      const where = [...acc.unresolved, ...acc.indexSignatures.map((s) => `the index signature ${s}`)].join(', ');
      props.push({
        name,
        status: 'unverified',
        reason:
          `Not found in the parts of the props type this reader could read. The props type also includes ${where}, ` +
          `which this reader does not evaluate, so ${name} may still be accepted. This does not mean it is invalid; ` +
          'check it with the TypeScript compiler.',
      });
    } else {
      props.push({
        name,
        status: 'not-declared',
        reason: `The whole props type was read (${acc.readFrom.map((r) => r.type).join(', ')}) and does not declare ${name}.`,
      });
    }
  }

  return {
    ...resolved,
    declaration: { file: declFile, type: declType },
    propsType: { readFrom: acc.readFrom, unresolved: acc.unresolved },
    partial,
    props,
    ...(partial
      ? {
          note:
            'Partial: part of the props type could not be read from the declarations. Props marked unverified may still ' +
            'be accepted; a prop missing from a partial result is not invalid. Use the TypeScript compiler to confirm them.',
        }
      : {}),
  };
}
