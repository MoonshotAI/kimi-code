import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';

import type {
  ConversationItem,
  ConversationTurnHeader,
  ToolCallItem,
} from '@moonshot-ai/kap-server/protocol/conversation';
import type { Session as KapSession } from '@moonshot-ai/kap-server/protocol/session';
import { sameDir } from '@moonshot-ai/kimi-code-sdk/lite';

import {
  CLI_CLIENT_KIND,
  PROMPT_CLEANUP_TIMEOUT_MS,
} from '#/constant/app';
import { isDirectory, resumeElsewhereHint } from '#/utils/session-directory';

import { createKimiCodeHostIdentity } from '../host-identity';
import { resolveLaunchPaths } from '../launch-paths';
import { resolveOutputFormat, type CLIOptions, type PromptOutputFormat } from '../options';
import {
  PromptJsonWriter,
  PromptTranscriptWriter,
  writeExperimentalVersion,
  writeResumeHint,
  type PromptOutput,
  type PromptTurnWriter,
} from '../prompt-render';
import {
  installPromptTerminationCleanup,
  raceWithTimeout,
  requireConfiguredModel,
  type PromptRunIO,
} from '../run-prompt';
import { InProcessKapClient, KapRequestError, type KapWsFrame } from './client';

const PRINT_EXIT_SESSION_OCCUPIED = 4;
const SESSION_OCCUPIED_KAP_CODE = 40928;

interface LiveItemTracker {
  readonly type: ConversationItem['type'];
  textLen: number;
  name?: string;
  inputEmitted?: boolean;
  lastStatus?: string;
  outputLen?: number;
}

export async function runKapPrint(
  opts: CLIOptions,
  version: string,
  io: PromptRunIO = {},
): Promise<void> {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const promptProcess = io.process ?? process;
  const outputFormat = resolveOutputFormat(opts);
  const workDir = process.cwd();

  writeExperimentalVersion(version, outputFormat, stdout, stderr);

  const launchPaths = resolveLaunchPaths(opts, workDir);

  const client = await InProcessKapClient.start({
    hostIdentity: createKimiCodeHostIdentity(version),
    clientKind: CLI_CLIENT_KIND,
    surface: 'tui',
    nonInteractive: true,
    skillDirs: launchPaths.skillDirs,
    agentFiles: launchPaths.agentFiles,
  });

  let sessionId: string | undefined;
  let previousPermissionMode: 'manual' | 'yolo' | 'auto' | undefined;
  let cleanupPromise: Promise<void> | undefined;
  let removeTerminationCleanup: (() => void) | undefined;

  const cleanup = async (): Promise<void> => {
    const pending = (cleanupPromise ??= (async () => {
      if (sessionId !== undefined) {
        if (previousPermissionMode !== undefined) {
          await client
            .updateSessionProfile(sessionId, {
              agent_config: { permission_mode: previousPermissionMode },
            })
            .catch(() => {});
        }
        await client.cancelSession(sessionId, true).catch(() => {});
      }
      await client.close().catch(() => {});
    })());
    try {
      await raceWithTimeout(pending, PROMPT_CLEANUP_TIMEOUT_MS);
    } finally {
      removeTerminationCleanup?.();
    }
  };
  removeTerminationCleanup = installPromptTerminationCleanup(promptProcess, cleanup);

  try {
    const config = await client.getConfig();
    const defaultModel = config.default_model;
    for (const warning of config.warnings ?? []) {
      stderr.write(`Warning: ${warning.message}\n`);
    }

    const resolved = await resolveKapPrintSession(client, opts, workDir, defaultModel, config.default_plan_mode === true, stderr);
    sessionId = resolved.session.id;

    let initialAgentPermission: 'manual' | 'yolo' | 'auto' | undefined;
    let initialAgentPlanMode = false;
    let snapshotSettled!: () => void;
    const snapshotReady = new Promise<void>((resolve) => {
      snapshotSettled = resolve;
    });

    const writer: PromptTurnWriter =
      outputFormat === 'stream-json'
        ? new PromptJsonWriter(stdout)
        : new PromptTranscriptWriter(stdout, stderr);

    let activeTurnId: string | undefined;
    let waitingForTurn = false;
    const liveItems = new Map<string, LiveItemTracker>();
    let turnResolved!: (turn: ConversationTurnHeader) => void;
    let turnRejected!: (err: Error) => void;
    const turnDone = new Promise<ConversationTurnHeader>((resolve, reject) => {
      turnResolved = resolve;
      turnRejected = reject;
    });

    const unsubscribe = client.onWsFrame((frame: KapWsFrame) => {
      if ('session_id' in frame && frame.session_id !== sessionId) return;
      if ('agent_id' in frame && frame.agent_id !== 'main') return;

      if (frame.type === 'agent') {
        if (initialAgentPermission === undefined && frame.permission_mode !== undefined) {
          initialAgentPermission = frame.permission_mode;
          initialAgentPlanMode = frame.plan_mode === true;
        }
        return;
      }

      if (frame.type === 'turns') {
        snapshotSettled();
        return;
      }

      if (frame.type === 'turns.failed') {
        snapshotSettled();
        if (waitingForTurn) {
          turnRejected(new Error(frame.msg));
        }
        return;
      }

      if (!waitingForTurn) return;

      switch (frame.type) {
        case 'turn.started': {
          if (activeTurnId === undefined) activeTurnId = frame.turn.turn_id;
          return;
        }
        case 'turn.updated': {
          if (activeTurnId !== undefined && frame.turn_id !== activeTurnId) return;
          if (frame.retry !== undefined) {
            writer.discardAssistant();
            writer.writeRetrying({
              failedAttempt: frame.retry.attempt,
              nextAttempt: frame.retry.next_attempt,
              maxAttempts: frame.retry.max_attempts,
              delayMs: frame.retry.delay_ms,
              errorName: frame.retry.error.name,
              errorMessage: frame.retry.error.message,
              statusCode: frame.retry.error.status_code,
            });
          }
          return;
        }
        case 'item.started': {
          if (activeTurnId === undefined) activeTurnId = frame.turn_id;
          if (frame.turn_id !== activeTurnId) return;
          handleItemStarted(writer, frame.item, liveItems, stderr);
          return;
        }
        case 'item.delta': {
          if (activeTurnId !== undefined && frame.turn_id !== activeTurnId) return;
          handleItemDelta(writer, frame.item_id, frame.field, frame.delta, liveItems, stderr);
          return;
        }
        case 'item.updated': {
          if (activeTurnId !== undefined && frame.turn_id !== activeTurnId) return;
          handleItemUpdated(writer, frame.item_id, frame.set, liveItems, stderr);
          return;
        }
        case 'item.ended': {
          if (activeTurnId !== undefined && frame.turn_id !== activeTurnId) return;
          handleItemEnded(writer, frame.item, liveItems);
          return;
        }
        case 'turn.ended': {
          if (activeTurnId !== undefined && frame.turn.turn_id !== activeTurnId) return;
          writer.flushAssistant();
          turnResolved(frame.turn);
          return;
        }
      }
    });

    try {
      await client.subscribeSession(sessionId);
      await snapshotReady;

      if (resolved.resumed) {
        if (initialAgentPlanMode) {
          stderr.write(
            `Session "${sessionId}" is in Plan mode, and its plan cannot be approved in print mode; ` +
              `review it with \`kimi -r ${sessionId}\`.\n`,
          );
        }
        previousPermissionMode = initialAgentPermission;
        await client.updateSessionProfile(sessionId, {
          agent_config: {
            ...(opts.model !== undefined ? { model: opts.model } : {}),
            permission_mode: 'auto',
          },
        });
      }

      waitingForTurn = true;
      const promptId = `p_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
      let submitResult;
      try {
        submitResult = await client.submitPrompt(sessionId, promptId, {
          content: [{ type: 'text', text: opts.prompt! }],
        });
      } catch (error) {
        if (error instanceof KapRequestError && error.code === SESSION_OCCUPIED_KAP_CODE) {
          reportSessionOccupied(error, outputFormat, stdout, stderr);
          return;
        }
        throw error;
      }

      if (submitResult.turn_id !== undefined) {
        activeTurnId = submitResult.turn_id;
      }
      if (submitResult.status === 'blocked') {
        writer.finish();
        throw new Error('Prompt hook blocked the request.');
      }

      const endedTurn = await turnDone;
      writer.flushAssistant();
      if (endedTurn.outcome !== 'completed') {
        writer.finish();
        throw new Error(formatKapTurnFailure(endedTurn));
      }

      if (endedTurn.continuation === 'background') {
        await client.waitSession(sessionId, 30_000).catch(() => {});
      }

      writer.finish();
    } finally {
      unsubscribe();
    }

    writeResumeHint(sessionId, outputFormat, stdout, stderr);
  } finally {
    await cleanup();
  }
}

async function resolveKapPrintSession(
  client: InProcessKapClient,
  opts: CLIOptions,
  workDir: string,
  defaultModel: string | undefined,
  defaultPlanMode: boolean,
  stderr: PromptOutput,
): Promise<{ readonly session: KapSession; readonly resumed: boolean }> {
  if (opts.session !== undefined) {
    let target: KapSession;
    try {
      target = await client.getSession(opts.session);
    } catch {
      throw new Error(`Session "${opts.session}" not found.`);
    }
    if (target.cwd && !sameDir(target.cwd, workDir)) {
      if (isDirectory(target.cwd)) {
        const hint = resumeElsewhereHint(opts.session, target.cwd);
        stderr.write(`${hint.summary}\n${hint.detail}\n\n`);
        throw new Error(hint.summary);
      }
      stderr.write(`Warning: working directory "${target.cwd}" no longer exists; continuing anyway.\n`);
    }
    return { session: target, resumed: true };
  }

  if (opts.continue) {
    const listed = await client.listSessions({ cwd: workDir, page_size: 1 });
    const first = listed.items[0];
    if (first !== undefined && 'cwd' in first) {
      return { session: first, resumed: true };
    }
    stderr.write(`No sessions to continue under "${workDir}"; starting a fresh session.\n`);
  }

  const model = requireConfiguredModel(opts.model, defaultModel);
  let agentProfileName = opts.agent;
  if (agentProfileName === undefined && opts.agentFiles[0] !== undefined) {
    const rawPath = opts.agentFiles[0];
    const resolvedPath = rawPath.startsWith('~/') ? `${homedir()}/${rawPath.slice(2)}` : rawPath;
    const text = await readFile(resolvedPath, 'utf8');
    const nameMatch = /^name\s*:\s*['"]?([^\n'"]+)['"]?/m.exec(text);
    if (nameMatch?.[1] !== undefined) agentProfileName = nameMatch[1].trim();
  }

  const session = await client.createSession({
    workspace_root: workDir,
    ...(opts.addDirs?.length ? { additional_dirs: opts.addDirs } : {}),
    agent_config: {
      profile: agentProfileName ?? 'agent',
      model,
      permission_mode: 'auto',
      plan_mode: false,
    },
  });
  if (defaultPlanMode) {
    stderr.write('default_plan_mode is not applied in print mode, because Plan mode waits for your review.\n');
  }
  return { session, resumed: false };
}

function handleItemStarted(
  writer: PromptTurnWriter,
  item: ConversationItem,
  liveItems: Map<string, LiveItemTracker>,
  stderr: PromptOutput,
): void {
  if (item.type === 'assistant_message') {
    liveItems.set(item.item_id, { type: item.type, textLen: item.text.length });
    if (item.text.length > 0) writer.writeAssistantDelta(item.text);
    return;
  }
  if (item.type === 'reasoning') {
    liveItems.set(item.item_id, { type: item.type, textLen: item.text.length });
    if (item.text.length > 0) writer.writeThinkingDelta(item.text);
    return;
  }
  if (item.type === 'tool_call') {
    const tracker: LiveItemTracker = {
      type: item.type,
      textLen: item.input_text?.length ?? 0,
      name: item.name,
      inputEmitted: item.input !== undefined,
      outputLen: item.output?.length ?? 0,
    };
    liveItems.set(item.item_id, tracker);
    if (item.input !== undefined) {
      writer.writeToolCall(item.item_id, item.name, item.input);
    } else if (item.input_text !== undefined && item.input_text.length > 0) {
      writer.writeToolCallDelta(item.item_id, item.name, item.input_text);
    }
    if (item.output !== undefined && item.output.length > 0) {
      stderr.write(item.output.endsWith('\n') ? item.output : `${item.output}\n`);
    }
    return;
  }
  if (item.type === 'user_message' && item.origin.kind === 'hook') {
    writer.writeHookResult({
      hookEvent: item.origin.hook_event,
      content: item.text,
    });
  }
}

function handleItemDelta(
  writer: PromptTurnWriter,
  itemId: string,
  field: 'text' | 'input_text' | 'output',
  delta: string,
  liveItems: Map<string, LiveItemTracker>,
  stderr: PromptOutput,
): void {
  const tracker = liveItems.get(itemId);
  if (tracker === undefined) return;
  if (tracker.type === 'assistant_message' && field === 'text') {
    tracker.textLen += delta.length;
    writer.writeAssistantDelta(delta);
    return;
  }
  if (tracker.type === 'reasoning' && field === 'text') {
    tracker.textLen += delta.length;
    writer.writeThinkingDelta(delta);
    return;
  }
  if (tracker.type === 'tool_call' && field === 'input_text') {
    tracker.textLen += delta.length;
    writer.writeToolCallDelta(itemId, tracker.name, delta);
    return;
  }
  if (tracker.type === 'tool_call' && field === 'output') {
    tracker.outputLen = (tracker.outputLen ?? 0) + delta.length;
    if (delta.length > 0) stderr.write(delta.endsWith('\n') ? delta : `${delta}\n`);
  }
}

function handleItemUpdated(
  writer: PromptTurnWriter,
  itemId: string,
  set: Partial<Omit<ToolCallItem, 'type' | 'item_id'>>,
  liveItems: Map<string, LiveItemTracker>,
  stderr: PromptOutput,
): void {
  const tracker = liveItems.get(itemId);
  if (tracker === undefined || tracker.type !== 'tool_call') return;
  if (set.name !== undefined) tracker.name = set.name;
  if (set.input !== undefined) {
    tracker.inputEmitted = true;
    writer.writeToolCall(itemId, tracker.name ?? '', set.input);
  }
  const status = set.fields?.['status'];
  if (typeof status === 'string' && status.length > 0 && tracker.lastStatus !== status) {
    tracker.lastStatus = status;
    stderr.write(status.endsWith('\n') ? status : `${status}\n`);
  }
}

function handleItemEnded(
  writer: PromptTurnWriter,
  item: ConversationItem,
  liveItems: Map<string, LiveItemTracker>,
): void {
  const tracker = liveItems.get(item.item_id);
  liveItems.delete(item.item_id);

  if (item.type === 'assistant_message') {
    const emitted = tracker?.textLen ?? 0;
    if (item.text.length > emitted) {
      writer.writeAssistantDelta(item.text.slice(emitted));
    }
    writer.flushAssistant();
    return;
  }
  if (item.type === 'reasoning') {
    const emitted = tracker?.textLen ?? 0;
    if (item.text.length > emitted) {
      writer.writeThinkingDelta(item.text.slice(emitted));
    }
    return;
  }
  if (item.type === 'tool_call') {
    if (item.input !== undefined && tracker?.inputEmitted !== true) {
      writer.writeToolCall(item.item_id, item.name, item.input);
    }
    const output =
      item.error !== undefined
        ? { text: item.error, isError: true }
        : item.output ?? '';
    writer.writeToolResult(item.item_id, output);
  }
}

function formatKapTurnFailure(turn: ConversationTurnHeader): string {
  if (turn.error?.code === 'provider.filtered' || turn.end_reason === 'filtered') {
    return 'Provider safety policy blocked the response.';
  }
  if (turn.error !== undefined) {
    const code = turn.error.provider_error_code ?? turn.error.code;
    return `${code}: ${turn.error.message}`.trimEnd();
  }
  if (turn.end_reason === 'blocked') {
    return 'Prompt hook blocked the request.';
  }
  return `Prompt turn ended with reason: ${turn.end_reason ?? turn.outcome ?? 'failed'}`;
}

function reportSessionOccupied(
  error: KapRequestError,
  outputFormat: PromptOutputFormat,
  stdout: PromptOutput,
  stderr: PromptOutput,
): void {
  if (outputFormat === 'stream-json') {
    stdout.write(
      `${JSON.stringify({ type: 'error', code: 'session.occupied', message: error.message, details: error.details })}\n`,
    );
  } else {
    stderr.write(`${error.message}\n`);
  }
  process.exitCode = PRINT_EXIT_SESSION_OCCUPIED;
}
