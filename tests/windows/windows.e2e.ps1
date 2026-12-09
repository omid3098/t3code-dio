[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$originalCache = $env:PSModuleAnalysisCachePath
$env:PSModuleAnalysisCachePath = [IO.Path]::Combine($env:TEMP, 'PSModuleAnalysisCache')
$windowsPowerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$windowsModules = Join-Path (Split-Path -Parent $windowsPowerShell) 'Modules'
if ($PSVersionTable.PSEdition -eq 'Desktop') {
    Import-Module (Join-Path $windowsModules 'Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1') -Force
}
$sourceRepo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
$scriptNames = @('install.ps1', 'watch.ps1', 'doctor.ps1', 'uninstall.ps1')
foreach ($path in @($PSCommandPath; $scriptNames | ForEach-Object { Join-Path $sourceRepo "windows\$_" })) {
    $tokens = $null
    $errors = $null
    $null = [Management.Automation.Language.Parser]::ParseFile($path, [ref]$tokens, [ref]$errors)
    if ($errors.Count) { throw "$path has syntax errors. $($errors -join ' ')" }
}
Write-Host 'PASS PowerShell syntax for all five scripts.'

. (Join-Path $sourceRepo 'windows\watch.ps1')
$originalLocal = $env:LOCALAPPDATA
$originalProfile = $env:USERPROFILE
$liveExe = try { Find-DioT3Exe } catch { $null }
$originalT3Home = $env:T3CODE_HOME
$originalTemp = $env:TEMP
$originalTmp = $env:TMP
$base = (Resolve-Path -LiteralPath $env:TEMP).Path.TrimEnd('\')
$root = Join-Path $base ("T3CodeDio Windows E2E $PID " + [Guid]::NewGuid().ToString('N'))
$repo = Join-Path $root 'repository'
$state = Join-Path $root 'Dio State'
$t3 = Join-Path $root 'T3 Code\T3 Code.exe'
$resources = Join-Path $root 'T3 Code\resources'
$archivePath = Join-Path $resources 'server.asar'
$manifestPath = Join-Path $state 'frontend\.t3dio-build.json'
$taskName = "T3CodeDio-Test-$PID"
$legacyTaskName = "$taskName-Legacy"
$desktopProcess = $null
$legacyProcess = $null
$uninstallProcess = $null
$completed = $false

function Assert-E2E([bool]$Condition, [string]$Message) {
    if (!$Condition) { throw $Message }
}

function Invoke-E2E([string]$Script, [string[]]$Arguments, [int]$ExpectedExit = 0) {
    $options = @('-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass',
        '-File', (Join-Path $repo "windows\$Script"))
    $modulePath = $env:PSModulePath
    try {
        $env:PSModulePath = $windowsModules
        $result = Invoke-DioHidden $windowsPowerShell ($options + $Arguments)
    } finally {
        $env:PSModulePath = $modulePath
    }
    if ($result.ExitCode -ne $ExpectedExit) {
        throw "$Script exited $($result.ExitCode), expected $ExpectedExit. $($result.Output) $($result.Error)"
    }
    if ($result.Error) { return $result.Output + $result.Error }
    return $result.Output
}

function New-TestAsar([string]$Label, [switch]$Patched) {
    $legacy = if ($Patched) { '<!-- t3code-persian-typography:start -->' } else { '' }
    $html = [Text.Encoding]::UTF8.GetBytes("<html><head><script src='/assets/main.js'></script>$legacy</head><body>$Label</body></html>")
    $js = [Text.Encoding]::UTF8.GetBytes(@'
/* composer-editor data-user-message-body data-thread-item data-timeline-root --font-sans --font-composer
data-timeline-row-kind data-message-role data-message-id work-live turn-fold attempt-fold assistant-meta
data-side-chat-pane side-thread-pane t3code:client-settings:v1 */
'@)
    $tree = @{ files = @{
        apps = @{ files = @{ server = @{ files = @{ dist = @{ files = @{ client = @{ files = @{
            'index.html' = @{ size = $html.Length; offset = '0' }
            assets = @{ files = @{ 'main.js' = @{ size = $js.Length; offset = [string]$html.Length } } }
        } } } } } } } }
    }}
    $json = [Text.Encoding]::UTF8.GetBytes(($tree | ConvertTo-Json -Compress -Depth 20))
    $aligned = [int](4 * [Math]::Ceiling($json.Length / 4))
    $temp = Join-Path $resources 'replacement.asar'
    $writer = [IO.BinaryWriter]::new([IO.File]::Open($temp, [IO.FileMode]::CreateNew))
    try {
        $writer.Write([int]4)
        $writer.Write([int](8 + $aligned))
        $writer.Write([int](4 + $aligned))
        $writer.Write([int]$json.Length)
        $writer.Write($json)
        $writer.Write([byte[]]::new($aligned - $json.Length))
        $writer.Write($html)
        $writer.Write($js)
    } finally {
        $writer.Dispose()
    }
    if (Test-Path -LiteralPath $archivePath) {
        Move-Item -LiteralPath $temp -Destination $archivePath -Force
    } else {
        Move-Item -LiteralPath $temp -Destination $archivePath
    }
    return (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash
}

function Get-TestManifest {
    $json = Get-Content -LiteralPath $manifestPath -Raw -ErrorAction SilentlyContinue
    if ($json) { return ConvertFrom-Json -InputObject $json }
}

function Wait-E2E([scriptblock]$Condition, [string]$Message) {
    $until = [DateTime]::UtcNow.AddSeconds(25)
    do {
        if (& $Condition) { return }
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $until)
    $log = Get-Content -LiteralPath (Join-Path $state 'watch.log') -Tail 10 -ErrorAction SilentlyContinue
    throw "$Message $($log -join ' ')"
}

Assert-E2E (!(Get-DioTask $taskName) -and !(Get-DioTask $legacyTaskName)) 'The test task names are already in use.'
Assert-E2E (!(Test-Path -LiteralPath $root)) 'The test directory already exists.'
try {
    $env:LOCALAPPDATA = Join-Path $root 'LocalAppData'
    $env:USERPROFILE = Join-Path $root 'Profile'
    $t3Home = Join-Path $env:USERPROFILE 'T3 Home'
    $env:T3CODE_HOME = " $t3Home "
    $env:TEMP = Join-Path $root 'tmp'
    $env:TMP = $env:TEMP
    $env:PSModuleAnalysisCachePath = Join-Path $env:TEMP 'PSModuleAnalysisCache'
    $legacyDir = Join-Path $root 'Custom Legacy State'
    $settingsDir = Join-Path $t3Home 'userdata'
    $settingsPath = Join-Path $settingsDir 'desktop-settings.json'
    $profileData = Join-Path $root 'Profile Data'
    $directories = @($env:LOCALAPPDATA, $legacyDir, $t3Home, $profileData, $env:TEMP, $resources, (Join-Path $repo 'tools'), (Join-Path $repo 'windows'))
    New-Item -ItemType Directory -Path $directories -Force | Out-Null
    New-Item -ItemType Junction -Path $settingsDir -Target $profileData | Out-Null
    foreach ($name in $scriptNames) {
        Copy-Item -LiteralPath (Join-Path $sourceRepo "windows\$name") -Destination (Join-Path $repo "windows\$name")
    }
    # Task Scheduler starts a fresh environment. Give its fixture watcher the same isolation as its caller.
    $fixtureWatch = Join-Path $repo 'windows\watch.ps1'
    $environment = foreach ($name in @('TEMP', 'TMP', 'PSModuleAnalysisCachePath', 'LOCALAPPDATA', 'USERPROFILE')) {
        '$env:' + $name + " = '" + [Environment]::GetEnvironmentVariable($name).Replace("'", "''") + "'"
    }
    $watchScript = [IO.File]::ReadAllText($fixtureWatch)
    $fixtureQuery = 'Get-CimInstance Win32_Process -Filter $filter | Where-Object {'
    Assert-E2E ($watchScript.Contains($fixtureQuery)) 'Could not isolate the desktop process guard.'
    $scope = ' | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith(''' +
        ($root + '\').Replace("'", "''") + ''', [StringComparison]::OrdinalIgnoreCase) } | Where-Object {'
    $watchScript = $watchScript.Replace($fixtureQuery, ('Get-CimInstance Win32_Process -Filter $filter' + $scope))
    [IO.File]::WriteAllText($fixtureWatch, $watchScript.Replace('function Resolve-DioPath', (($environment -join [Environment]::NewLine) + [Environment]::NewLine + 'function Resolve-DioPath')))
    Copy-Item -LiteralPath (Join-Path $sourceRepo 'runtime') -Destination $repo -Recurse
    Copy-Item -LiteralPath (Join-Path $sourceRepo 'package.json') -Destination $repo
    Copy-Item -LiteralPath (Join-Path $sourceRepo 'LICENSE') -Destination $repo
    $node = Get-Command node.exe -CommandType Application
    Copy-Item -LiteralPath $node.Source -Destination $t3
    $nodeVersion = Invoke-DioHidden $t3 @('--version')
    Assert-E2E ($nodeVersion.Output.Trim() -match '^v(\d+)\.' -and [int]$Matches[1] -ge 18) 'The tests require Node.js 18 or newer.'
    Set-Content -LiteralPath (Join-Path $resources 'app-update.yml') -Value "updaterCacheDirName: '$taskName-updater'" -Encoding ASCII

    foreach ($name in @('build-frontend.mjs', 'asar-extract.mjs')) {
        Copy-Item -LiteralPath (Join-Path $sourceRepo "tools\$name") -Destination (Join-Path $repo 'tools')
    }
    # Fail before touching any profile outside this fixture, including through a junction.
    $fixtureBuilder = Join-Path $repo 'tools\build-frontend.mjs'
    $builderScript = [IO.File]::ReadAllText($fixtureBuilder)
    $settingsReader = 'function readDesktopSettings(file) {'
    Assert-E2E ($builderScript.Contains($settingsReader)) 'Could not isolate desktop settings access.'
    $fixtureRoot = ConvertTo-Json -InputObject $root -Compress
    $settingsGuard = @"
$settingsReader
  const relative = path.relative($fixtureRoot, file)
  if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
    throw new Error("The fixture must never access settings outside its own profile")
  }
"@
    [IO.File]::WriteAllText($fixtureBuilder, $builderScript.Replace($settingsReader, $settingsGuard))
    $runtimeCss = Join-Path $repo 'runtime\focus\focus.css'

    $common = @('-T3Exe', $t3, '-StateRoot', $state)
    $tasks = @('-TaskName', $taskName, '-LegacyTaskName', $legacyTaskName)
    $install = $common + $tasks
    $watch = $common + @('-RepoRoot', $repo)
    $first = New-TestAsar 'First release'
    $foreign = Join-Path $root 'Shared config'
    New-Item -ItemType Directory -Path $foreign | Out-Null
    $foreignConfig = Join-Path $foreign 'config.json'
    [IO.File]::WriteAllText($foreignConfig, '{ "typography": true, "focus": false }', [Text.UTF8Encoding]::new($true))
    $foreignHash = (Get-FileHash -LiteralPath $foreignConfig).Hash
    $foreignArgs = @('-StateRoot', $foreign, '-TaskName', "$taskName-Foreign")
    $null = Invoke-E2E 'install.ps1' ($foreignArgs + @('-T3Exe', $t3, '-NoAutoSync', '-SkipLegacyMigration')) 1
    $null = Invoke-E2E 'uninstall.ps1' ($foreignArgs + '-Purge') 1
    Assert-E2E ((Get-FileHash -LiteralPath $foreignConfig).Hash -eq $foreignHash -and
        @(Get-ChildItem -LiteralPath $foreign -Force).Count -eq 1) 'Install or purge changed the unrelated config or its folder.'
    Write-Host 'PASS install and purge refuse a foreign config without changing any files.'

    $shared = Join-Path $root 'Shared install metadata'
    $trustedDir = Join-Path $env:LOCALAPPDATA 'Programs\t3code'
    New-Item -ItemType Directory -Path $shared, $trustedDir -Force | Out-Null
    $trusted = Join-Path $trustedDir 'T3 Code (Nightly).exe'
    $decoy = Join-Path $root 'Decoy.exe'
    Copy-Item -LiteralPath $t3 -Destination $trusted
    Copy-Item -LiteralPath $t3 -Destination $decoy
    $record = Join-Path $shared 'install.json'
    $savedPath = $env:Path
    $savedTrace = $env:T3DIO_TEST_RUNTIME_LOG
    $trace = Join-Path $root 'uninstall-runtime.log'
    [IO.File]::AppendAllText($fixtureBuilder, @'

if (process.env.T3DIO_TEST_RUNTIME_LOG) fs.appendFileSync(process.env.T3DIO_TEST_RUNTIME_LOG, process.execPath + "\n")
'@)
    try {
        $env:Path = $env:SystemRoot
        $env:T3DIO_TEST_RUNTIME_LOG = $trace
        $untrusted = @{ t3Exe = $decoy }
        $untrusted | ConvertTo-Json | Set-Content -LiteralPath $record -Encoding UTF8
        $sharedArgs = @('-StateRoot', $shared, '-TaskName', "$taskName-Shared", '-Purge')
        $null = Invoke-E2E 'uninstall.ps1' $sharedArgs 1
        Assert-E2E (!(Test-Path -LiteralPath $trace)) 'Uninstall ran the builder before rejecting the unowned install record.'

        $untrusted.product = 't3code-dio'
        $untrusted | ConvertTo-Json | Set-Content -LiteralPath $record -Encoding UTF8
        $null = Invoke-E2E 'uninstall.ps1' $sharedArgs
        $executables = @(Get-Content -LiteralPath $trace)
        Assert-E2E ($executables.Count -eq 4 -and !($executables | Where-Object { $_ -ne $trusted })) 'Uninstall ran a runtime outside the trusted install directory.'
    } finally {
        $env:Path = $savedPath
        $env:T3DIO_TEST_RUNTIME_LOG = $savedTrace
    }
    Write-Host 'PASS uninstall ignores the recorded executable and uses the trusted T3 runtime when Node is absent.'

    $bundled = $t3
    if ($liveExe) {
        # Inspect Electron's RunAsNode fuse so the fixture can never open a desktop window.
        $fuse = @'
const app = require("node:fs").readFileSync(process.argv[1]);
const sentinel = "dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX";
const start = app.indexOf(sentinel);
const wire = start + sentinel.length;
console.log(start >= 0 && app[wire] === 1 && app[wire + 1] > 0 && app[wire + 2] === 49);
'@
        $fuseCheck = Invoke-DioHidden $node.Source @('-e', $fuse, $liveExe)
        if ($fuseCheck.ExitCode -ne 0 -or $fuseCheck.Output.Trim() -ne 'true') { $liveExe = $null }
    }
    if ($liveExe) {
        $bundledDir = Join-Path $root 'Bundled runtime'
        $bundledResources = Join-Path $bundledDir 'resources'
        New-Item -ItemType Directory -Path $bundledResources -Force | Out-Null
        $bundled = Join-Path $bundledDir ([IO.Path]::GetFileName($liveExe))
        Copy-Item -LiteralPath $liveExe -Destination $bundled
        Get-ChildItem -LiteralPath (Split-Path -Parent $liveExe) -File |
            Where-Object Extension -in @('.dll', '.dat', '.bin', '.pak') |
            Copy-Item -Destination $bundledDir
        Copy-Item -LiteralPath $archivePath -Destination $bundledResources
    }
    $bundledSettings = Join-Path $root 'Bundled settings.json'
    $bundledState = Join-Path $root 'Bundled Dio State'
    $bundledArgs = @('-T3Exe', $bundled, '-StateRoot', $bundledState, '-TaskName', "$taskName-Bundled", '-DesktopSettingsPath', $bundledSettings)
    try {
        $env:Path = $env:SystemRoot
        Assert-E2E (!(Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue)) 'Node is still on PATH.'
        $null = Invoke-E2E 'install.ps1' ($bundledArgs + @('-NoAutoSync', '-SkipLegacyMigration'))
        $selection = (Get-Content -LiteralPath $bundledSettings -Raw | ConvertFrom-Json).customFrontend.directory
        Assert-E2E ($selection -ceq (Join-Path $bundledState 'frontend')) 'The bundled helper blocked fresh activation.'
        $null = Invoke-E2E 'uninstall.ps1' $bundledArgs
        Assert-E2E (!(Get-Content -LiteralPath $bundledSettings -Raw | ConvertFrom-Json).customFrontend -and
            !(Test-Path -LiteralPath (Join-Path $bundledState 'frontend'))) 'The bundled helper blocked uninstall of an active selection.'
    } finally { $env:Path = $savedPath }
    $runtimeDescription = if ($liveExe) { 'copied T3 Code Electron runtime' } else { 'renamed Node fixture (bundled Node is unavailable)' }
    Write-Host "PASS fresh activation and active uninstall off PATH using the $runtimeDescription."

    $null = Invoke-E2E 'install.ps1' ($install + @('-NoAutoSync', '-SkipLegacyMigration', '-NoTypography', '-NoFocus')) 1
    $report = Invoke-E2E 'doctor.ps1' ($install + '-Json') 1 | ConvertFrom-Json
    Assert-E2E (($report.checks | Where-Object name -eq 'Install record').detail -eq 'Not installed yet.' -and
        ($report.checks | Where-Object name -eq 'Desktop activation').detail.StartsWith('Off.')) 'Doctor did not explain an uninstalled profile.'
    $desktopProcess = Start-Process -FilePath $t3 -ArgumentList '-e "setInterval(()=>{},1000)"' -WindowStyle Hidden -PassThru
    $blocked = Invoke-E2E 'install.ps1' ($install + '-SkipLegacyMigration') 1
    Assert-E2E ($blocked.Contains('T3 Code Desktop is running. Quit T3 Code first') -and !$desktopProcess.HasExited -and
        !(Test-Path -LiteralPath $state) -and !(Test-Path -LiteralPath $settingsPath) -and !(Get-DioTask $taskName)) 'Install did not refuse activation before changing the profile, task or build.'
    $skipped = Invoke-E2E 'install.ps1' ($install + @('-SkipDesktopConfig', '-NoAutoSync', '-SkipLegacyMigration', '-NoDioMode'))
    $record = Get-Content -LiteralPath (Join-Path $state 'install.json') -Raw | ConvertFrom-Json
    $report = Invoke-E2E 'doctor.ps1' ($install + '-Json') | ConvertFrom-Json
    Assert-E2E ($skipped.Contains('Dio is built.') -and $record.desktopConfigSkipped -eq $true -and $record.desktopSettingsPath -ceq $settingsPath -and
        !(Test-Path -LiteralPath $settingsPath) -and (Get-TestManifest).modules.focus -eq $false -and
        ($report.checks | Where-Object name -eq 'Desktop activation').detail.StartsWith('Off (-SkipDesktopConfig).')) 'Build-only install activated the profile or failed to persist its options.'
    $desktopProcess.Kill()
    $desktopProcess.WaitForExit()
    $desktopProcess.Dispose()
    $desktopProcess = $null
    Write-Host 'PASS install refuses an open desktop and can build without activating, with doctor and NoDioMode coverage.'

    foreach ($name in @('T3 Code (Beta).exe', 'Renamed Desktop.exe')) {
        $testExe = Join-Path (Split-Path -Parent $t3) $name
        Copy-Item -LiteralPath $t3 -Destination $testExe
        $desktopProcess = Start-Process -FilePath $testExe -ArgumentList '-e "setInterval(()=>{},1000)"' -WindowStyle Hidden -PassThru
        $guardExe = if ($name -eq 'T3 Code (Beta).exe') { $t3 } else { $testExe }
        $blocked = Invoke-E2E 'install.ps1' (@('-T3Exe', $guardExe, '-StateRoot', $state, '-SkipLegacyMigration') + $tasks) 1
        Assert-E2E ($blocked.Contains('T3 Code Desktop is running.') -and !$desktopProcess.HasExited -and
            !(Test-Path -LiteralPath $settingsPath)) "Install missed the running $name process."
        $desktopProcess.Kill()
        $desktopProcess.WaitForExit()
        $desktopProcess.Dispose()
        $desktopProcess = $null
    }
    Write-Host 'PASS running desktop detection includes Beta and renamed executables.'

    $foreignSettings = Join-Path $root 'Other desktop settings.json'
    $otherDir = Join-Path $root 'Other frontend'
    @{ customFrontend = @{ directory = $otherDir } } | ConvertTo-Json | Set-Content -LiteralPath $foreignSettings -Encoding UTF8
    $foreignHash = (Get-FileHash -LiteralPath $foreignSettings).Hash
    $otherSettings = @('-DesktopSettingsPath', $foreignSettings)
    $otherManifest = (Get-FileHash -LiteralPath $manifestPath).Hash
    $foreignResult = Invoke-E2E 'install.ps1' ($install + $otherSettings + '-SkipLegacyMigration') 1
    $report = Invoke-E2E 'doctor.ps1' ($install + $otherSettings + '-Json') | ConvertFrom-Json
    $foreignHelp = "remove the customFrontend entry from '$foreignSettings', then run install.ps1 again."
    Assert-E2E ($foreignResult.Contains($otherDir) -and $foreignResult.Contains($foreignHelp)) "Install did not explain how to switch from the foreign selection. $foreignResult"
    Assert-E2E (($report.checks | Where-Object name -eq 'Desktop activation').detail.Contains($foreignHelp)) 'Doctor omitted how to switch from the foreign selection.'
    Assert-E2E ((Get-FileHash -LiteralPath $manifestPath).Hash -eq $otherManifest -and !(Get-DioTask $taskName)) 'Install changed Dio despite a foreign selection.'
    $null = Invoke-E2E 'uninstall.ps1' ($common + $tasks[0..1] + $otherSettings)
    Assert-E2E ((Get-FileHash -LiteralPath $foreignSettings).Hash -eq $foreignHash -and
        !(Test-Path -LiteralPath $manifestPath) -and !(Test-Path -LiteralPath $settingsPath)) 'Uninstall did not preserve the foreign settings while removing Dio.'
    Write-Host 'PASS install, doctor and uninstall preserve an explicitly selected foreign frontend.'

    $customState = Join-Path $root 'Custom Dio State'
    $customSettings = Join-Path $root 'Custom desktop settings.json'
    $renamedExe = Join-Path (Split-Path -Parent $t3) 'Renamed Desktop.exe'
    $overrideExe = Join-Path (Split-Path -Parent $t3) 'Desktop Override.exe'
    Copy-Item -LiteralPath $t3 -Destination $overrideExe
    $customInstall = @('-StateRoot', $customState, '-T3Exe', $renamedExe, '-DesktopSettingsPath', $customSettings,
        '-TaskName', "$taskName-Custom", '-SkipLegacyMigration')
    $fixtureInstall = Join-Path $repo 'windows\install.ps1'
    $installScript = [IO.File]::ReadAllText($fixtureInstall)
    $watcherDefinition = 'function Register-DioWatcher {'
    Assert-E2E ($installScript.Contains($watcherDefinition)) 'Could not inject the watcher setup failure.'
    try {
        [IO.File]::WriteAllText($fixtureInstall, $installScript.Replace($watcherDefinition,
            "$watcherDefinition`r`n    throw 'Test watcher setup failed.'"))
        $blocked = Invoke-E2E 'install.ps1' $customInstall 1
    } finally { [IO.File]::WriteAllText($fixtureInstall, $installScript) }
    $customFrontend = Join-Path $customState 'frontend'
    $customSelection = (Get-Content -LiteralPath $customSettings -Raw | ConvertFrom-Json).customFrontend.directory
    Assert-E2E ($blocked.Contains('Test watcher setup failed.') -and $customSelection -ceq $customFrontend) 'The install did not fail after activating the custom profile.'
    $customRecord = Join-Path $customState 'install.json'
    Assert-E2E ((Get-Content -LiteralPath $customRecord -Raw | ConvertFrom-Json).desktopSettingsPath -ceq $customSettings) 'Failed setup did not retain the activated profile.'
    $customHash = (Get-FileHash -LiteralPath $customSettings).Hash
    $customUninstall = @('-StateRoot', $customState, '-T3Exe', $overrideExe)
    $blocked = Invoke-E2E 'uninstall.ps1' ($customUninstall + @('-DesktopSettingsPath', $settingsPath)) 1
    Assert-E2E ($blocked.Contains("Dio is still selected in '$customSettings'") -and (Test-Path -LiteralPath $customFrontend) -and
        (Get-FileHash -LiteralPath $customSettings).Hash -eq $customHash -and !(Test-Path -LiteralPath $settingsPath)) 'Uninstall from the default profile removed or changed the still-selected custom frontend after failed setup.'
    Write-Host 'PASS failed watcher setup retains the active custom profile and prevents removal from the default profile.'

    $null = Invoke-E2E 'install.ps1' ($customInstall + '-NoAutoSync')
    $desktopProcess = Start-Process -FilePath $renamedExe -ArgumentList '-e "setInterval(()=>{},1000)"' -WindowStyle Hidden -PassThru
    $runningMessage = 'T3 Code Desktop is running with Dio selected.'
    $blocked = Invoke-E2E 'uninstall.ps1' $customUninstall 1
    Assert-E2E ($blocked.Contains($runningMessage)) 'Uninstall with an executable override missed the recorded running desktop.'
    $blocked = try {
        $null = Invoke-DioDesktopConfig (Get-DioNode $overrideExe) $repo $customState 'deactivate' $customSettings -Exe $overrideExe -RequireDesktopClosed
    } catch { $_.Exception.Message }
    Assert-E2E ($blocked -and $blocked.Contains($runningMessage) -and !$desktopProcess.HasExited -and
        (Test-Path -LiteralPath $customFrontend) -and (Get-FileHash -LiteralPath $customSettings).Hash -eq $customHash) 'The pre-write guard missed the recorded running desktop or changed the active installation.'
    $desktopProcess.Kill()
    $desktopProcess.WaitForExit()
    $desktopProcess.Dispose()
    $desktopProcess = $null
    Write-Host 'PASS both uninstall guards include the recorded renamed executable when another executable is supplied.'

    $activation = Invoke-E2E 'install.ps1' ($install + @('-NoAutoSync', '-SkipLegacyMigration', '-NoTypography'))
    $firstManifest = (Get-FileHash -LiteralPath $manifestPath).Hash
    $settingsHash = (Get-FileHash -LiteralPath $settingsPath).Hash
    $settingsWrite = (Get-Item -LiteralPath $settingsPath).LastWriteTimeUtc
    $selection = (Get-Content -LiteralPath $settingsPath -Raw | ConvertFrom-Json).customFrontend.directory
    $savedPath = $env:Path
    try {
        $env:Path = $env:SystemRoot
        $null = Invoke-E2E 'install.ps1' ($install + @('-NoAutoSync', '-SkipLegacyMigration', '-NoTypography'))
    } finally {
        $env:Path = $savedPath
    }
    Assert-E2E ($activation.Contains('Building Dio...') -and $activation.Contains('Dio is on. Open T3 Code to use it.') -and
        $selection -ceq (Join-Path $state 'frontend') -and
        (Get-Item -LiteralPath $settingsDir).LinkType -eq 'Junction' -and
        (Get-FileHash -LiteralPath (Join-Path $profileData 'desktop-settings.json')).Hash -eq $settingsHash) 'Install did not activate Dio through the profile junction.'
    Assert-E2E ((Get-FileHash -LiteralPath $settingsPath).Hash -eq $settingsHash -and
        (Get-Item -LiteralPath $settingsPath).LastWriteTimeUtc -eq $settingsWrite -and
        !(Test-Path -LiteralPath (Join-Path $state 'desktop-settings-backup'))) 'Reinstall rewrote the settings or created a backup.'
    Assert-E2E ((Get-FileHash -LiteralPath $manifestPath).Hash -eq $firstManifest) 'A repeated install rebuilt the frontend.'
    Assert-E2E (!(Get-DioTask $taskName)) 'NoAutoSync registered a task.'
    Assert-E2E ((Get-FileHash -LiteralPath $archivePath).Hash -eq $first) 'The installer modified the synthetic archive.'
    Write-Host 'PASS activation through a real junction, no-op repeat, runtime fallback and feature flags.'

    @{ customFrontend = @{ directory = $selection; label = 'custom' } } | ConvertTo-Json | Set-Content -LiteralPath $settingsPath -Encoding UTF8
    $settingsHash = (Get-FileHash -LiteralPath $settingsPath).Hash
    $installRecord = Join-Path $state 'install.json'
    $installHash = (Get-FileHash -LiteralPath $installRecord).Hash
    $savedHome = $env:T3CODE_HOME
    try {
        $env:T3CODE_HOME = Join-Path $root 'Different T3 Home'
        $blocked = Invoke-E2E 'install.ps1' ($install + @('-SkipDesktopConfig', '-NoAutoSync', '-SkipLegacyMigration')) 1
        Assert-E2E ($blocked.Contains("Dio is still selected in '$settingsPath'")) 'Build-only reinstall lost the previous profile.'
    } finally { $env:T3CODE_HOME = $savedHome }
    $blocked = Invoke-E2E 'uninstall.ps1' ($common + $otherSettings) 1
    Assert-E2E ($blocked.Contains("Dio is still selected in '$settingsPath'") -and
        (Get-FileHash -LiteralPath $installRecord).Hash -eq $installHash -and (Get-FileHash -LiteralPath $settingsPath).Hash -eq $settingsHash -and
        (Get-FileHash -LiteralPath $foreignSettings).Hash -eq $foreignHash -and (Test-Path -LiteralPath $manifestPath)) 'Uninstall with an override lost the recorded active profile or deleted the frontend.'
    Write-Host 'PASS reinstall and uninstall retain the recorded profile while it still selects Dio.'

    $badSettings = Join-Path $root 'Invalid desktop settings.json'
    [IO.File]::WriteAllText($badSettings, '{invalid')
    $report = Invoke-E2E 'doctor.ps1' ($install + @('-DesktopSettingsPath', $badSettings, '-Json')) 1 | ConvertFrom-Json
    Assert-E2E (($report.checks | Where-Object name -eq 'Desktop activation').detail.Contains('correct the settings file')) 'Doctor did not explain how to recover from corrupt settings.'
    $index = Join-Path $state 'frontend\index.html'
    $savedIndex = Join-Path $root 'saved-index.html'
    Move-Item -LiteralPath $index -Destination $savedIndex
    try {
        $report = Invoke-E2E 'doctor.ps1' ($install + '-Json') 1 | ConvertFrom-Json
        Assert-E2E (($report.checks | Where-Object name -eq 'Desktop activation').detail.Contains('run install.ps1 again, or run uninstall.ps1 to switch back.')) 'Doctor did not give the recovery steps for a missing frontend.'
        $desktopProcess = Start-Process -FilePath $t3 -ArgumentList '-e "setInterval(()=>{},1000)"' -WindowStyle Hidden -PassThru
        $blocked = Invoke-E2E 'install.ps1' ($install + @('-NoAutoSync', '-SkipLegacyMigration')) 1
        Assert-E2E ($blocked.Contains('T3 Code Desktop is running.') -and !(Test-Path -LiteralPath $index) -and
            (Get-FileHash -LiteralPath $settingsPath).Hash -eq $settingsHash) 'Install repaired a broken selected frontend while the desktop was open.'
        $desktopProcess.Kill()
        $desktopProcess.WaitForExit()
        $desktopProcess.Dispose()
        $desktopProcess = $null
    } finally { Move-Item -LiteralPath $savedIndex -Destination $index }
    Write-Host 'PASS doctor reports corrupt settings and a selected frontend with missing files.'

    $second = New-TestAsar 'Second release'
    $null = Invoke-E2E 'watch.ps1' ($watch + '-Once')
    $built = Get-TestManifest
    $previous = Get-Content -LiteralPath (Join-Path $state 'previous\.t3dio-build.json') -Raw | ConvertFrom-Json
    Assert-E2E ($built.sourceSha256 -eq $second -and $previous.sourceSha256 -eq $first) 'Watcher did not promote the new archive and retain the prior build.'
    Assert-E2E ($built.modules.typography -eq $false -and $built.modules.focus -eq $true) 'Watcher lost the persisted feature configuration.'
    Assert-E2E ((Get-FileHash -LiteralPath $archivePath).Hash -eq $second) 'The watcher changed the synthetic archive.'
    $report = Invoke-E2E 'doctor.ps1' ($install + '-Json') | ConvertFrom-Json
    Assert-E2E ($report.ok -and ($report.checks | Where-Object name -eq 'Desktop activation').detail.Contains('Open T3 Code to use it.')) 'Doctor did not explain that Dio is ready for the next launch.'
    Write-Host 'PASS one-shot update, promotion, persisted configuration, and next-launch activation.'

    $user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $legacyScript = Join-Path $legacyDir 'watch.ps1'
    Set-Content -LiteralPath $legacyScript -Value 'param($Root); Start-Sleep -Seconds 180' -Encoding ASCII
    $legacyArguments = @('-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', $legacyScript, '-Root', $legacyDir)
    $action = New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\conhost.exe') -Argument (Join-DioArguments (@('--headless', $windowsPowerShell) + $legacyArguments))
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    Register-ScheduledTask -TaskPath '\' -TaskName $legacyTaskName -Action $action -Principal $principal | Out-Null
    $legacyArchive = Join-Path $legacyDir 'server.asar.backup'
    Copy-Item -LiteralPath $archivePath -Destination $legacyArchive
    $patchedHash = New-TestAsar 'Second release' -Patched
    $legacyState = Join-Path $legacyDir 'state.json'
    @{ t3Exe = $t3; originalSha256 = $second; patchedSha256 = $patchedHash } |
        ConvertTo-Json | Set-Content -LiteralPath $legacyState -Encoding UTF8
    $legacyStateHash = (Get-FileHash -LiteralPath $legacyState).Hash

    $defaultLegacy = Join-Path $env:LOCALAPPDATA 'T3CodePersianTypography'
    New-Item -ItemType Directory -Path $defaultLegacy | Out-Null
    Copy-Item -LiteralPath $legacyArchive, $legacyState -Destination $defaultLegacy
    $standalone = Join-Path $root 'Standalone Watcher State'
    $null = Invoke-E2E 'watch.ps1' @('-T3Exe', $t3, '-RepoRoot', $repo, '-StateRoot', $standalone, '-Once')
    $standaloneManifest = Get-Content -LiteralPath (Join-Path $standalone 'frontend\.t3dio-build.json') -Raw | ConvertFrom-Json
    Assert-E2E (!(Test-Path -LiteralPath (Join-Path $standalone 'install.json')) -and
        $standaloneManifest.sourceSha256 -eq $second -and
        (Get-FileHash -LiteralPath $archivePath).Hash -eq $patchedHash) 'Standalone watcher must build from the verified default backup without modifying the patched archive.'
    Write-Host 'PASS standalone watcher without install.json uses the verified default legacy backup.'

    $sharedLegacy = Join-Path $root 'Shared legacy backup'
    $foreignBackup = Join-Path $sharedLegacy 'legacy-backup'
    $foreignState = Join-Path $foreignBackup 'state.json'
    New-Item -ItemType Directory -Path $foreignBackup -Force | Out-Null
    [IO.File]::WriteAllText($foreignState, '{ "owner": "another app" }', [Text.UTF8Encoding]::new($true))
    $foreignHash = (Get-FileHash -LiteralPath $foreignState).Hash
    $null = Invoke-E2E 'install.ps1' (@('-T3Exe', $t3, '-StateRoot', $sharedLegacy, '-NoAutoSync', '-SkipDesktopConfig') + $tasks) 1
    Assert-E2E ((Get-FileHash -LiteralPath $foreignState).Hash -eq $foreignHash -and
        (Get-DioTask $legacyTaskName).State -ne 'Disabled') 'Migration changed the unrelated backup or disabled the legacy task.'
    Write-Host 'PASS migration preserves the unrelated legacy backup and leaves its task alone.'

    $migration = Invoke-E2E 'install.ps1' ($install + '-NoAutoSync')
    Assert-E2E ($migration.Contains('old Persian typography patch')) 'Migration did not give the legacy archive notice.'
    Assert-E2E ((Get-DioTask $legacyTaskName).State -eq 'Disabled') 'Migration did not disable the legacy test task.'
    Assert-E2E (Test-Path -LiteralPath (Join-Path $state 'legacy-backup\task.xml') -PathType Leaf) 'Migration did not export the legacy task.'
    $backupState = Get-Content -LiteralPath (Join-Path $state 'legacy-backup\state.json') -Raw | ConvertFrom-Json
    Assert-E2E ($backupState.product -ceq 't3code-dio' -and $backupState.t3Exe -eq $t3 -and
        $backupState.originalSha256 -eq $second -and $backupState.patchedSha256 -eq $patchedHash -and
        (Get-FileHash -LiteralPath $legacyState).Hash -eq $legacyStateHash) 'Migration did not mark and save the legacy state without changing the source.'
    Assert-E2E ((Get-TestManifest).sourceSha256 -eq $second -and
        (Get-FileHash -LiteralPath $archivePath).Hash -eq $patchedHash) 'Migration must build from the original backup and leave the installed archive intact.'
    $null = Invoke-E2E 'doctor.ps1' ($install + '-Json') 1
    $overlay = (Get-TestManifest).overlayHash
    Add-Content -LiteralPath $runtimeCss -Value '/* migrated runtime */' -Encoding ASCII
    $null = Invoke-E2E 'watch.ps1' ($watch + '-Once')
    Assert-E2E ((Get-TestManifest).overlayHash -ne $overlay -and (Get-TestManifest).sourceSha256 -eq $second) 'Watcher did not reuse the verified custom-root backup for a runtime update.'
    Assert-E2E ((Get-FileHash -LiteralPath $archivePath).Hash -eq $patchedHash) 'Watcher modified the legacy-patched archive.'
    Write-Host 'PASS custom legacy root, verified backup reuse on runtime update, and read-only migration.'

    $desktopProcess = Start-Process -FilePath $t3 -ArgumentList '-e "setInterval(()=>{},1000)"' -WindowStyle Hidden -PassThru
    $blocked = Invoke-E2E 'uninstall.ps1' $common 1
    Assert-E2E ($blocked.Contains('T3 Code Desktop is running with Dio selected.') -and !$desktopProcess.HasExited -and
        (Test-Path -LiteralPath $manifestPath) -and (Get-FileHash -LiteralPath $settingsPath).Hash -eq $settingsHash) 'Uninstall changed or removed a running Dio frontend.'
    $blocked = Invoke-E2E 'uninstall.ps1' ($common + '-SkipDesktopConfig') 1
    Assert-E2E ($blocked.Contains('Dio is still selected') -and (Test-Path -LiteralPath $manifestPath)) 'Skipped desktop config left an active selection pointing to a removed frontend.'
    $repeat = Invoke-E2E 'install.ps1' ($install + @('-NoAutoSync', '-NoTypography'))
    Assert-E2E ($repeat.IndexOf("T3 Code's window will reload once.") -gt $repeat.IndexOf('Building Dio...') -and
        $repeat.Trim().EndsWith('Dio is updated.') -and
        (Get-FileHash -LiteralPath $settingsPath).Hash -eq $settingsHash) 'Already-active installation failed while open or rewrote settings.'
    $repeat = Invoke-E2E 'install.ps1' ($install + @('-NoAutoSync', '-NoTypography'))
    Assert-E2E (!$repeat.Contains('will reload') -and $repeat.Trim().EndsWith('Dio is updated.')) 'A no-op install announced a reload.'
    $report = Invoke-E2E 'doctor.ps1' ($install + '-Json') 1 | ConvertFrom-Json
    $detail = ($report.checks | Where-Object name -eq 'Desktop activation').detail
    Assert-E2E ($detail.StartsWith('Dio is configured in this profile') -and !$detail.Contains('loaded') -and !$detail.Contains('restart')) 'Doctor made a claim about a desktop launched after activation.'
    [IO.File]::SetLastWriteTimeUtc($settingsPath, [DateTime]::UtcNow)
    $report = Invoke-E2E 'doctor.ps1' ($install + '-Json') 1 | ConvertFrom-Json
    Assert-E2E (($report.checks | Where-Object name -eq 'Desktop activation').detail.Contains("If Dio Mode isn't in the thread header, restart T3 Code.")) 'Doctor did not give a restart hint when settings changed after launch.'
    Write-Host 'PASS guarded uninstall, active reinstall, and doctor process timing states.'
    $overlay = (Get-TestManifest).overlayHash
    Add-Content -LiteralPath $runtimeCss -Value '/* active desktop update */' -Encoding ASCII
    $null = Invoke-E2E 'watch.ps1' ($watch + '-Once')
    Assert-E2E ((Get-TestManifest).overlayHash -eq $overlay) 'The watcher changed the active desktop on a runtime-only update.'
    $null = Invoke-E2E 'watch.ps1' ($watch + @('-Once', '-Force'))
    Assert-E2E ((Get-TestManifest).overlayHash -ne $overlay) 'Force did not apply the deferred runtime change.'
    $cleanUpdate = New-TestAsar 'Clean upstream after migration'
    $null = Invoke-E2E 'watch.ps1' ($watch + '-Once')
    Assert-E2E ((Get-TestManifest).sourceSha256 -eq $cleanUpdate) 'Watcher did not switch back to the updated upstream archive while the desktop was open.'
    $overlay = (Get-TestManifest).overlayHash
    Add-Content -LiteralPath $runtimeCss -Value '/* update after close */' -Encoding ASCII
    $null = Invoke-E2E 'watch.ps1' ($watch + '-Once')
    Assert-E2E ((Get-TestManifest).overlayHash -eq $overlay) 'A second active runtime change was not deferred.'
    $desktopProcess.Kill()
    $desktopProcess.WaitForExit()
    $desktopProcess.Dispose()
    $desktopProcess = $null
    $null = Invoke-E2E 'watch.ps1' ($watch + '-Once')
    Assert-E2E ((Get-TestManifest).overlayHash -ne $overlay) 'Watcher did not apply the runtime change after desktop exit.'
    Write-Host 'PASS active desktop deferral, force override, clean ASAR update, and runtime rebuild after exit.'

    $legacyProcess = Start-Process -FilePath $windowsPowerShell -ArgumentList (Join-DioArguments $legacyArguments) -WindowStyle Hidden -PassThru
    $null = Invoke-E2E 'install.ps1' ($install + '-NoAutoSync')
    Assert-E2E ($legacyProcess.WaitForExit(3000)) 'Installer left the matching standalone legacy watcher alive on a clean archive.'
    Write-Host 'PASS retirement of a live custom-root legacy watcher on a clean archive.'

    $log = Join-Path $state 'watch.log'
    $starts = @(Select-String -LiteralPath $log -Pattern 'Watcher started\.').Count
    $null = Invoke-E2E 'install.ps1' $install
    Wait-E2E { (Get-DioTask $taskName).State -eq 'Running' -and
        @(Select-String -LiteralPath $log -Pattern 'Watcher started\.').Count -gt $starts } 'The hidden scheduled watcher did not start.'
    $starts++
    $fullManifest = (Get-FileHash -LiteralPath $manifestPath).Hash
    $null = Invoke-E2E 'install.ps1' $install
    Wait-E2E { (Get-DioTask $taskName).State -eq 'Running' -and
        @(Select-String -LiteralPath $log -Pattern 'Watcher started\.').Count -gt $starts } 'The hidden watcher did not restart after reinstall.'
    Assert-E2E ((Get-FileHash -LiteralPath $manifestPath).Hash -eq $fullManifest) 'Reinstall with auto-sync rebuilt an identical frontend.'
    $task = Get-DioTask $taskName
    Assert-E2E ($task.Settings.Hidden -and $task.Actions.Arguments.StartsWith('--headless powershell.exe ') -and
        $task.Actions.Arguments.Contains('-WindowStyle Hidden') -and
        (Get-DioArgument $task.Actions.Arguments 'DesktopSettingsPath') -ceq $settingsPath -and $task.Triggers.Count -eq 2 -and
        @($task.Triggers | Where-Object { $_.Repetition.Interval -eq 'PT10M' }).Count -eq 1) 'Task definition lacks the hidden launch or watchdog trigger.'
    Write-Host 'PASS hidden scheduled task, watchdog trigger, and double install with auto-sync.'

    $third = New-TestAsar 'Third release'
    Wait-E2E { (Get-TestManifest).sourceSha256 -eq $third } 'The running watcher did not promote the updated ASAR.'
    $overlay = (Get-TestManifest).overlayHash
    Add-Content -LiteralPath $runtimeCss -Value '/* E2E runtime change */' -Encoding ASCII
    Wait-E2E { (Get-TestManifest).overlayHash -ne $overlay } 'The running watcher ignored a runtime change.'
    $settingsHash = (Get-FileHash -LiteralPath $settingsPath).Hash
    $report = Invoke-E2E 'doctor.ps1' ($install + '-Json') | ConvertFrom-Json
    Assert-E2E ($report.ok -and ($report.checks | Where-Object name -eq 'Desktop activation').status -eq 'ok') 'Doctor did not report healthy and active.'
    Assert-E2E ((Get-FileHash -LiteralPath $settingsPath).Hash -eq $settingsHash) 'Doctor changed the synthetic desktop settings.'
    Assert-E2E ((Get-FileHash -LiteralPath $archivePath).Hash -eq $third) 'The scheduled watcher changed the synthetic archive.'
    Write-Host 'PASS scheduled archive and runtime updates, doctor health, and read-only activation check.'

    foreach ($name in @('frontend', 'previous')) {
        $unowned = Join-Path $root "Unowned $name"
        $folder = Join-Path $unowned $name
        New-Item -ItemType Directory -Path $folder -Force | Out-Null
        [IO.File]::WriteAllText((Join-Path $folder 'notes.txt'), 'keep')
        $null = Invoke-E2E 'uninstall.ps1' @('-StateRoot', $unowned, '-TaskName', "$taskName-Unowned", '-Purge') 1
        Assert-E2E ([IO.File]::ReadAllText((Join-Path $folder 'notes.txt')) -eq 'keep') "Uninstall removed the unowned $name."
    }
    $notes = Join-Path $state 'stage-notes'
    $stale = Join-Path $state '.t3dio-stage-999-abandoned'
    New-Item -ItemType Directory -Path $notes, $stale | Out-Null
    [IO.File]::WriteAllText((Join-Path $notes 'notes.txt'), 'keep')
    Copy-Item -LiteralPath (Join-Path $state 'frontend\.t3dio-owner.json') -Destination $stale
    $uninstall = @('-StateRoot', $state)
    $fileLock = Join-Path $state 'build.lock'
    $claim = [IO.File]::Open($fileLock, 'CreateNew', 'Write', 'None')
    try {
        $bytes = [Text.Encoding]::ASCII.GetBytes((@{ product = 't3code-dio'; pid = $PID } | ConvertTo-Json -Compress))
        $claim.Write($bytes, 0, $bytes.Length)
    } finally { $claim.Dispose() }
    $uninstallArgs = @('-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $repo 'windows\uninstall.ps1')) + $uninstall
    $uninstallProcess = Start-Process -FilePath $windowsPowerShell -ArgumentList (Join-DioArguments $uninstallArgs) -WindowStyle Hidden -PassThru
    try {
        Wait-E2E {
            $child = Get-CimInstance Win32_Process -Filter "ParentProcessId = $($uninstallProcess.Id)" |
                Where-Object { $_.CommandLine -like '*build-frontend.mjs*uninstall*' } | Select-Object -First 1
            $child -and (Get-ChildItem -LiteralPath $state -Filter ".build-owner-$($child.ProcessId)-*")
        } 'Uninstall did not wait for the manual builder writer lock.'
        Assert-E2E ((Test-Path -LiteralPath $manifestPath) -and (Get-DioTask $taskName) -and
            (Get-FileHash -LiteralPath $settingsPath).Hash -eq $settingsHash) 'Uninstall changed the installation while another writer held the lock.'
    } finally { [IO.File]::Delete($fileLock) }
    Assert-E2E ($uninstallProcess.WaitForExit(30000) -and $uninstallProcess.ExitCode -eq 0) 'Uninstall did not resume after the writer released its lock.'
    $settings = Get-Content -LiteralPath $settingsPath -Raw | ConvertFrom-Json
    $desktopBackups = @(Get-ChildItem -LiteralPath (Join-Path $state 'desktop-settings-backup') -Filter 'desktop-settings-*.bak.json')
    Assert-E2E ($settings.PSObject.Properties.Name -notcontains 'customFrontend' -and $desktopBackups.Count -eq 1 -and
        (Get-FileHash -LiteralPath $desktopBackups[0].FullName).Hash -eq $settingsHash) 'Uninstall did not clear the selected frontend and back up the original settings.'
    Assert-E2E (!(Get-DioTask $taskName) -and !(Test-Path -LiteralPath (Join-Path $state 'frontend')) -and
        !(Test-Path -LiteralPath (Join-Path $state 'previous')) -and !(Test-Path -LiteralPath $stale) -and
        (Test-Path -LiteralPath (Join-Path $state 'legacy-backup')) -and (Test-Path -LiteralPath $log)) 'Uninstall did not remove the build while preserving logs and backups.'
    $leftover = Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe' OR Name = 'pwsh.exe'" |
        Where-Object { $_.CommandLine -and $_.CommandLine.Contains((Join-Path $repo 'windows\watch.ps1')) }
    Assert-E2E (!$leftover) 'Uninstall left the scheduled PowerShell watcher running.'
    $null = Invoke-E2E 'uninstall.ps1' ($uninstall + '-Purge')
    Assert-E2E ([IO.File]::ReadAllText((Join-Path $notes 'notes.txt')) -eq 'keep') 'Purge removed the unrelated stage-notes directory.'
    Move-Item -LiteralPath $notes -Destination (Join-Path $root 'preserved notes')
    $null = Invoke-E2E 'uninstall.ps1' ($uninstall + @('-Purge', '-TaskName', $taskName)) 1
    Assert-E2E ((Test-Path -LiteralPath $state -PathType Container) -and
        @(Get-ChildItem -LiteralPath $state -Force).Count -eq 0 -and
        !(Get-DioTask $taskName)) 'Purge changed the empty unowned state root or left a scheduled task.'
    Assert-E2E ((Get-FileHash -LiteralPath $archivePath).Hash -eq $third -and
        (Test-Path -LiteralPath $legacyState)) 'Purge changed the synthetic archive or original legacy state.'
    Write-Host 'PASS uninstall with saved task name, manual writer contention, unowned data preservation, and purge.'
    $completed = $true
} finally {
    try {
        foreach ($process in @($desktopProcess, $legacyProcess, $uninstallProcess)) {
            if ($process) {
                if (!$process.HasExited) { $process.Kill(); $process.WaitForExit() }
                $process.Dispose()
            }
        }
        if (Get-DioTask $taskName) { Stop-DioTask $taskName $state -Remove }
    } finally {
        try {
            if (Get-DioTask $legacyTaskName) {
                Stop-ScheduledTask -TaskPath '\' -TaskName $legacyTaskName -ErrorAction SilentlyContinue
                Unregister-ScheduledTask -TaskPath '\' -TaskName $legacyTaskName -Confirm:$false
            }
        } finally {
            $env:LOCALAPPDATA = $originalLocal
            $env:USERPROFILE = $originalProfile
            $env:T3CODE_HOME = $originalT3Home
            $env:TEMP = $originalTemp
            $env:TMP = $originalTmp
            $env:PSModuleAnalysisCachePath = $originalCache
            $target = [IO.Path]::GetFullPath($root)
            if ($completed -and $target.StartsWith($base + '\', [StringComparison]::OrdinalIgnoreCase) -and [IO.Directory]::Exists($target)) {
                $junction = Get-Item -LiteralPath $settingsDir -Force
                if ($junction.LinkType -ne 'Junction') { throw 'Refusing to clean up a replaced profile junction.' }
                [IO.Directory]::Delete($junction.FullName)
                [IO.Directory]::Delete($target, $true)
            } elseif ([IO.Directory]::Exists($target)) {
                Write-Host "Test files kept at '$target'."
            }
        }
    }
}
