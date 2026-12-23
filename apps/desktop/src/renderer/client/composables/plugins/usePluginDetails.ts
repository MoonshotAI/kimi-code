import { computed, nextTick, ref, watch, type ComputedRef, type Ref } from 'vue';
import type { PluginCustomMarketplaceGroup, PluginViewModel } from './usePlugins';

export type CustomMarketplaceTabKey = `custom:${string}`;
export type PluginSourceView = 'marketplace' | 'installed' | CustomMarketplaceTabKey;

export function isCustomMarketplaceTab(view: PluginSourceView): view is CustomMarketplaceTabKey {
  return view.startsWith('custom:');
}

export function usePluginDetails(options: {
  activeView: Ref<PluginSourceView>;
  containerRef: Ref<HTMLElement | null>;
  installedRows: ComputedRef<readonly PluginViewModel[]>;
  marketplaceRows: ComputedRef<readonly PluginViewModel[]>;
  customMarketplaceGroups?: ComputedRef<readonly PluginCustomMarketplaceGroup[]>;
  onBeforeOpen?: () => void;
}) {
  const { installedRows, marketplaceRows, customMarketplaceGroups } = options;
  const selectedRowId = ref<string | null>(null);
  let detailsReturnRowId: string | null = null;

  function selectionId(row: PluginViewModel, view: PluginSourceView): string {
    return view === 'installed' ? (row.installedPlugin?.id ?? row.id) : row.id;
  }

  function activeRows(view: PluginSourceView): readonly PluginViewModel[] {
    if (view === 'installed') return installedRows.value;
    if (isCustomMarketplaceTab(view)) {
      return customMarketplaceGroups?.value.find((group) => group.key === view)?.rows ?? [];
    }
    return marketplaceRows.value;
  }

  const selectedRow = computed(() =>
    selectedRowId.value === null
      ? undefined
      : activeRows(options.activeView.value)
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
