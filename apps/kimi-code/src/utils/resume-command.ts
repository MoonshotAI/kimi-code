import { quoteShellArg } from './shell-quote';

export interface ResumeCommand {
  readonly clipboard: string;
  readonly shown: string;
}

export function resumeInDirectoryCommand(directory: string, sessionId: string): ResumeCommand {
  const resume = `kimi --resume ${quoteShellArg(sessionId)}`;
  if (process.platform !== 'win32') {
    const command = `cd ${quoteShellArg(directory)} && ${resume}`;
    return { clipboard: command, shown: ` ${command}` };
  }
  const lines = [`pushd ${quoteShellArg(directory)}`, resume];
  return { clipboard: lines.join('\r\n'), shown: lines.map((line) => `\n    ${line}`).join('') };
}
