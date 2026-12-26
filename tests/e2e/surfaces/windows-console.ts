import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join, win32 } from 'node:path';

import type { TestHome } from '@moonshot-ai/testkit/fixtures';

import { hostedClipboard } from './clipboard';
import { WindowsStartup } from './tui-startup';

function literal(text: string): string {
  return `'${text.replaceAll("'", "''")}'`;
}

const CONSOLE_INPUT = `Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class ConsoleInput {
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int kind);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetConsoleMode(IntPtr handle, out uint mode);
  public static uint Read() {
    uint mode;
    if (!GetConsoleMode(GetStdHandle(-10), out mode)) throw new System.ComponentModel.Win32Exception();
    return mode;
  }
}
'@
Mark-Startup console-loaded`;

export interface TypedCommand {
  readonly name: string;
  readonly directory: string;
  readonly nodeOptions: string;
}

export function typedCommand(path: string | undefined, imports: readonly string[], nodeOptions: string | undefined): TypedCommand | undefined {
  if (path === undefined || path === '') return undefined;
  return {
    name: win32.basename(path),
    directory: win32.dirname(path),
    nodeOptions: [nodeOptions ?? '', ...imports.map((specifier) => `--import ${specifier}`)].filter(Boolean).join(' '),
  };
}

export async function windowsLauncher(home: TestHome, args: readonly string[], marker: string, { image, readsConsole, typed }: { readonly image: string | undefined; readonly readsConsole: boolean; readonly typed?: TypedCommand }): Promise<{ file: string; startup: WindowsStartup }> {
  if (image && !hostedClipboard()) throw new Error('The native clipboard requires an isolated GitHub-hosted Windows runner.');
  const file = join(home.root, `check-console-${randomUUID()}.ps1`);
  const shellLog = `${file}.log`;
  const cliLog = `${file}.cli.log`;
  const script = `
$ErrorActionPreference = 'Stop'
function Mark-Startup([string]$stage) {
  try {
    [IO.File]::AppendAllText(${literal(shellLog)}, "$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) $stage" + [Environment]::NewLine)
  } catch {}
}
Mark-Startup entered
${readsConsole ? CONSOLE_INPUT : ''}
$image = ${literal(image ? join(home.workspace, image) : '')}
${typed === undefined ? `$info = [Diagnostics.ProcessStartInfo]::new(${literal(process.execPath)})
$info.UseShellExecute = $false
$info.Environment['KIMI_STARTUP_TRACE'] = '1'
$info.Environment['KIMI_STARTUP_TRACE_LOG'] = ${literal(cliLog)}
${args.map(arg => `$info.ArgumentList.Add(${literal(arg)})`).join('\n')}` : `$env:KIMI_STARTUP_TRACE = '1'
$env:KIMI_STARTUP_TRACE_LOG = ${literal(cliLog)}
$env:NODE_OPTIONS = ${literal(typed.nodeOptions)}
$env:Path = ${literal(typed.directory)} + ';' + $env:Path
$typedArgs = @(${args.map(literal).join(', ')})`}
$lock = $null
$owned = $false
try {
  if ($image) {
    Add-Type -AssemblyName System.Windows.Forms
    Mark-Startup forms-loaded
    $lock = [Threading.Mutex]::new($false, 'KimiCodeTestClipboard')
    Mark-Startup waiting-for-clipboard
    $owned = $lock.WaitOne(45000)
    if (!$owned) { throw 'Clipboard still in use by another test' }
    Mark-Startup clipboard-acquired
    $bitmap = [Drawing.Bitmap]::new($image)
    Mark-Startup setting-image
    try { [Windows.Forms.Clipboard]::SetImage($bitmap) } finally { $bitmap.Dispose() }
    Mark-Startup image-set
  }
${typed === undefined ? '' : `  $command = Get-Command ${typed.name} -ErrorAction Stop
  if ($command.Source -match '\\.(cmd|bat)$') { & $env:ComSpec /d /c 'exit 0' }`}
${readsConsole ? `  Mark-Startup reading-console
  $before = [ConsoleInput]::Read()` : ''}
  Mark-Startup starting-cli
${typed === undefined ? `  $cli = [Diagnostics.Process]::Start($info)
  Mark-Startup cli-started
  $cli.WaitForExit()` : `  Mark-Startup cli-started
  & ${typed.name} @typedArgs`}
${readsConsole ? '  $after = [ConsoleInput]::Read()' : ''}
  $code = ${typed === undefined ? '$cli.ExitCode' : '$LASTEXITCODE'}
  [Console]::WriteLine()
  [Console]::WriteLine("${marker}$code${readsConsole ? ' modes=$before,$after.' : ''}")
} finally {
  if ($owned) {
    try { [Windows.Forms.Clipboard]::Clear() } finally { $lock.ReleaseMutex() }
  }
  if ($lock) { $lock.Dispose() }
}
exit $code
`;
  await writeFile(file, script);
  return { file, startup: new WindowsStartup(shellLog, cliLog) };
}
