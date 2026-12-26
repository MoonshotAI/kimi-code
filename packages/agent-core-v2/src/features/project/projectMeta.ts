import { isAbsolute, join, normalize } from 'pathe';

import { Error2, ErrorCodes } from '#/errors';

import { isIconId, isProjectColor, requireIconId, requireProjectColor } from './projectRoles';
import { changeModelChoice, readRoleModels, thinkingOfChoice, type ModelChoice } from './roleFields';
import type { UpdateProjectInput } from './projectStore';
import {
  PROJECT_META_VERSION,
  type KimiProjectMeta,
  type ProjectDirectoryPaths,
  type ProjectFileEntry,
  type ProjectFileKind,
  type ProjectNotificationSettings,
  type ProjectWorktreeSettings,
} from './projectTypes';

export const DEFAULT_WORKTREE_SETTINGS: ProjectWorktreeSettings = {
  mode: 'coordinator',
  reuse: true,
  maxSpares: 5,
  spareTtlDays: 7,
};

export const DEFAULT_NOTIFICATION_SETTINGS: ProjectNotificationSettings = {
  enabled: true,
  coordinator: true,
  threads: 'needs_you',
};

const WORKTREE_MODES: readonly unknown[] = ['never', 'coordinator', 'always'];
const NOTIFY_THREADS: readonly unknown[] = ['needs_you', 'needs_you_or_finished', 'never'];
const PROJECT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;

export function patchKimiProjectMeta(
  existing: KimiProjectMeta,
  patch: Omit<UpdateProjectInput, 'workspacePath'>,
): KimiProjectMeta {
  const name = patch.name === undefined ? existing.name : patch.name.trim();
  if (name.length === 0) throw invalid('Project name must not be empty');
  return definedOnly<KimiProjectMeta>({
    ...existing,
    version: PROJECT_META_VERSION,
    name,
    description: patch.description === undefined ? existing.description : patch.description.trim(),
    workspaceId: patchText(existing.workspaceId, patch.workspaceId),
    coordinatorSessionId: patchText(existing.coordinatorSessionId, patch.coordinatorSessionId),
    icon: patchValue(existing.icon, patch.icon, requireIconId),
    color: patchValue(existing.color, patch.color, requireProjectColor),
    ...coordinatorFields(
      changeModelChoice(
        { models: existing.coordinatorModels, thinking: existing.coordinatorThinking },
        { models: patch.coordinatorModels, model: patch.coordinatorModel, thinking: patch.coordinatorThinking },
      ),
    ),
    ...defaultThreadFields(
      changeModelChoice(
        { models: existing.defaultThreadModels, thinking: existing.defaultThreadThinking },
        { models: patch.defaultThreadModels, model: patch.defaultThreadModel, thinking: patch.defaultThreadThinking },
      ),
    ),
    maxConcurrentThreads: patchValue(
      existing.maxConcurrentThreads,
      patch.maxConcurrentThreads,
      (value) => requireInteger('maxConcurrentThreads', value, 1, 20),
    ),
    continueAfterLimitReset: patch.continueAfterLimitReset ?? existing.continueAfterLimitReset,
    notifications: patchValue(existing.notifications, patch.notifications, requireNotifications),
    worktree: patchValue(existing.worktree, patch.worktree, (value) =>
      requireWorktree({ ...(existing.worktree ?? DEFAULT_WORKTREE_SETTINGS), ...definedOnly(value) }),
    ),
    archivedAt:
      patch.archived === undefined
        ? existing.archivedAt
        : patch.archived
          ? (existing.archivedAt ?? Date.now())
          : undefined,
  });
}

export function normalizeKimiProjectMeta(
  raw: Record<string, unknown>,
  projectId: string,
  paths: ProjectDirectoryPaths,
): KimiProjectMeta | undefined {
  const version = raw['version'] ?? 1;
  if (typeof version !== 'number' || version > PROJECT_META_VERSION) {
    throw new Error2(
      ErrorCodes.PROJECT_STATE_INVALID,
      `Project "${projectId}" was saved by a newer version of the app`,
    );
  }
  const name = text(raw['name'])?.trim();
  if (name === undefined || name.length === 0) return undefined;
  const files = (Array.isArray(raw['files']) ? raw['files'] : [])
    .map((item) => normalizeFile(item, paths))
    .filter((item) => item !== undefined);
  return definedOnly<KimiProjectMeta>({
    version: PROJECT_META_VERSION,
    id: typeof raw['id'] === 'string' && PROJECT_ID_PATTERN.test(raw['id']) ? raw['id'] : projectId,
    name,
    description: typeof raw['description'] === 'string' ? raw['description'] : '',
    icon: isIconId(raw['icon']) ? raw['icon'] : undefined,
    color: isProjectColor(raw['color']) ? raw['color'] : undefined,
    workspaceId: text(raw['workspaceId']),
    workspacePath: text(raw['workspacePath']),
    coordinatorSessionId: text(raw['coordinatorSessionId']),
    ...coordinatorFields(
      readModelChoice(raw['coordinatorModels'], raw['coordinatorModel'], raw['coordinatorThinking']),
    ),
    ...defaultThreadFields(
      readModelChoice(raw['defaultThreadModels'], raw['defaultThreadModel'], raw['defaultThreadThinking']),
    ),
    maxConcurrentThreads: number(raw['maxConcurrentThreads']),
    continueAfterLimitReset:
      typeof raw['continueAfterLimitReset'] === 'boolean' ? raw['continueAfterLimitReset'] : undefined,
    authorizedPaths: pathList(raw['authorizedPaths']),
    revokedPaths: pathList(raw['revokedPaths']),
    notifications: validOrUndefined(() =>
      isRecord(raw['notifications'])
        ? requireNotifications({ ...DEFAULT_NOTIFICATION_SETTINGS, ...raw['notifications'] })
        : undefined,
    ),
    worktree: validOrUndefined(() =>
      isRecord(raw['worktree'])
        ? requireWorktree({ ...DEFAULT_WORKTREE_SETTINGS, ...raw['worktree'] })
        : undefined,
    ),
    archivedAt: number(raw['archivedAt']),
    files,
    createdAt: number(raw['createdAt']) ?? 0,
    updatedAt: number(raw['updatedAt']) ?? 0,
  });
}

/** Files of earlier versions have only the short form. */
function readModelChoice(models: unknown, model: unknown, thinking: unknown): ModelChoice {
  return { models: readRoleModels({ models, model, thinking }), thinking: text(thinking) };
}

function coordinatorFields(
  choice: ModelChoice,
): Pick<KimiProjectMeta, 'coordinatorModels'> & Record<'coordinatorModel' | 'coordinatorThinking', string | undefined> {
  return {
    coordinatorModels: choice.models,
    coordinatorModel: choice.models[0]?.model,
    coordinatorThinking: thinkingOfChoice(choice),
  };
}

function defaultThreadFields(
  choice: ModelChoice,
): Pick<KimiProjectMeta, 'defaultThreadModels'> & Record<'defaultThreadModel' | 'defaultThreadThinking', string | undefined> {
  return {
    defaultThreadModels: choice.models,
    defaultThreadModel: choice.models[0]?.model,
    defaultThreadThinking: thinkingOfChoice(choice),
  };
}

function normalizeFile(item: unknown, paths: ProjectDirectoryPaths): ProjectFileEntry | undefined {
  if (!isRecord(item)) return undefined;
  const rawKind = item['kind'];
  const kind = fileKind(rawKind);
  const path = typeof item['path'] === 'string' ? item['path'] : kind === 'text' ? '' : undefined;
  if (
    typeof item['id'] !== 'string' ||
    kind === undefined ||
    typeof item['name'] !== 'string' ||
    path === undefined
  ) {
    return undefined;
  }
  return definedOnly<ProjectFileEntry>({
    id: item['id'],
    kind,
    name: item['name'],
    path:
      rawKind === 'uploaded' && path.length > 0 && !isAbsolute(path)
        ? join(paths.filesDir, path)
        : path,
    content: typeof item['content'] === 'string' ? item['content'] : undefined,
    size: number(item['size']),
    mimeType: typeof item['mimeType'] === 'string' ? item['mimeType'] : undefined,
    note: text(item['note']),
    createdAt: number(item['createdAt']) ?? 0,
    updatedAt: number(item['updatedAt']) ?? 0,
  });
}

function pathList(value: unknown): readonly string[] | undefined {
  const items = (Array.isArray(value) ? value : [])
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => normalize(item.trim()));
  return items.length > 0 ? [...new Set(items)] : undefined;
}

function fileKind(raw: unknown): ProjectFileKind | undefined {
  if (raw === 'file' || raw === 'folder' || raw === 'link' || raw === 'text') return raw;
  return raw === 'workspace' || raw === 'uploaded' ? 'file' : undefined;
}

function requireNotifications(value: ProjectNotificationSettings): ProjectNotificationSettings {
  if (
    typeof value.enabled !== 'boolean' ||
    typeof value.coordinator !== 'boolean' ||
    !NOTIFY_THREADS.includes(value.threads)
  ) {
    throw invalid('Invalid notification settings');
  }
  return { enabled: value.enabled, coordinator: value.coordinator, threads: value.threads };
}

function requireWorktree(value: ProjectWorktreeSettings): ProjectWorktreeSettings {
  const dir = value.dir?.trim();
  if (!WORKTREE_MODES.includes(value.mode) || typeof value.reuse !== 'boolean') {
    throw invalid('Invalid worktree settings');
  }
  if (dir && !isAbsolute(dir)) throw invalid('The worktrees folder must be an absolute path');
  return {
    mode: value.mode,
    ...(dir ? { dir: normalize(dir) } : {}),
    reuse: value.reuse,
    maxSpares: requireInteger('maxSpares', value.maxSpares, 0, 20),
    spareTtlDays: requireInteger('spareTtlDays', value.spareTtlDays, 1, 90),
  };
}

function requireInteger(name: string, value: number, min: number, max: number): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw invalid(`${name} must be an integer between ${String(min)} and ${String(max)}`);
  }
  return value;
}

function patchText(existing: string | undefined, patch: string | null | undefined): string | undefined {
  if (patch === undefined) return existing;
  return patch?.trim() || undefined;
}

function patchValue<T, P>(
  existing: T | undefined,
  patch: P | null | undefined,
  read: (value: P) => T,
): T | undefined {
  if (patch === undefined) return existing;
  return patch === null || patch === '' ? undefined : read(patch);
}

function validOrUndefined<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

function definedOnly<T extends object>(value: { [K in keyof T]: T[K] | undefined }): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function invalid(message: string): Error2 {
  return new Error2(ErrorCodes.REQUEST_INVALID, message);
}
