import {
  abortPrompt,
  cancelSession,
  createHarness,
  createSession,
  getSession,
  isKapError,
  listPrompts,
  listSessionInteractions,
  NOTIFY_USER_UI_CAPABILITY,
  respondToInteraction,
  steerPrompts,
  submitPrompt,
} from '@moonshot-ai/agent-core-v2';
import type { RunningServer } from '@moonshot-ai/kap-server';
import { createTestHome, mergeKimiConfig, testEnv, TIMEOUTS, WaitTimeoutError, writeKimiConfig, type KimiConfig, type TestHome } from '@moonshot-ai/testkit/fixtures';
import {
  CONVERSATION_FRAME_TYPES,
  KapEnvelopeError,
  TESTKIT_HOST_IDENTITY,
  turnsFromFrames,
  type KapFrame,
  type KapHarness,
  type KapInteractionResponse,
  type KapPendingInteraction,
  type KapPromptQueue,
  type KapSession,
  type KapTurn,
} from '@moonshot-ai/testkit/kap';
import { createFakeModel, fakeModelConfig, type FakeModel } from '@moonshot-ai/testkit/model';
import { vi } from 'vitest';

export type EntryName = 'http' | 'in-process';

export interface EntryFailure {
  readonly code: number | undefined;
  readonly message: string;
  readonly details?: unknown;
}

export interface EntryWatch {
  frames(): readonly KapFrame[];
  turns(): KapTurn[];
}

export interface PromptOptions {
  readonly permissionMode?: 'manual' | 'auto' | 'yolo';
}

export interface KapEntry {
  readonly name: EntryName;
  readonly model: FakeModel;
  readonly home: TestHome;
  createSession(body: Readonly<Record<string, unknown>>): Promise<KapSession>;
  session(sessionId: string): Promise<KapSession>;
  submit(sessionId: string, promptId: string, text: string, options?: PromptOptions): Promise<unknown>;
  prompts(sessionId: string): Promise<KapPromptQueue>;
  steer(sessionId: string, promptIds: readonly string[]): Promise<unknown>;
  abort(sessionId: string, promptId: string): Promise<unknown>;
  cancel(sessionId: string): Promise<unknown>;
  interactions(sessionId: string): Promise<readonly KapPendingInteraction[]>;
  respond(sessionId: string, interactionId: string, response: KapInteractionResponse): Promise<unknown>;
  watch(sessionId: string): Promise<EntryWatch>;
  failure(error: unknown): EntryFailure | undefined;
}

export interface InProcessEntry extends KapEntry {
  close(): Promise<void>;
}

const BASE_CONFIG: KimiConfig = {
  promptPrediction: { enabled: false },
  extra: { model_catalog: { refresh_on_start: false, refresh_interval_ms: 0 } },
};

export function httpEntry(kap: KapHarness<RunningServer>, model: FakeModel): KapEntry {
  const path = (sessionId: string): string => `/api/v1/sessions/${encodeURIComponent(sessionId)}`;
  return {
    name: 'http',
    model,
    home: kap.home,
    createSession: (body) => kap.rest.post<KapSession>('/api/v1/sessions', body),
    session: (sessionId) => kap.session(sessionId),
    submit: (sessionId, promptId, text, options = {}) =>
      kap.rest.put(`${path(sessionId)}/prompts/${encodeURIComponent(promptId)}`, {
        content: [{ type: 'text', text }],
        permission_mode: options.permissionMode,
      }),
    prompts: (sessionId) => kap.prompts(sessionId),
    steer: (sessionId, promptIds) => kap.rest.post(`${path(sessionId)}/prompts:steer`, { prompt_ids: promptIds }),
    abort: (sessionId, promptId) => kap.rest.post(`${path(sessionId)}/prompts/${encodeURIComponent(promptId)}:abort`, {}),
    cancel: (sessionId) => kap.cancel(sessionId),
    interactions: (sessionId) => kap.interactions(sessionId),
    respond: (sessionId, interactionId, response) => kap.answer(sessionId, interactionId, response),
    watch: async (sessionId) => {
      const socket = await kap.connect();
      const from = socket.mark();
      await socket.subscribe(sessionId);
      return {
        frames: () =>
          socket.frames
            .slice(from)
            .filter((frame) => frame['session_id'] === sessionId && frame['agent_id'] === 'main' && CONVERSATION_FRAME_TYPES.has(frame.type)),
        turns: () => socket.turns(sessionId),
      };
    },
    failure: (error) => {
      if (!(error instanceof KapEnvelopeError)) return undefined;
      const body = error.body as { readonly msg?: unknown; readonly details?: unknown } | null;
      return { code: error.code, message: typeof body?.msg === 'string' ? body.msg : '', details: body?.details ?? undefined };
    },
  };
}

export async function startInProcessEntry(config: KimiConfig): Promise<InProcessEntry> {
  const home = await createTestHome('testkit-harness');
  const model = createFakeModel();
  try {
    await model.listen();
    await writeKimiConfig(home.dataDir, [BASE_CONFIG, fakeModelConfig(model), config].reduce((merged, next) => mergeKimiConfig(merged, next)));
    const entry = await openInProcessEntry(home, model);
    return {
      ...entry,
      close: async () => {
        try {
          await entry.close();
        } finally {
          await model.close();
          await home.remove();
        }
      },
    };
  } catch (error) {
    await model.close();
    await home.remove();
    throw error;
  }
}

export async function openInProcessEntry(home: TestHome, model: FakeModel): Promise<InProcessEntry> {
  const harness = await createHarness({
    homeDir: home.dataDir,
    osHomeDir: home.home,
    cwd: home.workspace,
    env: testEnv({ set: { HOME: home.home } }),
    clientIdentity: TESTKIT_HOST_IDENTITY,
    args: { uiCapabilities: [NOTIFY_USER_UI_CAPABILITY], surface: 'web', experimentalProfile: 'cli' },
  });
  const { context } = harness;
  return {
    name: 'in-process',
    model,
    home,
    createSession: async (body) => (await createSession(context, body)) as unknown as KapSession,
    session: async (sessionId) => (await getSession(context, { session_id: sessionId })) as unknown as KapSession,
    submit: (sessionId, promptId, text, options = {}) =>
      submitPrompt(
        context,
        { session_id: sessionId, prompt_id: promptId },
        { content: [{ type: 'text', text }], permission_mode: options.permissionMode },
      ),
    prompts: async (sessionId) => (await listPrompts(context, { session_id: sessionId })) as unknown as KapPromptQueue,
    steer: (sessionId, promptIds) => steerPrompts(context, { session_id: sessionId }, { prompt_ids: [...promptIds] }),
    abort: (sessionId, promptId) => abortPrompt(context, { session_id: sessionId, prompt_id: promptId }),
    cancel: (sessionId) => cancelSession(context, { session_id: sessionId }, {}),
    interactions: async (sessionId) =>
      (await listSessionInteractions(context, { session_id: sessionId })).items as unknown as readonly KapPendingInteraction[],
    respond: (sessionId, interactionId, response) =>
      respondToInteraction(context, { session_id: sessionId, interaction_id: interactionId }, response as never),
    watch: async (sessionId) => {
      const frames: KapFrame[] = [];
      await harness.subscribe({ session_id: sessionId }, (message) => frames.push(structuredClone(message) as unknown as KapFrame));
      return { frames: () => [...frames], turns: () => turnsFromFrames(frames) };
    },
    failure: (error) => (isKapError(error) ? { code: error.code, message: error.message, details: error.details ?? undefined } : undefined),
    close: () => harness.close(),
  };
}

export function waitIdle(entry: KapEntry, sessionId: string, timeoutMs: number = TIMEOUTS.request): Promise<KapSession> {
  return vi.waitFor(
    async () => {
      const [session, queue] = await Promise.all([entry.session(sessionId), entry.prompts(sessionId)]);
      const idle = session.activity === 'idle' && session.pending_interaction === 'none' && queue.active === null && queue.queued.length === 0;
      if (!idle) throw new WaitTimeoutError(`Session ${sessionId} is not idle on the ${entry.name} entry (last state: ${JSON.stringify(session)})`);
      return session;
    },
    { timeout: timeoutMs, interval: 25 },
  );
}

export function waitForInteraction(entry: KapEntry, sessionId: string, timeoutMs: number = TIMEOUTS.request): Promise<KapPendingInteraction> {
  return vi.waitFor(
    async () => {
      const [first] = await entry.interactions(sessionId);
      if (first === undefined) throw new WaitTimeoutError(`Session ${sessionId} has no pending interaction on the ${entry.name} entry`);
      return first;
    },
    { timeout: timeoutMs, interval: 25 },
  );
}
