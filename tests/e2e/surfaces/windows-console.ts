import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { TestHome } from '@moonshot-ai/testkit/fixtures';

function literal(text: string): string {
  return `'${text.replaceAll("'", "''")}'`;
}

export function hostedClipboard(): boolean {
  return process.platform === 'win32' && process.env['GITHUB_ACTIONS'] === 'true' && process.env['E2E_HOSTED_WINDOWS_CLIPBOARD'] === '1';
}

export async function windowsLauncher(home: TestHome, args: readonly string[], marker: string, image: string | undefined): Promise<string> {
  if (image && !hostedClipboard()) throw new Error('The native clipboard requires an isolated GitHub-hosted Windows runner.');
  const file = join(home.root, 'check-console.ps1');
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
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
$image = ${literal(image ? join(home.workspace, image) : '')}
$info = [Diagnostics.ProcessStartInfo]::new(${literal(process.execPath)})
$info.UseShellExecute = $false
${args.map(arg => `$info.ArgumentList.Add(${literal(arg)})`).join('\n')}
$lock = $null
$owned = $false
try {
  if ($image) {
    Add-Type -AssemblyName System.Windows.Forms
    $lock = [Threading.Mutex]::new($false, 'KimiCodeTestClipboard')
    $owned = $lock.WaitOne(45000)
    if (!$owned) { throw 'Clipboard still in use by another test' }
    $bitmap = [Drawing.Bitmap]::new($image)
    try { [Windows.Forms.Clipboard]::SetImage($bitmap) } finally { $bitmap.Dispose() }
  }
  $before = [ConsoleInput]::Read()
  $cli = [Diagnostics.Process]::Start($info)
  $cli.WaitForExit()
  $after = [ConsoleInput]::Read()
  $code = $cli.ExitCode
  [Console]::WriteLine()
  [Console]::WriteLine("${marker}$code modes=$before,$after.")
} finally {
  if ($owned) {
    try { [Windows.Forms.Clipboard]::Clear() } finally { $lock.ReleaseMutex() }
  }
  if ($lock) { $lock.Dispose() }
}
exit $code
`;
  await writeFile(file, script);
  return file;
}
