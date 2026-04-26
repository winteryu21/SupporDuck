<#
.SYNOPSIS
  Stop SupporDuck server and clean up all port-bound node processes.

.DESCRIPTION
  Finds node processes listening on SupporDuck ports (3333, 10531)
  and forcefully terminates them. Useful when switching accounts
  or when the server didn't shut down cleanly.

.PARAMETER Ports
  Ports to scan (defaults to 3333 and 10531).
#>
param(
  [int[]] $Ports = @(3333, 10531)
)

$ErrorActionPreference = "Stop"

function Get-ListeningPidForPort {
  param([int] $Port)

  $lines = netstat -ano -p tcp | Select-String -Pattern "LISTENING"
  foreach ($line in $lines) {
    $text = $line.Line.Trim()
    if ($text -notmatch "^\s*TCP\s+\S+:$Port\s+\S+\s+LISTENING\s+(\d+)\s*$") {
      continue
    }
    [int] $Matches[1]
  }
}

Write-Host ""
Write-Host "SupporDuck - Server Stop"
Write-Host "========================"
Write-Host ""

$pids = @()
foreach ($port in $Ports) {
  $found = Get-ListeningPidForPort -Port $port
  if ($found) {
    Write-Host "Port ${port}: found PID(s) $($found -join ', ')"
    $pids += $found
  } else {
    Write-Host "Port ${port}: no listeners"
  }
}
$pids = $pids | Sort-Object -Unique

if ($pids.Count -eq 0) {
  Write-Host ""
  Write-Host "No node processes found on ports $($Ports -join ', ')."
} else {
  Write-Host ""
  foreach ($pidValue in $pids) {
    $proc = Get-Process -Id $pidValue -ErrorAction SilentlyContinue
    if (-not $proc) { continue }

    if ($proc.ProcessName -ne "node") {
      Write-Host "[skip] PID $pidValue ($($proc.ProcessName)) - not a node process"
      continue
    }

    Write-Host "[kill] PID $pidValue ($($proc.ProcessName)) started $($proc.StartTime)"
    Stop-Process -Id $pidValue -Force
  }
}

Write-Host ""
Write-Host "Done. Server was not restarted."
Write-Host "To start again: npm run dev"
