import type { TestProject } from 'vitest/node';

type ViteEnvironment = TestProject['vite']['environments'][string];

interface TransformedGraph {
  readonly transformed: ReadonlySet<string>;
  readonly failures: ReadonlyMap<string, unknown>;
}

export async function warmModuleGraph(
  project: TestProject,
  entries: readonly string[],
  environments: readonly string[] = ['ssr', 'client'],
): Promise<void> {
  await Promise.all(
    environments.map(async (name) => {
      const environment = project.vite.environments[name];
      if (environment === undefined) throw new Error(`Project ${project.name} has no Vite environment named ${name}.`);
      const graph = await transformGraph(environment, entries);
      for (const entry of entries) {
        const id = moduleId(entry);
        if (graph.transformed.has(id)) continue;
        throw new Error(`Vite could not transform ${entry} in the ${name} environment of project ${project.name}.`, {
          cause: graph.failures.get(id),
        });
      }
    }),
  );
}

async function transformGraph(environment: ViteEnvironment, entries: readonly string[]): Promise<TransformedGraph> {
  const visited = new Set<string>();
  const transformed = new Set<string>();
  const failures = new Map<string, unknown>();
  const visit = async (url: string): Promise<void> => {
    const id = moduleId(url);
    if (visited.has(id) || !isProjectModule(id)) return;
    visited.add(id);
    const result = await environment.transformRequest(id).catch((error: unknown) => {
      failures.set(id, error);
      return null;
    });
    if (result === null) return;
    transformed.add(id);
    await Promise.all([...(result.deps ?? []), ...(result.dynamicDeps ?? [])].map(visit));
  };
  await Promise.all(entries.map(visit));
  return { transformed, failures };
}

function moduleId(url: string): string {
  return url.startsWith('/@id/') ? url.slice('/@id/'.length).replace('__x00__', '\0') : url;
}

function isProjectModule(id: string): boolean {
  return (id.startsWith('/') || id.startsWith('\0')) && !id.includes('/node_modules/');
}
