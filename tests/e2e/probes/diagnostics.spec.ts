import { readFile, writeFile } from 'node:fs/promises';

import { expect, test } from '@playwright/test';
import { unzipSync } from 'fflate';

import { Diagnostics, redactWebLogin } from '../support/diagnostics';

const marker = 'not-a-real-login-secret-1234';
const address = `http://127.0.0.1:4321/#token=${marker}`;

test('startup errors and their causes keep the local port but no login token', () => {
  const output = `Local: ${address}\n  Token: ${marker}\nphase: startup`;
  const safe = redactWebLogin(output);
  expect(safe).not.toContain(marker);
  expect(safe).toContain('127.0.0.1:4321');
  expect(safe).toContain('phase: startup');
  const diagnostics = new Diagnostics();
  diagnostics.remember(address);
  const cause = new Error(`navigation to ${address}`);
  const wrapped = new Error(`typed ${marker}`, { cause });
  diagnostics.error(wrapped);
  for (const error of [cause, wrapped]) {
    expect(error.message).not.toContain(marker);
    expect(error.stack).not.toContain(marker);
  }
});

test('attachments and an actual Chromium trace are scrubbed before publication', async ({ page }, info) => {
  const diagnostics = new Diagnostics();
  diagnostics.remember(address);
  const log = info.outputPath('server.log');
  await writeFile(log, `stage=connect ${address}`);
  await diagnostics.attach(info, 'console', { path: log, contentType: 'text/plain' });
  await diagnostics.attach(info, 'structured', { body: JSON.stringify({ address }), contentType: 'application/json' });
  const trace = info.outputPath('example.zip');
  await page.context().tracing.start({ snapshots: true });
  await page.setContent('<input aria-label="Test field" type="password">');
  await page.getByLabel('Test field').fill(marker);
  await page.context().tracing.stop({ path: trace });
  const entries = async (file: string) => Object.values(unzipSync(await readFile(file)));
  expect((await entries(trace)).some(entry => Buffer.from(entry).includes(marker))).toBe(true);
  await diagnostics.attach(info, 'trace', { path: trace, contentType: 'application/zip' });
  const [consoleLog, structured, archive] = info.attachments;
  expect(consoleLog?.body?.toString()).toContain('stage=connect');
  expect(consoleLog?.body?.toString()).not.toContain(marker);
  expect(JSON.parse(structured!.body!.toString()).address).toContain('127.0.0.1:4321');
  expect(structured!.body!.toString()).not.toContain(marker);
  const cleaned = await entries(archive!.path!);
  expect(cleaned.length).toBeGreaterThan(0);
  expect(cleaned.some(entry => Buffer.from(entry).includes(marker))).toBe(false);
});
