import { held, say, withoutReminders } from '@moonshot-ai/testkit/model';
import { expect, it } from 'vitest';

import { waitForFeedback, withRenderer } from './browser';
import { codingVisible } from './coding-view';
import { typeFirstLetter } from './continue';
import { observeSessionCreation, openDraft } from './draft';
import { seed, withSession } from './fixture';
import { paired } from './paired';

const marker = 'Review ready.';
const question = 'Summarize the current project.';
const answer = 'The project has two modules.';
const followUp = 'what are they?';
const last = 'The editor and the viewer.';

it('shows a new session’s first prompt and accepts a draft before the first reply arrives', async () => {
  await paired('first', {
    echo: { extraMs: 200, ratio: 1.5 },
    editable: { extraMs: 200, ratio: 1.5 },
    draft: { extraMs: 250, ratio: 1.5 },
    dispatch: { extraMs: 250, ratio: 1.5 },
  }, entry => withSession(entry, async session => {
    const { model, server } = session;
    const previous = await seed(session, 'Review', marker);
    await server.restart();
    return withRenderer(session, async page => {
      const before = model.requests('main').length;
      model.script(held('first', say(answer)), say(last));
      const gate = model.hold('first');
      const creation = observeSessionCreation(page);
      const { editor } = await openDraft(page, marker);
      await page.keyboard.insertText(question);
      expect((await editor.innerText()).trim()).toBe(question);
      const send = page.getByRole('button', { name: 'Send ↵', exact: true, disabled: false });
      await waitForFeedback(send);
      const sent = performance.now();
      let shown: number, editable: number, key: number, echoed: number;
      try {
        await page.keyboard.press('Enter');
        await page.waitForFunction(codingVisible, { prompt: question });
        shown = performance.now();
        await page.waitForFunction(() => {
          const field = document.querySelector<HTMLElement>('[role="combobox"][aria-label="Message input"]');
          return !document.hidden && field?.isContentEditable && field.innerText.trim() === '' &&
            field.checkVisibility({ opacityProperty: true, visibilityProperty: true });
        });
        editable = performance.now();
        ({ key, echoed } = await typeFirstLetter(page, followUp[0]!));
        const request = await gate.reached();
        expect(request.userTextsSinceReply).toEqual([question]);
      } finally {
        gate.release();
      }
      await page.getByText(answer, { exact: true }).last().waitFor();
      const id = /\/sessions\/([^/?#]+)/.exec(page.url())?.[1];
      if (!id || id === previous) throw new Error('The first prompt did not open a new session');
      expect((await server.waitIdle(id)).last_turn_outcome).toBe('completed');
      expect((await editor.innerText()).trim()).toBe(followUp[0]);
      await editor.click();
      await page.keyboard.insertText(followUp.slice(1));
      await waitForFeedback(send);
      await page.keyboard.press('Enter');
      await page.getByText(last, { exact: true }).last().waitFor();
      expect((await server.waitIdle(id)).last_turn_outcome).toBe('completed');
      const requests = model.requests('main').slice(before);
      expect(requests.map(r => r.state)).toEqual(['finished', 'finished']);
      expect(requests.map(r => r.texts('user').map(withoutReminders).filter(Boolean))).toEqual([[question], [question, followUp]]);
      expect(requests.map(r => r.texts('assistant'))).toEqual([[], [answer]]);
      expect(requests[1]!.userTextsSinceReply).toEqual([followUp]);
      expect(await server.turns(id)).toHaveLength(2);
      expect(page.url()).toContain(id);
      expect((await editor.innerText()).trim()).toBe('');
      return {
        durations: {
          echo: shown - sent,
          editable: editable - sent,
          draft: echoed - sent,
          dispatch: requests[0]!.receivedAt - sent,
        },
        details: { ...creation({ sent, shown }), click: key - editable, feedback: echoed - key },
      };
    });
  }));
});
