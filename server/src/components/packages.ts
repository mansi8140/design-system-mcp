import { readFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Finds the version of `pkg` that Node would load from `projectRoot`, by
 * walking up through node_modules folders the way Node's resolver does.
 *
 * require.resolve('<pkg>/package.json') is not used because many packages
 * (including @mantine/core) have an "exports" map that hides package.json.
 *
 * `boundary`, when given, is the last folder looked in: a hosted project must not
 * pick up a package from the folders above it.
 */
export async function getInstalledVersion(
  projectRoot: string,
  pkg: string,
  boundary?: string,
): Promise<{ version: string; packageJsonPath: string } | null> {
  let dir = path.resolve(projectRoot);
  while (true) {
    const candidate = path.join(dir, 'node_modules', pkg, 'package.json');
    try {
      const manifest = JSON.parse(await readFile(candidate, 'utf8')) as { version?: unknown };
      if (typeof manifest.version === 'string') {
        return { version: manifest.version, packageJsonPath: candidate };
      }
    } catch {
      // Not installed at this level; keep walking up.
    }
    const parent = path.dirname(dir);
    if (parent === dir || dir === boundary) return null;
    dir = parent;
  }
}
