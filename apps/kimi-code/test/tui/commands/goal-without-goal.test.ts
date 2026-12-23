import { say } from '@moonshot-ai/testkit/model';
import { useKimiServices } from '@moonshot-ai/testkit/vitest';
import { describe, expect, it } from 'vitest';

import { openConversation } from './command-terminal';

useKimiServices();

describe('/goal when there is no goal', () => {
  it.each([
    { command: '/goal pause', message: 'No goal to pause.' },
    { command: '/goal resume', message: 'No goal to resume.' },
    { command: '/goal cancel', message: 'No goal to cancel.' },
  ])('answers $command with a plain sentence', async ({ command, message }) => {
    const { terminal, model } = await openConversation([say('Hello.')]);
    await terminal.ask('Hi', 'Hello.');

    terminal.enter(command);
    await terminal.shows(message);

    expect(terminal.screen()).not.toMatch(/error|goal\.not_found/i);
    model.verify();
  });
});
