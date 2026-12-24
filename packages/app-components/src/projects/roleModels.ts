import type { AppModel, AppProjectRole, AppProjectRoleModel, AppProjectSummary } from '@moonshot-ai/app-core/api';
import { defaultThinkingLevelFor, modelDisplayName, segmentsFor } from '@moonshot-ai/app-core/lib';
import { levelText, type Translate } from './settings/format';

export interface LevelRange {
  from: number;
  to: number;
}

export function findModel(id: string, models: readonly AppModel[]): AppModel | undefined {
  return models.find((model) => model.id === id) ?? models.find((model) => model.model === id);
}

export function roleModelName(id: string, models: readonly AppModel[]): string {
  return modelDisplayName(id, models) ?? id;
}

export function thinkingLevels(model: AppModel | undefined): string[] {
  if (model === undefined) return [];
  const levels = segmentsFor(model);
  const ordered = levels.includes('off') ? ['off', ...levels.filter((level) => level !== 'off')] : [...levels];
  return ordered.length < 2 ? [] : ordered;
}

export function hasOwnRange(entry: AppProjectRoleModel): boolean {
  return entry.from !== undefined || entry.to !== undefined;
}

export function rangeOf(entry: AppProjectRoleModel, model: AppModel | undefined): LevelRange {
  const levels = thinkingLevels(model);
  const at = (level: string | undefined, fallback: number) => {
    const index = level === undefined ? -1 : levels.indexOf(level);
    return index < 0 ? fallback : index;
  };
  if (!hasOwnRange(entry)) {
    const own = at(defaultThinkingLevelFor(model), levels.length - 1);
    return { from: own, to: own };
  }
  const from = at(entry.from ?? entry.to, 0);
  return { from, to: Math.max(from, at(entry.to ?? entry.from, levels.length - 1)) };
}

export function newRoleModel(model: AppModel): AppProjectRoleModel {
  const levels = thinkingLevels(model);
  if (levels.length === 0) return { model: model.id };
  const lowest = levels.find((level) => level !== 'off' && level !== 'on') ?? levels[0]!;
  const own = defaultThinkingLevelFor(model);
  const to = levels.indexOf(own) < levels.indexOf(lowest) ? lowest : own;
  return { model: model.id, from: lowest, to };
}

export function rangeText(t: Translate, entry: AppProjectRoleModel, model: AppModel | undefined, spoken = false): string {
  const levels = thinkingLevels(model);
  const own = hasOwnRange(entry);
  if (model !== undefined && levels.length === 0) return t('projectDetails.roleModels.noLevels');
  if (!own && model === undefined) return '';
  const from = own ? (entry.from ?? entry.to)! : defaultThinkingLevelFor(model);
  const to = own ? (entry.to ?? entry.from)! : from;
  const values = { from: levelText(t, from), to: levelText(t, to), level: levelText(t, to) };
  if (!own) return t(`projectDetails.roleModels.${spoken ? 'thinkingByDefault' : 'byDefault'}`, values);
  if (from === to) return t(`projectDetails.roleModels.${spoken ? 'thinkingAlways' : 'always'}`, values);
  return t(`projectDetails.roleModels.${spoken ? 'thinkingFromTo' : 'fromTo'}`, values);
}

export interface RoleModelChoice {
  entries: AppProjectRoleModel[];
  level?: string;
}

export type ProjectModelList = 'coordinatorModels' | 'defaultThreadModels';

type ProjectModels = Partial<Pick<AppProjectSummary, ProjectModelList>> & {
  [K in 'coordinatorModel' | 'coordinatorThinking' | 'defaultThreadModel' | 'defaultThreadThinking']?: string | null;
};

export function projectModelChoice(project: ProjectModels | undefined, list: ProjectModelList): RoleModelChoice {
  const ofCoordinator = list === 'coordinatorModels';
  const model = ofCoordinator ? project?.coordinatorModel : project?.defaultThreadModel;
  const thinking = ofCoordinator ? project?.coordinatorThinking : project?.defaultThreadThinking;
  const single = model ? [{ model, ...(thinking ? { from: thinking, to: thinking } : {}) }] : [];
  return roleModelChoice({ models: project?.[list] ?? single, thinking: thinking ?? undefined });
}

export function firstOf(choices: readonly RoleModelChoice[], fallback: string | null | undefined): { model?: string; thinking?: string } {
  const entry = choices.find((choice) => choice.entries.length > 0)?.entries[0];
  if (entry !== undefined) return { model: entry.model, thinking: entry.to };
  return { model: fallback ?? undefined, thinking: choices.find((choice) => choice.level !== undefined)?.level };
}

export function roleModelChoice(role: Pick<AppProjectRole, 'models' | 'thinking'> | undefined): RoleModelChoice {
  const entries = role?.models ?? [];
  return entries.length === 0 && role?.thinking ? { entries, level: role.thinking } : { entries };
}

export function withLevel(t: Translate, text: string, level: string | undefined): string {
  return level === undefined ? text : `${text} · ${levelText(t, level)}`;
}

export function sameAsProjectText(t: Translate, level: string | undefined): string {
  return withLevel(t, t('projectDetails.roleModels.sameAsProject'), level);
}

export function moved<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}
