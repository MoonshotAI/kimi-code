import { agent, batch, held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const NOTIFICATION_COUNT = 21;

scenario(
  'keeps the first turn in the terminal transcript after background subagent notifications pass the window budget',
  {
    onlyOn: ['tui'],
    reason: 'Only the terminal UI trims older turns out of its live transcript window; Desktop and Web virtualize long conversations so their drivers cannot read the first turn back.',
    exceptVariants: {
      fullscreen: 'The fullscreen driver reads only the visible terminal viewport, where twenty-one background notifications push the first turn above the fold even when nothing is trimmed.',
    },
  },
  async ({ product, model }) => {
    const prompt = 'Scout every area in the background.';
    const started = 'Started all background scouts.';
    const scouts = Array.from({ length: NOTIFICATION_COUNT }, (_, index) => {
      const label = String(index + 1).padStart(2, '0');
      return { prompt: `Scout area ${label}.`, description: `scout ${label}` };
    });

    model.script(
      batch(...scouts.map((scout) => agent({ ...scout, run_in_background: true }))),
      say(started),
      ...scouts.map((scout) => say(`${scout.description} reported back.`)),
    );
    for (const scout of scouts) {
      model.scriptFor(scout.prompt, held(`${scout.description} working`, say(`${scout.description} finished.`)));
    }

    await product.send(prompt);
    await product.waitIdle();
    await product.expectReply(started);

    for (const [index, scout] of scouts.entries()) {
      const working = model.hold(`${scout.description} working`);
      await working.reached();
      working.release();
      await expect
        .poll(() => model.requests('main').filter((request) => request.state === 'finished').length, { timeout: 30_000 })
        .toBe(index + 3);
    }
    await product.waitIdle();

    const mainRequests = model.requests('main');
    expect(mainRequests.map((request) => request.state)).toEqual(mainRequests.map(() => 'finished'));
    for (const [index, scout] of scouts.entries()) {
      const notice = mainRequests[index + 2]?.texts('user').join('\n') ?? '';
      expect(notice).toContain('type="task.completed"');
      expect(notice).toContain(`${scout.description} completed.`);
    }

    await product.expectTranscript(prompt);
    await product.expectTranscript(started);
    for (const scout of scouts) {
      await product.expectTranscript(`${scout.description} reported back.`);
    }
  },
);
