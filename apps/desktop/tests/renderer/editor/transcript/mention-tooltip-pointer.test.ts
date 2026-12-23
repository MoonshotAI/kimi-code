// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inAppTooltipOpen } from '../../../../src/renderer/core/composables/tooltipStack';
import { startMentionTooltip, type LinkCardMount } from '../../../../src/renderer/editor/transcript/mentionTooltip';
import { buildLinkPill, linkAttrsFromElement } from '../../../../src/renderer/editor/features/link/pill';
import { LINK_SITE_KINDS, type LinkAttrs } from '../../../../src/renderer/editor/features/link/url';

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

  function linkCardHost(): { mounts: LinkCardMount[]; disposed: LinkCardMount[]; mountLinkCard: (mount: LinkCardMount) => () => void } {
    const mounts: LinkCardMount[] = [];
    const disposed: LinkCardMount[] = [];
    return {
      mounts,
      disposed,
      mountLinkCard: (mount) => {
        mounts.push(mount);
        const card = document.createElement('div');
        card.className = 'link-card';
        mount.container.append(card);
        return () => { disposed.push(mount); };
      },
    };
  }

  function composerLink(attrs: LinkAttrs, selected = false): { editor: HTMLElement; pill: HTMLElement } {
    const editor = document.createElement('div');
    editor.className = 'ProseMirror ProseMirror-focused';
    editor.tabIndex = 0;
    const pill = buildLinkPill(attrs);
    if (selected) pill.classList.add('ProseMirror-selectednode');
    editor.append(pill);
    document.body.append(editor);
    return { editor, pill };
  }

  it('mounts the host link card for composer links and disposes it when the card hides', async () => {
    vi.useFakeTimers();
    const host = linkCardHost();
    stop?.();
    stop = startMentionTooltip({ mountLinkCard: host.mountLinkCard });
    const attrs: LinkAttrs = { href: 'https://www.kimi.com/chat/abc', label: 'Kimi Chat', kind: 'kimi' };
    const { pill } = composerLink(attrs);

    move(pill, 20, 20);
    await vi.runOnlyPendingTimersAsync();
    expect(host.mounts).toHaveLength(1);
    const [mount] = host.mounts;
    expect(mount).toMatchObject({ attrs, editable: true, initialMode: 'view' });
    const bubble = document.querySelector<HTMLElement>('.mention-tip')!;
    expect(bubble.contains(mount!.container)).toBe(true);
    expect(bubble.classList.contains('mention-tip--card')).toBe(true);
    expect(bubble.getAttribute('role')).toBe('dialog');

    mount!.close();
    expect(bubble.classList.contains('positioned')).toBe(false);
    expect(host.disposed).toEqual([mount]);
  });

  it('keeps the card pinned while the host card is editing', async () => {
    vi.useFakeTimers();
    const host = linkCardHost();
    stop?.();
    stop = startMentionTooltip({ mountLinkCard: host.mountLinkCard });
    const { editor, pill } = composerLink({ href: 'https://example.com/docs', label: 'Docs', kind: 'web' });

    move(pill, 20, 20);
    await vi.runOnlyPendingTimersAsync();
    host.mounts[0]!.setEditing(true);
    move(document.body, 400, 400);
    await vi.runOnlyPendingTimersAsync();
    expect(document.querySelector('.mention-tip.positioned')).not.toBeNull();

    window.dispatchEvent(new Event('resize'));
    expect(document.querySelector('.mention-tip.positioned')).not.toBeNull();
    host.mounts[0]!.close();
    expect(document.querySelector('.mention-tip.positioned')).toBeNull();
    expect(document.activeElement).toBe(editor);
  });

  it('opens the card in edit mode on Enter for a selected link pill without submitting the message', () => {
    const host = linkCardHost();
    stop?.();
    stop = startMentionTooltip({ mountLinkCard: host.mountLinkCard });
    const attrs: LinkAttrs = { href: 'https://github.com/example-org/example-repo/pull/5501', label: '#5501 Add link pills', kind: 'github' };
    const { editor } = composerLink(attrs, true);
    const composerEnter = vi.fn();
    editor.addEventListener('keydown', composerEnter);

    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    editor.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(composerEnter).not.toHaveBeenCalled();
    expect(host.mounts.at(-1)).toMatchObject({ attrs, editable: true, initialMode: 'edit' });
    expect(document.querySelector('.mention-tip.positioned')).not.toBeNull();
  });

  it('leaves Escape inside an editing card to the card itself', async () => {
    vi.useFakeTimers();
    const host = linkCardHost();
    stop?.();
    stop = startMentionTooltip({ mountLinkCard: host.mountLinkCard });
    const { pill } = composerLink({ href: 'https://example.com/docs', label: 'Docs', kind: 'web' });
    move(pill, 20, 20);
    await vi.runOnlyPendingTimersAsync();
    const input = document.createElement('input');
    host.mounts[0]!.container.append(input);
    host.mounts[0]!.setEditing(true);

    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    input.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(false);
    expect(document.querySelector('.mention-tip.positioned')).not.toBeNull();
  });

  it('mounts a read-only card for links rendered in sent messages', async () => {
    vi.useFakeTimers();
    const host = linkCardHost();
    stop?.();
    stop = startMentionTooltip({ mountLinkCard: host.mountLinkCard });
    const pill = buildLinkPill({ href: 'https://example.com/docs', label: 'Docs', kind: 'web' });
    document.body.append(pill);

    move(pill, 20, 20);
    await vi.runOnlyPendingTimersAsync();
    expect(host.mounts[0]).toMatchObject({ editable: false, initialMode: 'view' });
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

  it('registers browser-reference pill preview tooltips in inAppTooltipOpen and releases on dismissal', async () => {
    vi.useFakeTimers();
    expect(inAppTooltipOpen.value).toBe(false);

    const pill = document.createElement('span');
    pill.className = 'mention-pill browser-reference-pill';
    pill.dataset.browserRefLabel = 'Image: Google';
    pill.textContent = 'Image: Google';
    document.body.append(pill);

    move(pill, 24, 24);
    await vi.runOnlyPendingTimersAsync();

    expect(document.querySelector('.mention-tip.positioned')).not.toBeNull();
    expect(inAppTooltipOpen.value).toBe(true);

    document.body.dispatchEvent(new MoveEvent('pointerdown', { bubbles: true, clientX: 400, clientY: 400 }));
    expect(document.querySelector('.mention-tip.positioned')).toBeNull();
    expect(inAppTooltipOpen.value).toBe(false);
  });
});
