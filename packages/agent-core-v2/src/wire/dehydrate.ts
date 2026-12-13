import type { SyncPartsTransformer, WireRecord } from './record';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function transformParts(
  value: unknown,
  transform: SyncPartsTransformer,
): unknown {
  if (!Array.isArray(value)) return value;
  const parts = transform(value);
  return parts === value ? value : [...parts];
}

function transformMessage(value: unknown, transform: SyncPartsTransformer): unknown {
  if (!isObject(value) || !Array.isArray(value['content'])) return value;
  const content = value['content'];
  const parts = transform(content);
  return parts === content ? value : { ...value, content: [...parts] };
}

export function dehydrateContextAppendLoopEvent(
  record: WireRecord,
  transform: SyncPartsTransformer,
): WireRecord {
  const event = record['event'];
  if (!isObject(event)) return record;
  if (event['type'] === 'content.part') {
    const part = event['part'];
    const parts = transformParts([part], transform) as readonly unknown[];
    return parts[0] === part ? record : { ...record, event: { ...event, part: parts[0] } };
  }
  if (event['type'] === 'tool.result' && isObject(event['result'])) {
    const result = event['result'];
    const output = transformParts(result['output'], transform);
    return output === result['output']
      ? record
      : { ...record, event: { ...event, result: { ...result, output } } };
  }
  return record;
}

export function dehydrateLoopJournalRecord(
  record: WireRecord,
  transform: SyncPartsTransformer,
): WireRecord {
  switch (record.type) {
    case 'context.append_message': {
      const message = transformMessage(record['message'], transform);
      return message === record['message'] ? record : { ...record, message };
    }
    case 'context.append_loop_event':
      return dehydrateContextAppendLoopEvent(record, transform);
    case 'turn.prompt':
    case 'turn.steer': {
      const input = transformParts(record['input'], transform);
      return input === record['input'] ? record : { ...record, input };
    }
    default:
      return record;
  }
}
