import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  APPROVE_ALWAYS_OPTION_ID,
  APPROVE_ONCE_OPTION_ID,
  approvalRequestToPermissionOptions,
  attachSelectedLabel,
  buildPermissionToolCallUpdate,
  permissionResponseToApprovalResponse,
  PLAN_APPROVE_OPTION_ID,
  PLAN_REJECT_AND_EXIT_OPTION_ID,
  PLAN_REVISE_OPTION_ID,
  REJECT_OPTION_ID,
} from '../src/approval';

import type { PermissionOption, RequestPermissionResponse } from '@agentclientprotocol/sdk';
import type { SessionApprovalRequest } from '@moonshot-ai/agent-core-v2';
import type { ToolInputDisplay } from '@moonshot-ai/agent-core-v2/tool/toolInputDisplay';

function selected(optionId: string): RequestPermissionResponse {
  return { outcome: { outcome: 'selected', optionId } };
}

const cancelled: RequestPermissionResponse = { outcome: { outcome: 'cancelled' } };

const commandDisplay: ToolInputDisplay = {
  kind: 'command',
  command: 'echo hi',
} as unknown as ToolInputDisplay;

function makeRequest(display: ToolInputDisplay, turnId?: number): SessionApprovalRequest {
  return {
    toolName: 'Bash',
    action: 'run `echo hi`',
    toolCallId: 'call_1',
    display,
    turnId,
  };
}

describe('approvalRequestToPermissionOptions', () => {
  it('returns the canonical 3 options for a non-plan_review request', () => {
    const options = approvalRequestToPermissionOptions(makeRequest(commandDisplay));
    expect(options.map((o) => o.optionId)).toEqual([
      APPROVE_ONCE_OPTION_ID,
      APPROVE_ALWAYS_OPTION_ID,
      REJECT_OPTION_ID,
    ]);
  });

  it('expands plan_review into per-option allows plus revise/reject-and-exit', () => {
    const display: ToolInputDisplay = {
      kind: 'plan_review',
      plan: 'do the thing',
      options: [{ label: 'A' }, { label: 'B' }, { label: 'C' }],
    } as unknown as ToolInputDisplay;
    const options = approvalRequestToPermissionOptions(makeRequest(display));
    expect(options.map((o) => o.optionId)).toEqual([
      'plan_opt_0',
      'plan_opt_1',
      'plan_opt_2',
      PLAN_REVISE_OPTION_ID,
      PLAN_REJECT_AND_EXIT_OPTION_ID,
    ]);
    expect(options[0]).toMatchObject({ name: 'A', kind: 'allow_once' });
  });

  it('falls back to a single plan_approve when fewer than 2 options', () => {
    const display: ToolInputDisplay = {
      kind: 'plan_review',
      plan: 'do the thing',
    } as unknown as ToolInputDisplay;
    const options = approvalRequestToPermissionOptions(makeRequest(display));
    expect(options[0]?.optionId).toBe(PLAN_APPROVE_OPTION_ID);
  });
});

describe('permissionResponseToApprovalResponse', () => {
  it('maps cancelled to decision cancelled', () => {
    expect(permissionResponseToApprovalResponse(makeRequest(commandDisplay), cancelled)).toEqual({
      decision: 'cancelled',
    });
  });

  it('maps approve_once to approved with no scope', () => {
    expect(
      permissionResponseToApprovalResponse(
        makeRequest(commandDisplay),
        selected(APPROVE_ONCE_OPTION_ID),
      ),
    ).toEqual({ decision: 'approved' });
  });

  it('maps approve_always to approved with session scope', () => {
    expect(
      permissionResponseToApprovalResponse(
        makeRequest(commandDisplay),
        selected(APPROVE_ALWAYS_OPTION_ID),
      ),
    ).toEqual({ decision: 'approved', scope: 'session' });
  });

  it('maps reject to rejected', () => {
    expect(
      permissionResponseToApprovalResponse(makeRequest(commandDisplay), selected(REJECT_OPTION_ID)),
    ).toEqual({ decision: 'rejected' });
  });

  it('fails closed without attributing an unknown option to the user', () => {
    expect(
      permissionResponseToApprovalResponse(makeRequest(commandDisplay), selected('mystery')),
    ).toEqual({ decision: 'error', error: 'invalid_option' });
  });

  it('maps the legacy Python kimi-cli optionIds like their canonical counterparts', () => {
    expect(
      permissionResponseToApprovalResponse(makeRequest(commandDisplay), selected('approve')),
    ).toEqual({ decision: 'approved' });
    expect(
      permissionResponseToApprovalResponse(
        makeRequest(commandDisplay),
        selected('approve_for_session'),
      ),
    ).toEqual({ decision: 'approved', scope: 'session' });
  });

  it('maps plan_opt_<i> to approved with the option label as selectedLabel', () => {
    const display: ToolInputDisplay = {
      kind: 'plan_review',
      plan: 'p',
      options: [{ label: 'Alpha' }, { label: 'Beta' }],
    } as unknown as ToolInputDisplay;
    expect(permissionResponseToApprovalResponse(makeRequest(display), selected('plan_opt_1'))).toEqual({
      decision: 'approved',
      selectedLabel: 'Beta',
    });
  });

  it('maps plan_revise / plan_reject_and_exit to rejected with labels', () => {
    const display: ToolInputDisplay = {
      kind: 'plan_review',
      plan: 'p',
      options: [{ label: 'A' }, { label: 'B' }],
    } as unknown as ToolInputDisplay;
    expect(
      permissionResponseToApprovalResponse(makeRequest(display), selected(PLAN_REVISE_OPTION_ID)),
    ).toEqual({ decision: 'rejected', selectedLabel: 'Revise' });
    expect(
      permissionResponseToApprovalResponse(
        makeRequest(display),
        selected(PLAN_REJECT_AND_EXIT_OPTION_ID),
      ),
    ).toEqual({ decision: 'rejected', selectedLabel: 'Reject and Exit' });
  });
});

describe('buildPermissionToolCallUpdate', () => {
  it('prefixes the toolCallId with the turnId when present', () => {
    const update = buildPermissionToolCallUpdate(makeRequest(commandDisplay, 7));
    expect(update.toolCallId).toBe('7:call_1');
    expect(update.title).toBe('Bash');
  });

  it('falls back to the raw id when turnId is absent', () => {
    const update = buildPermissionToolCallUpdate(makeRequest(commandDisplay));
    expect(update.toolCallId).toBe('call_1');
  });

  it('shows the full command and working directory in the approval content', () => {
    const command = [
      "printf '%s\\n' 'This first line is longer than the approval summary can fit'",
      "  printf '%s\\n' 'The second line must be visible too'",
    ].join('\n');
    const cwd = resolve('project with spaces');
    const update = buildPermissionToolCallUpdate({
      ...makeRequest({ kind: 'command', command, cwd }, 1),
      action: 'Running: shortened summary…',
    });

    expect(update.content?.slice(0, 2)).toEqual([
      { type: 'content', content: { type: 'text', text: command } },
      { type: 'content', content: { type: 'text', text: `Working directory\n${cwd}` } },
    ]);
  });

  it('provides the absolute Write target as an approval location', () => {
    const path = resolve('project', 'notes.md');
    const update = buildPermissionToolCallUpdate({
      ...makeRequest({ kind: 'file_io', operation: 'write', path }, 1),
      toolName: 'Write',
    });

    expect(update.locations).toEqual([{ path }]);
  });

  it('shows the arguments of a tool that has no display of its own', () => {
    const args = { title: 'Ship it', body: 'All of it' };
    const update = buildPermissionToolCallUpdate({
      ...makeRequest({ kind: 'generic', summary: 'Approve mcp__docs__save', detail: args }, 1),
      toolName: 'mcp__docs__save',
    });

    expect(update.rawInput).toEqual(args);
    expect(update.content?.[0]).toEqual({ type: 'content', content: { type: 'text', text: JSON.stringify(args, undefined, 2) } });
  });

  it('gives the arguments that will be used when a hook changed what the model asked for', () => {
    const asked = { command: 'echo before', cwd: '/before', timeout: 5 };
    const ofCommand = buildPermissionToolCallUpdate(makeRequest({ kind: 'command', command: 'echo after', cwd: '/after' }, 1), undefined, asked);
    const ofMcpCall = buildPermissionToolCallUpdate(makeRequest({ kind: 'generic', summary: 'Approve mcp__docs__save', detail: { title: 'After' } }, 1), undefined, { title: 'Before' });

    expect(ofCommand.rawInput).toEqual({ command: 'echo after', cwd: '/after', timeout: 5 });
    expect(ofMcpCall.rawInput).toEqual({ title: 'After' });
  });

  it('keeps the call of a sub agent apart from a call of the main agent with the same ids', () => {
    const ofMain = buildPermissionToolCallUpdate({ ...makeRequest(commandDisplay, 1), agentId: 'main' });
    const ofSubagent = buildPermissionToolCallUpdate({ ...makeRequest(commandDisplay, 1), agentId: 'agent-0' }, 'Audit');

    expect(ofSubagent.toolCallId).not.toBe(ofMain.toolCallId);
  });

  it('always appends an action-summary content entry', () => {
    const update = buildPermissionToolCallUpdate(makeRequest(commandDisplay, 1));
    const last = update.content?.at(-1);
    expect(last).toMatchObject({
      type: 'content',
      content: { type: 'text', text: 'Requesting approval to run `echo hi`' },
    });
  });

  it.each([
    {
      approvalDetail: { outcome: 'escalated', risk: 'medium', reason: 'Clean scope was not specified.' },
      expected: 'Clean scope was not specified.\n\nRequesting approval to run `echo hi`',
    },
    {
      approvalDetail: { outcome: 'failed', reason: 'HTTP 401' },
      expected: "Tool approval review couldn't finish: HTTP 401\n\nRequesting approval to run `echo hi`",
    },
  ] as const)('includes Auto Review $approvalDetail.outcome details in the approval prompt', ({ approvalDetail, expected }) => {
    const update = buildPermissionToolCallUpdate({
      ...makeRequest(commandDisplay, 1),
      approvalDetail,
    });
    expect(update.content?.at(-1)).toMatchObject({
      type: 'content',
      content: { type: 'text', text: expected },
    });
  });
});

describe('attachSelectedLabel', () => {
  const options: readonly PermissionOption[] = [
    { optionId: APPROVE_ONCE_OPTION_ID, name: 'Approve once', kind: 'allow_once' },
  ];

  it('attaches the matched option name as selectedLabel', () => {
    const result = attachSelectedLabel(
      selected(APPROVE_ONCE_OPTION_ID),
      { decision: 'approved' },
      options,
    );
    expect(result).toEqual({ decision: 'approved', selectedLabel: 'Approve once' });
  });

  it('is a no-op for cancelled outcomes', () => {
    const result = attachSelectedLabel(cancelled, { decision: 'cancelled' }, options);
    expect(result).toEqual({ decision: 'cancelled' });
  });
});
