export function quoteShellArg(value: string): string {
  return process.platform === 'win32' ? quoteCmdArg(value) : quotePosixArg(value);
}

function quotePosixArg(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function quoteCmdArg(value: string): string {
  if (value.includes('"')) {
    throw new Error('shell_quote_unsupported_double_quote');
  }
  // cmd.exe expands `%VAR%` even inside double quotes and `\` is not an escape
  // character for it, so a literal percent has to leave and re-enter the
  // quoted run. A backslash run that ends up in front of one of those quotes
  // (or in front of the closing quote) would escape it for the argv parser, so
  // those runs are doubled.
  const escaped = value.replaceAll('%', '"%"');
  return `"${escaped.replaceAll(/\\+(?=")/g, (run) => run + run).replace(/\\+$/, (run) => run + run)}"`;
}
