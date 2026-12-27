import { computed, inject, ref, type ComputedRef, type InjectionKey, type Ref } from 'vue';
import type { AppProjectDetail, UpdateProjectInput } from '../../../core/api';
import { projectsStore } from '../../../client/stores';
import { projectActions } from '../../../client/composables/projectActions';

export interface ProjectSettingsContext {
  projectId: string;
  project: ComputedRef<AppProjectDetail | undefined>;
  overlay: Ref<UpdateProjectInput>;
  error: Ref<unknown>;
  back: Ref<HTMLElement | null>;
  foot: Ref<HTMLElement | null>;
  patch: (input: UpdateProjectInput) => Promise<boolean>;
  pickFolder?: () => Promise<string | undefined>;
  openThread: (threadId: string) => void;
  askBlocked: ComputedRef<boolean>;
  ask: (title: string) => void;
  rolePrompt: (request: { roleId?: string; mode: 'describe' | 'change' }) => void;
  openAppSettings: () => void;
  installGit: () => void;
}

export const ProjectSettingsKey: InjectionKey<ProjectSettingsContext> = Symbol('projectSettings');

export function useProjectSettings(): ProjectSettingsContext {
  const context = inject(ProjectSettingsKey);
  if (context === undefined) throw new Error('Project settings pages must be rendered inside ProjectSettings');
  return context;
}

export function useProjectPatch(projectId: string) {
  const store = projectsStore();
  const project = computed<AppProjectDetail | undefined>(() => store.detailById[projectId]);
  const overlay = ref<UpdateProjectInput>({});
  const error = ref<unknown>(null);
  const latest = new Map<string, number>();
  let sequence = 0;
  let chain: Promise<unknown> = Promise.resolve();

  function patch(input: UpdateProjectInput): Promise<boolean> {
    const turn = ++sequence;
    const keys = Object.keys(input) as (keyof UpdateProjectInput)[];
    for (const key of keys) latest.set(key, turn);
    overlay.value = {
      ...overlay.value,
      ...input,
      ...(input.worktree === undefined ? {} : { worktree: { ...overlay.value.worktree, ...input.worktree } }),
    };
    const saved = chain.then(async () => {
      try {
        await projectActions().updateProject(projectId, input);
        error.value = null;
        return true;
      } catch (failure) {
        error.value = failure;
        return false;
      } finally {
        const rest = { ...overlay.value };
        for (const key of keys) if (latest.get(key) === turn) delete rest[key];
        overlay.value = rest;
      }
    });
    chain = saved;
    return saved;
  }

  return { project, overlay, error, patch };
}
