# uia.ps1 <title|shown|close|front> <pid>: the real Visor window through UI Automation (no screen capture), for
# harness.mjs. It finds the window among the desktop's children by process id and width. `shown` looks once and says
# `shown` or `hidden`; `close` presses the title bar's Close button; `front` names the process that has the keyboard.
param([string]$Action, [int]$ProcId)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$A = [System.Windows.Automation.AutomationElement]
$root = $A::RootElement
# front: the process id of the top-level window that has the keyboard (or `none`). Quiet runs check it is never Visor's.
if ($Action -eq 'front') {
  try {
    $e = $A::FocusedElement
    $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
    while ($e) {
      $p = $walker.GetParent($e)
      if (-not $p -or [System.Windows.Automation.Automation]::Compare($p, $root)) { break }
      $e = $p
    }
    if ($e) { $e.Current.ProcessId } else { 'none' }
  } catch { 'none' }
  exit 0
}
$cond = New-Object System.Windows.Automation.PropertyCondition($A::ProcessIdProperty, $ProcId)
$win = $null
$tries = if ($Action -eq 'shown') { 1 } else { 40 }
for ($i = 0; $i -lt $tries -and -not $win; $i++) {
  $win = $root.FindAll([System.Windows.Automation.TreeScope]::Children, $cond) | Where-Object { $_.Current.BoundingRectangle.Width -gt 300 } | Select-Object -First 1
  if (-not $win) { Start-Sleep -Milliseconds 250 }
}
if ($Action -eq 'shown') { if ($win -and -not $win.Current.IsOffscreen) { 'shown' } else { 'hidden' }; exit 0 }
if (-not $win) { Write-Output 'NO-WINDOW'; exit 1 }
# The title bar's buttons, found by walking only the elements that reach into the top 60 px of the window: a search over
# every descendant walks the whole page, and on a long document with highlighted code UI Automation gives up (or takes
# seconds) before it reaches them.
function Find-BarButton($Element, [string]$ButtonName, [double]$BarBottom, [int]$Depth) {
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $child = $walker.GetFirstChild($Element)
  while ($child) {
    $c = $child.Current
    if ($c.ControlType -eq [System.Windows.Automation.ControlType]::Button -and $c.Name -eq $ButtonName) { return $child }
    if ($Depth -lt 14 -and $c.BoundingRectangle.Top -lt $BarBottom) {
      $found = Find-BarButton $child $ButtonName $BarBottom ($Depth + 1)
      if ($found) { return $found }
    }
    $child = $walker.GetNextSibling($child)
  }
  return $null
}
switch ($Action) {
  'title' { Write-Output $win.Current.Name }
  'close' {
    # The page's buttons reach UI Automation a moment after the page is drawn, later on a busy PC.
    $b = $null
    for ($i = 0; $i -lt 40 -and -not $b; $i++) {
      $b = Find-BarButton $win 'Close' ($win.Current.BoundingRectangle.Top + 60) 0
      if (-not $b) { Start-Sleep -Milliseconds 250 }
    }
    if (-not $b) { Write-Output 'NO-CLOSE'; exit 1 }
    $b.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    Write-Output 'closed'
  }
}
