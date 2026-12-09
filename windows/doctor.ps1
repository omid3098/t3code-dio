[CmdletBinding()]
param(
    [string]$T3Exe,
    [string]$StateRoot = (Join-Path $env:LOCALAPPDATA 'T3CodeDio'),
    [ValidatePattern('^[^\\/*?\[\]]+$')][string]$TaskName = 'T3CodeDio',
    [ValidatePattern('^[^\\/*?\[\]]+$')][string]$LegacyTaskName = 'T3CodePersianTypography',
    [switch]$Json
)

$ErrorActionPreference = 'Stop'
$RepoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
. (Join-Path $PSScriptRoot 'watch.ps1') -T3Exe $T3Exe -StateRoot $StateRoot -RepoRoot $RepoRoot
$StateRoot = Resolve-DioPath $StateRoot
$FrontendDir = Join-Path $StateRoot 'frontend'
$checks = [Collections.Generic.List[object]]::new()

function Add-DioCheck([string]$Name, [string]$Status, [string]$Detail) {
    $checks.Add([pscustomobject]@{ name = $Name; status = $Status; detail = $Detail })
}

$install = $null
$inspect = $null
$version = $null
try {
    $install = Read-DioOwnedJson (Join-Path $StateRoot 'install.json')
} catch {
    Add-DioCheck 'Install record' 'fail' $_.Exception.Message
}

try {
    $T3Exe = Find-DioT3Exe $T3Exe
    $version = (Get-Item -LiteralPath $T3Exe).VersionInfo.ProductVersion
    Add-DioCheck 'T3 Code' 'ok' "$T3Exe ($version)"
} catch {
    Add-DioCheck 'T3 Code' 'fail' $_.Exception.Message
}

if ($version -or ($T3Exe -and (Test-Path -LiteralPath $T3Exe -PathType Leaf))) {
    try {
        $inspect = Invoke-DioBuilder (Get-DioNode $T3Exe) $RepoRoot @('inspect', '--t3-exe', $T3Exe, '--state-dir', $StateRoot)
        if (!$inspect.archive.exists) {
            Add-DioCheck 'server.asar' 'fail' 'Archive missing.'
        } elseif ($inspect.archive.error -or $null -eq $inspect.archive.legacyPatched) {
            Add-DioCheck 'server.asar' 'fail' "Could not read the archive. $($inspect.archive.error)"
        } elseif ($inspect.archive.legacyPatched) {
            Add-DioCheck 'server.asar' 'fail' 'Legacy patch detected. Update T3 Code or restore its matching original archive.'
        } else {
            Add-DioCheck 'server.asar' 'ok' "Clean archive ($($inspect.archive.sourceSha256))."
        }

        $missing = @($inspect.archive.missingTypographyContracts; $inspect.archive.missingFocusContracts) |
            Where-Object { $_ }
        if ($missing) {
            Add-DioCheck 'Frontend contracts' 'fail' ($missing -join ', ')
        } else {
            Add-DioCheck 'Frontend contracts' 'ok' 'All supported contracts found.'
        }
    } catch {
        Add-DioCheck 'Frontend inspection' 'fail' $_.Exception.Message
    }
}

if (($inspect.frontend.valid -or $inspect.frontend.indexValid) -and $inspect.frontend.manifest -and
    $inspect.frontend.manifest.sourceSha256 -eq $inspect.archive.sourceSha256 -and
    (Test-Path -LiteralPath (Join-Path $FrontendDir 'index.html') -PathType Leaf) -and
    (Test-Path -LiteralPath (Join-Path $FrontendDir '.t3dio-build.json') -PathType Leaf)) {
    Add-DioCheck 'Built frontend' 'ok' $FrontendDir
} else {
    Add-DioCheck 'Built frontend' 'fail' "Missing or invalid frontend at '$FrontendDir'."
}

if (!$PSBoundParameters.ContainsKey('TaskName') -and $install.taskName) { $TaskName = $install.taskName }
if (!$PSBoundParameters.ContainsKey('LegacyTaskName') -and $install.legacyTaskName) { $LegacyTaskName = $install.legacyTaskName }
$task = Get-DioTask $TaskName
if (!$task -and $install.autoSync -eq $false) {
    Add-DioCheck 'Auto-sync watcher' 'info' 'Auto-sync was disabled during installation.'
} elseif ($task.State -eq 'Running') {
    Add-DioCheck 'Auto-sync watcher' 'ok' "$TaskName is running."
} else {
    $state = if ($task) { [string]$task.State } else { 'missing' }
    Add-DioCheck 'Auto-sync watcher' 'fail' "$TaskName is $state."
}
$legacy = Get-DioTask $LegacyTaskName
if (!$legacy -or $legacy.State -eq 'Disabled') {
    Add-DioCheck 'Legacy auto-patching' 'ok' "$LegacyTaskName is disabled or absent."
} else {
    Add-DioCheck 'Legacy auto-patching' 'fail' "$LegacyTaskName is still enabled."
}

try {
    $settingsFile = Join-Path $env:USERPROFILE '.t3\userdata\desktop-settings.json'
    $activeDir = if (Test-Path -LiteralPath $settingsFile -PathType Leaf) {
        (Get-Content -LiteralPath $settingsFile -Raw | ConvertFrom-Json).customFrontend.directory
    }
    if ($activeDir -and (Resolve-DioPath $activeDir) -eq $FrontendDir) {
        Add-DioCheck 'Desktop activation' 'ok' $FrontendDir
    } else {
        Add-DioCheck 'Desktop activation' 'info' "Pending. In View > Use Custom Frontend..., select '$FrontendDir'."
    }
} catch {
    Add-DioCheck 'Desktop activation' 'info' "Could not read the desktop selection. $($_.Exception.Message)"
}

$ok = @($checks | Where-Object status -eq 'fail').Count -eq 0
if ($Json) {
    [ordered]@{ ok = $ok; t3Exe = $T3Exe; t3Version = $version; frontendDir = $FrontendDir; checks = @($checks.ToArray()) } |
        ConvertTo-Json -Depth 6
} else {
    foreach ($check in $checks) { Write-Host "[$($check.status)] $($check.name) - $($check.detail)" }
}
if ($ok) { exit 0 }
exit 1
