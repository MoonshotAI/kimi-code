import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildAttachmentMediaPopover, buildMentionPathTooltip, startMentionTooltip } from '../../src/transcript/mentionTooltip';

let stop: (() => void) | undefined;
let pills: HTMLElement[] = [];
let pointerX = 0;

function makePill(className: string, dataset: Record<string, string>): HTMLElement {
  const pill = document.createElement('span');
  pill.className = className;
  for (const [key, value] of Object.entries(dataset)) pill.dataset[key] = value;
  document.body.append(pill);
  pills.push(pill);
  return pill;
}

function hover(pill: HTMLElement): void {
  for (let round = 0; round < 3; round += 1) {
    pointerX += 10;
    pill.dispatchEvent(new PointerEvent('pointermove', { clientX: pointerX, clientY: pointerX, bubbles: true }));
  }
}

async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(5);
}

beforeEach(() => {
  pills = [];
  vi.useFakeTimers();
  vi.stubGlobal('getComputedStyle', () => ({
    getPropertyValue: (name: string) => (name === '--duration-tooltip' ? '0ms' : ''),
    columnGap: '0px',
    overflowX: 'visible',
  }));
});

afterEach(() => {
  stop?.();
  stop = undefined;
  for (const pill of pills) pill.remove();
  pills = [];
  document.getElementById('mention-tip')?.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('mention tooltip host promises', () => {
  it('removes the spinner when the path probe rejects', async () => {
    const pill = makePill('mention-pill', {
      mentionKind: 'file',
      mentionName: 'a.ts',
      mentionPath: '/repo/a.ts',
    });
    stop = startMentionTooltip({ probePath: () => Promise.reject(new Error('probe failed')) });

    hover(pill);
    await settle();

    expect(document.getElementById('mention-tip')).not.toBeNull();
    expect(document.querySelector('#mention-tip .mention-tip-spinner')).toBeNull();
  });

  it('shows the unavailable placeholder when the preview URL request rejects', async () => {
    const pill = makePill('attachment-pill', {
      attachmentId: 'a1',
      attachmentKind: 'image',
      attachmentName: 'shot.png',
      attachmentFileId: 'file-1',
    });
    stop = startMentionTooltip({
      resolveAttachmentPreviewUrl: () => Promise.reject(new Error('preview failed')),
    });

    hover(pill);
    await settle();

    expect(document.querySelector('#mention-tip .mention-tip-media-hint')?.textContent).toBe('unavailable');
  });
});

describe('mention tooltip probe cache', () => {
  it('bounds the cache so the oldest probed paths are probed again', async () => {
    const probed: string[] = [];
    stop = startMentionTooltip({
      probePath: (path) => {
        probed.push(path);
        return Promise.resolve(true);
      },
    });
    const targets = Array.from({ length: 300 }, (_, index) =>
      makePill('mention-pill', {
        mentionKind: 'file',
        mentionName: `f${index}.ts`,
        mentionPath: `/repo/f${index}.ts`,
      }),
    );
    for (const pill of targets) {
      hover(pill);
      await settle();
    }
    expect(probed).toHaveLength(300);

    probed.length = 0;
    hover(targets[0]!);
    await settle();

    expect(probed).toEqual(['/repo/f0.ts']);
  });
});

describe('mention path tooltip copy feedback', () => {
  it('keeps the feedback of the second copy when the path is copied twice in a row', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => {} } });
    try {
      const tooltip = buildMentionPathTooltip('/repo/a.ts');
      const button = tooltip.querySelector<HTMLButtonElement>('button.mention-tip-copy')!;
      const copyIcon = button.innerHTML;
      document.body.append(tooltip);

      button.click();
      await vi.advanceTimersByTimeAsync(0);
      const checkIcon = button.innerHTML;
      expect(checkIcon).not.toBe(copyIcon);

      vi.advanceTimersByTime(400);
      button.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(button.innerHTML).toBe(checkIcon);

      // 1000 ms after the first copy: its timer must not clear the second copy's feedback.
      vi.advanceTimersByTime(600);
      expect(button.innerHTML).toBe(checkIcon);

      vi.advanceTimersByTime(500);
      expect(button.innerHTML).toBe(copyIcon);

      tooltip.remove();
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });
});

describe('attachment popover copy feedback', () => {
  it('keeps the feedback of the second copy when the value is copied twice in a row', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => {} } });
    try {
      const { root } = buildAttachmentMediaPopover(
        { kind: 'image', name: 'shot.png', copyValue: '/repo/shot.png' },
        { copyLabel: 'Copy path' },
      );
      const button = root.querySelector<HTMLButtonElement>('button.mention-tip-media-open')!;
      const copyIcon = button.innerHTML;
      document.body.append(root);

      button.click();
      await vi.advanceTimersByTimeAsync(0);
      const checkIcon = button.innerHTML;
      expect(checkIcon).not.toBe(copyIcon);

      vi.advanceTimersByTime(400);
      button.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(button.innerHTML).toBe(checkIcon);

      // 1000 ms after the first copy: its timer must not clear the second copy's feedback.
      vi.advanceTimersByTime(600);
      expect(button.innerHTML).toBe(checkIcon);

      vi.advanceTimersByTime(500);
      expect(button.innerHTML).toBe(copyIcon);

      root.remove();
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });
});
