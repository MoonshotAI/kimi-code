// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import { getIcon, type IconName } from '../../../src/renderer/ui/icons/icons';
import PluginsScopeMenu from '../../../src/renderer/features/plugins/PluginsScopeMenu.vue';

const projects = [
  { id: 'p-1', name: 'kimi-code' },
  { id: 'p-2', name: 'auth-service' },
  { id: 'p-3', name: 'web-console' },
];

const manyProjects = [
  ...projects,
  ...Array.from({ length: 6 }, (_, index) => ({ id: `p-extra-${index}`, name: `extra-${index}` })),
];

let app: App | null = null;
let host: HTMLDivElement;
let selected = ref<string | null>(null);

async function settle(): Promise<void> {
  for (let index = 0; index < 6; index += 1) await nextTick();
}

async function mountMenu(locale: 'en' | 'zh' = 'zh', projectList = projects): Promise<void> {
  selected = ref<string | null>(null);
  app = createApp({
    setup() {
      return () => h(PluginsScopeMenu, {
        projects: projectList,
        modelValue: selected.value,
        'onUpdate:modelValue': (value: string | null) => {
          selected.value = value;
        },
      });
    },
  });
  app.use(createKimiI18n({ locale }));
  app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
  app.mount(host);
  await settle();
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  document.body.innerHTML = '';
});

describe('PluginsScopeMenu', () => {
  it('defaults to Global and opens the project submenu with searchable project names', async () => {
    await mountMenu('zh', manyProjects);
    const trigger = host.querySelector<HTMLButtonElement>('.ext-scope__trigger')!;
    expect(trigger.textContent?.trim()).toBe('全局');

    trigger.click();
    await settle();
    const topItems = [...document.body.querySelectorAll<HTMLElement>('.ext-scope__menu .ui-menu-item')];
    expect(topItems.map((item) => item.textContent?.trim())).toEqual(['全局', '项目']);

    topItems[1]!.click();
    await settle();
    const search = document.body.querySelector<HTMLInputElement>('.ext-scope__submenu input')!;
    expect(search.placeholder).toBe('搜索项目');
    const projectItems = () => [...document.body.querySelectorAll<HTMLElement>('.ext-scope__submenu .ui-menu-item')];
    expect(projectItems().map((item) => item.textContent?.trim())).toEqual([
      'kimi-code',
      'auth-service',
      'web-console',
      'extra-0',
      'extra-1',
      'extra-2',
      'extra-3',
      'extra-4',
      'extra-5',
    ]);

    search.value = 'auth';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(projectItems().map((item) => item.textContent?.trim())).toEqual(['auth-service']);

    search.value = 'missing';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(projectItems()).toHaveLength(0);
    expect(document.body.querySelector('.ext-scope__submenu')?.textContent).toContain('没有匹配的项目');
  });

  it('keeps ArrowDown navigation inside the project submenu instead of moving focus to the main menu', async () => {
    await mountMenu('zh', manyProjects);
    host.querySelector<HTMLButtonElement>('.ext-scope__trigger')!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-scope__menu .ui-menu-item')][1]!.click();
    await settle();

    const search = document.body.querySelector<HTMLInputElement>('.ext-scope__submenu input')!;
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    await settle();

    const projectItems = [...document.body.querySelectorAll<HTMLElement>('.ext-scope__submenu .ui-menu-item')];
    expect(document.activeElement).toBe(projectItems[0]);
  });

  it('keeps the menu open when pressing the mouse inside the project search input', async () => {
    await mountMenu('zh', manyProjects);
    host.querySelector<HTMLButtonElement>('.ext-scope__trigger')!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-scope__menu .ui-menu-item')][1]!.click();
    await settle();

    const search = document.body.querySelector<HTMLInputElement>('.ext-scope__submenu input')!;
    search.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await settle();

    expect(document.body.querySelector('.ext-scope__menu')).not.toBeNull();
    expect(document.body.querySelector('.ext-scope__submenu')).not.toBeNull();
  });

  it('selects a project and switches back to Global', async () => {
    await mountMenu();
    host.querySelector<HTMLButtonElement>('.ext-scope__trigger')!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-scope__menu .ui-menu-item')][1]!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-scope__submenu .ui-menu-item')][1]!.click();
    await settle();

    expect(selected.value).toBe('p-2');
    await vi.waitFor(() => {
      expect(document.body.querySelector('.ext-scope__submenu')).toBeNull();
    });
    expect(host.querySelector('.ext-scope__trigger')?.textContent?.trim()).toBe('auth-service');
    expect(host.querySelector('.ext-scope__trigger')?.getAttribute('aria-label')).toBe('auth-service');

    host.querySelector<HTMLButtonElement>('.ext-scope__trigger')!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-scope__menu .ui-menu-item')][0]!.click();
    await settle();
    expect(selected.value).toBeNull();
    expect(host.querySelector('.ext-scope__trigger')?.textContent?.trim()).toBe('全局');
  });
});
