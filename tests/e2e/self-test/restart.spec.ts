import { agent, bash, cutShort, held, read, reply, say } from '@moonshot-ai/testkit/model';

import { editSavedSession, expect, selfTest, selfTestCase, type ScenarioBody } from '../support/scenario';

const COMMAND = 'echo $((40 + 2))';

const holdsReply = (record: string, reply: string): boolean => record.includes('"content.part"') && record.includes(JSON.stringify(reply));

function editorRetry(firstAnswer: 'kept' | 'lost') {
  return selfTestCase({ onlyOn: ['acp'], reason: 'Only the editor keeps streamed text from an attempt until it reloads the conversation.' }, async ({ product, model, workspace }) => {
    await workspace.write('notes.txt', 'Launch on Friday.\n');
    model.script(read('notes.txt'), say('Done.'), cutShort(reply(say('Done.'))), say('Finished the second task.'));
    await product.send('Read the notes.');
    await product.waitIdle();
    await product.expectReply('Done.');
    await product.send('Start the second task.');
    await product.waitIdle();
    await product.expectReply('Finished the second task.');
    expect(model.requests('main')).toHaveLength(4);

    if (firstAnswer === 'lost') {
      await editSavedSession(workspace, 2, (record) => (holdsReply(record, 'Done.') ? [] : [record]));
      await expect(product.restart()).rejects.toThrow('the user saw the reply "Done." before closing');
    } else {
      await product.restart();
      await product.expectTranscript('Done.');
    }
    await product.expectReply('Finished the second task.');
  });
}

const losesRead: ScenarioBody<'tui' | 'web' | 'desktop' | 'acp'> = async ({ product, model, workspace }) => {
  await workspace.write('launch.txt', 'Launch on Friday.\n');
  model.script(read('launch.txt'), say('The launch is on Friday.'));
  await product.send('When is the launch?');
  await product.waitIdle();
  await editSavedSession(workspace, 1, (record) => (record.includes('"type":"tool.call"') || record.includes('"type":"tool.result"') ? [] : [record]));
  await expect(product.restart()).rejects.toThrow('the user saw the tools');
  await product.expectReply('The launch is on Friday.');
};

selfTest('restart', {
  positive: {
    'keeps the cancelled editor prompt that reached the model and drops the one stopped in its hook': {
      onlyOn: ['acp'],
      reason: 'The editor keeps its own copy of the prompt while a hook is running.',
      config: { hooks: [{ event: 'UserPromptSubmit', command: `node -e "const fs=require('fs');const open=()=>fs.existsSync('gate');const w=fs.watch('.',()=>{if(open())w.close()});if(open())w.close()"` }] },
      run: async ({ product, model, workspace }) => {
        model.script(held('busy', say('Never sent.')), say('Listed.'));
        await product.send('Discard this.');
        await product.stop();
        await workspace.write('gate', 'open\n');
        await product.waitIdle();
        expect(model.requests('main')).toHaveLength(0);
        await product.send('Keep this.');
        await model.hold('busy').reached();
        await product.stop();
        await product.waitIdle();
        model.hold('busy').release();
        await product.send('List the files.');
        await product.waitIdle();
        await product.restart();
        await product.expectTranscript('Discard this.', 0);
        await product.expectTranscript('Keep this.');
        await product.expectReply('Listed.');
      },
    },
    'keeps the skill invoked from the editor but not its local task list': selfTestCase({
      onlyOn: ['acp'],
      reason: 'An editor sends both skill invocations and local commands as slash-prefixed prompts.',
      workspace: { '.kimi-code/skills/release-notes/SKILL.md': '---\nname: release-notes\ndescription: Write release notes.\n---\n\nList every change as one bullet.\n' },
    }, async ({ product, model }) => {
      model.script(say('Ready.'), say('Changed the fixture.'));
      await product.send('Write the notes.');
      await product.waitIdle();
      await product.useSkill('release-notes', 'major');
      await product.waitIdle();
      await product.expectReply('Changed the fixture.');
      await product.listEditorTasks([]);
      await product.restart();
      await product.expectTranscript('/skill:release-notes major');
      await product.expectTranscript('/tasks', 0);
      await product.expectReply('Changed the fixture.');
    }),
    'keeps an earlier answer identical to a discarded draft in the editor': editorRetry('kept'),
    'reopens the same conversation and keeps it going': {
      run: async ({ product, model }) => {
        model.script(say(['The first ', 'answer.']), say('The second answer.'));
        await product.send('Ask the first question.');
        await product.waitIdle();
        await product.restart();
        await product.expectTranscript('Ask the first question.');
        await product.expectTranscript('The first answer.');
        expect(model.requests('main')).toHaveLength(1);
        await product.send('Ask the second question.');
        await product.waitIdle();
        await product.expectReply('The second answer.');
        expect(model.requests('main')[1]?.texts('user')).toContain('Ask the first question.');
      },
    },
    'lets the latest-turn checks read the last turn restored from before the restart': {
      run: async ({ product, model }) => {
        model.script(bash(COMMAND), say('It printed forty-two.'));
        await product.send('Print forty-two.');
        await product.approve();
        await product.waitIdle();
        await product.restart();
        await product.expectTool({ name: 'Bash', target: COMMAND, status: 'done', output: '42' });
        await product.expectReply('It printed forty-two.');
        await product.expectAbsent('It printed forty-three.');
      },
    },
    'reopens a product that has not had a turn yet': {
      run: async ({ product, model }) => {
        await product.restart();
        model.script(say('Hello after a quiet restart.'));
        await product.send('Say hello.');
        await product.waitIdle();
        await product.expectReply('Hello after a quiet restart.');
      },
    },
  },
  negative: {
    'rejects a missing Agent result when the editor still shows the call and answer': {
      onlyOn: ['acp'],
      reason: 'The editor reports a call without a result as failed on replay.',
      run: async ({ product, model, workspace }) => {
        model.script(agent({ prompt: 'Count the files.', description: 'Count files' }), say('Counted.'));
        model.lane('subagent').script(say('42 files'));
        await product.send('Count with a helper.');
        await product.waitIdle();
        await product.expectReply('Counted.');
        await editSavedSession(workspace, 1, (record) => record.includes('"type":"tool.result"') ? [] : [record]);
        await expect(product.restart()).rejects.toThrow('the user saw the tools');
        await product.expectReply('Counted.');
      },
    },
    'rejects the loss of a standalone agent card even when its final answer comes back': {
      onlyOn: ['web', 'desktop'],
      reason: 'The windows put agents in their own cards outside the activity summary.',
      run: async ({ product, model, workspace }) => {
        model.script(agent({ prompt: 'Count the files.', description: 'Count files' }), say('Counted.'));
        model.lane('subagent').script(say('42 files'));
        await product.send('Count with a helper.');
        await product.waitIdle();
        await product.expectReply('Counted.');
        await editSavedSession(workspace, 1, (record) => (record.includes('"type":"tool.call"') || record.includes('"type":"tool.result"') ? [] : [record]));
        await expect(product.restart()).rejects.toThrow('the user saw the tools');
        await product.expectReply('Counted.');
      },
    },
    'rejects the loss of an earlier answer identical to a discarded draft in the editor': editorRetry('lost'),
    'fails while a turn is running': {
      run: async ({ product, model }) => {
        model.script(held('busy', say('Finished after all.'), 1));
        await product.send('Take your time.');
        await model.hold('busy').reached();
        await expect(product.restart()).rejects.toThrow('needs an idle product');
        model.hold('busy').release();
        await product.waitIdle();
        await product.expectReply('Finished after all.');
      },
    },
    'does not take a reply of an earlier restored turn for the latest one': {
      run: async ({ product, model }) => {
        model.script(say('The earlier answer.'), say('The later answer.'));
        await product.send('Ask the earlier question.');
        await product.waitIdle();
        await product.send('Ask the later question.');
        await product.waitIdle();
        await product.restart();
        await expect(product.expectReply('The earlier answer.')).rejects.toThrow('The earlier answer.');
        await product.expectReply('The later answer.');
        await product.expectTranscript('The earlier answer.');
      },
    },
    'rejects a lost reply that filled several pages of the terminal': {
      onlyOn: ['tui'],
      reason: 'Only the terminal has to page up to reach the mark at the start of a long answer.',
      run: async ({ product, model, workspace }) => {
        const stops = Array.from({ length: 230 }, (_, index) => `Location ${index} on the tour with its own weather report.`);
        model.script(say(stops.join('\n\n')));
        await product.send('Tell me about the tour.');
        await product.waitIdle();
        await product.expectReply(stops.at(-1)!);
        await editSavedSession(workspace, 1, (record) => (record.includes('"content.part"') && record.includes('Location ') ? [] : [record]));
        await expect(product.restart()).rejects.toThrow('the user saw the reply');
        await product.expectTranscript('Tell me about the tour.');
      },
    },
    'fails when the last reply is gone after the restart': {
      run: async ({ product, model, workspace }) => {
        model.script(say('The earlier answer.'), say('The later answer.'));
        await product.send('Ask the earlier question.');
        await product.waitIdle();
        await product.send('Ask the later question.');
        await product.waitIdle();
        await editSavedSession(workspace, 2, (record) => (holdsReply(record, 'The later answer.') ? [] : [record]));
        await expect(product.restart()).rejects.toThrow('the user saw the reply "The later answer." before closing');
        await product.expectTranscript('The earlier answer.');
      },
    },
    'fails when an earlier reply comes back twice': {
      run: async ({ product, model, workspace }) => {
        model.script(say('The earlier answer.'), say('The later answer.'));
        await product.send('Ask the earlier question.');
        await product.waitIdle();
        await product.send('Ask the later question.');
        await product.waitIdle();
        const again = (record: string): string => record.replace(/"uuid":"[^"]+"/, '"uuid":"00000000-0000-4000-8000-000000000000"').replace(/"block":\d+/, '"block":9');
        await editSavedSession(workspace, 2, (record) => (holdsReply(record, 'The earlier answer.') ? [record, again(record)] : [record]));
        await expect(product.restart()).rejects.toThrow('the user saw the reply "The earlier answer." before closing');
        await product.expectReply('The later answer.');
      },
    },
    'fails when the restart loses the tools a turn used': { run: losesRead },
    'fails when a read outside an activity group is missing': {
      onlyOn: ['desktop', 'web'],
      reason: 'Without a thinking step, the window shows just the tool card and no group summary.',
      provider: { type: 'openai', capabilities: ['tool_use'] },
      run: losesRead,
    },
  },
});
