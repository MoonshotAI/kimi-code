import { expect, type Locator, type Page } from '@playwright/test';

export async function openSettings(window: Page, tab?: string): Promise<Locator> {
  const dialog = window.getByRole('dialog', { name: /^(Settings|设置)$/ });
  if (!await dialog.isVisible()) await window.keyboard.press('ControlOrMeta+,');
  await expect(dialog).toBeVisible();
  if (tab !== undefined) {
    const button = dialog.getByRole('tablist').first().getByRole('tab', { name: tab, exact: true });
    await button.click();
    await expect(button).toHaveAttribute('aria-selected', 'true');
  }
  return dialog;
}

export async function closeSettings(window: Page): Promise<void> {
  const dialog = window.getByRole('dialog', { name: /^(Settings|设置)$/ });
  await dialog.getByRole('button', { name: /^(Close \(Esc\)|关闭 \(Esc\))$/ }).click();
  await expect(dialog).toBeHidden();
}

export async function chooseOption(window: Page, combobox: Locator, option: string | RegExp): Promise<void> {
  await combobox.click();
  const listbox = window.getByRole('listbox');
  await expect(listbox).toBeVisible();
  await listbox.getByRole('option', { name: option }).click();
  await expect(listbox).toBeHidden();
}
