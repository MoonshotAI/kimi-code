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

scenario(
  'undoes a hook-blocked prompt without reporting busy and completes when the prompt is submitted again',
  {
    except: {
      acp: 'ACP has no undo action',
      tui: 'The TUI driver turnOver() only recognizes Worked for, Interrupted by user, or Error: [ status lines, which a hook-blocked prompt does not emit',
    },
    workspace: { 'app.log': 'ready\n' },
    config: { hooks: [{ event: 'UserPromptSubmit', command: `node -e ${JSON.stringify(BLOCK_ONCE_HOOK)}` }] },
  },
  async ({ product, model, workspace }) => {
    model.script(say('Gate check passed.'));

    await product.send('Check the release gate.');
    await product.waitIdle();
    expect(model.requests('main'), '提示被 hook 拦截时没有请求模型').toHaveLength(0);

    await product.undo();
    await product.expectComposer('Check the release gate.');
    await product.submit('Check the release gate.');
    await product.waitIdle();
    await product.expectReply('Gate check passed.');

    const requests = model.requests('main');
    expect(requests, '撤销后重发成功，主通道只请求一次').toHaveLength(1);
    expect(requests[0]?.userTextsSinceReply, '撤销后重发的提示只交给模型一次').toEqual(['Check the release gate.']);
    await workspace.expectFile('blocked-once', '1');
    await workspace.expectFile('app.log', 'ready\n');
  },
);
