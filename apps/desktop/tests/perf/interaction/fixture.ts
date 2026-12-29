import { createTestHome, kimiCliCommand, writeKimiConfig, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { KapProcess } from '@moonshot-ai/testkit/kap';
import { createFakeModel, fakeModelConfig, say, type FakeModel, type FakeProviderOptions } from '@moonshot-ai/testkit/model';

import { offlineStubs } from '../../../../../tests/e2e/surfaces/offline';

type Provider = FakeProviderOptions & { prediction?: 'default' };

export interface Workload {
  readonly entry: string;
  readonly emitted: ReadonlyMap<number, readonly number[]>;
  readonly home: TestHome;
  readonly model: FakeModel;
}

export interface Session extends Workload {
  readonly server: KapProcess;
}

export const current = kimiCliCommand('dist').entry;

export async function withWorkload<T>(entry: string, run: (session: Workload) => Promise<T>, config: Provider = {}): Promise<T> {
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
    const provider = fakeModelConfig(model, config);
    await writeKimiConfig(home.dataDir, config.prediction === 'default' ? provider : { ...provider, promptPrediction: { enabled: false } });
    const result = await run({ home, model, emitted, entry });
    model.verify();
    return result;
  } finally {
    try {
      await model.close();
    } finally {
      await home.remove();
    }
  }
}

export async function withSession<T>(entry: string, run: (session: Session) => Promise<T>, config: Provider = {}) {
  return withWorkload(entry, async workload => {
    const server = await KapProcess.start({
      home: workload.home,
      env: {
        KIMI_CODE_PERSISTENCE_MINIDB_READMODEL: undefined,
        ...(process.env['PERF_SURFACE'] === 'desktop' ? { KIMI_CODE_CORS_ORIGINS: 'app://renderer' } : {}),
      },
      command: { entry, ...(process.env['TRACE_53_OUT'] && {
        imports:[new URL('./watch-files.mjs',import.meta.url).href],
        env:{TRACE_53_OUT:process.env['TRACE_53_OUT']},
      }) },
      fetchStubs: offlineStubs(),
    });
    try {
      return await run({ ...workload, server });
    } finally {
      await server.close();
    }
  }, config);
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
