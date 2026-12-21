const test = require("node:test");
const assert = require("node:assert/strict");
const Core = require("../../runtime/focus/core.js");

test("isWorkRowKind hides work details and folds, keeping replies and interactive prompts", () => {
  for (const hiddenKind of ["work", "work-live", "work-toggle", "thinking", "turn-fold", "attempt-fold", "context-compaction", "viewed-images", "worktree-setup"]) {
    assert.equal(Core.isWorkRowKind(hiddenKind), true, `expected ${hiddenKind} to be work row`);
  }
  const visibleKinds = [
    "message",
    "assistant-meta",
    "proposed-plan",
    "html-render",
    "sent-message",
    "mcp-app",
    "working",
    "event",
    "",
    null,
    undefined,
  ];
  for (const kind of visibleKinds) {
    assert.equal(Core.isWorkRowKind(kind), false, `expected ${String(kind)} to remain visible`);
  }
});

test("web pathname routes preserve thread keys and reject non-thread roots", () => {
  assert.equal(
    Core.parseThreadIdFromUrl("http://localhost:3773/local/thread-123"),
    "local/thread-123"
  );
  assert.equal(
    Core.parseThreadIdFromUrl("http://127.0.0.1:3773/threads/local/thread-123"),
    "local/thread-123"
  );
  assert.equal(
    Core.parseThreadIdFromUrl(
      "http://localhost:3773/local/mcp:launch:example"
    ),
    "local/mcp:launch:example"
  );
  assert.equal(
    Core.parseThreadIdFromUrl(
      "http://127.0.0.1:3773/local/mcp%3Alaunch%3Aexample?tab=chat#top"
    ),
    "local/mcp:launch:example"
  );
  assert.equal(
    Core.parseThreadIdFromUrl("http://localhost:3773/linked/envA/envB/thr%3A99"),
    "linked/envA/envB/thr:99"
  );
  const nonThreadUrls = [
    "http://localhost:3773/",
    "http://localhost:3773/new",
    "http://localhost:3773/issues",
    "http://localhost:3773/issues/42",
    "http://localhost:3773/pull-requests",
    "http://localhost:3773/workflows",
    "http://localhost:3773/usage",
    "http://localhost:3773/settings",
    "http://localhost:3773/settings/appearance",
    "http://localhost:3773/about",
    "http://localhost:3773/draft/d-42",
    "http://localhost:3773/only-one-segment",
    "",
    null,
  ];
  for (const url of nonThreadUrls) {
    assert.equal(Core.parseThreadIdFromUrl(url), null, `expected null for ${String(url)}`);
  }
});

test("desktop hash routes strip queries, decode once and reject non-thread routes", () => {
  const routes = [
    ["t3code://app/#/local/thread-123", "local/thread-123"],
    ["t3code-dev://app/#/threads/env%3Atest/thread%253A123?tab=chat", "env:test/thread%3A123"],
    ["t3code://app/#/linked/envA/envB/thread%3A99", "linked/envA/envB/thread:99"],
    ["t3code://app/#/local/thread%3Fpart?tab=chat", "local/thread?part"],
    ["t3code://app/#/draft/d-42", null],
    ["t3code://app/#/settings/appearance", null],
    ["t3code://app/#/new/local", null],
    ["t3code://app/#/linked/envA/envB", null],
    ["t3code://app/#/threads/local", null],
    ["t3code://app/#/", null],
    ["t3code://app/local/thread-123", null],
    ["t3code://other/#/local/thread-123", null],
  ];
  for (const [url, expected] of routes) assert.equal(Core.parseThreadIdFromUrl(url), expected, url);
});

test("per-thread storage key round-trips canonical thread IDs", () => {
  const key = Core.getThreadReadStorageKey("local/mcp:launch:abc");
  assert.equal(key, "t3f:read:local/mcp:launch:abc");
  assert.equal(Core.parseThreadIdFromReadStorageKey(key), "local/mcp:launch:abc");
  assert.equal(Core.parseThreadIdFromReadStorageKey("t3focus:settings"), null);
  assert.equal(Core.getThreadReadStorageKey(""), null);
});

test("isSupportedT3Url accepts the desktop app host and the two loopback origins", () => {
  assert.equal(Core.isSupportedT3Url("http://localhost:3773/local/a"), true);
  assert.equal(Core.isSupportedT3Url("http://127.0.0.1:3773/local/a"), true);
  assert.equal(Core.isSupportedT3Url("t3code://app/#/local/a"), true);
  assert.equal(Core.isSupportedT3Url("t3code-dev://app/#/local/a"), true);
  assert.equal(Core.isSupportedT3Url("t3code://other/#/local/a"), false);
  assert.equal(Core.isSupportedT3Url("http://192.0.2.1:3773/local/a"), false);
  assert.equal(Core.isSupportedT3Url("https://example.com/local/a"), false);
  assert.equal(Core.isSupportedT3Url("http://localhost:3000/local/a"), false);
  assert.equal(Core.isSupportedT3Url("chrome://extensions/"), false);
});

test("getMessageKey uses data-message-id first and stable fingerprint fallback for long Persian + English text", () => {
  assert.equal(
    Core.getMessageKey({ messageId: " msg-42 ", text: "anything" }),
    "id:msg-42"
  );

  const longMixed =
    "این یک پیام طولانی فارسی همراه با English technical details و مسیر فایل project/dist هست که باید بدون خطا و با ثبات کامل کلیدگذاری بشه. " +
    "Second paragraph with code `data-timeline-row-kind=\"work\"` and numbers 1234567890. ".repeat(15);

  const k1 = Core.getMessageKey({ text: longMixed, occurrenceIndex: 0 });
  const k2 = Core.getMessageKey({ text: "  " + longMixed.replace(/ /g, "   ") + "\n", occurrenceIndex: 0 });
  const k3 = Core.getMessageKey({ text: longMixed, occurrenceIndex: 1 });

  assert.match(k1, /^fp:[0-9a-f]{16}:0$/);
  assert.equal(k1, k2, "whitespace normalization keeps identical fingerprint");
  assert.notEqual(k1, k3, "occurrence index separates duplicate messages");
});

test("per-thread read state handles toggle, mark-all watermark, explicit unread override, and clear", () => {
  const m0 = { messageKey: "id:m0" };
  const m1 = { messageKey: "id:m1" };
  const m2 = { messageKey: "id:m2" };
  const m3 = { messageKey: "id:m3" };
  const context = { order: new Map([m0, m1, m2, m3].map((e, i) => [e.messageKey, i])) };

  let state = Core.createEmptyThreadReadState();
  assert.equal(Core.countThreadReadState(state), 0);
  assert.equal(Core.isThreadReadStateEmpty(state), true);

  // Initial summary: all unread
  let summary = Core.summarizeThreadEntries([m1, m2, m3], state);
  assert.deepEqual(summary, {
    total: 3,
    readCount: 0,
    unreadCount: 3,
    unreadKeys: ["id:m1", "id:m2", "id:m3"],
  });

  // Toggle m2 read
  const t1 = Core.toggleThreadMessageRead(state, m2, null, 1000);
  assert.equal(t1.isRead, true);
  state = t1.state;
  assert.equal(Core.isEntryRead(state, m2), true);
  assert.equal(Core.isEntryRead(state, m1), false);

  // Next-unread cycles m1 -> m3 -> m1 (skipping read m2)
  assert.equal(Core.pickNextUnreadEntryKey([m1, m2, m3], state, null), "id:m1");
  assert.equal(Core.pickNextUnreadEntryKey([m1, m2, m3], state, "id:m1"), "id:m3");
  assert.equal(Core.pickNextUnreadEntryKey([m1, m2, m3], state, "id:m3"), "id:m1");

  // Mark all while only m2 is visible -> watermark covers never-seen m0 and unmounted m1, but NOT future m3
  const marked = Core.markAllThreadRead(state, [m2], 2000);
  assert.equal(marked.changed, true);
  state = marked.state;
  assert.equal(Core.isEntryRead(state, m0, context), true, "older never-seen m0 covered by stable order");
  assert.equal(Core.isEntryRead(state, m1, context), true, "unmounted m1 covered by stable order");
  assert.equal(Core.isEntryRead(state, m2), true, "anchor m2 read");
  assert.equal(Core.isEntryRead(state, m3), false, "new m3 past watermark stays unread");

  // Explicitly un-marking m1 after Mark All overrides the watermark for m1 only
  const tUnread = Core.toggleThreadMessageRead(state, m1, context, 3000);
  assert.equal(tUnread.isRead, false);
  state = tUnread.state;
  assert.equal(Core.isEntryRead(state, m1), false, "explicitly un-marked m1 stays unread");
  assert.equal(Core.isEntryRead(state, m0, context), true, "m0 remains read");
  assert.equal(Core.isEntryRead(state, m2), true, "m2 remains read");

  // Mark all again while scrolled at m1 clears unreadIds without regressing watermark below m2
  const markedAgain = Core.markAllThreadRead(state, [m1, m2], 4000);
  assert.equal(markedAgain.changed, true);
  state = markedAgain.state;
  assert.equal(state.readThrough.anchorKey, "id:m2", "boundary includes the unmounted m2");
  assert.equal(Core.isEntryRead(state, m1), true);
  assert.equal(Core.isEntryRead(state, m2), true);
  assert.equal(Core.isEntryRead(state, m3), false);

  // Clear resets everything
  state = Core.clearThreadReadState();
  assert.equal(Core.isThreadReadStateEmpty(state), true);
  assert.equal(Core.isEntryRead(state, m0), false);
  assert.equal(Core.isEntryRead(state, m2), false);
});

test("toPersianDigits converts digits cleanly", () => {
  assert.equal(Core.toPersianDigits(0), "۰");
  assert.equal(Core.toPersianDigits(14), "۱۴");
});

test("S4: summarizes 1,000 replies in under 20ms with exact counts", (t) => {
  const entries = Array.from({ length: 1000 }, (_, i) => ({ messageKey: `id:${i}` }));
  const state = {
    readIds: Object.fromEntries(entries.slice(0, 800).map((entry) => [entry.messageKey, 1])),
    unreadIds: {},
    readThrough: { anchorKey: "id:799", messageKeys: entries.slice(0, 800).map((entry) => entry.messageKey) },
  };
  const start = performance.now();
  const summary = Core.summarizeThreadEntries(entries, state);
  const elapsed = performance.now() - start;
  t.diagnostic(`1,000 replies: ${elapsed.toFixed(3)}ms`);
  assert.deepEqual(summary, {
    total: 1000,
    readCount: 800,
    unreadCount: 200,
    unreadKeys: entries.slice(800).map((entry) => entry.messageKey),
  });
  assert.ok(elapsed < 20, `summary took ${elapsed.toFixed(3)}ms`);
  assert.equal(Core.isEntryRead(Core.prepareThreadReadState(state), entries[0]), true);
  assert.equal(Core.isEntryRead(state, entries[999]), false);
});

test("legacy pixel boundaries keep explicit marks but cannot cover newer replies", () => {
  const state = Core.normalizeThreadReadState({
    readIds: { "id:m2": 1 },
    unreadIds: { "id:m1": 2 },
    readThrough: { anchorKey: "id:m2", markedAt: 1, rowIndex: 4, positionPx: 900 },
  });
  assert.deepEqual(state.readThrough, { anchorKey: "id:m2", messageKeys: ["id:m2"] });
  assert.equal(Core.isEntryRead(state, "id:m2"), true);
  assert.equal(Core.isEntryRead(state, "id:m1"), false);
  assert.equal(Core.isEntryRead(state, { messageKey: "id:m3", positionPx: 700 }), false);
});


test("rail and collapseRead default on and normalize old settings without changing read keys", () => {
  assert.equal(Core.normalizeSettings(null).showRailCard, true);
  assert.equal(Core.normalizeSettings(null).collapseRead, true);
  assert.deepEqual(Core.normalizeSettings({ hideWork: false, dimRead: false }), {
    hideWork: false,
    dimRead: false,
    collapseRead: true,
    showRailCard: true,
    sidebarStatus: true,
    persianTypography: true,
  });
  assert.equal(Core.normalizeSettings({ showRailCard: false }).showRailCard, false);
  assert.equal(Core.normalizeSettings({ sidebarStatus: false }).sidebarStatus, false);
  assert.equal(Core.normalizeSettings({ collapseRead: false }).collapseRead, false);
  assert.equal(Core.normalizeSettings({ persianTypography: false }).persianTypography, false);
  assert.equal(Core.getThreadReadStorageKey("local/dio"), "t3f:read:local/dio");
});

test("hasVisibleText ignores zero-width, bidi, control, and blank-filler characters while keeping real text and emoji", () => {
  const invisible = [
    "",
    " \n\t\r",
    "\u200B",
    "\u200B\n",
    "\n\n\u200B\n",
    "\u200C",
    "\u200D",
    "\u2060",
    "\uFEFF",
    "\u00AD",
    "\u034F",
    "\u061C",
    "\u200E\u200F",
    "\u00A0",
    "\u2800",
    "\u3164",
    "\u0007\u001F",
    null,
    undefined,
  ];
  for (const value of invisible) {
    assert.equal(Core.hasVisibleText(value), false, `expected invisible: ${JSON.stringify(value)}`);
  }

  const visible = ["می‌کنم", "👨‍👩‍👧", "❤️", "۰", "0", "—", "✓", "OK", "a\u200Bb"];
  for (const value of visible) {
    assert.equal(Core.hasVisibleText(value), true, `expected visible: ${JSON.stringify(value)}`);
  }
});
