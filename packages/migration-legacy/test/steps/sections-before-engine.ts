import { getConfigSectionContributions } from '@moonshot-ai/agent-core-v2/app/config/configSectionContributions';

import '../../src/steps/config.js';

export function registeredConfigDomains(): string[] {
  return getConfigSectionContributions()
    .map((contribution) => contribution.domain)
    .toSorted();
}

export const domainsBeforeEngine = registeredConfigDomains();
