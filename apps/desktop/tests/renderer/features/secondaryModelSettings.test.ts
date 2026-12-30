// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import zhSettings from '../../../src/renderer/i18n/locales/zh/settings';
import enSettings from '../../../src/renderer/i18n/locales/en/settings';
import { useConfirmDialog } from '../../../src/renderer/client/composables';
import { hostsStore } from '../../../src/renderer/client/stores';
import type { AppConfig, SecondaryModelConfigPatch } from '../../../src/renderer/core/api';
import SecondaryModelSettings from '../../../src/renderer/features/settings/SecondaryModelSettings.vue';
import ConfirmDialogHost from '../../../src/renderer/features/dialogs/ConfirmDialogHost.vue';

let app: App | null = null;
let host: HTMLDivElement;
let updates: Array<AppConfig['secondaryModel']>;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  updates = [];
  Element.prototype.scrollIntoView = vi.fn();
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

afterEach(() => {
  useConfirmDialog().settle(false);
  hostsStore().byId = {};
  app?.unmount();
  app = null;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

function applyPatch(
  current: AppConfig['secondaryModel'],
  patch: SecondaryModelConfigPatch | null,
): AppConfig['secondaryModel'] {
  if (patch === null) return null;
  const { models: modelsPatch, ...scalars } = patch;
  const next: NonNullable<AppConfig['secondaryModel']> = { ...current };
  for (const [key, value] of Object.entries(scalars)) {
    const field = key as keyof typeof scalars;
    if (value === null || (field === 'providers' && Array.isArray(value) && value.length === 0)) {
      delete next[field];
    } else if (value !== undefined) {
      Object.assign(next, { [field]: value });
    }
  }
  if (modelsPatch === null) {
    delete next.models;
  } else if (modelsPatch !== undefined) {
    const models = { ...next.models };
    for (const [alias, entry] of Object.entries(modelsPatch)) {
      if (entry === null) delete models[alias];
      else models[alias] = entry;
    }
    if (Object.keys(models).length > 0) next.models = models;
    else delete next.models;
  }
  return Object.keys(next).length > 0 ? next : null;
}

function mount(
  initialConfig?: AppConfig['secondaryModel'],
  onPatch?: (patch: SecondaryModelConfigPatch | null, apply: () => void) => void,
) {
  app?.unmount();
  document.body.innerHTML = '';
  host = document.createElement('div');
  document.body.append(host);
  const config = ref<AppConfig['secondaryModel']>(initialConfig);
  const groups = ref([
    {
      provider: 'managed:kimi-code',
      options: [
        { id: 'kimi/highspeed', label: 'Kimi Highspeed' },
        { id: 'kimi/k2', label: 'Kimi K2' },
      ],
    },
    {
      provider: 'acme',
      options: [
        { id: 'acme/plain', label: 'Plain Model' },
        { id: 'acme/always', label: 'Always Thinking' },
      ],
    },
  ]);
  app = createApp({
    render: () => [
      h(SecondaryModelSettings, {
        config: config.value,
        groups: groups.value,
        modelInfoById: {
          'kimi/highspeed': {
            capabilities: ['thinking'],
            supportEfforts: ['low', 'high'],
          },
          'kimi/k2': {
            capabilities: ['thinking', 'always_thinking'],
            supportEfforts: ['low', 'high', 'max'],
            defaultEffort: 'high',
          },
          'acme/plain': {
            capabilities: [],
          },
          'acme/always': {
            capabilities: ['thinking', 'always_thinking'],
          },
        },
        onUpdate: (patch: SecondaryModelConfigPatch | null) => {
          const apply = () => {
            const next = applyPatch(config.value, patch);
            updates.push(next);
            config.value = next;
          };
          if (onPatch) onPatch(patch, apply);
          else apply();
        },
      }),
      h(ConfirmDialogHost),
    ],
  });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.mount(host);
  return { config, groups };
}

function mountQueued(initialConfig: AppConfig['secondaryModel']) {
  const requests: Array<{ patch: SecondaryModelConfigPatch | null; respond: () => void }> = [];
  let queue = Promise.resolve();
  mount(initialConfig, (patch, apply) => {
    queue = queue.then(
      () =>
        new Promise<void>((resolve) => {
          requests.push({
            patch,
            respond: () => {
              apply();
              resolve();
            },
          });
        }),
    );
  });
  return { requests };
}

function buttonWithText(label: string, root: ParentNode = host): HTMLButtonElement {
  const match = maybeButtonWithText(label, root);
  if (!match) throw new Error(`Missing button ${label}`);
  return match;
}

function maybeButtonWithText(label: string, root: ParentNode = host): HTMLButtonElement | undefined {
  return [...root.querySelectorAll<HTMLButtonElement>('button')].find(
    (element) => element.textContent?.trim() === label,
  );
}

function trigger(): HTMLButtonElement {
  return host.querySelector<HTMLButtonElement>('.mpm-trigger')!;
}

function menu(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('.mpm-menu');
}

async function openDropdown(): Promise<void> {
  trigger().click();
  await nextTick();
  await nextTick();
}

function menuOption(label: string): HTMLButtonElement {
  const panel = menu();
  if (!panel) throw new Error('Model pool menu is not open');
  const match = [...panel.querySelectorAll<HTMLButtonElement>('.mpm-row')].find(
    (element) => element.textContent?.trim() === label,
  );
  if (!match) throw new Error(`Missing menu option ${label}`);
  return match;
}

async function searchMenu(value: string): Promise<void> {
  const input = menu()!.querySelector<HTMLInputElement>('input')!;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await nextTick();
}

function pointerEvent(type: string, x = 0, y = 0, bubbles = true): Event {
  return new MouseEvent(type, { clientX: x, clientY: y, bubbles });
}

function rowNames(): string[] {
  return [...host.querySelectorAll('.sm-model-row .sm-name')].map((el) => el.textContent?.trim() ?? '');
}

function modelRow(label: string): HTMLElement {
  const match = [...host.querySelectorAll<HTMLElement>('.sm-model-row')].find(
    (row) => row.querySelector('.sm-name')?.textContent?.trim() === label,
  );
  if (!match) throw new Error(`Missing model row ${label}`);
  return match;
}

async function editDescription(label: string, value: string): Promise<void> {
  const row = modelRow(label);
  row.querySelector<HTMLElement>('.sm-second')!.click();
  await nextTick();
  const textarea = modelRow(label).querySelector<HTMLTextAreaElement>('textarea')!;
  textarea.value = value;
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  buttonWithText('保存', modelRow(label)).click();
  await nextTick();
}

async function pickEffort(label: string, effort: string): Promise<void> {
  modelRow(label).querySelector<HTMLButtonElement>(`button[aria-label="${label} 思考强度"]`)!.click();
  await nextTick();
  [...document.body.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    .find((el) => el.textContent?.trim() === effort)!
    .click();
  await nextTick();
}

async function confirmDialogClick(label: string): Promise<void> {
  const modal = document.body.querySelector<HTMLElement>('[role="alertdialog"], [role="dialog"]')!;
  buttonWithText(label, modal).click();
  await nextTick();
  await nextTick();
  await nextTick();
}

describe('SecondaryModelSettings', () => {
  it('starts unconfigured, allows unchecking follow first into a blocked empty state, then fixes on a single model', async () => {
    vi.useFakeTimers();
    try {
      mount(undefined);
      expect(trigger().textContent?.trim()).toBe('跟随主模型');
      expect(host.textContent).toContain('子智能体使用与主会话相同的模型');
      expect(host.querySelector('.sm-models')).toBeNull();
      expect(host.querySelector('.sm-rule-trigger')).toBeNull();
      expect(host.querySelector('.settings-section__description')).toBeNull();

      await openDropdown();
      const followOption = menuOption('跟随主模型');
      expect(followOption.disabled).toBe(false);
      followOption.click();
      await nextTick();

      expect(updates).toHaveLength(0);
      expect(trigger().textContent?.trim()).toBe('请选择至少一项');
      expect(host.querySelector('.mpm')?.classList.contains('is-placeholder')).toBe(true);
      expect(host.textContent).toContain('请至少选择一个候选模型');
      expect(host.querySelector('.sm-candidates .settings-row--danger')).not.toBeNull();

      trigger().click();
      await nextTick();
      expect(menu()).not.toBeNull();
      expect(trigger().getAttribute('aria-invalid')).toBe('true');

      menuOption('Kimi K2').click();
      await nextTick();
      expect(trigger().getAttribute('aria-invalid')).toBeNull();
      expect(host.querySelector('.sm-candidates .settings-row--danger')).toBeNull();
      expect(updates.at(-1)).toEqual({ models: { 'kimi/k2': '' } });
      expect(trigger().textContent?.trim()).toBe('已选 1 个模型');
      expect(rowNames()).toEqual(['Kimi K2']);
      expect(host.textContent).toContain('子智能体固定使用 Kimi K2');
      expect(host.querySelector('.sm-rule-trigger')?.textContent?.trim()).toBe('添加');

      trigger().click();
      await nextTick();
      expect(menu()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes the menu on Escape, outside pointerdown, ancestor hide, and unmount without touching the saved selection', async () => {
    mount({
      rule: '复杂任务用 K2',
      models: { 'kimi/k2': { description: '擅长推理', effort: 'max' } },
    });

    await openDropdown();
    menu()!.querySelector('input')!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    await nextTick();
    expect(menu()).toBeNull();
    expect(updates).toHaveLength(0);
    expect(trigger().textContent?.trim()).toBe('已选 1 个模型');
    expect(modelRow('Kimi K2').textContent).toContain('擅长推理');
    expect(
      modelRow('Kimi K2').querySelector('button[aria-label="Kimi K2 思考强度"]')?.textContent,
    ).toContain('Max');

    await openDropdown();
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    await nextTick();
    expect(menu()).toBeNull();

    await openDropdown();
    host.style.display = 'none';
    await nextTick();
    await nextTick();
    expect(menu()).toBeNull();
    host.style.display = '';
    await nextTick();
    expect(trigger().textContent?.trim()).toBe('已选 1 个模型');

    await openDropdown();
    app!.unmount();
    app = null;
    expect(menu()).toBeNull();
    expect(updates).toHaveLength(0);
  });

  it('notes that subagent settings only apply locally when SSH hosts are configured', () => {
    hostsStore().byId = { devbox: { id: 'devbox', host: 'dev.example.test', name: 'Build box', status: 'ready' } };
    mount(undefined);
    expect(host.querySelector('.settings-section__description')?.textContent?.trim()).toBe(
      '子智能体设置仅对本机项目生效',
    );
  });

  it('keeps the menu open while checking models across providers and syncs the page rows as they change', async () => {
    mount(undefined);
    await openDropdown();

    menuOption('Kimi K2').click();
    await nextTick();
    expect(menu()).not.toBeNull();
    expect(trigger().textContent?.trim()).toBe('已选 2 个模型');
    expect(rowNames()).toEqual(['跟随主模型', 'Kimi K2']);

    menuOption('Plain Model').click();
    await nextTick();
    expect(menu()).not.toBeNull();
    expect(trigger().textContent?.trim()).toBe('已选 3 个模型');
    expect(rowNames()).toEqual(['跟随主模型', 'Kimi K2', 'Plain Model']);

    menuOption('Always Thinking').click();
    await nextTick();
    expect(menu()).not.toBeNull();
    expect(trigger().textContent?.trim()).toBe('已选 4 个模型');
    expect(rowNames()).toEqual(['跟随主模型', 'Kimi K2', 'Plain Model', 'Always Thinking']);
    expect(updates.at(-1)).toEqual({
      followMain: true,
      models: { 'kimi/k2': '', 'acme/plain': '', 'acme/always': '' },
    });

    menuOption('Plain Model').click();
    await nextTick();
    expect(menu()).not.toBeNull();
    expect(trigger().textContent?.trim()).toBe('已选 3 个模型');
    expect(rowNames()).toEqual(['跟随主模型', 'Kimi K2', 'Always Thinking']);
  });

  it('hides the follow-main row while searching and highlights matched model text', async () => {
    mount({ followMain: true, models: { 'kimi/k2': '' } });
    await openDropdown();
    expect(menuOption('跟随主模型')).toBeDefined();

    await searchMenu('always');
    const rows = [...menu()!.querySelectorAll<HTMLButtonElement>('.mpm-row')];
    expect(rows.map((row) => row.textContent?.trim())).toEqual(['Always Thinking']);
    expect(menu()!.querySelector('.mpm-divider')).toBeNull();
    expect(rows[0]!.querySelector('.mpm-hit')?.textContent).toBe('Always');

    await searchMenu('kimi');
    expect([...menu()!.querySelectorAll<HTMLButtonElement>('.mpm-row')].map((row) => row.textContent?.trim())).toEqual([
      'Kimi Highspeed',
      'Kimi K2',
    ]);
    expect(menu()!.querySelector('.mpm-group .mpm-hit')?.textContent).toBe('Kimi');

    await searchMenu('不存在');
    expect(menu()!.querySelectorAll('.mpm-row')).toHaveLength(0);
    expect(menu()!.querySelector('.mpm-note')?.textContent?.trim()).toBe('没有匹配的模型');
  });

  it('replaces the sole model in the menu via an unsaved empty state, while removing the last row falls back to follow-only', async () => {
    vi.useFakeTimers();
    try {
      mount({
        rule: '复杂任务用 K2',
        models: { 'kimi/k2': { description: '擅长推理', effort: 'max' } },
      });
      await openDropdown();
      menuOption('Kimi K2').click();
      await nextTick();

      expect(useConfirmDialog().current.value).toBeNull();
      expect(updates).toHaveLength(0);
      expect(menu()).not.toBeNull();
      expect(trigger().textContent?.trim()).toBe('请选择至少一项');
      expect(menuOption('跟随主模型').getAttribute('aria-selected')).toBe('false');

      document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      document.body.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(10);
      await nextTick();
      expect(menu()).not.toBeNull();
      expect(trigger().getAttribute('aria-invalid')).toBe('true');

      trigger().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await nextTick();
      expect(menu()).toBeNull();
      expect(updates).toHaveLength(0);
      expect(trigger().textContent?.trim()).toBe('已选 1 个模型');
      expect(modelRow('Kimi K2').textContent).toContain('擅长推理');

      await openDropdown();
      menuOption('Kimi K2').click();
      await nextTick();
      expect(trigger().textContent?.trim()).toBe('请选择至少一项');
      menuOption('Kimi Highspeed').click();
      await nextTick();
      expect(updates.at(-1)).toEqual({ rule: '复杂任务用 K2', models: { 'kimi/highspeed': '' } });
      expect(trigger().textContent?.trim()).toBe('已选 1 个模型');

      menuOption('Kimi Highspeed').click();
      await nextTick();
      expect(trigger().textContent?.trim()).toBe('请选择至少一项');
      app!.unmount();
      app = null;
      expect(updates).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }

    updates = [];
    mount({ rule: '复杂任务用 K2', models: { 'kimi/k2': '推理' } });
    modelRow('Kimi K2').querySelector<HTMLButtonElement>('button[aria-label="移除"]')!.click();
    await nextTick();
    expect(useConfirmDialog().current.value).toBeNull();
    expect(updates.at(-1)).toEqual({ followMain: true, rule: '复杂任务用 K2' });
    expect(trigger().textContent?.trim()).toBe('跟随主模型');
    expect(host.querySelector('.sm-rule-body')?.textContent).toContain('复杂任务用 K2');
  });

  it('enters an unsaved empty state instead of confirming when unchecking the last provider-wide selection', async () => {
    mount({ providers: ['managed:kimi-code'] });
    const allProviderRow = (): HTMLButtonElement =>
      menu()!.querySelector<HTMLElement>('.mpm-row__label--all')!.closest('button')!;
    await openDropdown();
    allProviderRow().click();
    await nextTick();

    expect(useConfirmDialog().current.value).toBeNull();
    expect(updates).toHaveLength(0);
    expect(menu()).not.toBeNull();
    expect(trigger().textContent?.trim()).toBe('请选择至少一项');

    trigger().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await nextTick();
    expect(menu()).toBeNull();
    expect(updates).toHaveLength(0);
    expect(trigger().textContent?.trim()).not.toBe('请选择至少一项');
  });

  it('collapses a long selected-model list by default and toggles it with ExpandToggle', async () => {
    mount({
      models: {
        'kimi/highspeed': '',
        'kimi/k2': '',
        'acme/plain': '',
        'acme/always': '',
      },
    });
    expect(rowNames()).toEqual(['Kimi Highspeed', 'Kimi K2', 'Plain Model']);
    const toggle = host.querySelector<HTMLButtonElement>('.sm-models-toggle .expand-toggle')!;
    expect(toggle.textContent?.trim()).toBe('展开全部');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    toggle.click();
    await nextTick();
    expect(rowNames()).toEqual(['Kimi Highspeed', 'Kimi K2', 'Plain Model', 'Always Thinking']);
    const collapse = host.querySelector<HTMLButtonElement>('.sm-models-toggle .expand-toggle')!;
    expect(collapse.textContent?.trim()).toBe('收起');
    expect(collapse.getAttribute('aria-expanded')).toBe('true');

    collapse.click();
    await nextTick();
    expect(rowNames()).toEqual(['Kimi Highspeed', 'Kimi K2', 'Plain Model']);
  });

  it('supports mixed follow-main + concrete models, listing them in group order whatever the check order, and unchecking follow', async () => {
    mount(undefined);
    await openDropdown();
    menuOption('Kimi K2').click();
    await nextTick();

    expect(updates.at(-1)).toEqual({ followMain: true, models: { 'kimi/k2': '' } });
    expect(trigger().textContent?.trim()).toBe('已选 2 个模型');
    expect(host.textContent).toContain('主智能体根据模型描述与选择规则，为每个子智能体挑选模型');

    menuOption('Kimi Highspeed').click();
    await nextTick();
    expect(trigger().textContent?.trim()).toBe('已选 3 个模型');
    expect(rowNames()).toEqual(['跟随主模型', 'Kimi Highspeed', 'Kimi K2']);

    trigger().click();
    await nextTick();
    host.querySelector<HTMLButtonElement>('.sm-model-row button[aria-label="移除"]')!.click();
    await nextTick();
    expect(updates.at(-1)).toEqual({ models: { 'kimi/highspeed': '', 'kimi/k2': '' } });
    expect(trigger().textContent?.trim()).toBe('已选 2 个模型');
  });

  it('pins a bare follow row and keeps the rule editable with one concrete model', async () => {
    mount({ followMain: true, rule: '复杂推理用 K2', models: { 'kimi/k2': '擅长推理' } });
    expect(trigger().textContent?.trim()).toBe('已选 2 个模型');
    expect(rowNames()).toEqual(['跟随主模型', 'Kimi K2']);
    expect(modelRow('跟随主模型').querySelector('.sm-provider')).toBeNull();
    expect(modelRow('跟随主模型').querySelector('.sm-second')).toBeNull();
    expect(modelRow('跟随主模型').querySelector('.sm-follow-hint')?.textContent?.trim()).toBe(
      '沿用当前模型与实时思考强度',
    );
    expect(modelRow('Kimi K2').textContent).toContain('擅长推理');
    expect(host.querySelectorAll('.settings-section')).toHaveLength(1);
    expect(host.querySelector('.settings-section .sm-candidates')).not.toBeNull();
    expect(host.querySelector('.settings-section .sm-models')).not.toBeNull();
    expect(host.querySelector('.settings-section .sm-rule-block.has-body')).not.toBeNull();
    expect(host.querySelector('.sm-rule-body')?.textContent).toContain('复杂推理用 K2');
    expect(maybeButtonWithText('编辑')?.classList.contains('ui-link--muted')).toBe(true);

    modelRow('跟随主模型').querySelector<HTMLButtonElement>('button[aria-label="移除"]')!.click();
    await nextTick();
    expect(updates.at(-1)).toEqual({ rule: '复杂推理用 K2', models: { 'kimi/k2': '擅长推理' } });
    expect(trigger().textContent?.trim()).toBe('已选 1 个模型');
    expect(rowNames()).toEqual(['Kimi K2']);
  });

  it('maps a single model to concrete-only, shows static effort for single-effort models, and clears default effort on save', async () => {
    mount({ models: { 'kimi/highspeed': '' } });
    expect(trigger().textContent?.trim()).toBe('已选 1 个模型');
    expect(host.textContent).toContain('子智能体固定使用 Kimi Highspeed');

    mount({
      models: { 'kimi/k2': 'strong', 'acme/plain': '', 'acme/always': '' },
    });
    const k2Trigger = modelRow('Kimi K2').querySelector<HTMLButtonElement>(
      'button[aria-label="Kimi K2 思考强度"]',
    )!;
    expect(k2Trigger.textContent).toContain('High');
    k2Trigger.click();
    await nextTick();
    const effortOptions = [...document.body.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    expect(effortOptions.map((el) => el.textContent?.trim())).toEqual(['Low', 'High', 'Max']);
    effortOptions.find((el) => el.textContent?.trim() === 'Max')!.click();
    await nextTick();

    expect(updates.at(-1)).toEqual({
      models: {
        'kimi/k2': { description: 'strong', effort: 'max' },
        'acme/plain': '',
        'acme/always': '',
      },
    });
    expect(modelRow('Plain Model').textContent).toContain('不支持思考');
    expect(modelRow('Plain Model').querySelector('button[aria-label="Plain Model 思考强度"]')).toBeNull();
    expect(modelRow('Always Thinking').textContent).toContain('On');
    expect(modelRow('Always Thinking').querySelector('button[aria-label="Always Thinking 思考强度"]')).toBeNull();

    await pickEffort('Kimi K2', 'High');
    expect(updates.at(-1)).toEqual({
      models: { 'kimi/k2': 'strong', 'acme/plain': '', 'acme/always': '' },
    });
  });

  it('edits descriptions with explicit save and cancel, normalizing newlines and auto-saving on blur', async () => {
    mount({
      models: { 'kimi/k2': { description: '擅长推理', effort: 'max' }, 'kimi/highspeed': '快速检索' },
    });
    modelRow('Kimi K2').querySelector<HTMLButtonElement>('button[aria-label="编辑描述"]')!.click();
    await nextTick();

    const editingRow = modelRow('Kimi K2');
    expect(editingRow.querySelector('.sm-line1 .sm-controls')).toBeNull();
    const editorActions = editingRow.querySelector('.sm-desc-editor .sm-editor-actions');
    expect(editorActions).not.toBeNull();
    expect(maybeButtonWithText('取消', editorActions!)).toBeDefined();
    expect(maybeButtonWithText('保存', editorActions!)).toBeDefined();
    const textarea = editingRow.querySelector<HTMLTextAreaElement>('textarea')!;
    expect(textarea.getAttribute('rows')).toBe('2');
    expect(document.activeElement).toBe(textarea);
    textarea.value = '改成代码评审';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    expect(updates).toHaveLength(0);

    buttonWithText('取消', editingRow).click();
    await nextTick();
    expect(updates).toHaveLength(0);
    expect(modelRow('Kimi K2').textContent).toContain('擅长推理');

    modelRow('Kimi K2').querySelector<HTMLElement>('.sm-second')!.click();
    await nextTick();
    const shortcutTa = modelRow('Kimi K2').querySelector<HTMLTextAreaElement>('textarea')!;
    shortcutTa.value = '快捷键保存描述';
    shortcutTa.dispatchEvent(new Event('input', { bubbles: true }));
    shortcutTa.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true }));
    shortcutTa.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }));
    await nextTick();
    expect(document.activeElement).toBe(modelRow('Kimi K2').querySelector('.sm-second'));
    expect(updates.at(-1)).toEqual({
      models: {
        'kimi/k2': { description: '快捷键保存描述', effort: 'max' },
        'kimi/highspeed': '快速检索',
      },
    });

    await editDescription('Kimi K2', '擅长推理');

    await editDescription('Kimi Highspeed', '  深度调试\n多行合并  ');
    expect(updates.at(-1)).toEqual({
      models: {
        'kimi/k2': { description: '擅长推理', effort: 'max' },
        'kimi/highspeed': '深度调试 多行合并',
      },
    });

    await editDescription('Kimi K2', '   ');
    expect(updates.at(-1)).toEqual({
      models: { 'kimi/k2': { effort: 'max' }, 'kimi/highspeed': '深度调试 多行合并' },
    });
    expect(modelRow('Kimi K2').textContent).toContain('添加描述…');

    modelRow('Kimi Highspeed').querySelector<HTMLElement>('.sm-second')!.click();
    await nextTick();
    const blurTextarea = modelRow('Kimi Highspeed').querySelector<HTMLTextAreaElement>('textarea')!;
    blurTextarea.value = '失焦自动保存';
    blurTextarea.dispatchEvent(new Event('input', { bubbles: true }));
    blurTextarea.dispatchEvent(new FocusEvent('blur', { relatedTarget: trigger() }));
    await nextTick();
    expect(modelRow('Kimi Highspeed').querySelector('textarea')).toBeNull();
    expect(updates.at(-1)).toEqual({
      models: { 'kimi/k2': { effort: 'max' }, 'kimi/highspeed': '失焦自动保存' },
    });
  });

  it('keeps the saved rule when removing the last extra model or releasing a legacy provider while follow is enabled', async () => {
    mount({ followMain: true, rule: '复杂推理用 K2', models: { 'kimi/k2': '' } });
    modelRow('Kimi K2').querySelector<HTMLButtonElement>('button[aria-label="移除"]')!.click();
    await nextTick();
    expect(useConfirmDialog().current.value).toBeNull();
    expect(updates.at(-1)).toEqual({ followMain: true, rule: '复杂推理用 K2' });
    expect(host.querySelector('.sm-rule-body')?.textContent).toContain('复杂推理用 K2');

    await openDropdown();
    menuOption('Kimi Highspeed').click();
    await nextTick();
    expect(updates.at(-1)).toEqual({
      followMain: true,
      rule: '复杂推理用 K2',
      models: { 'kimi/highspeed': '' },
    });

    mount({ followMain: true, rule: '保留规则', providers: ['managed:kimi-code'] });
    await openDropdown();
    menuOption('Kimi Highspeed').click();
    await nextTick();
    expect(useConfirmDialog().current.value).toBeNull();
    expect(updates.at(-1)).toEqual({
      followMain: true,
      rule: '保留规则',
      models: { 'kimi/k2': '' },
    });
    expect(host.querySelector('.sm-rule-body')?.textContent).toContain('保留规则');
  });

  it('removes a described pick, or one with an open description draft, without confirmation', async () => {
    mount({ models: { 'kimi/k2': '擅长推理', 'kimi/highspeed': '' } });
    await openDropdown();
    menuOption('Kimi K2').click();
    await nextTick();
    expect(useConfirmDialog().current.value).toBeNull();
    expect(menu()).not.toBeNull();
    expect(updates.at(-1)).toEqual({ models: { 'kimi/highspeed': '' } });

    mount({ models: { 'kimi/k2': '', 'kimi/highspeed': '' } });
    updates = [];
    modelRow('Kimi K2').querySelector<HTMLElement>('.sm-second')!.click();
    await nextTick();
    const draftTa = modelRow('Kimi K2').querySelector<HTMLTextAreaElement>('textarea')!;
    draftTa.value = '尚未保存的草稿';
    draftTa.dispatchEvent(new Event('input', { bubbles: true }));

    await openDropdown();
    menuOption('Kimi K2').click();
    await nextTick();
    expect(useConfirmDialog().current.value).toBeNull();
    expect(updates.at(-1)).toEqual({ models: { 'kimi/highspeed': '' } });
  });

  it('supports click-to-edit and Cmd/Ctrl+Enter on the rule editor and saves pending description draft', async () => {
    mount({ followMain: true, models: { 'kimi/highspeed': '' } });

    modelRow('Kimi Highspeed').querySelector<HTMLElement>('.sm-second')!.click();
    await nextTick();
    const descTa = modelRow('Kimi Highspeed').querySelector<HTMLTextAreaElement>('textarea')!;
    descTa.value = '适合检索';
    descTa.dispatchEvent(new Event('input', { bubbles: true }));

    buttonWithText('添加').click();
    await nextTick();
    expect(updates.at(-1)).toEqual({ followMain: true, models: { 'kimi/highspeed': '适合检索' } });
    expect(host.querySelector('.sm-rule-trigger')).toBeNull();
    const ruleActions = host.querySelector('.sm-rule-body .sm-editor-actions');
    expect(ruleActions).not.toBeNull();
    expect(maybeButtonWithText('取消', ruleActions!)).toBeDefined();
    expect(maybeButtonWithText('保存', ruleActions!)).toBeDefined();

    const ruleTa = host.querySelector<HTMLTextAreaElement>('textarea.sm-rule-ta')!;
    expect(ruleTa.getAttribute('rows')).toBe('3');
    ruleTa.value = '  常规编码用 Highspeed，复杂推理用主模型  ';
    ruleTa.dispatchEvent(new Event('input', { bubbles: true }));
    ruleTa.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }));
    await nextTick();
    expect(document.activeElement).toBe(host.querySelector('.sm-rule-saved-text'));

    const savedRule = '常规编码用 Highspeed，复杂推理用主模型';
    expect(updates.at(-1)).toEqual({
      followMain: true,
      rule: savedRule,
      models: { 'kimi/highspeed': '适合检索' },
    });

    host.querySelector<HTMLElement>('.sm-rule-saved-text')!.click();
    await nextTick();
    const blurRuleTa = host.querySelector<HTMLTextAreaElement>('textarea.sm-rule-ta')!;
    blurRuleTa.value = '失焦保存的新规则';
    blurRuleTa.dispatchEvent(new Event('input', { bubbles: true }));
    blurRuleTa.dispatchEvent(new FocusEvent('blur', { relatedTarget: document.body }));
    await nextTick();
    expect(host.querySelector('textarea.sm-rule-ta')).toBeNull();
    expect(updates.at(-1)).toEqual({
      followMain: true,
      rule: '失焦保存的新规则',
      models: { 'kimi/highspeed': '适合检索' },
    });

    host.querySelector<HTMLElement>('.sm-rule-saved-text')!.click();
    await nextTick();
    const escRuleTa = host.querySelector<HTMLTextAreaElement>('textarea.sm-rule-ta')!;
    escRuleTa.value = '按 Esc 放弃的规则';
    escRuleTa.dispatchEvent(new Event('input', { bubbles: true }));
    escRuleTa.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true }));
    await nextTick();
    expect(host.querySelector<HTMLTextAreaElement>('textarea.sm-rule-ta')?.value).toBe('按 Esc 放弃的规则');
    escRuleTa.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    expect(host.querySelector('textarea.sm-rule-ta')).toBeNull();
    expect(host.querySelector('.sm-rule-saved-text')?.textContent?.trim()).toBe('失焦保存的新规则');
  });

  it('saves an open rule or description draft when the settings are closed', async () => {
    mount({ models: { 'kimi/k2': '', 'kimi/highspeed': '' } });
    buttonWithText('添加').click();
    await nextTick();
    const ruleTa = host.querySelector<HTMLTextAreaElement>('textarea.sm-rule-ta')!;
    ruleTa.value = '关闭前写的规则';
    ruleTa.dispatchEvent(new Event('input', { bubbles: true }));

    app!.unmount();
    app = null;
    expect(updates.at(-1)).toEqual({
      rule: '关闭前写的规则',
      models: { 'kimi/k2': '', 'kimi/highspeed': '' },
    });

    mount({ models: { 'kimi/k2': '', 'kimi/highspeed': '' } });
    updates = [];
    modelRow('Kimi K2').querySelector<HTMLElement>('.sm-second')!.click();
    await nextTick();
    const descTa = modelRow('Kimi K2').querySelector<HTMLTextAreaElement>('textarea')!;
    descTa.value = '关闭前写的描述';
    descTa.dispatchEvent(new Event('input', { bubbles: true }));

    app!.unmount();
    app = null;
    expect(updates.at(-1)).toEqual({
      models: { 'kimi/k2': '关闭前写的描述', 'kimi/highspeed': '' },
    });
  });

  it('collapses long rules by default and toggles expand / collapse with ExpandToggle only when clamped', async () => {
    mount({ rule: 'short', models: { 'kimi/k2': '', 'kimi/highspeed': '' } });
    await nextTick();
    expect(maybeButtonWithText('展开全部')).toBeUndefined();

    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(160);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(80);
    const longRule = Array.from({ length: 8 }, (_, i) => `规则 ${i + 1}`).join('\n');
    mount({ rule: longRule, models: { 'kimi/k2': '', 'kimi/highspeed': '' } });
    await nextTick();

    const expand = host.querySelector<HTMLButtonElement>('.sm-rule-toggle.expand-toggle')!;
    expect(expand.textContent?.trim()).toBe('展开全部');
    expand.click();
    await nextTick();
    expect(host.querySelector('.sm-rule-saved-text')!.classList.contains('is-expanded')).toBe(true);
    const collapse = host.querySelector<HTMLButtonElement>('.sm-rule-toggle.expand-toggle')!;
    expect(collapse.textContent?.trim()).toBe('收起');
    collapse.click();
    await nextTick();
    expect(host.querySelector('.sm-rule-saved-text')!.classList.contains('is-expanded')).toBe(false);
  });

  it('converts a legacy provider group to individual picks from the menu without confirmation and confirms releasing it from the list', async () => {
    mount({ providers: ['managed:kimi-code'], models: { 'acme/plain': '备用模型' } });
    expect(modelRow('Kimi Highspeed').querySelector('.sm-provider-badge')).toBeNull();
    expect(modelRow('Plain Model').querySelector('.sm-provider-badge')).toBeNull();

    await openDropdown();
    expect(menuOption('Kimi Highspeed').getAttribute('aria-selected')).toBe('true');
    menuOption('Kimi Highspeed').click();
    await nextTick();
    expect(useConfirmDialog().current.value).toBeNull();
    expect(updates.at(-1)).toEqual({
      models: { 'acme/plain': '备用模型', 'kimi/k2': '' },
    });

    trigger().click();
    await nextTick();
    mount({ providers: ['managed:kimi-code'], models: { 'acme/plain': '备用模型' } });
    await editDescription('Kimi K2', '推理任务');

    const countBeforeCancel = updates.length;
    modelRow('Kimi Highspeed').querySelector<HTMLButtonElement>('button[aria-label="移除"]')!.click();
    await nextTick();
    expect(useConfirmDialog().current.value?.title).toBe('移除 Kimi Highspeed？');
    expect(useConfirmDialog().current.value?.message).toBe(
      '当前已勾选「Kimi 订阅」的全部模型。移除后其余模型仍会保留，但该供应商后续新增的模型不再自动加入。',
    );
    await confirmDialogClick('取消');
    expect(updates).toHaveLength(countBeforeCancel);

    modelRow('Kimi Highspeed').querySelector<HTMLButtonElement>('button[aria-label="移除"]')!.click();
    await nextTick();
    await confirmDialogClick('移除');
    expect(updates.at(-1)).toEqual({
      models: { 'acme/plain': '备用模型', 'kimi/k2': '推理任务' },
    });
  });

  it('drops the provider when the only model of a legacy provider group is removed', async () => {
    const { groups } = mount({
      providers: ['managed:kimi-code'],
      models: { 'kimi/k2': '唯一模型', 'acme/plain': '' },
    });
    groups.value = [
      { provider: 'managed:kimi-code', options: [{ id: 'kimi/k2', label: 'Kimi K2' }] },
      groups.value[1]!,
    ];
    await nextTick();

    modelRow('Kimi K2').querySelector<HTMLButtonElement>('button[aria-label="移除"]')!.click();
    await nextTick();
    expect(useConfirmDialog().current.value).toBeNull();
    expect(updates.at(-1)).toEqual({ models: { 'acme/plain': '' } });
  });

  it('keeps picked rows in group order across description and effort edits and after reopening', async () => {
    mount({ models: { 'acme/plain': '备用', 'kimi/k2': '' } });
    expect(rowNames()).toEqual(['Kimi K2', 'Plain Model']);

    await openDropdown();
    menuOption('Kimi Highspeed').click();
    await nextTick();
    expect(rowNames()).toEqual(['Kimi Highspeed', 'Kimi K2', 'Plain Model']);

    trigger().click();
    await nextTick();
    await editDescription('Kimi K2', '复杂推理');
    expect(rowNames()).toEqual(['Kimi Highspeed', 'Kimi K2', 'Plain Model']);

    await pickEffort('Kimi K2', 'Max');
    expect(updates.at(-1)?.models?.['kimi/k2']).toEqual({ description: '复杂推理', effort: 'max' });
    expect(rowNames()).toEqual(['Kimi Highspeed', 'Kimi K2', 'Plain Model']);

    mount(updates.at(-1));
    expect(rowNames()).toEqual(['Kimi Highspeed', 'Kimi K2', 'Plain Model']);
  });

  it('flags a selected empty provider without follow-main as an error row and clears it by checking follow-main', async () => {
    const { groups } = mount({ providers: ['acme'] });
    groups.value = [groups.value[0]!, { provider: 'acme', options: [] }];
    await nextTick();

    expect(trigger().textContent?.trim()).toBe('acme（暂无可用模型）');
    expect(host.querySelector('.mpm')?.classList.contains('has-error')).toBe(true);
    expect(host.querySelector('.sm-candidates .settings-row--two-line.settings-row--danger')).not.toBeNull();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('请添加模型，或勾选「跟随主模型」');

    await openDropdown();
    menuOption('跟随主模型').click();
    await nextTick();
    expect(updates.at(-1)).toBeNull();
    expect(trigger().textContent?.trim()).toBe('跟随主模型');
    expect(host.querySelector('.mpm')?.classList.contains('has-error')).toBe(false);

    const { groups: followEmptyGroups } = mount({ followMain: true, providers: ['acme'] });
    followEmptyGroups.value = [followEmptyGroups.value[0]!, { provider: 'acme', options: [] }];
    await nextTick();
    expect(trigger().textContent?.trim()).toBe('跟随主模型 · acme（暂无可用模型）');
    expect(host.querySelector('.mpm')?.classList.contains('has-error')).toBe(false);
  });

  it('lists a selected provider that is no longer configured and drops it on the next change', async () => {
    mount({ followMain: true, providers: ['gone'] });
    expect(trigger().textContent?.trim()).toBe('跟随主模型 · gone（暂无可用模型）');

    await openDropdown();
    const groupLabels = [...menu()!.querySelectorAll('.mpm-group')].map((el) => el.textContent?.trim());
    expect(groupLabels).toContain('gone');
    expect([...menu()!.querySelectorAll('.mpm-note')].map((el) => el.textContent?.trim())).toContain(
      '暂无可用模型',
    );

    menuOption('Kimi K2').click();
    await nextTick();
    expect(updates.at(-1)).toEqual({ followMain: true, models: { 'kimi/k2': '' } });
    expect(trigger().textContent?.trim()).toBe('已选 2 个模型');
  });

  it('marks unknown configured models as unavailable without showing a false no-thinking label', () => {
    mount({ models: { 'deleted/model': '旧模型描述', 'kimi/k2': '' } });
    const staleRow = modelRow('deleted/model');
    expect(staleRow.querySelector('.sm-provider-badge')?.textContent?.trim()).toBe('不可用');
    expect(staleRow.textContent).not.toContain('不支持思考');
  });

  it('re-expands locked rows when the provider group gains a model without emitting config', async () => {
    const { groups } = mount({ followMain: true, providers: ['managed:kimi-code'] });
    expect(host.querySelectorAll('.sm-model-row .sm-name')).toHaveLength(3);

    groups.value = [
      {
        ...groups.value[0]!,
        options: [...groups.value[0]!.options, { id: 'kimi/new', label: 'Kimi New' }],
      },
      groups.value[1]!,
    ];
    await nextTick();

    expect(host.querySelectorAll('.sm-model-row .sm-name')).toHaveLength(4);
    expect(updates).toHaveLength(0);
  });

  it('keeps the current menu selection when a provider appears dynamically', async () => {
    const { groups } = mount(undefined);
    await openDropdown();

    groups.value = [
      ...groups.value,
      { provider: 'beta', options: [{ id: 'beta/x', label: 'Beta X' }] },
    ];
    await nextTick();

    expect(updates).toHaveLength(0);
    expect(trigger().textContent?.trim()).toBe('跟随主模型');
    expect(host.querySelector('.sm-models')).toBeNull();
    expect(menuOption('跟随主模型').disabled).toBe(false);
    expect(menuOption('Beta X').getAttribute('aria-selected')).toBe('false');

    menuOption('Beta X').click();
    await nextTick();
    expect(trigger().textContent?.trim()).toBe('已选 2 个模型');

    groups.value = [
      ...groups.value,
      { provider: 'gamma', options: [{ id: 'gamma/y', label: 'Gamma Y' }] },
    ];
    await nextTick();
    expect(updates).toHaveLength(1);
    expect(trigger().textContent?.trim()).toBe('已选 2 个模型');
    expect(menuOption('Beta X').getAttribute('aria-selected')).toBe('true');
  });

  it('only enables the hover tooltip when the description is actually truncated', async () => {
    vi.useFakeTimers();
    try {
      mount({ models: { 'kimi/k2': '一段很长的描述' } });
      await nextTick();
      document.dispatchEvent(pointerEvent('pointermove', 0, 0));
      document.dispatchEvent(pointerEvent('pointermove', 10, 10));

      const second = modelRow('Kimi K2').querySelector<HTMLElement>('.sm-second')!;
      Object.defineProperty(second, 'scrollWidth', { value: 180, configurable: true });
      Object.defineProperty(second, 'clientWidth', { value: 200, configurable: true });
      second.dispatchEvent(pointerEvent('pointerenter', 20, 20, false));
      await nextTick();
      second.dispatchEvent(pointerEvent('pointermove', 20, 20));
      await vi.advanceTimersByTimeAsync(300);
      expect(document.body.querySelector('[role="tooltip"]')).toBeNull();

      second.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: null }));
      Object.defineProperty(second, 'scrollWidth', { value: 400, configurable: true });
      second.dispatchEvent(pointerEvent('pointerenter', 30, 30, false));
      await nextTick();
      second.dispatchEvent(pointerEvent('pointermove', 30, 30));
      await vi.advanceTimersByTimeAsync(300);
      expect(document.body.querySelector('[role="tooltip"]')?.textContent).toContain('一段很长的描述');
    } finally {
      vi.useRealTimers();
    }
  });

  it('provides the new model-pool i18n keys in both locales with working {n} interpolation', () => {
    expect(zhSettings.followMainModel).toBe('跟随主模型');
    expect(enSettings.followMainModel).toBe('Follow main model');
    expect(zhSettings.secondaryModelSelectedCount).toContain('{n}');
    expect(enSettings.secondaryModelSelectedCount).toContain('{n}');

    const zh = createKimiI18n({ locale: 'zh' }).global.t;
    expect(zh('settings.secondaryModelSelectedCount', { n: 1 }, 1)).toBe('已选 1 个模型');
    expect(zh('settings.secondaryModelSelectedCount', { n: 4 }, 4)).toBe('已选 4 个模型');

    const en = createKimiI18n({ locale: 'en' }).global.t;
    expect(en('settings.secondaryModelSelectedCount', { n: 1 }, 1)).toBe('1 model selected');
    expect(en('settings.secondaryModelSelectedCount', { n: 4 }, 4)).toBe('4 models selected');
  });
});

describe('SecondaryModelSettings async config writes', () => {
  it('keeps a rapid check-then-uncheck of a model unchecked after queued writes settle', async () => {
    const { requests } = mountQueued({ models: { 'kimi/k2': '' } });
    await openDropdown();
    menuOption('Kimi Highspeed').click();
    await nextTick();
    menuOption('Kimi Highspeed').click();
    await nextTick();

    expect(requests).toHaveLength(1);
    requests[0]!.respond();
    await nextTick();
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1]!.patch?.models).toEqual({ 'kimi/k2': '', 'kimi/highspeed': null });
    expect(menuOption('Kimi Highspeed').getAttribute('aria-selected')).toBe('false');

    requests[1]!.respond();
    await nextTick();
    expect(updates.at(-1)).toEqual({ models: { 'kimi/k2': '' } });
    expect(menuOption('Kimi Highspeed').getAttribute('aria-selected')).toBe('false');
  });

  it('clears a cross-provider model selected and unselected before the first write is acknowledged', async () => {
    const { requests } = mountQueued({ models: { 'kimi/k2': '' } });
    await openDropdown();
    menuOption('Plain Model').click();
    await nextTick();
    menuOption('Plain Model').click();
    await nextTick();

    expect(requests).toHaveLength(1);
    requests[0]!.respond();
    await nextTick();
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1]!.patch?.models).toEqual({ 'kimi/k2': '', 'acme/plain': null });

    requests[1]!.respond();
    await nextTick();
    expect(updates.at(-1)).toEqual({ models: { 'kimi/k2': '' } });
    expect(menuOption('Plain Model').getAttribute('aria-selected')).toBe('false');
  });

  it('ignores an earlier write acknowledgement while a newer selection is still saving', async () => {
    const { requests } = mountQueued({ models: { 'kimi/k2': '' } });
    await openDropdown();
    menuOption('Kimi Highspeed').click();
    await nextTick();
    menuOption('Plain Model').click();
    await nextTick();
    trigger().click();
    await nextTick();

    requests[0]!.respond();
    await nextTick();
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(modelRow('Plain Model')).toBeDefined();

    requests[1]!.respond();
    await nextTick();
    expect(updates.at(-1)).toEqual({
      models: { 'kimi/k2': '', 'kimi/highspeed': '', 'acme/plain': '' },
    });
    expect(modelRow('Plain Model')).toBeDefined();
  });

  it('clears lastEmitted when the server echoes config with different key order so later external reloads sync', async () => {
    const { config } = mount({ followMain: true, models: { 'kimi/k2': '' } }, (_patch, _apply) => {
      config.value = {
        models: { 'kimi/k2': '', 'kimi/highspeed': '' },
        followMain: true,
      };
    });

    await openDropdown();
    menuOption('Kimi Highspeed').click();
    await nextTick();
    trigger().click();
    await nextTick();

    config.value = { models: { 'acme/plain': '外部更新' } };
    await nextTick();
    expect(trigger().textContent?.trim()).toBe('已选 1 个模型');
    expect(modelRow('Plain Model').textContent).toContain('外部更新');
  });
});
