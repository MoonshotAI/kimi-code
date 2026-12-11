import { useI18n } from 'vue-i18n';
import type { PluginViewModel } from '@moonshot-ai/app-client/composables';

export function matchesPluginSearch(row: PluginViewModel, search: string): boolean {
  const query = search.trim().toLocaleLowerCase();
  if (query === '') return true;
  return [row.displayName, row.shortDescription ?? '']
    .some((value) => value.toLocaleLowerCase().includes(query));
}

export function usePluginPresentation() {
  const { t } = useI18n();

  function capabilitiesSummary(row: PluginViewModel): string {
    const skills = row.installedPlugin?.skillCount ?? 0;
    const mcp = row.installedPlugin?.mcpServerCount ?? 0;
    const parts: string[] = [];
    if (skills > 0) parts.push(t('extensions.skillsCount', { count: skills }));
    if (mcp > 0) parts.push(t('extensions.mcpCount', { count: mcp }));
    return parts.join('｜');
  }

  function marketplaceMeta(row: PluginViewModel): string {
    const publisher = row.official ? t('extensions.publisherOfficial') : t('extensions.publisherCurated');
    const summary = capabilitiesSummary(row);
    return summary ? `${publisher}｜${summary}` : publisher;
  }

  function installedMeta(row: PluginViewModel): string {
    const parts: string[] = [];
    const summary = capabilitiesSummary(row);
    if (summary) parts.push(summary);
    if (row.updateAvailable && row.catalogEntry?.version) {
      parts.push(t('extensions.updateAvailable', { version: row.catalogEntry.version }));
    }
    if (row.installedPlugin && !row.installedPlugin.enabled) {
      parts.push(t('extensions.disabledSuffix'));
    }
    return parts.join('｜');
  }

  return { marketplaceMeta, installedMeta };
}
