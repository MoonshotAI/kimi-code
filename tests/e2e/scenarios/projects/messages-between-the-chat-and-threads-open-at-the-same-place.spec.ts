import { batch, call, held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const LONG = Array.from({ length: 60 }, (_, index) => `Route ${index + 1} answers.`).join('\n\n');
const PLAN = Array.from({ length: 60 }, (_, index) => `Step ${index + 1} of the plan.`).join('\n\n');
const DETAILS = Array.from({ length: 60 }, (_, index) => `Measurement ${index + 1} is fine.`).join('\n\n');

function threadId(told: string, title: string): string {
  const id = new RegExp(`thread-${title.toLowerCase().replaceAll(' ', '-')}-[0-9a-z]+`).exec(told)?.[0];
  if (id === undefined) throw new Error(`The coordinator was not told the id of the thread ${JSON.stringify(title)}.`);
  return id;
}

scenario(
  'messages go from the chat to one thread or several, a waiting one can go out at once, and both sides open at the same message',
  { onlyOn: ['desktop', 'web'], reason: 'Projects exist only in the app.' },
  async ({ product, model }) => {
    await product.startProject('Atlas Reader');
    model.script(
      batch(
        call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }),
        call('ThreadCreate', { title: 'Write the report', brief: 'Write the whole report.' }),
      ),
      say('Both threads are on it.'),
    );
    const routes = model.scriptFor('Check every route.', say(LONG), say(`Search is the slowest route.\n\n${DETAILS}`), say('Named in kebab case.'));
    const report = model.scriptFor('Write the whole report.', say('The report is ready.'), say('Named in the report as well.'));
    model.lane('main').unscripted({ reply: say('Noted.') });
    await product.send('Check the routes and write a report.');
    await product.expectThreads([
      { title: 'Check the routes', status: 'idle' },
      { title: 'Write the report', status: 'idle' },
    ]);
    await product.expectProjectLine('The report is ready.');
    await product.expectProjectLine('Route 1 answers.');
    await product.waitIdle();

    model.script((request) => call('ForwardMessage', { to: threadId(request.rawBody, 'Check the routes'), note: 'Measure on the test server.' }));
    await product.forwardToThread('Check the routes', 'which route is the slowest?');
    await product.expectProjectLine('Forwarded to Check the routes');
    await product.expectProjectLine('Search is the slowest route.');
    const forwarded = routes.requests().at(-1)?.texts('user').join('\n') ?? '';
    expect(forwarded, '子会话收到用户的原话').toContain('@Check the routes which route is the slowest?');
    expect(forwarded, '协调者的附注一起到达').toContain('Measure on the test server.');
    await product.waitIdle();
    model.script(say(PLAN));
    await product.send('What is the plan?');
    await product.expectReply('Step 60 of the plan.');
    await product.waitIdle();
    await product.followProjectLine('Forwarded to Check the routes', 'Check the routes');
    await product.expectThreadAt('Check the routes', 'Check the routes which route is the slowest?');
    await product.returnToProjectChat('Check the routes', 'which route is the slowest?');
    await product.expectThreadAt('Check the routes', 'Check the routes which route is the slowest?');

    model.script(
      (request) => call('SendMessage', {
        to: [threadId(request.rawBody, 'Check the routes'), threadId(request.rawBody, 'Write the report')],
        summary: 'Name files in kebab case',
        content: 'Name every new file in kebab case.',
      }),
      say('Both know the rule.'),
    );
    await product.send('Tell both threads to use kebab case.');
    await product.expectProjectLine('To 2 sub-sessions Name every new file in kebab case.');
    await product.expectProjectLine('Named in kebab case.');
    await product.expectProjectLine('Named in the report as well.');
    for (const thread of [routes, report]) {
      expect(thread.requests().at(-1)?.texts('user').join('\n'), '两个子会话收到同一条消息').toContain('Name every new file in kebab case.');
    }
    await product.waitIdle();

    const asked = routes.requests().length;
    routes.script(held('reading', call('Glob', { pattern: '*.md' })), say('I saw the note while I worked.'), say('The table is there too.'));
    model.script((request) => call('ForwardMessage', { to: threadId(request.rawBody, 'Check the routes') }));
    await product.forwardToThread('Check the routes', 'read the notes again.');
    await model.hold('reading').reached();
    await product.queueInThread('Check the routes', 'Add a table.');
    await product.queueInThread('Check the routes', 'Skip the admin routes.');
    await product.sendNowInThread('Check the routes', 'Skip the admin routes.');
    model.hold('reading').release();
    await product.expectProjectLine('The table is there too.');
    const [, next, last] = routes.requests().slice(asked).map((request) => request.texts('user').join('\n'));
    expect(next, '点了 Send now 的消息在下一步就到').toContain('Skip the admin routes.');
    expect(next, '另一条还在排队').not.toContain('Add a table.');
    expect(last, '排队的消息在下一轮到达').toContain('Add a table.');
    await product.waitIdle();
  },
);
