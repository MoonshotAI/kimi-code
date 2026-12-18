import type { IHostProcessService } from '#/os/interface/hostProcess';

import { runHook } from './runHook';
import type {
  HookBlockDecision,
  HookDef,
  HookMatcherValue,
  HookResult,
} from './types';

import type { ExternalHooksRunnerTriggerArgs } from '../app/externalHooksRunner';

const DEFAULT_HOOK_TIMEOUT_SECONDS = 30;

export interface HookRunCallbacks {
  readonly onTriggered?: (event: string, target: string, count: number) => void;
  readonly onResolved?: (
    event: string,
    target: string,
    action: string,
    reason: string | undefined,
    durationMs: number,
  ) => void;
  readonly onError?: (event: string, hook: HookDef, message: string) => void;
}

export function indexHooks(hooks: readonly HookDef[]): Map<string, HookDef[]> {
  const byEvent = new Map<string, HookDef[]>();
  for (const hook of hooks) {
    const entries = byEvent.get(hook.event) ?? [];
    entries.push(hook);
    byEvent.set(hook.event, entries);
  }
  return byEvent;
}

export async function runMatchedHooks(
  hostProcess: IHostProcessService,
  byEvent: ReadonlyMap<string, readonly HookDef[]>,
  event: string,
  args: ExternalHooksRunnerTriggerArgs,
  callbacks: HookRunCallbacks = {},
): Promise<HookResult[]> {
  const matcherValue = matcherValueText(args.matcherValue);
  const cwd = args.cwd ?? '';
  const matched: HookDef[] = [];
  const seen = new Set<string>();
  for (const hook of byEvent.get(event) ?? []) {
    if (!matches(hook.matcher ?? '', matcherValue)) continue;
    const key = (hook.cwd ?? '') + '\0' + hook.command;
    if (seen.has(key)) continue;
    seen.add(key);
    matched.push(hook);
  }
  if (matched.length === 0) return [];

  try {
    callbacks.onTriggered?.(event, matcherValue, matched.length);
  } catch {}

  const inputData = toHookInputData({
    hookEventName: event,
    sessionId: args.sessionId ?? '',
    cwd,
    ...args.inputData,
  });

  const startedAt = Date.now();
  const results = await Promise.all(
    matched.map((hook) =>
      runHook(hostProcess, hook.command, inputData, {
        timeout: hook.timeout ?? DEFAULT_HOOK_TIMEOUT_SECONDS,
        cwd: hook.cwd ?? (cwd === '' ? undefined : cwd),
        env: hook.env,
        signal: args.signal,
      }),
    ),
  );

  for (let index = 0; index < matched.length; index++) {
    const hook = matched[index];
    const result = results[index];
    if (hook === undefined || result === undefined) continue;
    const failure = hookExecutionError(hook, result);
    if (failure === undefined) continue;
    try {
      callbacks.onError?.(event, hook, failure);
    } catch {}
  }

  const decision = blockDecision(event, results);
  try {
    callbacks.onResolved?.(
      event,
      matcherValue,
      decision === undefined ? 'allow' : decision.block ? 'block' : 'allow',
      decision?.reason,
      Date.now() - startedAt,
    );
  } catch {}

  return results;
}

export function blockDecision(
  event: string,
  results: readonly HookResult[],
): HookBlockDecision | undefined {
  const block = results.find((result) => result.action === 'block');
  if (block === undefined) return undefined;
  const reason = block.reason?.trim();
  return {
    block: true,
    reason: reason === undefined || reason.length === 0 ? `Blocked by ${event} hook` : reason,
  };
}

export interface HookMutationDecision<T> {
  readonly value?: T;
  readonly invalid?: string;
}

export function updatedInputDecision(
  results: readonly HookResult[],
): HookMutationDecision<Record<string, unknown>> {
  let value: Record<string, unknown> | undefined;
  let invalid: string | undefined;
  for (const result of results) {
    if (result.invalidUpdatedInput !== undefined) invalid ??= result.invalidUpdatedInput;
    if (result.updatedInput !== undefined) value = result.updatedInput;
  }
  return { value, invalid };
}

export function updatedToolOutputDecision(
  results: readonly HookResult[],
): HookMutationDecision<string | readonly unknown[]> {
  let value: string | readonly unknown[] | undefined;
  let invalid: string | undefined;
  for (const result of results) {
    if (result.invalidUpdatedToolOutput !== undefined) invalid ??= result.invalidUpdatedToolOutput;
    if (result.updatedToolOutput !== undefined) value = result.updatedToolOutput;
  }
  return { value, invalid };
}

export function collectAdditionalContext(results: readonly HookResult[]): string | undefined {
  const contexts = results
    .filter(
      (result) =>
        result.action !== 'block' &&
        result.timedOut !== true &&
        result.errored !== true &&
        (result.exitCode === undefined || result.exitCode === 0),
    )
    .map((result) => result.additionalContext)
    .filter((context): context is string => context !== undefined);
  return contexts.length === 0 ? undefined : contexts.join('\n');
}

export function hookExecutionError(hook: HookDef, result: HookResult): string | undefined {
  if (result.error !== undefined) return result.error;
  if (result.timedOut === true) {
    return `timed out after ${hook.timeout ?? DEFAULT_HOOK_TIMEOUT_SECONDS}s`;
  }
  if (result.exitCode !== undefined && result.exitCode !== 0 && result.exitCode !== 2) {
    return `exited with exit code ${result.exitCode}`;
  }
  return undefined;
}

export function matchesHookPattern(pattern: string, value: string): boolean {
  return matches(pattern, value);
}

export function extractMatcherValueText(value: HookMatcherValue | undefined): string {
  return matcherValueText(value);
}

export function formatHookInputData(input: Record<string, unknown>): Record<string, unknown> {
  return toHookInputData(input);
}

function matches(pattern: string, value: string): boolean {
  if (pattern.length === 0) return true;
  try {
    return new RegExp(pattern).test(value);
  } catch {
    return false;
  }
}

function matcherValueText(value: HookMatcherValue | undefined): string {
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  return value
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join(' ');
}

function toHookInputData(input: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    result[camelToSnake(key)] = value;
  }
  return result;
}

function camelToSnake(value: string): string {
  return value.replaceAll(/[A-Z]/g, (ch) => `_${ch.toLowerCase()}`);
}
