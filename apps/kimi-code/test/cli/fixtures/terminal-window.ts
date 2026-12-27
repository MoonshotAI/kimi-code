import { spawn } from 'node-pty';

export interface TerminalWindowOptions {
  readonly file: string;
  readonly args: string[];
  readonly cwd: string;
  readonly cols: number;
  readonly rows: number;
  readonly env: Record<string, string>;
}

const { file, args, ...rest } = JSON.parse(process.argv[2]!) as TerminalWindowOptions;
const terminal = spawn(file, args, { name: 'xterm-256color', ...rest });
terminal.onData((text) => process.send?.(text));
process.on('message', (text: string) => {
  terminal.write(text);
});
