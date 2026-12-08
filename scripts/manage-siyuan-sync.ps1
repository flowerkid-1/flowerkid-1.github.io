[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [ValidateSet('install', 'status', 'disable', 'enable', 'run')]
    [string]$Action = 'status',

    [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9 _.-]{0,127}$')]
    [string]$TaskName = 'flower-SiYuan-Sync',

    [string]$RepositoryPath = ''
)

# Windows PowerShell 5.1 compatible. The SiYuan plugin calls -Action run once on
# startup. There is no background timer or new Windows scheduled task.
# Only fixed operational codes are logged; never note content or credentials.
Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
if (-not $RepositoryPath) { $RepositoryPath = Split-Path -Parent $PSScriptRoot }
$script:Repo = [IO.Path]::GetFullPath($RepositoryPath)
$script:Self = [IO.Path]::GetFullPath($PSCommandPath)
$script:Bridge = Join-Path $script:Repo 'scripts\update-siyuan-flower.mjs'
$script:PublicationFile = Join-Path $script:Repo '.qa\siyuan-last-publication.json'
$script:DailyCompletionFile = Join-Path $script:Repo '.qa\siyuan-daily-completion.json'
$script:Store = Join-Path $env:LOCALAPPDATA 'flower-sync'
$script:StateFile = Join-Path $script:Store 'state.json'
$script:SettingsFile = Join-Path $script:Store 'settings.json'
$script:LogFile = Join-Path $script:Store 'sync.log'
$script:TaskPath = '\'
$script:Identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$script:UserId = $script:Identity.User.Value
$script:BeijingZone = [TimeZoneInfo]::FindSystemTimeZoneById('China Standard Time')

function Get-UtcNow { return [DateTimeOffset]::UtcNow }

function Get-BeijingDate([DateTimeOffset]$Instant = (Get-UtcNow)) {
    return [TimeZoneInfo]::ConvertTime($Instant, $script:BeijingZone).ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
}

function ConvertTo-Instant($Value) {
    if ($Value -is [DateTimeOffset]) { return $Value }
    if ($Value -is [DateTime]) { return [DateTimeOffset]$Value }
    if ($Value -isnot [string] -or -not $Value.Trim()) { return $null }
    $parsed = [DateTimeOffset]::MinValue
    if ([DateTimeOffset]::TryParse($Value, [Globalization.CultureInfo]::InvariantCulture,
            [Globalization.DateTimeStyles]::AssumeUniversal, [ref]$parsed)) { return $parsed }
    return $null
}

function Resolve-Node {
    $found = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($found -and (Test-Path -LiteralPath $found.Source -PathType Leaf)) { return $found.Source }
    # Discover the current package each time; Codex runtime paths are versioned.
    if (Get-Command Get-AppxPackage -ErrorAction SilentlyContinue) {
        $packages = @(Get-AppxPackage -Name '*CodexPrimaryRuntime*' -ErrorAction SilentlyContinue | Sort-Object Version -Descending)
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
    if ($found -and (Test-Path -LiteralPath $found.Source -PathType Leaf)) { return (Split-Path -Parent $found.Source) }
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

function Read-Settings {
    if (Test-Path -LiteralPath $script:SettingsFile -PathType Leaf) {
        try {
            $settings = Get-Content -LiteralPath $script:SettingsFile -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($settings.PSObject.Properties['enabled'] -and $settings.enabled -is [bool]) {
                return [pscustomobject]@{ Installed = $true; Enabled = [bool]$settings.enabled }
            }
        } catch {}
    }
    # Missing or damaged configuration must never silently enable publication.
    return [pscustomobject]@{ Installed = $false; Enabled = $false }
}

function Save-LocalJson([string]$Path, $Value) {
    [IO.Directory]::CreateDirectory($script:Store) | Out-Null
    $temporary = $Path + '.' + $PID + '.tmp'
    try {
        $Value | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $temporary -Encoding UTF8
        Move-Item -LiteralPath $temporary -Destination $Path -Force
    } finally {
        if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary -Force }
    }
}

function Save-Settings([bool]$Enabled) {
    Save-LocalJson $script:SettingsFile ([ordered]@{ enabled = $Enabled })
}

function Read-SyncState {
    $state = [ordered]@{
        schemaVersion = 2
        lastCheckUtc = $null
        lastCheck = $null
        lastAttemptUtc = $null
        lastOutcome = $null
        lastExitCode = $null
        lastSuccessUtc = $null
        lastFailureUtc = $null
        lastFailureCategory = $null
        dailyCompletedDate = $null
    }
    if (Test-Path -LiteralPath $script:StateFile -PathType Leaf) {
        try {
            $saved = Get-Content -LiteralPath $script:StateFile -Raw -Encoding UTF8 | ConvertFrom-Json
            foreach ($key in @($state.Keys)) {
                if ($key -ne 'schemaVersion' -and $saved.PSObject.Properties[$key]) { $state[$key] = $saved.$key }
            }
        } catch { $state.lastFailureCategory = 'state-unreadable' }
    }
    return $state
}

function Save-SyncState($State) { Save-LocalJson $script:StateFile $State }

function Test-CompletedToday($State, [string]$Today) {
    if ($State.dailyCompletedDate -eq $Today) { return $true }
    # A direct/manual successful updater also writes this marker, including a
    # successful no-change check. Read it without copying publication data.
    if (Test-Path -LiteralPath $script:DailyCompletionFile -PathType Leaf) {
        try {
            $marker = Get-Content -LiteralPath $script:DailyCompletionFile -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($marker.PSObject.Properties['date'] -and $marker.date -is [string] -and
                    $marker.date -eq $Today -and $marker.PSObject.Properties['completedAt']) {
                $completed = ConvertTo-Instant $marker.completedAt
                if ($null -ne $completed -and (Get-BeijingDate $completed) -eq $Today) { return $true }
            }
        } catch {}
    }
    # Compatibility with successful manual publications made before daily markers.
    if (Test-Path -LiteralPath $script:PublicationFile -PathType Leaf) {
        try {
            $publication = Get-Content -LiteralPath $script:PublicationFile -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($publication.PSObject.Properties['pushedAt']) {
                $pushed = ConvertTo-Instant $publication.pushedAt
                if ($null -ne $pushed -and (Get-BeijingDate $pushed) -eq $Today) { return $true }
            }
        } catch {}
    }
    return $false
}

function Write-SyncLog([string]$Code, [Nullable[int]]$ExitCode = $null) {
    if ((Test-Path -LiteralPath $script:LogFile) -and (Get-Item -LiteralPath $script:LogFile).Length -ge 262144) {
        Move-Item -LiteralPath $script:LogFile -Destination ($script:LogFile + '.1') -Force
    }
    $line = (Get-UtcNow).ToString('o') + ' ' + $Code
    if ($null -ne $ExitCode) { $line += ' exit=' + $ExitCode }
    Add-Content -LiteralPath $script:LogFile -Value $line -Encoding UTF8
}

function Get-ManagedTask {
    return Get-ScheduledTask -TaskPath $script:TaskPath -TaskName $TaskName -ErrorAction SilentlyContinue
}

function Resolve-OwnerSid([string]$Owner) {
    if (-not $Owner) { throw 'The legacy task owner is empty; migration was refused.' }
    try {
        if ($Owner -match '^S-\d-') { return (New-Object Security.Principal.SecurityIdentifier($Owner)).Value }
        $account = New-Object Security.Principal.NTAccount($Owner)
        return $account.Translate([Security.Principal.SecurityIdentifier]).Value
    } catch { throw 'The legacy task owner could not be resolved; migration was refused.' }
}

function Assert-TaskOwner($Task) {
    if ($Task -and (Resolve-OwnerSid ([string]$Task.Principal.UserId)) -ne $script:UserId) {
        throw 'The legacy task belongs to another user; migration was refused.'
    }
}

function Assert-LegacyTaskIdentity($Task) {
    Assert-TaskOwner $Task
    $ownedAction = @($Task.Actions | Where-Object {
        $_.Arguments -and $_.Arguments.IndexOf($script:Self, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and
        $_.WorkingDirectory -and [string]::Equals([IO.Path]::GetFullPath($_.WorkingDirectory), $script:Repo, [StringComparison]::OrdinalIgnoreCase)
    })
    if ($ownedAction.Count -ne 1 -or @($Task.Actions).Count -ne 1) {
        throw 'The legacy task does not match this flower script and repository; migration was refused.'
    }
}

function Install-DailySync {
    if (-not (Test-Path -LiteralPath $script:Bridge -PathType Leaf)) { throw 'The flower update script was not found.' }
    if (-not (Resolve-Node)) { throw 'Node.js was not found in PATH or the Codex runtime package.' }
    if (-not (Resolve-GitDirectory)) { throw 'Git was not found.' }
    $settings = Read-Settings
    $enabled = if ($settings.Installed) { $settings.Enabled } else { $true }
    $legacy = Get-ManagedTask
    if ($legacy) {
        Assert-LegacyTaskIdentity $legacy
        if (-not $settings.Installed) { $enabled = [string]$legacy.State -ne 'Disabled' }
        # Remove only the validated task created by the former five-minute mode.
        # Do not stop a publication already in progress or modify its Git state.
        Disable-ScheduledTask -InputObject $legacy | Out-Null
        Unregister-ScheduledTask -InputObject $legacy -Confirm:$false
    }
    Save-Settings $enabled
    Write-Output ('Installed daily-on-open mode. Auto enabled: ' + $enabled + '. No scheduled task is used.')
}

function Quote-FileArgument([string]$Value) {
    if ($Value.Contains('"') -or $Value.Contains("`r") -or $Value.Contains("`n")) { throw 'Unsupported character in a process argument.' }
    return '"' + ($Value -replace '(\\+)$', '$1$1') + '"'
}

function Stop-ChildTree([Diagnostics.Process]$Child) {
    if ($Child.HasExited) { return }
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

function Invoke-PublicationUpdate([string]$Node, [string]$GitDirectory) {
    $info = New-Object Diagnostics.ProcessStartInfo
    $info.FileName = $Node
    $info.Arguments = (Quote-FileArgument $script:Bridge) + ' --publish --auto'
    $info.WorkingDirectory = $script:Repo
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.EnvironmentVariables['PATH'] = $GitDirectory + ';' + $env:PATH
    $info.EnvironmentVariables['GIT_TERMINAL_PROMPT'] = '0'
    $info.EnvironmentVariables['GCM_INTERACTIVE'] = 'Never'
    $child = New-Object Diagnostics.Process
    $child.StartInfo = $info
    $started = $false
    try {
        $started = $child.Start()
        if (-not $started) { throw 'node-start-failed' }
        # Drain both streams, without saving any child output to disk or logs.
        $discardOut = $child.StandardOutput.ReadToEndAsync()
        $discardError = $child.StandardError.ReadToEndAsync()
        Write-SyncLog 'started'
        if (-not $child.WaitForExit(12 * 60 * 1000)) {
            Stop-ChildTree $child
            throw 'update-timeout'
        }
        return $child.ExitCode
    } finally {
        if ($started -and -not $child.HasExited) { Stop-ChildTree $child }
        $child.Dispose()
    }
}

function Invoke-Sync {
    [IO.Directory]::CreateDirectory($script:Store) | Out-Null
    $lock = $null
    try {
        try {
            $lock = New-Object IO.FileStream((Join-Path $script:Store 'run.lock'),
                [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
        } catch [IO.IOException] { return 0 }
        $state = Read-SyncState
        $state.lastCheckUtc = (Get-UtcNow).ToString('o')
        $settings = Read-Settings
        $skip = $null
        if (-not $settings.Enabled) { $skip = 'skipped-disabled' }
        elseif (-not (Test-SiYuanRunning)) { $skip = 'skipped-siyuan-closed' }
        elseif (-not (Test-SiYuanPort)) { $skip = 'skipped-api-unreachable' }
        elseif (Test-CompletedToday $state (Get-BeijingDate)) { $skip = 'skipped-completed-today' }
        if ($skip) {
            $state.lastCheck = $skip
            Save-SyncState $state
            Write-SyncLog $skip
            return 0
        }
        $state.lastCheck = 'ready'
        $state.lastAttemptUtc = (Get-UtcNow).ToString('o')
        $state.lastOutcome = 'running'
        $state.lastExitCode = $null
        Save-SyncState $state
        $category = 'wrapper-failed'
        try {
            $node = Resolve-Node
            if (-not $node) { $category = 'node-unavailable'; throw 'node-unavailable' }
            $gitDirectory = Resolve-GitDirectory
            if (-not $gitDirectory) { $category = 'git-unavailable'; throw 'git-unavailable' }
            if (-not (Test-Path -LiteralPath $script:Bridge -PathType Leaf)) { $category = 'bridge-unavailable'; throw 'bridge-unavailable' }
            $category = 'update-failed'
            $exitCode = Invoke-PublicationUpdate $node $gitDirectory
            $state.lastExitCode = $exitCode
            if ($exitCode -ne 0) { throw 'update-failed' }
            $state.lastOutcome = 'success'
            $state.lastSuccessUtc = (Get-UtcNow).ToString('o')
            $state.dailyCompletedDate = Get-BeijingDate
            Save-SyncState $state
            Write-SyncLog 'success' $exitCode
            return 0
        } catch {
            if ($_.Exception.Message -eq 'update-timeout') { $category = 'update-timeout' }
            elseif ($_.Exception.Message -eq 'node-start-failed') { $category = 'node-start-failed' }
            $state.lastOutcome = 'failed'
            $state.lastFailureUtc = (Get-UtcNow).ToString('o')
            $state.lastFailureCategory = $category
            Save-SyncState $state
            Write-SyncLog $category $state.lastExitCode
            # Failed/no-network runs never use today's allowance. Never reset,
            # clean, unstage, or force-push; preserve local drafts and retry state.
            return 1
        }
    } finally { if ($lock) { $lock.Dispose() } }
}

try {
    switch ($Action) {
        'install' { Install-DailySync }
        'status' {
            $settings = Read-Settings
            $state = Read-SyncState
            $today = Get-BeijingDate
            [pscustomobject]@{
                Installed = $settings.Installed
                AutoEnabled = $settings.Enabled
                Mode = 'daily-on-open'
                Today = $today
                CompletedToday = Test-CompletedToday $state $today
                NodePath = Resolve-Node
                GitDirectory = Resolve-GitDirectory
                SiYuanRunning = Test-SiYuanRunning
                Api6806Reachable = Test-SiYuanPort
                LogDirectory = $script:Store
                SyncState = $state
            } | ConvertTo-Json -Depth 4
        }
        'disable' { Save-Settings $false; Write-Output 'Disabled automatic daily-on-open updates. A running update is allowed to finish.' }
        'enable' { Save-Settings $true; Write-Output 'Enabled automatic daily-on-open updates.' }
        'run' { exit (Invoke-Sync) }
    }
} catch {
    if ($Action -ne 'run') { Write-Error $_.Exception.Message -ErrorAction Continue }
    exit 1
}