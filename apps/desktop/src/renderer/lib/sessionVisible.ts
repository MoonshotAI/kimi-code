import { reportStartupMilestone } from './startupMilestones';

const GIVE_UP_MS = 60_000;
const SAMPLE_POINTS = [0.1, 0.3, 0.5, 0.7, 0.9];

interface ShownSession {
  readonly turns: number;
  readonly chars: number;
}

function shownSession(): ShownSession | undefined {
  const pane = document.querySelector<HTMLElement>('.chat-scroll');
  if (pane === null) return undefined;
  const turns = pane.querySelectorAll<HTMLElement>('.turn-anchor[data-turn-id]');
  const last = turns[turns.length - 1];
  const chars = last?.textContent?.trim().length ?? 0;
  if (last === undefined || chars === 0) return undefined;
  const view = pane.getBoundingClientRect();
  const box = last.getBoundingClientRect();
  const top = Math.max(view.top, box.top);
  const height = Math.min(view.bottom, box.bottom) - top;
  if (height < 8) return undefined;
  const x = box.left + Math.min(box.width / 2, 40);
  const uncovered = SAMPLE_POINTS.some((point) => {
    const hit = document.elementFromPoint(x, top + height * point);
    return hit !== null && last.contains(hit);
  });
  return uncovered ? { turns: turns.length, chars } : undefined;
}

export function watchSessionVisible(): void {
  const startedAt = performance.now();
  const check = (): void => {
    const shown = shownSession();
    if (shown === undefined) {
      if (performance.now() - startedAt < GIVE_UP_MS) requestAnimationFrame(check);
      return;
    }
    requestAnimationFrame(() => setTimeout(() => {
      reportStartupMilestone('session-visible', `painted=${Date.now()} turns=${shown.turns} chars=${shown.chars}`);
    }, 0));
  };
  requestAnimationFrame(check);
}
