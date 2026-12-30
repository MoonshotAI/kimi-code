// @vitest-environment jsdom
import { h, ref } from 'vue';
import { describe, expect, it, vi } from 'vitest';

import { buildApprovalBlock } from '../../src/renderer/core/client';
import type { UIQuestion } from '../../src/renderer/core/client/types';
import ChatDock from '../../src/renderer/components/chat/ChatDock.vue';
import { within } from './features/helpers/dom';
import { pressKey, reachableText, settle, typeInto, useLiveUi } from './support/liveUi';

const FEEDBACK = 'Put it in the README instead';
const idleDock = {
  dockPanel: null,
  bashTasks: [],
  subagentTasks: [],
  bashRunning: 0,
  subagentRunning: 0,
  todoDoneCount: 0,
  hasDockWork: false,
  todos: [],
};
const shellApproval = (approvalId: string) => ({
  approvalId,
  block: { kind: 'shell' as const, command: 'echo hello', language: 'bash' },
});

const ui = useLiveUi();

describe('ChatDock pending approvals', () => {
  it('shows the requesting subagent beside its complete command and approves that request', async () => {
    const command = 'echo audited > audit.txt';
    const decisions: unknown[][] = [];
    const { screen, host } = await ui.mount(ChatDock, {
      ...idleDock,
      pendingApproval: { approvalId: 'audit-approval', agentName: 'Audit files', block: { kind: 'shell', command } },
      onApproval: (...args: unknown[]) => decisions.push(args),
    });

    expect(host.textContent).toContain('Run command?');
    expect(host.textContent).toContain('sub agent · Audit files');
    expect(host.textContent).toContain(`$ ${command}`);
    screen.getByRole('button', { name: /^Approve(?!.*session)/ }).click();
    await settle();
    expect(decisions).toEqual([['audit-approval', { decision: 'approved' }]]);
  });

  it.each([
    {
      asked: 'the goal the agent wants to pursue',
      toolName: 'CreateGoal',
      action: 'Creating a goal',
      display: { kind: 'goal_start', objective: 'Drop the unused tables', completionCriterion: 'CI is green', mode: 'manual' },
      shown: ['Start goal?', 'Drop the unused tables', 'Done when: CI is green'],
      minimized: 'Drop the unused tables',
    },
    {
      asked: 'which skill will run',
      toolName: 'Skill',
      action: 'Invoke skill',
      display: { kind: 'skill_call', skill_name: 'deploy-prod', args: '--force' },
      shown: ['skill', 'deploy-prod', '--force'],
      minimized: 'deploy-prod',
    },
    {
      asked: 'which subagent will start and what it was told',
      toolName: 'Agent',
      action: 'Launching coder agent',
      display: { kind: 'agent_call', agent_name: 'coder', prompt: 'Delete the old branches' },
      shown: ['sub agent', 'coder', 'Delete the old branches'],
      minimized: 'coder',
    },
  ])('shows $asked, also while the card is minimized', async ({ toolName, action, display, shown, minimized }) => {
    const { screen, host } = await ui.mount(ChatDock, {
      ...idleDock,
      pendingApproval: {
        approvalId: 'approval-1',
        block: buildApprovalBlock({
          approvalId: 'approval-1', sessionId: 'session-1', toolCallId: 'call-1', toolName, action, display,
        }),
      },
      onApproval: () => {},
    });

    for (const text of shown) expect(host.textContent).toContain(text);
    expect(reachableText(host)).toContain('Approve');

    screen.getByRole('button', { name: 'Minimize' }).click();
    await settle();
    const collapsed = reachableText(host);
    expect(collapsed).toContain(minimized);
    expect(collapsed).not.toContain('Approve');
  });

  it('keeps an open feedback form across a reset and re-add, and a resolved approval stays gone', async () => {
    const current = ref<ReturnType<typeof shellApproval> | undefined>(shellApproval('approval-1'));
    const decisions: unknown[][] = [];
    const { screen } = await ui.mount(() => h(ChatDock, {
      ...idleDock,
      pendingApproval: current.value,
      onApproval: (...args: unknown[]) => decisions.push(args),
    }));

    screen.getByRole('button', { name: /Feedback/ }).click();
    await settle();
    typeInto(screen.getByRole('textbox') as HTMLTextAreaElement, FEEDBACK);
    await settle();

    current.value = undefined;
    await settle();
    expect(screen.queryByText('Run command?')).toBeNull();
    pressKey('1');
    expect(decisions).toEqual([]);

    current.value = shellApproval('approval-1');
    await settle();
    const restored = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(restored.value).toBe(FEEDBACK);
    expect(document.activeElement).toBe(restored);

    (await vi.waitFor(() => screen.getByRole('button', { name: /Reject with feedback/ }))).click();
    await settle();
    expect(decisions).toEqual([['approval-1', { decision: 'rejected', feedback: FEEDBACK }]]);

    current.value = undefined;
    await settle();
    expect(screen.queryByText('Run command?')).toBeNull();
    pressKey('1');
    expect(decisions).toHaveLength(1);

    current.value = shellApproval('approval-2');
    await settle();
    expect(screen.queryByRole('textbox')).toBeNull();
    pressKey('1');
    expect(decisions[1]).toEqual(['approval-2', { decision: 'approved' }]);
  });

  it('does not approve a command with a number key while a question covers the approval', async () => {
    const decisions: unknown[][] = [];
    const answers: unknown[][] = [];
    const covering = ref<UIQuestion | undefined>(undefined);
    const { screen } = await ui.mount(() => h(ChatDock, {
      ...idleDock,
      pendingApproval: shellApproval('covered-approval'),
      pendingQuestion: covering.value,
      onApproval: (...args: unknown[]) => decisions.push(args),
      onAnswer: (...args: unknown[]) => answers.push(args),
    }));
    expect(screen.queryByText('Run command?')).not.toBeNull();

    covering.value = {
      questionId: 'covering-question',
      sessionId: 's1',
      questions: [{
        id: 'framework',
        question: 'Which framework?',
        options: [{ id: 'vue', label: 'Vue' }, { id: 'react', label: 'React' }],
        multiSelect: false,
        allowOther: false,
      }],
    };
    await settle();
    expect(screen.queryByText('Which framework?')).not.toBeNull();

    pressKey('1');
    await settle();
    expect(decisions).toEqual([]);

    pressKey('Enter');
    await settle();
    expect(answers, 'the 1 key picked the first answer of the question instead').toEqual([['covering-question', expect.objectContaining({
      answers: { framework: { kind: 'single', optionId: 'vue' } },
    })]]);
    expect(decisions).toEqual([]);
  });

  it('lists the todos of a todo approval as list items whose state is drawn as an icon, not as a text mark', async () => {
    const { screen } = await ui.mount(ChatDock, {
      ...idleDock,
      pendingApproval: {
        approvalId: 'todo-approval',
        block: {
          kind: 'todo',
          items: [
            { title: 'Audit existing lists', status: 'completed' },
            { title: 'Implement semantic list markup', status: 'in_progress' },
            { title: 'Verify screenshot rendering across themes', status: 'pending' },
          ],
        },
      },
      onApproval: () => {},
    });

    const items = screen.getAllByRole('listitem');
    expect(items.map(item => item.textContent?.trim())).toEqual([
      'Audit existing lists',
      'Implement semantic list markup',
      'Verify screenshot rendering across themes',
    ]);
    expect(items.map(item => item.parentElement)).toEqual([items[0]!.parentElement, items[0]!.parentElement, items[0]!.parentElement]);
    expect(items[0]!.parentElement!.tagName).toBe('UL');

    const drawing = (item: HTMLElement): string => {
      expect(within(item).queryByRole('status'), 'a screen reader hears the title only, not the state mark').toBeNull();
      expect(within(item).queryByRole('img')).toBeNull();
      return item.querySelector('svg')?.getAttribute('data-icon') ?? 'spinner';
    };
    expect(items.map(drawing)).toEqual(['circle-check-filled', 'spinner', 'circle-empty']);
    expect(items.map(item => item.querySelector('.todo-done')?.textContent?.trim() ?? null), 'only the finished todo is struck through').toEqual(['Audit existing lists', null, null]);
  });
});
