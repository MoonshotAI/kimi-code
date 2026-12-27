import type { OpenAIResponsesDecodeFixture } from '../types';

const usage = {
  input_tokens: 12,
  output_tokens: 8,
  input_tokens_details: { cached_tokens: 0 },
};

export default {
  name: 'reasoning-text',
  chunks: [
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: { type: 'reasoning', id: 'rs-1', summary: [], content: [] },
    },
    {
      type: 'response.content_part.added',
      output_index: 0,
      item_id: 'rs-1',
      content_index: 0,
      part: { type: 'reasoning_text', text: '' },
    },
    {
      type: 'response.reasoning_text.delta',
      output_index: 0,
      item_id: 'rs-1',
      content_index: 0,
      delta: 'plain ',
    },
    {
      type: 'response.reasoning_text.delta',
      output_index: 0,
      item_id: 'rs-1',
      content_index: 0,
      delta: 'reasoning',
    },
    {
      type: 'response.reasoning_text.done',
      output_index: 0,
      item_id: 'rs-1',
      content_index: 0,
      text: 'plain reasoning',
    },
    {
      type: 'response.content_part.done',
      output_index: 0,
      item_id: 'rs-1',
      content_index: 0,
      part: { type: 'reasoning_text', text: 'plain reasoning' },
    },
    {
      type: 'response.output_item.done',
      output_index: 0,
      item: {
        type: 'reasoning',
        id: 'rs-1',
        summary: [],
        content: [{ type: 'reasoning_text', text: 'plain reasoning' }],
        encrypted_content: 'resp-1-0',
      },
    },
    {
      type: 'response.output_item.done',
      output_index: 1,
      item: {
        type: 'reasoning',
        id: 'rs-2',
        summary: [],
        content: [{ type: 'reasoning_text', text: 'buffered reasoning' }],
      },
    },
    {
      type: 'response.output_item.done',
      output_index: 2,
      item: {
        type: 'reasoning',
        id: 'rs-3',
        summary: [{ type: 'summary_text', text: 'summary wins' }],
        content: [{ type: 'reasoning_text', text: 'raw reasoning' }],
      },
    },
    {
      type: 'response.reasoning_text.delta',
      output_index: 3,
      content_index: 0,
      delta: 'partial index',
    },
    {
      type: 'response.output_item.done',
      output_index: 3,
      item: {
        type: 'reasoning',
        id: 'rs-4',
        summary: [],
        content: [{ type: 'reasoning_text', text: 'partial index' }],
      },
    },
    {
      type: 'response.output_item.done',
      output_index: 4,
      item: {
        type: 'reasoning',
        id: 'rs-5',
        summary: [{ type: 'summary_text', text: '' }],
        content: [{ type: 'reasoning_text', text: 'after empty summary' }],
      },
    },
    { type: 'response.output_text.delta', delta: 'Hello' },
    {
      type: 'response.completed',
      response: { id: 'resp-1', status: 'completed', usage },
    },
  ],
  expected: [
    { type: 'part', part: { type: 'think', think: '', reasoningKey: 'reasoning_text' } },
    { type: 'part', part: { type: 'think', think: 'plain ', reasoningKey: 'reasoning_text' } },
    { type: 'part', part: { type: 'think', think: 'reasoning', reasoningKey: 'reasoning_text' } },
    {
      type: 'part',
      part: { type: 'think', think: '', encrypted: 'resp-1-0', reasoningKey: 'reasoning_text' },
    },
    { type: 'part', part: { type: 'think', think: 'buffered reasoning', reasoningKey: 'reasoning_text' } },
    {
      type: 'part',
      part: { type: 'think', think: '', encrypted: undefined, reasoningKey: 'reasoning_text' },
    },
    { type: 'part', part: { type: 'think', think: 'summary wins' } },
    { type: 'part', part: { type: 'think', think: '', encrypted: undefined } },
    { type: 'part', part: { type: 'think', think: 'partial index', reasoningKey: 'reasoning_text' } },
    {
      type: 'part',
      part: { type: 'think', think: '', encrypted: undefined, reasoningKey: 'reasoning_text' },
    },
    {
      type: 'part',
      part: { type: 'think', think: 'after empty summary', reasoningKey: 'reasoning_text' },
    },
    {
      type: 'part',
      part: { type: 'think', think: '', encrypted: undefined, reasoningKey: 'reasoning_text' },
    },
    { type: 'part', part: { type: 'text', text: 'Hello' } },
    { type: 'messageId', messageId: 'resp-1' },
    {
      type: 'usage',
      usage: {
        inputOther: 12,
        output: 8,
        inputCacheRead: 0,
        inputCacheCreation: 0,
        raw: usage,
      },
    },
    { type: 'finish', finish: { finishReason: 'completed', rawFinishReason: 'completed' } },
  ],
  replay: {
    response: {
      id: 'resp-1',
      status: 'completed',
      output: [
        {
          type: 'reasoning',
          id: 'rs-1',
          summary: [],
          content: [{ type: 'reasoning_text', text: 'plain reasoning' }],
          encrypted_content: 'resp-1-0',
        },
        {
          type: 'reasoning',
          id: 'rs-2',
          summary: [],
          content: [{ type: 'reasoning_text', text: 'buffered reasoning' }],
        },
        {
          type: 'reasoning',
          id: 'rs-3',
          summary: [{ type: 'summary_text', text: 'summary wins' }],
          content: [{ type: 'reasoning_text', text: 'raw reasoning' }],
        },
        {
          type: 'reasoning',
          id: 'rs-4',
          summary: [],
          content: [{ type: 'reasoning_text', text: 'partial index' }],
        },
        {
          type: 'reasoning',
          id: 'rs-5',
          summary: [{ type: 'summary_text', text: '' }],
          content: [{ type: 'reasoning_text', text: 'after empty summary' }],
        },
        { type: 'message', content: [{ type: 'output_text', text: 'Hello' }] },
      ],
      usage,
    },
    expected: [
      { type: 'part', part: { type: 'think', think: 'plain reasoning', reasoningKey: 'reasoning_text' } },
      {
        type: 'part',
        part: { type: 'think', think: '', encrypted: 'resp-1-0', reasoningKey: 'reasoning_text' },
      },
      {
        type: 'part',
        part: { type: 'think', think: 'buffered reasoning', reasoningKey: 'reasoning_text' },
      },
      {
        type: 'part',
        part: { type: 'think', think: '', encrypted: undefined, reasoningKey: 'reasoning_text' },
      },
      { type: 'part', part: { type: 'think', think: 'summary wins' } },
      { type: 'part', part: { type: 'think', think: '', encrypted: undefined } },
      { type: 'part', part: { type: 'think', think: 'partial index', reasoningKey: 'reasoning_text' } },
      {
        type: 'part',
        part: { type: 'think', think: '', encrypted: undefined, reasoningKey: 'reasoning_text' },
      },
      {
        type: 'part',
        part: { type: 'think', think: 'after empty summary', reasoningKey: 'reasoning_text' },
      },
      {
        type: 'part',
        part: { type: 'think', think: '', encrypted: undefined, reasoningKey: 'reasoning_text' },
      },
      { type: 'part', part: { type: 'text', text: 'Hello' } },
      { type: 'messageId', messageId: 'resp-1' },
      {
        type: 'usage',
        usage: {
          inputOther: 12,
          output: 8,
          inputCacheRead: 0,
          inputCacheCreation: 0,
          raw: usage,
        },
      },
      { type: 'finish', finish: { finishReason: 'completed', rawFinishReason: 'completed' } },
    ],
  },
} satisfies OpenAIResponsesDecodeFixture;
