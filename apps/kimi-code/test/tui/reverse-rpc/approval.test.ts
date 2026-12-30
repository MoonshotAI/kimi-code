import type { ApprovalRequest } from '@moonshot-ai/kimi-code-sdk';
import { describe, expect, it, vi } from 'vitest';

import { ApprovalController } from '#/tui/reverse-rpc/approval/controller';
import { createApprovalRequestHandler } from '#/tui/reverse-rpc/approval/handler';
import { instant, isToolCallId, phaseAt, TurnTimeline, type ToolCallId } from '#/tui/utils/turn-timeline';

function approvalEvent(overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return {
    toolCallId: 'tc-1',
    toolName: 'Bash',
    action: 'run command',
    display: {
      kind: 'generic',
      summary: 'run command',
      detail: {
        command: 'rm -rf /tmp/cache',
        cwd: '/tmp',
      },
    },
    ...overrides,
  };
}

function callId(id: string): ToolCallId {
  if (!isToolCallId(id)) throw new Error('a tool call id is never empty');
  return id;
}

describe('approval reverse-rpc', () => {
  it('auto-approves queued requests with the same approval rule when the current is approved for session', async () => {
    const controller = new ApprovalController();
    const panel = (id: string, approvalRule: string) => ({
      id,
      tool_call_id: id,
      tool_name: 'Bash',
      action: 'Running: ls',
      approval_rule: approvalRule,
      description: '',
      display: [],
      choices: [],
    });

    const first = controller.show(panel('tc-1', 'Bash(ls)'));
    const second = controller.show(panel('tc-2', 'Bash(ls)'));
    const third = controller.show(panel('tc-3', 'Edit(src/x.ts)'));
    const fourth = controller.show(panel('tc-4', 'Bash(ls)'));

    controller.respond({ decision: 'approved', scope: 'session', feedback: 'ok' });

    await expect(first).resolves.toEqual({
      decision: 'approved',
      scope: 'session',
      feedback: 'ok',
    });
    await expect(second).resolves.toEqual({ decision: 'approved', scope: 'session' });
    await expect(fourth).resolves.toEqual({ decision: 'approved', scope: 'session' });
    expect(controller.hasPending()).toBe(true);

    controller.respond({ decision: 'rejected' });
    await expect(third).resolves.toEqual({ decision: 'rejected' });
  });

  it('asks again for a queued request whose display text matches but whose approval rule differs', async () => {
    const controller = new ApprovalController();
    const prefix = 'x'.repeat(50);
    const panel = (id: string, approvalRule: string | undefined) => ({
      id,
      tool_call_id: id,
      tool_name: 'Bash',
      action: `Running: ${prefix}…`,
      ...(approvalRule === undefined ? {} : { approval_rule: approvalRule }),
      description: '',
      display: [],
      choices: [],
    });

    const first = controller.show(panel('tc-1', `Bash(${prefix} a)`));
    const second = controller.show(panel('tc-2', `Bash(${prefix} b)`));
    const third = controller.show(panel('tc-3', undefined));

    controller.respond({ decision: 'approved', scope: 'session' });

    await expect(first).resolves.toEqual({ decision: 'approved', scope: 'session' });
    controller.respond({ decision: 'rejected' });
    await expect(second).resolves.toEqual({ decision: 'rejected' });
    expect(controller.hasPending()).toBe(true);
    controller.respond({ decision: 'rejected' });
    await expect(third).resolves.toEqual({ decision: 'rejected' });
  });

  it('does not auto-approve queued requests when only approved-once is chosen', async () => {
    const controller = new ApprovalController();
    const panel = (id: string) => ({
      id,
      tool_call_id: id,
      tool_name: 'Bash',
      action: 'run command: ls',
      approval_rule: 'Bash(ls)',
      description: '',
      display: [],
      choices: [],
    });

    const first = controller.show(panel('tc-1'));
    const second = controller.show(panel('tc-2'));

    controller.respond({ decision: 'approved' });

    await expect(first).resolves.toEqual({ decision: 'approved' });
    expect(controller.hasPending()).toBe(true);
    controller.respond({ decision: 'approved' });
    await expect(second).resolves.toEqual({ decision: 'approved' });
  });

  it('ApprovalController cancels pending requests with a cancelled response', async () => {
    const controller = new ApprovalController();
    const pending = controller.show({
      id: 'req-1',
      tool_call_id: 'tc-1',
      tool_name: 'Bash',
      action: 'run',
      description: '',
      display: [],
      choices: [],
    });

    controller.cancelAll('closed');

    await expect(pending).resolves.toEqual({
      decision: 'cancelled',
      feedback: 'closed',
    });
  });

  it('adapts approval payloads through the handler and falls back on failure', async () => {
    const controller = new ApprovalController();
    const show = vi.spyOn(controller, 'show').mockResolvedValue({
      decision: 'approved',
      scope: 'session',
      feedback: 'looks good',
    });
    const handler = createApprovalRequestHandler(controller);

    await expect(handler(approvalEvent())).resolves.toEqual({
      decision: 'approved',
      scope: 'session',
      feedback: 'looks good',
    });
    expect(show).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'tc-1',
        tool_call_id: 'tc-1',
        tool_name: 'Bash',
        display: [
          expect.objectContaining({
            type: 'shell',
            command: 'rm -rf /tmp/cache',
            cwd: '/tmp',
            danger: 'recursive delete',
          }),
        ],
      }),
    );

    show.mockRejectedValueOnce(new Error('boom'));
    await expect(handler(approvalEvent())).resolves.toEqual({
      decision: 'cancelled',
      feedback: 'approval handler failed',
    });
  });

  it('shows the panel without a badge when the environment lookup fails', async () => {
    const controller = new ApprovalController();
    const show = vi.spyOn(controller, 'show').mockResolvedValue({ decision: 'approved' });
    const handler = createApprovalRequestHandler(
      controller,
      undefined,
      vi.fn(() => {
        throw new Error('environment gone');
      }),
    );

    await expect(handler(approvalEvent())).resolves.toEqual({ decision: 'approved' });
    expect(show).toHaveBeenCalledWith(
      expect.not.objectContaining({ environment: expect.anything() }),
    );
  });

  it.each([
    { name: 'its description', agentId: 'agent-1', resolve: () => 'Audit files', shown: 'Audit files' },
    { name: 'one clean line of its description', agentId: 'agent-1', resolve: () => ' Audit\n\u001B[31mfiles ', shown: 'Audit files' },
    { name: 'its id when nothing describes it', agentId: 'agent-1', resolve: () => undefined, shown: 'agent-1' },
    { name: 'its id when the description is blank', agentId: 'agent-1', resolve: () => ' ', shown: 'agent-1' },
    { name: 'its id when the lookup fails', agentId: 'agent-1', resolve: () => { throw new Error('gone'); }, shown: 'agent-1' },
  ])('names the sub agent that asks by $name', async ({ agentId, resolve, shown }) => {
    const controller = new ApprovalController();
    const show = vi.spyOn(controller, 'show').mockResolvedValue({ decision: 'approved' });
    const handler = createApprovalRequestHandler(controller, undefined, undefined, undefined, undefined, resolve);

    await expect(handler(approvalEvent({ agentId }))).resolves.toEqual({ decision: 'approved' });
    expect(show).toHaveBeenCalledWith(expect.objectContaining({ subagent: shown }));
  });

  it.each([{ agentId: 'main' }, {}])('does not mark an approval of the main agent %o', async (from) => {
    const controller = new ApprovalController();
    const show = vi.spyOn(controller, 'show').mockResolvedValue({ decision: 'approved' });
    const handler = createApprovalRequestHandler(controller, undefined, undefined, undefined, undefined, () => 'Audit files');

    await expect(handler(approvalEvent(from))).resolves.toEqual({ decision: 'approved' });
    expect(show).toHaveBeenCalledWith(expect.not.objectContaining({ subagent: expect.anything() }));
  });

  it('tracks the requesting agent until approval settles or fails', async () => {
    const controller = new ApprovalController();
    const show = vi.spyOn(controller, 'show').mockResolvedValue({ decision: 'approved' });
    const token = Symbol('permission');
    const tracker = {
      startInteraction: vi.fn(() => token),
      endInteraction: vi.fn(),
    };
    const handler = createApprovalRequestHandler(controller, undefined, undefined, tracker);

    await expect(handler(approvalEvent({ agentId: 'agent-1' }))).resolves.toEqual({
      decision: 'approved',
    });
    expect(tracker.startInteraction).toHaveBeenCalledWith({
      agentId: 'agent-1',
      kind: 'permission',
    });
    expect(tracker.endInteraction).toHaveBeenCalledWith(token);

    show.mockRejectedValueOnce(new Error('boom'));
    await expect(handler(approvalEvent({ agentId: 'agent-1' }))).resolves.toEqual({
      decision: 'cancelled',
      feedback: 'approval handler failed',
    });
    expect(tracker.endInteraction).toHaveBeenCalledTimes(2);
  });

  it('ends the argument stream of a main-agent call when its approval arrives', async () => {
    const controller = new ApprovalController();
    vi.spyOn(controller, 'show').mockResolvedValue({ decision: 'approved' });
    let now = 0;
    const timeline = new TurnTimeline(() => instant(now));
    const handler = createApprovalRequestHandler(controller, undefined, undefined, undefined, timeline);
    const facts = (id: string) => timeline.call(callId(id));
    timeline.turnStarted();
    now = 100;
    timeline.callDelta(callId('tc-main'), 'Bash');

    now = 400;
    const approvals = [
      handler(approvalEvent({ agentId: 'main', toolCallId: 'tc-main' })),
      handler(approvalEvent({ toolCallId: 'tc-unattributed' })),
      handler(approvalEvent({ agentId: 'agent-1', toolCallId: 'tc-child' })),
    ];

    expect(facts('tc-main')).toMatchObject({ start: 100, argsEnd: 400 });
    expect(phaseAt(facts('tc-main'), instant(400))).toEqual({ kind: 'queued', since: 400 });
    expect(facts('tc-unattributed')).toMatchObject({ start: 400, name: 'Bash', argsEnd: 400 });
    expect(facts('tc-child')).toBeUndefined();
    await Promise.all(approvals.map((approval) => expect(approval).resolves.toEqual({ decision: 'approved' })));
  });
});
