import { computed, ref, type ComputedRef, type Ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { openWorktreeSettings, usePromptPipeline, useActiveSession } from '../../client/composables';
import {
  createDecisionCardView,
  createInvalidCardView,
  type CreateCardActionId,
  type CreateCardView,
} from './createPresentation';

export interface CreateCardActions {
  card: ComputedRef<CreateCardView | null>;
  busyAction: Ref<CreateCardActionId | null>;
  run: (id: CreateCardActionId) => Promise<void>;
}

export function useCreateCardActions(): CreateCardActions {
  const { activeSessionWorktree, activeSessionId } = useActiveSession();
  const { runSessionWorktreeAction } = usePromptPipeline();
  const { t } = useI18n();
  const busyAction = ref<CreateCardActionId | null>(null);

  const card = computed<CreateCardView | null>(
    () =>
      createInvalidCardView(activeSessionWorktree.value, t) ??
      createDecisionCardView(activeSessionWorktree.value, t),
  );

  function dispatch(sessionId: string, id: CreateCardActionId): Promise<boolean> {
    switch (id) {
      case 'retry':
        return runSessionWorktreeAction(sessionId, 'retry');
      case 'createFromLocal':
        return runSessionWorktreeAction(sessionId, 'retry', { useRemote: false });
      case 'createFromRemote':
        return runSessionWorktreeAction(sessionId, 'retry', { useRemote: true, includeLocalChanges: false });
      case 'useLocal':
        return runSessionWorktreeAction(sessionId, 'useLocal');
      case 'recreate':
        return runSessionWorktreeAction(sessionId, 'recreate');
      case 'stop':
        return runSessionWorktreeAction(sessionId, 'cancel');
      case 'manage':
      case 'viewOutput':
        return Promise.resolve(false);
      default:
        return Promise.resolve(false);
    }
  }

  async function run(id: CreateCardActionId): Promise<void> {
    if (id === 'manage') {
      openWorktreeSettings();
      return;
    }
    const sessionId = activeSessionId.value;
    if (sessionId === undefined || sessionId === null || busyAction.value !== null) return;
    busyAction.value = id;
    try {
      await dispatch(sessionId, id);
    } finally {
      busyAction.value = null;
    }
  }

  return { card, busyAction, run };
}
