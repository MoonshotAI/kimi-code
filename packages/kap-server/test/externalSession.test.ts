import { expect } from 'bun:test';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import {
  AGENT_WIRE_RECORD_KEY,
  ContextAppendMessage,
  IBootstrapService,
  MAIN_AGENT_ID,
  SessionLockService,
  TurnEnded,
  TurnPrompt,
  closeSessionById,
  getLiveSessionById,
} from '@moonshot-ai/agent-core-v2';
import { kapFixtures, kapTest } from '@moonshot-ai/testkit/bun';

import type { ConversationTurnsPage } from '../src/protocol/conversation';
import type { Session } from '../src/protocol/session';
import { startServer } from '../src/start';
import { waitUntil } from './helpers/waitFor';

interface SessionPageWire {
  items: Session[];
  total: number;
  has_more: boolean;
}

interface WaitWire {
  session: Session;
  pending_interactions: unknown[];
  timed_out: boolean;
}

interface UndoWire {
  removed_turn_ids: string[];
}

interface ErrorBody {
  code?: number;
  msg?: string;
}

function externalLockService(homeDir: string): SessionLockService {
  return new SessionLockService(
    {
      homeDir,
      clientIdentity: {
        productName: 'kimi-code',
        version: '0.0.0',
        platform: 'kimi_code_cli',
      },
      getEnv: () => undefined,
    } as unknown as IBootstrapService,
    { warn: () => {} } as never,
  );
}

function wirePathOf(homeDir: string, workspaceId: string, sessionId: string): string {
  return join(
    homeDir,
    'sessions',
    workspaceId,
    sessionId,
    'agents',
    MAIN_AGENT_ID,
    AGENT_WIRE_RECORD_KEY,
  );
}

async function seedExternalTurn(
  homeDir: string,
  workspaceId: string,
  sessionId: string,
  baseTime = Date.now(),
): Promise<string> {
  const wirePath = wirePathOf(homeDir, workspaceId, sessionId);
  await mkdir(dirname(wirePath), { recursive: true });
  const existing = await readFile(wirePath, 'utf8').catch(() => '');
  const header = existing.split('\n').find((line) => line.trim().length > 0);
  const promptRecord = new TurnPrompt({
    agentId: MAIN_AGENT_ID,
    input: [{ type: 'text', text: 'run from tui' }],
    origin: { kind: 'user' },
    promptId: 'p1',
    turnId: 1,
    trigger: 'normal',
  }).serialize();
  const userMessageRecord = new ContextAppendMessage({
    agentId: MAIN_AGENT_ID,
    message: {
      id: 'p1',
      role: 'user',
      origin: { kind: 'user' },
      content: [{ type: 'text', text: 'run from tui' }],
      toolCalls: [],
    },
  }).serialize();
  await writeFile(
    wirePath,
    [
      ...(header === undefined ? [] : [header]),
      JSON.stringify({ ...promptRecord, time: baseTime }),
      JSON.stringify({ ...userMessageRecord, time: baseTime + 1 }),
      JSON.stringify({
        type: 'context.append_loop_event',
        time: baseTime + 2,
        event: { type: 'step.begin', uuid: 'step-1', turnId: 1, step: 1 },
      }),
    ].join('\n') + '\n',
    'utf8',
  );
  return wirePath;
}

async function appendExternalTurnEnd(wirePath: string, baseTime: number): Promise<void> {
  const turnEndedRecord = new TurnEnded({
    agentId: MAIN_AGENT_ID,
    turnId: 1,
    reason: 'completed',
  }).serialize();
  await appendFile(
    wirePath,
    [
      JSON.stringify({
        type: 'context.append_loop_event',
        time: baseTime + 10,
        event: {
          type: 'content.part',
          stepUuid: 'step-1',
          turnId: 1,
          step: 1,
          block: 0,
          part: { type: 'text', text: 'live reply from tui' },
        },
      }),
      JSON.stringify({
        type: 'context.append_loop_event',
        time: baseTime + 11,
        event: { type: 'step.end', uuid: 'step-1', finishReason: 'stop' },
      }),
      JSON.stringify({ ...turnEndedRecord, time: baseTime + 12 }),
    ].join('\n') + '\n',
    'utf8',
  );
}

kapTest(
  kapFixtures({ startServer, env: { KIMI_CODE_WATCH: '0' } }),
  30_000,
)('mirrors an external turn, filters it as active, waits for it, and rejects undo', async ({ kap }) => {
  const created = await kap.rest.post<Session>('/api/v1/sessions', {
    workspace_root: kap.home.workspace,
  });
  const sid = created.id;
  await closeSessionById(kap.server.core.accessor, sid);
  const serverHome = kap.server.core.accessor.get(IBootstrapService).homeDir;
  const locks = externalLockService(serverHome);
  locks.hold(sid);
  try {
    const baseTime = Date.now();
    const wirePath = await seedExternalTurn(serverHome, created.workspace_id, sid, baseTime);

    const activePage = await kap.rest.get<SessionPageWire>('/api/v1/sessions', {
      activity: 'turn',
      page_size: 50,
    });
    expect(activePage.items.map((item) => item.id)).toContain(sid);
    const idlePage = await kap.rest.get<SessionPageWire>('/api/v1/sessions', {
      activity: 'idle',
      page_size: 50,
    });
    expect(idlePage.items.map((item) => item.id)).not.toContain(sid);

    const detail = await kap.rest.get<Session>(`/api/v1/sessions/${sid}`);
    expect(detail.busy).toBe(true);
    expect(detail.main_turn_active).toBe(true);
    expect(detail.activity).toBe('turn');
    expect(detail.metadata['external_lock']).toMatchObject({
      client_identity: 'kimi_code_cli',
      client_display_name: 'Kimi Code CLI',
      pid: process.pid,
    });
    expect(getLiveSessionById(kap.server.core.accessor, sid)).toBeUndefined();

    const page = await kap.rest.get<ConversationTurnsPage>(
      `/api/v1/sessions/${sid}/agents/${MAIN_AGENT_ID}/turns`,
      { page_size: 10 },
    );
    expect(page.turns.at(-1)?.status).toBe('running');
    expect(getLiveSessionById(kap.server.core.accessor, sid)).toBeUndefined();
    const runningTurnId = page.turns.at(-1)?.turn_id;
    expect(runningTurnId).toBeDefined();

    const socket = await kap.connect();
    await socket.subscribe(sid, { agentIds: [MAIN_AGENT_ID] });
    const snapshot = socket.frames.find(
      (frame) => frame.type === 'turns' && frame['session_id'] === sid,
    );
    expect((snapshot?.['turns'] as { status: string }[] | undefined)?.at(-1)?.status).toBe('running');

    const waiting = kap.rest.post<WaitWire>(`/api/v1/sessions/${sid}:wait`, { timeout_ms: 8_000 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    await appendExternalTurnEnd(wirePath, baseTime);
    const waited = await waiting;
    expect(waited.timed_out).toBe(false);
    expect(waited.session.busy).toBe(false);
    expect(waited.session.activity).toBe('idle');
    expect(waited.session.last_turn_reason).toBe('completed');

    const ended = await socket.waitFor(
      (frame) => frame.type === 'turn.ended' && frame['session_id'] === sid,
    );
    expect((ended['turn'] as { outcome?: string }).outcome).toBe('completed');

    let undoError: ErrorBody | undefined;
    try {
      await kap.rest.post<UndoWire>(`/api/v1/sessions/${sid}:undo`, {
        turn_id: runningTurnId,
      });
    } catch (error) {
      undoError = error as ErrorBody;
    }
    expect(undoError?.code).toBe(40931);

    locks.release(sid);
    await waitUntil(() => getLiveSessionById(kap.server.core.accessor, sid), { timeout: 5_000 });
    const promoted = await kap.rest.get<Session>(`/api/v1/sessions/${sid}`);
    expect(promoted.metadata['external_lock']).toBeUndefined();
    expect(promoted.busy).toBe(false);
  } finally {
    locks.dispose();
  }
});

kapTest(
  kapFixtures({ startServer, env: { KIMI_CODE_WATCH: '0' } }),
  30_000,
)('keeps the last external work state when the wire log becomes unreadable', async ({ kap }) => {
  const created = await kap.rest.post<Session>('/api/v1/sessions', {
    workspace_root: kap.home.workspace,
  });
  const sid = created.id;
  await closeSessionById(kap.server.core.accessor, sid);
  const serverHome = kap.server.core.accessor.get(IBootstrapService).homeDir;
  const locks = externalLockService(serverHome);
  locks.hold(sid);
  try {
    const wirePath = await seedExternalTurn(serverHome, created.workspace_id, sid);
    const before = await kap.rest.get<Session>(`/api/v1/sessions/${sid}`);
    expect(before.busy).toBe(true);

    await appendFile(wirePath, 'this is not a wire record\n', 'utf8');

    const after = await kap.rest.get<Session>(`/api/v1/sessions/${sid}`);
    expect(after.busy).toBe(true);
    expect(after.main_turn_active).toBe(true);
    expect(after.metadata['external_lock']).toBeDefined();
  } finally {
    locks.dispose();
  }
});

kapTest(
  kapFixtures({ startServer, env: { KIMI_CODE_WATCH: '0' } }),
  30_000,
)('takes over an external lock and resumes the session from its wire log', async ({ kap }) => {
  const created = await kap.rest.post<Session>('/api/v1/sessions', {
    workspace_root: kap.home.workspace,
  });
  const sid = created.id;
  await closeSessionById(kap.server.core.accessor, sid);
  const serverHome = kap.server.core.accessor.get(IBootstrapService).homeDir;
  const locks = externalLockService(serverHome);
  locks.hold(sid);
  try {
    await seedExternalTurn(serverHome, created.workspace_id, sid);
    expect(locks.inspect(sid)).toBeDefined();

    const takeover = await kap.rest.post<{ taken_over: boolean }>(
      `/api/v1/sessions/${sid}:takeover`,
      {},
    );
    expect(takeover.taken_over).toBe(true);
    expect(locks.inspect(sid)).toBeUndefined();

    const page = await kap.rest.get<ConversationTurnsPage>(
      `/api/v1/sessions/${sid}/agents/${MAIN_AGENT_ID}/turns`,
      { page_size: 10 },
    );
    expect(page.turns.length).toBeGreaterThan(0);
    expect(getLiveSessionById(kap.server.core.accessor, sid)).toBeDefined();
  } finally {
    locks.dispose();
  }
});
