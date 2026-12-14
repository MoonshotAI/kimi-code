import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const PERMISSION_WARNING = 'Ignored invalid config section [permission]: rules[0]';
const LOOP_CONTROL_WARNING = 'Ignored invalid config section [loop_control]: max_steps_per_turn';

scenario(
  'shows which config sections are invalid at startup, after an edit and after a restart',
  {
    config: { extra: { permission: { rules: 'deny everything' } } },
    except: { acp: 'The ACP server sends no config warnings to the editor; its notices only carry model retry progress.' },
  },
  async ({ product, model, configure }) => {
    model.script(say('The parser reads tokens.'), say('The emitter writes files.'));

    await product.expectNotice(PERMISSION_WARNING);
    await product.send('Describe the parser.');
    await product.waitIdle();
    await product.expectReply('The parser reads tokens.');

    await configure((config) => ({ ...config, extra: { ...config.extra, loop_control: { max_steps_per_turn: 'many' } } }));
    await product.reload();
    await product.expectNotice(LOOP_CONTROL_WARNING);

    await product.restart();
    await product.expectNotice(PERMISSION_WARNING);
    await product.expectNotice(LOOP_CONTROL_WARNING);
    await product.send('Describe the emitter.');
    await product.waitIdle();
    await product.expectReply('The emitter writes files.');

    const requests = model.requests('main');
    expect(requests, '配置报错后仍可对话，重启未额外请求模型').toHaveLength(2);
    expect(requests[1]?.texts('assistant'), '配置报错并重启后模型仍收到之前的回复').toContain('The parser reads tokens.');
    expect(requests[1]?.userTextsSinceReply.at(-1), '配置报错后新问题仍原样发给模型').toBe('Describe the emitter.');
  },
);
