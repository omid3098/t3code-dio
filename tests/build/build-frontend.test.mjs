import assert from "node:assert/strict"
import { execFile, spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { build, inspect, main, recover } from "../../tools/build-frontend.mjs"
import { archiveFixture, installedAsar, original, temp } from "./asar-extract.test.mjs"

const exec = promisify(execFile)
const cli = fileURLToPath(new URL("../../tools/build-frontend.mjs", import.meta.url))
const repo = path.resolve(path.dirname(cli), "..")
const files = [
  "fonts/Vazirmatn.woff2", "fonts/vazirmatn.css", "fonts/OFL.txt", "typography/typography.css", "typography/typography.js",
  "focus/focus.css", "focus/core.js", "focus/sidebar.css", "focus/sidebar-state.js",
  "focus/timeline-key.js", "focus/sidebar.js", "focus/focus.js",
]
const read = file => fs.readFileSync(file, "utf8")
const sha = bytes => createHash("sha256").update(bytes).digest("hex")

function setup(t) {
  const dir = temp(t)
  const repoRoot = path.join(dir, "overlay")
  const t3Exe = path.join(dir, "app", "T3 Code.exe")
  const asar = path.join(path.dirname(t3Exe), "resources", "server.asar")
  fs.mkdirSync(path.dirname(asar), { recursive: true })
  fs.writeFileSync(asar, archiveFixture())
  for (const name of files) {
    const file = path.join(repoRoot, "runtime", name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, Buffer.from("sample " + name))
  }
  fs.writeFileSync(path.join(repoRoot, "package.json"), '\uFEFF{"version":"2.1.0"}')
  fs.copyFileSync(path.join(repo, "LICENSE"), path.join(repoRoot, "LICENSE"))
  const stateDir = path.join(dir, "state")
  const frontend = path.join(stateDir, "frontend")
  const previous = path.join(stateDir, "previous")
  const options = { stateDir, repoRoot, t3Exe }
  const args = ["build", "--t3-exe", t3Exe, "--state-dir", stateDir, "--repo-root", repoRoot]
  return { dir, asar, options, args, frontend, previous, stateDir, repoRoot }
}

async function run(args) {
  const { stdout, stderr } = await exec(process.execPath, [cli, ...args], { windowsHide: true })
  assert.equal(stderr, "")
  assert.equal(stdout.trim().split(/\r?\n/).length, 1)
  return JSON.parse(stdout)
}

function desktopArgs(f, action, settings) {
  const args = ["desktop-config", "--action", action, "--state-dir", f.stateDir]
  return settings ? args.concat("--desktop-settings", settings) : args
}

test("desktop-config creates settings with the frontend's exact native casing and does not rewrite an active selection", async t => {
  const f = setup(t)
  await build(f.options)
  const settings = path.join(f.dir, "Profile", "userdata", "desktop-settings.json")
  const mixed = process.platform === "win32" ? { ...f, stateDir: path.join(f.dir, "sTaTe") } : f
  const expected = { customFrontend: { directory: fs.realpathSync.native(f.frontend) } }
  const install = await run(desktopArgs(mixed, "activate", settings))
  assert.equal(install.status, "activated")
  assert.equal(install.changed, true)
  assert.equal(read(settings), JSON.stringify(expected, null, 2) + "\n")
  assert.equal(JSON.parse(read(settings)).customFrontend.directory, fs.realpathSync(f.frontend))
  const after = fs.statSync(settings).mtimeMs
  const repeat = await run(desktopArgs(f, "activate", settings))
  assert.equal(repeat.status, "already-active")
  assert.equal(repeat.changed, false)
  assert.equal(fs.statSync(settings).mtimeMs, after)
  assert(!fs.existsSync(path.join(f.stateDir, "desktop-settings-backup")))
  const status = await run(desktopArgs(f, "status", settings))
  assert.equal(status.status, "already-active")
  assert.equal(status.frontendValid, true)
})

test("desktop-config recognizes Dio selections with extra fields and preserves them on activation", async t => {
  const f = setup(t)
  await build(f.options)
  const settings = path.join(f.dir, "desktop-settings.json")
  const directory = fs.realpathSync.native(f.frontend)
  const expected = { customFrontend: { directory, label: "custom" } }
  const original = JSON.stringify(expected)
  fs.writeFileSync(settings, original)
  const active = await run(desktopArgs(f, "activate", settings))
  assert.equal(active.status, "already-active")
  assert.equal(active.changed, false)
  assert.equal(read(settings), original)
  await assert.rejects(run(["uninstall", "--state-dir", f.stateDir, "--desktop-settings", settings,
    "--protect-desktop-settings"]), error => /Dio is still selected/.test(error.stdout))
  assert(fs.existsSync(f.frontend))

  const alias = path.dirname(directory) + path.sep + "." + path.sep + path.basename(directory)
  fs.writeFileSync(settings, JSON.stringify({ customFrontend: { directory: alias, label: "custom" } }))
  assert.equal((await run(desktopArgs(f, "activate", settings))).status, "activated")
  assert.deepEqual(JSON.parse(read(settings)), expected)
  assert.equal((await run(desktopArgs(f, "deactivate", settings))).status, "deactivated")
  assert.deepEqual(JSON.parse(read(settings)), {})
})

test("desktop-config preserves nested Unicode settings, backs up exact BOM bytes and omits the deactivated key", async t => {
  const f = setup(t)
  await build(f.options)
  const settings = path.join(f.dir, "desktop-settings.json")
  const prefs = { label: "فارسی and English", bounds: { x: -204, width: 900, fullScreen: false },
    extra: [null, true, { "کلید": ["سلام", 1.5, {}] }] }
  const original = "\uFEFF" + JSON.stringify({ ...prefs, customFrontend: null }) + "\r\n"
  fs.writeFileSync(settings, original)
  assert.equal((await run(desktopArgs(f, "activate", settings))).status, "activated")
  const active = read(settings)
  assert(!active.startsWith("\uFEFF"))
  assert.deepEqual(JSON.parse(active), { ...prefs, customFrontend: { directory: fs.realpathSync.native(f.frontend) } })
  const backups = path.join(f.stateDir, "desktop-settings-backup")
  assert.deepEqual(JSON.parse(read(path.join(backups, ".t3dio-owner.json"))), { product: "t3code-dio" })
  const backupFiles = () => fs.readdirSync(backups).filter(name => /^desktop-settings-.+\.bak\.json$/.test(name))
  assert.deepEqual(backupFiles().map(name => read(path.join(backups, name))), [original])
  assert.equal((await run(desktopArgs(f, "deactivate", settings))).status, "deactivated")
  assert.deepEqual(JSON.parse(read(settings)), prefs)
  assert.equal((await run(desktopArgs(f, "deactivate", settings))).status, "already-inactive")
  assert.deepEqual(new Set(backupFiles().map(name => read(path.join(backups, name)))), new Set([original, active]))
})

test("desktop-config resolves profile junctions and refuses a linked settings leaf", async t => {
  const f = setup(t)
  await build(f.options)
  const t3Home = path.join(f.dir, "profile")
  const userdata = path.join(t3Home, "userdata")
  const target = path.join(f.dir, "data")
  fs.mkdirSync(t3Home)
  fs.mkdirSync(target)
  fs.symlinkSync(target, userdata, process.platform === "win32" ? "junction" : "dir")
  const args = desktopArgs(f, "activate").concat("--t3-home", " " + t3Home + " ")
  const settings = path.join(userdata, "desktop-settings.json")
  assert.equal((await run(args)).desktopSettingsPath, settings)
  assert.equal(read(settings), read(path.join(target, "desktop-settings.json")))

  const elsewhere = path.join(f.dir, "elsewhere.json")
  const link = path.join(userdata, "linked-settings.json")
  fs.writeFileSync(elsewhere, "{}")
  try { fs.symlinkSync(elsewhere, link, "file") } catch (error) {
    if (process.platform !== "win32" || error.code !== "EPERM") throw error
    // A junction still exercises a real reparse point when file symlinks require elevated rights.
    fs.symlinkSync(path.dirname(elsewhere), link, "junction")
  }
  await assert.rejects(run(desktopArgs(f, "activate", link)), error => /must be a regular file/.test(error.stdout))
  assert.equal(read(elsewhere), "{}")
  assert(fs.lstatSync(link).isSymbolicLink())
})

test("desktop-config rejects a Windows reparse point even if Node reports a regular settings leaf",
  { skip: process.platform !== "win32" }, async t => {
    const f = setup(t)
    const target = path.join(f.dir, "other")
    const file = path.join(fs.realpathSync.native(f.dir), "desktop-settings.json")
    fs.mkdirSync(target)
    fs.symlinkSync(target, file, "junction")
    const lstat = fs.lstatSync
    fs.lstatSync = (item, options) => {
      const info = lstat(item, options)
      if (item === file) info.isFile = () => true
      return info
    }
    try {
      await assert.rejects(main(desktopArgs(f, "status", file)), /regular file without a reparse point/)
      await assert.rejects(main(desktopArgs(f, "activate", file)), /regular file without a reparse point/)
    } finally { fs.lstatSync = lstat }
    assert(fs.lstatSync(file).isSymbolicLink())
  })

test("desktop-config accepts JSON comments and trailing commas while preserving literal text and backup bytes", async t => {
  const f = setup(t)
  await build(f.options)
  const file = path.join(f.dir, "desktop-settings.json")
  const literal = 'https://example.test/a/*literal*/ and "quote",}'
  const original = [
    "\uFEFF{ // Window preferences",
    `  "literal": ${JSON.stringify(literal)}, /* keep this in the backup */`,
    '  "items": [1, {"enabled": true,},],',
    "}",
    "",
  ].join("\r\n")
  fs.writeFileSync(file, original)
  assert.equal((await run(desktopArgs(f, "status", file))).status, "inactive")
  assert.equal((await run(desktopArgs(f, "activate", file))).status, "activated")
  assert.deepEqual(JSON.parse(read(file)), {
    literal, items: [1, { enabled: true }], customFrontend: { directory: fs.realpathSync.native(f.frontend) },
  })
  const backups = path.join(f.stateDir, "desktop-settings-backup")
  const saved = fs.readdirSync(backups).find(name => name.endsWith(".bak.json"))
  assert.deepEqual(fs.readFileSync(path.join(backups, saved)), Buffer.from(original))

  fs.writeFileSync(file, `{"literal": ${JSON.stringify(literal)}, "customFrontend": {"directory": ${JSON.stringify(fs.realpathSync.native(f.frontend))},},}`)
  assert.equal((await run(desktopArgs(f, "deactivate", file))).status, "deactivated")
  assert.deepEqual(JSON.parse(read(file)), { literal })
})

test("desktop-config resolves explicit paths before saved paths and honors a different install home", async t => {
  const f = setup(t)
  const home = path.join(f.dir, "same home")
  const pathInRecord = path.join(f.dir, "saved settings.json")
  const explicit = path.join(f.dir, "explicit settings.json")
  const newHome = path.join(f.dir, "new home")
  fs.mkdirSync(f.stateDir)
  fs.writeFileSync(path.join(f.stateDir, "install.json"), JSON.stringify({
    product: "t3code-dio", t3Home: home, desktopSettingsPath: pathInRecord,
  }))
  const args = desktopArgs(f, "status")
  assert.equal((await run(args)).desktopSettingsPath, pathInRecord)
  assert.equal((await run(args.concat("--t3-home", home))).desktopSettingsPath, pathInRecord)
  assert.equal((await run(args.concat("--t3-home", newHome))).desktopSettingsPath,
    path.join(newHome, "userdata", "desktop-settings.json"))
  assert.equal((await run(desktopArgs(f, "status", explicit).concat("--t3-home", newHome))).desktopSettingsPath, explicit)
})

test("desktop-config refuses corrupt settings, foreign selections and unowned backup folders byte-for-byte", async t => {
  const f = setup(t)
  await build(f.options)
  const settings = path.join(f.dir, "desktop-settings.json")
  const backups = path.join(f.stateDir, "desktop-settings-backup")
  for (const original of ["{oops", "null", "[]", "false", '{"items": [,]}']) {
    fs.writeFileSync(settings, original)
    for (const action of ["status", "activate", "deactivate"]) {
      await assert.rejects(run(desktopArgs(f, action, settings)), error => /not a valid JSON object/.test(error.stdout))
    }
    assert.equal(read(settings), original)
  }
  for (const selection of [{ directory: path.join(f.dir, "another frontend") }, { serverUrl: "https://frontend.example" }]) {
    const original = "\uFEFF" + JSON.stringify({ customFrontend: selection }, null, 4)
    fs.writeFileSync(settings, original)
    assert.equal((await run(desktopArgs(f, "status", settings))).status, "foreign")
    await assert.rejects(run(desktopArgs(f, "activate", settings)), error => /Another custom frontend.*remove the customFrontend entry/.test(error.stdout))
    assert.equal((await run(desktopArgs(f, "deactivate", settings))).status, "foreign-preserved")
    assert.equal(read(settings), original)
  }
  assert(!fs.existsSync(backups))
  fs.mkdirSync(backups)
  fs.writeFileSync(path.join(backups, "notes.txt"), "keep")
  fs.writeFileSync(settings, "{}")
  await assert.rejects(run(desktopArgs(f, "activate", settings)), error => /unowned path/.test(error.stdout))
  assert.equal(read(settings), "{}")
  assert.deepEqual(fs.readdirSync(backups), ["notes.txt"])
})

test("desktop-config clears a recorded selection after the build directory has gone", async t => {
  const f = setup(t)
  const settings = path.join(f.dir, "desktop-settings.json")
  const retired = path.join(f.dir, "Previous Dio Frontend")
  fs.mkdirSync(f.stateDir)
  fs.writeFileSync(path.join(f.stateDir, "install.json"), JSON.stringify({ product: "t3code-dio", frontendDir: retired }))
  fs.writeFileSync(settings, JSON.stringify({
    customFrontend: { directory: process.platform === "win32" ? retired.toUpperCase() : retired }, other: false,
  }))
  const status = await run(desktopArgs(f, "status", settings))
  assert(status.selected && !status.frontendValid)
  await assert.rejects(run(desktopArgs(f, "activate", settings)), error => /frontend is missing or invalid/.test(error.stdout))
  assert.equal((await run(desktopArgs(f, "deactivate", settings))).status, "deactivated")
  assert.deepEqual(JSON.parse(read(settings)), { other: false })
})

test("desktop-config notices another writer and keeps its changes", async t => {
  const f = setup(t)
  const settings = path.join(f.dir, "desktop-settings.json")
  await build(f.options)
  fs.writeFileSync(settings, '{"before":true}')
  const fsync = fs.fsyncSync
  fs.fsyncSync = fd => {
    fsync(fd)
    fs.writeFileSync(settings, '{"concurrent":true}')
  }
  try {
    await assert.rejects(main(desktopArgs(f, "activate", settings)), /Desktop settings changed during the update/)
  } finally { fs.fsyncSync = fsync }
  assert.equal(read(settings), '{"concurrent":true}')
  assert(!fs.readdirSync(f.dir).some(name => name.startsWith("desktop-settings.json.tmp-")))
})

test("desktop-config can use Windows atomic replacement when rename reports a sharing error",
  { skip: process.platform !== "win32" }, async t => {
    const f = setup(t)
    const settings = path.join(f.dir, "desktop-settings.json")
    await build(f.options)
    fs.writeFileSync(settings, '{"before":true}')
    const rename = fs.renameSync
    fs.renameSync = () => { throw Object.assign(new Error("Fixture sharing error"), { code: "EPERM" }) }
    try {
      assert.equal((await main(desktopArgs(f, "activate", settings))).status, "activated")
    } finally { fs.renameSync = rename }
    assert.deepEqual(JSON.parse(read(settings)), {
      before: true, customFrontend: { directory: fs.realpathSync.native(f.frontend) },
    })
  })

test("two state directories cannot concurrently activate different frontends in the same profile", async t => {
  const f = setup(t)
  const g = setup(t)
  const settings = path.join(f.dir, "desktop-settings.json")
  await Promise.all([build(f.options), build(g.options)])
  const results = await Promise.allSettled([run(desktopArgs(f, "activate", settings)), run(desktopArgs(g, "activate", settings))])
  const winner = results.findIndex(result => result.status === "fulfilled")
  assert.notEqual(winner, -1)
  assert.equal(results[winner].value.status, "activated")
  assert.match(results[1 - winner].reason?.stdout ?? "", /Another custom frontend/)
  assert.equal(JSON.parse(read(settings)).customFrontend.directory, fs.realpathSync.native([f, g][winner].frontend))
})

test("build CLI promotes real files, preserves upstream HTML and publishes a complete manifest", async t => {
  const f = setup(t)
  const result = await run(f.args)
  assert.equal(result.ok, true)
  assert.equal(result.changed, true)
  assert.equal(result.skipped, false)
  assert.equal(result.previousRestored, false)
  assert.equal(result.frontendDir, f.frontend)
  assert.equal(result.sourceSha256, sha(fs.readFileSync(f.asar)))
  const html = read(path.join(f.frontend, "index.html"))
  const block = [
    "<!-- t3code-dio:start -->",
    '<link rel="stylesheet" href="/t3dio/fonts/vazirmatn.css">',
    '<link rel="stylesheet" href="/t3dio/typography/typography.css">',
    '<link rel="stylesheet" href="/t3dio/focus/focus.css">',
    '<link rel="stylesheet" href="/t3dio/focus/sidebar.css">',
    '<script defer src="/t3dio/typography/typography.js"></script>',
    '<script defer src="/t3dio/focus/core.js"></script>',
    '<script defer src="/t3dio/focus/sidebar-state.js"></script>',
    '<script defer src="/t3dio/focus/timeline-key.js"></script>',
    '<script defer src="/t3dio/focus/sidebar.js"></script>',
    '<script defer src="/t3dio/focus/focus.js"></script>',
    "<!-- t3code-dio:end -->", "",
  ].join("\n")
  assert.equal(html, original.replace("</head><body>", block + "</head><body>"))
  for (const name of files) {
    const file = path.join(f.frontend, "t3dio", name)
    assert(fs.lstatSync(file).isFile())
    assert.deepEqual(fs.readFileSync(file), fs.readFileSync(path.join(f.repoRoot, "runtime", name)))
  }
  const status = await run(["inspect", "--asar", f.asar, "--state-dir", f.stateDir])
  assert.deepEqual(status.archive, {
    exists: true, clean: true, legacyPatched: false, sourceSha256: result.sourceSha256,
    missingTypographyContracts: [], missingFocusContracts: [],
  })
  assert.equal(status.frontend.valid, true)
  const { builtAt, ...manifest } = status.frontend.manifest
  assert(Number.isFinite(Date.parse(builtAt)))
  assert.deepEqual(manifest, {
    product: "t3code-dio", schemaVersion: 1, overlayVersion: "2.1.0", sourceSha256: result.sourceSha256,
    sourceSize: fs.statSync(f.asar).size, overlayHash: result.overlayHash, t3Exe: f.options.t3Exe,
    modules: { typography: true, focus: true },
  })
  assert.equal(status.previousExists, false)
  assert.equal(JSON.parse(read(path.join(f.frontend, ".t3dio-owner.json"))).product, "t3code-dio")
  assert(!fs.existsSync(path.join(f.stateDir, "config.json")))
})

test("cache hit skips extraction and a missing index rebuilds", async t => {
  const f = setup(t)
  await build(f.options)
  const mkdir = fs.mkdirSync
  const stages = []
  t.mock.method(fs, "mkdirSync", (dir, ...args) => {
    if (path.basename(dir).startsWith(".t3dio-stage-")) stages.push(dir)
    return mkdir(dir, ...args)
  })
  const cached = await build(f.options)
  assert.equal(cached.changed, false)
  assert.equal(cached.skipped, true)
  assert.deepEqual(stages, [])
  fs.unlinkSync(path.join(f.frontend, "index.html"))
  assert.equal((await build(f.options)).changed, true)
  assert.equal(stages.length, 1)
})

test("installer persists switches, watcher reuses them, and temporary switches leave config intact", async t => {
  const f = setup(t)
  for (const [disabled, enabled] of [["typography", "focus"], ["focus", "typography"]]) {
    const installed = await run([...f.args, "--no-" + disabled, "--persist-config"])
    assert.deepEqual(installed.modules, { [enabled]: true, [disabled]: false })
    assert.deepEqual(JSON.parse(read(path.join(f.stateDir, "config.json"))), {
      product: "t3code-dio", ...installed.modules,
    })
    const html = read(path.join(f.frontend, "index.html"))
    assert(!html.includes("/t3dio/" + disabled + "/"))
    assert(html.includes("/t3dio/" + enabled + "/"))
    assert(!fs.existsSync(path.join(f.frontend, "t3dio", disabled)))
    assert.equal(html.split('href="/t3dio/fonts/vazirmatn.css"').length, 2)
    assert.equal(html.includes('<script defer src="/t3dio/typography/typography.js" data-t3dio-typography-only="true"></script>'), disabled === "focus")
    for (const asset of ["fonts/vazirmatn.css", "fonts/Vazirmatn.woff2", "fonts/OFL.txt"]) {
      assert.deepEqual(fs.readFileSync(path.join(f.frontend, "t3dio", asset)), fs.readFileSync(path.join(f.repoRoot, "runtime", asset)))
    }
    assert.equal(read(path.join(f.frontend, "t3dio", "LICENSE")), read(path.join(f.repoRoot, "LICENSE")))
    assert.equal((await build(f.options)).skipped, true)
    assert.deepEqual(inspect(f.options).config, installed.modules)
  }
  await assert.rejects(build({ ...f.options, typography: false }), /at least one module/)
  await run([...f.args, "--persist-config"])
  await run([...f.args, "--no-focus"])
  assert.deepEqual(inspect(f.options).config, { focus: true, typography: true })
  assert.deepEqual((await build(f.options)).modules, { focus: true, typography: true })
})

test("sidebarLinks survive installer and watcher builds, affect caching and stay out of the manifest", async t => {
  const f = setup(t)
  const config = path.join(f.stateDir, "config.json")
  const baseline = await build({ ...f.options, persistConfig: true })
  const original = read(path.join(f.frontend, "index.html"))
  const configure = sidebarLinks => fs.writeFileSync(config, JSON.stringify({ product: "t3code-dio", ...baseline.modules, sidebarLinks }))
  const links = [
    { label: 'Local Tool "A" & </script>', url: "http://127.0.0.1:41234" },
    { label: "Local Tool B", url: "http://localhost/path?a=1&b=2" },
    { label: "Local Tool C", url: "http://[::1]/" },
    { label: "Docs", url: "https://example.test/guide#start" },
  ]
  configure([])
  assert.equal((await build(f.options)).skipped, true)
  configure([{ ...links[0], label: "  " + links[0].label + "  ", extra: "unused" }, ...links.slice(1)])
  const installed = await run([...f.args, "--persist-config"])
  assert.notEqual(installed.overlayHash, baseline.overlayHash)
  assert.deepEqual(JSON.parse(read(config)).sidebarLinks, links)
  assert.equal((await build(f.options)).skipped, true)
  const html = () => read(path.join(f.frontend, "index.html"))
  const emitted = () => JSON.parse(decodeURIComponent(html().match(/data-t3dio-sidebar-links="([^"]+)"/)[1]))
  assert.deepEqual(emitted(), links)
  assert(!html().includes(links[0].label))
  assert(!read(path.join(f.frontend, ".t3dio-build.json")).includes(links[0].url))
  assert.equal(read(path.join(f.previous, "index.html")), original)
  configure(links.slice(1))
  assert.equal((await build({ ...f.options, deferRuntime: true })).deferred, true)
  assert.deepEqual(emitted(), links)
  assert.equal((await build(f.options)).changed, true)
  assert.deepEqual(emitted(), links.slice(1))
  await build({ ...f.options, focus: false })
  assert.match(html(), /data-t3dio-sidebar-only="true"/)
  assert.match(html(), /data-t3dio-typography-only="true"/)
  assert.deepEqual(emitted(), links.slice(1))
  configure([])
  assert.equal((await build(f.options)).overlayHash, baseline.overlayHash)
  assert.equal(html(), original)
})

test("invalid sidebarLinks stop publication without overwriting config or the last good frontend", async t => {
  const f = setup(t)
  await build(f.options)
  const config = path.join(f.stateDir, "config.json")
  const valid = { label: "Local Tool", url: "http://127.0.0.1:41234" }
  const before = read(path.join(f.frontend, "index.html"))
  for (const sidebarLinks of [
    null, {}, [null], [{ ...valid, label: "  " }], [{ ...valid, label: "x".repeat(61) }],
    ...["javascript:void(0)", "file:///tmp/file", "data:text/plain,test", "http://example.test",
      "http://localhost.example.test", "http://127.1", "http://localhost:bad", "https:/invalid", "invalid", 42]
      .map(url => [valid, { ...valid, url }]),
  ]) {
    const bytes = JSON.stringify({ product: "t3code-dio", typography: true, focus: true, sidebarLinks })
    fs.writeFileSync(config, bytes)
    await assert.rejects(build({ ...f.options, persistConfig: true }), /sidebarLinks/)
    assert.equal(read(config), bytes)
    assert.equal(read(path.join(f.frontend, "index.html")), before)
    assert(!fs.existsSync(f.previous))
  }
})

test("source, overlay and force trigger builds, retaining exactly the previous promotion", async t => {
  const f = setup(t)
  const first = await build(f.options)
  const overlay = path.join(f.repoRoot, "runtime", "focus", "focus.js")
  fs.writeFileSync(overlay, "focus revision 2")
  const second = await build(f.options)
  assert.notEqual(first.overlayHash, second.overlayHash)
  const oldManifest = () => JSON.parse(read(path.join(f.previous, ".t3dio-build.json")))
  assert.equal(oldManifest().overlayHash, first.overlayHash)
  fs.writeFileSync(f.asar, archiveFixture({ html: original + "<!-- upstream revision 2 -->" }))
  const third = await build(f.options)
  assert.notEqual(second.sourceSha256, third.sourceSha256)
  assert.equal(oldManifest().sourceSha256, second.sourceSha256)
  assert.equal(oldManifest().overlayHash, second.overlayHash)
  assert.equal((await run([...f.args, "--force"])).changed, true)
  assert.equal(oldManifest().sourceSha256, third.sourceSha256)
})

test("a persistent Windows promotion failure retries and rolls the previous frontend back", async t => {
  const f = setup(t)
  await build({ ...f.options, persistConfig: true })
  const config = read(path.join(f.stateDir, "config.json"))
  const baseline = read(path.join(f.frontend, ".t3dio-build.json"))
  const rename = fs.renameSync
  const cwd = process.cwd()
  t.after(() => process.chdir(cwd))
  let failures = 0
  t.mock.method(fs, "renameSync", (from, to) => {
    if (path.basename(from) === "client" && to === f.frontend) {
      assert(!fs.existsSync(f.frontend))
      assert(fs.existsSync(f.previous))
      failures++
      if (process.platform === "win32") process.chdir(from) // A Windows working directory holds a real, non-deletable handle.
      else throw Object.assign(new Error("locked by another reader"), { code: "EBUSY" })
    }
    return rename(from, to)
  })
  await assert.rejects(build({ ...f.options, focus: false, persistConfig: true }), error =>
    ["EBUSY", "EACCES", "EPERM"].includes(error.code) && error.previousRestored === true)
  assert(failures > 1)
  assert.equal(read(path.join(f.frontend, ".t3dio-build.json")), baseline)
  assert.equal(read(path.join(f.stateDir, "config.json")), config)
  if (process.platform === "win32") {
    process.chdir(cwd)
    await recover(f.options)
  }
  assert.deepEqual(fs.readdirSync(f.stateDir).sort(), ["config.json", "frontend"])
})

test("retries an actual Windows reader lock and preserves both published versions on failure", { skip: process.platform !== "win32" }, async t => {
  const f = setup(t)
  await build(f.options)
  await build({ ...f.options, force: true, persistConfig: true })
  const manifest = dir => read(path.join(dir, ".t3dio-build.json"))
  const published = [manifest(f.frontend), manifest(f.previous)]
  const config = read(path.join(f.stateDir, "config.json"))
  const holder = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
    "$handle = [IO.File]::Open($env:DIO_LOCK_FILE, 'Open', 'Read', 'Read'); [Console]::WriteLine('ready'); [Console]::ReadLine() | Out-Null; $handle.Dispose()"],
  { windowsHide: true, env: { ...process.env, DIO_LOCK_FILE: path.join(f.frontend, "index.html") } })
  const exited = once(holder, "exit")
  t.after(() => holder.kill())
  const ready = await Promise.race([once(holder.stdout, "data"), exited.then(() => { throw new Error("File lock helper exited before acquiring the handle") })])
  assert.equal(ready[0].toString().trim(), "ready")
  const realRename = fs.renameSync
  let attempts = 0
  let release = false
  t.mock.method(fs, "renameSync", (from, to) => {
    if (from === f.frontend) attempts++
    try { return realRename(from, to) } catch (error) {
      if (from === f.frontend && release && !holder.stdin.writableEnded) holder.stdin.end("\n")
      throw error
    }
  })
  await assert.rejects(build({ ...f.options, focus: false, persistConfig: true }), { code: /^(EPERM|EACCES|EBUSY)$/ })
  assert(attempts > 1)
  assert.deepEqual([manifest(f.frontend), manifest(f.previous)], published)
  assert.equal(read(path.join(f.stateDir, "config.json")), config)
  assert.deepEqual(fs.readdirSync(f.stateDir).sort(), ["config.json", "frontend", "previous"])
  release = true
  attempts = 0
  assert.equal((await build({ ...f.options, focus: false })).changed, true)
  assert(attempts > 1)
  await exited
  assert.equal(manifest(f.previous), published[0])
})

test("refuses a replaced legacy backup before changing the frontend or configuration", async t => {
  const f = setup(t)
  await build({ ...f.options, persistConfig: true })
  const originalHash = sha(fs.readFileSync(f.asar))
  const baseline = read(path.join(f.frontend, ".t3dio-build.json"))
  fs.writeFileSync(f.asar, archiveFixture({ html: original + "<!-- different release -->" }))
  await assert.rejects(run([...f.args, "--expected-sha256", originalHash, "--persist-config", "--no-focus"]), error =>
    error.stdout.includes("verified legacy backup changed"))
  assert.equal(read(path.join(f.frontend, ".t3dio-build.json")), baseline)
  assert.deepEqual(inspect(f.options).config, { focus: true, typography: true })
})

test("build and recovery refuse unowned outputs and leave unrelated staging folders untouched", async t => {
  for (const name of ["frontend", "previous"]) {
    const f = setup(t)
    const dir = path.join(f.stateDir, name)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, "notes.txt"), "keep")
    fs.writeFileSync(path.join(dir, ".t3dio-owner.json"), '{"product":"another-project"}')
    await assert.rejects(run(f.args), error => error.code !== 0 && error.stdout.includes("unowned path"))
    await assert.rejects(recover(f.options), /unowned path/)
    assert.equal(read(path.join(dir, "notes.txt")), "keep")
  }
  const f = setup(t)
  for (const name of ["stage-notes", "stage-123-123", ".t3dio-stage-123-uncatalogued"]) {
    const dir = path.join(f.stateDir, name)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, "notes.txt"), name)
  }
  await build(f.options)
  for (const name of fs.readdirSync(f.stateDir).filter(name => name !== "frontend")) {
    assert.equal(read(path.join(f.stateDir, name, "notes.txt")), name)
  }
  assert.equal(fs.readdirSync(f.stateDir).length, 4)
})

test("refuses a state directory inside the installation before writing any file", async t => {
  const f = setup(t)
  const inside = path.join(path.dirname(f.asar), "state")
  await assert.rejects(build({ ...f.options, stateDir: inside }), /outside the T3 Code installation/)
  assert(!fs.existsSync(inside))
  assert.deepEqual(fs.readdirSync(path.dirname(f.asar)), ["server.asar"])
})

test("install and purge preserve foreign or malformed config byte-for-byte", async t => {
  const f = setup(t)
  await build(f.options)
  const config = path.join(f.stateDir, "config.json")
  const purge = ["uninstall", "--state-dir", f.stateDir, "--purge"]
  const before = read(path.join(f.frontend, "index.html"))
  for (const data of ['\uFEFF{ "typography": true, "focus": false }\r\n', '{"product":"another-app"}', '{invalid']) {
    const bytes = Buffer.from(data)
    fs.writeFileSync(config, bytes)
    for (const args of [[...f.args, "--persist-config"], [...purge, "--check"], purge]) {
      await assert.rejects(run(args), error => error.code !== 0 && /unowned path.*config\.json/.test(error.stdout))
      assert.deepEqual(fs.readFileSync(config), bytes)
      assert.equal(read(path.join(f.frontend, "index.html")), before)
    }
  }
})

test("purge preflights every target before deleting any owned output", async t => {
  const f = setup(t)
  await build(f.options)
  const stage = path.join(f.stateDir, ".t3dio-stage-123-abandoned")
  fs.mkdirSync(stage)
  fs.copyFileSync(path.join(f.frontend, ".t3dio-owner.json"), path.join(stage, ".t3dio-owner.json"))
  const purge = ["uninstall", "--state-dir", f.stateDir, "--purge"]
  for (const name of ["install.json", "watch.log.1", "previous", ".t3dio-stage-123-foreign", "legacy-backup"]) {
    const target = path.join(f.stateDir, name)
    fs.writeFileSync(target, '{"product":"another-app"}')
    for (const args of [[...purge, "--check"], purge]) {
      await assert.rejects(run(args), error => error.code !== 0 && error.stdout.includes("unowned path"))
      assert.equal(read(target), '{"product":"another-app"}')
      assert(fs.existsSync(path.join(f.frontend, "index.html")))
      assert(fs.existsSync(stage))
    }
    fs.unlinkSync(target)
  }
  await run(purge)
  assert(!fs.existsSync(f.stateDir))
  fs.mkdirSync(f.stateDir)
  const notes = path.join(f.stateDir, "notes.txt")
  fs.writeFileSync(notes, "keep")
  for (const args of [[...purge, "--check"], purge]) {
    await assert.rejects(run(args), error => error.code !== 0 && error.stdout.includes("without Dio ownership"))
    assert.equal(read(notes), "keep")
  }
})

test("purge and preflight reject an empty unowned state root", async t => {
  const f = setup(t)
  fs.mkdirSync(f.stateDir)
  const purge = ["uninstall", "--state-dir", f.stateDir, "--purge"]
  for (const args of [[...purge, "--check"], purge]) {
    await assert.rejects(run(args), error => error.code !== 0 && error.stdout.includes("without Dio ownership"))
    assert.deepEqual(fs.readdirSync(f.stateDir), [])
  }
})

test("a live owner's lock makes the next writer wait until release", async t => {
  const f = setup(t)
  fs.mkdirSync(f.stateDir)
  const lock = path.join(f.stateDir, "build.lock")
  fs.writeFileSync(lock, JSON.stringify({ product: "t3code-dio", pid: process.pid }))
  const next = build(f.options)
  assert(!fs.existsSync(f.frontend))
  assert(fs.existsSync(lock))
  fs.unlinkSync(lock)
  assert.equal((await next).changed, true)
})

test("recovers an interrupted swap or invalid index and leaves a valid frontend alone", async t => {
  const f = setup(t)
  await build(f.options)
  for (const invalid of ["missing", "no closing head", '<head><script src="/absent.js"></script></head>']) {
    fs.renameSync(f.frontend, f.previous)
    if (invalid !== "missing") {
      fs.mkdirSync(f.frontend)
      fs.copyFileSync(path.join(f.previous, ".t3dio-owner.json"), path.join(f.frontend, ".t3dio-owner.json"))
      fs.writeFileSync(path.join(f.frontend, "index.html"), invalid)
    }
    const abandoned = path.join(f.stateDir, ".t3dio-stage-123-abandoned")
    fs.mkdirSync(abandoned)
    fs.copyFileSync(path.join(f.previous, ".t3dio-owner.json"), path.join(abandoned, ".t3dio-owner.json"))
    const result = await run(["recover", "--state-dir", f.stateDir])
    assert.deepEqual(result, { ok: true, recovered: true, frontendDir: f.frontend })
    assert.deepEqual(fs.readdirSync(f.stateDir), ["frontend"])
    assert.equal(inspect(f.options).frontend.valid, true)
  }
  assert.equal((await recover(f.options)).recovered, false)
  fs.mkdirSync(f.previous)
  fs.copyFileSync(path.join(f.frontend, ".t3dio-owner.json"), path.join(f.previous, ".t3dio-owner.json"))
  fs.writeFileSync(path.join(f.previous, "index.html"), "incomplete")
  assert.equal((await recover(f.options)).recovered, false)
  fs.unlinkSync(path.join(f.frontend, "index.html"))
  assert.equal((await recover(f.options)).recovered, false)
  assert(fs.existsSync(f.previous))
})

test("concurrent processes reclaim a dead owner's lock and serialize first publication", async t => {
  const f = setup(t)
  fs.mkdirSync(f.stateDir)
  const dead = spawnSync(process.execPath, ["-e", ""], { windowsHide: true })
  assert.equal(dead.status, 0)
  fs.writeFileSync(path.join(f.stateDir, "build.lock"), JSON.stringify({ product: "t3code-dio", pid: dead.pid }))
  const results = await Promise.all([run(f.args), run(f.args), run(f.args), run(f.args)])
  assert.equal(results.filter(result => result.changed).length, 1)
  assert.equal(results.filter(result => result.skipped).length, 3)
  assert.deepEqual(fs.readdirSync(f.stateDir), ["frontend"])
})

test("rebuilds from the new archive when the updater replaces the source before promotion", async t => {
  const f = setup(t)
  const replacement = archiveFixture({ html: original.replace("const text", "const note") })
  assert.equal(replacement.length, fs.statSync(f.asar).size)
  const open = fs.openSync
  let reads = 0
  t.mock.method(fs, "openSync", (file, flags, ...rest) => {
    if (file === f.asar && flags === "r" && ++reads === 2) {
      fs.writeFileSync(f.asar + ".next", replacement)
      fs.renameSync(f.asar + ".next", f.asar)
    }
    return open(file, flags, ...rest)
  })
  const result = await build(f.options)
  assert.equal(result.sourceSha256, sha(replacement))
  assert.equal(reads, 4)
  assert(read(path.join(f.frontend, "index.html")).includes("const note"))
  assert.deepEqual(fs.readdirSync(f.stateDir), ["frontend"])
})

test("rechecks the archive pathname before accepting a cache hit on an old handle", async t => {
  const f = setup(t)
  await build(f.options)
  const next = archiveFixture({ html: original.replace("const text", "const note") })
  const stat = fs.statSync
  let replaced = false
  t.mock.method(fs, "statSync", (file, ...args) => {
    if (file === f.asar && !replaced) {
      replaced = true
      fs.writeFileSync(f.asar + ".next", next)
      fs.renameSync(f.asar + ".next", f.asar)
    }
    return stat(file, ...args)
  })
  const result = await build(f.options)
  assert.equal(result.changed, true)
  assert.equal(result.sourceSha256, sha(next))
})

test("stops after three changing source snapshots without publishing or leaving a stage", async t => {
  const f = setup(t)
  await build(f.options)
  const old = read(path.join(f.frontend, ".t3dio-build.json"))
  const open = fs.openSync
  let reads = 0
  t.mock.method(fs, "openSync", (file, flags, ...rest) => {
    if (file === f.asar && flags === "r" && ++reads % 2 === 0) {
      fs.writeFileSync(f.asar, archiveFixture({ html: original + "<!-- revision " + reads + " -->" }))
    }
    return open(file, flags, ...rest)
  })
  await assert.rejects(build({ ...f.options, force: true }), /three build attempts/)
  assert.equal(reads, 6)
  assert.equal(read(path.join(f.frontend, ".t3dio-build.json")), old)
  assert.deepEqual(fs.readdirSync(f.stateDir), ["frontend"])
})

test("inspect is read-only and distinguishes missing, legacy, and corrupt archives", t => {
  const f = setup(t)
  fs.unlinkSync(f.asar)
  assert.equal(inspect(f.options).archive.exists, false)
  fs.writeFileSync(f.asar, archiveFixture({ html: original + "<!-- t3code-persian-typography:start -->" }))
  assert.equal(inspect(f.options).archive.legacyPatched, true)
  assert.equal(inspect(f.options).archive.clean, false)
  fs.writeFileSync(f.asar, "corrupt")
  assert.equal(inspect(f.options).ok, false)
  assert(!fs.existsSync(f.stateDir))
})

const runtimeReady = files.every(name => fs.existsSync(path.join(repo, "runtime", name)))
test("builds the installed upstream client with the repository's real runtime", {
  skip: !runtimeReady || !installedAsar || !fs.existsSync(installedAsar) ? "Requires installed T3 Code and the complete runtime" : false,
}, async t => {
  const stateDir = temp(t)
  const options = { asar: installedAsar, stateDir, repoRoot: repo }
  const result = await build(options)
  assert.equal(result.changed, true)
  assert.equal(inspect(options).frontend.valid, true)
  assert.equal((await build(options)).skipped, true)
  for (const name of files) {
    assert.deepEqual(fs.readFileSync(path.join(result.frontendDir, "t3dio", name)), fs.readFileSync(path.join(repo, "runtime", name)))
  }
  const styles = files.filter(name => name.endsWith(".css")).map(name => read(path.join(result.frontendDir, "t3dio", name)))
  assert.equal(styles.join("\n").match(/@font-face\b/g)?.length, 1)
})
