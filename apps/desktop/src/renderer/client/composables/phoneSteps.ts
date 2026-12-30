import { computed, nextTick, onScopeDispose, shallowRef, watch, type Ref } from 'vue';

const STATE_KEY = 'kimiTowerStep';
const LIST = 'list';
const POP_TIMEOUT_MS = 1000;

export interface PhonePanelPlace {
  tab?: string;
  threadId?: string;
  details?: unknown;
}

interface Step {
  path: string;
  at: string;
  under: string[];
}

interface Overlay {
  leave: () => unknown;
}

export interface PhoneStepsOptions {
  active: Readonly<Ref<boolean>>;
  sessionId: Readonly<Ref<string | undefined>>;
  place: Readonly<Ref<PhonePanelPlace | undefined>>;
  restore: (place: PhonePanelPlace) => void;
}

const overlays = shallowRef<readonly Overlay[]>([]);
let whereNow: (() => string) | undefined;
let popping: Promise<void> | undefined;
let endPop: (() => void) | undefined;

function readStep(): Step | undefined {
  if (typeof window === 'undefined') return undefined;
  const step = (window.history.state as Record<string, unknown> | null)?.[STATE_KEY] as Step | undefined;
  return step?.path === window.location.pathname ? step : undefined;
}

function writeStep(mode: 'push' | 'replace', at: string, under: string[]): void {
  const step: Step = { path: window.location.pathname, at, under };
  const state = { ...(window.history.state as Record<string, unknown> | null), [STATE_KEY]: step };
  if (mode === 'push') window.history.pushState(state, '');
  else window.history.replaceState(state, '');
}

function goBack(steps: number): void {
  popping = new Promise((resolve) => {
    const timer = setTimeout(() => endPop?.(), POP_TIMEOUT_MS);
    endPop = () => {
      clearTimeout(timer);
      popping = undefined;
      endPop = undefined;
      resolve();
    };
  });
  window.history.go(-steps);
}

export function phoneStepBack(): boolean {
  if ((readStep()?.under.length ?? 0) === 0) return false;
  window.history.back();
  return true;
}

export function phoneArrivedFromList(): void {
  if (whereNow !== undefined) writeStep('replace', whereNow(), [LIST]);
}

export async function phoneStepsSettled(): Promise<void> {
  await nextTick();
  await popping;
}

export async function phoneLeaveToList(): Promise<void> {
  await phoneStepsSettled();
  const step = readStep();
  if (step?.under[0] !== LIST) return;
  goBack(step.under.length);
  await popping;
}

export function useBackStep(isOpen: () => boolean, leave: () => unknown): void {
  const overlay: Overlay = { leave };
  const drop = (): void => {
    if (overlays.value.includes(overlay)) overlays.value = overlays.value.filter((item) => item !== overlay);
  };
  watch(isOpen, (open) => {
    drop();
    if (open) overlays.value = [...overlays.value, overlay];
  }, { immediate: true, flush: 'sync' });
  onScopeDispose(drop);
}

function depthOf(at: string): number {
  const { place, overlays: open } = JSON.parse(at) as { place: PhonePanelPlace | null; overlays: number };
  let panel = 0;
  if (place?.tab !== undefined) {
    const isRoot = place.tab === 'project-threads' || place.tab === 'project-details';
    panel = isRoot ? (place.threadId !== undefined || place.details !== undefined ? 2 : 1) : 3;
  }
  return open * 10 + panel;
}

export function usePhoneSteps({ active, sessionId, place, restore }: PhoneStepsOptions): void {
  const here = computed(() => JSON.stringify({ place: place.value ?? null, overlays: overlays.value.length }));

  whereNow = () => here.value;

  function follow(before: string | undefined): void {
    const now = here.value;
    let step = readStep();
    if (step === undefined) {
      if (place.value === undefined && overlays.value.length === 0) return;
      step = { path: window.location.pathname, at: before ?? now, under: [] };
      writeStep('replace', step.at, step.under);
    }
    if (step.at === now) return;
    const known = step.under.lastIndexOf(now);
    if (known >= 0) {
      goBack(step.under.length - known);
      return;
    }
    const deeper = depthOf(now) - depthOf(step.at);
    if (deeper > 0 || (deeper === 0 && depthOf(now) >= 2)) writeStep('push', now, [...step.under, step.at]);
    else writeStep('replace', now, step.under);
  }

  async function arrive(): Promise<void> {
    const step = readStep();
    if (step === undefined) {
      follow(undefined);
      return;
    }
    const target = JSON.parse(step.at) as { place: PhonePanelPlace | null };
    if (target.place !== null && place.value !== undefined) restore(target.place);
    await nextTick();
    if (readStep()?.at !== here.value) writeStep('replace', here.value, step.under);
  }

  watch([here, sessionId], ([, session], [before, previousSession]) => {
    if (!active.value || popping !== undefined) return;
    if (session === previousSession) follow(before);
    else void arrive();
  }, { flush: 'post' });

  async function onPop(): Promise<void> {
    if (endPop !== undefined) {
      endPop();
      await nextTick();
      follow(undefined);
      return;
    }
    const step = readStep();
    const wanted = step === undefined ? 0 : (JSON.parse(step.at) as { overlays: number }).overlays;
    while (overlays.value.length > wanted) {
      const open = overlays.value.length;
      await overlays.value.at(-1)?.leave();
      if (overlays.value.length < open) continue;
      if (step !== undefined) writeStep('push', here.value, [...step.under, step.at]);
      return;
    }
    if (step !== undefined) await arrive();
  }

  const listener = (): void => {
    if (active.value) void onPop();
  };
  if (typeof window !== 'undefined') window.addEventListener('popstate', listener);
  onScopeDispose(() => {
    whereNow = undefined;
    if (typeof window !== 'undefined') window.removeEventListener('popstate', listener);
  });
}
