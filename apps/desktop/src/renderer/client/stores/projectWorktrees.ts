import { ref } from 'vue';
import { defineStore } from 'pinia';
import type {
  AppProjectFreeSpacePlan,
  AppProjectMergePreview,
  AppProjectScriptState,
  AppProjectWorktreeInventory,
} from '../../core/api';
import { clientPinia } from './pinia';

export type ProjectWorktreesBusy = 'merging' | 'removing';

export const useProjectWorktreesStore = defineStore('kimi.projectWorktrees', () => {
  const inventoryById = ref<Record<string, AppProjectWorktreeInventory>>({});
  const scriptsById = ref<Record<string, AppProjectScriptState[]>>({});
  const mergePreviewById = ref<Record<string, AppProjectMergePreview>>({});
  const freeSpaceById = ref<Record<string, AppProjectFreeSpacePlan>>({});
  const busyById = ref<Record<string, ProjectWorktreesBusy | undefined>>({});

  function setInventory(projectId: string, inventory: AppProjectWorktreeInventory): void {
    inventoryById.value = { ...inventoryById.value, [projectId]: inventory };
  }

  function setScripts(projectId: string, scripts: AppProjectScriptState[]): void {
    scriptsById.value = { ...scriptsById.value, [projectId]: scripts };
  }

  function setMergePreview(projectId: string, preview: AppProjectMergePreview): void {
    mergePreviewById.value = { ...mergePreviewById.value, [projectId]: preview };
  }

  function setFreeSpace(projectId: string, plan: AppProjectFreeSpacePlan): void {
    freeSpaceById.value = { ...freeSpaceById.value, [projectId]: plan };
  }

  function setBusy(projectId: string, busy: ProjectWorktreesBusy | undefined): void {
    busyById.value = { ...busyById.value, [projectId]: busy };
  }

  function storeScript(projectId: string, script: AppProjectScriptState): void {
    const scripts = scriptsById.value[projectId];
    if (scripts === undefined) return;
    scriptsById.value = {
      ...scriptsById.value,
      [projectId]: scripts.map((item) => (item.kind === script.kind ? script : item)),
    };
  }

  function forgetProject(projectId: string): void {
    for (const record of [inventoryById, scriptsById, mergePreviewById, freeSpaceById, busyById]) {
      if (!(projectId in record.value)) continue;
      const next = { ...record.value };
      delete next[projectId];
      record.value = next;
    }
  }

  function reset(): void {
    inventoryById.value = {};
    scriptsById.value = {};
    mergePreviewById.value = {};
    freeSpaceById.value = {};
    busyById.value = {};
  }

  return {
    inventoryById,
    scriptsById,
    mergePreviewById,
    freeSpaceById,
    busyById,
    setInventory,
    setScripts,
    setMergePreview,
    setFreeSpace,
    setBusy,
    storeScript,
    forgetProject,
    reset,
  };
});

export function projectWorktreesStore() {
  return useProjectWorktreesStore(clientPinia);
}
