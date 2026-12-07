import { expect, it, vi } from 'vitest';

import '#/index';
import {
  getConfigSectionContributions,
  type ConfigSectionContribution,
} from '#/app/config/configSectionContributions';

function sortedDomains(contributions: readonly ConfigSectionContribution[]): string[] {
  return contributions.map((contribution) => contribution.domain).toSorted();
}

it('registers every config section that the engine root registers', async () => {
  const engineDomains = sortedDomains(getConfigSectionContributions());

  vi.resetModules();
  await import('#/app/config/allSections');
  const isolated = await import('#/app/config/configSectionContributions');

  expect(sortedDomains(isolated.getConfigSectionContributions())).toEqual(engineDomains);
});
