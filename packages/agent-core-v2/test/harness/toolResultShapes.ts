import type { ContentPart } from '@moonshot-ai/core/llm/message';
import { ONE_PIXEL_PNG_BASE64 } from '@moonshot-ai/testkit/fixtures';

import type { ExecutableTool, ExecutableToolResult } from '#/tool/toolContract';

export const WRITE_NOTE = '<system>The change is applied; there is no need to Read the file back to check it.</system>';

const IMAGE_PART: ContentPart = { type: 'image_url', imageUrl: { url: `data:image/png;base64,${ONE_PIXEL_PNG_BASE64}` } };

const OUTPUTS: Readonly<Record<string, ExecutableToolResult['output']>> = {
  text: 'plain output',
  empty: '',
  blank: '   ',
  emptyMarker: 'Tool output is empty.',
  endsWithNote: `cat log.txt\n${WRITE_NOTE}`,
  equalsNote: WRITE_NOTE,
  parts: [{ type: 'text', text: 'first part' }, { type: 'text', text: 'second part' }],
  partsWithEmpty: [{ type: 'text', text: '' }, { type: 'text', text: 'second part' }],
  textAndImage: [{ type: 'text', text: 'here is the picture' }, IMAGE_PART],
  imageOnly: [IMAGE_PART],
};

const NOTES: Readonly<Record<string, string | undefined>> = {
  noNote: undefined,
  emptyNote: '',
  note: WRITE_NOTE,
};

export function toolResultCombinations(): Record<string, ExecutableToolResult> {
  const combinations: Record<string, ExecutableToolResult> = {};
  for (const [outputName, output] of Object.entries(OUTPUTS)) {
    for (const [noteName, note] of Object.entries(NOTES)) {
      for (const isError of [false, true]) {
        combinations[`${outputName}+${noteName}${isError ? '+error' : ''}`] = {
          output,
          ...(note === undefined ? {} : { note }),
          ...(isError ? { isError } : {}),
        };
      }
    }
  }
  return combinations;
}

export function shapeTool(name: string, results: Readonly<Record<string, ExecutableToolResult>>): ExecutableTool<{ shape: string }> {
  return {
    name,
    description: 'Return a tool result of the requested shape.',
    parameters: { type: 'object', properties: { shape: { type: 'string' } }, required: ['shape'], additionalProperties: false },
    resolveExecution: ({ shape }) => ({
      approvalRule: name,
      execute: async () => {
        const result = results[shape];
        if (result === undefined) throw new Error(`the ${shape} tool crashed`);
        return result;
      },
    }),
  };
}
