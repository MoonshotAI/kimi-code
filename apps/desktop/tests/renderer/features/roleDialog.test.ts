// @vitest-environment jsdom
import { createApp, h, nextTick, ref, unref, type Component, type Ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { useConfirmDialog } from '../../../src/renderer/client/composables';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client';
import { authStore, modelsStore } from '../../../src/renderer/client/stores';
import { createFakeKimiWebApi, defaultProjectRolesFixture } from '../../../src/renderer/client/testing';
import type { AppModel, AppProjectRole, AppProjectToolServer, ManagedQuotaResult } from '../../../src/renderer/core/api';
import IconColorButton from '../../../src/renderer/features/projects/IconColorButton.vue';
import RoleDialog from '../../../src/renderer/features/projects/RoleDialog.vue';
import RoleRow from '../../../src/renderer/features/projects/RoleRow.vue';
import { ROLE_COLORS, ROLE_ICON_IDS, suggestRoleLook } from '../../../src/renderer/features/projects/roleIcons';

const cleanups: Array<() => void> = [];

function mount(component: Component, props: () => Record<string, unknown>, locale: 'en' | 'zh' = 'en') {
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp({ render: () => h(component, props()) });
  app.use(createKimiI18n({ locale }));
  app.mount(host);
  cleanups.push(() => {
    app.unmount();
    host.remove();
  });
  return host;
}

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
});

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
  vi.unstubAllGlobals();
});

function mountPicker(locale: 'en' | 'zh' = 'en') {
  const icon = ref('x-eye');
  const color = ref('violet');
  const host = mount(
    IconColorButton,
    () => ({
      icon: icon.value,
      color: color.value,
      'onUpdate:icon': (v: string) => (icon.value = v),
      'onUpdate:color': (v: string) => (color.value = v),
    }),
    locale,
  );
  return { host, icon, color, button: host.querySelector<HTMLButtonElement>('.icb-button')! };
}

describe('icon and colour picker', () => {
  it('offers every colour and icon, focuses the chosen icon, and applies a choice at once', async () => {
    const { icon, color, button } = mountPicker();
    button.click();
    await vi.waitFor(() => expect(document.activeElement?.getAttribute('data-icon')).toBe('x-eye'));
    expect(document.querySelectorAll('[data-color]')).toHaveLength(ROLE_COLORS.length);
    expect(document.querySelectorAll('[data-icon]')).toHaveLength(ROLE_ICON_IDS.length);

    document.querySelector<HTMLElement>('[data-color="green"]')!.click();
    document.querySelector<HTMLElement>('[data-icon="server"]')!.click();
    await nextTick();
    expect([icon.value, color.value]).toEqual(['server', 'green']);
    expect(document.querySelector('.icb-picker')).not.toBeNull();
    expect(document.querySelector('[data-icon="server"]')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('closes on Escape without passing it on, and returns focus to the button', async () => {
    const { button } = mountPicker();
    button.click();
    await vi.waitFor(() => expect(document.activeElement?.getAttribute('data-icon')).toBe('x-eye'));
    let passedOn = false;
    const listen = () => (passedOn = true);
    document.addEventListener('keydown', listen);
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document.removeEventListener('keydown', listen);
    await nextTick();
    await vi.waitFor(() => expect(document.querySelector('.icb-picker')).toBeNull());
    expect(document.activeElement).toBe(button);
    expect(passedOn).toBe(false);
  });

  it('opens on top of the page, and closes on a click outside or when another menu opens', async () => {
    const { host, button } = mountPicker();
    button.click();
    await nextTick();
    await nextTick();
    const picker = document.querySelector<HTMLElement>('.icb-picker')!;
    expect(host.contains(picker)).toBe(false);
    expect(picker.classList).toContain('ui-menu-floating');
    picker.querySelector<HTMLElement>('[data-color="green"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await nextTick();
    expect(document.querySelector('.icb-picker')).not.toBeNull();
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await nextTick();
    await vi.waitFor(() => expect(document.querySelector('.icb-picker')).toBeNull());
  });

  it('names every icon and colour in both languages', async () => {
    for (const locale of ['en', 'zh'] as const) {
      const { button } = mountPicker(locale);
      button.click();
      await vi.waitFor(() => expect(document.querySelectorAll('.icp')).toHaveLength(1));
      const labels = [...document.querySelectorAll('.icp button')].map((b) => b.getAttribute('aria-label') ?? '');
      expect(labels).toHaveLength(ROLE_COLORS.length + ROLE_ICON_IDS.length);
      expect(labels.filter((l) => l === '' || l.includes('projectDetails'))).toEqual([]);
      button.click();
      await vi.waitFor(() => expect(document.querySelector('.icp')).toBeNull());
    }
  });

  it('suggests a look no other role has', () => {
    expect(suggestRoleLook([])).toEqual({ icon: 'thinking', color: 'teal' });
    expect(suggestRoleLook([{ icon: 'thinking', color: 'teal' }, { icon: 'x-code', color: 'blue' }])).toEqual({
      icon: 'terminal',
      color: 'red',
    });
  });
});

const MODELS: AppModel[] = [
  { id: 'kimi-code/k2.5', provider: 'managed:kimi-code', model: 'k2.5', displayName: 'Kimi K2.5', maxContextSize: 1, capabilities: ['always_thinking'], supportEfforts: ['low', 'medium', 'high'], defaultEffort: 'high' },
  { id: 'anthropic/opus', provider: 'anthropic', model: 'opus', displayName: 'Opus', maxContextSize: 1, capabilities: ['thinking'], supportEfforts: ['low', 'medium', 'high', 'max'], defaultEffort: 'medium' },
  { id: 'deepseek/flash', provider: 'deepseek', model: 'flash', displayName: 'Flash', maxContextSize: 1, capabilities: [] },
  { id: 'deepseek/pro', provider: 'deepseek', model: 'pro', displayName: 'Pro', maxContextSize: 1, capabilities: ['thinking'] },
];

function mountDialog(given?: AppProjectRole | Ref<AppProjectRole>, extra: Record<string, unknown> = {}) {
  const events: unknown[][] = [];
  mount(RoleDialog, () => ({
    open: true,
    ...extra,
    role: unref(given),
    roles: defaultProjectRolesFixture(),
    models: MODELS,
    onSave: (input: unknown) => events.push(['save', input]),
    onDelete: () => events.push(['delete']),
    onClose: () => events.push(['close']),
  }));
  const dialog = document.querySelector<HTMLElement>('.ui-dialog')!;
  const button = (name: string) =>
    [...dialog.querySelectorAll('button')].find((b) => b.textContent?.trim() === name) as HTMLButtonElement;
  const field = <T extends HTMLElement>(name: string) => dialog.querySelector<T>(`[aria-label="${name}"]`)!;
  const type = async (name: string, value: string) => {
    const input = field<HTMLInputElement>(name);
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await nextTick();
  };
  const part = async (id: string) => {
    dialog.querySelector<HTMLElement>(`[data-part="${id}"]`)!.click();
    await nextTick();
    await nextTick();
  };
  const saved = () => events.find(([name]) => name === 'save')?.[1];
  return { events, dialog, button, field, type, part, saved };
}

const roleWith = (overrides: Partial<AppProjectRole>): AppProjectRole => ({ ...defaultProjectRolesFixture()[1]!, model: undefined, thinking: undefined, models: [], ...overrides });
const words = (element: Element | null | undefined): string => (element?.textContent ?? '').replaceAll(/\s+/g, ' ').trim();
const pointer = (target: EventTarget, type: string, clientX: number, clientY: number) =>
  target.dispatchEvent(Object.assign(new MouseEvent(type, { clientX, clientY, button: 0, bubbles: true, cancelable: true }), { pointerId: 1, isPrimary: true, pointerType: 'mouse' }));
const press = async (element: Element, key: string) => {
  element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  await nextTick();
  await nextTick();
};

describe('role dialog', () => {
  it('waits for a name, and saves a new role with an unused look and the project defaults', async () => {
    const { events, button, type, field } = mountDialog();
    await vi.waitFor(() => expect(document.activeElement).toBe(field('Name')));
    expect(button('Save').disabled).toBe(true);
    expect(button('Delete template')).toBeUndefined();
    await type('Name', '   ');
    expect(button('Save').disabled).toBe(true);
    await type('Name', ' Designer ');
    await type('When to use it', 'For screens.');
    button('Save').click();
    const taken = defaultProjectRolesFixture();
    expect(events).toEqual([
      ['save', { name: 'Designer', ...suggestRoleLook(taken), whenToUse: 'For screens.', models: [], prompt: '' }],
    ]);
  });

  it('opens an existing role with everything it has', async () => {
    const role = defaultProjectRolesFixture()[1]!;
    const { events, button, field, dialog } = mountDialog(role);
    expect(dialog.textContent).toContain('Edit template');
    expect(field<HTMLInputElement>('Name').value).toBe(role.name);
    expect(field<HTMLTextAreaElement>('Instructions').value).toBe(role.prompt);
    button('Delete template').click();
    expect(events).toEqual([['delete']]);
  });

  it('sends only what was changed, and closes when nothing was', () => {
    const role = defaultProjectRolesFixture()[1]!;
    const { events, button } = mountDialog(role);
    button('Save').click();
    expect(events).toEqual([['close']]);
  });

  it('shows both versions of a field that was also changed elsewhere, and waits for a choice', async () => {
    const start = defaultProjectRolesFixture()[1]!;
    const role = ref<AppProjectRole>(start);
    const remote = vi.fn(async () => {
      role.value = { ...start, prompt: 'theirs', whenToUse: 'newer' };
    });
    const { events, button, field, dialog, type } = mountDialog(role, { refresh: remote });
    await type('Instructions', 'mine');
    await type('Name', 'Critic');
    button('Save').click();
    await vi.waitFor(() => expect(dialog.querySelector('.conflict-text')?.textContent?.trim()).toBe('theirs'));
    expect(field<HTMLTextAreaElement>('Instructions').value).toBe('mine');
    expect(field<HTMLTextAreaElement>('When to use it').value).toBe('newer');
    expect(button('Save').disabled).toBe(true);
    expect(events).toEqual([]);

    button('Keep mine').click();
    await nextTick();
    expect(dialog.querySelector('.conflict')).toBeNull();
    button('Save').click();
    await vi.waitFor(() => expect(events).toEqual([['save', { name: 'Critic', prompt: 'mine' }]]));
  });

  it('takes the other version when that is chosen', async () => {
    const start = defaultProjectRolesFixture()[1]!;
    const role = ref<AppProjectRole>(start);
    const { events, button, field, type } = mountDialog(role);
    await type('Instructions', 'mine');
    await type('Name', 'Critic');
    role.value = { ...start, prompt: 'theirs' };
    await nextTick();
    button('Use this version').click();
    await nextTick();
    expect(field<HTMLTextAreaElement>('Instructions').value).toBe('theirs');
    button('Save').click();
    await vi.waitFor(() => expect(events).toEqual([['save', { name: 'Critic' }]]));
  });

  it('closes the icon picker with Escape before it closes the dialog', async () => {
    const { events, field } = mountDialog();
    field('Icon and colour').click();
    await vi.waitFor(() => expect(document.querySelector('.icb-picker')).not.toBeNull());
    await vi.waitFor(() => expect(document.querySelector('.icb-picker')!.contains(document.activeElement)).toBe(true));
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await nextTick();
    await vi.waitFor(() => expect(document.querySelector('.icb-picker')).toBeNull());
    expect(document.activeElement).toBe(field('Icon and colour'));
    expect(events).toEqual([]);
    field('Icon and colour').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(events).toEqual([['close']]);
  });

  it('asks before Escape or a click beside it throws away what was typed', async () => {
    const { events, dialog, type } = mountDialog();
    const { current, settle } = useConfirmDialog();
    const overlay = document.querySelector<HTMLElement>('.ui-dialog__overlay')!;
    const beside = () => overlay.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    const escape = () =>
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await type('Name', 'Designer');
    for (const leave of [beside, escape]) {
      await vi.waitFor(() => {
        leave();
        expect(current.value?.title).toBe('Discard your changes?');
      });
      expect(events).toEqual([]);
      settle(false);
      await nextTick();
      expect(events).toEqual([]);
    }
    await vi.waitFor(() => {
      escape();
      expect(current.value).not.toBeNull();
    });
    settle(true);
    await vi.waitFor(() => expect(events).toEqual([['close']]));
  });

  it('asks on Cancel only when something changed, in any part', async () => {
    const { events, button, part } = mountDialog(roleWith({ models: [{ model: 'deepseek/flash' }] }));
    const { current, settle } = useConfirmDialog();
    button('Cancel').click();
    expect(events).toEqual([['close']]);
    await part('tools');
    document.querySelector<HTMLElement>('[data-role-tool="WebSearch"]')!.click();
    await nextTick();
    button('Cancel').click();
    await vi.waitFor(() => expect(current.value?.title).toBe('Discard your changes?'));
    settle(false);
    await nextTick();
    expect(events).toEqual([['close']]);
  });

  it('closes at once when nothing was typed', () => {
    const { events } = mountDialog();
    document.querySelector('.ui-dialog__overlay')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(events).toEqual([['close']]);
  });
});

describe('role row', () => {
  it('shows the first model and how many can take over, and names all of them to a screen reader', () => {
    const row = (role: AppProjectRole, locale: 'en' | 'zh' = 'en') => mount(RoleRow, () => ({ role }), locale);
    const many = row(roleWith({ models: [{ model: 'kimi-code/k2.5' }, { model: 'flash' }, { model: 'opus' }] }));
    expect(words(many.querySelector('.dt-meta'))).toBe('k2.5+2');
    expect(many.querySelector('.dt-main')!.getAttribute('aria-label')).toBe('Review, k2.5, flash, opus');
    expect(words(row(roleWith({ models: [{ model: 'flash' }] })).querySelector('.dt-meta'))).toBe('flash');
    expect(words(row(roleWith({}), 'zh').querySelector('.dt-meta'))).toBe('与项目相同');
  });
});

describe('a role whose choice of tools cannot be read', () => {
  const broken = roleWith({
    models: [{ model: 'flash' }],
    access: {
      off: ['read', 'edit', 'commands', 'browser', 'web', 'helpers'],
      offTools: ['Skill', 'AskUserQuestion', 'NotifyUser', 'CronCreate', 'CronList', 'CronDelete'],
      servers: {},
      newServers: false,
    },
    accessUnreadable: true,
  });
  const allOff = broken.access;

  it('has a warning mark in its row, with the reason on hover and for a screen reader', () => {
    const host = mount(RoleRow, () => ({ role: broken }));
    const reason = 'The tools in this template’s file can’t be read, so its sub-sessions can’t use any.';
    expect(host.querySelector('.role-problem')!.getAttribute('data-hint')).toBe(reason);
    expect(host.querySelector('.dt-main')!.getAttribute('aria-label')).toBe(`Review, flash, ${reason}`);
    expect(mount(RoleRow, () => ({ role: roleWith({}) })).querySelector('.role-problem')).toBeNull();
  });

  it('warns in Tools, shows every tool off, and saves what is chosen there', async () => {
    const { button, dialog, part, saved } = mountDialog(broken, { loadServers: async () => [] });
    await part('tools');
    expect(words(dialog.querySelector('.unreadable'))).toContain('Choose them here and save to repair it.');
    expect(dialog.textContent).not.toContain('This template is read-only.');
    const switches = [...dialog.querySelectorAll<HTMLElement>('[data-role-tool]')];
    expect(switches.map((item) => item.getAttribute('aria-checked'))).toEqual(Array(16).fill('false'));
    switches[0]!.click();
    await nextTick();
    button('Save').click();
    expect(saved()).toEqual({
      access: { ...allOff, off: ['edit', 'commands', 'browser', 'web', 'helpers'], offTools: ['Grep', 'Glob', 'ReadMediaFile', ...allOff!.offTools!] },
    });
  });

  it('repairs the file also when everything stays off, but not when only another part was changed', async () => {
    const first = mountDialog(broken, { loadServers: async () => [] });
    await first.part('tools');
    first.button('Save').click();
    expect(first.saved()).toEqual({ access: allOff });
    cleanups.pop()!();

    const second = mountDialog(broken);
    await second.type('Name', 'Critic');
    second.button('Save').click();
    expect(second.saved()).toEqual({ name: 'Critic' });
  });
});

describe('models of a role', () => {
  const rows = () => [...document.querySelectorAll<HTMLElement>('[data-reorder-id]')];
  const order = () => rows().map((row) => row.dataset.reorderId);
  const knob = (row: number, end: 'from' | 'to') => rows()[row]!.querySelector<HTMLElement>(`[data-end="${end}"]`)!;
  const range = (row: number) => rows()[row]!.querySelector('.tr')?.getAttribute('aria-label');
  const three = () => roleWith({
    models: [{ model: 'kimi-code/k2.5', from: 'medium', to: 'high' }, { model: 'deepseek/flash' }, { model: 'anthropic/opus', from: 'high', to: 'high' }],
  });
  const openMenu = async (row: number) => {
    rows()[row]!.querySelector<HTMLElement>('.more-menu-trigger')!.click();
    await vi.waitFor(() => expect(document.querySelector('.more-menu')).not.toBeNull());
    return [...document.querySelectorAll<HTMLButtonElement>('.more-menu .ui-menu-item')];
  };

  beforeEach(() => {
    initClientApi(createFakeKimiWebApi());
    modelsStore().setProviders([]);
    Object.assign(authStore(), { authChecked: false, managedProviderStatus: null });
  });
  afterEach(() => {
    Object.assign(authStore(), { authChecked: false, managedProviderStatus: null });
    modelsStore().setProviders([]);
    resetClientApi();
  });

  it('opens an old role with one model and a fixed level, and saves nothing by itself', async () => {
    const { events, button, part } = mountDialog(roleWith({ model: 'kimi-code/k2.5', thinking: 'high', models: [{ model: 'kimi-code/k2.5', from: 'high', to: 'high' }] }));
    await part('models');
    expect(words(rows()[0])).toContain('Kimi K2.5');
    expect(words(rows()[0])).toContain('Always High');
    expect(range(0)).toBe('Thinking always High');
    button('Save').click();
    expect(events).toEqual([['close']]);
  });

  it('moves each end with the keyboard, keeps the ends in order, and saves the levels', async () => {
    const { button, part, saved } = mountDialog(three());
    await part('models');
    expect(range(0)).toBe('Thinking from Medium to High');
    expect(knob(0, 'from').getAttribute('aria-valuetext')).toBe('Medium');
    await press(knob(0, 'from'), 'ArrowLeft');
    expect(range(0)).toBe('Thinking from Low to High');
    await press(knob(0, 'to'), 'Home');
    expect(range(0)).toBe('Thinking always Low');
    await press(knob(0, 'from'), 'ArrowRight');
    expect(range(0)).toBe('Thinking always Medium');
    await press(knob(2, 'to'), 'End');
    expect(range(2)).toBe('Thinking from High to Max');
    button('Save').click();
    expect(saved()).toEqual({
      models: [{ model: 'kimi-code/k2.5', from: 'medium', to: 'medium' }, { model: 'deepseek/flash' }, { model: 'anthropic/opus', from: 'high', to: 'max' }],
    });
  });

  it('says when a model has no levels, and shows the default of a model without a range', async () => {
    const { part } = mountDialog(roleWith({ models: [{ model: 'deepseek/flash' }, { model: 'deepseek/pro', from: 'off', to: 'on' }, { model: 'anthropic/opus' }] }));
    await part('models');
    expect(words(rows()[0])).toContain('No thinking levels');
    expect(rows()[0]!.querySelector('[role="slider"]')).toBeNull();
    expect(range(1)).toBe('Thinking from Off to On');
    expect(range(2)).toBe('Thinking at the model’s default, Medium');
  });

  it('drags the nearest end of the range', async () => {
    const { part } = mountDialog(three());
    await part('models');
    const track = rows()[0]!.querySelector<HTMLElement>('.tr-track')!;
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({ left: 0, width: 132 } as DOMRect);
    const at = (type: string, clientX: number) => pointer(track, type, clientX, 9);
    at('pointerdown', 9);
    await nextTick();
    expect(range(0)).toBe('Thinking from Low to High');
    at('pointermove', 66);
    at('pointerup', 66);
    at('pointermove', 9);
    await nextTick();
    expect(range(0)).toBe('Thinking from Medium to High');
  });

  it('changes the order from the handle and the menu, and removes a model', async () => {
    const { button, part, saved } = mountDialog(three());
    await part('models');
    await press(rows()[0]!.querySelector('.grip')!, 'ArrowUp');
    expect(order()[0]).toBe('kimi-code/k2.5');
    await press(rows()[0]!.querySelector('.grip')!, 'ArrowDown');
    expect(order()).toEqual(['deepseek/flash', 'kimi-code/k2.5', 'anthropic/opus']);
    expect(document.activeElement).toBe(rows()[1]!.querySelector('.grip'));
    expect(words(document.querySelector('.spoken'))).toBe('Kimi K2.5, 2 of 3');

    let items = await openMenu(2);
    expect(items.map((item) => [words(item), item.disabled])).toEqual([['Move up', false], ['Move down', true], ['Remove', false]]);
    items[0]!.click();
    await nextTick();
    await nextTick();
    expect(order()).toEqual(['deepseek/flash', 'anthropic/opus', 'kimi-code/k2.5']);
    await vi.waitFor(() => expect(document.querySelector('.more-menu')).toBeNull());
    items = await openMenu(0);
    expect(items[0]!.disabled).toBe(true);
    items[2]!.click();
    await nextTick();
    button('Save').click();
    expect(saved()).toEqual({ models: [{ model: 'anthropic/opus', from: 'high', to: 'high' }, { model: 'kimi-code/k2.5', from: 'medium', to: 'high' }] });
  });

  it('changes the order by dragging the handle', async () => {
    const { part } = mountDialog(three());
    await part('models');
    const list = document.querySelector<HTMLElement>('.rows')!;
    vi.spyOn(list, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 500, height: 156 } as DOMRect);
    rows().forEach((row, index) => vi.spyOn(row, 'getBoundingClientRect').mockReturnValue({ left: 0, top: index * 52, width: 500, height: 52 } as DOMRect));
    const grip = rows()[2]!.querySelector<HTMLElement>('.grip')!;
    Object.assign(grip, { setPointerCapture: () => {}, hasPointerCapture: () => false });
    pointer(grip, 'pointerdown', 5, 130);
    pointer(window, 'pointermove', 5, 20);
    pointer(window, 'pointerup', 5, 10);
    await nextTick();
    expect(order()).toEqual(['anthropic/opus', 'kimi-code/k2.5', 'deepseek/flash']);
  });

  it('adds a model from the list grouped by provider, with search and keyboard', async () => {
    const { events, button, part, saved } = mountDialog(roleWith({ models: [{ model: 'deepseek/flash' }] }));
    await part('models');
    document.querySelector<HTMLElement>('.add')!.click();
    await vi.waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Search models'));
    const menu = document.querySelector<HTMLElement>('.role-model-menu')!;
    expect(menu.classList).toContain('ui-menu-floating');
    expect([...menu.querySelectorAll('[role="group"]')].map((group) => group.getAttribute('aria-label'))).toEqual(['Kimi Subscription', 'anthropic', 'deepseek']);
    expect(menu.querySelector('[data-model="deepseek/flash"]')!.getAttribute('aria-disabled')).toBe('true');
    const input = document.activeElement as HTMLInputElement;
    input.value = 'nothing like this';
    input.dispatchEvent(new Event('input'));
    await nextTick();
    expect(words(menu)).toContain('No models match');
    input.value = 'anthropic';
    input.dispatchEvent(new Event('input'));
    await nextTick();
    await press(input, 'Enter');
    expect(document.activeElement).toBe(document.querySelector('.add'));
    expect(events).toEqual([]);
    button('Save').click();
    expect(saved()).toEqual({ models: [{ model: 'deepseek/flash' }, { model: 'anthropic/opus', from: 'low', to: 'medium' }] });
  });

  it('closes the list of models with Escape before it closes the dialog', async () => {
    const { events, part } = mountDialog();
    await part('models');
    document.querySelector<HTMLElement>('.add')!.click();
    await vi.waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Search models'));
    await press(document.activeElement!, 'Escape');
    await vi.waitFor(() => expect(document.querySelector('.role-model-menu')).toBeNull());
    expect(events).toEqual([]);
  });

  it('says what the project uses when the list is empty', async () => {
    const { part, dialog } = mountDialog(roleWith({}), { projectModel: 'anthropic/opus', projectThinking: 'medium' });
    await part('models');
    expect([...dialog.querySelectorAll('.same .who > span')].map(words)).toEqual(['Same as the project', 'Now Opus · Medium']);
  });

  it('shows the level of an old role without a model, keeps it on other changes, and removes it on request', async () => {
    const old = roleWith({ thinking: 'high' });
    const { button, part, dialog, type, saved } = mountDialog(old, { projectModel: 'anthropic/opus', projectThinking: 'medium' });
    await part('models');
    expect([...dialog.querySelectorAll('.same .who > span')].map(words)).toEqual(['Same as the project · High', 'Now Opus · High']);
    await part('general');
    await type('Name', 'Critic');
    button('Save').click();
    expect(saved()).toEqual({ name: 'Critic' });

    const again = mountDialog(old);
    const last = [...document.querySelectorAll<HTMLElement>('.ui-dialog')].at(-1)!;
    last.querySelector<HTMLElement>('[data-part="models"]')!.click();
    await nextTick();
    last.querySelector<HTMLElement>('[aria-label="Use the default thinking level"]')!.click();
    await nextTick();
    await nextTick();
    expect(words(last.querySelector('.same'))).toBe('Same as the project');
    expect(document.activeElement).toBe(last.querySelector('.add'));
    [...last.querySelectorAll('button')].find((item) => words(item) === 'Save')!.click();
    expect(again.saved()).toEqual({ models: [] });
  });

  it('drops the level of an old role as soon as a model is added', async () => {
    const { button, part, saved } = mountDialog(roleWith({ thinking: 'high' }));
    await part('models');
    document.querySelector<HTMLElement>('.add')!.click();
    await vi.waitFor(() => expect(document.querySelector('[data-model="deepseek/flash"]')).not.toBeNull());
    document.querySelector<HTMLElement>('[data-model="deepseek/flash"]')!.click();
    await nextTick();
    const items = await openMenu(0);
    items[2]!.click();
    await nextTick();
    await nextTick();
    expect(words(document.querySelector('.same'))).toBe('Same as the project');
    button('Save').click();
    expect(saved()).toEqual({ models: [] });
  });

  it('keeps a model that cannot be used now in its place, and says why', async () => {
    const resetAt = new Date(new Date().setHours(23, 59, 0, 0)).toISOString();
    const getUsage = async (): Promise<ManagedQuotaResult> => ({ kind: 'ok', quota: { usages: { limit5h: { usedRatio: 1, resetAt }, limit7d: { usedRatio: 0.4 } }, extraUsage: null } });
    initClientApi(createFakeKimiWebApi({ getUsage }));
    Object.assign(authStore(), { authChecked: true, managedProviderStatus: 'authenticated' });
    modelsStore().setProviders([{ id: 'anthropic', type: 'anthropic', hasApiKey: false, status: 'unconfigured' }]);
    const { events, button, part } = mountDialog(roleWith({
      models: [{ model: 'kimi-code/k2.5', from: 'low', to: 'high' }, { model: 'gone/model', from: 'low', to: 'high' }, { model: 'anthropic/opus' }],
    }));
    await part('models');
    await vi.waitFor(() => expect(words(rows()[0]!.querySelector('em'))).toBe('Out of quota until 23:59'));
    expect(rows().map((row) => words(row.querySelector('em')))).toEqual(['Out of quota until 23:59', 'No longer available', 'Signed out']);
    expect(words(rows()[1])).toContain('Low to High');
    button('Save').click();
    expect(events).toEqual([['close']]);
  });

  it('shows the models of another change, and leads to them on Save', async () => {
    const start = three();
    const role = ref<AppProjectRole>(start);
    const remote = async () => {
      role.value = { ...start, models: [{ model: 'anthropic/opus', from: 'low', to: 'max' }] };
    };
    const { button, part, dialog, saved } = mountDialog(role, { refresh: remote });
    await part('models');
    await press(rows()[0]!.querySelector('.grip')!, 'ArrowDown');
    await part('general');
    button('Save').click();
    await vi.waitFor(() => expect(words(dialog.querySelector('.conflict-text'))).toBe('Opus · Low to Max'));
    expect(dialog.querySelector('[data-part="models"]')!.getAttribute('aria-current')).toBe('page');
    button('Use this version').click();
    await nextTick();
    expect(order()).toEqual(['anthropic/opus']);
    expect(saved()).toBeUndefined();
  });
});

describe('tools of a role', () => {
  const tools = (names: string): AppProjectToolServer['tools'] => names.split(' ').map((name) => ({ name }));
  const loadServers = async (): Promise<AppProjectToolServer[]> => [
    {
      name: 'github',
      status: 'connected',
      tools: tools('add_issue_comment create_branch create_issue create_pull_request create_pull_request_review get_file_contents get_issue get_pull_request get_pull_request_files list_commits list_issues list_pull_requests merge_pull_request search_code'),
    },
    { name: 'design_docs', status: 'connected', tools: tools('get_page list_pages search_pages') },
    { name: 'sentry', status: 'disconnected', tools: [] },
  ];
  const server = (name: string) => document.querySelector<HTMLElement>(`[data-server="${name}"]`)!;
  const mode = (name: string) => words(server(name).querySelector('[aria-selected="true"]'));
  const choose = async (name: string, label: string) => {
    [...server(name).querySelectorAll<HTMLElement>('[role="tab"]')].find((tab) => words(tab) === label)!.click();
    await nextTick();
    await nextTick();
  };
  const tool = (name: string) => document.querySelector<HTMLElement>(`[data-role-tool="${name}"]`)!;
  const newServers = () => document.querySelector<HTMLElement>('[data-new-servers]')!;
  const toggle = async (element: HTMLElement) => {
    element.click();
    await nextTick();
  };
  const open = async (role: AppProjectRole, extra: Record<string, unknown> = {}) => {
    const dialog = mountDialog(role, { loadServers, ...extra });
    await dialog.part('tools');
    await vi.waitFor(() => expect(document.querySelector('[data-server]')).not.toBeNull());
    return dialog;
  };

  it('has a switch for each built-in tool, all on, and says when the template only reads', async () => {
    const { button, dialog, saved } = await open(roleWith({}));
    expect(newServers().getAttribute('aria-checked')).toBe('true');
    const switches = [...dialog.querySelectorAll<HTMLElement>('[data-role-tool]')];
    expect(switches.map((item) => item.dataset.roleTool)).toEqual([
      'Read', 'Grep', 'Glob', 'ReadMediaFile', 'Write', 'Edit', 'Bash', 'Agent', 'mcp__desktop_browser__run', 'WebSearch', 'FetchURL',
      'Skill', 'AskUserQuestion', 'CronCreate', 'CronList', 'CronDelete',
    ]);
    expect(switches.every((item) => item.getAttribute('aria-checked') === 'true')).toBe(true);
    expect(tool('WebSearch').getAttribute('aria-label')).toBe('Search the web');
    await toggle(tool('Write'));
    expect(dialog.textContent).toContain('Commands can still change files.');
    await toggle(tool('Edit'));
    await toggle(tool('Bash'));
    expect(dialog.textContent).toContain('This template is read-only. It can still write to Memory');
    button('Save').click();
    expect(saved()).toEqual({ access: { off: ['edit', 'commands'], servers: {}, newServers: true } });
  });

  it('shows a template saved with a group off as all the tools of that group off, and turns one back on alone', async () => {
    const { button, saved } = await open(roleWith({ access: { off: ['edit'], servers: {}, newServers: true } }));
    expect(['Write', 'Edit', 'Bash'].map((name) => tool(name).getAttribute('aria-checked'))).toEqual(['false', 'false', 'true']);
    await toggle(tool('Edit'));
    await toggle(tool('WebSearch'));
    button('Save').click();
    expect(saved()).toEqual({ access: { off: [], offTools: ['Write', 'WebSearch'], servers: {}, newServers: true } });
  });

  it('turns new servers off with the first limit and keeps the other servers allowed', async () => {
    const { button, saved } = await open(roleWith({}));
    await choose('github', 'None');
    expect(newServers().getAttribute('aria-checked')).toBe('false');
    expect([mode('github'), mode('design_docs'), mode('sentry')]).toEqual(['None', 'All', 'All']);
    button('Save').click();
    expect(saved()).toEqual({ access: { off: [], servers: { github: 'none', design_docs: 'all', sentry: 'all' }, newServers: false } });
  });

  it('leaves new servers as the user set them', async () => {
    await open(roleWith({}));
    await toggle(newServers());
    await toggle(newServers());
    await choose('github', 'None');
    expect(newServers().getAttribute('aria-checked')).toBe('true');
  });

  it('opens the tools on Some, searches them from nine on, and saves the chosen ones', async () => {
    const { button, field, saved } = await open(roleWith({ access: { off: [], servers: { github: ['get_issue', 'list_issues'] }, newServers: true } }));
    expect(words(server('github').querySelector('.hint'))).toBe('2 of 14 tools');
    server('github').querySelector<HTMLElement>('button.who')!.click();
    await nextTick();
    const listed = () => [...server('github').querySelectorAll<HTMLElement>('[data-tool]')].map((tool) => tool.dataset.tool);
    expect(listed().slice(0, 2)).toEqual(['get_issue', 'list_issues']);
    expect(listed()).toHaveLength(12);
    [...server('github').querySelectorAll('button')].find((item) => words(item) === 'Show all 14')!.click();
    await nextTick();
    expect(listed()).toHaveLength(14);
    const search = field<HTMLInputElement>('Search 14 tools');
    search.value = 'review';
    search.dispatchEvent(new Event('input'));
    await nextTick();
    expect(listed()).toEqual(['create_pull_request_review']);
    server('github').querySelector<HTMLElement>('[data-tool] input')!.click();
    await nextTick();
    expect(words(server('github').querySelector('.hint'))).toBe('3 of 14 tools');

    await choose('design_docs', 'Some');
    expect(server('design_docs').querySelector('.body')).not.toBeNull();
    expect(server('design_docs').querySelector('.find')).toBeNull();
    server('design_docs').querySelector<HTMLElement>('[data-tool="list_pages"] input')!.click();
    await nextTick();
    button('Save').click();
    expect(saved()).toEqual({
      access: {
        off: [],
        servers: { github: ['create_pull_request_review', 'get_issue', 'list_issues'], design_docs: ['get_page', 'search_pages'], sentry: 'all' },
        newServers: true,
      },
    });
  });

  it('keeps the choice of a server that is not connected or was removed', async () => {
    const access = { off: [], servers: { sentry: ['find_errors'], old_server: 'none' as const }, newServers: true };
    const { events, button } = await open(roleWith({ access }));
    expect(words(server('sentry').querySelector('.hint'))).toBe('Not connected. Your choice is kept.');
    expect([mode('sentry'), mode('old_server')]).toEqual(['Some', 'None']);
    const some = (name: string) => server(name).querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!.disabled;
    expect([some('sentry'), some('old_server')]).toEqual([false, true]);
    button('Save').click();
    expect(events).toEqual([['close']]);
  });

  it('allows everything again as the full shape', async () => {
    const { button, saved } = await open(roleWith({ access: { off: ['web'], servers: { github: 'none' }, newServers: true } }));
    await toggle(tool('WebSearch'));
    await toggle(tool('FetchURL'));
    await choose('github', 'All');
    button('Save').click();
    expect(saved()).toEqual({ access: { off: [], servers: {}, newServers: true } });
  });

  it('sends the tools of a new role only when they are limited', async () => {
    const { button, type, part, saved } = mountDialog(undefined, { loadServers });
    await type('Name', 'Reader');
    await part('tools');
    await toggle(tool('Agent'));
    button('Save').click();
    expect(saved()).toMatchObject({ name: 'Reader', models: [], access: { off: ['helpers'], servers: {}, newServers: true } });
  });

  it('notes that the file of the role limits tools too', async () => {
    const { dialog } = await open(roleWith({ disallowedTools: ['Write'] }));
    expect(dialog.textContent).toContain('The file of this template limits its tools too.');
  });

  it('offers to load the servers again, and says when there are none', async () => {
    const load = vi.fn<() => Promise<AppProjectToolServer[]>>().mockRejectedValueOnce(new Error('offline')).mockResolvedValue([]);
    const { dialog, button, part } = mountDialog(roleWith({}), { loadServers: load });
    await part('tools');
    await vi.waitFor(() => expect(dialog.textContent).toContain('Couldn’t load the MCP servers.'));
    button('Retry now').click();
    await vi.waitFor(() => expect(dialog.textContent).toContain('This project has no MCP servers yet'));
  });
});
