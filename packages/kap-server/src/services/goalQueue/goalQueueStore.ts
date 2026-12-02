import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { Error2, ErrorCodes } from '@moonshot-ai/agent-core-v2';

const GOAL_QUEUE_FILE = 'upcoming-goals.json';
const GOAL_QUEUE_VERSION = 1;

export const MAX_GOAL_QUEUE_OBJECTIVE_LENGTH = 4000;

export interface UpcomingGoal {
  readonly id: string;
  readonly objective: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface GoalQueueSnapshot {
  readonly goals: readonly UpcomingGoal[];
}

export type GoalQueueMoveDirection = 'up' | 'down';

interface GoalQueueFile {
  readonly version: typeof GOAL_QUEUE_VERSION;
  readonly goals: readonly UpcomingGoal[];
}

const queueMutationLocks = new Map<string, Promise<void>>();

export function goalQueuePath(sessionDir: string): string {
  return join(sessionDir, GOAL_QUEUE_FILE);
}

export async function readGoalQueue(sessionDir: string): Promise<GoalQueueSnapshot> {
  return toSnapshot(await readQueueFile(sessionDir));
}

export async function appendGoalQueueItem(
  sessionDir: string,
  input: { readonly objective: string },
): Promise<GoalQueueSnapshot> {
  const objective = normalizeObjective(input.objective);
  const snapshot = await withQueueMutationLock(sessionDir, async () => {
    const state = await readQueueFile(sessionDir);
    const now = new Date().toISOString();
    const goal: UpcomingGoal = { id: randomUUID(), objective, createdAt: now, updatedAt: now };
    const next: GoalQueueFile = { version: GOAL_QUEUE_VERSION, goals: [...state.goals, goal] };
    await writeQueueFile(sessionDir, next);
    return toSnapshot(next);
  });
  return snapshot;
}

export async function updateGoalQueueItem(
  sessionDir: string,
  input: { readonly goalId: string; readonly objective: string },
): Promise<GoalQueueSnapshot> {
  const objective = normalizeObjective(input.objective);
  const snapshot = await withQueueMutationLock(sessionDir, async () => {
    const state = await readQueueFile(sessionDir);
    const index = findGoalIndex(state, input.goalId);
    const current = state.goals[index];
    if (current === undefined) {
      throw new Error2(ErrorCodes.GOAL_NOT_FOUND, `Queued goal ${input.goalId} does not exist`);
    }
    const goals = [...state.goals];
    goals[index] = { ...current, objective, updatedAt: timestampAfter(current.updatedAt) };
    const next: GoalQueueFile = { version: GOAL_QUEUE_VERSION, goals };
    await writeQueueFile(sessionDir, next);
    return toSnapshot(next);
  });
  return snapshot;
}

export async function removeGoalQueueItem(
  sessionDir: string,
  input: { readonly goalId: string },
): Promise<GoalQueueSnapshot> {
  const snapshot = await withQueueMutationLock(sessionDir, async () => {
    const state = await readQueueFile(sessionDir);
    const index = findGoalIndex(state, input.goalId);
    const goals = state.goals.filter((_, goalIndex) => goalIndex !== index);
    const next: GoalQueueFile = { version: GOAL_QUEUE_VERSION, goals };
    await writeQueueFile(sessionDir, next);
    return toSnapshot(next);
  });
  return snapshot;
}

export async function restoreGoalQueueItem(
  sessionDir: string,
  goal: UpcomingGoal,
): Promise<GoalQueueSnapshot> {
  const objective = normalizeObjective(goal.objective);
  const snapshot = await withQueueMutationLock(sessionDir, async () => {
    const state = await readQueueFile(sessionDir);
    if (state.goals.some((item) => item.id === goal.id)) {
      return toSnapshot(state);
    }
    const restored: UpcomingGoal = { ...goal, objective };
    const next: GoalQueueFile = { version: GOAL_QUEUE_VERSION, goals: [restored, ...state.goals] };
    await writeQueueFile(sessionDir, next);
    return toSnapshot(next);
  });
  return snapshot;
}

export async function moveGoalQueueItem(
  sessionDir: string,
  input: { readonly goalId: string; readonly direction: GoalQueueMoveDirection },
): Promise<GoalQueueSnapshot> {
  const snapshot = await withQueueMutationLock(sessionDir, async () => {
    const state = await readQueueFile(sessionDir);
    const index = findGoalIndex(state, input.goalId);
    const targetIndex = input.direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= state.goals.length) {
      return toSnapshot(state);
    }
    const goals = [...state.goals];
    const [moved] = goals.splice(index, 1);
    if (moved === undefined) {
      throw new Error2(ErrorCodes.GOAL_NOT_FOUND, `Queued goal ${input.goalId} does not exist`);
    }
    goals.splice(targetIndex, 0, moved);
    const next: GoalQueueFile = { version: GOAL_QUEUE_VERSION, goals };
    await writeQueueFile(sessionDir, next);
    return toSnapshot(next);
  });
  return snapshot;
}

async function readQueueFile(sessionDir: string): Promise<GoalQueueFile> {
  const filePath = goalQueuePath(sessionDir);
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf-8');
  } catch (error) {
    if (isErrno(error, 'ENOENT')) return emptyQueueFile();
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error2(
      ErrorCodes.CONFIG_INVALID,
      `Invalid JSON in goal queue ${filePath}: ${describeError(error)}`,
    );
  }

  if (!isRecord(parsed)) {
    throw new Error2(
      ErrorCodes.CONFIG_INVALID,
      `Goal queue ${filePath} is not a JSON object`,
    );
  }
  if (parsed['version'] !== GOAL_QUEUE_VERSION) {
    throw new Error2(
      ErrorCodes.CONFIG_INVALID,
      `Goal queue ${filePath} has unsupported version ${String(parsed['version'])}`,
    );
  }
  const goals = Array.isArray(parsed['goals']) ? parsed['goals'].filter(isUpcomingGoal) : [];
  return { version: GOAL_QUEUE_VERSION, goals };
}

async function writeQueueFile(sessionDir: string, file: GoalQueueFile): Promise<void> {
  const filePath = goalQueuePath(sessionDir);
  await mkdir(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  await writeFile(tmpPath, `${JSON.stringify(file, null, 2)}\n`, 'utf-8');
  await rename(tmpPath, filePath);
}

async function withQueueMutationLock<T>(
  sessionDir: string,
  work: () => Promise<T>,
): Promise<T> {
  const filePath = goalQueuePath(sessionDir);
  const previous = queueMutationLocks.get(filePath) ?? Promise.resolve();
  const run = previous.catch(ignore).then(work);
  const lock = run.then(ignore, ignore);
  queueMutationLocks.set(filePath, lock);
  try {
    return await run;
  } finally {
    if (queueMutationLocks.get(filePath) === lock) {
      queueMutationLocks.delete(filePath);
    }
  }
}

function ignore(): void {}

function emptyQueueFile(): GoalQueueFile {
  return { version: GOAL_QUEUE_VERSION, goals: [] };
}

function toSnapshot(file: GoalQueueFile): GoalQueueSnapshot {
  return { goals: file.goals };
}

function normalizeObjective(value: string): string {
  const objective = value.trim();
  if (objective.length === 0) {
    throw new Error2(ErrorCodes.GOAL_OBJECTIVE_EMPTY, 'Queued goal objective must not be empty');
  }
  if (objective.length > MAX_GOAL_QUEUE_OBJECTIVE_LENGTH) {
    throw new Error2(
      ErrorCodes.GOAL_OBJECTIVE_TOO_LONG,
      `Queued goal objective must be at most ${MAX_GOAL_QUEUE_OBJECTIVE_LENGTH} characters`,
    );
  }
  return objective;
}

function findGoalIndex(file: GoalQueueFile, goalId: string): number {
  const index = file.goals.findIndex((goal) => goal.id === goalId);
  if (index === -1) {
    throw new Error2(ErrorCodes.GOAL_NOT_FOUND, `Queued goal ${goalId} does not exist`);
  }
  return index;
}

function isUpcomingGoal(value: unknown): value is UpcomingGoal {
  if (!isRecord(value)) return false;
  return (
    isNonEmptyString(value['id']) &&
    isNonEmptyString(value['objective']) &&
    isNonEmptyString(value['createdAt']) &&
    isNonEmptyString(value['updatedAt'])
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function timestampAfter(previous: string): string {
  const now = new Date();
  const previousMs = Date.parse(previous);
  if (Number.isFinite(previousMs) && now.getTime() <= previousMs) {
    return new Date(previousMs + 1).toISOString();
  }
  return now.toISOString();
}

function isErrno(error: unknown, code: string): boolean {
  return isRecord(error) && error['code'] === code;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
