import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { getInstalledVersion } from '../components/packages.js';
import type { ConfigSource, HostedProject } from '../config.js';
import { ResolveError } from '../shared/errors.js';

/**
 * The hosted demo's projects. One file in Git, demo/design-system.config.json, sets the shared
 * guidance and tokens and each project's component libraries. This module validates it and turns
 * one project into the ConfigSource the regular tools read.
 */

export const PROJECTS_CONFIG = 'design-system.config.json';

/** Each project's type declarations, written by prepare.ts during the build: <dir>/<project>/node_modules. */
export const PROJECTS_DIR = fileURLToPath(new URL('./projects', import.meta.url));

/**
 * The only sources the config may name, by public path. The demo serves these files and its tools read
 * them directly, so a config change can never make the function request an address.
 */
export const BUNDLED_SOURCES = {
  guidance: new Map([['/guides/button', 'button.html']]),
  tokens: new Map([['/tokens.json', 'tokens.json']]),
};

const bundledPath = (field: string, sources: Map<string, string>) =>
  z.string().refine((p) => sources.has(p), {
    error: (issue) =>
      `${field} "${String(issue.input)}" is not a source bundled with this demo. Available: ${[...sources.keys()].join(', ')}`,
  });

const ComponentLibrary = z.strictObject({
  package: z.string().regex(/^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/, {
    error: 'package must be an npm package name, such as "@primer/react"',
  }),
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/, {
    error: 'version must be one exact version, such as "1.2.3", not a range or a tag',
  }),
});

const Project = z.strictObject({
  displayName: z.string().trim().min(1),
  componentLibraries: z
    .array(ComponentLibrary)
    .min(1)
    .refine((libs) => new Set(libs.map((l) => l.package)).size === libs.length, {
      error: 'componentLibraries must list each package once',
    }),
});

const ProjectsConfig = z.strictObject({
  guidance: z
    .array(
      z.strictObject({
        component: z.string().trim().min(1),
        platform: z.string().trim().min(1),
        /** One documentation page for this component on this platform. */
        guidanceUrl: bundledPath('guidanceUrl', BUNDLED_SOURCES.guidance),
      }),
    )
    .min(1),
  /** A machine-readable token file (W3C design-token JSON). */
  tokensUrl: bundledPath('tokensUrl', BUNDLED_SOURCES.tokens),
  projects: z
    .record(z.string(), Project)
    .superRefine((projects, ctx) => {
      for (const id of Object.keys(projects)) {
        if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) continue;
        const message = `project id "${id}" is part of its URL: use lowercase letters, digits and single hyphens`;
        ctx.addIssue({ code: 'custom', message });
      }
    })
    .refine((projects) => Object.keys(projects).length > 0, { error: 'projects must list at least one project' }),
});

export type ProjectsConfig = z.infer<typeof ProjectsConfig>;
export type ComponentLibrary = z.infer<typeof ComponentLibrary>;

export async function loadProjectsConfig(demoDir: string): Promise<ProjectsConfig> {
  let json: unknown;
  try {
    json = JSON.parse(await readFile(path.join(demoDir, PROJECTS_CONFIG), 'utf8'));
  } catch (err) {
    throw new Error(`Could not read ${PROJECTS_CONFIG}: ${(err as Error).message}`);
  }
  const parsed = ProjectsConfig.safeParse(json);
  if (!parsed.success) throw new Error(`${PROJECTS_CONFIG} is invalid: ${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

/** The small original libraries written for this demo, by package name. They are never looked up on npm. */
export async function loadFixtures(demoDir: string): Promise<Map<string, { dir: string; version: string }>> {
  const root = path.join(demoDir, 'fixtures');
  const fixtures = new Map<string, { dir: string; version: string }>();
  for (const name of await readdir(root)) {
    if (name.startsWith('.')) continue;
    const dir = path.join(root, name);
    const manifest = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8')) as { name: string; version: string };
    fixtures.set(manifest.name, { dir, version: manifest.version });
  }
  return fixtures;
}

/** A project whose declarations are missing, or were prepared from another version of the config. */
export class NotPreparedError extends Error {}

export interface ProjectSource extends ConfigSource {
  hosted: HostedProject;
}

/** The ConfigSource for one configured project: shared sources, plus its own libraries and nothing else. */
export async function projectSource(
  config: ProjectsConfig,
  id: string,
  { baseUrl, demoDir, projectsDir }: { baseUrl: string; demoDir: string; projectsDir: string },
): Promise<ProjectSource> {
  const project = config.projects[id];
  const projectRoot = path.join(projectsDir, id);
  for (const { package: pkg, version } of project.componentLibraries) {
    const prepared = await getInstalledVersion(projectRoot, pkg, projectRoot);
    if (prepared?.version !== version) {
      throw new NotPreparedError(
        `${project.displayName} is configured with ${pkg}@${version}, but the build has ${prepared ? prepared.version : 'no copy of it'}. ` +
          'Run npm run build:demo.',
      );
    }
  }

  const files = new Map(
    [...BUNDLED_SOURCES.guidance, ...BUNDLED_SOURCES.tokens].map(([publicPath, file]) => [baseUrl + publicPath, file]),
  );
  const fixtures = await loadFixtures(demoDir);
  return {
    projectRoot,
    configPath: path.join(demoDir, PROJECTS_CONFIG),
    hosted: {
      name: `the ${project.displayName} demo project`,
      config: {
        components: {},
        library: project.componentLibraries.map((l) => ({ package: l.package })),
        tokens: { url: baseUrl + config.tokensUrl },
        guidance: config.guidance.map((g) => ({ component: g.component, platform: g.platform, url: baseUrl + g.guidanceUrl })),
      },
      read: async (url) => {
        const file = files.get(url);
        if (file === undefined) throw new ResolveError(`${url} is not a source bundled with this demo.`);
        try {
          return await readFile(path.join(demoDir, file), 'utf8');
        } catch (err) {
          // The reason names a path on the host, so it goes to the log and not to the caller.
          console.error(`Could not read ${url}:`, err);
          throw new ResolveError(`Could not read ${url}.`);
        }
      },
      librarySource: (pkg) =>
        fixtures.has(pkg) ? `bundled fixture ${pkg} (fictional, not published on npm)` : `library ${pkg}`,
    },
  };
}
