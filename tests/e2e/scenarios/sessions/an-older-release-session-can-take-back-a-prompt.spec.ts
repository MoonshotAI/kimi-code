import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'takes back a prompt of a session a published version wrote, with everything after it, and goes on from there, also after a restart',
  {
    releasedSession: '2.11.0',
    except: { acp: 'ACP has no request to withdraw a message, and an editor keeps its own input.' },
  },
  async ({ product, model, releasedSession }) => {
    const { turns, title, lastAnswer } = releasedSession;
    const kept = turns.slice(0, 1).map(({ answer }) => answer);
    const [picked, ...later] = turns.slice(1);
    const prompt = picked!.prompt;
    const answer = 'Something else, as you asked.';
    const followUp = 'Which one comes next?';
    model.script(say(answer), say('The next one is ready.'));

    await product.newSession();
    await product.openSession(title);
    await product.expectTranscript(lastAnswer);

    await product.undo(prompt);
    await product.expectComposer(prompt);
    for (const text of kept) await product.expectTranscript(text);
    for (const text of [picked!.answer, ...later.map((turn) => turn.answer)]) await product.expectTranscript(text, 0);

    await product.submit(prompt);
    await product.waitIdle();
    await product.expectReply(answer);
    await product.restart();
    for (const text of kept) await product.expectTranscript(text);
    for (const text of [picked!.answer, ...later.map((turn) => turn.answer)]) await product.expectTranscript(text, 0);
    await product.send(followUp);
    await product.waitIdle();
    await product.expectReply('The next one is ready.');

    const [resent, afterRestart] = model.requests('main');
    expect(resent?.texts('assistant').filter((text) => text !== ''), '撤回旧版本写下的提问后，模型只收到它之前的回复').toEqual(kept);
    expect(resent?.texts('user').filter((text) => text === prompt), '重新提交的提问只出现一次').toHaveLength(1);
    expect(afterRestart?.texts('assistant').filter((text) => text !== ''), '重启后撤回的回复没有回来').toEqual([...kept, answer]);
    for (const turn of later) expect(afterRestart?.texts('user'), '撤回的提问重启后也不再交给模型').not.toContain(turn.prompt);
  },
);
