import { computed, nextTick, ref, watch, type MaybeRefOrGetter, type Ref } from 'vue';
import { usePlugins, type PluginViewModel } from '@moonshot-ai/app-client/composables';

export type PluginSourceView = 'marketplace' | 'installed';

export function usePluginDetails(options: {
  activeView: Ref<PluginSourceView>;
  containerRef: Ref<HTMLElement | null>;
  locale: MaybeRefOrGetter<string>;
  onBeforeOpen?: () => void;
}) {
  const { installedRows, marketplaceRows } = usePlugins({ locale: options.locale });
  const selectedRowId = ref<string | null>(null);
  let detailsReturnRowId: string | null = null;

  function selectionId(row: PluginViewModel, view: PluginSourceView): string {
    return view === 'installed' ? (row.installedPlugin?.id ?? row.id) : row.id;
  }

  const selectedRow = computed(() =>
    selectedRowId.value === null
      ? undefined
      : (options.activeView.value === 'installed' ? installedRows.value : marketplaceRows.value)
        .find((row) => selectionId(row, options.activeView.value) === selectedRowId.value),
  );

  watch(selectedRow, () => {
    if (selectedRowId.value !== null && selectedRow.value === undefined) {
      void closeDetails();
    }
  });

  async function openDetails(row: PluginViewModel): Promise<void> {
    detailsReturnRowId = row.id;
    options.onBeforeOpen?.();
    selectedRowId.value = selectionId(row, options.activeView.value);
    await nextTick();
    options.containerRef.value
      ?.querySelector<HTMLButtonElement>('.plugin-details__header .plugin-details__back')
      ?.focus();
  }

  async function closeDetails(): Promise<void> {
    selectedRowId.value = null;
    await nextTick();
    const rowButton = [
      ...(options.containerRef.value?.querySelectorAll<HTMLButtonElement>('[data-plugin-row]') ?? []),
    ].find((button) => button.dataset.pluginRow === detailsReturnRowId);
    const selectedTab = options.containerRef.value?.querySelector<HTMLButtonElement>(
      '[role="tab"][aria-selected="true"]',
    );
    (rowButton ?? selectedTab)?.focus();
    detailsReturnRowId = null;
  }

  function clearDetails(): void {
    selectedRowId.value = null;
  }

  return { selectedRow, openDetails, closeDetails, clearDetails };
}
