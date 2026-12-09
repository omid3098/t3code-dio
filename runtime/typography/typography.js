;(function (root) {
  "use strict"

  const VERSION = "1.0.0"
  const FONT_FAMILY = '"T3 Persian"'
  const DEFAULT_SANS = '-apple-system, BlinkMacSystemFont, "Inter Variable", "Segoe UI", system-ui, sans-serif'
  const SETTINGS_KEY = "t3focus:settings"
  const SETTINGS_EVENT = "t3dio:settings-changed"
  const HAS_RTL_LETTER = /\p{Script=Arabic}/u
  const LTR_LETTERS = /\p{Script=Latin}/u
  const TECHNICAL_TOKEN = /(?:https?:\/\/|www\.)\S+|(?:[A-Za-z]:[\\/]|\.{0,2}[\\/])\S+|\b\S+@\S+\.\S+\b|\b[0-9a-f]{7,}\b/giu
  const EXCLUDED_SELECTOR = [
    "pre",
    "code",
    "kbd",
    "samp",
    "svg",
    "script",
    "style",
    ".katex",
    ".xterm",
    ".chat-markdown-codeblock",
    "[data-thread-terminal-drawer]",
    "[data-t3dio-ui]",
    "[data-t3focus-ui]",
  ].join(", ")
  const COMPOSER_SELECTOR = '[data-testid="composer-editor"]'
  // Prose blocks are managed only inside chat content; elsewhere the UI shell
  // keeps its layout and only Persian labels are isolated.
  const PROSE_SCOPES = [".chat-markdown", "[data-timeline-root]"]
  // List items and table cells get their own direction, line by line. T3 draws
  // an HTML <details> as its own collapsible: a flex button title and a panel.
  const PROSE_TAGS =
    "p, h1, h2, h3, h4, h5, h6, blockquote, ul, ol, li, table, th, td, dt, dd, " +
    "[data-markdown-details-summary], [data-markdown-details-content]"
  const BLOCK_SELECTOR = [
    ...PROSE_SCOPES.map((scope) => `${scope} :is(${PROSE_TAGS})`),
    "[data-user-message-body]",
    COMPOSER_SELECTOR,
  ].join(", ")
  const CONTAINER_SELECTOR = "[data-user-message-body]"
  const NESTED_BLOCK_SELECTOR = "p, ul, ol, h1, h2, h3, h4, h5, h6, blockquote, table, pre"
  const PHRASING_TAGS = new Set([
    "A", "ABBR", "B", "BDI", "BDO", "BR", "CITE", "CODE", "DFN", "EM", "I", "KBD",
    "MARK", "Q", "S", "SAMP", "SMALL", "SPAN", "STRONG", "SUB", "SUP", "TIME", "U", "WBR",
  ])
  const TEXT_INPUT_SELECTOR = 'textarea, input:not([type]), input[type="text"], input[type="search"]'
  const MANAGED_ATTR_SELECTOR = "[data-t3pt-direction], [data-t3pt-label], [data-t3pt-input]"

  function cleanTechnicalText(text) {
    return String(text ?? "").replace(TECHNICAL_TOKEN, " ")
  }

  // Any Persian letter makes the block RTL, however much English it holds.
  function dominantDirection(text) {
    const readable = cleanTechnicalText(text)
    if (HAS_RTL_LETTER.test(readable)) return "rtl"
    return LTR_LETTERS.test(readable) ? "ltr" : null
  }

  // Put the Persian face first; its unicode-range keeps Latin text on the
  // user's own font.
  function withPersianFont(stack) {
    const value = (stack ?? "").trim()
    if (value.startsWith(FONT_FAMILY)) return value
    return `${FONT_FAMILY}, ${value || DEFAULT_SANS}`
  }

  function stripPersianFont(stack) {
    const value = (stack ?? "").trim()
    if (!value.startsWith(FONT_FAMILY)) return value
    return value.slice(FONT_FAMILY.length).replace(/^\s*,\s*/, "").trim()
  }

  const pureApi = { VERSION, cleanTechnicalText, dominantDirection, withPersianFont }
  if (typeof module === "object" && module.exports) {
    module.exports = pureApi
    return
  }
  if (!root.document?.documentElement) return
  if (root.T3DioTypography?.VERSION === VERSION) return

  const document = root.document
  const typographyOnly =
    document.currentScript?.getAttribute?.("data-t3dio-typography-only") === "true" ||
    Boolean(document.querySelector?.('script[data-t3dio-typography-only="true"]'))
  const html = document.documentElement
  const win = root.window || root
  const ELEMENT_NODE = typeof root.Node === "object" && root.Node ? root.Node.ELEMENT_NODE : 1
  const SHOW_TEXT = typeof root.NodeFilter === "object" && root.NodeFilter ? root.NodeFilter.SHOW_TEXT : 4
  const scheduleFrame =
    typeof root.requestAnimationFrame === "function"
      ? (fn) => root.requestAnimationFrame(fn)
      : (fn) => root.setTimeout(fn, 0)
  const cancelFrame =
    typeof root.cancelAnimationFrame === "function"
      ? (id) => root.cancelAnimationFrame(id)
      : (id) => root.clearTimeout(id)

  const originals = new WeakMap()
  const injectedDefaultFonts = new Set()
  const dirty = new Set()
  let enabled = false
  let frame = 0
  let domObserved = false
  let waitingForBody = false

  function readStorage() {
    try {
      const storage = win?.localStorage ?? root.localStorage
      if (storage && typeof storage.getItem === "function") return storage
    } catch {
      // Storage may be blocked in restricted contexts; fall back to enabled.
    }
    return null
  }

  function parsePersianSetting(raw) {
    if (typeof raw !== "string" || !raw) return true
    try {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === "object" && parsed.persianTypography === false) {
        return false
      }
    } catch {
      // Malformed JSON never disables typography.
    }
    return true
  }

  function readEnabledFromSettings() {
    const storage = readStorage()
    if (!storage) return true
    try {
      return parsePersianSetting(storage.getItem(SETTINGS_KEY))
    } catch {
      return true
    }
  }

  function readStockSans() {
    if (typeof root.getComputedStyle !== "function") return ""
    // The fallback rule masks the host stylesheet while this marker is set.
    html.removeAttribute("data-t3pt-enabled")
    try {
      return root.getComputedStyle(html)?.getPropertyValue?.("--font-sans") ?? ""
    } catch {
      return ""
    } finally {
      html.dataset.t3ptEnabled = "true"
    }
  }

  function ensureFontStack() {
    if (!enabled || !html.style) return
    for (const name of ["--font-sans", "--font-composer"]) {
      const current = (html.style.getPropertyValue(name) ?? "").trim()
      // An unset composer font already follows --font-sans.
      if (name === "--font-composer" && !current) continue
      if (!current) {
        injectedDefaultFonts.add(name)
        html.style.setProperty(name, withPersianFont(readStockSans()))
        continue
      }
      if (!current.startsWith(FONT_FAMILY)) {
        // Host app explicitly set an inline font value; preserve it on disable.
        injectedDefaultFonts.delete(name)
      }
      const wanted = withPersianFont(current)
      if (current !== wanted) html.style.setProperty(name, wanted, html.style.getPropertyPriority(name))
    }
  }

  function restoreFontStack() {
    if (!html.style) return
    for (const name of ["--font-sans", "--font-composer"]) {
      const current = (html.style.getPropertyValue(name) ?? "").trim()
      if (injectedDefaultFonts.has(name)) {
        injectedDefaultFonts.delete(name)
        if (current && current.startsWith(FONT_FAMILY)) {
          html.style.removeProperty(name)
        }
        continue
      }
      if (!current || !current.startsWith(FONT_FAMILY)) continue
      const restored = stripPersianFont(current)
      if (restored) {
        if (current !== restored) html.style.setProperty(name, restored, html.style.getPropertyPriority(name))
      } else {
        html.style.removeProperty(name)
      }
    }
  }

  function isExcluded(element) {
    if (!element || typeof element.closest !== "function") return true
    if (element.closest(EXCLUDED_SELECTOR)) return true
    // Leave rich-text editor internals to the editor; only its root is managed.
    const editable = element.closest('[contenteditable="true"]')
    return editable !== null && !element.matches(COMPOSER_SELECTOR)
  }

  function readableText(element) {
    const clone = element.cloneNode(true)
    for (const excluded of clone.querySelectorAll(EXCLUDED_SELECTOR)) excluded.remove()
    return clone.textContent ?? ""
  }

  function remember(element) {
    if (originals.has(element)) return
    originals.set(element, {
      hadDir: element.hasAttribute("dir"),
      dir: element.getAttribute("dir"),
    })
  }

  function restore(element) {
    const original = originals.get(element)
    if (original) {
      if (original.hadDir) {
        const expected = original.dir ?? ""
        if (element.getAttribute("dir") !== expected) element.setAttribute("dir", expected)
      } else if (element.hasAttribute("dir")) {
        element.removeAttribute("dir")
      }
      originals.delete(element)
    }
    if (element.hasAttribute("data-t3pt-direction")) element.removeAttribute("data-t3pt-direction")
    if (element.hasAttribute("data-t3pt-label")) element.removeAttribute("data-t3pt-label")
    if (element.hasAttribute("data-t3pt-input")) element.removeAttribute("data-t3pt-input")
  }

  function setDirection(element, direction, marker = "t3ptDirection") {
    remember(element)
    if (element.getAttribute("dir") !== direction) element.setAttribute("dir", direction)
    if (element.dataset[marker] !== direction) element.dataset[marker] = direction
  }

  function applyBlock(element) {
    if (!element.isConnected || isExcluded(element)) return
    if (!originals.has(element) && element.hasAttribute("dir")) return
    if (element.matches(CONTAINER_SELECTOR) && element.querySelector(NESTED_BLOCK_SELECTOR)) {
      restore(element)
      return
    }

    const direction = dominantDirection(readableText(element))
    if (direction) setDirection(element, direction)
    else if (element.matches(COMPOSER_SELECTOR)) setDirection(element, "auto")
    else restore(element)
  }

  // Short UI text outside prose blocks: thread titles, tabs, menus, dialogs.
  // Only a text-only, non-flex element is managed, so icon rows never flip
  // and the shell keeps its alignment.
  function isLabel(element) {
    if (isExcluded(element) || element.closest(BLOCK_SELECTOR)) return false
    for (const child of element.children) {
      if (!PHRASING_TAGS.has(child.tagName) || child.children.length) return false
    }
    const display =
      typeof root.getComputedStyle === "function"
        ? root.getComputedStyle(element)?.display ?? ""
        : ""
    return !/(?:flex|grid)$/.test(display)
  }

  function applyLabel(element) {
    if (!element.isConnected) return
    if (!originals.has(element) && element.hasAttribute("dir")) return
    const text = element.textContent ?? ""
    if (!HAS_RTL_LETTER.test(text) || !isLabel(element)) {
      restore(element)
      return
    }
    setDirection(element, dominantDirection(text) ?? "rtl", "t3ptLabel")
  }

  function applyInput(element) {
    if (!element.isConnected || isExcluded(element)) return
    if (!originals.has(element) && element.hasAttribute("dir")) return
    remember(element)
    if (element.getAttribute("dir") !== "auto") element.setAttribute("dir", "auto")
    if (element.dataset.t3ptInput !== "true") element.dataset.t3ptInput = "true"
  }

  function collect(element, blocks, labels) {
    if (isExcluded(element)) return
    let ancestor = element.closest(BLOCK_SELECTOR)
    while (ancestor) {
      if (!isExcluded(ancestor)) blocks.add(ancestor)
      ancestor = ancestor.parentElement?.closest(BLOCK_SELECTOR) ?? null
    }
    for (const block of element.querySelectorAll(BLOCK_SELECTOR)) {
      if (!isExcluded(block)) blocks.add(block)
    }
    for (const input of element.querySelectorAll(TEXT_INPUT_SELECTOR)) applyInput(input)
    if (element.matches(TEXT_INPUT_SELECTOR)) applyInput(element)

    if (originals.has(element)) labels.add(element)
    const walker = document.createTreeWalker(element, SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement
      if (!parent || isExcluded(parent)) continue
      if (originals.has(parent) || HAS_RTL_LETTER.test(node.data)) labels.add(parent)
    }
  }

  function flush() {
    frame = 0
    if (!enabled) {
      dirty.clear()
      return
    }
    const blocks = new Set()
    const labels = new Set()
    for (const element of dirty) {
      if (element.isConnected && !isExcluded(element)) collect(element, blocks, labels)
    }
    dirty.clear()
    for (const block of blocks) applyBlock(block)
    for (const label of labels) {
      if (!blocks.has(label)) applyLabel(label)
    }
  }

  function markDirty(node) {
    if (!enabled || !node) return
    const element = node.nodeType === ELEMENT_NODE ? node : node.parentElement
    if (!element || isExcluded(element)) return
    dirty.add(element)
    if (!frame) frame = scheduleFrame(flush)
  }

  function syncNow() {
    if (!enabled) return
    ensureFontStack()
    if (!document.body) return
    if (frame) {
      cancelFrame(frame)
      frame = 0
    }
    dirty.add(document.body)
    flush()
  }

  const styleObserver = new root.MutationObserver(() => {
    if (enabled) ensureFontStack()
  })

  const observer = new root.MutationObserver((records) => {
    if (!enabled) return
    for (const record of records) {
      markDirty(record.target)
      for (const added of record.addedNodes) markDirty(added)
    }
  })

  function onInput(event) {
    if (!enabled) return
    const target = event?.target
    if (!target || target.nodeType !== ELEMENT_NODE || isExcluded(target)) return
    const composer = target.matches(COMPOSER_SELECTOR) ? target : target.closest(COMPOSER_SELECTOR)
    if (composer) {
      markDirty(composer)
      return
    }
    if (target.matches(TEXT_INPUT_SELECTOR)) applyInput(target)
  }

  function onFontsLoaded() {
    if (enabled) ensureFontStack()
  }

  function onStylesheetLoad(event) {
    // T3 may load its main stylesheet after this script starts.
    if (!enabled || !event.target?.matches?.('link[rel="stylesheet"]')) return
    if (injectedDefaultFonts.has("--font-sans") &&
        html.style.getPropertyValue("--font-sans").startsWith(FONT_FAMILY)) {
      html.style.removeProperty("--font-sans")
    }
    ensureFontStack()
  }

  function attachDom() {
    waitingForBody = false
    if (!enabled || !document.body) return
    syncNow()
    if (!domObserved) {
      observer.observe(document.body, {
        characterData: true,
        childList: true,
        subtree: true,
      })
      domObserved = true
    }
  }

  function enable() {
    if (enabled) {
      ensureFontStack()
      return
    }
    enabled = true
    if (html.dataset.t3ptEnabled !== "true") html.dataset.t3ptEnabled = "true"
    if (html.dataset.t3PersianRuntime !== VERSION) html.dataset.t3PersianRuntime = VERSION
    root.__T3PT_STATUS__ = { active: true, version: VERSION }
    ensureFontStack()
    styleObserver.observe(html, { attributes: true, attributeFilter: ["style"] })
    document.addEventListener?.("input", onInput, true)
    document.addEventListener?.("load", onStylesheetLoad, true)
    document.fonts?.addEventListener?.("loadingdone", onFontsLoaded)

    if (document.body) {
      attachDom()
    } else if (!waitingForBody) {
      waitingForBody = true
      document.addEventListener?.("DOMContentLoaded", attachDom, { once: true })
    }
  }

  function disable() {
    enabled = false
    observer.disconnect()
    domObserved = false
    styleObserver.disconnect()
    document.removeEventListener?.("input", onInput, true)
    document.removeEventListener?.("load", onStylesheetLoad, true)
    document.fonts?.removeEventListener?.("loadingdone", onFontsLoaded)
    if (waitingForBody) {
      document.removeEventListener?.("DOMContentLoaded", attachDom)
      waitingForBody = false
    }
    if (frame) {
      cancelFrame(frame)
      frame = 0
    }
    dirty.clear()
    if (html.hasAttribute("data-t3pt-enabled")) html.removeAttribute("data-t3pt-enabled")
    root.__T3PT_STATUS__ = { active: false, version: VERSION }
    restoreFontStack()
    if (typeof document.querySelectorAll === "function") {
      for (const el of document.querySelectorAll(MANAGED_ATTR_SELECTOR)) {
        restore(el)
      }
    }
  }

  function isEnabled() {
    return enabled
  }

  function onSettingsChanged(event) {
    const detail = event?.detail
    let next
    if (detail && typeof detail.persianTypography === "boolean") {
      next = detail.persianTypography
    } else if (detail?.settings && typeof detail.settings.persianTypography === "boolean") {
      next = detail.settings.persianTypography
    } else {
      next = readEnabledFromSettings()
    }
    if (next) enable()
    else disable()
  }

  function onStorage(event) {
    if (event && event.key !== null && event.key !== SETTINGS_KEY) return
    const next =
      event && event.key === SETTINGS_KEY && typeof event.newValue === "string"
        ? parsePersianSetting(event.newValue)
        : readEnabledFromSettings()
    if (next) enable()
    else disable()
  }

  function onPageHide() {
    observer.disconnect()
    domObserved = false
    styleObserver.disconnect()
    document.removeEventListener?.("input", onInput, true)
    document.removeEventListener?.("load", onStylesheetLoad, true)
    document.fonts?.removeEventListener?.("loadingdone", onFontsLoaded)
    win.removeEventListener?.(SETTINGS_EVENT, onSettingsChanged)
    win.removeEventListener?.("storage", onStorage)
    if (waitingForBody) {
      document.removeEventListener?.("DOMContentLoaded", attachDom)
      waitingForBody = false
    }
    if (frame) {
      cancelFrame(frame)
      frame = 0
    }
    dirty.clear()
  }

  root.T3DioTypography = {
    VERSION,
    enable,
    disable,
    isEnabled,
    syncNow,
    cleanTechnicalText,
    dominantDirection,
    withPersianFont,
  }

  if (!typographyOnly) {
    win.addEventListener?.(SETTINGS_EVENT, onSettingsChanged)
    win.addEventListener?.("storage", onStorage)
  }
  win.addEventListener?.("pagehide", onPageHide, { once: true })

  if (typographyOnly || readEnabledFromSettings()) {
    enable()
  } else {
    root.__T3PT_STATUS__ = { active: false, version: VERSION }
  }
})(globalThis)
