// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { useConfirmDialog } from '../../../src/renderer/client/composables';
import { hostsStore } from '../../../src/renderer/client/stores';
import type { AppCloudSecondaryModel, AppConfig, SecondaryModelConfigPatch } from '../../../src/renderer/core/api';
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
  cloudDefault?: AppCloudSecondaryModel | null,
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
        cloudDefault,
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
  return host.querySelector<HTMLButtonElement>('.sm-picker__trigger')!;
}

async function openDropdown(): Promise<void> {
  trigger().click();
  await nextTick();
}

function menuOption(label: string, index = 0): HTMLButtonElement {
  const menu = document.body.querySelector('.sm-picker__menu');
  if (!menu) throw new Error('Dropdown menu is not open');
  const matches = [...menu.querySelectorAll<HTMLButtonElement>('button')].filter(
    (element) => element.textContent?.trim() === label,
  );
  const match = matches[index];
  if (!match) throw new Error(`Missing menu option ${label} at ${index}`);
  return match;
}

function pointerEvent(type: string, x = 0, y = 0, bubbles = true): Event {
  return new MouseEvent(type, { clientX: x, clientY: y, bubbles });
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

describe('SecondaryModelSettings', () => {
  it('defaults to following the current session and allows unchecking follow first before picking a model', async () => {
    vi.useFakeTimers();
    try {
      mount(undefined);
      expect(trigger().textContent).toContain('跟随当前会话');
      expect(host.textContent).toContain('子智能体使用与当前会话相同的模型');
      expect(host.querySelector('.sm-model-list')).toBeNull();
      expect(host.querySelector('.sm-scope-hint')).toBeNull();

      await openDropdown();
      const followOption = menuOption('跟随当前会话');
      expect(followOption.disabled).toBe(false);
      followOption.click();
      await nextTick();

      expect(updates).toHaveLength(0);
      expect(trigger().textContent?.trim()).toBe('请选择至少一项');
      expect(host.querySelector('.sm-picker')?.classList.contains('is-placeholder')).toBe(true);
      expect(host.textContent).toContain('请至少选择一个候选模型');

      trigger().click();
      await nextTick();
      expect(document.body.querySelector('.sm-picker__menu')).not.toBeNull();
      expect(host.querySelector('.sm-picker')?.classList.contains('is-flashing')).toBe(true);

      menuOption('Kimi K2').click();
      await nextTick();
      expect(host.querySelector('.sm-picker')?.classList.contains('is-flashing')).toBe(false);
      expect(updates.at(-1)).toEqual({ models: { 'kimi/k2': '' } });
      expect(trigger().textContent?.trim()).toBe('Kimi K2');

      trigger().click();
      await nextTick();
      expect(document.body.querySelector('.sm-picker__menu')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('discards an empty dropdown state without saving on Escape, tab switch, or unmount', async () => {
    vi.useFakeTimers();
    try {
      mount({
        rule: '复杂任务用 K2',
        models: { 'kimi/k2': { description: '擅长推理', effort: 'max' } },
      });
      await openDropdown();
      menuOption('Kimi K2').click();
      await nextTick();

      expect(updates).toHaveLength(0);
      expect(trigger().textContent?.trim()).toBe('请选择至少一项');
      expect(menuOption('跟随当前会话').getAttribute('aria-selected')).toBe('false');

      document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      document.body.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(10);
      await nextTick();
      expect(document.body.querySelector('.sm-picker__menu')).not.toBeNull();
      expect(host.querySelector('.sm-picker')?.classList.contains('is-flashing')).toBe(true);

      trigger().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await nextTick();
      expect(document.body.querySelector('.sm-picker__menu')).toBeNull();
      expect(updates).toHaveLength(0);
      expect(trigger().textContent?.trim()).toBe('Kimi K2');
      expect(modelRow('Kimi K2').textContent).toContain('擅长推理');
      expect(
        modelRow('Kimi K2').querySelector('button[aria-label="Kimi K2 思考强度"]')?.textContent,
      ).toContain('Max');

      await openDropdown();
      menuOption('Kimi K2').click();
      await nextTick();
      expect(trigger().textContent?.trim()).toBe('请选择至少一项');

      host.style.display = 'none';
      await nextTick();
      await vi.advanceTimersByTimeAsync(10);
      await nextTick();
      expect(document.body.querySelector('.sm-picker__menu')).toBeNull();
      expect(host.querySelector('.sm-picker')?.classList.contains('is-flashing')).toBe(false);
      expect(updates).toHaveLength(0);

      host.style.display = '';
      await nextTick();
      expect(trigger().textContent?.trim()).toBe('Kimi K2');
      expect(modelRow('Kimi K2').textContent).toContain('擅长推理');

      await openDropdown();
      menuOption('Kimi K2').click();
      await nextTick();
      expect(trigger().textContent?.trim()).toBe('请选择至少一项');
      app!.unmount();
      app = null;
      expect(updates).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('notes that subagent settings only apply locally when SSH hosts are configured', () => {
    hostsStore().byId = { devbox: { id: 'devbox', host: 'dev.example.test', name: 'Build box', status: 'ready' } };
    mount(undefined);
    expect(host.querySelector('.sm-scope-hint')?.textContent?.trim()).toBe('子智能体设置仅对本机项目生效');
  });

  it('shows a read-only cloud default hint only when a cloud default is active', () => {
    mount(undefined, undefined, {
      version: 1,
      models: { 'kimi/highspeed': { description: 'fast' } },
      followMain: true,
    });
    const hint = host.querySelector('[data-testid="secondary-model-cloud-hint"]');
    expect(hint?.textContent?.trim()).toBe(
      '当前使用云端默认：跟随当前会话 · Kimi Highspeed。修改下方设置将保存为你的本地配置。',
    );

    mount(undefined, undefined, null);
    expect(host.querySelector('[data-testid="secondary-model-cloud-hint"]')).toBeNull();
  });

  it('supports mixed follow-main + concrete models, listing them in group order whatever the check order, and unchecking follow', async () => {
    mount(undefined);
    await openDropdown();
    menuOption('Kimi K2').click();
    await nextTick();

    expect(updates.at(-1)).toEqual({ followMain: true, models: { 'kimi/k2': '' } });
    expect(trigger().textContent?.trim()).toBe('已选 2 个');
    expect(host.textContent).toContain('主智能体根据模型描述与选择规则，为每个子智能体挑选模型');

    menuOption('Kimi Highspeed').click();
    await nextTick();
    expect(trigger().textContent?.trim()).toBe('已选 3 个');
    const names = [...host.querySelectorAll('.sm-model-row .sm-name')].map((el) => el.textContent?.trim());
    expect(names).toEqual(['跟随当前会话', 'Kimi Highspeed', 'Kimi K2']);

    trigger().click();
    await nextTick();
    host.querySelector<HTMLButtonElement>('.sm-model-row button[aria-label="移除"]')!.click();
    await nextTick();
    expect(updates.at(-1)).toEqual({ models: { 'kimi/highspeed': '', 'kimi/k2': '' } });
    expect(trigger().textContent?.trim()).toBe('已选 2 个');
  });

  it('pins a bare follow row and keeps the rule editable with one concrete model', async () => {
    mount({ followMain: true, rule: '复杂推理用 K2', models: { 'kimi/k2': '擅长推理' } });
    expect(trigger().textContent?.trim()).toBe('已选 2 个');
    const names = [...host.querySelectorAll('.sm-model-row .sm-name')].map((el) => el.textContent?.trim());
    expect(names).toEqual(['跟随当前会话', 'Kimi K2']);
    expect(modelRow('跟随当前会话').querySelector('.sm-provider')).toBeNull();
    expect(modelRow('跟随当前会话').querySelector('.sm-second')).toBeNull();
    expect(modelRow('跟随当前会话').querySelector('.sm-follow-hint')?.textContent?.trim()).toBe(
      '沿用当前模型与实时思考强度',
    );
    expect(modelRow('Kimi K2').textContent).toContain('擅长推理');
    expect(host.querySelectorAll('.settings-group')).toHaveLength(1);
    expect(host.querySelector('.settings-group > .sm-candidates-row')).not.toBeNull();
    expect(host.querySelector('.settings-group > .sm-model-list-wrap')).not.toBeNull();
    expect(host.querySelector('.settings-group > .sm-rule-row.has-body')).not.toBeNull();
    expect(host.querySelector('.sm-rule-body')?.textContent).toContain('复杂推理用 K2');
    expect(maybeButtonWithText('编辑')).toBeDefined();

    modelRow('跟随当前会话').querySelector<HTMLButtonElement>('button[aria-label="移除"]')!.click();
    await nextTick();
    expect(updates.at(-1)).toEqual({ rule: '复杂推理用 K2', models: { 'kimi/k2': '擅长推理' } });
    expect(trigger().textContent?.trim()).toBe('Kimi K2');
    const remaining = [...host.querySelectorAll('.sm-model-row .sm-name')].map((el) =>
      el.textContent?.trim(),
    );
    expect(remaining).toEqual(['Kimi K2']);
  });

  it('maps a single model to concrete-only, shows static effort for single-effort models, and clears default effort on save', async () => {
    mount({ models: { 'kimi/highspeed': '' } });
    expect(trigger().textContent).toContain('Kimi Highspeed');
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

  it('allows replacing the sole model in the dropdown without auto-checking follow, while removing the last row falls back to follow-only', async () => {
    mount({ models: { 'kimi/k2': '' } });
    await openDropdown();
    menuOption('Kimi K2').click();
    await nextTick();
    expect(useConfirmDialog().current.value).toBeNull();
    expect(updates).toHaveLength(0);
    expect(document.body.querySelector('.sm-picker__menu')).not.toBeNull();
    expect(trigger().textContent?.trim()).toBe('请选择至少一项');
    expect(menuOption('跟随当前会话').getAttribute('aria-selected')).toBe('false');

    menuOption('Kimi Highspeed').click();
    await nextTick();
    expect(updates.at(-1)).toEqual({ models: { 'kimi/highspeed': '' } });
    expect(trigger().textContent?.trim()).toBe('Kimi Highspeed');

    updates = [];
    mount({
      rule: '复杂任务用 K2',
      models: { 'kimi/k2': '推理' },
    });
    modelRow('Kimi K2').querySelector<HTMLButtonElement>('button[aria-label="移除"]')!.click();
    await nextTick();
    expect(useConfirmDialog().current.value).toBeNull();
    expect(updates.at(-1)).toEqual({ followMain: true, rule: '复杂任务用 K2' });
    expect(trigger().textContent?.trim()).toBe('跟随当前会话');
    expect(host.querySelector('.sm-rule-body')?.textContent).toContain('复杂任务用 K2');
  });

  it('keeps the saved rule when removing the last extra model or provider while follow is enabled', async () => {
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
    menuOption('全部模型 随模型列表自动更新', 0).click();
    await nextTick();
    expect(useConfirmDialog().current.value).toBeNull();
    expect(updates.at(-1)).toEqual({ followMain: true, rule: '保留规则' });
    expect(host.querySelector('.sm-rule-body')?.textContent).toContain('保留规则');
  });

  it('removes a described pick, or one with an open description draft, without confirmation', async () => {
    mount({ models: { 'kimi/k2': '擅长推理', 'kimi/highspeed': '' } });
    await openDropdown();
    menuOption('Kimi K2').click();
    await nextTick();
    expect(useConfirmDialog().current.value).toBeNull();
    expect(document.body.querySelector('.sm-picker__menu')).not.toBeNull();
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
    expect(host.querySelector('.sm-rule-row .sm-rule-trigger')).toBeNull();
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

  it('collapses long rules by default and toggles expand / collapse only when clamped', async () => {
    mount({ rule: 'short', models: { 'kimi/k2': '', 'kimi/highspeed': '' } });
    await nextTick();
    expect(maybeButtonWithText('展开全部')).toBeUndefined();

    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(160);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(80);
    const longRule = Array.from({ length: 8 }, (_, i) => `规则 ${i + 1}`).join('\n');
    mount({ rule: longRule, models: { 'kimi/k2': '', 'kimi/highspeed': '' } });
    await nextTick();

    buttonWithText('展开全部').click();
    await nextTick();
    expect(host.querySelector('.sm-rule-saved-text')!.classList.contains('is-expanded')).toBe(true);
    buttonWithText('收起').click();
    await nextTick();
    expect(host.querySelector('.sm-rule-saved-text')!.classList.contains('is-expanded')).toBe(false);
  });

  it('selects all provider models, converts them to individual picks without confirmation in the dropdown or after confirmation from the list, and removes a described provider group without confirmation', async () => {
    mount({ models: { 'acme/plain': '备用模型' } });
    await openDropdown();
    menuOption('全部模型 随模型列表自动更新', 0).click();
    await nextTick();

    expect(updates.at(-1)).toEqual({
      providers: ['managed:kimi-code'],
      models: { 'acme/plain': '备用模型' },
    });
    expect(modelRow('Kimi Highspeed').querySelector('.sm-provider-badge')).toBeNull();
    expect(modelRow('Plain Model').querySelector('.sm-provider-badge')).toBeNull();

    menuOption('Kimi Highspeed').click();
    await nextTick();
    expect(useConfirmDialog().current.value).toBeNull();
    expect(updates.at(-1)).toEqual({
      models: { 'acme/plain': '备用模型', 'kimi/k2': '' },
    });
    expect(menuOption('全部模型 随模型列表自动更新', 0).getAttribute('aria-selected')).toBe('false');
    expect(menuOption('全部模型 随模型列表自动更新', 0).querySelector('.ui-check')?.classList.contains('is-on')).toBe(true);

    menuOption('全部模型 随模型列表自动更新', 0).click();
    await nextTick();
    trigger().click();
    await nextTick();
    await editDescription('Kimi K2', '推理任务');

    const countBeforeCancel = updates.length;
    modelRow('Kimi Highspeed').querySelector<HTMLButtonElement>('button[aria-label="移除"]')!.click();
    await nextTick();
    expect(useConfirmDialog().current.value?.title).toBe('取消「Kimi 订阅」的全部模型？');
    expect(useConfirmDialog().current.value?.message).toBe(
      '移除 Kimi Highspeed 后，该供应商之后新增的模型不会再自动加入。',
    );
    buttonWithText('取消', document.body).click();
    await nextTick();
    expect(updates).toHaveLength(countBeforeCancel);

    modelRow('Kimi Highspeed').querySelector<HTMLButtonElement>('button[aria-label="移除"]')!.click();
    await nextTick();
    const confirmModal = document.body.querySelector<HTMLElement>('[role="alertdialog"], [role="dialog"]')!;
    buttonWithText('移除', confirmModal).click();
    await nextTick();
    await nextTick();
    expect(updates.at(-1)).toEqual({
      models: { 'acme/plain': '备用模型', 'kimi/k2': '推理任务' },
    });

    await openDropdown();
    menuOption('全部模型 随模型列表自动更新', 0).click();
    await nextTick();
    trigger().click();
    await nextTick();
    await editDescription('Kimi Highspeed', '快速任务');

    await openDropdown();
    menuOption('全部模型 随模型列表自动更新', 0).click();
    await nextTick();
    expect(useConfirmDialog().current.value).toBeNull();
    expect(updates.at(-1)).toEqual({ models: { 'acme/plain': '备用模型' } });
  });

  it('drops the provider when the only model of an All models group is removed', async () => {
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

  it('keeps picked and provider rows in group order across description and effort edits and after reopening', async () => {
    const rowNames = () =>
      [...host.querySelectorAll('.sm-model-row .sm-name')].map((el) => el.textContent?.trim());
    mount({ models: { 'acme/plain': '备用', 'kimi/k2': '' } });
    expect(rowNames()).toEqual(['Kimi K2', 'Plain Model']);

    await openDropdown();
    menuOption('全部模型 随模型列表自动更新', 0).click();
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

  it('flags a selected empty provider without follow-main as an error state and lets the user uncheck it', async () => {
    const { groups } = mount({ providers: ['acme'] });
    groups.value = [groups.value[0]!, { provider: 'acme', options: [] }];
    await nextTick();

    expect(trigger().textContent?.trim()).toBe('acme（暂无可用模型）');
    expect(host.querySelector('.sm-picker')?.classList.contains('has-error')).toBe(true);
    expect(host.querySelector('[role="alert"]')?.textContent?.trim()).toBe(
      '请添加模型，或勾选「跟随当前会话」',
    );

    await openDropdown();
    const emptyAll = menuOption('全部模型 随模型列表自动更新', 1);
    emptyAll.click();
    await nextTick();
    expect(updates).toHaveLength(0);
    expect(trigger().textContent?.trim()).toBe('请选择至少一项');
    expect(host.querySelector('.sm-picker')?.classList.contains('has-error')).toBe(false);

    menuOption('跟随当前会话').click();
    await nextTick();
    expect(updates.at(-1)).toBeNull();
    expect(trigger().textContent?.trim()).toBe('跟随当前会话');

    const { groups: followEmptyGroups } = mount({ followMain: true, providers: ['acme'] });
    followEmptyGroups.value = [followEmptyGroups.value[0]!, { provider: 'acme', options: [] }];
    await nextTick();
    expect(trigger().textContent?.trim()).toBe('跟随当前会话 · acme（暂无可用模型）');
    expect(host.querySelector('.sm-picker')?.classList.contains('has-error')).toBe(false);
  });

  it('lists a selected provider that is no longer configured so the user can uncheck it', async () => {
    mount({ followMain: true, providers: ['gone'] });
    expect(trigger().textContent?.trim()).toBe('跟随当前会话 · gone（暂无可用模型）');

    await openDropdown();
    const goneAll = menuOption('全部模型 随模型列表自动更新', 2);
    expect(goneAll.getAttribute('aria-selected')).toBe('true');
    expect(goneAll.disabled).toBe(false);
    goneAll.click();
    await nextTick();

    expect(updates.at(-1)).toBeNull();
    expect(trigger().textContent?.trim()).toBe('跟随当前会话');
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

  it('keeps the current dropdown selection when a provider appears dynamically', async () => {
    const { groups } = mount(undefined);
    await openDropdown();

    groups.value = [
      ...groups.value,
      { provider: 'beta', options: [{ id: 'beta/x', label: 'Beta X' }] },
    ];
    await nextTick();

    expect(updates).toHaveLength(0);
    expect(trigger().textContent).toContain('跟随当前会话');
    expect(host.querySelector('.sm-model-list')).toBeNull();
    expect(menuOption('跟随当前会话').disabled).toBe(false);
    expect(menuOption('Beta X').getAttribute('aria-selected')).toBe('false');

    menuOption('跟随当前会话').click();
    await nextTick();
    expect(trigger().textContent?.trim()).toBe('请选择至少一项');

    groups.value = [
      ...groups.value,
      { provider: 'gamma', options: [{ id: 'gamma/y', label: 'Gamma Y' }] },
    ];
    await nextTick();
    expect(updates).toHaveLength(0);
    expect(trigger().textContent?.trim()).toBe('请选择至少一项');
    expect(menuOption('跟随当前会话').getAttribute('aria-selected')).toBe('false');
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

  it('clears a provider selected and unselected before the first write is acknowledged', async () => {
    const { requests } = mountQueued({ models: { 'kimi/k2': '' } });
    await openDropdown();
    menuOption('全部模型 随模型列表自动更新', 1).click();
    await nextTick();
    menuOption('全部模型 随模型列表自动更新', 1).click();
    await nextTick();

    expect(requests).toHaveLength(1);
    requests[0]!.respond();
    await nextTick();
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1]!.patch?.providers).toBeNull();

    requests[1]!.respond();
    await nextTick();
    expect(updates.at(-1)).toEqual({ models: { 'kimi/k2': '' } });
    expect(menuOption('全部模型 随模型列表自动更新', 1).getAttribute('aria-selected')).toBe('false');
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
    expect(trigger().textContent?.trim()).toBe('Plain Model');
    expect(modelRow('Plain Model').textContent).toContain('外部更新');
  });
});
