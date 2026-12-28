import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const BLOCK_REASON = 'Hook reminder: check the gate twice.';
const BLOCK_PAYLOAD = JSON.stringify({
  message: BLOCK_REASON,
  hookSpecificOutput: { hookEventName: 'UserPromptSubmit', permissionDecision: 'deny', permissionDecisionReason: BLOCK_REASON },
});
const BLOCK_ONCE_HOOK = [
  "const fs=require('fs');",
  "const input=JSON.parse(fs.readFileSync(0,'utf8'));",
  "const parts=Array.isArray(input.prompt)?input.prompt:[];",
  "const text=parts.map((part)=>part&&part.text||'').join('');",
  "if(text.includes('Check the release gate.')&&!fs.existsSync('blocked-once')){",
  "fs.writeFileSync('blocked-once','1');",
  `console.log(${JSON.stringify(BLOCK_PAYLOAD)});`,
  '}',
].join('');
const NO_BLOCKED_USER_MESSAGE = 'Blocked prompts render without a user message until the interaction commit lands, so send() cannot see the prompt arrive and undo() cannot pick it';

scenario(
  'undoes a hook-blocked prompt without touching the turn before it and completes when the prompt is submitted again',
  {
    except: {
      acp: '/undo over ACP cannot put the text of a message back into the input box',
      tui: `${NO_BLOCKED_USER_MESSAGE}; turnOver() also does not recognize a hook-blocked turn`,
      desktop: NO_BLOCKED_USER_MESSAGE,
      web: NO_BLOCKED_USER_MESSAGE,
    },
    workspace: { 'app.log': 'ready\n' },
    config: { hooks: [{ event: 'UserPromptSubmit', command: `node -e ${JSON.stringify(BLOCK_ONCE_HOOK)}` }] },
  },
  async ({ product, model, workspace }) => {
    model.script(say('The gate is open.'));
    model.script(say('Gate check passed.'));

    await product.send('Open the gate.');
    await product.waitIdle();
    await product.expectReply('The gate is open.');

    await product.send('Check the release gate.');
    await product.waitIdle();
    await product.expectError(BLOCK_REASON);
    expect(model.requests('main'), '提示被 hook 拦截时没有请求模型').toHaveLength(1);

    await product.undo();
    await product.expectComposer('Check the release gate.');
    await product.submit('Check the release gate.');
    await product.waitIdle();
    await product.expectReply('Gate check passed.');

    const requests = model.requests('main');
    expect(requests, '撤销后重发成功，主通道只多请求一次').toHaveLength(2);
    expect(requests[1]?.userTextsSinceReply, '撤销后重发的提示只交给模型一次').toEqual(['Check the release gate.']);
    const resent = JSON.stringify(requests[1]?.view.messages);
    expect(resent, '撤销被拦提示不会删掉它之前的真实回合').toContain('Open the gate.');
    expect(resent, '之前真实回合的回复仍在历史里').toContain('The gate is open.');
    expect(resent, '拦截原因不进入重发的请求').not.toContain(BLOCK_REASON);
    await workspace.expectFile('blocked-once', '1');
    await workspace.expectFile('app.log', 'ready\n');
  },
);
