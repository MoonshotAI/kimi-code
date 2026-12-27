import { stripVTControlCharacters } from 'node:util';

import { call, say } from '@moonshot-ai/testkit/model';
import { useKimiServices } from '@moonshot-ai/testkit/vitest';
import { describe, expect, it } from 'vitest';

import { openConversation, writeFiles, type CommandTerminal } from './commands/command-terminal';

useKimiServices();

const CTRL_O = '\u000F';
const LONG_FILE = `${Array.from({ length: 12 }, (_, line) => `line ${String(line + 1)}`).join('\n')}\n`;

function footer(terminal: CommandTerminal): string {
  return stripVTControlCharacters(terminal.state.footer.render(160)[0] ?? '');
}

async function afterReading(file: string, text: string, later: readonly string[] = []) {
  const { terminal } = await openConversation([call('Read', { path: file }), say('read it'), ...later.map((reply) => say(reply))]);
  await writeFiles(terminal.home.workspace, { [file]: text });
  expect(footer(terminal)).not.toContain('ctrl+o');
  await terminal.ask('read the notes', 'read it');
  return terminal;
}

describe('footer hint for hidden tool output', () => {
  it('offers expand while a card hides output and collapse once ctrl+o showed it', async () => {
    const terminal = await afterReading('notes.txt', LONG_FILE);
    expect(terminal.screen()).not.toContain('line 7');
    expect(footer(terminal)).toContain('ctrl+o expand');

    terminal.press(CTRL_O);
    expect(terminal.screen()).toContain('line 7');
    expect(footer(terminal)).toContain('ctrl+o collapse');

    terminal.press(CTRL_O);
    expect(terminal.screen()).not.toContain('line 7');
    expect(footer(terminal)).toContain('ctrl+o expand');
  });

  it('keeps the collapse hint for an expanded card after several later turns', async () => {
    const later = ['reply 1', 'reply 2', 'reply 3', 'reply 4'];
    const terminal = await afterReading('notes.txt', LONG_FILE, later);
    terminal.press(CTRL_O);
    expect(footer(terminal)).toContain('ctrl+o collapse');

    for (const [index, reply] of later.entries()) await terminal.ask(`next question ${index + 1}`, reply);
    expect(footer(terminal)).toContain('ctrl+o collapse');

    terminal.press(CTRL_O);
    expect(footer(terminal)).not.toContain('ctrl+o');
  });

  it('stays silent when no tool ran', async () => {
    const { terminal } = await openConversation([say('nothing to run')]);
    await terminal.ask('hello', 'nothing to run');
    expect(footer(terminal)).not.toContain('ctrl+o');
  });
});
