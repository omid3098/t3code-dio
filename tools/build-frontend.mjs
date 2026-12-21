import fs from "node:fs"
import path from "node:path"
import os from "node:os"
import { execFileSync } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath, pathToFileURL } from "node:url"
import { isDeepStrictEqual, parseArgs } from "node:util"
import { archiveHash, readClient, validateIndex, withArchive } from "./asar-extract.mjs"
import FocusCore from "../runtime/focus/core.js"

const ROOT = fileURLToPath(new URL("../", import.meta.url))
const MANIFEST = ".t3dio-build.json"
const START = "<!-- t3code-dio:start -->"
const END = "<!-- t3code-dio:end -->"
const DEFAULTS = { typography: true, focus: true }
const PRODUCT = "t3code-dio"
const OWNER = ".t3dio-owner.json"
const STAGE = ".t3dio-stage-"
const CLAIM = /^\.build-owner-(\d+)-[0-9a-f-]{36}$/
const LOCK = /^build\.lock(?:\.reap)*$/
const LOG_HEADER = "[t3code-dio]"
const SETTINGS_BACKUP = "desktop-settings-backup"

function stat(file) {
  return fs.lstatSync(file, { throwIfNoEntry: false })
}

function jsonFile(file, info = stat(file)) {
  if (!info) return null
  if (!info.isFile()) throw new Error(`Expected a real JSON file: ${file}`)
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""))
}

function ownedJson(file) {
  const info = stat(file)
  if (!info) return null
  if (info.isFile()) {
    try {
      const data = jsonFile(file, info)
      if (data?.product === PRODUCT) return data
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
    }
  }
  throw new Error(`Refusing to modify unowned path: ${file}`)
}

function configFor(stateDir, resetModules = false) {
  const file = path.join(stateDir, "config.json")
  const config = ownedJson(file)
  if (!config) return { ...DEFAULTS }
  const { typography, focus } = resetModules ? DEFAULTS : config
  if (typeof typography !== "boolean" || typeof focus !== "boolean") {
    throw new Error("config.json must contain boolean typography and focus settings")
  }
  const settings = { typography, focus }
  if (config.sidebarLinks !== undefined) settings.sidebarLinks = FocusCore.normalizeSidebarLinks(config.sidebarLinks)
  return settings
}

function locations(options) {
  const stateDir = path.resolve(options.stateDir)
  const t3Exe = options.t3Exe ? path.resolve(options.t3Exe) : null
  const asar = options.asar ? path.resolve(options.asar) : t3Exe && path.join(path.dirname(t3Exe), "resources", "server.asar")
  return { stateDir, frontendDir: path.join(stateDir, "frontend"), previous: path.join(stateDir, "previous"), asar, t3Exe }
}

function physicalPath(dir) {
  if (stat(dir)) return fs.realpathSync.native(dir)
  const parent = path.dirname(dir)
  if (parent === dir) throw new Error(`Directory root is unavailable: ${dir}`)
  return path.join(physicalPath(parent), path.basename(dir))
}

function protectInstallation({ stateDir, asar }) {
  const protectedDirs = []
  if (process.env.LOCALAPPDATA) protectedDirs.push(path.join(process.env.LOCALAPPDATA, "Programs", "t3code"))
  if (asar && path.basename(path.dirname(asar)).toLowerCase() === "resources") {
    protectedDirs.push(path.dirname(path.dirname(asar)))
  }
  const target = physicalPath(stateDir)
  for (const dir of protectedDirs) {
    const relative = path.relative(physicalPath(dir), target)
    if (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep)) {
      throw new Error("Choose a state directory outside the T3 Code installation")
    }
  }
}

function processAlive(pid) {
  try { process.kill(pid, 0); return true } catch (error) {
    if (error.code === "ESRCH") return false
    if (error.code === "EPERM") return true
    throw error
  }
}

function lockOwner(lock) {
  try {
    const data = ownedJson(lock)
    if (!data) return null
    if (!Number.isSafeInteger(data.pid) || data.pid <= 0) throw new Error(`Invalid owner in ${lock}`)
    return data.pid
  } catch (error) {
    if (error.code === "ENOENT") return null
    throw error
  }
}

async function withWriter(stateDir, operation, lockName = "build.lock") {
  const claim = path.join(stateDir, `.build-owner-${process.pid}-${randomUUID()}`)
  for (;;) {
    fs.mkdirSync(stateDir, { recursive: true })
    try {
      if (!fs.lstatSync(stateDir).isDirectory()) throw new Error("State directory must be a real directory")
      fs.writeFileSync(claim, JSON.stringify({ product: PRODUCT, pid: process.pid }), { flag: "wx" })
      break
    } catch (error) {
      if (error.code !== "ENOENT") throw error // A finishing purge can remove the empty root.
    }
  }
  const deadline = Date.now() + 120_000
  async function locked(lock, run) {
    let delay = 20
    for (;;) {
      try {
        // A hard link publishes a fully written PID in one exclusive operation, even on a crash.
        fs.linkSync(claim, lock)
        break
      } catch (error) {
        if (error.code !== "EEXIST") throw error
      }
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${lock}`)
      const owner = lockOwner(lock)
      if (owner !== null && !processAlive(owner)) {
        // Serialize stale-lock removers, then recheck: a waiter may already own the new lock.
        await locked(lock + ".reap", () => {
          if (lockOwner(lock) === owner && !processAlive(owner)) fs.unlinkSync(lock)
        })
      } else {
        await sleep(delay)
        delay = Math.min(delay * 2, 250)
      }
    }
    try { return await run() } finally { fs.unlinkSync(lock) }
  }
  try {
    return await locked(path.join(stateDir, lockName), operation)
  } finally {
    fs.unlinkSync(claim)
  }
}

async function rename(from, to) {
  for (let attempt = 0;; attempt++) {
    try { fs.renameSync(from, to); return } catch (error) {
      if (attempt === 5 || !["EPERM", "EBUSY", "EACCES"].includes(error.code)) throw error
      await sleep(20 * 2 ** attempt)
    }
  }
}

function stagePath(stateDir) {
  return path.join(stateDir, `${STAGE}${process.pid}-${randomUUID()}`)
}

function stampOwner(dir) {
  fs.writeFileSync(path.join(dir, OWNER), JSON.stringify({ product: PRODUCT }) + "\n", { flag: "wx" })
}

function isOwned(dir) {
  if (!stat(dir)?.isDirectory() || !realAsset(dir, OWNER)) return false
  try { return jsonFile(path.join(dir, OWNER))?.product === PRODUCT } catch (error) {
    if (error instanceof SyntaxError) return false
    throw error
  }
}

function requireOwner(dir) {
  if (stat(dir) && !isOwned(dir)) throw new Error(`Refusing to modify unowned path: ${dir}`)
}

function removeOwned(dir) {
  if (!stat(dir)) return
  requireOwner(dir)
  // Keep the marker until the contents are gone so a locked file cannot strand an unowned partial tree.
  for (const name of fs.readdirSync(dir)) {
    if (name !== OWNER) fs.rmSync(path.join(dir, name), { recursive: true, force: true, maxRetries: 4, retryDelay: 40 })
  }
  fs.unlinkSync(path.join(dir, OWNER))
  try { fs.rmdirSync(dir) } catch (error) {
    stampOwner(dir)
    throw error
  }
}

function requireOutputOwners({ frontendDir, previous }) {
  requireOwner(frontendDir)
  requireOwner(previous)
}

function requireBuildOwners(dirs) {
  requireOutputOwners(dirs)
  for (const name of ["config.json", "install.json"]) ownedJson(path.join(dirs.stateDir, name))
}

function stateEntryName(name) {
  return process.platform === "win32" ? name.toLowerCase() : name
}

function cleanStagesAndClaims(stateDir) {
  for (const name of fs.readdirSync(stateDir)) {
    const dir = path.join(stateDir, name)
    const kind = stateEntryName(name)
    if (kind.startsWith(STAGE) && isOwned(dir)) removeOwned(dir)
    const abandoned = CLAIM.exec(kind)
    if (abandoned && !processAlive(Number(abandoned[1]))) {
      if (lockOwner(dir) === Number(abandoned[1])) fs.rmSync(dir, { force: true })
    }
  }
}

function requireLogOwner(file) {
  if (stat(file)?.isFile()) {
    const fd = fs.openSync(file, "r")
    try {
      const header = Buffer.alloc(Buffer.byteLength(LOG_HEADER) + 5)
      const count = fs.readSync(fd, header)
      if (header.toString("utf8", 0, count).replace(/^\uFEFF/, "").split(/\r?\n/, 1)[0] === LOG_HEADER) return
    } finally { fs.closeSync(fd) }
  }
  throw new Error(`Refusing to modify unowned path: ${file}`)
}

function purgeTargets(stateDir) {
  let owned = false
  const files = []
  for (const name of fs.readdirSync(stateDir)) {
    const file = path.join(stateDir, name)
    const kind = stateEntryName(name)
    if (LOCK.test(kind) || CLAIM.test(kind)) {
      lockOwner(file)
      continue // Transient writer files prove no installed ownership.
    }
    if (["frontend", "previous", "legacy-backup", SETTINGS_BACKUP].includes(kind) || kind.startsWith(STAGE)) {
      requireOwner(file)
      if (kind === "legacy-backup") ownedJson(path.join(file, "state.json"))
    } else if (["config.json", "install.json"].includes(kind)) {
      ownedJson(file)
      files.push(file)
    } else if (kind === "watch.log" || kind === "watch.log.1") {
      requireLogOwner(file)
      files.push(file)
    } else {
      continue
    }
    owned = true
  }
  if (!owned) throw new Error(`Refusing to purge state without Dio ownership: ${stateDir}`)
  return files
}

function realAsset(root, asset) {
  let file = root
  const parts = asset.split("/")
  for (const [i, part] of parts.entries()) {
    file = path.join(file, part)
    const info = stat(file)
    if (!(i === parts.length - 1 ? info?.isFile() : info?.isDirectory())) return false
  }
  return true
}

function indexStatus(dir) {
  const exists = Boolean(stat(dir)?.isDirectory() && realAsset(dir, "index.html"))
  if (!exists) return { indexExists: false, indexValid: false }
  try {
    validateIndex(fs.readFileSync(path.join(dir, "index.html"), "utf8"), asset => realAsset(dir, asset))
    return { indexExists: true, indexValid: true }
  } catch (error) {
    return { indexExists: true, indexValid: false, error: error.message }
  }
}

async function restore({ stateDir, frontendDir, previous }) {
  if (indexStatus(frontendDir).indexValid || !indexStatus(previous).indexValid) return false
  const invalid = stat(frontendDir) ? stagePath(stateDir) : null
  if (invalid) await rename(frontendDir, invalid)
  try { await rename(previous, frontendDir) } catch (error) {
    if (invalid) await rename(invalid, frontendDir)
    throw error
  }
  if (invalid) removeOwned(invalid)
  return true
}

export async function recover(options) {
  const dirs = locations(options)
  protectInstallation(dirs)
  if (!stat(dirs.stateDir)) return { ok: true, recovered: false, frontendDir: dirs.frontendDir }
  requireBuildOwners(dirs)
  return withWriter(dirs.stateDir, async () => {
    requireBuildOwners(dirs)
    cleanStagesAndClaims(dirs.stateDir)
    const recovered = await restore(dirs)
    return { ok: true, recovered, frontendDir: dirs.frontendDir }
  })
}

function overlay(repoRoot, modules, sidebarLinks) {
  const version = jsonFile(path.join(repoRoot, "package.json"))?.version
  if (typeof version !== "string" || !version) throw new Error("Missing overlay package version")
  const names = ["LICENSE", "fonts/OFL.txt", "fonts/Vazirmatn.woff2", "fonts/vazirmatn.css"]
  if (modules.typography) names.push("typography/typography.css", "typography/typography.js")
  const linksData = sidebarLinks?.length ? encodeURIComponent(JSON.stringify(sidebarLinks)) : ""
  if (modules.focus || linksData) names.push("focus/focus.css", "focus/core.js")
  if (modules.focus) names.push("focus/sidebar.css", "focus/sidebar-state.js", "focus/timeline-key.js", "focus/sidebar.js")
  if (modules.focus || linksData) names.push("focus/focus.js")
  const runtime = path.join(repoRoot, "runtime")
  const hash = createHash("sha256")
  const files = names.map(name => {
    const root = name === "LICENSE" ? repoRoot : runtime
    if (!realAsset(root, name)) throw new Error(`Missing real overlay file: ${name}`)
    const bytes = fs.readFileSync(path.join(root, name))
    hash.update(JSON.stringify([name, bytes.length]) + "\n").update(bytes)
    return { name, bytes }
  })
  if (linksData) hash.update("sidebarLinks:" + linksData)
  return { version, files, modules, linksData, hash: hash.digest("hex") }
}

function applyOverlay(stage, payload) {
  const root = path.join(stage, "t3dio")
  fs.mkdirSync(root)
  const links = [], scripts = []
  for (const { name, bytes } of payload.files) {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, bytes, { flag: "wx" })
    if (name.endsWith(".css")) links.push(`<link rel="stylesheet" href="/t3dio/${name}">`)
    if (name.endsWith(".js")) {
      let attributes = ""
      if (!payload.modules.focus && name === "typography/typography.js") attributes = ' data-t3dio-typography-only="true"'
      if (payload.linksData && name === "focus/focus.js") {
        attributes = ` data-t3dio-sidebar-links="${payload.linksData}"`
        if (!payload.modules.focus) attributes += ' data-t3dio-sidebar-only="true"'
      }
      scripts.push(`<script defer src="/t3dio/${name}"${attributes}></script>`)
    }
  }
  const file = path.join(stage, "index.html")
  const original = fs.readFileSync(file, "utf8")
  if (original.includes(START) || original.includes(END)) throw new Error("Archive already contains a t3code-dio overlay")
  const hasFile = asset => realAsset(stage, asset)
  const head = validateIndex(original, hasFile)
  const html = original.slice(0, head) + [START, ...links, ...scripts, END, ""].join("\n") + original.slice(head)
  validateIndex(html, hasFile)
  fs.writeFileSync(file, html)
}

async function promote({ frontendDir, previous }, stage) {
  const hadFrontend = Boolean(stat(frontendDir))
  const older = path.join(stage, "older")
  if (stat(previous)) await rename(previous, older)
  try {
    if (hadFrontend) await rename(frontendDir, previous)
    try { await rename(path.join(stage, "client"), frontendDir) } catch (error) {
      if (hadFrontend) {
        await rename(previous, frontendDir)
        error.previousRestored = true
      }
      throw error
    }
  } catch (error) {
    if (stat(older) && !stat(previous)) await rename(older, previous)
    throw error
  }
}

function matches(manifest, current) {
  return manifest?.schemaVersion === 1 && manifest.sourceSha256 === current.sourceSha256
    && manifest.sourceSize === current.sourceSize && manifest.overlayHash === current.overlayHash
    && manifest.overlayVersion === current.overlayVersion && manifest.t3Exe === current.t3Exe
    && manifest.modules?.typography === current.modules.typography && manifest.modules?.focus === current.modules.focus
}

function manifestAt(dir) {
  if (!stat(dir)?.isDirectory()) return null
  try { return jsonFile(path.join(dir, MANIFEST)) } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
}

function pathKey(file) {
  return stateEntryName(path.resolve(file))
}

function sameDirectory(left, right) {
  if (!left || !right || !path.isAbsolute(left) || !path.isAbsolute(right)) return false
  if (pathKey(left) === pathKey(right)) return true
  try { return pathKey(physicalPath(left)) === pathKey(physicalPath(right)) } catch (error) {
    if (["ENOENT", "ENOTDIR", "EINVAL", "ERR_INVALID_ARG_VALUE"].includes(error.code)) return false
    throw error
  }
}

function desktopPaths(options, stateDir) {
  const install = ownedJson(path.join(stateDir, "install.json"))
  const defaultHome = path.join(os.homedir(), ".t3")
  const explicitHome = options.t3Home?.trim()
  const t3Home = path.resolve(explicitHome || process.env.T3CODE_HOME?.trim() || defaultHome)
  const useSaved = !explicitHome || sameDirectory(t3Home, install?.t3Home || defaultHome)
  const desktopSettingsPath = path.resolve(options.desktopSettings ||
    (useSaved && install?.desktopSettingsPath) || path.join(t3Home, "userdata", "desktop-settings.json"))
  return { install, desktopSettingsPath, t3Home }
}

function desktopSettingsFile(settingsPath) {
  return path.join(physicalPath(path.dirname(settingsPath)), path.basename(settingsPath))
}

function parseDesktopSettings(bytes) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  // Match complete strings first so comment markers and commas inside them stay literal.
  const uncommented = text.replace(/"(?:\\[\s\S]|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g,
    token => token.startsWith('"') ? token : " ")
  return JSON.parse(uncommented.replace(/"(?:\\[\s\S]|[^"\\])*"|,(?=\s*[}\]])/g, (token, index) => {
    if (token !== ",") return token
    let previous = index - 1
    while (/\s/.test(uncommented[previous] ?? "")) previous--
    return previous < 0 || "[{,:".includes(uncommented[previous]) ? token : ""
  }))
}

function readDesktopSettings(file) {
  const info = stat(file)
  if (!info) return { document: {}, bytes: null, lastWriteTimeUtc: null }
  if (!info.isFile()) throw new Error(`Desktop settings must be a regular file at '${file}'.`)
  if (process.platform === "win32") {
    const reparse = desktopPowerShell(["-Command",
      "$ErrorActionPreference = 'Stop'; [bool]([IO.File]::GetAttributes($env:T3DIO_SETTINGS_FILE) -band [IO.FileAttributes]::ReparsePoint)"],
      { ...process.env, T3DIO_SETTINGS_FILE: file })
    if (reparse.trim() !== "False") throw new Error(`Desktop settings must be a regular file without a reparse point at '${file}'.`)
  }
  const bytes = fs.readFileSync(file)
  try {
    const document = parseDesktopSettings(bytes)
    if (!document || typeof document !== "object" || Array.isArray(document)) throw new Error()
    return { document, bytes, lastWriteTimeUtc: info.mtime.toISOString() }
  } catch {
    throw new Error(`Desktop settings are not a valid JSON object at '${file}'.`)
  }
}

function desktopSelection(selection, frontendDir, recordedDir) {
  if (selection == null) return { selected: false, other: null }
  if (typeof selection === "object" && !Array.isArray(selection) && typeof selection.directory === "string" &&
      [frontendDir, recordedDir].some(dir => sameDirectory(selection.directory, dir))) {
    return { selected: true, other: null }
  }
  return { selected: false, other: typeof selection.directory === "string" ? selection.directory : JSON.stringify(selection) }
}

function assertRecordedProfile(file, install, frontendDir) {
  if (!install?.desktopSettingsPath) return
  const recorded = desktopSettingsFile(install.desktopSettingsPath)
  if (pathKey(recorded) === pathKey(file)) return
  const { document } = readDesktopSettings(recorded)
  if (desktopSelection(document.customFrontend, frontendDir, install.frontendDir).selected) {
    throw new Error(`Dio is still selected in '${install.desktopSettingsPath}'. Quit T3 Code and run uninstall.ps1 with that settings path first.`)
  }
}

function saveDesktopBackup(stateDir, bytes) {
  const backupDir = path.join(stateDir, SETTINGS_BACKUP)
  requireOwner(backupDir)
  if (!stat(backupDir)) {
    fs.mkdirSync(backupDir)
    stampOwner(backupDir)
  }
  const date = new Date().toISOString().replaceAll(":", "-")
  fs.writeFileSync(path.join(backupDir, `desktop-settings-${date}-${randomUUID()}.bak.json`), bytes, { flag: "wx" })
}

function desktopPowerShell(args, env = process.env) {
  const powershell = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
  try {
    return execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", ...args],
      { env, windowsHide: true, encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "pipe"] })
  } catch (error) {
    throw new Error(error.stderr?.trim() || error.message, { cause: error })
  }
}

function writeDesktopSettings(file, document, original, beforeCommit) {
  const temp = file + ".tmp-" + randomUUID()
  const fd = fs.openSync(temp, "wx")
  try {
    try {
      fs.writeFileSync(fd, JSON.stringify(document, null, 2) + "\n")
      fs.fsyncSync(fd)
    } finally { fs.closeSync(fd) }
    const recheck = () => {
      beforeCommit()
      if (!isDeepStrictEqual(readDesktopSettings(file).bytes, original)) {
        throw new Error("Desktop settings changed during the update. Try again.")
      }
    }
    recheck()
    if (!original) {
      fs.linkSync(temp, file) // Publish exclusively if another program creates the settings first.
    } else {
      try { fs.renameSync(temp, file) } catch (error) {
        if (process.platform !== "win32" || !["EPERM", "EBUSY", "EACCES"].includes(error.code)) throw error
        recheck()
        desktopPowerShell(["-Command",
          "[IO.File]::Replace($env:T3DIO_REPLACE_SOURCE, $env:T3DIO_REPLACE_TARGET, [NullString]::Value)"],
          { ...process.env, T3DIO_REPLACE_SOURCE: temp, T3DIO_REPLACE_TARGET: file })
      }
    }
    if (!isDeepStrictEqual(readDesktopSettings(file).document, document)) {
      throw new Error(`Could not verify the saved desktop settings at '${file}'.`)
    }
  } finally { fs.rmSync(temp, { force: true }) }
}

async function desktopConfig(options) {
  const { action } = options
  if (!["activate", "deactivate", "status"].includes(action)) throw new Error("Specify --action activate, deactivate or status")
  const dirs = locations({ stateDir: options.stateDir })
  const { stateDir, frontendDir } = dirs
  protectInstallation(dirs)
  const { install, desktopSettingsPath, t3Home } = desktopPaths(options, stateDir)
  const result = { ok: true, changed: false, desktopSettingsPath, t3Home }
  if (options.resolveOnly && !options.checkRecordedProfile) return result
  const file = desktopSettingsFile(desktopSettingsPath)
  if (options.checkRecordedProfile) assertRecordedProfile(file, install, frontendDir)
  if (options.resolveOnly) return result

  function update() {
    const { install } = desktopPaths(options, stateDir)
    if (action === "activate") assertRecordedProfile(file, install, frontendDir)
    const { document, bytes, lastWriteTimeUtc } = readDesktopSettings(file)
    const { selected, other } = desktopSelection(document.customFrontend, frontendDir, install?.frontendDir)
    const canonicalDir = stat(frontendDir)?.isDirectory() ? fs.realpathSync.native(frontendDir) : null
    const active = selected && canonicalDir && document.customFrontend.directory === canonicalDir
    if (action === "status") {
      const manifest = selected && manifestAt(frontendDir)
      const frontendValid = Boolean(selected && isOwned(frontendDir) && indexStatus(frontendDir).indexValid &&
        manifest?.product === PRODUCT && manifest.schemaVersion === 1)
      return { ...result, status: active ? "already-active" : other !== null ? "foreign" : "inactive",
        selected, other, frontendValid, lastWriteTimeUtc }
    }
    if (other !== null) {
      if (action === "deactivate") return { ...result, status: "foreign-preserved", other }
      throw new Error(`Another custom frontend is configured (${other}). To use Dio instead, quit T3 Code, remove the customFrontend entry from '${desktopSettingsPath}', then run install.ps1 again.`)
    }
    if (action === "deactivate") {
      if (!selected) return { ...result, status: "already-inactive" }
      delete document.customFrontend
    } else {
      const manifest = manifestAt(frontendDir)
      if (!canonicalDir || !isOwned(frontendDir) || !indexStatus(frontendDir).indexValid ||
          manifest?.product !== PRODUCT || manifest.schemaVersion !== 1) {
        throw new Error(`Dio's frontend is missing or invalid at '${frontendDir}'.`)
      }
      if (fs.realpathSync(canonicalDir) !== canonicalDir) {
        throw new Error(`T3 Code cannot use the exact frontend path '${canonicalDir}'.`)
      }
      if (active) return { ...result, status: "already-active" }
      document.customFrontend = { ...document.customFrontend, directory: canonicalDir }
    }
    if (bytes) saveDesktopBackup(stateDir, bytes)
    writeDesktopSettings(file, document, bytes, () => {
      if (options.requireDesktopClosed && process.platform === "win32") {
        const args = ["-File", path.join(ROOT, "windows", "watch.ps1"), "-CheckDesktopClosed", action]
        if (options.t3Exe) args.push("-T3Exe", options.t3Exe)
        if (action === "deactivate" && install?.t3Exe) args.push("-RecordedDesktopExe", install.t3Exe)
        if (process.env.ELECTRON_RUN_AS_NODE === "1") {
          args.push("-DesktopHelperPid", String(process.pid), "-DesktopHelperExe", process.execPath)
        }
        desktopPowerShell(args)
      }
    })
    return { ...result, changed: true, status: action === "activate" ? "activated" : "deactivated" }
  }

  if (action === "status") return update()
  if (action === "deactivate" && !stat(file)) return { ...result, status: "already-inactive" }
  return withWriter(stateDir, () => withWriter(path.dirname(file), update, `.${path.basename(file)}.t3dio.lock`))
}

async function writeConfig(file, bytes) {
  const tmp = file + ".tmp-" + randomUUID()
  try {
    fs.writeFileSync(tmp, bytes, { flag: "wx" })
    await rename(tmp, file)
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}

function currentFile(file, snapshot) {
  const current = fs.statSync(file, { throwIfNoEntry: false })
  return current && snapshot.dev === current.dev && snapshot.ino === current.ino
    && snapshot.mtimeMs === current.mtimeMs && snapshot.size === current.size
}

function sameSource(file, fingerprint) {
  try {
    // Reopen the current path: an updater can replace it while the extraction fd still reads the old inode.
    let after
    const matches = withArchive(file, source => {
      if (source.size !== fingerprint.sourceSize || archiveHash(source) !== fingerprint.sourceSha256) return false
      after = fs.fstatSync(source.fd)
      return after.size === source.size && after.mtimeMs === source.mtimeMs
    })
    return matches && currentFile(file, after)
  } catch (error) {
    if (error.code === "ENOENT" || /Unexpected EOF/.test(error.message)) return false
    throw error
  }
}

export async function build(options) {
  const dirs = locations(options)
  const { asar, stateDir, frontendDir, t3Exe } = dirs
  if (!asar) throw new Error("Specify --t3-exe or --asar")
  protectInstallation(dirs)
  const repoRoot = path.resolve(options.repoRoot ?? ROOT)
  requireBuildOwners(dirs)
  return withWriter(stateDir, async () => {
    requireBuildOwners(dirs)
    cleanStagesAndClaims(stateDir)
    await restore(dirs)
    const defaults = configFor(stateDir, options.persistConfig)
    const modules = { typography: options.typography ?? defaults.typography, focus: options.focus ?? defaults.focus }
    if (!modules.typography && !modules.focus) throw new Error("Enable at least one module")
    const payload = overlay(repoRoot, modules, defaults.sidebarLinks)
    for (let attempt = 1; attempt <= 3; attempt++) {
      let stage, manifest, skipped, deferred, after, failure, changedDuringRead = false
      try {
        try {
          withArchive(asar, source => {
            manifest = {
              product: PRODUCT, schemaVersion: 1, overlayVersion: payload.version, sourceSha256: archiveHash(source),
              sourceSize: source.size, overlayHash: payload.hash, t3Exe, modules, builtAt: new Date().toISOString(),
            }
            if (options.expectedSha256 && manifest.sourceSha256 !== options.expectedSha256.toLowerCase()) {
              throw new Error("The verified legacy backup changed before publication.")
            }
            const prior = manifestAt(frontendDir)
            const usable = prior && indexStatus(frontendDir).indexValid
            skipped = Boolean(!options.force && usable && matches(prior, manifest))
            deferred = options.deferRuntime && !options.force && !skipped && usable && prior.sourceSha256 === manifest.sourceSha256
            if (!skipped && !deferred) {
              const next = stagePath(stateDir)
              fs.mkdirSync(next)
              stampOwner(next)
              stage = next
              const client = path.join(stage, "client")
              readClient(source, client, modules)
              stampOwner(client)
              applyOverlay(client, payload)
              fs.writeFileSync(path.join(client, MANIFEST), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" })
            }
            after = fs.fstatSync(source.fd)
            changedDuringRead = after.size !== source.size || after.mtimeMs !== source.mtimeMs
          })
        } catch (error) {
          if (manifest && sameSource(asar, manifest)) throw error
          if (!manifest && error.code !== "ENOENT" && !/Unexpected EOF/.test(error.message)) throw error
          if (attempt === 3) throw error
          await sleep(100 * attempt)
          continue
        }
        const current = skipped || deferred ? currentFile(asar, after) : sameSource(asar, manifest)
        if (changedDuringRead || !current) {
          if (attempt === 3) throw new Error("T3 Code archive changed during three build attempts. Retry after the update.")
          await sleep(100 * attempt)
          continue
        }
        if (deferred) return { ok: true, changed: false, deferred: true, frontendDir }
        const configFile = path.join(stateDir, "config.json")
        let priorConfig
        if (options.persistConfig) {
          priorConfig = ownedJson(configFile) ? fs.readFileSync(configFile) : null
          const config = { product: PRODUCT, ...modules, sidebarLinks: defaults.sidebarLinks }
          await writeConfig(configFile, JSON.stringify(config, null, 2) + "\n")
        }
        try {
          if (!skipped) await promote(dirs, stage)
        } catch (error) {
          if (options.persistConfig) {
            if (priorConfig === null) fs.unlinkSync(configFile)
            else await writeConfig(configFile, priorConfig)
          }
          throw error
        }
        return {
          ok: true, changed: !skipped, skipped, frontendDir, sourceSha256: manifest.sourceSha256,
          overlayHash: payload.hash, modules, previousRestored: false,
        }
      } catch (error) {
        failure = error
        throw error
      } finally {
        if (stage) {
          try { removeOwned(stage) } catch (error) {
            if (!failure) throw error
            failure.message += ` Staging cleanup will retry after the lock is released: ${error.message}`
          }
        }
      }
    }
  })
}

async function uninstall(options) {
  const dirs = locations(options)
  protectInstallation(dirs)
  const { stateDir, frontendDir, previous } = dirs
  const root = stat(stateDir)
  if (!root) return { ok: true }
  if (!root.isDirectory()) throw new Error("State directory must be a real directory")
  requireOutputOwners(dirs)
  if (options.purge) purgeTargets(stateDir)
  await withWriter(stateDir, () => {
    requireOutputOwners(dirs)
    const files = options.purge ? purgeTargets(stateDir) : []
    if (options.protectDesktopSettings) {
      const { desktopSettingsPath, install } = desktopPaths(options, stateDir)
      const file = desktopSettingsFile(desktopSettingsPath)
      assertRecordedProfile(file, install, frontendDir)
      const { document } = readDesktopSettings(file)
      if (desktopSelection(document.customFrontend, frontendDir, install?.frontendDir).selected) {
        throw new Error("Dio is still selected in T3 Code. Quit T3 Code and run uninstall.ps1 without -SkipDesktopConfig.")
      }
    }
    if (options.check) return
    cleanStagesAndClaims(stateDir)
    removeOwned(frontendDir)
    removeOwned(previous)
    if (options.purge) {
      removeOwned(path.join(stateDir, "legacy-backup"))
      removeOwned(path.join(stateDir, SETTINGS_BACKUP))
      for (const file of files) fs.rmSync(file, { force: true })
    }
  })
  if (options.purge && !options.check) {
    // Only an empty root can disappear. A new writer may already have claimed it.
    try { fs.rmdirSync(stateDir) } catch (error) {
      if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code)) throw error
    }
  }
  return { ok: true }
}

export function inspect(options) {
  const { asar, frontendDir, previous, stateDir } = locations(options)
  if (!asar) throw new Error("Specify --t3-exe or --asar")
  const archive = {
    exists: Boolean(stat(asar)), clean: false, legacyPatched: null, sourceSha256: null,
    missingTypographyContracts: null, missingFocusContracts: null,
  }
  if (archive.exists) {
    try {
      withArchive(asar, source => {
        archive.sourceSha256 = archiveHash(source)
        Object.assign(archive, readClient(source))
        archive.clean = !archive.legacyPatched
      })
    } catch (error) {
      archive.error = error.message
      archive.legacyPatched = error.legacyPatched ?? null
    }
  }
  const inspected = { ok: !archive.error, ...(archive.error && { error: archive.error }), archive }
  if (options.archiveOnly) return inspected
  const index = indexStatus(frontendDir)
  const manifest = manifestAt(frontendDir)
  const frontend = { frontendDir, ...index, manifest, valid: isOwned(frontendDir) && index.indexValid && manifest?.schemaVersion === 1 }
  return {
    ...inspected, frontend, config: configFor(stateDir), previousExists: Boolean(stat(previous)?.isDirectory()),
  }
}

export async function main([command, ...args]) {
  const commands = { build, inspect, recover, uninstall, "desktop-config": desktopConfig }
  if (!Object.hasOwn(commands, command)) throw new Error("Expected build, inspect, recover, uninstall or desktop-config")
  const options = { "state-dir": { type: "string" } }
  if (command !== "recover") options["t3-exe"] = { type: "string" }
  if (!["recover", "desktop-config"].includes(command)) options.asar = { type: "string" }
  if (command === "build") Object.assign(options, {
    "repo-root": { type: "string" }, "no-focus": { type: "boolean" }, "no-typography": { type: "boolean" },
    force: { type: "boolean" }, "persist-config": { type: "boolean" },
    "expected-sha256": { type: "string" }, "defer-runtime": { type: "boolean" },
  })
  if (command === "uninstall") Object.assign(options, {
    purge: { type: "boolean" }, check: { type: "boolean" },
    "desktop-settings": { type: "string" }, "protect-desktop-settings": { type: "boolean" },
  })
  if (command === "inspect") options["archive-only"] = { type: "boolean" }
  if (command === "desktop-config") Object.assign(options, {
    action: { type: "string" }, "desktop-settings": { type: "string" }, "t3-home": { type: "string" },
    "resolve-only": { type: "boolean" }, "require-desktop-closed": { type: "boolean" },
    "check-recorded-profile": { type: "boolean" },
  })
  const { values } = parseArgs({ args, options })
  if (!values["state-dir"]) throw new Error("Specify --state-dir")
  return commands[command]({
    stateDir: values["state-dir"], t3Exe: values["t3-exe"], asar: values.asar, repoRoot: values["repo-root"],
    focus: values["no-focus"] ? false : undefined, typography: values["no-typography"] ? false : undefined,
    force: values.force, persistConfig: values["persist-config"], purge: values.purge, check: values.check,
    expectedSha256: values["expected-sha256"], deferRuntime: values["defer-runtime"], archiveOnly: values["archive-only"],
    action: values.action, desktopSettings: values["desktop-settings"], t3Home: values["t3-home"],
    resolveOnly: values["resolve-only"], requireDesktopClosed: values["require-desktop-closed"],
    checkRecordedProfile: values["check-recorded-profile"],
    protectDesktopSettings: values["protect-desktop-settings"],
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const result = await main(process.argv.slice(2))
    console.log(JSON.stringify(result))
    if (!result.ok) process.exitCode = 1
  } catch (error) {
    console.log(JSON.stringify({ ok: false, error: error.message, previousRestored: error.previousRestored === true }))
    process.exitCode = 1
  }
}
