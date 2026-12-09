[CmdletBinding()]
param(
    [string]$T3Exe,
    [string]$StateRoot = (Join-Path $env:LOCALAPPDATA 'T3CodeDio'),
    [switch]$NoTypography,
    [Alias('NoDioMode')][switch]$NoFocus,
    [switch]$NoAutoSync,
    [switch]$SkipLegacyMigration,
    [switch]$SkipDesktopConfig,
    [string]$DesktopSettingsPath,
    [ValidatePattern('^[^\\/*?\[\]]+$')][string]$TaskName = 'T3CodeDio',
    [ValidatePattern('^[^\\/*?\[\]]+$')][string]$LegacyTaskName = 'T3CodePersianTypography'
)

$ErrorActionPreference = 'Stop'
if ($NoTypography -and $NoFocus) { throw 'Enable Persian typography or Dio Mode.' }
if ($TaskName -eq $LegacyTaskName) { throw 'Use different names for the Dio and legacy scheduled tasks.' }

$RepoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
. (Join-Path $PSScriptRoot 'watch.ps1') -T3Exe $T3Exe -StateRoot $StateRoot -RepoRoot $RepoRoot -DesktopSettingsPath $DesktopSettingsPath
$T3Exe = Find-DioT3Exe $T3Exe
$StateRoot = Resolve-DioPath $StateRoot
Assert-DioStateOutsideInstall $StateRoot $T3Exe
$FrontendDir = Join-Path $StateRoot 'frontend'
$legacyDir = Join-Path $env:LOCALAPPDATA 'T3CodePersianTypography'
$legacyBackup = Join-Path $StateRoot 'legacy-backup'

function Assert-LegacyBackup {
    $backup = Get-Item -LiteralPath $legacyBackup -Force -ErrorAction SilentlyContinue
    if (!$backup) { return }
    if (!$backup.PSIsContainer -or ($backup.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        !(Read-DioOwnedJson (Join-Path $legacyBackup '.t3dio-owner.json'))) {
        throw "Refusing to modify unowned path: $legacyBackup"
    }
    $null = Read-DioOwnedJson (Join-Path $legacyBackup 'state.json')
}

function Disable-LegacyWatcher {
    $legacyFiles = @(Join-Path $legacyDir 'watch.ps1')
    if ($task) {
        Assert-LegacyBackup
        $backup = $legacyBackup
        if (!(Test-Path -LiteralPath $backup)) {
            New-Item -ItemType Directory -Path $backup | Out-Null
            Set-Content -LiteralPath (Join-Path $backup '.t3dio-owner.json') -Value '{"product":"t3code-dio"}' -Encoding ASCII
        }
        $saved = Test-Path -LiteralPath (Join-Path $backup 'task.xml') -PathType Leaf
        if (!$saved -or $task.State -ne 'Disabled') {
            if ($saved) {
                $backup = Join-Path $backup ([Guid]::NewGuid().ToString('N'))
                New-Item -ItemType Directory -Path $backup | Out-Null
            }
            Export-ScheduledTask -TaskPath '\' -TaskName $LegacyTaskName |
                Set-Content -LiteralPath (Join-Path $backup 'task.xml') -Encoding Unicode
            $legacyState = Join-Path $legacyDir 'state.json'
            if (Test-Path -LiteralPath $legacyState -PathType Leaf) {
                $state = Get-Content -LiteralPath $legacyState -Raw | ConvertFrom-Json
                Add-Member -InputObject $state -NotePropertyName 'product' -NotePropertyValue 't3code-dio' -Force
                $state | ConvertTo-Json -Depth 100 | Set-Content -LiteralPath (Join-Path $backup 'state.json') -Encoding UTF8
            }
        }
        Disable-ScheduledTask -TaskPath '\' -TaskName $LegacyTaskName | Out-Null
        Stop-ScheduledTask -TaskPath '\' -TaskName $LegacyTaskName
        foreach ($action in $task.Actions) {
            $file = Get-DioArgument $action.Arguments 'File'
            if ($file -match '[\\/]t3code-persian-typography[\\/]watch\.ps1$') { $legacyFiles += $file }
        }
        Write-Host "Turned off the old Persian typography task (backup: '$backup')."
    }
    foreach ($process in Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe' OR Name = 'pwsh.exe'") {
        $file = Get-DioArgument $process.CommandLine 'File'
        if ($process.ProcessId -eq $PID -or $file -notin $legacyFiles) { continue }
        $root = Get-DioArgument $process.CommandLine 'Root'
        if (!$root -or (Resolve-DioPath $root) -eq $legacyDir) { Stop-DioPowerShell $process }
    }
}

function Register-DioWatcher {
    $user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $watch = Join-Path $PSScriptRoot 'watch.ps1'
    $arguments = Join-DioArguments @(
        '--headless', 'powershell.exe', '-NoLogo', '-NoProfile', '-NonInteractive',
        '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', $watch,
        '-T3Exe', $T3Exe, '-StateRoot', $StateRoot, '-RepoRoot', $RepoRoot, '-DesktopSettingsPath', $DesktopSettingsPath
    )
    $action = New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\conhost.exe') -Argument $arguments -WorkingDirectory $RepoRoot
    # A separate repeating trigger also covers watcher exits that report success.
    $triggers = @(
        New-ScheduledTaskTrigger -AtLogOn -User $user
        New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 10)
    )
    $options = @{
        Hidden = $true
        AllowStartIfOnBatteries = $true
        DontStopIfGoingOnBatteries = $true
        ExecutionTimeLimit = [TimeSpan]::Zero
        MultipleInstances = 'IgnoreNew'
        RestartCount = 3
        RestartInterval = (New-TimeSpan -Minutes 1)
    }
    $settings = New-ScheduledTaskSettingsSet @options
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    $definition = @{
        TaskPath = '\'
        TaskName = $TaskName
        Action = $action
        Trigger = $triggers
        Settings = $settings
        Principal = $principal
        Description = 'Updates the T3 Code Dio custom frontend after T3 Code or the Dio runtime changes.'
        Force = $true
    }
    Register-ScheduledTask @definition | Out-Null
    Start-ScheduledTask -TaskPath '\' -TaskName $TaskName
}

$buildLock = New-DioMutex $StateRoot 'Build'
$locked = $false
try {
    $locked = Enter-DioMutex $buildLock 60000
    if (!$locked) { throw 'Another frontend operation is still running. Try again when it finishes.' }

    $root = Get-Item -LiteralPath $StateRoot -Force -ErrorAction SilentlyContinue
    if ($root -and (!$root.PSIsContainer -or ($root.Attributes -band [IO.FileAttributes]::ReparsePoint))) {
        throw "Expected a regular Dio state folder at '$StateRoot'."
    }
    $record = Join-Path $StateRoot 'install.json'
    $previousInstall = Read-DioOwnedJson $record
    $node = Get-DioNode $T3Exe
    $desktop = Invoke-DioDesktopConfig $node $RepoRoot $StateRoot 'status' $DesktopSettingsPath $env:T3CODE_HOME -ResolveOnly:$SkipDesktopConfig -CheckRecordedProfile
    $DesktopSettingsPath = $desktop.desktopSettingsPath
    $alreadyRunning = $false
    if (!$SkipDesktopConfig) {
        if ($desktop.status -eq 'foreign') {
            throw "Another custom frontend is configured ($($desktop.other)). $(Get-DioForeignFrontendHelp $DesktopSettingsPath)"
        }
        if ($desktop.status -eq 'already-active' -and $desktop.frontendValid) {
            $alreadyRunning = [bool](Get-DioDesktopProcess $T3Exe)
        } else {
            Assert-DioDesktopClosed 'activate' $T3Exe
        }
    }
    if (!$SkipLegacyMigration) {
        $task = Get-DioTask $LegacyTaskName
        if ($task) { Assert-LegacyBackup }
    }

    $null = Invoke-DioBuilder $node $RepoRoot @('recover', '--state-dir', $StateRoot)
    $arguments = @('build', '--t3-exe', $T3Exe, '--state-dir', $StateRoot, '--repo-root', $RepoRoot, '--persist-config')
    if ($NoTypography) { $arguments += '--no-typography' }
    if ($NoFocus) { $arguments += '--no-focus' }
    if (!$SkipLegacyMigration) {
        foreach ($action in $task.Actions) {
            $root = Get-DioArgument $action.Arguments 'Root'
            if ($root) { $legacyDir = Resolve-DioPath $root; break }
        }
        $sourceArguments = @(Get-DioSourceArguments $node $RepoRoot $T3Exe $StateRoot $legacyDir)
        $arguments += $sourceArguments
    }
    Write-Host 'Building Dio...'
    $build = Invoke-DioBuilder $node $RepoRoot $arguments
    if (!$build.frontendDir -or (Resolve-DioPath $build.frontendDir) -ne $FrontendDir -or
        !(Test-Path -LiteralPath (Join-Path $FrontendDir 'index.html') -PathType Leaf) -or
        !(Test-Path -LiteralPath (Join-Path $FrontendDir '.t3dio-build.json') -PathType Leaf)) {
        throw "The frontend build is incomplete at '$FrontendDir'."
    }

    if ($previousInstall.desktopSettingsPath -and $previousInstall.desktopSettingsPath -ne $DesktopSettingsPath) {
        $null = Invoke-DioDesktopConfig $node $RepoRoot $StateRoot 'status' $DesktopSettingsPath -ResolveOnly -CheckRecordedProfile
    }
    # Keep the profile discoverable if setup fails after activation.
    [ordered]@{
        product = 't3code-dio'
        t3Exe = $T3Exe
        stateRoot = $StateRoot
        frontendDir = $FrontendDir
        repoRoot = $RepoRoot
        taskName = $TaskName
        legacyTaskName = $LegacyTaskName
        legacyRoot = $(if (!$SkipLegacyMigration) { $legacyDir })
        autoSync = !$NoAutoSync
        desktopSettingsPath = $DesktopSettingsPath
        desktopConfigSkipped = [bool]$SkipDesktopConfig
        t3Home = $desktop.t3Home
        installedAt = [DateTime]::UtcNow.ToString('o')
    } | ConvertTo-Json | Set-Content -LiteralPath $record -Encoding UTF8

    if (!$SkipDesktopConfig) {
        $activated = Invoke-DioDesktopConfig $node $RepoRoot $StateRoot 'activate' $DesktopSettingsPath -Exe $T3Exe -RequireDesktopClosed
        if ($activated.status -notin @('activated', 'already-active')) { throw 'Could not turn on Dio in T3 Code.' }
    }
    if ($alreadyRunning -and $build.changed) {
        Write-Host "T3 Code's window will reload once. Running threads keep working."
    }

    if (!$SkipLegacyMigration) {
        Disable-LegacyWatcher
        if ($sourceArguments.Count) {
            Write-Warning 'T3 Code still has the old Persian typography patch. A T3 Code update will replace server.asar. To restore it sooner, quit T3 Code once and restore the matching original backup from the legacy state folder.'
        }
    }

    Stop-DioTask $TaskName $StateRoot -Remove:$NoAutoSync
    if (!$NoAutoSync) { Register-DioWatcher }
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
} finally {
    if ($locked) { $buildLock.ReleaseMutex() }
    $buildLock.Dispose()
}

if ($SkipDesktopConfig) {
    Write-Host 'Dio is built. Quit T3 Code and run install.ps1 without -SkipDesktopConfig to turn it on.'
} elseif ($alreadyRunning) {
    Write-Host 'Dio is updated.'
} else {
    Write-Host 'Dio is on. Open T3 Code to use it.'
}
