import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendContext } from '../../../agent/contextMemory/stubs';

import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentToolPolicyService } from '#/features/permission/agent/toolPolicy/toolPolicy';
import { type HostUiCapability, IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IFlagService } from '#/app/flag/flag';
import {
  NOTIFY_USER_FLAG_ENV,
  NOTIFY_USER_FLAG_ID,
  notifyUserFlag,
} from '#/features/notify/flag';
import {
  NOTIFY_USER_UI_CAPABILITY,
  notifyUserAvailable,
} from '#/features/notify/notifyUserAvailability';
import {
  INotifyUserTool,
  NOTIFY_USER_TOOL_NAME,
  NotifyUserInputSchema,
} from '#/features/notify/tools/notify-user/notify-user';
import {
  NOTIFY_USER_DELIVERED_OUTPUT,
  NOTIFY_USER_EMPTY_MESSAGE,
  NOTIFY_USER_EMPTY_TITLE,
  NOTIFY_USER_INVALID_TITLE,
  NOTIFY_USER_MULTILINE_TITLE,
  NOTIFY_USER_SUPPRESSED_OUTPUT,
} from '#/features/notify/tools/notify-user/notifyUserTool';
import { NOTIFY_USER_NUDGE_VARIANT } from '#/features/notify/notifyUserNudge';
import { recordingTelemetry, type TelemetryRecord } from '../../../app/telemetry/stubs';
import { executeTool, prepareNativeTool, toolResultText } from '../../../tools/fixtures/execute-tool';

import { createTestAgent, type TestAgentContext } from '../../../harness';

const signal = new AbortController().signal;

describe('NotifyUserTool', () => {
  let ctx: TestAgentContext;
  let telemetry: TelemetryRecord[];

  beforeEach(async () => {
    telemetry = [];
    ctx = createTestAgent({ telemetry: recordingTelemetry(telemetry) });
    ctx.get(IFlagService).setConfigOverrides({ notify_user: true });
    Object.assign(ctx.get(IBootstrapService).args, {
      uiCapabilities: [NOTIFY_USER_UI_CAPABILITY],
      surface: 'desktop',
    });
    await ctx.restorePersisted();
  });

  afterEach(async () => {
    await ctx.dispose();
  });

  it('has name, description, and parameters from the current schema', () => {
    const tool = ctx.get(INotifyUserTool);

    expect(NOTIFY_USER_TOOL_NAME).toBe('NotifyUser');
    expect(tool.name).toBe(NOTIFY_USER_TOOL_NAME);
    expect(tool.description).toContain('When to use');
    expect(
      NotifyUserInputSchema.safeParse({
        title: 'Reading the parser first',
        message: 'The tokenizer is the likely culprit.',
      }).success,
    ).toBe(true);
    expect(NotifyUserInputSchema.safeParse({ message: 'Reading the parser first.' }).success).toBe(
      true,
    );
    expect(NotifyUserInputSchema.safeParse({ title: 'Reading', message: '' }).success).toBe(false);
    expect(NotifyUserInputSchema.safeParse({ title: '', message: 'Reading' }).success).toBe(false);
    expect(NotifyUserInputSchema.safeParse({}).success).toBe(false);
    expect(tool.parameters).toMatchObject({
      type: 'object',
      additionalProperties: false,
      required: ['message'],
      properties: {
        title: { type: 'string' },
        message: { type: 'string' },
      },
    });
    expect(Object.keys((tool.parameters as { properties: object }).properties)).toEqual([
      'title',
      'message',
    ]);
  });

  it('is Experimental across tui, desktop, and web using canonical notify_user flag', () => {
    expect(ctx.get(IAgentToolPolicyService).isToolActive(NOTIFY_USER_TOOL_NAME)).toBe(true);
    expect(notifyUserFlag.id).toBe(NOTIFY_USER_FLAG_ID);
    expect(notifyUserFlag.env).toBe(NOTIFY_USER_FLAG_ENV);
    expect(notifyUserFlag.stages).toEqual({
      tui: 'experimental',
      desktop: 'experimental',
      web: 'experimental',
    });

    const bootstrap = ctx.get(IBootstrapService);
    const flags = ctx.get(IFlagService);
    flags.setConfigOverrides({});
    expect(notifyUserAvailable(flags, bootstrap)).toBe(false);

    flags.setConfigOverrides({ beta: true });
    expect(notifyUserAvailable(flags, bootstrap)).toBe(false);

    flags.setConfigOverrides({ notify_user: true });
    expect(notifyUserAvailable(flags, bootstrap)).toBe(true);

    Object.assign(bootstrap.args, { surface: 'tui' });
    expect(notifyUserAvailable(flags, bootstrap)).toBe(true);
  });

  it('is offered only when the flag is on and the host renders the update panel', () => {
    const flags = (enabled: boolean) => ({ enabled: () => enabled }) as unknown as IFlagService;
    const host = (uiCapabilities?: readonly HostUiCapability[]) =>
      ({ args: { requestHeaders: {}, uiCapabilities } }) as unknown as IBootstrapService;

    expect(notifyUserAvailable(flags(true), host([NOTIFY_USER_UI_CAPABILITY]))).toBe(true);
    expect(notifyUserAvailable(flags(true), host([]))).toBe(false);
    expect(notifyUserAvailable(flags(true), host(undefined))).toBe(false);
    expect(notifyUserAvailable(flags(false), host([NOTIFY_USER_UI_CAPABILITY]))).toBe(false);
  });

  it('acknowledges the update without touching any resource', async () => {
    const tool = ctx.get(INotifyUserTool);
    const preparation = await prepareNativeTool(tool, {
      title: 'Login module is clean',
      message: 'The bug is in session expiry.',
    });

    if (preparation?.type !== 'execute') throw new Error('Expected executable preparation');
    expect(preparation.prepared).toMatchObject({
      description: 'Notifying the user',
      approvalRule: NOTIFY_USER_TOOL_NAME,
      accesses: [],
    });

    const result = await executeTool(tool, {
      turnId: 1,
      toolCallId: 'call_1',
      args: { title: 'Login module is clean', message: 'The bug is in session expiry.' },
      signal,
    });

    expect(result.outcome).toEqual({ type: 'success' });
    expect(toolResultText(result)).toBe(NOTIFY_USER_DELIVERED_OUTPUT);
  });

  it('tracks each update with the silent stretch that preceded it', async () => {
    const context = ctx.get(IAgentLoopService);
    appendContext(context,{
      role: 'user',
      content: [{ type: 'text', text: 'do the thing' }],
      origin: { kind: 'user' },
    });
    appendContext(context,{
      role: 'assistant',
      content: [],
      toolCalls: [
        { type: 'function', id: 'call_a', name: 'Bash', arguments: '{}' },
        { type: 'function', id: 'call_b', name: 'Read', arguments: '{}' },
      ],
    });
    appendContext(context,{
      role: 'user',
      content: [{ type: 'text', text: 'nudge' }],
      origin: { kind: 'injection', variant: NOTIFY_USER_NUDGE_VARIANT },
    });
    appendContext(context,{
      role: 'assistant',
      content: [],
      toolCalls: [{ type: 'function', id: 'call_notify', name: NOTIFY_USER_TOOL_NAME, arguments: '{}' }],
    });

    await executeTool(ctx.get(INotifyUserTool), {
      turnId: 3,
      toolCallId: 'call_notify',
      args: { title: 'Parser checked', message: 'No issues in the tokenizer.' },
      signal,
    });

    const sent = telemetry.filter((record) => record.event === 'notify_user_sent');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.properties).toMatchObject({
      turn_id: 3,
      rounds_since_notify: 1,
      after_nudge: true,
      title_chars: 'Parser checked'.length,
      message_chars: 'No issues in the tokenizer.'.length,
      displayed: true,
    });
  });

  it('accepts a message-only call, matching the pre-title behavior', async () => {
    const result = await executeTool(ctx.get(INotifyUserTool), {
      turnId: 1,
      toolCallId: 'call_1',
      args: { message: 'Checking the work.' },
      signal,
    });

    expect(result.outcome).toEqual({ type: 'success' });
    expect(toolResultText(result)).toBe(NOTIFY_USER_DELIVERED_OUTPUT);
    expect(telemetry.find((record) => record.event === 'notify_user_sent')?.properties).toMatchObject({
      title_chars: 0,
    });
  });

  it('rejects a whitespace-only message before execution', async () => {
    const tool = ctx.get(INotifyUserTool);

    const result = await executeTool(tool, {
      turnId: 1,
      toolCallId: 'call_1',
      args: { title: 'Checking', message: '   \n' },
      signal,
    });

    expect(result.outcome).toMatchObject({ type: 'failed', error: { reason: NOTIFY_USER_EMPTY_MESSAGE } });
    expect(toolResultText(result)).toBe(NOTIFY_USER_EMPTY_MESSAGE);
  });

  it('rejects a whitespace-only title before execution', async () => {
    const tool = ctx.get(INotifyUserTool);

    const result = await executeTool(tool, {
      turnId: 1,
      toolCallId: 'call_1',
      args: { title: ' \n ', message: 'The parser is fine.' },
      signal,
    });

    expect(result.outcome).toMatchObject({ type: 'failed', error: { reason: NOTIFY_USER_EMPTY_TITLE } });
    expect(toolResultText(result)).toBe(NOTIFY_USER_EMPTY_TITLE);
    expect(telemetry.filter((record) => record.event === 'notify_user_sent')).toHaveLength(0);
  });

  it('rejects a multi-line title before execution', async () => {
    const tool = ctx.get(INotifyUserTool);

    const result = await executeTool(tool, {
      turnId: 1,
      toolCallId: 'call_1',
      args: { title: 'First line\nSecond line', message: 'The parser is fine.' },
      signal,
    });

    expect(result.outcome).toMatchObject({ type: 'failed', error: { reason: NOTIFY_USER_MULTILINE_TITLE } });
    expect(toolResultText(result)).toBe(NOTIFY_USER_MULTILINE_TITLE);
    expect(telemetry.filter((record) => record.event === 'notify_user_sent')).toHaveLength(0);
  });

  it('rejects a non-string title before execution', async () => {
    const tool = ctx.get(INotifyUserTool);

    const preparation = await prepareNativeTool(tool, {
      title: 42 as unknown as string,
      message: 'The parser is fine.',
    });

    if (preparation?.type !== 'synthetic') throw new Error('Expected synthetic preparation');
    expect(preparation.result.outcome).toBe('failed');
    expect(toolResultText(preparation.result)).toBe(NOTIFY_USER_INVALID_TITLE);
    expect(telemetry.filter((record) => record.event === 'notify_user_sent')).toHaveLength(0);
  });

  it('acknowledges without displaying after the feature is disabled', async () => {
    const tool = ctx.get(INotifyUserTool);
    const preparation = await prepareNativeTool(tool, {
      title: 'Starting',
      message: 'Starting the checks.',
    });
    if (preparation?.type !== 'execute') throw new Error('Expected executable preparation');
    ctx.get(IFlagService).setConfigOverrides({ notify_user: false });
    const result = await executeTool(tool, {
      turnId: 1,
      toolCallId: 'call_disabled',
      args: { title: 'Hidden', message: 'Should not appear.' },
      signal,
    });
    expect(result.outcome).toEqual({ type: 'success' });
    expect(toolResultText(result)).toBe(NOTIFY_USER_SUPPRESSED_OUTPUT);
  });

  it('acknowledges without displaying in a host without the panel', async () => {
    Object.assign(ctx.get(IBootstrapService).args, { uiCapabilities: [] });
    const result = await executeTool(ctx.get(INotifyUserTool), {
      turnId: 1,
      toolCallId: 'call_no_panel',
      args: { title: 'Hidden', message: 'Should not appear.' },
      signal,
    });
    expect(result.outcome).toEqual({ type: 'success' });
    expect(toolResultText(result)).toBe(NOTIFY_USER_SUPPRESSED_OUTPUT);
    expect(telemetry.find((record) => record.event === 'notify_user_sent')?.properties).toMatchObject({
      displayed: false,
    });
  });
});
