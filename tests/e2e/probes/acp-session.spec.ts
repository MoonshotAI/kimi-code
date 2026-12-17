import { PassThrough } from 'node:stream';

import { createTestHome } from '@moonshot-ai/testkit/fixtures';
import { expect, test as base } from '@playwright/test';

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
  const commands = (sessionId: string) => notify(sessionId, {
    sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'skill:notes', description: 'Write notes' }],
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
    peer, requests, reply, replay, commands, approval,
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

const test = base.extend<{ bare: boolean; editor: ReturnType<typeof editorPeer> & { driver: AcpDriver } }>({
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

for (const bare of [false, true]) {
  test.describe(bare ? 'bare editor' : 'editor with file and terminal support', () => {
    test.use({ bare });

    test('accepts target history before the load response', async ({ editor }) => {
      editor.onLoad = editor.replay;
      await editor.driver.open('b');
      await editor.driver.expectReply('earlier answer');
    });

    test('a reply from an unknown session cannot stand in for the loaded history', async ({ editor }) => {
      editor.onLoad = () => editor.replay('other');
      await expect(async () => {
        await editor.driver.open('b');
        await editor.driver.expectReply('earlier answer');
      }).rejects.toThrow('unexpected session "other"');
    });

    test('a live reply must belong to the session that received the prompt', async ({ editor }) => {
      await editor.driver.open(undefined);
      editor.onPrompt = () => editor.reply('other', 'answer');
      await expect(async () => {
        await editor.driver.send('question');
        await editor.driver.expectReply('answer');
      }).rejects.toThrow('unexpected session "other"');
    });

    test('a command advertised by an unknown session cannot start a turn', async ({ editor }) => {
      await editor.driver.open(undefined);
      editor.commands('other');
      await expect(editor.driver.useSkill('notes')).rejects.toThrow('unexpected session "other"');
      expect(editor.requests).toEqual([]);
    });

    test('retains early commands of a new session and drains late notifications from the session it left', async ({ editor }) => {
      await editor.driver.open(undefined);
      editor.onCreate = (id) => editor.commands(id);
      await editor.driver.newSession();
      editor.onPrompt = (id) => {
        editor.reply('a', 'old answer');
        editor.reply(id, 'new answer');
      };
      await editor.driver.useSkill('notes');
      await editor.driver.waitIdle();
      await editor.driver.expectReply('new answer');
      await editor.driver.expectAbsent('old answer');
      expect(editor.requests).toEqual(['b']);
    });

    test('checks buffered commands against the ID the new session actually returned', async ({ editor }) => {
      await editor.driver.open(undefined);
      editor.onCreate = () => editor.commands('other');
      await expect(editor.driver.newSession()).rejects.toThrow('unexpected session "other"');
    });

    test('returning to a session accepts its replay but not updates from the session just left', async ({ editor }) => {
      await editor.driver.open(undefined);
      await editor.driver.newSession();
      editor.onLoad = (id) => {
        editor.replay(id);
        editor.reply('b', 'not in the replay');
      };
      await editor.driver.openSession('question');
      await editor.driver.expectReply('earlier answer');
      await editor.driver.expectAbsent('not in the replay');
    });

    test('the active session can still ask for and receive a permission decision', async ({ editor }) => {
      await editor.driver.open(undefined);
      editor.onPrompt = editor.approval;
      await editor.driver.send('where am I?');
      await editor.driver.expectApproval({ name: 'Bash', target: 'pwd' });
      await editor.driver.reject();
      expect(editor.answers).toEqual([{ outcome: { outcome: 'selected', optionId: 'reject' } }]);
    });

    test('an approval for another session cannot satisfy the current prompt', async ({ editor }) => {
      await editor.driver.open(undefined);
      editor.onPrompt = () => editor.approval('other');
      await expect(async () => {
        await editor.driver.send('where am I?');
        await editor.driver.expectApproval({ name: 'Bash', target: 'pwd' });
        await editor.driver.reject();
      }).rejects.toThrow('unexpected session "other"');
      await expect.poll(() => editor.answers).toEqual([{ outcome: { outcome: 'cancelled' } }]);
    });

    test('resume must still reject history from the target session', async ({ editor }) => {
      editor.onLoad = (id) => editor.reply(id, 'already shown');
      await expect(editor.driver.open('b', 'resume')).rejects.toThrow(/history updates/);
    });

    test('wrong-session traffic still fails teardown even without a subsequent assertion', async ({ editor }) => {
      await editor.driver.open(undefined);
      editor.reply('other', 'unsolicited reply');
      await expect(editor.driver.close()).rejects.toThrow('unexpected session "other"');
    });
  });
}
