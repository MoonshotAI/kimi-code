import { expect, test, type Page } from '@playwright/test';

import { RendererSurface } from '../surfaces/renderer';

const editor = '<input role="combobox" aria-label="Message input">';
const renderer = (page: Page): RendererSurface => new RendererSurface(page, '/project', async () => page, undefined, undefined);

const conversation = (reply: string) => `${editor}<div role="list">
  <div role="listitem" aria-posinset="1" aria-setsize="2"><span>Question</span><button aria-label="Copy"></button></div>
  <div role="listitem" aria-posinset="2" aria-setsize="2"><div role="list"><div role="listitem">${reply}</div></div></div>
</div>`;
const failure = (message: string) => `${conversation('<p>Partial</p>')}<div role="alert">${message}<button>Continue</button></div>`;
const notice = (message: string) => `${conversation('<p>Done</p>')}<div role="status">${message}</div>`;

const HIDDEN = {
  transparent: (text: string) => `<p style="opacity: 0">${text}</p>`,
  'inside a transparent area': (text: string) => `<div style="opacity: 0"><p>${text}</p></div>`,
  'not displayed': (text: string) => `<p style="display: none">${text}</p>`,
  'hidden but still taking space': (text: string) => `<p style="visibility: hidden">${text}</p>`,
  'inside a collapsed area': (text: string) => `<div style="height: 0; overflow: hidden"><p>${text}</p></div>`,
  'shrunk to nothing': (text: string) => `<p style="transform: scale(0)">${text}</p>`,
};

const CHECKS = {
  reply: { page: conversation, text: 'The answer is 42.', check: (driver: RendererSurface, text: string) => driver.expectReply(text) },
  failure: { page: failure, text: 'The gateway refused.', check: (driver: RendererSurface, text: string) => driver.expectError(text) },
  notice: { page: notice, text: 'Config was ignored.', check: (driver: RendererSurface, text: string) => driver.expectNotice(text) },
};

for (const [what, how] of [...Object.keys(HIDDEN).map((how) => ['reply', how]), ['failure', 'transparent'], ['notice', 'transparent']] as [keyof typeof CHECKS, keyof typeof HIDDEN][]) {
  test(`a ${what} that is ${how} does not count as shown`, async ({ page }) => {
    const { page: shown, text, check } = CHECKS[what];
    await page.setContent(shown(HIDDEN[how](text)));
    await expect(check(renderer(page), text)).rejects.toThrow('but the user cannot see it');
  });
}

test('a visible paragraph does not vouch for a hidden one in the same reply', async ({ page }) => {
  const driver = renderer(page);
  await page.setContent(conversation(`<p>First part.</p>${HIDDEN.transparent('Second part.')}`));
  await driver.expectReply('First part.');
  await expect(driver.expectReply('Second part.')).rejects.toThrow('but the user cannot see it');
});

test('text the user can reach by looking or scrolling counts as shown', async ({ page }) => {
  const driver = renderer(page);
  await page.setContent(conversation('<p style="opacity: 0.4">The <strong>answer</strong> is <code>42</code>.</p>'));
  await driver.expectReply('The answer is 42.');
  await page.setContent(conversation('<div style="height: 60px; overflow: auto"><p style="margin-top: 5000px">Far below.</p></div>'));
  await driver.expectReply('Far below.');
  await page.setContent(failure('<p>The gateway refused.</p>'));
  await driver.expectError('The gateway refused.');
  await page.setContent(notice('<p>Config was ignored.</p>'));
  await driver.expectNotice('Config was ignored.');
});

test('a notice in a window of its own counts once that window is shown', async ({ page, context }) => {
  const overlay = await context.newPage();
  let shown = false;
  let looks = 0;
  const driver = new RendererSurface(page, '/project', async () => page, undefined, undefined, undefined, async () => {
    looks += 1;
    return [{ page: overlay, shown, x: 0, y: 0 }];
  });
  const lookedAgain = async (): Promise<void> => {
    const before = looks;
    await expect.poll(() => looks).toBeGreaterThan(before + 20);
  };
  await page.setContent(conversation('<p>Done</p>'));
  let read = false;
  const reading = driver.expectNotice('Config was ignored.').then(() => {
    read = true;
  });
  await lookedAgain();
  await overlay.setContent('<div aria-live="polite"><div role="status">Config was ignored.</div></div>');
  await lookedAgain();
  expect(read).toBe(false);
  shown = true;
  await reading;
  await overlay.setContent('<div aria-live="polite"></div>');
  shown = false;
  await expect(driver.expectNotice('Config was ignored.')).rejects.toThrow('found no notice');
});

test('a reply that is still fading in after the turn ended is waited for', async ({ page }) => {
  await page.setContent(`<style>@keyframes appear { from { opacity: 0 } to { opacity: 1 } }</style>
    ${conversation('<p style="animation: appear 100ms 600ms both">The answer is 42.</p>')}`);
  await renderer(page).expectReply('The answer is 42.');
});

test('a reply missing from the page is still reported as missing', async ({ page }) => {
  await page.setContent(conversation('<p>Something else.</p>'));
  await expect(renderer(page).expectReply('The answer is 42.')).rejects.toThrow('did not find "The answer is 42."');
});

test('a reply with a code block is read as a reply, and a card with a status is not', async ({ page }) => {
  const driver = renderer(page);
  const code = '<p>Run this:</p><pre>make publish</pre>';
  await page.setContent(conversation(`${code}<span role="status" aria-live="polite"></span>`));
  await driver.expectReply('make publish');
  await expect(driver.expectAbsent('make publish')).rejects.toThrow('found "make publish" in 1 reply block');
  for (const status of ['<span role="status" aria-label="running"></span>', '<span role="status" aria-live="polite" aria-label="running"></span>', '<span role="status" aria-live="polite">Failed</span>']) {
    await page.setContent(conversation(`${code}${status}`));
    await driver.expectAbsent('make publish');
  }
});

test('text drawn inside a component with its own document tree is judged by what surrounds it', async ({ page }) => {
  const driver = renderer(page);
  const code = (style: string) => conversation(`<p>Run this:</p><div style="${style}"><div><template shadowrootmode="open"><pre><span>make</span> <span>publish</span></pre></template></div></div>`);
  await page.goto(`data:text/html,${encodeURIComponent(code(''))}`);
  await driver.expectReply('make publish');
  await page.goto(`data:text/html,${encodeURIComponent(code('opacity: 0'))}`);
  await expect(driver.expectReply('make publish')).rejects.toThrow('but the user cannot see it');
  await page.goto(`data:text/html,${encodeURIComponent(code('height: 0; overflow: hidden'))}`);
  await expect(driver.expectReply('make publish')).rejects.toThrow('but the user cannot see it');
});
