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
  readonly onExecuted?: (event: string, hooks: readonly HookDef[]) => void;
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
  try {
    callbacks.onExecuted?.(event, matched);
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

export function collectAppendedToolOutputs(
  results: readonly HookResult[],
): HookMutationDecision<readonly string[]> {
  const appended: string[] = [];
  let invalid: string | undefined;
  for (const result of results) {
    if (result.invalidAppendToolOutput !== undefined) {
      invalid ??= result.invalidAppendToolOutput;
    }
    if (
      result.action !== 'block' &&
      result.timedOut !== true &&
      result.errored !== true &&
      (result.exitCode === undefined || result.exitCode === 0) &&
      typeof result.appendToolOutput === 'string' &&
      result.appendToolOutput.length > 0
    ) {
      appended.push(result.appendToolOutput);
    }
  }
  return {
    value: appended.length > 0 ? appended : undefined,
    invalid,
  };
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

export const MAX_HOOK_MATCHER_LENGTH = 256;

export function isSafeLinearHookMatcher(pattern: string): boolean {
  if (pattern.length === 0) return true;
  if (pattern.length > MAX_HOOK_MATCHER_LENGTH) return false;
  if (pattern.includes('\0')) return false;

  const groupStack: Array<{ hasInnerQuantifier: boolean; hasAlternation: boolean }> = [];
  let inCharClass = false;
  let lastWasQuantifier = false;

  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!;
    if (ch === '\\') {
      const next = pattern[i + 1];
      if (next === undefined) return false;
      if (!inCharClass && ((next >= '1' && next <= '9') || next === 'k')) {
        return false;
      }
      i += 1;
      lastWasQuantifier = false;
      continue;
    }

    if (inCharClass) {
      if (ch === ']') {
        inCharClass = false;
      }
      continue;
    }

    if (ch === '[') {
      inCharClass = true;
      lastWasQuantifier = false;
      continue;
    }

    if (ch === '(') {
      if (pattern[i + 1] === '?') {
        const look = pattern[i + 2];
        if (look === '=' || look === '!' || look === '<') {
          return false;
        }
      }
      groupStack.push({ hasInnerQuantifier: false, hasAlternation: false });
      lastWasQuantifier = false;
      continue;
    }

    if (ch === '|') {
      const top = groupStack[groupStack.length - 1];
      if (top !== undefined) {
        top.hasAlternation = true;
      }
      lastWasQuantifier = false;
      continue;
    }

    if (ch === ')') {
      const closed = groupStack.pop();
      if (closed === undefined) return false;
      const next = pattern[i + 1];
      const nextIsQuantifier = next === '*' || next === '+' || next === '?' || next === '{';
      if (nextIsQuantifier && closed.hasInnerQuantifier) {
        return false;
      }
      if ((next === '*' || next === '+' || next === '{') && closed.hasAlternation) {
        return false;
      }
      if (closed.hasInnerQuantifier) {
        const parent = groupStack[groupStack.length - 1];
        if (parent !== undefined) {
          parent.hasInnerQuantifier = true;
        }
      }
      lastWasQuantifier = false;
      continue;
    }

    if (ch === '*' || ch === '+' || ch === '?' || ch === '{') {
      const isGroupPrefixQuestion = ch === '?' && i > 0 && pattern[i - 1] === '(';
      if (!isGroupPrefixQuestion) {
        if (lastWasQuantifier && ch !== '?') {
          return false;
        }
        for (const frame of groupStack) {
          frame.hasInnerQuantifier = true;
        }
        lastWasQuantifier = ch !== '?';
        if (ch === '{') {
          const closeBrace = pattern.indexOf('}', i + 1);
          if (closeBrace === -1) return false;
          const rangeText = pattern.slice(i + 1, closeBrace);
          if (!/^\d{1,3}(?:,\d{0,3})?$/.test(rangeText)) return false;
          i = closeBrace;
        }
        continue;
      }
    }

    lastWasQuantifier = false;
  }

  if (inCharClass || groupStack.length > 0) return false;

  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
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
