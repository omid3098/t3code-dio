import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"
import { extractClient, readClient, withArchive } from "../../tools/asar-extract.mjs"

export const typography = "composer-editor data-user-message-body data-thread-item data-timeline-root --font-sans --font-composer"
export const focus = "data-timeline-row-kind data-message-role data-message-id data-timeline-root work-live turn-fold attempt-fold assistant-meta data-side-chat-pane side-thread-pane t3code:client-settings:v1"
export const original = '<html><head><meta http-equiv="Content-Security-Policy" content="script-src &apos;self&apos;"><script>const text = "</head>"</script><script type="module" src="/assets/app.js"></script><link href="/assets/base.css?v=1" rel="stylesheet"></head><body></body></html>'
const hash = data => createHash("sha256").update(data).digest("hex")

export function archiveFixture({ html = original, js = focus, css = typography, mutate = () => {} } = {}) {
  const chunks = []
  let offset = 0
  function file(value) {
    const bytes = Buffer.from(value)
    const blockSize = bytes.length > 1024 * 1024 ? 131071 : 32
    const blocks = []
    for (let i = 0; i < bytes.length; i += blockSize) blocks.push(hash(bytes.subarray(i, i + blockSize)))
    if (!blocks.length) blocks.push(hash(""))
    const entry = { size: bytes.length, offset: String(offset), integrity: { algorithm: "SHA256", blockSize, hash: hash(bytes), blocks } }
    offset += bytes.length
    chunks.push(bytes)
    return entry
  }
  const client = {
    files: {
      "index.html": file(html), assets: { files: { "app.js": file(js), "base.css": file(css) } },
      ".vite": { files: { "empty": file("") } },
    },
  }
  const tree = { files: { apps: { files: { server: { files: { dist: { files: { client } } } } } }, "outside.txt": file("server only") } }
  mutate(client.files, tree, file)
  const json = Buffer.from(JSON.stringify(tree))
  const header = Buffer.alloc(16 + Math.ceil(json.length / 4) * 4)
  header.writeUInt32LE(4, 0)
  header.writeUInt32LE(header.length - 8, 4)
  header.writeUInt32LE(header.length - 12, 8)
  header.writeUInt32LE(json.length, 12)
  json.copy(header, 16)
  return Buffer.concat([header, ...chunks])
}

export function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3dio-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))
  return dir
}

export const installedAsar = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs", "t3code", "resources", "server.asar")

function fixture(t, options) {
  const dir = temp(t)
  const asar = path.join(dir, "server.asar")
  const out = path.join(dir, "stage")
  fs.writeFileSync(asar, archiveFixture(options))
  return { asar, out, extract: () => extractClient(asar, out), inspect: () => withArchive(asar, source => readClient(source)) }
}

// The build suite imports the independent archive fixture; register these cases in their own test process.
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  test("extracts only the packed client, including empty dot-directory files, through one read-only fd", t => {
    const f = fixture(t)
    const open = fs.openSync, read = fs.readSync
    const opens = []
    t.mock.method(fs, "openSync", (file, flags, ...args) => {
      if (file === f.asar) opens.push(flags)
      return open(file, flags, ...args)
    })
    t.mock.method(fs, "readSync", (fd, buffer, start, length, pos) => read(fd, buffer, start, Math.min(7, length), pos))
    assert.deepEqual(f.extract(), { legacyPatched: false, missingTypographyContracts: [], missingFocusContracts: [] })
    assert.deepEqual(opens, ["r"])
    assert.equal(fs.readFileSync(path.join(f.out, "index.html"), "utf8"), original)
    assert.equal(fs.lstatSync(path.join(f.out, ".vite", "empty")).size, 0)
    assert(!fs.existsSync(path.join(f.out, "outside.txt")))
  })

  for (const [label, offset] of [["size pickle", 0], ["header size", 4], ["header pickle", 8], ["JSON length", 12]]) {
    test(`rejects a corrupt ${label}`, t => {
      const f = fixture(t)
      const bad = fs.readFileSync(f.asar)
      bad.writeUInt32LE(bad.readUInt32LE(offset) + 4, offset)
      fs.writeFileSync(f.asar, bad)
      assert.throws(f.extract, /Pickle/)
    })
  }
  test("rejects unexpected EOF even when fstat promised more bytes", t => {
    const f = fixture(t)
    const read = fs.readSync
    t.mock.method(fs, "readSync", (fd, buffer, start, length, pos) => pos >= 16 ? 0 : read(fd, buffer, start, length, pos))
    assert.throws(f.extract, /EOF/)
  })
  for (const [label, change, error] of [
    ["wrong file hash", entry => { entry.integrity.hash = "0".repeat(64) }, /file hash/],
    ["wrong block hash", entry => { entry.integrity.blocks[1] = "0".repeat(64) }, /block hash/],
    ["wrong block count", entry => { entry.integrity.blocks.pop() }, /block hashes/],
    ["unsupported hash", entry => { entry.integrity.algorithm = "SHA1" }, /integrity/],
    ["unsafe offset", entry => { entry.offset = "9007199254740992" }, /range/],
    ["negative size", entry => { entry.size = -1 }, /range/],
    ["out-of-bounds offset", entry => { entry.offset = "8400" }, /range/],
    ["nonintegral size", entry => { entry.size = 0.1 }, /range/],
    ["invalid zero offset", entry => { entry.offset = null }, /range/],
  ]) {
    test(`rejects ${label}`, t => {
      const f = fixture(t, { mutate: files => change(files["index.html"]) })
      assert.throws(f.extract, error)
    })
  }
  test("accepts a declared full hash without block hashes", t => {
    const f = fixture(t, { mutate: files => { delete files["index.html"].integrity.blocks } })
    assert.equal(f.extract().legacyPatched, false)
  })
  test("accepts an empty block list for an empty hashed file", t => {
    const f = fixture(t, { mutate: files => { files[".vite"].files.empty.integrity.blocks = [] } })
    assert.equal(f.extract().legacyPatched, false)
  })
  test("finds a contract crossing a read boundary and verifies blocks across those reads", t => {
    const js = " ".repeat(1024 * 1024 - 4) + focus
    const f = fixture(t, { js })
    assert.deepEqual(f.extract().missingFocusContracts, [])
    assert.equal(fs.readFileSync(path.join(f.out, "assets", "app.js"), "utf8"), js)
  })
  for (const [name, entry, error] of [
    ["symlink", { link: "index.html" }, /links/],
    ["unpacked", { unpacked: true, files: {} }, /Unpacked/],
    ...["..", ".", "Q:escape", "/root", "nested/name", "nested\\name", "a\0b", "CON", "nul.txt", "LPT2.dat",
      "name.", "name ", "file:stream"].map(name => [name, { files: {} }, /Unsafe/]),
    ["Assets", { files: {} }, /collision/],
  ]) {
    test(`rejects entry ${JSON.stringify(name)}`, t => {
      const f = fixture(t, { mutate: files => { files[name] = entry } })
      assert.throws(f.extract, error)
    })
  }
  test("rejects linked or unpacked client ancestors", t => {
    for (const [field, value, re] of [["link", "", /links/], ["unpacked", true, /Unpacked/]]) {
      const f = fixture(t, { mutate: (_files, tree) => { tree.files.apps[field] = value } })
      assert.throws(f.extract, re)
    }
  })
  test("refuses a nonempty destination without modifying existing files", t => {
    const f = fixture(t)
    fs.mkdirSync(f.out)
    fs.writeFileSync(path.join(f.out, "index.html"), "keep")
    assert.throws(f.extract, /empty real directory/)
    assert.equal(fs.readFileSync(path.join(f.out, "index.html"), "utf8"), "keep")
  })
  test("reports the legacy marker and refuses a second overlay", t => {
    const f = fixture(t, { html: original.replace("<head>", "<head><!-- t3code-persian-typography:start -->") })
    assert.equal(f.inspect().legacyPatched, true)
    assert.throws(f.extract, /Legacy.*[Rr]estore/)
  })
  test("reports missing contracts by module and accepts a compatible subset", t => {
    const f = fixture(t, { js: focus.replace("work-live", "") })
    assert.deepEqual(f.inspect().missingFocusContracts, ["work-live"])
    assert.deepEqual(f.inspect().missingTypographyContracts, [])
    assert.throws(f.extract, /Missing contracts: work-live/)
    const other = fixture(t, { js: "" })
    extractClient(other.asar, other.out, { typography: true, focus: false })
  })
  test("validates the actual closing head and local script/link assets", t => {
    for (const [html, re] of [
      [original.replace("</head><body>", "<body>"), /closing head/],
      [original.replace("/assets/app.js", "/assets/missing.js"), /Missing local/],
      [original.replace("/assets/base.css", "/assets/missing.css"), /Missing local/],
      [original.replace("/assets/base.css", "/%2e%2e/other.css"), /Unsafe/],
    ]) assert.throws(fixture(t, { html }).extract, re)
  })
  test("extracts the installed client and leaves the entire ASAR byte-identical", {
    skip: !installedAsar || !fs.existsSync(installedAsar) ? "T3 Code is not installed here" : false,
  }, async t => {
    const digest = async () => {
      const result = createHash("sha256")
      for await (const chunk of fs.createReadStream(installedAsar)) result.update(chunk)
      return result.digest("hex")
    }
    const before = await digest()
    const dir = temp(t)
    assert.deepEqual(extractClient(installedAsar, dir), { legacyPatched: false, missingTypographyContracts: [], missingFocusContracts: [] })
    assert(fs.statSync(path.join(dir, "index.html")).isFile())
    assert(fs.statSync(path.join(dir, ".vite")).isDirectory())
    assert.equal(await digest(), before)
  })
}
