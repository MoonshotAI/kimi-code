import { reactive, watch, type Ref } from 'vue';

export const SECTION_COLLAPSE_LIMIT = 5;

export interface SectionExpansionView<T> {
  rows: readonly T[];
  hiddenCount: number;
  expanded: boolean;
  collapsible: boolean;
}

export interface SectionExpansion {
  view: <T>(sectionKey: string, rows: readonly T[], showAll?: boolean) => SectionExpansionView<T>;
  toggle: (sectionKey: string) => void;
}

export function useSectionExpansion(active: Ref<boolean>): SectionExpansion {
  const expandedKeys = reactive<Record<string, boolean>>({});

  watch(active, (isActive) => {
    if (isActive) return;
    for (const key of Object.keys(expandedKeys)) delete expandedKeys[key];
  });

  function view<T>(sectionKey: string, rows: readonly T[], showAll = false): SectionExpansionView<T> {
    if (showAll || rows.length <= SECTION_COLLAPSE_LIMIT) {
      return { rows, hiddenCount: 0, expanded: false, collapsible: false };
    }
    if (expandedKeys[sectionKey] === true) {
      return { rows, hiddenCount: 0, expanded: true, collapsible: true };
    }
    return {
      rows: rows.slice(0, SECTION_COLLAPSE_LIMIT),
      hiddenCount: rows.length - SECTION_COLLAPSE_LIMIT,
      expanded: false,
      collapsible: true,
    };
  }

  function toggle(sectionKey: string): void {
    expandedKeys[sectionKey] = expandedKeys[sectionKey] !== true;
  }

  return { view, toggle };
}
