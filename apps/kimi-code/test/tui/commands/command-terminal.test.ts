import { say } from '@moonshot-ai/testkit/model';
import { useKimiServices } from '@moonshot-ai/testkit/vitest';
import { expect, it } from 'vitest';

import { openConversation } from './command-terminal';

useKimiServices();

it('does not accept a reply found only in the question', async () => {
  const { terminal } = await openConversation([say('A different answer.')]);
  await expect(terminal.ask('Repeat cobalt', 'cobalt')).rejects.toThrow(/A different answer/);
});

it('checks the current answer even when the previous one matched', async () => {
  const { terminal } = await openConversation([say('Blue.'), say('Blue.'), say('Green.')]);
  await terminal.ask('What color?', 'Blue.');
  await terminal.ask('Repeat Blue.', 'Blue.');
  await expect(terminal.ask('What color now?', 'Blue.')).rejects.toThrow(/Green/);
});
