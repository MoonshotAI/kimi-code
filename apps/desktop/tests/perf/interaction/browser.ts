import { chromium, type Page } from '@playwright/test';
import { expect } from 'vitest';

import type { Session } from './fixture';

export function input(page: Page) {
  return page.getByRole('combobox', { name: 'Message input' });
}

export async function withWeb<T>({ server }: Session, run: (page: Page) => Promise<T>): Promise<T> {
  const browser = await chromium.launch({
    args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost', '--proxy-server=direct://'],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1180 }, locale: 'en-US' });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.name));
    page.setDefaultTimeout(30_000);
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      return url.origin === server.origin || ['blob:', 'data:'].includes(url.protocol) ? route.continue() : route.abort();
    });
    await page.goto(`${server.origin}/#token=${server.token}`);
    const skip = page.getByRole('button', { name: 'Skip', exact: true });
    await skip.click();
    await skip.waitFor({ state: 'hidden' });
    await input(page).waitFor();
    const result = await run(page);
    expect(errors).toEqual([]);
    return result;
  } finally {
    await browser.close();
  }
}
