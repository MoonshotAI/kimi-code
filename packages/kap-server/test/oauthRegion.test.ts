import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { KIMI_REGION_MARKER_FILENAME } from '@moonshot-ai/agent-core-v2/features/serviceRegion/resolve';
import { kapFixtures, type KapFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import { startServer, type RunningServer } from '../src/start';
import { PRODUCT_DEFAULT_READ_MODEL } from './helpers/readModel';

const test = base.extend<KapFixtures<RunningServer>>(kapFixtures({
  startServer,
  env: { ...PRODUCT_DEFAULT_READ_MODEL, KIMI_CODE_REGION_MARKER: 'on' },
}));

test('GET /oauth/region reports the install region from the server data directory', async ({ kap }) => {
  const marker = join(kap.home.dataDir, KIMI_REGION_MARKER_FILENAME);
  for (const region of ['global', 'mainland-cn']) {
    await writeFile(marker, region + '\n');
    await kap.restart();
    expect(await kap.rest.get('/api/v1/oauth/region')).toEqual({ region });
  }
});
