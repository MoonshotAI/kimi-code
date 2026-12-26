import { batch, call, held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const SKILL_FILE = '.kimi-code/skills/house-style/SKILL.md';
const SKILL = ['---', 'name: house-style', 'description: Write in the house style', 'disable-model-invocation: true', '---', '', 'Use only short words. $ARGUMENTS', ''].join('\n');

function threadId(told: string): string {
  const id = /thread-check-the-routes-[0-9a-z]+/.exec(told)?.[0];
  if (id === undefined) throw new Error('The coordinator was not told the id of the thread.');
  return id;
}

scenario(
  'a thread is compacted by the user and by the coordinator, takes a skill only the user may start, and keeps all of it after quitting',
  { onlyOn: ['desktop', 'web'], reason: 'Projects exist only in the app.', workspace: { [SKILL_FILE]: SKILL } },
  async ({ product, model }) => {
    await product.startProject('Atlas Reader');
    model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }), say('It is on it.'));
    model.lane('main').unscripted({ reply: say('Noted.') });
    const routes = model.scriptFor(
      'Check every route.',
      held('routes', say('All nine routes answer.')),
      say('Nine routes were checked, and the slowest is login.'),
      say('The routes are fine.'),
      say('Nine routes, login is slow.'),
      say('Login is the slowest of nine.'),
    );
    await product.send('Check the routes.');
    await product.expectReply('It is on it.');
    await model.hold('routes').reached();

    await product.expectThreadCommands('Check the routes', ['compact']);
    await product.commandInThread('Check the routes', '/compact keep the slowest route');
    await product.commandInThread('Check the routes', '/house-style in one line');
    await product.expectQueuedInThread('Check the routes', ['/house-style in one line']);
    expect(routes.requests(), '子会话还在工作，压缩和技能都等着').toHaveLength(1);
    model.hold('routes').release();
    await product.expectThreadAt('Check the routes', 'The routes are fine.');
    await product.expectThreadAt('Check the routes', 'Context compacted');
    await product.expectThreads([{ title: 'Check the routes', status: 'idle' }]);
    const [, summary, skill] = routes.requests();
    expect(summary?.userTextsSinceReply.join('\n'), '用户的要求交给了压缩').toContain('keep the slowest route');
    expect(skill?.rawBody, '压缩之后只剩摘要').toContain('Nine routes were checked, and the slowest is login.');
    expect(skill?.userTextsSinceReply.join('\n'), '技能到了这个子会话').toContain('Use only short words. in one line');
    expect(model.requests('main').some((request) => request.rawBody.includes('Use only short words.')), '项目对话没有收到技能').toBe(false);
    await product.expectProjectLine('The routes are fine.');
    await product.waitIdle();

    model.script(
      (request) => batch(call('ThreadCompact', { thread_id: threadId(request.rawBody), keep: 'the slowest route' })),
      (request) => call('SendMessage', { to: threadId(request.rawBody), summary: 'Which one', content: 'Which route is the slowest?' }),
      say('Asked it.'),
    );
    await product.send('Ask which route is the slowest, and make room in the thread first.');
    await product.expectProjectLine('Compacted Check the routes');
    await product.expectThreads([{ title: 'Check the routes', status: 'idle' }]);
    expect(routes.requests(), '协调者的消息在压缩之后到达').toHaveLength(5);
    expect(routes.requests()[4]?.userTextsSinceReply.join('\n'), '子会话收到了协调者的问题').toContain('Which route is the slowest?');
    await product.expectProjectLine('Login is the slowest of nine.');
    await product.waitIdle();

    await product.restart();
    await product.openProject('Atlas Reader');
    await product.expectProjectLine('Compacted Check the routes');
    await product.expectThreads([{ title: 'Check the routes', status: 'idle' }]);
    model.script(say('Yes, the login route.'));
    await product.send('Is login the slowest?');
    await product.expectReply('Yes, the login route.');
    expect(routes.requests(), '重启之后子会话没有自己再跑').toHaveLength(5);
    await product.waitIdle();
  },
);
