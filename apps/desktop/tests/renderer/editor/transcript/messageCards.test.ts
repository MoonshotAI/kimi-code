// @vitest-environment jsdom
import { h, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenPluginLinkKey } from '../../../../src/renderer/core/contracts';
import type { TurnAttachment } from '../../../../src/renderer/core/client/types';
import { serializeAttachment, serializeBrowserReference, serializeMention } from '../../../../src/renderer/editor/model';
import { buildQuoteWireLines, encodeQuoteSourceHeader } from '../../../../src/renderer/editor/model/quoteBlocks';
import ComposerText from '../../../../src/renderer/editor/transcript/ComposerText.vue';
import { startMentionTooltip, type MentionTooltipHost } from '../../../../src/renderer/editor/transcript/mentionTooltip';
import { cleanup, containing, getByRole, getByText, msg, press, queryAllByRole, queryByRole, render, screen, settle, textOf } from '../../features/helpers/dom';

const SKILLS = [
  { name: 'review', description: 'Reviews a change', path: '/ws/.kimi/skills/review/SKILL.md' },
  { name: 'deploy', description: 'Ships a release', path: '/ws/.kimi/skills/deploy/SKILL.md' },
];
const FILES: TurnAttachment[] = [
  { kind: 'file', url: '/files/f_notes', fileId: 'f_notes', name: 'notes.txt', mediaType: 'text/plain', size: 300 },
  { kind: 'image', url: '/files/f_shot', fileId: 'f_shot', sessionId: 's_1', name: 'shot.png', mediaType: 'image/png', size: 3 * 1024 },
  { kind: 'file', url: '/files/f_plan', fileId: 'f_plan', sessionId: 's_1', name: 'plan.pdf', mediaType: 'application/pdf', size: 5 * 1024 * 1024 },
  { kind: 'video', url: '/files/f_demo', fileId: 'f_demo', sessionId: 's_1', name: 'demo.mp4', mediaType: 'video/mp4' },
];

let stop: (() => void) | undefined;
let pointer = 100;
const messageClick = vi.fn();
const writeText = vi.fn<(text: string) => Promise<void>>();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
  writeText.mockReset().mockResolvedValue();
  messageClick.mockReset();
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  stop?.();
  stop = undefined;
  cleanup();
  Reflect.deleteProperty(navigator, 'clipboard');
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function startCards(host: MentionTooltipHost = {}) {
  const openPath = vi.fn<NonNullable<MentionTooltipHost['openPath']>>();
  const openAttachment = vi.fn<NonNullable<MentionTooltipHost['openAttachment']>>();
  stop = startMentionTooltip({
    resolveSkill: (name, path) => SKILLS.find((skill) => skill.name === name && (path === undefined || skill.path === path)),
    openPath,
    openAttachment,
    openSkillLabel: () => msg('mention.openSkill'),
    copyPathLabel: () => msg('mention.copyPath'),
    copyQuoteLabel: () => msg('selection.copyQuote'),
    copyCommentLabel: () => msg('selection.copyComment'),
    quoteBlockLabel: () => msg('selection.quoteLabel'),
    commentBlockLabel: () => msg('selection.comment'),
    mediaFullscreenLabel: () => msg('mention.viewFullscreen'),
    mediaPreviewStateLabel: (state) =>
      msg({ loading: 'mention.mediaPreviewLoading', uploading: 'mention.mediaPreviewUploading', unavailable: 'mention.mediaPreviewUnavailable' }[state]),
    ...host,
  });
  return { openPath, openAttachment };
}

function showMessage(text: string, props: Record<string, unknown> = {}, provide?: Array<[symbol, unknown]>): HTMLElement {
  const { host } = render({ render: () => h('article', { 'data-turn-id': 'turn-1', onClick: messageClick }, [h(ComposerText, { text, attachments: FILES, ...props })]) }, {}, { provide });
  vi.advanceTimersByTime(1);
  return host;
}

function pill(name: string): HTMLElement {
  return getByText(document.querySelector('article')!, name).closest<HTMLElement>('[data-mention-name], [data-attachment-id], [data-quote-text], [data-link-href], [data-browser-ref-id]')!;
}

function move(target: Element, x = (pointer += 7), y = 300): void {
  target.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: x, clientY: y }));
}

async function hover(target: HTMLElement): Promise<void> {
  move(document.body);
  move(document.body);
  move(target);
  await vi.advanceTimersByTimeAsync(150);
}

function pressBack(target: EventTarget): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

function click(target: HTMLElement): boolean {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

const card = () => document.querySelector<HTMLElement>('[role="tooltip"]:not([inert])');
const button = (key: string) => getByRole(card()!, 'button', { name: msg(key) });

describe('files, skills and quotes in a sent message', () => {
  it('shows the full path of a mentioned file and copies it', async () => {
    startCards();
    showMessage('Read [guide.md](docs/guide.md) and [main.ts](src/main.ts)');
    const guide = pill('guide.md');
    move(document.body);
    move(document.body);
    move(guide);
    await vi.advanceTimersByTimeAsync(149);
    expect(card()).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(card()!.textContent).toBe('docs/guide.md');
    expect(guide.getAttribute('aria-describedby')).toBe(card()!.id);

    const copy = button('mention.copyPath');
    const idle = copy.innerHTML;
    copy.click();
    await settle();
    expect(writeText).toHaveBeenCalledExactlyOnceWith('docs/guide.md');
    expect(copy.innerHTML).not.toBe(idle);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(copy.innerHTML).toBe(idle);

    writeText.mockRejectedValue(new Error('denied'));
    copy.click();
    await settle();
    expect(copy.innerHTML).toBe(idle);

    await hover(pill('main.ts'));
    expect(card()!.textContent).toBe('src/main.ts');
    expect(guide.hasAttribute('aria-describedby')).toBe(false);
  });

  it('strikes a mentioned file that is gone and checks a file that exists only once in a while', async () => {
    const answers = new Map<string, (exists: boolean) => void>();
    const probePath = vi.fn((path: string) => new Promise<boolean>((resolve) => { answers.set(path, resolve); }));
    let scope = 's_1';
    startCards({ probePath, probeScope: () => scope });
    showMessage('Read [guide.md](docs/guide.md), [src](src/) and [main.ts](src/main.ts)');
    const struck = (name: string) => pill(name).classList.contains('mention-missing');
    const checking = () => card()!.querySelector('.mention-tip-spinner') !== null;

    await hover(pill('guide.md'));
    expect(probePath).toHaveBeenLastCalledWith('docs/guide.md', 'file');
    expect(checking()).toBe(true);
    press(document.body, 'Escape');
    await hover(pill('guide.md'));
    expect(probePath).toHaveBeenCalledTimes(1);
    expect(checking()).toBe(true);
    answers.get('docs/guide.md')!(false);
    await settle();
    expect(checking()).toBe(false);
    expect([struck('guide.md'), struck('src'), struck('main.ts')]).toEqual([true, false, false]);

    press(document.body, 'Escape');
    await hover(pill('guide.md'));
    await hover(pill('src'));
    expect(probePath).toHaveBeenLastCalledWith(expect.stringMatching(/^src\/?$/), 'folder');
    answers.get('docs/guide.md')!(true);
    await settle();
    expect(struck('guide.md')).toBe(false);
    expect(checking()).toBe(true);
    answers.get(probePath.mock.lastCall![0])!(true);
    await settle();
    expect(checking()).toBe(false);
    expect(struck('src')).toBe(false);
    expect(probePath).toHaveBeenCalledTimes(3);

    press(document.body, 'Escape');
    await hover(pill('src'));
    expect(probePath).toHaveBeenCalledTimes(3);
    expect(checking()).toBe(false);
    await vi.advanceTimersByTimeAsync(31_000);
    await hover(pill('guide.md'));
    expect(probePath).toHaveBeenCalledTimes(4);

    scope = 's_2';
    answers.get('docs/guide.md')!(false);
    await settle();
    expect(struck('guide.md')).toBe(false);
  });

  it('describes a mentioned skill and opens its file', async () => {
    const { openPath } = startCards();
    showMessage(`Use ${serializeMention({ kind: 'skill', name: 'review', path: '' })} then ${serializeMention({ kind: 'skill', name: 'deploy', path: '' })}`);
    await hover(pill('deploy'));
    expect(card()!.textContent).toBe('deployShips a release');
    expect(button('mention.openSkill').querySelector('svg')).not.toBeNull();
    button('mention.openSkill').click();
    expect(openPath).toHaveBeenCalledExactlyOnceWith({ path: SKILLS[1]!.path });
    expect(card()).toBeNull();

    pill('review').click();
    expect(openPath).toHaveBeenLastCalledWith({ path: SKILLS[0]!.path });
    press(pill('deploy'), 'Enter');
    expect(openPath).toHaveBeenLastCalledWith({ path: SKILLS[1]!.path });
    expect(openPath).toHaveBeenCalledTimes(3);
  });

  it('stops offering a skill that is not installed until it comes back', async () => {
    const known: typeof SKILLS = [];
    let loaded = false;
    const { openPath } = startCards({ resolveSkill: (name) => known.find((skill) => skill.name === name), skillsLoaded: () => loaded });
    showMessage(`Use ${serializeMention({ kind: 'skill', name: 'review', path: '' })}`);
    const skill = pill('review');
    await hover(skill);
    expect(card()!.textContent).toBe('review');
    expect(queryAllByRole(card()!, 'button')).toHaveLength(0);
    expect(skill.getAttribute('role')).toBe('button');

    loaded = true;
    skill.click();
    expect(openPath).not.toHaveBeenCalled();
    expect(skill.getAttribute('role')).toBeNull();
    expect(skill.tabIndex).toBe(-1);
    expect(skill.classList.contains('mention-inert')).toBe(true);
    expect(card()).not.toBeNull();
    press(skill, 'Enter');
    expect(card()).toBeNull();

    known.push(SKILLS[0]!);
    await hover(skill);
    expect(card()!.textContent).toBe('reviewReviews a change');
    expect(skill.getAttribute('role')).toBe('button');
    expect(skill.tabIndex).toBe(0);
    expect(skill.classList.contains('mention-inert')).toBe(false);
    skill.click();
    expect(openPath).toHaveBeenCalledExactlyOnceWith({ path: SKILLS[0]!.path });
  });

  it('takes the link off a skill in an answer while the skill is missing', async () => {
    const known: typeof SKILLS = [];
    const { openPath } = startCards({ resolveSkill: (name) => known.find((skill) => skill.name === name) });
    const answer = document.createElement('div');
    answer.innerHTML = '<a class="mention-pill mention-skill" href="#deploy" data-mention-kind="skill" data-mention-name="deploy">deploy</a>';
    document.body.append(answer);
    const link = getByRole(answer, 'link');
    await hover(link);
    expect(link.hasAttribute('href')).toBe(false);
    known.push(SKILLS[1]!);
    press(document.body, 'Escape');
    await hover(link);
    expect(link.getAttribute('href')).toBe('#deploy');
    expect(click(link)).toBe(true);
    expect(openPath).toHaveBeenCalledExactlyOnceWith({ path: SKILLS[1]!.path });
    answer.remove();
  });

  it('names a mentioned session and a plugin entry, and opens the plugin entry', async () => {
    startCards();
    const openPlugin = vi.fn();
    const link = 'kimi-code://plugins/acme-board/task-42';
    showMessage(`From ${serializeMention({ kind: 'session', name: 'Fix login', path: 's_9' })} see [Task 42](${link})`, {}, [[OpenPluginLinkKey as symbol, () => openPlugin]]);
    await hover(pill('Fix login'));
    expect(card()!.textContent).toBe('Fix login');
    await hover(pill('Task 42'));
    expect(card()!.textContent).toBe(`Task 42${link}`);
    expect(click(pill('Task 42'))).toBe(true);
    expect(messageClick).not.toHaveBeenCalled();
    expect(openPlugin.mock.calls).toEqual([[link]]);
    press(pill('Task 42'), 'a');
    expect(openPlugin).toHaveBeenCalledTimes(1);
    press(pill('Task 42'), ' ');
    expect(openPlugin.mock.calls).toEqual([[link], [link]]);
  });

  it('shows where a quote came from and copies the quote and the comment separately', async () => {
    startCards();
    const quote = `from: ${encodeQuoteSourceHeader('src/main.ts')}\n${buildQuoteWireLines('const a = 1;\nconst b = 2;')}`;
    showMessage(`${quote}\n\nRename these please`);
    await hover(getByText(document.querySelector('article')!, containing('const a')).closest<HTMLElement>('[data-quote-text]')!);
    const shown = card()!;
    expect(textOf(shown)).toBe(`src/main.ts ${msg('selection.quoteLabel')} ${msg('selection.copyQuote')} const a = 1; const b = 2; ${msg('selection.comment')} ${msg('selection.copyComment')} Rename these please`);
    button('selection.copyQuote').click();
    button('selection.copyComment').click();
    await settle();
    expect(writeText.mock.calls).toEqual([['const a = 1;\nconst b = 2;'], ['Rename these please']]);

    button('selection.copyQuote').focus();
    expect(press(button('selection.copyQuote'), 'Tab').defaultPrevented).toBe(false);
    expect(pressBack(button('selection.copyComment')).defaultPrevented).toBe(false);
    expect(card()).toBe(shown);
    expect(press(button('selection.copyComment'), 'Tab').defaultPrevented).toBe(true);
    expect(card()).toBeNull();
  });

  it('opens a web link in a new tab, but not from a queued message', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const text = 'See [Docs](https://example.com/docs) and [FAQ](https://example.com/faq)';
    const faq = getByRole(showMessage(text), 'link', { name: 'FAQ (https://example.com/faq)' });
    expect(click(faq)).toBe(true);
    expect(messageClick).not.toHaveBeenCalled();
    press(faq, 'a');
    expect(open).toHaveBeenCalledTimes(1);
    press(faq, 'Enter');
    expect(open.mock.calls).toEqual([
      ['https://example.com/faq', '_blank', 'noopener'],
      ['https://example.com/faq', '_blank', 'noopener'],
    ]);
    const queued = showMessage(text, { interactive: false });
    expect(queryAllByRole(queued, 'link')).toHaveLength(0);
    queued.querySelector<HTMLElement>('[data-link-href]')!.click();
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('opens the page capture behind a browser reference and shows what was captured', async () => {
    startCards();
    const openBrowserReference = vi.fn();
    const reference = (id: string, label: string) => serializeBrowserReference({ refId: id, label });
    const props = {
      browserReferences: [{ id: 'br_1', captureId: 'bc_1', comment: 'Too small' }, { id: 'br_2', captureId: 'bc_2' }],
      openBrowserReference,
    };
    showMessage(`Fix ${reference('br_1', 'Save button')} and ${reference('br_2', 'Header')}`, props);
    const save = getByRole(document.body, 'button', { name: 'Save button Too small' });
    const header = getByRole(document.body, 'button', { name: 'Header' });
    await hover(save);
    expect(card()!.textContent).toBe('Save buttonToo small');
    header.click();
    expect(messageClick).not.toHaveBeenCalled();
    press(save, 'Enter');
    press(save, ' ');
    expect(openBrowserReference.mock.calls).toEqual([['br_2', header], ['br_1', save], ['br_1', save]]);

    openBrowserReference.mockClear();
    const queued = showMessage(reference('br_1', 'Save button'), { ...props, interactive: false });
    queued.querySelector<HTMLElement>('[data-browser-ref-id]')!.click();
    expect(openBrowserReference).not.toHaveBeenCalled();
  });

  it('shows the page, the element and the picture of a capture', async () => {
    startCards();
    const thumbnailUrl = 'data:image/png;base64,iVBORw0KGgo=';
    const capture = (id: string, title: string, target: Record<string, unknown>, attachmentId: string) => ({
      version: 1, id, ordinal: 1, label: title, capturedAt: '2026-03-04T05:06:00', page: { url: `https://example.com/${id}`, title }, target,
      viewport: { width: 800, height: 600, scrollX: 0, scrollY: 0, zoomFactor: 1, devicePixelRatio: 1 },
      screenshot: { attachmentId, crop: { x: 0, y: 0, width: 1, height: 1 }, pixelWidth: 1, pixelHeight: 1 },
    });
    const bounds = { x: 0, y: 0, width: 1, height: 1 };
    showMessage('', {
      snapshot: {
        version: 1,
        doc: { type: 'doc', content: [{ type: 'paragraph', content: [
          { type: 'browser_reference', attrs: { refId: 'br_1', label: 'Save button' } },
          { type: 'browser_reference', attrs: { refId: 'br_2', label: 'Header' } },
        ] }] },
        attachments: [{ attId: 'shot', kind: 'image', name: 'shot.png', key: 'k', refCount: 0, uploading: false, thumbnailUrl }],
        attachmentOrder: [],
        browserReferences: [{ id: 'br_1', captureId: 'bc_1' }, { id: 'br_2', captureId: 'bc_2' }],
        browserCaptures: [
          capture('bc_1', 'Settings', { kind: 'element', tagName: 'button', locator: { selector: '#save' }, bounds }, 'shot'),
          capture('bc_2', 'Home', { kind: 'region', bounds }, 'gone'),
        ],
      },
    });
    await hover(pill('Save button'));
    expect([...card()!.querySelectorAll('div')].slice(1).map((line) => line.textContent)).toEqual(['Save button', 'Settings', 'https://example.com/bc_1', '2026-03-04 05:06', '#save']);
    expect(card()!.querySelector('img')!.getAttribute('src')).toBe(thumbnailUrl);
    expect(card()!.querySelector('img')!.alt).toBe('Save button');
    await hover(pill('Header'));
    expect([...card()!.querySelectorAll('div')].slice(1).map((line) => line.textContent)).toEqual(['Header', 'Home', 'https://example.com/bc_2', '2026-03-04 05:06']);
    expect(card()!.querySelector('img')).toBeNull();
  });
});

describe('attachments in a sent message', () => {
  const attachment = (attId: string, name: string, kind: 'file' | 'image' | 'video', comment?: string) => serializeAttachment({ attId, name, kind, comment });
  const files = `${attachment('1', 'notes.txt', 'file')} ${attachment('2', 'plan.pdf', 'file')}`;
  const media = `${attachment('m1', 'shot.png', 'image')} ${attachment('m2', 'demo.mp4', 'video')}`;

  it('shows the name and size of a file and opens the right one by mouse or keyboard', async () => {
    const { openAttachment } = startCards();
    showMessage(files);
    await hover(pill('plan.pdf'));
    expect(card()!.textContent).toBe('plan.pdf · 5.0 MB');
    expect([...card()!.querySelectorAll('svg')].filter((icon) => icon.closest('button') === null)).toHaveLength(1);
    button('mention.copyPath').click();
    await settle();
    expect(writeText).toHaveBeenCalledExactlyOnceWith('plan.pdf');
    expect(click(pill('plan.pdf'))).toBe(true);
    expect(messageClick).not.toHaveBeenCalled();
    expect(card()).toBeNull();
    press(pill('notes.txt'), 'a');
    expect(openAttachment).toHaveBeenCalledTimes(1);
    press(pill('notes.txt'), 'Enter');
    expect(openAttachment.mock.calls).toEqual([
      [{ url: '/files/f_plan', fileId: 'f_plan', name: 'plan.pdf', mediaType: 'application/pdf', kind: 'file', sessionId: 's_1' }],
      [{ url: '/files/f_notes', fileId: 'f_notes', name: 'notes.txt', mediaType: 'text/plain', kind: 'file', sessionId: undefined }],
    ]);
  });

  it('leaves a click alone when the file can no longer be opened or the message is still queued', () => {
    const { openAttachment, openPath } = startCards();
    showMessage(files, { attachments: [] });
    pill('plan.pdf').click();
    cleanup();
    render({ render: () => h('article', [h('div', { class: 'q-body' }, [h(ComposerText, { text: `${files} ${serializeMention({ kind: 'skill', name: 'review', path: '' })}`, attachments: FILES })])]) });
    pill('plan.pdf').click();
    pill('review').click();
    expect(openAttachment).not.toHaveBeenCalled();
    expect(openPath).not.toHaveBeenCalled();
  });

  it('loads the picture for the card, shows it full screen and frees it afterwards', async () => {
    const previews: Array<(url: string | null) => void> = [];
    const resolveAttachmentPreviewUrl = vi.fn(() => new Promise<string | null>((resolve) => { previews.push(resolve); }));
    const { openAttachment } = startCards({ resolveAttachmentPreviewUrl });
    showMessage(media);
    await hover(pill('shot.png'));
    expect(resolveAttachmentPreviewUrl).toHaveBeenLastCalledWith({ fileId: 'f_shot', sessionId: 's_1', kind: 'image' });
    expect(textOf(card())).toContain(msg('mention.mediaPreviewLoading'));
    expect(textOf(card())).toContain('shot.png · 3 KB');
    previews[0]!('blob:shot');
    await settle();
    expect(card()!.querySelector('img')!.src).toBe('blob:shot');
    expect(textOf(card())).not.toContain(msg('mention.mediaPreviewLoading'));
    button('mention.viewFullscreen').click();
    expect(openAttachment).toHaveBeenCalledExactlyOnceWith({ url: '/files/f_shot', fileId: 'f_shot', name: 'shot.png', mediaType: 'image/png', kind: 'image', sessionId: 's_1' });
    expect(card()).toBeNull();
    expect(vi.mocked(URL.revokeObjectURL).mock.calls).toEqual([['blob:shot']]);

    await hover(pill('demo.mp4'));
    await hover(pill('shot.png'));
    previews[1]!('blob:late-video');
    await settle();
    expect(card()!.querySelector('video')).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenLastCalledWith('blob:late-video');
    previews[2]!(null);
    await settle();
    expect(textOf(card())).toContain(msg('mention.mediaPreviewUnavailable'));
    expect(card()!.querySelector('img')).toBeNull();
  });

  it('plays a video with controls and without sound, and says when it cannot be shown', async () => {
    startCards();
    showMessage(media);
    await hover(pill('demo.mp4'));
    const video = card()!.querySelector('video')!;
    expect(video.src).toContain('/files/f_demo');
    expect([video.muted, video.controls]).toEqual([true, true]);
    video.dispatchEvent(new Event('error'));
    expect(card()!.querySelector('video')).toBeNull();
    expect(textOf(card())).toContain(msg('mention.mediaPreviewUnavailable'));

    await hover(pill('shot.png'));
    card()!.querySelector('img')!.dispatchEvent(new Event('error'));
    expect(textOf(card())).toContain(msg('mention.mediaPreviewUnavailable'));
  });

  it('copies the name of a picture and the comment written on it', async () => {
    startCards();
    showMessage(attachment('m1', 'shot.png', 'image', 'The logo is cut off'));
    await hover(document.querySelector<HTMLElement>('[data-attachment-id]')!);
    const copy = button('mention.copyPath');
    const idle = copy.innerHTML;
    copy.click();
    await settle();
    expect(copy.innerHTML).not.toBe(idle);
    expect(textOf(copy)).toBe(msg('mention.copyPath'));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(copy.innerHTML).toBe(idle);
    expect(textOf(card())).toContain(`${msg('selection.comment')} ${msg('selection.copyComment')} The logo is cut off`);
    button('selection.copyComment').click();
    await settle();
    expect(writeText.mock.calls).toEqual([['shot.png'], ['The logo is cut off']]);
  });
});

describe('a message that is drawn again', () => {
  const picture = serializeAttachment({ attId: 'm1', name: 'shot.png', kind: 'image' });

  it.each([
    ['keeps the picture open while the pointer is still on it', () => pill('shot.png'), true],
    ['closes the picture when something else is now under the pointer', () => document.body, false],
  ])('%s', async (_name, underPointer, open) => {
    startCards();
    const text = ref(`${picture} first draft`);
    const attachments = ref(FILES);
    let column = 500;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.matches('[data-attachment-id]') ? new DOMRect(column, 400, 60, 20) : new DOMRect();
    });
    render({ render: () => h('article', { 'data-turn-id': 'turn-1', key: text.value }, [h(ComposerText, { text: text.value, attachments: attachments.value })]) });
    const before = pill('shot.png');
    await hover(before);
    const shown = () => card() && { place: card()!.style.left, details: textOf(card()).split(' · ')[1]?.split(' ').slice(0, 2).join(' ') };
    expect(shown()).toEqual({ place: '530px', details: '3 KB' });
    document.elementFromPoint = (x, y) => (x === pointer && y === 300 ? underPointer() : null);
    column = 700;
    attachments.value = FILES.map((file) => (file.fileId === 'f_shot' ? { ...file, size: 4 * 1024 } : file));
    text.value = `${picture} second draft`;
    await settle();
    expect(pill('shot.png')).not.toBe(before);
    expect(card() !== null).toBe(open);
    expect(shown()).toEqual(open ? { place: '730px', details: '4 KB' } : null);
    expect(pill('shot.png').hasAttribute('aria-describedby')).toBe(open);
    document.elementFromPoint = () => null;
    document.body.append(document.createElement('hr'));
    await settle();
    expect(card() !== null).toBe(open);
    document.querySelector('hr')!.remove();
    Reflect.deleteProperty(document, 'elementFromPoint');
  });
});

describe('leaving a card', () => {
  const open = async (): Promise<HTMLElement> => {
    startCards();
    showMessage('Read [guide.md](docs/guide.md) and [main.ts](src/main.ts)');
    pill('guide.md').tabIndex = 0;
    await hover(pill('guide.md'));
    expect(card()).not.toBeNull();
    return pill('guide.md');
  };

  it('stays while the pointer is on the card and closes shortly after it leaves', async () => {
    await open();
    move(card()!);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(card()).not.toBeNull();
    move(document.body);
    await vi.advanceTimersByTimeAsync(100);
    expect(card()).not.toBeNull();
    move(card()!);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(card()).not.toBeNull();
    move(document.body);
    await vi.advanceTimersByTimeAsync(120);
    expect(card()).toBeNull();
  });

  it('does not open for a pill the pointer only passes over, nor close when Tab is pressed elsewhere', async () => {
    startCards();
    showMessage('Read [guide.md](docs/guide.md) and [main.ts](src/main.ts)');
    move(document.body);
    move(document.body);
    move(pill('guide.md'));
    await vi.advanceTimersByTimeAsync(100);
    pill('guide.md').dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
    await vi.advanceTimersByTimeAsync(60);
    expect(card()).toBeNull();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(card()).toBeNull();

    await hover(pill('main.ts'));
    expect(press(document.body, 'Tab').defaultPrevented).toBe(false);
    expect(card()!.textContent).toBe('src/main.ts');
  });

  it('stays while the pointer crosses the gap between the pill and its card', async () => {
    const guide = await open();
    guide.getBoundingClientRect = () => new DOMRect(500, 400, 60, 20);
    card()!.getBoundingClientRect = () => new DOMRect(480, 360, 100, 32);
    guide.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
    move(document.body, 530, 396);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(card()).not.toBeNull();
    guide.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(card()).not.toBeNull();
    move(document.body, 530, 300);
    await vi.advanceTimersByTimeAsync(120);
    expect(card()).toBeNull();
  });

  it('moves to the next pill at once and drops the card with the message', async () => {
    const guide = await open();
    guide.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
    move(pill('main.ts'));
    await vi.advanceTimersByTimeAsync(0);
    expect(card()!.textContent).toBe('src/main.ts');
    document.querySelector('article')!.remove();
    await settle();
    expect(card()).toBeNull();
  });

  it('can be used from the keyboard and gives the focus back', async () => {
    const guide = await open();
    guide.focus();
    const copy = () => button('mention.copyPath');
    press(card()!, 'ArrowDown');
    expect(card()).not.toBeNull();
    expect(pressBack(guide).defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(guide);
    expect(press(guide, 'Tab').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(copy());
    press(copy(), 'ArrowDown');
    press(document.body, 'ArrowDown');
    expect(card()).not.toBeNull();
    expect(press(copy(), 'Tab').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(guide);
    expect(card()).toBeNull();

    await hover(pill('main.ts'));
    await hover(guide);
    press(guide, 'Tab');
    pressBack(copy());
    expect(document.activeElement).toBe(guide);
    expect(card()).toBeNull();

    await hover(pill('main.ts'));
    await hover(guide);
    press(guide, 'Tab');
    expect(press(copy(), 'Escape').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(guide);
    expect(card()).toBeNull();
    expect(press(guide, 'Escape').defaultPrevented).toBe(false);
    guide.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(guide);
  });

  it('opens for a focused pill and closes when the focus moves on', async () => {
    startCards();
    showMessage(`Use ${serializeMention({ kind: 'skill', name: 'review', path: '' })}`);
    const skill = pill('review');
    skill.focus();
    await vi.advanceTimersByTimeAsync(150);
    expect(card()!.textContent).toContain('Reviews a change');
    skill.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: button('mention.openSkill') }));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(card()).not.toBeNull();
    button('mention.openSkill').dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: skill }));
    expect(card()).not.toBeNull();
    button('mention.openSkill').dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body }));
    expect(card()).toBeNull();

    skill.blur();
    skill.focus();
    await vi.advanceTimersByTimeAsync(150);
    expect(card()).not.toBeNull();
    skill.blur();
    await vi.advanceTimersByTimeAsync(120);
    expect(card()).toBeNull();
  });

  it.each([
    ['typing', () => press(document.body, 'a')],
    ['pressing elsewhere', () => document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))],
    ['resizing the window', () => window.dispatchEvent(new Event('resize'))],
    ['switching to another window', () => window.dispatchEvent(new Event('blur'))],
    ['moving the pointer out of the window', () => document.documentElement.dispatchEvent(new MouseEvent('pointerleave'))],
  ])('closes at once when the user is %s', async (_name, act) => {
    await open();
    card()!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    expect(card()).not.toBeNull();
    act();
    expect(card()).toBeNull();
    expect(queryByRole(document.body, 'tooltip')?.hasAttribute('inert')).toBe(true);
    expect(screen.queryAllByRole('dialog')).toHaveLength(0);
  });
});
