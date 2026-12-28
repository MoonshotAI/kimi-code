// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

import ConversationPane from '../../src/renderer/components/chat/ConversationPane.vue';
import { appWorkspace, sessionWorktree, workspaceGitBranches } from '../../src/renderer/client/testing';
import type { AppHost, AppWorkspace } from '../../src/renderer/core/api';
import type { ConversationTurn } from '../../src/renderer/core/conversation/types';
import { within } from './features/helpers/dom';
import { pressKey, settle, typeInto, useLiveUi } from './support/liveUi';

const localProject = appWorkspace('ws-local', { name: 'local-app', root: '/Users/me/local-app' });
const remoteProject: AppWorkspace = { ...appWorkspace('ws-remote', { name: 'trainer', root: '/home/ubuntu/trainer' }), hostId: 'host-gpu' };
const uncheckedProject = appWorkspace('ws-unchecked', { name: 'fresh-clone', root: '/Users/me/fresh-clone' });
const blockedReason = '当前分支禁止直接提交生产配置，请走审批流程。';

let answerTrust: (() => void) | undefined;

const ui = useLiveUi({
  locale: 'zh',
  workspaces: [localProject, remoteProject],
  sessions: [
    { id: 'idle', workspaceId: localProject.id },
    { id: 'creating-worktree', workspaceId: localProject.id },
    { id: 'blocked', workspaceId: localProject.id },
    { id: 'failed', workspaceId: localProject.id },
    { id: 'completed', workspaceId: localProject.id },
  ],
  server: {
    getWorkspaceGitBranches: async () => workspaceGitBranches({ branches: [{ name: 'main', committedAt: '2026-11-18T00:00:00.000Z', remoteRef: 'origin/main' }] }),
    getWorkspaceTrust: (workspaceId: string) => {
      if (workspaceId !== uncheckedProject.id) return Promise.resolve({ trusted: true });
      return new Promise((resolve) => {
        answerTrust = () => resolve({ trusted: true });
      });
    },
  },
});

function serverReportsHosts(...hosts: AppHost[]): Promise<void> {
  ui.server.onEvent({ type: 'hostsChanged', hosts }, { sessionId: '' });
  return settle();
}

function gpuHost(extra: Partial<AppHost> = {}): AppHost {
  return { id: 'host-gpu', name: 'GPU 开发机', host: 'ubuntu@10.0.0.8', status: 'ready', ...extra };
}

async function showNewChat(workspaceId?: string) {
  const picked: string[] = [];
  let addRequests = 0;
  await ui.openNewChat(workspaceId);
  const { screen } = await ui.mount(ConversationPane, {
    supportsReplyFeedback: false,
    status: { cwd: '/Users/me/local-app', modelId: 'kimi-k3', contextUsage: 0, tokenUsage: { input: 0, output: 0 } },
    working: false,
    onSelectWorkspace: (id: string) => picked.push(id),
    onAddWorkspace: () => { addRequests += 1; },
  });
  return { screen, picked, addRequests: () => addRequests };
}

async function showSession(sessionId: string, turns: readonly ConversationTurn[] = []) {
  await ui.openSession(sessionId);
  ui.server.onConversation?.(sessionId, 'main', { type: 'turns', turns, has_more: false });
  await settle();
  const { screen } = await ui.mount(ConversationPane, {
    sessionId,
    supportsReplyFeedback: false,
    status: { cwd: '/Users/me/local-app', modelId: 'kimi-k3', contextUsage: 0, tokenUsage: { input: 0, output: 0 } },
    working: false,
  });
  return screen;
}

function endedTurn(extra: Partial<ConversationTurn>): ConversationTurn {
  return { turn_id: 'turn-1', ordinal: 1, kind: 'agent', status: 'ended', started_at: '2026-11-18T00:00:00.000Z', steps: [], items: [], ...extra };
}

function follows(earlier: Element, later: Element): boolean {
  return (earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

describe('new chat project picker with SSH hosts', () => {
  it('lists projects with their host, leaves hosts without a project out, and finds a project by its host address', async () => {
    await serverReportsHosts(gpuHost(), { id: 'host-idle', name: '空闲机', host: 'idle.example.test', status: 'ready' });
    const { screen, picked } = await showNewChat(localProject.id);

    screen.getByRole('button', { name: 'local-app' }).click();
    await settle();

    const list = within(screen.getByRole('listbox', { name: '切换项目' }));
    expect(list.getAllByRole('option').map(option => option.textContent)).toEqual([
      'local-app/Users/me/local-app',
      'trainerGPU 开发机 · /home/ubuntu/trainer',
    ]);

    typeInto(within(screen.getByRole('dialog', { name: '切换项目' })).getByRole('textbox') as HTMLInputElement, '10.0.0.8');
    await settle();

    const found = list.getAllByRole('option');
    expect(found.map(option => option.textContent)).toEqual(['trainerGPU 开发机 · /home/ubuntu/trainer']);
    found[0]!.click();
    await settle();
    expect(picked).toEqual(['ws-remote']);
  });

  it('keeps a project whose host failed to connect listed but not selectable', async () => {
    await serverReportsHosts(gpuHost({ status: 'disconnected', connectError: 'Connection refused' }));
    const { screen, picked, addRequests } = await showNewChat(localProject.id);

    screen.getByRole('button', { name: 'local-app' }).click();
    await settle();

    const remote = screen.getByRole('option', { name: /trainer/ }) as HTMLButtonElement;
    expect(remote.textContent).toContain('GPU 开发机 · /home/ubuntu/trainer');
    expect(remote.disabled).toBe(true);
    remote.click();
    await settle();
    expect(picked).toEqual([]);
    expect(screen.queryByRole('dialog', { name: '切换项目' })).not.toBeNull();

    within(screen.getByRole('dialog', { name: '切换项目' })).getByRole('button', { name: '添加项目' }).click();
    await settle();
    expect(addRequests()).toBe(1);
    expect(screen.queryByRole('dialog', { name: '切换项目' })).toBeNull();
  });

  it('tells the user the trust check is running until the server answers it', async () => {
    await ui.addProject(uncheckedProject);
    const { screen } = await showNewChat(uncheckedProject.id);

    expect(screen.getByRole('button', { name: 'fresh-clone' })).not.toBeNull();
    expect(screen.queryByText('正在检查信任状态…')).not.toBeNull();
    expect(screen.queryByRole('status', { name: '正在确认项目信任状态，完成后即可发送' })).not.toBeNull();

    answerTrust?.();
    await vi.waitFor(() => expect(screen.queryByText('正在检查信任状态…')).toBeNull());
    expect(screen.queryByRole('status', { name: '正在确认项目信任状态，完成后即可发送' })).toBeNull();
  });
});

describe('new chat environment and branch buttons', () => {
  it('puts the environment button after the project button, and the branch button after it once a worktree is chosen', async () => {
    await serverReportsHosts();
    const { screen } = await showNewChat(localProject.id);

    const project = screen.getByRole('button', { name: 'local-app' });
    const environment = screen.getByRole('button', { name: '运行环境: 本地' });
    expect(environment.textContent?.trim()).toBe('本地');
    expect(follows(project, environment)).toBe(true);
    expect(screen.queryByRole('button', { name: /main/ })).toBeNull();

    environment.click();
    await settle();
    screen.getByRole('menuitemradio', { name: /工作树/ }).click();

    const branch = await vi.waitFor(() => screen.getByRole('button', { name: /main/ }));
    const worktree = screen.getByRole('button', { name: '运行环境: 工作树' });
    expect(worktree.textContent?.trim()).toBe('工作树');
    expect(branch.textContent?.trim()).toBe('main');
    expect(follows(project, worktree)).toBe(true);
    expect(follows(worktree, branch)).toBe(true);

    worktree.click();
    await settle();
    screen.getByRole('menuitemradio', { name: /本地/ }).click();
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: /main/ })).toBeNull());
  });
});

describe('interrupting from the conversation', () => {
  it('cancels a worktree that is still being created on a double Esc, and sends nothing while nothing is running', async () => {
    await showSession('creating-worktree');

    pressKey('Escape');
    pressKey('Escape');
    await settle();
    expect(ui.sent('sessionWorktreeAction')).toEqual([]);
    expect(ui.sent('cancelSession')).toEqual([]);

    await ui.changeSession('creating-worktree', { worktree: sessionWorktree('running') });
    pressKey('Escape');
    await settle();
    expect(ui.sent('sessionWorktreeAction')).toEqual([]);
    pressKey('Escape');
    await settle();
    expect(ui.sent('sessionWorktreeAction').map(args => args.slice(0, 2))).toEqual([['creating-worktree', 'cancel']]);
  });
});

describe('first prompt blocked by a hook', () => {
  it('shows the reason between the project button and the still empty composer, with nothing to click', async () => {
    const screen = await showSession('blocked', [endedTurn({
      outcome: 'failed', end_reason: 'blocked', error: { code: 'prompt.blocked', message: blockedReason },
    })]);

    const card = screen.getByRole('alert');
    expect(card.textContent).toContain('提示词已被 Hook 拦截');
    expect(card.textContent).toContain(blockedReason);
    expect(card.textContent).toContain('prompt.blocked');
    expect(within(card).queryByRole('button')).toBeNull();
    expect(follows(screen.getByRole('button', { name: 'local-app' }), card)).toBe(true);
    expect(follows(card, screen.getByRole('combobox', { name: '消息输入框' }))).toBe(true);
  });

  it.each([
    ['no ended turn', 'idle', []],
    ['a failed turn that was not blocked', 'failed', [endedTurn({ outcome: 'failed', end_reason: 'error', error: { code: 'provider.api_error', message: 'boom' } })]],
    ['a completed turn', 'completed', [endedTurn({ outcome: 'completed' })]],
  ] as const)('does not show the blocked reason after %s', async (_case, sessionId, turns) => {
    const screen = await showSession(sessionId, turns);

    expect(screen.queryByText('提示词已被 Hook 拦截')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('combobox', { name: '消息输入框' })).not.toBeNull();
  });
});

describe('new chat without any project', () => {
  it('offers only add project, even with an SSH host configured, and shows no environment or branch button', async () => {
    await serverReportsHosts({ id: 'host-dev', name: 'devbox', host: 'devbox', status: 'ready' });
    await ui.removeProject(uncheckedProject.id);
    await ui.removeProject(localProject.id);
    await ui.removeProject(remoteProject.id);
    const { screen, addRequests } = await showNewChat();

    expect(screen.queryByRole('button', { name: /运行环境/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /main/ })).toBeNull();

    screen.getByRole('button', { name: '添加项目' }).click();
    await settle();
    expect(addRequests()).toBe(1);
    expect(screen.queryByRole('dialog', { name: '切换项目' })).toBeNull();
  });
});
