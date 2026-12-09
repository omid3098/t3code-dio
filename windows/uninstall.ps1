[CmdletBinding()]
param(
    [string]$StateRoot = (Join-Path $env:LOCALAPPDATA 'T3CodeDio'),
    [ValidatePattern('^[^\\/*?\[\]]+$')][string]$TaskName = 'T3CodeDio',
    [switch]$Purge,
    [switch]$SkipDesktopConfig,
    [string]$DesktopSettingsPath,
    [string]$T3Exe
)

$ErrorActionPreference = 'Stop'
$useSavedName = !$PSBoundParameters.ContainsKey('TaskName')
$RepoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
. (Join-Path $PSScriptRoot 'watch.ps1') -T3Exe $T3Exe -StateRoot $StateRoot -RepoRoot $RepoRoot -DesktopSettingsPath $DesktopSettingsPath
$StateRoot = Resolve-DioPath $StateRoot
if ($StateRoot -eq [IO.Path]::GetPathRoot($StateRoot)) { throw 'Choose the Dio state folder.' }

$lock = New-DioMutex $StateRoot 'Build'
$locked = $false
try {
    $locked = Enter-DioMutex $lock 60000
    if (!$locked) { throw 'Another frontend operation is still running. Try again when it finishes.' }

    $root = Get-Item -LiteralPath $StateRoot -Force -ErrorAction SilentlyContinue
    if ($root -and (!$root.PSIsContainer -or ($root.Attributes -band [IO.FileAttributes]::ReparsePoint))) {
        throw "Expected a regular Dio state folder at '$StateRoot'."
    }
    $install = Read-DioOwnedJson (Join-Path $StateRoot 'install.json')
    if ($useSavedName -and $install.taskName) { $TaskName = $install.taskName }
    if ($root -or !$SkipDesktopConfig) {
        if ($T3Exe) { $T3Exe = Find-DioT3Exe $T3Exe }
        $node = Get-DioNode $T3Exe
        $desktopExe = if ($T3Exe) { $T3Exe } elseif ($install.t3Exe) { $install.t3Exe } elseif ($node.ElectronAsNode) { $node.File }
        if ($node.ElectronAsNode) { $T3Exe = $node.File }
        if ($T3Exe) { Assert-DioStateOutsideInstall $StateRoot $T3Exe }
        if (!$SkipDesktopConfig) {
            $desktop = Invoke-DioDesktopConfig $node $RepoRoot $StateRoot 'status' $DesktopSettingsPath -CheckRecordedProfile
            $DesktopSettingsPath = $desktop.desktopSettingsPath
            if ($desktop.selected) { Assert-DioDesktopClosed 'deactivate' @($desktopExe, $install.t3Exe) }
        }
        $arguments = @('uninstall', '--state-dir', $StateRoot)
        if ($T3Exe) { $arguments += @('--t3-exe', $T3Exe) }
        if ($Purge) { $arguments += '--purge' }
        $removal = $arguments + '--protect-desktop-settings'
        if ($DesktopSettingsPath) { $removal += @('--desktop-settings', (Resolve-DioPath $DesktopSettingsPath)) }
    }
    if ($root) {
        $preflight = if ($SkipDesktopConfig) { $removal } else { $arguments }
        $null = Invoke-DioBuilder $node $RepoRoot ($preflight + '--check')
    }
    if (!$SkipDesktopConfig -and ($root -or $desktop.selected)) {
        $deactivated = Invoke-DioDesktopConfig $node $RepoRoot $StateRoot 'deactivate' $DesktopSettingsPath -Exe $desktopExe -RequireDesktopClosed
    }
    Stop-DioTask $TaskName $StateRoot -Remove
    if ($root -or $deactivated.changed) { $null = Invoke-DioBuilder $node $RepoRoot $removal }
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
} finally {
    if ($locked) { $lock.ReleaseMutex() }
    $lock.Dispose()
}

Write-Host "Dio is off and removed. Open T3 Code to use its standard interface."
