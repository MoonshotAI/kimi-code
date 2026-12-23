import { say } from '@moonshot-ai/testkit/model';
import { useKimiServices } from '@moonshot-ai/testkit/vitest';
import { describe, expect, it } from 'vitest';

import { eventually, KEY, openConversation } from './command-terminal';

useKimiServices();

describe('/undo in a conversation', () => {
  it('forgets the picked prompt and everything after it, and puts the prompt back in the input box', async () => {
    const { terminal, model } = await openConversation([
      say('Answer one.'),
      say('Answer two.'),
      say('Answer three.'),
      say('Answer four.'),
    ]);
    await terminal.ask('Question one', 'Answer one.');
    await terminal.ask('Question two', 'Answer two.');
    await terminal.ask('Question three', 'Answer three.');

    terminal.enter('/undo');
    await terminal.answer('Question three', KEY.up, KEY.enter);
    await eventually(() => { expect(terminal.state.editor.getText()).toBe('Question two'); });

    expect(terminal.screen()).toContain('Answer one.');
    expect(terminal.screen()).not.toMatch(/Question two|Answer two|Question three|Answer three/);
    await terminal.ask('Question four', 'Answer four.');
    expect(model.requests('main').at(-1)?.texts('user').join('\n')).toMatch(/Question one[\s\S]*Question four/);
    expect(model.requests('main').at(-1)?.rawBody).not.toMatch(/Question two|Answer two|Question three|Answer three/);
    model.verify();
  });

  it('stops at the last compaction', async () => {
    const { terminal, model } = await openConversation([say('Answer one.'), say('Answer two.')]);
    model.lane('compaction').script(say('A summary of the first question.'));
    await terminal.ask('Question one', 'Answer one.');
    terminal.enter('/compact');
    await terminal.shows('Compaction complete');
    await eventually(() => { expect(terminal.state.appState.isCompacting).toBe(false); });

    terminal.enter('/undo');
    await terminal.shows('Nothing to undo after the last compaction.');
    await terminal.ask('Question two', 'Answer two.');
    terminal.enter('/undo 2');
    await terminal.shows('Cannot undo 2 prompts; only 1 prompt can be undone in the active context after the last compaction.');
    terminal.enter('/undo 1');
    await eventually(() => { expect(terminal.screen()).not.toContain('Question two'); });
    expect(terminal.screen()).toContain('Question one');
    model.verify();
  });

  it('takes back a skill prompt together with the instructions of the skill', async () => {
    const { terminal, model } = await openConversation([say('Hello.'), say('Reviewed.'), say('Bye.')], {
      'skills/review/SKILL.md': '---\nname: review\ndescription: Reviews a change\n---\n\nLook for missing tests.\n',
    });
    await terminal.ask('Hi', 'Hello.');
    await terminal.ask('/skill:review the login page', 'Reviewed.');
    expect(model.requests('main').at(-1)?.rawBody).toContain('Look for missing tests.');

    terminal.enter('/undo');
    await terminal.answer('/skill:review the login page', KEY.enter);
    await eventually(() => { expect(terminal.state.editor.getText()).toBe('/skill:review the login page'); });

    await terminal.ask('See you', 'Bye.');
    expect(model.requests('main').at(-1)?.rawBody).not.toContain('Look for missing tests.');
    model.verify();
  });

  it('has nothing to undo before the first prompt, and changes nothing when Esc leaves the list', async () => {
    const { terminal } = await openConversation([say('Hello.')]);
    terminal.enter('/undo');
    await terminal.shows('Nothing to undo.');
    await terminal.ask('Hi', 'Hello.');

    terminal.enter('/undo');
    await terminal.answer('Hi', KEY.escape);

    expect(terminal.dialog()).toBe('');
    expect(terminal.state.editor.getText()).toBe('');
    expect(terminal.screen()).toContain('Hello.');
  });
});
