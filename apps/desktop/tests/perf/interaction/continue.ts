import type { Page } from '@playwright/test';
import { expect } from 'vitest';

import { input, waitForFeedback } from './browser';
import type { Session } from './fixture';

export async function typeFirstLetter(page: Page, letter: string) {
  const editor = input(page);
  await editor.click();
  const key = performance.now();
  await page.keyboard.press(letter);
  await page.waitForFunction(first => {
    const field = document.querySelector<HTMLElement>('[role="combobox"][aria-label="Message input"]');
    return !document.hidden && field?.isContentEditable && field.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      field.contains(document.activeElement) && field.innerText.trim() === first;
  }, letter);
  const echoed = performance.now();
  return { key, echoed };
}

export async function typeFollowUp(page: Page, prompt: string) {
  const editor = input(page);
  await waitForFeedback(page.locator('[data-worktree-invalid]'), 'hidden');
  await waitForFeedback(page.getByRole('button', { name: /^(?:Interrupt|Press Esc again to interrupt)$/ }), 'hidden');
  await waitForFeedback(editor);
  const { key, echoed } = await typeFirstLetter(page, prompt[0]!);
  await page.keyboard.insertText(prompt.slice(1));
  await waitForFeedback(page.getByRole('button', { name: 'Send ↵', exact: true, disabled: false }));
  return { key, echoed };
}

export async function continueInSession(page: Page, session: Session, id: string, ready: number, prompt: string, answer: string) {
  const { model, server } = session;
  const before = model.requests('main').length;
  const { key, echoed } = await typeFollowUp(page, prompt);
  const sent = performance.now();
  await page.keyboard.press('Enter');
  await page.getByText(answer, { exact: true }).last().waitFor();
  expect((await server.waitIdle(id)).last_turn_outcome).toBe('completed');
  const requests = model.requests('main').slice(before);
  expect(requests[0]?.userTextsSinceReply).toEqual([prompt]);
  expect(requests.every(row => row.state === 'finished')).toBe(true);
  expect(page.url()).toContain(id);
  expect((await input(page).innerText()).trim()).toBe('');
  expect(await page.locator('[data-worktree-invalid]:visible').count()).toBe(0);
  expect(requests[0]!.receivedAt).toBeGreaterThanOrEqual(sent);
  return {
    requests,
    durations: { echo: echoed - ready, dispatch: requests[0]!.receivedAt - ready },
    details: { focus: key - ready, feedback: echoed - key, submit: sent - ready, delivery: requests[0]!.receivedAt - sent },
  };
}
