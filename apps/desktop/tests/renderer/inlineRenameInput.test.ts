// @vitest-environment jsdom
import { computed, createApp, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import InlineRenameInput from '../../src/renderer/components/projects/InlineRenameInput.vue';
import ProjectChatHeader from '../../src/renderer/components/projects/ProjectChatHeader.vue';
import { ProjectShellKey, type ProjectShell } from '../../src/renderer/components/projects/useProjectShell';
import { clientPinia } from '../../src/renderer/client/stores';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey, resetImeComposition } from '../../src/renderer/ui';
import { getIcon, type IconName } from '../../src/renderer/ui/icons/icons';

let app: App | null = null;
let host: HTMLElement | null = null;

function mountField(initial = 'Tower Projects', maxlength?: number) {
  const values: string[] = [];
  const events: string[] = [];
  host = document.createElement('div');
  document.body.append(host);
  const model = ref(initial);
  app = createApp({
    components: { InlineRenameInput },
    template: `<InlineRenameInput v-model="model" label="Rename" :maxlength="maxlength" @submit="events.push('submit')" @cancel="events.push('cancel')" @blur="events.push('blur')" />`,
    setup() {
      return { model, maxlength, events };
    },
  });
  app.mount(host);
  const el = host.querySelector<HTMLElement>('.inline-rename')!;
  return { el, model, values, events };
}

function paste(el: HTMLElement, plain: string, html?: string): Event {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', {
    value: { getData: (type: string) => (type === 'text/plain' ? plain : type === 'text/html' ? (html ?? '') : '') },
  });
  el.dispatchEvent(event);
  return event;
}

function drop(el: HTMLElement, plain: string): Event {
  const event = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', {
    value: { types: ['text/plain'], getData: (type: string) => (type === 'text/plain' ? plain : '') },
  });
  el.dispatchEvent(event);
  return event;
}

function beforeInput(el: HTMLElement, inputType: string, data: string | null = null): InputEvent {
  const event = new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType, data });
  el.dispatchEvent(event);
  return event;
}

function setSelection(el: HTMLElement, start: number, end = start): void {
  el.focus();
  const textNode = el.firstChild ?? el.appendChild(document.createTextNode(''));
  const range = document.createRange();
  range.setStart(textNode, start);
  range.setEnd(textNode, end);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

function key(el: HTMLElement, keyName: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: keyName, bubbles: true, cancelable: true, ...init });
  el.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  document.body.innerHTML = '';
  resetImeComposition();
});

afterEach(() => {
  app?.unmount();
  app = null;
  host?.remove();
  host = null;
  resetImeComposition();
});

describe('InlineRenameInput', () => {
  it('uses contenteditable plaintext-only as an accessible single-line textbox', () => {
    const { el } = mountField('Hello');
    expect(el.getAttribute('contenteditable')).toBe('plaintext-only');
    expect(el.getAttribute('role')).toBe('textbox');
    expect(el.getAttribute('aria-multiline')).toBe('false');
    expect(el.getAttribute('aria-label')).toBe('Rename');
    expect(el.textContent).toBe('Hello');
  });

  it('pastes plain text only, stripping line breaks, rich text and control characters', () => {
    const { el, model } = mountField('abc');
    setSelection(el, 0, 3);

    const pasted = paste(el, 'A\r\nB\nC\t\u0000\u0007D，。！？', '<b>A</b><div>B</div>');
    expect(pasted.defaultPrevented).toBe(true);
    expect(el.innerHTML).not.toContain('<b>');
    expect(el.textContent).toBe('ABCD，。！？');
    expect(model.value).toBe('ABCD，。！？');
  });

  it('stops dropped text from bubbling or becoming multiline', () => {
    const { el, model } = mountField('start');
    setSelection(el, 5);
    const outerDrop = vi.fn();
    document.body.addEventListener('drop', outerDrop);
    const event = drop(el, 'x\ny\r\nz\u000b');
    expect(event.defaultPrevented).toBe(true);
    expect(outerDrop).not.toHaveBeenCalled();
    document.body.removeEventListener('drop', outerDrop);
    expect(el.textContent).toBe('startxyz');
    expect(model.value).toBe('startxyz');
  });

  it('blocks paragraph, line-break and formatting beforeinput commands', () => {
    const { el } = mountField('keep');
    expect(beforeInput(el, 'insertParagraph').defaultPrevented).toBe(true);
    expect(beforeInput(el, 'insertLineBreak').defaultPrevented).toBe(true);
    expect(beforeInput(el, 'formatBold').defaultPrevented).toBe(true);
    expect(el.textContent).toBe('keep');
  });

  it('emits submit on Enter and cancel on Escape, but leaves IME composition keys alone', () => {
    const { el, events } = mountField();
    const outerKey = vi.fn();
    document.body.addEventListener('keydown', outerKey);

    key(el, 'Enter', { isComposing: true });
    key(el, 'Escape', { keyCode: 229 });
    expect(events).toEqual([]);

    resetImeComposition();
    key(el, 'Enter');
    key(el, 'Escape');
    expect(events).toEqual(['submit', 'cancel']);
    expect(outerKey).toHaveBeenCalledTimes(2);
    document.body.removeEventListener('keydown', outerKey);
  });

  it('caps pasted length at maxlength', () => {
    const { el, model } = mountField('12345', 8);
    setSelection(el, 5);
    paste(el, 'abcdef\ngh');
    expect(el.textContent).toBe('12345abc');
    expect(model.value).toBe('12345abc');
  });
});

function mountProjectHeader(name = 'Tower Projects', locale: 'zh' | 'en' = 'zh') {
  const shell = {
    projectId: ref('p1'),
    name: ref(name),
    look: computed(() => ({ icon: undefined, color: undefined })),
    threads: ref([]),
    panelOpen: ref(false),
    openSettings: vi.fn(),
    renameProject: vi.fn().mockResolvedValue(undefined),
    archiveProject: vi.fn(),
    deletingId: ref<string | null>(null),
  } as unknown as ProjectShell;

  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    components: { ProjectChatHeader },
    template: '<ProjectChatHeader />',
  });
  app.use(clientPinia);
  app.use(createKimiI18n({ locale }));
  app.provide(IconResolverKey, (icon: string) => getIcon(icon as IconName)?.component);
  app.provide(ProjectShellKey, shell);
  app.mount(host);
  return { shell, host };
}

async function openProjectRename(hostEl: HTMLElement): Promise<HTMLElement> {
  hostEl.querySelector<HTMLButtonElement>('.project-head-more')!.click();
  await vi.waitFor(() => {
    expect(document.querySelector<HTMLElement>('[data-project-action="rename"]')).not.toBeNull();
  });
  document.querySelector<HTMLElement>('[data-project-action="rename"]')!.click();
  await nextTick();
  const field = hostEl.querySelector<HTMLElement>('.project-head-rename')!;
  expect(field).not.toBeNull();
  return field;
}

describe('ProjectChatHeader inline rename', () => {
  it('saves trimmed single-line name on Enter and cancels on Escape', async () => {
    const { shell, host: h } = mountProjectHeader();
    const field = await openProjectRename(h);
    expect(field.getAttribute('contenteditable')).toBe('plaintext-only');
    setSelection(field, 0, field.textContent!.length);

    paste(field, '  新名字\n（已整理）  ');
    key(field, 'Enter');
    await nextTick();
    expect(shell.renameProject).toHaveBeenCalledTimes(1);
    expect(shell.renameProject).toHaveBeenCalledWith('p1', '新名字（已整理）');
    expect(h.querySelector('.project-head-rename')).toBeNull();

    const field2 = await openProjectRename(h);
    setSelection(field2, 0, field2.textContent!.length);
    paste(field2, '不会保存');
    key(field2, 'Escape');
    await nextTick();
    expect(shell.renameProject).toHaveBeenCalledTimes(1);
    expect(h.querySelector('.project-head-rename')).toBeNull();
  });

  it('closes without saving on empty name or blur-with-unchanged name, saves on blur when changed', async () => {
    const { shell, host: h } = mountProjectHeader();
    const field = await openProjectRename(h);
    field.textContent = '   ';
    field.dispatchEvent(new InputEvent('input', { bubbles: true }));
    key(field, 'Enter');
    await nextTick();
    expect(shell.renameProject).not.toHaveBeenCalled();
    expect(h.querySelector('.project-head-rename')).toBeNull();

    const field2 = await openProjectRename(h);
    field2.dispatchEvent(new FocusEvent('blur', { bubbles: false }));
    await nextTick();
    expect(shell.renameProject).not.toHaveBeenCalled();

    const field3 = await openProjectRename(h);
    field3.textContent = 'Blur Save';
    field3.dispatchEvent(new InputEvent('input', { bubbles: true }));
    field3.dispatchEvent(new FocusEvent('blur', { bubbles: false }));
    await nextTick();
    expect(shell.renameProject).toHaveBeenCalledWith('p1', 'Blur Save');
  });
});
