import { describe } from 'vitest';

import type { SavedSequence } from './suite';
import { itReplays } from './suite';

const FOUND: readonly { readonly finding: string; readonly sequence: SavedSequence }[] = [
  {
    finding: 'compaction after steering and undo locates the first tool result despite a later call ID sharing its prefix',
    sequence: {
      config: { provider: 'kimi', images: false, thinking: true, smallWindow: true, toolLoading: true, hooks: false },
      commands: [
        {
          type: 'InterruptedPromptCommand',
          fields: {
            plan: {
              toolSteps: [
                ['text+noNote', 'mcp', 'denied'],
                ['text+noNote', 'timed:text+noNote', 'background', 'exit plan mode'],
                ['timed:text+noNote', 'question', 'denied'],
              ],
              thinking: false,
              answers: [],
            },
            hold: { interruption: 'steer', step: 1, partial: false },
          },
        },
        { type: 'UndoCommand', fields: {} },
        { type: 'CompactCommand', fields: { rejected: false } },
      ],
    },
  },
  {
    finding: 'automatic compaction keeps the cached prefix through a settled tool exchange while the steered tail waits',
    sequence: {
      config: { provider: 'kimi', images: false, thinking: false, smallWindow: true, toolLoading: true, hooks: true },
      commands: [
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [['todo', 'select']], thinking: false, answers: [] }, hold: { interruption: 'queue behind a notice', step: 0, partial: false } } },
        { type: 'PlanModeCommand', fields: {} },
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [], retry: { step: 0, cause: 'stream error' } }, hold: { interruption: 'steer', step: 0, partial: false } } },
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [['large', 'text+noNote'], ['background']], thinking: false, answers: [] }, hold: { interruption: 'steer', step: 2, partial: false } } },
      ],
    },
  },
  {
    finding: 'compaction after undo keeps the request prefix through the last settled tool exchange',
    sequence: {
      config: { provider: 'kimi', images: false, thinking: true, smallWindow: true, toolLoading: true, hooks: false },
      commands: [
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [['text+noNote', 'exit plan mode']], thinking: false, answers: ['stop'] }, hold: { interruption: 'queue behind a notice', step: 0, partial: false } } },
        { type: 'UndoCommand', fields: {} },
        { type: 'CompactCommand', fields: { rejected: false } },
      ],
    },
  },
  {
    finding: 'compaction after undo keeps the request prefix before a hook result in the unanswered tail',
    sequence: {
      config: { provider: 'openai_responses', images: true, thinking: true, smallWindow: false, toolLoading: false, hooks: true },
      commands: [
        { type: 'PromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [], retry: { step: 0, cause: 'stream error' } }, kind: 'prompt' } },
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, hold: { interruption: 'stop', step: 0, partial: false } } },
        { type: 'ThinkingCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] } } },
        { type: 'UndoCommand', fields: {} },
        { type: 'CompactCommand', fields: { rejected: false } },
      ],
    },
  },
  {
    finding: 'a rejected compaction without a shrinkable prefix leaves the next request on the existing cache',
    sequence: {
      config: { provider: 'anthropic', images: true, thinking: true, smallWindow: true, toolLoading: false, hooks: false },
      commands: [
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [['large']], thinking: false, answers: [], retry: { step: 0, cause: 'stream error' } }, hold: { interruption: 'stop', step: 2, partial: false } } },
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [], retry: { step: 0, cause: 'stream error' } }, hold: { interruption: 'stop', step: 0, partial: false } } },
        { type: 'CompactCommand', fields: { rejected: true } },
        { type: 'PromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, kind: 'prompt' } },
      ],
    },
  },
  {
    finding: 'a reminder left behind by undo remains tracked when compaction keeps it in the unanswered tail',
    sequence: {
      config: { provider: 'openai_responses', images: true, thinking: true, smallWindow: false, toolLoading: false, hooks: true },
      commands: [
        { type: 'PlanModeCommand', fields: {} },
        { type: 'PromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [], retry: { step: 0, cause: 'stream error' } }, kind: 'prompt' } },
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, hold: { interruption: 'steer', step: 0, partial: false } } },
        { type: 'UndoCommand', fields: {} },
        { type: 'CompactCommand', fields: { rejected: false } },
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, hold: { interruption: 'steer', step: 0, partial: false } } },
      ],
    },
  },
  {
    finding: 'undoing and resending a turn retried after a stream error keeps the prompt cache, since the retry sends the same request',
    sequence: {
      config: { provider: 'openai_responses', images: false, thinking: false, smallWindow: true, toolLoading: false, hooks: true },
      commands: [
        { type: 'PromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, kind: 'prompt' } },
        { type: 'PromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [], retry: { step: 0, cause: 'stream error' } }, kind: 'prompt' } },
        { type: 'UndoResubmitCommand', fields: {} },
        { type: 'PromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, kind: 'prompt' } },
      ],
    },
  },
  {
    finding: 'undoing and resending a turn retried after a stream error, after a steered turn, keeps the prompt cache',
    sequence: {
      config: { provider: 'anthropic', images: true, thinking: true, smallWindow: true, toolLoading: false, hooks: true },
      commands: [
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, hold: { interruption: 'steer', step: 0, partial: false } } },
        { type: 'PromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [], retry: { step: 0, cause: 'stream error' } }, kind: 'prompt' } },
        { type: 'UndoResubmitCommand', fields: {} },
        { type: 'ThinkingCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] } } },
      ],
    },
  },
  {
    finding: 'undoing and resending a turn retried after a stream error, after a steered turn, keeps the prompt cache',
    sequence: {
      config: { provider: 'google-genai', images: true, thinking: true, smallWindow: false, toolLoading: false, hooks: true },
      commands: [
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, hold: { interruption: 'steer', step: 0, partial: false } } },
        { type: 'PromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [], retry: { step: 0, cause: 'stream error' } }, kind: 'prompt' } },
        { type: 'UndoResubmitCommand', fields: {} },
      ],
    },
  },
  {
    finding: 'undo turns off plan mode that was turned on after the undone turn started, so the runner reads the plan state back from the engine',
    sequence: {
      config: { provider: 'openai_responses', images: true, thinking: true, smallWindow: false, toolLoading: false, hooks: true },
      commands: [
        { type: 'PromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, kind: 'prompt' } },
        { type: 'PlanModeCommand', fields: {} },
        { type: 'UndoCommand', fields: {} },
        { type: 'ClearPlanCommand', fields: {} },
      ],
    },
  },
  {
    finding: 'resending an undone turn compacts the history first when a kept reminder fills the small context window',
    sequence: {
      config: { provider: 'kimi', images: false, thinking: true, smallWindow: true, toolLoading: true, hooks: false },
      commands: [
        { type: 'PlanModeCommand', fields: {} },
        { type: 'PromptCommand', fields: { plan: { toolSteps: [['text+noNote'], ['parts+note+error', 'crash']], thinking: false, answers: [] }, kind: 'prompt' } },
        { type: 'PromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, kind: 'prompt' } },
        { type: 'UndoResubmitCommand', fields: {} },
      ],
    },
  },
  {
    finding: 'a background task that finishes after a stop makes the engine answer its notice at once',
    sequence: {
      config: { provider: 'google-genai', images: false, thinking: true, smallWindow: false, toolLoading: true, hooks: true },
      commands: [
        { type: 'PromptCommand', fields: { plan: { toolSteps: [['background', 'text+noNote']], thinking: false, answers: [] }, kind: 'prompt' } },
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [['timed:text+noNote']], thinking: false, answers: [] }, hold: { interruption: 'stop', step: 1, partial: false } } },
        { type: 'BackgroundTaskCommand', fields: {} },
      ],
    },
  },
  {
    finding: 'after a stopped turn the engine keeps a task notice for the next prompt, and the runner settles once the engine is idle',
    sequence: {
      config: { provider: 'anthropic', images: false, thinking: false, smallWindow: true, toolLoading: true, hooks: true },
      commands: [
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [['partsWithEmpty+note+error', 'exit plan mode', 'timed:endsWithNote+emptyNote+error', 'select'], ['exit plan mode', 'exit plan mode', 'denied'], ['imageOnly+note+error', 'timed:partsWithEmpty+emptyNote+error', 'timed:text+emptyNote', 'crash']], thinking: false, answers: ['reject', 'approve for the session'] }, hold: { interruption: 'steer', step: 0, partial: true } } },
        { type: 'RestartCommand', fields: {} },
        { type: 'PlanModeCommand', fields: {} },
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [['blank+noNote+error']], thinking: false, answers: ['stop', 'stop', 'approve', 'stop'] }, hold: { interruption: 'background task', step: 1, partial: true } } },
        { type: 'McpToolsCommand', fields: { change: 'update' } },
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [['equalsNote+emptyNote', 'guarded:blocked', 'background'], ['parts+emptyNote+error', 'select', 'text+noNote', 'question']], thinking: true, answers: ['approve for the session', 'approve for the session', 'approve', 'reject with feedback', 'reject', 'approve for the session'] }, hold: { interruption: 'background task', step: 0, partial: false } } },
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [['mcp']], thinking: false, answers: ['stop'], retry: { step: 0, cause: 'disconnect' } }, hold: { interruption: 'background task', step: 0, partial: false } } },
      ],
    },
  },
  {
    finding: 'a background task still running at the end comes back as a lost-task notice that takes the resumed agent past the compaction threshold',
    sequence: {
      config: { provider: 'kimi', images: false, thinking: false, smallWindow: true, toolLoading: false, hooks: false },
      commands: [
        { type: 'PromptCommand', fields: { plan: { toolSteps: [['todo'], ['mcp']], thinking: false, answers: [], retry: { step: 0, cause: 'stream error' } }, kind: 'prompt' } },
        { type: 'PlanModeCommand', fields: {} },
        { type: 'PromptCommand', fields: { plan: { toolSteps: [['endsWithNote+note+error', 'text+noNote']], thinking: false, answers: ['approve', 'reject'] }, kind: 'prompt' } },
        { type: 'PromptCommand', fields: { plan: { toolSteps: [['background']], thinking: true, answers: [] }, kind: 'prompt' } },
      ],
    },
  },
  {
    finding: 'a background task of an undone turn finishes, and the engine answers its notice with no prompt left in the history',
    sequence: {
      config: { provider: 'google-genai', images: true, thinking: true, smallWindow: false, toolLoading: true, hooks: true },
      commands: [
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [['background']], thinking: false, answers: [] }, hold: { interruption: 'stop', step: 1, partial: false } } },
        { type: 'UndoCommand', fields: {} },
        { type: 'BackgroundTaskCommand', fields: {} },
      ],
    },
  },
  {
    finding: 'the first request after an undo and a restart sends another tool list, the known bug that restoring an undo drops the tool list the undone turn settled',
    sequence: {
      config: { provider: 'anthropic', images: true, thinking: false, smallWindow: false, toolLoading: false, hooks: true },
      commands: [
        { type: 'ShellCommand', fields: {} },
        { type: 'McpToolsCommand', fields: { change: 'add' } },
        { type: 'PromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [], retry: { step: 0, cause: 'stream error' } }, kind: 'prompt' } },
        { type: 'UndoCommand', fields: {} },
        { type: 'RestartCommand', fields: {} },
      ],
    },
  },
  {
    finding: 'with tools loaded on demand, the first request after an undo and a restart announces another tool list, the same known bug, though the resume check found no finished request to compare',
    sequence: {
      config: { provider: 'kimi', images: false, thinking: false, smallWindow: true, toolLoading: true, hooks: false },
      commands: [
        { type: 'SwarmCommand', fields: {} },
        { type: 'McpToolsCommand', fields: { change: 'add' } },
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [], retry: { step: 0, cause: 'stream error' } }, hold: { interruption: 'stop', step: 0, partial: false } } },
        { type: 'UndoCommand', fields: {} },
        { type: 'RestartCommand', fields: {} },
        { type: 'PromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, kind: 'skill' } },
      ],
    },
  },
  {
    finding: 'a compaction the provider rejects as too long needs no break of its own when the other model compacted the history since',
    sequence: {
      config: { provider: 'openai_responses', images: false, thinking: true, smallWindow: true, toolLoading: false, hooks: false },
      commands: [
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, hold: { interruption: 'steer', step: 0, partial: false } } },
        { type: 'ModelCommand', fields: {} },
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [['timed:textAndImage+note+error', 'timed:imageOnly+emptyNote+error']], thinking: false, answers: [], retry: { step: 0, cause: 'stream error' } }, hold: { interruption: 'queue', step: 0, partial: false } } },
        { type: 'ModelCommand', fields: {} },
        { type: 'CompactCommand', fields: { rejected: true } },
      ],
    },
  },
  {
    finding: 'resending an undone skill turn compacts the history first, and the redo request carries the kept prompts, the steer and the skill arguments in one user message whose last turn marker is the redo',
    sequence: {
      config: { provider: 'anthropic', images: true, thinking: false, smallWindow: true, toolLoading: false, hooks: true },
      commands: [
        { type: 'PlanModeCommand', fields: {} },
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, hold: { interruption: 'steer', step: 0, partial: false } } },
        { type: 'PromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, kind: 'skill' } },
        { type: 'UndoResubmitCommand', fields: {} },
      ],
    },
  },
  {
    finding: 'resending an undone third turn compacts the history first, and the redo request carries the prompts of all three turns in one user message whose last turn marker is the redo',
    sequence: {
      config: { provider: 'anthropic', images: false, thinking: true, smallWindow: true, toolLoading: true, hooks: true },
      commands: [
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [['timed:text+noNote', 'text+noNote'], ['text+noNote', 'text+noNote']], thinking: false, answers: ['reject with feedback', 'reject', 'reject', 'reject with feedback'] }, hold: { interruption: 'background task', step: 0, partial: false } } },
        { type: 'PlanModeCommand', fields: {} },
        { type: 'PromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, kind: 'prompt' } },
        { type: 'PromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, kind: 'prompt' } },
        { type: 'UndoResubmitCommand', fields: {} },
      ],
    },
  },
  {
    finding: 'two stops while a batch waits for approval end the turn before its denied call settles, and the resumed agent sends the interrupted result the live agent sent',
    sequence: {
      config: { provider: 'google-genai', images: false, thinking: false, smallWindow: true, toolLoading: false, hooks: true },
      commands: [
        { type: 'PromptCommand', fields: { plan: { toolSteps: [['denied', 'text+noNote', 'text+noNote']], thinking: false, answers: ['stop', 'stop'], retry: { step: 0, cause: 'stream error' } }, kind: 'prompt' } },
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, hold: { interruption: 'steer', step: 0, partial: false } } },
      ],
    },
  },
  {
    finding: 'two stops while a batch with a background call waits for approval end the turn before its denied call settles, and the resumed agent sends the interrupted result the live agent sent',
    sequence: {
      config: { provider: 'openai_responses', images: false, thinking: false, smallWindow: false, toolLoading: true, hooks: false },
      commands: [
        { type: 'PromptCommand', fields: { plan: { toolSteps: [['denied', 'background', 'text+noNote']], thinking: false, answers: ['stop', 'stop'] }, kind: 'prompt' } },
        { type: 'PromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, kind: 'prompt' } },
        { type: 'SwarmCommand', fields: {} },
      ],
    },
  },
  {
    finding: 'undoing a stopped turn lets the engine answer the task notice it kept for the next prompt, and that request keeps the history before the undone prompt',
    sequence: {
      config: { provider: 'openai', images: false, thinking: false, smallWindow: true, toolLoading: true, hooks: false },
      commands: [
        { type: 'PromptCommand', fields: { plan: { toolSteps: [['background']], thinking: false, answers: [] }, kind: 'prompt' } },
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [['text+noNote']], thinking: false, answers: ['stop'], retry: { step: 0, cause: 'stream error' } }, hold: { interruption: 'background task', step: 0, partial: false } } },
        { type: 'UndoCommand', fields: {} },
        { type: 'ShellCommand', fields: {} },
      ],
    },
  },
  {
    finding: 'undoing a stopped turn after an activated skill lets the engine answer the task notice it kept, and that request keeps the history before the undone prompt',
    sequence: {
      config: { provider: 'google-genai', images: false, thinking: true, smallWindow: true, toolLoading: false, hooks: true },
      commands: [
        { type: 'PromptCommand', fields: { plan: { toolSteps: [['background', 'todo']], thinking: false, answers: [] }, kind: 'skill' } },
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [['text+noNote']], thinking: false, answers: ['stop'] }, hold: { interruption: 'background task', step: 0, partial: false } } },
        { type: 'UndoCommand', fields: {} },
        { type: 'ShellCommand', fields: {} },
      ],
    },
  },
  {
    finding: 'the retry of a compaction the provider rejects as too long still carries the reminders an undo left behind, the known bug, so they stay excused until a compaction goes through',
    sequence: {
      config: { provider: 'kimi', images: false, thinking: true, smallWindow: false, toolLoading: true, hooks: true },
      commands: [
        { type: 'PlanModeCommand', fields: {} },
        { type: 'PromptCommand', fields: { plan: { toolSteps: [['text+noNote'], ['guarded:blocked']], thinking: false, answers: [], retry: { step: 0, cause: 'stream error' } }, kind: 'skill' } },
        { type: 'PromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, kind: 'prompt' } },
        { type: 'PromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [], retry: { step: 0, cause: 'stream error' } }, kind: 'prompt' } },
        { type: 'UndoCommand', fields: {} },
        { type: 'UndoCommand', fields: {} },
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, hold: { interruption: 'steer', step: 0, partial: false } } },
        { type: 'CompactCommand', fields: { rejected: true } },
      ],
    },
  },
  {
    finding: 'a compaction compares with the last main request of its model, so after it the thinking level that request had keeps the prompt cache',
    sequence: {
      config: { provider: 'anthropic', images: false, thinking: true, smallWindow: false, toolLoading: false, hooks: true },
      commands: [
        { type: 'PromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, kind: 'prompt' } },
        { type: 'ModelCommand', fields: {} },
        { type: 'ThinkingCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] } } },
        { type: 'ModelCommand', fields: {} },
        { type: 'CompactCommand', fields: { rejected: false } },
        { type: 'ThinkingCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] } } },
      ],
    },
  },
  {
    finding: 'a prompt after that compaction, at the thinking level the compaction got, breaks the header against the same request the same way, so the break is declared once',
    sequence: {
      config: { provider: 'anthropic', images: false, thinking: true, smallWindow: false, toolLoading: false, hooks: true },
      commands: [
        { type: 'PromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, kind: 'prompt' } },
        { type: 'ModelCommand', fields: {} },
        { type: 'ThinkingCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] } } },
        { type: 'ModelCommand', fields: {} },
        { type: 'CompactCommand', fields: { rejected: false } },
        { type: 'PromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, kind: 'prompt' } },
      ],
    },
  },
  {
    finding: 'a fork taken while the first turn runs keeps the records written before that turn, so the fork still has the model and answers its next prompt',
    sequence: {
      config: { provider: 'kimi', images: false, thinking: false, smallWindow: false, toolLoading: false, hooks: true },
      commands: [
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [['text+noNote']], thinking: false, answers: [] }, hold: { interruption: 'fork', step: 1, partial: false } } },
      ],
    },
  },
  {
    finding: 'compaction includes the repeated reply to a background task notification after a steer',
    sequence: {
      config: { provider: 'anthropic', images: true, thinking: true, smallWindow: false, toolLoading: false, hooks: false },
      commands: [
        { type: 'PromptCommand', fields: { plan: { toolSteps: [['background']], thinking: false, answers: [] }, kind: 'prompt' } },
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, hold: { interruption: 'steer', step: 0, partial: false } } },
        { type: 'BackgroundTaskCommand', fields: {} },
        { type: 'CompactCommand', fields: { rejected: false } },
      ],
    },
  },
  {
    finding: 'compaction after a fork keeps all parallel tool results before a stopped prompt',
    sequence: {
      config: { provider: 'google-genai', images: true, thinking: false, smallWindow: false, toolLoading: true, hooks: false },
      commands: [
        { type: 'PlanModeCommand', fields: {} },
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [['text+noNote', 'mcp'], ['text+noNote', 'exit plan mode', 'mcp']], thinking: false, answers: ['approve', 'approve', 'approve', 'approve', 'reject'] }, hold: { interruption: 'fork', step: 0, partial: false } } },
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, hold: { interruption: 'stop', step: 0, partial: false } } },
        { type: 'CompactCommand', fields: { rejected: false } },
      ],
    },
  },
  {
    finding: 'automatic compaction keeps the tool results before a plan reminder during a steer',
    sequence: {
      config: { provider: 'google-genai', images: true, thinking: true, smallWindow: true, toolLoading: true, hooks: true },
      commands: [
        { type: 'PlanModeCommand', fields: {} },
        { type: 'PromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, kind: 'skill' } },
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [['large'], ['large'], ['text+noNote']], thinking: false, answers: [] }, hold: { interruption: 'steer', step: 3, partial: false } } },
      ],
    },
  },
  {
    finding: 'compaction after two background tasks includes the latest of two identical replies',
    sequence: {
      config: { provider: 'openai_responses', images: false, thinking: true, smallWindow: false, toolLoading: false, hooks: false },
      commands: [
        { type: 'PromptCommand', fields: { plan: { toolSteps: [['background', 'text+noNote'], ['background', 'mcp']], thinking: false, answers: [] }, kind: 'prompt' } },
        { type: 'BackgroundTaskCommand', fields: {} },
        { type: 'BackgroundTaskCommand', fields: {} },
        { type: 'CompactCommand', fields: { rejected: false } },
      ],
    },
  },
  {
    finding: 'an approval requested after its turn was stopped does not use up the answer of the next prompt',
    sequence: {
      config: { provider: 'anthropic', images: false, thinking: false, smallWindow: false, toolLoading: false, hooks: false },
      commands: [
        { type: 'PlanModeCommand', fields: {} },
        { type: 'PromptCommand', fields: { plan: { toolSteps: [['mcp', 'mcp', 'mcp']], thinking: false, answers: ['stop', 'stop'] }, kind: 'prompt' } },
        { type: 'PromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: ['stop'] }, kind: 'prompt' } },
      ],
    },
  },
  {
    finding: 'compaction that preserves the final reply leaves relocated tool media inside the summarized prefix',
    sequence: {
      config: { provider: 'openai', images: true, thinking: true, smallWindow: false, toolLoading: true, hooks: false },
      commands: [
        { type: 'PromptCommand', fields: { plan: { toolSteps: [['textAndImage+emptyNote', 'text+noNote']], thinking: false, answers: [] }, kind: 'skill' } },
        { type: 'CompactCommand', fields: { rejected: false } },
      ],
    },
  },
  {
    finding: 'rejected manual compaction shrinks the summary prefix when an unloaded dynamic tool call rules out preserving the latest step',
    sequence: {
      config: { provider: 'anthropic', images: false, thinking: false, smallWindow: false, toolLoading: true, hooks: false },
      commands: [
        { type: 'PromptCommand', fields: { plan: { toolSteps: [['text+noNote', 'timed:text+noNote', 'denied', 'mcp'], ['mcp', 'todo']], thinking: false, answers: ['approve', 'reject with feedback', 'approve', 'stop'] }, kind: 'prompt' } },
        { type: 'CompactCommand', fields: { rejected: true } },
      ],
    },
  },
  {
    finding: 'compaction that preserves a step after an undo declares the break at the preserved step rather than the undone prompt',
    sequence: {
      config: { provider: 'anthropic', images: true, thinking: false, smallWindow: false, toolLoading: false, hooks: false },
      commands: [
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, hold: { interruption: 'steer', step: 0, partial: false } } },
        { type: 'ShellCommand', fields: {} },
        { type: 'PromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, kind: 'skill' } },
        { type: 'PromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, kind: 'prompt' } },
        { type: 'UndoCommand', fields: {} },
        { type: 'CompactCommand', fields: { rejected: false } },
      ],
    },
  },
  {
    finding: 'compaction that preserves a queued turn after an undo breaks history at the preserved step',
    sequence: {
      config: { provider: 'google-genai', images: false, thinking: false, smallWindow: false, toolLoading: false, hooks: false },
      commands: [
        { type: 'PlanModeCommand', fields: {} },
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, hold: { interruption: 'queue behind a notice', step: 0, partial: false } } },
        { type: 'PromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, kind: 'prompt' } },
        { type: 'UndoCommand', fields: {} },
        { type: 'CompactCommand', fields: { rejected: false } },
      ],
    },
  },
  {
    finding: 'compaction that preserves a reply with reasoning after an undo breaks history at the reasoning item of that reply',
    sequence: {
      config: { provider: 'openai_responses', images: false, thinking: false, smallWindow: false, toolLoading: false, hooks: true },
      commands: [
        { type: 'PromptCommand', fields: { plan: { toolSteps: [['text+noNote']], thinking: true, answers: [] }, kind: 'prompt' } },
        { type: 'ToolResultCommand', fields: { kind: 'read after write', value: 0 } },
        { type: 'UndoCommand', fields: {} },
        { type: 'CompactCommand', fields: { rejected: false } },
      ],
    },
  },
  {
    finding: 'rejected manual compaction whose summary prefix ends in a large tool result may be retried although a plain token estimate leaves nothing to send',
    sequence: {
      config: { provider: 'openai', images: true, thinking: false, smallWindow: false, toolLoading: true, hooks: true },
      commands: [
        { type: 'PromptCommand', fields: { plan: { toolSteps: [['exit plan mode', 'text+noNote', 'timed:text+noNote', 'imageOnly+note+error'], ['text+noNote', 'guarded:blocked', 'todo']], thinking: false, answers: [] }, kind: 'prompt' } },
        { type: 'PromptCommand', fields: { plan: { toolSteps: [['text+noNote', 'imageOnly+emptyNote+error'], ['text+noNote', 'guarded:blocked'], ['large', 'text+noNote']], thinking: false, answers: ['reject'] }, kind: 'prompt' } },
        { type: 'CompactCommand', fields: { rejected: true } },
      ],
    },
  },
  {
    finding: 'a changed thinking level still explains the break of the reply after a compaction that was retried',
    sequence: {
      config: { provider: 'anthropic', images: true, thinking: true, smallWindow: false, toolLoading: true, hooks: false },
      commands: [
        { type: 'InterruptedPromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, hold: { interruption: 'steer', step: 0, partial: false } } },
        { type: 'ModelCommand', fields: {} },
        { type: 'ThinkingCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [], retry: { step: 0, cause: 'stream error' } } } },
        { type: 'ModelCommand', fields: {} },
        { type: 'CompactCommand', fields: { rejected: true } },
        { type: 'PromptCommand', fields: { plan: { toolSteps: [], thinking: false, answers: [] }, kind: 'prompt' } },
      ],
    },
  },
  {
    finding: 'undo after a background task finished drops the tool list settled by the prompt before the task notice',
    sequence: {
      config: { provider: 'kimi', images: true, thinking: true, smallWindow: false, toolLoading: true, hooks: false },
      commands: [
        { type: 'McpToolsCommand', fields: { change: 'add' } },
        { type: 'PromptCommand', fields: { plan: { toolSteps: [['background']], thinking: false, answers: [] }, kind: 'prompt' } },
        { type: 'BackgroundTaskCommand', fields: {} },
        { type: 'UndoCommand', fields: {} },
        { type: 'RestartCommand', fields: {} },
      ],
    },
  },
];

describe('sequences that nightly exploration found keep the prompt cache', () => {
  for (const { finding, sequence } of FOUND) itReplays(`${sequence.config.provider}: ${finding}`, sequence);
});
