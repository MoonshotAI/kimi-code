import type { Locator } from '@playwright/test';

export type PluginView = 'marketplace' | 'installed';

export class MissingPlugin extends Error {
  constructor(verb: string, readonly view: PluginView, readonly plugin: string, readonly offered: readonly string[], description: string) {
    super(`${verb} did not find ${JSON.stringify(plugin)} in the ${view} list. It shows ${JSON.stringify(offered)}.\n${description}`);
  }
}

export const PLUGIN_ROW = 'article.plugin-row';
export const PLUGIN_ROW_NAME = '.plugin-row__name';
export const MY_PLUGINS = 'My plugins';

export async function readPlugins(settings: Locator, view: PluginView): Promise<{ names: string[] } | { error: string } | undefined> {
  const error = settings.locator('.pp-load-error, .pp-notice').first();
  if (await error.isVisible()) return { error: (await error.innerText()).trim() };
  const tab = view === 'installed' ? MY_PLUGINS : 'Marketplace';
  if (!(await settings.getByRole('tab', { name: tab, exact: true, selected: true }).isVisible())) return undefined;
  const panel = settings.locator('.pp-view');
  if (!(await panel.isVisible()) || (await settings.locator('.pp-loading').isVisible())) return undefined;
  const rows = panel.locator(PLUGIN_ROW);
  const names = (await rows.locator(PLUGIN_ROW_NAME).allInnerTexts()).map((text) => text.trim());
  if (names.some((value) => !value) || names.length !== (await rows.count())) return undefined;
  if (!names.length) {
    const empty = view === 'installed' ? 'No plugins installed' : 'No plugins found';
    if (!(await panel.getByText(empty, { exact: true }).isVisible())) return undefined;
  }
  return { names };
}
