
import { computed, watch, type ComputedRef, type Ref } from 'vue';
import { useWorkspaceViews } from '@moonshot-ai/app-client/composables';
import { nativePath } from '@moonshot-ai/app-core/lib';

export interface JumpListWorkspaceEntry {
  name: string;
  root: string;
}

const MAX_ENTRIES = 9;

export type LaunchActionPayload =
  | { action: 'new-chat' }
  | { action: 'open-workspace'; root: string; newChat?: boolean }
  | { action: 'open-session'; sessionId: string }
  | { action: 'pr-preview'; pr: number }
  | { action: 'plugin-deep-link'; url: string }
  | { action: 'plugin-install'; source?: string; catalogId?: string };

interface JumpListBridge {
  setJumpList?: (workspaces: JumpListWorkspaceEntry[]) => void;
  onLaunchAction?: (cb: (payload: LaunchActionPayload) => void) => () => void;
}

function bridge(): JumpListBridge | undefined {
  return (window as { kimiDesktop?: JumpListBridge }).kimiDesktop;
}

export function jumpListEntriesEqual(
  a: JumpListWorkspaceEntry[],
  b: JumpListWorkspaceEntry[],
): boolean {
  return a.length === b.length && a.every((entry, i) => entry.name === b[i]!.name && entry.root === b[i]!.root);
}

export function createJumpListReporter(
  reporter: { setJumpList: (workspaces: JumpListWorkspaceEntry[]) => void } | undefined,
  entries: ComputedRef<JumpListWorkspaceEntry[] | null>,
): () => void {
  if (reporter === undefined) {
    return () => {};
  }
  let lastPushed: JumpListWorkspaceEntry[] | null = null;
  return watch(
    entries,
    (value) => {
      if (value === null) return;
      if (lastPushed !== null && jumpListEntriesEqual(value, lastPushed)) {
        return;
      }
      lastPushed = value;
      reporter.setJumpList(value);
    },
    { immediate: true },
  );
}

export function createLaunchActionRouter(
  subscriber: {
    onLaunchAction: (cb: (payload: LaunchActionPayload) => void) => () => void;
  } | undefined,
  handler: (payload: LaunchActionPayload) => void,
): () => void {
  if (subscriber === undefined) {
    return () => {};
  }
  return subscriber.onLaunchAction(handler);
}

interface JumpListSource {
  initialized: Ref<boolean>;
}

export function useJumpList(
  client: JumpListSource,
  onLaunchAction: (payload: LaunchActionPayload) => void,
): void {
  const b = bridge();
  const setJumpList = b?.setJumpList;
  if (typeof setJumpList === 'function') {
    const { workspacesView } = useWorkspaceViews();
    const entries = computed<JumpListWorkspaceEntry[] | null>(() => {
      if (!client.initialized.value) return null;
      return workspacesView.value
        .slice(0, MAX_ENTRIES)
        .map((workspace) => ({ name: workspace.name, root: nativePath(workspace.root) }));
    });
    createJumpListReporter({ setJumpList }, entries);
  }
  const subscribe = b?.onLaunchAction;
  if (typeof subscribe === 'function') {
    createLaunchActionRouter({ onLaunchAction: subscribe }, onLaunchAction);
  }
}
