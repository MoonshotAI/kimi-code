import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { until } from '@moonshot-ai/testkit/fixtures';
import { call, say } from '@moonshot-ai/testkit/model';
import { describe, expect, test as base } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

interface ProjectDetailDto {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
  readonly files: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly kind: string;
    readonly path: string;
  }>;
  readonly memory: ReadonlyArray<{
    readonly file: string;
    readonly is_index: boolean;
  }>;
  readonly outputs: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly path: string;
  }>;
  readonly roles: ReadonlyArray<{
    readonly name: string;
    readonly description: string;
  }>;
  readonly paths: {
    readonly root_dir: string;
    readonly instructions_path: string;
    readonly files_dir: string;
    readonly memory_dir: string;
    readonly outputs_dir: string;
    readonly agents_dir: string;
  };
}

interface ProjectSessionActionDto {
  readonly project: {
    readonly id: string;
    readonly workspace_id?: string;
    readonly coordinator_session_id?: string;
  };
  readonly session: {
    readonly id: string;
    readonly workspace_id: string;
    readonly project_id?: string;
  };
}

interface ThreadDto {
  readonly id: string;
  readonly title: string;
  readonly brief: string;
  readonly status: string;
  readonly status_note?: string;
  readonly model?: string;
  readonly thinking?: string;
  readonly role?: string;
  readonly turn_progress?: ReadonlyArray<{ readonly content: string; readonly status: string }>;
  readonly wrap_up?: { readonly recap: string; readonly ask?: string };
}

const test = base.extend<ScenarioFixtures>(scenarioFixtures());

describe('Projects Beta runtime E2E', () => {
  test('supports direct REST CRUD, live WS push, write guards, permission constraints, and incremental reminders', async ({
    kap,
    model,
  }) => {
    const socket = await kap.connect();

    const created = await kap.rest.post<ProjectDetailDto>('/api/v1/projects', {
      name: 'Research Alpha',
      description: 'Initial synthesis scope',
      workspace_path: kap.home.workspace,
      instructions: 'Always cite exact line numbers.',
    });
    expect(created.name).toBe('Research Alpha');
    expect(created.instructions).toBe('Always cite exact line numbers.');

    const createdSession = await kap.rest.post<ProjectSessionActionDto>(
      `/api/v1/projects/${created.id}/sessions`,
      { set_as_primary: true },
    );
    const sessionId = createdSession.session.id;
    expect(createdSession.session.project_id).toBe(created.id);
    expect(createdSession.project.coordinator_session_id).toBe(sessionId);
    await socket.subscribe(sessionId);

    await expect(
      kap.rest.post(`/api/v1/sessions/${sessionId}/profile`, {
        agent_config: { permission_mode: 'manual' },
      }),
    ).rejects.toMatchObject({ name: 'KapEnvelopeError' });

    const autoProfile = await kap.rest.post<{ readonly agent?: { readonly permission_mode?: string } }>(
      `/api/v1/sessions/${sessionId}/profile`,
      { agent_config: { permission_mode: 'auto' } },
    );
    expect(autoProfile.agent?.permission_mode).toBe('auto');

    await kap.rest.post(`/api/v1/sessions/${sessionId}/profile`, {
      agent_config: { permission_mode: 'yolo' },
    });

    model.script(say('Initial context acknowledged.'));
    await kap.prompt(sessionId, 'Confirm project instructions.');
    await kap.waitIdle(sessionId);

    const firstReq = model.requests('main')[0];
    expect(firstReq).toBeDefined();
    expect(firstReq?.rawBody).toContain('Always cite exact line numbers.');
    const toolNames = firstReq?.view.tools.map((tool) => tool.name) ?? [];
    expect(toolNames).toContain('ThreadCreate');
    expect(toolNames).toContain('SendMessage');
    expect(toolNames).toContain('ForwardMessage');
    expect(toolNames).not.toContain('TurnProgress');
    expect(toolNames).toContain('WrapUp');
    expect(toolNames).not.toContain('TodoList');
    expect(toolNames).not.toContain('ExitPlanMode');
    expect(toolNames).not.toContain('AgentSwarm');
    expect(toolNames).not.toContain('CreateGoal');
    expect(toolNames).not.toContain('TowerExec');

    const beforeDirectEdits = socket.mark();
    await kap.rest.put(`/api/v1/projects/${created.id}/instructions`, {
      content: 'Prefer concise bullet points.',
    });
    const instrEvent = await socket.waitFor(
      (frame) =>
        frame.type === 'project.updated' &&
        frame['project_id'] === created.id &&
        Array.isArray(frame['areas']) &&
        (frame['areas'] as readonly string[]).includes('instructions'),
      { after: beforeDirectEdits },
    );
    expect(instrEvent['areas']).toContain('instructions');

    await kap.rest.put(`/api/v1/projects/${created.id}/memory/MEMORY.md`, {
      content: '# Index\n- architecture.md: Core service boundaries\n',
    });
    await kap.rest.put(`/api/v1/projects/${created.id}/memory/architecture.md`, {
      content: 'Services communicate over KAP.',
    });
    const upload = new FormData();
    upload.append('file', new Blob(['Target latency is under 200ms.'], { type: 'text/markdown' }), 'spec.md');
    await kap.rest.post(`/api/v1/projects/${created.id}/files`, upload);

    const guardedFilePath = `${created.paths.files_dir}/spec.md`;
    const outputFilePath = `${created.paths.outputs_dir}/brief.md`;
    const memoryTopicPath = `${created.paths.memory_dir}/learned.md`;

    model.script(
      call('Write', { path: guardedFilePath, content: 'overwrite attempt' }),
      call('Write', { path: outputFilePath, content: '# Final Brief\nLatency verified.\n' }),
      call('Write', { path: memoryTopicPath, content: 'Remembered latency target.\n' }),
      say('Updated output and memory while respecting read-only files.'),
    );
    await kap.prompt(sessionId, 'Try updating project files and writing deliverables.');
    await kap.waitIdle(sessionId);

    const secondReq = model.requests('main')[1];
    expect(secondReq?.rawBody).toContain('Prefer concise bullet points.');
    expect(secondReq?.rawBody).toContain('architecture.md');
    expect(secondReq?.rawBody).toContain('spec.md');

    const blockedResult = model.requests('main')[2]?.texts('tool').join('\n') ?? '';
    expect(blockedResult).toContain('reference files cannot be edited directly');
    expect(blockedResult).toContain('Write shared notes to memory/ or deliverables to outputs/ instead');

    const detail = await kap.rest.get<ProjectDetailDto>(`/api/v1/projects/${created.id}`);
    expect(detail.outputs.some((output) => output.name === 'brief.md')).toBe(true);
    expect(detail.memory.some((entry) => entry.file === 'learned.md')).toBe(true);

    const briefOutput = detail.outputs.find((output) => output.name === 'brief.md');
    expect(briefOutput).toBeDefined();
    const download = await kap.rest.raw(
      `/api/v1/projects/${created.id}/files/${encodeURIComponent(briefOutput!.id)}/content`,
    );
    expect(download.ok).toBe(true);
    expect(await download.text()).toContain('Latency verified.');
  });

  test('orchestrates Threads with TurnProgress, WrapUp, SendMessage, and live WS updates', async ({
    kap,
    model,
  }) => {
    const socket = await kap.connect();
    const created = await kap.rest.post<ProjectDetailDto>('/api/v1/projects', {
      name: 'Multi-Thread Delivery',
      workspace_path: kap.home.workspace,
    });
    const { session } = await kap.rest.post<ProjectSessionActionDto>(
      `/api/v1/projects/${created.id}/sessions`,
      { set_as_primary: true },
    );
    const sessionId = session.id;
    await socket.subscribe(sessionId);

    const threadPrompt = 'Audit the API schema and report back via SendMessage and WrapUp.';
    model.script(
      call('ListModels', {}),
      call('ThreadCreate', {
        title: 'Schema Auditor',
        brief: threadPrompt,
        thinking: 'high',
      }),
      say('Launched Schema Auditor thread.'),
      say('Coordinator received the Schema Auditor message.'),
    );
    model.lane('subagent').script(
      call('TurnProgress', {
        intro: 'I am checking the routes against the schemas.',
        items: [
          { content: 'Inspect REST routes', status: 'completed' },
          { content: 'Verify schemas', status: 'in_progress' },
        ],
      }),
      call('SendMessage', {
        to: 'coordinator',
        summary: 'Audit finished cleanly',
        content: 'All Project REST routes match OpenAPI schema.',
      }),
      call('WrapUp', {
        recap: 'Verified all Project routes and schemas.',
        ask: 'Ready to move to UI verification?',
      }),
      say('Schema audit complete.'),
    );

    const beforeStart = socket.mark();
    await kap.prompt(sessionId, 'List models and spawn Schema Auditor.');

    const threadsEvent = await socket.waitFor(
      (frame) => frame.type === 'session.threads.updated' && frame['session_id'] === sessionId,
      { after: beforeStart },
    );
    expect(threadsEvent['session_id']).toBe(sessionId);

    await until('Schema Auditor thread wraps up and Coordinator processes its report', async () => {
      const list = await kap.rest.get<{ readonly threads: readonly ThreadDto[] }>(
        `/api/v1/sessions/${sessionId}/threads`,
      );
      const auditor = list.threads.find((thread) => thread.title === 'Schema Auditor');
      return (
        auditor?.wrap_up?.recap === 'Verified all Project routes and schemas.' &&
        auditor?.status === 'idle' &&
        model.requests('main').length >= 4
      );
    });
    await kap.waitIdle(sessionId);

    const list = await kap.rest.get<{ readonly threads: readonly ThreadDto[] }>(
      `/api/v1/sessions/${sessionId}/threads`,
    );
    const auditor = list.threads.find((thread) => thread.title === 'Schema Auditor');
    expect(auditor).toBeDefined();
    expect(auditor?.thinking).toBe('high');
    expect(auditor?.wrap_up).toMatchObject({
      recap: 'Verified all Project routes and schemas.',
      ask: 'Ready to move to UI verification?',
    });

    const renamed = await kap.rest.patch<ThreadDto>(
      `/api/v1/sessions/${sessionId}/threads/${auditor!.id}`,
      { title: 'Schema Auditor v2', status: 'done' },
    );
    expect(renamed.title).toBe('Schema Auditor v2');
    expect(renamed.status).toBe('done');

    const turns = await kap.turns(sessionId);
    const items = turns.flatMap((turn) =>
      ((turn as { readonly items?: ReadonlyArray<{ readonly origin?: { readonly kind?: string; readonly from_agent_id?: string } }> }).items ?? []),
    );
    expect(
      items.some(
        (item) =>
          item.origin?.kind === 'project_message' &&
          item.origin?.from_agent_id === auditor!.id,
      ),
    ).toBe(true);
  });

  test('bridges Thread AskUserQuestion with shared interaction_id in yolo and auto modes', async ({
    kap,
    model,
  }) => {
    const created = await kap.rest.post<ProjectDetailDto>('/api/v1/projects', {
      name: 'Interaction Bridge',
      workspace_path: kap.home.workspace,
    });
    const { session } = await kap.rest.post<ProjectSessionActionDto>(
      `/api/v1/projects/${created.id}/sessions`,
      { set_as_primary: true },
    );
    const sessionId = session.id;

    model.lane('subagent').script(
      call('AskUserQuestion', {
        questions: [
          {
            question: 'Choose a visual theme?',
            header: 'Theme',
            options: [
              { label: 'Light Minimal', description: 'Clean daylight layout', recommended: true },
              { label: 'Dark Studio', description: 'Low-glare dark workspace' },
            ],
          },
        ],
      }),
      say('Applied Light Minimal theme.'),
    );

    const thread = await kap.rest.post<ThreadDto>(`/api/v1/sessions/${sessionId}/threads`, {
      title: 'Design Worker',
      brief: 'Ask the user for theme preference.',
    });

    const interaction = await kap.waitForInteraction(sessionId);
    expect(interaction.kind).toBe('question');
    expect((interaction as { readonly agent_id?: string }).agent_id).toBe(thread.id);

    await until('Design Worker enters waiting_on_you status', async () => {
      const list = await kap.rest.get<{ readonly threads: readonly ThreadDto[] }>(
        `/api/v1/sessions/${sessionId}/threads`,
      );
      return list.threads.find((item) => item.id === thread.id)?.status === 'waiting_on_you';
    });

    model.script(say('Noted Design Worker theme update.'));
    await kap.answer(sessionId, interaction.interaction_id, {
      kind: 'question',
      answers: { q_0: { kind: 'single', option_id: 'opt_0_0' } },
    });

    await until('Design Worker resumes and settles after answer', async () => {
      const list = await kap.rest.get<{ readonly threads: readonly ThreadDto[] }>(
        `/api/v1/sessions/${sessionId}/threads`,
      );
      return (
        list.threads.find((item) => item.id === thread.id)?.status === 'idle' &&
        model.requests('main').length >= 1
      );
    });
    await kap.waitIdle(sessionId);
    expect(model.requests('subagent')[1]?.texts('tool').join('\n')).toContain('Light Minimal');

    const autoQuestion = 'Pick caching strategy?';
    model.lane('subagent').script(
      call('AskUserQuestion', {
        questions: [
          {
            question: autoQuestion,
            header: 'Cache',
            options: [
              { label: 'In-memory LRU', description: 'Fast local lookup', recommended: true },
              { label: 'Disk cache', description: 'Persisted across restarts' },
            ],
          },
        ],
      }),
      say('Configured In-memory LRU cache.'),
    );

    await kap.rest.post(`/api/v1/sessions/${sessionId}/prompts`, {
      agent_id: thread.id,
      content: [{ type: 'text', text: 'Ask about caching next.' }],
    });

    model.lane('main').unscripted({ reply: say('Noted the Design Worker report.') });
    const autoPending = await kap.waitForInteraction(sessionId);
    model.script(
      call('ResolveThreadInteraction', {
        interaction_id: autoPending.interaction_id,
        answers: { [autoQuestion]: 'In-memory LRU' },
      }),
      say('Resolved Design Worker question automatically.'),
    );
    await kap.rest.post(`/api/v1/sessions/${sessionId}/profile`, {
      agent_config: { permission_mode: 'auto' },
    });

    await until('Coordinator in auto mode resolves the forwarded Thread question', async () => {
      const pending = await kap.interactions(sessionId);
      const list = await kap.rest.get<{ readonly threads: readonly ThreadDto[] }>(
        `/api/v1/sessions/${sessionId}/threads`,
      );
      return (
        pending.length === 0 &&
        list.threads.find((item) => item.id === thread.id)?.status === 'idle' &&
        model.requests('subagent').length >= 4 &&
        model.requests('main').length >= 3
      );
    });
    await kap.waitIdle(sessionId);

    const coordinatorForwardReq = model.requests('main')[1];
    expect(coordinatorForwardReq?.rawBody).toContain(autoPending.interaction_id);
    expect(coordinatorForwardReq?.rawBody).toContain('[Recommended]');
    expect(model.requests('subagent')[3]?.texts('tool').join('\n')).toContain('In-memory LRU');
  });

  test('supports multi-folder managed workspaces across Coordinator and writable Threads and one whose role changes nothing', async ({
    kap,
    model,
  }) => {
    const dirA = kap.home.workspace;
    const dirB = await mkdtemp(join(tmpdir(), 'kimi-proj-multifolder-b-'));
    try {
      await writeFile(join(dirA, 'alpha.txt'), 'ALPHA_CONTENT_123', 'utf8');
      await writeFile(join(dirB, 'beta.txt'), 'BETA_CONTENT_456', 'utf8');

      const workspace = await kap.rest.post<{
        readonly id: string;
        readonly root: string;
        readonly additional_dirs: readonly string[];
      }>('/api/v1/workspaces', {
        name: 'Multi-Folder App',
        root: dirA,
        additional_dirs: [dirB],
      });
      expect(workspace.additional_dirs).toHaveLength(1);
      const resolvedDirB = workspace.additional_dirs[0]!;

      const created = await kap.rest.post<ProjectDetailDto & { readonly workspace_id?: string }>(
        '/api/v1/projects',
        {
          name: 'Cross-Repo Delivery',
          workspace_id: workspace.id,
        },
      );
      expect(created.workspace_id).toBe(workspace.id);

      const { session } = await kap.rest.post<ProjectSessionActionDto>(
        `/api/v1/projects/${created.id}/sessions`,
        { set_as_primary: true },
      );
      expect(session.workspace_id).toBe(workspace.id);
      const sessionId = session.id;

      model.script(
        call('Read', { path: join(dirA, 'alpha.txt') }),
        call('Read', { path: join(resolvedDirB, 'beta.txt') }),
        call('Write', { path: join(resolvedDirB, 'coord-blocked.txt'), content: 'nope' }),
        call('ThreadCreate', {
          title: 'Multi-Folder Worker',
          brief: 'Read both folders and write files in both folders plus outputs/.',
        }),
        say('Spawned Multi-Folder Worker.'),
        say('Coordinator received Multi-Folder Worker report.'),
      );

      const outReport = join(created.paths.outputs_dir, 'multi-summary.md');
      model.lane('subagent').script(
        call('Read', { path: join(dirA, 'alpha.txt') }),
        call('Read', { path: join(resolvedDirB, 'beta.txt') }),
        call('Write', { path: join(dirA, 'from-thread-a.txt'), content: 'WRITTEN_IN_DIR_A' }),
        call('Write', { path: join(resolvedDirB, 'from-thread-b.txt'), content: 'WRITTEN_IN_DIR_B' }),
        call('Write', { path: outReport, content: '# Multi-Folder Summary\nBoth dirs updated.' }),
        call('SendMessage', {
          to: 'coordinator',
          summary: 'Updated both workspace folders',
          content: 'Wrote files in primary dirA, additional dirB, and outputs/.',
        }),
        say('Multi-folder work complete.'),
      );

      await kap.prompt(sessionId, 'Inspect both workspace folders and delegate edits.');

      await until('Multi-Folder Worker finishes and reports back to Coordinator', async () => {
        const list = await kap.rest.get<{ readonly threads: readonly ThreadDto[] }>(
          `/api/v1/sessions/${sessionId}/threads`,
        );
        const worker = list.threads.find((th) => th.title === 'Multi-Folder Worker');
        return worker?.status === 'idle' && model.requests('main').length >= 6;
      });
      await kap.waitIdle(sessionId);

      const coordInitReq = model.requests('main')[0];
      expect(coordInitReq?.rawBody).toContain('Linked workspace folders:');
      expect(coordInitReq?.rawBody).toContain(dirA);
      expect(coordInitReq?.rawBody).toContain(resolvedDirB);

      const coordToolResults = model.requests('main').flatMap((r) => r.texts('tool')).join('\n');
      expect(coordToolResults).toContain('ALPHA_CONTENT_123');
      expect(coordToolResults).toContain('BETA_CONTENT_456');
      expect(coordToolResults).toContain('cannot edit workspace files directly');

      const threadInitReq = model.requests('subagent')[0];
      expect(threadInitReq?.rawBody).toContain('Linked workspace folders:');
      expect(threadInitReq?.rawBody).toContain(resolvedDirB);

      expect(await readFile(join(dirA, 'from-thread-a.txt'), 'utf8')).toBe('WRITTEN_IN_DIR_A');
      expect(await readFile(join(resolvedDirB, 'from-thread-b.txt'), 'utf8')).toBe('WRITTEN_IN_DIR_B');
      expect(await readFile(outReport, 'utf8')).toContain('Both dirs updated.');

      const { role } = await kap.rest.put<{ readonly role: { readonly id: string } }>(`/api/v1/projects/${created.id}/roles/new`, {
        name: 'Auditor',
        access: { off: ['edit', 'commands'], servers: {}, new_servers: true },
      });
      const roThread = await kap.rest.post<ThreadDto>(`/api/v1/sessions/${sessionId}/threads`, {
        title: 'Read-Only Auditor',
        brief: 'Read dirB and verify writes to dirB are blocked.',
        role: role.id,
        auto_start: false,
      });

      const subagentReqCountBeforeRo = model.requests('subagent').length;
      model.lane('subagent').script(
        call('Read', { path: join(resolvedDirB, 'beta.txt') }),
        call('Write', { path: join(resolvedDirB, 'ro-blocked.txt'), content: 'should fail' }),
        say('Read-only audit complete.'),
      );
      model.script(say('Acknowledged read-only audit.'));
      await kap.rest.post(`/api/v1/sessions/${sessionId}/prompts`, {
        agent_id: roThread.id,
        content: [{ type: 'text', text: 'Run read-only check on additional folder.' }],
      });

      await until('Read-Only Auditor finishes turn', async () => {
        const list = await kap.rest.get<{ readonly threads: readonly ThreadDto[] }>(
          `/api/v1/sessions/${sessionId}/threads`,
        );
        return (
          list.threads.find((th) => th.id === roThread.id)?.status === 'idle' &&
          model.requests('subagent').length >= subagentReqCountBeforeRo + 3
        );
      });
      await kap.waitIdle(sessionId);

      const roToolResults = model
        .requests('subagent')
        .slice(subagentReqCountBeforeRo)
        .flatMap((r) => r.texts('tool'))
        .join('\n');
      expect(roToolResults).toContain('BETA_CONTENT_456');
      expect(roToolResults).toContain('The role "Auditor" can\'t edit files or run commands.');
    } finally {
      await rm(dirB, { recursive: true, force: true });
    }
  });
});
