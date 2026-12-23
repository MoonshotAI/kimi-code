import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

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

export async function windowsLauncher(home: TestHome, args: readonly string[], marker: string, { image, readsConsole }: { readonly image: string | undefined; readonly readsConsole: boolean }): Promise<{ file: string; startup: WindowsStartup }> {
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
$info = [Diagnostics.ProcessStartInfo]::new(${literal(process.execPath)})
$info.UseShellExecute = $false
$info.Environment['KIMI_STARTUP_TRACE'] = '1'
$info.Environment['KIMI_STARTUP_TRACE_LOG'] = ${literal(cliLog)}
${args.map(arg => `$info.ArgumentList.Add(${literal(arg)})`).join('\n')}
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
${readsConsole ? `  Mark-Startup reading-console
  $before = [ConsoleInput]::Read()` : ''}
  Mark-Startup starting-cli
  $cli = [Diagnostics.Process]::Start($info)
  Mark-Startup cli-started
  $cli.WaitForExit()
${readsConsole ? '  $after = [ConsoleInput]::Read()' : ''}
  $code = $cli.ExitCode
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
