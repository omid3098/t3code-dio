(function () {
  "use strict";

  const Core = globalThis.T3FocusCore;
  if (!Core) return;

  const SVG_NS = "http://www.w3.org/2000/svg";
  const BATCH_SIZE = 20;

  const WORK_SELECTOR = Core.WORK_ROW_KINDS.map(
    (k) => `[data-timeline-row-kind="${k}"]`
  ).join(",");
  const ASSISTANT_MSG_SELECTOR =
    '[data-timeline-row-kind="message"][data-message-role="assistant"]';
  const ASSISTANT_META_SELECTOR =
    '[data-timeline-row-kind="assistant-meta"][data-message-id]';
  const ASSISTANT_ROWS_SELECTOR = `${ASSISTANT_MSG_SELECTOR}, ${ASSISTANT_META_SELECTOR}`;
  const SIDE_PANE_SELECTOR =
    '[data-side-chat-pane], [data-testid="side-thread-pane"]';
  const RAIL_CARD_SELECTOR = '[data-t3dio-ui="true"][data-t3focus-control="rail-card"]';
  const FOCUS_SWITCHES = ["hideWork", "dimRead", "collapseRead", "showRailCard", "sidebarStatus"];
  const sidebarOnly = document.currentScript?.dataset.t3dioSidebarOnly === "true";
  const sidebarLinks = readSidebarLinks(document.currentScript?.dataset.t3dioSidebarLinks);
  let linkStack = null;

  let settings = Core.normalizeSettings(null);
  let settingsVersion = 0;
  const threadReadStates = new Map();
  const loadedThreads = new Set();
  const pendingThreadLoads = new Map();
  const threadStateVersions = new Map();
  const seenByThread = new Map();
  const emptyKeysByThread = new Map();
  const expandedByThread = new Map();
  const mountedRowOwners = new WeakMap();
  const replyOwners = new Map();

  let currentHref = location.href;
  let currentThreadId = Core.parseThreadIdFromUrl(location.href);
  let renderedThread = null;
  let routeVersion = 0;
  let lastJumpedKey = null;
  let syncRafId = null;
  let batchRafId = null;
  let jumpFlashTimer = null;
  let typographySyncPending = true;
  let observer = null;
  let popoverOpen = false;

  const STRINGS = {
    en: {
      hideWork: "Hide work rows", dimRead: "Dim read messages", collapseRead: "Collapse read messages", showRailCard: "Show rail card",
      persianTypography: "Persian typography",
      sidebarStatus: "Sidebar status clarity",
      hiddenWork: "Hidden work", workRows: "Work rows", unread: "Unread", markAll: "Mark all read",
      reset: "Reset read in this thread", markRead: "Mark read", read: "Read", markUnread: "Mark unread",
      expand: "Expand", collapse: "Collapse",
      settings: "Dio Mode",
    },
    fa: {
      hideWork: "مخفی کردن کارها", dimRead: "کم‌رنگ کردن پیام‌های خونده‌شده", collapseRead: "جمع کردن پیام‌های خونده‌شده", showRailCard: "نمایش کارت کناری",
      persianTypography: "تایپوگرافی فارسی",
      sidebarStatus: "وضوح وضعیت سایدبار",
      hiddenWork: "کارهای مخفی", workRows: "کارها", unread: "خونده‌نشده", markAll: "همه رو خونده کن",
      reset: "پاک کردن نشان‌های این ترد", markRead: "خوندمش", read: "خونده شده", markUnread: "خونده‌نشده",
      expand: "باز کردن", collapse: "جمع کردن",
      settings: "تنظیمات Dio Mode",
    },
  };

  function getLocale() {
    let locale = document.documentElement.getAttribute("lang");
    if (!locale) {
      try {
        locale = JSON.parse(window.localStorage.getItem("t3code:client-settings:v1"))?.language;
      } catch {
        // T3's active html.lang remains authoritative when storage is unavailable.
      }
    }
    return typeof locale === "string" && /^fa(?:-|$)/i.test(locale) ? "fa" : "en";
  }

  function text(key) { return STRINGS[getLocale()][key]; }
  function number(value) { return getLocale() === "fa" ? Core.toPersianDigits(value) : String(value); }
  function setText(el, value) { if (el.textContent !== value) el.textContent = value; }

  const hasChromeStorage =
    typeof chrome !== "undefined" &&
    Boolean(chrome.storage && chrome.storage.local);

  const storageFallback = new Map();

  function parseStorageValue(raw) {
    try {
      return raw === null ? undefined : JSON.parse(raw);
    } catch {
      return undefined;
    }
  }

  async function storageGet(keys) {
    if (hasChromeStorage) {
      return await chrome.storage.local.get(keys);
    }
    const out = {};
    for (const key of keys) {
      if (storageFallback.has(key)) {
        out[key] = storageFallback.get(key);
        continue;
      }
      try {
        out[key] = parseStorageValue(window.localStorage.getItem(key));
      } catch {
        // Desktop storage may be unavailable in this renderer.
      }
    }
    return out;
  }

  function writeLocalStorage(key, value) {
    try {
      if (value === undefined) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, JSON.stringify(value));
      storageFallback.delete(key);
    } catch {
      storageFallback.set(key, value);
    }
  }

  async function storageSet(items) {
    if (hasChromeStorage) {
      await chrome.storage.local.set(items);
      return;
    }
    for (const [key, value] of Object.entries(items)) writeLocalStorage(key, value);
  }

  async function storageRemove(keys) {
    if (hasChromeStorage) {
      if (typeof chrome.storage.local.remove === "function") {
        await chrome.storage.local.remove(keys);
      }
      return;
    }
    for (const key of keys) writeLocalStorage(key, undefined);
  }

  function getThreadReadState(threadId) {
    if (!threadId) return Core.createEmptyThreadReadState();
    return threadReadStates.get(threadId) || Core.createEmptyThreadReadState();
  }

  function bumpThreadVersion(threadId) {
    const next = (threadStateVersions.get(threadId) || 0) + 1;
    threadStateVersions.set(threadId, next);
    return next;
  }

  function setCachedThreadReadState(threadId, rawState) {
    const normalized = Core.normalizeThreadReadState(rawState);
    if (Core.isThreadReadStateEmpty(normalized)) {
      threadReadStates.delete(threadId);
    } else {
      threadReadStates.set(threadId, normalized);
    }
    loadedThreads.add(threadId);
    return normalized;
  }

  async function ensureThreadReadLoaded(threadId) {
    if (!threadId) return Core.createEmptyThreadReadState();
    if (loadedThreads.has(threadId)) {
      return getThreadReadState(threadId);
    }
    if (pendingThreadLoads.has(threadId)) {
      return await pendingThreadLoads.get(threadId);
    }
    const storageKey = Core.getThreadReadStorageKey(threadId);
    if (!storageKey) return Core.createEmptyThreadReadState();

    const startVersion = threadStateVersions.get(threadId) || 0;
    const promise = (async () => {
      try {
        const stored = await storageGet([storageKey]);
        refreshCurrentRoute();
        if ((threadStateVersions.get(threadId) || 0) === startVersion) {
          setCachedThreadReadState(threadId, stored[storageKey]);
          if (threadId === currentThreadId) {
            scheduleSync();
          }
        }
        return getThreadReadState(threadId);
      } finally {
        pendingThreadLoads.delete(threadId);
      }
    })();

    pendingThreadLoads.set(threadId, promise);
    return await promise;
  }

  function createIconSvg(kind) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");

    const add = (tag, attrs) => {
      const node = document.createElementNS(SVG_NS, tag);
      for (const [k, v] of Object.entries(attrs)) {
        node.setAttribute(k, v);
      }
      svg.appendChild(node);
    };

    if (kind === "eye-off") {
      add("path", { d: "M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" });
      add("path", { d: "M14.084 14.158a3 3 0 0 1-4.242-4.242" });
      add("path", { d: "M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" });
      add("path", { d: "m2 2 20 20" });
    } else if (kind === "eye") {
      add("path", { d: "M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" });
      add("circle", { cx: "12", cy: "12", r: "3" });
    } else if (kind === "check") {
      add("path", { d: "M20 6 9 17l-5-5" });
    } else if (kind === "check-check") {
      add("path", { d: "M18 6 7 17l-5-5" });
      add("path", { d: "m22 10-7.5 7.5L13 16" });
    } else if (kind === "arrow-down") {
      add("path", { d: "M12 5v14" });
      add("path", { d: "m19 12-7 7-7-7" });
    } else if (kind === "spark") {
      add("path", { d: "m12 3 2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4Z" });
    } else if (kind === "chevron") {
      add("path", { d: "m6 9 6 6 6-6" });
    } else if (kind === "chevron-up") {
      add("path", { d: "m18 15-6-6-6 6" });
    } else if (kind === "more") {
      for (const cx of [5, 12, 19]) add("circle", { cx, cy: 12, r: 1 });
    } else if (kind === "external-link") {
      add("path", { d: "M15 3h6v6M21 3l-9 9M10 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5" });
    } else if (kind === "close") {
      add("path", { d: "M6 6l12 12M18 6 6 18" });
    }
    return svg;
  }

  function applyRootFlags() {
    const rootEl = document.documentElement;
    if (!rootEl) return;
    const hideVal = settings.hideWork ? "true" : "false";
    const dimVal = settings.dimRead ? "true" : "false";
    const collapseVal = settings.collapseRead ? "true" : "false";
    if (rootEl.dataset.t3focusHideWork !== hideVal) {
      rootEl.dataset.t3focusHideWork = hideVal;
    }
    if (rootEl.dataset.t3focusDimRead !== dimVal) {
      rootEl.dataset.t3focusDimRead = dimVal;
    }
    if (rootEl.dataset.t3focusCollapseRead !== collapseVal) {
      rootEl.dataset.t3focusCollapseRead = collapseVal;
    }
  }

  function getMainChatHeader() {
    for (const header of document.querySelectorAll("header[data-chat-header]")) {
      if (!header.closest(SIDE_PANE_SELECTOR)) {
        return header;
      }
    }
    return null;
  }

  function getMainChatScope() {
    const header = getMainChatHeader();
    if (header) {
      const column = header.closest("[data-chat-column]");
      if (column) return column;
    }
    return document;
  }

  function tagMainTimeline(mainScope) {
    for (const root of document.querySelectorAll("[data-timeline-root], [data-t3dio-main-timeline]")) {
      const isMain = currentThreadId && root.hasAttribute("data-timeline-root") &&
        (mainScope === document || mainScope.contains(root)) && !isInsideSidePane(root, mainScope);
      setOptionalBoolAttr(root, "data-t3dio-main-timeline", Boolean(isMain));
    }
  }

  function isInsideSidePane(el, mainScope) {
    if (!el) return true;
    if (el.closest(SIDE_PANE_SELECTOR)) {
      return true;
    }
    if (mainScope === document) {
      const col = el.closest("[data-chat-column]");
      if (col && !col.querySelector("header[data-chat-header]")) {
        const mainHeader = getMainChatHeader();
        if (mainHeader && mainHeader.closest("[data-chat-column]")) {
          return true;
        }
      }
    }
    return false;
  }

  function parseNonNegativeInt(raw) {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const num = Number(trimmed);
    return Number.isSafeInteger(num) ? num : null;
  }

  function parseAbsoluteTopPx(el) {
    if (!el) return null;
    let pos = "";
    let topStr = "";
    if (el.style && typeof el.style === "object") {
      if (typeof el.style.position === "string") pos = el.style.position.trim().toLowerCase();
      if (typeof el.style.top === "string") topStr = el.style.top.trim();
    }
    if (!pos || !topStr) {
      const styleAttr = el.getAttribute("style") || "";
      if (styleAttr) {
        if (!pos) {
          const pm = styleAttr.match(/(?:^|;)\s*position\s*:\s*([a-z-]+)/i);
          if (pm) pos = pm[1].toLowerCase();
        }
        if (!topStr) {
          const tm = styleAttr.match(/(?:^|;)\s*top\s*:\s*([^;]+)/i);
          if (tm) topStr = tm[1].trim();
        }
      }
    }
    if (pos !== "absolute" && pos !== "sticky") return null;
    if (!topStr) return null;
    if (topStr === "0") return 0;
    const m = topStr.match(/^(-?\d+(?:\.\d+)?)px$/i);
    if (!m) return null;
    const value = Number(m[1]);
    // Ignore LegendList's offscreen negative sentinel (-1e7).
    return Number.isFinite(value) && value >= 0 ? value : null;
  }

  function extractRowMetrics(el) {
    let rowIndex = null;
    let layoutTop = null;
    let cur = el;
    for (let depth = 0; cur && depth < 6; depth++) {
      if (rowIndex === null) {
        const idxAttr =
          cur.getAttribute("data-index") ?? cur.getAttribute("data-row-index");
        const parsed = parseNonNegativeInt(idxAttr);
        if (parsed !== null) rowIndex = parsed;
      }
      if (layoutTop === null) {
        const topPx = parseAbsoluteTopPx(cur);
        if (topPx !== null) layoutTop = topPx;
      }
      if (rowIndex !== null && layoutTop !== null) break;
      if (
        cur.matches &&
        cur.matches(".messages-timeline-scroll, [data-chat-column]")
      ) {
        break;
      }
      cur = cur.parentElement;
    }
    return { rowIndex, layoutTop };
  }

  function sortEntriesInTimelineOrder(entries) {
    if (entries.length <= 1) return entries;
    return entries.slice().sort((a, b) => {
      if (a.rowIndex !== null && b.rowIndex !== null && a.rowIndex !== b.rowIndex) {
        return a.rowIndex - b.rowIndex;
      }
      if (
        a.layoutTop !== null &&
        b.layoutTop !== null &&
        a.layoutTop !== b.layoutTop
      ) {
        return a.layoutTop - b.layoutTop;
      }
      return a.domOrder - b.domOrder;
    });
  }

  function getNativeContent(rowEl) {
    const clone = rowEl.cloneNode(true);
    for (const ui of clone.querySelectorAll("[data-t3focus-ui]")) {
      ui.remove();
    }
    for (const el of clone.querySelectorAll("[class]")) {
      if ((el.getAttribute("class") || "").split(/\s+/).some((c) => /^(t3f-|t3focus-|sr-only$)/.test(c))) el.remove();
    }
    for (const el of clone.querySelectorAll('[hidden], [aria-hidden="true"], script, style')) el.remove();
    return clone;
  }

  function setEmptyShell(row, empty) {
    if (!row) return;
    if (empty) {
      row.setAttribute("data-t3focus-empty", "true");
      row.removeAttribute("data-t3focus-read");
      row.removeAttribute("data-t3focus-expanded");
      row.removeAttribute("data-t3focus-collapsible");
      row.removeAttribute("data-t3focus-msg-key");
      for (const ui of row.querySelectorAll('[data-t3focus-control="read-btn"], [data-t3focus-control="collapse-btn"], [data-t3focus-control="inline-meta"]')) ui.remove();
    } else {
      row.removeAttribute("data-t3focus-empty");
    }
  }

  function collectAssistantEntries(rows, threadId) {
    const msgRows = [];
    const metaById = new Map();
    for (const { row } of rows) {
      if (row.matches(ASSISTANT_MSG_SELECTOR)) {
        msgRows.push(row);
      } else {
        const id = (row.getAttribute("data-message-id") || "").trim();
        if (id) metaById.set(id, row);
      }
    }

    const fpCounts = new Map();
    const entries = [];
    const ordered = [];
    const seenIds = new Set();
    const emptyKeys = emptyKeysByThread.get(threadId) || new Set();
    emptyKeysByThread.set(threadId, emptyKeys);
    const anchorKey = getThreadReadState(threadId).readThrough?.anchorKey || null;
    let domOrder = 0;

    for (const rowEl of msgRows) {
      const messageId = (rowEl.getAttribute("data-message-id") || "").trim();
      if (messageId) seenIds.add(messageId);
      const native = getNativeContent(rowEl);
      const textHost = native.querySelector('[data-thread-find-text="true"]') || native;
      const text = textHost.textContent || "";
      const empty = !Core.hasVisibleText(text) && !textHost.querySelector("svg") && !native.querySelector(
        'img, picture, video, audio, iframe, object, embed, canvas, table, pre, code, a[href], [data-attachment-id], [data-timeline-row-kind="proposed-plan"], [data-timeline-row-kind="html-render"], [data-timeline-row-kind="mcp-app"]'
      );
      const metaRow = messageId ? metaById.get(messageId) || null : null;
      const previousKey = rowEl.getAttribute("data-t3focus-msg-key");
      setEmptyShell(rowEl, empty);
      setEmptyShell(metaRow, empty);
      const knownKey = messageId ? Core.getMessageKey({ messageId }) : previousKey;
      if (messageId) {
        if (empty) emptyKeys.add(knownKey);
        else emptyKeys.delete(knownKey);
      } else if (empty && previousKey) {
        emptyKeys.add(previousKey);
      }
      if (empty) {
        if (knownKey && knownKey === anchorKey) {
          const rowMetrics = extractRowMetrics(rowEl);
          const metaMetrics =
            metaRow && (rowMetrics.rowIndex === null || rowMetrics.layoutTop === null)
              ? extractRowMetrics(metaRow)
              : { rowIndex: null, layoutTop: null };
          ordered.push({
            messageKey: knownKey,
            rowIndex: rowMetrics.rowIndex ?? metaMetrics.rowIndex,
            layoutTop: rowMetrics.layoutTop ?? metaMetrics.layoutTop,
            domOrder: domOrder++,
          });
        }
        continue;
      }
      let messageKey;
      if (messageId) {
        messageKey = Core.getMessageKey({ messageId });
      } else {
        const norm = Core.normalizeTextForFingerprint(text);
        const occ = fpCounts.get(norm) || 0;
        fpCounts.set(norm, occ + 1);
        messageKey = Core.getMessageKey({ text, occurrenceIndex: occ });
      }
      emptyKeys.delete(messageKey);
      const rowMetrics = extractRowMetrics(rowEl);
      const metaMetrics =
        metaRow && (rowMetrics.rowIndex === null || rowMetrics.layoutTop === null)
          ? extractRowMetrics(metaRow)
          : { rowIndex: null, layoutTop: null };
      const entry = {
        messageKey,
        messageId,
        rowEl,
        metaRow,
        rowIndex: rowMetrics.rowIndex ?? metaMetrics.rowIndex,
        layoutTop: rowMetrics.layoutTop ?? metaMetrics.layoutTop,
        domOrder: domOrder++,
      };
      entries.push(entry);
      ordered.push(entry);
    }

    // Handle standalone assistant-meta rows if virtualizer unmounted their message row.
    for (const [messageId, metaRow] of metaById.entries()) {
      if (seenIds.has(messageId)) continue;
      const messageKey = Core.getMessageKey({ messageId });
      const native = getNativeContent(metaRow);
      const empty = emptyKeys.has(messageKey) || (!Core.hasVisibleText(native.textContent) && !native.querySelector(
        'button[aria-label="Copy message"], button[aria-label="Reply to this response"]'
      ));
      setEmptyShell(metaRow, empty);
      if (empty) emptyKeys.add(messageKey);
      else emptyKeys.delete(messageKey);
      if (empty) {
        if (messageKey === anchorKey) {
          const metaMetrics = extractRowMetrics(metaRow);
          ordered.push({
            messageKey,
            rowIndex: metaMetrics.rowIndex,
            layoutTop: metaMetrics.layoutTop,
            domOrder: domOrder++,
          });
        }
        continue;
      }
      const metaMetrics = extractRowMetrics(metaRow);
      const entry = {
        messageKey,
        messageId,
        rowEl: null,
        metaRow,
        rowIndex: metaMetrics.rowIndex,
        layoutTop: metaMetrics.layoutTop,
        domOrder: domOrder++,
      };
      entries.push(entry);
      ordered.push(entry);
    }

    const mountedEntries = sortEntriesInTimelineOrder(entries);
    for (let i = 0; i < mountedEntries.length; i++) {
      mountedEntries[i].domOrder = i;
    }
    const orderedEntries =
      ordered.length === entries.length
        ? mountedEntries
        : sortEntriesInTimelineOrder(ordered);
    return { mountedEntries, orderedEntries };
  }

  function hasPendingApproval(row) {
    if (!row) return false;
    if (row.hasAttribute("data-approval-detail") || row.querySelector("[data-approval-detail]")) return true;
    const approvalRows = [row, ...row.querySelectorAll('[data-v2-item-type="approval_request"]')];
    return approvalRows.some((el) =>
      el.getAttribute("data-v2-item-type") === "approval_request" && !el.hasAttribute("data-work-entry-id")
    );
  }

  function countMainWorkRows(mainScope) {
    const scope = mainScope || getMainChatScope();
    let count = 0;
    for (const row of scope.querySelectorAll(WORK_SELECTOR)) {
      if (!isInsideSidePane(row, scope) && !hasPendingApproval(row)) count++;
    }
    return count;
  }

  function recordSeenEntries(threadId, orderedEntries) {
    if (!threadId) return;
    let map = seenByThread.get(threadId) || new Map();
    const emptyKeys = emptyKeysByThread.get(threadId) || new Set();
    const rt = getThreadReadState(threadId).readThrough;
    // Keep a legacy silent readThrough anchor only in the chronology map so older
    // replies before it stay covered without surfacing or counting the silent turn.
    const retainedAnchorKey = rt && emptyKeys.has(rt.anchorKey) ? rt.anchorKey : null;
    for (const key of emptyKeys) {
      if (key === retainedAnchorKey) continue;
      const removed = map.get(key);
      if (removed) {
        for (const entry of map.values()) {
          if (entry.successors.delete(key)) {
            for (const succ of removed.successors) {
              if (succ !== key && succ !== entry.messageKey) {
                entry.successors.add(succ);
              }
            }
          }
        }
        map.delete(key);
      }
    }
    for (const entry of map.values()) {
      for (const key of entry.successors) {
        if (!map.has(key)) entry.successors.delete(key);
      }
    }
    if (rt && !map.has(rt.anchorKey)) {
      map = new Map([
        ...rt.messageKeys
          .filter((key) => key === retainedAnchorKey || !emptyKeys.has(key))
          .map((messageKey) => [messageKey, { messageKey, successors: new Set() }]),
        ...map,
      ]);
    }
    let previous = null;
    // Retain only neighbor relationships observed together, never a pixel boundary.
    for (const entry of orderedEntries) {
      if (!map.has(entry.messageKey)) {
        map.set(entry.messageKey, { messageKey: entry.messageKey, successors: new Set() });
      }
      map.get(entry.messageKey).scrollTop = entry.layoutTop;
      if (previous !== null && previous !== entry.messageKey) {
        map.get(previous).successors.add(entry.messageKey);
      }
      previous = entry.messageKey;
    }

    const incoming = new Map(Array.from(map.keys(), (key) => [key, 0]));
    for (const entry of map.values()) {
      for (const key of entry.successors) incoming.set(key, incoming.get(key) + 1);
    }
    const positions = new Map(Array.from(map.keys(), (key, i) => [key, i]));
    const ready = Array.from(map.keys()).filter((key) => incoming.get(key) === 0);
    const order = [];
    while (ready.length) {
      const next = ready.shift();
      order.push(next);
      for (const key of map.get(next).successors) {
        incoming.set(key, incoming.get(key) - 1);
        if (incoming.get(key) === 0) {
          const index = ready.findIndex((candidate) => positions.get(candidate) > positions.get(key));
          ready.splice(index === -1 ? ready.length : index, 0, key);
        }
      }
    }
    if (order.length === map.size) {
      // Saved positions are preferences; observed predecessors share their successors' priority.
      for (let i = order.length - 1; i >= 0; i--) {
        const key = order[i];
        for (const successor of map.get(key).successors) {
          positions.set(key, Math.min(positions.get(key), positions.get(successor)));
        }
      }
      order.sort((a, b) => positions.get(a) - positions.get(b));
      map = new Map(order.map((key) => [key, map.get(key)]));
    }
    // Conflicting layout observations must not discard any replies.
    seenByThread.set(threadId, map);
  }

  function getRenderedTimelineKey(scroller) {
    if (!scroller) return null;
    if (typeof globalThis.T3FocusTimelineKey === "function") return globalThis.T3FocusTimelineKey(scroller);
    if (!globalThis.chrome?.runtime?.id) return null;

    // Request the key from the page during this DOM read, before the next render can replace it.
    let key = null;
    const receive = (event) => {
      if (event.target === scroller && typeof event.detail === "string") key = event.detail;
    };
    scroller.addEventListener("t3focus:timeline-key", receive);
    try {
      scroller.dispatchEvent(new Event("t3focus:request-timeline-key"));
    } finally {
      scroller.removeEventListener("t3focus:timeline-key", receive);
    }
    return key;
  }

  function renderedThreadMatches(threadId, scroller, title) {
    const sidebarKey = threadId.split("/").slice(-2).join(":");
    const timelineKey = getRenderedTimelineKey(scroller);
    if (timelineKey && timelineKey !== sidebarKey) return false;

    // Without React's display key, new rows in the same scroller can still belong to the outgoing thread.
    if (renderedThread && threadId !== renderedThread.id && renderedThread.title &&
        (!title || title === renderedThread.title) && !timelineKey &&
        (!scroller || scroller === renderedThread.scroller)) return false;

    // T3's desktop sidebar uses environmentId:threadId and marks the active row with aria-current.
    if (!title) return true;
    for (const row of document.querySelectorAll('[data-sidebar-row][aria-current="page"], a[href][aria-current="page"]')) {
      const href = row.getAttribute("href");
      const target = href?.startsWith("#/") ? href.slice(1) : href;
      if (row.getAttribute("data-sidebar-row") !== sidebarKey && Core.parseThreadIdFromUrl(target) !== threadId) continue;
      const titleSpan = row.querySelector("span.min-w-0.text-start.text-sm[dir]");
      const rowTitle = (titleSpan?.firstChild?.textContent || titleSpan?.textContent)?.trim();
      if (rowTitle) return rowTitle === title;
      const label = (row.getAttribute("aria-label") || row.textContent)?.trim();
      if (label) return label === title || label.startsWith(title + ", ");
    }
    return true;
  }

  function syncSeenEntries(threadId, mainScope) {
    if (!threadId) return [];
    const heading = getMainChatHeader()?.querySelector("h2");
    const title = (heading?.getAttribute("aria-label") || heading?.textContent)?.trim();
    const scroller = Array.from(mainScope.querySelectorAll(".messages-timeline-scroll"))
      .find((el) => !isInsideSidePane(el, mainScope));
    if (!renderedThreadMatches(threadId, scroller, title)) return null;
    const rows = [];
    // The URL and sidebar can advance before T3 replaces or recycles timeline rows.
    for (const row of mainScope.querySelectorAll(ASSISTANT_ROWS_SELECTOR)) {
      if (isInsideSidePane(row, mainScope)) continue;
      const rowId = row.getAttribute("data-timeline-row-id");
      const messageId = row.getAttribute("data-message-id")?.trim();
      const key = rowId || messageId;
      const replyId = messageId ? "message:" + messageId : rowId && "row:" + rowId;
      const owner = mountedRowOwners.get(row);
      if (owner && owner.key === key && owner.threadId !== threadId) return null;
      if (replyId && replyOwners.has(replyId) && replyOwners.get(replyId) !== threadId) return null;
      rows.push({ row, key, replyId, threadId });
    }
    if (renderedThread?.id !== threadId) {
      renderedThread = { id: threadId, title, scroller };
    } else {
      if (title) renderedThread.title = title;
      if (scroller) renderedThread.scroller = scroller;
    }
    for (const mount of rows) {
      mountedRowOwners.set(mount.row, mount);
      if (mount.replyId) replyOwners.set(mount.replyId, threadId);
    }
    const { mountedEntries, orderedEntries } = collectAssistantEntries(rows, threadId);
    recordSeenEntries(threadId, orderedEntries);
    return mountedEntries;
  }

  function getCombinedThreadEntries(threadId, mountedEntries) {
    if (!mountedEntries) return [];
    const seen = seenByThread.get(threadId);
    if (!seen) return mountedEntries;
    const emptyKeys = emptyKeysByThread.get(threadId);
    const mounted = new Map(mountedEntries.map((entry) => [entry.messageKey, entry]));
    const combined = [];
    for (const [key, entry] of seen) {
      if (emptyKeys && emptyKeys.has(key)) continue;
      combined.push(mounted.get(key) || entry);
    }
    return combined;
  }

  function buildWatermarkContext(threadId) {
    const seen = seenByThread.get(threadId);
    return { order: new Map(Array.from(seen?.keys() || [], (key, index) => [key, index])) };
  }

  function findMetaActionBar(entry) {
    const host = entry.metaRow || entry.rowEl;
    if (!host) return null;
    const copyBtn = host.querySelector('button[aria-label="Copy message"]');
    if (copyBtn && copyBtn.parentElement) return copyBtn.parentElement;
    const textHost = host.querySelector('[data-thread-find-text="true"]');
    for (const bar of host.querySelectorAll('[data-message-actions], [role="toolbar"], .flex.items-center')) {
      if (textHost && (textHost.contains(bar) || bar.contains(textHost))) continue;
      if ([...bar.querySelectorAll("button")].some((button) => !isOwnUiNode(button))) return bar;
    }
    if (entry.metaRow) return entry.metaRow.querySelector("div.flex") || entry.metaRow;

    const existingFallback = host.querySelector('[data-t3focus-control="inline-meta"]');
    if (existingFallback) return existingFallback;

    const fallback = uiElement("div", "inline-meta", "t3focus-inline-meta");
    host.appendChild(fallback);
    return fallback;
  }

  function updateReadButtonVisual(btn, isRead) {
    const pressed = isRead ? "true" : "false";
    const expectedLabel = text(isRead ? "read" : "markRead");
    const expectedAria = text(isRead ? "markUnread" : "markRead");
    btn.setAttribute("dir", getLocale() === "fa" ? "rtl" : "ltr");
    const iconKind = isRead ? "check-check" : "check";

    if (btn.getAttribute("aria-pressed") !== pressed) {
      btn.setAttribute("aria-pressed", pressed);
    }
    if (btn.getAttribute("aria-label") !== expectedAria) {
      btn.setAttribute("aria-label", expectedAria);
    }

    const labelSpan = btn.querySelector('[data-t3focus-part="label"]');
    if (labelSpan && labelSpan.textContent !== expectedLabel) {
      labelSpan.textContent = expectedLabel;
    }

    if (btn.dataset.t3focusIcon !== iconKind) {
      btn.dataset.t3focusIcon = iconKind;
      const oldSvg = btn.querySelector("svg");
      const newSvg = createIconSvg(iconKind);
      if (oldSvg) {
        oldSvg.replaceWith(newSvg);
      } else {
        btn.prepend(newSvg);
      }
    }
  }

  function createReadButton(messageKey) {
    const btn = uiElement("button", "read-btn", "t3focus-read-btn");
    btn.type = "button";
    btn.setAttribute("data-t3focus-msg-key", messageKey);

    const svg = createIconSvg("check");
    btn.dataset.t3focusIcon = "check";
    const label = document.createElement("span");
    label.setAttribute("data-t3focus-part", "label");
    label.textContent = text("markRead");

    btn.appendChild(svg);
    btn.appendChild(label);

    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      const key = btn.getAttribute("data-t3focus-msg-key");
      if (!key) return;
      handleToggleRead(key);
    });

    return btn;
  }

  function getExpandedKeys(threadId, create = false) {
    if (!threadId) return null;
    let set = expandedByThread.get(threadId);
    if (!set && create) {
      set = new Set();
      expandedByThread.set(threadId, set);
    }
    return set || null;
  }

  function clearExpandedKey(threadId, messageKey) {
    const set = expandedByThread.get(threadId);
    if (!set) return;
    set.delete(messageKey);
    if (set.size === 0) expandedByThread.delete(threadId);
  }

  function isBodyOverflowingCollapsed(rowEl) {
    if (!rowEl) return false;
    const textHost = rowEl.querySelector('[data-thread-find-text="true"]');
    if (!textHost) return false;
    const alreadyClamped = rowEl.getAttribute("data-t3focus-collapsible") === "true";
    if (!alreadyClamped) rowEl.setAttribute("data-t3focus-measuring", "true");
    try {
      if (typographySyncPending) {
        typographySyncPending = false;
        // Typography scans the document once and settles layout for the whole batch.
        globalThis.T3DioTypography?.syncNow?.();
      }
      const clientH = textHost.clientHeight;
      const scrollH = textHost.scrollHeight;
      if (typeof clientH !== "number" || typeof scrollH !== "number" || clientH <= 0) {
        return false;
      }
      return scrollH - clientH > 1;
    } finally {
      if (!alreadyClamped) rowEl.removeAttribute("data-t3focus-measuring");
    }
  }

  function updateCollapseButtonVisual(btn, isExpanded) {
    const expandedStr = isExpanded ? "true" : "false";
    const labelText = text(isExpanded ? "collapse" : "expand");
    const iconKind = isExpanded ? "chevron-up" : "chevron";
    btn.setAttribute("dir", getLocale() === "fa" ? "rtl" : "ltr");
    if (btn.getAttribute("aria-expanded") !== expandedStr) {
      btn.setAttribute("aria-expanded", expandedStr);
    }
    if (btn.getAttribute("aria-label") !== labelText) {
      btn.setAttribute("aria-label", labelText);
    }
    const labelSpan = btn.querySelector('[data-t3focus-part="label"]');
    if (labelSpan && labelSpan.textContent !== labelText) {
      labelSpan.textContent = labelText;
    }
    if (btn.dataset.t3focusIcon !== iconKind) {
      btn.dataset.t3focusIcon = iconKind;
      const oldSvg = btn.querySelector("svg");
      const newSvg = createIconSvg(iconKind);
      if (oldSvg) {
        oldSvg.replaceWith(newSvg);
      } else {
        btn.prepend(newSvg);
      }
    }
  }

  function createCollapseButton(messageKey) {
    const btn = uiElement("button", "collapse-btn", "t3focus-collapse-btn");
    btn.type = "button";
    btn.setAttribute("data-t3focus-msg-key", messageKey);

    const svg = createIconSvg("chevron");
    btn.dataset.t3focusIcon = "chevron";
    const label = document.createElement("span");
    label.setAttribute("data-t3focus-part", "label");
    label.textContent = text("expand");

    btn.appendChild(svg);
    btn.appendChild(label);

    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      const key = btn.getAttribute("data-t3focus-msg-key");
      if (!key) return;
      handleToggleExpand(key);
    });

    return btn;
  }

  function setOptionalBoolAttr(el, attr, enabled) {
    if (!el) return;
    if (enabled) {
      if (el.getAttribute(attr) !== "true") el.setAttribute(attr, "true");
    } else if (el.hasAttribute(attr)) {
      el.removeAttribute(attr);
    }
  }

  function decorateAssistantEntry(entry, threadId, threadState, wmCtx) {
    const isRead = threadId
      ? Core.isEntryRead(threadState, entry, wmCtx)
      : false;
    const readStr = isRead ? "true" : "false";
    const expandedSet = getExpandedKeys(threadId);
    const isExpanded = Boolean(
      isRead && settings.collapseRead && expandedSet && expandedSet.has(entry.messageKey)
    );
    if (!isRead && expandedSet && expandedSet.has(entry.messageKey)) {
      clearExpandedKey(threadId, entry.messageKey);
    }

    if (entry.rowEl) {
      if (entry.rowEl.dataset.t3focusRead !== readStr) {
        entry.rowEl.dataset.t3focusRead = readStr;
      }
      if (entry.rowEl.dataset.t3focusMsgKey !== entry.messageKey) {
        entry.rowEl.dataset.t3focusMsgKey = entry.messageKey;
      }
      setOptionalBoolAttr(entry.rowEl, "data-t3focus-expanded", isExpanded);
    }
    if (entry.metaRow) {
      if (entry.metaRow.dataset.t3focusRead !== readStr) {
        entry.metaRow.dataset.t3focusRead = readStr;
      }
      if (entry.metaRow.dataset.t3focusMsgKey !== entry.messageKey) {
        entry.metaRow.dataset.t3focusMsgKey = entry.messageKey;
      }
      setOptionalBoolAttr(entry.metaRow, "data-t3focus-expanded", isExpanded);
    }

    const isCollapsible = Boolean(
      isRead &&
      settings.collapseRead &&
      (isExpanded || isBodyOverflowingCollapsed(entry.rowEl))
    );
    setOptionalBoolAttr(entry.rowEl, "data-t3focus-collapsible", isCollapsible);
    setOptionalBoolAttr(entry.metaRow, "data-t3focus-collapsible", isCollapsible);
    if (entry.rowEl && (isExpanded || isCollapsible)) {
      const textHost = entry.rowEl.querySelector('[data-thread-find-text="true"]');
      if (textHost) {
        if (
          !isExpanded &&
          document.activeElement &&
          textHost.contains(document.activeElement) &&
          isTargetClippedInHost(document.activeElement, textHost) &&
          typeof document.activeElement.blur === "function"
        ) {
          document.activeElement.blur();
        }
        if (textHost.scrollTop) textHost.scrollTop = 0;
      }
    }

    if (!threadId) return;

    const hostBar = findMetaActionBar(entry);
    if (!hostBar) return;

    // Remove stale duplicate buttons if T3 moved meta from inline to assistant-meta or back.
    if (entry.rowEl && entry.metaRow) {
      for (const stale of entry.rowEl.querySelectorAll('[data-t3focus-control="read-btn"], [data-t3focus-control="collapse-btn"]')) {
        if (!hostBar.contains(stale)) stale.remove();
      }
      const staleWrap = entry.rowEl.querySelector('[data-t3focus-control="inline-meta"]');
      if (staleWrap && staleWrap.childElementCount === 0) {
        staleWrap.remove();
      }
    }

    let btn = hostBar.querySelector('[data-t3focus-control="read-btn"]');
    if (!btn) {
      btn = createReadButton(entry.messageKey);
      hostBar.appendChild(btn);
    } else if (btn.getAttribute("data-t3focus-msg-key") !== entry.messageKey) {
      btn.setAttribute("data-t3focus-msg-key", entry.messageKey);
    }
    updateReadButtonVisual(btn, isRead);

    let collapseBtn = hostBar.querySelector('[data-t3focus-control="collapse-btn"]');
    if (isCollapsible) {
      if (!collapseBtn) {
        collapseBtn = createCollapseButton(entry.messageKey);
        hostBar.appendChild(collapseBtn);
      } else if (collapseBtn.getAttribute("data-t3focus-msg-key") !== entry.messageKey) {
        collapseBtn.setAttribute("data-t3focus-msg-key", entry.messageKey);
      }
      updateCollapseButtonVisual(collapseBtn, isExpanded);
    } else if (collapseBtn) {
      collapseBtn.remove();
    }
  }

  function getHeaderInsertContainer() {
    const header = getMainChatHeader();
    if (!header) return null;
    const breadcrumbNav = header.querySelector('nav[aria-label="Thread breadcrumb"]') || header.querySelector("nav");
    if (breadcrumbNav && breadcrumbNav.parentElement) {
      return breadcrumbNav.parentElement;
    }
    const innerFlex = header.querySelector(":scope > div");
    return innerFlex || header;
  }

  function uiElement(tag, id, className) {
    const el = document.createElement(tag);
    el.setAttribute("data-t3dio-ui", "true");
    el.setAttribute("data-t3focus-ui", "true");
    el.setAttribute("data-t3focus-control", id);
    el.setAttribute("data-thread-find-ignore", "true");
    if (className) el.className = className;
    return el;
  }

  function actionButton(id, icon, handler) {
    const btn = uiElement("button", id, "t3focus-action");
    btn.type = "button";
    if (icon) btn.appendChild(createIconSvg(icon));
    const label = document.createElement("span");
    label.setAttribute("data-t3focus-part", "label");
    btn.appendChild(label);
    btn.addEventListener("click", handler);
    return btn;
  }

  function makeQuickActions(id) {
    const group = uiElement("div", id, "t3focus-quick-actions");
    const jump = actionButton("jump-unread", "arrow-down", handleJumpNextUnread);
    jump.appendChild(uiElement("span", "unread-count", "t3focus-unread-count"));
    group.appendChild(jump);
    group.appendChild(actionButton("mark-all-read", "check-check", handleMarkAllRead));
    return group;
  }

  function ensureHeaderControls() {
    const container = getHeaderInsertContainer();
    if (!container) return null;
    let group = container.querySelector('[data-t3focus-control="header-controls"]');
    if (group) return group;
    group = uiElement("div", "header-controls", "t3focus-header-group");
    const trigger = actionButton("trigger", "spark", togglePopover);
    trigger.className = "t3focus-trigger";
    trigger.setAttribute("aria-haspopup", "dialog");
    trigger.setAttribute("aria-controls", "t3focus-popover");
    setText(trigger.querySelector('[data-t3focus-part="label"]'), "Dio Mode");
    const pill = uiElement("span", "unread-pill", "t3focus-unread-pill");
    pill.hidden = true;
    pill.setAttribute("aria-hidden", "true");
    trigger.appendChild(pill);
    trigger.appendChild(createIconSvg("chevron"));
    group.appendChild(trigger);

    const popover = uiElement("div", "popover", "t3focus-popover");
    popover.id = "t3focus-popover";
    popover.setAttribute("role", "dialog");
    popover.hidden = true;
    const heading = uiElement("div", "settings-heading", "t3focus-popover-heading");
    heading.id = "t3focus-settings-heading";
    popover.setAttribute("aria-labelledby", heading.id);
    popover.appendChild(heading);
    const switchKeys = globalThis.T3DioTypography ? [...FOCUS_SWITCHES, "persianTypography"] : FOCUS_SWITCHES;
    for (const key of switchKeys) {
      if (key === "persianTypography") {
        popover.appendChild(uiElement("div", "typography-divider", "t3focus-divider"));
      }
      const btn = actionButton(key, null, () => saveSettings({ ...settings, [key]: !settings[key] }));
      btn.className = "t3focus-switch-row";
      btn.setAttribute("role", "switch");
      if (key === "hideWork") {
        const kbd = document.createElement("kbd");
        kbd.textContent = "Alt+W";
        btn.appendChild(kbd);
      }
      const track = document.createElement("span");
      track.className = "t3focus-switch";
      track.setAttribute("aria-hidden", "true");
      btn.appendChild(track);
      popover.appendChild(btn);
    }
    popover.appendChild(makeQuickActions("fallback-actions"));
    const footer = uiElement("div", "reset-footer", "t3focus-popover-footer");
    footer.appendChild(actionButton("reset-read", null, handleClearThreadRead));
    popover.appendChild(footer);
    group.appendChild(popover);
    container.appendChild(group);
    return group;
  }

  function positionPopover() {
    const trigger = document.querySelector('[data-t3focus-control="trigger"]');
    const popover = document.querySelector('[data-t3focus-control="popover"]');
    if (!popoverOpen || !trigger || !popover || !trigger.getBoundingClientRect) return;
    const rect = trigger.getBoundingClientRect();
    const width = popover.getBoundingClientRect().width;
    popover.style.left = `${Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))}px`;
    popover.style.top = `${Math.max(8, Math.min(rect.bottom + 8, window.innerHeight - popover.getBoundingClientRect().height - 8))}px`;
  }

  function setPopoverOpen(open, restoreFocus = false) {
    popoverOpen = Boolean(open && currentThreadId && ensureHeaderControls());
    const trigger = document.querySelector('[data-t3focus-control="trigger"]');
    const popover = document.querySelector('[data-t3focus-control="popover"]');
    if (!trigger || !popover) return;
    trigger.setAttribute("aria-expanded", String(popoverOpen));
    popover.hidden = !popoverOpen;
    positionPopover();
    if (popoverOpen) popover.querySelector('[role="switch"]').focus();
    else if (restoreFocus) trigger.focus();
  }

  function togglePopover() {
    refreshCurrentRoute();
    syncNow();
    setPopoverOpen(!popoverOpen);
  }

  function readSidebarLinks(data) {
    if (!data) return [];
    try {
      return Core.normalizeSidebarLinks(JSON.parse(decodeURIComponent(data)));
    } catch {
      return []; // A damaged script attribute must not disable the reading controls.
    }
  }

  function createSidebarLink({ label, url }) {
    const button = actionButton("sidebar-link", "external-link", openLink);
    button.setAttribute("aria-label", `Opens ${label} in your default browser.`);
    const caption = button.querySelector('[data-t3focus-part="label"]');
    caption.setAttribute("dir", "auto");
    caption.textContent = label;
    let recovery = null;
    let pending = false;

    function dismiss() {
      recovery?.remove();
      recovery = null;
      button.focus();
    }

    function showFailure(message) {
      if (!recovery) {
        recovery = uiElement("div", "link-recovery", "t3focus-link-recovery");
        const status = document.createElement("span");
        status.setAttribute("role", "alert");
        recovery.appendChild(status);
        const close = actionButton("dismiss-link-error", "close", dismiss);
        close.setAttribute("aria-label", "Dismiss");
        recovery.appendChild(close);
        const retry = actionButton("retry-link", null, openLink);
        retry.textContent = "Try again";
        recovery.appendChild(retry);
        const copy = actionButton("copy-link", null, copyAddress);
        copy.textContent = "Copy local address";
        recovery.appendChild(copy);
        button.after(recovery);
      }
      recovery.querySelector('[role="alert"]').textContent = message;
      button.focus();
    }

    function copyAddress() {
      return dispatch(() => navigator.clipboard.writeText(url), "Couldn’t copy the address.");
    }

    function openLink() {
      return dispatch(() => {
        const bridge = window.desktopBridge;
        return typeof bridge?.openExternal === "function"
          ? bridge.openExternal(url)
          : window.open(url, "_blank", "noopener,noreferrer");
      }, "Couldn’t open the link.");
    }

    async function dispatch(operation, failure) {
      if (pending) return;
      pending = true;
      const previous = recovery;
      button.setAttribute("aria-busy", "true");
      let success;
      try {
        // A successful noopener window.open can return null.
        success = (await operation()) !== false;
      } catch {
        success = false;
      } finally {
        pending = false;
        button.removeAttribute("aria-busy");
      }
      if (recovery !== previous) return; // Dismissed during a retry.
      if (!success) showFailure(failure);
      else if (recovery) dismiss();
    }
    return button;
  }

  function syncSidebarLinks(anchor) {
    if (!sidebarLinks.length) return;
    if (!anchor) {
      linkStack?.remove();
      return;
    }
    if (!linkStack) {
      linkStack = uiElement("div", "sidebar-links", "t3focus-sidebar-links");
      for (const link of sidebarLinks) linkStack.appendChild(createSidebarLink(link));
    }
    if (anchor.nextElementSibling !== linkStack) anchor.after(linkStack);
  }

  function findNativeRailCard() {
    for (const panel of document.querySelectorAll('aside[data-thread-details-panel="inline"]')) {
      if (panel.hidden || panel.closest(SIDE_PANE_SELECTOR)) continue;
      if (panel.getClientRects && panel.getClientRects().length === 0) continue;
      const nativeCard = panel.querySelector(':scope > [data-thread-details-card]');
      if (nativeCard) return nativeCard;
    }
    return null;
  }

  function ensureRailCard(nativeCard) {
    let card = document.querySelector(RAIL_CARD_SELECTOR);
    const visible = Boolean(currentThreadId && settings.showRailCard && nativeCard);
    if (!visible) {
      if (card) card.hidden = true;
      return null;
    }
    if (!card) {
      card = uiElement("section", "rail-card", "t3focus-rail-card");
      card.setAttribute("data-t3f-rail-card", "true");
      card.setAttribute("aria-label", "Dio Mode");
      const heading = uiElement("div", "rail-heading", "t3focus-rail-heading");
      const label = document.createElement("span");
      label.textContent = "Dio Mode";
      heading.appendChild(label);
      const more = actionButton("rail-settings", "more", togglePopover);
      more.className = "t3focus-more";
      heading.appendChild(more);
      card.appendChild(heading);
      const work = actionButton("work-toggle", "eye-off", handleToggleWork);
      const count = uiElement("span", "work-count", "t3focus-count");
      work.appendChild(count);
      card.appendChild(work);
      card.appendChild(makeQuickActions("unread-group"));
    }
    // T3 owns the native card. Add a sibling, never wrap or move React's nodes.
    if (nativeCard.nextElementSibling !== card) nativeCard.after(card);
    card.hidden = false;
    return card;
  }

  function updateHeaderControls(summary, workRowCount) {
    const group = ensureHeaderControls();
    const nativeCard = findNativeRailCard();
    const card = ensureRailCard(nativeCard);
    syncSidebarLinks(card ?? nativeCard);
    if (!group) return;
    group.hidden = !currentThreadId;
    if (!currentThreadId) popoverOpen = false;
    const direction = getLocale() === "fa" ? "rtl" : "ltr";
    const hasUnread = Boolean(currentThreadId && summary.unreadCount > 0);
    for (const root of [group, card].filter(Boolean)) root.setAttribute("dir", direction);
    const trigger = group.querySelector('[data-t3focus-control="trigger"]');
    trigger.setAttribute("aria-expanded", String(popoverOpen));
    trigger.setAttribute("aria-label", text("settings") + (hasUnread ? ` (${number(summary.unreadCount)} ${text("unread")})` : ""));
    const pill = group.querySelector('[data-t3focus-control="unread-pill"]');
    pill.hidden = !hasUnread;
    setText(pill, hasUnread ? number(summary.unreadCount) : "");
    const popover = group.querySelector('[data-t3focus-control="popover"]');
    popover.hidden = !popoverOpen;
    setText(group.querySelector('[data-t3focus-control="settings-heading"]'), text("settings"));
    for (const btn of popover.querySelectorAll('[role="switch"]')) {
      const key = btn.getAttribute("data-t3focus-control");
      btn.setAttribute("aria-checked", String(settings[key]));
      setText(btn.querySelector('[data-t3focus-part="label"]'), text(key));
    }
    group.querySelector('[data-t3focus-control="fallback-actions"]').hidden = Boolean(card) || !hasUnread;
    for (const root of [group, card].filter(Boolean)) {
      for (const btn of root.querySelectorAll('[data-t3focus-control="jump-unread"]')) {
        setText(btn.querySelector('[data-t3focus-part="label"]'), text("unread"));
        setText(btn.querySelector('[data-t3focus-control="unread-count"]'), ` ${number(summary.unreadCount)} ${direction === "rtl" ? "‹" : "›"}`);
      }
      for (const btn of root.querySelectorAll('[data-t3focus-control="mark-all-read"]')) {
        setText(btn.querySelector('[data-t3focus-part="label"]'), text("markAll"));
      }
    }
    if (card) {
      card.querySelector('[data-t3focus-control="unread-group"]').hidden = !hasUnread;
      card.querySelector('[data-t3focus-control="rail-settings"]').setAttribute("aria-label", text("settings"));
      const btn = card.querySelector('[data-t3focus-control="work-toggle"]');
      btn.setAttribute("aria-pressed", String(settings.hideWork));
      setText(btn.querySelector('[data-t3focus-part="label"]'), text(settings.hideWork ? "hiddenWork" : "workRows"));
      const icon = settings.hideWork ? "eye-off" : "eye";
      if (btn.dataset.t3focusIcon !== icon) {
        btn.querySelector("svg").replaceWith(createIconSvg(icon));
        btn.dataset.t3focusIcon = icon;
      }
      setText(card.querySelector('[data-t3focus-control="work-count"]'), number(workRowCount));
    }
    const state = getThreadReadState(currentThreadId);
    const savedCount = Math.max(Core.countThreadReadState(state), summary.readCount);
    group.querySelector('[data-t3focus-control="reset-footer"]').hidden = !Core.hasThreadReadState(state);
    setText(group.querySelector('[data-t3focus-control="reset-read"]').querySelector('[data-t3focus-part="label"]'), `${text("reset")} (${number(savedCount)})`);
    positionPopover();
  }

  function refreshCurrentRoute() {
    if (location.href !== currentHref) {
      currentHref = location.href;
      const nextThreadId = Core.parseThreadIdFromUrl(currentHref);
      if (currentThreadId !== nextThreadId) {
        currentThreadId = nextThreadId;
        routeVersion++;
        lastJumpedKey = null;
      }
    }
    if (currentThreadId && !loadedThreads.has(currentThreadId)) {
      ensureThreadReadLoaded(currentThreadId);
    }
  }

  function syncNow() {
    if (syncRafId !== null) cancelAnimationFrame(syncRafId);
    syncRafId = null;
    if (sidebarOnly) {
      syncSidebarLinks(findNativeRailCard());
      return;
    }
    if (batchRafId !== null) {
      cancelAnimationFrame(batchRafId);
      batchRafId = null;
    }

    refreshCurrentRoute();
    applyRootFlags();

    const mainScope = getMainChatScope();
    const mountedEntries = syncSeenEntries(currentThreadId, mainScope);
    if (mountedEntries) tagMainTimeline(mainScope);

    const threadState = Core.prepareThreadReadState(getThreadReadState(currentThreadId));
    const wmCtx = buildWatermarkContext(currentThreadId);
    const combinedEntries = getCombinedThreadEntries(currentThreadId, mountedEntries);
    const workRowCount = mountedEntries ? countMainWorkRows(mainScope) : 0;
    const summary = Core.summarizeThreadEntries(combinedEntries, threadState, wmCtx);

    updateHeaderControls(summary, workRowCount);
    if (!mountedEntries) return;

    if (mountedEntries.length <= BATCH_SIZE) {
      typographySyncPending = true;
      for (const entry of mountedEntries) {
        decorateAssistantEntry(entry, currentThreadId, threadState, wmCtx);
      }
      return;
    }

    // Batch decoration across animation frames to keep long threads responsive.
    const snapshotThreadId = currentThreadId;
    const snapshotRouteVersion = routeVersion;
    let index = 0;
    const runBatch = () => {
      batchRafId = null;
      refreshCurrentRoute();
      if (snapshotRouteVersion !== routeVersion || snapshotThreadId !== currentThreadId) {
        scheduleSync();
        return;
      }
      typographySyncPending = true;
      const end = Math.min(index + BATCH_SIZE, mountedEntries.length);
      for (; index < end; index++) {
        decorateAssistantEntry(mountedEntries[index], snapshotThreadId, threadState, wmCtx);
      }
      if (index < mountedEntries.length) {
        batchRafId = requestAnimationFrame(runBatch);
      }
    };
    runBatch();
  }

  function scheduleSync() {
    if (syncRafId !== null) return;
    syncRafId = requestAnimationFrame(syncNow);
  }

  function onRouteChange() {
    refreshCurrentRoute();
    scheduleSync();
  }

  function isOwnUiNode(node) {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return false;
    return Boolean(
      node.hasAttribute("data-t3focus-ui") || node.closest("[data-t3focus-ui]")
    );
  }

  function startObserver() {
    if (observer || !document.documentElement) return;
    observer = new MutationObserver((mutations) => {
      let relevant = false;
      for (const m of mutations) {
        if (m.type === "attributes" && !isOwnUiNode(m.target) &&
          (m.attributeName !== "style" || m.target.matches('aside[data-thread-details-panel="inline"]'))) relevant = true;
        if (m.type === "characterData" && !isOwnUiNode(m.target.parentElement)) relevant = true;
        if (m.type === "childList") {
          for (const n of m.addedNodes) {
            if (!isOwnUiNode(n)) {
              relevant = true;
              break;
            }
          }
          if (!relevant) {
            for (const n of m.removedNodes) {
              if (!isOwnUiNode(n) || n.hasAttribute?.("data-t3focus-ui")) {
                relevant = true;
                break;
              }
            }
          }
        }
        if (relevant) break;
      }
      if (relevant || (!sidebarOnly && location.href !== currentHref)) {
        scheduleSync();
      }
    });
    observer.observe(document.documentElement, {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["lang", "class", "hidden", "style", "href", "aria-current", "aria-label", "data-sidebar-row", "data-thread-details-panel", "data-thread-details-card", "data-approval-detail", "data-v2-item-type", "data-work-entry-id", "data-timeline-root", "data-timeline-row-id", "data-message-id", "data-side-chat-pane", "data-testid"],
    });
  }

  function applySettings(nextSettings) {
    settingsVersion++;
    settings = Core.normalizeSettings(nextSettings);
    if (!settings.collapseRead) {
      expandedByThread.clear();
    }
    applyRootFlags();
    globalThis.T3DioSidebar?.setEnabled(settings.sidebarStatus);
    const typography = globalThis.T3DioTypography;
    if (settings.persianTypography) typography?.enable?.();
    else typography?.disable?.();
    window.dispatchEvent(new CustomEvent("t3dio:settings-changed", { detail: { ...settings } }));
    scheduleSync();
  }

  async function saveSettings(nextSettings) {
    applySettings(nextSettings);
    await storageSet({ [Core.STORAGE_KEYS.SETTINGS]: settings });
  }

  async function saveThreadReadState(threadId, nextState) {
    if (!threadId) return;
    const storageKey = Core.getThreadReadStorageKey(threadId);
    if (!storageKey) return;
    bumpThreadVersion(threadId);
    const normalized = setCachedThreadReadState(threadId, nextState);
    scheduleSync();
    if (Core.isThreadReadStateEmpty(normalized)) {
      await storageRemove([storageKey]);
    } else {
      await storageSet({ [storageKey]: normalized });
    }
  }

  async function handleToggleWork() {
    await saveSettings({ ...settings, hideWork: !settings.hideWork });
  }

  async function handleToggleRead(messageKey) {
    refreshCurrentRoute();
    const threadId = currentThreadId;
    if (!threadId || !messageKey) return;
    const startRoute = routeVersion;
    await ensureThreadReadLoaded(threadId);
    refreshCurrentRoute();
    if (startRoute !== routeVersion || threadId !== currentThreadId) return;

    const mainScope = getMainChatScope();
    const mountedEntries = syncSeenEntries(threadId, mainScope);
    if (!mountedEntries) return;
    const threadState = getThreadReadState(threadId);
    const wmCtx = buildWatermarkContext(threadId);
    const targetEntry =
      mountedEntries.find((e) => e.messageKey === messageKey) ||
      seenByThread.get(threadId)?.get(messageKey);
    if (!targetEntry) return;

    const result = Core.toggleThreadMessageRead(threadState, targetEntry, wmCtx);
    clearExpandedKey(threadId, messageKey);
    await saveThreadReadState(threadId, result.state);
  }

  function handleToggleExpand(messageKey, forceExpanded) {
    refreshCurrentRoute();
    const threadId = currentThreadId;
    if (!threadId || !messageKey || !settings.collapseRead) return;
    const mainScope = getMainChatScope();
    const mountedEntries = syncSeenEntries(threadId, mainScope);
    if (!mountedEntries) return;
    const threadState = getThreadReadState(threadId);
    const wmCtx = buildWatermarkContext(threadId);
    if (!Core.isEntryRead(threadState, messageKey, wmCtx)) return;

    const set = getExpandedKeys(threadId, true);
    const shouldExpand =
      typeof forceExpanded === "boolean" ? forceExpanded : !set.has(messageKey);
    if (shouldExpand) {
      set.add(messageKey);
    } else {
      clearExpandedKey(threadId, messageKey);
    }
    syncNow();
  }

  async function handleMarkAllRead() {
    refreshCurrentRoute();
    const threadId = currentThreadId;
    if (!threadId) return;
    const startRoute = routeVersion;
    await ensureThreadReadLoaded(threadId);
    refreshCurrentRoute();
    if (startRoute !== routeVersion || threadId !== currentThreadId) return;

    const mainScope = getMainChatScope();
    const mountedEntries = syncSeenEntries(threadId, mainScope);
    if (!mountedEntries) return;
    const combinedEntries = getCombinedThreadEntries(threadId, mountedEntries);
    const currentState = getThreadReadState(threadId);
    const rt = currentState.readThrough;
    const emptyKeys = emptyKeysByThread.get(threadId);

    let result = Core.markAllThreadRead(currentState, combinedEntries);
    if (rt && emptyKeys && emptyKeys.has(rt.anchorKey) && combinedEntries.length > 0) {
      const order = buildWatermarkContext(threadId).order;
      const silentIdx = order.get(rt.anchorKey);
      const lastRealIdx = order.get(combinedEntries[combinedEntries.length - 1].messageKey);
      if (silentIdx !== undefined && (lastRealIdx === undefined || lastRealIdx < silentIdx)) {
        const messageKeys = [...combinedEntries.map((entry) => entry.messageKey), rt.anchorKey];
        result = {
          state: {
            ...result.state,
            readThrough: { anchorKey: rt.anchorKey, messageKeys },
          },
          changed:
            Object.keys(currentState.unreadIds).length > 0 ||
            combinedEntries.some((entry) => !Object.prototype.hasOwnProperty.call(currentState.readIds, entry.messageKey)) ||
            rt.messageKeys.length !== messageKeys.length ||
            rt.messageKeys.some((key, i) => key !== messageKeys[i]),
        };
      }
    }
    const hadExpanded = expandedByThread.delete(threadId);
    if (result.changed) {
      await saveThreadReadState(threadId, result.state);
    } else if (hadExpanded) {
      syncNow();
    }
  }

  async function handleClearThreadRead() {
    refreshCurrentRoute();
    const threadId = currentThreadId;
    if (!threadId) return 0;
    const startRoute = routeVersion;
    await ensureThreadReadLoaded(threadId);
    refreshCurrentRoute();
    if (startRoute !== routeVersion || threadId !== currentThreadId) return 0;
    if (!syncSeenEntries(threadId, getMainChatScope())) return 0;

    const prev = getThreadReadState(threadId);
    expandedByThread.delete(threadId);
    if (Core.isThreadReadStateEmpty(prev)) return 0;
    const clearedCount = Math.max(
      Core.countThreadReadState(prev),
      Core.hasThreadReadState(prev) ? 1 : 0
    );
    await saveThreadReadState(threadId, Core.clearThreadReadState());
    return clearedCount;
  }

  function handleJumpNextUnread() {
    refreshCurrentRoute();
    if (!currentThreadId) return;
    const mainScope = getMainChatScope();
    const mountedEntries = syncSeenEntries(currentThreadId, mainScope);
    if (!mountedEntries) return;
    const threadState = getThreadReadState(currentThreadId);
    const wmCtx = buildWatermarkContext(currentThreadId);

    // Prefer jumping to a mounted unread entry first.
    const nextMountedKey = Core.pickNextUnreadEntryKey(
      mountedEntries,
      threadState,
      lastJumpedKey,
      wmCtx
    );
    if (nextMountedKey) {
      lastJumpedKey = nextMountedKey;
      const targetEntry = mountedEntries.find((e) => e.messageKey === nextMountedKey);
      const targetEl = targetEntry ? targetEntry.rowEl || targetEntry.metaRow : null;
      if (!targetEl) return;

      const reduceMotion =
        typeof matchMedia === "function" &&
        matchMedia("(prefers-reduced-motion: reduce)").matches;
      targetEl.scrollIntoView({
        behavior: reduceMotion ? "auto" : "smooth",
        block: "center",
      });

      for (const prev of mainScope.querySelectorAll('[data-t3focus-jump-flash="true"]')) {
        prev.removeAttribute("data-t3focus-jump-flash");
      }
      targetEl.setAttribute("data-t3focus-jump-flash", "true");
      if (jumpFlashTimer !== null) clearTimeout(jumpFlashTimer);
      jumpFlashTimer = setTimeout(() => {
        targetEl.removeAttribute("data-t3focus-jump-flash");
        jumpFlashTimer = null;
      }, 1200);
      return;
    }

    // If all unread entries are currently unmounted, scroll the virtualizer toward the first one.
    const combinedEntries = getCombinedThreadEntries(currentThreadId, mountedEntries);
    const nextUnmountedKey = Core.pickNextUnreadEntryKey(
      combinedEntries,
      threadState,
      lastJumpedKey,
      wmCtx
    );
    if (!nextUnmountedKey) return;
    const unmountedTarget = combinedEntries.find((e) => e.messageKey === nextUnmountedKey);
    if (unmountedTarget && typeof unmountedTarget.scrollTop === "number") {
      const scroller = mainScope.querySelector(".messages-timeline-scroll");
      if (scroller && typeof scroller.scrollTo === "function") {
        lastJumpedKey = nextUnmountedKey;
        scroller.scrollTo({ top: unmountedTarget.scrollTop, behavior: "auto" });
      }
    }
  }

  function isEditableElement(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    const tag = el.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    if (el.isContentEditable) return true;
    return Boolean(el.closest('[contenteditable="true"], [role="textbox"]'));
  }

  function onKeyDown(event) {
    if (popoverOpen && event.key === "Escape") {
      event.preventDefault();
      setPopoverOpen(false, true);
      return;
    }
    if (popoverOpen && event.key === "Tab") {
      const popover = document.querySelector('[data-t3focus-control="popover"]');
      const buttons = Array.from(popover.querySelectorAll("button")).filter((btn) => !btn.closest("[hidden]"));
      const index = buttons.indexOf(document.activeElement);
      const next = (index + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
      event.preventDefault();
      buttons[next].focus();
      return;
    }
    if (event.defaultPrevented || event.isComposing) return;
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.code !== "KeyW") return;
    if (isEditableElement(event.target)) return;
    event.preventDefault();
    handleToggleWork();
  }

  function getSnapshotState() {
    refreshCurrentRoute();
    const mainScope = getMainChatScope();
    const mountedEntries = syncSeenEntries(currentThreadId, mainScope);
    const threadState = getThreadReadState(currentThreadId);
    const wmCtx = buildWatermarkContext(currentThreadId);
    const combinedEntries = getCombinedThreadEntries(currentThreadId, mountedEntries);
    const summary = Core.summarizeThreadEntries(combinedEntries, threadState, wmCtx);
    const workRowCount = mountedEntries ? countMainWorkRows(mainScope) : 0;
    const explicitReadCount = Core.countThreadReadState(threadState);
    const hasReadState = Core.hasThreadReadState(threadState);
    const savedReadCount = Math.max(explicitReadCount, summary.readCount);
    return {
      threadId: currentThreadId,
      settings: { ...settings },
      workRowCount,
      hiddenWorkCount: settings.hideWork ? workRowCount : 0,
      totalAssistantCount: summary.total,
      readCount: summary.readCount,
      unreadCount: summary.unreadCount,
      savedReadCount,
      hasReadState,
    };
  }

  function onCollapsedPreviewClick(event) {
    if (!currentThreadId || !settings.collapseRead) return;
    if (event.defaultPrevented || (typeof event.button === "number" && event.button !== 0)) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = event.target;
    if (!target || typeof target.closest !== "function") return;
    if (target.closest('a, button, input, textarea, select, summary, [role="button"], [data-t3focus-ui]')) {
      return;
    }
    const textHost = target.closest('[data-thread-find-text="true"]');
    if (!textHost) return;
    const rowEl = textHost.closest(ASSISTANT_MSG_SELECTOR);
    if (!rowEl || isInsideSidePane(rowEl, getMainChatScope())) return;
    if (
      rowEl.dataset.t3focusRead !== "true" ||
      rowEl.dataset.t3focusCollapsible !== "true" ||
      rowEl.dataset.t3focusExpanded === "true"
    ) {
      return;
    }
    const selection = typeof window.getSelection === "function" ? window.getSelection() : null;
    if (selection && String(selection).trim()) return;
    const key = rowEl.dataset.t3focusMsgKey;
    if (!key) return;
    handleToggleExpand(key, true);
  }

  function isTargetClippedInHost(target, textHost) {
    if (textHost.scrollTop > 0) return true;
    if (typeof target.getBoundingClientRect !== "function" || typeof textHost.getBoundingClientRect !== "function") {
      return true;
    }
    const hostRect = textHost.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    return targetRect.bottom > hostRect.bottom - 2 || targetRect.top < hostRect.top;
  }

  function onCollapsedPreviewFocusIn(event) {
    if (!currentThreadId || !settings.collapseRead) return;
    const target = event.target;
    if (!target || typeof target.closest !== "function") return;
    if (target.closest("[data-t3focus-ui]")) return;
    const textHost = target.closest('[data-thread-find-text="true"]');
    if (!textHost) return;
    const rowEl = textHost.closest(ASSISTANT_MSG_SELECTOR);
    if (!rowEl || isInsideSidePane(rowEl, getMainChatScope())) return;
    if (
      rowEl.dataset.t3focusRead !== "true" ||
      rowEl.dataset.t3focusCollapsible !== "true" ||
      rowEl.dataset.t3focusExpanded === "true"
    ) {
      return;
    }
    if (!isTargetClippedInHost(target, textHost)) return;
    const key = rowEl.dataset.t3focusMsgKey;
    if (!key) return;
    if (textHost.scrollTop) textHost.scrollTop = 0;
    handleToggleExpand(key, true);
  }

  function applyStorageChange(key, value) {
    if (key === Core.STORAGE_KEYS.SETTINGS) {
      applySettings(value);
      return;
    }
    const threadId = Core.parseThreadIdFromReadStorageKey(key);
    if (!threadId) return;
    bumpThreadVersion(threadId);
    const nextState = setCachedThreadReadState(threadId, value);
    if (Core.isThreadReadStateEmpty(nextState)) expandedByThread.delete(threadId);
    if (threadId === currentThreadId) scheduleSync();
  }

  function registerListeners() {
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("click", onCollapsedPreviewClick);
    window.addEventListener("focusin", onCollapsedPreviewFocusIn);
    window.addEventListener("pointerdown", (event) => {
      if (popoverOpen && !event.target.closest('[data-t3focus-control="header-controls"], [data-t3focus-control="rail-settings"]')) setPopoverOpen(false);
    }, true);
    window.addEventListener("resize", scheduleSync);
    window.addEventListener("scroll", positionPopover, true);
    window.addEventListener("popstate", onRouteChange);
    window.addEventListener("hashchange", onRouteChange);
    const history = window.history;
    for (const method of ["pushState", "replaceState"]) {
      if (typeof history?.[method] !== "function") continue;
      const original = history[method];
      history[method] = function (...args) {
        const result = Reflect.apply(original, this, args);
        onRouteChange();
        return result;
      };
    }
    // The extension's isolated world cannot intercept the page's history calls.
    if (hasChromeStorage) window.navigation?.addEventListener("currententrychange", onRouteChange);
    window.addEventListener("storage", (event) => {
      const { key } = event;
      if (key === "t3code:client-settings:v1") scheduleSync();
      if (hasChromeStorage || (key !== Core.STORAGE_KEYS.SETTINGS && !Core.parseThreadIdFromReadStorageKey(key))) return;
      try {
        if (event.storageArea && event.storageArea !== window.localStorage) return;
      } catch {
        return;
      }
      storageFallback.delete(key);
      refreshCurrentRoute();
      applyStorageChange(key, parseStorageValue(event.newValue));
    });
    if (typeof document.addEventListener === "function") {
      document.addEventListener(
        "load",
        (event) => {
          const target = event.target;
          if (
            target &&
            target.tagName === "IMG" &&
            typeof target.closest === "function" &&
            target.closest(ASSISTANT_MSG_SELECTOR)
          ) {
            scheduleSync();
          }
        },
        true
      );
    }

    if (hasChromeStorage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== "local") return;
        refreshCurrentRoute();
        for (const [key, change] of Object.entries(changes)) {
          applyStorageChange(key, change?.newValue);
        }
      });
    }

    if (
      typeof chrome !== "undefined" &&
      chrome.runtime &&
      chrome.runtime.onMessage
    ) {
      chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
        if (!message || typeof message.type !== "string") return false;
        if (message.type === "t3f:toggle-popover") {
          togglePopover();
          sendResponse({ ok: true });
          return false;
        }
        if (!message.type.startsWith("t3focus:")) return false;

        (async () => {
          try {
            if (message.type === "t3focus:getState") {
              refreshCurrentRoute();
              await ensureThreadReadLoaded(currentThreadId);
              sendResponse({ ok: true, state: getSnapshotState() });
              return;
            }
            if (message.type === "t3focus:setSettings") {
              await saveSettings({ ...settings, ...(message.settings || {}) });
              sendResponse({ ok: true, state: getSnapshotState() });
              return;
            }
            if (message.type === "t3focus:clearThreadRead") {
              await handleClearThreadRead();
              sendResponse({ ok: true, state: getSnapshotState() });
              return;
            }
            if (message.type === "t3focus:markAllRead") {
              await handleMarkAllRead();
              sendResponse({ ok: true, state: getSnapshotState() });
              return;
            }
            sendResponse({ ok: false, error: "unknown_message" });
          } catch (err) {
            sendResponse({ ok: false, error: String(err) });
          }
        })();
        return true;
      });
    }
  }

  async function init() {
    if (sidebarOnly) {
      window.addEventListener("resize", scheduleSync);
      startObserver();
      syncNow();
      return;
    }
    registerListeners();

    const startVersion = settingsVersion;
    ensureThreadReadLoaded(currentThreadId);
    const stored = await storageGet([Core.STORAGE_KEYS.SETTINGS]);
    if (settingsVersion === startVersion) applySettings(stored[Core.STORAGE_KEYS.SETTINGS]);
    const start = () => {
      startObserver();
      syncNow();
      document.fonts?.ready?.then(() => scheduleSync());
    };

    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", start, { once: true });
    } else {
      start();
    }
  }

  init();
})();
