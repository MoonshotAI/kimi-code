import {
  capabilityGlobalEventSchema,
  configGlobalEventSchema,
  invalidatedGlobalEventSchema,
  sessionGlobalEventSchema,
  workspaceGlobalEventSchema,
} from '@moonshot-ai/kap-server/protocol/events-zod';
import { questionResponseSchema } from '@moonshot-ai/kap-server/protocol/question';
import { mcpServerLocatorSchema } from '@moonshot-ai/kap-server/protocol/rest-mcp';
import { modelCatalogItemSchema } from '@moonshot-ai/kap-server/protocol/rest-modelCatalog';
import { pluginMarketplaceEntrySchema } from '@moonshot-ai/kap-server/protocol/rest-plugin';
import { promptSubmissionSchema } from '@moonshot-ai/kap-server/protocol/rest-prompt';
import { inspectWorktreesResponseSchema } from '@moonshot-ai/kap-server/protocol/rest-worktree';
import { sessionWorktreeSchema, worktreeSetupRequestSchema } from '@moonshot-ai/kap-server/protocol/worktree';
import { goalStateSchema, queuedInputSchema } from '@moonshot-ai/kap-server/protocol/ws-agent';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import {
  toAppEvent,
  toAppGoal,
  toAppModel,
  toAppPluginMarketplaceEntry,
  toAppQueuedInput,
  toAppSessionWorktree,
  toWireMcpServerLocator,
  toWirePromptSubmission,
  toWireQuestionResponse,
  toWireWorktreeSetupRequest,
  toWorktreeInspection,
} from '../../../src/renderer/core/api/daemon/mappers';
import type { WireEvent, WireQueuedInput, WireSessionWorktree } from '../../../src/renderer/core/api/daemon/wire';
import type { AppGoalStatus, AppMessageContent, QuestionAnswer } from '../../../src/renderer/core/api/types';

const AT = '2026-01-01T00:00:00.000Z';

function sent<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
  const wire: unknown = JSON.parse(JSON.stringify(body));
  const accepted = schema.parse(wire);
  expect(accepted, 'The server drops part of what the client sent').toEqual(wire);
  return accepted;
}

describe('answers the user gives to a question', () => {
  it.each<{ answer: QuestionAnswer; wire: unknown }>([
    { answer: { kind: 'single', optionId: 'pg' }, wire: { kind: 'single', option_id: 'pg' } },
    { answer: { kind: 'multi', optionIds: ['pg', 'redis'] }, wire: { kind: 'multi', option_ids: ['pg', 'redis'] } },
    { answer: { kind: 'other', text: 'SQLite' }, wire: { kind: 'other', text: 'SQLite' } },
    {
      answer: { kind: 'multiWithOther', optionIds: ['pg'], otherText: 'and SQLite' },
      wire: { kind: 'multi_with_other', option_ids: ['pg'], other_text: 'and SQLite' },
    },
    { answer: { kind: 'skipped' }, wire: { kind: 'skipped' } },
  ])('sends a $answer.kind answer the server accepts', ({ answer, wire }) => {
    expect(sent(questionResponseSchema, toWireQuestionResponse({ answers: { q1: answer }, method: 'click' }))).toEqual({
      answers: { q1: wire }, method: 'click',
    });
  });

  it('keeps each answer with its own question', () => {
    const response = toWireQuestionResponse({
      answers: { database: { kind: 'single', optionId: 'pg' }, region: { kind: 'skipped' } },
      note: 'Decide the region later',
    });
    expect(sent(questionResponseSchema, response)).toEqual({
      answers: { database: { kind: 'single', option_id: 'pg' }, region: { kind: 'skipped' } },
      note: 'Decide the region later',
    });
  });
});

const ATTACHMENTS: { app: AppMessageContent; wire: z.input<typeof queuedInputSchema>['content'] }[] = [
  { app: { type: 'text', text: 'Compare these' }, wire: [{ type: 'text', text: 'Compare these' }] },
  {
    app: { type: 'image', source: { kind: 'file', fileId: 'f_1' }, name: 'before.png' },
    wire: [{ type: 'image', source: { kind: 'file', file_id: 'f_1' }, name: 'before.png' }],
  },
  {
    app: { type: 'video', source: { kind: 'sessionMedia', fileId: 'f_2' } },
    wire: [{ type: 'video', source: { kind: 'session_media', file_id: 'f_2' } }],
  },
  {
    app: { type: 'file', fileId: 'f_3', name: 'report.pdf', mediaType: 'application/pdf', size: 2048 },
    wire: [{ type: 'file', file_id: 'f_3', name: 'report.pdf', media_type: 'application/pdf', size: 2048 }],
  },
];
const APP_CONTENT = ATTACHMENTS.map((part) => part.app);
const WIRE_CONTENT = ATTACHMENTS.flatMap((part) => part.wire ?? []);

describe('a prompt with attachments', () => {
  it('sends text, image, video and file in the order the user arranged them', () => {
    const body = toWirePromptSubmission({
      promptId: 'prompt-1', content: APP_CONTENT, delivery: 'queue', skills: [{ name: 'review', args: '--fast' }],
    });
    expect(sent(promptSubmissionSchema, body)).toEqual({
      delivery: 'queue', content: WIRE_CONTENT, skills: [{ name: 'review', args: '--fast' }],
    });
  });

  it('shows the same attachments and skills while the prompt waits in the queue', () => {
    const wire = queuedInputSchema.parse({
      prompt_id: 'prompt-1', content: WIRE_CONTENT, skills: [{ name: 'review' }],
      client_metadata: { draft: 'a' }, created_at: AT,
    });
    expect(toAppQueuedInput(wire as WireQueuedInput)).toEqual({
      promptId: 'prompt-1', content: APP_CONTENT, skills: [{ name: 'review' }],
      clientMetadata: { draft: 'a' }, createdAt: AT,
    });
  });

  it('lists a queued prompt whose content was withheld', () => {
    const wire = queuedInputSchema.parse({ prompt_id: 'prompt-1', created_at: AT });
    expect(toAppQueuedInput(wire as WireQueuedInput)).toEqual({ promptId: 'prompt-1', content: [], createdAt: AT });
  });
});

describe('session worktrees', () => {
  it.each([true, false])('sends the choice to carry local changes and use the remote as %s', (choice) => {
    const body = toWireWorktreeSetupRequest({ sourceBranch: 'main', includeLocalChanges: choice, useRemote: choice });
    expect(sent(worktreeSetupRequestSchema, body)).toEqual({
      source_branch: 'main', include_local_changes: choice, use_remote: choice,
    });
  });

  it('keeps the first prompt and why it was not sent while the worktree is being prepared', () => {
    const wire = sessionWorktreeSchema.parse({
      setup: {
        status: 'failed', purpose: 'create', request: { source_branch: 'main' }, steps: [], commands_ran: 0,
        started_at: AT,
      },
      held_prompt: {
        prompt_id: 'prompt-1', kind: 'skill', created_at: AT, content: WIRE_CONTENT,
        skill: { name: 'review', args: '--fast' }, skills: [{ name: 'lint' }], metadata: { draft: 'a' },
        failure: { code: 40901, msg: 'The session is busy' },
      },
    });
    expect(toAppSessionWorktree(wire as WireSessionWorktree).heldPrompt).toEqual({
      promptId: 'prompt-1', kind: 'skill', createdAt: AT, content: APP_CONTENT,
      skill: { name: 'review', args: '--fast' }, skills: [{ name: 'lint' }], metadata: { draft: 'a' },
      failure: { code: 40901, msg: 'The session is busy' },
    });
  });

  it('reports unsaved work and running sessions before a worktree is deleted', () => {
    const wire = inspectWorktreesResponseSchema.parse({
      items: [{
        path: '/wt/a', branch: 'fix', uncommitted_files: 3, unpushed_commits: 2,
        sessions: [{ id: 's1', title: 'Fix it', archived: false, busy: true }],
      }],
      errors: { '/wt/b': { code: 40401, msg: 'Not found' } },
    });
    expect(toWorktreeInspection(wire)).toEqual({
      items: [{
        path: '/wt/a', branch: 'fix', uncommittedFiles: 3, unpushedCommits: 2,
        sessions: [{ id: 's1', title: 'Fix it', archived: false, busy: true }],
      }],
      errors: { '/wt/b': { code: 40401, msg: 'Not found' } },
    });
  });
});

describe('goal progress', () => {
  it.each<AppGoalStatus>(['active', 'paused', 'blocked', 'complete'])('shows a goal that is %s', (status) => {
    const goal = goalStateSchema.parse({
      objective: 'Make the tests pass', status, completion_criterion: 'CI is green',
      turns_used: 4, tokens_used: 1200, wall_clock_ms: 90_000,
    });
    expect(toAppGoal(goal)).toMatchObject({
      objective: 'Make the tests pass', status, completionCriterion: 'CI is green',
      turnsUsed: 4, tokensUsed: 1200, wallClockMs: 90_000,
    });
  });
});

const SESSION = {
  id: 'session-1', workspace_id: 'wd_app_0123456789ab', cwd: '/work/app', title: 'Fix it',
  created_at: AT, updated_at: AT, activity: 'idle',
};
const WORKSPACE = {
  id: 'wd_app_0123456789ab', root: '/work/app', name: 'app', kind: 'managed', additional_dirs: [],
  created_at: AT, last_opened_at: AT, session_count: 1,
};
const received = (schema: z.ZodType, event: unknown) => toAppEvent(schema.parse(event) as WireEvent);

describe('events that refresh other windows', () => {
  it('adds a session created elsewhere', () => {
    const event = { type: 'session', change: 'created', session: SESSION, event_created_at: AT };
    expect(received(sessionGlobalEventSchema, event)).toMatchObject({
      type: 'sessionCreated', session: { id: 'session-1', workspaceId: 'wd_app_0123456789ab', busy: false },
    });
  });

  it('shows a turn the user stopped as cancelled, not as failed', () => {
    const session = { ...SESSION, last_turn_outcome: 'interrupted' };
    const event = { type: 'session', change: 'updated', session, event_created_at: AT };
    expect(received(sessionGlobalEventSchema, event)).toMatchObject({
      type: 'sessionWorkChanged', lastTurnReason: 'cancelled',
    });
  });

  it.each([
    { change: 'created', expected: { type: 'workspaceCreated', workspace: { root: '/work/app' } } },
    { change: 'updated', expected: { type: 'workspaceUpdated', workspace: { root: '/work/app' } } },
    { change: 'deleted', expected: { type: 'workspaceDeleted', workspaceId: WORKSPACE.id, root: '/work/app' } },
  ])('follows a workspace being $change', ({ change, expected }) => {
    const event = { type: 'workspace', change, workspace: WORKSPACE, event_created_at: AT };
    expect(received(workspaceGlobalEventSchema, event)).toMatchObject(expected);
  });

  it('applies a settings change with its warnings', () => {
    const event = {
      type: 'config', config: { providers: {}, default_model: 'kimi/k2' },
      warnings: [{ domain: 'hooks', message: 'Unknown hook' }], event_created_at: AT,
    };
    expect(received(configGlobalEventSchema, event)).toMatchObject({
      type: 'configChanged', config: { defaultModel: 'kimi/k2' },
      warnings: [{ domain: 'hooks', message: 'Unknown hook' }],
    });
  });

  it.each([
    { kind: 'plugins', type: 'pluginsChanged' },
    { kind: 'models', type: 'modelCatalogChanged' },
  ])('reloads $kind when they change', ({ kind, type }) => {
    expect(received(invalidatedGlobalEventSchema, { type: 'invalidated', kind, event_created_at: AT })).toMatchObject({ type });
  });

  it('keeps the request to confirm when a capability install must stop running processes', () => {
    const event = {
      type: 'event.capability.changed', capability_id: 'browser',
      install: { running: false, step: 'replace', confirmation_required: 'stop-processes' }, event_created_at: AT,
    };
    expect(received(capabilityGlobalEventSchema, event)).toMatchObject({
      type: 'capabilityChanged', capabilityId: 'browser',
      install: { running: false, step: 'replace', confirmationRequired: 'stop-processes' },
    });
  });
});

describe('catalog entries', () => {
  it('keeps the thinking levels a model offers', () => {
    const wire = modelCatalogItemSchema.parse({
      provider: 'kimi', model: 'kimi/k2', display_name: 'K2', max_context_size: 256_000,
      capabilities: ['image'], support_efforts: ['low', 'high'], default_effort: 'high', fold: false,
    });
    expect(toAppModel(wire)).toEqual({
      id: 'kimi/k2', provider: 'kimi', model: 'kimi/k2', displayName: 'K2', maxContextSize: 256_000,
      capabilities: ['image'], supportEfforts: ['low', 'high'], defaultEffort: 'high', fold: false,
    });
  });

  it('keeps where a retiring model points and when it retires, without the provider markdown', () => {
    const wire = modelCatalogItemSchema.parse({
      provider: 'free', model: 'free/old', max_context_size: 1_048_576, fold: false,
      upgrade: { model: 'free/new', migration_markdown: 'old is retiring', retirement_at: '2026-12-22T16:00:00Z' },
    });
    expect(toAppModel(wire).upgrade).toStrictEqual({ model: 'free/new', retirementAt: '2026-12-22T16:00:00Z' });
  });

  it('keeps a folded model flag from the catalog wire item', () => {
    const wire = modelCatalogItemSchema.parse({
      provider: 'kimi', model: 'kimi/hidden', max_context_size: 256_000, fold: true,
    });
    expect(toAppModel(wire).fold).toBe(true);
  });

  it('keeps every translation of a marketplace plugin', () => {
    const wire = pluginMarketplaceEntrySchema.parse({
      id: 'docs', classification: 'official', tier: 'official', display_name: 'Docs', source: 'market', default_locale: 'en',
      locale: {
        default_locale: 'en',
        zh: { display_name: '文档', short_description: '写文档', long_description: '写文档和改文档', cli_description: '文档工具' },
      },
    });
    expect(toAppPluginMarketplaceEntry(wire)).toMatchObject({
      defaultLocale: 'en',
      locale: {
        defaultLocale: 'en',
        zh: { displayName: '文档', shortDescription: '写文档', longDescription: '写文档和改文档', cliDescription: '文档工具' },
      },
    });
  });

  it('addresses a user MCP server and a plugin MCP server separately', () => {
    expect(sent(mcpServerLocatorSchema, toWireMcpServerLocator({ source: 'global', name: 'linear' }))).toEqual({
      source: 'global', name: 'linear',
    });
    expect(
      sent(mcpServerLocatorSchema, toWireMcpServerLocator({ source: 'plugin', pluginId: 'docs', serverName: 'linear' })),
    ).toEqual({ source: 'plugin', plugin_id: 'docs', server_name: 'linear' });
  });
});
