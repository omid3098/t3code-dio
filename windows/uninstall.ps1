[CmdletBinding()]
param(
    [string]$StateRoot = (Join-Path $env:LOCALAPPDATA 'T3CodeDio'),
    [ValidatePattern('^[^\\/*?\[\]]+$')][string]$TaskName = 'T3CodeDio',
    [switch]$Purge,
    [string]$T3Exe
)

$ErrorActionPreference = 'Stop'
$useSavedName = !$PSBoundParameters.ContainsKey('TaskName')
$RepoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
. (Join-Path $PSScriptRoot 'watch.ps1') -T3Exe $T3Exe -StateRoot $StateRoot -RepoRoot $RepoRoot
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
    if ($root) {
        $install = Read-DioOwnedJson (Join-Path $StateRoot 'install.json')
        if ($useSavedName -and $install.taskName) { $TaskName = $install.taskName }
        if ($T3Exe) { $T3Exe = Find-DioT3Exe $T3Exe }
        $node = Get-DioNode $T3Exe
        if ($node.ElectronAsNode) { $T3Exe = $node.File }
        $arguments = @('uninstall', '--state-dir', $StateRoot)
        if ($T3Exe) {
            Assert-DioStateOutsideInstall $StateRoot $T3Exe
            $arguments += @('--t3-exe', $T3Exe)
        }
        if ($Purge) { $arguments += '--purge' }
        $null = Invoke-DioBuilder $node $RepoRoot ($arguments + '--check')
    }
    Stop-DioTask $TaskName $StateRoot -Remove
    if ($root) { $null = Invoke-DioBuilder $node $RepoRoot $arguments }
} finally {
    if ($locked) { $lock.ReleaseMutex() }
    $lock.Dispose()
}

Write-Host 'In T3 Code Desktop, open View > Restore Bundled Frontend.'
