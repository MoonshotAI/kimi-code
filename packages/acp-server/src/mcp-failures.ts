import { stripVTControlCharacters } from 'node:util';

const MAX_REASON_LENGTH = 300;

export function mcpFailureMessage(name: string, error: string | undefined): string {
  const reason = shortReason(error ?? '');
  return `MCP server "${name}" failed, so its tools are not available${reason === '' ? '.' : `: ${reason.replace(/\.$/, '')}.`} Send /mcp to see the status of every server.`;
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
