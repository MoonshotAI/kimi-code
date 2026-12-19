import { createTestHome, kimiCliCommand, writeKimiConfig, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { KapProcess } from '@moonshot-ai/testkit/kap';
import { createFakeModel, fakeModelConfig, say, type FakeModel, type FakeProviderOptions } from '@moonshot-ai/testkit/model';

import { offlineStubs } from '../../../../../tests/e2e/surfaces/offline';

export interface Session {
  readonly entry: string;
  readonly emitted: ReadonlyMap<number, readonly number[]>;
  readonly home: TestHome;
  readonly server: KapProcess;
  readonly model: FakeModel;
}

export const current = kimiCliCommand('dist').entry;

export async function withSession<T>(entry: string, run: (session: Session) => Promise<T>, config: FakeProviderOptions = {}): Promise<T> {
  const home = await createTestHome('interaction');
  const emitted = new Map<number, number[]>();
  const model = createFakeModel({
    onStreamUnit(request, unit) {
      const chunks = emitted.get(request.index) ?? [];
      chunks[unit] = performance.now();
      emitted.set(request.index, chunks);
    },
  });
  try {
    await model.listen();
    await writeKimiConfig(home.dataDir, fakeModelConfig(model, config));
    const server = await KapProcess.start({
      home,
      env: { KIMI_CODE_PERSISTENCE_MINIDB_READMODEL: undefined },
      command: { entry },
      fetchStubs: offlineStubs(),
    });
    try {
      const result = await run({ home, model, server, emitted, entry });
      model.verify();
      return result;
    } finally {
      await server.close();
    }
  } finally {
    try {
      await model.close();
    } finally {
      await home.remove();
    }
  }
}

export async function appendTurn({ server, model }: Session, id: string, prompt: string, reply: string) {
  model.script(say(reply));
  await server.prompt(id, prompt);
  const end = await server.waitIdle(id);
  if (end.last_turn_outcome !== 'completed') throw new Error('Failed to create a completed conversation');
}

export async function seed(product: Session, title: string, reply: string) {
  const session = await product.server.createSession({ title });
  await appendTurn(product, session.id, title, reply);
  return session.id;
}
