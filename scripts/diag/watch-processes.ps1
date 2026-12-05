param([string]$LogPath)
$ErrorActionPreference = 'Continue'
function Write-Log([string]$line) { Add-Content -Path $LogPath -Value $line -Encoding utf8 }
Write-Log "watch started $(Get-Date -Format o) pid=$PID"
Register-CimIndicationEvent -Query "SELECT * FROM Win32_ProcessStopTrace WHERE ProcessName='node.exe' OR ProcessName='taskkill.exe'" -SourceIdentifier stop
Register-CimIndicationEvent -Query "SELECT * FROM Win32_ProcessStartTrace WHERE ProcessName='taskkill.exe'" -SourceIdentifier start
Write-Log "subscribed $(Get-Date -Format o)"
while ($true) {
  $e = Wait-Event
  if ($null -eq $e) { continue }
  $p = $e.SourceEventArgs.NewEvent
  $time = [DateTime]::FromFileTimeUtc([long]$p.TIME_CREATED).ToString('HH:mm:ss.fff')
  if ($e.SourceIdentifier -eq 'start') {
    $cmd = (Get-CimInstance Win32_Process -Filter "ProcessId=$($p.ProcessID)" -ErrorAction SilentlyContinue).CommandLine
    $parent = (Get-CimInstance Win32_Process -Filter "ProcessId=$($p.ParentProcessID)" -ErrorAction SilentlyContinue).CommandLine
    Write-Log "$time START $($p.ProcessName) pid=$($p.ProcessID) ppid=$($p.ParentProcessID) cmd=[$cmd] parent=[$parent]"
  } else {
    Write-Log "$time STOP $($p.ProcessName) pid=$($p.ProcessID) ppid=$($p.ParentProcessID) exit=$($p.ExitStatus)"
  }
  Remove-Event -EventIdentifier $e.EventIdentifier
}
