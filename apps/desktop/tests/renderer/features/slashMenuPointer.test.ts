// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import SlashMenu from '../../../src/renderer/features/composer/SlashMenu.vue';
import slashMenuSource from '../../../src/renderer/features/composer/SlashMenu.vue?raw';
import MentionMenu from '../../../src/renderer/features/composer/MentionMenu.vue';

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
});

function mountMenu(hovered: number[]): void {
  app = createApp({
    render: () => h(SlashMenu, {
      items: [
        { name: '/new', desc: 'commands.new.desc' },
        { name: '/compact', desc: 'commands.compact.desc' },
      ],
      activeIndex: 0,
      onHover: (index: number) => hovered.push(index),
    }),
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
}

function pointerMove(target: Element, x: number, y: number): void {
  const event = new Event('pointermove', { bubbles: true });
  Object.defineProperties(event, {
    clientX: { value: x },
    clientY: { value: y },
  });
  target.dispatchEvent(event);
}

describe('SlashMenu pointer selection', () => {
  it('ignores hover events produced when the menu opens under a stationary pointer', async () => {
    const hovered: number[] = [];
    mountMenu(hovered);
    await nextTick();
    const second = document.querySelectorAll('[role="option"]')[1]!;

    second.dispatchEvent(new Event('mouseenter'));
    pointerMove(second, 100, 100);

    expect(hovered).toEqual([]);
  });

  it('selects the hovered option after real pointer movement', async () => {
    const hovered: number[] = [];
    mountMenu(hovered);
    await nextTick();
    const second = document.querySelectorAll('[role="option"]')[1]!;

    pointerMove(second, 100, 100);
    pointerMove(second, 120, 100);

    expect(hovered).toEqual([1]);
  });
});


describe('skill source labels', () => {
  it('renders localized project, global, built-in and plugin labels in the slash menu only for skill rows', async () => {
    app = createApp({
      render: () => h(SlashMenu, {
        items: [
          { name: '/skill:review', desc: 'Project skill', isSkill: true, sourceKind: 'project' },
          { name: '/skill:global', desc: 'Global skill', isSkill: true, sourceKind: 'global' },
          { name: '/builtin', desc: 'Built-in skill', isSkill: true, sourceKind: 'builtin' },
          { name: '/skill:from-plugin', desc: 'Plugin skill', isSkill: true, sourceKind: 'plugin' },
          { name: '/swarm', desc: 'commands.swarm.desc' },
        ],
        activeIndex: 0,
      }),
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    await nextTick();

    expect([...document.querySelectorAll('.slash-dir')].map((element) => element.textContent)).toEqual([
      'Project',
      'Global',
      'Built-in',
      'Plugin',
    ]);
  });

  it('shows only the workspace folder for project skills in zh', async () => {
    app = createApp({
      render: () => h(SlashMenu, {
        items: [
          { name: '/skill:review', desc: '项目技能', isSkill: true, sourceKind: 'project', workspaceLabel: 'frontend' },
          { name: '/skill:review', desc: '项目技能', isSkill: true, sourceKind: 'project', workspaceLabel: 'backend' },
          { name: '/skill:global', desc: '全局技能', isSkill: true, sourceKind: 'global' },
          { name: '/builtin', desc: '内置技能', isSkill: true, sourceKind: 'builtin' },
        ],
        activeIndex: 0,
      }),
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.mount(host);
    await nextTick();

    expect([...document.querySelectorAll('.slash-dir')].map((element) => element.textContent)).toEqual([
      'frontend',
      'backend',
      '全局',
      '内置',
    ]);
  });

  it('renders localized project, global, built-in and plugin labels in the mention menu', async () => {
    app = createApp({
      render: () => h(MentionMenu, {
        items: [
          { kind: 'skill', skill: { name: 'review', description: 'Project skill', source: 'project', path: '/work/workspace/review/SKILL.md', workspaceDir: '/work/workspace' } },
          { kind: 'skill', skill: { name: 'global', description: 'Global skill', source: 'user', path: '/user/global/SKILL.md' } },
          { kind: 'skill', skill: { name: 'builtin', description: 'Built-in skill', source: 'builtin', path: 'builtin://builtin' } },
          { kind: 'skill', skill: { name: 'from-plugin', description: 'Plugin skill', source: 'plugin', path: '/plugins/demo/skills/from-plugin/SKILL.md' } },
        ],
        activeIndex: 0,
        loading: false,
      }),
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.mount(host);
    await nextTick();

    expect([...document.querySelectorAll('.mention-dir')].map((element) => element.textContent)).toEqual([
      '项目',
      '全局',
      '内置',
      '插件',
    ]);
  });

  it('renders only the workspace folder for project mention labels in en', async () => {
    app = createApp({
      render: () => h(MentionMenu, {
        items: [
          { kind: 'skill', skill: { name: 'review', description: 'Project skill', source: 'project', path: '/work/frontend/review/SKILL.md', workspaceDir: '/work/frontend' }, sourceKind: 'project', workspaceLabel: 'frontend' },
          { kind: 'skill', skill: { name: 'review', description: 'Project skill', source: 'project', path: '/work/backend/review/SKILL.md', workspaceDir: '/work/backend' }, sourceKind: 'project', workspaceLabel: 'backend' },
        ],
        activeIndex: 0,
        loading: false,
      }),
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    await nextTick();

    expect([...document.querySelectorAll('.mention-dir')].map((element) => element.textContent)).toEqual([
      'frontend',
      'backend',
    ]);
  });

  it('shows a searching row under a Files header while file results are pending', async () => {
    app = createApp({
      render: () => h(MentionMenu, {
        items: [
          { kind: 'skill', skill: { name: 'readme-writer', description: '', source: 'user', path: '/user/readme-writer/SKILL.md' } },
        ],
        activeIndex: 0,
        loading: true,
        query: 'readm',
      }),
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    await nextTick();

    expect([...document.querySelectorAll('.mention-section-label')].map((element) => element.textContent?.trim()))
      .toEqual(['Skills', 'Files']);
    expect(document.querySelector('.mention-searching')?.textContent).toBe('Searching for “readm”…');
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(1);
  });

  it('shows the searching row alone when nothing else matches yet', async () => {
    app = createApp({
      render: () => h(MentionMenu, { items: [], activeIndex: 0, loading: true }),
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    await nextTick();

    expect(document.querySelector('.mention-searching')?.textContent).toBe('Searching…');
    expect(document.querySelector('.mention-state')).toBeNull();
    expect(document.querySelector('.composer-menu-hints')).toBeNull();
  });

  it('shows the searching row without a Files header in the sessions submenu', async () => {
    app = createApp({
      render: () => h(MentionMenu, { items: [], activeIndex: 0, loading: true, query: 'login', submenuTitle: 'Sessions' }),
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    await nextTick();

    expect(document.querySelector('.mention-submenu-head')?.textContent).toBe('Sessions');
    expect(document.querySelector('.mention-section-label')).toBeNull();
    expect(document.querySelector('.mention-searching')?.textContent).toBe('Searching for “login”…');
  });
});

describe('mobile command layout', () => {
  it('keeps ordinary commands stacked while skills stay in rows', async () => {
    app = createApp({
      render: () => h(SlashMenu, {
        items: [
          { name: '/compact', desc: 'commands.compact.desc' },
          { name: '/skill:review', desc: 'Review', isSkill: true, workspaceLabel: 'B' },
        ],
        activeIndex: 0,
      }),
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    await nextTick();

    const rows = [...document.querySelectorAll('.slash-item')];
    expect(rows[0]!.classList.contains('is-skill')).toBe(false);
    expect(rows[1]!.classList.contains('is-skill')).toBe(true);
    expect(slashMenuSource).toMatch(/@media \(max-width: 520px\)[\s\S]*\.slash-item:not\(\.is-skill\)\s*\{[^}]*flex-direction:\s*column/);
    expect(slashMenuSource).toMatch(/@media \(max-width: 520px\)[\s\S]*\.slash-item:not\(\.is-skill\) \.slash-name\s*\{[^}]*max-width:\s*none/);
    expect(slashMenuSource).toMatch(/@media \(max-width: 520px\)[\s\S]*\.slash-item\.is-skill \.slash-name\s*\{[^}]*max-width:\s*45%/);
  });
});

describe('skill grouping', () => {
  it('renders a commands section followed by one skills section', async () => {
    app = createApp({
      render: () => h(SlashMenu, {
        items: [
          { name: '/plan', desc: 'commands.plan.desc' },
          { name: '/skill:lark-calendar', desc: 'Calendar', isSkill: true },
          { name: '/skill:lark-approval', desc: 'Approval', isSkill: true },
        ],
        activeIndex: 0,
      }),
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    await nextTick();

    const sections = [...document.querySelectorAll('.slash-section-label')];
    expect(sections.map((section) => section.textContent)).toEqual(['Commands', 'Skills']);
    expect(sections[0]?.nextElementSibling?.querySelector('.slash-name')?.textContent).toBe('plan');
    expect(sections[1]?.nextElementSibling?.querySelector('.slash-name')?.textContent).toBe('lark-calendar');
    expect([...document.querySelectorAll('.slash-item')].map((row) => row.querySelector('.slash-icon') !== null))
      .toEqual([false, true, true]);
    expect(document.querySelector('.composer-menu-hints')?.textContent).toContain('complete');
    expect([...document.querySelectorAll('.slash-name')].map((element) => element.textContent)).toEqual([
      'plan',
      'lark-calendar',
      'lark-approval',
    ]);
  });

  it('highlights the match in a name shown without its leading slash and skill prefix', async () => {
    app = createApp({
      render: () => h(SlashMenu, {
        items: [
          { name: '/plan', desc: 'commands.plan.desc' },
          { name: '/skill:lark-calendar', desc: 'Calendar', isSkill: true },
        ],
        ranges: [{ name: [[1, 3]] }, { name: [[1, 6], [7, 11]] }],
        activeIndex: 0,
      }),
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    await nextTick();

    const names = [...document.querySelectorAll('.slash-name')];
    expect(names.map((name) => name.textContent)).toEqual(['plan', 'lark-calendar']);
    expect(names.map((name) => [...name.querySelectorAll('.slash-match')].map((hit) => hit.textContent)))
      .toEqual([['pl'], ['lark']]);
  });

  it('drops highlights that only match the hidden skill prefix when computing ranges from the query', async () => {
    app = createApp({
      render: () => h(SlashMenu, {
        items: [{ name: '/skill:lark-calendar', desc: 'Calendar', isSkill: true }],
        query: 'skill',
        activeIndex: 0,
      }),
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    await nextTick();

    const name = document.querySelector('.slash-name')!;
    expect(name.textContent).toBe('lark-calendar');
    expect(name.querySelectorAll('.slash-match')).toHaveLength(0);
  });
});

describe('popup height clamp', () => {
  const HINTS_HEIGHT = 30;
  const originalOffsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetParent')!;
  const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!;

  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
      configurable: true,
      get: () => host,
    });
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains('composer-menu-hints') ? HINTS_HEIGHT : 0;
      },
    });
    host.getBoundingClientRect = () => ({ top: 300, bottom: 340, left: 0, right: 600, width: 600, height: 40, x: 0, y: 300, toJSON: () => ({}) });
  });

  afterEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', originalOffsetParent);
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight);
  });

  function listMaxHeight(selector: string): number {
    return Number.parseFloat(document.querySelector<HTMLElement>(selector)!.style.maxHeight);
  }

  it('shrinks the slash list when the key hints appear with the first matches', async () => {
    const items = ref<Array<{ name: string; desc: string }>>([]);
    app = createApp({ render: () => h(SlashMenu, { items: items.value, activeIndex: 0 }) });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    await nextTick();
    const empty = listMaxHeight('.slash-scroll');
    expect(empty).toBeGreaterThan(HINTS_HEIGHT);

    items.value = [{ name: '/new', desc: 'commands.new.desc' }];
    await nextTick();
    expect(document.querySelector('.composer-menu-hints')).not.toBeNull();
    await vi.waitFor(() => expect(listMaxHeight('.slash-scroll')).toBe(empty - HINTS_HEIGHT));
  });

  it('shrinks the mention list when the key hints appear with the first results', async () => {
    const loaded = ref(false);
    app = createApp({
      render: () => h(MentionMenu, {
        items: loaded.value ? [{ kind: 'file', file: { path: 'src/a.ts', name: 'a.ts' } }] : [],
        activeIndex: 0,
        loading: !loaded.value,
      }),
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    await nextTick();
    const searching = listMaxHeight('.mention-scroll');
    expect(searching).toBeGreaterThan(HINTS_HEIGHT);

    loaded.value = true;
    await nextTick();
    expect(document.querySelector('.composer-menu-hints')).not.toBeNull();
    await vi.waitFor(() => expect(listMaxHeight('.mention-scroll')).toBe(searching - HINTS_HEIGHT));
  });
});
