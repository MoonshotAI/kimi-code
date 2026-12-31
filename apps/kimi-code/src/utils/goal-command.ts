import { t } from '#/tui/i18n';

const MAX_GOAL_OBJECTIVE_LENGTH = 4000;

export type ParsedGoalCommand =
  | { readonly kind: 'status' }
  | { readonly kind: 'pause' }
  | { readonly kind: 'resume' }
  | { readonly kind: 'cancel' }
  | {
      readonly kind: 'create';
      readonly objective: string;
      readonly replace: boolean;
    }
  | { readonly kind: 'next-add'; readonly objective: string }
  | { readonly kind: 'next-manage' }
  | {
      readonly kind: 'error';
      readonly message: string;
      readonly severity?: 'error' | 'hint';
      readonly restoreInput?: boolean;
    };

const CONTROL_SUBCOMMANDS = new Set(['pause', 'resume', 'cancel']);

export function parseGoalCommand(rawArgs: string): ParsedGoalCommand {
  const args = rawArgs.trim();
  if (args.length === 0 || args === 'status') return { kind: 'status' };

  const tokens = args.split(/\s+/);
  const first = tokens[0];
  if (first === 'next') {
    return parseNextGoalCommand(tokens);
  }
  if (first !== undefined && CONTROL_SUBCOMMANDS.has(first) && tokens.length === 1) {
    return { kind: first as 'pause' | 'resume' | 'cancel' };
  }

  let index = 0;
  let replace = false;
  if (tokens[index] === 'replace') {
    replace = true;
    index += 1;
  }
  if (tokens[index] === '--') {
    index += 1;
  }

  const objective = tokens.slice(index).join(' ').trim();
  if (objective.length === 0) {
    return {
      kind: 'error',
      severity: 'hint',
      message: t({
        en: 'Provide a goal objective, e.g. `/goal Ship feature X`.',
        zh: '请写明目标，例如 `/goal 完成功能 X`。',
      }),
    };
  }
  if (objective.length > MAX_GOAL_OBJECTIVE_LENGTH) {
    return {
      kind: 'error',
      restoreInput: true,
      message: t({
        en: `Goal objective is too long (max ${MAX_GOAL_OBJECTIVE_LENGTH} characters). Put long content in a file and reference the file path.`,
        zh: `目标内容太长（最多 ${MAX_GOAL_OBJECTIVE_LENGTH} 个字符）。把长内容放进文件，再引用文件路径。`,
      }),
    };
  }
  return { kind: 'create', objective, replace };
}

function parseNextGoalCommand(tokens: readonly string[]): ParsedGoalCommand {
  if (tokens.length === 2 && tokens[1] === 'manage') return { kind: 'next-manage' };
  let index = 1;
  if (tokens[index] === '--') index += 1;
  const objective = tokens.slice(index).join(' ').trim();
  if (objective.length === 0) {
    return {
      kind: 'error',
      severity: 'hint',
      message: t({
        en: 'Provide an upcoming goal objective, e.g. `/goal next Ship feature X`, or use `/goal next manage`.',
        zh: '请写明后续目标，例如 `/goal next 完成功能 X`，或用 `/goal next manage` 管理。',
      }),
    };
  }
  if (objective.length > MAX_GOAL_OBJECTIVE_LENGTH) {
    return {
      kind: 'error',
      restoreInput: true,
      message: t({
        en: `Goal objective is too long (max ${MAX_GOAL_OBJECTIVE_LENGTH} characters). Put long content in a file and reference the file path.`,
        zh: `目标内容太长（最多 ${MAX_GOAL_OBJECTIVE_LENGTH} 个字符）。把长内容放进文件，再引用文件路径。`,
      }),
    };
  }
  return { kind: 'next-add', objective };
}

export function goalObjectiveLengthWarning(text: string): string | undefined {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith('/goal')) return undefined;
  const args = trimmed.slice('/goal'.length);
  if (args.length > 0 && args.charAt(0) !== ' ') return undefined;
  const objective = extractGoalObjective(args);
  if (objective === undefined || objective.length <= MAX_GOAL_OBJECTIVE_LENGTH) return undefined;
  return t({
    en: `Goal objective is too long (${objective.length}/${MAX_GOAL_OBJECTIVE_LENGTH} characters); put long content in a file and reference the file path.`,
    zh: `目标内容太长（${objective.length}/${MAX_GOAL_OBJECTIVE_LENGTH} 个字符）。把长内容放进文件，再引用文件路径。`,
  });
}

function extractGoalObjective(rawArgs: string): string | undefined {
  const args = rawArgs.trim();
  if (args.length === 0 || args === 'status') return undefined;
  const tokens = args.split(/\s+/);
  const first = tokens[0];
  let index = 0;
  if (first === 'next') {
    if (tokens.length === 2 && tokens[1] === 'manage') return undefined;
    index = 1;
  } else {
    if (first !== undefined && CONTROL_SUBCOMMANDS.has(first) && tokens.length === 1) {
      return undefined;
    }
    if (tokens[index] === 'replace') index += 1;
  }
  if (tokens[index] === '--') index += 1;
  return tokens.slice(index).join(' ').trim();
}
