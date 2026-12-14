param([string]$StatusFile, [switch]$CheckOnly, [switch]$Schedule, [string]$TaskName)

$ErrorActionPreference = 'Stop'

function Publish-Status([string]$Message) {
  if ($StatusFile) {
    [IO.File]::WriteAllText($StatusFile, $Message, [Text.Encoding]::UTF8)
  } else {
    [Console]::Out.WriteLine($Message)
    [Console]::Out.Flush()
  }
}

if ($Schedule) {
  $name = 'SelfAgent-Codex-Restart-' + [guid]::NewGuid().ToString('N')
  $registered = $false
  try {
    $arguments = '-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}" -StatusFile "{1}" -TaskName {2}' -f $PSCommandPath, $StatusFile, $name
    if ($CheckOnly) { $arguments += ' -CheckOnly' }
    $action = New-ScheduledTaskAction -Execute (Join-Path $PSHOME 'powershell.exe') -Argument $arguments
    $user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 1)
    Register-ScheduledTask -TaskName $name -Action $action -Principal $principal -Settings $settings | Out-Null
    $registered = $true
    Start-ScheduledTask -TaskName $name
  } catch {
    if ($registered) { Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue }
    Publish-Status ('ERROR: ' + $_.Exception.Message)
    exit 1
  }
  return
}

$mutex = $null
$locked = $false
$ready = $false
try {
  if ($StatusFile -and -not (Test-Path -LiteralPath (Split-Path -Parent $StatusFile))) {
    throw 'The restart request expired before the helper started.'
  }
  $mutex = New-Object System.Threading.Mutex($false, 'Local\SelfAgent.Codex.Restart')
  try { $locked = $mutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $locked = $true }
  if (-not $locked) { throw 'Codex restart is already in progress.' }
  $logDir = Join-Path $env:LOCALAPPDATA 'SelfAgent\codex-plugin'
  New-Item -ItemType Directory -Force -Path $logDir | Out-Null
  $log = Join-Path $logDir 'restart.log'
  $sessionId = [System.Diagnostics.Process]::GetCurrentProcess().SessionId
  $targets = @(Get-CimInstance Win32_Process -Filter "Name = 'ChatGPT.exe'" | Where-Object {
    $_.SessionId -eq $sessionId -and
    $_.ExecutablePath -match '[\\/]WindowsApps[\\/]OpenAI\.Codex_[^\\/]+[\\/]app[\\/]ChatGPT\.exe$' -and
    $_.CommandLine -notmatch '(?:^|\s)--type='
  })
  if ($targets.Count -ne 1) { throw "Expected one Codex desktop main process; found $($targets.Count)." }
  $target = $targets[0]
  $app = @(Get-StartApps | Where-Object { $_.AppID -match '^OpenAI\.Codex_[^!]+!App$' })
  if ($app.Count -ne 1) { throw "Expected one Codex app entry; found $($app.Count)." }
  Publish-Status 'READY'
  $ready = $true
  if ($CheckOnly) { return }
  Start-Sleep -Seconds 3
  $current = Get-CimInstance Win32_Process -Filter "ProcessId = $($target.ProcessId)"
  if ($null -eq $current -or $current.CreationDate -ne $target.CreationDate -or $current.ExecutablePath -ne $target.ExecutablePath) { throw 'Codex process changed before restart.' }
  $process = Get-Process -Id $target.ProcessId -ErrorAction Stop
  $null = $process.Handle
  if ($process.MainWindowHandle -ne 0) { $null = $process.CloseMainWindow() }
  if (-not $process.WaitForExit(5000)) { $process.Kill(); $null = $process.WaitForExit(10000) }
  if (-not $process.HasExited) { throw 'Codex did not exit.' }
  Start-Process explorer.exe -ArgumentList ('shell:AppsFolder\' + $app[0].AppID)
  Add-Content -LiteralPath $log -Value "$(Get-Date -Format o) Requested Codex restart."
} catch {
  if (-not $ready -or -not $StatusFile) {
    try { Publish-Status ('ERROR: ' + $_.Exception.Message) } catch {}
  }
  if (-not $log) { $log = Join-Path $env:TEMP 'selfagent-codex-restart.log' }
  try { Add-Content -LiteralPath $log -Value "$(Get-Date -Format o) Restart failed: $($_.Exception.Message)" } catch {}
  exit 1
} finally {
  if ($locked) { $mutex.ReleaseMutex() }
  if ($mutex) { $mutex.Dispose() }
  if ($TaskName) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    if ($ready -and -not $CheckOnly) {
      Remove-Item -LiteralPath $StatusFile, $PSCommandPath -Force -ErrorAction SilentlyContinue
      Remove-Item -LiteralPath (Split-Path -Parent $StatusFile) -ErrorAction SilentlyContinue
    }
  }
}
