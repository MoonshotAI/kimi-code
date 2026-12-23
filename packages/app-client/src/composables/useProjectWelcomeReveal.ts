import { reactive } from 'vue';
import type { ChatTurn, TurnBlock } from '@moonshot-ai/app-core/client/types';

const ARMED_TTL_MS = 15_000;
const TICK_MS = 40;
const MS_PER_CHAR = 6;
const MIN_DURATION_MS = 900;
const MAX_DURATION_MS = 2_400;

interface RevealEntry {
  readonly armedAt: number;
  turnId?: string;
  total?: number;
  startedAt?: number;
  shown: number;
}

const entries = reactive(new Map<string, RevealEntry>());
let ticker: ReturnType<typeof setInterval> | null = null;

function now(): number {
  return Date.now();
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function revealDuration(total: number): number {
  return Math.min(MAX_DURATION_MS, Math.max(MIN_DURATION_MS, total * MS_PER_CHAR));
}

function welcomeTurnOf(turns: readonly ChatTurn[]): ChatTurn | undefined {
  if (turns.length !== 1) return undefined;
  const turn = turns[0]!;
  if (turn.role !== 'assistant' || turn.text.trim().length === 0) return undefined;
  if (turn.thinking || (turn.tools?.length ?? 0) > 0 || turn.approval !== undefined) return undefined;
  if (turn.blocks !== undefined && turn.blocks.some((block) => block.kind !== 'text')) return undefined;
  return turn;
}

function stopTickerIfIdle(): void {
  if (ticker === null) return;
  for (const entry of entries.values()) if (entry.startedAt !== undefined) return;
  clearInterval(ticker);
  ticker = null;
}

function tick(): void {
  const at = now();
  for (const [sessionId, entry] of entries) {
    if (entry.startedAt === undefined || entry.total === undefined) continue;
    const progress = (at - entry.startedAt) / revealDuration(entry.total);
    const shown = Math.min(entry.total, Math.ceil(entry.total * progress));
    if (shown >= entry.total) entries.delete(sessionId);
    else if (shown !== entry.shown) entry.shown = shown;
  }
  stopTickerIfIdle();
}

function ensureTicker(): void {
  ticker ??= setInterval(tick, TICK_MS);
}

export function armProjectWelcomeReveal(sessionId: string): void {
  if (prefersReducedMotion()) return;
  entries.set(sessionId, { armedAt: now(), shown: 0 });
}

export function finishProjectWelcomeReveal(sessionId: string): void {
  if (!entries.delete(sessionId)) return;
  stopTickerIfIdle();
}

export function syncProjectWelcomeReveal(sessionId: string, turns: readonly ChatTurn[]): void {
  const entry = entries.get(sessionId);
  if (entry === undefined) return;
  const welcome = welcomeTurnOf(turns);
  if (entry.startedAt === undefined) {
    if (welcome === undefined) {
      if (turns.length > 0 || now() - entry.armedAt > ARMED_TTL_MS) finishProjectWelcomeReveal(sessionId);
      return;
    }
    if (now() - entry.armedAt > ARMED_TTL_MS || prefersReducedMotion()) {
      finishProjectWelcomeReveal(sessionId);
      return;
    }
    entry.turnId = welcome.id;
    entry.total = Array.from(welcome.text).length;
    entry.startedAt = now();
    ensureTicker();
    return;
  }
  if (welcome === undefined || welcome.id !== entry.turnId) finishProjectWelcomeReveal(sessionId);
}

export interface ProjectWelcomeView {
  readonly turns: ChatTurn[];
  readonly revealTurnId: string | null;
}

function partialText(text: string, shown: number): string {
  return Array.from(text).slice(0, shown).join('');
}

export function presentProjectWelcome(sessionId: string, turns: ChatTurn[]): ProjectWelcomeView {
  const entry = entries.get(sessionId);
  if (entry === undefined) return { turns, revealTurnId: null };
  const welcome = welcomeTurnOf(turns);
  if (welcome === undefined) return { turns, revealTurnId: null };
  if (entry.turnId !== undefined && entry.turnId !== welcome.id) return { turns, revealTurnId: null };
  const text = partialText(welcome.text, entry.shown);
  const blocks: TurnBlock[] = [{ kind: 'text', text, streaming: true }];
  return { turns: [{ ...welcome, text, blocks }], revealTurnId: welcome.id };
}

export function resetProjectWelcomeReveals(): void {
  entries.clear();
  stopTickerIfIdle();
}
