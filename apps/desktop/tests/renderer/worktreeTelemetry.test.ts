import { describe, expect, it } from 'vitest';

import type { DesktopEventPayloads } from '../../src/main/diagnostics/telemetry-events';
import { rendererTrackEventSchema, type RendererEventPayloads } from '../../src/shared/track-events';

type AssertAssignable<T extends U, U> = T;
type WorktreeRendererEventsInDesktop = AssertAssignable<
  | RendererEventPayloads['worktree_remove_finished']
  | RendererEventPayloads['worktree_entry_selected']
  | RendererEventPayloads['worktree_entry_selector_opened']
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

  it('accepts every worktree_entry_selector_opened availability and unavailable reason enum', () => {
    for (const availability of ['available', 'loading', 'not_git_repo', 'remote_host', 'check_failed']) {
      expect(
        rendererTrackEventSchema.safeParse({
          event: 'worktree_entry_selector_opened',
          properties: {
            current_environment: availability === 'available' ? 'worktree' : 'local',
            worktree_available: availability === 'available',
            availability,
            has_cached_check: true,
          },
        }).success,
      ).toBe(true);
    }
    for (const unavailable_reason of [
      'loading',
      'remote_host',
      'not_git_repo',
      'repo_subdirectory',
      'invalid_git_metadata',
      'empty_repo',
      'git_unavailable',
      'git_check_failed',
      'repo_check_failed',
      'request_failed',
    ]) {
      expect(
        rendererTrackEventSchema.safeParse({
          event: 'worktree_entry_selector_opened',
          properties: {
            current_environment: 'local',
            worktree_available: false,
            availability: 'check_failed',
            unavailable_reason,
            has_cached_check: false,
          },
        }).success,
      ).toBe(true);
      expect(
        rendererTrackEventSchema.safeParse({
          event: 'worktree_entry_selected',
          properties: { source: 'new_session_picker', available: false, availability: 'check_failed', unavailable_reason },
        }).success,
      ).toBe(true);
    }
  });

  it('rejects invalid picker enums and strips extra path or branch fields', () => {
    for (const properties of [
      { current_environment: 'remote', worktree_available: false, availability: 'loading' },
      { current_environment: 'local', worktree_available: false, availability: 'repo_subdirectory' },
      { current_environment: 'local', worktree_available: false },
    ]) {
      expect(
        rendererTrackEventSchema.safeParse({ event: 'worktree_entry_selector_opened', properties }).success,
      ).toBe(false);
    }

    const opened = rendererTrackEventSchema.safeParse({
      event: 'worktree_entry_selector_opened',
      properties: {
        current_environment: 'local',
        worktree_available: false,
        availability: 'not_git_repo',
        unavailable_reason: 'not_git_repo',
        has_cached_check: true,
        path: '/repo/secret',
        branch: 'feat-secret',
        workspaceId: 'wd_secret',
      },
    });
    expect(opened.success).toBe(true);
    if (!opened.success || opened.data.event !== 'worktree_entry_selector_opened') return;
    expect(opened.data.properties).toEqual({
      current_environment: 'local',
      worktree_available: false,
      availability: 'not_git_repo',
      unavailable_reason: 'not_git_repo',
      has_cached_check: true,
    });

    const selected = rendererTrackEventSchema.safeParse({
      event: 'worktree_entry_selected',
      properties: {
        source: 'new_session_picker',
        available: false,
        availability: 'check_failed',
        unavailable_reason: 'empty_repo',
        path: '/repo/secret',
        branch: 'feat-secret',
      },
    });
    expect(selected.success).toBe(true);
    if (!selected.success || selected.data.event !== 'worktree_entry_selected') return;
    expect(selected.data.properties).toEqual({
      source: 'new_session_picker',
      available: false,
      availability: 'check_failed',
      unavailable_reason: 'empty_repo',
    });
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
