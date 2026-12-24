import { computed } from 'vue';
import type { AppSkill } from '../../core/api';
import { sessionsStore } from '../stores/sessions';
import { useModelProvider } from './useModelProvider';
import { useWorkspaceViews } from './useWorkspaceViews';

function createActiveSkills() {
  const { skillsBySession, skillsByWorkspace, skillsFetchedBySession, skillsFetchedByWorkspace } = useModelProvider();
  const { activeWorkspaceId } = useWorkspaceViews();

  const skills = computed<AppSkill[]>(() => {
    const sid = sessionsStore().activeSessionId;
    if (sid) return skillsBySession.value[sid] ?? [];
    const wid = activeWorkspaceId.value;
    return wid ? (skillsByWorkspace.value[wid] ?? []) : [];
  });

  const skillsLoaded = computed<boolean>(() => {
    const sid = sessionsStore().activeSessionId;
    if (sid) return skillsFetchedBySession.value[sid] === true;
    const wid = activeWorkspaceId.value;
    return wid ? skillsFetchedByWorkspace.value[wid] === true : false;
  });

  return { skills, skillsLoaded };
}

let sharedSkills: ReturnType<typeof createActiveSkills> | undefined;

export function useActiveSkills() {
  sharedSkills ??= createActiveSkills();
  return sharedSkills;
}
