import { warmModuleGraph } from '@moonshot-ai/testkit/vitest/global-setup';
import type { TestProject } from 'vitest/node';

export default async function globalSetup(project: TestProject): Promise<void> {
  await warmModuleGraph(project, [
    '/src/renderer/client/client/useKimiWebClient.ts',
    '/src/renderer/client/composables/index.ts',
  ]);
}
