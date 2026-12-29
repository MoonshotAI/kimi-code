import { ONE_PIXEL_PNG_BASE64 } from '@moonshot-ai/testkit/fixtures';
import type { ModelRequest } from '@moonshot-ai/testkit/model';
import { expect, it } from 'vitest';

import { CompactCommand, initialState, PromptCommand, UndoCommand } from './grammar';
import { Conversation, MCP_SEARCH, mcpToolName, type SequenceConfig } from './runner';

function toolSteps(request: ModelRequest): string[][] {
  return request.view.messages
    .filter(message => message.role === 'assistant')
    .map(message => message.calls.map(call => call.name));
}

it.for([true, false])('checks which steps Anthropic summarizes after a rejection (dynamic loading=%s)', async (toolLoading, { onTestFinished }) => {
  const settings: SequenceConfig = {
    provider: 'anthropic', images: false, thinking: false, smallWindow: false, toolLoading, hooks: false,
  };
  const conversation = await Conversation.start(settings);
  onTestFinished(() => conversation.dispose());
  const state = initialState(settings);
  await new PromptCommand({
    toolSteps: [['text+noNote', 'timed:text+noNote', 'denied', 'mcp'], ['mcp', 'todo']],
    thinking: false,
    answers: ['approve', 'reject with feedback', 'approve', 'stop'],
  }).run(state, conversation);
  const earlier = toolSteps(conversation.model.requests().at(-1)!);
  expect(earlier).toHaveLength(1);
  await new CompactCommand(true).run(state, conversation);
  await conversation.finish();

  const lastStep = [mcpToolName(MCP_SEARCH), 'TodoList'];
  const attempts = conversation.model.requests('compaction').map(toolSteps);
  expect(attempts).toEqual(toolLoading ? [[...earlier, lastStep], [lastStep]] : [earlier]);
  expect(conversation.model.promptCache().filter(entry => entry.role === 'compaction').map(entry => entry.rejected))
    .toEqual(toolLoading ? [true, false] : [true]);
});

it.for([
  { result: 'text+noNote', sibling: 'text+noNote', undo: false, images: 0 },
  { result: 'textAndImage+emptyNote', sibling: 'text+noNote', undo: false, images: 1 },
  { result: 'textAndImage+emptyNote', sibling: 'imageOnly+noNote', undo: false, images: 2 },
  { result: 'textAndImage+emptyNote', sibling: 'text+noNote', undo: true, images: 1 },
])('keeps tool results in the OpenAI summary request (images=$images, undo=$undo)', async ({ result, sibling, undo, images }, { onTestFinished }) => {
  const settings: SequenceConfig = {
    provider: 'openai', images: true, thinking: true, smallWindow: false, toolLoading: true, hooks: false,
  };
  const conversation = await Conversation.start(settings);
  onTestFinished(() => conversation.dispose());
  const state = initialState(settings);
  await new PromptCommand({ toolSteps: [[result, sibling]], thinking: false, answers: [] }, 'skill').run(state, conversation);
  if (undo) {
    await new PromptCommand({ toolSteps: [], thinking: false, answers: [] }).run(state, conversation);
    await new UndoCommand().run(state, conversation);
  }
  const baseline = conversation.model.requests().at(-1)!;
  await new CompactCommand(false).run(state, conversation);
  await conversation.finish();

  const summaries = conversation.model.requests('compaction');
  expect(summaries).toHaveLength(1);
  for (const request of [baseline, summaries[0]!]) {
    const media = request.view.messages.flatMap(message =>
      message.parts.flatMap(part => part.type === 'image' ? [{ role: message.role, url: part.url }] : []));
    const image = { role: 'user', url: `data:image/png;base64,${ONE_PIXEL_PNG_BASE64}` };
    expect(media).toEqual(Array.from({ length: images }, () => image));
  }
  const cache = conversation.model.promptCache().find(entry => entry.request === summaries[0]!.index);
  expect(cache?.baseline).toBe(baseline.index);
  expect(cache?.break?.part).toBe(undo ? 'history' : undefined);
});
