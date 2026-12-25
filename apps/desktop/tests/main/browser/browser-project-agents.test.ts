import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  IAgentLifecycleService, IAgentMcpService, IAgentPermissionModeService, IAgentProfileService, IAgentToolExecutorService, IAgentToolRegistryService, IEventBus, ISessionManager, ISessionMcpHandle,
} from '@moonshot-ai/agent-core-v2';
import { CoreLoopEvent } from '@moonshot-ai/agent-core-v2/agent/loop/coreLoopEvent';
import { ISessionProjectService } from '@moonshot-ai/agent-core-v2/features/project/projectSession';
import { IProjectStoreService } from '@moonshot-ai/agent-core-v2/features/project/projectStore';
import { startServer } from '@moonshot-ai/kap-server';
import { removeDirectory } from '@moonshot-ai/testkit/fixtures';
import { runBrowserAutomation } from '../../../src/main/browser/browser-automation';
import { browserControlOwnership, browserUserTakeoverError } from '../../../src/main/browser/browser-control-ownership';
import { HostBrowserFeature } from '../../../src/engine/browser/browser-feature';
import { createDesktopBrowserHost } from '../../../src/main/browser/browser-host';
import { IHostBrowser } from '../../../src/engine/browser/browser-host-contract';
import type { BrowserControlPresentation } from '../../../src/shared/browser-control';

vi.mock('../../../src/main/browser/browser-automation', () => ({
  isAgentLocalFileAddress: () => false,
  browserTakeoverRefusal: vi.fn(async () => undefined),
  runBrowserAutomation: vi.fn(async (request) => ({ ok: true, operation: request.operation })),
}));

const NAME = 'mcp__desktop_browser__run';

it('drives a page per thread of a project, waits during a takeover and goes on after Hand back', async () => {
  vi.stubEnv('KIMI_CODE_PERSISTENCE_MINIDB_READMODEL', 'false');
  const home = await mkdtemp(join(tmpdir(), 'desktop-browser-project-'));
  const access = createDesktopBrowserHost({ enabled: () => true, onDidChange: () => () => {} }, { enabled: () => true, onDidChange: () => () => {} });
  const server = await startServer({
    hostIdentity: { productName: 'test-host', platform: 'test_platform', version: '0.0.0' },
    homeDir: home, port: 0, logLevel: 'silent', env: { ...process.env }, seeds: [[IHostBrowser, access]], features: [HostBrowserFeature],
  });
  try {
    browserControlOwnership.reset();
    const project = await server.core.accessor.get(IProjectStoreService).create({ name: 'Atlas', workspacePath: home });
    const session = await server.core.accessor.get(ISessionManager).create({ workDir: home, kimiProjectId: project.id });
    expect(session.accessor.get(ISessionProjectService).projectId).toBe(project.id);
    const lifecycle = session.accessor.get(IAgentLifecycleService);
    await session.accessor.get(ISessionMcpHandle).ready;
    const create = async (agentId: string, options: object = {}) => {
      if (lifecycle.handleOf(agentId) === undefined) await lifecycle.create({ agentId, ...options });
      const agent = lifecycle.handleOf(agentId)!;
      vi.spyOn(agent.accessor.get(IAgentProfileService), 'getModelCapabilities').mockReturnValue({
        image_in: true, video_in: false, audio_in: false, thinking: false, tool_use: true, max_context_tokens: 128000, dynamically_loaded_tools: false,
      });
      await agent.accessor.get(IAgentMcpService).waitForInitialLoad();
      agent.accessor.get(IAgentPermissionModeService).setMode('yolo');
      await vi.waitFor(() => expect(agent.accessor.get(IAgentToolRegistryService).resolve(NAME)).toBeDefined());
      return agent;
    };
    const agents = new Map([['main', await create('main')], ['t1', await create('t1', { type: 'independent' })], ['t2', await create('t2', { type: 'independent' })]]);
    const event = (agentId: string, turnId: number, type: 'step.started' | 'turn.ended') => {
      agents.get(agentId)!.accessor.get(IEventBus).publish(new CoreLoopEvent({
        agentId, event: (type === 'turn.ended' ? { type, turnId, reason: 'completed' } : { type, turnId, step: 1, stepId: `${agentId}-${turnId}` }) as never,
      }), lifecycle.get(agentId)!);
    };
    let sequence = 0;
    const call = async (agentId: string, turnId: number, operation: string, args: object = {}) => {
      const result = await agents.get(agentId)!.accessor.get(IAgentToolExecutorService).executor.execute({
        type: 'function', id: `call-${++sequence}`, name: NAME, arguments: JSON.stringify({ protocol: 'kimi.browser/1.0.0', operation, ...args }),
      }, { origin: 'loop', turnId });
      if ('detached' in result) throw new Error('unexpected detached tool result');
      return result.content.map(part => part.type === 'text' ? part.text : '').join('');
    };
    for (const id of agents.keys()) event(id, 1, 'step.started');

    for (const id of ['t1', 't2']) await call(id, 1, 'browser.get_state');
    expect(vi.mocked(runBrowserAutomation).mock.calls.map(args => [args[3], args[5]])).toEqual([
      [{ mainTurnNumber: 1 }, 't1'], [{ mainTurnNumber: 1 }, 't2'],
    ]);

    agents.set('helper', await create('helper', { type: 'sub', labels: { parentAgentId: 't1' } }));
    const held = vi.spyOn(access, 'runHeld');
    await call('helper', 1, 'browser.get_state');
    expect(held.mock.calls[0]![0]).toMatchObject({ agentId: 't1', run: { agentId: 'helper' } });
    agents.delete('helper');

    const page = (agentId: string): BrowserControlPresentation => ({ browserId: `page-${agentId}`, sessionId: session.id, agentId, turnId: `turn-${agentId}`, status: 'running' });
    const everyone = [...agents.keys()].map(page);
    browserControlOwnership.sync(everyone);
    expect(browserControlOwnership.takeOver('page-t1')).toBe(true);
    event('t2', 2, 'step.started');
    event('main', 2, 'step.started');
    expect(browserControlOwnership.isHeld('page-t1')).toBe(true);

    vi.mocked(runBrowserAutomation).mockClear();
    let finished = false;
    const waiting = call('t1', 1, 'browser.get_state').finally(() => { finished = true; });
    await call('t2', 2, 'browser.get_state');
    expect(vi.mocked(runBrowserAutomation)).toHaveBeenCalledTimes(1);
    expect(finished).toBe(false);
    browserControlOwnership.handBack('page-t1');
    expect(await waiting).toContain('browser.get_state');
    expect(vi.mocked(runBrowserAutomation)).toHaveBeenCalledTimes(2);

    vi.mocked(runBrowserAutomation).mockImplementationOnce(async (request) => {
      browserControlOwnership.takeOver('page-t1');
      const error = browserUserTakeoverError();
      return { ok: false, operation: request.operation, error: { code: error.code, message: error.message } };
    });
    const interrupted = call('t1', 1, 'tab.navigate', { tabId: 'tab', url: 'http://localhost:3000/' });
    await vi.waitFor(() => expect(browserControlOwnership.isHeld('page-t1')).toBe(true));
    browserControlOwnership.handBack('page-t1');
    expect(await interrupted).toContain('BROWSER_HANDED_BACK');

    browserControlOwnership.takeOver('page-t1');
    held.mockClear();
    const stopped = call('t1', 1, 'browser.get_state').catch((error: unknown) => String(error));
    await vi.waitFor(() => expect(held).toHaveBeenCalledOnce());
    event('t1', 1, 'turn.ended');
    await stopped;
    expect(browserControlOwnership.isHeld('page-t1')).toBe(false);

    browserControlOwnership.sync(everyone);
    browserControlOwnership.takeOver('page-t2');
    await lifecycle.remove(lifecycle.get('t2')!);
    expect(browserControlOwnership.isHeld('page-t2')).toBe(false);
  } finally {
    browserControlOwnership.reset();
    vi.unstubAllEnvs();
    await server.close();
    access.dispose();
    await removeDirectory(home);
  }
}, 30000);
