import {
  IEnvironmentService,
  agentContextOf,
  IAgentTitlePromptSource,
  IAgentLifecycleService,
  IAgentPermissionModeService,
  IAgentLoopService,
  IAgentSkillService,
  IAgentStateService,
  IAgentSwarmService,
  IAgentToolPolicyService,
  IBootstrapService,
  IConfigService,
  IEventBus,
  IEventDispatcher,
  IFileService,
  ISessionContext,
  ISessionMetadata,
  IProjectInstanceManager,
  ISessionManager,
  MAX_IMAGE_DECODE_BYTES,
  AgentLoopEvent,
  onLoopEvent,
  turnOutcomeReason,
  toKimiErrorPayload,
  Error2,
  ErrorCodes,
  closeSessionById,
  getLiveSessionById,
  resumeSessionById,
} from '@moonshot-ai/agent-core-v2';
import {
  environmentBindingKey,
} from '@moonshot-ai/agent-core-v2/agent/environmentBinding/environmentBindingOps';
import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { deflateSync } from 'node:zlib';

import type { PromptOrigin } from '@moonshot-ai/agent-core-v2/agent/contextMemory/types';
import { replaceFile } from '@moonshot-ai/core/utils/fs';
import { HostFileSystem } from '@moonshot-ai/agent-core-v2/os/backends/node-local/hostFsService';
import { HostProcessService } from '@moonshot-ai/agent-core-v2/os/backends/node-local/hostProcessService';
import { FakeEnvironment } from '@moonshot-ai/agent-core-v2/environment/fakeEnvironment';
import { normalize, removeDirectory, startFakeMcpHttpServer, writeKimiConfig, writeMcpConfig } from '@moonshot-ai/testkit/fixtures';
import { fakeModelConfig, held, say, startFakeModel } from '@moonshot-ai/testkit/model';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LoopEmitted } from '@moonshot-ai/core/loop/index';
import { WebSocket } from 'ws';

import { type RunningServer, startServer } from '../src/start';
import { projectPromptSnapshot, waitForLegacyPromptStatus, watchPromptSettlements } from '../src/routes/prompts';
import { ErrorCode } from '../src/protocol/error-codes';
import { WS_BEARER_PROTOCOL_PREFIX } from '../src/transport/ws/bearerProtocol';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';
import { authHeaders, bearerToken } from './helpers/auth';

interface Envelope<T> {
  code: number;
  msg: string;
  data: T;
  request_id: string;
  details?: { path: string; message: string }[];
}

interface PromptItemWire {
  prompt_id: string;
  user_message_id: string;
  status: 'running' | 'queued';
  content: unknown;
  created_at: string;
  metadata?: Record<string, unknown>;
}

type PromptContentPart =
  | { type: 'text'; text: string }
  | {
      type: 'image';
      source:
        | { kind: 'base64'; media_type: string; data: string }
        | { kind: 'session_media'; file_id: string };
      name?: string;
    };

const PROMPT_TOML = [
  'default_model = "stub"',
  '',
  '[providers.stub]',
  'type = "openai"',
  'base_url = "http://127.0.0.1:9999"',
  'api_key = "stub"',
  '',
  '[models.stub]',
  'provider = "stub"',
  'model = "stub"',
  'max_context_size = 1000',
  '',
].join('\n');

const PROMPT_TOML_NO_DEFAULT = PROMPT_TOML.replace('default_model = "stub"\n\n', '');
const PROMPT_TOML_DANGLING_DEFAULT = PROMPT_TOML.replace(
  'default_model = "stub"',
  'default_model = "missing"',
);
const PROMPT_TOML_OTHER_DEFAULT = [
  'default_model = "other"',
  '',
  '[providers.stub]',
  'type = "openai"',
  'base_url = "http://127.0.0.1:9999"',
  'api_key = "stub"',
  '',
  '[models.other]',
  'provider = "stub"',
  'model = "other"',
  'max_context_size = 1000',
  '',
].join('\n');

const PROMPT_TOML_KIMI_VISION = [
  PROMPT_TOML,
  '[providers.vision]',
  'type = "kimi"',
  'base_url = "http://127.0.0.1:9999"',
  'api_key = "sk-test"',
  '',
  '[models.kimi-vision]',
  'provider = "vision"',
  'model = "kimi-vision"',
  'max_context_size = 1000',
  '',
].join('\n');

const PROMPT_TOML_KIMI_VISION_DEFAULT = PROMPT_TOML_KIMI_VISION.replace(
  'default_model = "stub"',
  'default_model = "kimi-vision"',
);

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CRC32_TABLE = makeCrc32Table();

function makeCrc32Table(): Uint32Array {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
}

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = CRC32_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBytes = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
  return Buffer.concat([length, typeBytes, data, crc]);
}

function solidPng(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;

  const row = Buffer.alloc(1 + width * 4);
  for (let x = 0; x < width; x++) {
    const offset = 1 + x * 4;
    row[offset] = 0x33;
    row[offset + 1] = 0x66;
    row[offset + 2] = 0xcc;
    row[offset + 3] = 0xff;
  }
  const raw = Buffer.alloc(row.length * height);
  for (let y = 0; y < height; y++) {
    row.copy(raw, y * row.length);
  }

  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function pngDimensions(bytes: Buffer): { width: number; height: number } {
  if (!bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    throw new Error('expected PNG data');
  }
  if (bytes.subarray(12, 16).toString('ascii') !== 'IHDR') {
    throw new Error('expected IHDR as first PNG chunk');
  }
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
  };
}

async function readFileEventually(path: string): Promise<Buffer> {
  return vi.waitFor(() => readFile(path));
}

function sessionMediaDir(server: RunningServer, sessionId: string): string {
  const session = getLiveSessionById(server.core.accessor, sessionId);
  return join(session!.accessor.get(ISessionContext).sessionDir, 'media');
}

async function expectSessionMedia(
  server: RunningServer,
  sessionId: string,
  name: string,
  bytes: Buffer,
): Promise<string> {
  const path = join(sessionMediaDir(server, sessionId), name);
  expect(await readFileEventually(path)).toEqual(bytes);
  return path;
}

let configTomlSeq = 0;

async function writeConfigToml(dir: string, content: string): Promise<void> {
  configTomlSeq += 1;
  const tmpPath = join(dir, `config.toml.${process.pid}.${configTomlSeq}.tmp`);
  await writeFile(tmpPath, (content + '\n[prompt_prediction]\nenabled = false\n'), 'utf-8');
  await replaceFile(tmpPath, join(dir, 'config.toml'));
}

describe('server-v2 /api/v1 prompts', () => {
  let server: RunningServer | undefined;
  let home: string | undefined;
  let base: string;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-prompts-'));
    await writeConfigToml(home, PROMPT_TOML);
    server = await startServer({ hostIdentity: TEST_HOST_IDENTITY, host: '127.0.0.1', port: 0, homeDir: home, logLevel: 'silent' });
    base = `http://127.0.0.1:${server.port}`;
  });

  beforeEach(async () => {
    await writeConfigToml(home as string, PROMPT_TOML);
    await (server as RunningServer).core.accessor.get(IConfigService).reload();
  });

  afterAll(async () => {
    if (server !== undefined) {
      await server.close();
      server = undefined;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    if (home !== undefined) {
      await removeDirectory(home);
      home = undefined;
    }
  });

  async function call<T>(
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    arg?: unknown,
  ): Promise<{ status: number; body: Envelope<T> }> {
    const headers = authHeaders(
      server as RunningServer,
      arg === undefined ? {} : { 'content-type': 'application/json' },
    );
    const init: { method: string; headers: Record<string, string>; body?: string } = {
      method,
      headers,
    };
    if (arg !== undefined) {
      init.body = JSON.stringify(arg);
    }
    const res = await fetch(`${base}${path}`, init as never);
    return { status: res.status, body: (await res.json()) as Envelope<T> };
  }

  async function createSession(cwd: string): Promise<string> {
    const res = await fetch(`${base}/api/v1/sessions`, {
      method: 'POST',
      headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
      body: JSON.stringify({ metadata: { cwd } }),
    } as never);
    const body = (await res.json()) as Envelope<{ id: string }>;
    expect(body.code).toBe(0);
    return body.data.id;
  }

  async function createMainAgent(sessionId: string): Promise<void> {
    const session = getLiveSessionById(server!.core.accessor, sessionId);
    if (session === undefined) throw new Error(`session ${sessionId} not found`);
    await session.accessor.get(IAgentLifecycleService).create({ agentId: 'main' });
  }

  it('keeps the first prompt accepted as a turn out of the WS queue while the main agent waits for MCP startup', async () => {
    let releaseMcp!: () => void;
    const mcpGate = new Promise<void>((resolve) => { releaseMcp = resolve; });
    let markInitSeen!: () => void;
    const initSeen = new Promise<void>((resolve) => { markInitSeen = resolve; });
    const mcp = await startFakeMcpHttpServer({
      name: 'slow',
      tools: [{ name: 'lookup', description: 'Lookup docs', inputSchema: { properties: {} }, reply: 'found' }],
      intercept: async (request) => {
        if (!request.rpcMethods.includes('initialize')) return undefined;
        markInitSeen();
        await mcpGate;
        return undefined;
      },
    });
    const model = await startFakeModel();
    await model.listen();
    model.script(held('first-turn', say('first answer')), say('second answer'));
    await writeKimiConfig(home as string, { ...fakeModelConfig(model), defaultPermissionMode: 'yolo', promptPrediction: { enabled: false } });
    await writeMcpConfig(join(home as string, 'mcp.json'), { slow: { transport: 'http', url: mcp.url } });
    await (server as RunningServer).core.accessor.get(IConfigService).reload();

    const id = await createSession(home as string);
    const ws = new WebSocket(
      `${base.replace(/^http/, 'ws')}/api/v1/ws`,
      `${WS_BEARER_PROTOCOL_PREFIX}${bearerToken(server as RunningServer)}`,
    );
    const frames: Record<string, any>[] = [];
    ws.on('message', (raw) => {
      const text = Array.isArray(raw) ? Buffer.concat(raw).toString('utf8') : Buffer.from(raw as Buffer).toString('utf8');
      frames.push(JSON.parse(text) as Record<string, any>);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', reject);
      });
      ws.send(JSON.stringify({ type: 'subscribe', request_id: 'sub-startup', session_id: id }));
      await vi.waitFor(() => {
        expect(frames.some((frame) => frame['request_id'] === 'sub-startup' || (frame['type'] === 'queue' && frame['session_id'] === id))).toBe(true);
      });
      await initSeen;

      const loop = getLiveSessionById(server!.core.accessor, id)!
        .accessor.get(IAgentLifecycleService).handleOf('main')!.accessor.get(IAgentLoopService);
      let markModelPrepared!: () => void;
      const modelPrepared = new Promise<void>((resolve) => { markModelPrepared = resolve; });
      const originalSetModel = loop.setModel.bind(loop);
      const setModelSpy = vi.spyOn(loop, 'setModel').mockImplementation(async (alias) => {
        const result = await originalSetModel(alias);
        markModelPrepared();
        return result;
      });
      const submitSpy = vi.spyOn(loop, 'submit');

      const firstPut = call<{ prompt_id: string; accepted_as: string }>('PUT', `/api/v1/sessions/${id}/prompts/p_first`, {
        content: [{ type: 'text', text: 'First prompt' }],
        model: loop.getModel(),
      });
      try {
        await modelPrepared;
        const duringStartup = await call<{ active: unknown; queued: unknown[] }>('GET', `/api/v1/sessions/${id}/prompts`);
        expect(duringStartup.body.data).toEqual({ active: null, queued: [] });
        expect(submitSpy).not.toHaveBeenCalled();
      } finally {
        releaseMcp();
      }

      const firstAck = await firstPut;
      setModelSpy.mockRestore();
      submitSpy.mockRestore();
      expect(firstAck.body.data).toMatchObject({ prompt_id: 'p_first', accepted_as: 'turn' });
      await model.hold('first-turn').reached();
      try {
        const secondAck = await call<{ prompt_id: string; accepted_as: string }>('PUT', `/api/v1/sessions/${id}/prompts/p_second`, {
          content: [{ type: 'text', text: 'Second prompt' }],
        });
        expect(secondAck.body.data).toMatchObject({ prompt_id: 'p_second', accepted_as: 'queue' });
        await vi.waitFor(() => {
          expect(frames.some((frame) =>
            frame['type'] === 'queue' &&
            frame['session_id'] === id &&
            (frame['inputs'] as { prompt_id: string }[]).some((item) => item.prompt_id === 'p_second'),
          )).toBe(true);
        });
        const moved = await call<unknown>('POST', `/api/v1/sessions/${id}/agents/main/queue/p_second:move`, {
          before_prompt_id: 'p_first',
        });
        expect(moved.body.code).not.toBe(0);
      } finally {
        model.hold('first-turn').release();
      }
      await loop.settled();

      const queueInputs = frames
        .filter((frame) => frame['type'] === 'queue' && frame['session_id'] === id)
        .flatMap((frame) => (frame['inputs'] as { prompt_id: string }[]).map((item) => item.prompt_id));
      expect(queueInputs).not.toContain('p_first');
      expect(queueInputs).toContain('p_second');
      const requests = model.requests('main');
      expect(requests.map((request) => request.userTextsSinceReply.at(-1))).toEqual(['First prompt', 'Second prompt']);
      expect(requests[0]?.texts('user').join('\n'), 'the first request tells the model that it can load the tool').toContain('mcp__slow__lookup');
      model.verify();
    } finally {
      releaseMcp();
      ws.close();
      await closeSessionById(server!.core.accessor, id);
      await mcp.close();
      await model.close();
    }
  });

  it('admits rapid double-send during startup in order with only the follow-up prompt in the WS queue', async () => {
    let releaseMcp!: () => void;
    const mcpGate = new Promise<void>((resolve) => { releaseMcp = resolve; });
    let markInitSeen!: () => void;
    const initSeen = new Promise<void>((resolve) => { markInitSeen = resolve; });
    const mcp = await startFakeMcpHttpServer({
      name: 'slow',
      tools: [{ name: 'lookup', description: 'Lookup docs', inputSchema: { properties: {} }, reply: 'found' }],
      intercept: async (request) => {
        if (!request.rpcMethods.includes('initialize')) return undefined;
        markInitSeen();
        await mcpGate;
        return undefined;
      },
    });
    const model = await startFakeModel();
    await model.listen();
    model.script(held('first-turn', say('first done')), say('second done'));
    await writeKimiConfig(home as string, { ...fakeModelConfig(model), defaultPermissionMode: 'yolo', promptPrediction: { enabled: false } });
    await writeMcpConfig(join(home as string, 'mcp.json'), { slow: { transport: 'http', url: mcp.url } });
    await (server as RunningServer).core.accessor.get(IConfigService).reload();

    const id = await createSession(home as string);
    const ws = new WebSocket(
      `${base.replace(/^http/, 'ws')}/api/v1/ws`,
      `${WS_BEARER_PROTOCOL_PREFIX}${bearerToken(server as RunningServer)}`,
    );
    const frames: Record<string, any>[] = [];
    ws.on('message', (raw) => {
      const text = Array.isArray(raw) ? Buffer.concat(raw).toString('utf8') : Buffer.from(raw as Buffer).toString('utf8');
      frames.push(JSON.parse(text) as Record<string, any>);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', reject);
      });
      ws.send(JSON.stringify({ type: 'subscribe', request_id: 'sub-double', session_id: id }));
      await vi.waitFor(() => {
        expect(frames.some((frame) => frame['request_id'] === 'sub-double' || (frame['type'] === 'queue' && frame['session_id'] === id))).toBe(true);
      });
      await initSeen;

      const loop = getLiveSessionById(server!.core.accessor, id)!
        .accessor.get(IAgentLifecycleService).handleOf('main')!.accessor.get(IAgentLoopService);
      let prepared = 0;
      let markBothPrepared!: () => void;
      const bothPrepared = new Promise<void>((resolve) => { markBothPrepared = resolve; });
      const originalSetModel = loop.setModel.bind(loop);
      const setModelSpy = vi.spyOn(loop, 'setModel').mockImplementation(async (alias) => {
        const result = await originalSetModel(alias);
        prepared += 1;
        if (prepared === 2) markBothPrepared();
        return result;
      });
      const submitSpy = vi.spyOn(loop, 'submit');

      const firstPut = call<{ prompt_id: string; accepted_as: string }>('PUT', `/api/v1/sessions/${id}/prompts/p_first`, {
        content: [{ type: 'text', text: 'first' }],
        model: loop.getModel(),
      });
      const secondPut = call<{ prompt_id: string; accepted_as: string }>('PUT', `/api/v1/sessions/${id}/prompts/p_second`, {
        content: [{ type: 'text', text: 'second' }],
        model: loop.getModel(),
      });
      try {
        await bothPrepared;
        const duringStartup = await call<{ active: unknown; queued: unknown[] }>('GET', `/api/v1/sessions/${id}/prompts`);
        expect(duringStartup.body.data).toEqual({ active: null, queued: [] });
        expect(submitSpy).not.toHaveBeenCalled();
      } finally {
        releaseMcp();
      }

      const [firstAck, secondAck] = await Promise.all([firstPut, secondPut]);
      setModelSpy.mockRestore();
      submitSpy.mockRestore();
      expect(firstAck.body.data).toMatchObject({ prompt_id: 'p_first', accepted_as: 'turn' });
      expect(secondAck.body.data).toMatchObject({ prompt_id: 'p_second', accepted_as: 'queue' });
      try {
        await vi.waitFor(() => {
          expect(frames.some((frame) =>
            frame['type'] === 'queue' &&
            frame['session_id'] === id &&
            (frame['inputs'] as { prompt_id: string }[]).some((item) => item.prompt_id === 'p_second'),
          )).toBe(true);
        });
      } finally {
        model.hold('first-turn').release();
      }
      await loop.settled();

      const nonEmptyQueues = frames
        .filter((frame) => frame['type'] === 'queue' && frame['session_id'] === id)
        .map((frame) => (frame['inputs'] as { prompt_id: string }[]).map((item) => item.prompt_id))
        .filter((inputs) => inputs.length > 0);
      expect(nonEmptyQueues).toEqual([['p_second']]);
      expect(model.requests('main').map((request) => request.userTextsSinceReply.at(-1))).toEqual(['first', 'second']);
      model.verify();
    } finally {
      releaseMcp();
      model.hold('first-turn').release();
      ws.close();
      await closeSessionById(server!.core.accessor, id);
      await mcp.close();
      await model.close();
    }
  });

  function stubUnreachableModel(): () => void {
    const actual = globalThis.fetch.bind(globalThis);
    const cause = new Error('connect ECONNREFUSED 127.0.0.1:9999');
    (cause as NodeJS.ErrnoException).code = 'ECONNREFUSED';
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes('127.0.0.1:9999')) {
        return Promise.reject(new TypeError('fetch failed', { cause }));
      }
      return actual(input, init);
    });
    return () => spy.mockRestore();
  }

  async function setSessionModel(sessionId: string, model: string): Promise<void> {
    const session = getLiveSessionById(server!.core.accessor, sessionId);
    if (session === undefined) throw new Error(`session ${sessionId} not found`);
    const agent = session.accessor.get(IAgentLifecycleService).handleOf('main');
    if (agent === undefined) throw new Error(`main agent of session ${sessionId} not found`);
    await agent.accessor.get(IAgentLoopService).setModel(model);
  }

  it('submits a prompt and lists it as active', async () => {
    const restoreModel = stubUnreachableModel();
    try {
      const id = await createSession(home as string);
      await createMainAgent(id);

      const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
        content: [{ type: 'text', text: 'hello' }],
      });
      expect(submitted.body.code).toBe(0);
      expect(submitted.body.data.prompt_id).toMatch(/^msg_/);
      expect(submitted.body.data.status).toBe('running');
      expect(submitted.body.data.user_message_id).toBe(submitted.body.data.prompt_id);
      const session = getLiveSessionById(server!.core.accessor, id)!;
      const agent = session.accessor.get(IAgentLifecycleService).handleOf('main')!;
      const loop = agent.accessor.get(IAgentLoopService);
      await loop.settled();
      const quiescence = loop.loop.tryAcquireHold('quiescence');
      expect(quiescence).toBeDefined();
      loop.submit({
        role: 'user',
        content: [{ type: 'text', text: 'goal continuation' }],
        attributes: {
          promptId: 'goal-queued',
          origin: { kind: 'system_trigger', name: 'goal_continuation' } as PromptOrigin,
        },
      });

      const list = await call<{ active: PromptItemWire | null; queued: PromptItemWire[] }>(
        'GET',
        `/api/v1/sessions/${id}/prompts`,
      );
      expect(list.body.code).toBe(0);
      if (list.body.data.active !== null) {
        expect(list.body.data.active.prompt_id).toBe(submitted.body.data.prompt_id);
      }
      expect(Array.isArray(list.body.data.queued)).toBe(true);
      expect(list.body.data.queued.map((item) => item.prompt_id)).toContain('goal-queued');
      quiescence?.dispose();
    } finally {
      restoreModel();
    }
  });

  it('applies swarm_mode before submitting the prompt', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    const session = getLiveSessionById(server!.core.accessor, id)!;
    const agent = session.accessor.get(IAgentLifecycleService).handleOf('main')!;
    const swarm = agent.accessor.get(IAgentSwarmService);
    const loop = agent.accessor.get(IAgentLoopService);
    const enter = vi.spyOn(swarm, 'enter');
    const exit = vi.spyOn(swarm, 'exit');
    const submit = vi.spyOn(loop, 'submit');
    const post = (swarmMode: boolean) =>
      call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
        content: [{ type: 'text', text: 'hello' }],
        swarm_mode: swarmMode,
      });

    const first = await post(true);
    expect(first.body.code).toBe(0);
    expect(enter).toHaveBeenCalledTimes(1);
    expect(enter).toHaveBeenCalledWith('manual');
    expect(enter.mock.invocationCallOrder[0]!).toBeLessThan(submit.mock.invocationCallOrder[0]!);
    expect(swarm.isActive).toBe(true);

    const repeated = await post(true);
    expect(repeated.body.code).toBe(0);
    expect(enter).toHaveBeenCalledTimes(1);

    const off = await post(false);
    expect(off.body.code).toBe(0);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit.mock.invocationCallOrder[0]!).toBeLessThan(submit.mock.invocationCallOrder[2]!);
    expect(swarm.isActive).toBe(false);
  });

  it('accepts a prompt-carried model when default_model is not configured', async () => {
    await writeConfigToml(home as string, PROMPT_TOML_NO_DEFAULT);
    const id = await createSession(home as string);
    await createMainAgent(id);

    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'text', text: 'hello' }],
      model: 'stub',
    });
    expect(submitted.body.code).toBe(0);
  });

  it('accepts the session-bound model when default_model is not configured', async () => {
    await writeConfigToml(home as string, PROMPT_TOML_NO_DEFAULT);
    const id = await createSession(home as string);
    await createMainAgent(id);
    await setSessionModel(id, 'stub');

    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'text', text: 'hello' }],
    });
    expect(submitted.body.code).toBe(0);
  });

  it('accepts the session-bound model when default_model dangles', async () => {
    await writeConfigToml(home as string, PROMPT_TOML_DANGLING_DEFAULT);
    const id = await createSession(home as string);
    await createMainAgent(id);
    await setSessionModel(id, 'stub');

    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'text', text: 'hello' }],
    });
    expect(submitted.body.code).toBe(0);
  });

  it('accepts the prompt and fails the turn at runtime when no model resolves', async () => {
    await writeConfigToml(home as string, PROMPT_TOML_NO_DEFAULT);
    await server!.core.accessor.get(IConfigService).reload();
    const id = await createSession(home as string);
    await createMainAgent(id);

    const session = getLiveSessionById(server!.core.accessor, id);
    const main = session!.accessor.get(IAgentLifecycleService).handleOf('main')!;
    const ended: { reason?: string; error?: { code?: string; message?: string } }[] = [];
    const completed: { reason?: string }[] = [];
    const bus = main.accessor.get(IEventBus);
    const subscription = onLoopEvent(bus, 'turn.ended', ({ outcome }) => {
      ended.push({
        reason: turnOutcomeReason(outcome),
        ...(outcome.type === 'failed' ? { error: toKimiErrorPayload(outcome.error) } : {}),
      });
      const state = outcome.type === 'aborted' ? 'cancelled'
        : outcome.type === 'failed' ? 'failed'
        : outcome.type === 'blocked' ? (outcome.cause.reason === 'blocked' ? 'blocked' : 'failed')
        : 'completed';
      if (state !== 'cancelled') completed.push({ reason: state });
    });
    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'text', text: 'hello' }],
    });
    expect(submitted.body.code).toBe(0);

    await vi.waitFor(() => {
      expect(ended).toHaveLength(1);
      expect(completed).toContainEqual(expect.objectContaining({ reason: 'failed' }));
    });
    subscription.dispose();
    expect(ended[0]).toMatchObject({
      reason: 'failed',
      error: { code: 'model.not_configured', message: 'Model not set' },
    });
  });

  it('accepts the prompt and fails the turn at runtime when the session model is stale', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    await setSessionModel(id, 'stub');
    await writeConfigToml(home as string, PROMPT_TOML_OTHER_DEFAULT.replace('default_model = "other"\n\n', ''));
    await server!.core.accessor.get(IConfigService).reload();

    const session = getLiveSessionById(server!.core.accessor, id);
    const main = session!.accessor.get(IAgentLifecycleService).handleOf('main')!;
    const ended: { reason?: string; error?: { code?: string; message?: string } }[] = [];
    const completed: { reason?: string }[] = [];
    const bus = main.accessor.get(IEventBus);
    const subscription = onLoopEvent(bus, 'turn.ended', ({ outcome }) => {
      ended.push({
        reason: turnOutcomeReason(outcome),
        ...(outcome.type === 'failed' ? { error: toKimiErrorPayload(outcome.error) } : {}),
      });
      const state = outcome.type === 'aborted' ? 'cancelled'
        : outcome.type === 'failed' ? 'failed'
        : outcome.type === 'blocked' ? (outcome.cause.reason === 'blocked' ? 'blocked' : 'failed')
        : 'completed';
      if (state !== 'cancelled') completed.push({ reason: state });
    });
    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'text', text: 'hello' }],
    });
    expect(submitted.body.code).toBe(0);

    await vi.waitFor(
      () => {
        expect(ended).toHaveLength(1);
        expect(completed).toContainEqual(expect.objectContaining({ reason: 'failed' }));
      },
      { timeout: 15000 },
    );
    subscription.dispose();
    expect(ended[0]?.reason).toBe('failed');
    expect(ended[0]?.error?.message).toContain('stub');
  });

  it('submits a bundled skill prompt through the skills field', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);

    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'text', text: 'Review this change.' }],
      skills: [{ name: 'update-config' }, { name: 'check-kimi-code-docs' }],
    });
    expect(submitted.body.code).toBe(0);
    expect(submitted.body.data.prompt_id).toMatch(/^msg_/);
    expect(['running', 'queued']).toContain(submitted.body.data.status);
    expect(submitted.body.data.content).toEqual([{ type: 'text', text: 'Review this change.' }]);

    const session = getLiveSessionById(server!.core.accessor, id);
    const agent = session!.accessor.get(IAgentLifecycleService).handleOf('main');
    const history = agent!.accessor.get(IAgentLoopService).messages();
    const bundled = history.find((message) => message.attributes?.origin?.kind === 'user');
    expect(bundled?.attributes?.origin).toMatchObject({
      kind: 'user',
      skillActivations: [{ skillName: 'update-config' }, { skillName: 'check-kimi-code-docs' }],
    });
    const texts = bundled?.content
      .filter((part) => part.type === 'text')
      .map((part) => part.text);
    expect(texts?.at(-1)).toBe('Review this change.');

    const projected = projectPromptSnapshot({
      id: 'msg_1',
      userMessageId: 'msg_1',
      createdAt: '2026-01-01T00:00:00.000Z',
      state: 'running',
      message: {
        role: 'user',
        content: [
          {
            type: 'text',
            text: '<hook_result hook_event="UserPromptSubmit">\nhook note\n</hook_result>',
            meta: { contentType: 'text/xml', source: 'user prompt submit hook' },
          },
          { type: 'text', text: 'rendered skill block' },
          { type: 'text', text: 'Review this change.' },
        ],
        attributes: {
          origin: {
            kind: 'user',
            skillActivations: [{ activationId: 'a1', skillName: 'update-config' }],
          } as PromptOrigin,
        },
      },
    });
    expect(projected.content).toEqual([{ type: 'text', text: 'Review this change.' }]);
    const plain = projectPromptSnapshot({
      id: 'msg_2',
      userMessageId: 'msg_2',
      createdAt: '2026-01-01T00:00:00.000Z',
      state: 'pending',
      message: {
        role: 'user',
        content: [{ type: 'text', text: 'plain question' }],
        attributes: { origin: { kind: 'user' } },
      },
    });
    expect(plain.content).toEqual([{ type: 'text', text: 'plain question' }]);
  });

  it('projects client metadata for an active skill activation prompt', () => {
    const metadata = { display_text: 'Save button', kimi_code_composer: { version: 1 } };
    const projected = projectPromptSnapshot({
      id: 'msg_skill',
      userMessageId: 'msg_skill',
      createdAt: '2026-01-01T00:00:00.000Z',
      state: 'running',
      message: {
        role: 'user',
        content: [{ type: 'text', text: 'User activated the skill' }],
        attributes: { origin: { kind: 'skill_activation', activationId: 'act-1', skillName: 'update-config', trigger: 'user-slash', clientMetadata: [metadata] } as PromptOrigin },
      },
    });
    expect(projected.metadata).toEqual(metadata);
  });

  it('keeps active user metadata and strips bundled skill blocks while hiding active retry and system triggers', () => {
    const metadata = { display_text: 'Composer draft' };
    const active = projectPromptSnapshot({
      id: 'msg_active',
      userMessageId: 'msg_active',
      createdAt: '2026-01-01T00:00:00.000Z',
      state: 'running',
      message: {
        role: 'user',
        content: [{ type: 'text', text: 'bundled skill body' }, { type: 'text', text: 'visible request' }],
        attributes: {
          origin: {
            kind: 'user',
            clientMetadata: [metadata],
            skillActivations: [{ activationId: 'a1', skillName: 'review' }],
          } as PromptOrigin,
        },
      },
    });
    expect(active.metadata).toEqual(metadata);
    expect(active.content).toEqual([{ type: 'text', text: 'visible request' }]);

    for (const origin of [
      { kind: 'retry', source: 'user' },
      { kind: 'system_trigger', name: 'goal_continuation' },
    ] as const) {
      const hidden = projectPromptSnapshot({
        id: 'msg_hidden',
        userMessageId: 'msg_hidden',
        createdAt: '2026-01-01T00:00:00.000Z',
        state: 'running',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'internal continuation' }],
          attributes: { origin: origin as unknown as PromptOrigin },
        },
      });
      expect(hidden.content).toEqual([]);
    }
  });

  it.each([
    ['pending', 'queued'],
    ['running', 'running'],
    ['steered', 'running'],
    ['blocked', 'blocked'],
    ['failed', 'failed'],
  ] as const)('projects the engine prompt state %s as the %s status', (state, status) => {
    const projected = projectPromptSnapshot({
      id: 'msg_state',
      userMessageId: 'msg_state',
      createdAt: '2026-01-01T00:00:00.000Z',
      state,
      message: { role: 'user', content: [{ type: 'text', text: 'hello' }], attributes: { origin: { kind: 'user' } } },
    });
    expect(projected.status).toBe(status);
  });

  it.each([
    ['blocked', 'blocked'],
    ['failed', 'prompt_hook_failed'],
  ] as const)('reports an idle submission whose prompt gate ends it without a turn as %s', async (status, reason) => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    const loop = getLiveSessionById(server!.core.accessor, id)!
      .accessor.get(IAgentLifecycleService)
      .handleOf('main')!
      .accessor.get(IAgentLoopService);
    const hook = loop.addLoopHook({
      id: 'prompts-test-gate',
      point: 'turn.starting',
      hook: () => ({ type: 'blocked' as const, cause: { by: 'prompt', reason } }),
    });
    try {
      const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
        content: [{ type: 'text', text: 'hello' }],
      });
      expect(submitted.body.code).toBe(0);
      expect(submitted.body.data.status).toBe(status);
      expect('turn_id' in submitted.body.data).toBe(false);
      expect('accepted_as' in submitted.body.data).toBe(false);
    } finally {
      hook.dispose();
    }
  });

  it('returns an immediate PUT receipt without turn_id or running/blocked status before prompt hooks finish', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    const loop = getLiveSessionById(server!.core.accessor, id)!
      .accessor.get(IAgentLifecycleService)
      .handleOf('main')!
      .accessor.get(IAgentLoopService);
    let hookFinished = false;
    let releaseHook!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseHook = resolve;
    });
    const hook = loop.addLoopHook({
      id: 'prompts-test-put-immediate-ack',
      point: 'turn.starting',
      hook: async () => {
        await gate;
        hookFinished = true;
      },
    });
    try {
      const submitted = await call<{
        prompt_id: string;
        user_message_id: string;
        status?: string;
        accepted_as: string;
        submitted: boolean;
        turn_id?: string;
      }>('PUT', `/api/v1/sessions/${id}/prompts/p_ut_immediate_ack`, {
        content: [{ type: 'text', text: 'hello from put' }],
      });
      expect(submitted.body.code).toBe(0);
      expect(submitted.body.data.prompt_id).toBe('p_ut_immediate_ack');
      expect(submitted.body.data.user_message_id).toBe('p_ut_immediate_ack');
      expect(submitted.body.data.accepted_as).toBe('turn');
      expect(submitted.body.data.submitted).toBe(true);
      expect(submitted.body.data.turn_id).toBeUndefined();
      expect(submitted.body.data.status).not.toBe('running');
      expect(submitted.body.data.status).not.toBe('blocked');
      expect(hookFinished).toBe(false);
    } finally {
      releaseHook();
      hook.dispose();
    }
  });

  it.each([
    { expectedStatus: 'running', blockReason: undefined },
    { expectedStatus: 'blocked', blockReason: 'blocked' },
    { expectedStatus: 'failed', blockReason: 'crashed' },
  ] as const)('waits past 30s for a pre-launch hook before resolving legacy status $expectedStatus', async ({ expectedStatus, blockReason }) => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    const handle = getLiveSessionById(server!.core.accessor, id)!
      .accessor.get(IAgentLifecycleService)
      .handleOf('main')!;
    const loop = handle.accessor.get(IAgentLoopService);
    const events = handle.accessor.get(IEventBus);
    let releaseHook!: () => void;
    const gate = new Promise<void>((resolve) => { releaseHook = resolve; });
    let hookStarted = false;
    const hook = loop.addLoopHook({
      id: 'prompts-test-legacy-slow-hook',
      point: 'turn.starting',
      hook: async () => {
        hookStarted = true;
        await gate;
        if (blockReason === undefined) return undefined;
        return { type: 'blocked' as const, cause: { by: 'prompt', reason: blockReason } };
      },
    });
    const promptId = `p_legacy_slow_${expectedStatus}`;
    try {
      const submitted = loop.submit({
        role: 'user',
        content: [{ type: 'text', text: `slow hook ${expectedStatus}` }],
        attributes: { promptId, origin: { kind: 'user' } },
      });
      expect(submitted).toBeDefined();

      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const statusPromise = waitForLegacyPromptStatus(loop, events, promptId, 'turn');
      let resolvedStatus: string | undefined;
      void statusPromise.then((status) => { resolvedStatus = status; });

      for (let attempt = 0; attempt < 50 && !hookStarted; attempt += 1) {
        await vi.advanceTimersByTimeAsync(10);
      }
      expect(hookStarted).toBe(true);

      await vi.advanceTimersByTimeAsync(35_000);
      expect(resolvedStatus).toBeUndefined();
      vi.useRealTimers();

      releaseHook();
      await expect(statusPromise).resolves.toBe(expectedStatus);
    } finally {
      vi.useRealTimers();
      releaseHook();
      hook.dispose();
    }
  });

  it('directly steers a message with a client-chosen prompt_id in one request', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    const loop = getLiveSessionById(server!.core.accessor, id)!
      .accessor.get(IAgentLifecycleService)
      .handleOf('main')!
      .accessor.get(IAgentLoopService);
    const submit = vi.spyOn(loop, 'submit');
    const sendNow = vi.spyOn(loop, 'sendNow');
    let releaseGate!: () => void;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const gate = new Promise<void>((resolve) => { releaseGate = resolve; });
    let armed = true;
    const hook = loop.addLoopHook({
      id: 'prompts-test-steer',
      point: 'step.starting',
      hook: async () => {
        if (!armed) return;
        armed = false;
        markStarted();
        await gate;
      },
    });
    try {
      await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
        content: [{ type: 'text', text: 'active' }],
        model: 'stub',
      });
      await started;
      const pending = call<PromptItemWire>('POST', `/api/v1/sessions/${id}/steer`, {
        content: [{ type: 'text', text: 'direct steer message' }],
        prompt_id: 'submission-1',
      });
      await vi.waitFor(() => expect(sendNow).toHaveBeenCalledWith(
        expect.objectContaining({ content: [{ type: 'text', text: 'direct steer message' }] }),
      ));
      releaseGate();
      const steered = await pending;
      expect(steered.body.code).toBe(0);
      expect(steered.body.data.prompt_id).toBe('submission-1');
      expect(steered.body.data.user_message_id).toBe('submission-1');
      expect(steered.body.data.status).toBe('running');
      expect(submit).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(JSON.stringify(loop.messages())).toContain('direct steer message'));
      loop.cancel();
    } finally {
      releaseGate();
      hook.dispose();
    }
  });

  it('reloads a stale session and resubmits under the same prompt_id', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    const handle = getLiveSessionById(server!.core.accessor, id)!;
    const loop = handle.accessor
      .get(IAgentLifecycleService)
      .handleOf('main')!
      .accessor.get(IAgentLoopService);
    const submit = vi.spyOn(loop, 'submit').mockImplementation(() => {
      throw new Error2(ErrorCodes.SESSION_STALE, 'stale');
    });

    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'text', text: 'hello' }],
      prompt_id: 'submission-1',
    });

    expect(submitted.body.code).toBe(0);
    expect(submitted.body.data.prompt_id).toBe('submission-1');
    expect(submit).toHaveBeenCalledTimes(1);
    expect(getLiveSessionById(server!.core.accessor, id)).not.toBe(handle);
  });

  it.each([false, true])('answers an abort sent while the prompt is still being prepared at once and never queues the prompt (skills=%s)', async (withSkills) => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    const loop = getLiveSessionById(server!.core.accessor, id)!
      .accessor.get(IAgentLifecycleService)
      .handleOf('main')!
      .accessor.get(IAgentLoopService);
    let preparing: () => void = () => {};
    const prepareStarted = new Promise<void>((started) => { preparing = started; });
    let releasePrepare: () => void = () => {};
    const prepareGate = new Promise<void>((release) => { releasePrepare = release; });
    vi.spyOn(loop, 'setModel').mockImplementationOnce(async (model) => {
      preparing();
      await prepareGate;
      return { model };
    });

    try {
      const submitted = call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
        content: [{ type: 'text', text: 'stopped while it is prepared' }],
        model: 'example-model',
        skills: withSkills ? [{ name: 'update-config' }] : undefined,
        prompt_id: 'submission-early-stop',
      });
      await prepareStarted;
      const aborted = await call<{ aborted: boolean }>('POST', `/api/v1/sessions/${id}/prompts/submission-early-stop:abort`);
      expect(aborted.body.code).toBe(0);
      expect(aborted.body.data).toEqual({ aborted: true });
      releasePrepare();

      const settled = await submitted;
      expect(settled.body.code).toBe(0);
      expect(settled.body.data).toMatchObject({ prompt_id: 'submission-early-stop', status: 'queued' });
      expect(loop.promptSnapshot('submission-early-stop')).toBeUndefined();
      expect(JSON.stringify(loop.messages())).not.toContain('stopped while it is prepared');
    } finally {
      releasePrepare();
    }
  });

  it('answers 40402 to an abort sent while a direct steer is still being prepared', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    const loop = getLiveSessionById(server!.core.accessor, id)!
      .accessor.get(IAgentLifecycleService)
      .handleOf('main')!
      .accessor.get(IAgentLoopService);
    let preparing: () => void = () => {};
    const prepareStarted = new Promise<void>((started) => { preparing = started; });
    let releasePrepare: () => void = () => {};
    const prepareGate = new Promise<void>((release) => { releasePrepare = release; });
    vi.spyOn(loop, 'setModel').mockImplementationOnce(async (model) => {
      preparing();
      await prepareGate;
      return { model };
    });

    try {
      const steered = call<PromptItemWire>('POST', `/api/v1/sessions/${id}/steer`, {
        content: [{ type: 'text', text: 'a steer that is not stoppable early' }],
        model: 'example-model',
        prompt_id: 'steer-early-stop',
      });
      await prepareStarted;
      const aborted = await call('POST', `/api/v1/sessions/${id}/prompts/steer-early-stop:abort`);
      expect(aborted.body.code).toBe(40402);
      releasePrepare();
      expect((await steered).body.code).toBe(0);
      loop.cancel();
    } finally {
      releasePrepare();
    }
  });

  it('keeps a stop that arrives while a stale session reloads, and never queues the resubmitted prompt with a skill', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    const handle = getLiveSessionById(server!.core.accessor, id)!;
    const staleSkill = handle.accessor
      .get(IAgentLifecycleService)
      .handleOf('main')!
      .accessor.get(IAgentSkillService);
    vi.spyOn(staleSkill, 'promptWithSkills').mockRejectedValueOnce(new Error2(ErrorCodes.SESSION_STALE, 'stale'));
    const sessions = server!.core.accessor.get(ISessionManager);
    const close = sessions.close.bind(sessions);
    let reloading: () => void = () => {};
    const reloadStarted = new Promise<void>((started) => { reloading = started; });
    let releaseReload: () => void = () => {};
    const reloadGate = new Promise<void>((release) => { releaseReload = release; });
    const closeSpy = vi.spyOn(sessions, 'close').mockImplementationOnce(async (sessionId) => {
      reloading();
      await reloadGate;
      return close(sessionId);
    });

    try {
      const submitted = call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
        content: [{ type: 'text', text: 'stopped while the session reloads' }],
        skills: [{ name: 'update-config' }],
        prompt_id: 'submission-stale-stop',
      });
      await reloadStarted;
      const aborted = await call<{ aborted: boolean }>('POST', `/api/v1/sessions/${id}/prompts/submission-stale-stop:abort`);
      releaseReload();

      expect(aborted.body.code).toBe(0);
      expect(aborted.body.data).toEqual({ aborted: true });
      expect((await submitted).body.code).toBe(0);
      const reloaded = getLiveSessionById(server!.core.accessor, id)!;
      expect(reloaded).not.toBe(handle);
      const loop = reloaded.accessor.get(IAgentLifecycleService).handleOf('main')!.accessor.get(IAgentLoopService);
      expect(loop.promptSnapshot('submission-stale-stop')).toBeUndefined();
      expect(JSON.stringify(loop.messages())).not.toContain('stopped while the session reloads');
    } finally {
      releaseReload();
      closeSpy.mockRestore();
    }
  });

  it.each([false, true])('preserves client metadata through submission and cold resume (skills=%s)', async (withSkills) => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    const metadata = {
      display_text: 'Example browser element · Example comment',
      kimi_code_composer: {
        version: 1,
        doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '[literal](example.md)' }] }] },
        browserReferences: [{ id: 'ref-example', captureId: 'capture-example', comment: 'Example comment' }],
      },
    };
    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'text', text: 'Visible prompt' }],
      metadata,
      skills: withSkills ? [{ name: 'update-config' }] : undefined,
    });
    expect(submitted.body.code).toBe(0);
    expect(submitted.body.data.metadata).toEqual(metadata);
    await closeSessionById(server!.core.accessor, id);
    const resumed = await call('GET', `/api/v1/sessions/${id}/prompts`);
    expect(resumed.body.code).toBe(0);
    const session = getLiveSessionById(server!.core.accessor, id);
    const agent = session!.accessor.get(IAgentLifecycleService).handleOf('main');
    const history = agent!.accessor.get(IAgentLoopService).messages();
    const saved = history.find((message) => message.attributes?.origin?.kind === 'user');
    expect(saved?.attributes?.origin).toMatchObject({ clientMetadata: [metadata] });
    expect(await session!.accessor.get(ISessionMetadata).read()).toMatchObject({ title: metadata.display_text, lastPrompt: metadata.display_text });
    expect(JSON.stringify(saved?.content)).not.toContain('ref-example');
    const page = await call<{ turns: { items: { type: string; metadata?: unknown }[] }[] }>('GET', `/api/v1/sessions/${id}/agents/main/turns`);
    expect(page.body.code).toBe(0);
    const opener = page.body.data.turns[0]?.items[0];
    expect(opener).toMatchObject({ type: 'user_message', origin: { kind: 'user' }, metadata });
  });

  it('keeps session metadata unchanged for a bundled prompt routed to a non-main agent', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);

    const session = getLiveSessionById(server!.core.accessor, id);
    if (session === undefined) throw new Error(`session ${id} not found`);
    const lifecycle = session.accessor.get(IAgentLifecycleService);
    const mainHandle = lifecycle.handleOf('main');
    if (mainHandle === undefined) throw new Error('main agent not found');
    const child = await lifecycle.fork(agentContextOf(mainHandle));

    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'text', text: 'bundled side question' }],
      agent_id: child.agentId,
      prompt_id: 'side-question',
      skills: [{ name: 'update-config' }],
    });
    expect(submitted.body.code).toBe(0);
    const childLoop = lifecycle.handleOf(child.agentId)!.accessor.get(IAgentLoopService);
    await vi.waitFor(() => expect(['completed', 'failed']).toContain(childLoop.promptSnapshot('side-question')?.state));
    expect(childLoop.messages().some((message) => JSON.stringify(message.content).includes('bundled side question'))).toBe(true);

    const meta = await session.accessor.get(ISessionMetadata).read();
    expect(meta.lastPrompt).toBeUndefined();
    expect(meta.title).toBeUndefined();
  });

  it('rejects a reused prompt_id live and after cold resume without changing metadata', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);

    const first = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'text', text: 'first prompt' }],
      prompt_id: 'submission-1',
    });
    expect(first.body.code).toBe(0);

    const duplicate = await call<null>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'text', text: 'must not become metadata' }],
      prompt_id: 'submission-1',
    });
    expect(duplicate.body.code).toBe(40927);

    const session = getLiveSessionById(server!.core.accessor, id);
    expect((await session!.accessor.get(ISessionMetadata).read()).lastPrompt).toBe('first prompt');

    await closeSessionById(server!.core.accessor, id);
    expect(getLiveSessionById(server!.core.accessor, id)).toBeUndefined();

    const afterResume = await call<null>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'text', text: 'must not survive a cold resume' }],
      prompt_id: 'submission-1',
    });
    expect(afterResume.body.code).toBe(40927);
    const resumed = await resumeSessionById(server!.core.accessor, id);
    expect((await resumed!.accessor.get(ISessionMetadata).read()).lastPrompt).toBe('first prompt');
  });

  it('accepts a prompt body larger than the default 1 MiB request limit', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    await setSessionModel(id, 'stub');

    const submitted = await call<{ prompt_id: string }>('PUT', `/api/v1/sessions/${id}/prompts/large-body`, {
      content: [{ type: 'text', text: '长文本'.repeat(250_000) }],
    });

    expect(submitted.body.code).toBe(0);
    expect(submitted.body.data.prompt_id).toBe('large-body');
  });

  it.each([
    ['a declared Content-Length', (body: string) => body],
    ['a chunked upload', (body: string) => new Blob([body]).stream()],
  ])('answers an oversized prompt sent with %s with a readable error instead of a reset', async (_label, toBody) => {
    const id = await createSession(home as string);
    const body = JSON.stringify({ content: [{ type: 'text', text: '长'.repeat(3 * 1024 * 1024) }] });

    const res = await fetch(`${base}/api/v1/sessions/${id}/prompts/too-large`, {
      method: 'PUT',
      headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
      body: toBody(body),
      duplex: 'half',
    } as never);
    const envelope = (await res.json()) as Envelope<null>;

    expect(envelope.code).toBe(ErrorCode.REQUEST_BODY_TOO_LARGE);
    expect(envelope.details).toEqual({ limit_bytes: 8 * 1024 * 1024 });
  });

  it('answers a resubmission with the same prompt_id and request with the first result', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    await setSessionModel(id, 'stub');
    const request = { content: [{ type: 'text', text: 'only once' }], prompt_id: 'submission-2' };

    const [first, again] = await Promise.all([
      call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, request),
      call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, request),
    ]);
    const later = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, request);

    expect(first.body.code).toBe(0);
    expect(again.body).toEqual({ ...first.body, request_id: again.body.request_id });
    expect(later.body).toEqual({ ...first.body, request_id: later.body.request_id });
    const session = getLiveSessionById(server!.core.accessor, id)!;
    const agent = session.accessor.get(IAgentLifecycleService).handleOf('main')!;
    const loop = agent.accessor.get(IAgentLoopService);
    await vi.waitFor(() => {
      expect(typeof loop.promptSnapshot('submission-2')?.turnId).toBe('number');
    });
    await agent.accessor.get(IEventDispatcher).flush();
    const turns = await call<{ turns: { items: { type: string }[] }[] }>('GET', `/api/v1/sessions/${id}/agents/main/turns`);
    expect(turns.body.data.turns.flatMap((turn) => turn.items).filter((item) => item.type === 'user_message')).toHaveLength(1);
  });

  it('rejects a bundled submission with an unknown skill and records nothing', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);

    const submitted = await call<null>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'text', text: 'Review this change.' }],
      skills: [{ name: 'does-not-exist' }],
    });
    expect(submitted.body.code).toBe(40415);

    const session = getLiveSessionById(server!.core.accessor, id);
    const agent = session!.accessor.get(IAgentLifecycleService).handleOf('main');
    const history = agent!.accessor.get(IAgentLoopService).messages();
    expect(history.filter((message) => message.attributes?.origin?.kind === 'user')).toHaveLength(0);
  });

  it('rejects an unknown bundled skill before any control override binds', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);

    const submitted = await call<null>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'text', text: 'Review this change.' }],
      permission_mode: 'yolo',
      skills: [{ name: 'does-not-exist' }],
    });
    expect(submitted.body.code).toBe(40415);

    const session = getLiveSessionById(server!.core.accessor, id);
    const agent = session!.accessor.get(IAgentLifecycleService).handleOf('main');
    expect(agent!.accessor.get(IAgentPermissionModeService).mode).toBe('manual');
    const history = agent!.accessor.get(IAgentLoopService).messages();
    expect(history.filter((message) => message.attributes?.origin?.kind === 'user')).toHaveLength(0);
  });

  it('rejects an unknown bundled skill without materializing the main agent', async () => {
    await writeConfigToml(home as string, PROMPT_TOML_NO_DEFAULT);
    await server!.core.accessor.get(IConfigService).reload();
    const id = await createSession(home as string);

    const submitted = await call<null>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'text', text: 'Review this change.' }],
      skills: [{ name: 'does-not-exist' }],
    });
    expect(submitted.body.code).toBe(40415);

    const session = getLiveSessionById(server!.core.accessor, id);
    expect(session!.accessor.get(IAgentLifecycleService).handleOf('main')).toBeUndefined();
  });

  it('honors a client-chosen prompt_id on a bundled skill submission', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);

    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'text', text: 'Review this change.' }],
      prompt_id: 'submission-1',
      skills: [{ name: 'update-config' }],
    });
    expect(submitted.body.code).toBe(0);
    expect(submitted.body.data.prompt_id).toBe('submission-1');

    const duplicate = await call<null>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'text', text: 'Review it again.' }],
      prompt_id: 'submission-1',
      skills: [{ name: 'update-config' }],
    });
    expect(duplicate.body.code).toBe(40927);
  });

  it('cleans bundled staging through the settlement tracker', async () => {
    const handlers: Array<(event: unknown) => void> = [];
    const events = {
      subscribe(handler: (event: unknown) => void) {
        handlers.push(handler);
        return { dispose: vi.fn() };
      },
    };
    const core = (event: LoopEmitted) => new AgentLoopEvent({ agentId: 'main', event });
    const turnEnded = (turnId: number, promptIds: string[]): LoopEmitted => ({
      type: 'turn.ended',
      turnId,
      outcome: { type: 'done' },
      promptIds,
    });

    const discard = vi.fn();
    const tracker = watchPromptSettlements(events as never);
    tracker.settle('msg_1', discard);
    handlers[0]!(core(turnEnded(0, ['msg_other'])));
    handlers[0]!(core({ type: 'turn.started', turnId: 1, trigger: 'normal', promptIds: ['msg_1'] }));
    expect(discard).not.toHaveBeenCalled();
    handlers[0]!(core(turnEnded(1, ['msg_1'])));
    expect(discard).toHaveBeenCalledTimes(1);

    const blockedDiscard = vi.fn();
    const blockedTracker = watchPromptSettlements(events as never);
    handlers[1]!(core({ type: 'turn.started', turnId: 2, trigger: 'normal', promptIds: ['msg_blocked'] }));
    handlers[1]!(core({
      type: 'turn.ended',
      turnId: 2,
      outcome: { type: 'blocked', at: 'turn.starting', cause: { by: 'prompt', reason: 'blocked' } },
    }));
    blockedTracker.settle('msg_blocked', blockedDiscard);
    expect(blockedDiscard).toHaveBeenCalledTimes(1);

    const steered = vi.fn();
    const steeredTracker = watchPromptSettlements(events as never);
    steeredTracker.settle('msg_3', steered);
    handlers[2]!(core({ type: 'prompt.steered', promptIds: ['msg_3'], activeTurnId: 4 }));
    expect(steered).not.toHaveBeenCalled();
    handlers[2]!(core(turnEnded(3, ['msg_other'])));
    expect(steered).not.toHaveBeenCalled();
    handlers[2]!(core(turnEnded(4, ['msg_parent', 'msg_3'])));
    expect(steered).toHaveBeenCalledTimes(1);

    const injected = vi.fn();
    const injectedTracker = watchPromptSettlements(events as never);
    injectedTracker.settle('msg_6', injected);
    handlers[3]!(core({
      type: 'message.appended',
      turnId: 5,
      source: 'notify',
      promptId: 'msg_6',
      message: { role: 'user', content: [{ type: 'text', text: 'steer' }], attributes: { promptId: 'msg_6' } },
    }));
    expect(injected).not.toHaveBeenCalled();
    handlers[3]!(core(turnEnded(5, ['msg_parent', 'msg_6'])));
    expect(injected).toHaveBeenCalledTimes(1);

    const aborted = vi.fn();
    const abortedTracker = watchPromptSettlements(events as never);
    abortedTracker.settle('msg_4', aborted);
    handlers[4]!(core({ type: 'prompt.canceled', promptId: 'msg_4', canceled: true }));
    expect(aborted).toHaveBeenCalledTimes(1);

    const canceled = vi.fn();
    const canceledTracker = watchPromptSettlements(events as never);
    canceledTracker.settle('msg_7', canceled);
    handlers[5]!(core({ type: 'prompt.canceled', promptId: 'msg_7', canceled: true }));
    expect(canceled).toHaveBeenCalledTimes(1);

    const rejected = vi.fn();
    const rejectedTracker = watchPromptSettlements(events as never);
    rejectedTracker.settle('msg_5', rejected);
    rejectedTracker.dispose();
    handlers[6]!(core(turnEnded(6, ['msg_5'])));
    expect(rejected).not.toHaveBeenCalled();

    const requeued = vi.fn();
    const requeuedTracker = watchPromptSettlements(events as never);
    requeuedTracker.settle('msg_requeued', requeued);
    handlers[7]!(core({ type: 'turn.starting', turnId: 7, trigger: 'normal', promptIds: ['msg_requeued'] }));
    handlers[7]!(core({
      type: 'turn.ended',
      turnId: 7,
      outcome: { type: 'aborted', reason: 'user_cancelled' },
      promptIds: [],
      continuation: 'none',
    }));
    expect(requeued).not.toHaveBeenCalled();
    handlers[7]!(core({ type: 'turn.starting', turnId: 8, trigger: 'normal', promptIds: ['msg_requeued'] }));
    handlers[7]!(core({
      type: 'turn.ended',
      turnId: 8,
      outcome: { type: 'done' },
      promptIds: ['msg_requeued'],
      continuation: 'none',
    }));
    expect(requeued).toHaveBeenCalledTimes(1);
  });

  it('seeds boundTurnId from promptSnapshot when turn.started preceded subscription', async () => {
    const handlers: Array<(event: unknown) => void> = [];
    const events = {
      subscribe: (handler: (event: unknown) => void) => {
        handlers.push(handler);
        return { dispose: vi.fn() };
      },
    };
    const loop = {
      promptSnapshot: (id: string) => (id === 'p_late' ? { state: 'pending', turnId: 1 } : undefined),
    };
    const statusPromise = waitForLegacyPromptStatus(loop as never, events as never, 'p_late', 'turn');
    handlers[0]!(new AgentLoopEvent({
      agentId: 'main',
      event: {
        type: 'turn.ended',
        turnId: 1,
        outcome: { type: 'blocked', at: 'turn.starting', cause: { by: 'prompt', reason: 'blocked' } },
      },
    }));
    await expect(statusPromise).resolves.toBe('blocked');
  });

  it('resolves waitForLegacyPromptStatus as queued when a turn aborts before passing the gate', async () => {
    const handlers: Array<(event: unknown) => void> = [];
    const events = {
      subscribe: (handler: (event: unknown) => void) => {
        handlers.push(handler);
        return { dispose: vi.fn() };
      },
    };
    const loop = {
      promptSnapshot: (id: string) => (id === 'p_abort' ? { state: 'pending', turnId: 3 } : undefined),
    };
    const statusPromise = waitForLegacyPromptStatus(loop as never, events as never, 'p_abort', 'turn');
    handlers[0]!(new AgentLoopEvent({
      agentId: 'main',
      event: {
        type: 'turn.ended',
        turnId: 3,
        outcome: { type: 'aborted', reason: 'user_cancelled' },
        promptIds: [],
        continuation: 'none',
      },
    }));
    await expect(statusPromise).resolves.toBe('queued');
  });

  it('tracks waitForLegacyPromptStatus from turn.starting through cancel, hook block, and commit', async () => {
    const handlers: Array<(event: unknown) => void> = [];
    const events = {
      subscribe: (handler: (event: unknown) => void) => {
        handlers.push(handler);
        return { dispose: vi.fn() };
      },
    };
    const loop = { promptSnapshot: () => undefined };
    const emit = (event: LoopEmitted): void => {
      const envelope = new AgentLoopEvent({ agentId: 'main', event });
      for (const handler of handlers) handler(envelope);
    };

    const cancelled = waitForLegacyPromptStatus(loop as never, events as never, 'p_starting_cancel', 'turn');
    emit({ type: 'turn.starting', turnId: 10, trigger: 'normal', promptIds: ['p_starting_cancel'] });
    emit({ type: 'turn.started', turnId: 10, trigger: 'normal', promptIds: ['p_starting_cancel'] });
    emit({
      type: 'turn.ended',
      turnId: 10,
      outcome: { type: 'aborted', reason: 'user_cancelled' },
      promptIds: [],
      continuation: 'none',
    });
    await expect(cancelled).resolves.toBe('queued');

    for (const [reason, expected] of [['blocked', 'blocked'], ['crashed', 'failed']] as const) {
      const blocked = waitForLegacyPromptStatus(loop as never, events as never, `p_hook_${reason}`, 'turn');
      emit({ type: 'turn.starting', turnId: 11, trigger: 'normal', promptIds: [`p_hook_${reason}`] });
      emit({
        type: 'turn.started',
        turnId: 11,
        trigger: 'normal',
        startBlocked: true,
        promptIds: [`p_hook_${reason}`],
      });
      emit({
        type: 'message.appended',
        turnId: 11,
        source: 'normal',
        promptId: `p_hook_${reason}`,
        blocked: true,
        message: { role: 'user', content: [] },
      });
      emit({
        type: 'turn.ended',
        turnId: 11,
        outcome: { type: 'blocked', at: 'turn.starting', cause: { by: 'prompt', reason } },
        promptIds: [`p_hook_${reason}`],
        continuation: 'none',
      });
      await expect(blocked).resolves.toBe(expected);
    }

    const appended = waitForLegacyPromptStatus(loop as never, events as never, 'p_committed', 'turn');
    emit({ type: 'turn.starting', turnId: 12, trigger: 'normal', promptIds: ['p_committed'] });
    emit({ type: 'turn.started', turnId: 12, trigger: 'normal', promptIds: ['p_committed'] });
    emit({
      type: 'message.appended',
      turnId: 12,
      source: 'normal',
      promptId: 'p_committed',
      message: { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    });
    await expect(appended).resolves.toBe('running');

    const stepped = waitForLegacyPromptStatus(loop as never, events as never, 'p_stepped', 'turn');
    emit({ type: 'turn.starting', turnId: 13, trigger: 'normal', promptIds: ['p_stepped'] });
    emit({ type: 'step.started', turnId: 13, step: 1, stepId: 'step-13' });
    await expect(stepped).resolves.toBe('running');
  });

  it('resolves waitForLegacyPromptStatus from turn.ended.promptIds without seeing turn.started', async () => {
    const cases: Array<{ reason: 'blocked' | 'failed' | 'completed'; expected: string }> = [
      { reason: 'blocked', expected: 'blocked' },
      { reason: 'failed', expected: 'failed' },
      { reason: 'completed', expected: 'running' },
    ];
    for (const { reason, expected } of cases) {
      const handlers: Array<(event: unknown) => void> = [];
      const events = {
        subscribe: (handler: (event: unknown) => void) => {
          handlers.push(handler);
          return { dispose: vi.fn() };
        },
      };
      const loop = { promptSnapshot: () => undefined };
      const promptId = `p_${reason}`;
      const statusPromise = waitForLegacyPromptStatus(loop as never, events as never, promptId, 'turn');
      const outcome = reason === 'blocked'
        ? { type: 'blocked' as const, at: 'turn.starting' as const, cause: { by: 'hook' as const, reason: 'blocked' as const, message: 'no' } }
        : reason === 'failed'
          ? { type: 'failed' as const, error: new Error('boom') }
          : { type: 'done' as const };
      handlers[0]!(new AgentLoopEvent({
        agentId: 'main',
        event: { type: 'turn.ended', turnId: 7, outcome, promptIds: [promptId], continuation: 'none' },
      }));
      await expect(statusPromise).resolves.toBe(expected);
    }
  });

  it('makes the first three REST prompts available to title generation', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);

    const prompts = ['先搭一个 Vite 项目', '加上路由', '现在配一下 ESLint'];
    for (const text of prompts) {
      const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
        content: [{ type: 'text', text }],
      });
      expect(submitted.body.code).toBe(0);
    }

    const session = getLiveSessionById(server!.core.accessor, id);
    const agent = session === undefined ? undefined : session.accessor.get(IAgentLifecycleService).handleOf('main');
    const source = agent?.accessor.get(IAgentTitlePromptSource);
    expect(source).toBeDefined();
    await expect(source!.firstUserPrompts(3)).resolves.toEqual(prompts);
  });

  it('rejects a stale file reference without creating the agent or mutating the model', async () => {
    await writeConfigToml(home as string, PROMPT_TOML_NO_DEFAULT);
    await server!.core.accessor.get(IConfigService).reload();
    const id = await createSession(home as string);
    const session = getLiveSessionById(server!.core.accessor, id);

    const { body } = await call<null>('POST', `/api/v1/sessions/${id}/prompts`, {
      model: 'stub',
      content: [
        { type: 'text', text: 'look' },
        { type: 'video', source: { kind: 'file', file_id: 'f_does_not_exist' } },
      ],
    });
    expect(body.code).toBe(40407);

    expect(session!.accessor.get(IAgentLifecycleService).handleOf('main')).toBeUndefined();
  });

  it('rejects a mis-kinded file reference without creating the agent', async () => {
    await writeConfigToml(home as string, PROMPT_TOML_NO_DEFAULT);
    await server!.core.accessor.get(IConfigService).reload();
    const id = await createSession(home as string);
    const session = getLiveSessionById(server!.core.accessor, id);

    const form = new FormData();
    form.set('file', new Blob([Buffer.from('%PDF-1.4 fake')], { type: 'application/pdf' }), 'spec.pdf');
    const uploadRes = await fetch(`${base}/api/v1/files`, {
      method: 'POST',
      headers: authHeaders(server as RunningServer),
      body: form,
    } as never);
    const uploaded = (await uploadRes.json()) as Envelope<{ id: string }>;
    expect(uploaded.code).toBe(0);

    const { body } = await call<null>('POST', `/api/v1/sessions/${id}/prompts`, {
      model: 'stub',
      content: [
        { type: 'text', text: 'watch this' },
        { type: 'video', source: { kind: 'file', file_id: uploaded.data.id } },
      ],
    });
    expect(body.code).toBe(40001);
    expect(session!.accessor.get(IAgentLifecycleService).handleOf('main')).toBeUndefined();
  });

  it('carries an uploaded video into the prompt as an internal kimi-file reference', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    const videoBytes = Buffer.from('tiny fake mp4 bytes');
    const form = new FormData();
    form.set('file', new Blob([videoBytes], { type: 'video/mp4' }), 'clip.mp4');
    const uploadRes = await fetch(`${base}/api/v1/files`, {
      method: 'POST',
      headers: authHeaders(server as RunningServer),
      body: form,
    } as never);
    const uploaded = (await uploadRes.json()) as Envelope<{ id: string }>;
    expect(uploaded.code).toBe(0);

    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [
        { type: 'text', text: 'what happens in this video?' },
        { type: 'video', source: { kind: 'file', file_id: uploaded.data.id } },
      ],
    });
    expect(submitted.body.code).toBe(0);

    const content = submitted.body.data.content as Array<Record<string, unknown>>;
    expect(content).toHaveLength(2);
    expect(content[0]).toEqual({ type: 'text', text: 'what happens in this video?' });
    expect(content[1]).toEqual({
      type: 'video',
      source: { kind: 'session_media', file_id: uploaded.data.id },
      name: 'clip.mp4',
    });

    await expectSessionMedia(server!, id, `${uploaded.data.id}.mp4`, videoBytes);
  });

  it('carries an oversized uploaded image into the prompt as a lossless session media reference', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    const bigPng = solidPng(3600, 1800);
    const uploaded = await uploadFile(bigPng, 'image/png', 'big.png');
    expect(uploaded.size).toBe(bigPng.length);

    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'image', source: { kind: 'file', file_id: uploaded.id } }],
    });
    expect(submitted.body.code).toBe(0);

    const content = submitted.body.data.content as Array<Record<string, unknown>>;
    expect(content).toEqual([
      { type: 'image', source: { kind: 'session_media', file_id: uploaded.id }, name: 'big.png' },
    ]);

    const mediaPath = join(sessionMediaDir(server!, id), `${uploaded.id}.png`);
    expect(await readFileEventually(mediaPath)).toEqual(bigPng);
    expect(pngDimensions(await readFile(mediaPath))).toEqual({ width: 3600, height: 1800 });
    expect(JSON.stringify(normalize(content, { paths: { '<session-media>': mediaPath } }))).not.toContain('<session-media>');
    expect(JSON.stringify(content)).not.toContain('kimi-file://');

    const session = getLiveSessionById(server!.core.accessor, id);
    const originalsDir = join(session!.accessor.get(ISessionContext).sessionDir, 'media-originals');
    await expect(readdir(originalsDir)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rolls back a staged prompt image when a later prompt part fails to resolve', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    const second = await uploadFile(solidPng(10, 10), 'image/png', 'small.png');
    const files = server!.core.accessor.get(IFileService);
    const originalGet = files.get.bind(files);
    const originalSave = files.save.bind(files);
    let stagedFileId: string | undefined;
    const getSpy = vi.spyOn(files, 'get').mockImplementation(async (fileId) => {
      if (stagedFileId !== undefined && fileId === second.id) {
        throw new Error('injected second-part failure');
      }
      return originalGet(fileId);
    });
    const saveSpy = vi.spyOn(files, 'save').mockImplementation(async (...args) => {
      const saved = await originalSave(...args);
      stagedFileId = saved.id;
      return saved;
    });

    try {
      const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
        content: [
          {
            type: 'image',
            source: { kind: 'base64', media_type: 'image/png', data: solidPng(3600, 1800).toString('base64') },
          },
          { type: 'image', source: { kind: 'file', file_id: second.id } },
        ],
      });

      expect(submitted.body.code).not.toBe(0);
      expect(stagedFileId).toBeDefined();
      if (stagedFileId === undefined) throw new Error('expected a staged upload');
      await expect(originalGet(stagedFileId)).rejects.toMatchObject({
        code: 'file.not_found',
      });
    } finally {
      getSpy.mockRestore();
      saveSpy.mockRestore();
    }
  });

  it('carries an uncompressed uploaded image into the prompt as an internal kimi-file reference', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    const smallPng = solidPng(10, 10);
    const uploaded = await uploadFile(smallPng, 'image/png', 'small.png');

    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'image', source: { kind: 'file', file_id: uploaded.id } }],
    });
    expect(submitted.body.code).toBe(0);

    const content = submitted.body.data.content as Array<Record<string, unknown>>;
    expect(content).toEqual([
      { type: 'image', source: { kind: 'session_media', file_id: uploaded.id }, name: 'small.png' },
    ]);

    const mediaPath = await expectSessionMedia(server!, id, `${uploaded.id}.png`, smallPng);
    expect(JSON.stringify(normalize(content, { paths: { '<session-media>': mediaPath } }))).not.toContain('<session-media>');

    expect(JSON.stringify(content)).not.toContain('kimi-file://');
  });

  it('accepts a stored session-media reference after the transient upload is deleted', async () => {
    await writeConfigToml(home as string, PROMPT_TOML_NO_DEFAULT);
    await server!.core.accessor.get(IConfigService).reload();
    const id = await createSession(home as string);
    await createMainAgent(id);
    const smallPng = solidPng(10, 10);
    const uploaded = await uploadFile(smallPng, 'image/png', 'small.png');

    const first = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'image', source: { kind: 'file', file_id: uploaded.id } }],
    });
    expect(first.body.code).toBe(0);
    await expectSessionMedia(server!, id, `${uploaded.id}.png`, smallPng);
    await server!.core.accessor.get(IFileService).delete(uploaded.id);

    const replayed = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [
        { type: 'text', text: 'replay the stored image' },
        { type: 'image', source: { kind: 'session_media', file_id: uploaded.id } },
      ],
    });

    expect(replayed.body.code).toBe(0);
    expect(replayed.body.data.content).toEqual([
      { type: 'text', text: 'replay the stored image' },
      { type: 'image', source: { kind: 'session_media', file_id: uploaded.id }, name: 'small.png' },
    ]);

    const session = getLiveSessionById(server!.core.accessor, id);
    const main = session!.accessor.get(IAgentLifecycleService).handleOf('main')!;
    await vi.waitFor(() => {
      const replayedMessage = main.accessor
        .get(IAgentLoopService)
        .messages()
        .find(
          (message) =>
            message.role === 'user' &&
            message.content.some(
              (part) => part.type === 'text' && part.text === 'replay the stored image',
            ),
        );
      expect(replayedMessage).toBeDefined();
      expect(replayedMessage!.content).toContainEqual({
        type: 'image_url',
        imageUrl: { url: `kimi-file://${uploaded.id}`, id: uploaded.id, name: 'small.png' },
      });
    });
  });

  it('keeps the upload-backed reference when the session media dir is not writable', async () => {
    if (process.getuid?.() === 0) return;
    const id = await createSession(home as string);
    await createMainAgent(id);
    const smallPng = solidPng(10, 10);
    const uploaded = await uploadFile(smallPng, 'image/png', 'small.png');

    const mediaDir = sessionMediaDir(server!, id);
    await mkdir(mediaDir, { recursive: true });
    await chmod(mediaDir, 0o555);
    try {
      const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
        content: [{ type: 'image', source: { kind: 'file', file_id: uploaded.id } }],
      });
      expect(submitted.body.code).toBe(0);

      const session = getLiveSessionById(server!.core.accessor, id);
      const main = session!.accessor.get(IAgentLifecycleService).handleOf('main')!;
      await vi.waitFor(() => {
        const message = main.accessor
          .get(IAgentLoopService)
          .messages()
          .find((m) => m.role === 'user' && m.content.some((part) => part.type === 'image_url'));
        expect(message).toBeDefined();
        expect(message!.content).toContainEqual({
          type: 'image_url',
          imageUrl: { url: `kimi-file://${uploaded.id}`, name: 'small.png' },
        });
      });

      const cacheDir = server!.core.accessor.get(IBootstrapService).cacheDir;
      await expect(readFile(join(cacheDir, `${uploaded.id}.png`))).rejects.toThrow();
    } finally {
      await chmod(mediaDir, 0o755);
    }
  });

  it('stores inline base64 image prompts losslessly in session media', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    const bigPng = solidPng(3600, 1800);

    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [
        {
          type: 'image',
          source: {
            kind: 'base64',
            media_type: 'image/png',
            data: bigPng.toString('base64'),
          },
        },
      ],
    });
    expect(submitted.body.code).toBe(0);

    const content = submitted.body.data.content as PromptContentPart[];
    expect(content).toHaveLength(1);
    const image = content[0];
    if (image?.type !== 'image' || image.source.kind !== 'session_media') {
      throw new Error('expected session media image');
    }
    const mediaPath = join(sessionMediaDir(server!, id), `${image.source.file_id}.png`);
    expect(await readFileEventually(mediaPath)).toEqual(bigPng);
    expect(pngDimensions(await readFile(mediaPath))).toEqual({ width: 3600, height: 1800 });
  });

  it('keeps the original prompt image in session media even when [image] max_edge_px is smaller', async () => {
    await writeConfigToml(home as string, `${PROMPT_TOML}\n[image]\nmax_edge_px = 1200\n`);
    await (server as RunningServer).core.accessor.get(IConfigService).reload();
    const id = await createSession(home as string);
    await createMainAgent(id);
    const bigPng = solidPng(3600, 1800);

    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [
        {
          type: 'image',
          source: { kind: 'base64', media_type: 'image/png', data: bigPng.toString('base64') },
        },
      ],
    });
    expect(submitted.body.code).toBe(0);

    const image = (submitted.body.data.content as PromptContentPart[])[0];
    if (image?.type !== 'image' || image.source.kind !== 'session_media') {
      throw new Error('expected session media image');
    }
    const mediaPath = join(sessionMediaDir(server!, id), `${image.source.file_id}.png`);
    expect(await readFileEventually(mediaPath)).toEqual(bigPng);
  });

  function avifBytes(): Buffer {
    const buf = Buffer.alloc(24);
    buf.writeUInt32BE(24, 0);
    buf.write('ftyp', 4, 'latin1');
    buf.write('avif', 8, 'latin1');
    buf.write('avif', 16, 'latin1');
    return buf;
  }

  it('replaces an inline base64 image in an unsupported format with a text notice', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);

    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [
        {
          type: 'image',
          source: {
            kind: 'base64',
            media_type: 'image/png',
            data: avifBytes().toString('base64'),
          },
        },
      ],
    });
    expect(submitted.body.code).toBe(0);

    const content = submitted.body.data.content as PromptContentPart[];
    expect(content).toHaveLength(1);
    const notice = content[0];
    if (notice?.type !== 'text') throw new Error('expected a text notice');
    expect(notice.text).toContain('image/avif');
  });

  function heicBytes(): Buffer {
    const buf = Buffer.alloc(24);
    buf.writeUInt32BE(24, 0);
    buf.write('ftyp', 4, 'latin1');
    buf.write('heic', 8, 'latin1');
    buf.write('heic', 16, 'latin1');
    return buf;
  }

  it('keeps an inline image whose format the session model provider accepts', async () => {
    await writeConfigToml(home as string, PROMPT_TOML_KIMI_VISION);
    await (server as RunningServer).core.accessor.get(IConfigService).reload();
    const id = await createSession(home as string);
    await createMainAgent(id);
    await setSessionModel(id, 'kimi-vision');

    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [
        {
          type: 'image',
          source: {
            kind: 'base64',
            media_type: 'image/heic',
            data: heicBytes().toString('base64'),
          },
        },
      ],
    });
    expect(submitted.body.code).toBe(0);

    const content = submitted.body.data.content as PromptContentPart[];
    expect(content).toHaveLength(1);
    expect(content[0]?.type).toBe('image');
  });

  it('gates media against the model selected by the same prompt request', async () => {
    await writeConfigToml(home as string, PROMPT_TOML_KIMI_VISION);
    await (server as RunningServer).core.accessor.get(IConfigService).reload();
    const id = await createSession(home as string);
    await createMainAgent(id);
    await setSessionModel(id, 'stub');

    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      model: 'kimi-vision',
      content: [
        {
          type: 'image',
          source: {
            kind: 'base64',
            media_type: 'image/heic',
            data: heicBytes().toString('base64'),
          },
        },
      ],
    });
    expect(submitted.body.code).toBe(0);

    const content = submitted.body.data.content as PromptContentPart[];
    expect(content).toHaveLength(1);
    expect(content[0]?.type).toBe('image');
  });

  it('gates a first-prompt image against the configured default model before any model binds', async () => {
    await writeConfigToml(home as string, PROMPT_TOML_KIMI_VISION_DEFAULT);
    await (server as RunningServer).core.accessor.get(IConfigService).reload();
    const id = await createSession(home as string);
    await createMainAgent(id);

    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [
        {
          type: 'image',
          source: {
            kind: 'base64',
            media_type: 'image/heic',
            data: heicBytes().toString('base64'),
          },
        },
      ],
    });
    expect(submitted.body.code).toBe(0);

    const content = submitted.body.data.content as PromptContentPart[];
    expect(content).toHaveLength(1);
    expect(content[0]?.type).toBe('image');
  });

  it('gates media against the default model bound when the session was created', async () => {
    await writeConfigToml(home as string, PROMPT_TOML_KIMI_VISION_DEFAULT);
    await (server as RunningServer).core.accessor.get(IConfigService).reload();
    const id = await createSession(home as string);

    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [
        {
          type: 'image',
          source: {
            kind: 'base64',
            media_type: 'image/heic',
            data: heicBytes().toString('base64'),
          },
        },
      ],
    });
    expect(submitted.body.code).toBe(0);

    const content = submitted.body.data.content as PromptContentPart[];
    expect(content).toHaveLength(1);
    expect(content[0]?.type).toBe('image');
  });

  it('replaces an uploaded image file in an unsupported format with a text notice', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    const form = new FormData();
    form.set('file', new Blob([avifBytes()], { type: 'image/avif' }), 'photo.avif');
    const uploadRes = await fetch(`${base}/api/v1/files`, {
      method: 'POST',
      headers: authHeaders(server as RunningServer),
      body: form,
    } as never);
    const uploaded = (await uploadRes.json()) as Envelope<{ id: string }>;
    expect(uploaded.code).toBe(0);

    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'image', source: { kind: 'file', file_id: uploaded.data.id }, name: 'renamed.avif' }],
    });
    expect(submitted.body.code).toBe(0);

    const content = submitted.body.data.content as PromptContentPart[];
    expect(content).toHaveLength(1);
    const notice = content[0];
    if (notice?.type !== 'text') throw new Error('expected a text notice');
    expect(notice.text).toContain('image/avif');
    expect(notice.text).toContain('renamed.avif');
    expect(notice.text).not.toContain('photo.avif');
  });

  it('replaces a remote image URL with an unsupported extension with a text notice', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);

    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'image', source: { kind: 'url', url: 'https://example.com/pic.avif' } }],
    });
    expect(submitted.body.code).toBe(0);

    const content = submitted.body.data.content as PromptContentPart[];
    expect(content).toHaveLength(1);
    const notice = content[0];
    if (notice?.type !== 'text') throw new Error('expected a text notice');
    expect(notice.text).toContain('image/avif');
    expect(notice.text).toContain('https://example.com/pic.avif');
  });

  async function uploadFile(
    bytes: Buffer,
    mediaType: string,
    name: string,
  ): Promise<{ id: string; size: number }> {
    const form = new FormData();
    form.set('file', new Blob([bytes], { type: mediaType }), name);
    const uploadRes = await fetch(`${base}/api/v1/files`, {
      method: 'POST',
      headers: authHeaders(server as RunningServer),
      body: form,
    } as never);
    const uploaded = (await uploadRes.json()) as Envelope<{ id: string; size: number }>;
    expect(uploaded.code).toBe(0);
    return uploaded.data;
  }

  function attachedPathFrom(notice: string): string {
    const match = /bytes\): (.+) — open it with the Read tool$/.exec(notice);
    expect(match).not.toBeNull();
    return match![1]!;
  }

  it('materializes an arbitrary file attachment into the session attachments dir', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    const pdfBytes = Buffer.from('%PDF-1.4 fake pdf bytes');
    const uploaded = await uploadFile(pdfBytes, 'application/pdf', 'report.pdf');

    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [
        { type: 'text', text: 'summarize this' },
        { type: 'file', file_id: uploaded.id, name: 'report.pdf', media_type: 'application/pdf', size: pdfBytes.length },
      ],
    });
    expect(submitted.body.code).toBe(0);

    const content = submitted.body.data.content as Array<{ type: string; text?: string }>;
    expect(content).toHaveLength(2);
    expect(content[0]).toEqual({ type: 'text', text: 'summarize this' });
    const notice = content[1];
    expect(notice?.type).toBe('text');
    expect(notice?.text).toContain('Attached file "report.pdf"');
    expect(notice?.text).toContain('application/pdf');
    expect(notice?.text).toContain(`${pdfBytes.length} bytes`);
    const attachedPath = attachedPathFrom(notice?.text ?? '');
    expect(attachedPath).toContain(`${sep}attachments${sep}`);
    expect(attachedPath.endsWith(`${uploaded.id}-report.pdf`)).toBe(true);
    expect((await realpath(attachedPath)).startsWith(await realpath(home as string))).toBe(true);
    expect(await readFile(attachedPath)).toEqual(pdfBytes);
  });

  it('materializes an uploaded SVG image as a path-referenced attachment', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    const svgBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>');
    const uploaded = await uploadFile(svgBytes, 'image/svg+xml', 'vector.svg');

    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'image', source: { kind: 'file', file_id: uploaded.id } }],
    });
    expect(submitted.body.code).toBe(0);

    const content = submitted.body.data.content as Array<{ type: string; text?: string }>;
    expect(content).toHaveLength(1);
    const notice = content[0];
    expect(notice?.type).toBe('text');
    expect(notice?.text).not.toContain('[Image omitted');
    expect(notice?.text).toContain('"vector.svg"');
    expect(notice?.text).toContain('image/svg+xml');
    const attachedPath = attachedPathFrom(notice?.text ?? '');
    expect(attachedPath).toContain(`${sep}attachments${sep}`);
    expect(attachedPath.endsWith(`${uploaded.id}-vector.svg`)).toBe(true);
    expect(await readFile(attachedPath)).toEqual(svgBytes);
  });

  it('persists an inline base64 image in an unsupported format as a path-referenced attachment', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    const data = avifBytes();

    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [
        {
          type: 'image',
          name: 'scan.avif',
          source: {
            kind: 'base64',
            media_type: 'image/avif',
            data: data.toString('base64'),
          },
        },
      ],
    });
    expect(submitted.body.code).toBe(0);

    const content = submitted.body.data.content as Array<{ type: string; text?: string }>;
    expect(content).toHaveLength(1);
    const notice = content[0];
    expect(notice?.type).toBe('text');
    expect(notice?.text).not.toContain('[Image omitted');
    expect(notice?.text).toContain('"scan.avif"');
    expect(notice?.text).toContain('image/avif');
    const attachedPath = attachedPathFrom(notice?.text ?? '');
    expect(attachedPath).toContain(`${sep}attachments${sep}`);
    expect(attachedPath.endsWith('-scan.avif')).toBe(true);
    expect(await readFile(attachedPath)).toEqual(data);
  });

  it('sanitizes an attachment file name before materializing it', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    const scriptBytes = Buffer.from('#!/bin/sh\necho hi');
    const uploaded = await uploadFile(scriptBytes, 'text/plain', '../../etc/evil.sh');

    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [
        { type: 'file', file_id: uploaded.id, name: '../../etc/evil.sh', media_type: 'text/plain', size: scriptBytes.length },
      ],
    });
    expect(submitted.body.code).toBe(0);

    const content = submitted.body.data.content as Array<{ type: string; text?: string }>;
    expect(content).toHaveLength(1);
    const attachedPath = attachedPathFrom(content[0]?.text ?? '');
    expect(dirname(attachedPath).endsWith(`${sep}attachments`)).toBe(true);
    expect((await realpath(attachedPath)).startsWith(await realpath(home as string))).toBe(true);
    expect(await readFile(attachedPath)).toEqual(scriptBytes);
  });

  it('attaches a server-local file by path without copying it', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    const outside = await mkdtemp(join(tmpdir(), 'kimi-attach-path-'));
    try {
      const sourcePath = join(outside, 'notes.txt');
      const bytes = Buffer.from('path attachment body');
      await writeFile(sourcePath, bytes);

      const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
        content: [
          { type: 'text', text: 'read this' },
          { type: 'file', path: sourcePath },
        ],
      });
      expect(submitted.body.code).toBe(0);

      const content = submitted.body.data.content as Array<{ type: string; text?: string }>;
      expect(content).toHaveLength(2);
      expect(content[0]).toEqual({ type: 'text', text: 'read this' });
      expect(content[1]).toEqual({
        type: 'text',
        text: `Attached file "notes.txt" (application/octet-stream, ${bytes.length} bytes): ${sourcePath} — open it with the Read tool`,
      });

      const session = getLiveSessionById(server!.core.accessor, id);
      const attachmentsDir = join(session!.accessor.get(ISessionContext).sessionDir, 'attachments');
      await expect(readdir(attachmentsDir)).rejects.toMatchObject({ code: 'ENOENT' });

      const main = session!.accessor.get(IAgentLifecycleService).handleOf('main')!;
      await vi.waitFor(() => {
        const memory = main.accessor.get(IAgentLoopService).messages();
        const promptMessage = memory.find((entry) => entry.attributes?.origin?.kind === 'user');
        expect(promptMessage?.attributes?.origin).toEqual({
          kind: 'user',
          attachments: [
            {
              name: 'notes.txt',
              mediaType: 'application/octet-stream',
              size: bytes.length,
              path: sourcePath,
            },
          ],
        });
      });
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('rejects a relative attachment path', async () => {
    const id = await createSession(home as string);

    const { body } = await call<null>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'file', path: 'relative/notes.txt' }],
    });
    expect(body.code).toBe(40001);
  });

  it('rejects a sensitive attachment path', async () => {
    const id = await createSession(home as string);
    const secretPath = join(home as string, '.env');
    await writeFile(secretPath, 'TOKEN=secret');

    const { body } = await call<null>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'file', path: secretPath }],
    });
    expect(body.code).toBe(40001);
  });

  it('rejects a missing attachment path with 40407', async () => {
    const id = await createSession(home as string);

    const { body } = await call<null>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'file', path: join(home as string, 'nope.txt') }],
    });
    expect(body.code).toBe(40407);
  });

  it('rejects a symlink pointing at a sensitive file', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    const secretPath = join(home as string, '.env');
    await writeFile(secretPath, 'TOKEN=secret');
    const linkPath = join(home as string, 'innocent.txt');
    await symlink(secretPath, linkPath);

    const { body } = await call<null>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'file', path: linkPath }],
    });
    expect(body.code).toBe(40001);
  });

  it('rejects path attachments on a non-local environment before touching the filesystem', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    const session = getLiveSessionById(server!.core.accessor, id);
    const workspaceId = session!.accessor.get(ISessionContext).workspaceId;
    const main = session!.accessor.get(IAgentLifecycleService).handleOf('main')!;
    main.accessor.get(IAgentStateService).set(environmentBindingKey, {
      environmentId: 'fake-remote',
    });

    const sourcePath = join(home as string, 'note.txt');
    await writeFile(sourcePath, 'x');
    const existing = await call<null>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'file', path: sourcePath }],
    });
    expect(existing.body.code).toBe(40001);
    expect(existing.body.msg).toContain('local environment');

    const missing = await call<null>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'file', path: join(home as string, 'nope.txt') }],
    });
    expect(missing.body.code).toBe(40001);

    const remoteRoot = await realpath(await mkdtemp(join(tmpdir(), 'kimi-prompt-fake-remote-')));
    try {
      const instance = server!.core.accessor.get(IProjectInstanceManager).get(workspaceId);
      const fake = new FakeEnvironment(
        { environmentId: 'fake-remote', generation: 'fake-generation' },
        { capabilities: ['fs'], pathClass: process.platform === 'win32' ? 'win32' : 'posix' },
      );
      server!.core.accessor.get(IEnvironmentService).register(Object.assign(fake, {
        fs: new HostFileSystem(),
        host: { ...fake.host, tempDir: join(remoteRoot, 'remote-tmp') },
      }));

      const uploadBytes = Buffer.from('upload unaffected');
      const uploaded = await uploadFile(uploadBytes, 'text/plain', 'up.txt');
      const upload = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
        content: [
          {
            type: 'file',
            file_id: uploaded.id,
            name: 'up.txt',
            media_type: 'text/plain',
            size: uploadBytes.length,
          },
        ],
      });
      expect(upload.body.code).toBe(0);
      const content = upload.body.data.content as Array<{ type: string; text?: string }>;
      const attachedPath = attachedPathFrom(content[0]?.text ?? '');
      expect(dirname(attachedPath)).toBe(join(remoteRoot, 'remote-tmp', 'kimi-code', 'attachments'));
      expect(await readFile(attachedPath)).toEqual(uploadBytes);
    } finally {
      await rm(remoteRoot, { recursive: true, force: true });
    }
  });

  async function createRemoteBoundSession(): Promise<{ id: string; remoteTempDir: string; dispose(): Promise<void> }> {
    const remoteRoot = await realpath(await mkdtemp(join(tmpdir(), 'kimi-prompt-remote-')));
    const remoteTempDir = join(remoteRoot, 'remote-tmp');
    const provider = await server!.core.accessor.get(IEnvironmentService).addProvider({
      id: 'prompt-remote-provider',
      attach: async (host) => {
        const fake = new FakeEnvironment(
          { environmentId: 'remote-test', generation: 'remote-generation' },
          { capabilities: ['fs', 'process'], pathClass: process.platform === 'win32' ? 'win32' : 'posix' },
        );
        const environment = Object.assign(fake, {
          fs: new HostFileSystem(),
          process: new HostProcessService(),
          host: { ...fake.host, tempDir: remoteTempDir },
        });
        const registration = host.registerEnvironment(environment);
        return { dispose: () => registration.remove() };
      },
    });
    let handle;
    try {
      handle = await server!.core.accessor.get(ISessionManager).create({
        workDir: remoteRoot,
        environmentId: 'remote-test',
        environmentCwd: remoteRoot,
      });
    } catch (error) {
      await provider.dispose();
      await rm(remoteRoot, { recursive: true, force: true });
      throw error;
    }
    return {
      id: handle.accessor.get(ISessionContext).sessionId,
      remoteTempDir,
      dispose: async () => {
        await provider.dispose();
        await rm(remoteRoot, { recursive: true, force: true });
      },
    };
  }

  async function expectNoLocalAttachments(sessionId: string): Promise<void> {
    const session = getLiveSessionById(server!.core.accessor, sessionId);
    const localAttachmentsDir = join(session!.accessor.get(ISessionContext).sessionDir, 'attachments');
    await expect(readdir(localAttachmentsDir)).rejects.toMatchObject({ code: 'ENOENT' });
  }

  it('materializes file_id attachments into the bound environment tempDir, never the server-local session dir', async () => {
    const remote = await createRemoteBoundSession();
    const id = remote.id;
    try {
      const pdfBytes = Buffer.from('%PDF-1.4 fake pdf bytes');
      const uploaded = await uploadFile(pdfBytes, 'application/pdf', 'report.pdf');

      const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
        content: [
          { type: 'text', text: 'summarize this' },
          { type: 'file', file_id: uploaded.id, name: 'report.pdf', media_type: 'application/pdf', size: pdfBytes.length },
        ],
      });
      expect(submitted.body.code).toBe(0);

      const content = submitted.body.data.content as Array<{ type: string; text?: string }>;
      expect(content).toHaveLength(2);
      const attachedPath = attachedPathFrom(content[1]?.text ?? '');
      expect(dirname(attachedPath)).toBe(join(remote.remoteTempDir, 'kimi-code', 'attachments'));
      expect(attachedPath.endsWith(`${uploaded.id}-report.pdf`)).toBe(true);
      expect(await readFile(attachedPath)).toEqual(pdfBytes);

      await expectNoLocalAttachments(id);
    } finally {
      await remote.dispose();
    }
  });

  it('fails loudly instead of writing the server-local disk when the environment fs write fails', async () => {
    const id = await createSession(home as string);
    const remoteRoot = await realpath(await mkdtemp(join(tmpdir(), 'kimi-prompt-broken-remote-')));
    const session = getLiveSessionById(server!.core.accessor, id);
    const workspaceId = session!.accessor.get(ISessionContext).workspaceId;
    try {
      const instance = server!.core.accessor.get(IProjectInstanceManager).get(workspaceId);
      const fake = new FakeEnvironment(
        { environmentId: 'broken-remote', generation: 'broken-generation' },
        { capabilities: ['fs'] },
      );
      server!.core.accessor.get(IEnvironmentService).register(Object.assign(fake, {
        fs: Object.assign(new HostFileSystem(), {
          mkdir: async () => {
            throw new Error('remote fs unavailable');
          },
        }),
        host: { ...fake.host, tempDir: join(remoteRoot, 'remote-tmp') },
      }));
      await createMainAgent(id);
      const main = session!.accessor.get(IAgentLifecycleService).handleOf('main')!;
      main.accessor.get(IAgentStateService).set(environmentBindingKey, {
        environmentId: 'broken-remote',
      });

      const bytes = Buffer.from('%PDF-1.4 fake pdf bytes');
      const uploaded = await uploadFile(bytes, 'application/pdf', 'report.pdf');
      const submitted = await call<null>('POST', `/api/v1/sessions/${id}/prompts`, {
        content: [
          { type: 'file', file_id: uploaded.id, name: 'report.pdf', media_type: 'application/pdf', size: bytes.length },
        ],
      });
      expect(submitted.body.code).not.toBe(0);

      await expectNoLocalAttachments(id);
      await expect(readdir(join(remoteRoot, 'remote-tmp'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(remoteRoot, { recursive: true, force: true });
    }
  });

  it('says why files, attachments and skills are unavailable while the remote environment is offline or gone', async () => {
    const remote = await createRemoteBoundSession();
    const bytes = Buffer.from('%PDF-1.4 fake pdf bytes');
    const uploaded = await uploadFile(bytes, 'application/pdf', 'report.pdf');
    const attachment = { type: 'file', file_id: uploaded.id, name: 'report.pdf', media_type: 'application/pdf', size: bytes.length };
    const requests: Array<[string, object]> = [
      ['fs:list', { path: '.' }],
      ['prompts', { content: [attachment] }],
      ['skills/write-goal:activate', { attachments: [attachment] }],
    ];
    const answers = () => Promise.all(requests.map(async ([path, body]) => {
      const answer = await call<unknown>('POST', `/api/v1/sessions/${remote.id}/${path}`, body);
      return [answer.body.code, answer.body.msg];
    }));
    const environment = server!.core.accessor.get(IEnvironmentService).current('remote-test') as FakeEnvironment;

    environment.setStatus('disconnected');
    expect(await answers()).toEqual(requests.map(() => [40926, 'environment remote-test is disconnected']));

    environment.setStatus('ready');
    expect((await call<unknown>('POST', `/api/v1/sessions/${remote.id}/fs:list`, { path: '.' })).body.code).toBe(0);

    await remote.dispose();
    expect(await answers()).toEqual(requests.map(() => [40420, 'environment remote-test does not exist']));
    await expectNoLocalAttachments(remote.id);
  });

  it('rejects an upload file part missing metadata', async () => {
    const id = await createSession(home as string);
    const uploaded = await uploadFile(Buffer.from('x'), 'text/plain', 'x.txt');

    const { body } = await call<null>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'file', file_id: uploaded.id }],
    });
    expect(body.code).toBe(40001);
  });

  it('rejects a file part carrying both file_id and path', async () => {
    const id = await createSession(home as string);
    const sourcePath = join(home as string, 'both.txt');
    await writeFile(sourcePath, 'x');
    const uploaded = await uploadFile(Buffer.from('x'), 'text/plain', 'x.txt');

    const { body } = await call<null>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [
        {
          type: 'file',
          file_id: uploaded.id,
          path: sourcePath,
          name: 'both.txt',
          media_type: 'text/plain',
          size: 1,
        },
      ],
    });
    expect(body.code).toBe(40001);
  });

  it('carries a server-local image by path as an internal kimi-file reference', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    const outside = await mkdtemp(join(tmpdir(), 'kimi-attach-img-'));
    try {
      const smallPng = solidPng(10, 10);
      const sourcePath = join(outside, 'small.png');
      await writeFile(sourcePath, smallPng);

      const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
        content: [{ type: 'image', source: { kind: 'path', path: sourcePath } }],
      });
      expect(submitted.body.code).toBe(0);

      const content = submitted.body.data.content as Array<Record<string, unknown>>;
      expect(content).toHaveLength(1);
      const image = content[0] as { type: string; source: { kind: string; file_id: string } };
      expect(image.type).toBe('image');
      expect(image.source.kind).toBe('session_media');
      await expectSessionMedia(server!, id, `${image.source.file_id}.png`, smallPng);
      expect(JSON.stringify(content)).not.toContain('kimi-file://');
      expect(JSON.stringify(normalize(content, { paths: { '<source>': sourcePath } }))).not.toContain('<source>');
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('stores a server-local image by path losslessly in session media', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    const outside = await mkdtemp(join(tmpdir(), 'kimi-attach-big-'));
    try {
      const bigPng = solidPng(3600, 1800);
      const sourcePath = join(outside, 'big.png');
      await writeFile(sourcePath, bigPng);

      const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
        content: [{ type: 'image', source: { kind: 'path', path: sourcePath } }],
      });
      expect(submitted.body.code).toBe(0);

      const content = submitted.body.data.content as Array<Record<string, unknown>>;
      expect(content).toHaveLength(1);
      const image = content[0] as { type: string; source: { kind: string; file_id: string } };
      expect(image.type).toBe('image');
      expect(image.source.kind).toBe('session_media');
      const mediaPath = join(sessionMediaDir(server!, id), `${image.source.file_id}.png`);
      expect(await readFileEventually(mediaPath)).toEqual(bigPng);
      expect(pngDimensions(await readFile(mediaPath))).toEqual({ width: 3600, height: 1800 });

      const session = getLiveSessionById(server!.core.accessor, id);
      const originalsDir = join(session!.accessor.get(ISessionContext).sessionDir, 'media-originals');
      await expect(readdir(originalsDir)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('carries a server-local video by path as an internal kimi-file reference', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    const outside = await mkdtemp(join(tmpdir(), 'kimi-attach-vid-'));
    try {
      const videoBytes = Buffer.from('tiny fake mp4 bytes');
      const sourcePath = join(outside, 'clip.mp4');
      await writeFile(sourcePath, videoBytes);

      const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
        content: [{ type: 'video', source: { kind: 'path', path: sourcePath } }],
      });
      expect(submitted.body.code).toBe(0);

      const content = submitted.body.data.content as Array<Record<string, unknown>>;
      expect(content).toHaveLength(1);
      const video = content[0] as { type: string; source: { kind: string; file_id: string } };
      expect(video.type).toBe('video');
      expect(video.source.kind).toBe('session_media');
      await expectSessionMedia(server!, id, `${video.source.file_id}.mp4`, videoBytes);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('rejects a mis-kinded server-local media path', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    const sourcePath = join(home as string, 'notes.txt');
    await writeFile(sourcePath, 'plain text');

    const { body } = await call<null>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'video', source: { kind: 'path', path: sourcePath } }],
    });
    expect(body.code).toBe(40001);
  });

  it('rejects an over-limit server-local image with 40001', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);
    const sourcePath = join(home as string, 'huge.png');
    const handle = await open(sourcePath, 'w');
    await handle.truncate(MAX_IMAGE_DECODE_BYTES + 1);
    await handle.close();

    const { body } = await call<null>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'image', source: { kind: 'path', path: sourcePath } }],
    });
    expect(body.code).toBe(40001);
  });

  it('returns 40402 when aborting a prompt that already settled', async () => {
    const restoreModel = stubUnreachableModel();
    try {
      const id = await createSession(home as string);
      await createMainAgent(id);

      const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
        content: [{ type: 'text', text: 'hello' }],
      });
      const promptId = submitted.body.data.prompt_id;
      const session = getLiveSessionById(server!.core.accessor, id)!;
      const agent = session.accessor.get(IAgentLifecycleService).handleOf('main')!;
      const loop = agent.accessor.get(IAgentLoopService);
      await vi.waitFor(() => {
        expect(['completed', 'failed', 'cancelled', 'blocked']).toContain(loop.promptSnapshot(promptId)?.state);
      });

      const aborted = await call<{ aborted: boolean }>(
        'POST',
        `/api/v1/sessions/${id}/prompts/${promptId}:abort`,
      );
      expect(aborted.body.code).toBe(40402);
    } finally {
      restoreModel();
    }
  });

  it('returns 40402 when aborting an unknown prompt', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);

    const { body } = await call<null>(
      'POST',
      `/api/v1/sessions/${id}/prompts/prompt_does_not_exist:abort`,
    );
    expect(body.code).toBe(40402);
  });

  it('returns 40401 for an unknown session', async () => {
    const { body } = await call<null>('POST', '/api/v1/sessions/nope/prompts', {
      content: [{ type: 'text', text: 'hello' }],
    });
    expect(body.code).toBe(40401);
  });

  it('lists prompts for a persisted session with no live handle (cold resume)', async () => {
    const id = await createSession(home as string);
    await closeSessionById(server!.core.accessor, id);
    expect(getLiveSessionById(server!.core.accessor, id)).toBeUndefined();

    const list = await call<{ active: PromptItemWire | null; queued: PromptItemWire[] }>(
      'GET',
      `/api/v1/sessions/${id}/prompts`,
    );
    expect(list.body.code).toBe(0);
    expect(list.body.data.active).toBeNull();
    expect(list.body.data.queued).toEqual([]);
  });

  it('routes a submitted prompt to the agent named by agent_id (BTW side channel)', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);

    const session = getLiveSessionById(server!.core.accessor, id);
    if (session === undefined) throw new Error(`session ${id} not found`);
    const lifecycle = session.accessor.get(IAgentLifecycleService);
    const mainHandle = lifecycle.handleOf('main');
    if (mainHandle === undefined) throw new Error('main agent not found');
    const childContext = await lifecycle.fork(agentContextOf(mainHandle));
    const child = lifecycle.handleOf(childContext.agentId)!;

    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'text', text: 'side question' }],
      agent_id: childContext.agentId,
    });
    expect(submitted.body.code).toBe(0);

    const contextHasUserText = (
      handle: { accessor: { get: typeof child.accessor.get } },
      text: string,
    ): boolean =>
      handle.accessor
        .get(IAgentLoopService)
        .messages()
        .some(
          (m) =>
            m.role === 'user' &&
            m.content.some((p) => p.type === 'text' && p.text === text),
        );

    expect(contextHasUserText(child, 'side question')).toBe(true);

    const main = lifecycle.handleOf('main');
    expect(main).toBeDefined();
    expect(contextHasUserText(main!, 'side question')).toBe(false);
  });

  it('returns 40401 when agent_id names an unknown agent', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);

    const { body } = await call<null>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'text', text: 'hello' }],
      agent_id: 'agent_does_not_exist',
    });
    expect(body.code).toBe(40401);
  });

  it('rebuilds a forked agent named by agent_id after a session reload', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);

    const session = getLiveSessionById(server!.core.accessor, id);
    if (session === undefined) throw new Error(`session ${id} not found`);
    const lifecycle = session.accessor.get(IAgentLifecycleService);
    const childContext = await lifecycle.fork(agentContextOf(lifecycle.handleOf('main')!));

    await closeSessionById(server!.core.accessor, id);
    expect(getLiveSessionById(server!.core.accessor, id)).toBeUndefined();

    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'text', text: 'side question after reload' }],
      agent_id: childContext.agentId,
    });
    expect(submitted.body.code).toBe(0);

    const resumed = getLiveSessionById(server!.core.accessor, id);
    if (resumed === undefined) throw new Error(`session ${id} not live after reload`);
    const rebuilt = resumed.accessor.get(IAgentLifecycleService).handleOf(childContext.agentId);
    expect(rebuilt).toBeDefined();
    const hasText = rebuilt!.accessor
      .get(IAgentLoopService)
      .messages()
      .some(
        (m) =>
          m.role === 'user' &&
          m.content.some((p) => p.type === 'text' && p.text === 'side question after reload'),
      );
    expect(hasText).toBe(true);
  });

  it('rejects a profile on a prompt and points to session creation', async () => {
    const id = await createSession(home as string);

    const { body } = await call<null>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'text', text: 'hello' }],
      profile: 'agent',
    });

    expect(body.code).toBe(40001);
    expect(JSON.stringify(body)).toContain('agent_config.profile');
  });

  it('applies a requested model and thinking effort before the prompt starts', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);

    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'text', text: 'hello' }],
      model: 'stub',
      thinking: 'high',
    });
    expect(submitted.body.code).toBe(0);

    const session = getLiveSessionById(server!.core.accessor, id);
    if (session === undefined) throw new Error(`session ${id} not found`);
    const main = session.accessor.get(IAgentLifecycleService).handleOf('main');
    const profile = main?.accessor.get(IAgentLoopService);
    expect(profile?.data().profileName).toBe('agent');
    expect(profile?.data().thinkingLevel).toBe('high');
  });

  it('applies disabled_tools on the first prompt and replaces them on later prompts', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);

    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'text', text: 'hello' }],
      model: 'stub',
      disabled_tools: ['Bash'],
    });
    expect(submitted.body.code).toBe(0);

    const session = getLiveSessionById(server!.core.accessor, id);
    if (session === undefined) throw new Error(`session ${id} not found`);
    const toolPolicy = session.accessor.get(IAgentLifecycleService).handleOf('main')?.accessor
      .get(IAgentToolPolicyService);
    expect(toolPolicy?.isToolActive('Bash')).toBe(false);
    expect(toolPolicy?.isToolActive('Read')).toBe(true);

    const replaced = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'text', text: 'again' }],
      disabled_tools: ['Write'],
    });
    expect(replaced.body.code).toBe(0);
    expect(toolPolicy?.isToolActive('Bash')).toBe(true);
    expect(toolPolicy?.isToolActive('Write')).toBe(false);

    const cleared = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'text', text: 'once more' }],
      disabled_tools: [],
    });
    expect(cleared.body.code).toBe(0);
    expect(toolPolicy?.isToolActive('Write')).toBe(true);
  });

  it('shares disabled_tools with agents created after the request', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);

    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'text', text: 'hello' }],
      model: 'stub',
      disabled_tools: ['Bash'],
    });
    expect(submitted.body.code).toBe(0);

    const session = getLiveSessionById(server!.core.accessor, id);
    if (session === undefined) throw new Error(`session ${id} not found`);
    await session.accessor.get(IAgentLifecycleService).create({
      binding: {
        profile: 'coder',
        model: 'stub',
      },
    });
    const child = session.accessor.get(IAgentLifecycleService).list().at(-1);
    const childToolPolicy = session.accessor
      .get(IAgentLifecycleService)
      .handleOf(child!.agentId)!
      .accessor.get(IAgentToolPolicyService);
    expect(childToolPolicy.isToolActive('Bash')).toBe(false);
    expect(childToolPolicy.isToolActive('Read')).toBe(true);
  });

  it('rejects disabled_tools before the agent profile is bound', async () => {
    await writeConfigToml(home as string, PROMPT_TOML_NO_DEFAULT);
    await server!.core.accessor.get(IConfigService).reload();
    const id = await createSession(home as string);
    await createMainAgent(id);

    const { body } = await call<null>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'text', text: 'hello' }],
      disabled_tools: ['Bash'],
    });
    expect(body.code).toBe(40001);
  });

  it('persists disabled_tools across a cold resume', async () => {
    const id = await createSession(home as string);
    await createMainAgent(id);

    const submitted = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'text', text: 'hello' }],
      model: 'stub',
      disabled_tools: ['Bash'],
    });
    expect(submitted.body.code).toBe(0);

    await closeSessionById(server!.core.accessor, id);
    expect(getLiveSessionById(server!.core.accessor, id)).toBeUndefined();

    const again = await call<PromptItemWire>('POST', `/api/v1/sessions/${id}/prompts`, {
      content: [{ type: 'text', text: 'again' }],
    });
    expect(again.body.code).toBe(0);

    const session = getLiveSessionById(server!.core.accessor, id);
    if (session === undefined) throw new Error(`session ${id} not found`);
    const toolPolicy = session.accessor.get(IAgentLifecycleService).handleOf('main')?.accessor
      .get(IAgentToolPolicyService);
    expect(toolPolicy?.isToolActive('Bash')).toBe(false);
    expect(toolPolicy?.isToolActive('Read')).toBe(true);
  });
});
