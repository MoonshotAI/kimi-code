import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createUserMessage } from '@moonshot-ai/core/llm/message';
import { decodeError as openAiDecodeError } from '@moonshot-ai/core/llm/builtin/protocol/openai/decode';
import { credentialRecovery } from '@moonshot-ai/core/llm/policy/credentials';
import { runLlmRequest } from '@moonshot-ai/core/llm/policy/policy';

import { ConfigErrors } from '#/app/config/errors';
import type { ModelRecord } from '#/features/providerCatalog/catalog/model/model';
import { resolveModelAuthMaterial } from '#/features/providerCatalog/catalog/model/model-auth';
import type { ProviderConfig } from '#/features/providerCatalog/catalog/provider/provider';
import { ProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import {
  providersFromToml,
  providersToToml,
} from '#/features/providerCatalog/config/configSection';

function makeTempDir(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'kimi-api-key-command-'));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function writeHelperScript(dir: string, source: string): string {
  const scriptPath = join(dir, 'helper.cjs');
  writeFileSync(scriptPath, source, 'utf8');
  return scriptPath;
}

function counterCommand(dir: string): string {
  const script = writeHelperScript(
    dir,
    `const fs = require('node:fs');
const f = process.argv[2];
const prev = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split(',') : [];
const key = 'test-secret-key-' + (prev.length + 1);
fs.writeFileSync(f, [...prev, key].join(','));
process.stdout.write(key + '\\n');
`,
  );
  return `"${process.execPath}" "${script}" "${join(dir, 'runs.txt')}"`;
}

function createService(provider: ProviderConfig): ProviderCatalogService {
  const service = new ProviderCatalogService();
  const model: ModelRecord = {
    provider: 'example-api',
    model: 'example-model-1',
    maxContextSize: 131_072,
  };
  service.loadModelRecords({ 'example-api/example-model-1': model }, undefined);
  service.loadProviderConfigs({ 'example-api': provider }, undefined);
  return service;
}

describe('api_key_command in ProviderCatalogService', () => {
  it('runs the command lazily on first use, reports connected without running it, and reuses the cached key', async () => {
    const { dir, cleanup } = makeTempDir();
    try {
      const counter = join(dir, 'runs.txt');
      const command = counterCommand(dir);
      const service = createService({ type: 'openai', apiKeyCommand: command });

      const listed = await service.listProviders();
      expect(listed.find((p) => p.id === 'example-api')).toMatchObject({
        has_api_key: true,
        status: 'connected',
      });
      expect(() => readFileSync(counter, 'utf8')).toThrow();

      const model = service.get('example-api/example-model-1');
      const credentials = model.endpoint.credentials;
      expect((await credentials?.resolve())?.apiKey).toBe('test-secret-key-1');
      expect((await credentials?.resolve())?.apiKey).toBe('test-secret-key-1');
      expect(readFileSync(counter, 'utf8')).toBe('test-secret-key-1');
    } finally {
      cleanup();
    }
  });

  it('re-runs the command once after a 401 invalidation', async () => {
    const { dir, cleanup } = makeTempDir();
    try {
      const service = createService({
        type: 'openai',
        apiKeyCommand: counterCommand(dir),
      });
      const credentials = service.get('example-api/example-model-1').endpoint.credentials;
      const unauthorized = Object.assign(new Error('unauthorized'), { status: 401 });
      expect(credentials?.canRecover?.(unauthorized)).toBe(true);
      expect((await credentials?.resolve())?.apiKey).toBe('test-secret-key-1');
      credentials?.invalidate?.();
      expect((await credentials?.resolve())?.apiKey).toBe('test-secret-key-2');
      expect(readFileSync(join(dir, 'runs.txt'), 'utf8')).toBe('test-secret-key-1,test-secret-key-2');
    } finally {
      cleanup();
    }
  });

  it('surfaces command failures as config.invalid without echoing stderr', async () => {
    const { dir, cleanup } = makeTempDir();
    try {
      const marker = 'leaked-stderr-marker-31a7';
      const script = writeHelperScript(
        dir,
        `process.stderr.write('${marker}\\n');process.exit(9);`,
      );
      const service = createService({
        type: 'openai',
        apiKeyCommand: `"${process.execPath}" "${script}"`,
      });
      const credentials = service.get('example-api/example-model-1').endpoint.credentials;
      const error = await Promise.resolve(credentials?.resolve()).catch((caught: unknown) => caught);
      expect(error).toMatchObject({
        code: ConfigErrors.codes.CONFIG_INVALID,
      });
      expect((error as Error).message).toContain('exited with code 9');
      expect((error as Error).message).not.toContain(marker);
    } finally {
      cleanup();
    }
  });

  it('rejects conflicting credentials when building a model', () => {
    const service = createService({
      type: 'openai',
      apiKey: 'test-secret-key',
      apiKeyCommand: 'print-key',
    });
    expect(() => service.get('example-api/example-model-1')).toThrow(
      expect.objectContaining({ code: ConfigErrors.codes.CONFIG_INVALID }),
    );
  });

  it('fails fast without transport retries when the command keeps failing', async () => {
    const { dir, cleanup } = makeTempDir();
    try {
      const marker = 'leaked-stderr-marker-retry-19b2';
      const script = writeHelperScript(
        dir,
        `process.stderr.write('${marker}\\n');process.exit(3);`,
      );
      const service = createService({
        type: 'openai',
        baseUrl: 'https://api.example.test/v1',
        apiKeyCommand: `"${process.execPath}" "${script}"`,
      });
      const model = service.get('example-api/example-model-1');
      const retries: string[] = [];
      const sends: number[] = [];
      const outcome = await runLlmRequest(
        {
          protocol: {
            base: {
              media: { kinds: {} },
              encode: (module) => module.content.messages,
              client: () => null,
              send: async () => {
                sends.push(1);
                throw new Error('should not send');
              },
              sendStream: async () => {
                sends.push(1);
                throw new Error('should not send');
              },
              decoder: () => ({ push: () => {}, end: () => {} }),
              replay: (response) => response,
              requestId: () => undefined,
              decodeError: openAiDecodeError,
            },
            stream: true,
          },
          model: { spec: { provider: 'openai', name: 'example-model-1' } },
          content: { messages: [createUserMessage('hi')] },
          endpoint: model.endpoint,
          policy: { recoveries: [credentialRecovery], retry: { maxAttemptsPerStep: 4 } },
        },
        {
          signal: new AbortController().signal,
          onEvent: (event) => {
            if (event.type === 'llm.retry') retries.push(event.reason);
          },
        },
      );
      expect(outcome.type).toBe('failed');
      expect(retries).toEqual([]);
      expect(sends).toEqual([]);
      const serialized = JSON.stringify(outcome);
      expect(serialized).toContain('exited with code 3');
      expect(serialized).not.toContain(marker);
    } finally {
      cleanup();
    }
  });
});

describe('api_key_command config representation', () => {
  it('round-trips api_key_command through TOML and clears it when unset', () => {
    const fromToml = providersFromToml({
      'example-api': { type: 'openai', api_key_command: 'pass show kimi' },
    }) as Record<string, ProviderConfig>;
    expect(fromToml['example-api']).toMatchObject({
      type: 'openai',
      apiKeyCommand: 'pass show kimi',
    });

    const written = providersToToml(fromToml, {
      'example-api': { type: 'openai', api_key_command: 'old-command' },
    }) as Record<string, Record<string, unknown>>;
    expect(written['example-api']?.['api_key_command']).toBe('pass show kimi');

    const argvFromToml = providersFromToml({
      'example-api': { type: 'openai', api_key_command: ['example-key-helper', '--flag'] },
    }) as Record<string, ProviderConfig>;
    expect(argvFromToml['example-api']?.apiKeyCommand).toEqual(['example-key-helper', '--flag']);
    expect(
      (providersToToml(argvFromToml, undefined) as Record<string, Record<string, unknown>>)[
        'example-api'
      ]?.['api_key_command'],
    ).toEqual(['example-key-helper', '--flag']);

    const cleared = providersToToml({ 'example-api': { type: 'openai' } }, written) as Record<
      string,
      Record<string, unknown>
    >;
    expect(cleared['example-api']).not.toHaveProperty('api_key_command');
  });

  it('resolves command material and rejects conflicts at model auth resolution', () => {
    const model: ModelRecord = { model: 'example-model-1', maxContextSize: 131_072 };
    expect(
      resolveModelAuthMaterial({
        modelId: 'm1',
        model,
        providerName: 'example-api',
        provider: {
          type: 'openai',
          apiKeyCommand: 'pass show kimi',
          env: { KIMI_API_KEY: 'test-secret-env' },
        },
      }),
    ).toEqual({ apiKeyCommand: 'pass show kimi' });

    expect(() =>
      resolveModelAuthMaterial({
        modelId: 'm1',
        model,
        providerName: 'example-api',
        provider: { type: 'openai', apiKeyCommand: 'print-key', apiKeyEnv: 'EXAMPLE_API_KEY' },
      }),
    ).toThrow(expect.objectContaining({ code: ConfigErrors.codes.CONFIG_INVALID }));
  });
});
