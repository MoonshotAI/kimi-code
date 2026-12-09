// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startMentionTooltip } from '../../src/transcript/mentionTooltip';
import { buildLinkPill, linkAttrsFromElement } from '../../src/features/link/pill';
import { LINK_SITE_KINDS, type LinkAttrs } from '../../src/features/link/url';

const MoveEvent: typeof MouseEvent = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;

function move(target: Element, x: number, y: number): void {
  target.dispatchEvent(new MoveEvent('pointermove', { bubbles: true, clientX: x, clientY: y }));
}

function selectedMediaEditor(): { editor: HTMLElement; pill: HTMLElement } {
  const editor = document.createElement('div');
  editor.className = 'ProseMirror ProseMirror-focused';
  editor.tabIndex = 0;
  const pill = document.createElement('span');
  pill.className = 'attachment-pill ProseMirror-selectednode attachment-image';
  pill.dataset.attachmentId = 'att-1';
  pill.dataset.attachmentKind = 'image';
  pill.dataset.attachmentName = 'shot.png';
  editor.append(pill);
  document.body.append(editor);
  return { editor, pill };
}

let stop: (() => void) | null = null;

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
  stop = startMentionTooltip({});
  move(document.body, 1, 1);
  move(document.body, 2, 2);
});

afterEach(() => {
  stop?.();
  stop = null;
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('mention tooltip pointer tracking', () => {
  it('does not scan the whole document on pointer moves while no editor is focused', () => {
    const scan = vi.spyOn(document, 'querySelectorAll');
    move(document.body, 30, 30);
    move(document.body, 31, 32);
    expect(scan).not.toHaveBeenCalled();
  });

  it('still finds the selected media pill inside the focused editor', () => {
    const { editor, pill } = selectedMediaEditor();
    editor.focus();
    expect(document.activeElement).toBe(editor);

    move(editor, 40, 40);

    expect(pill.getAttribute('aria-describedby')).toBeTruthy();
  });

  it('ignores a selected pill inside an editor that is not focused', () => {
    const { editor, pill } = selectedMediaEditor();
    editor.classList.remove('ProseMirror-focused');

    move(editor, 40, 40);

    expect(pill.getAttribute('aria-describedby')).toBeNull();
  });

  it('keeps the selected media tooltip open on document scroll', () => {
    const { editor, pill } = selectedMediaEditor();
    editor.focus();
    move(editor, 40, 40);
    expect(pill.getAttribute('aria-describedby')).toBeTruthy();

    editor.dispatchEvent(new Event('scroll'));

    expect(pill.getAttribute('aria-describedby')).toBeTruthy();
  });

  it('opens same-name skill variants by their own paths and preserves legacy default resolution', () => {
    const skills = [
      { name: 'review-pr', description: 'Primary', path: '/work/code-app/review-pr/SKILL.md' },
      { name: 'review-pr', description: 'Secondary', path: '/work/kimi-code/review-pr/SKILL.md' },
    ];
    const opened: string[] = [];
    stop?.();
    stop = startMentionTooltip({
      resolveSkill: (name, path) => skills.find((skill) => skill.name === name && (path === undefined || skill.path === path)) ?? null,
      openPath: ({ path }) => opened.push(path),
    });
    const pill = document.createElement('a');
    pill.className = 'mention-pill mention-skill';
    pill.dataset.mentionKind = 'skill';
    pill.dataset.mentionName = 'review-pr';
    document.body.append(pill);

    for (const [path, expected] of [
      [skills[1]!.path, skills[1]!.path],
      [skills[0]!.path, skills[0]!.path],
      ['', skills[0]!.path],
    ]) {
      pill.dataset.mentionPath = path;
      pill.click();
      expect(opened.at(-1)).toBe(expected);
    }
    expect(opened).toHaveLength(3);
  });
});

describe('composer link tooltip', () => {
  it('reads back pill attributes for every built-in site kind', () => {
    for (const kind of [...LINK_SITE_KINDS, 'web'] as const) {
      const attrs: LinkAttrs = { href: 'https://example.com/page', label: 'Page title', kind, customLabel: true };
      expect(linkAttrsFromElement(buildLinkPill(attrs)), kind).toEqual(attrs);
    }
  });

  it('shows the edit action for branded links such as Kimi inside the composer', async () => {
    vi.useFakeTimers();
    const openLinkEdit = vi.fn();
    stop?.();
    stop = startMentionTooltip({ openLinkEdit, editLinkLabel: () => 'Edit link' });
    const editor = document.createElement('div');
    editor.className = 'ProseMirror ProseMirror-focused';
    const pill = buildLinkPill({ href: 'https://www.kimi.com/chat/abc', label: 'Kimi Chat', kind: 'kimi' });
    editor.append(pill);
    document.body.append(editor);

    move(pill, 20, 20);
    await vi.runOnlyPendingTimersAsync();
    expect(document.querySelector('.mention-tip')?.classList.contains('mention-tip--card')).toBe(true);
    const editBtn = document.querySelector<HTMLButtonElement>('.link-card .link-card-edit');
    expect(editBtn?.textContent).toBe('Edit link');
    editBtn!.click();
    expect(openLinkEdit).toHaveBeenCalledWith(
      { href: 'https://www.kimi.com/chat/abc', label: 'Kimi Chat' },
      expect.any(Function),
    );
  });

  it('shows display text and URL, and opens the edit dialog on Enter without submitting', async () => {
    vi.useFakeTimers();
    const openLinkEdit = vi.fn();
    stop?.();
    stop = startMentionTooltip({
      openLinkEdit,
      linkTextLabel: () => 'Text:',
      linkUrlLabel: () => 'URL:',
      editLinkLabel: () => 'Edit link',
    });
    const editor = document.createElement('div');
    editor.className = 'ProseMirror ProseMirror-focused';
    editor.tabIndex = 0;
    const pill = buildLinkPill({ href: 'https://github.com/example-org/example-repo/pull/5501', label: '#5501 Add link pills', kind: 'github' });
    pill.classList.add('ProseMirror-selectednode');
    editor.append(pill);
    document.body.append(editor);

    move(pill, 20, 20);
    await vi.runOnlyPendingTimersAsync();
    const values = [...document.querySelectorAll<HTMLElement>('.link-card .link-card-value')].map((el) => el.textContent);
    expect([...document.querySelectorAll('.link-card .link-card-key')].map((el) => el.textContent)).toEqual(['Text:', 'URL:']);
    expect(values).toEqual(['#5501 Add link pills', 'https://github.com/example-org/example-repo/pull/5501']);

    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    editor.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(openLinkEdit).toHaveBeenCalledTimes(1);
    const [attrs, save] = openLinkEdit.mock.calls[0] as [{ href: string; label: string }, (next: LinkAttrs | null) => void];
    expect(attrs).toEqual({ href: 'https://github.com/example-org/example-repo/pull/5501', label: '#5501 Add link pills' });
    expect(typeof save).toBe('function');
  });

  it('hides edit and remove actions for links rendered in sent messages', async () => {
    vi.useFakeTimers();
    stop?.();
    stop = startMentionTooltip({ openLinkEdit: vi.fn() });
    const pill = buildLinkPill({ href: 'https://example.com/docs', label: 'Docs', kind: 'web' });
    document.body.append(pill);

    move(pill, 20, 20);
    await vi.runOnlyPendingTimersAsync();
    expect(document.querySelector('.link-card')).not.toBeNull();
    expect(document.querySelector('.link-card-edit')).toBeNull();
    expect(document.querySelectorAll('.link-card-icon')).toHaveLength(1);
  });
});

describe('URL-only media previews', () => {
  it.each([
    { kind: 'image', url: 'data:image/png;base64,AA==', selector: 'img' },
    { kind: 'video', url: 'https://example.test/demo.mp4', selector: 'video' },
  ])('renders the retained URL for $kind attachments without a file id', async ({ kind, url, selector }) => {
    vi.useFakeTimers();
    const pill = document.createElement('span');
    pill.className = `attachment-pill attachment-${kind}`;
    pill.dataset.attachmentId = 'm1';
    pill.dataset.attachmentKind = kind;
    pill.dataset.attachmentName = kind === 'image' ? 'shot.png' : 'demo.mp4';
    pill.dataset.attachmentUrl = url;
    document.body.append(pill);

    move(pill, 20, 20);
    await vi.runOnlyPendingTimersAsync();

    const preview = document.querySelector<HTMLElement>(`${selector}.mention-tip-media-el`);
    expect(preview?.getAttribute('src')).toBe(url);
    expect(document.querySelector('.mention-tip-media-hint')?.textContent).not.toBe('unavailable');
  });
});
