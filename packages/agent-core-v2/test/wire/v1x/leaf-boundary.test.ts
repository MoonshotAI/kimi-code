import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

import { EVENT2_REGISTRY } from '#/app/event/event2';

it('loads the public wire/v1x entry and extracted leaves without registering Event2 classes or DI', async () => {
  expect(EVENT2_REGISTRY.size).toBe(0);
  const v1x = await import('@moonshot-ai/agent-core-v2/wire/v1x');
  await import('#/wire/v1x/index');
  await import('#/wire/v1x/undo1x');
  await import('#/wire/v1x/legacyPlanRevision');
  await import('#/features/agentProfile/agent/profileReducer');
  await import('#/wire/v1x/undo1x');
  await import('#/wire/v1x/loopRecords');
  await import('#/persistence/interface/storageErrors');

  expect(typeof v1x.decode1xRecords).toBe('function');
  expect(typeof v1x.decode1xFile).toBe('function');
  expect(typeof v1x.TURN_ATTRIBUTION_SETTLED_TYPE).toBe('string');
  expect(EVENT2_REGISTRY.size).toBe(0);
});

it('keeps wire/v1x free of session, features, and app layer imports except registered pure reducer leaves', () => {
  const root = fileURLToPath(new URL('../../../src/wire/v1x', import.meta.url));
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.ts')) files.push(path);
    }
  };
  walk(root);
  expect(files.length).toBeGreaterThan(0);
  const forbidden = /(?:from\s*|import\s*\()\s*['"]((?:#|@moonshot-ai\/agent-core-v2)\/(?:session|features|app)(?:\/[^'"]*)?)['"]/;
  const allowedRuntimeLeaves = new Set([
    '#/features/agentProfile/agent/profileReducer',
    '@moonshot-ai/agent-core-v2/features/agentProfile/agent/profileReducer',
  ]);
  const typeOnly = /^\s*(?:import|export)\s+type\s/;
  const violations: string[] = [];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const [index, line] of text.split('\n').entries()) {
      if (typeOnly.test(line)) continue;
      const match = forbidden.exec(line);
      const target = match?.[1];
      if (target !== undefined && !allowedRuntimeLeaves.has(target)) {
        violations.push(`${file}:${index + 1}: ${line.trim()}`);
      }
    }
  }
  expect(violations).toEqual([]);
});
