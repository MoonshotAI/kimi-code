// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { createApp, h, nextTick, type App } from 'vue';
import { parse } from 'vue/compiler-sfc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ProjectHints from '../../../src/renderer/features/projects/ProjectHints.vue';

describe('project hints', () => {
  let app: App;
  let host: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({ render: () => [h(ProjectHints), h('button', { 'data-hint': 'More', 'aria-label': 'More' }), h('button', { 'data-hint': 'Atlas\nTwo sub-sessions wait' }, 'Atlas'), h('b', { 'data-hint': 'Plain' }, 'Plain')] });
    app.mount(host);
  });

  afterEach(() => {
    app.unmount();
    host.remove();
    vi.useRealTimers();
  });

  const bubble = () => document.querySelector('[role="tooltip"]')?.textContent?.trim();

  async function hover(el: Element, pointerType = 'mouse'): Promise<void> {
    for (const type of ['pointerover', 'pointermove']) {
      const event = new MouseEvent(type, { bubbles: true, clientX: Math.random() * 500, clientY: 5 });
      Object.defineProperty(event, 'pointerType', { value: pointerType });
      el.dispatchEvent(event);
      await nextTick();
    }
    await vi.advanceTimersByTimeAsync(200);
  }

  it('shows what cannot be read in place, once per element, and leaves out what can', async () => {
    const [more, atlas] = host.querySelectorAll('button');
    await hover(document.body);
    await hover(more!);
    expect(bubble()).toBe('More');
    await hover(atlas!);
    expect(bubble()).toBe('Two sub-sessions wait');
    expect(document.querySelectorAll('[role="tooltip"]')).toHaveLength(1);
    await hover(host.querySelector('b')!);
    expect(bubble()).toBeUndefined();
  });

  it('closes on a click, on Escape and with its element, and stays closed for touch', async () => {
    const [more, atlas] = host.querySelectorAll('button');
    await hover(more!);
    more!.click();
    await nextTick();
    expect(bubble()).toBeUndefined();
    await hover(more!);
    expect(bubble()).toBeUndefined();
    await hover(atlas!);
    expect(bubble()).toBeDefined();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    expect(bubble()).toBeUndefined();
    await hover(more!);
    expect(bubble()).toBe('More');
    more!.remove();
    await nextTick();
    await nextTick();
    expect(bubble()).toBeUndefined();
    await hover(atlas!, 'touch');
    expect(bubble()).toBeUndefined();
  });
});

describe('native tooltips in project views', () => {
  const RENDERER = resolve(import.meta.dirname, '../../../src/renderer');
  const FOLDERS = ['features/projects', 'components/projects'];
  const FILES = [
    'features/chat/ActivityLine.vue', 'features/chat/PeerIcon.vue', 'features/chat/ProjectMessage.vue', 'features/chat/ProjectMessageTurn.vue',
    'features/chat/QuestionStrip.vue', 'features/chat/tool-calls/ProjectThreadTool.vue', 'features/sidebar/ProjectMenu.vue',
    'features/sidebar/ProjectRows.vue', 'features/worktree/GlobalProjectWorktrees.vue', 'features/worktree/ManageProjectWorktreeRow.vue',
  ];
  const LEFT = ['features/projects/InstructionsSection.vue: <IconButton>', 'features/projects/empty/ProjectEmpty.vue: <IconButton>'];

  function takesTitle(file: string, script: string, tag: string): boolean {
    const from = [...script.matchAll(/import\s+(\w+)?[^;]*?from '([^']+)'/g)].find((match) => match[1] === tag)?.[2];
    const source = from?.endsWith('.vue') ? resolve(dirname(file), from) : join(RENDERER, 'ui/components/ui', `${tag}.vue`);
    return /\btitle\??:/.test(parse(readFileSync(source, 'utf8')).descriptor.scriptSetup?.content ?? '');
  }

  interface TemplateNode { type: number; tag?: string; props?: { name: string; arg?: { content?: string } }[]; children?: unknown }

  function nativeTitles(file: string): string[] {
    const { descriptor } = parse(readFileSync(file, 'utf8'));
    const script = descriptor.scriptSetup?.content ?? '';
    const found: string[] = [];
    const visit = ({ tag, props = [], children }: TemplateNode): void => {
      if (tag !== undefined) {
        const titled = props.some((prop) => prop.name === 'title' || (prop.name === 'bind' && prop.arg?.content === 'title'));
        const component = /^[A-Z]/.test(tag);
        if (tag === 'title' || (titled && tag !== 'iframe' && !(component && takesTitle(file, script, tag)))) found.push(`${relative(RENDERER, file)}: <${tag}>`);
      }
      if (Array.isArray(children)) (children as TemplateNode[]).forEach(visit);
    };
    if (descriptor.template?.ast) visit(descriptor.template.ast as unknown as TemplateNode);
    return found;
  }

  it('has none: use data-hint, or tooltip on an IconButton', () => {
    const files = [
      ...FOLDERS.flatMap((folder) => readdirSync(join(RENDERER, folder), { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.vue')).map((name) => join(RENDERER, folder, name))),
      ...FILES.map((name) => join(RENDERER, name)),
    ];
    expect(files.flatMap(nativeTitles).filter((found) => !LEFT.includes(found))).toEqual([]);
  });
});
