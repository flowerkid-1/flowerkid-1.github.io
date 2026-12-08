[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [ValidateSet('install', 'status', 'disable', 'enable', 'run')]
    [string]$Action = 'status',

    [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9 _.-]{0,127}$')]
    [string]$TaskName = 'flower-SiYuan-Sync',

    [string]$RepositoryPath = ''
)

# Compatible with Windows PowerShell 5.1. This wrapper never records child output,
# note titles, note bodies, API tokens, or credentials. It does not edit the vault.
Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
if (-not $RepositoryPath) { $RepositoryPath = Split-Path -Parent $PSScriptRoot }
$script:Repo = [IO.Path]::GetFullPath($RepositoryPath)
$script:Self = [IO.Path]::GetFullPath($PSCommandPath)
$script:Bridge = Join-Path $script:Repo 'scripts\update-siyuan-flower.mjs'
$script:Store = Join-Path $env:LOCALAPPDATA 'flower-sync'
$script:StateFile = Join-Path $script:Store 'state.json'
$script:LogFile = Join-Path $script:Store 'sync.log'
$script:TaskPath = '\'
$script:Identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$script:UserId = $script:Identity.User.Value

function Resolve-Node {
    $found = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($found -and (Test-Path -LiteralPath $found.Source -PathType Leaf)) { return $found.Source }

    # Discover the installed runtime on each run, so a Codex update does not leave
    # a task permanently pointing at an old, versioned WindowsApps directory.
    if (Get-Command Get-AppxPackage -ErrorAction SilentlyContinue) {
        $packages = @(Get-AppxPackage -Name '*CodexPrimaryRuntime*' -ErrorAction SilentlyContinue |
            Sort-Object Version -Descending)
        foreach ($package in $packages) {
            if ($package.InstallLocation) {
                $candidate = Join-Path $package.InstallLocation 'dependencies\node\bin\node.exe'
                if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
            }
        }
    }
    return $null
}

function Resolve-GitDirectory {
    $found = Get-Command git.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($found -and (Test-Path -LiteralPath $found.Source -PathType Leaf)) {
        return (Split-Path -Parent $found.Source)
    }
    foreach ($candidate in @('D:\Program Files\Git\cmd', 'C:\Program Files\Git\cmd',
            (Join-Path $env:LOCALAPPDATA 'Programs\Git\cmd'))) {
        if (Test-Path -LiteralPath (Join-Path $candidate 'git.exe') -PathType Leaf) { return $candidate }
    }
    return $null
}

function Test-SiYuanRunning {
    return [bool](Get-Process -Name SiYuan -ErrorAction SilentlyContinue | Select-Object -First 1)
}

function Test-SiYuanPort {
    $client = New-Object Net.Sockets.TcpClient
    try {
        $connection = $client.ConnectAsync('127.0.0.1', 6806)
        if (-not $connection.Wait(1500)) { return $false }
        return $client.Connected
    } catch { return $false }
    finally { $client.Dispose() }
}

function Read-SyncState {
    $state = [ordered]@{
        schemaVersion = 1
        lastCheckUtc = $null
        lastCheck = $null
        lastAttemptUtc = $null
        lastOutcome = $null
        lastExitCode = $null
        lastSuccessUtc = $null
        lastFailureUtc = $null
        lastFailureCategory = $null
    }
    if (Test-Path -LiteralPath $script:StateFile -PathType Leaf) {
        try {
            $saved = Get-Content -LiteralPath $script:StateFile -Raw -Encoding UTF8 | ConvertFrom-Json
            foreach ($key in @($state.Keys)) {
                if ($saved.PSObject.Properties[$key]) { $state[$key] = $saved.$key }
            }
        } catch {
            # A corrupt state file must not prevent the next check; only fixed
            # categories are saved, never exception text or child process output.
            $state.lastFailureCategory = 'state-unreadable'
        }
    }
    return $state
}

function Save-SyncState($State) {
    $temporary = Join-Path $script:Store ('state.' + $PID + '.tmp')
    try {
        $State | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath $temporary -Encoding UTF8
        Move-Item -LiteralPath $temporary -Destination $script:StateFile -Force
    } finally {
        if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary -Force }
    }
}

function Write-SyncLog([string]$Code, [Nullable[int]]$ExitCode = $null) {
    # One 256 KiB current log plus one previous log. Code values below are fixed;
    # arbitrary error messages and all Node stdout/stderr are deliberately omitted.
    if ((Test-Path -LiteralPath $script:LogFile) -and
            (Get-Item -LiteralPath $script:LogFile).Length -ge 262144) {
        Move-Item -LiteralPath $script:LogFile -Destination ($script:LogFile + '.1') -Force
    }
    $line = [DateTime]::UtcNow.ToString('o') + ' ' + $Code
    if ($null -ne $ExitCode) { $line += ' exit=' + $ExitCode }
    Add-Content -LiteralPath $script:LogFile -Value $line -Encoding UTF8
}

function Get-ManagedTask {
    return Get-ScheduledTask -TaskPath $script:TaskPath -TaskName $TaskName -ErrorAction SilentlyContinue
}

function Assert-TaskOwner($Task) {
    if (-not $Task) { return }
    $owner = $Task.Principal.UserId
    if ($owner -ne $script:UserId -and $owner -ne $script:Identity.Name) {
        throw 'A task with this name belongs to another user. Choose a different TaskName.'
    }
}

function Quote-FileArgument([string]$Value) {
    if ($Value.Contains('"') -or $Value.Contains("`r") -or $Value.Contains("`n")) {
        throw 'Unsupported character in a task argument.'
    }
    # Double trailing backslashes before a closing quote for native argv parsing.
    return '"' + ($Value -replace '(\\+)$', '$1$1') + '"'
}

function Install-SyncTask {
    if (-not (Test-Path -LiteralPath $script:Bridge -PathType Leaf)) { throw 'The flower update script was not found.' }
    if (-not (Resolve-Node)) { throw 'Node.js was not found in PATH or the Codex runtime package.' }
    if (-not (Resolve-GitDirectory)) { throw 'Git was not found.' }
    $existing = Get-ManagedTask
    Assert-TaskOwner $existing
    $powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $arguments = '-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File ' +
        (Quote-FileArgument $script:Self) + ' -Action run -TaskName ' + (Quote-FileArgument $TaskName) +
        ' -RepositoryPath ' + (Quote-FileArgument $script:Repo)
    $taskAction = New-ScheduledTaskAction -Execute $powershell -Argument $arguments -WorkingDirectory $script:Repo
    # Omitting RepetitionDuration intentionally produces an indefinite repetition.
    $timer = New-ScheduledTaskTrigger -Once -At ((Get-Date).AddMinutes(1)) -RepetitionInterval (New-TimeSpan -Minutes 5)
    $logon = New-ScheduledTaskTrigger -AtLogOn -User $script:UserId
    $principal = New-ScheduledTaskPrincipal -UserId $script:UserId -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 15) `
        -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -Hidden
    $definition = New-ScheduledTask -Action $taskAction -Trigger @($timer, $logon) -Principal $principal `
        -Settings $settings -Description 'Every 5 minutes, publish allowlisted flower notes only while SiYuan is running. Current user, limited privileges; no stored password.'
    try {
        Register-ScheduledTask -TaskName $TaskName -TaskPath $script:TaskPath -InputObject $definition -Force | Out-Null
    } catch {
        throw 'Windows rejected current-user task registration. No elevated task was requested. A user Startup shortcut is the fallback; this script has not installed that fallback.'
    }
    Write-Output ('Installed current-user task: ' + $TaskName + '. It checks in one minute, every five minutes, and at logon.')
}

function Stop-ChildTree([Diagnostics.Process]$Child) {
    if ($Child.HasExited) { return }
    # Kill only the process tree this wrapper started. Do not leave an Astro/Git
    # subprocess publishing after the wrapper has released its exclusive lock.
    $stopInfo = New-Object Diagnostics.ProcessStartInfo
    $stopInfo.FileName = Join-Path $env:SystemRoot 'System32\taskkill.exe'
    $stopInfo.Arguments = '/PID ' + $Child.Id + ' /T /F'
    $stopInfo.UseShellExecute = $false
    $stopInfo.CreateNoWindow = $true
    $stopInfo.RedirectStandardOutput = $true
    $stopInfo.RedirectStandardError = $true
    $stopper = New-Object Diagnostics.Process
    $stopper.StartInfo = $stopInfo
    try {
        if ($stopper.Start()) {
            $discardOut = $stopper.StandardOutput.ReadToEndAsync()
            $discardError = $stopper.StandardError.ReadToEndAsync()
            $stopper.WaitForExit()
        }
    } finally { $stopper.Dispose() }
}

function Invoke-Sync {
    [IO.Directory]::CreateDirectory($script:Store) | Out-Null
    $lock = $null
    try {
        try {
            $lock = New-Object IO.FileStream((Join-Path $script:Store 'run.lock'),
                [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
        } catch [IO.IOException] {
            # A second scheduled/manual wrapper must not touch the active run.
            return 0
        }
        $state = Read-SyncState
        $state.lastCheckUtc = [DateTime]::UtcNow.ToString('o')
        if (-not (Test-SiYuanRunning)) {
            $state.lastCheck = 'skipped-siyuan-closed'
            Save-SyncState $state
            Write-SyncLog 'skipped-siyuan-closed'
            return 0
        }
        if (-not (Test-SiYuanPort)) {
            $state.lastCheck = 'skipped-api-unreachable'
            Save-SyncState $state
            Write-SyncLog 'skipped-api-unreachable'
            return 0
        }
        $state.lastCheck = 'ready'
        $state.lastAttemptUtc = [DateTime]::UtcNow.ToString('o')
        $state.lastOutcome = 'running'
        $state.lastExitCode = $null
        Save-SyncState $state
        $category = 'wrapper-failed'
        $child = $null
        try {
            $node = Resolve-Node
            if (-not $node) { $category = 'node-unavailable'; throw 'node-unavailable' }
            $gitDirectory = Resolve-GitDirectory
            if (-not $gitDirectory) { $category = 'git-unavailable'; throw 'git-unavailable' }
            if (-not (Test-Path -LiteralPath $script:Bridge -PathType Leaf)) {
                $category = 'bridge-unavailable'; throw 'bridge-unavailable'
            }
            $info = New-Object Diagnostics.ProcessStartInfo
            $info.FileName = $node
            $info.Arguments = (Quote-FileArgument $script:Bridge) + ' --publish --auto'
            $info.WorkingDirectory = $script:Repo
            $info.UseShellExecute = $false
            $info.CreateNoWindow = $true
            $info.RedirectStandardOutput = $true
            $info.RedirectStandardError = $true
            $info.EnvironmentVariables['PATH'] = $gitDirectory + ';' + $env:PATH
            $info.EnvironmentVariables['GIT_TERMINAL_PROMPT'] = '0'
            $info.EnvironmentVariables['GCM_INTERACTIVE'] = 'Never'
            $child = New-Object Diagnostics.Process
            $child.StartInfo = $info
            if (-not $child.Start()) { $category = 'node-start-failed'; throw 'node-start-failed' }
            # Drain both streams to avoid deadlock, but do not persist their text.
            $discardOut = $child.StandardOutput.ReadToEndAsync()
            $discardError = $child.StandardError.ReadToEndAsync()
            Write-SyncLog 'started'
            if (-not $child.WaitForExit(12 * 60 * 1000)) {
                $category = 'update-timeout'
                Stop-ChildTree $child
                throw 'update-timeout'
            }
            $exitCode = $child.ExitCode
            $state.lastExitCode = $exitCode
            if ($exitCode -ne 0) { $category = 'update-failed'; throw 'update-failed' }
            $state.lastOutcome = 'success'
            $state.lastSuccessUtc = [DateTime]::UtcNow.ToString('o')
            Save-SyncState $state
            Write-SyncLog 'success' $exitCode
            return 0
        } catch {
            $state.lastOutcome = 'failed'
            $state.lastFailureUtc = [DateTime]::UtcNow.ToString('o')
            $state.lastFailureCategory = $category
            Save-SyncState $state
            Write-SyncLog $category $state.lastExitCode
            # The Node updater owns its safe retry rules. Never reset, clean,
            # unstage, amend, force-push, or delete any local draft on failure.
            return 1
        } finally {
            if ($child) {
                if (-not $child.HasExited) { Stop-ChildTree $child }
                $child.Dispose()
            }
        }
    } finally { if ($lock) { $lock.Dispose() } }
}

try {
    switch ($Action) {
        'install' { Install-SyncTask }
        'status' {
            $task = Get-ManagedTask
            $details = if ($task) { Get-ScheduledTaskInfo -InputObject $task } else { $null }
            [pscustomobject]@{
                TaskName = $TaskName
                Installed = [bool]$task
                TaskState = if ($task) { [string]$task.State } else { 'Not installed' }
                TaskUser = if ($task) { $task.Principal.UserId } else { $null }
                TaskRunLevel = if ($task) { [string]$task.Principal.RunLevel } else { $null }
                LastTaskResult = if ($details) { $details.LastTaskResult } else { $null }
                NextRunTime = if ($details) { $details.NextRunTime } else { $null }
                NodePath = Resolve-Node
                GitDirectory = Resolve-GitDirectory
                SiYuanRunning = Test-SiYuanRunning
                Api6806Reachable = Test-SiYuanPort
                LogDirectory = $script:Store
                SyncState = Read-SyncState
            } | ConvertTo-Json -Depth 4
        }
        'disable' {
            $task = Get-ManagedTask
            if (-not $task) { throw 'The sync task is not installed.' }
            Assert-TaskOwner $task
            Disable-ScheduledTask -InputObject $task | Out-Null
            Write-Output ('Disabled future checks: ' + $TaskName + '. A running update is allowed to finish.')
        }
        'enable' {
            $task = Get-ManagedTask
            if (-not $task) { throw 'The sync task is not installed.' }
            Assert-TaskOwner $task
            Enable-ScheduledTask -InputObject $task | Out-Null
            Write-Output ('Enabled five-minute checks: ' + $TaskName)
        }
        'run' { exit (Invoke-Sync) }
    }
} catch {
    # Scheduled runs must fail quietly. Interactive management actions explain
    # operational failures without displaying any child output or credentials.
    if ($Action -ne 'run') { Write-Error $_.Exception.Message -ErrorAction Continue }
    exit 1
}
