import { until, WaitTimeoutError } from '@moonshot-ai/testkit/fixtures';

const SHELL_PROMPT = /[$#%>]$/;

export function terminalPrompt(lines: readonly string[]): string | undefined {
  const last = lines.findLast(line => line !== '');
  return last && SHELL_PROMPT.test(last) ? last : undefined;
}

function echoEvidence(command: string, before: readonly string[], after: readonly string[]): string {
  const prompt = terminalPrompt(before);
  const rows = after.filter(Boolean);
  const changed = before.join('\n') !== after.join('\n');
  const details = [
    `visible rows=${after.length}`,
    `screen changed=${changed}`,
    `prompt visible=${terminalPrompt(after) !== undefined}`,
  ];
  const literal = /^echo ([a-zA-Z0-9_./:][a-zA-Z0-9_./:-]*)$/.exec(command)?.[1];
  if (literal) {
    const count = (lines: readonly string[]) => lines.filter(line => line === literal).length;
    details.push(`additional exact output line=${count(after) > count(before)}`);
  }
  if (prompt && changed) {
    const expected = Array.from(`${prompt} ${command}`);
    for (const row of rows) {
      const width = Array.from(row).length;
      const lost = expected.length - width;
      if (lost <= 0 || lost >= command.length || lost >= width || before.includes(row)) continue;
      if (row === expected.slice(width).join('') + expected.slice(lost, width).join('')) {
        details.push(`command tail overwrote the start of the row (${lost} characters)`);
        break;
      }
    }
  }
  return details.join(', ');
}

export async function waitForTerminalEcho(
  command: string,
  before: readonly string[],
  read: () => Promise<readonly string[] | 'closed'>,
  timeoutMs: number,
): Promise<void> {
  const label = `the terminal to echo ${JSON.stringify(command)}`;
  const typed = command.replace(/\s/g, '');
  let last: readonly string[] | undefined;
  try {
    const result = await until(label, async () => {
      last = undefined;
      const lines = await read();
      if (lines === 'closed') return 'closed';
      last = lines;
      return lines.join('').replace(/\s/g, '').includes(typed) ? 'matched' : undefined;
    }, { timeoutMs });
    if (result === 'closed') throw new Error(`The page closed while the test waited for ${label}.`);
  } catch (cause) {
    if (!(cause instanceof WaitTimeoutError) || !last) throw cause;
    throw new Error(`${cause.message}\nrunInTerminal() did not find the complete command echo. ${echoEvidence(command, before, last)}.`, { cause });
  }
}
