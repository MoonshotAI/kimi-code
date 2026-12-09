import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'takes a correction into the running turn, runs the message queued after it, keeps what was written when the user stops that one, and answers the next message',
  { except: { acp: 'ACP has no way to send a message while a turn runs: the editor waits for the session/prompt answer before it sends the next one.' } },
  async ({ product, model }) => {
    const task = 'Draft the release notes.';
    const correction = 'Use the release profile.';
    const queued = 'Now draft the announcement.';
    const next = 'Skip the announcement and list the risks.';
    const notes = 'Drafted the notes with the release profile.';
    const partial = 'Announcement draft begins';
    const risks = 'Two risks: the date and the migration.';
    model.script(
      held('drafting', say(['Drafting the ', 'notes now.']), 1),
      held('profiled', say(notes), 0),
      held('announcing', say([partial, ' with the launch date.']), 1),
      say(risks),
    );

    await product.send(task);
    await model.hold('drafting').reached();
    await product.steer(correction);
    const steered = await model.hold('profiled').reached();
    expect(steered.userTextsSinceReply.at(-1), '纠正内容进入正在生成回复的回合').toBe(correction);
    await product.queue(queued);
    expect(model.requests('main'), '当前回合未结束时，排队消息尚未另发请求').toHaveLength(2);
    model.hold('profiled').release();

    const announcing = await model.hold('announcing').reached();
    expect(announcing.userTextsSinceReply, '排队消息在当前回合结束后单独交给模型').toEqual([queued]);
    await product.expectReply(partial);
    await product.stop();
    await product.waitIdle();
    model.hold('announcing').release();
    await product.expectStopped();
    await product.expectAbsent('with the launch date');

    await product.send(next);
    await product.waitIdle();
    await product.expectReply(risks);

    const requests = model.requests('main');
    expect(requests.map((request) => request.state), '插话和停止取消对应请求，其余请求正常完成').toEqual(['aborted', 'finished', 'aborted', 'finished']);
    expect(requests[3]?.firstUserText, '停止后接着提问，模型仍收到最初的任务').toBe(task);
    expect(requests[3]?.userTextsSinceReply.at(-1), '停止后的新问题成为模型收到的最新提示').toBe(next);
    expect(requests[3]?.texts('assistant').join('\n'), '停止后接着提问，模型仍收到插话后的完整回复').toContain(notes);
    for (const text of [task, correction, queued, next, notes]) await product.expectTranscript(text);
  },
);
