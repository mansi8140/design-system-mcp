import { loadConfig } from './config.js';
import { getInstalledVersion } from './packages.js';

export interface ResolvedComponent {
  intent: string;
  component: string;
  package: string;
  version: string;
  import: string;
  description?: string;
}

export class ResolveError extends Error {}

export async function resolveComponent(
  intent: string,
  opts: { projectRoot: string; configPath: string },
): Promise<ResolvedComponent> {
  const config = await loadConfig(opts.configPath);
  const mapping = Object.hasOwn(config.components, intent) ? config.components[intent] : undefined;
  if (!mapping) {
    const known = Object.keys(config.components).sort();
    throw new ResolveError(
      `No component is mapped to "${intent}". Known intents: ${known.length ? known.join(', ') : '(none)'}.`,
    );
  }

  const installed = await getInstalledVersion(opts.projectRoot, mapping.package);
  if (!installed) {
    throw new ResolveError(
      `"${intent}" maps to ${mapping.package}, but that package is not installed in ${opts.projectRoot}. Run npm install there.`,
    );
  }

  const importStatement = mapping.default
    ? `import ${mapping.export} from '${mapping.package}';`
    : `import { ${mapping.export} } from '${mapping.package}';`;

  return {
    intent,
    component: mapping.export,
    package: mapping.package,
    version: installed.version,
    import: importStatement,
    ...(mapping.description ? { description: mapping.description } : {}),
  };
}
