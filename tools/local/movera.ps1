<#
  Movera local launcher: portable Node + the PostgreSQL bundled in node_modules.

  Use START_MOVERA_LOCAL.bat / STOP_MOVERA_LOCAL.bat in the project root.
  START_MOVERA.bat is the alternative for a machine with PostgreSQL 18
  installed as a Windows service.

  Services run without windows; their output goes to logs\*.log.
#>
param(
  [Parameter(Mandatory = $true)][ValidateSet('start', 'stop')][string]$Action,
  [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$Logs = Join-Path $Root 'logs'
$Backend = Join-Path $Root 'apps\backend'
$Frontend = Join-Path $Root 'apps\frontend'
$Pose = Join-Path $Root 'services\pose-service'
$PgData = Join-Path $Backend '.pgdata'
$PgCtl = Join-Path $Root 'node_modules\@embedded-postgres\windows-x64\native\bin\pg_ctl.exe'
$Python = Join-Path $Pose '.venv\Scripts\python.exe'
$DbPort = 55432

# The portable copy beside the project folder wins; otherwise Node from PATH.
$Node = Join-Path (Split-Path $Root -Parent) 'node\node.exe'
if (-not (Test-Path $Node)) {
  $found = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($found) { $Node = $found.Source } else { $Node = $null }
}

# Every command line contains the full project path. That is how Get-PortOwner
# tells Movera's processes from an unrelated program on the same port.
$Services = @(
  @{ Name = 'Backend'; Port = 3000; Dir = $Backend; Log = 'backend.log'; Exe = $Node; Tries = 60
     Url = 'http://localhost:3000/api/v1/ready'
     Args = "`"$Backend\dist\main.js`"" },
  @{ Name = 'Pose service'; Port = 8000; Dir = $Pose; Log = 'pose-service.log'; Exe = $Python; Tries = 120
     Url = 'http://localhost:8000/ready'
     Args = "-m uvicorn app.main:app --app-dir `"$Pose`" --host 127.0.0.1 --port 8000" },
  @{ Name = 'Frontend'; Port = 5173; Dir = $Frontend; Log = 'frontend.log'; Exe = $Node; Tries = 60
     Url = 'http://localhost:5173/'
     Args = "`"$Root\node_modules\vite\bin\vite.js`" --strictPort" }
)

function Get-PortOwner([int]$Port) {
  $conn = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue |
    Select-Object -First 1
  if (-not $conn) { return $null }
  $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$($conn.OwningProcess)"
  $text = "$($proc.CommandLine) $($proc.ExecutablePath)"
  return [pscustomobject]@{
    Id = $conn.OwningProcess
    Name = $proc.Name
    IsMovera = $text.IndexOf("$Root\", [StringComparison]::OrdinalIgnoreCase) -ge 0
  }
}

# Runs a command in a hidden console with its output in a log file.
function Start-Hidden([string]$Exe, [string]$Arguments, [string]$Dir, [string]$Log) {
  $line = "/d /s /c `"`"$Exe`" $Arguments > `"$(Join-Path $Logs $Log)`" 2>&1`""
  return Start-Process $env:ComSpec -ArgumentList $line -WorkingDirectory $Dir -WindowStyle Hidden -PassThru
}

function Show-Log([string]$Log) {
  $path = Join-Path $Logs $Log
  Write-Host "    Last lines of ${path}:"
  if (Test-Path $path) { Get-Content $path -Tail 15 | ForEach-Object { Write-Host "      $_" } }
}

function Assert-PortUsable([int]$Port, [string]$Name) {
  $owner = Get-PortOwner $Port
  if ($owner -and -not $owner.IsMovera) {
    throw "$Name needs port $Port, but $($owner.Name) (PID $($owner.Id)) is using it. Close that program, or if Movera was started as administrator, run STOP_MOVERA_LOCAL.bat as administrator."
  }
  return [bool]$owner
}

function Start-Movera {
  if (-not $Node) { throw 'Node.js was not found, neither beside the project folder nor on PATH.' }
  foreach ($need in @(
      @($PgCtl, 'Run "npm ci" in the project root.'),
      @($Python, 'Create services\pose-service\.venv and install requirements.txt.'),
      @("$PgData\PG_VERSION", 'The local database has not been created.'),
      @("$Backend\.env", 'Copy apps\backend\.env.example and fill it in.'),
      @("$Pose\.env", 'Copy services\pose-service\.env.example and fill it in.'))) {
    if (-not (Test-Path $need[0])) { throw "Missing $($need[0]). $($need[1])" }
  }
  New-Item -ItemType Directory -Force $Logs | Out-Null

  # Check every port first, so a conflict stops the launch before it is half done.
  $dbRunning = Assert-PortUsable $DbPort 'Database'
  foreach ($s in $Services) { $s.Running = Assert-PortUsable $s.Port $s.Name }

  if ($dbRunning) {
    Write-Host '  [OK] Database already running'
  } else {
    # pg_ctl, not postgres.exe or dev-db.js: PostgreSQL refuses to run with
    # administrator rights, and pg_ctl drops them before starting the server.
    $pgArgs = "start -w -t 60 -D `"$PgData`" -l `"$Logs\postgres.log`" -o `"-p $DbPort -c listen_addresses=127.0.0.1`""
    $p = Start-Hidden $PgCtl $pgArgs $Backend 'pg_ctl.log'
    $p.WaitForExit()
    if (-not (Get-PortOwner $DbPort)) { Show-Log 'postgres.log'; throw 'The database did not start.' }
    Write-Host '  [OK] Database started'
  }

  if (-not $Services[0].Running) {
    Write-Host '  ...  Compiling the backend'
    Push-Location $Backend
    try { & $Node "$Root\node_modules\typescript\bin\tsc" -p tsconfig.build.json | Out-Host }
    finally { Pop-Location }
    if ($LASTEXITCODE -ne 0) { throw 'The backend failed to compile; see the errors above.' }
  }

  foreach ($s in $Services) {
    if (-not $s.Running) { $s.Process = Start-Hidden $s.Exe $s.Args $s.Dir $s.Log }
  }
  foreach ($s in $Services) {
    $ready = $false
    for ($i = 0; $i -lt $s.Tries -and -not $ready; $i++) {
      try { $ready = (Invoke-WebRequest $s.Url -UseBasicParsing -TimeoutSec 5).StatusCode -eq 200 } catch { }
      if (-not $ready) {
        if ($s.Process -and $s.Process.HasExited) { break }
        Start-Sleep -Seconds 1
      }
    }
    if (-not $ready) { Show-Log $s.Log; throw "$($s.Name) did not become ready." }
    if ($s.Running) { $state = 'already running' } else { $state = 'started' }
    Write-Host "  [OK] $($s.Name) $state"
  }

  Write-Host "`n  Movera is running at http://localhost:5173"
  Write-Host "  Logs (including email links): $Logs"
  Write-Host '  To stop it, run STOP_MOVERA_LOCAL.bat. Closing this window does not stop it.'
  if (-not $NoBrowser) { Start-Process 'http://localhost:5173' }
}

function Stop-Movera {
  $failed = $false
  foreach ($s in $Services) {
    $owner = Get-PortOwner $s.Port
    if (-not $owner) { Write-Host "  [--] $($s.Name) was not running"; continue }
    if (-not $owner.IsMovera) {
      Write-Host "  [!]  Port $($s.Port) belongs to $($owner.Name) (PID $($owner.Id)), not recognised as Movera; left alone"
      $failed = $true
      continue
    }
    Stop-Process -Id $owner.Id -Force
    Write-Host "  [OK] $($s.Name) stopped"
  }

  $db = Get-PortOwner $DbPort
  if (-not $db) {
    Write-Host '  [--] Database was not running'
  } elseif (-not $db.IsMovera) {
    Write-Host "  [!]  Port $DbPort belongs to $($db.Name) (PID $($db.Id)), not recognised as Movera; left alone"
    $failed = $true
  } else {
    & $PgCtl stop -w -m fast -D $PgData | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'The database did not stop cleanly.' }
    Write-Host '  [OK] Database stopped'
  }
  if ($failed) { throw 'Some ports were left alone. If Movera was started as administrator, run this as administrator too.' }
}

try {
  Write-Host "`n  MOVERA (local setup) - $Action`n"
  if ($Action -eq 'start') { Start-Movera } else { Stop-Movera }
  exit 0
} catch {
  Write-Host "`n  [ERROR] $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
