// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { useConfirmDialog } from '@moonshot-ai/app-client/composables';
import { hostsStore } from '@moonshot-ai/app-client/stores';
import type { AppConfig, SecondaryModelConfigPatch } from '@moonshot-ai/app-core/api';
import SecondaryModelSettings from '../src/settings/SecondaryModelSettings.vue';
import ConfirmDialogHost from '../src/dialogs/ConfirmDialogHost.vue';

let app: App | null = null;
let host: HTMLDivElement;
let updates: Array<AppConfig['secondaryModel']>;
let settingsInstance: InstanceType<typeof SecondaryModelSettings> | null = null;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  updates = [];
  settingsInstance = null;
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
  settingsInstance = null;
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
        ref: (el) => {
          settingsInstance = el as InstanceType<typeof SecondaryModelSettings> | null;
        },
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
  it('defaults to following the current session with a locked follow checkbox and no rule card', async () => {
    mount(undefined);
    expect(trigger().textContent).toContain('跟随当前会话');
    expect(host.textContent).toContain('子智能体使用与当前会话相同的模型');
    expect(host.querySelector('.sm-model-list')).toBeNull();
    expect(host.querySelector('.sm-rule-card')).toBeNull();
    expect(host.querySelector('.sm-scope-hint')).toBeNull();

    await openDropdown();
    expect(menuOption('跟随当前会话').disabled).toBe(true);
  });

  it('notes that subagent settings only apply locally when SSH hosts are configured', () => {
    hostsStore().byId = { devbox: { id: 'devbox', host: 'dev.example.test', name: 'Build box', status: 'ready' } };
    mount(undefined);
    expect(host.querySelector('.sm-scope-hint')?.textContent?.trim()).toBe('子智能体设置仅对本机项目生效');
  });

  it('supports mixed follow-main + concrete models in check order and unchecking follow', async () => {
    mount(undefined);
    await openDropdown();
    menuOption('Kimi Highspeed').click();
    await nextTick();

    expect(updates.at(-1)).toEqual({ followMain: true, models: { 'kimi/highspeed': '' } });
    expect(trigger().textContent?.trim()).toBe('已选 2 个');
    expect(host.textContent).toContain('主智能体根据模型描述与选择规则，为每个子智能体挑选模型');

    menuOption('Kimi K2').click();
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
    expect(host.querySelector('.sm-rule-card')?.textContent).toContain('复杂推理用 K2');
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
    mount({ defaultModel: 'kimi/highspeed' });
    expect(trigger().textContent).toContain('Kimi Highspeed');
    expect(host.textContent).toContain('子智能体固定使用 Kimi Highspeed');
    expect(host.querySelector('.sm-rule-card')).toBeNull();

    mount({
      defaultModel: 'kimi/k2',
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
      defaultModel: 'kimi/k2',
      models: { 'kimi/k2': { description: '擅长推理', effort: 'max' }, 'kimi/highspeed': '快速检索' },
    });
    modelRow('Kimi K2').querySelector<HTMLButtonElement>('button[aria-label="编辑描述"]')!.click();
    await nextTick();

    const editingRow = modelRow('Kimi K2');
    expect(editingRow.querySelector('.sm-line1 .sm-controls')).toBeNull();
    expect(maybeButtonWithText('取消', editingRow)).toBeDefined();
    expect(maybeButtonWithText('保存', editingRow)).toBeDefined();
    const textarea = editingRow.querySelector<HTMLTextAreaElement>('textarea')!;
    expect(document.activeElement).toBe(textarea);
    textarea.value = '改成代码评审';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    expect(updates).toHaveLength(0);

    buttonWithText('取消', editingRow).click();
    await nextTick();
    expect(updates).toHaveLength(0);
    expect(modelRow('Kimi K2').textContent).toContain('擅长推理');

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

  it('confirms before clearing the last candidate when metadata exists (reopening the dropdown on cancel), and resets directly when clean', async () => {
    mount({ defaultModel: 'kimi/k2' });
    await openDropdown();
    menuOption('Kimi K2').click();
    await nextTick();
    expect(useConfirmDialog().current.value).toBeNull();
    expect(updates.at(-1)).toBeNull();
    expect(document.body.querySelector('.sm-picker__menu')).not.toBeNull();
    expect(menuOption('跟随当前会话').disabled).toBe(true);

    updates = [];
    mount({
      defaultModel: 'kimi/k2',
      rule: '复杂任务用 K2',
      models: { 'kimi/k2': '推理' },
    });
    await openDropdown();
    menuOption('Kimi K2').click();
    await vi.waitFor(() => {
      expect(useConfirmDialog().current.value).toMatchObject({
        title: '切回仅跟随当前会话？',
        confirmLabel: '清除并跟随',
        variant: 'danger',
      });
    });
    expect(document.body.querySelector('.sm-picker__menu')).toBeNull();
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain(
      '将清除已选模型、模型描述与模型选择规则。',
    );

    useConfirmDialog().settle(false);
    await vi.waitFor(() => {
      expect(document.body.querySelector('.sm-picker__menu')).not.toBeNull();
    });
    expect(updates).toHaveLength(0);
    expect(modelRow('Kimi K2').textContent).toContain('推理');
    expect(menuOption('Kimi K2').getAttribute('aria-selected')).toBe('true');
    trigger().click();
    await nextTick();

    modelRow('Kimi K2').querySelector<HTMLButtonElement>('button[aria-label="移除"]')!.click();
    await vi.waitFor(() => {
      expect(useConfirmDialog().current.value).not.toBeNull();
    });
    useConfirmDialog().settle(true);
    await vi.waitFor(() => {
      expect(updates.at(-1)).toBeNull();
    });
    expect(trigger().textContent?.trim()).toBe('跟随当前会话');
  });

  it('keeps the saved rule without a switch-to-follow prompt when removing the last extra model while follow is enabled', async () => {
    mount({ followMain: true, rule: '复杂推理用 K2', models: { 'kimi/k2': '' } });
    modelRow('Kimi K2').querySelector<HTMLButtonElement>('button[aria-label="移除"]')!.click();
    await nextTick();
    expect(useConfirmDialog().current.value).toBeNull();
    expect(updates.at(-1)).toEqual({ followMain: true, rule: '复杂推理用 K2' });
    expect(host.querySelector('.sm-rule-card')?.textContent).toContain('复杂推理用 K2');

    await openDropdown();
    menuOption('Kimi Highspeed').click();
    await nextTick();
    expect(updates.at(-1)).toEqual({
      followMain: true,
      rule: '复杂推理用 K2',
      models: { 'kimi/highspeed': '' },
    });

    mount({ followMain: true, rule: '复杂推理用 K2', models: { 'kimi/k2': '擅长推理' } });
    modelRow('Kimi K2').querySelector<HTMLButtonElement>('button[aria-label="移除"]')!.click();
    await vi.waitFor(() => {
      expect(useConfirmDialog().current.value?.title).toBe('移除 Kimi K2？');
    });
    useConfirmDialog().settle(true);
    await vi.waitFor(() => {
      expect(updates.at(-1)).toEqual({ followMain: true, rule: '复杂推理用 K2' });
    });
    expect(host.querySelector('.sm-rule-card')?.textContent).toContain('复杂推理用 K2');

    mount({ followMain: true, rule: '保留规则', providers: ['managed:kimi-code'] });
    await openDropdown();
    menuOption('全部模型', 0).click();
    await nextTick();
    expect(useConfirmDialog().current.value).toBeNull();
    expect(updates.at(-1)).toEqual({ followMain: true, rule: '保留规则' });
    expect(host.querySelector('.sm-rule-card')?.textContent).toContain('保留规则');
  });

  it('confirms removing a described individual pick or its unsaved draft, but not an effort-only pick', async () => {
    mount({ models: { 'kimi/k2': '擅长推理', 'kimi/highspeed': { effort: 'low' } } });
    modelRow('Kimi Highspeed').querySelector<HTMLButtonElement>('button[aria-label="移除"]')!.click();
    await nextTick();
    expect(useConfirmDialog().current.value).toBeNull();
    expect(updates.at(-1)).toEqual({ models: { 'kimi/k2': '擅长推理' } });

    updates = [];
    mount({ models: { 'kimi/k2': '擅长推理', 'kimi/highspeed': '' } });
    await openDropdown();
    menuOption('Kimi K2').click();
    await vi.waitFor(() => {
      expect(useConfirmDialog().current.value).toMatchObject({
        title: '移除 Kimi K2？',
        message: '将同时清除该模型的描述。',
        confirmLabel: '移除',
        variant: 'danger',
      });
    });
    expect(document.body.querySelector('.sm-picker__menu')).toBeNull();

    useConfirmDialog().settle(false);
    await vi.waitFor(() => {
      expect(menuOption('Kimi K2').getAttribute('aria-selected')).toBe('true');
    });
    expect(updates).toHaveLength(0);

    menuOption('Kimi K2').click();
    await vi.waitFor(() => expect(useConfirmDialog().current.value).not.toBeNull());
    useConfirmDialog().settle(true);
    await vi.waitFor(() => {
      expect(updates.at(-1)).toEqual({ models: { 'kimi/highspeed': '' } });
    });

    updates = [];
    mount({ models: { 'kimi/k2': '', 'kimi/highspeed': '' } });
    modelRow('Kimi K2').querySelector<HTMLElement>('.sm-second')!.click();
    await nextTick();
    const draftTa = modelRow('Kimi K2').querySelector<HTMLTextAreaElement>('textarea')!;
    draftTa.value = '尚未保存的草稿';
    draftTa.dispatchEvent(new Event('input', { bubbles: true }));

    await openDropdown();
    menuOption('Kimi K2').click();
    await vi.waitFor(() => {
      expect(useConfirmDialog().current.value?.title).toBe('移除 Kimi K2？');
    });
    useConfirmDialog().settle(true);
    await vi.waitFor(() => {
      expect(updates.at(-1)).toEqual({ models: { 'kimi/highspeed': '' } });
    });
  });

  it('supports click-to-edit and Cmd/Ctrl+Enter on the rule editor, saves pending description draft, and preserves unsaved rule draft when dropping to one candidate', async () => {
    mount({ followMain: true, models: { 'kimi/highspeed': '' } });

    modelRow('Kimi Highspeed').querySelector<HTMLElement>('.sm-second')!.click();
    await nextTick();
    const descTa = modelRow('Kimi Highspeed').querySelector<HTMLTextAreaElement>('textarea')!;
    descTa.value = '适合检索';
    descTa.dispatchEvent(new Event('input', { bubbles: true }));

    buttonWithText('添加').click();
    await nextTick();
    expect(updates.at(-1)).toEqual({ followMain: true, models: { 'kimi/highspeed': '适合检索' } });

    const ruleTa = host.querySelector<HTMLTextAreaElement>('textarea.sm-rule-ta')!;
    ruleTa.value = '  常规编码用 Highspeed，复杂推理用主模型  ';
    ruleTa.dispatchEvent(new Event('input', { bubbles: true }));
    ruleTa.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }));
    await nextTick();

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
    escRuleTa.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    expect(host.querySelector('textarea.sm-rule-ta')).toBeNull();
    expect(host.querySelector('.sm-rule-saved-text')?.textContent?.trim()).toBe('失焦保存的新规则');

    host.querySelector<HTMLElement>('.sm-rule-saved-text')!.click();
    await nextTick();
    const editRuleTa = host.querySelector<HTMLTextAreaElement>('textarea.sm-rule-ta')!;
    expect(editRuleTa.value).toBe('失焦保存的新规则');
    editRuleTa.value = '正在编写尚未点保存的新规则';
    editRuleTa.dispatchEvent(new Event('input', { bubbles: true }));

    modelRow('跟随当前会话').querySelector<HTMLButtonElement>('button[aria-label="移除"]')!.click();
    await nextTick();
    expect(updates.at(-1)).toEqual({
      rule: '正在编写尚未点保存的新规则',
      models: { 'kimi/highspeed': '适合检索' },
    });
    expect(host.querySelector('.sm-rule-card')?.textContent).toContain('正在编写尚未点保存的新规则');
    expect(maybeButtonWithText('清除')).toBeDefined();
  });

  it('guards unsaved rule draft via confirmDiscard', async () => {
    mount({ models: { 'kimi/k2': '', 'kimi/highspeed': '' } });
    expect(await settingsInstance!.confirmDiscard()).toBe(true);

    buttonWithText('添加').click();
    await nextTick();
    const ruleTa = host.querySelector<HTMLTextAreaElement>('textarea.sm-rule-ta')!;
    ruleTa.value = '未保存草稿';
    ruleTa.dispatchEvent(new Event('input', { bubbles: true }));

    const pending = settingsInstance!.confirmDiscard();
    await vi.waitFor(() => {
      expect(useConfirmDialog().current.value?.title).toBe('放弃未保存的修改？');
    });
    useConfirmDialog().settle(false);
    expect(await pending).toBe(false);
    expect(host.querySelector('textarea.sm-rule-ta')).not.toBeNull();

    const pendingAccept = settingsInstance!.confirmDiscard();
    await vi.waitFor(() => expect(useConfirmDialog().current.value).not.toBeNull());
    useConfirmDialog().settle(true);
    expect(await pendingAccept).toBe(true);
    expect(host.querySelector('textarea.sm-rule-ta')).toBeNull();
  });

  it('confirms before clearing a retained rule from the muted card when only one candidate remains', async () => {
    mount({ rule: '旧规则', models: { 'kimi/highspeed': '' } });
    expect(host.textContent).toContain('仅选择 1 个模型时，无需设置模型选择规则');
    expect(maybeButtonWithText('编辑')).toBeUndefined();

    buttonWithText('清除').click();
    await vi.waitFor(() => {
      expect(useConfirmDialog().current.value).toMatchObject({
        title: '清除模型选择规则？',
        confirmLabel: '清除',
        variant: 'danger',
      });
    });
    useConfirmDialog().settle(false);
    await nextTick();
    expect(updates).toHaveLength(0);
    expect(host.querySelector('.sm-rule-card')?.textContent).toContain('旧规则');

    buttonWithText('清除').click();
    await vi.waitFor(() => expect(useConfirmDialog().current.value).not.toBeNull());
    useConfirmDialog().settle(true);
    await vi.waitFor(() => {
      expect(updates.at(-1)).toEqual({ models: { 'kimi/highspeed': '' } });
    });
    expect(host.querySelector('.sm-rule-card')).toBeNull();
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

  it('selects all provider models with badge, confirms unsubscribing on single uncheck, and confirms unchecking a described provider group', async () => {
    mount({ models: { 'acme/plain': '备用模型' } });
    await openDropdown();
    menuOption('全部模型', 0).click();
    await nextTick();

    expect(updates.at(-1)).toEqual({
      providers: ['managed:kimi-code'],
      models: { 'acme/plain': '备用模型' },
    });
    expect(modelRow('Kimi Highspeed').querySelector('.sm-provider-badge')?.textContent?.trim()).toBe('全部模型');
    expect(modelRow('Plain Model').querySelector('.sm-provider-badge')).toBeNull();

    menuOption('Kimi Highspeed').click();
    await vi.waitFor(() => {
      expect(useConfirmDialog().current.value).toMatchObject({
        title: '取消「Kimi 订阅」的全部模型？',
        message: '移除 Kimi Highspeed 后，该供应商其余 1 个模型会改为单独选中，之后新增的模型不会再自动加入。',
        confirmLabel: '移除',
        variant: 'danger',
      });
    });
    expect(document.body.querySelector('.sm-picker__menu')).toBeNull();

    useConfirmDialog().settle(false);
    await vi.waitFor(() => {
      expect(menuOption('全部模型', 0).getAttribute('aria-selected')).toBe('true');
    });
    expect(updates.at(-1)).toEqual({
      providers: ['managed:kimi-code'],
      models: { 'acme/plain': '备用模型' },
    });

    menuOption('Kimi Highspeed').click();
    await vi.waitFor(() => expect(useConfirmDialog().current.value).not.toBeNull());
    useConfirmDialog().settle(true);
    await vi.waitFor(() => {
      expect(updates.at(-1)).toEqual({
        models: { 'acme/plain': '备用模型', 'kimi/k2': '' },
      });
    });
    await openDropdown();
    expect(menuOption('全部模型', 0).getAttribute('aria-selected')).toBe('false');
    expect(menuOption('全部模型', 0).querySelector('.ui-check')?.classList.contains('is-on')).toBe(true);

    menuOption('全部模型', 0).click();
    await nextTick();
    trigger().click();
    await nextTick();
    await editDescription('Kimi Highspeed', '快速任务');

    modelRow('Kimi Highspeed').querySelector<HTMLButtonElement>('button[aria-label="移除"]')!.click();
    await vi.waitFor(() => {
      expect(useConfirmDialog().current.value).toMatchObject({
        title: '取消「Kimi 订阅」的全部模型？',
        message: '移除 Kimi Highspeed 后，该供应商其余 1 个模型会改为单独选中，之后新增的模型不会再自动加入，且会清除 Kimi Highspeed 的描述。',
      });
    });
    useConfirmDialog().settle(false);
    await nextTick();

    await openDropdown();
    menuOption('全部模型', 0).click();
    await vi.waitFor(() => {
      expect(useConfirmDialog().current.value?.title).toBe('移除「Kimi 订阅」的全部模型？');
    });
    useConfirmDialog().settle(true);
    await vi.waitFor(() => {
      expect(updates.at(-1)).toEqual({ models: { 'acme/plain': '备用模型' } });
    });
  });

  it('delegates single-model provider removal to the group toggle without mentioning zero remaining models', async () => {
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
    await vi.waitFor(() => {
      expect(useConfirmDialog().current.value).toMatchObject({
        title: '移除「Kimi 订阅」的全部模型？',
        message: '将同时清除这些模型的描述。',
      });
    });
    useConfirmDialog().settle(true);
    await vi.waitFor(() => {
      expect(updates.at(-1)).toEqual({ models: { 'acme/plain': '' } });
    });
  });

  it('keeps provider rows in group order after annotating one and reopening, with explicit picks first', async () => {
    const rowNames = () =>
      [...host.querySelectorAll('.sm-model-row .sm-name')].map((el) => el.textContent?.trim());
    mount({ models: { 'acme/plain': '备用', 'kimi/k2': '' } });
    await openDropdown();
    menuOption('全部模型', 0).click();
    await nextTick();
    expect(rowNames()).toEqual(['Plain Model', 'Kimi Highspeed', 'Kimi K2']);

    trigger().click();
    await nextTick();
    await editDescription('Kimi K2', '复杂推理');
    expect(rowNames()).toEqual(['Plain Model', 'Kimi Highspeed', 'Kimi K2']);

    mount(updates.at(-1));
    expect(rowNames()).toEqual(['Plain Model', 'Kimi Highspeed', 'Kimi K2']);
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
    const emptyAll = menuOption('全部模型', 1);
    expect(emptyAll.disabled).toBe(false);
    emptyAll.click();
    await nextTick();
    expect(updates.at(-1)).toBeNull();
    expect(trigger().textContent?.trim()).toBe('跟随当前会话');
    expect(host.querySelector('.sm-picker')?.classList.contains('has-error')).toBe(false);

    const { groups: followEmptyGroups } = mount({ followMain: true, providers: ['acme'] });
    followEmptyGroups.value = [followEmptyGroups.value[0]!, { provider: 'acme', options: [] }];
    await nextTick();
    expect(trigger().textContent?.trim()).toBe('跟随当前会话 · acme（暂无可用模型）');
    expect(host.querySelector('.sm-picker')?.classList.contains('has-error')).toBe(false);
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

  it('only enables the hover tooltip when the description is actually truncated', async () => {
    vi.useFakeTimers();
    try {
      mount({ defaultModel: 'kimi/k2', models: { 'kimi/k2': '一段很长的描述' } });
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
    menuOption('全部模型', 1).click();
    await nextTick();
    menuOption('全部模型', 1).click();
    await nextTick();

    expect(requests).toHaveLength(1);
    requests[0]!.respond();
    await nextTick();
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1]!.patch?.providers).toBeNull();

    requests[1]!.respond();
    await nextTick();
    expect(updates.at(-1)).toEqual({ models: { 'kimi/k2': '' } });
    expect(menuOption('全部模型', 1).getAttribute('aria-selected')).toBe('false');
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
});
