import { existsSync } from 'node:fs';

import { until } from '@moonshot-ai/testkit/fixtures';
import { bash, held, read, reply, say } from '@moonshot-ai/testkit/model';

import type { ScenarioContext, SecondTerminal } from './scenario';

export const TERMINAL_AND_WEB = {
  onlyOn: ['tui', 'web'],
  reason: 'kimi acp reports the occupied error to the editor without a prompt; Desktop hides the composer as soon as the terminal takes the lock and is covered by takeOverHere.',
} as const;

export const WEB_WITH_HELD_MESSAGES = {
  serverMessagesCanBeHeld: true,
  onlyOn: ['web'],
  reason: 'Holding server push frames lets the page press Send after the terminal took the lock, before the page learns it is read-only.',
} as const;

const DOOR = { 'door.txt': 'Open\n' };

export const ON_WEB = { onlyOn: ['web'], reason: 'Desktop has its own case, because it imports the session before it opens it.', workspace: DOOR } as const;

export const ON_DESKTOP = { onlyOn: ['desktop'], reason: 'Web has its own case, because it opens the session without an import.', workspace: DOOR } as const;

const WAIT_FOR_GATE = "const fs=require('fs');if(fs.existsSync('slow')){fs.writeFileSync('closing','');const open=()=>fs.existsSync('gate');const watcher=fs.watch('.',()=>{if(open())watcher.close()});if(open())watcher.close()}";

export const HELD_CLOSE = { hooks: [{ event: 'SessionEnd', command: `node -e "${WAIT_FOR_GATE}"`, timeout: 30 }] };

export async function holdNextClose(workspace: ScenarioContext<'web'>['workspace']): Promise<{ reached(): Promise<void>; release(): Promise<void> }> {
  await workspace.write('slow', '');
  return {
    reached: async () => {
      await until('a client to start closing its copy of the session', () => existsSync(workspace.path('closing')) || undefined);
      await workspace.expectFile('closing', '');
    },
    release: async () => {
      await workspace.write('gate', '');
      await workspace.expectFile('slow', '');
      await workspace.expectFile('gate', '');
    },
  };
}

export async function busyTerminal(
  { product, model, secondTerminal, idleSessionsReleased }: Pick<ScenarioContext<'web'>, 'model' | 'secondTerminal' | 'idleSessionsReleased'> & {
    readonly product: Pick<ScenarioContext<'web'>['product'], 'restart' | 'expectTranscript'>;
  },
  beforeOccupied?: () => Promise<void>,
): Promise<SecondTerminal> {
  model.script(say('Ready.'), held('busy', say('Done over there.')));
  const terminal = await secondTerminal();
  await terminal.send('Get ready.');
  await terminal.waitIdle();
  await idleSessionsReleased();
  await product.restart();
  await product.expectTranscript('Ready.');
  await idleSessionsReleased();
  await beforeOccupied?.();
  await terminal.send('Keep working.');
  await model.hold('busy').reached();
  return terminal;
}

export async function webSessionInUse(context: ScenarioContext<'web'>): Promise<SecondTerminal> {
  return windowSessionInUse(context, async () => {
    await context.product.restart();
    await context.product.expectTranscript('Ready.');
    await context.product.newSession();
  });
}

export async function desktopSessionInUse(context: ScenarioContext<'desktop'>): Promise<SecondTerminal> {
  return windowSessionInUse(context, async () => {
    await context.product.importCliSession('Get ready.');
    await context.product.newSession();
  });
}

async function windowSessionInUse(
  { product, model, secondTerminal, idleSessionsReleased }: Pick<ScenarioContext<'web'>, 'model' | 'secondTerminal' | 'idleSessionsReleased'> & {
    readonly product: Pick<ScenarioContext<'web'>['product'], 'expectTranscript' | 'newSession' | 'openSession'>;
  },
  parkWindowElsewhere: () => Promise<void>,
): Promise<SecondTerminal> {
  model.script(say('Ready.'), held('in-use', say('Still working.')));
  const terminal = await secondTerminal();
  await terminal.send('Get ready.');
  await terminal.waitIdle();
  await idleSessionsReleased();
  await parkWindowElsewhere();
  await idleSessionsReleased();
  await terminal.send('Keep working.');
  await model.hold('in-use').reached();
  await product.openSession('Get ready.');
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
    readonly product: Pick<ScenarioContext<'web'>['product'], 'approve' | 'expectTranscript' | 'send' | 'waitIdle'>;
  },
  window: string,
  openInWindow: () => Promise<void>,
): Promise<SecondTerminal> {
  model.script(
    say('Ready.'),
    bash({ command: 'while true; do sleep 0.1; done', description: 'keep the door open', run_in_background: true }),
    say('The door is open.'),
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
  await terminal.sendWhileInUse('Let me in.', window);
  await terminal.takeOver();
  await model.hold('terminal').reached();
  return terminal;
}
