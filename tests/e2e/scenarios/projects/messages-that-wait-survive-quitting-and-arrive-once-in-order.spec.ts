import { batch, call, held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

function reportThread(told: string): string {
  const id = /thread-write-the-report-[0-9a-z]+/.exec(told)?.[0];
  if (id === undefined) throw new Error('The coordinator was not told the id of the thread.');
  return id;
}

scenario(
  'messages that wait for busy threads survive quitting the app, and each arrives once and in order when the threads go on',
  { onlyOn: ['desktop', 'web'], reason: 'Projects exist only in the app.' },
  async ({ product, model }) => {
    await product.startProject('Atlas Reader');
    model.script(
      batch(
        call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }),
        call('ThreadCreate', { title: 'Write the report', brief: 'Write the whole report.' }),
        call('ThreadCreate', { title: 'Read the logs', brief: 'Read every log.' }),
      ),
      say('Three threads are on it.'),
      (request) => call('ForwardMessage', { to: reportThread(request.rawBody) }),
    );
    model.lane('main').unscripted({ reply: say('Noted.') });
    const routes = model.scriptFor('Check every route.', held('routes', say('Never said.')));
    const report = model.scriptFor('Write the whole report.', held('report', say('Never said.')));
    const logs = model.scriptFor('Read every log.', held('logs', say('Never said.')));
    await product.send('Check the routes, read the logs and write a report.');
    await product.expectReply('Three threads are on it.');
    for (const hold of ['routes', 'report', 'logs']) await model.hold(hold).reached();

    await product.queueInThread('Check the routes', 'Add a table.');
    await product.queueInThread('Check the routes', 'Skip the admin routes.');
    await product.queueInThread('Check the routes', 'Name the slowest one.');
    await product.forwardToThread('Write the report', 'keep it to one page.');
    await product.expectProjectLine('Forwarded to Write the report');
    await product.waitIdle();

    await product.restart();
    await product.openProject('Atlas Reader');
    await product.expectThreads([
      { title: 'Check the routes', status: 'interrupted' },
      { title: 'Write the report', status: 'interrupted' },
      { title: 'Read the logs', status: 'interrupted' },
    ]);
    await product.expectQueuedInThread('Check the routes', ['Add a table.', 'Skip the admin routes.', 'Name the slowest one.']);
    const before = [routes, report, logs].map((lane) => lane.requests().length);
    expect(before, '重启之后，用户没点继续，没有子会话自己开工').toEqual([1, 1, 1]);

    routes.unscripted({ reply: say('The routes are done.') });
    report.unscripted({ reply: say('The report is done.') });
    logs.unscripted({ reply: say('The logs are done.') });
    await product.continueThreads();
    await product.expectThreads([
      { title: 'Check the routes', status: 'idle' },
      { title: 'Write the report', status: 'idle' },
      { title: 'Read the logs', status: 'idle' },
    ]);
    await product.expectQueuedInThread('Check the routes', []);
    const told = routes.requests().at(-1)?.texts('user').join('\n') ?? '';
    const arrived = [...told.matchAll(/Add a table\.|Skip the admin routes\.|Name the slowest one\./g)].map(([text]) => text);
    expect(arrived, '排队的消息各到一次，次序不变').toEqual(['Add a table.', 'Skip the admin routes.', 'Name the slowest one.']);
    const forwarded = report.requests().at(-1)?.texts('user').join('\n') ?? '';
    expect(forwarded.split('keep it to one page.').length - 1, '转给子会话的话只到一次').toBe(1);
    expect(logs.requests().at(-1)?.rawBody, '别的子会话没有收到').not.toContain('keep it to one page.');
    await product.waitIdle();
  },
);
