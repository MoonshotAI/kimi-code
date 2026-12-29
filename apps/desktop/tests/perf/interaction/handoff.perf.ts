import { createGitRepository } from '@moonshot-ai/testkit/fixtures';
import { say } from '@moonshot-ai/testkit/model';
import type { Page } from '@playwright/test';
import { expect, it } from 'vitest';

import { measureAction } from './action';
import { input, withRenderer } from './browser';
import { seed, withSession } from './fixture';
import { paired } from './paired';

const cost = { path: 'cost.ts', line: 'export const cost = 17;' };
const total = { path: 'total.ts', line: 'export const total = 51;' };

async function switchSession(page: Page, session: string, message: string, draft: string) {
  const click = `[data-session-id="${session}"] .t`;
  return measureAction(page, { click }, { session, message, draft }, () => page.locator(click).click());
}

async function preview(page: Page, file: typeof cost) {
  const click = `.files-panel [data-file-path="${file.path}"]`;
  return measureAction(page, { click }, file, () => page.locator(click).click());
}

it('switches conversations, checks two files and sends the restored draft in the right session', async () => {
  const view = { extraMs: 300, ratio: 1.5 };
  const typing = { extraMs: 150, ratio: 1.5 };
  await paired('handoff', {
    open: view, start_typing: view, input: typing, tree: view, preview: view, next: view, back: view, restore: view, continue_typing: view, resume: typing,
  }, entry => withSession(entry, async session => {
    const { server, home, model } = session;
    await createGitRepository(home.workspace, { files: { [cost.path]: cost.line + '\n', [total.path]: total.line + '\n' } });
    const message = 'Review the receipt totals.';
    const welcome = 'Ready to plan.';
    const review = await seed(session, 'Review receipts', message);
    const plan = await seed(session, 'Plan releases', welcome);
    await server.restart();
    return withRenderer(session, async page => {
      await page.getByText(welcome, { exact: true }).first().waitFor();
      const editor = input(page);
      const before = model.requests('main').length;
      const original = 'Plan the release';
      await editor.click();
      await page.keyboard.insertText(original);
      expect((await editor.innerText()).trim()).toBe(original);
      const open = await switchSession(page, review, message, '');
      const type = (key: string, draft: string, append: boolean) => measureAction(page, { key },
        { session: review, message, draft, focused: true }, async () => {
          await editor.click();
          if (append) await page.keyboard.press('End');
          await page.keyboard.press(key);
        });
      const first = await type('c', 'c', false);
      const draft = 'check both amounts';
      await page.keyboard.insertText(draft.slice(1));
      expect((await editor.innerText()).trim()).toBe(draft);
      const tree = await measureAction(page, { key: 'e' }, { path: cost.path }, () => page.keyboard.press('ControlOrMeta+Shift+e'));
      const file = await preview(page, cost);
      const next = await preview(page, total);
      const back = await switchSession(page, plan, welcome, original);
      const restore = await switchSession(page, review, message, draft);
      const prompt = draft + '.';
      const resume = await type('.', prompt, true);
      const answer = 'The amounts agree.';
      model.script(say(answer));
      await page.keyboard.press('Enter');
      await page.getByText(answer, { exact: true }).last().waitFor();
      expect((await server.waitIdle(review)).last_turn_outcome).toBe('completed');
      const requests = model.requests('main').slice(before);
      expect(requests.map(r => r.state)).toEqual(['finished']);
      expect(requests[0]!.userTextsSinceReply).toEqual([prompt]);
      expect(requests[0]!.texts('assistant')).toEqual([message]);
      expect(await server.turns(plan)).toHaveLength(1);
      expect(await server.turns(review)).toHaveLength(2);
      expect((await editor.innerText()).trim()).toBe('');
      const details = { open, input: first, tree, preview: file, next, back, restore, resume };
      return {
        durations: {
          open: open.feedback, start_typing: first.before + first.feedback, input: first.feedback,
          tree: tree.feedback, preview: file.feedback, next: next.feedback, back: back.feedback,
          restore: restore.feedback, continue_typing: resume.before + resume.feedback, resume: resume.feedback,
        },
        details: { ...details, clickToInput: first.shown - open.received, clickToResume: resume.shown - restore.received },
      };
    });
  }));
});
