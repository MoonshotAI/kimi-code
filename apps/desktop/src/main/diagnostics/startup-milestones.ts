import { resolveEngineProcessMode } from '../server/engine-mode';
import { logStartup, uptimeMs } from './log';
import type { StartupTimingEvent } from './telemetry-events';
import { trackDesktopEvent } from './track';

const BOOT_STAGES = new Set(['auth', 'server', 'config', 'sessions', 'session']);

const UI_MILESTONES = ['ui-mounted', 'ui-ready', 'ui-visible', 'ui-usable'] as const;
type UiMilestone = (typeof UI_MILESTONES)[number];

export type RendererMilestone =
  | { milestone: UiMilestone }
  | { milestone: 'boot-stage'; stage: string }
  | { milestone: 'session-visible'; stage: string };

export function asRendererMilestone(value: unknown): RendererMilestone | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { milestone, stage } = value as Record<string, unknown>;
  const ui = UI_MILESTONES.find((candidate) => candidate === milestone);
  if (ui !== undefined) return { milestone: ui };
  if (milestone === 'boot-stage' && typeof stage === 'string' && BOOT_STAGES.has(stage)) {
    return { milestone, stage };
  }
  if (milestone === 'session-visible' && typeof stage === 'string' && /^[a-z0-9= ]{1,80}$/.test(stage)) {
    return { milestone, stage };
  }
  return null;
}

const reportedPhases = new Set<'ui_mounted' | 'ui_ready'>();

export function recordRendererMilestone(value: unknown): RendererMilestone | null {
  const parsed = asRendererMilestone(value);
  if (parsed === null) return null;
  if (parsed.milestone === 'boot-stage') {
    logStartup(`boot-${parsed.stage}`);
    return parsed;
  }
  if (parsed.milestone === 'session-visible') {
    logStartup('session-visible', parsed.stage);
    return parsed;
  }
  logStartup(parsed.milestone);
  if (parsed.milestone !== 'ui-mounted' && parsed.milestone !== 'ui-ready') return parsed;
  const phase = parsed.milestone === 'ui-mounted' ? 'ui_mounted' : 'ui_ready';
  if (!reportedPhases.has(phase)) {
    reportedPhases.add(phase);
    reportStartupTiming(phase, uptimeMs());
  }
  return parsed;
}

export function reportStartupTiming(phase: StartupTimingEvent['phase'], durationMs: number): void {
  trackDesktopEvent('startup_timing', { phase, duration_ms: durationMs, engine_process: resolveEngineProcessMode() });
}
