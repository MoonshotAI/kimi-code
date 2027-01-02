import { say, write } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const target = 'draft.txt';
const reason = 'Drafts are frozen.';
const warning = 'Ignored invalid config section [permission]: rules[0]';

scenario(
  'keeps the last valid deny rule on a bad reload and asks before writing after a restart',
  {
    outsideGit: 'The write has to ask once the deny rule is gone.',
    config: { extra: { permission: { rules: [{ decision: 'deny', pattern: 'Write', reason }] } } },
    except: { acp: 'An ACP editor cannot reload the session with /reload or see the configuration warning.' },
  },
  async ({ product, model, workspace, configure }) => {
    model.script(
      write({ path: target, content: 'initial\n' }),
      say('The draft is blocked.'),
      write({ path: target, content: 'reloaded\n' }),
      say('The draft is still blocked.'),
      write({ path: target, content: 'approved\n' }),
      say('Saved the approved draft.'),
    );

    await product.send('Write the first draft.');
    await product.waitIdle();
    await product.expectReply('The draft is blocked.');
    await workspace.expectMissing(target);
    const denial = `was denied by permission rule. Reason: ${reason}`;
    expect(model.requests('main')[1]?.texts('tool').at(-1), '原始配置的拒绝理由交给模型').toContain(denial);

    await configure((config) => ({ ...config, extra: { ...config.extra, permission: { rules: 'invalid' } } }));
    await product.reload();
    await product.expectNotice(warning);
    await product.send('Try writing the revised draft.');
    await product.waitIdle();
    await product.expectReply('The draft is still blocked.');
    await workspace.expectMissing(target);
    const reloaded = model.requests('main');
    expect(reloaded, '重载后只新增写入请求和工具结果回传').toHaveLength(4);
    expect(reloaded[3]?.texts('tool').at(-1), '重载坏配置后本次写入仍被原规则拒绝').toContain(denial);

    await product.restart();
    await product.expectNotice(warning);
    await product.send('Save the approved draft now.');
    await product.expectApproval({ name: 'Write', target });
    await workspace.expectMissing(target);
    await product.approve();
    await product.waitIdle();
    await product.expectTool({ name: 'Write', target, status: 'done' });
    await workspace.expectFile(target, 'approved\n');
    await product.expectReply('Saved the approved draft.');
  },
);
