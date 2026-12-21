import { held, say } from '@moonshot-ai/testkit/model';
import { expect, it } from 'vitest';

import { input, withRenderer } from './browser';
import { continueInSession } from './continue';
import { seed, withSession } from './fixture';
import { paired } from './paired';

it('lets the user continue as soon as the previous turn finishes', async () => {
  await paired('continuation', {
    echo: { extraMs: 150, ratio: 1.5 },
    dispatch: { extraMs: 250, ratio: 1.5 },
  }, entry => withSession(entry, async session => {
    const { model, server } = session;
    const id = await seed(session, 'Review', 'Ready to start.');
    return withRenderer(session, async page => {
      await page.getByText('Ready to start.', { exact: true }).first().waitFor();
      const socket = await server.connect();
      await socket.subscribe(id);
      const before = model.requests('main').length;
      const answer = 'The review is complete.';
      const next = 'The index changed.';
      model.script(held('review', say(answer)), say(next));
      await input(page).click();
      await page.keyboard.insertText('Review the changes.');
      await page.keyboard.press('Enter');
      await model.hold('review').reached();
      await page.getByRole('button', { name: 'Interrupt', exact: true }).waitFor();
      const ended = socket.waitFor(f => f.type === 'turn.ended' && f['session_id'] === id && f['agent_id'] === 'main',
        { after: socket.frames.length }).then(() => performance.now());
      model.hold('review').release();
      const sample = await continueInSession(page, session, id, await ended, 'which file changed?', next);
      expect(model.requests('main').length - before).toBe(2);
      expect(sample.requests[0]!.texts('assistant')).toContain(answer);
      return { durations: sample.durations, details: sample.details };
    });
  }));
});
