import { held, say, write } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const warning = 'Ignored invalid config section [tools]: disabled';
const reason = 'Report revisions are closed.';
const denial = `Tool "Write" was denied by permission rule. Reason: ${reason}`;
const rules = [{ decision: 'deny', pattern: 'Write', reason }];

scenario(
  'applies a valid rule and reports a malformed tools section after an external edit without a manual reload',
  {
    config: { defaultPermissionMode: 'auto', extra: { watch: { enabled: true } } },
    except: { acp: 'The ACP editor does not receive configuration diagnostics.' },
  },
  async ({ product, model, configure, workspace }) => {
    model.script(
      held('reading', say(['Reviewing the summary. ', 'The review is complete.']), 1),
      write({ path: 'report.txt', content: 'draft\n' }),
      say('No draft was saved.'),
    );
    await product.send('Review the summary.');
    await model.hold('reading').reached();
    await product.expectReply('Reviewing the summary.');
    await configure((config) => ({ ...config, extra: { ...config.extra, tools: { disabled: 'Write' }, permission: { rules } } }));
    await product.expectNotice(warning);
    model.hold('reading').release();
    await product.waitIdle();
    await product.expectReply('The review is complete.');
    await product.send('Save a draft to report.txt.');
    await product.waitIdle();
    await product.expectReply('No draft was saved.');
    await workspace.expectMissing('report.txt');
    const requests = model.requests('main');
    expect(requests, '配置更改本身未触发额外请求').toHaveLength(3);
    expect(requests[1]?.tools, '无效的禁用列表没有隐藏写入工具').toContain('Write');
    expect(requests[2]?.texts('tool').at(-1), '同次更新中有效的规则已生效').toContain(denial);
  },
);

scenario(
  'keeps the original write policy until restart when monitoring is disabled',
  { config: { defaultPermissionMode: 'auto', extra: { watch: { enabled: false } } } },
  async ({ product, model, configure, workspace }) => {
    model.script(
      held('review', say(['Review in progress. ', 'The document ', 'is ready.'], { intervalMs: 350 })),
      write({ path: 'first.txt', content: 'draft\n' }),
      say('Saved the first file.'),
      write({ path: 'second.txt', content: 'new\n' }),
      say('The second file was blocked.'),
    );
    await product.send('Review the summary.');
    await model.hold('review').reached();
    await configure((config) => ({ ...config, extra: { ...config.extra, permission: { rules } } }));
    model.hold('review').release();
    await product.waitIdle();
    await product.expectReply('The document is ready.');
    await product.send('Save first.txt.');
    await product.waitIdle();
    await product.expectReply('Saved the first file.');
    await product.expectTool({ name: 'Write', target: 'first.txt', status: 'done' });
    await workspace.expectFile('first.txt', 'draft\n');
    await product.restart();
    await product.send('Save second.txt.');
    await product.waitIdle();
    await product.expectReply('The second file was blocked.');
    await workspace.expectMissing('second.txt');
    const requests = model.requests('main');
    expect(requests, '重启前后各尝试一次写入').toHaveLength(5);
    expect(requests[4]?.texts('tool').at(-1), '重启后新规则拒绝写入，原因原样交给模型').toContain(denial);
  },
);
