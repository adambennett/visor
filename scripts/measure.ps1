# measure.ps1 [-Exe <visor.exe>] [-File <a.md>] [-Big <large.md>] [-Runs 3]
# Start time and memory of the built Visor. Runs its own Visor (VISOR_INSTANCE=measure, its
# own data and WebView2 folders under target\measure), so an installed Visor that is open is never touched, and closes
# only the windows it started (through UI Automation's Close button, which saves as usual).
#  - Start: from Start-Process to the window shown (UI Automation sees it on screen), polled every 15 ms in this
#    process. The first run is the coldest (a fresh WebView2 profile); later runs reuse it, as a normal day does.
#  - Memory: the private working set (what Task Manager's Memory column shows) of visor.exe and every process under it
#    (WebView2's), after the page settles; then again with the large file opened in a second tab.
param(
  [string]$Exe = (Join-Path (Split-Path $PSScriptRoot -Parent) 'target\release\visor.exe'),
  [string]$File = (Join-Path (Split-Path $PSScriptRoot -Parent) 'crates\visor-core\tests\snapshots\guide.md'),
  [string]$Big = '',
  [int]$Runs = 3
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$A = [System.Windows.Automation.AutomationElement]
$root = Split-Path $PSScriptRoot -Parent
$T = Join-Path $root 'target\measure'
if (Test-Path -LiteralPath $T) { Remove-Item -LiteralPath $T -Recurse -Force }
New-Item -ItemType Directory -Force $T | Out-Null
$env:VISOR_INSTANCE = 'measure'
$env:VISOR_DATA_DIR = Join-Path $T 'data'
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $T 'wv2'

function Find-Window([int]$ProcId) {
  $cond = New-Object System.Windows.Automation.PropertyCondition($A::ProcessIdProperty, $ProcId)
  $A::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, $cond) |
    Where-Object { $_.Current.BoundingRectangle.Width -gt 300 -and -not $_.Current.IsOffscreen } | Select-Object -First 1
}
function Get-TreeIds([int]$Top) {
  $all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId
  $ids = @($Top)
  $grew = $true
  while ($grew) {
    $more = $all | Where-Object { $ids -contains $_.ParentProcessId -and $ids -notcontains $_.ProcessId } | ForEach-Object { $_.ProcessId }
    $grew = @($more).Count -gt 0
    $ids += $more
  }
  $ids
}
function Get-PrivateMB([int]$Top) {
  $ids = Get-TreeIds $Top
  $perf = Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object { $ids -contains [int]$_.IDProcess }
  $sum = ($perf | Measure-Object -Property WorkingSetPrivate -Sum).Sum
  [pscustomobject]@{ MB = [math]::Round($sum / 1MB, 1); Processes = @($perf).Count }
}
function Close-Visor($Proc) {
  $win = Find-Window $Proc.Id
  if ($win) {
    # WindowPattern's Close is the same close request as Alt+F4: the page saves, then the window goes.
    $b = $win.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern)
    $b.Close()
  }
  $closeWatch = [System.Diagnostics.Stopwatch]::StartNew()
  $gone = $Proc.WaitForExit(20000)
  Write-Output ("  close: {0} after {1} ms (button found: {2})" -f $(if ($gone) { "exited" } else { "still running" }), $closeWatch.ElapsedMilliseconds, [bool]$b)
  if (-not $gone) { Write-Output "Visor $($Proc.Id) did not close; stopping the one this script started"; Stop-Process -Id $Proc.Id }
}

$starts = @()
for ($i = 1; $i -le $Runs; $i++) {
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $p = Start-Process -FilePath $Exe -ArgumentList "`"$File`"" -PassThru
  $win = $null
  while (-not $win -and $sw.ElapsedMilliseconds -lt 20000) { $win = Find-Window $p.Id; if (-not $win) { Start-Sleep -Milliseconds 15 } }
  $ms = $sw.ElapsedMilliseconds
  if (-not $win) { Write-Output "run ${i}: no window after 20 s; not counted"; if (-not $p.HasExited) { Stop-Process -Id $p.Id }; continue }
  $starts += $ms
  Write-Output ("run {0}: launch to window shown {1} ms{2}" -f $i, $ms, $(if ($i -eq 1) { ' (fresh WebView2 profile)' } else { '' }))
  Start-Sleep -Seconds 4
  if ($i -eq $Runs) {
    $m = Get-PrivateMB $p.Id
    Write-Output ("memory, one file open: {0} MB private working set over {1} processes" -f $m.MB, $m.Processes)
    if ($Big) {
      $sw2 = [System.Diagnostics.Stopwatch]::StartNew()
      $second = Start-Process -FilePath $Exe -ArgumentList "`"$Big`"" -PassThru
      $second.WaitForExit(10000) | Out-Null
      Write-Output ("second launch with the large file handed over in {0} ms" -f $sw2.ElapsedMilliseconds)
      Start-Sleep -Seconds 5
      $m2 = Get-PrivateMB $p.Id
      Write-Output ("memory, with the large file open too: {0} MB over {1} processes" -f $m2.MB, $m2.Processes)
    }
  }
  Close-Visor $p
  Start-Sleep -Seconds 2
}
$sorted = @($starts | Sort-Object)
if ($sorted.Count) { Write-Output ("launch to window shown, median of {0}: {1} ms" -f $sorted.Count, $sorted[[int][math]::Floor(($sorted.Count - 1) / 2)]) }
