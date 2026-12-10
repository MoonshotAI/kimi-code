import { serviceError, startModelCatalog, type ModelCatalog } from '@moonshot-ai/testkit/services';
import { afterEach, describe, expect, it } from 'vitest';

import { CustomRegistryApiError, fetchCustomRegistry } from '../src/custom-registry';

const catalogs: ModelCatalog[] = [];

afterEach(async () => {
  await Promise.all(catalogs.splice(0).map((catalog) => catalog.close()));
});

async function startCatalog(apiKey?: string): Promise<ModelCatalog> {
  const catalog = await startModelCatalog(apiKey === undefined ? {} : { apiKey });
  catalogs.push(catalog);
  return catalog;
}

describe('the testkit model catalog answers the real custom registry client', () => {
  it('serves providers to a client that sends the registry API key', async () => {
    const catalog = await startCatalog('sk-registry');
    catalog.providers({
      acme: {
        id: 'acme',
        name: 'Acme',
        api: 'https://acme.example.test/v1',
        type: 'openai',
        models: { next: { id: 'next', name: 'Next' } },
      },
    });

    const providers = await fetchCustomRegistry({ kind: 'apiJson', url: catalog.url, apiKey: 'sk-registry' }, { userAgent: 'contract-test' });

    expect(providers['acme']).toMatchObject({ id: 'acme', type: 'openai', models: { next: { id: 'next', name: 'Next' } } });
    expect(catalog.requests('catalog')[0]?.headers['user-agent']).toBe('contract-test');
    expect(() => catalog.verify()).not.toThrow();
  });

  it('turns a scripted failure into the API error the client raises', async () => {
    const catalog = await startCatalog();
    catalog.providers(serviceError(503, 'registry down'));

    const failure = fetchCustomRegistry({ kind: 'apiJson', url: catalog.url, apiKey: '' });

    await expect(failure).rejects.toBeInstanceOf(CustomRegistryApiError);
    await expect(failure).rejects.toMatchObject({ status: 503, message: expect.stringContaining('registry down') });
  });
});
