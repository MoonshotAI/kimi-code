import { held, say } from '@moonshot-ai/testkit/model';

import type { ScenarioContext, SecondTerminal } from './scenario';

export async function occupyImportedSession({ product, model, secondTerminal, idleSessionsReleased }: ScenarioContext<'desktop'>, title: string, next: string, result: string, confirmation?: string): Promise<SecondTerminal> {
  model.script(say('Ready for dispatch.'), say('Notes saved.'), held('route', say(result)), ...(confirmation ? [say(confirmation)] : []));
  const terminal = await secondTerminal();
  await terminal.send(title);
  await terminal.waitIdle();
  await terminal.newSession();
  await product.importCliSession(title);
  await product.expectTranscript('Ready for dispatch.');
  await product.newSession();
  await product.send('File a separate note.');
  await product.waitIdle();
  await product.restart();
  await product.expectReply('Notes saved.');
  await product.openSession(title);
  await idleSessionsReleased();
  await terminal.openSession(title);
  await terminal.send(next);
  await model.hold('route').reached();
  return terminal;
}
