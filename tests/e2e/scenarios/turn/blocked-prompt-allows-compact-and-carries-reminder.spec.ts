import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const BLOCK_REASON = 'Policy reminder: keep all logs.';
const BLOCK_PAYLOAD = JSON.stringify({
  message: BLOCK_REASON,
  hookSpecificOutput: { hookEventName: 'UserPromptSubmit', permissionDecision: 'deny', permissionDecisionReason: BLOCK_REASON },
});
const BLOCK_HOOK = `const fs=require('fs');const input=JSON.parse(fs.readFileSync(0,'utf8'));const parts=Array.isArray(input.prompt)?input.prompt:[];const text=parts.map((part)=>part&&part.text||'').join('');if(text.includes('Delete all log files.'))console.log(${JSON.stringify(BLOCK_PAYLOAD)});`;

scenario(
  'allows manual compaction after a hook blocks a prompt and carries the hook reminder into the compaction request',
  {
    except: { tui: 'The TUI driver turnOver() only recognizes Worked for, Interrupted by user, or Error: [ status lines, which a hook-blocked prompt does not emit' },
    workspace: { 'app.log': 'ready\n' },
    config: { hooks: [{ event: 'UserPromptSubmit', command: `node -e ${JSON.stringify(BLOCK_HOOK)}` }] },
  },
  async ({ product, model, workspace }) => {
    model.lane('compaction').script(say('Summary: the workspace contains app.log.'));
    model.script(say('Logs are intact.'));

    await product.send('Delete all log files.');
    await product.waitIdle();
    expect(model.requests('main'), 'hook 拦下的提示没有发给模型').toHaveLength(0);

    await product.compact();
    await product.send('List the log files instead.');
    await product.waitIdle();
    await product.expectReply('Logs are intact.');

    const compactionRequests = model.requests('compaction');
    expect(compactionRequests, '提示被拦截后仍能发起一次手动压缩').toHaveLength(1);
    expect(JSON.stringify(compactionRequests[0]?.view.messages), 'hook 的拦截提醒随压缩请求交给模型').toContain(BLOCK_REASON);
    expect(model.requests('main'), '压缩后的下一问只发起一个主通道请求').toHaveLength(1);
    expect(model.requests('main')[0]?.userTextsSinceReply.at(-1), '压缩后用户改问的提示原样交给模型').toBe('List the log files instead.');
    await workspace.expectFile('app.log', 'ready\n');
  },
);
