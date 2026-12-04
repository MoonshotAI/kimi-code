param(
  [Parameter(Mandatory = $true)][string]$Out,
  [int]$IntervalSeconds = 2
)

$ErrorActionPreference = 'Continue'
$counters = @(
  '\PhysicalDisk(*)\Avg. Disk sec/Read',
  '\PhysicalDisk(*)\Avg. Disk sec/Write',
  '\PhysicalDisk(*)\Current Disk Queue Length',
  '\PhysicalDisk(*)\Disk Transfers/sec',
  '\PhysicalDisk(*)\% Idle Time',
  '\Processor(_Total)\% Processor Time',
  '\Memory\Available MBytes',
  '\Memory\Pool Nonpaged Bytes',
  '\Memory\Committed Bytes',
  '\Memory\Pages/sec',
  '\Process(*)\% Processor Time'
)

while ($true) {
  $row = [ordered]@{ t = [DateTime]::UtcNow.ToString('o') }
  try {
    $sample = Get-Counter -Counter $counters -SampleInterval 1 -MaxSamples 1 -ErrorAction SilentlyContinue
    $busy = @()
    foreach ($c in $sample.CounterSamples) {
      if ($c.Path -like '*\process(*') {
        if ($c.InstanceName -ne '_total' -and $c.InstanceName -ne 'idle' -and $c.CookedValue -gt 10) {
          $busy += [pscustomobject]@{ p = $c.InstanceName; cpu = [math]::Round($c.CookedValue, 0) }
        }
        continue
      }
      $key = $c.Path -replace '^\\\\[^\\]+\\', ''
      $row[$key] = [math]::Round($c.CookedValue, 4)
    }
    $row['busy'] = @($busy | Sort-Object cpu -Descending | Select-Object -First 8)
  } catch {
    $row['counterError'] = "$_"
  }
  try {
    $tcp = @(Get-NetTCPConnection -ErrorAction SilentlyContinue)
    $states = [ordered]@{}
    foreach ($g in ($tcp | Group-Object State)) { $states[$g.Name] = $g.Count }
    $row['tcp'] = $states
    $row['tcpTotal'] = $tcp.Count
    $row['tcpDynamic'] = @($tcp | Where-Object { $_.LocalPort -ge 49152 }).Count
    $row['tcpByProcess'] = @($tcp | Group-Object OwningProcess | Sort-Object Count -Descending | Select-Object -First 5 | ForEach-Object {
        $proc = Get-Process -Id ([int]$_.Name) -ErrorAction SilentlyContinue
        [pscustomobject]@{ pid = [int]$_.Name; name = $(if ($proc) { $proc.ProcessName } else { '?' }); n = $_.Count }
      })
  } catch {
    $row['tcpError'] = "$_"
  }
  try {
    $procs = @(Get-Process)
    $row['processes'] = $procs.Count
    $row['chrome'] = @($procs | Where-Object { $_.ProcessName -like 'chrom*' -or $_.ProcessName -like 'headless*' }).Count
    $row['node'] = @($procs | Where-Object { $_.ProcessName -eq 'node' }).Count
    $row['handles'] = ($procs | Measure-Object HandleCount -Sum).Sum
  } catch {
    $row['processError'] = "$_"
  }
  ($row | ConvertTo-Json -Compress -Depth 6) | Add-Content -Path $Out -Encoding utf8
  Start-Sleep -Seconds ([math]::Max(0, $IntervalSeconds - 1))
}
