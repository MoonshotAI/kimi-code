import { createTestHome, until, writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { fakeModelConfig, startFakeModel } from '@moonshot-ai/testkit/model';
import { test, type ElectronApplication, type Page } from '@playwright/test';
import { startDesktop } from './desktop';
const nap = (ms: number) => new Promise((f) => setTimeout(f, ms));
for (const name of ['MODEL-EARLY', 'PERM-EARLY', 'MODEL-LATE', 'PERM-LATE']) test(name, async () => {
  const home = await createTestHome('menu'); const model = await startFakeModel();
  await writeKimiConfig(home.dataDir, fakeModelConfig(model));
  const driver = await startDesktop({ home, model });
  const { app, page } = driver as unknown as { app: ElectronApplication; page: Page };
  try {
    await app.evaluate(({ BaseWindow }) => {
      const g = globalThis as Record<string, unknown>;
      const timer = setInterval(() => {
        const shown = BaseWindow.getAllWindows().flatMap((w) => w.contentView.children).some((v) => v.getVisible() && ((v as Electron.WebContentsView).webContents?.getURL() ?? '').endsWith('browser-overlay.html'));
        if (shown) { g['zzShown'] = Date.now(); clearInterval(timer); }
      }, 2);
    });
    if (name.endsWith('LATE')) await nap(6000);
    const pill = page.locator(name.startsWith('MODEL') ? '.model-pill' : '.perm-pill').first();
    await page.evaluate(() => { document.addEventListener('mousedown', () => { (window as unknown as Record<string, unknown>)['zzDown'] = Date.now(); }, { capture: true, once: true }); });
    await pill.click();
    const shown = await until('the menu', () => app.evaluate(() => (globalThis as Record<string, unknown>)['zzShown'] as number | undefined), { timeoutMs: 20_000 });
    const down = await page.evaluate(() => (window as unknown as Record<string, unknown>)['zzDown'] as number);
    const menu = app.windows().find((w) => w.url().endsWith('browser-overlay.html'))!;
    const text = (await menu.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 60);
    console.log(`RESULT ${name} ms=${shown - down} text=${text}`);
  } finally { await driver.kill(); await model.close(); await home.remove(); }
});
