// @vitest-environment jsdom
import { createApp, h, nextTick, ref, unref, type Component, type Ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { useConfirmDialog } from '@moonshot-ai/app-client/composables';
import { defaultProjectRolesFixture } from '@moonshot-ai/app-client/testing';
import type { AppModel, AppProjectRole } from '@moonshot-ai/app-core/api';
import IconColorButton from '../src/projects/IconColorButton.vue';
import RoleDialog from '../src/projects/RoleDialog.vue';
import { ROLE_COLORS, ROLE_ICON_IDS, suggestRoleLook } from '../src/projects/roleIcons';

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
  it('offers eight colours and 24 icons, focuses the chosen icon, and applies a choice at once', async () => {
    const { icon, color, button } = mountPicker();
    button.click();
    await vi.waitFor(() => expect(document.activeElement?.getAttribute('data-icon')).toBe('x-eye'));
    expect(document.querySelectorAll('[data-color]')).toHaveLength(8);
    expect(document.querySelectorAll('[data-icon]')).toHaveLength(24);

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
      color: 'indigo',
    });
  });
});

const MODELS: AppModel[] = [
  {
    id: 'kimi-k2.5',
    provider: 'p',
    model: 'kimi-k2.5',
    displayName: 'Kimi K2.5',
    maxContextSize: 1,
    capabilities: ['thinking'],
    supportEfforts: ['low', 'high'],
  },
  { id: 'plain', provider: 'p', model: 'plain', maxContextSize: 1, capabilities: [] },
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
  return { events, dialog, button, field, type };
}

describe('role dialog', () => {
  it('waits for a name, and saves a new role with an unused look and the project defaults', async () => {
    const { events, button, type, field } = mountDialog();
    await vi.waitFor(() => expect(document.activeElement).toBe(field('Name')));
    expect(button('Save').disabled).toBe(true);
    expect(button('Delete role')).toBeUndefined();
    await type('Name', '   ');
    expect(button('Save').disabled).toBe(true);
    await type('Name', ' Designer ');
    await type('When to use it', 'For screens.');
    button('Save').click();
    const taken = defaultProjectRolesFixture();
    expect(events).toEqual([
      ['save', { name: 'Designer', ...suggestRoleLook(taken), whenToUse: 'For screens.', model: '', thinking: '', prompt: '' }],
    ]);
  });

  it('opens an existing role with everything it has', async () => {
    const role = defaultProjectRolesFixture()[1]!;
    const { events, button, field, dialog } = mountDialog(role);
    expect(dialog.textContent).toContain('Edit role');
    expect(field<HTMLInputElement>('Name').value).toBe(role.name);
    expect(field<HTMLTextAreaElement>('Instructions').value).toBe(role.prompt);
    button('Delete role').click();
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

  it('drops an effort that the chosen model does not have', async () => {
    const role = { ...defaultProjectRolesFixture()[0]!, model: 'kimi-k2.5', thinking: 'high' };
    const { events, button, field } = mountDialog(role);
    field('Model').click();
    await vi.waitFor(() => expect(document.querySelectorAll('[role="option"]').length).toBe(3));
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent?.includes('plain'))!.click();
    await nextTick();
    button('Save').click();
    expect(events[0]![1]).toMatchObject({ model: 'plain', thinking: '' });
  });

  it('closes an open list with Escape before it closes the dialog', async () => {
    const { events, field } = mountDialog();
    const escape = () => new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    field('Model').click();
    await vi.waitFor(() => expect(document.querySelector('[role="listbox"]')).not.toBeNull());
    field('Model').dispatchEvent(escape());
    await vi.waitFor(() => expect(document.querySelector('[role="listbox"]')).toBeNull());
    expect(events).toEqual([]);
    field('Model').dispatchEvent(escape());
    expect(events).toEqual([['close']]);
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

  it('closes at once when nothing was typed', () => {
    const { events } = mountDialog();
    document.querySelector('.ui-dialog__overlay')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(events).toEqual([['close']]);
  });
});
