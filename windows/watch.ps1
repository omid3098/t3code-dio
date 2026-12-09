[CmdletBinding()]
param(
    [string]$T3Exe,
    [string]$StateRoot,
    [string]$RepoRoot,
    [string]$DesktopSettingsPath,
    [ValidateSet('activate', 'deactivate')][string]$CheckDesktopClosed,
    [string]$RecordedDesktopExe,
    [int]$DesktopHelperPid,
    [string]$DesktopHelperExe,
    [ValidateRange(1, 86400)][int]$PollIntervalSeconds = 15,
    [switch]$Once,
    [switch]$Force
)

function Resolve-DioPath([string]$Path) {
    $fullPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path)
    if ($fullPath -eq [IO.Path]::GetPathRoot($fullPath)) { return $fullPath }
    return $fullPath.TrimEnd('\', '/')
}

function Find-DioT3Exe([string]$ExplicitPath) {
    if ($ExplicitPath) {
        if (Test-Path -LiteralPath $ExplicitPath -PathType Leaf) {
            return (Resolve-Path -LiteralPath $ExplicitPath).Path
        }
        throw "T3 Code executable not found at '$ExplicitPath'."
    }
    $dir = Get-Item -LiteralPath (Join-Path $env:LOCALAPPDATA 'Programs\t3code') -Force -ErrorAction SilentlyContinue
    if ($dir.PSIsContainer -and !($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        foreach ($name in @('T3 Code (Nightly).exe', 'T3 Code.exe', 'T3 Code (Beta).exe')) {
            $exe = Get-Item -LiteralPath (Join-Path $dir.FullName $name) -Force -ErrorAction SilentlyContinue
            if ($exe -and !$exe.PSIsContainer -and !($exe.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                return $exe.FullName
            }
        }
    }
    throw 'T3 Code was not found under Programs\t3code. Pass -T3Exe for a custom installation.'
}

function Read-DioOwnedJson([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    if (!$item) { return }
    if (!$item.PSIsContainer -and !($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        try {
            $raw = Get-Content -LiteralPath $item.FullName -Raw
            if ($raw -match '^\s*\{') {
                $json = ConvertFrom-Json -InputObject $raw
                if ($json.PSObject.Properties.Name -ccontains 'product' -and
                    $json.product -is [string] -and $json.product -ceq 't3code-dio') { return $json }
            }
        } catch { }
    }
    throw "Refusing to modify unowned path: $Path"
}

function Join-DioArguments([string[]]$Arguments) {
    $quoted = foreach ($argument in $Arguments) {
        if (!$argument -or $argument -match '[\s"]') {
            # Escape backslashes before quotes and before the closing quote.
            '"' + ($argument -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"'
        } else {
            $argument
        }
    }
    return $quoted -join ' '
}

function Invoke-DioHidden([string]$File, [string[]]$Arguments, [switch]$ElectronAsNode) {
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $File
    $start.Arguments = Join-DioArguments $Arguments
    $start.CreateNoWindow = $true
    $start.UseShellExecute = $false
    $start.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.StandardOutputEncoding = [Text.Encoding]::UTF8
    $start.StandardErrorEncoding = [Text.Encoding]::UTF8
    if ($ElectronAsNode) { $start.EnvironmentVariables['ELECTRON_RUN_AS_NODE'] = '1' }

    $process = [Diagnostics.Process]::Start($start)
    try {
        $stdout = $process.StandardOutput.ReadToEndAsync()
        $stderr = $process.StandardError.ReadToEndAsync()
        if (!$process.WaitForExit(180000)) {
            $process.Kill()
            $process.WaitForExit()
            throw "Timed out running $([IO.Path]::GetFileName($File))."
        }
        [pscustomobject]@{ ExitCode = $process.ExitCode; Output = $stdout.GetAwaiter().GetResult(); Error = $stderr.GetAwaiter().GetResult() }
    } finally {
        $process.Dispose()
    }
}

function Get-DioNode([string]$Exe) {
    $node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($node) {
        try {
            $version = Invoke-DioHidden $node.Source @('--version')
            if ($version.ExitCode -eq 0 -and $version.Output.Trim() -match '^v(\d+)\.' -and [int]$Matches[1] -ge 18) {
                return @{ File = $node.Source; ElectronAsNode = $false }
            }
        } catch {
            Write-Verbose "Could not read the Node.js version. Using T3 Code's runtime."
        }
    }
    return @{ File = (Find-DioT3Exe $Exe); ElectronAsNode = $true }
}

function Invoke-DioBuilder([hashtable]$Node, [string]$Root, [string[]]$Arguments) {
    $builder = Join-Path $Root 'tools\build-frontend.mjs'
    if (!(Test-Path -LiteralPath $builder -PathType Leaf)) { throw "Frontend builder missing at '$builder'." }

    $result = Invoke-DioHidden @Node -Arguments (@($builder) + $Arguments)
    if ($result.ExitCode -ne 0) {
        if ($Arguments[0] -eq 'desktop-config' -and !$result.Error -and $result.Output) {
            $failure = ConvertFrom-Json -InputObject $result.Output -ErrorAction SilentlyContinue
            if ($failure.error) { throw $failure.error }
        }
        $reason = ($result.Error.Trim(), $result.Output.Trim() | Where-Object { $_ }) -join ' '
        throw "Frontend $($Arguments[0]) failed (exit $($result.ExitCode)). $reason"
    }
    $json = ConvertFrom-Json -InputObject $result.Output
    if ($json.ok -ne $true) { throw "Frontend $($Arguments[0]) failed. $($result.Output.Trim())" }
    return $json
}

function Invoke-DioDesktopConfig($Node, [string]$Repo, [string]$State, [string]$Action, [string]$SettingsPath,
    [string]$T3Home, [string]$Exe, [switch]$ResolveOnly, [switch]$RequireDesktopClosed, [switch]$CheckRecordedProfile) {
    $arguments = @('desktop-config', '--action', $Action, '--state-dir', $State)
    if ($SettingsPath) { $arguments += @('--desktop-settings', (Resolve-DioPath $SettingsPath)) }
    if ($T3Home -and $T3Home.Trim()) { $arguments += @('--t3-home', (Resolve-DioPath $T3Home.Trim())) }
    if ($ResolveOnly) { $arguments += '--resolve-only' }
    if ($RequireDesktopClosed) { $arguments += '--require-desktop-closed' }
    if ($CheckRecordedProfile) { $arguments += '--check-recorded-profile' }
    if ($Exe) { $arguments += @('--t3-exe', $Exe) }
    return Invoke-DioBuilder $Node $Repo $arguments
}

function Get-DioDesktopProcess([string[]]$Exe, [int]$HelperPid, [string]$HelperExe) {
    $names = @('T3 Code (Nightly).exe', 'T3 Code.exe', 'T3 Code (Beta).exe')
    foreach ($path in $Exe) {
        if ($path) { $names += [IO.Path]::GetFileName($path) }
    }
    $filter = ($names | Select-Object -Unique | ForEach-Object { "Name = '" + $_.Replace("'", "\'") + "'" }) -join ' OR '
    Get-CimInstance Win32_Process -Filter $filter | Where-Object {
        !$HelperPid -or $_.ProcessId -ne $HelperPid -or $_.ExecutablePath -ne $HelperExe
    }
}

function Assert-DioDesktopClosed([string]$Action, [string[]]$Exe, [int]$HelperPid, [string]$HelperExe) {
    if ($HelperPid -and (Get-CimInstance Win32_Process -Filter "ProcessId = $PID").ParentProcessId -ne $HelperPid) {
        throw 'Could not verify the desktop settings helper process.'
    }
    if (!(Get-DioDesktopProcess $Exe $HelperPid $HelperExe)) { return }
    if ($Action -eq 'deactivate') {
        throw 'T3 Code Desktop is running with Dio selected. Quit T3 Code first, then run uninstall.ps1 again.'
    }
    throw 'T3 Code Desktop is running. Quit T3 Code first, then run install.ps1 again. Use -SkipDesktopConfig to build without turning Dio on.'
}

function Get-DioForeignFrontendHelp([string]$SettingsPath) {
    return "To use Dio instead, quit T3 Code, remove the customFrontend entry from '$SettingsPath', then run install.ps1 again."
}

function New-DioMutex([string]$Root, [string]$Purpose) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes($Root.ToUpperInvariant())
        $key = [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-', '')
        return [Threading.Mutex]::new($false, "Global\T3CodeDio-$Purpose-$key")
    } finally {
        $sha.Dispose()
    }
}

function Enter-DioMutex([Threading.Mutex]$Mutex, [int]$Milliseconds) {
    try {
        return $Mutex.WaitOne($Milliseconds)
    } catch [Threading.AbandonedMutexException] {
        return $true
    }
}

function Get-DioTask([string]$Name) {
    return Get-ScheduledTask -TaskPath '\' -TaskName $Name -ErrorAction SilentlyContinue |
        Where-Object { $_.TaskName -eq $Name }
}

function Get-DioArgument([string]$Command, [string]$Name) {
    if ($Command -match ("(?:^|\s)-" + $Name + '\s+(?:"([^"]+)"|([^\s"]+))(?=\s|$)')) {
        return $Matches[1] + $Matches[2]
    }
}

function Get-DioSourceArguments($Node, $Repo, $Exe, $State, $LegacyRoot) {
    $inspection = Invoke-DioBuilder $Node $Repo @('inspect', '--archive-only', '--t3-exe', $Exe, '--state-dir', $State)
    if (!$inspection.archive.exists) { throw 'T3 Code archive is missing.' }
    if (!$inspection.archive.legacyPatched) { return }
    if ($LegacyRoot) {
        $record = Join-Path $LegacyRoot 'state.json'
        $backup = Join-Path $LegacyRoot 'server.asar.backup'
        if ((Test-Path -LiteralPath $record -PathType Leaf) -and (Test-Path -LiteralPath $backup -PathType Leaf)) {
            $legacy = Get-Content -LiteralPath $record -Raw | ConvertFrom-Json
            if ($legacy.t3Exe -eq $Exe -and $legacy.patchedSha256 -eq $inspection.archive.sourceSha256 -and
                $legacy.originalSha256 -eq (Get-FileHash -LiteralPath $backup -Algorithm SHA256).Hash) {
                return @('--asar', $backup, '--expected-sha256', $legacy.originalSha256)
            }
        }
    }
    throw 'Legacy patch detected and the matching original backup could not be verified. Update T3 Code or restore its matching original archive.'
}

function Stop-DioPowerShell($Record) {
    $running = Get-Process -Id $Record.ProcessId -ErrorAction SilentlyContinue
    if ($running -and $running.ProcessName -in @('powershell', 'pwsh') -and
        [Math]::Abs(($running.StartTime - $Record.CreationDate).TotalMilliseconds) -lt 1) {
        Stop-Process -InputObject $running -ErrorAction Stop
        $running.WaitForExit()
    }
}

function Stop-DioTask([string]$Name, [string]$Root, [switch]$Remove) {
    $stateArg = '(?i)(?:^|\s)-StateRoot\s+(?:"([^"]+)"|([^\s"]+))(?=\s|$)'
    $task = Get-DioTask $Name
    if ($task) {
        $action = $task.Actions | Select-Object -First 1
        if ($action.Arguments -notmatch $stateArg -or ($Matches[1] + $Matches[2]) -ne $Root) {
            throw "Scheduled task '$Name' belongs to a different installation. Use its state folder or choose a different task name."
        }
        Disable-ScheduledTask -TaskPath '\' -TaskName $Name | Out-Null
        Stop-ScheduledTask -TaskPath '\' -TaskName $Name
    }

    # Task Scheduler can stop conhost before its PowerShell child exits.
    $processes = Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe' OR Name = 'pwsh.exe'"
    $watchFile = '(?i)(?:^|\s)-File\s+(?:"([^"]+)"|([^\s"]+))(?=\s|$)'
    $repoArg = '(?i)(?:^|\s)-RepoRoot\s+(?:"([^"]+)"|([^\s"]+))(?=\s|$)'
    foreach ($process in $processes) {
        $command = $process.CommandLine
        if (!$command -or $process.ProcessId -eq $PID -or $command -notmatch $watchFile) { continue }
        $file = $Matches[1] + $Matches[2]
        if ($command -notmatch $stateArg) { continue }
        $state = $Matches[1] + $Matches[2]
        if ($state -ne $Root -or $command -notmatch $repoArg) { continue }
        $repo = $Matches[1] + $Matches[2]
        if ($file -ne (Join-Path $repo 'windows\watch.ps1')) { continue }
        Stop-DioPowerShell $process
    }
    if ($Remove -and $task) { Unregister-ScheduledTask -TaskPath '\' -TaskName $Name -Confirm:$false }
}

function Assert-DioStateOutsideInstall([string]$Root, [string]$Exe) {
    $install = Split-Path -Parent $Exe
    $comparison = [StringComparison]::OrdinalIgnoreCase
    if ($Root -eq $install -or $Root.StartsWith($install.TrimEnd('\') + '\', $comparison) -or
        $install.StartsWith($Root.TrimEnd('\') + '\', $comparison)) {
        throw 'Choose a separate Dio state folder outside the T3 Code installation.'
    }
}

# The CLI scripts dot-source the shared Windows helpers above.
if ($MyInvocation.InvocationName -eq '.') { return }

$ErrorActionPreference = 'Stop'
if ($CheckDesktopClosed) {
    try { Assert-DioDesktopClosed $CheckDesktopClosed @($T3Exe, $RecordedDesktopExe) $DesktopHelperPid $DesktopHelperExe } catch {
        [Console]::Error.WriteLine($_.Exception.Message)
        exit 1
    }
    exit 0
}
$instance = $null
$buildLock = $null
$ownsInstance = $false
$watchers = @()
$exitCode = 0

function Write-DioLog([string]$Message) {
    if (!$logPath) { return }
    $log = Get-DioOwnedLog $logPath
    if ($log.Length -gt 1MB) {
        $null = Get-DioOwnedLog "$logPath.1"
        Move-Item -LiteralPath $logPath -Destination "$logPath.1" -Force
        $log = $null
    }
    if (!$log) {
        Set-Content -LiteralPath $logPath -Encoding utf8 -Value '[t3code-dio]'
    }
    Add-Content -LiteralPath $logPath -Encoding utf8 -Value "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss.fff')] $Message"
}

function Get-DioOwnedLog([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    if (!$item) { return }
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        (Get-Content -LiteralPath $Path -TotalCount 1) -cne '[t3code-dio]') {
        throw "Refusing to modify unowned path: $Path"
    }
    return $item
}

function Test-DioUpdater([string]$Resources) {
    $cacheName = 't3code-updater'
    $config = Join-Path $Resources 'app-update.yml'
    if (Test-Path -LiteralPath $config -PathType Leaf) {
        $line = Select-String -LiteralPath $config -Pattern '^\s*updaterCacheDirName:\s*(.+?)\s*(?:\s+#.*)?$' | Select-Object -First 1
        if ($line) {
            $name = $line.Matches[0].Groups[1].Value.Trim('"', "'")
            if ($name -and $name -notin @('.', '..') -and $name.IndexOfAny([IO.Path]::GetInvalidFileNameChars()) -lt 0) {
                $cacheName = $name
            }
        }
    }
    $prefix = (Join-Path $env:LOCALAPPDATA $cacheName) + '\'
    foreach ($process in Get-Process) {
        try {
            if ($process.Path -and $process.Path.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { return $true }
        } catch {
            # Some system process paths are inaccessible to a limited user.
        }
    }
    return $false
}

function New-DioFileWatcher([string]$Path, [string]$Filter, [bool]$Recursive, [string]$Source) {
    $watcher = [IO.FileSystemWatcher]::new($Path, $Filter)
    try {
        $watcher.IncludeSubdirectories = $Recursive
        foreach ($eventName in @('Changed', 'Created', 'Deleted', 'Renamed', 'Error')) {
            Register-ObjectEvent -InputObject $watcher -EventName $eventName -SourceIdentifier "$Source.$eventName" | Out-Null
        }
        $watcher.EnableRaisingEvents = $true
        return $watcher
    } catch {
        $watcher.Dispose()
        throw
    }
}

function Get-DioArchiveStamp([string]$Archive) {
    $file = Get-Item -LiteralPath $Archive -ErrorAction SilentlyContinue
    if (!$file) { return }
    return "$($file.Length)|$($file.LastWriteTimeUtc.Ticks)|$($file.CreationTimeUtc.Ticks)"
}

function Get-DioRuntimeStamp([string]$Runtime) {
    $files = Get-ChildItem -LiteralPath $Runtime -Recurse -File -Force -ErrorAction SilentlyContinue | Sort-Object FullName
    return ($files | ForEach-Object {
        "$($_.FullName)|$($_.Length)|$($_.LastWriteTimeUtc.Ticks)|$($_.CreationTimeUtc.Ticks)"
    }) -join [Environment]::NewLine
}

try {
    if (!$T3Exe -or !$StateRoot -or !$RepoRoot) { throw 'Pass -T3Exe, -StateRoot and -RepoRoot.' }
    $T3Exe = Resolve-DioPath $T3Exe
    $StateRoot = Resolve-DioPath $StateRoot
    $RepoRoot = Resolve-DioPath $RepoRoot
    Assert-DioStateOutsideInstall $StateRoot $T3Exe
    $instance = New-DioMutex $StateRoot 'Watcher'
    $ownsInstance = Enter-DioMutex $instance 0
    if (!$ownsInstance) { return }

    $buildLock = New-DioMutex $StateRoot 'Build'
    if (!(Enter-DioMutex $buildLock 60000)) { throw 'Another frontend operation is still running.' }
    try {
        $root = Get-Item -LiteralPath $StateRoot -Force -ErrorAction SilentlyContinue
        if ($root -and (!$root.PSIsContainer -or ($root.Attributes -band [IO.FileAttributes]::ReparsePoint))) {
            throw "Expected a regular Dio state folder at '$StateRoot'."
        }
        $record = Join-Path $StateRoot 'install.json'
        $null = Read-DioOwnedJson $record
        $null = Read-DioOwnedJson (Join-Path $StateRoot 'config.json')
        New-Item -ItemType Directory -Force -Path $StateRoot | Out-Null
        $logPath = Join-Path $StateRoot 'watch.log'
        Write-DioLog 'Watcher started.'
    } finally {
        $buildLock.ReleaseMutex()
    }
    $resources = Join-Path (Split-Path -Parent $T3Exe) 'resources'
    $archive = Join-Path $resources 'server.asar'
    $runtime = Join-Path $RepoRoot 'runtime'
    $frontend = Join-Path $StateRoot 'frontend'
    $manifestPath = Join-Path $frontend '.t3dio-build.json'
    if (!$Once) {
        try {
            if (Test-Path -LiteralPath $resources -PathType Container) {
                $watchers += New-DioFileWatcher $resources 'server.asar' $false 'T3CodeDio.Archive'
            }
            if (Test-Path -LiteralPath $runtime -PathType Container) {
                $watchers += New-DioFileWatcher $runtime '*' $true 'T3CodeDio.Runtime'
            }
        } catch {
            Write-DioLog "File notifications unavailable for one or more folders. Polling remains active. $($_.Exception.Message)"
        }
    }

    $lastStamp = $null
    $sourceStamp = $null
    $builtStamp = $null
    $deferred = $false
    $lastProblem = $null
    $recovered = $false
    $dirty = $true
    do {
        $archiveStamp = Get-DioArchiveStamp $archive
        $stamp = Get-DioRuntimeStamp $runtime
        $incomplete = !(Test-Path -LiteralPath $manifestPath -PathType Leaf) -or
            !(Test-Path -LiteralPath (Join-Path $frontend 'index.html') -PathType Leaf)
        if ($deferred -or $dirty -or $incomplete -or $stamp -ne $lastStamp -or $archiveStamp -ne $builtStamp) {
            $dirty = $true
            try {
                if (!(Enter-DioMutex $buildLock 0)) { throw 'Waiting for another frontend operation.' }
                try {
                    if (Test-DioUpdater $resources) { throw 'T3 Code updater is running. Waiting for it to finish.' }
                    if (!$node) { $node = Get-DioNode $T3Exe }
                    if (!$recovered) {
                        $recovery = Invoke-DioBuilder $node $RepoRoot @('recover', '--state-dir', $StateRoot)
                        if ($recovery.recovered) { Write-DioLog 'Recovered the previous frontend.' }
                        $recovered = $true
                    }
                    if (!$sourceStamp -or $archiveStamp -ne $sourceStamp) {
                        Start-Sleep -Milliseconds 250
                        if (!$archiveStamp -or (Get-DioArchiveStamp $archive) -ne $archiveStamp) {
                            throw 'T3 Code archive is changing. Waiting for the update to finish.'
                        }
                        # The installer can start this task before it finishes saving the custom legacy root.
                        $legacyDir = Join-Path $env:LOCALAPPDATA 'T3CodePersianTypography'
                        $install = Read-DioOwnedJson $record
                        if ($null -ne $install -and $install.PSObject.Properties['legacyRoot']) { $legacyDir = $install.legacyRoot }
                        $sourceArguments = @(Get-DioSourceArguments $node $RepoRoot $T3Exe $StateRoot $legacyDir)
                        $sourceStamp = $archiveStamp
                    }
                    $canDefer = $false
                    if (!$Force -and (!$builtStamp -or $builtStamp -eq $archiveStamp) -and (Get-DioDesktopProcess $T3Exe)) {
                        $desktop = Invoke-DioDesktopConfig $node $RepoRoot $StateRoot 'status' $DesktopSettingsPath
                        $canDefer = $desktop.status -eq 'already-active'
                    }
                    if (!$deferred -or !$canDefer -or $incomplete -or $stamp -ne $lastStamp) {
                        $arguments = @('build', '--t3-exe', $T3Exe, '--state-dir', $StateRoot, '--repo-root', $RepoRoot)
                        if ($canDefer) { $arguments += '--defer-runtime' }
                        $result = Invoke-DioBuilder $node $RepoRoot ($arguments + $sourceArguments)
                        if ($result.deferred -and !$deferred) { Write-DioLog 'Runtime sync deferred until T3 Code closes.' }
                        $deferred = $result.deferred
                        if ($result.changed) { Write-DioLog "Frontend rebuilt from $($result.sourceSha256)." }
                    }
                    $builtStamp = $archiveStamp
                    if ($lastProblem) { Write-DioLog 'Frontend sync resumed.' }
                    $lastProblem = $null
                    $lastStamp = $stamp
                    $dirty = $false
                } finally {
                    $buildLock.ReleaseMutex()
                }
            } catch {
                $problem = $_.Exception.Message
                if ($problem -ne $lastProblem) { Write-DioLog $problem }
                $lastProblem = $problem
                if ($Once) {
                    [Console]::Error.WriteLine($problem)
                    $exitCode = 1
                }
            }
        }
        if (!$Once) {
            if ($watchers.Count) {
                $null = Wait-Event -Timeout $PollIntervalSeconds
                $events = @(Get-Event | Where-Object { $_.SourceIdentifier -like 'T3CodeDio.*' })
                foreach ($event in $events) { Remove-Event -EventIdentifier $event.EventIdentifier }
                $dirty = $dirty -or $events.Count -gt 0
            } else {
                Start-Sleep -Seconds $PollIntervalSeconds
            }
        }
    } until ($Once)
} catch {
    $exitCode = 1
    try { Write-DioLog "Watcher stopped. $($_.Exception.Message)" } catch {}
    if ($Once) { [Console]::Error.WriteLine($_.Exception.Message) }
} finally {
    foreach ($watcher in $watchers) { $watcher.Dispose() }
    Get-EventSubscriber | Where-Object { $_.SourceIdentifier -like 'T3CodeDio.*' } |
        Unregister-Event -ErrorAction SilentlyContinue
    if ($buildLock) { $buildLock.Dispose() }
    if ($ownsInstance) { $instance.ReleaseMutex() }
    if ($instance) { $instance.Dispose() }
}
exit $exitCode
