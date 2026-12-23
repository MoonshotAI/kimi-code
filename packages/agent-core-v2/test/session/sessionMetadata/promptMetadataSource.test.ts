import { describe, expect, it } from 'vitest';

import { skillActivationPart } from '@moonshot-ai/core/llm/origin';
import { USER_PROMPT_SUBMIT_HOOK_SOURCE } from '#/agent/contextMemory/hookParts';
import {
  lastPromptMetadataText,
  promptMetadataTextOf,
  type PromptMetadataSource,
} from '#/session/sessionMetadata/promptMetadataSource';

const text = (value: string) => ({ type: 'text' as const, text: value });

describe('promptMetadataTextOf', () => {
  it.each<{ readonly name: string; readonly source: PromptMetadataSource; readonly expected: string | undefined }>([
    { name: 'a user prompt', source: { content: [text('Fix the build')], origin: { kind: 'user' } }, expected: 'Fix the build' },
    {
      name: 'client display text over the submitted parts',
      source: { content: [text('<capture>raw</capture>')], origin: { kind: 'user', clientMetadata: [{ display_text: 'Rename it' }] } },
      expected: 'Rename it',
    },
    {
      name: 'a user prompt without its UserPromptSubmit hook context',
      source: {
        content: [text('Ship it'), { type: 'text', text: 'hook context', meta: { source: USER_PROMPT_SUBMIT_HOOK_SOURCE } }],
        origin: { kind: 'user' },
      },
      expected: 'Ship it',
    },
    {
      name: 'bundled skills without user text',
      source: {
        content: [skillActivationPart('<skill/>', 'a1'), text('   ')],
        origin: { kind: 'user', skillActivations: [{ activationId: 'a1', skillName: 'review', skillArgs: 'src' }] },
      },
      expected: '/review src',
    },
    {
      name: 'a user slash skill activation',
      source: { content: [text('<rendered skill/>')], origin: { kind: 'skill_activation', trigger: 'user-slash', skillName: 'review', skillArgs: 'src' } },
      expected: '/review src',
    },
    {
      name: 'a user slash plugin command',
      source: { content: [text('expanded body')], origin: { kind: 'plugin_command', trigger: 'user-slash', pluginId: 'acme', commandName: 'deploy', commandArgs: ' prod ' } },
      expected: '/acme:deploy prod',
    },
    {
      name: 'a skill activated by the model',
      source: { content: [text('<rendered skill/>')], origin: { kind: 'skill_activation', trigger: 'model-tool', skillName: 'review' } },
      expected: undefined,
    },
    { name: 'an injected reminder', source: { content: [text('reminder')], origin: { kind: 'injection' } }, expected: undefined },
    { name: 'a task notification', source: { content: [text('task done')], origin: { kind: 'task' } }, expected: undefined },
    { name: 'a hook failure report without an origin', source: { content: [text('hook failed')], origin: undefined }, expected: undefined },
  ])('derives the prompt text of $name', ({ source, expected }) => {
    expect(promptMetadataTextOf(source)).toBe(expected);
  });
});

describe('lastPromptMetadataText', () => {
  it('takes the latest prompt source and skips messages that are not prompts', () => {
    expect(lastPromptMetadataText([
      { content: [text('first')], origin: { kind: 'user' } },
      { content: [text('second')], origin: { kind: 'user' } },
      { content: [text('task done')], origin: { kind: 'task' } },
    ])).toBe('second');
    expect(lastPromptMetadataText([{ content: [text('task done')], origin: { kind: 'task' } }])).toBeUndefined();
  });
});
