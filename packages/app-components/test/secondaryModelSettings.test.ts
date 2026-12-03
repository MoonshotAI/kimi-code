// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { useConfirmDialog } from '@moonshot-ai/app-client/composables';
import type { AppConfig } from '@moonshot-ai/app-core/api';
import SecondaryModelSettings from '../src/settings/SecondaryModelSettings.vue';
import ConfirmDialogHost from '../src/dialogs/ConfirmDialogHost.vue';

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
  app?.unmount();
  app = null;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

function mount(
  initialConfig?: AppConfig['secondaryModel'],
  defaultModel = 'kimi/k2',
) {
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
      options: [{ id: 'acme/plain', label: 'Plain Model' }],
    },
  ]);
  app = createApp({
    render: () => [
      h(SecondaryModelSettings, {
        config: config.value,
        defaultModel,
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
        },
        onUpdate: (value: AppConfig['secondaryModel']) => {
          updates.push(value);
          config.value = value;
        },
      }),
      h(ConfirmDialogHost),
    ],
  });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.mount(host);
  return { config, groups };
}

function buttonWithText(label: string, root: ParentNode = host): HTMLButtonElement {
  const match = [...root.querySelectorAll<HTMLButtonElement>('button')].find(
    (element) => element.textContent?.trim() === label,
  );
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
  const match = [...host.querySelectorAll<HTMLElement>('.sm-model-row')].find((row) =>
    row.querySelector('.sm-name')?.textContent?.trim() === label,
  );
  if (!match) throw new Error(`Missing model row ${label}`);
  return match;
}

describe('SecondaryModelSettings PRD states', () => {
  it('defaults to follow-main only with a locked follow checkbox and muted rule card', async () => {
    mount(undefined);
    expect(trigger().textContent).toContain('跟随主模型');
    expect(host.textContent).toContain('子智能体使用与主会话相同的模型');
    expect(host.querySelector('.sm-model-list')).toBeNull();
    expect(host.textContent).toContain('选择多个模型后，可按任务类型指定子智能体使用的模型');
    expect(maybeButtonWithText('添加')).toBeUndefined();

    await openDropdown();
    expect(menuOption('跟随主模型').disabled).toBe(true);
  });

  it('supports mixed follow-main + concrete models in check order and unchecking follow', async () => {
    mount(undefined);
    await openDropdown();
    menuOption('Kimi Highspeed').click();
    await nextTick();

    expect(updates.at(-1)).toEqual({ followMain: true, models: { 'kimi/highspeed': '' } });
    expect(trigger().textContent).toContain('跟随主模型 +1');
    expect(host.textContent).toContain('主 Agent 结合模型描述与选择规则在已选模型中选择');

    const followRow = host.querySelector<HTMLElement>('.sm-model-row')!;
    expect(followRow.textContent).toContain('跟随主模型');
    expect(followRow.textContent).toContain('当前：Kimi K2');
    expect(followRow.textContent).toContain('跟随主会话');
    expect(followRow.textContent).toContain('模型与思考强度随主会话自动切换');

    menuOption('Kimi K2').click();
    await nextTick();
    expect(trigger().textContent).toContain('跟随主模型 +2');
    const names = [...host.querySelectorAll('.sm-model-row .sm-name')].map((el) => el.textContent?.trim());
    expect(names).toEqual(['跟随主模型', 'Kimi Highspeed', 'Kimi K2']);

    trigger().click();
    await nextTick();
    host.querySelector<HTMLButtonElement>('.sm-model-row button[aria-label="移除"]')!.click();
    await nextTick();
    expect(updates.at(-1)).toEqual({
      models: { 'kimi/highspeed': '', 'kimi/k2': '' },
    });
    expect(trigger().textContent).toContain('已选 2 个模型');
  });

  it('maps an existing single model to concrete-only with effective effort and muted rule card', () => {
    mount({ defaultModel: 'kimi/highspeed' });
    expect(trigger().textContent).toContain('Kimi Highspeed');
    expect(host.textContent).toContain('所有子智能体固定使用 Kimi Highspeed，主 Agent 不可改选');
    expect(host.textContent).toContain('仅选择 1 个模型时，无需设置模型选择规则');
    expect(maybeButtonWithText('添加')).toBeUndefined();

    const effortTrigger = modelRow('Kimi Highspeed').querySelector<HTMLButtonElement>(
      'button[aria-label="Kimi Highspeed 思考强度"]',
    )!;
    expect(effortTrigger.textContent).toContain('High');
  });

  it('shows concrete default effort without a model-default option, and marks non-thinking models', async () => {
    mount({ defaultModel: 'kimi/k2', models: { 'kimi/k2': '', 'acme/plain': '' } });
    const k2Row = modelRow('Kimi K2');
    const effortTrigger = k2Row.querySelector<HTMLButtonElement>(
      'button[aria-label="Kimi K2 思考强度"]',
    )!;
    expect(effortTrigger.textContent).toContain('High');

    effortTrigger.click();
    await nextTick();
    const optionLabels = [...document.body.querySelectorAll('[role="option"]')].map((el) => el.textContent?.trim());
    expect(optionLabels).toEqual(['Low', 'High', 'Max']);
    expect(optionLabels).not.toContain('模型默认');

    const plainRow = modelRow('Plain Model');
    expect(plainRow.textContent).toContain('不支持思考');
    expect(plainRow.querySelector('button[aria-label="Plain Model 思考强度"]')).toBeNull();
  });

  it('saves effort changes immediately per model and clears effort when reset back to the model default', async () => {
    mount({ models: { 'kimi/k2': 'strong' } });
    modelRow('Kimi K2')
      .querySelector<HTMLButtonElement>('button[aria-label="Kimi K2 思考强度"]')!
      .click();
    await nextTick();
    [...document.body.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      .find((el) => el.textContent?.trim() === 'Max')!
      .click();
    await nextTick();

    expect(updates.at(-1)).toEqual({
      models: { 'kimi/k2': { description: 'strong', effort: 'max' } },
    });

    modelRow('Kimi K2')
      .querySelector<HTMLButtonElement>('button[aria-label="Kimi K2 思考强度"]')!
      .click();
    await nextTick();
    [...document.body.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      .find((el) => el.textContent?.trim() === 'High')!
      .click();
    await nextTick();

    expect(updates.at(-1)).toEqual({
      models: { 'kimi/k2': 'strong' },
    });
  });
});

describe('SecondaryModelSettings description editing', () => {
  it('switches between display and edit states with explicit save and cancel', async () => {
    const scrollIntoView = vi.mocked(Element.prototype.scrollIntoView);
    scrollIntoView.mockClear();
    mount({ models: { 'kimi/k2': '擅长推理' } });
    const row = modelRow('Kimi K2');
    expect(row.textContent).toContain('擅长推理');

    row.querySelector<HTMLButtonElement>('button[aria-label="编辑描述"]')!.click();
    await nextTick();

    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    expect(modelRow('Kimi K2').querySelector('button[aria-label="Kimi K2 思考强度"]')).toBeNull();
    expect(modelRow('Kimi K2').querySelector('button[aria-label="编辑描述"]')).toBeNull();
    expect(modelRow('Kimi K2').querySelector('button[aria-label="移除"]')).toBeNull();
    expect(modelRow('Kimi K2').querySelector('.sm-second')).toBeNull();

    const textarea = modelRow('Kimi K2').querySelector<HTMLTextAreaElement>('textarea')!;
    expect(textarea.placeholder).toBe('说明这个模型擅长什么、什么任务选它');
    expect(textarea.value).toBe('擅长推理');
    expect(document.activeElement).toBe(textarea);

    textarea.value = '改成代码评审';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    expect(updates).toHaveLength(0);

    buttonWithText('取消', modelRow('Kimi K2')).click();
    await nextTick();
    expect(updates).toHaveLength(0);
    expect(modelRow('Kimi K2').textContent).toContain('擅长推理');

    modelRow('Kimi K2').querySelector<HTMLElement>('.sm-second')!.click();
    await nextTick();
    const textarea2 = modelRow('Kimi K2').querySelector<HTMLTextAreaElement>('textarea')!;
    textarea2.value = '  改成代码评审  ';
    textarea2.dispatchEvent(new Event('input', { bubbles: true }));
    buttonWithText('保存', modelRow('Kimi K2')).click();
    await nextTick();

    expect(updates.at(-1)).toEqual({
      models: { 'kimi/k2': '改成代码评审' },
    });
  });

  it('shows 添加描述… when empty and clears the description when saved empty', async () => {
    mount({ models: { 'kimi/k2': { description: '旧描述', effort: 'max' } } });
    modelRow('Kimi K2').querySelector<HTMLElement>('.sm-second')!.click();
    await nextTick();
    const textarea = modelRow('Kimi K2').querySelector<HTMLTextAreaElement>('textarea')!;
    textarea.value = '   ';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    buttonWithText('保存', modelRow('Kimi K2')).click();
    await nextTick();

    expect(updates.at(-1)).toEqual({
      models: { 'kimi/k2': { effort: 'max' } },
    });
    expect(modelRow('Kimi K2').textContent).toContain('添加描述…');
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

describe('SecondaryModelSettings removal and confirmation', () => {
  it('returns to follow-main without confirmation when the last model has no metadata', async () => {
    mount({ defaultModel: 'kimi/k2' });
    modelRow('Kimi K2').querySelector<HTMLButtonElement>('button[aria-label="移除"]')!.click();
    await nextTick();

    expect(useConfirmDialog().current.value).toBeNull();
    expect(updates.at(-1)).toBeNull();
    expect(trigger().textContent).toContain('跟随主模型');
  });

  it('prompts before clearing the last model when descriptions or rule exist, honoring cancel and confirm', async () => {
    mount({
      defaultModel: 'kimi/k2',
      rule: '复杂任务用 K2',
      models: { 'kimi/k2': '推理' },
    });
    modelRow('Kimi K2').querySelector<HTMLButtonElement>('button[aria-label="移除"]')!.click();
    await vi.waitFor(() => {
      expect(useConfirmDialog().current.value).not.toBeNull();
    });
    expect(useConfirmDialog().current.value).toMatchObject({
      title: '切回仅跟随主模型？',
      message: '将清除已选模型、模型描述与模型选择规则。',
      confirmLabel: '清除并跟随',
      cancelLabel: '取消',
      variant: 'primary',
    });

    useConfirmDialog().settle(false);
    await nextTick();
    expect(updates).toHaveLength(0);
    expect(modelRow('Kimi K2').textContent).toContain('推理');

    modelRow('Kimi K2').querySelector<HTMLButtonElement>('button[aria-label="移除"]')!.click();
    await vi.waitFor(() => {
      expect(useConfirmDialog().current.value).not.toBeNull();
    });
    useConfirmDialog().settle(true);
    await vi.waitFor(() => {
      expect(trigger().textContent).toContain('跟随主模型');
    });

    expect(updates.at(-1)).toBeNull();
    expect(host.textContent).toContain('子智能体使用与主会话相同的模型');
  });

  it('closes the dropdown before prompting when unchecking the last concrete model', async () => {
    mount({ defaultModel: 'kimi/k2', models: { 'kimi/k2': '推理' } });
    await openDropdown();
    menuOption('Kimi K2').click();
    await vi.waitFor(() => {
      expect(useConfirmDialog().current.value).not.toBeNull();
    });
    expect(document.body.querySelector('.sm-picker__menu')).toBeNull();
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain(
      '将清除已选模型、模型描述与模型选择规则。',
    );

    useConfirmDialog().settle(false);
    await nextTick();
    expect(updates).toHaveLength(0);
    expect(document.body.querySelector('.sm-picker__menu')).toBeNull();

    await openDropdown();
    menuOption('Kimi K2').click();
    await vi.waitFor(() => {
      expect(useConfirmDialog().current.value).not.toBeNull();
    });
    expect(document.body.querySelector('.sm-picker__menu')).toBeNull();
    useConfirmDialog().settle(true);
    await vi.waitFor(() => {
      expect(updates.at(-1)).toBeNull();
    });
    expect(document.body.querySelector('.sm-picker__menu')).toBeNull();
  });

  it('keeps the dropdown open when unchecking the last concrete model without metadata', async () => {
    mount({ defaultModel: 'kimi/k2' });
    await openDropdown();
    menuOption('Kimi K2').click();
    await nextTick();

    expect(useConfirmDialog().current.value).toBeNull();
    expect(updates.at(-1)).toBeNull();
    expect(document.body.querySelector('.sm-picker__menu')).not.toBeNull();
    expect(menuOption('跟随主模型').disabled).toBe(true);
  });
});

describe('SecondaryModelSettings selection rule card', () => {
  it('walks add -> save -> edit -> clear save -> empty states', async () => {
    mount({ models: { 'kimi/k2': '', 'kimi/highspeed': '' } });
    expect(host.textContent).toContain('按任务类型指定子智能体使用的模型');

    buttonWithText('添加').click();
    await nextTick();
    const textarea = host.querySelector<HTMLTextAreaElement>('textarea.sm-rule-ta')!;
    expect(textarea.placeholder).toBe('例如：常规编码优先用低成本模型，复杂推理或交叉评审时用高阶模型');
    expect(document.activeElement).toBe(textarea);

    textarea.value = '  常规编码用 Highspeed，复杂推理用 K2  ';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    expect(updates).toHaveLength(0);

    buttonWithText('保存').click();
    await nextTick();
    expect(updates.at(-1)).toEqual({
      rule: '常规编码用 Highspeed，复杂推理用 K2',
      models: { 'kimi/k2': '', 'kimi/highspeed': '' },
    });
    expect(host.textContent).toContain('常规编码用 Highspeed，复杂推理用 K2');

    buttonWithText('编辑').click();
    await nextTick();
    const editTextarea = host.querySelector<HTMLTextAreaElement>('textarea.sm-rule-ta')!;
    expect(editTextarea.value).toBe('常规编码用 Highspeed，复杂推理用 K2');
    editTextarea.value = '';
    editTextarea.dispatchEvent(new Event('input', { bubbles: true }));
    buttonWithText('保存').click();
    await nextTick();

    expect(updates.at(-1)).toEqual({
      models: { 'kimi/k2': '', 'kimi/highspeed': '' },
    });
    expect(maybeButtonWithText('添加')).toBeDefined();
  });

  it('allows setting a rule with follow-main + 1 concrete model and retains the rule when dropping to 1 candidate', async () => {
    mount({
      followMain: true,
      rule: '常规编码用 Highspeed，复杂推理用主模型',
      models: { 'kimi/highspeed': '' },
    });
    expect(host.textContent).toContain('常规编码用 Highspeed，复杂推理用主模型');
    expect(maybeButtonWithText('编辑')).toBeDefined();

    host.querySelector<HTMLButtonElement>('.sm-model-row button[aria-label="移除"]')!.click();
    await nextTick();
    expect(updates.at(-1)).toEqual({
      rule: '常规编码用 Highspeed，复杂推理用主模型',
      models: { 'kimi/highspeed': '' },
    });
    expect(host.textContent).toContain('仅选择 1 个模型时，无需设置模型选择规则');
    expect(maybeButtonWithText('编辑')).toBeUndefined();

    await openDropdown();
    menuOption('跟随主模型').click();
    await nextTick();
    expect(maybeButtonWithText('编辑')).toBeDefined();
    expect(host.textContent).toContain('常规编码用 Highspeed，复杂推理用主模型');
  });

  it('keeps the rule card editable when follow-main is combined with a single model matching defaultModel', async () => {
    mount(
      {
        followMain: true,
        models: { 'kimi/k2': '' },
      },
      'kimi/k2',
    );
    expect(trigger().textContent).toContain('跟随主模型 +1');
    expect(host.textContent).toContain('主 Agent 结合模型描述与选择规则在已选模型中选择');
    expect(host.textContent).not.toContain('仅选择 1 个模型时，无需设置模型选择规则');
    expect(maybeButtonWithText('添加')).toBeDefined();

    buttonWithText('添加').click();
    await nextTick();
    const textarea = host.querySelector<HTMLTextAreaElement>('textarea.sm-rule-ta')!;
    textarea.value = '主会话切到其他模型时，复杂推理仍可用 K2';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    buttonWithText('保存').click();
    await nextTick();

    expect(updates.at(-1)).toEqual({
      followMain: true,
      rule: '主会话切到其他模型时，复杂推理仍可用 K2',
      models: { 'kimi/k2': '' },
    });
  });

  it('collapses long rules by default and toggles expand / collapse only when clamped', async () => {
    mount({
      defaultModel: 'kimi/k2',
      rule: 'short',
      models: { 'kimi/k2': '', 'kimi/highspeed': '' },
    });
    await nextTick();
    expect(maybeButtonWithText('展开全部')).toBeUndefined();
    app!.unmount();
    document.body.innerHTML = '';
    host = document.createElement('div');
    document.body.append(host);

    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(160);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(80);
    const longRule = Array.from({ length: 8 }, (_, i) => `规则 ${i + 1}`).join('\n');
    mount({
      defaultModel: 'kimi/k2',
      rule: longRule,
      models: { 'kimi/k2': '', 'kimi/highspeed': '' },
    });
    await nextTick();

    buttonWithText('展开全部').click();
    await nextTick();
    expect(host.querySelector('.sm-rule-saved-text')!.classList.contains('is-expanded')).toBe(true);
    buttonWithText('收起').click();
    await nextTick();
    expect(host.querySelector('.sm-rule-saved-text')!.classList.contains('is-expanded')).toBe(false);
  });
});

describe('SecondaryModelSettings config preservation', () => {
  it('drops legacy default_model when editing descriptions', async () => {
    mount({
      defaultModel: 'kimi/highspeed',
      models: { 'kimi/highspeed': '快速检索', 'kimi/k2': '复杂推理' },
    });
    modelRow('Kimi K2').querySelector<HTMLElement>('.sm-second')!.click();
    await nextTick();
    const textarea = modelRow('Kimi K2').querySelector<HTMLTextAreaElement>('textarea')!;
    textarea.value = '深度调试';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    buttonWithText('保存', modelRow('Kimi K2')).click();
    await nextTick();

    expect(updates.at(-1)).toEqual({
      models: { 'kimi/highspeed': '快速检索', 'kimi/k2': '深度调试' },
    });
  });

  it('scopes settings-common.css instead of importing it globally in script', () => {
    const source = readFileSync(
      resolve(__dirname, '../src/settings/SecondaryModelSettings.vue'),
      'utf8',
    );
    expect(source).not.toMatch(/import\s+['"]\.\/settings-common\.css['"]/);
    expect(source).toContain('<style scoped src="./settings-common.css"></style>');
  });

  it('lets wheel scrolling chain from the model list to the settings dialog', () => {
    const source = readFileSync(
      resolve(__dirname, '../src/settings/SecondaryModelSettings.vue'),
      'utf8',
    );
    const listRule = /\.sm-model-list \{([^}]*)\}/.exec(source)?.[1] ?? '';
    expect(listRule).toContain('overscroll-behavior: auto;');
    expect(listRule).not.toContain('overscroll-behavior: contain;');
  });
});

describe('SecondaryModelSettings provider all-models', () => {
  it('selects all provider models without snapshotting them, locks removal, and removes the whole group on uncheck', async () => {
    mount({
      followMain: true,
      models: { 'acme/plain': '备用模型' },
    });
    await openDropdown();
    menuOption('全部模型', 0).click();
    await nextTick();

    expect(updates.at(-1)).toEqual({
      followMain: true,
      providers: ['managed:kimi-code'],
      models: { 'acme/plain': '备用模型' },
    });
    expect(trigger().textContent).toContain('跟随主模型 +3');
    expect(menuOption('Kimi Highspeed').disabled).toBe(true);
    expect(menuOption('Kimi K2').disabled).toBe(true);

    const highspeedRow = modelRow('Kimi Highspeed');
    const highspeedRemove = highspeedRow.querySelector<HTMLButtonElement>('button[aria-label="移除"]')!;
    expect(highspeedRemove.getAttribute('aria-disabled')).toBe('true');
    expect(highspeedRemove.classList.contains('is-unavailable')).toBe(true);
    expect(modelRow('Kimi K2').querySelector('button[aria-label="移除"]')?.getAttribute('aria-disabled')).toBe('true');
    expect(modelRow('Plain Model').querySelector('button[aria-label="移除"]')?.getAttribute('aria-disabled')).toBe(
      'false',
    );

    const beforeClickCount = updates.length;
    highspeedRemove.click();
    await nextTick();
    expect(updates).toHaveLength(beforeClickCount);

    trigger().click();
    await nextTick();
    highspeedRow.querySelector<HTMLElement>('.sm-second')!.click();
    await nextTick();
    const textarea = highspeedRow.querySelector<HTMLTextAreaElement>('textarea')!;
    textarea.value = '快速任务';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    buttonWithText('保存', highspeedRow).click();
    await nextTick();

    expect(updates.at(-1)).toEqual({
      followMain: true,
      providers: ['managed:kimi-code'],
      models: { 'acme/plain': '备用模型', 'kimi/highspeed': '快速任务' },
    });

    await openDropdown();
    menuOption('全部模型', 0).click();
    await vi.waitFor(() => {
      expect(useConfirmDialog().current.value?.title).toBe('移除「Kimi 订阅」的全部模型？');
    });
    expect(document.body.querySelector('.sm-picker__menu')).toBeNull();
    useConfirmDialog().settle(false);
    await nextTick();
    expect(updates.at(-1)).toEqual({
      followMain: true,
      providers: ['managed:kimi-code'],
      models: { 'acme/plain': '备用模型', 'kimi/highspeed': '快速任务' },
    });

    await openDropdown();
    menuOption('全部模型', 0).click();
    await vi.waitFor(() => {
      expect(useConfirmDialog().current.value).not.toBeNull();
    });
    expect(document.body.querySelector('.sm-picker__menu')).toBeNull();
    useConfirmDialog().settle(true);
    await vi.waitFor(() => {
      expect(updates.at(-1)).toEqual({
        followMain: true,
        models: { 'acme/plain': '备用模型' },
      });
    });
    await openDropdown();
    expect(menuOption('Kimi Highspeed').disabled).toBe(false);
    expect(menuOption('Kimi Highspeed').getAttribute('aria-selected')).toBe('false');
    expect(host.querySelectorAll('.sm-model-row .sm-name')).toHaveLength(2);
    expect(Array.from(host.querySelectorAll('.sm-model-row .sm-name'), (el) => el.textContent)).not.toContain(
      'Kimi Highspeed',
    );
  });

  it('removes a provider group without confirmation when none of its models have descriptions', async () => {
    mount({
      followMain: true,
      providers: ['managed:kimi-code'],
      models: { 'acme/plain': '备用模型' },
    });
    await openDropdown();
    menuOption('全部模型', 0).click();
    await nextTick();

    expect(useConfirmDialog().current.value).toBeNull();
    expect(updates.at(-1)).toEqual({
      followMain: true,
      models: { 'acme/plain': '备用模型' },
    });
  });

  it('drops legacy default_model when selecting all models of a provider', async () => {
    mount({
      defaultModel: 'kimi/k2',
      models: { 'kimi/k2': '' },
    });
    await openDropdown();
    menuOption('全部模型', 1).click();
    await nextTick();

    expect(updates.at(-1)).toEqual({
      providers: ['acme'],
      models: { 'kimi/k2': '' },
    });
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
    expect(modelRow('Kimi New').querySelector('button[aria-label="移除"]')?.getAttribute('aria-disabled')).toBe('true');
    expect(updates).toHaveLength(0);
  });

  it('explains why removal is locked when hovering the disabled remove button', async () => {
    vi.useFakeTimers();
    try {
      mount({ followMain: true, providers: ['managed:kimi-code'] });
      await nextTick();
      document.dispatchEvent(pointerEvent('pointermove', 0, 0));
      document.dispatchEvent(pointerEvent('pointermove', 10, 10));

      const removeBtn = modelRow('Kimi Highspeed').querySelector<HTMLButtonElement>('button[aria-label="移除"]')!;
      removeBtn.dispatchEvent(pointerEvent('pointermove', 24, 24));
      await vi.advanceTimersByTimeAsync(300);

      expect(document.body.querySelector('[role="tooltip"]')?.textContent).toContain(
        '已勾选该供应商的「全部模型」，取消后可单独移除',
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('allows unchecking follow-main when providers are selected', async () => {
    mount({ followMain: true, providers: ['acme'] });
    await openDropdown();
    expect(menuOption('跟随主模型').disabled).toBe(false);
    menuOption('跟随主模型').click();
    await nextTick();

    expect(updates.at(-1)).toEqual({ providers: ['acme'] });
    expect(trigger().textContent).toContain('Plain Model');
  });
});

describe('SecondaryModelSettings provider all-models confirmation', () => {
  it('prompts before clearing the last provider selection when a selection rule exists', async () => {
    mount({ providers: ['acme'], rule: 'Cost first' });
    await openDropdown();
    menuOption('全部模型', 1).click();
    await vi.waitFor(() => {
      expect(useConfirmDialog().current.value).not.toBeNull();
    });
    expect(document.body.querySelector('.sm-picker__menu')).toBeNull();
    expect(updates).toHaveLength(0);

    useConfirmDialog().settle(false);
    await nextTick();
    expect(updates).toHaveLength(0);
    await openDropdown();
    expect(menuOption('全部模型', 1).getAttribute('aria-selected')).toBe('true');

    menuOption('全部模型', 1).click();
    await vi.waitFor(() => {
      expect(useConfirmDialog().current.value).not.toBeNull();
    });
    useConfirmDialog().settle(true);
    await vi.waitFor(() => {
      expect(updates.at(-1)).toBeNull();
    });
  });

  it('prompts before clearing the last provider selection when a model in that group has a description', async () => {
    mount({
      followMain: true,
      providers: ['managed:kimi-code'],
      models: { 'kimi/highspeed': '快速任务' },
    });
    await openDropdown();
    menuOption('全部模型', 0).click();
    await vi.waitFor(() => {
      expect(useConfirmDialog().current.value).not.toBeNull();
    });

    useConfirmDialog().settle(true);
    await vi.waitFor(() => {
      expect(updates.at(-1)).toBeNull();
    });
  });
});
