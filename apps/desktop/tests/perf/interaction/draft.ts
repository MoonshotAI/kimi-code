import type { Page, Request, Response } from '@playwright/test';
import { expect } from 'vitest';

import { input } from './browser';

export function observeSessionCreation(page: Page) {
  const posts: { request: Request; started: number; responded?: number }[] = [];
  function onRequest(request: Request) {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/sessions') {
      posts.push({ request, started: performance.now() });
    }
  }
  function onResponse(response: Response) {
    const post = posts.find(p => p.request === response.request());
    if (post && response.ok()) post.responded = performance.now();
  }
  page.on('request', onRequest);
  page.on('response', onResponse);
  return ({ sent, shown }: { sent: number; shown: number }) => {
    page.off('request', onRequest);
    page.off('response', onResponse);
    expect(posts).toHaveLength(1);
    const { started, responded, request } = posts[0]!;
    expect(started).toBeGreaterThanOrEqual(sent);
    if (responded === undefined) throw new Error('Missing the session creation response');
    const { requestStart, responseStart } = request.timing();
    return {
      beforeCreate: started - sent,
      createSession: responded - started,
      createToEcho: shown - responded,
      ...(requestStart >= 0 && responseStart >= requestStart ? { createResponseHeaders: responseStart - requestStart, createRequestStart: requestStart } : {}),
    };
  };
}

export async function openDraft(page: Page, marker: string) {
  await page.getByText(marker, { exact: true }).first().waitFor();
  const begin = performance.now();
  await page.getByRole('button', { name: /^New Session/ }).first().click();
  await page.waitForFunction(() => document.querySelector('.chat-scroll .empty-composer, .chat-scroll .chat-empty') !== null);
  const editor = input(page);
  await editor.click();
  const ready = performance.now();
  return { begin, ready, editor };
}
