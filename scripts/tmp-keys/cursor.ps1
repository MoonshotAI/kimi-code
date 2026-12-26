param([string]$Dir)
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class U {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);
}
"@
[void][U]::SetProcessDPIAware()
$z = [UIntPtr]::Zero
$cmd = Join-Path $Dir 'cmd.txt'
while ($true) {
  if (Test-Path $cmd) {
    Start-Sleep -Milliseconds 5
    $p = (Get-Content $cmd -Raw).Trim().Split(' ') | ForEach-Object { [int]$_ }
    Remove-Item $cmd
    if ($p[0] -ne -1) {
    [void][U]::SetCursorPos($p[0], $p[1]); [U]::mouse_event(1, 1, 0, 0, $z)
    Start-Sleep -Milliseconds 40
    [U]::mouse_event(2, 0, 0, 0, $z); [U]::mouse_event(4, 0, 0, 0, $z)
    Start-Sleep -Milliseconds 60
    [void][U]::SetCursorPos($p[2] - 2, $p[3]); [U]::mouse_event(1, 2, 0, 0, $z)
    }
    for ($i = 0; $i -lt $p[4]; $i++) {
      $k = [byte](65 + ($i % 26))
      [U]::keybd_event($k, 0, 0, $z); [U]::keybd_event($k, 0, 2, $z)
      Start-Sleep -Milliseconds 30
    }
    Set-Content (Join-Path $Dir 'done.txt') 'done'
  }
  Start-Sleep -Milliseconds 10
}
