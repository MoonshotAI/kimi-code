import type { TestProject } from 'vitest/node';

type ViteEnvironment = TestProject['vite']['environments'][string];

export async function warmModuleGraph(
  project: TestProject,
  entries: readonly string[],
  environments: readonly string[] = ['ssr', 'client'],
): Promise<void> {
  await Promise.all(
    environments.map(async (name) => {
      const environment = project.vite.environments[name];
      if (environment === undefined) throw new Error(`Project ${project.name} has no Vite environment named ${name}.`);
      const transformed = await transformGraph(environment, entries);
      const missing = entries.filter((entry) => !transformed.has(moduleId(entry)));
      if (missing.length > 0) {
        throw new Error(`Vite could not transform ${missing.join(', ')} in the ${name} environment of project ${project.name}.`);
      }
    }),
  );
}

async function transformGraph(environment: ViteEnvironment, entries: readonly string[]): Promise<Set<string>> {
  const visited = new Set<string>();
  const transformed = new Set<string>();
  const visit = async (url: string): Promise<void> => {
    const id = moduleId(url);
    if (visited.has(id) || !isProjectModule(id)) return;
    visited.add(id);
    const result = await environment.transformRequest(id).catch(() => null);
    if (result === null) return;
    transformed.add(id);
    await Promise.all([...(result.deps ?? []), ...(result.dynamicDeps ?? [])].map(visit));
  };
  await Promise.all(entries.map(visit));
  return transformed;
}

function moduleId(url: string): string {
  return url.startsWith('/@id/') ? url.slice('/@id/'.length).replace('__x00__', '\0') : url;
}

function isProjectModule(id: string): boolean {
  return (id.startsWith('/') || id.startsWith('\0')) && !id.includes('/node_modules/');
}
