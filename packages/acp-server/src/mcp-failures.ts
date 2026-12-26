import { stripVTControlCharacters } from 'node:util';

const MAX_REASON_LENGTH = 300;

const NEXT_STEP = 'Send /mcp to see the status of every server.';

export function mcpFailureMessage(failures: readonly (readonly [name: string, error: string])[]): string {
  const [first, ...others] = failures.map(([name, error]) => [name, shortReason(error).replace(/\.$/, '')] as const);
  if (first === undefined) return NEXT_STEP;
  if (others.length > 0) {
    const servers = [first, ...others].map(([name, reason]) => (reason === '' ? name : `${name}: ${reason}`));
    return ['These MCP servers failed, so their tools are not available:', ...servers, NEXT_STEP].join('\n');
  }
  const [name, reason] = first;
  return `MCP server "${name}" failed, so its tools are not available${reason === '' ? '' : `: ${reason}`}. ${NEXT_STEP}`;
}

function shortReason(error: string): string {
  const withoutStackFrames = stripVTControlCharacters(error)
    .split(/\r?\n/)
    .filter((line) => !/^\s/.test(line))
    .join(' ');
  const characters = Array.from(withoutStackFrames.replaceAll(/[\p{Cc}\s]+/gu, ' ').trim());
  if (characters.length <= MAX_REASON_LENGTH) return characters.join('');
  const half = MAX_REASON_LENGTH / 2;
  return `${characters.slice(0, half).join('')}…${characters.slice(-half).join('')}`;
}
