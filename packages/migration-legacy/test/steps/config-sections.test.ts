import { describe, expect, it } from 'vitest';

import { domainsBeforeEngine, registeredConfigDomains } from './sections-before-engine.js';
import '@moonshot-ai/agent-core-v2';

describe('migrateConfigStep config sections', () => {
  it('knows every config section the engine registers when the host loads it before the engine', () => {
    expect(domainsBeforeEngine).toEqual(registeredConfigDomains());
  });
});
