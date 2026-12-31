import type { Locator } from '@playwright/test';

export type PluginView = 'marketplace' | 'installed';

export class MissingPlugin extends Error {
  constructor(verb: string, readonly view: PluginView, readonly plugin: string, readonly offered: readonly string[], description: string) {
    super(`${verb} did not find ${JSON.stringify(plugin)} in the ${view} list. It shows ${JSON.stringify(offered)}.\n${description}`);
  }
}

export const PLUGIN_ROW = 'article.ext-item';
export const PLUGIN_ROW_NAME = '.ext-item__name';
export const INSTALLED_TAB = 'Installed';

export async function readPlugins(settings: Locator, view: PluginView): Promise<{ names: string[] } | { error: string } | undefined> {
  const error = settings.locator('.ext-load-error').first();
  if (await error.isVisible()) return { error: (await error.innerText()).trim() };
  const tab = view === 'installed' ? INSTALLED_TAB : 'Marketplace';
  if (!(await settings.getByRole('tab', { name: tab, exact: true, selected: true }).isVisible())) return undefined;
  const panel = settings.locator('.pp-view');
  if (!(await panel.isVisible()) || (await settings.locator('.ext-state').isVisible())) return undefined;
  const rows = panel.locator(PLUGIN_ROW);
  const names = (await rows.locator(PLUGIN_ROW_NAME).allInnerTexts()).map((text) => text.trim());
  if (names.some((value) => !value) || names.length !== (await rows.count())) return undefined;
  if (!names.length) {
    if (view === 'marketplace') return undefined;
    if (!(await panel.getByText('No plugins installed yet', { exact: true }).isVisible())) return undefined;
  }
  return { names };
}
