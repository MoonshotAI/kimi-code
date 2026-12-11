import { ref, watch, type Ref } from 'vue';
import { getClientApi, type MainView } from '@moonshot-ai/app-client/client';
import type { FsEntry } from '@moonshot-ai/app-core/api';

export function useRecentSecuritiesFiles(
  workspace: Readonly<Ref<string | null>>,
  view: Readonly<Ref<MainView>>,
) {
  const recentFiles = ref<FsEntry[]>([]);
  const filesLoading = ref(false);
  const filesError = ref('');
  const filesRevision = ref(0);
  watch(
    [workspace, view, filesRevision],
    async ([workspaceId, currentView], _, cleanup) => {
      let cancelled = false;
      cleanup(() => {
        cancelled = true;
      });
      recentFiles.value = [];
      filesError.value = '';
      filesLoading.value = false;
      if (!workspaceId || currentView !== 'chat') return;
      filesLoading.value = true;
      try {
        const listing = await getClientApi().listWorkspaceDirectory(
          workspaceId,
          {
            depth: 2,
          },
        );
        if (cancelled) return;
        const files = new Map(
          [
            ...listing.items,
            ...Object.values(listing.childrenByPath ?? {}).flat(),
          ]
            .filter(
              (file) =>
                file.kind === 'file' &&
                /\.(md|txt|pdf|docx?|xlsx?|pptx?|csv|html)$/i.test(file.name),
            )
            .map((file) => [file.path, file]),
        );
        recentFiles.value = [...files.values()]
          .toSorted((a, b) => b.modifiedAt.localeCompare(a.modifiedAt))
          .slice(0, 4);
      } catch (failure) {
        if (!cancelled)
          filesError.value =
            failure instanceof Error ? failure.message : String(failure);
      } finally {
        if (!cancelled) filesLoading.value = false;
      }
    },
    { immediate: true },
  );
  return {
    recentFiles,
    filesLoading,
    filesError,
    refreshFiles: () => {
      filesRevision.value++;
    },
  };
}
