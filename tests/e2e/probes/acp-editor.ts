import { PassThrough } from 'node:stream';

import { createTestHome } from '@moonshot-ai/testkit/fixtures';
import { test as base } from '@playwright/test';

import { AcpDriver } from '../surfaces/acp';

function editorPeer() {
  const stdin = new PassThrough();
  const exit = { code: 0, signal: null };
  const closed = new Promise<typeof exit>((resolve) => stdin.on('end', () => resolve(exit)));
  let output: (text: string) => void;
  const peer = {
    closed, stdin, pid: 0,
    get exited() { return stdin.writableEnded; },
    exit: () => stdin.writableEnded ? exit : undefined,
    stderrTail: () => '',
    networkViolations: async () => [],
    forceKill: () => { stdin.end(); return closed; },
    onOutput(listener: typeof output) {
      output = listener;
      return () => {};
    },
  };
  const send = (message: object) => output(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  const notify = (sessionId: string, update: object) => send({ method: 'session/update', params: { sessionId, update } });
  const reply = (sessionId: string, text: string) => notify(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
  const replay = (id: string) => {
    notify(id, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'question' } });
    reply(id, 'earlier answer');
  };
  const commands = (sessionId: string, name = 'skill:notes') => notify(sessionId, {
    sessionUpdate: 'available_commands_update', availableCommands: [{ name, description: name }],
  });
  const approval = (sessionId: string) => send({
    method: 'session/request_permission', id: 100,
    params: {
      sessionId,
      toolCall: { toolCallId: 'call', title: 'Bash', rawInput: { command: 'pwd' } },
      options: [
        { optionId: 'approve_once', name: 'Allow', kind: 'allow_once' },
        { optionId: 'approve_always', name: 'Always', kind: 'allow_always' },
        { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
      ],
    },
  });
  let current = 'a';
  const requests: string[] = [];
  const script = {
    peer, requests, notify, reply, replay, commands, approval,
    request: (method: string, params: object) => send({ method, id: 100, params }),
    answers: [] as unknown[],
    onLoad: (_id: string) => {},
    onCreate: (_id: string) => {},
    onPrompt: (_id: string) => {},
  };
  stdin.on('data', (data: Buffer) => {
    const { method, params, id, result } = JSON.parse(data.toString()) as {
      method?: string; params: { sessionId: string }; id: number; result?: unknown;
    };
    const respond = (result: object) => send({ id, result });
    if (method === undefined) {
      if (id !== 100) throw new Error(`unexpected response: ${id}`);
      script.answers.push(result);
      return;
    }
    switch (method) {
      case 'initialize':
        respond({ protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, list: {} } } });
        break;
      case 'session/new':
        script.onCreate(current);
        respond({ sessionId: current });
        current = 'b';
        break;
      case 'session/list':
        respond({ sessions: [{ sessionId: 'a', title: 'question', cwd: '/workspace' }] });
        break;
      case 'session/load':
      case 'session/resume':
        script.onLoad(params.sessionId);
        respond({});
        break;
      case 'session/prompt':
        requests.push(params.sessionId);
        script.onPrompt(params.sessionId);
        respond({ stopReason: 'end_turn' });
        break;
      default: throw new Error(`unexpected request: ${method}`);
    }
  });
  return script;
}

export const test = base.extend<{ bare: boolean; editor: ReturnType<typeof editorPeer> & { driver: AcpDriver } }>({
  bare: false,
  editor: async ({ bare }, use) => {
    const home = await createTestHome('acp-session');
    const script = editorPeer();
    const driver = new AcpDriver(script.peer, home, bare, [], undefined, undefined);
    try {
      await use(Object.assign(script, { driver }));
    } finally {
      try {
        await driver.kill();
      } finally {
        await home.remove();
      }
    }
  },
});
