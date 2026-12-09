import fs from "node:fs"
import path from "node:path"
import { createHash } from "node:crypto"

process.noAsar = true

const CLIENT = ["apps", "server", "dist", "client"]
const LEGACY = "<!-- t3code-persian-typography:start -->"
const TYPOGRAPHY = [
  "composer-editor", "data-user-message-body", "data-thread-item", "data-timeline-root",
  "--font-sans", "--font-composer",
]
const FOCUS = [
  "data-timeline-row-kind", "data-message-role", "data-message-id", "data-timeline-root",
  "work-live", "turn-fold", "attempt-fold", "assistant-meta", "data-side-chat-pane",
  "side-thread-pane", "t3code:client-settings:v1",
]
const tokens = [...new Set([...TYPOGRAPHY, ...FOCUS])]
const overlap = Math.max(...tokens.map(token => token.length)) - 1
const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value)

function readExact(fd, buffer, length, position) {
  let done = 0
  while (done < length) {
    const n = fs.readSync(fd, buffer, done, length - done, position + done)
    if (!n) throw new Error("Unexpected EOF reading ASAR")
    done += n
  }
}

export function withArchive(file, use) {
  const fd = fs.openSync(file, "r")
  try {
    const { size, mtimeMs } = fs.fstatSync(fd)
    if (!Number.isSafeInteger(size)) throw new Error("Invalid ASAR size")
    return use({ fd, size, mtimeMs, buffer: Buffer.alloc(1024 * 1024) })
  } finally {
    fs.closeSync(fd)
  }
}

function readChunks({ fd, buffer }, position, size, visit) {
  for (let done = 0; done < size;) {
    const length = Math.min(buffer.length, size - done)
    readExact(fd, buffer, length, position + done)
    visit(buffer.subarray(0, length))
    done += length
  }
}

export function archiveHash(source) {
  const hash = createHash("sha256")
  readChunks(source, 0, source.size, chunk => hash.update(chunk))
  return hash.digest("hex")
}

function validateName(name) {
  // Windows also treats trailing dots/spaces and device names with extensions as aliases.
  if (!name || name === "." || name === ".." || /[<>:"/\\|?*\x00-\x1f]/u.test(name)
      || /[. ]$/u.test(name) || /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³]) *(?:\.|$)/iu.test(name)) {
    throw new Error(`Unsafe ASAR path component: ${JSON.stringify(name)}`)
  }
}

function packed(entry) {
  if (!isRecord(entry)) throw new Error("Invalid ASAR entry")
  if (Object.hasOwn(entry, "link")) throw new Error("ASAR links are unsupported")
  if (entry.unpacked) throw new Error("Unpacked ASAR entries are unsupported")
}

function children(entry) {
  packed(entry)
  if (!isRecord(entry.files)) throw new Error("Missing ASAR client directory")
  const seen = new Set()
  for (const name of Object.keys(entry.files)) {
    validateName(name)
    const key = name.toUpperCase()
    if (seen.has(key)) throw new Error(`Case-insensitive ASAR path collision: ${name}`)
    seen.add(key)
  }
  return entry.files
}

function readHeader(source) {
  const prefix = Buffer.alloc(16)
  readExact(source.fd, prefix, 16, 0)
  const headerSize = prefix.readUInt32LE(4)
  const jsonSize = prefix.readUInt32LE(12)
  if (prefix.readUInt32LE(0) !== 4 || headerSize !== 8 + 4 * Math.ceil(jsonSize / 4)
      || prefix.readUInt32LE(8) !== headerSize - 4 || headerSize > source.size - 8
      || jsonSize > 64 * 1024 * 1024) {
    throw new Error("Invalid ASAR Pickle length")
  }
  const bytes = Buffer.alloc(jsonSize)
  readExact(source.fd, bytes, bytes.length, 16)
  let entry = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
  for (const segment of CLIENT) {
    const files = children(entry)
    if (!Object.hasOwn(files, segment)) throw new Error("Missing ASAR client directory")
    entry = files[segment]
  }
  return { entry, dataStart: 8 + headerSize }
}

function integrityVerifier(info, size) {
  if (!isRecord(info) || info.algorithm !== "SHA256" || typeof info.hash !== "string" || !/^[0-9a-f]{64}$/i.test(info.hash)) {
    throw new Error("Invalid ASAR SHA-256 integrity record")
  }
  const { blocks, blockSize } = info
  if (blocks !== undefined && (!Number.isSafeInteger(blockSize) || blockSize < 1
      || !Array.isArray(blocks) || (blocks.length !== Math.ceil(size / blockSize) && !(size === 0 && blocks.length === 1))
      || blocks.some(hash => typeof hash !== "string" || !/^[0-9a-f]{64}$/i.test(hash)))) {
    throw new Error("Invalid ASAR block hashes")
  }
  const full = createHash("sha256")
  let block, used = 0, index = 0
  function finishBlock() {
    if (block.digest("hex") !== blocks[index++].toLowerCase()) throw new Error("ASAR block hash mismatch")
    block = undefined
    used = 0
  }
  return {
    update(chunk) {
      full.update(chunk)
      if (!blocks) return
      for (let pos = 0; pos < chunk.length;) {
        block ??= createHash("sha256")
        const n = Math.min(blockSize - used, chunk.length - pos)
        block.update(chunk.subarray(pos, pos + n))
        used += n
        pos += n
        if (used === blockSize) finishBlock()
      }
    },
    finish() {
      if (blocks?.length && size === 0) block = createHash("sha256")
      if (block) finishBlock()
      if (full.digest("hex") !== info.hash.toLowerCase()) throw new Error("ASAR file hash mismatch")
    },
  }
}

// Inspect opening tags only. Inline script/style text and comments may contain HTML examples.
export function validateIndex(html, hasFile) {
  const tags = /<!--[\s\S]*?(?:-->|$)|<\/?[a-z][\w:-]*(?=[\s/>])(?:[^'">]|"[^"]*"|'[^']*')*>/gi
  let head = -1
  for (let match; (match = tags.exec(html));) {
    const tag = match[0]
    if (/^<\/head\s*>$/i.test(tag) && head < 0) head = match.index
    const type = /^<(script|link|style)(?=[\s/>])/i.exec(tag)?.[1].toLowerCase()
    if (!type) continue
    const attrs = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g
    for (const [, name, double, single, plain] of tag.slice(type.length + 1, -1).matchAll(attrs)) {
      if (name.toLowerCase() !== (type === "script" ? "src" : "href")) continue
      const url = (double ?? single ?? plain ?? "").trim()
      if (url.startsWith("/") && !url.startsWith("//")) {
        const asset = decodeURIComponent(url.slice(1).split(/[?#]/, 1)[0].replaceAll("&amp;", "&"))
        for (const segment of asset.split("/")) validateName(segment)
        if (!hasFile(asset)) throw new Error(`Missing local index.html asset: ${asset}`)
      }
      break
    }
    if (type !== "link") {
      const end = new RegExp(`</${type}\\s*>`, "ig")
      end.lastIndex = tags.lastIndex
      tags.lastIndex = end.exec(html) ? end.lastIndex : html.length
    }
  }
  if (head < 0) throw new Error("Renderer index.html has no closing head tag")
  return head
}

// The caller owns the empty staging directory and discards it on any validation failure.
export function readClient(source, destination, modules = { typography: true, focus: true }) {
  const { entry, dataStart } = readHeader(source)
  const client = children(entry)
  const dataLength = source.size - dataStart
  const names = new Set()
  const pending = new Set(tokens)
  let html, legacyPatched = false
  if (destination) {
    if (!fs.existsSync(destination)) fs.mkdirSync(destination)
    if (!fs.lstatSync(destination).isDirectory() || fs.readdirSync(destination).length) {
      throw new Error("ASAR destination must be an empty real directory")
    }
  }
  function visit(item, name) {
    packed(item)
    const output = destination && path.join(destination, name)
    if (Object.hasOwn(item, "files")) {
      const files = children(item)
      if (output) fs.mkdirSync(output)
      for (const [part, child] of Object.entries(files)) visit(child, name + "/" + part)
      return
    }
    const offset = Number(item.offset)
    if (!(typeof item.offset === "string" && /^\d+$/.test(item.offset) || typeof item.offset === "number")
        || !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(item.size)
        || item.size < 0 || offset > dataLength - item.size) throw new Error(`Invalid ASAR file range: ${name}`)
    const index = name === "index.html"
    if (index && item.size > 16 * 1024 * 1024) throw new Error("Renderer index.html is too large")
    const integrity = Object.hasOwn(item, "integrity") && integrityVerifier(item.integrity, item.size)
    const scan = /^assets\/[^/]+\.(?:js|css)$/.test(name)
    const indexChunks = []
    let tail = ""
    const fd = output ? fs.openSync(output, "wx") : undefined
    try {
      readChunks(source, dataStart + offset, item.size, chunk => {
        if (integrity) integrity.update(chunk)
        if (fd !== undefined) fs.writeFileSync(fd, chunk)
        if (index) indexChunks.push(Buffer.from(chunk))
        if (scan && pending.size) {
          const text = tail + chunk.toString("latin1")
          for (const token of pending) if (text.includes(token)) pending.delete(token)
          tail = text.slice(-overlap)
        }
      })
      if (integrity) integrity.finish()
    } finally {
      if (fd !== undefined) fs.closeSync(fd)
    }
    if (index) {
      html = Buffer.concat(indexChunks).toString("utf8")
      legacyPatched = html.includes(LEGACY)
      if (destination && legacyPatched) {
        throw new Error("Legacy typography patch detected. Restore the original server.asar or reinstall T3 Code, then rebuild.")
      }
    }
    names.add(name)
  }
  if (!Object.hasOwn(client, "index.html") || Object.hasOwn(client["index.html"] ?? {}, "files")) {
    throw new Error("Missing renderer index.html")
  }
  visit(client["index.html"], "index.html")
  try {
    for (const [name, child] of Object.entries(client)) if (name !== "index.html") visit(child, name)
    validateIndex(html, asset => names.has(asset))
  } catch (error) {
    error.legacyPatched = legacyPatched
    throw error
  }
  const missingTypographyContracts = TYPOGRAPHY.filter(token => pending.has(token))
  const missingFocusContracts = FOCUS.filter(token => pending.has(token))
  if (destination) {
    const missing = [...(modules.typography ? missingTypographyContracts : []), ...(modules.focus ? missingFocusContracts : [])]
    if (missing.length) throw new Error(`Unsupported T3 Code client. Missing contracts: ${[...new Set(missing)].join(", ")}`)
  }
  return { legacyPatched, missingTypographyContracts, missingFocusContracts }
}

export function extractClient(file, destination, modules) {
  return withArchive(file, source => readClient(source, destination, modules))
}
