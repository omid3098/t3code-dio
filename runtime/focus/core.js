(function (root) {
  "use strict";

  const STORAGE_KEYS = Object.freeze({
    SETTINGS: "t3focus:settings",
    THREAD_READ_PREFIX: "t3f:read:",
  });

  const DEFAULT_SETTINGS = Object.freeze({
    hideWork: true,
    dimRead: true,
    collapseRead: true,
    showRailCard: true,
    sidebarStatus: true,
    persianTypography: true,
  });

  const WORK_ROW_KINDS = Object.freeze([
    "work",
    "work-live",
    "work-toggle",
    "thinking",
    "turn-fold",
    "attempt-fold",
    "context-compaction",
    "viewed-images",
    "worktree-setup",
  ]);

  const WORK_ROW_KIND_SET = new Set(WORK_ROW_KINDS);

  const NON_THREAD_ROOTS = new Set([
    "",
    "draft",
    "new",
    "issues",
    "pull-requests",
    "workflows",
    "usage",
    "settings",
    "about",
    "login",
    "auth",
    "api",
  ]);

  const ALLOWED_ORIGINS = new Set([
    "http://localhost:3773",
    "http://127.0.0.1:3773",
  ]);

  const PERSIAN_DIGITS = ["۰", "۱", "۲", "۳", "۴", "۵", "۶", "۷", "۸", "۹"];

  // Whitespace, Unicode default-ignorable format/zero-width marks (e.g. U+200B),
  // control chars, and Braille blank render no visible ink on screen.
  const INVISIBLE_TEXT_RE =
    /[\p{White_Space}\p{Default_Ignorable_Code_Point}\p{Cc}\u2800]+/gu;

  function hasVisibleText(text) {
    if (typeof text !== "string" || !text) return false;
    return text.replace(INVISIBLE_TEXT_RE, "").length > 0;
  }

  function hasOwn(obj, key) {
    return Boolean(obj) && Object.prototype.hasOwnProperty.call(obj, key);
  }

  function safeDecode(segment) {
    if (typeof segment !== "string") return "";
    try {
      return decodeURIComponent(segment);
    } catch {
      return segment;
    }
  }

  function isWorkRowKind(kind) {
    return typeof kind === "string" && WORK_ROW_KIND_SET.has(kind);
  }

  function isDesktopProtocol(protocol) {
    return protocol === "t3code:" || protocol === "t3code-dev:";
  }

  function normalizeSidebarLinks(links) {
    if (!Array.isArray(links)) throw new Error("config.json sidebarLinks must be an array");
    return links.map((entry, index) => {
      const field = "config.json sidebarLinks[" + index + "]";
      const label = typeof entry?.label === "string" ? entry.label.trim() : "";
      if (!hasVisibleText(label) || [...label].length > 60 || /\p{Cc}/u.test(label)) {
        throw new Error(field + ".label must contain 1 to 60 characters on one line");
      }
      const url = entry?.url;
      const invalid = () => new Error(field + ".url must be an absolute HTTPS URL or HTTP on localhost, 127.0.0.1 or [::1], without credentials");
      if (typeof url !== "string" || !/^https?:\/\/[^/?#]/i.test(url) || /[\s\\\p{Cc}]/u.test(url)) throw invalid();
      let parsed;
      try { parsed = new URL(url); } catch { throw invalid(); }
      // URL normalizes shorthand IPv4 addresses. Accept only the explicit loopback names.
      if (parsed.username || parsed.password || (parsed.protocol === "http:" &&
          !/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i.test(url))) throw invalid();
      return { label, url };
    });
  }

  function isSupportedT3Url(url) {
    if (typeof url !== "string" || !url) return false;
    try {
      const parsed = new URL(url);
      if (isDesktopProtocol(parsed.protocol)) return parsed.hostname === "app";
      return ALLOWED_ORIGINS.has(parsed.origin);
    } catch {
      return false;
    }
  }

  function parseThreadIdFromUrl(urlOrPath) {
    if (typeof urlOrPath !== "string" || !urlOrPath.trim()) return null;
    let pathname = urlOrPath.trim();
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(pathname)) {
      try {
        const parsed = new URL(pathname);
        if (isDesktopProtocol(parsed.protocol)) {
          if (parsed.hostname !== "app" || !parsed.hash.startsWith("#/")) return null;
          pathname = parsed.hash.slice(1).split("?", 1)[0];
        } else {
          pathname = parsed.pathname;
        }
      } catch {
        return null;
      }
    } else {
      const cut = pathname.search(/[?#]/);
      if (cut >= 0) pathname = pathname.slice(0, cut);
    }

    const rawSegments = pathname.split("/").filter(Boolean);
    if (rawSegments.length === 0) return null;

    const segments = rawSegments.map((s) => safeDecode(s).trim());
    if (segments.some((s) => !s)) return null;

    const first = segments[0];

    if (first === "threads") {
      if (segments.length >= 3) {
        return `${segments[1]}/${segments[2]}`;
      }
      return null;
    }

    if (first === "linked") {
      if (segments.length >= 4) {
        return `linked/${segments[1]}/${segments[2]}/${segments[3]}`;
      }
      return null;
    }

    if (NON_THREAD_ROOTS.has(first.toLowerCase())) {
      return null;
    }

    if (segments.length >= 2) {
      return `${segments[0]}/${segments[1]}`;
    }

    return null;
  }

  function getThreadReadStorageKey(threadId) {
    if (typeof threadId !== "string") return null;
    const trimmed = threadId.trim();
    if (!trimmed) return null;
    return STORAGE_KEYS.THREAD_READ_PREFIX + trimmed;
  }

  function parseThreadIdFromReadStorageKey(storageKey) {
    if (typeof storageKey !== "string") return null;
    if (!storageKey.startsWith(STORAGE_KEYS.THREAD_READ_PREFIX)) return null;
    const threadId = storageKey.slice(STORAGE_KEYS.THREAD_READ_PREFIX.length);
    return threadId || null;
  }

  function normalizeTextForFingerprint(text) {
    if (typeof text !== "string") return "";
    return text.replace(/\s+/g, " ").trim().slice(0, 4000);
  }

  function fnv1aDualHex(input) {
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    for (let i = 0; i < input.length; i++) {
      const code = input.charCodeAt(i);
      h1 ^= code;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= code ^ (i & 0xff);
      h2 = Math.imul(h2, 0x85ebca6b);
    }
    const p1 = (h1 >>> 0).toString(16).padStart(8, "0");
    const p2 = (h2 >>> 0).toString(16).padStart(8, "0");
    return p1 + p2;
  }

  function getMessageKey(input) {
    const messageId =
      input && typeof input.messageId === "string"
        ? input.messageId.trim()
        : "";
    if (messageId) {
      return `id:${messageId}`;
    }
    const normalized = normalizeTextForFingerprint(input ? input.text : "");
    const occ =
      input && Number.isInteger(input.occurrenceIndex) && input.occurrenceIndex >= 0
        ? input.occurrenceIndex
        : 0;
    return `fp:${fnv1aDualHex(normalized)}:${occ}`;
  }

  function normalizeSettings(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    return {
      hideWork:
        typeof src.hideWork === "boolean"
          ? src.hideWork
          : DEFAULT_SETTINGS.hideWork,
      dimRead:
        typeof src.dimRead === "boolean"
          ? src.dimRead
          : DEFAULT_SETTINGS.dimRead,
      collapseRead:
        typeof src.collapseRead === "boolean"
          ? src.collapseRead
          : DEFAULT_SETTINGS.collapseRead,
      showRailCard:
        typeof src.showRailCard === "boolean"
          ? src.showRailCard
          : DEFAULT_SETTINGS.showRailCard,
      sidebarStatus:
        typeof src.sidebarStatus === "boolean"
          ? src.sidebarStatus
          : DEFAULT_SETTINGS.sidebarStatus,
      persianTypography:
        typeof src.persianTypography === "boolean"
          ? src.persianTypography
          : DEFAULT_SETTINGS.persianTypography,
    };
  }

  function normalizeTimestampMap(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out = {};
    for (const [key, ts] of Object.entries(raw)) {
      if (key && typeof ts === "number" && Number.isFinite(ts)) {
        out[key] = ts;
      }
    }
    return out;
  }

  function normalizeReadThrough(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const anchorKey =
      typeof raw.anchorKey === "string" && raw.anchorKey.trim()
        ? raw.anchorKey.trim()
        : null;
    if (anchorKey === null) return null;
    const messageKeys = Array.isArray(raw.messageKeys)
      ? [...new Set(raw.messageKeys.filter((key) => typeof key === "string" && key))]
      : [];
    if (!messageKeys.includes(anchorKey)) messageKeys.push(anchorKey);
    return { anchorKey, messageKeys };
  }

  function createEmptyThreadReadState() {
    return { readIds: {}, unreadIds: {}, readThrough: null };
  }

  function normalizeThreadReadState(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return createEmptyThreadReadState();
    }
    if (
      hasOwn(raw, "readIds") ||
      hasOwn(raw, "unreadIds") ||
      hasOwn(raw, "readThrough")
    ) {
      const readIds = normalizeTimestampMap(raw.readIds);
      const unreadIds = normalizeTimestampMap(raw.unreadIds);
      const readThrough = normalizeReadThrough(raw.readThrough);
      for (const key of Object.keys(unreadIds)) {
        delete readIds[key];
      }
      return { readIds, unreadIds, readThrough };
    }
    // Support legacy flat { [messageKey]: timestamp } map cleanly.
    return {
      readIds: normalizeTimestampMap(raw),
      unreadIds: {},
      readThrough: null,
    };
  }

  function isThreadReadStateEmpty(rawState) {
    const state = normalizeThreadReadState(rawState);
    return (
      Object.keys(state.readIds).length === 0 &&
      Object.keys(state.unreadIds).length === 0 &&
      state.readThrough === null
    );
  }

  function hasThreadReadState(rawState) {
    const state = normalizeThreadReadState(rawState);
    return Object.keys(state.readIds).length > 0 || state.readThrough !== null;
  }

  function toEntryDescriptor(entryOrKey) {
    return {
      messageKey:
        typeof entryOrKey === "string" ? entryOrKey :
        typeof entryOrKey?.messageKey === "string" ? entryOrKey.messageKey : "",
    };
  }

  function prepareThreadReadState(rawState) {
    if (rawState?.readIds instanceof Set && rawState.unreadIds instanceof Set) {
      return rawState;
    }
    const state = normalizeThreadReadState(rawState);
    return {
      readIds: new Set(Object.keys(state.readIds)),
      unreadIds: new Set(Object.keys(state.unreadIds)),
      readThrough: state.readThrough,
    };
  }

  function isCoveredByReadThrough(rawState, entryOrKey, context) {
    const state = prepareThreadReadState(rawState);
    const rt = state.readThrough;
    if (!rt) return false;
    const entry = toEntryDescriptor(entryOrKey);
    if (!entry.messageKey) return false;
    if (entry.messageKey === rt.anchorKey) return true;
    const order = context?.order;
    const index = order?.get(entry.messageKey);
    const anchorIndex = order?.get(rt.anchorKey);
    return index !== undefined && anchorIndex !== undefined && index <= anchorIndex;
  }

  function isEntryRead(rawState, entryOrKey, context) {
    const state = prepareThreadReadState(rawState);
    const entry = toEntryDescriptor(entryOrKey);
    if (!entry.messageKey) return false;
    if (state.unreadIds.has(entry.messageKey)) {
      return false;
    }
    if (state.readIds.has(entry.messageKey)) {
      return true;
    }
    return isCoveredByReadThrough(state, entry, context);
  }

  function toggleThreadMessageRead(rawState, entryOrKey, context, nowMs = Date.now()) {
    const state = normalizeThreadReadState(rawState);
    const entry = toEntryDescriptor(entryOrKey);
    if (!entry.messageKey) {
      return { state, isRead: false };
    }

    const nextReadIds = { ...state.readIds };
    const nextUnreadIds = { ...state.unreadIds };
    const currentlyRead = isEntryRead(state, entry, context);

    let isRead;
    if (currentlyRead) {
      delete nextReadIds[entry.messageKey];
      if (isCoveredByReadThrough(state, entry, context)) {
        nextUnreadIds[entry.messageKey] = nowMs;
      } else {
        delete nextUnreadIds[entry.messageKey];
      }
      isRead = false;
    } else {
      delete nextUnreadIds[entry.messageKey];
      nextReadIds[entry.messageKey] = nowMs;
      isRead = true;
    }

    return {
      state: {
        readIds: nextReadIds,
        unreadIds: nextUnreadIds,
        readThrough: state.readThrough ? { ...state.readThrough } : null,
      },
      isRead,
    };
  }

  function markAllThreadRead(rawState, entries, nowMs = Date.now()) {
    const state = normalizeThreadReadState(rawState);
    const list = Array.isArray(entries)
      ? entries.map(toEntryDescriptor).filter((e) => e.messageKey)
      : [];
    if (list.length === 0) {
      return { state, changed: false };
    }

    const nextReadIds = { ...state.readIds };
    let changed = Object.keys(state.unreadIds).length > 0;

    for (const entry of list) {
      if (!hasOwn(nextReadIds, entry.messageKey)) {
        nextReadIds[entry.messageKey] = nowMs;
        changed = true;
      }
    }

    // Entries arrive in stable message order, including previously seen unmounted rows.
    const messageKeys = [...new Set(list.map((entry) => entry.messageKey))];
    const anchorKey = list[list.length - 1].messageKey;
    const nextReadThrough = { anchorKey, messageKeys };
    if (state.readThrough?.anchorKey !== anchorKey) changed = true;

    if (!changed) {
      return { state, changed: false };
    }

    return {
      state: {
        readIds: nextReadIds,
        unreadIds: {},
        readThrough: nextReadThrough,
      },
      changed: true,
    };
  }

  function clearThreadReadState() {
    return createEmptyThreadReadState();
  }

  function countThreadReadState(rawState) {
    const state = normalizeThreadReadState(rawState);
    return Object.keys(state.readIds).length;
  }

  function summarizeThreadEntries(entries, rawState, context) {
    const list = Array.isArray(entries)
      ? entries.map(toEntryDescriptor).filter((e) => e.messageKey)
      : [];
    const state = prepareThreadReadState(rawState);
    const unreadKeys = [];
    let readCount = 0;
    for (const entry of list) {
      if (isEntryRead(state, entry, context)) {
        readCount++;
      } else {
        unreadKeys.push(entry.messageKey);
      }
    }
    return {
      total: list.length,
      readCount,
      unreadCount: unreadKeys.length,
      unreadKeys,
    };
  }

  function pickNextUnreadEntryKey(entries, rawState, afterKey, context) {
    const summary = summarizeThreadEntries(entries, rawState, context);
    if (summary.unreadKeys.length === 0) return null;
    if (!afterKey) return summary.unreadKeys[0];
    const idx = summary.unreadKeys.indexOf(afterKey);
    if (idx === -1 || idx + 1 >= summary.unreadKeys.length) {
      return summary.unreadKeys[0];
    }
    return summary.unreadKeys[idx + 1];
  }

  function toPersianDigits(value) {
    return String(value).replace(/\d/g, (d) => PERSIAN_DIGITS[Number(d)]);
  }

  const api = Object.freeze({
    STORAGE_KEYS,
    DEFAULT_SETTINGS,
    WORK_ROW_KINDS,
    ALLOWED_ORIGINS,
    isWorkRowKind,
    isSupportedT3Url,
    normalizeSidebarLinks,
    parseThreadIdFromUrl,
    getThreadReadStorageKey,
    parseThreadIdFromReadStorageKey,
    normalizeTextForFingerprint,
    hasVisibleText,
    getMessageKey,
    normalizeSettings,
    createEmptyThreadReadState,
    normalizeThreadReadState,
    isThreadReadStateEmpty,
    hasThreadReadState,
    isCoveredByReadThrough,
    prepareThreadReadState,
    isEntryRead,
    toggleThreadMessageRead,
    markAllThreadRead,
    clearThreadReadState,
    countThreadReadState,
    summarizeThreadEntries,
    pickNextUnreadEntryKey,
    toPersianDigits,
  });

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.T3FocusCore = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
