// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App, type Ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import type { AppCatalogModel } from '../../../src/renderer/core/api';
import { emptyModelRow, type ModelRow } from '../../../src/renderer/core/lib';
import ProviderModelTable from '../../../src/renderer/features/settings/ProviderModelTable.vue';

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  document.body.innerHTML = '';
  vi.useRealTimers();
});

function modelRow(overrides: Partial<ModelRow> = {}): ModelRow {
  return {
    model: 'kimi-k3',
    maxContextSize: '262144',
    displayName: '',
    capabilities: ['tool_use', 'thinking', 'image_in'],
    supportEfforts: ['low', 'high'],
    adaptiveThinking: true,
    maxOutputSize: 32768,
    ...overrides,
  };
}

const CATALOG: AppCatalogModel[] = [
  {
    id: 'think-1',
    maxContextSize: 131072,
    reasoning: true,
    capabilities: ['image_in', 'video_in', 'thinking', 'tool_use', 'dynamically_loaded_tools'],
    maxOutputSize: 16384,
    supportEfforts: ['low', 'medium', 'high'],
  },
];

function mountTable(
  initial: ModelRow[],
  opts: {
    managed?: boolean;
    locale?: 'en' | 'zh';
    error?: { row: number; field: 'model' | 'maxContextSize'; message: string } | null;
  } = {},
): { rows: Ref<ModelRow[]>; change: ReturnType<typeof vi.fn> } {
  const rows = ref<ModelRow[]>(initial);
  const change = vi.fn();
  app = createApp({
    render: () =>
      h(ProviderModelTable, {
        modelValue: rows.value,
        'onUpdate:modelValue': (value: ModelRow[]) => {
          rows.value = value;
        },
        managed: opts.managed,
        catalogModels: CATALOG,
        error: opts.error ?? null,
        onChange: change,
      }),
  });
  app.use(createKimiI18n({ locale: opts.locale ?? 'en' }));
  app.mount(host);
  return { rows, change };
}

function rowActions(index = 0): HTMLButtonElement[] {
  const grid = host.querySelectorAll<HTMLElement>('.pmt-grid:not(.pmt-head)')[index];
  return [...(grid?.querySelectorAll<HTMLButtonElement>('.pmt-actions button') ?? [])];
}

async function openAdvanced(index = 0): Promise<void> {
  rowActions(index)[0]?.click();
  await nextTick();
  await nextTick();
}

function dialog(): HTMLElement {
  const el = document.querySelector<HTMLElement>('.ui-dialog.pmad-panel');
  expect(el).not.toBeNull();
  return el!;
}

function dialogInputs(): HTMLInputElement[] {
  return [...dialog().querySelectorAll<HTMLInputElement>('.pmad input')].filter(
    (input) => input.closest('.pmad-effort') === null,
  );
}

function effortInputs(): HTMLInputElement[] {
  return [...dialog().querySelectorAll<HTMLInputElement>('.pmad-effort input')];
}

async function typeInto(input: HTMLInputElement, value: string): Promise<void> {
  input.value = value;
  input.dispatchEvent(new Event('input'));
  await nextTick();
}

async function press(input: HTMLInputElement, key: string): Promise<void> {
  input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  await nextTick();
}

function addEffortButton(): HTMLButtonElement {
  const el = dialog().querySelector<HTMLButtonElement>('.pmad-efforts > button.ui-icon-button');
  expect(el).not.toBeNull();
  return el!;
}

async function clickAddEffort(): Promise<void> {
  addEffortButton().click();
  await nextTick();
  await nextTick();
}

function switches(): HTMLButtonElement[] {
  return [...dialog().querySelectorAll<HTMLButtonElement>('.pmad-cap [role="switch"]')];
}

async function clickFoot(variant: 'primary' | 'secondary'): Promise<void> {
  dialog().querySelector<HTMLButtonElement>(`.ui-dialog__foot .ui-button--${variant}`)!.click();
  await nextTick();
  await nextTick();
}

describe('ProviderModelTable advanced settings', () => {
  it('keeps the three columns and puts the gear left of the delete button', () => {
    mountTable([modelRow(), modelRow({ model: 'test-model-b' })]);
    const head = [...host.querySelectorAll('.pmt-head > span')].map((el) => el.textContent?.trim());
    expect(head).toEqual(['Model ID *', 'Context *', 'Display name', '']);
    const [gear, trash] = rowActions();
    expect(gear?.getAttribute('aria-label')).toBe('Advanced');
    expect(trash?.getAttribute('aria-label')).toBe('Remove model');
  });

  it('hides the gear for managed providers', () => {
    mountTable([modelRow()], { managed: true });
    expect(rowActions()).toHaveLength(0);
  });

  it('shows the model fields, thinking levels and exactly three capability switches', async () => {
    mountTable([modelRow()], { locale: 'zh' });
    await openAdvanced();
    expect(dialogInputs().map((input) => input.value)).toEqual(['kimi-k3', '262144', '32768']);
    expect(effortInputs().map((input) => input.value)).toEqual(['low', 'high']);
    expect(addEffortButton().getAttribute('aria-label')).toBe('添加思考等级');
    expect(dialog().querySelector('.pmad-efforts')?.classList.contains('ui-input')).toBe(false);
    const caps = [...dialog().querySelectorAll('.pmad-cap > span')].map((el) => el.textContent);
    expect(caps).toEqual(['读图能力', '读视频能力', '动态加载工具']);
    expect(switches().map((el) => el.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
  });

  it('gives every control a unique id and points every field label at an existing control', async () => {
    mountTable([modelRow()], { locale: 'zh' });
    await openAdvanced();
    const ids = [...dialog().querySelectorAll('[id]')].map((el) => el.id);
    expect(new Set(ids).size).toBe(ids.length);
    const dangling = [...dialog().querySelectorAll('label[for]')]
      .map((label) => label.getAttribute('for') ?? '')
      .filter((target) => dialog().querySelectorAll(`[id="${target}"]`).length !== 1);
    expect(dangling).toEqual([]);
  });

  it('adds a level box from the plus button, edits and removes levels, and writes them back on confirm', async () => {
    const { rows, change } = mountTable([modelRow()]);
    await openAdvanced();

    await typeInto(effortInputs()[0]!, 'Minimal');
    expect(effortInputs()).toHaveLength(2);

    await clickAddEffort();
    expect(effortInputs().map((input) => input.value)).toEqual(['Minimal', 'high', '']);
    expect(document.activeElement).toBe(effortInputs()[2]);
    await typeInto(effortInputs()[2]!, ' Medium ');
    await press(effortInputs()[2]!, 'Enter');
    expect(effortInputs().map((input) => input.value)).toEqual(['Minimal', 'high', 'medium']);

    await clickAddEffort();
    await typeInto(effortInputs()[3]!, 'max，xhigh,');
    await nextTick();
    await nextTick();
    expect(effortInputs().map((input) => input.value)).toEqual(['Minimal', 'high', 'medium', 'max', 'xhigh', '']);
    expect(document.activeElement).toBe(effortInputs()[5]);

    dialog().querySelectorAll<HTMLButtonElement>('.pmad-effort-remove')[1]!.click();
    await nextTick();
    await press(effortInputs()[4]!, 'Backspace');
    expect(effortInputs().map((input) => input.value)).toEqual(['Minimal', 'medium', 'max', 'xhigh']);

    const xhigh = effortInputs()[3]!;
    await typeInto(xhigh, '');
    xhigh.dispatchEvent(new FocusEvent('blur'));
    await nextTick();
    expect(effortInputs().map((input) => input.value)).toEqual(['Minimal', 'medium', 'max']);

    await clickAddEffort();
    await typeInto(effortInputs()[3]!, 'ultra');
    await typeInto(dialogInputs()[2]!, '');
    switches()[0]!.click();
    switches()[2]!.click();
    await nextTick();
    await clickFoot('primary');

    expect(document.querySelector('.ui-dialog.pmad-panel')).toBeNull();
    expect(rows.value[0]).toMatchObject({
      supportEfforts: ['minimal', 'medium', 'max', 'ultra'],
      maxOutputSize: undefined,
      capabilities: ['tool_use', 'thinking', 'dynamically_loaded_tools'],
    });
    expect(change).toHaveBeenCalled();
  });

  it('discards the draft on cancel', async () => {
    const { rows } = mountTable([modelRow()]);
    await openAdvanced();
    await typeInto(dialogInputs()[1]!, '1000');
    switches()[1]!.click();
    await nextTick();
    await clickFoot('secondary');
    expect(rows.value[0]).toEqual(modelRow());
  });

  it('rejects a max output that is not a positive integer', async () => {
    const { rows } = mountTable([modelRow()]);
    await openAdvanced();
    await typeInto(dialogInputs()[2]!, '12.5');
    await clickFoot('primary');
    expect(dialog().querySelector('.ui-form-field.has-error .ui-form-field__error')?.textContent).toContain('Max output tokens');
    expect(rows.value[0]?.maxOutputSize).toBe(32768);
  });
});

describe('ProviderModelTable row errors', () => {
  it('renders the error directly under the failing row and above the add-model button', () => {
    mountTable([modelRow(), modelRow({ model: '' })], {
      error: { row: 1, field: 'model', message: 'Model ID cannot be empty' },
    });

    const rowElements = [...host.querySelectorAll<HTMLElement>('.pmt-row')];
    expect(rowElements[0]!.querySelector('.pmt-error')).toBeNull();
    const failing = rowElements[1]!;
    expect(failing.querySelector('.pmt-grid')?.nextElementSibling?.classList.contains('pmt-error')).toBe(true);
    expect(failing.querySelector('.pmt-error')?.textContent).toBe('Model ID cannot be empty');
    expect(failing.querySelector<HTMLInputElement>('input')?.getAttribute('aria-invalid')).toBe('true');
    expect(failing.nextElementSibling?.textContent).toContain('Add model');
  });
});

describe('ProviderModelTable catalog fill', () => {
  function modelIdInput(index: number): HTMLInputElement {
    return host.querySelectorAll<HTMLElement>('.pmt-grid:not(.pmt-head)')[index]!.querySelector('input')!;
  }

  it('fills a new row from the catalog after the model id settles', async () => {
    vi.useFakeTimers();
    const { rows } = mountTable([emptyModelRow()]);
    await typeInto(modelIdInput(0), 'think-1');
    expect(rows.value[0]?.maxContextSize).toBe('');
    vi.advanceTimersByTime(300);
    await nextTick();
    expect(rows.value[0]).toMatchObject({
      model: 'think-1',
      maxContextSize: '131072',
      maxOutputSize: 16384,
      supportEfforts: ['low', 'medium', 'high'],
      capabilities: ['tool_use', 'thinking', 'image_in', 'video_in', 'dynamically_loaded_tools'],
    });
  });

  it('only fills blanks and keeps capabilities on rows loaded from config', async () => {
    vi.useFakeTimers();
    const loaded = modelRow({ maxOutputSize: undefined, supportEfforts: [], capabilities: ['tool_use'] });
    const { rows } = mountTable([loaded]);
    await typeInto(modelIdInput(0), 'think-1');
    vi.advanceTimersByTime(300);
    await nextTick();
    expect(rows.value[0]).toMatchObject({
      maxContextSize: '262144',
      maxOutputSize: 16384,
      supportEfforts: ['low', 'medium', 'high'],
      capabilities: ['tool_use'],
    });
  });

  it('applies a pending fill before opening the gear dialog', async () => {
    vi.useFakeTimers();
    mountTable([emptyModelRow()]);
    await typeInto(modelIdInput(0), 'think-1');
    await openAdvanced();
    expect(dialogInputs().map((input) => input.value)).toEqual(['think-1', '131072', '16384']);
    expect(effortInputs().map((input) => input.value)).toEqual(['low', 'medium', 'high']);
  });

  it('leaves an unknown model id alone', async () => {
    vi.useFakeTimers();
    const { rows } = mountTable([emptyModelRow()]);
    await typeInto(modelIdInput(0), 'my-local-model');
    vi.advanceTimersByTime(300);
    await nextTick();
    expect(rows.value[0]).toEqual({ ...emptyModelRow(), model: 'my-local-model' });
  });
});
