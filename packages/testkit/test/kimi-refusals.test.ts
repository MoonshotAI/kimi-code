import { readFile } from 'node:fs/promises';

import { expect, it } from 'vitest';

import { createFakeModel } from '#/model/fake-model';
import { say } from '#/model/steps';

import { DAMAGED_PICTURE, KIMI_REQUESTS } from './recordings/kimi-requests';

interface Verdict {
  readonly status: number;
  readonly type?: string;
  readonly message?: string;
}

/** What the real service answered on 2026-12-31. `KIMI_VERDICTS` names newer answers to compare with. */
const VERDICTS = JSON.parse(await readFile(process.env['KIMI_VERDICTS'] ?? new URL('./recordings/kimi-verdicts-2026-12-31.json', import.meta.url), 'utf8')) as Readonly<Record<string, Verdict>>;

it('has an answer of the service to every request', () => {
  expect(Object.keys(VERDICTS)).toEqual(KIMI_REQUESTS.map(({ name }) => name));
});

it.each(KIMI_REQUESTS.map(({ name, body }) => [name, body] as const))('answers %s like the service', async (name, body) => {
  const fake = createFakeModel({ checkFileReferences: true });
  fake.script(say('ok'));
  const response = await fake.fetch('http://testkit.invalid/v1/chat/completions', { method: 'POST', headers: { 'x-msh-client-metadata': '{}' }, body: JSON.stringify({ model: 'k3.2-flash', stream: true, ...body }) });
  const text = await response.text();
  const verdict: Verdict = response.ok ? { status: response.status } : { status: response.status, ...(JSON.parse(text) as { error: { type: string; message: string } }).error };
  expect(verdict).toEqual(name === DAMAGED_PICTURE ? { status: 200 } : VERDICTS[name]);
});
