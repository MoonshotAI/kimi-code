import { call, held, say, type ModelRequest } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const JOB = /^id: (\S+)$/m;

function jobOf(request: ModelRequest | undefined): string | undefined {
  return JOB.exec(request?.texts('tool').at(-1) ?? '')?.[1];
}

scenario(
  'runs an hourly prompt when its time comes after a restart, then stops once the user has it deleted',
  {
    clock: '2030-01-01T10:05:00Z',
    except: {
      acp: 'An ACP editor sees no start of a turn the agent opens on its own, only the usage_update at its end, so the steps cannot wait for the reply of the scheduled turn.',
    },
  },
  async ({ product, model, clock }) => {
    const prompt = 'Look at the nightly build.';
    model.script(
      call('CronCreate', { cron: '0 * * * *', prompt }),
      say('I will look every hour.'),
      held('fired', say('The build is still green.')),
      call('CronList', {}),
      (request) => call('CronDelete', { id: jobOf(request) ?? 'no job in the list' }),
      say('I stopped looking.'),
      call('CronList', {}),
      say('Nothing is planned any more.'),
    );

    await product.setPermissionMode('auto');
    await product.send('Keep an eye on the build.');
    await product.waitIdle();
    await product.expectReply('I will look every hour.');
    await product.restart();
    await clock('2030-01-01T11:30:00Z');
    await model.hold('fired').reached();
    model.hold('fired').release();
    await product.waitIdle();
    await product.expectReply('The build is still green.');

    await product.send('You can stop watching.');
    await product.waitIdle();
    await product.expectReply('I stopped looking.');
    await product.restart();
    await clock('2030-01-01T13:30:00Z');
    await product.send('Is anything planned?');
    await product.waitIdle();
    await product.expectReply('Nothing is planned any more.');

    const requests = model.requests('main');
    expect(requests, '创建、触发一次、列出并删除、再次列出，共八次请求').toHaveLength(8);
    const created = jobOf(requests[1]);
    expect(created, '前提：创建后模型拿到任务编号').toBeDefined();
    const fired = requests[2]!.userTextsSinceReply;
    expect(fired.filter((text) => text.includes(prompt)), '到点后把定好的提示交给模型，同一个请求里只有一份').toHaveLength(1);
    expect(fired.join('\n'), '触发的正是创建的那个任务').toContain(`jobId="${created!}"`);
    expect(jobOf(requests[4]), '列出时还是同一个任务').toBe(created);
    expect(requests[7]?.texts('tool').at(-1), '删除后重启，任务没有回来').toContain('cron_jobs: 0');
    expect(requests[7]?.texts('user').filter((text) => text.includes('<cron-fire')), '删除后又过两个整点，没有再触发').toHaveLength(1);
  },
);
