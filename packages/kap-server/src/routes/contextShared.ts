import type { PromptOrigin } from '@moonshot-ai/agent-core-v2';

import type { ContextItemPart } from '../protocol/rest-context';

export function reminderNameOf(origin: PromptOrigin | undefined): string | undefined {
  if (origin === undefined) return undefined;
  if (origin.kind === 'injection') return origin.variant;
  if (origin.kind === 'system_trigger') return origin.name;
  if (origin.kind === 'hook_result') return origin.event;
  return origin.kind;
}

function textPart(name: string | undefined, text: string): ContextItemPart {
  return { kind: 'text', ...(name === undefined ? {} : { name }), text };
}

export function splitSystemPromptParts(systemPrompt: string): ContextItemPart[] {
  if (!systemPrompt) return [];
  const sections: ContextItemPart[] = [];
  let fence: string | undefined;
  let currentName: string | undefined;
  let currentLines: string[] = [];

  for (const line of systemPrompt.split('\n')) {
    const fenceMatch = /^(`{3,}|~{3,})/.exec(line);
    if (fenceMatch !== null) {
      const marker = fenceMatch[1]!;
      if (fence === undefined) {
        fence = marker;
      } else if (
        marker[0] === fence[0] &&
        marker.length >= fence.length &&
        line.slice(marker.length).trim() === ''
      ) {
        fence = undefined;
      }
    } else if (fence === undefined && /^# \S/.test(line)) {
      const text = currentLines.join('\n').trim();
      if (text.length > 0 || currentName !== undefined) {
        sections.push(textPart(currentName, text));
      }
      currentName = line.slice(2).trim();
      currentLines = [];
      continue;
    }
    currentLines.push(line);
  }

  const tail = currentLines.join('\n').trim();
  if (tail.length > 0 || currentName !== undefined) {
    sections.push(textPart(currentName, tail));
  }
  return sections.length > 0 ? sections : [{ kind: 'text', text: systemPrompt }];
}
