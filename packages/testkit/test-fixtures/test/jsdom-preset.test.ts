// @vitest-environment jsdom
import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

import { TEST_GIT_CONFIG } from '#/fixtures/env';
import { UNUSUAL_PATH_PART } from '#/fixtures/home';
import { FAKE_MCP_SERVER } from '#/fixtures/mcp';
import { NETWORK_GUARD_PRELOAD } from '#/fixtures/network';
import { repoPath } from '#/fixtures/repo';

const BLOCKED_HOST = 'blocked.example.test:443';

interface XhrLike extends EventTarget {
  open(method: string, url: string): void;
  send(): void;
}

function newXhr(): XhrLike {
  const { XMLHttpRequest } = globalThis as { XMLHttpRequest?: new () => XhrLike };
  if (XMLHttpRequest === undefined) throw new Error('the test environment provides no XMLHttpRequest');
  return new XMLHttpRequest();
}

function outcomeOf(target: EventTarget): Promise<string> {
  return new Promise((resolve) => {
    target.addEventListener('load', () => resolve('load'));
    target.addEventListener('open', () => resolve('open'));
    target.addEventListener('error', () => resolve('error'));
  });
}

it('runs under jsdom with the isolated home and the files testkit ships', () => {
  expect(globalThis).toHaveProperty('document');
  expect(basename(process.env['HOME'] ?? '').startsWith(`testkit-process${UNUSUAL_PATH_PART}-`)).toBe(true);
  expect(existsSync(TEST_GIT_CONFIG)).toBe(true);
  expect(existsSync(FAKE_MCP_SERVER)).toBe(true);
  expect(existsSync(fileURLToPath(NETWORK_GUARD_PRELOAD))).toBe(true);
  expect(existsSync(repoPath('pnpm-workspace.yaml'))).toBe(true);
});

it('sends fetch to a non-loopback host', async () => {
  await expect(fetch(`http://${BLOCKED_HOST}/`)).rejects.toThrow();
});

it('sends XMLHttpRequest to a non-loopback host', async () => {
  const request = newXhr();
  const outcome = outcomeOf(request);
  request.open('GET', `http://${BLOCKED_HOST}/`);
  request.send();
  await expect(outcome).resolves.toBe('error');
});

it('opens a WebSocket to a non-loopback host', async () => {
  await expect(outcomeOf(new WebSocket(`ws://${BLOCKED_HOST}/`))).resolves.toBe('error');
});
