const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const Core = require("../../runtime/focus/core.js");
const { instrumentFocus } = require("./runtime-fixture.cjs");

class FakeElement {
  constructor(tagName, ownerDocument) {
    this.nodeType = 1;
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.parentElement = null;
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.dataset = new Proxy(
      {},
      {
        get: (_, prop) => this.attributes.get("data-" + toKebab(String(prop))),
        set: (_, prop, val) => {
          this.attributes.set("data-" + toKebab(String(prop)), String(val));
          return true;
        },
        deleteProperty: (_, prop) => {
          this.attributes.delete("data-" + toKebab(String(prop)));
          return true;
        },
      }
    );
    this._text = "";
    this.hidden = false;
    this.isContentEditable = false;
    this.scrolled = 0;
  }

  get className() {
    return this.attributes.get("class") || "";
  }
  set className(val) {
    this.attributes.set("class", String(val));
  }
  get nextElementSibling() {
    return this.parentElement?.children[this.parentElement.children.indexOf(this) + 1] || null;
  }
  focus() { this.ownerDocument.activeElement = this; }
  get childElementCount() {
    return this.children.length;
  }
  get textContent() {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join("");
  }
  set textContent(val) {
    this.children = [];
    this._text = String(val);
  }
  setAttribute(name, val) {
    this.attributes.set(name, String(val));
  }
  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }
  hasAttribute(name) {
    return this.attributes.has(name);
  }
  removeAttribute(name) {
    this.attributes.delete(name);
  }
  appendChild(child) {
    if (child.parentElement) child.remove();
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  after(child) {
    child.remove();
    child.parentElement = this.parentElement;
    const siblings = this.parentElement.children;
    siblings.splice(siblings.indexOf(this) + 1, 0, child);
  }
  prepend(child) {
    if (child.parentElement) child.remove();
    child.parentElement = this;
    this.children.unshift(child);
    return child;
  }
  remove() {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }
  replaceWith(next) {
    if (!this.parentElement) return;
    const parent = this.parentElement;
    const idx = parent.children.indexOf(this);
    if (idx >= 0) {
      next.parentElement = parent;
      parent.children[idx] = next;
      this.parentElement = null;
    }
  }
  contains(node) {
    if (node === this) return true;
    return this.children.some((c) => c.contains(node));
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  dispatch(type, event = {}) {
    event.stopPropagation = event.stopPropagation || (() => {});
    event.preventDefault = event.preventDefault || (() => {
      event.defaultPrevented = true;
    });
    for (const fn of this.listeners.get(type) || []) {
      fn(event);
    }
  }
  scrollIntoView() {
    this.scrolled++;
  }
  cloneNode(deep) {
    const c = new FakeElement(this.tagName, this.ownerDocument);
    for (const [k, v] of this.attributes.entries()) c.attributes.set(k, v);
    c._text = this._text;
    if (deep) {
      for (const ch of this.children) c.appendChild(ch.cloneNode(true));
    }
    return c;
  }
  matches(selector) {
    return selector
      .split(",")
      .map((s) => s.trim())
      .some((part) => matchSimple(this, part));
  }
  closest(selector) {
    let cur = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  querySelectorAll(selector) {
    const out = [];
    const scopeOnly = selector.startsWith(":scope > ");
    const cleanSel = scopeOnly ? selector.slice(":scope > ".length) : selector;
    const walk = (node) => {
      for (const ch of node.children) {
        if (ch.matches(cleanSel)) out.push(ch);
        if (!scopeOnly) walk(ch);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

function toKebab(str) {
  return str.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
}

function matchSimple(el, sel) {
  let rest = sel;
  const tagMatch = rest.match(/^[a-zA-Z0-9_-]+/);
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  const classMatches = rest.match(/\.[a-zA-Z0-9_-]+/g) || [];
  for (const cm of classMatches) {
    const cls = cm.slice(1);
    const list = el.className.split(/\s+/).filter(Boolean);
    if (!list.includes(cls)) return false;
  }
  const attrRegex = /\[([^\]=]+)(?:="([^"]*)")?\]/g;
  let m;
  while ((m = attrRegex.exec(rest))) {
    const attrName = m[1];
    const attrVal = m[2];
    if (attrVal === undefined) {
      if (!el.hasAttribute(attrName)) return false;
    } else if (el.getAttribute(attrName) !== attrVal) {
      return false;
    }
  }
  return true;
}

function createSharedStorage(initialStore = {}, options = {}) {
  const store = structuredClone(initialStore);
  const listeners = [];
  const setDelayMs = options.setDelayMs || 0;

  return {
    store,
    listeners,
    api: {
      local: {
        async get(keys) {
          await options.beforeRead?.(keys);
          const list = Array.isArray(keys) ? keys : [keys];
          const out = {};
          for (const k of list) {
            if (Object.prototype.hasOwnProperty.call(store, k)) {
              out[k] = structuredClone(store[k]);
            }
          }
          return out;
        },
        async set(items) {
          if (setDelayMs > 0) {
            await new Promise((r) => setTimeout(r, setDelayMs));
          }
          const changes = {};
          for (const [k, v] of Object.entries(items)) {
            changes[k] = {
              oldValue: structuredClone(store[k]),
              newValue: structuredClone(v),
            };
            store[k] = structuredClone(v);
          }
          for (const fn of listeners) fn(changes, "local");
        },
        async remove(keys) {
          const list = Array.isArray(keys) ? keys : [keys];
          const changes = {};
          let any = false;
          for (const k of list) {
            if (Object.prototype.hasOwnProperty.call(store, k)) {
              changes[k] = {
                oldValue: structuredClone(store[k]),
                newValue: undefined,
              };
              delete store[k];
              any = true;
            }
          }
          if (any) {
            for (const fn of listeners) fn(changes, "local");
          }
        },
      },
      onChanged: {
        addListener(fn) {
          listeners.push(fn);
        },
      },
    },
  };
}

function makeVirtualizedAssistantRow(doc, { id, text, rowIndex, topPx, inlineMeta = true }) {
  const container = doc.createElement("div");
  if (typeof topPx === "number") {
    container.setAttribute(
      "style",
      `contain: paint layout style; position: absolute; left: 0px; top: ${topPx}px;`
    );
  }
  const frame = doc.createElement("div");
  frame.className = "messages-timeline-row-frame";
  if (typeof rowIndex === "number") {
    frame.setAttribute("data-index", String(rowIndex));
  }
  const lane = doc.createElement("div");
  lane.setAttribute("data-timeline-root", "true");

  const msg = doc.createElement("div");
  msg.setAttribute("data-timeline-row-id", `row:${id}`);
  msg.setAttribute("data-timeline-row-kind", "message");
  msg.setAttribute("data-message-role", "assistant");
  msg.setAttribute("data-message-id", id);

  const textEl = doc.createElement("div");
  textEl.setAttribute("data-thread-find-text", "true");
  textEl.textContent = text;
  msg.appendChild(textEl);

  if (inlineMeta) {
    const bar = doc.createElement("div");
    bar.className = "flex items-center gap-2";
    const copy = doc.createElement("button");
    copy.setAttribute("aria-label", "Copy message");
    bar.appendChild(copy);
    msg.appendChild(bar);
  }

  lane.appendChild(msg);
  frame.appendChild(lane);
  container.appendChild(frame);
  return { container, frame, msg };
}

function createHarness(initialUrl, initialStore = {}, options = {}) {
  const shared = options.sharedStorage || createSharedStorage(initialStore);
  const store = shared.store;
  const runtimeListeners = [];
  const winListeners = new Map();

  const doc = {
    readyState: "complete",
    documentElement: null,
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
    createElementNS(_ns, tag) {
      return new FakeElement(tag, doc);
    },
    querySelector(sel) {
      return this.documentElement.querySelector(sel);
    },
    querySelectorAll(sel) {
      return this.documentElement.querySelectorAll(sel);
    },
    addEventListener() {},
  };
  doc.documentElement = new FakeElement("html", doc);
  const body = doc.createElement("body");
  doc.documentElement.appendChild(body);
  doc.body = body;

  // Build realistic T3 Code DOM: main [data-chat-column] with header[data-chat-header] + virtualized timeline
  const mainColumn = doc.createElement("div");
  mainColumn.setAttribute("data-chat-column", "true");
  body.appendChild(mainColumn);

  const header = doc.createElement("header");
  header.setAttribute("data-chat-header", "true");
  const headerRow = doc.createElement("div");
  const nav = doc.createElement("nav");
  nav.setAttribute("aria-label", options.localized ? "مسیر ترد" : "Thread breadcrumb");
  headerRow.appendChild(nav);
  if (options.localized) {
    const headerOuter = doc.createElement("div");
    headerOuter.appendChild(headerRow);
    header.appendChild(headerOuter);
  } else {
    header.appendChild(headerRow);
  }
  mainColumn.appendChild(header);

  // Actual nightly UH component: inline aside owns one native details card.
  const rail = doc.createElement("aside");
  rail.setAttribute("data-thread-details-panel", "inline");
  const nativeCard = doc.createElement("div");
  nativeCard.setAttribute("data-thread-details-card", "true");
  rail.appendChild(nativeCard);
  mainColumn.appendChild(rail);
  const timeline = doc.createElement("div");
  timeline.className = "messages-timeline-scroll";
  mainColumn.appendChild(timeline);

  const work1 = doc.createElement("div");
  work1.setAttribute("data-timeline-row-kind", "work");
  timeline.appendChild(work1);

  const think1 = doc.createElement("div");
  think1.setAttribute("data-timeline-row-kind", "thinking");
  timeline.appendChild(think1);

  // Assistant msg 1 with sibling assistant-meta row
  const m1Wrap = makeVirtualizedAssistantRow(doc, {
    id: "m1",
    text: "پاسخ اول با جزئیات فارسی",
    rowIndex: 2,
    topPx: 400,
    inlineMeta: false,
  });
  const msg1 = m1Wrap.msg;
  timeline.appendChild(m1Wrap.container);

  const meta1Container = doc.createElement("div");
  meta1Container.setAttribute(
    "style",
    "contain: paint layout style; position: absolute; left: 0px; top: 520px;"
  );
  const meta1Frame = doc.createElement("div");
  meta1Frame.className = "messages-timeline-row-frame";
  meta1Frame.setAttribute("data-index", "3");
  const meta1 = doc.createElement("div");
  meta1.setAttribute("data-timeline-row-kind", "assistant-meta");
  meta1.setAttribute("data-message-id", "m1");
  const meta1Bar = doc.createElement("div");
  meta1Bar.className = "flex items-center gap-2";
  const copy1 = doc.createElement("button");
  copy1.setAttribute("aria-label", "Copy message");
  meta1Bar.appendChild(copy1);
  meta1.appendChild(meta1Bar);
  meta1Frame.appendChild(meta1);
  meta1Container.appendChild(meta1Frame);
  timeline.appendChild(meta1Container);

  // Assistant msg 2 with inline meta bar
  const m2Wrap = makeVirtualizedAssistantRow(doc, {
    id: "m2",
    text: "پاسخ دوم در ترد",
    rowIndex: 4,
    topPx: 900,
    inlineMeta: true,
  });
  const msg2 = m2Wrap.msg;
  const inlineCopy = msg2.querySelector('button[aria-label="Copy message"]');
  if (options.localized) inlineCopy.setAttribute("aria-label", "کپی پیام");
  timeline.appendChild(m2Wrap.container);

  const chromeMock = {
    storage: shared.api,
    runtime: {
      onMessage: {
        addListener(fn) {
          runtimeListeners.push(fn);
        },
      },
    },
  };

  const sandbox = {
    T3FocusCore: Core,
    document: doc,
    location: { href: initialUrl },
    chrome: options.desktop ? undefined : chromeMock,
    T3DioTypography: options.typography,
    CustomEvent: class {
      constructor(type, { detail }) {
        this.type = type;
        this.detail = detail;
      }
    },
    Node: { ELEMENT_NODE: 1 },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame(fn) {
      const id = setImmediate(() => fn(Date.now()));
      return id;
    },
    cancelAnimationFrame(id) {
      clearImmediate(id);
    },
    setTimeout,
    clearTimeout,
    matchMedia: () => ({ matches: true }),
    window: null,
  };
  sandbox.window = {
    history: options.history,
    localStorage: options.localStorage,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      for (const fn of winListeners.get(event.type) || []) fn(event);
    },
  };
  if (options.onSettingsChange) sandbox.window.addEventListener("t3dio:settings-changed", options.onSettingsChange);
  sandbox.globalThis = sandbox;

  doc.currentScript = doc.createElement("script");
  if (options.sidebarLinks !== undefined) {
    doc.currentScript.dataset.t3dioSidebarLinks = encodeURIComponent(JSON.stringify(options.sidebarLinks));
  }
  if (options.sidebarOnly) doc.currentScript.dataset.t3dioSidebarOnly = "true";
  vm.runInNewContext(instrumentFocus(), sandbox);
  doc.currentScript = null;

  return {
    sandbox,
    doc,
    body,
    mainColumn,
    timeline,
    store,
    headerRow,
    rail,
    nativeCard,
    get railCard() { return doc.querySelector('[data-t3dio-ui="true"][data-t3focus-control="rail-card"]'); },
    fireWindow(type, ev) { for (const fn of winListeners.get(type) || []) fn(ev); },
    m1Wrap,
    meta1Container,
    meta1Frame,
    m2Wrap,
    msg1,
    meta1,
    msg2,
    fireKeyDown(ev) {
      ev.preventDefault = ev.preventDefault || (() => {
        ev.defaultPrevented = true;
      });
      for (const fn of winListeners.get("keydown") || []) fn(ev);
    },
    async sendMessage(msg) {
      return await new Promise((resolve) => {
        for (const fn of runtimeListeners) {
          fn(msg, {}, resolve);
        }
      });
    },
  };
}

test("content script injects header controls, decorates both assistant-meta and inline meta bars, and persists per-thread read state", async () => {
  const h = createHarness("http://localhost:3773/local/mcp%3Alaunch%3Aabc");
  await new Promise((r) => setImmediate(r));

  const threadStorageKey = Core.getThreadReadStorageKey("local/mcp:launch:abc");

  // Root flags default to hideWork=true, dimRead=true, collapseRead=true
  assert.equal(h.doc.documentElement.dataset.t3focusHideWork, "true");
  assert.equal(h.doc.documentElement.dataset.t3focusDimRead, "true");
  assert.equal(h.doc.documentElement.dataset.t3focusCollapseRead, "true");

  // Header controls placed inside headerRow with 2 unread messages and 2 hidden work rows
  const workBtn = h.railCard.querySelector('[data-t3focus-control="work-toggle"]');
  const unreadGroup = h.railCard.querySelector('[data-t3focus-control="unread-group"]');
  const jumpBtn = h.railCard.querySelector('[data-t3focus-control="jump-unread"]');
  const markAllBtn = h.railCard.querySelector('[data-t3focus-control="mark-all-read"]');
  assert.ok(workBtn);
  assert.equal(workBtn.getAttribute("aria-pressed"), "true");
  assert.equal(unreadGroup.hidden, false);
  assert.match(jumpBtn.textContent, /Unread 2/);

  // Both assistant messages got read buttons (m1 in assistant-meta row, m2 inline) with data-thread-find-ignore
  const readBtn1 = h.meta1.querySelector('[data-t3focus-control="read-btn"]');
  const readBtn2 = h.msg2.querySelector('[data-t3focus-control="read-btn"]');
  assert.ok(readBtn1);
  assert.ok(readBtn2);
  assert.equal(h.msg1.querySelector('[data-t3focus-control="read-btn"]'), null, "m1 button lives in assistant-meta, not duplicated");
  assert.equal(readBtn1.getAttribute("data-thread-find-ignore"), "true");
  assert.equal(readBtn1.getAttribute("aria-pressed"), "false");

  // Click m1 read button -> persists under per-thread key t3f:read:<threadId>
  readBtn1.dispatch("click");
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(readBtn1.getAttribute("aria-pressed"), "true");
  assert.equal(h.msg1.dataset.t3focusRead, "true");
  assert.equal(h.meta1.dataset.t3focusRead, "true");
  assert.ok(h.store[threadStorageKey].readIds["id:m1"]);
  assert.match(jumpBtn.textContent, /Unread 1/);

  // Jump-to-unread scrolls to m2 (the only remaining unread message)
  jumpBtn.dispatch("click");
  assert.equal(h.msg2.scrolled, 1);

  // Mark all read -> unread controls hide immediately
  markAllBtn.dispatch("click");
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(unreadGroup.hidden, true);
  assert.equal(readBtn2.getAttribute("aria-pressed"), "true");

  // Alt+W toggles hideWork, but ignores editable inputs and IME composing
  const editableInput = h.doc.createElement("textarea");
  h.fireKeyDown({ altKey: true, code: "KeyW", target: editableInput });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(h.doc.documentElement.dataset.t3focusHideWork, "true", "ignored inside textarea");

  h.fireKeyDown({ altKey: true, code: "KeyW", isComposing: true, target: h.doc.body });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(h.doc.documentElement.dataset.t3focusHideWork, "true", "ignored while composing");

  h.fireKeyDown({ altKey: true, code: "KeyW", target: h.doc.body });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(h.doc.documentElement.dataset.t3focusHideWork, "false");
  assert.equal(workBtn.getAttribute("aria-pressed"), "false");

  // Message handler reports state and clears read marks for current thread
  const stateResp = await h.sendMessage({ type: "t3focus:getState" });
  assert.equal(stateResp.ok, true);
  assert.equal(stateResp.state.savedReadCount, 2);
  assert.equal(stateResp.state.unreadCount, 0);

  const clearResp = await h.sendMessage({ type: "t3focus:clearThreadRead" });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(clearResp.ok, true);
  assert.equal(clearResp.state.savedReadCount, 0);
  assert.equal(clearResp.state.unreadCount, 2);
  assert.equal(unreadGroup.hidden, false);
  assert.equal(h.store[threadStorageKey], undefined);
});

test("silent assistant turns never get read buttons or enter unread/mark-all counts", async () => {
  const h = createHarness("http://localhost:3773/local/silent");
  await new Promise(setImmediate);
  h.msg1.querySelector('[data-thread-find-text="true"]').textContent = " \n\t";
  // A paired timestamp cannot turn an empty reply into a readable one.
  const timestamp = h.doc.createElement("p");
  timestamp.textContent = "12:34";
  h.meta1.appendChild(timestamp);
  const orphan = h.doc.createElement("div");
  orphan.setAttribute("data-timeline-row-kind", "assistant-meta");
  orphan.setAttribute("data-message-id", "silent-orphan");
  const stale = h.doc.createElement("button");
  stale.className = "t3f-read-btn";
  stale.textContent = "خوانده شد";
  orphan.appendChild(stale);
  h.timeline.appendChild(orphan);
  h.sandbox.__t3focusContent.syncNow();
  assert.equal(h.msg1.dataset.t3focusEmpty, "true");
  assert.equal(h.meta1.dataset.t3focusEmpty, "true");
  assert.equal(orphan.dataset.t3focusEmpty, "true");
  assert.equal(h.meta1.querySelector('[data-t3focus-control="read-btn"]'), null);
  assert.equal(h.sandbox.__t3focusContent.getSnapshotState().unreadCount, 1);
  await h.sandbox.__t3focusContent.handleMarkAllRead();
  const state = h.store[Core.getThreadReadStorageKey("local/silent")];
  assert.deepEqual(Object.keys(state.readIds), ["id:m2"]);
  assert.deepEqual(Array.from(state.readThrough.messageKeys), ["id:m2"]);
  // Streaming text arriving in the same shell restores its normal read control.
  h.msg1.querySelector('[data-thread-find-text="true"]').textContent = "بله";
  h.sandbox.__t3focusContent.syncNow();
  assert.equal(h.msg1.hasAttribute("data-t3focus-empty"), false);
  assert.ok(h.meta1.querySelector('[data-t3focus-control="read-btn"]'));
});

test("known silent replies stay empty through timestamp-only metadata virtualization", async () => {
  const h = createHarness("http://localhost:3773/local/silent-virtualized");
  h.m2Wrap.container.remove();
  await new Promise(setImmediate);
  const api = h.sandbox.__t3focusContent;
  assert.equal(api.getSnapshotState().unreadCount, 1);
  h.msg1.querySelector('[data-thread-find-text="true"]').textContent = " \n\t";
  h.meta1.textContent = "12:34";
  api.syncNow();
  assert.equal(api.getSnapshotState().unreadCount, 0, "drop the previously seen reply");
  assert.equal(h.meta1.querySelector('[data-t3focus-control="read-btn"]'), null);
  assert.equal(h.msg1.querySelector('[data-t3focus-control="read-btn"]'), null);

  h.m1Wrap.container.remove();
  api.syncNow();
  assert.equal(h.meta1.dataset.t3focusEmpty, "true");
  assert.equal(h.meta1.querySelector('[data-t3focus-control="read-btn"]'), null);
  assert.equal(api.getSnapshotState().unreadCount, 0);
  await api.handleMarkAllRead();
  assert.equal(h.store[Core.getThreadReadStorageKey("local/silent-virtualized")], undefined);

  h.msg1.querySelector('[data-thread-find-text="true"]').textContent = "Real reply";
  h.timeline.appendChild(h.m1Wrap.container);
  api.syncNow();
  assert.equal(h.msg1.hasAttribute("data-t3focus-empty"), false);
  assert.equal(h.meta1.hasAttribute("data-t3focus-empty"), false);
  assert.ok(h.meta1.querySelector('[data-t3focus-control="read-btn"]'));
  assert.equal(api.getSnapshotState().unreadCount, 1);
  h.m1Wrap.container.remove();
  api.syncNow();
  assert.ok(h.meta1.querySelector('[data-t3focus-control="read-btn"]'), "real timestamp-only orphan stays readable");
  assert.equal(api.getSnapshotState().unreadCount, 1);
});

test("image-only replies and native orphan metadata remain readable", async () => {
  const h = createHarness("http://localhost:3773/local/media");
  await new Promise(setImmediate);
  h.msg1.querySelector('[data-thread-find-text="true"]').textContent = "";
  h.msg1.appendChild(h.doc.createElement("img"));
  h.sandbox.__t3focusContent.syncNow();
  assert.equal(h.msg1.hasAttribute("data-t3focus-empty"), false);
  assert.ok(h.meta1.querySelector('[data-t3focus-control="read-btn"]'));
  h.m1Wrap.container.remove();
  h.sandbox.__t3focusContent.syncNow();
  assert.equal(h.sandbox.__t3focusContent.getSnapshotState().unreadCount, 2);
  for (const [id, label, text] of [
    ["reply-only", "Reply to this response", ""],
    ["timestamp-only", null, "12:34"],
  ]) {
    const orphan = h.doc.createElement("div");
    orphan.setAttribute("data-timeline-row-kind", "assistant-meta");
    orphan.setAttribute("data-message-id", id);
    const native = h.doc.createElement(label ? "button" : "p");
    if (label) native.setAttribute("aria-label", label);
    native.textContent = text;
    orphan.appendChild(native);
    h.timeline.appendChild(orphan);
    h.sandbox.__t3focusContent.syncNow();
    assert.ok(orphan.querySelector('[data-t3focus-control="read-btn"]'));
  }
  assert.equal(h.sandbox.__t3focusContent.getSnapshotState().unreadCount, 4);
});

test("a reply without a message ID loses its cached unread entry when it becomes empty", async () => {
  const h = createHarness("http://localhost:3773/local/fingerprint-empty");
  await new Promise(setImmediate);
  const row = makeVirtualizedAssistantRow(h.doc, { id: "fallback", text: "OK", inlineMeta: false });
  row.msg.removeAttribute("data-message-id");
  h.timeline.appendChild(row.container);
  h.sandbox.__t3focusContent.syncNow();
  assert.equal(h.sandbox.__t3focusContent.getSnapshotState().unreadCount, 3);
  row.msg.querySelector('[data-thread-find-text="true"]').textContent = "";
  h.sandbox.__t3focusContent.syncNow();
  assert.equal(h.sandbox.__t3focusContent.getSnapshotState().unreadCount, 2);
  assert.equal(row.msg.querySelector('[data-t3focus-control="read-btn"]'), null);
});

test("S1 regression: Mark all covers unmounted m1 and never-seen older m0, leaves new m3 unread, and preserves explicit un-mark", async () => {
  const h = createHarness("http://localhost:3773/local/long-virtual-thread");
  await new Promise((r) => setImmediate(r));

  const unreadGroup = h.railCard.querySelector('[data-t3focus-control="unread-group"]');
  const jumpBtn = h.railCard.querySelector('[data-t3focus-control="jump-unread"]');
  const markAllBtn = h.railCard.querySelector('[data-t3focus-control="mark-all-read"]');

  // Initially m1 + m2 are mounted -> 2 unread
  assert.equal(unreadGroup.hidden, false);
  assert.match(jumpBtn.textContent, /Unread 2/);

  // Virtualizer unmounts m1 (and its meta row); only m2 remains mounted
  h.m1Wrap.container.remove();
  h.meta1Container.remove();
  h.sandbox.__t3focusContent.syncNow();

  // Click Mark all while m1 is unmounted
  markAllBtn.dispatch("click");
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(unreadGroup.hidden, true, "unread controls hide after Mark all");

  // Unmount m2 as well (simulating scrolling far up) and mount:
  // - never-seen-before older m0 (lower rowIndex + lower LegendList topPx)
  // - remounted m1 (lower rowIndex + lower LegendList topPx)
  h.m2Wrap.container.remove();
  const m0Wrap = makeVirtualizedAssistantRow(h.doc, {
    id: "m0",
    text: "پاسخ قدیمی‌تر که قبلاً مانت نشده بود",
    rowIndex: 0,
    topPx: 0,
    inlineMeta: true,
  });
  h.timeline.appendChild(m0Wrap.container);
  h.timeline.appendChild(h.m1Wrap.container);
  h.timeline.appendChild(h.meta1Container);
  h.sandbox.__t3focusContent.syncNow();

  // Both never-seen m0 and remounted m1 MUST render as read
  assert.equal(m0Wrap.msg.dataset.t3focusRead, "true", "never-seen older m0 must be read");
  assert.equal(h.msg1.dataset.t3focusRead, "true", "remounted m1 must be read");
  assert.equal(h.meta1.dataset.t3focusRead, "true", "remounted m1 meta must be read");
  assert.equal(unreadGroup.hidden, true, "unread count remains 0 after remounting older rows");

  // Explicitly un-mark m0 -> stays unread even while watermark is active
  const m0Btn = m0Wrap.msg.querySelector('[data-t3focus-control="read-btn"]');
  assert.ok(m0Btn);
  assert.equal(m0Btn.getAttribute("aria-pressed"), "true");
  m0Btn.dispatch("click");
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(m0Wrap.msg.dataset.t3focusRead, "false", "explicitly un-marked m0 becomes unread");
  assert.equal(h.msg1.dataset.t3focusRead, "true", "m1 stays read");
  assert.equal(unreadGroup.hidden, false);
  assert.match(jumpBtn.textContent, /Unread 1/);

  // Re-mark m0 read so unread returns to 0
  m0Btn.dispatch("click");
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(m0Wrap.msg.dataset.t3focusRead, "true");
  assert.equal(unreadGroup.hidden, true);

  // Now mount a brand-new reply m3 with higher rowIndex and higher topPx
  const m3Wrap = makeVirtualizedAssistantRow(h.doc, {
    id: "m3",
    text: "پاسخ جدید بعدی بعد از همه خوانده شد",
    rowIndex: 6,
    topPx: 1400,
    inlineMeta: true,
  });
  h.timeline.appendChild(m3Wrap.container);
  h.sandbox.__t3focusContent.syncNow();

  // m3 MUST be unread!
  assert.equal(m3Wrap.msg.dataset.t3focusRead, "false", "brand-new m3 must remain unread");
  assert.equal(unreadGroup.hidden, false);
  assert.match(jumpBtn.textContent, /Unread 1/);
});

test("S1 regression (LegendList topPx without data-index): watermark works using real LegendList absolute top positions even when containers are recycled out of DOM order", async () => {
  const h = createHarness("http://localhost:3773/local/legendlist-only");
  await new Promise((r) => setImmediate(r));

  // Remove data-index attributes to mirror T3 Code's actual LegendList DOM (only absolute top px)
  h.m1Wrap.frame.removeAttribute("data-index");
  h.meta1Frame.removeAttribute("data-index");
  h.m2Wrap.frame.removeAttribute("data-index");
  h.m1Wrap.container.remove();
  h.meta1Container.remove();
  h.sandbox.__t3focusContent.syncNow();

  // Mark all when only m2 (top: 900px) is mounted
  const markAllBtn = h.railCard.querySelector('[data-t3focus-control="mark-all-read"]');
  markAllBtn.dispatch("click");
  await new Promise((r) => setTimeout(r, 15));

  // Mount m0 (top: 0px) and m3 (top: 1500px) in recycled LegendList DOM order (m3 appended BEFORE m0!)
  const m3Wrap = makeVirtualizedAssistantRow(h.doc, {
    id: "m3",
    text: "پیام جدیدتر در پایین",
    topPx: 1500,
    inlineMeta: true,
  });
  const m0Wrap = makeVirtualizedAssistantRow(h.doc, {
    id: "m0",
    text: "پیام قدیمی‌تر در بالا",
    topPx: 0,
    inlineMeta: true,
  });
  h.timeline.appendChild(m3Wrap.container);
  h.timeline.appendChild(m0Wrap.container);
  h.sandbox.__t3focusContent.syncNow();

  assert.equal(m0Wrap.msg.dataset.t3focusRead, "true", "older m0 at top:0px <= 900px is read");
  assert.equal(m3Wrap.msg.dataset.t3focusRead, "false", "newer m3 at top:1500px > 900px is unread");
});

test("S1 R2: collapse work with an unmounted anchor, then advance Mark All by message order", async () => {
  const h = createHarness("http://localhost:3773/local/collapsed-work");
  await new Promise((r) => setImmediate(r));
  h.m1Wrap.frame.removeAttribute("data-index");
  h.meta1Frame.removeAttribute("data-index");
  h.m2Wrap.frame.removeAttribute("data-index");
  const markAll = h.railCard.querySelector('[data-t3focus-control="mark-all-read"]');
  const key = Core.getThreadReadStorageKey("local/collapsed-work");
  const settle = () => new Promise((r) => setTimeout(r, 15));

  // Sol's exact case: m2 is at 900px when Mark All saves its boundary.
  markAll.dispatch("click");
  await settle();
  assert.equal(h.store[key].readThrough.anchorKey, "id:m2");
  h.m2Wrap.container.remove();
  h.sandbox.__t3focusContent.syncNow();
  // Show work first (default is hidden), then hide it and collapse the layout.
  h.fireKeyDown({ altKey: true, code: "KeyW", target: h.doc.body });
  await settle();
  h.fireKeyDown({ altKey: true, code: "KeyW", target: h.doc.body });
  await settle();
  h.m1Wrap.container.setAttribute("style", "position:absolute;top:100px");
  h.meta1Container.setAttribute("style", "position:absolute;top:150px");
  const m3 = makeVirtualizedAssistantRow(h.doc, {
    id: "m3", text: "New reply after collapse", topPx: 700,
  });
  h.timeline.prepend(m3.container); // Recycled DOM order differs from timeline order.
  h.sandbox.__t3focusContent.syncNow();
  assert.equal(m3.msg.dataset.t3focusRead, "false", "700px is not before the old 900px boundary");

  h.m2Wrap.container.setAttribute("style", "position:absolute;top:300px");
  h.timeline.appendChild(h.m2Wrap.container);
  h.sandbox.__t3focusContent.syncNow();
  assert.equal(h.msg2.dataset.t3focusRead, "true");
  assert.equal(m3.msg.dataset.t3focusRead, "false", "remount does not preserve a false pixel inference");
  markAll.dispatch("click");
  await settle();
  assert.equal(h.store[key].readThrough.anchorKey, "id:m3", "second Mark All advances to m3");
  assert.equal(m3.msg.dataset.t3focusRead, "true");
  assert.deepEqual(h.store[key].readThrough.messageKeys, ["id:m1", "id:m2", "id:m3"]);

  h.m1Wrap.container.remove();
  h.meta1Container.remove();
  h.sandbox.__t3focusContent.syncNow();
  h.timeline.appendChild(h.m1Wrap.container);
  h.timeline.appendChild(h.meta1Container);
  h.sandbox.__t3focusContent.syncNow();
  assert.equal(h.msg1.dataset.t3focusRead, "true");
  const m0 = makeVirtualizedAssistantRow(h.doc, { id: "m0", text: "Older unseen reply", topPx: 0 });
  h.timeline.appendChild(m0.container);
  h.sandbox.__t3focusContent.syncNow();
  assert.equal(m0.msg.dataset.t3focusRead, "true", "same-pass m1 proves m0 is older");
  h.meta1.querySelector('[data-t3focus-control="read-btn"]').dispatch("click");
  await settle();
  assert.equal(h.msg1.dataset.t3focusRead, "false", "explicit un-mark overrides the boundary");
  assert.equal(m3.msg.dataset.t3focusRead, "true");

  // Without a mounted neighbor there is no evidence that an unseen row is old.
  for (const container of [m0.container, h.m1Wrap.container, h.meta1Container, h.m2Wrap.container, m3.container]) {
    container.remove();
  }
  const older = makeVirtualizedAssistantRow(h.doc, { id: "older", text: "Older without neighbors", topPx: 20 });
  h.timeline.appendChild(older.container);
  h.sandbox.__t3focusContent.syncNow();
  assert.equal(older.msg.dataset.t3focusRead, "false", "unproven chronology stays unread");
  h.timeline.appendChild(h.m1Wrap.container);
  h.timeline.appendChild(h.meta1Container);
  h.sandbox.__t3focusContent.syncNow();
  assert.equal(older.msg.dataset.t3focusRead, "true", "a later same-pass neighbor proves it is older");
  assert.equal(h.msg1.dataset.t3focusRead, "false", "explicit unread survives order refinement");

  // A reload restores the ID sequence, with no positions needed for the boundary.
  const reloaded = createHarness("http://localhost:3773/local/collapsed-work", h.store);
  await new Promise((r) => setImmediate(r));
  assert.equal(reloaded.msg1.dataset.t3focusRead, "false");
  assert.equal(reloaded.msg2.dataset.t3focusRead, "true");
});

test("S5: order refinement preserves A before B when B is later observed before marked C", async () => {
  const h = createHarness("http://localhost:3773/local/order-refinement");
  for (const row of [h.m1Wrap.container, h.meta1Container, h.m2Wrap.container]) row.remove();
  const a = makeVirtualizedAssistantRow(h.doc, { id: "a", text: "Oldest", topPx: 100 });
  const b = makeVirtualizedAssistantRow(h.doc, { id: "b", text: "Middle", topPx: 500 });
  const c = makeVirtualizedAssistantRow(h.doc, { id: "c", text: "Newest at Mark All", topPx: 900 });
  h.timeline.appendChild(c.container);
  await new Promise((r) => setImmediate(r));
  await h.sandbox.__t3focusContent.handleMarkAllRead();
  await new Promise((r) => setImmediate(r));

  c.container.remove();
  h.timeline.appendChild(a.container);
  h.timeline.appendChild(b.container);
  h.sandbox.__t3focusContent.syncNow();
  assert.equal(a.msg.dataset.t3focusRead, "false", "A/B are not yet proven older than C");

  a.container.remove();
  h.timeline.appendChild(c.container);
  h.sandbox.__t3focusContent.syncNow();
  assert.equal(b.msg.dataset.t3focusRead, "true");
  assert.equal(h.sandbox.__t3focusContent.getSnapshotState().unreadCount, 0);

  b.container.remove();
  c.container.remove();
  h.timeline.appendChild(a.container);
  h.sandbox.__t3focusContent.syncNow();
  assert.equal(a.msg.dataset.t3focusRead, "true", "A < B < marked C survives A remounting alone");

  await h.sandbox.__t3focusContent.handleMarkAllRead();
  const key = Core.getThreadReadStorageKey("local/order-refinement");
  assert.deepEqual(h.store[key].readThrough.messageKeys, ["id:a", "id:b", "id:c"]);
  assert.equal(h.store[key].readThrough.anchorKey, "id:c");
});

test("S6: live order corrects separately seen fallback order after reload", async () => {
  const url = "http://localhost:3773/local/restored-order";
  const key = Core.getThreadReadStorageKey("local/restored-order");
  const h = createHarness(url);
  for (const row of [h.m1Wrap.container, h.meta1Container, h.m2Wrap.container]) row.remove();
  const b = makeVirtualizedAssistantRow(h.doc, { id: "b", text: "Middle", topPx: 500 });
  const a = makeVirtualizedAssistantRow(h.doc, { id: "a", text: "Older", topPx: 100 });
  const c = makeVirtualizedAssistantRow(h.doc, { id: "c", text: "Newest", topPx: 900 });
  h.timeline.appendChild(b.container);
  await new Promise((r) => setImmediate(r));
  b.container.remove();
  h.timeline.appendChild(a.container);
  h.sandbox.__t3focusContent.syncNow();
  a.container.remove();
  h.timeline.appendChild(c.container);
  h.sandbox.__t3focusContent.syncNow();
  await h.sandbox.__t3focusContent.handleMarkAllRead();
  assert.deepEqual(h.store[key].readThrough.messageKeys, ["id:b", "id:a", "id:c"]);
  assert.equal(h.store[key].readThrough.anchorKey, "id:c");

  const reloaded = createHarness(url, h.store);
  for (const row of [reloaded.m1Wrap.container, reloaded.meta1Container, reloaded.m2Wrap.container]) row.remove();
  const ra = makeVirtualizedAssistantRow(reloaded.doc, { id: "a", text: "Older", topPx: 100 });
  const rb = makeVirtualizedAssistantRow(reloaded.doc, { id: "b", text: "Middle", topPx: 500 });
  const x = makeVirtualizedAssistantRow(reloaded.doc, { id: "x", text: "Oldest", topPx: 0 });
  reloaded.timeline.appendChild(ra.container);
  reloaded.timeline.appendChild(rb.container);
  await new Promise((r) => setImmediate(r));
  rb.container.remove();
  reloaded.timeline.appendChild(x.container);
  reloaded.sandbox.__t3focusContent.syncNow();
  assert.equal(x.msg.dataset.t3focusRead, "true", "X < A < B < marked C is read before another Mark All");
  assert.equal(reloaded.sandbox.__t3focusContent.getSnapshotState().unreadCount, 0);

  await reloaded.sandbox.__t3focusContent.handleMarkAllRead();
  assert.deepEqual(reloaded.store[key].readThrough.messageKeys, ["id:x", "id:a", "id:b", "id:c"]);
  assert.equal(reloaded.store[key].readThrough.anchorKey, "id:c");
});

test("S2 regression: side-chat pane (thread B) inside main thread A is ignored by header counts, decoration, and storage", async () => {
  const h = createHarness("http://localhost:3773/local/thread-A");
  await new Promise((r) => setImmediate(r));

  // Mount a realistic T3 side-chat pane for thread B beside thread A's main [data-chat-column]
  const sidePane = h.doc.createElement("div");
  sidePane.setAttribute("data-side-chat-pane", "thread-B");
  sidePane.setAttribute("data-testid", "side-thread-pane");

  const sideColumn = h.doc.createElement("div");
  sideColumn.setAttribute("data-chat-column", "true");
  sidePane.appendChild(sideColumn);

  const sideWork = h.doc.createElement("div");
  sideWork.setAttribute("data-timeline-row-kind", "work");
  sideColumn.appendChild(sideWork);

  const sideMsgWrap = makeVirtualizedAssistantRow(h.doc, {
    id: "b1",
    text: "پاسخ ترد B در پنل کناری",
    rowIndex: 0,
    topPx: 0,
    inlineMeta: true,
  });
  sideColumn.appendChild(sideMsgWrap.container);
  const sideRoot = sideColumn.querySelector("[data-timeline-root]");
  sideRoot.setAttribute("data-t3dio-main-timeline", "true");
  h.body.appendChild(sidePane);

  h.sandbox.__t3focusContent.syncNow();
  assert.equal(sideRoot.hasAttribute("data-t3dio-main-timeline"), false);
  assert.equal(h.m1Wrap.frame.querySelector("[data-timeline-root]").getAttribute("data-t3dio-main-timeline"), "true");

  // Thread A header counts MUST ignore thread B's assistant message and work row
  const workBtn = h.railCard.querySelector('[data-t3focus-control="work-toggle"]');
  const jumpBtn = h.railCard.querySelector('[data-t3focus-control="jump-unread"]');
  assert.match(jumpBtn.textContent, /Unread 2/, "unread count stays 2 (ignores side-chat b1)");
  assert.match(workBtn.textContent, /Hidden work2/, "work count stays 2 (ignores side-chat work row)");

  // Side-chat message MUST NOT receive a read button wired to thread A or thread A's read attribute
  assert.equal(
    sideMsgWrap.msg.querySelector('[data-t3focus-control="read-btn"]'),
    null,
    "side-chat message gets no thread-A read button"
  );
  assert.equal(sideMsgWrap.msg.dataset.t3focusRead, undefined);

  // Mark all in thread A MUST NOT save b1 under thread A's storage key
  const markAllBtn = h.railCard.querySelector('[data-t3focus-control="mark-all-read"]');
  markAllBtn.dispatch("click");
  await new Promise((r) => setTimeout(r, 15));

  const keyA = Core.getThreadReadStorageKey("local/thread-A");
  assert.ok(h.store[keyA]);
  assert.equal(h.store[keyA].readIds["id:b1"], undefined, "thread B message never saved under thread A");
  assert.ok(h.store[keyA].readIds["id:m1"]);
  assert.ok(h.store[keyA].readIds["id:m2"]);
});

test("S3 regression: overlapping saves from two open T3 tabs use separate storage keys and never clobber each other", async () => {
  const shared = createSharedStorage({}, { setDelayMs: 20 });
  const tabA = createHarness("http://localhost:3773/local/thread-A", {}, { sharedStorage: shared });
  const tabB = createHarness("http://localhost:3773/local/thread-B", {}, { sharedStorage: shared });
  await new Promise((r) => setImmediate(r));

  // Trigger overlapping async saves in both tabs concurrently
  await Promise.all([
    tabA.sandbox.__t3focusContent.handleToggleRead("id:m1"),
    tabB.sandbox.__t3focusContent.handleToggleRead("id:m2"),
  ]);

  const keyA = Core.getThreadReadStorageKey("local/thread-A");
  const keyB = Core.getThreadReadStorageKey("local/thread-B");

  assert.ok(shared.store[keyA], "thread-A key persisted");
  assert.ok(shared.store[keyB], "thread-B key persisted");
  assert.ok(shared.store[keyA].readIds["id:m1"], "thread-A read mark preserved");
  assert.equal(shared.store[keyA].readIds["id:m2"], undefined);
  assert.ok(shared.store[keyB].readIds["id:m2"], "thread-B read mark preserved");
  assert.equal(shared.store[keyB].readIds["id:m1"], undefined);
});

test("Dio Mode has one trigger, keyboard popover, rail actions, fallback and thread-only reset", async () => {
  const key = Core.getThreadReadStorageKey("local/dio");
  const otherKey = Core.getThreadReadStorageKey("local/other");
  const h = createHarness("http://localhost:3773/local/dio", { [otherKey]: { "id:other": 1 } });
  await new Promise(r => setTimeout(r, 15));
  const api = h.sandbox.__t3focusContent;
  const find = id => h.doc.querySelector(`[data-t3focus-control="${id}"]`);
  const trigger = find("trigger"), popover = find("popover");
  assert.equal(h.headerRow.querySelectorAll('[data-t3focus-control="trigger"]').length, 1);
  assert.equal(h.headerRow.querySelector('[data-t3focus-control="work-toggle"]'), null);
  assert.equal(h.nativeCard.nextElementSibling, h.railCard);
  assert.equal(h.railCard.getAttribute("data-thread-find-ignore"), "true");
  assert.equal(popover.hidden, true);
  assert.equal(find("reset-footer").hidden, true);
  trigger.dispatch("click");
  assert.equal(popover.hidden, false);
  assert.equal(trigger.getAttribute("aria-expanded"), "true");
  assert.equal(h.doc.activeElement, find("hideWork"));
  h.fireKeyDown({ key: "Tab", target: h.doc.activeElement });
  assert.equal(h.doc.activeElement, find("dimRead"));
  h.fireKeyDown({ key: "Tab", target: h.doc.activeElement });
  assert.equal(h.doc.activeElement, find("collapseRead"));
  assert.equal(find("sidebarStatus").getAttribute("aria-checked"), "true");
  find("sidebarStatus").dispatch("click");
  assert.equal(api.getSnapshotState().settings.sidebarStatus, false);
  h.fireKeyDown({ key: "Escape" });
  assert.equal(popover.hidden, true);
  assert.equal(h.doc.activeElement, trigger);
  await h.sendMessage({ type: "t3f:toggle-popover" });
  assert.equal(popover.hidden, false);
  h.fireWindow("pointerdown", { target: h.body });
  assert.equal(popover.hidden, true);
  find("rail-settings").dispatch("click");
  assert.equal(popover.hidden, false);
  find("showRailCard").dispatch("click");
  await new Promise(r => setTimeout(r, 15));
  assert.equal(h.railCard.hidden, true);
  assert.equal(find("fallback-actions").hidden, false);
  find("fallback-actions").querySelector('[data-t3focus-control="jump-unread"]').dispatch("click");
  assert.equal(h.msg1.scrolled, 1);
  find("fallback-actions").querySelector('[data-t3focus-control="mark-all-read"]').dispatch("click");
  await new Promise(r => setTimeout(r, 15));
  assert.equal(find("fallback-actions").hidden, true);
  assert.equal(find("unread-pill").hidden, true);
  assert.equal(find("reset-footer").hidden, false);
  assert.match(find("reset-read").textContent, /Reset read in this thread \(2\)/);
  find("reset-read").dispatch("click");
  await new Promise(r => setTimeout(r, 15));
  assert.equal(find("reset-footer").hidden, true);
  assert.equal(h.store[key], undefined);
  assert.ok(h.store[otherKey]);
  await api.saveSettings({ ...api.getSnapshotState().settings, showRailCard: true });
  api.syncNow();
  assert.equal(h.railCard.hidden, false);
  h.railCard.remove();
  api.syncNow();
  assert.equal(h.nativeCard.nextElementSibling, h.railCard, "reanchor after React replacement");
  h.rail.remove();
  api.syncNow();
  assert.equal(find("fallback-actions").hidden, false, "collapsed rail keeps unread access");
  h.sandbox.location.href = "http://localhost:3773/settings";
  api.syncNow();
  assert.equal(find("header-controls").hidden, true);
  assert.equal(popover.hidden, true);
});

const localTool = { label: "Local Tool", url: "http://127.0.0.1:41234" };
const linkSelector = '[data-t3focus-control="sidebar-link"]';

test("sidebar links leave no extra nodes without a valid configuration", async () => {
  for (const sidebarLinks of [undefined, [], [{ ...localTool, url: "javascript:void(0)" }], [{ ...localTool, label: " " }]]) {
    const h = createHarness("t3code://app/#/local/a", {}, { desktop: true, sidebarLinks });
    await new Promise(setImmediate);
    assert.equal(h.rail.childElementCount, 2);
    assert.ok(h.railCard.nextElementSibling === null);
  }
});

test("sidebar links follow the visible rail independently of Dio Mode and send only the configured URL", async () => {
  const docs = { label: "Docs", url: "https://example.test/guide#start" };
  const h = createHarness("t3code://app/#/local/a", {}, { desktop: true, sidebarLinks: [localTool, docs] });
  const calls = [];
  h.sandbox.window.desktopBridge = { openExternal(...args) { calls.push(args); return true; } };
  await new Promise(setImmediate);
  const api = h.sandbox.__t3focusContent;
  const [tool, guide] = h.rail.querySelectorAll(linkSelector);
  assert.ok(tool && guide);
  assert.ok(h.railCard.nextElementSibling === tool.parentElement);
  assert.equal(tool.tagName, "BUTTON");
  assert.equal(tool.textContent, localTool.label);
  assert.equal(tool.getAttribute("aria-label"), "Opens Local Tool in your default browser.");
  assert.equal(tool.dataset.t3dioUi, "true");
  assert.equal(tool.dataset.t3focusUi, "true");
  tool.dispatch("click");
  await api.saveSettings({ showRailCard: false, hideWork: false });
  api.syncNow();
  assert.equal(h.railCard.hidden, true);
  assert.ok(h.nativeCard.nextElementSibling === tool.parentElement);
  guide.dispatch("click");
  assert.deepEqual(calls, [[localTool.url], [docs.url]]);
  h.rail.remove();
  api.syncNow();
  assert.ok(h.doc.querySelector(linkSelector) === null);
  const nextRail = h.rail.cloneNode(false);
  nextRail.appendChild(h.nativeCard);
  h.mainColumn.appendChild(nextRail);
  h.sandbox.location.href = "t3code://app/#/local/b";
  await api.saveSettings({ showRailCard: true });
  api.syncNow();
  api.syncNow();
  assert.ok(h.nativeCard.nextElementSibling === h.railCard);
  assert.equal(nextRail.querySelectorAll(linkSelector).length, 2);
  assert.ok(h.railCard.nextElementSibling === nextRail.querySelector(linkSelector).parentElement);
});

test("sidebar links guard pending dispatches and recover from refusal, rejection and exceptions", async () => {
  const h = createHarness("t3code://app/#/local/a", {}, { desktop: true, sidebarLinks: [localTool] });
  const copied = [];
  h.sandbox.navigator = { clipboard: { async writeText(value) { copied.push(value); } } };
  let release, calls = 0;
  const bridge = h.sandbox.window.desktopBridge = {
    openExternal() { calls++; return new Promise(resolve => { release = resolve; }); },
  };
  await new Promise(setImmediate);
  const tool = h.rail.querySelector(linkSelector);
  assert.ok(tool);
  const action = label => tool.nextElementSibling.querySelectorAll("button").find(button => button.textContent === label);
  tool.dispatch("click");
  tool.dispatch("click");
  assert.equal(calls, 1);
  release(false);
  await new Promise(setImmediate);
  assert.ok(h.doc.activeElement === tool);
  assert.ok(action("Copy local address"));
  action("Try again").dispatch("click");
  assert.equal(calls, 2);
  release(true);
  await new Promise(setImmediate);
  assert.ok(tool.nextElementSibling === null);
  bridge.openExternal = async () => { throw Error("unavailable"); };
  tool.dispatch("click");
  await new Promise(setImmediate);
  const clipboard = h.sandbox.navigator.clipboard;
  const write = clipboard.writeText;
  clipboard.writeText = async () => { throw Error("denied"); };
  action("Copy local address").dispatch("click");
  await new Promise(setImmediate);
  assert.match(tool.nextElementSibling.textContent, /copy the address/);
  clipboard.writeText = write;
  action("Copy local address").dispatch("click");
  await new Promise(setImmediate);
  assert.deepEqual(copied, [localTool.url]);
  assert.ok(tool.nextElementSibling === null);
  bridge.openExternal = () => { throw Error("unavailable"); };
  tool.dispatch("click");
  await new Promise(setImmediate);
  bridge.openExternal = () => new Promise(resolve => { release = resolve; });
  action("Try again").dispatch("click");
  tool.nextElementSibling.querySelector('[aria-label="Dismiss"]').dispatch("click");
  release(false);
  await new Promise(setImmediate);
  assert.ok(tool.nextElementSibling === null);
  assert.ok(h.doc.activeElement === tool);
});

test("sidebar links use the browser fallback without activating disabled reading controls", async () => {
  const h = createHarness("https://example.test/local/a", {}, { desktop: true, sidebarOnly: true, sidebarLinks: [localTool] });
  const calls = [];
  h.sandbox.window.open = (...args) => { calls.push(args); return null; }; // noopener can return null on success
  await new Promise(setImmediate);
  assert.ok(h.railCard === null);
  assert.ok(h.doc.querySelector('[data-t3focus-control="trigger"]') === null);
  assert.equal(h.doc.documentElement.dataset.t3focusHideWork, undefined);
  const tool = h.nativeCard.nextElementSibling.querySelector(linkSelector);
  tool.dispatch("click");
  await new Promise(setImmediate);
  assert.deepEqual(calls, [[localTool.url, "_blank", "noopener,noreferrer"]]);
  assert.ok(tool.nextElementSibling === null);
});

test("Dio Mode defaults to English, follows fa RTL, and falls back cleanly", async () => {
  const h = createHarness("http://localhost:3773/local/locale");
  await new Promise(r => setTimeout(r, 15));
  const api = h.sandbox.__t3focusContent;
  const find = id => h.doc.querySelector(`[data-t3focus-control="${id}"]`);
  assert.equal(find("hideWork").textContent, "Hide work rowsAlt+W");
  assert.equal(find("read-btn").textContent, "Mark read");
  h.doc.documentElement.setAttribute("lang", "fa-IR");
  api.syncNow();
  assert.equal(find("header-controls").getAttribute("dir"), "rtl");
  assert.equal(h.railCard.getAttribute("dir"), "rtl");
  assert.equal(find("read-btn").textContent, "خوندمش");
  assert.equal(find("mark-all-read").textContent, "همه رو خونده کن");
  assert.equal(find("work-count").textContent, "۲");
  await api.handleMarkAllRead(); api.syncNow();
  assert.equal(find("read-btn").textContent, "خونده شده");
  h.doc.documentElement.setAttribute("lang", "de"); api.syncNow();
  assert.equal(find("read-btn").textContent, "Read");
  assert.equal(h.railCard.getAttribute("dir"), "ltr");
});

test("the legacy rail marker cannot take over Dio Mode's rail card", async () => {
  const h = createHarness("http://localhost:3773/local/rail");
  await new Promise(setImmediate);
  const legacy = h.doc.createElement("section");
  legacy.setAttribute("data-t3f-rail-card", "true");
  legacy.setAttribute("data-t3focus-control", "rail-card");
  h.rail.prepend(legacy);
  h.railCard.remove();

  h.sandbox.__t3focusContent.syncNow();
  assert.notEqual(h.railCard, legacy);
  assert.equal(h.nativeCard.nextElementSibling, h.railCard);
  assert.equal(h.rail.children[0], legacy);
  assert.equal(legacy.hasAttribute("dir"), false);
});


test("T3 locale storage is a fallback until html.lang declares the active UI locale", async () => {
  const h = createHarness("http://localhost:3773/local/storage-locale");
  await new Promise(setImmediate);
  h.sandbox.window.localStorage = { getItem(key) {
    assert.equal(key, "t3code:client-settings:v1");
    return JSON.stringify({ language: "fa" });
  } };
  h.fireWindow("storage", { key: "t3code:client-settings:v1" });
  await new Promise(r => setTimeout(r, 15));
  assert.equal(h.railCard.getAttribute("dir"), "rtl");
  h.doc.documentElement.setAttribute("lang", "en");
  h.sandbox.__t3focusContent.syncNow();
  assert.equal(h.railCard.getAttribute("dir"), "ltr");
  h.doc.documentElement.removeAttribute("lang");
  h.sandbox.window.localStorage.getItem = () => "invalid JSON";
  h.sandbox.__t3focusContent.syncNow();
  assert.equal(h.railCard.getAttribute("dir"), "ltr");
});

function desktopStorage(entries = {}) {
  const values = new Map(Object.entries(entries));
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
}

test("desktop keeps settings and thread marks through a simulated renderer reload", async () => {
  const localStorage = desktopStorage();
  const url = "t3code://app/#/threads/local/desktop";
  const options = { desktop: true, localStorage };
  const first = createHarness(url, {}, options);
  await new Promise(setImmediate);
  await first.sandbox.__t3focusContent.handleToggleWork();
  await first.sandbox.__t3focusContent.handleToggleRead("id:m1");
  assert.equal(JSON.parse(localStorage.getItem("t3focus:settings")).hideWork, false);
  assert.ok(JSON.parse(localStorage.getItem("t3f:read:local/desktop")).readIds["id:m1"]);

  const reloaded = createHarness(url, {}, options);
  await new Promise(setImmediate);
  assert.equal(reloaded.doc.documentElement.dataset.t3focusHideWork, "false");
  assert.equal(reloaded.msg1.dataset.t3focusRead, "true");
  assert.equal(reloaded.msg2.dataset.t3focusRead, "false");
  await reloaded.sandbox.__t3focusContent.handleClearThreadRead();
  assert.equal(localStorage.getItem("t3f:read:local/desktop"), null);
});

test("desktop tolerates corrupt settings and blocked storage writes and removals", async () => {
  const settingsKey = "t3focus:settings";
  const readKey = "t3f:read:local/desktop";
  const url = "t3code-dev://app/#/local/desktop";
  const localStorage = desktopStorage({ [settingsKey]: "{", [readKey]: "broken" });
  localStorage.setItem = () => { throw new DOMException("Quota exhausted", "QuotaExceededError"); };
  localStorage.removeItem = () => { throw new DOMException("Storage denied", "SecurityError"); };
  const h = createHarness(url, {}, { desktop: true, localStorage });
  await new Promise(setImmediate);
  const api = h.sandbox.__t3focusContent;
  assert.equal(api.getSnapshotState().settings.hideWork, true);
  assert.equal(api.getSnapshotState().unreadCount, 2);
  await api.handleToggleWork();
  await api.handleToggleRead("id:m1");
  assert.equal(api.getSnapshotState().settings.hideWork, false);
  assert.equal(api.getSnapshotState().unreadCount, 1);
  await api.handleClearThreadRead();
  assert.equal(api.getSnapshotState().unreadCount, 2);

  const locked = createHarness(url, {}, {
    desktop: true,
    localStorage: { getItem() { throw new DOMException("Storage denied", "SecurityError"); } },
  });
  await new Promise(setImmediate);
  await locked.sandbox.__t3focusContent.handleMarkAllRead();
  assert.equal(locked.sandbox.__t3focusContent.getSnapshotState().unreadCount, 0);
});

test("desktop syncs owned settings and read keys from another window", async () => {
  const calls = [];
  const events = [];
  const localStorage = desktopStorage();
  const h = createHarness("t3code://app/#/local/desktop", {}, {
    desktop: true,
    localStorage,
    localized: true,
    typography: {
      enable: () => calls.push("enable"),
      disable: () => calls.push("disable"),
    },
    onSettingsChange: (event) => events.push(event.detail.persianTypography),
  });
  await new Promise(setImmediate);
  const find = id => h.doc.querySelector(`[data-t3focus-control="${id}"]`);
  assert.equal(find("header-controls").parentElement, h.headerRow);
  assert.equal(find("settings-heading").textContent, "Dio Mode");
  assert.equal(find("popover").querySelectorAll('[role="switch"]').length, 6);
  assert.equal(find("typography-divider").nextElementSibling, find("persianTypography"));
  assert.equal(find("unread-pill").textContent, "2");
  assert.equal(h.msg2.querySelector('[data-t3focus-control="read-btn"]').parentElement,
    h.msg2.querySelector('button[aria-label="کپی پیام"]').parentElement);
  for (const id of ["header-controls", "popover", "rail-card", "read-btn"]) {
    assert.equal(find(id).getAttribute("data-t3focus-ui"), "true");
    assert.equal(find(id).getAttribute("data-t3dio-ui"), "true");
  }
  assert.equal(h.doc.querySelector("[title]"), null);
  find("persianTypography").dispatch("click");
  await new Promise(setImmediate);
  assert.equal(find("persianTypography").getAttribute("aria-checked"), "false");

  const notify = (key, newValue, storageArea = localStorage) =>
    h.fireWindow("storage", { key, newValue, storageArea });
  notify("other:settings", JSON.stringify({ persianTypography: true }));
  notify("t3focus:settings", JSON.stringify({ persianTypography: true }), desktopStorage());
  assert.deepEqual(events, [true, false]);
  notify("t3focus:settings", JSON.stringify({ persianTypography: true, hideWork: false }));
  notify("t3f:read:local/desktop", JSON.stringify({ "id:m1": 1, "id:m2": 1 }));
  await new Promise(setImmediate);
  assert.equal(h.doc.documentElement.dataset.t3focusHideWork, "false");
  assert.equal(find("unread-pill").hidden, true);
  assert.deepEqual(calls, ["enable", "disable", "enable"]);
  assert.deepEqual(events, [true, false, true]);
  notify("t3f:read:local/desktop", null);
  await new Promise(setImmediate);
  assert.equal(find("unread-pill").hidden, false);
  assert.equal(find("unread-pill").textContent, "2");
});

test("switching routes during a pending load never applies old read state or writes old actions", async () => {
  const keyA = "t3f:read:local/a";
  const keyB = "t3f:read:local/b";
  let release;
  const delayed = new Promise((resolve) => { release = resolve; });
  const sharedStorage = createSharedStorage({ [keyA]: { "id:m1": 1 } }, {
    beforeRead(keys) { if (keys.includes(keyA)) return delayed; },
  });
  const h = createHarness("t3code://app/#/local/a", {}, { sharedStorage });
  await new Promise(setImmediate);
  const api = h.sandbox.__t3focusContent;
  const actions = [api.handleToggleRead("id:m1"), api.handleMarkAllRead(), api.handleClearThreadRead()];

  h.sandbox.location.href = "t3code://app/#/local/b";
  h.fireWindow("hashchange");
  h.m1Wrap.container.remove();
  h.meta1Container.remove();
  h.msg2.setAttribute("data-message-id", "b2");
  h.msg2.setAttribute("data-timeline-row-id", "row:b2");
  h.timeline.appendChild(makeVirtualizedAssistantRow(h.doc, {
    id: "b3", text: "Another reply in B", rowIndex: 5, topPx: 1100,
  }).container);
  await new Promise(setImmediate);
  release();
  await Promise.all(actions);
  assert.equal(api.getSnapshotState().threadId, "local/b");
  assert.equal(api.getSnapshotState().unreadCount, 2);
  assert.deepEqual(sharedStorage.store, { [keyA]: { "id:m1": 1 } });
  await api.handleToggleRead("id:b2");
  assert.ok(sharedStorage.store[keyB].readIds["id:b2"]);
});

test("the first navigation frame cannot count or mark replies still mounted from the old thread", async () => {
  const h = createHarness("t3code://app/#/local/a");
  await new Promise(setImmediate);
  const api = h.sandbox.__t3focusContent;
  const readKey = "t3f:read:local/b";
  assert.equal(api.getSnapshotState().unreadCount, 2);

  // Keep the chat column, message rows and read controls mounted through frame 1.
  const frames = [];
  h.sandbox.requestAnimationFrame = (run) => frames.push(run);
  h.sandbox.cancelAnimationFrame = (id) => { frames[id - 1] = null; };
  h.sandbox.location.href = "t3code://app/#/local/b";
  h.fireWindow("hashchange");
  frames[0]();
  const pill = h.doc.querySelector('[data-t3focus-control="unread-pill"]');
  assert.equal(pill.hidden, true);
  assert.equal(api.getSnapshotState().unreadCount, 0);
  await api.handleToggleRead("id:m1");
  const markAll = await h.sendMessage({ type: "t3focus:markAllRead" });
  assert.equal(markAll.state.unreadCount, 0);
  assert.equal(h.store[readKey], undefined);

  // LegendList can recycle the same row node for the incoming thread.
  h.m1Wrap.container.remove();
  h.meta1Container.remove();
  h.msg2.setAttribute("data-message-id", "b1");
  h.msg2.setAttribute("data-timeline-row-id", "row:b1");
  api.syncNow();
  assert.equal(pill.textContent, "1");
  assert.equal(api.getSnapshotState().unreadCount, 1);
  await api.handleToggleRead("id:m1");
  assert.equal(h.store[readKey], undefined);
  await api.handleMarkAllRead();
  assert.deepEqual(Object.keys(h.store[readKey].readIds), ["id:b1"]);
  assert.deepEqual(Array.from(h.store[readKey].readThrough.messageKeys), ["id:b1"]);
});

test("a fresh virtualized node for an old reply cannot count or mark it in the destination thread", async () => {
  const h = createHarness("t3code://app/#/local/a");
  await new Promise(setImmediate);
  const api = h.sandbox.__t3focusContent;
  assert.equal(api.getSnapshotState().unreadCount, 2);

  h.m1Wrap.container.remove();
  h.meta1Container.remove();
  h.m2Wrap.container.remove();
  const remounted = makeVirtualizedAssistantRow(h.doc, {
    id: "m2", text: "Old reply remounted on a fresh node", rowIndex: 4, topPx: 900,
  });
  h.timeline.appendChild(remounted.container);
  h.sandbox.location.href = "t3code://app/#/local/b";
  h.fireWindow("hashchange");
  api.syncNow();
  const pill = h.doc.querySelector('[data-t3focus-control="unread-pill"]');
  assert.equal(pill.hidden, true);
  assert.equal(api.getSnapshotState().unreadCount, 0);
  const markAll = await h.sendMessage({ type: "t3focus:markAllRead" });
  assert.equal(markAll.state.unreadCount, 0);
  const readKey = "t3f:read:local/b";
  assert.equal(h.store[readKey], undefined);

  remounted.container.replaceWith(makeVirtualizedAssistantRow(h.doc, {
    id: "b1", text: "Reply in the destination", rowIndex: 2, topPx: 400,
  }).container);
  api.syncNow();
  assert.equal(pill.textContent, "1");
  assert.equal(api.getSnapshotState().unreadCount, 1);
  await api.handleMarkAllRead();
  assert.deepEqual(Object.keys(h.store[readKey].readIds), ["id:b1"]);
  assert.deepEqual(Array.from(h.store[readKey].readThrough.messageKeys), ["id:b1"]);
});

test("the native thread title blocks unseen outgoing replies during a route change", async () => {
  const h = createHarness("t3code://app/#/local/a");
  await new Promise(setImmediate);
  const api = h.sandbox.__t3focusContent;
  const title = h.doc.createElement("h2");
  title.textContent = "First thread";
  h.headerRow.appendChild(title);
  const active = h.doc.createElement("div");
  active.setAttribute("data-sidebar-row", "local:b");
  active.setAttribute("aria-current", "page");
  active.setAttribute("aria-label", "First thread, follow-up, Project");
  const sidebarTitle = h.doc.createElement("span");
  sidebarTitle.className = "min-w-0 text-start text-sm";
  sidebarTitle.setAttribute("dir", "ltr");
  sidebarTitle.textContent = "First thread, follow-up";
  active.appendChild(sidebarTitle);
  h.body.appendChild(active);

  h.m1Wrap.container.remove();
  h.meta1Container.remove();
  h.m2Wrap.container.remove();
  const outgoing = makeVirtualizedAssistantRow(h.doc, { id: "late-a", text: "New reply in A" });
  h.timeline.appendChild(outgoing.container);
  h.sandbox.location.href = "t3code://app/#/local/b";
  assert.equal(api.getSnapshotState().unreadCount, 0, "the header still names A");
  await api.handleMarkAllRead();
  assert.equal(h.store["t3f:read:local/b"], undefined);

  title.textContent = "First thread, follow-up";
  outgoing.container.replaceWith(makeVirtualizedAssistantRow(h.doc, { id: "b1", text: "Reply in B" }).container);
  assert.equal(api.getSnapshotState().unreadCount, 1);
  await api.handleMarkAllRead();
  assert.deepEqual(Object.keys(h.store["t3f:read:local/b"].readIds), ["id:b1"]);
});

test("same-title navigation leaves an unseen outgoing reply with its own thread", async () => {
  const h = createHarness("t3code://app/#/local/a");
  const title = h.doc.createElement("h2");
  title.textContent = "Shared title";
  h.headerRow.appendChild(title);
  const active = h.doc.createElement("div");
  active.setAttribute("data-sidebar-row", "local:a");
  active.setAttribute("aria-current", "page");
  active.setAttribute("aria-label", "Shared title");
  h.body.appendChild(active);
  await new Promise(setImmediate);

  const api = h.sandbox.__t3focusContent;
  const pill = h.doc.querySelector('[data-t3focus-control="unread-pill"]');
  assert.equal(api.getSnapshotState().unreadCount, 2);

  h.m1Wrap.container.remove();
  h.meta1Container.remove();
  h.m2Wrap.container.remove();
  const outgoing = makeVirtualizedAssistantRow(h.doc, { id: "late-a", text: "New reply in A" });
  h.timeline.appendChild(outgoing.container);
  active.setAttribute("data-sidebar-row", "local:b");
  h.sandbox.location.href = "t3code://app/#/local/b";
  h.fireWindow("hashchange");
  api.syncNow();
  assert.equal(pill.hidden, true);
  assert.equal(api.getSnapshotState().unreadCount, 0);
  await api.handleMarkAllRead();
  assert.equal(h.store["t3f:read:local/b"], undefined);

  active.setAttribute("data-sidebar-row", "local:a");
  h.sandbox.location.href = "t3code://app/#/local/a";
  h.fireWindow("hashchange");
  api.syncNow();
  assert.equal(pill.textContent, "3");
  assert.equal(api.getSnapshotState().unreadCount, 3);
  await api.handleMarkAllRead();
  assert.deepEqual(Object.keys(h.store["t3f:read:local/a"].readIds).sort(), ["id:late-a", "id:m1", "id:m2"]);
  assert.equal(api.getSnapshotState().unreadCount, 0);

  active.setAttribute("data-sidebar-row", "local:b");
  h.sandbox.location.href = "t3code://app/#/local/b";
  h.fireWindow("hashchange");
  const incoming = h.doc.createElement("div");
  incoming.className = "messages-timeline-scroll";
  incoming.appendChild(makeVirtualizedAssistantRow(h.doc, { id: "b1", text: "Reply in B" }).container);
  h.timeline.replaceWith(incoming);
  api.syncNow();
  assert.equal(pill.textContent, "1");
  assert.equal(api.getSnapshotState().unreadCount, 1);
  await api.handleMarkAllRead();
  assert.deepEqual(Object.keys(h.store["t3f:read:local/b"].readIds), ["id:b1"]);
  assert.deepEqual(Array.from(h.store["t3f:read:local/b"].readThrough.messageKeys), ["id:b1"]);
  assert.equal(api.getSnapshotState().unreadCount, 0);
});

test("pushState and replaceState preserve arguments and return values and update the route", async () => {
  const calls = [];
  let h;
  const result = {};
  const history = {
    pushState(...args) {
      calls.push([this, args]);
      h.sandbox.location.href = args[2];
      return result;
    },
    replaceState(...args) { return this.originalReplace(...args); },
    originalReplace(...args) { this.pushState(...args); return "replacement"; },
  };
  h = createHarness("t3code-dev://app/#/local/initial", {}, { history });
  await new Promise(setImmediate);
  const first = [{ keep: true }, "", "t3code-dev://app/#/local/next"];
  const second = [null, "", "t3code-dev://app/#/settings/appearance"];
  assert.equal(history.pushState(...first), result);
  assert.equal(history.replaceState(...second), "replacement");
  assert.deepEqual(calls, [[history, first], [history, second]]);
  await new Promise(setImmediate);
  assert.equal(h.doc.querySelector('[data-t3focus-control="header-controls"]').hidden, true);
  h.sandbox.location.href = "t3code-dev://app/#/local/next";
  h.fireWindow("popstate");
  await new Promise(setImmediate);
  assert.equal(h.doc.querySelector('[data-t3focus-control="header-controls"]').hidden, false);
});

test("a queued decoration batch drops its old rows when the route changes", async () => {
  const h = createHarness("t3code://app/#/local/a", {}, { desktop: true, localStorage: desktopStorage() });
  await new Promise(setImmediate);
  const frames = [];
  h.sandbox.requestAnimationFrame = (run) => frames.push(run);
  const extraRows = Array.from({ length: 21 }, (_, index) => {
    const row = makeVirtualizedAssistantRow(h.doc, {
      id: `extra-${index}`, text: "More replies", rowIndex: index + 10, topPx: 1_000 + index * 100,
    });
    h.timeline.appendChild(row.container);
    return row.msg;
  });
  h.sandbox.__t3focusContent.syncNow();
  assert.equal(frames.length, 1);
  const last = extraRows.at(-1);
  assert.equal(last.querySelector('[data-t3focus-control="read-btn"]'), null);
  h.sandbox.location.href = "t3code://app/#/local/b";
  frames.shift()();
  assert.equal(last.querySelector('[data-t3focus-control="read-btn"]'), null);
  assert.equal(frames.length, 1, "The new route gets its own synchronization frame");
});

test("read messages collapse only when overflowing, expand on click or button, and reset cleanly", async () => {
  const h = createHarness("http://localhost:3773/local/collapse-behavior");
  await new Promise(setImmediate);
  const api = h.sandbox.__t3focusContent;
  const find = (id) => h.doc.querySelector(`[data-t3focus-control="${id}"]`);

  // m1 overflows collapsed height (sibling assistant-meta); m2 fits in 1-2 lines (inline meta).
  const text1 = h.msg1.querySelector('[data-thread-find-text="true"]');
  const text2 = h.msg2.querySelector('[data-thread-find-text="true"]');
  text1.clientHeight = 52;
  text1.scrollHeight = 220;
  text2.clientHeight = 24;
  text2.scrollHeight = 24;

  // Add an anchor inside m1 to verify link clicks do not hijack expand.
  const link1 = h.doc.createElement("a");
  link1.setAttribute("href", "https://example.com");
  link1.textContent = "link";
  text1.appendChild(link1);

  // Unread messages never get collapse buttons or collapsible state.
  api.syncNow();
  assert.equal(h.meta1.querySelector('[data-t3focus-control="collapse-btn"]'), null);
  assert.equal(h.msg1.hasAttribute("data-t3focus-collapsible"), false);

  // Mark m1 and m2 read.
  await api.handleToggleRead("id:m1");
  await api.handleToggleRead("id:m2");
  api.syncNow();

  // Overflowing m1 becomes collapsible with Expand button in meta1; short m2 stays uncollapsible with no button.
  assert.equal(h.msg1.dataset.t3focusCollapsible, "true");
  assert.equal(h.msg1.hasAttribute("data-t3focus-expanded"), false);
  const collapseBtn1 = h.meta1.querySelector('[data-t3focus-control="collapse-btn"]');
  assert.ok(collapseBtn1, "overflowing read message gets Expand button");
  assert.equal(collapseBtn1.getAttribute("aria-expanded"), "false");
  assert.equal(collapseBtn1.textContent, "Expand");
  assert.equal(h.msg1.querySelector('[data-t3focus-control="collapse-btn"]'), null, "not duplicated into msg1");

  assert.equal(h.msg2.hasAttribute("data-t3focus-collapsible"), false, "short read message not marked collapsible");
  assert.equal(h.msg2.querySelector('[data-t3focus-control="collapse-btn"]'), null, "short read message gets no Expand button");

  // Clicking a link inside collapsed text1 must not expand m1.
  h.fireWindow("click", { button: 0, target: link1 });
  assert.equal(h.msg1.hasAttribute("data-t3focus-expanded"), false);

  // Active text selection inside collapsed text1 must not expand m1.
  h.sandbox.window.getSelection = () => ({ toString: () => "selected" });
  h.fireWindow("click", { button: 0, target: text1 });
  assert.equal(h.msg1.hasAttribute("data-t3focus-expanded"), false);
  h.sandbox.window.getSelection = () => ({ toString: () => "" });

  // Clicking collapsed text1 expands m1; clicking again while expanded keeps it expanded.
  h.fireWindow("click", { button: 0, target: text1 });
  assert.equal(h.msg1.dataset.t3focusExpanded, "true");
  assert.equal(collapseBtn1.getAttribute("aria-expanded"), "true");
  assert.equal(collapseBtn1.textContent, "Collapse");
  assert.equal(collapseBtn1.dataset.t3focusIcon, "chevron-up");

  h.fireWindow("click", { button: 0, target: text1 });
  assert.equal(h.msg1.dataset.t3focusExpanded, "true", "clicking expanded text does not re-collapse");

  // Persian RTL localization updates Expand/Collapse labels and switch text.
  h.doc.documentElement.setAttribute("lang", "fa");
  api.syncNow();
  assert.equal(collapseBtn1.textContent, "جمع کردن");
  assert.equal(collapseBtn1.getAttribute("dir"), "rtl");
  assert.equal(find("collapseRead").textContent, "جمع کردن پیام‌های خونده‌شده");

  // Virtualization unmount/remount preserves manual expansion while m1 stays read.
  h.m1Wrap.container.remove();
  api.syncNow();
  assert.equal(h.meta1.dataset.t3focusExpanded, "true");
  assert.ok(h.meta1.querySelector('[data-t3focus-control="collapse-btn"]'), "expanded meta keeps Collapse while row is offscreen");
  h.timeline.appendChild(h.m1Wrap.container);
  api.syncNow();
  assert.equal(h.msg1.dataset.t3focusExpanded, "true");

  // Clicking Collapse button folds m1 back; focusing clipped content expands it while keeping read state.
  collapseBtn1.dispatch("click");
  assert.equal(h.msg1.hasAttribute("data-t3focus-expanded"), false);
  assert.equal(collapseBtn1.getAttribute("aria-expanded"), "false");
  assert.equal(collapseBtn1.textContent, "باز کردن");
  text1.scrollTop = 67;
  h.fireWindow("focusin", { target: link1 });
  assert.equal(h.msg1.dataset.t3focusExpanded, "true", "focusing clipped link expands message");
  assert.equal(text1.scrollTop, 0, "focus-expand resets internal scroll offset");
  assert.equal(h.msg1.dataset.t3focusRead, "true", "focus-expand preserves read state");
  assert.equal(collapseBtn1.textContent, "جمع کردن");
  collapseBtn1.dispatch("click");
  assert.equal(h.msg1.hasAttribute("data-t3focus-expanded"), false);

  // Expanding and then clicking Mark all collapses expanded replies cleanly.
  collapseBtn1.dispatch("click");
  assert.equal(h.msg1.dataset.t3focusExpanded, "true");
  await api.handleMarkAllRead();
  api.syncNow();
  assert.equal(h.msg1.hasAttribute("data-t3focus-expanded"), false);

  // Turning collapseRead off in popover removes collapsible state & buttons while keeping dimRead active.
  find("collapseRead").dispatch("click");
  await new Promise((r) => setTimeout(r, 15));
  api.syncNow();
  assert.equal(h.doc.documentElement.dataset.t3focusCollapseRead, "false");
  assert.equal(h.doc.documentElement.dataset.t3focusDimRead, "true");
  assert.equal(h.msg1.hasAttribute("data-t3focus-collapsible"), false);
  assert.equal(h.meta1.querySelector('[data-t3focus-control="collapse-btn"]'), null);

  // Turning collapseRead back on restores collapsed state; marking m1 unread removes it.
  find("collapseRead").dispatch("click");
  await new Promise((r) => setTimeout(r, 15));
  api.syncNow();
  assert.equal(h.msg1.dataset.t3focusCollapsible, "true");
  assert.ok(h.meta1.querySelector('[data-t3focus-control="collapse-btn"]'));

  await api.handleToggleRead("id:m1");
  api.syncNow();
  assert.equal(h.msg1.dataset.t3focusRead, "false");
  assert.equal(h.msg1.hasAttribute("data-t3focus-collapsible"), false);
  assert.equal(h.meta1.querySelector('[data-t3focus-control="collapse-btn"]'), null);
});

test("zero-width silent replies hide inline action bars, keep Persian ZWNJ/ZWJ emoji visible, and preserve legacy readThrough boundaries including intervening replies", async () => {
  const key = Core.getThreadReadStorageKey("local/zwsp-legacy");
  const initialStore = {
    [key]: {
      readIds: { "id:m1": 1000, "id:zwsp-anchor": 1000 },
      unreadIds: {},
      readThrough: {
        anchorKey: "id:zwsp-anchor",
        messageKeys: ["id:m1", "id:zwsp-anchor"],
      },
    },
  };
  const h = createHarness("http://localhost:3773/local/zwsp-legacy", initialStore);

  // Sol S1 case: saved keys [m1, zwsp-anchor], mounted order m0, m1, m2 (intervening!), zwsp-anchor, zwsp-unread, zwnj-only, emoji-reply (newer)
  const m0 = makeVirtualizedAssistantRow(h.doc, { id: "m0", text: "می‌کنم", rowIndex: 1, topPx: 100, inlineMeta: true });
  const zwspAnchor = makeVirtualizedAssistantRow(h.doc, { id: "zwsp-anchor", text: "\u200B\n", rowIndex: 5, topPx: 950, inlineMeta: true });
  const zwspUnread = makeVirtualizedAssistantRow(h.doc, { id: "zwsp-unread", text: "\n\n\u200B\n", rowIndex: 6, topPx: 1050, inlineMeta: true });
  const zwnjOnly = makeVirtualizedAssistantRow(h.doc, { id: "zwnj-only", text: "\u200C\u2060\uFEFF", rowIndex: 7, topPx: 1100, inlineMeta: true });
  const emojiReply = makeVirtualizedAssistantRow(h.doc, { id: "emoji-reply", text: "👨‍👩‍👧", rowIndex: 8, topPx: 1200, inlineMeta: true });

  for (const row of [zwspAnchor, zwspUnread, zwnjOnly]) {
    const bar = row.msg.querySelector("div.flex");
    const forkBtn = h.doc.createElement("button");
    forkBtn.setAttribute("aria-label", "Fork from this response");
    const replyBtn = h.doc.createElement("button");
    replyBtn.setAttribute("aria-label", "Reply to this response");
    const ts = h.doc.createElement("p");
    ts.textContent = "7:59 PM";
    bar.appendChild(forkBtn);
    bar.appendChild(replyBtn);
    bar.appendChild(ts);
  }

  h.timeline.prepend(m0.container);
  h.timeline.appendChild(zwspAnchor.container);
  h.timeline.appendChild(zwspUnread.container);
  h.timeline.appendChild(zwnjOnly.container);
  h.timeline.appendChild(emojiReply.container);

  await new Promise((r) => setTimeout(r, 15));
  const api = h.sandbox.__t3focusContent;
  api.syncNow();

  for (const silentRow of [zwspAnchor, zwspUnread, zwnjOnly]) {
    assert.equal(silentRow.msg.dataset.t3focusEmpty, "true");
    assert.equal(silentRow.msg.hasAttribute("data-t3focus-read"), false);
    assert.equal(silentRow.msg.querySelector('[data-t3focus-control="read-btn"]'), null);
    assert.equal(silentRow.msg.querySelector('[data-t3focus-control="collapse-btn"]'), null);
  }

  // Legacy readThrough anchor id:zwsp-anchor retains its chronology so m0, m1, AND intervening m2 stay read, while newer emoji-reply stays unread.
  assert.equal(m0.msg.hasAttribute("data-t3focus-empty"), false);
  assert.equal(m0.msg.dataset.t3focusRead, "true", "older Persian ZWNJ reply stays read before silent anchor");
  assert.equal(h.msg1.dataset.t3focusRead, "true");
  assert.equal(h.msg2.dataset.t3focusRead, "true", "S1: intervening m2 between m1 and silent anchor stays read");
  assert.equal(emojiReply.msg.hasAttribute("data-t3focus-empty"), false);
  assert.equal(emojiReply.msg.dataset.t3focusRead, "false", "newer reply after silent anchor stays unread");

  const snap = api.getSnapshotState();
  assert.equal(snap.totalAssistantCount, 4);
  assert.equal(snap.readCount, 3);
  assert.equal(snap.unreadCount, 1);

  // Unmounting the silent anchor preserves the observed boundary between m2 and emoji-reply.
  zwspAnchor.container.remove();
  api.syncNow();
  assert.equal(h.msg2.dataset.t3focusRead, "true");
  assert.equal(emojiReply.msg.dataset.t3focusRead, "false");
  assert.equal(api.getSnapshotState().unreadCount, 1);

  // Explicit un-mark on intervening m2 still overrides the silent anchor watermark cleanly.
  await api.handleToggleRead("id:m2");
  api.syncNow();
  assert.equal(h.msg2.dataset.t3focusRead, "false");
  assert.equal(api.getSnapshotState().unreadCount, 2);

  // Mark all saves only the 4 visible replies and never re-saves any zero-width silent turn.
  await api.handleMarkAllRead();
  assert.deepEqual(h.store[key].readThrough.messageKeys, ["id:m0", "id:m1", "id:m2", "id:emoji-reply"]);
  assert.equal(h.store[key].readThrough.anchorKey, "id:emoji-reply");
});

test("readThrough containing only a silent zero-width anchor still covers earlier replies and leaves newer replies unread", async () => {
  const key = Core.getThreadReadStorageKey("local/zwsp-only-rt");
  const initialStore = {
    [key]: {
      readIds: { "id:zwsp-1": 1000 },
      unreadIds: {},
      readThrough: { anchorKey: "id:zwsp-1", messageKeys: ["id:zwsp-1"] },
    },
  };
  const h = createHarness("http://localhost:3773/local/zwsp-only-rt", initialStore);
  // Mount zwsp-1 BETWEEN m1 (rowIndex 2, top 400) and m2 (rowIndex 4, top 900)
  const zwsp1 = makeVirtualizedAssistantRow(h.doc, { id: "zwsp-1", text: "\u200B\n", rowIndex: 3, topPx: 650, inlineMeta: true });
  h.timeline.appendChild(zwsp1.container);
  await new Promise((r) => setTimeout(r, 15));
  const api = h.sandbox.__t3focusContent;
  api.syncNow();
  api.syncNow();
  assert.equal(zwsp1.msg.dataset.t3focusEmpty, "true");
  assert.equal(h.msg1.dataset.t3focusRead, "true", "reply before silent-only anchor stays read");
  assert.equal(h.msg2.dataset.t3focusRead, "false", "reply after silent-only anchor stays unread");
  assert.equal(api.getSnapshotState().totalAssistantCount, 2);
  assert.equal(api.getSnapshotState().readCount, 1);
  assert.equal(api.getSnapshotState().unreadCount, 1);
});

test("S2 regression: Mark All retains a legacy silent anchor until a later visible reply exists", async () => {
  const key = Core.getThreadReadStorageKey("local/silent-boundary-markall");
  const h = createHarness("http://localhost:3773/local/silent-boundary-markall", {
    [key]: {
      readIds: { "id:silent": 1000 },
      unreadIds: { "id:m1": 2000 },
      readThrough: { anchorKey: "id:silent", messageKeys: ["id:m1", "id:silent"] },
    },
  });
  h.m2Wrap.container.remove();
  const silent = makeVirtualizedAssistantRow(h.doc, { id: "silent", text: "\u200B", rowIndex: 6, topPx: 1300 });
  h.timeline.appendChild(silent.container);
  await new Promise(setImmediate);
  const api = h.sandbox.__t3focusContent;
  api.syncNow();
  assert.equal(api.getSnapshotState().unreadCount, 1);

  await api.handleMarkAllRead();
  api.syncNow();
  assert.equal(h.store[key].readThrough.anchorKey, "id:silent", "boundary must not move backward to m1");
  assert.deepEqual(h.store[key].readThrough.messageKeys, ["id:m1", "id:silent"]);

  // Mounting intervening m2 afterward must still be covered by the legacy silent boundary.
  h.timeline.appendChild(h.m2Wrap.container);
  api.syncNow();
  assert.equal(h.msg2.dataset.t3focusRead, "true", "unseen intervening m2 stays read");
  assert.equal(api.getSnapshotState().unreadCount, 0);

  // Once a later visible reply arrives, Mark All migrates the anchor off the silent turn cleanly.
  const newer = makeVirtualizedAssistantRow(h.doc, { id: "newer", text: "پاسخ تازه", rowIndex: 8, topPx: 1700 });
  h.timeline.appendChild(newer.container);
  api.syncNow();
  assert.equal(newer.msg.dataset.t3focusRead, "false");
  await api.handleMarkAllRead();
  api.syncNow();
  assert.equal(h.store[key].readThrough.anchorKey, "id:newer");
  assert.deepEqual(h.store[key].readThrough.messageKeys, ["id:m1", "id:m2", "id:newer"]);
});

test("pending approval rows in work/work-live are excluded from hidden work count while completed approval history still counts", async () => {
  const h = createHarness("http://localhost:3773/local/approval-counts");
  await new Promise(setImmediate);
  const api = h.sandbox.__t3focusContent;
  assert.equal(api.getSnapshotState().hiddenWorkCount, 2);

  // Pending approval inside work row (exact T3 vu markup: data-v2-item-type="approval_request" + data-approval-detail, no data-work-entry-id)
  const pendingWork = h.doc.createElement("div");
  pendingWork.setAttribute("data-timeline-row-kind", "work");
  const pendingCard = h.doc.createElement("div");
  pendingCard.setAttribute("role", "group");
  pendingCard.setAttribute("data-v2-item-type", "approval_request");
  const code = h.doc.createElement("code");
  code.setAttribute("data-approval-detail", "complete");
  code.textContent = "Ran command";
  pendingCard.appendChild(code);
  pendingWork.appendChild(pendingCard);
  h.timeline.appendChild(pendingWork);

  // Pending approval inside work-live row (without data-approval-detail fallback test)
  const pendingLive = h.doc.createElement("div");
  pendingLive.setAttribute("data-timeline-row-kind", "work-live");
  const pendingLiveCard = h.doc.createElement("div");
  pendingLiveCard.setAttribute("data-v2-item-type", "approval_request");
  pendingLive.appendChild(pendingLiveCard);
  h.timeline.appendChild(pendingLive);

  // Completed approval history inside work row (exact T3 Th markup: data-work-entry-id + data-v2-item-type, no data-approval-detail)
  const completedWork = h.doc.createElement("div");
  completedWork.setAttribute("data-timeline-row-kind", "work");
  const completedCard = h.doc.createElement("div");
  completedCard.setAttribute("data-work-entry-id", "entry-1");
  completedCard.setAttribute("data-v2-item-type", "approval_request");
  completedWork.appendChild(completedCard);
  h.timeline.appendChild(completedWork);

  api.syncNow();
  assert.equal(api.getSnapshotState().hiddenWorkCount, 3, "pending approvals excluded, completed approval history counted");
  assert.equal(h.railCard.querySelector('[data-t3focus-control="work-count"]').textContent, "3");

  // Approving transitions pendingWork into a completed work entry -> now counted as hidden work.
  code.remove();
  pendingCard.setAttribute("data-work-entry-id", "entry-2");
  api.syncNow();
  assert.equal(api.getSnapshotState().hiddenWorkCount, 4, "resolved approval returns to hidden work count");
});
