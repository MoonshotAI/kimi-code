export type TaskFields = Record<string, string>;

export interface TaskListResult {
  activeOnly: boolean;
  count: number;
  tasks: TaskFields[];
}

export interface TaskOutputResult {
  fields: TaskFields;
  truncated: boolean;
  output: string[];
}

const FIELD_LINE = /^([a-z][a-z0-9_]*): (.*)$/;
const LIST_HEADER = /^(active_background_tasks|background_tasks): (\d+)$/;
const LEGACY_OUTPUT_MARKER = '[output]';
const NEW_OUTPUT_HEADER = /^\[new_output\](?: \(.*\))?$/;
const OLD_OUTPUT_HEADER = /^\[old_output\](?: \(.*\))?$/;
const NO_OUTPUT = '[no output available]';

export function parseTaskFields(lines: readonly string[]): TaskFields {
  const fields: TaskFields = {};
  let last: string | undefined;
  for (const line of lines) {
    const match = FIELD_LINE.exec(line);
    if (match) {
      last = match[1]!;
      fields[last] = match[2]!;
    } else if (last !== undefined) {
      fields[last] += `\n${line}`;
    }
  }
  return fields;
}

function splitLines(output: readonly string[] | undefined): string[] {
  return (output ?? []).flatMap((chunk) => chunk.split('\n'));
}

export function parseTaskListResult(output: readonly string[] | undefined): TaskListResult | null {
  const lines = splitLines(output);
  const header = LIST_HEADER.exec(lines[0] ?? '');
  if (!header) return null;
  const count = Number(header[2]);
  const tasks: TaskFields[] = [];
  let block: string[] = [];
  const flush = () => {
    const fields = parseTaskFields(block);
    if (fields.task_id) tasks.push(fields);
    block = [];
  };
  for (const line of lines.slice(1)) {
    if (line === '---') flush();
    else block.push(line);
  }
  flush();
  return { activeOnly: header[1] === 'active_background_tasks', count, tasks };
}

export function parseTaskOutputResult(output: readonly string[] | undefined): TaskOutputResult | null {
  const lines = splitLines(output);
  const legacyMarker = lines.indexOf(LEGACY_OUTPUT_MARKER);
  if (legacyMarker >= 0) {
    const blank = lines.indexOf('');
    const fields = parseTaskFields(lines.slice(0, blank >= 0 && blank < legacyMarker ? blank : legacyMarker));
    if (!fields.task_id || !fields.status) return null;
    const truncated = lines.slice(0, legacyMarker).some((line) => line.startsWith('[Truncated.'));
    const body = lines.slice(legacyMarker + 1);
    while (body.length > 0 && body[body.length - 1] === '') body.pop();
    const preview = body.length === 1 && body[0] === NO_OUTPUT ? [] : body;
    return { fields, truncated, output: preview };
  }

  const outputStatus = lines.map((line) => FIELD_LINE.exec(line)).find((m) => m?.[1] === 'output_status')?.[2];
  if (outputStatus === undefined) return null;
  const taskStart = lines.findIndex((line) => line === '[task]' || line === '[finished]');
  const headerLines = taskStart >= 0 ? lines.slice(0, taskStart) : lines;
  const headerFields = parseTaskFields(headerLines);
  const sectionEnd = lines.findIndex((line, index) => index > taskStart && /^\[.*\]/.test(line));
  const taskFields = taskStart >= 0
    ? parseTaskFields(lines.slice(taskStart + 1, sectionEnd >= 0 ? sectionEnd : lines.length))
    : {};
  const fields: TaskFields = { ...taskFields, ...headerFields };

  const newIndex = lines.findIndex((line) => NEW_OUTPUT_HEADER.test(line));
  if (newIndex < 0) return { fields, truncated: false, output: [] };
  const oldIndex = lines.findIndex((line) => OLD_OUTPUT_HEADER.test(line));
  const omitted = oldIndex > 0 && newIndex > oldIndex ? lines.slice(oldIndex + 1, newIndex) : [];
  const body: string[] = [];
  for (const line of lines.slice(newIndex + 1)) {
    if (/^\[(?:completed_during_wait|still_running|wait_warning)\]$/.test(line)) break;
    body.push(line);
  }
  while (body.length > 0 && body[body.length - 1] === '') body.pop();
  const isEmptyNotice = /^\[new_output\] \(no new output since last check\)$/.test(lines[newIndex] ?? '');
  const preview = isEmptyNotice || (body.length === 1 && body[0] === NO_OUTPUT) ? [] : body;
  const truncated = lines.some((line) => /^\[note: \d+ bytes omitted before new_output/.test(line));
  return { fields, truncated, output: [...omitted, ...preview] };
}

export function parseTaskStopResult(output: readonly string[] | undefined): TaskFields | null {
  const fields = parseTaskFields(splitLines(output));
  return fields.task_id && fields.status ? fields : null;
}
