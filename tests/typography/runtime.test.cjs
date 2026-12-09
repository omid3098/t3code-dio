const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const vm = require("node:vm")
const {
  VERSION,
  cleanTechnicalText,
  dominantDirection,
  withPersianFont,
} = require("../../runtime/typography/typography.js")

// --- Pure helper checks (ported from t3code-persian-typography) ---
assert.equal(dominantDirection("T3 Code یک ابزار هوشمند برای برنامه‌نویسی است"), "rtl")
assert.equal(dominantDirection("T3 Code is a fast coding assistant"), "ltr")
assert.equal(dominantDirection("https://example.com/english/path این یک متن فارسی است"), "rtl")
assert.equal(dominantDirection("./fixtures/project این مسیر درست است"), "rtl")
assert.equal(dominantDirection("test@example.com این ایمیل معتبر است"), "rtl")
assert.equal(dominantDirection("commit 3f9a2c1d0b را بررسی کن"), "rtl")
assert.equal(dominantDirection("1234 — ..."), null)
assert.equal(dominantDirection("ab اب"), "rtl")
assert.equal(dominantDirection("This paragraph is mostly English with one فارسی word."), "rtl")
assert.equal(dominantDirection("Run npm test and check the output, then ب"), "rtl")
assert.equal(dominantDirection("Only English here, with a URL https://example.com/فارسی"), "ltr")
assert.equal(cleanTechnicalText("before https://example.com/a after").trim(), "before   after")

const defaultSans = '-apple-system, BlinkMacSystemFont, "Inter Variable", "Segoe UI", system-ui, sans-serif'
assert.equal(withPersianFont(""), `"T3 Persian", ${defaultSans}`)
assert.equal(withPersianFont(null), `"T3 Persian", ${defaultSans}`)
assert.equal(withPersianFont('"Inter", sans-serif'), '"T3 Persian", "Inter", sans-serif')
assert.equal(withPersianFont('"T3 Persian", "Inter"'), '"T3 Persian", "Inter"')

// --- Static source & CSS assertions ---
const root = path.resolve(__dirname, "..", "..")
const runtimeSrc = fs.readFileSync(path.join(root, "runtime", "typography", "typography.js"), "utf8")
const fontCss = fs.readFileSync(path.join(root, "runtime", "fonts", "vazirmatn.css"), "utf8")
const typographyCss = fs.readFileSync(path.join(root, "runtime", "typography", "typography.css"), "utf8")
const focusCss = fs.readFileSync(path.join(root, "runtime", "focus", "focus.css"), "utf8")
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8").replace(/^\uFEFF/, ""))

assert.equal(VERSION, pkg.version, "exported VERSION and package.json version differ")
assert.equal(/const VERSION = "([^"]+)"/.exec(runtimeSrc)[1], pkg.version, "runtime and package versions differ")
assert.match(runtimeSrc, /MutationObserver/)
assert.match(runtimeSrc, /requestAnimationFrame/)
assert.doesNotMatch(runtimeSrc, /setInterval/)
assert.doesNotMatch(runtimeSrc, /fetch\(|XMLHttpRequest|WebSocket|console\./)
assert.match(runtimeSrc, /COMPOSER_SELECTOR = '\[data-testid="composer-editor"\]'/)
assert.match(runtimeSrc, /\.chat-markdown/)
assert.match(runtimeSrc, /\[data-timeline-root\]/)
assert.match(runtimeSrc, /\[data-user-message-body\]/)
assert.match(runtimeSrc, /\[data-markdown-details-summary\], \[data-markdown-details-content\]/)
assert.match(runtimeSrc, /\[data-t3dio-ui\]/)
assert.match(runtimeSrc, /\[data-t3focus-ui\]/)

// The platform packages share one font declaration.
assert.match(fontCss, /^\s*@font-face\s*\{[^{}]*\}\s*$/)
assert.match(fontCss, /url\("\/t3dio\/fonts\/Vazirmatn\.woff2"\)\s+format\("woff2"\)/)
assert.match(fontCss, /font-family:\s*"T3 Persian"/)
assert.match(fontCss, /font-style:\s*normal/)
assert.match(fontCss, /font-weight:\s*100 900/)
assert.match(fontCss, /font-display:\s*swap/)
assert.match(fontCss, /unicode-range:\s*U\+0600-06FF/)
assert.doesNotMatch(typographyCss, /@font-face\b/)
assert.doesNotMatch(focusCss, /@font-face\b/)

// typography.css checks
assert.doesNotMatch(typographyCss, /--font-mono\s*:/)
assert.doesNotMatch(typographyCss, /:root\s*\{/, "typography.css must scope overrides under html[data-t3pt-enabled=\"true\"]")
assert.match(typographyCss, /html\[data-t3pt-enabled="true"\]\s*\{[^}]*--font-sans:/s)
assert.ok(typographyCss.includes(`--font-sans: "T3 Persian", ${defaultSans};`))
assert.match(typographyCss, /:is\(\.chat-markdown,\s*\.composer-tiptap\)\s+\[data-t3pt-direction="rtl"\]:is\(h1,\s*h2,\s*h3,\s*h4,\s*h5,\s*h6\)\s*\{[^}]*line-height:\s*1\.45/s)
assert.match(typographyCss, /:is\(\.chat-markdown,\s*\.composer-tiptap\)\s+\[data-t3pt-direction="rtl"\]:is\(p,\s*li,\s*blockquote,\s*td,\s*th\)[^}]*line-height:\s*1\.7/s)
assert.match(typographyCss, /:is\(ul,\s*ol\)\[data-t3pt-direction="rtl"\]:has\(>\s*li\[dir="ltr"\]\)/)
assert.match(typographyCss, /:is\(ul,\s*ol\)\[data-t3pt-direction="ltr"\]:has\(>\s*li\[dir="rtl"\]\)/)
assert.match(typographyCss, /padding-inline-end:\s*var\(--list-gutter,\s*1\.25rem\)/)
assert.match(typographyCss, /\[data-markdown-details-summary\]\[dir="rtl"\]:not\(\[data-panel-open\]\)\s*>\s*svg\s*\{[^}]*rotate:\s*180deg/s)
assert.match(typographyCss, /\[data-t3pt-label\]\s*\{[^}]*unicode-bidi:\s*isolate/s)
assert.match(typographyCss, /\[data-t3pt-direction\]\s*\{[^}]*text-align:\s*start/s)
assert.match(typographyCss, /\[data-sidebar\][^{]*\[data-slot="sidebar-menu-button"\][^{]*\[data-thread-item\][^{]*header\[data-chat-header\][^{]*\[dir="rtl"\]\s*\{[^}]*text-align:\s*left/s)

// focus.css checks
assert.doesNotMatch(focusCss, /#4da971/i, "focus.css must not contain hardcoded #4da971 dark override")
assert.doesNotMatch(focusCss, /html\.dark\s+\.t3focus-read-btn/)
assert.match(focusCss, /\[aria-pressed="true"\]\s+\.t3focus-count\s*\{[^}]*color:\s*var\(--success-foreground,\s*#15803d\)/s)
assert.match(focusCss, /\.t3focus-read-btn\[aria-pressed="true"\]\s*\{[^}]*color:\s*var\(--success-foreground,\s*#15803d\)/s)
assert.match(focusCss, /\[data-t3dio-main-timeline="true"\]/, "Hide Work rules must be scoped to [data-t3dio-main-timeline=\"true\"]")
assert.match(focusCss, /\[data-side-chat-pane\]/)
assert.match(focusCss, /\[data-testid="side-thread-pane"\]/)
assert.match(focusCss, /\[data-approval-detail\]/)
assert.match(focusCss, /\[data-v2-item-type="approval_request"\]:not\(\[data-work-entry-id\]\)/)
assert.match(focusCss, /max-height:\s*3\.5em/)
assert.doesNotMatch(focusCss, /max-height:\s*3\.35em/)
assert.match(focusCss, /mask-image:\s*linear-gradient\(to bottom,\s*#000 calc\(100% - 18px\),\s*transparent 100%\)/)
assert.doesNotMatch(focusCss, /mask-image:[^;]*to (?:left|right)/i)
assert.match(focusCss, /\.t3focus-unread-pill\s*\{[^}]*font-size:\s*12px[^}]*height:\s*16px/s)
assert.match(focusCss, /\.t3focus-unread-pill\[hidden\]\s*\{[^}]*display:\s*none !important/s)
assert.match(focusCss, /\.t3focus-divider\s*\{[^}]*height:\s*1px[^}]*margin:\s*4px 0[^}]*background:\s*var\(--border/s)
assert.match(focusCss, /\.t3focus-read-btn,\s*\.t3focus-collapse-btn\s*\{[^}]*padding:\s*0 8px/s)
assert.doesNotMatch(focusCss, /\.t3focus-collapse-btn\s*\{[^}]*padding:\s*0 4px/s)
assert.match(focusCss, /\[data-t3focus-control="fallback-actions"\]/, "focus.css must align with Slice 1 data-t3focus-control selectors")
assert.doesNotMatch(focusCss, /\[data-t3focus-ui="fallback-actions"\]/)
assert.match(focusCss, /"T3 Persian"/)
assert.match(focusCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)/)
assert.match(focusCss, /html\[lang\^="fa"\][^{]*\.t3focus-switch::after/)

// --- Minimal DOM + VM runtime test harness ---
function toKebab(str) {
  return str.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase())
}

function splitTopLevel(str, sep) {
  const out = []
  let depth = 0
  let quote = ""
  let start = 0
  for (let i = 0; i < str.length; i++) {
    const ch = str[i]
    if (quote) {
      if (ch === quote) quote = ""
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === "(" || ch === "[") depth++
    else if (ch === ")" || ch === "]") depth--
    else if (depth === 0 && ch === sep) {
      out.push(str.slice(start, i).trim())
      start = i + 1
    }
  }
  const tail = str.slice(start).trim()
  if (tail) out.push(tail)
  return out
}

function splitDescendant(selector) {
  const parts = []
  let depth = 0
  let quote = ""
  let cur = ""
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]
    if (quote) {
      cur += ch
      if (ch === quote) quote = ""
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      cur += ch
      continue
    }
    if (ch === "(" || ch === "[") {
      depth++
      cur += ch
      continue
    }
    if (ch === ")" || ch === "]") {
      depth--
      cur += ch
      continue
    }
    if (depth === 0 && /\s/.test(ch)) {
      if (cur) {
        parts.push(cur)
        cur = ""
      }
      continue
    }
    cur += ch
  }
  if (cur) parts.push(cur)
  return parts
}

function matchCompound(el, sel) {
  let rest = sel.trim()
  if (!rest) return false
  if (rest.startsWith(":is(") && rest.endsWith(")")) {
    return splitTopLevel(rest.slice(4, -1), ",").some((part) => matchSelector(el, part))
  }
  const notMatch = rest.match(/:not\(([^)]+)\)/g)
  if (notMatch) {
    for (const nm of notMatch) {
      const inner = nm.slice(5, -1)
      if (matchCompound(el, inner)) return false
      rest = rest.replace(nm, "")
    }
  }
  const tagMatch = rest.match(/^[a-zA-Z0-9_-]+/)
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toUpperCase()) return false
    rest = rest.slice(tagMatch[0].length)
  }
  const classMatches = rest.match(/\.[a-zA-Z0-9_-]+/g) || []
  for (const cm of classMatches) {
    const cls = cm.slice(1)
    const list = (el.getAttribute("class") || "").split(/\s+/).filter(Boolean)
    if (!list.includes(cls)) return false
    rest = rest.replace(cm, "")
  }
  const attrRegex = /\[([^\]=]+)(?:="([^"]*)")?\]/g
  let m
  while ((m = attrRegex.exec(rest))) {
    const attrName = m[1]
    const attrVal = m[2]
    if (attrVal === undefined) {
      if (!el.hasAttribute(attrName)) return false
    } else if (el.getAttribute(attrName) !== attrVal) {
      return false
    }
  }
  return true
}

function matchSelector(el, selector) {
  return splitTopLevel(selector, ",").some((branch) => {
    const tokens = splitDescendant(branch)
    if (tokens.length === 0) return false
    if (!matchCompound(el, tokens[tokens.length - 1])) return false
    let cur = el.parentElement
    for (let i = tokens.length - 2; i >= 0; i--) {
      let matched = false
      while (cur) {
        if (matchCompound(cur, tokens[i])) {
          matched = true
          cur = cur.parentElement
          break
        }
        cur = cur.parentElement
      }
      if (!matched) return false
    }
    return true
  })
}

class FakeTextNode {
  constructor(data, parentElement) {
    this.nodeType = 3
    this.data = String(data)
    this.parentElement = parentElement || null
  }
  get textContent() {
    return this.data
  }
}

class FakeStyle {
  constructor(onMutate) {
    this._map = new Map()
    this._priorities = new Map()
    this._onMutate = onMutate
    this.writes = 0
  }
  getPropertyValue(name) {
    return this._map.get(name) || ""
  }
  getPropertyPriority(name) {
    return this._priorities.get(name) || ""
  }
  setProperty(name, value, priority = "") {
    this.writes++
    this._map.set(name, String(value))
    this._priorities.set(name, priority)
    this._onMutate?.()
  }
  removeProperty(name) {
    if (this._map.has(name)) {
      this.writes++
      this._map.delete(name)
      this._priorities.delete(name)
      this._onMutate?.()
    }
  }
}

class FakeElement {
  constructor(tagName, doc, display = "block") {
    this.nodeType = 1
    this.tagName = tagName.toUpperCase()
    this.ownerDocument = doc
    this.parentElement = null
    this.childNodes = []
    this.attributes = new Map()
    this.display = display
    this.attrWrites = 0
    this.style = new FakeStyle(() => doc._notifyStyle(this))
    this.dataset = new Proxy(
      {},
      {
        get: (_, prop) => this.attributes.get("data-" + toKebab(String(prop))),
        set: (_, prop, val) => {
          this.setAttribute("data-" + toKebab(String(prop)), String(val))
          return true
        },
        deleteProperty: (_, prop) => {
          this.removeAttribute("data-" + toKebab(String(prop)))
          return true
        },
      }
    )
  }
  get isConnected() {
    let cur = this
    while (cur) {
      if (cur === this.ownerDocument.documentElement) return true
      cur = cur.parentElement
    }
    return false
  }
  get children() {
    return this.childNodes.filter((n) => n.nodeType === 1)
  }
  get textContent() {
    return this.childNodes.map((n) => n.textContent).join("")
  }
  set textContent(val) {
    this.childNodes = []
    const text = String(val)
    if (text) this.childNodes.push(new FakeTextNode(text, this))
  }
  appendChild(child) {
    if (child.parentElement) child.remove?.()
    child.parentElement = this
    this.childNodes.push(child)
    return child
  }
  remove() {
    if (!this.parentElement) return
    const idx = this.parentElement.childNodes.indexOf(this)
    if (idx >= 0) this.parentElement.childNodes.splice(idx, 1)
    this.parentElement = null
  }
  setAttribute(name, val) {
    this.attrWrites++
    this.attributes.set(name, String(val))
  }
  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null
  }
  hasAttribute(name) {
    return this.attributes.has(name)
  }
  removeAttribute(name) {
    if (this.attributes.has(name)) {
      this.attrWrites++
      this.attributes.delete(name)
    }
  }
  cloneNode(deep) {
    const c = new FakeElement(this.tagName, this.ownerDocument, this.display)
    for (const [k, v] of this.attributes.entries()) c.attributes.set(k, v)
    if (deep) {
      for (const ch of this.childNodes) {
        if (ch.nodeType === 3) c.appendChild(new FakeTextNode(ch.data, c))
        else c.appendChild(ch.cloneNode(true))
      }
    }
    return c
  }
  matches(selector) {
    return matchSelector(this, selector)
  }
  closest(selector) {
    let cur = this
    while (cur) {
      if (cur.matches(selector)) return cur
      cur = cur.parentElement
    }
    return null
  }
  querySelectorAll(selector) {
    const out = []
    const walk = (node) => {
      for (const ch of node.children) {
        if (ch.matches(selector)) out.push(ch)
        walk(ch)
      }
    }
    walk(this)
    return out
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null
  }
}

function createDomHarness(options = {}) {
  const storageMap = new Map(Object.entries(options.localStorage || {}))
  const winListeners = new Map()
  const docListeners = new Map()
  const fontListeners = new Map()
  const observers = []

  const doc = {
    documentElement: null,
    body: null,
    fonts: {
      addEventListener(type, fn) {
        if (!fontListeners.has(type)) fontListeners.set(type, new Set())
        fontListeners.get(type).add(fn)
      },
      removeEventListener(type, fn) {
        fontListeners.get(type)?.delete(fn)
      },
    },
    _notifyStyle(target) {
      for (const obs of observers) {
        if (obs.active && obs.target === target && obs.options?.attributeFilter?.includes("style")) {
          obs.callback([{ type: "attributes", target, attributeName: "style", addedNodes: [] }])
        }
      }
    },
    createElement(tag, display) {
      return new FakeElement(tag, doc, display)
    },
    createTextNode(text) {
      return new FakeTextNode(text, null)
    },
    createTreeWalker(rootEl) {
      const nodes = []
      const walk = (node) => {
        for (const ch of node.childNodes) {
          if (ch.nodeType === 3) nodes.push(ch)
          else if (ch.nodeType === 1) walk(ch)
        }
      }
      walk(rootEl)
      let i = 0
      return {
        nextNode() {
          return i < nodes.length ? nodes[i++] : null
        },
      }
    },
    querySelectorAll(sel) {
      return this.documentElement.querySelectorAll(sel)
    },
    querySelector(sel) {
      return this.documentElement.querySelector(sel)
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set())
      docListeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn)
    },
  }

  const html = doc.createElement("html")
  const body = doc.createElement("body")
  html.appendChild(body)
  doc.documentElement = html
  doc.body = body

  if (options.initialFontSans) html.style.setProperty("--font-sans", options.initialFontSans, "important")
  if (options.initialFontComposer) html.style.setProperty("--font-composer", options.initialFontComposer)
  html.style.writes = 0

  const localStorage = {
    getItem(k) {
      return storageMap.has(k) ? storageMap.get(k) : null
    },
    setItem(k, v) {
      storageMap.set(k, String(v))
    },
    removeItem(k) {
      storageMap.delete(k)
    },
  }

  class MockMutationObserver {
    constructor(callback) {
      this.callback = callback
      this.active = false
      this.target = null
      this.options = null
      observers.push(this)
    }
    observe(target, opts) {
      this.active = true
      this.target = target
      this.options = opts
    }
    disconnect() {
      this.active = false
    }
  }

  let rafId = 1
  const pendingRafs = new Map()
  const sandbox = {
    document: doc,
    localStorage,
    Node: { ELEMENT_NODE: 1 },
    NodeFilter: { SHOW_TEXT: 4 },
    MutationObserver: MockMutationObserver,
    getComputedStyle(el) {
      return {
        display: el.display || "block",
        getPropertyValue(prop) {
          if (el === html && prop === "--font-sans") {
            return html.style.getPropertyValue(prop) ||
              (html.dataset.t3ptEnabled === "true" ? `"T3 Persian", ${defaultSans}` : options.computedFontSans || "")
          }
          return ""
        },
      }
    },
    requestAnimationFrame(fn) {
      const id = rafId++
      pendingRafs.set(id, fn)
      return id
    },
    cancelAnimationFrame(id) {
      pendingRafs.delete(id)
    },
    setTimeout,
    clearTimeout,
    window: null,
  }
  sandbox.window = {
    localStorage,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set())
      winListeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn)
    },
    dispatchEvent(event) {
      for (const fn of winListeners.get(event.type) || []) fn(event)
    },
  }
  sandbox.globalThis = sandbox

  return {
    sandbox,
    doc,
    html,
    body,
    localStorage,
    observers,
    docListeners,
    fontListeners,
    runRuntime() {
      vm.runInNewContext(runtimeSrc, sandbox)
      return sandbox.T3DioTypography
    },
    flushRaf() {
      for (const [id, fn] of [...pendingRafs.entries()]) {
        pendingRafs.delete(id)
        fn()
      }
    },
  }
}

// --- DOM Test 1: Prose, headings, details, mixed lists, code, composer, labels, Dio UI exclusion ---
{
  const h = createDomHarness({
    initialFontSans: '"Inter", sans-serif',
    initialFontComposer: '"Georgia", serif',
  })

  const timeline = h.doc.createElement("div")
  timeline.setAttribute("data-timeline-root", "true")
  const md = h.doc.createElement("div")
  md.setAttribute("class", "chat-markdown")
  timeline.appendChild(md)

  const h2 = h.doc.createElement("h2")
  h2.textContent = "تیتر فارسی گزارش"
  md.appendChild(h2)

  const pMixed = h.doc.createElement("p")
  pMixed.textContent = "این یک پاراگراف با T3 Code و "
  const inlineCode = h.doc.createElement("code", "inline")
  inlineCode.textContent = "const فارسی = 1"
  pMixed.appendChild(inlineCode)
  md.appendChild(pMixed)

  const pTechEn = h.doc.createElement("p")
  pTechEn.textContent = "Check https://example.com/فارسی and commit 3f9a2c1d0b now."
  md.appendChild(pTechEn)

  const pExistingDir = h.doc.createElement("p")
  pExistingDir.setAttribute("dir", "ltr")
  pExistingDir.textContent = "متن فارسی با جهت قفل‌شده"
  md.appendChild(pExistingDir)

  const ul = h.doc.createElement("ul")
  const liFa = h.doc.createElement("li")
  liFa.textContent = "آیتم اول فارسی"
  const liEn = h.doc.createElement("li")
  liEn.textContent = "Second item in English"
  ul.appendChild(liFa)
  ul.appendChild(liEn)
  md.appendChild(ul)

  const detailsSummary = h.doc.createElement("button")
  detailsSummary.setAttribute("data-markdown-details-summary", "true")
  detailsSummary.textContent = "جزئیات بیشتر"
  const detailsContent = h.doc.createElement("div")
  detailsContent.setAttribute("data-markdown-details-content", "true")
  detailsContent.textContent = "متن داخل بخش جمع‌شونده"
  md.appendChild(detailsSummary)
  md.appendChild(detailsContent)

  const composer = h.doc.createElement("div")
  composer.setAttribute("data-testid", "composer-editor")
  composer.setAttribute("contenteditable", "true")
  const composerInnerP = h.doc.createElement("p")
  composerInnerP.textContent = "سلام از ادیتور"
  composer.appendChild(composerInnerP)
  h.body.appendChild(composer)

  const plainLabel = h.doc.createElement("span", "inline")
  plainLabel.textContent = "عنوان ترد فارسی"
  h.body.appendChild(plainLabel)

  const flexLabel = h.doc.createElement("div", "flex")
  flexLabel.textContent = "ردیف فلکس فارسی"
  h.body.appendChild(flexLabel)

  const searchInput = h.doc.createElement("input")
  searchInput.setAttribute("type", "search")
  h.body.appendChild(searchInput)

  // Dio Mode UI elements (both outside and inside timeline) MUST be skipped completely.
  const dioPopover = h.doc.createElement("div")
  dioPopover.setAttribute("data-t3focus-ui", "true")
  dioPopover.setAttribute("data-t3dio-ui", "true")
  const dioSwitchLabel = h.doc.createElement("span", "inline")
  dioSwitchLabel.textContent = "تایپوگرافی فارسی"
  const dioInput = h.doc.createElement("input")
  dioInput.setAttribute("type", "text")
  dioPopover.appendChild(dioSwitchLabel)
  dioPopover.appendChild(dioInput)
  h.body.appendChild(dioPopover)

  const dioPanel = h.doc.createElement("div")
  dioPanel.setAttribute("data-t3dio-ui", "true")
  const dioPanelText = h.doc.createElement("span", "inline")
  dioPanelText.textContent = "تنظیمات Dio Mode"
  dioPanel.appendChild(dioPanelText)
  h.body.appendChild(dioPanel)

  const inlineReadBtn = h.doc.createElement("button", "inline")
  inlineReadBtn.setAttribute("data-t3focus-ui", "true")
  const inlineReadSpan = h.doc.createElement("span", "inline")
  inlineReadSpan.textContent = "خوندمش"
  inlineReadBtn.appendChild(inlineReadSpan)
  timeline.appendChild(inlineReadBtn)

  h.body.appendChild(timeline)

  const api = h.runRuntime()
  assert.ok(api, "T3DioTypography must be exposed on globalThis")
  assert.equal(api.VERSION, "1.0.0")
  assert.equal(api.isEnabled(), true)
  assert.equal(h.html.dataset.t3ptEnabled, "true")
  assert.equal(h.html.style.getPropertyValue("--font-sans"), '"T3 Persian", "Inter", sans-serif')
  assert.equal(h.html.style.getPropertyPriority("--font-sans"), "important")
  assert.equal(h.html.style.getPropertyValue("--font-composer"), '"T3 Persian", "Georgia", serif')

  // Verify prose, details, mixed list, composer, labels, inputs
  assert.equal(h2.getAttribute("dir"), "rtl")
  assert.equal(h2.dataset.t3ptDirection, "rtl")
  assert.equal(pMixed.getAttribute("dir"), "rtl")
  assert.equal(inlineCode.hasAttribute("dir"), false, "inline code must not be mutated")
  assert.equal(inlineCode.hasAttribute("data-t3pt-label"), false)
  assert.equal(pTechEn.getAttribute("dir"), "ltr", "URL with Persian path must not flip English paragraph to RTL")
  assert.equal(pExistingDir.getAttribute("dir"), "ltr", "pre-existing dir attribute must be respected")
  assert.equal(pExistingDir.hasAttribute("data-t3pt-direction"), false)
  assert.equal(ul.getAttribute("dir"), "rtl")
  assert.equal(ul.dataset.t3ptDirection, "rtl")
  assert.equal(liFa.getAttribute("dir"), "rtl")
  assert.equal(liFa.dataset.t3ptDirection, "rtl")
  assert.equal(liEn.getAttribute("dir"), "ltr")
  assert.equal(liEn.dataset.t3ptDirection, "ltr")
  assert.equal(detailsSummary.getAttribute("dir"), "rtl")
  assert.equal(detailsContent.getAttribute("dir"), "rtl")
  assert.equal(composer.getAttribute("dir"), "rtl")
  assert.equal(composerInnerP.hasAttribute("dir"), false, "contenteditable inner nodes must stay untouched")
  assert.equal(plainLabel.getAttribute("dir"), "rtl")
  assert.equal(plainLabel.dataset.t3ptLabel, "rtl")
  assert.equal(flexLabel.hasAttribute("dir"), false, "flex containers must not be treated as labels")
  assert.equal(searchInput.getAttribute("dir"), "auto")

  // Verify [data-t3dio-ui] and [data-t3focus-ui] are never mutated
  for (const el of [dioPopover, dioSwitchLabel, dioInput, dioPanel, dioPanelText, inlineReadBtn, inlineReadSpan]) {
    assert.equal(el.hasAttribute("dir"), false, "Dio UI element must not receive dir")
    assert.equal(el.hasAttribute("data-t3pt-direction"), false)
    assert.equal(el.hasAttribute("data-t3pt-label"), false)
    assert.equal(el.hasAttribute("data-t3pt-input"), false)
  }

  // Idempotency: second syncNow must not perform redundant DOM/style writes
  const beforeStyleWrites = h.html.style.writes
  const beforeAttrWrites = h2.attrWrites + pMixed.attrWrites + plainLabel.attrWrites + searchInput.attrWrites
  api.syncNow()
  assert.equal(h.html.style.writes, beforeStyleWrites, "syncNow must not rewrite unchanged CSS variables")
  assert.equal(
    h2.attrWrites + pMixed.attrWrites + plainLabel.attrWrites + searchInput.attrWrites,
    beforeAttrWrites,
    "syncNow must not rewrite unchanged attributes"
  )

  // Disable: cleanly disconnects observers, restores fonts, strips data-t3pt-*, restores dir
  api.disable()
  assert.equal(api.isEnabled(), false)
  assert.equal(h.html.hasAttribute("data-t3pt-enabled"), false)
  assert.equal(h.html.style.getPropertyValue("--font-sans"), '"Inter", sans-serif')
  assert.equal(h.html.style.getPropertyPriority("--font-sans"), "important")
  assert.equal(h.html.style.getPropertyValue("--font-composer"), '"Georgia", serif')
  assert.equal(h.observers.every((o) => !o.active), true, "all MutationObservers must disconnect on disable")
  assert.equal(h.docListeners.get("input")?.size || 0, 0, "input listener must detach on disable")
  assert.equal(h.fontListeners.get("loadingdone")?.size || 0, 0, "font listener must detach on disable")
  assert.equal(
    h.doc.querySelectorAll("[data-t3pt-direction], [data-t3pt-label], [data-t3pt-input]").length,
    0,
    "disable() must leave zero data-t3pt-* attributes"
  )
  assert.equal(h2.hasAttribute("dir"), false)
  assert.equal(pMixed.hasAttribute("dir"), false)
  assert.equal(plainLabel.hasAttribute("dir"), false)
  assert.equal(searchInput.hasAttribute("dir"), false)
  assert.equal(pExistingDir.getAttribute("dir"), "ltr", "original pre-existing dir must remain after disable")

  // Re-enable works cleanly
  api.enable()
  assert.equal(api.isEnabled(), true)
  assert.equal(h.html.dataset.t3ptEnabled, "true")
  assert.equal(h.html.style.getPropertyValue("--font-sans"), '"T3 Persian", "Inter", sans-serif')
  assert.equal(h2.getAttribute("dir"), "rtl")
}

// --- DOM Test 2: Unset inline fonts, runtime font updates, and live settings/storage events ---
{
  const h = createDomHarness({
    localStorage: { "t3focus:settings": JSON.stringify({ persianTypography: false }) },
    computedFontSans: '"Geist", sans-serif',
  })
  const md = h.doc.createElement("div")
  md.setAttribute("class", "chat-markdown")
  const p = h.doc.createElement("p")
  p.textContent = "سلام دنیا"
  md.appendChild(p)
  h.body.appendChild(md)

  // Starts disabled when persianTypography === false
  const api = h.runRuntime()
  assert.equal(api.isEnabled(), false)
  assert.equal(h.html.hasAttribute("data-t3pt-enabled"), false)
  assert.equal(h.html.style.getPropertyValue("--font-sans"), "")
  assert.equal(p.hasAttribute("dir"), false)

  // Live toggle ON via t3dio:settings-changed CustomEvent
  h.sandbox.window.dispatchEvent({
    type: "t3dio:settings-changed",
    detail: { hideWork: true, persianTypography: true },
  })
  assert.equal(api.isEnabled(), true)
  assert.equal(h.html.dataset.t3ptEnabled, "true")
  assert.equal(h.html.style.getPropertyValue("--font-sans"), '"T3 Persian", "Geist", sans-serif')
  assert.equal(h.html.style.getPropertyValue("--font-composer"), "")
  assert.equal(p.getAttribute("dir"), "rtl")

  // Disabling when inline --font-sans was originally unset removes the inline property cleanly
  h.sandbox.window.dispatchEvent({
    type: "t3dio:settings-changed",
    detail: { persianTypography: false },
  })
  assert.equal(api.isEnabled(), false)
  assert.equal(h.html.style.getPropertyValue("--font-sans"), "", "synthesized inline --font-sans must be removed on disable")
  assert.equal(p.hasAttribute("dir"), false)

  // Live toggle ON via storage event, then host changes --font-sans inline while enabled
  h.sandbox.window.dispatchEvent({
    type: "storage",
    key: "t3focus:settings",
    newValue: JSON.stringify({ persianTypography: true }),
  })
  assert.equal(api.isEnabled(), true)
  h.html.style.setProperty("--font-sans", '"DM Sans", sans-serif')
  assert.equal(h.html.style.getPropertyValue("--font-sans"), '"T3 Persian", "DM Sans", sans-serif')

  // Disabling preserves the host's newly chosen inline font instead of wiping it
  h.sandbox.window.dispatchEvent({
    type: "storage",
    key: "t3focus:settings",
    newValue: JSON.stringify({ persianTypography: false }),
  })
  assert.equal(api.isEnabled(), false)
  assert.equal(h.html.style.getPropertyValue("--font-sans"), '"DM Sans", sans-serif')

  // Unrelated storage key does not toggle state
  h.sandbox.window.dispatchEvent({
    type: "storage",
    key: "other:key",
    newValue: JSON.stringify({ persianTypography: true }),
  })
  assert.equal(api.isEnabled(), false)

  // Event without detail falls back to reading localStorage
  h.localStorage.setItem("t3focus:settings", JSON.stringify({ persianTypography: true }))
  h.sandbox.window.dispatchEvent({ type: "t3dio:settings-changed" })
  assert.equal(api.isEnabled(), true)
}

// T3 loads its main stylesheet late and sets selected fonts inline.
{
  const options = {}
  const h = createDomHarness(options)
  const computedSans = () => h.sandbox.getComputedStyle(h.html).getPropertyValue("--font-sans")
  const api = h.runRuntime()
  assert.equal(computedSans(), `"T3 Persian", ${defaultSans}`)

  const stylesheet = h.doc.createElement("link")
  stylesheet.setAttribute("rel", "stylesheet")
  const stylesheetLoaded = () => {
    for (const listener of h.docListeners.get("load") || []) listener({ target: stylesheet })
  }
  for (const stack of [defaultSans, `"Example Sans",  ${defaultSans}`]) {
    options.computedFontSans = stack
    stylesheetLoaded()
    assert.equal(computedSans(), `"T3 Persian", ${stack}`)
    api.disable()
    assert.equal(computedSans(), stack)
    assert.equal(h.html.style.getPropertyValue("--font-sans"), "")
    api.enable()
    assert.equal(computedSans(), `"T3 Persian", ${stack}`)
  }

  const selectedSans = `"DM Sans", ${defaultSans}`
  h.html.style.setProperty("--font-sans", selectedSans, "important")
  stylesheetLoaded()
  assert.equal(computedSans(), `"T3 Persian", ${selectedSans}`)
  api.disable()
  assert.equal(computedSans(), selectedSans)
  assert.equal(h.html.style.getPropertyPriority("--font-sans"), "important")
}

// --- DOM Test 3: Malformed settings JSON still enables safely by default ---
{
  const h = createDomHarness({
    localStorage: { "t3focus:settings": "{not-valid-json" },
  })
  const api = h.runRuntime()
  assert.equal(api.isEnabled(), true)
  assert.equal(h.html.dataset.t3ptEnabled, "true")
}

// Standalone installs stay enabled even when the last Dio Mode setting was off.
for (const useCurrentScript of [true, false]) {
  const stored = JSON.stringify({ persianTypography: false })
  const h = createDomHarness({ localStorage: { "t3focus:settings": stored } })
  const script = h.doc.createElement("script")
  script.setAttribute("data-t3dio-typography-only", "true")
  if (useCurrentScript) h.doc.currentScript = script
  else h.body.appendChild(script)

  const api = h.runRuntime()
  assert.equal(api.isEnabled(), true)
  assert.equal(h.html.dataset.t3ptEnabled, "true")
  h.sandbox.window.dispatchEvent({ type: "storage", key: "t3focus:settings", newValue: stored })
  assert.equal(api.isEnabled(), true)
  assert.equal(h.localStorage.getItem("t3focus:settings"), stored)
}

console.log("All typography runtime and unified CSS checks passed.")
