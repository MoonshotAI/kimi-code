import { computed, ref } from 'vue';
import { safeGetString } from '@moonshot-ai/app-core/lib';
import {
  securitiesSkills,
  type SecuritiesRole,
  type SecuritiesSkill,
} from './catalog';

const storageKey = 'kimi-web.securities';
const role = ref<SecuritiesRole>('research');
const installed = ref<string[]>([]);
const uploaded = ref<SecuritiesSkill[]>([]);
const workspaceByRole = ref<Partial<Record<SecuritiesRole, string>>>({});
const error = ref('');
const selectedByWorkspace = ref<
  Record<string, { title: string; materials: string }>
>({});
let loaded = false;

function isSkill(value: unknown): value is SecuritiesSkill {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return (
    item.source === 'mine' &&
    [
      'id',
      'title',
      'category',
      'symbol',
      'publisher',
      'description',
      'date',
      'input',
      'output',
      'prompt',
    ].every((key) => typeof item[key] === 'string')
  );
}

function load(): void {
  if (loaded) return;
  loaded = true;
  const saved = safeGetString(storageKey);
  if (saved === null) return;
  try {
    const value: unknown = JSON.parse(saved);
    if (!value || typeof value !== 'object') throw new Error('invalid');
    const state = value as Record<string, unknown>;
    if (
      !Array.isArray(state.installed) ||
      !state.installed.every((id) => typeof id === 'string') ||
      !Array.isArray(state.uploaded) ||
      !state.uploaded.every(isSkill) ||
      !['research', 'wealth'].includes(String(state.role))
    )
      throw new Error('invalid');
    const bindings = state.workspaceByRole;
    if (
      bindings !== undefined &&
      (!bindings ||
        typeof bindings !== 'object' ||
        Array.isArray(bindings) ||
        Object.entries(bindings).some(
          ([key, value]) =>
            !['research', 'wealth'].includes(key) ||
            typeof value !== 'string' ||
            !value.trim(),
        ))
    ) {
      throw new Error('invalid');
    }
    role.value = state.role as SecuritiesRole;
    installed.value = state.installed;
    uploaded.value = state.uploaded;
    workspaceByRole.value = (bindings ?? {}) as Partial<
      Record<SecuritiesRole, string>
    >;
  } catch {
    error.value = '已保存的证券技能配置无法读取，请重新选择岗位和安装技能。';
  }
}

function commit(next: {
  role: SecuritiesRole;
  installed: string[];
  uploaded: SecuritiesSkill[];
  workspaceByRole: Partial<Record<SecuritiesRole, string>>;
}): boolean {
  try {
    localStorage.setItem(storageKey, JSON.stringify(next));
    role.value = next.role;
    installed.value = next.installed;
    uploaded.value = next.uploaded;
    workspaceByRole.value = next.workspaceByRole;
    error.value = '';
    return true;
  } catch {
    error.value = '无法保存证券技能配置，请检查浏览器存储空间后重试。';
    return false;
  }
}

function current() {
  return {
    role: role.value,
    installed: installed.value,
    uploaded: uploaded.value,
    workspaceByRole: workspaceByRole.value,
  };
}

export function useSecurities() {
  load();
  return {
    role,
    installed,
    error,
    skills: computed(() => [...securitiesSkills, ...uploaded.value]),
    workspaceByRole,
    selectedByWorkspace,
    selectCapability: (workspaceId: string, title: string, materials = '') => {
      selectedByWorkspace.value = {
        ...selectedByWorkspace.value,
        [workspaceId]: { title, materials },
      };
    },
    clearCapability: (workspaceId: string) => {
      delete selectedByWorkspace.value[workspaceId];
    },
    selectRole: (next: SecuritiesRole) => commit({ ...current(), role: next }),
    bindWorkspace: (workspaceId: string) =>
      commit({
        ...current(),
        workspaceByRole: {
          ...workspaceByRole.value,
          [role.value]: workspaceId,
        },
      }),
    install: (id: string) =>
      commit({
        ...current(),
        installed: [...new Set([...installed.value, id])],
      }),
    uninstall: (id: string) =>
      commit({
        ...current(),
        installed: installed.value.filter((value) => value !== id),
      }),
    upload: (skill: SecuritiesSkill) =>
      commit({
        ...current(),
        uploaded: [...uploaded.value, skill],
        installed: [...installed.value, skill.id],
      }),
  };
}
