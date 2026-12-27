import { held, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { useKimiServices } from '@moonshot-ai/testkit/vitest';
import { describe, expect, it } from 'vitest';

import { eventually, KEY, openConversation, type CommandTerminal } from './command-terminal';

useKimiServices();

async function run(terminal: CommandTerminal, command: string, output: string): Promise<void> {
  terminal.state.appState.inputMode = 'bash';
  terminal.enter(command);
  await terminal.shows(`$ ${command}`, output);
  await eventually(() => { expect(terminal.state.appState.streamingPhase).toBe('idle'); });
}

async function steerTogether(terminal: CommandTerminal, model: FakeModel, prompt: string, messages: readonly string[], reply: string): Promise<void> {
  terminal.enter(prompt);
  await model.hold('working').reached();
  for (const message of messages) terminal.enter(message);
  terminal.press(KEY.ctrlS);
  await terminal.shows(...messages);
  model.hold('working').release();
  await terminal.shows(reply);
  await eventually(() => { expect(terminal.state.appState.streamingPhase).toBe('idle'); });
}

function promptsSent(model: FakeModel): string {
  return model.requests('main').at(-1)?.texts('user').join('\n') ?? '';
}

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

  it('forgets only the picked prompt and what follows when a ! command ran after it', async () => {
    const { terminal, model } = await openConversation([say('Answer one.'), say('Answer two.'), say('Answer three.')]);
    await terminal.ask('Question one', 'Answer one.');
    await terminal.ask('Question two', 'Answer two.');
    await run(terminal, 'echo from-the-shell', 'from-the-shell');

    terminal.enter('/undo');
    await eventually(() => { expect(terminal.dialog()).toContain('Question two'); });
    expect(terminal.dialog(), 'a ! command is not a prompt to undo').not.toContain('echo from-the-shell');
    await terminal.answer('Question two', KEY.enter);
    await eventually(() => { expect(terminal.state.editor.getText()).toBe('Question two'); });

    expect(terminal.screen()).toContain('Answer one.');
    expect(terminal.screen()).not.toMatch(/Question two|Answer two|from-the-shell/);
    await terminal.ask('Question three', 'Answer three.');
    expect(promptsSent(model)).toMatch(/Question one[\s\S]*Question three/);
    expect(model.requests('main').at(-1)?.rawBody).not.toMatch(/Question two|Answer two|from-the-shell/);
    model.verify();
  });

  it('keeps a ! command that ran before the picked prompt', async () => {
    const { terminal, model } = await openConversation([say('Answer one.'), say('Answer two.'), say('Answer three.')]);
    await terminal.ask('Question one', 'Answer one.');
    await run(terminal, 'echo from-the-shell', 'from-the-shell');
    await terminal.ask('Question two', 'Answer two.');

    terminal.enter('/undo 1');
    await eventually(() => { expect(terminal.screen()).not.toContain('Question two'); });

    expect(terminal.screen()).toContain('$ echo from-the-shell');
    await terminal.ask('Question three', 'Answer three.');
    expect(promptsSent(model)).toMatch(/Question one[\s\S]*from-the-shell[\s\S]*Question three/);
    model.verify();
  });

  it('takes back messages steered together as the one prompt the model got', async () => {
    const { terminal, model } = await openConversation([
      say('Answer one.'),
      held('working', say(['Working ', 'on it.']), 1),
      say('Took both.'),
      say('Answer three.'),
    ]);
    await terminal.ask('Question one', 'Answer one.');
    await steerTogether(terminal, model, 'Question two', ['First extra', 'Second extra'], 'Took both.');

    terminal.enter('/undo');
    await terminal.answer('First extra Second extra', KEY.enter);
    await eventually(() => { expect(terminal.state.editor.getText()).toBe('First extra\n\nSecond extra'); });

    expect(terminal.screen()).toContain('Question two');
    expect(terminal.screen()).not.toMatch(/First extra|Second extra|Took both/);
    await terminal.ask('Question three', 'Answer three.');
    expect(promptsSent(model)).toMatch(/Question one[\s\S]*Question two[\s\S]*Question three/);
    expect(promptsSent(model)).not.toMatch(/First extra|Second extra/);
    model.verify();
  });

  it('keeps the earlier prompts when the one before the steered messages is picked', async () => {
    const { terminal, model } = await openConversation([
      say('Answer one.'),
      held('working', say(['Working ', 'on it.']), 1),
      say('Took both.'),
      say('Answer three.'),
    ]);
    await terminal.ask('Question one', 'Answer one.');
    await steerTogether(terminal, model, 'Question two', ['First extra', 'Second extra'], 'Took both.');

    terminal.enter('/undo');
    await terminal.answer('First extra Second extra', KEY.up, KEY.enter);
    await eventually(() => { expect(terminal.state.editor.getText()).toBe('Question two'); });

    expect(terminal.screen()).toContain('Answer one.');
    expect(terminal.screen()).not.toMatch(/Question two|First extra|Second extra/);
    await terminal.ask('Question three', 'Answer three.');
    expect(promptsSent(model)).toMatch(/Question one[\s\S]*Question three/);
    expect(promptsSent(model)).not.toMatch(/Question two|First extra|Second extra/);
    model.verify();
  });

  it('offers the same prompts after the conversation is reopened, and forgets only the picked one', async () => {
    const { terminal, model } = await openConversation([say('Answer one.'), say('Answer two.'), say('Answer three.')]);
    await terminal.ask('Question one', 'Answer one.');
    await terminal.ask('Question two', 'Answer two.');
    await run(terminal, 'echo from-the-shell', 'from-the-shell');

    const reopened = await terminal.reopen();
    await reopened.shows('Answer two.', '$ echo from-the-shell');
    reopened.enter('/undo');
    await eventually(() => { expect(reopened.dialog()).toContain('Question two'); });
    expect(reopened.dialog()).not.toContain('echo from-the-shell');
    await reopened.answer('Question two', KEY.enter);
    await eventually(() => { expect(reopened.state.editor.getText()).toBe('Question two'); });

    expect(reopened.screen()).toContain('Answer one.');
    expect(reopened.screen()).not.toMatch(/Question two|Answer two|from-the-shell/);
    await reopened.ask('Question three', 'Answer three.');
    expect(promptsSent(model)).toMatch(/Question one[\s\S]*Question three/);
    expect(model.requests('main').at(-1)?.rawBody).not.toMatch(/Question two|Answer two|from-the-shell/);
    model.verify();
  });

  it('does not offer the turns a goal started on its own when the conversation is reopened after a compaction', async () => {
    const { terminal, model } = await openConversation([
      say('Answer one.'),
      say('Step one.'),
      held('second step', say(['Step ', 'two.']), 1),
      say('Answer two.'),
    ]);
    model.lane('compaction').script(say('A summary of the first question.'));
    await terminal.ask('Question one', 'Answer one.');
    terminal.enter('/compact');
    await terminal.shows('Compaction complete');
    await eventually(() => { expect(terminal.state.appState.isCompacting).toBe(false); });
    terminal.enter('/goal Write the notes');
    await terminal.answer('Start a goal', KEY.enter);
    await model.hold('second step').reached();
    terminal.press(KEY.escape);
    await eventually(() => { expect(terminal.state.appState.streamingPhase).toBe('idle'); });
    model.hold('second step').release();

    const reopened = await terminal.reopen();
    reopened.enter('/undo');
    await eventually(() => { expect(reopened.dialog()).toContain('Write the notes'); });
    expect(reopened.dialog()).not.toContain('User message');
    await reopened.answer('Write the notes', KEY.enter);
    await eventually(() => { expect(reopened.state.editor.getText()).toBe('Write the notes'); });

    expect(reopened.screen()).not.toMatch(/Step one|Step two/);
    await reopened.ask('Question two', 'Answer two.');
    expect(model.requests('main').at(-1)?.texts('user')).not.toContain('Write the notes');
    expect(model.requests('main').at(-1)?.texts('assistant')).toEqual([]);
    model.verify();
  });
});
