import { bash, held, read, reply, say, type FakeModel } from '@moonshot-ai/testkit/model';

import type { ScenarioContext, SecondTerminal } from './scenario';

export const TERMINAL_AND_WEB = {
  onlyOn: ['tui', 'web'],
  reason: 'kimi acp has no "Session in use" prompt; Desktop hides sessions kimi in a terminal creates until the user imports them.',
} as const;

const DOOR = { 'door.txt': 'Open\n' };

export const ON_WEB = { onlyOn: ['web'], reason: 'Desktop has its own case, because it imports the session before it opens it.', workspace: DOOR } as const;

export const ON_DESKTOP = { onlyOn: ['desktop'], reason: 'Web has its own case, because it opens the session without an import.', workspace: DOOR } as const;

const STOPPED_BY_TAKEOVER = 'Reason: session takeover';

export function answerStoppedTaskReports(model: FakeModel): void {
  model.route('report of a task a takeover stopped', (request) => request.userTextsSinceReply.at(-1)?.includes(STOPPED_BY_TAKEOVER) === true).unscripted({ reply: say('That command was stopped.') });
}

export async function busyTerminal({ product, model, secondTerminal, idleSessionsReleased }: ScenarioContext<'desktop' | 'tui' | 'web'>): Promise<SecondTerminal> {
  model.script(say('Ready.'), held('busy', say('Done over there.')));
  const terminal = await secondTerminal();
  await terminal.send('Get ready.');
  await terminal.waitIdle();
  await idleSessionsReleased();
  await product.restart();
  await product.expectTranscript('Ready.');
  await idleSessionsReleased();
  await terminal.send('Keep working.');
  await model.hold('busy').reached();
  return terminal;
}

export function webTakenOver(context: ScenarioContext<'web'>): Promise<SecondTerminal> {
  return windowTakenOver(context, 'Kimi Code Web', async () => {
    await context.product.resize('tall');
    await context.product.restart();
  });
}

export function desktopTakenOver(context: ScenarioContext<'desktop'>): Promise<SecondTerminal> {
  return windowTakenOver(context, 'Kimi Code Desktop', () => context.product.importCliSession('Get ready.'));
}

async function windowTakenOver(
  { product, model, secondTerminal, idleSessionsReleased }: Pick<ScenarioContext<'web'>, 'model' | 'secondTerminal' | 'idleSessionsReleased'> & {
    readonly product: Pick<ScenarioContext<'web'>['product'], 'approve' | 'expectTranscript' | 'newSession' | 'openSession' | 'send' | 'waitIdle'>;
  },
  window: string,
  openInWindow: () => Promise<void>,
): Promise<SecondTerminal> {
  answerStoppedTaskReports(model);
  model.script(
    say('Ready.'),
    bash({ command: 'while true; do sleep 0.1; done', description: 'keep the door open', run_in_background: true }),
    say('The door is open.'),
    say('Something else.'),
    reply(say('Coming in.'), read({ path: 'door.txt' })),
    held('terminal', say('Mine now.')),
  );
  const terminal = await secondTerminal();
  await terminal.send('Get ready.');
  await terminal.waitIdle();
  await idleSessionsReleased();
  await openInWindow();
  await product.expectTranscript('Ready.');
  await product.send('Keep the door open.');
  await product.approve();
  await product.waitIdle();
  await product.newSession();
  await product.send('Talk about something else.');
  await product.waitIdle();
  await terminal.sendWhileInUse('Let me in.', window);
  await terminal.retryStillInUse();
  await terminal.takeOver({ stopsTasks: ['keep the door open'] });
  await model.hold('terminal').reached();
  await product.openSession('Get ready.');
  return terminal;
}
