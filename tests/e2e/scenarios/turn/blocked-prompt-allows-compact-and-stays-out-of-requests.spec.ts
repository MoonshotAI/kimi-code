import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const BLOCK_REASON = 'Policy reminder: keep all logs.';
const BLOCK_PAYLOAD = JSON.stringify({
  message: BLOCK_REASON,
  hookSpecificOutput: { hookEventName: 'UserPromptSubmit', permissionDecision: 'deny', permissionDecisionReason: BLOCK_REASON },
});
const BLOCK_HOOK = `const fs=require('fs');const input=JSON.parse(fs.readFileSync(0,'utf8'));const parts=Array.isArray(input.prompt)?input.prompt:[];const text=parts.map((part)=>part&&part.text||'').join('');if(text.includes('Delete all log files.'))console.log(${JSON.stringify(BLOCK_PAYLOAD)});`;

scenario(
  'allows manual compaction after a hook blocks a prompt and keeps the blocked prompt and its reason out of later requests',
  {
    except: {
      tui: 'Blocked prompts render without a user message until the interaction commit lands, so send() cannot see the prompt arrive; turnOver() also does not recognize a hook-blocked turn',
      desktop: 'Blocked prompts render without a user message until the interaction commit lands, so send() cannot see the prompt arrive',
      web: 'Blocked prompts render without a user message until the interaction commit lands, so send() cannot see the prompt arrive',
    },
    workspace: { 'app.log': 'ready\n' },
    config: { hooks: [{ event: 'UserPromptSubmit', command: `node -e ${JSON.stringify(BLOCK_HOOK)}` }] },
  },
  async ({ product, model, workspace }) => {
    model.script(say('The workspace holds app.log.'));
    model.lane('compaction').script(say('Summary: the workspace contains app.log.'));
    model.script(say('Logs are intact.'));

    await product.send('Which log files exist?');
    await product.waitIdle();
    await product.expectReply('The workspace holds app.log.');

    await product.send('Delete all log files.');
    await product.waitIdle();
    expect(model.requests('main'), 'hook 拦下的提示没有发给模型').toHaveLength(1);

    await product.compact();
    await product.send('List the log files instead.');
    await product.waitIdle();
    await product.expectReply('Logs are intact.');

    const compactionRequests = model.requests('compaction');
    expect(compactionRequests, '提示被拦截后仍能发起一次手动压缩').toHaveLength(1);
    const compacted = JSON.stringify(compactionRequests[0]?.view.messages);
    expect(compacted, '压缩请求带着拦截之前的正常对话').toContain('Which log files exist?');
    expect(compacted, '拦截原因不进入压缩请求').not.toContain(BLOCK_REASON);
    expect(compacted, '被拦的提示不进入压缩请求').not.toContain('Delete all log files.');

    const mainRequests = model.requests('main');
    expect(mainRequests, '压缩后的下一问只发起一个主通道请求').toHaveLength(2);
    const next = JSON.stringify(mainRequests[1]?.view.messages);
    expect(next, '拦截原因不进入下一问').not.toContain(BLOCK_REASON);
    expect(next, '被拦的提示不进入下一问').not.toContain('Delete all log files.');
    expect(mainRequests[1]?.userTextsSinceReply.at(-1), '压缩后用户改问的提示原样交给模型').toBe('List the log files instead.');
    await workspace.expectFile('app.log', 'ready\n');
  },
);
