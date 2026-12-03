import { describe, expect, it } from 'vitest';

import type { DesktopEventPayloads } from '../../src/main/diagnostics/telemetry-events';
import { rendererTrackEventSchema, type RendererEventPayloads } from '../../src/shared/track-events';

type AssertAssignable<T extends U, U> = T;
type WorktreeRendererEventsInDesktop = AssertAssignable<
  | RendererEventPayloads['worktree_remove_finished']
  | RendererEventPayloads['worktree_entry_selected']
  | RendererEventPayloads['worktree_manage_viewed']
  | RendererEventPayloads['worktree_artifact_opened'],
  DesktopEventPayloads[keyof DesktopEventPayloads]
>;
const desktopCompatibilityCheck: WorktreeRendererEventsInDesktop | undefined = undefined;
void desktopCompatibilityCheck;

describe('worktree renderer telemetry schema', () => {
  it('accepts session_created with and without worktree attributes', () => {
    expect(
      rendererTrackEventSchema.safeParse({
        event: 'session_created',
        properties: { kind: 'new', source: 'sidebar', is_worktree: false },
      }).success,
    ).toBe(true);
    expect(
      rendererTrackEventSchema.safeParse({
        event: 'session_created',
        properties: {
          kind: 'new',
          source: 'sidebar',
          is_worktree: true,
          worktree_origin: 'product',
        },
      }).success,
    ).toBe(true);
    expect(
      rendererTrackEventSchema.safeParse({
        event: 'session_created',
        properties: { kind: 'resumed', source: 'search' },
      }).success,
    ).toBe(true);
  });

  it('accepts every worktree_manage_viewed size bucket and rejects unknown buckets', () => {
    for (const bucket of ['<100mb', '100mb-1gb', '1-5gb', '5gb+']) {
      for (const partial of [undefined, false]) {
        expect(
          rendererTrackEventSchema.safeParse({
            event: 'worktree_manage_viewed',
            properties: {
              project_count: 2,
              worktree_count: 5,
              total_size_bucket: bucket,
              total_size_partial: partial,
              disk_reminder_shown: bucket === '5gb+',
            },
          }).success,
        ).toBe(true);
      }
    }
    for (const diskReminderShown of [false, true]) {
      const parsed = rendererTrackEventSchema.parse({
        event: 'worktree_manage_viewed',
        properties: {
          project_count: 2,
          worktree_count: 5,
          total_size_bucket: 'unknown',
          total_size_partial: true,
          disk_reminder_shown: diskReminderShown,
        },
      });
      expect(parsed).toMatchObject({
        event: 'worktree_manage_viewed',
        properties: {
          total_size_bucket: 'unknown',
          total_size_partial: true,
          disk_reminder_shown: diskReminderShown,
        },
      });
    }
    expect(
      rendererTrackEventSchema.safeParse({
        event: 'worktree_manage_viewed',
        properties: {
          project_count: 2,
          worktree_count: 5,
          total_size_bucket: '5120mb',
          total_size_partial: true,
          disk_reminder_shown: true,
        },
      }).success,
    ).toBe(false);
  });

  it('accepts worktree_entry_selected and worktree_artifact_opened enums only', () => {
    expect(
      rendererTrackEventSchema.safeParse({
        event: 'worktree_entry_selected',
        properties: { source: 'new_session_picker', available: false },
      }).success,
    ).toBe(true);
    expect(
      rendererTrackEventSchema.safeParse({
        event: 'worktree_artifact_opened',
        properties: { target: 'changes', source: 'info_panel', outcome: 'ok' },
      }).success,
    ).toBe(true);
    expect(
      rendererTrackEventSchema.safeParse({
        event: 'worktree_artifact_opened',
        properties: { target: 'pr', source: 'session_row', outcome: 'error' },
      }).success,
    ).toBe(true);
    expect(
      rendererTrackEventSchema.safeParse({
        event: 'worktree_artifact_opened',
        properties: { target: 'https://github.com/example/repo/pull/1', source: 'session_row', outcome: 'ok' },
      }).success,
    ).toBe(false);
  });

  it('clamps renderer cancellation counts and drops path or branch-like extra fields', () => {
    const parsed = rendererTrackEventSchema.safeParse({
      event: 'worktree_remove_finished',
      properties: {
        trigger: 'manage_panel',
        outcome: 'cancelled',
        batch_count: Number.MAX_SAFE_INTEGER,
        delete_branch: false,
        duration_ms: Number.MAX_SAFE_INTEGER,
        path: '/home/me/.kimi-code/worktrees/wd/secret',
        branch: 'feat-secret',
      },
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success || parsed.data.event !== 'worktree_remove_finished') return;
    expect(parsed.data.properties.batch_count).toBe(1_000_000);
    expect(parsed.data.properties.duration_ms).toBe(86_400_000);
    expect(parsed.data.properties).not.toHaveProperty('path');
    expect(parsed.data.properties).not.toHaveProperty('branch');
  });
});
