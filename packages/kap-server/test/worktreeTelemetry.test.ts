import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  closeSessionById,
  ISessionManager,
  ITelemetryService,
  IWorktreeService,
  type TelemetryAppenderRecord,
} from '@moonshot-ai/agent-core-v2';
import { gitOutput, normalize } from '@moonshot-ai/testkit/fixtures';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { ErrorCode } from '../src/protocol/error-codes';
import type { Session } from '../src/protocol/session';
import { eventually, useWorktreeServer } from './helpers/worktreeServer';

describe('server-v2 worktree telemetry', () => {
  const fixture = useWorktreeServer('worktree-telemetry');
  const { post, get, project, addRemote, commitOnRemote, createWorktreeSession, settledWorktree, settled, forceRunning } =
    fixture;

  function recordTelemetry(): TelemetryAppenderRecord[] {
    const records: TelemetryAppenderRecord[] = [];
    const registration = fixture.server.core.accessor.get(ITelemetryService).addAppender({
      track: (record) => records.push(record),
    });
    onTestFinished(() => registration.dispose());
    return records;
  }

  function eventsOf(records: readonly TelemetryAppenderRecord[], event: string): TelemetryAppenderRecord[] {
    return records.filter((record) => record.event === event);
  }

  async function settledSetupEvent(
    records: readonly TelemetryAppenderRecord[],
    sessionId: string,
    match: Record<string, unknown> = {},
  ): Promise<TelemetryAppenderRecord['properties']> {
    let matched: TelemetryAppenderRecord['properties'][] = [];
    await eventually(() => {
      matched = eventsOf(records, 'worktree_setup_finished')
        .map((row) => row.properties)
        .filter(
          (props) =>
            props['sessionId'] === sessionId &&
            Object.entries(match).every(([key, value]) => props[key] === value),
        );
      expect(matched).toHaveLength(1);
    });
    return matched[0]!;
  }

  it('tags session_started for plain, product worktree, and external worktree sessions', async () => {
    const records = recordTelemetry();
    const { root, workspaceId } = await project('started-origin');
    const plain = await post<Session>('/sessions', { workspace_id: workspaceId });
    expect(plain.code).toBe(0);

    const worktreeSession = await settledWorktree(workspaceId);
    await closeSessionById(fixture.server.core.accessor, worktreeSession.id);
    await fixture.server.core.accessor.get(ISessionManager).resume(worktreeSession.id);

    const external = join(fixture.scratch, 'started-external');
    gitOutput(root, 'worktree', 'add', '-q', '--detach', external);
    const externalWs = await post<{ id: string }>('/workspaces', { root: external });
    const externalSession = await post<Session>('/sessions', { workspace_id: externalWs.data.id });
    expect(externalSession.code).toBe(0);

    const started = eventsOf(records, 'session_started');
    const plainRow = started.find((row) => row.properties['sessionId'] === plain.data.id);
    const worktreeRow = started.find(
      (row) => row.properties['sessionId'] === worktreeSession.id && row.properties['resumed'] === true,
    );
    const externalRow = started.find((row) => row.properties['sessionId'] === externalSession.data.id);

    expect(plainRow?.properties).toMatchObject({ is_worktree: false });
    expect(plainRow?.properties).not.toHaveProperty('worktree_origin');
    expect(worktreeRow?.properties).toMatchObject({ is_worktree: true, worktree_origin: 'product' });
    expect(externalRow?.properties).toMatchObject({ is_worktree: true, worktree_origin: 'external' });
  });

  it('reports preflight rejection with numeric error_code and never leaks the branch name', async () => {
    const records = recordTelemetry();
    const { workspaceId } = await project('preflight');

    const raw = await post<Session>('/sessions', {
      workspace_id: workspaceId,
      worktree: { source_branch: 'feat-secret-missing' },
    });
    expect(raw.code).toBe(ErrorCode.VALIDATION_FAILED);

    const finished = eventsOf(records, 'worktree_setup_finished');
    expect(finished).toHaveLength(1);
    expect(finished[0]!.properties).toMatchObject({
      purpose: 'create',
      outcome: 'failed',
      failed_step: 'create',
      failure_kind: 'create_failed',
      error_code: ErrorCode.VALIDATION_FAILED,
      head_mode: 'branch',
    });
    expect(JSON.stringify(finished)).not.toContain('feat-secret-missing');
  });

  it('reports ready setup with include file counts and relocation without leaking names', async () => {
    const records = recordTelemetry();
    const { root, workspaceId } = await project('ready-include');
    await writeFile(join(root, '.gitignore'), '.env.private\n');
    await writeFile(join(root, '.worktreeinclude'), '.env.private\n');
    await writeFile(join(root, '.env.private'), 'SECRET=classified\n');
    gitOutput(root, 'add', '.gitignore', '.worktreeinclude');
    gitOutput(root, 'commit', '-q', '-m', 'include config');

    const session = await settledWorktree(workspaceId, { include_local_changes: true });
    expect(session.worktree?.setup.status).toBe('ready');

    const readyProps = await settledSetupEvent(records, session.id);
    expect(readyProps).toMatchObject({
      purpose: 'create',
      outcome: 'ready',
      include_local_changes: true,
      has_include_file: true,
      included_files_count: 1,
      head_mode: 'branch',
    });
    expect(readyProps['duration_ms']).toBeGreaterThanOrEqual(0);
    expect(
      eventsOf(records, 'worktree_resume_relocated')
        .filter((row) => row.properties['sessionId'] === session.id)
        .map((row) => row.properties),
    ).toEqual([expect.objectContaining({ outcome: 'switched_to_worktree' })]);
    const serialized = JSON.stringify(normalize(records, { paths: { '<worktree>': session.worktree!.path! } }));
    for (const forbidden of ['.env.private', 'classified', session.worktree!.branch!, '<worktree>']) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it('reports fetch failure, decision-card retry, and conflict fallback to local', async () => {
    const records = recordTelemetry();
    const { root, workspaceId } = await project('fetch-and-conflict');
    const bare = addRemote(root);
    await rm(bare, { recursive: true, force: true });

    const created = await createWorktreeSession(workspaceId, { use_remote: true });
    const failed = await settled(created.id);
    expect(failed.worktree?.setup.status).toBe('failed');

    expect(await settledSetupEvent(records, created.id)).toMatchObject({
      purpose: 'create',
      outcome: 'failed',
      use_remote: true,
      failed_step: 'fetch',
      failure_kind: 'fetch_failed',
    });

    await post(`/sessions/${created.id}/worktree:retry`, { use_remote: false });
    expect((await settled(created.id)).worktree?.setup.status).toBe('ready');
    expect(await settledSetupEvent(records, created.id, { outcome: 'ready' })).toMatchObject({
      purpose: 'create',
      outcome: 'ready',
      use_remote: false,
    });
    expect(
      eventsOf(records, 'worktree_action_invoked')
        .filter((row) => row.properties['sessionId'] === created.id)
        .map((row) => row.properties),
    ).toEqual([expect.objectContaining({ action: 'retry', source: 'decision_card', use_remote: false })]);

    const conflictProject = await project('conflict-branch');
    const conflictBare = addRemote(conflictProject.root);
    await commitOnRemote(conflictBare, 'notes.txt', 'remote secret line\n');
    await writeFile(join(conflictProject.root, 'notes.txt'), 'local secret line\n');
    const conflictSession = await createWorktreeSession(conflictProject.workspaceId, {
      use_remote: true,
      include_local_changes: true,
    });
    expect((await settled(conflictSession.id)).worktree?.setup.status).toBe('failed');

    expect(await settledSetupEvent(records, conflictSession.id, { outcome: 'failed' })).toMatchObject({
      purpose: 'create',
      outcome: 'failed',
      failed_step: 'changes',
      failure_kind: 'conflict',
      conflict_count: 1,
    });

    await post(`/sessions/${conflictSession.id}/worktree:use_local`);
    expect(eventsOf(records, 'worktree_action_invoked').map((row) => row.properties)).toContainEqual(
      expect.objectContaining({ sessionId: conflictSession.id, action: 'use_local', source: 'decision_card' }),
    );
    expect(await settledSetupEvent(records, conflictSession.id, { outcome: 'local' })).toMatchObject({
      purpose: 'create',
      outcome: 'local',
    });

    const serialized = JSON.stringify(normalize(records, { paths: { '<conflict-remote>': conflictBare, '<remote>': bare } }));
    for (const forbidden of ['notes.txt', 'remote secret line', 'local secret line', '<conflict-remote>', '<remote>']) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it('reports invalid-card recreate and missing-directory fallback relocation', async () => {
    const records = recordTelemetry();
    const { workspaceId } = await project('missing-recreate');
    const session = await settledWorktree(workspaceId);
    const path = session.worktree!.path!;
    await rm(path, { recursive: true, force: true });
    await closeSessionById(fixture.server.core.accessor, session.id);

    await post(`/sessions/${session.id}/worktree:recreate`);
    expect((await settled(session.id)).worktree?.setup.status).toBe('ready');

    expect(eventsOf(records, 'worktree_action_invoked').map((row) => row.properties)).toContainEqual(
      expect.objectContaining({ sessionId: session.id, action: 'recreate', source: 'invalid_card' }),
    );
    expect(await settledSetupEvent(records, session.id, { purpose: 'recreate' })).toMatchObject({
      purpose: 'recreate',
      outcome: 'ready',
      head_mode: 'branch',
    });

    await rm(path, { recursive: true, force: true });
    const local = await post<Session>(`/sessions/${session.id}/worktree:use_local`);
    expect(local.code).toBe(0);

    expect(eventsOf(records, 'worktree_resume_relocated').map((row) => row.properties)).toContainEqual(
      expect.objectContaining({ outcome: 'missing_fallback' }),
    );
  });

  it('reports manage-panel batch removals, busy failures, and delete-session outcomes', async () => {
    const records = recordTelemetry();
    const { root, workspaceId } = await project('remove-flows');
    const first = await settledWorktree(workspaceId);
    const second = await settledWorktree(workspaceId);
    const firstPath = first.worktree!.path!;
    await writeFile(join(firstPath, 'dirty-secret.txt'), 'dirty\n');
    gitOutput(firstPath, 'add', 'dirty-secret.txt');
    gitOutput(firstPath, 'commit', '-q', '-m', 'unpushed secret work');
    await writeFile(join(firstPath, 'uncommitted-secret.txt'), 'uncommitted\n');
    await closeSessionById(fixture.server.core.accessor, first.id);
    const inspectRemoval = vi.spyOn(fixture.server.core.accessor.get(IWorktreeService), 'inspectRemoval');
    onTestFinished(() => inspectRemoval.mockRestore());

    const removed = await post('/worktrees:remove', { path: firstPath, delete_branch: true, batch_count: 3 });
    expect(removed, JSON.stringify(removed)).toMatchObject({ code: 0 });
    expect(eventsOf(records, 'worktree_remove_finished')[0]!.properties).toMatchObject({
      trigger: 'manage_panel',
      outcome: 'removed',
      batch_count: 3,
      delete_branch: true,
      worktree_origin: 'product',
      has_uncommitted: true,
      unpushed_commits_bucket: '1-5',
    });

    await forceRunning(second.id, second.worktree!.setup, { path: second.worktree!.path, branch: second.worktree!.branch });
    const busy = await post('/worktrees:remove', { path: second.worktree!.path, delete_branch: false });
    expect(busy.code).toBe(ErrorCode.WORKTREE_REMOVE_FAILED);
    expect(eventsOf(records, 'worktree_remove_finished')[1]!.properties).toMatchObject({
      trigger: 'manage_panel',
      outcome: 'failed',
      batch_count: 1,
      delete_branch: false,
      failure_reason: 'session_busy',
      error_code: ErrorCode.WORKTREE_REMOVE_FAILED,
    });
    expect(JSON.stringify(records)).not.toContain('dirty-secret.txt');
    expect(JSON.stringify(records)).not.toContain('uncommitted-secret.txt');
    expect(JSON.stringify(normalize(records, { paths: { '<repo>': root } }))).not.toContain('<repo>');

    const deleteRecords = recordTelemetry();
    const third = await settledWorktree(workspaceId);
    const fork = await post<Session>(`/sessions/${third.id}:fork`, { title: 'fork' });
    const kept = await post(`/sessions/${third.id}:delete`, { remove_worktree: true, delete_branch: false });
    expect(kept.code).toBe(0);
    await eventually(() => {
      expect(eventsOf(deleteRecords, 'worktree_remove_finished').map((row) => row.properties)).toContainEqual(
        expect.objectContaining({
          trigger: 'delete_session',
          outcome: 'kept_in_use',
          batch_count: 1,
          duration_ms: 0,
          failure_reason: 'in_use',
        }),
      );
    });
    await post(`/sessions/${fork.data.id}:delete`, { remove_worktree: true, delete_branch: true });
    await eventually(() => {
      expect(eventsOf(deleteRecords, 'worktree_remove_finished').map((row) => row.properties)).toContainEqual(
        expect.objectContaining({
          trigger: 'delete_session',
          outcome: 'removed',
          batch_count: 1,
          delete_branch: true,
        }),
      );
    });
    expect(inspectRemoval).not.toHaveBeenCalled();
  });

  it('exposes session summaries through GET for telemetry correlation', async () => {
    const { workspaceId } = await project('summary-check');
    const session = await settledWorktree(workspaceId);
    const fetched = await get<Session>(`/sessions/${session.id}`);
    expect(fetched.data.worktree?.setup.status).toBe('ready');
  });
});
