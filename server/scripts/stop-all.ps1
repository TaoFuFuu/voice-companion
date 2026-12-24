# Stop Columbina Voice: legacy watchdog (if any), visible-console supervisor, local server and SSH tunnel.
# Only processes whose command line matches THIS project are stopped (stale PIDs are ignored).
$ErrorActionPreference = 'SilentlyContinue'
$Logs = 'F:\dsh\voice\logs'

function Get-AllProcs {
  try { return @(Get-CimInstance Win32_Process) } catch { return @() }
}
function Stop-Matching([string]$NamePattern, [string]$CmdPattern) {
  $procs = Get-AllProcs
  foreach ($p in $procs) {
    if ($p.Name -notmatch $NamePattern) { continue }
    if ($p.CommandLine -and ($p.CommandLine -match $CmdPattern)) {
      try { Stop-Process -Id ([int]$p.ProcessId) -Force -ErrorAction Stop } catch {}
    }
  }
}

# 1) legacy background watchdog (should not exist anymore, kept for cleanup of old sessions)
Stop-Matching '^(powershell|pwsh)\.exe$' 'F:\\dsh\\voice\\scripts\\watchdog\.ps1'
Start-Sleep -Milliseconds 300
# 2) foreground console supervisor
Stop-Matching '^node\.exe$' 'F:\\dsh\\voice\\scripts\\foreground-service\.mjs'
Stop-Matching '^node\.exe$' 'F:\\dsh\\voice\\scripts\\console-start\.mjs'
Start-Sleep -Milliseconds 400
# 3) local voice server
Stop-Matching '^node\.exe$' 'F:\\dsh\\voice\\server\.mjs'
# 4) only our SSH reverse tunnel
Stop-Matching '^ssh\.exe$' '127\.0\.0\.1:8787:127\.0\.0\.1:8787.*aliyun'
# 5) close the visible cmd window running our start-voice.bat (if any)
Stop-Matching '^cmd\.exe$' 'start-voice\.bat'
foreach ($name in @('watchdog.pid','server.pid','tunnel.pid','console.pid','watchdog.heartbeat')) {
  Remove-Item (Join-Path $Logs $name) -Force -ErrorAction SilentlyContinue
}
Write-Output 'stopped (only this project processes)'
