import { createTestHome, kimiCliCommand, writeKimiConfig, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { KapProcess } from '@moonshot-ai/testkit/kap';
import { createFakeModel, fakeModelConfig, say, type FakeModel } from '@moonshot-ai/testkit/model';

export interface Session {
  readonly home: TestHome;
  readonly server: KapProcess;
  readonly model: FakeModel;
}

export const current = kimiCliCommand('dist').entry;

export async function withSession<T>(entry: string, run: (session: Session) => Promise<T>): Promise<T> {
  const home = await createTestHome('interaction');
  const model = createFakeModel();
  try {
    await model.listen();
    await writeKimiConfig(home.dataDir, fakeModelConfig(model));
    const server = await KapProcess.start({
      home,
      command: { entry },
      fetchStubs: [{ method: 'GET', url: 'https://models.dev/api.json', status: 404 }],
    });
    try {
      const result = await run({ home, model, server });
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

export async function seed({ server, model }: Session, title: string, reply: string) {
  const session = await server.createSession({ title });
  model.script(say(reply));
  await server.prompt(session.id, title);
  const end = await server.waitIdle(session.id);
  if (end.last_turn_outcome !== 'completed') throw new Error('Failed to create a completed conversation');
  return session.id;
}
