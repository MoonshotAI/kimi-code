import { TEST_MODEL, testModule } from '../../../harness';
import type { GoogleGenAIEncodeFixture } from '../types';

export default {
  name: 'tool-results-then-user-reminders',
  module: testModule({
    model: {
      ...TEST_MODEL,
      spec: { ...TEST_MODEL.spec, provider: 'google', name: 'gemini-4-neon' },
    },
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'Run the Skill tool.' }] },
      {
        role: 'assistant',
        content: [],
        toolCalls: [
          { type: 'function', id: 'call_one', name: 'Skill', arguments: '{"name":"ticket-to-pr"}' },
          { type: 'function', id: 'call_two', name: 'Read', arguments: '{"path":"AGENTS.md"}' },
        ],
      },
      {
        role: 'tool',
        toolCallId: 'call_one',
        content: [{ type: 'text', text: 'skill body' }],
      },
      {
        role: 'tool',
        toolCallId: 'call_two',
        content: [{ type: 'text', text: 'agents body' }],
      },
      {
        role: 'user',
        content: [
          { type: 'text', text: '<system-reminder>Skill tool loaded instructions</system-reminder>' },
        ],
      },
      { role: 'user', content: [{ type: 'text', text: 'Continue to the next phase.' }] },
    ],
  }),
  expected: {
    params: {
      model: 'gemini-4-neon',
      contents: [
        {
          role: 'user',
          parts: [{ text: 'Run the Skill tool.', thoughtSignature: undefined }],
        },
        {
          role: 'model',
          parts: [
            { functionCall: { id: undefined, name: 'Skill', args: { name: 'ticket-to-pr' } } },
            { functionCall: { id: undefined, name: 'Read', args: { path: 'AGENTS.md' } } },
          ],
        },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                id: undefined,
                name: 'Skill',
                response: { output: 'skill body' },
                parts: undefined,
              },
            },
            {
              functionResponse: {
                id: undefined,
                name: 'Read',
                response: { output: 'agents body' },
                parts: undefined,
              },
            },
          ],
        },
        {
          role: 'user',
          parts: [
            {
              text: '<system-reminder>Skill tool loaded instructions</system-reminder>',
              thoughtSignature: undefined,
            },
            { text: 'Continue to the next phase.', thoughtSignature: undefined },
          ],
        },
      ],
      config: {},
    },
  },
} satisfies GoogleGenAIEncodeFixture;
