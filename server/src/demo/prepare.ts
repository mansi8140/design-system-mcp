import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { listComponents } from '../components/components.js';
import { getDesignGuidance } from '../guidance/guidance.js';
import { listDesignTokens } from '../tokens/tokens.js';
import { PAGES_DIR } from './app.js';
import { loadFixtures, loadProjectsConfig, PROJECTS_DIR, projectSource, type ComponentLibrary } from './projects.js';

// Build step of the hosted demo (npm run build:demo). Reads demo/design-system.config.json, gets each
// project's exact library versions, keeps only what the tools read (type declarations, package.json and
// license files), and checks every project before the build may succeed. Visitors' requests never install.
//   --source  Folder with the config, pages and fixtures. Defaults to demo/.
//   --out     Where the projects' declarations go. Defaults to dist/demo/projects.

const KEEP = /\.d\.[mc]?ts$|^package\.json$|^(?:licen[cs]e|notice|copying)/i;

/** Copies the files the demo needs from a package tree. Links are skipped, so nothing points outside it. */
async function copyDeclarations(from: string, to: string): Promise<void> {
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const [source, target] = [path.join(from, entry.name), path.join(to, entry.name)];
    if (entry.isDirectory()) await copyDeclarations(source, target);
    else if (entry.isFile() && KEEP.test(entry.name)) {
      await mkdir(to, { recursive: true });
      await cp(source, target);
    }
  }
}

/** Every copy of `pkg` under a node_modules folder, at any depth, with its version. */
async function copiesOf(pkg: string, nodeModules: string): Promise<Array<{ dir: string; version: string }>> {
  const nested = (await readdir(nodeModules, { recursive: true })).filter((p) => path.basename(p) === 'node_modules');
  const folders = [nodeModules, ...nested.map((p) => path.join(nodeModules, p))];
  const copies = await Promise.all(
    folders.map(async (folder) => {
      const dir = path.join(folder, pkg);
      const manifest = await readFile(path.join(dir, 'package.json'), 'utf8').catch(() => null);
      return manifest === null ? [] : [{ dir, version: (JSON.parse(manifest) as { version: string }).version }];
    }),
  );
  return copies.flat();
}

async function installLibraries(libraries: ComponentLibrary[], dir: string): Promise<void> {
  if (!libraries.length) return;
  await writeFile(
    path.join(dir, 'package.json'),
    JSON.stringify({ private: true, dependencies: Object.fromEntries(libraries.map((l) => [l.package, l.version])) }),
  );
  const flags = ['--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock', '--loglevel=error'];
  await promisify(execFile)('npm', ['install', ...flags], { cwd: dir, maxBuffer: 16 * 1024 * 1024 });
}

const { values } = parseArgs({ options: { source: { type: 'string' }, out: { type: 'string' } } });
const demoDir = path.resolve(values.source ?? PAGES_DIR);
const projectsDir = path.resolve(values.out ?? PROJECTS_DIR);

async function prepare(id: string, displayName: string, libraries: ComponentLibrary[]): Promise<string> {
  const fixtures = await loadFixtures(demoDir);
  const nodeModules = path.join(projectsDir, id, 'node_modules');
  const work = await mkdtemp(path.join(os.tmpdir(), 'design-system-demo-'));
  try {
    await installLibraries(libraries.filter((l) => !fixtures.has(l.package)), work);
    if (libraries.some((l) => !fixtures.has(l.package))) await copyDeclarations(path.join(work, 'node_modules'), nodeModules);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  for (const { package: pkg, version } of libraries) {
    const fixture = fixtures.get(pkg);
    if (fixture && fixture.version !== version) {
      throw new Error(`${pkg} is bundled with the demo at ${fixture.version}; the config asks for ${version}.`);
    }
    if (fixture) await copyDeclarations(fixture.dir, path.join(nodeModules, pkg));
    // A second copy, nested under a dependency, could answer for a re-export with another version's types.
    const other = (await copiesOf(pkg, nodeModules)).find((c) => c.version !== version);
    if (other) {
      throw new Error(
        `${pkg}@${version} is configured, but ${other.version} is also needed by another library (${path.relative(nodeModules, other.dir)}). ` +
          'Choose library versions that share one copy.',
      );
    }
  }

  // Ask the same tools the endpoint uses, so a project that builds can answer.
  const source = await projectSource(config, id, { baseUrl: 'https://demo.example.com', demoDir, projectsDir });
  const { components, message } = await listComponents(undefined, source);
  if (message) throw new Error(message);
  const summary = libraries.map(({ package: pkg, version }) => {
    const count = components.filter((c) => c.package === pkg && c.version === version).length;
    if (!count) throw new Error(`No React components could be read from ${pkg}@${version}.`);
    return `${pkg}@${version} (${count} components)`;
  });
  await listDesignTokens(undefined, source);
  for (const { component, platform } of config.guidance) await getDesignGuidance({ component, platform }, source);
  return `${displayName}: ${summary.join(', ')}`;
}

const config = await loadProjectsConfig(demoDir).catch((err: Error) => fail(err.message));

function fail(message: string): never {
  console.error(`design-system demo build: ${message}`);
  process.exit(1);
}

await rm(projectsDir, { recursive: true, force: true });
const results = await Promise.allSettled(
  Object.entries(config.projects).map(([id, p]) =>
    prepare(id, p.displayName, p.componentLibraries).catch((err: Error & { stderr?: string }) => {
      throw new Error(`project "${id}": ${err.stderr?.trim() || err.message}`);
    }),
  ),
);
const problems = results.flatMap((r) => (r.status === 'rejected' ? [(r.reason as Error).message] : []));
if (problems.length) {
  await rm(projectsDir, { recursive: true, force: true });
  fail(problems.join('\n'));
}
for (const r of results) if (r.status === 'fulfilled') console.error(`design-system demo build: ${r.value}`);
