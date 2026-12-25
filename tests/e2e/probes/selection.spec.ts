import { expect, test, type Page } from '@playwright/test';

import { RendererSurface } from '../surfaces/renderer';
import { mentionChoices, screenOf, switchNotices } from '../surfaces/tui';

const top = '╭──────────────────────────────────╮';
const bottom = '╰──────────────────────────────────╯';
const footer = ' testkit-model  /tmp/project/workspace';
const beta = '│ → beta.ts     src/beta.ts        │';
const notes = '│ → notes.md                       │';

function menu(before: string[], after: string[], floating: boolean, input = 'beta.ts') {
  const rows = [...before, top, '│ > @' + input + '   │', bottom, ...after, footer];
  return mentionChoices(screenOf(rows, rows), floating);
}

test('the floating file menu keeps same-name paths separate and the arrow on the chosen path', () => {
  expect(menu([top, '│   beta.ts     lib/beta.ts        │', beta, bottom], [], true)).toEqual([
    { label: 'beta.ts', path: 'lib/beta.ts', selected: false },
    { label: 'beta.ts', path: 'src/beta.ts', selected: true },
  ]);
});

test('only the floating menu omits a duplicate root filename', () => {
  expect(menu([top, notes, bottom], [], true, 'notes.md')).toEqual([{ label: 'notes.md', path: 'notes.md', selected: true }]);
  expect(menu([], [notes], false, 'notes.md')).toBeUndefined();
});

test('inline completion ends before the model and workspace status row', () => {
  expect(menu([], [beta], false)).toEqual([{ label: 'beta.ts', path: 'src/beta.ts', selected: true }]);
  expect(menu([], [], false, 'gamma.ts')).toEqual([]);
});

test('a matching chat message and a menu from a different layout are not suggestions', () => {
  expect(menu([top, beta, bottom, '● Pick a file'], [], true)).toEqual([]);
  expect(menu([top, beta, bottom], [], false)).toEqual([]);
  expect(menu([], [beta], true)).toEqual([]);
});

test('a partial menu or two cursors cannot prove a choice or prove absence', () => {
  expect(menu([beta, bottom], [], true)).toBeUndefined();
  expect(menu([top, beta, notes, bottom], [], true)).toBeUndefined();
  expect(menu([], ['│   beta.ts     src/beta.ts        │'], false)).toBeUndefined();
  expect(menu([], [beta, beta], false)).toBeUndefined();
});

test('the TUI recognizes the current single-model confirmation and a failed save', () => {
  const saved = 'Subagents now run only on Helper Model. Run /secondary-model follow to reset.';
  const error = 'Failed to save secondary model: unavailable';
  const rows = ['● ' + saved, saved, error, top, '│ >   │', bottom];
  expect(switchNotices(screenOf(rows, rows))).toEqual([saved, error]);
});

const FOLLOW_MAIN = 'Follow main model';
const ALL_MODELS_ROW = '<button role="option" aria-selected="false">All models<span>Updates automatically with the model list</span></button>';

async function settings(page: Page, selected: readonly string[], extraOption = ''): Promise<RendererSurface> {
  const options = [FOLLOW_MAIN, 'Helper Model', 'Other Model'].map(name =>
    '<button role="option" aria-selected="' + selected.includes(name) + '">' + name + '</button>',
  );
  await page.setContent(`
    <input role="combobox" aria-label="Message input">
    <button onclick="document.querySelector('dialog').show()">Settings</button>
    <dialog aria-label="Settings">
      <button role="tab">Agent &amp; Sessions</button>
      <button role="combobox" aria-label="Available models" aria-controls="pool"
        onclick="pool.hidden = !pool.hidden"></button>
      <button onclick="this.parentElement.close()">Close (Esc)</button>
    </dialog>
    <div role="listbox" id="pool" aria-label="Available models" aria-multiselectable="true" hidden>${options.join('')}${extraOption}</div>
    <script>
      const trigger = document.querySelector('dialog [role=combobox]');
      const syncSummary = () => {
        const items = [...pool.querySelectorAll('[aria-selected=true]')].map(el => el.textContent);
        const follow = items.includes('${FOLLOW_MAIN}');
        const models = items.filter(text => text !== '${FOLLOW_MAIN}' && !text.startsWith('All models'));
        trigger.textContent = follow
          ? (models.length === 0 ? '${FOLLOW_MAIN}' : '${FOLLOW_MAIN} +' + models.length)
          : (models.length === 1 ? '1 model selected' : models.length + ' models selected');
      };
      pool.onclick = ({target}) => {
        const row = target.closest('[role=option]');
        if (!row) return;
        row.ariaSelected = String(row.ariaSelected !== 'true');
        syncSummary();
      };
      document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && !pool.hidden) { event.preventDefault(); pool.hidden = true; }
      });
      syncSummary();
    </script>
  `);
  return new RendererSurface(page, '/project', async () => page, undefined, undefined);
}

for (const [state, initial] of [
  ['following the main model', [FOLLOW_MAIN]],
  ['already among several candidates', [FOLLOW_MAIN, 'Helper Model', 'Other Model']],
] as const) {
  test('selects just one subagent model when ' + state, async ({ page }) => {
    const driver = await settings(page, initial);
    await driver.setSubagentModel('Helper Model');
    await expect(page.locator('[aria-selected=true]')).toHaveText(['Helper Model']);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
}

test('unknown and already exclusive choices leave the model pool untouched', async ({ page }) => {
  const driver = await settings(page, ['Helper Model']);
  await expect(driver.setSubagentModel('Missing')).rejects.toThrow('offers only');
  await expect(driver.setSubagentModel('Helper Model')).rejects.toThrow('already the subagent model');
  await expect(page.locator('[aria-selected=true]')).toHaveText(['Helper Model']);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('the follow control and a provider-wide switch are not models', async ({ page }) => {
  const driver = await settings(page, ['Helper Model'], ALL_MODELS_ROW);
  for (const name of [FOLLOW_MAIN, 'All models']) {
    await expect(driver.setSubagentModel(name)).rejects.toThrow('offers only');
  }
  await expect(page.locator('[aria-selected=true]')).toHaveText(['Helper Model']);
});

test('duplicate display names cannot silently choose a different provider', async ({ page }) => {
  const driver = await settings(page, [FOLLOW_MAIN], '<button role="option" aria-selected="false">Helper Model</button>');
  await expect(driver.setSubagentModel('Helper Model')).rejects.toThrow('multiple models');
  await expect(page.locator('[aria-selected=true]')).toHaveText([FOLLOW_MAIN]);
});
