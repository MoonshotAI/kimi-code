import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTestHome, startBrowserSite, until, writeKimiConfig, mergeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { fakeModelConfig, say, startFakeModel } from '@moonshot-ai/testkit/model';
import { test, type ElectronApplication, type Page } from '@playwright/test';
import { BROWSER_PERMISSION, openBrowserPage } from '../support/browser';
import { startDesktop } from './desktop';
const DIR = process.env['KEYS_DIR'] ?? '';
const nap = (ms: number) => new Promise((f) => setTimeout(f, ms));
async function send(cmd: string) {
  rmSync(join(DIR, 'done.txt'), { force: true }); writeFileSync(join(DIR, 'cmd.txt'), cmd);
  await until('the keys to be typed', () => (existsSync(join(DIR, 'done.txt')) ? true : undefined), { timeoutMs: 30_000 }); await nap(300);
}
type Bridge = { kimiDesktop: Record<string, (...args: unknown[]) => void> };
const TOAST = 'surface=toast'; const MENU = 'browser-overlay.html';
for (const name of ['START', 'START-WARN', 'FIRST-NOTICE', 'FIRST-NOTICE-WEB', 'FIRST-MENU', 'EARLY-MENU', 'CLOSE-MOUSE', 'CLOSE-ONE-OF-TWO', 'IN-WEB-PAGE'] as string[]) test(name, async () => {
  const site = await startBrowserSite();
  const home = await createTestHome('close'); const model = await startFakeModel();
  const warn = ['START-WARN', 'CLOSE-MOUSE', 'CLOSE-ONE-OF-TWO', 'IN-WEB-PAGE'].includes(name); const two = name === 'CLOSE-ONE-OF-TWO';
  await writeKimiConfig(home.dataDir, mergeKimiConfig(mergeKimiConfig(fakeModelConfig(model), BROWSER_PERMISSION), warn ? { extra: { loop_control: { max_retries_per_step: 3, ...(two && { max_steps_per_run: 50 }) } } } : {}));
  const driver = await startDesktop({ home, model });
  const { app, page } = driver as unknown as { app: ElectronApplication; page: Page };
  try {
    await app.evaluate(({ webContents, BaseWindow }) => {
      const log: string[] = []; const t0 = Date.now(); (globalThis as Record<string, unknown>)['zz'] = log; let last = '';
      const seen = new Set<number>();
      setInterval(() => {
        const at = Date.now() - t0;
        for (const c of webContents.getAllWebContents()) if (!seen.has(c.id) && !c.isLoading()) { seen.add(c.id); log.push(`${at}ms loaded ${c.getURL().slice(-32)}`); }
        const shown = BaseWindow.getAllWindows().flatMap((w) => w.contentView.children).filter((v) => v.getVisible()).map((v) => (v as Electron.WebContentsView).webContents?.getURL() ?? '').filter((u) => u.includes('browser-overlay')).map((u) => (u.includes('toast') ? 'T' : 'M')).join('');
        const now = `${webContents.getFocusedWebContents()?.getURL().replace(/\?kimi.*|\/sessions.*/, '').slice(0, 60) ?? 'none'} win=${BaseWindow.getAllWindows().map((w) => Number(w.isFocused())).join('')} shown=${shown}`; if (now !== last) { log.push(`${at}ms ${now}`); last = now; }
      }, 10);
    });
    const web = name === 'IN-WEB-PAGE' || name === 'FIRST-NOTICE-WEB';
    const composer = page.getByRole('combobox', { name: 'Message input' });
    const trace = () => app.evaluate(() => (globalThis as Record<string, unknown>)['zz'] as string[]);
    const callBridge = (method: string, arg: unknown) => page.evaluate(([m, a]) => { (window as unknown as Bridge).kimiDesktop[m as string]!(a); }, [method, arg] as const);
    const mark = (what: string) => app.evaluate((_e, w) => { const g = globalThis as Record<string, unknown>; (g['zz'] as string[]).push(`mark ${w} ${Date.now()}`); }, what);
    const visible = (part: string) => app.evaluate(({ BaseWindow }, p) => BaseWindow.getAllWindows().flatMap((w) => w.contentView.children).some((v) => { const u = (v as Electron.WebContentsView).webContents?.getURL() ?? ''; return v.getVisible() && (p === 'surface=toast' ? u.includes(p) : u.endsWith(p)); }), part);
    const openMenu = async () => { const t = Date.now(); await callBridge('browserOverlayOpenMenu', { menuId: 'zz', anchor: { x: 500, y: 60, width: 32, height: 32 }, items: [{ kind: 'item', id: 'a', label: 'First' }] }); await until('the menu', async () => (await visible(MENU)) || undefined, { timeoutMs: 20_000, intervalMs: 5 } as never); return Date.now() - t; };
    let earlyMs = -1;
    if (name === 'EARLY-MENU') { earlyMs = await openMenu(); await nap(200); await callBridge('browserOverlayCloseMenu', 'zz'); await nap(800); }
    if (web) { const url = `${site.origin}/editor`; model.script(...openBrowserPage(url), say('Opened.')); await driver.send('Open the editor.'); await driver.waitIdle(); await nap(1500); }
    const field = web ? app.windows().find((w) => w.url().endsWith('/editor'))! : page;
    const input = web ? field.getByLabel('Draft') : composer;
    const letters = async () => ((web ? await input.inputValue() : await input.textContent()) ?? '').replace(/[^a-z]/gi, '').length;
    const place = async () => {
      const box = (await input.boundingBox())!;
      const at = await app.evaluate(({ BaseWindow, screen }, key) => {
        const w = BaseWindow.getAllWindows().find((x) => x.isVisible())!; const b = w.getContentBounds();
        const find = (v: Electron.View, part: string): Electron.Rectangle | undefined => {
          const own = v as Electron.WebContentsView;
          if (own.webContents?.getURL().includes(part) && v.getVisible()) return v.getBounds();
          for (const c of v.children) { const got = find(c, part); if (got) return got; }
          return undefined;
        };
        return { b, t: find(w.contentView, 'surface=toast'), f: key ? find(w.contentView, key) : undefined, s: process.platform === 'darwin' ? 1 : screen.getDisplayMatching(b).scaleFactor };
      }, web ? '/editor' : '');
      const x = Math.round((at.b.x + (at.f?.x ?? 0) + box.x + 40) * at.s); const y = Math.round((at.b.y + (at.f?.y ?? 0) + box.y + box.height / 2) * at.s);
      return { at, click: (n: number) => send(`${x} ${y} ${x} ${y - 150} ${n}`) };
    };
    let line = '';
    if (name.startsWith('CLOSE') || name === 'IN-WEB-PAGE') {
      const wanted = two ? 2 : 1;
      await until('the notices', async () => { const w = app.windows().find((p) => p.url().includes(TOAST)); return w !== undefined && (await w.getByRole('button', { name: 'Close', exact: true }).count()) === wanted || undefined; }, { timeoutMs: 30_000 }); await nap(2500);
      const toast = app.windows().find((w) => w.url().includes(TOAST))!;
      const close = toast.getByRole('button', { name: 'Close', exact: true });
      const spot = (await close.first().boundingBox())!; const { at, click } = await place();
      await click(10); const before = await letters();
      const cx = Math.round((at.b.x + at.t!.x + spot.x + spot.width / 2) * at.s); const cy = Math.round((at.b.y + at.t!.y + spot.y + spot.height / 2) * at.s); await send(`${cx} ${cy} ${cx} ${cy + 1} 0`);
      await nap(1500); const open = await close.count();
      await send('-1 -1 0 0 100'); const got = (await letters()) - before;
      line = `before=${before}/10 notices=${wanted}->${open} got=${got}/100`;
    } else {
      if (name.startsWith('FIRST')) await nap(6000);
      const { click } = await place();
      let ms = earlyMs;
      if (name === 'FIRST-MENU') { await click(10); ms = await openMenu(); await nap(300); await callBridge('browserOverlayCloseMenu', 'zz'); await nap(800); await send('-1 -1 0 0 100'); line = `got=${await letters()}/110`; }
      else {
        const early = name.startsWith('START'); const typing = click(early ? 200 : 110);
        if (name.startsWith('FIRST-NOTICE')) { await nap(1500); await mark('notice'); const t = Date.now(); await callBridge('browserToastSync', { groups: [{ position: 'top-right', items: [{ key: 'zz', variant: 'info', title: 'First', duration: 0 }] }] }); await until('the notice', async () => (await visible(TOAST)) || undefined, { timeoutMs: 20_000 }); ms = Date.now() - t; }
        await typing; line = `got=${await letters()}/${early ? 200 : 110}`;
      }
      line += ` noticeShown=${await visible(TOAST)} ms=${ms}`;
    }
    const chat = ((await composer.textContent()) ?? '').length;
    console.log(`RESULT ${name} ${line}${web ? ` inChat=${chat}` : ''} ${JSON.stringify(await trace())}`);
  } finally { await driver.kill(); await model.close(); await home.remove(); await site.close(); }
});
