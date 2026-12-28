import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ConfigSource } from '../config.js';
import { ResolveError } from '../shared/errors.js';
import { toIntent } from './componentSources.js';
import { findInPackage, LibraryError, openDeclarations, type ExportedDeclaration, type PackageDeclarations } from './npmLibrary.js';
import { getInstalledVersion } from './packages.js';
import { followImport, parseSource, splitPackage, type ImportedName, type Origin, type SourceModule } from './sourceImports.js';

/**
 * Which component existing code uses, from its import; and which libraries an app could use for new code.
 * Packages are looked up from the folder of the file in question, as Node does, so two apps in one
 * repository each get their own installed version.
 */

/** Where the code in question is. */
export interface CodeLocation {
  /** An import statement or a snippet that contains it. */
  import?: string;
  /** The source file, absolute or relative to the project root. */
  file?: string;
}

export interface Place {
  /** The file as given, made absolute, or a stand-in at the project root. */
  file: string;
  /** Folder packages are looked up from. */
  from: string;
  /** Said with the answer when the folder was assumed. */
  assumption?: string;
}

export function placeOf({ file }: CodeLocation, { projectRoot }: ConfigSource): Place {
  if (file) {
    const abs = path.resolve(projectRoot, file);
    return { file: abs, from: path.dirname(abs) };
  }
  return {
    file: path.join(projectRoot, 'index.tsx'),
    from: projectRoot,
    assumption:
      `No source file was given, so packages were looked up from the project root, ${projectRoot}. ` +
      'An app inside it may have another version installed; pass file to check that one.',
  };
}

const FORMS =
  "Imports that are read: import { A } from 'pkg', import { A as B } from 'pkg', import A from 'pkg' and import * as Ns from 'pkg' (as Ns.A). " +
  'Not read: require, dynamic import and React.lazy, members of a component such as Menu.Item, and import type.';

/** What the name in question stands for in the code given, or null when the code neither imports nor mentions it: new code. */
export async function findUse(
  query: string,
  code: CodeLocation,
  place: Place,
): Promise<{ origin: Origin; local: string; statement?: ImportedName } | null> {
  let mod: SourceModule | undefined;
  if (code.import !== undefined) {
    mod = parseSource(code.import);
    if (!mod.imports.length) throw new ResolveError(`No import that can be read was found in import. ${FORMS}`);
    const relative = mod.imports.find((i) => i.spec.startsWith('.'));
    if (relative && !code.file) {
      throw new ResolveError(`${relative.spec} is a file of the project, and finding it needs the file that imports it. Pass file as well.`);
    }
  } else {
    const source = await readFile(place.file, 'utf8').catch(() => null);
    if (source === null) return null;
    mod = parseSource(source);
  }

  const [root, ...members] = query.trim().replace(/^<|\s*\/?>$/g, '').split('.');
  const exact = mod.imports.find((i) => i.local === root);
  if (exact) {
    if (exact.exported === '*' ? members.length !== 1 : members.length > 0) {
      throw new ResolveError(
        exact.exported === '*'
          ? `${root} is everything ${exact.spec} exports. Name the component as well, e.g. ${root}.Button.`
          : `${query} is a member of ${root}, which is imported from ${exact.spec}. Members of a component are not read; ask about ${root}.`,
      );
    }
    const used = exact.exported === '*' ? { ...exact, exported: members[0] } : exact;
    return { origin: await followImport(place.file, used.spec, used.exported), local: query, statement: exact };
  }
  // The question may use the library's own name for it, or write it as words.
  const alike = mod.imports.filter((i) => i.exported === query || (i.exported !== '*' && toIntent(i.local) === toIntent(query)));
  if (alike.length > 1) {
    throw new ResolveError(`The code imports ${query} more than once: ${alike.map((i) => `${i.local} from ${i.spec}`).join(', ')}. Ask about one of these names.`);
  }
  if (alike.length) return { origin: await followImport(place.file, alike[0].spec, alike[0].exported), local: alike[0].local, statement: alike[0] };
  if (code.import !== undefined) {
    throw new ResolveError(`The import given does not bring in ${query}. It brings in: ${mod.imports.map((i) => i.local).join(', ')}. ${FORMS}`);
  }
  if (mod.declared.has(root) && !members.length) return { origin: { kind: 'local', file: place.file, name: root, via: [] }, local: root };
  if (new RegExp(`<${root.replace(/[^\w]/g, '\\$&')}(?=[\\s/>.])`).test(mod.code) || mod.declared.has(root)) {
    throw new ResolveError(`${code.file} uses ${query}, but no import that can be read says where it comes from, so nothing was looked up in its place. ${FORMS}`);
  }
  return null;
}

/** An export found in an installed package. */
export interface PackageComponent {
  component: string;
  /** Package name, without a subpath. */
  package: string;
  version: string;
  import: string;
  decl: ExportedDeclaration;
  lib: PackageDeclarations;
}

/** Reads one export of a package as installed for `from`, or says exactly what is missing. */
export async function readExport(spec: string, exported: string, local: string, from: string): Promise<PackageComponent> {
  const { name, subpath } = splitPackage(spec)!;
  if (!(await getInstalledVersion(from, name))) {
    throw new ResolveError(
      `${name} is not installed for ${from}, so ${local} from '${spec}' could not be resolved. ` +
        `No other package was checked in its place. Run npm install ${name} in the app that uses it.`,
    );
  }
  let lib: PackageDeclarations;
  try {
    lib = await openDeclarations(from, name, undefined, subpath);
  } catch (err) {
    if (err instanceof LibraryError) throw new ResolveError(err.message);
    throw err;
  }
  const decl = await lib.exportOf(exported);
  if (!decl) throw new ResolveError(`${name}@${lib.version} is installed, but no value export named ${exported} was found in the declarations of '${spec}'.`);
  const component = exported === 'default' ? local.split('.').at(-1)! : exported;
  return {
    component,
    package: name,
    version: lib.version,
    import: exported === 'default' ? `import ${component} from '${spec}';` : `import { ${component} } from '${spec}';`,
    decl,
    lib,
  };
}

export interface Candidate {
  component: string;
  package: string;
  version: string;
  import: string;
  declaration: { file: string };
}

interface Manifest {
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}
const readManifest = async (file: string): Promise<Manifest | null> => {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as Manifest;
  } catch {
    return null;
  }
};

/**
 * The installed packages the app containing `from` depends on directly that export a component of this name.
 * Each is verified in the package's own declarations. `missing` are dependencies that could not be checked.
 */
export async function candidatesFor(query: string, from: string): Promise<{ app: string; candidates: Candidate[]; missing: string[] }> {
  let app = from;
  let manifest = await readManifest(path.join(app, 'package.json'));
  while (!manifest && path.dirname(app) !== app) {
    app = path.dirname(app);
    manifest = await readManifest(path.join(app, 'package.json'));
  }
  const missing: string[] = [];
  const search = async (names: string[], required: boolean): Promise<Candidate[]> => {
    const found = await Promise.all(
      names.filter((n) => !n.startsWith('@types/')).map(async (pkg): Promise<Candidate[]> => {
        const installed = await getInstalledVersion(app, pkg);
        if (!installed) {
          if (required) missing.push(pkg);
          return [];
        }
        // Component libraries name React as a dependency; reading the types of every other package would be slow.
        const own = await readManifest(installed.packageJsonPath);
        if (!['react', '@types/react'].some((r) => own?.peerDependencies?.[r] ?? own?.dependencies?.[r])) return [];
        try {
          const { version, components } = await findInPackage(app, pkg, (name) => toIntent(name) === toIntent(query));
          return components.map(({ name, file }) => ({
            component: name,
            package: pkg,
            version,
            import: `import { ${name} } from '${pkg}';`,
            declaration: { file },
          }));
        } catch (err) {
          if (err instanceof LibraryError) return []; // No declarations: nothing to verify it by.
          throw err;
        }
      }),
    );
    return found.flat();
  };
  const direct = Object.keys({ ...manifest?.dependencies, ...manifest?.peerDependencies });
  let candidates = await search(direct, true);
  // Tools such as Storybook also export components, so development packages count only when nothing else does.
  if (!candidates.length) candidates = await search(Object.keys(manifest?.devDependencies ?? {}).filter((n) => !direct.includes(n)), false);
  return { app, candidates, missing: missing.sort() };
}
