const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile, spawn } = require("node:child_process");
const { EventEmitter, once } = require("node:events");
const { createServer } = require("node:http");
const { promisify } = require("node:util");
const { source, instrumentFocus } = require("./runtime-fixture.cjs");

function chromeExecutable() {
  const chromeRoot = process.env.ProgramW6432 || process.env.ProgramFiles;
  const edgeRoot = process.env["ProgramFiles(x86)"];
  const chrome = [process.env.CHROME_PATH,
    chromeRoot && path.join(chromeRoot, "Google", "Chrome", "Application", "chrome.exe"),
    edgeRoot && path.join(edgeRoot, "Microsoft", "Edge", "Application", "msedge.exe"),
    "/usr/bin/chromium", "/usr/bin/google-chrome",
  ].find((file) => file && fs.existsSync(file));
  assert.ok(chrome, "Install Chromium or set CHROME_PATH for the layout regression");
  return chrome;
}

const headlessArgs = ["--headless=new", "--no-sandbox", "--disable-gpu",
  "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-background-networking"];

test("headless Chromium collapses main work and read replies while preserving side-pane rows and approval actions", async (t) => {
  const chrome = chromeExecutable();
  const task = fs.mkdtempSync(path.join(os.tmpdir(), "t3focus-timeline-"));
  const work = ["work", "work-live", "work-toggle", "thinking", "turn-fold",
    "attempt-fold", "context-compaction", "viewed-images", "worktree-setup"];
  const visible = ["proposed-plan", "html-render", "sent-message", "mcp-app", "working", "event"];
  const row = (kind, body, attrs = "") => `<div data-timeline-row-kind="${kind}" ${attrs}>${body}</div>`;
  const frame = (body, id) => `<div class="messages-timeline-row-frame" id="${id}"><div data-timeline-root>${body}</div></div>`;
  const message = (id, body, inlineMeta = "") => row("message",
    `<div class="relative min-w-0 px-1 py-0.5"><span class="sr-only">T3 Code</span><div data-thread-find-text="true">${body}</div>${inlineMeta}</div>`,
    `data-message-role="assistant" data-message-id="${id}"`);
  const inlineActionBar = (time) =>
    `<div class="flex items-center gap-2 opacity-0"><button aria-label="Copy message"></button><button aria-label="Fork from this response"></button><button aria-label="Reply to this response"></button><p>${time}</p></div>`;
  const meta = (id, body = "") => row("assistant-meta",
    `<div class="px-1"><div class="flex items-center gap-2">${body}</div></div>`, `data-message-id="${id}"`);
  const typographyCss = fs.readFileSync(path.join(__dirname, "../../runtime/typography/typography.css"), "utf8");
  const html = `<!doctype html><html data-t3pt-enabled="true"><meta charset="utf-8"><style>
    .messages-timeline-row-frame { padding: 8px; border-bottom: 1px solid; }
    [data-timeline-row-kind] { padding-bottom: 8px; }
    .chat-markdown p { margin: 0.65rem 0; }
    .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; }
    .text-start { text-align: start; }
    ${source("focus.css")}
    ${typographyCss}
    </style>
    <aside data-sidebar><ul><li data-thread-item><div data-sidebar-row="local:layout-fixture" aria-current="page">
      <span class="text-start" id="sidebar-title" dir="rtl">عنوان ترد فارسی</span>
    </div></li><li data-thread-item><div data-sidebar-row="local:incoming">
      <span class="text-start" dir="rtl">عنوان ترد فارسی</span>
    </div></li></ul></aside>
    <div data-chat-column><header data-chat-header><div><nav aria-label="Thread breadcrumb">
      <h2 class="text-start" id="header-title" dir="rtl">عنوان ترد فارسی</h2>
    </nav></div></header>
    <aside data-thread-details-panel="inline"><div data-thread-details-card><div class="group/details-items">main / Lineage / Usage</div></div></aside>
    <div class="messages-timeline-scroll">
    ${work.map((kind) => frame(row(kind, kind === "turn-fold" ? "Worked for 49s &gt;" : kind), kind)).join("")}
    ${visible.map((kind) => frame(row(kind, kind === "event" ? '<button>Enter secret / Give feedback</button>' : kind), kind)).join("")}
    ${frame(message("silent", " \n\t"), "silent-message")}
    ${frame(meta("silent", "12:34"), "silent-meta")}
    ${frame(message("zwsp-read", '<div class="chat-markdown"><p>\u200B\n</p></div>', inlineActionBar("7:59 PM")), "zwsp-read-message")}
    ${frame(message("zwsp-unread", '<div class="chat-markdown"><p>\n\n\u200B\n</p></div>', inlineActionBar("8:18 PM")), "zwsp-unread-message")}
    ${frame(message("zwnj-only", '<div class="chat-markdown"><p>\u200C</p></div>', inlineActionBar("8:37 PM")), "zwnj-only-message")}
    ${frame(meta("orphan"), "orphan-meta")}
    ${frame(message("fa", '<div class="chat-markdown"><p id="prose" dir="rtl" data-t3pt-direction="rtl">می‌کنم</p></div>'), "fa-message")}${frame(meta("fa", '<button aria-label="Copy message"></button>'), "fa-meta")}
    ${frame(message("en", "👨‍👩‍👧"), "en-message")}${frame(meta("en"), "en-meta")}
    ${frame(message("two-p", '<div class="chat-markdown"><p>Line one.</p><p>Line two.</p></div>'), "two-p-message")}${frame(meta("two-p"), "two-p-meta")}
    ${frame(message("long-fa", '<div class="chat-markdown" dir="rtl"><p>خط اول گزارش فارسی درباره وضعیت پروژه و تغییرات جدید اکستنشن روی تایم‌لاین تردهاست.</p><p>خط دوم ادامهٔ توضیح است که بعد از جمع شدن هنوز باید خوانا بماند و در انتها نرم محو شود.</p><p>خط سوم و چهارم باید پشت حالت جمع‌شده مخفی بمانند تا صفحه شلوغ نشود و پیام‌های خوانده‌نشده فوری به چشم بیایند.</p><ul><li>مورد اول لیست برای تست ارتفاع واقعی</li><li>مورد دوم لیست برای تست ارتفاع واقعی</li></ul><p><a id="long-fa-link" href="#noop">لینک تست</a></p></div>'), "long-fa-message")}${frame(meta("long-fa", '<button aria-label="Copy message"></button>'), "long-fa-meta")}
    ${frame(message("long-en", '<div class="chat-markdown"><h3>Build summary</h3><p>First summary line for the English collapse check with <a id="long-en-link" href="#noop">inline link</a>.</p><pre><code>line 1\nline 2\nline 3\nline 4\nline 5\nline 6</code></pre><p>Trailing details below the code block.</p></div>'), "long-en-message")}${frame(meta("long-en"), "long-en-meta")}
    ${frame(message("image", '<img width="16" height="16" alt="" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7">'), "image-message")}
    ${frame(message("tall-image", '<img width="240" height="240" alt="" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7">'), "tall-image-message")}${frame(meta("tall-image"), "tall-image-meta")}
    ${frame(message("stream", ""), "stream-message")}
    ${frame(row("turn-fold", "Worked for 57s &gt;") + row("event", "Feedback"), "mixed")}
    ${frame(row("work", '<section aria-label="Activity"><div role="group" aria-label="Command approval" data-v2-item-type="approval_request"><code data-approval-detail="complete">Ran command</code><div><span>Waiting for approval</span> · <button id="allow-once" type="button">Allow once</button><button type="button">Deny</button><button type="button">More</button></div></div></section>'), "pending-approval-work")}
    ${frame(row("work-live", '<div role="group" aria-label="App permission approval" data-v2-item-type="approval_request"><code data-approval-detail="complete">Run mcp_t3-code_preview_open</code><div><span>Provider process is gone.</span></div></div>'), "pending-approval-live")}
    ${frame(row("work", '<section aria-label="Activity"><div data-work-entry-id="hist-1" data-v2-item-type="approval_request">Ran command (approved)</div></section>'), "completed-approval-work")}
    ${frame(row("work", '<div data-work-entry-id="tool-1" data-v2-item-type="dynamic_tool">Whoami</div>', 'id="mixed-normal-work"') + row("work", '<div role="group" data-v2-item-type="approval_request"><code data-approval-detail="complete">Edit file</code><button type="button">Allow once</button></div>', 'id="mixed-pending-approval"'), "mixed-approval")}
    <aside data-side-chat-pane>${frame(row("work", "Side-pane work"), "side-work")}</aside>
    </div>
    <div class="chat-markdown"><h3 id="prose-heading" dir="rtl" data-t3pt-direction="rtl">تیتر فارسی</h3></div>
    <div id="composer" data-testid="composer-editor" dir="rtl" data-t3pt-direction="rtl">متن فارسی</div>
    </div><pre id="result"></pre>
    <script>
      // dump-dom virtual time can end before compositor frames; use its timer clock for scheduled UI work.
      window.requestAnimationFrame = fn => setTimeout(fn, 0);
      window.cancelAnimationFrame = clearTimeout;
      window.typographyCalls = [];
      window.T3DioTypography = {
        enable() { typographyCalls.push("enable"); },
        disable() { typographyCalls.push("disable"); },
        syncNow() { typographyCalls.push("sync"); }
      };
    </script><script>${source("core.js")}</script><script>${instrumentFocus()}</script>
    <script>window.addEventListener("load", async () => {
      try {
        await new Promise(r => setTimeout(r, 50));
        const api = window.__t3focusContent;
        const check = (value, reason) => { if (!value) throw Error(reason); };
        const byId = id => document.getElementById(id);
        const buttonCount = id => byId(id).querySelectorAll('[data-t3focus-control="read-btn"]').length;
        const height = id => byId(id).getBoundingClientRect().height;
        api.syncNow();
        for (const id of ["sidebar-title", "header-title"]) {
          const style = getComputedStyle(byId(id));
          check(style.direction === "rtl" && style.textAlign === "left", id + " must keep RTL text beside the icon");
        }
        for (const id of ["prose", "prose-heading", "composer"]) {
          const style = getComputedStyle(byId(id));
          check(style.direction === "rtl" && style.textAlign === "start", id + " must keep RTL reading alignment");
        }
        for (const kind of ${JSON.stringify(work)}) check(height(kind) === 0, kind + " leaves a gap");
        check(height("side-work") > 0 && !byId("side-work").querySelector("[data-t3dio-main-timeline]"), "side-pane work must stay visible");
        for (const kind of ${JSON.stringify(visible)}) check(height(kind) > 0, kind + " was hidden");
        check(height("mixed") > 0, "mixed frame must keep its feedback prompt");
        check(height("pending-approval-work") > 0, "pending approval in work row was hidden");
        const approval = byId("allow-once");
        let approved = false;
        approval.addEventListener("click", () => { approved = true; });
        check(approval.getBoundingClientRect().height > 0, "approval action was hidden");
        approval.click();
        check(approved, "approval action must still work");
        check(height("pending-approval-live") > 0, "pending approval in work-live row was hidden");
        check(height("completed-approval-work") === 0, "completed approval history row leaked");
        check(height("mixed-approval") > 0 && height("mixed-pending-approval") > 0 && height("mixed-normal-work") === 0, "mixed approval frame must show approval and hide sibling work");
        for (const id of ["silent-message", "silent-meta", "zwsp-read-message", "zwsp-unread-message", "zwnj-only-message", "orphan-meta", "stream-message"]) {
          check(buttonCount(id) === 0, id + " got a floating read button");
          check(height(id) === 0, id + " leaves a gap/divider");
        }
        for (const id of ["fa-meta", "en-meta", "two-p-meta", "long-fa-meta", "long-en-meta", "image-message", "tall-image-meta"]) check(buttonCount(id) === 1, id + " lost its read button");
        let state = api.getSnapshotState();
        check(state.unreadCount === 7 && state.totalAssistantCount === 7, "silent turns inflated unread count");
        check(state.hiddenWorkCount === 12, "work count misses folds, counts empty shells, or counts pending approvals: " + state.hiddenWorkCount);
        check(document.querySelector('[data-t3focus-control="work-count"]').textContent === "12", "header count is wrong");
        const textRectH = id => byId(id).querySelector('[data-thread-find-text="true"]').getBoundingClientRect().height;
        const textStyle = id => {
          const el = byId(id).querySelector('[data-thread-find-text="true"]');
          if (typeof el.getAnimations === "function") el.getAnimations().forEach(a => a.finish());
          return getComputedStyle(el);
        };
        const collapseBtn = id => byId(id).querySelector('[data-t3focus-control="collapse-btn"]');
        const fullLongFaH = textRectH("long-fa-message");
        const fullLongEnH = textRectH("long-en-message");
        const fullTallImgH = textRectH("tall-image-message");
        check(fullLongFaH > 120 && fullLongEnH > 120 && fullTallImgH >= 240, "test fixtures not tall enough before collapse");
        const trigger = document.querySelector('[data-t3focus-control="trigger"]');
        const popover = document.querySelector('[data-t3focus-control="popover"]');
        const pill = trigger.querySelector(".t3focus-unread-pill");
        check(!pill.hidden && pill.textContent === "7", "header pill must show unread count");
        trigger.click();
        check(!popover.hidden && document.activeElement.getAttribute("role") === "switch", "popover must focus its first switch");
        const switches = popover.querySelectorAll('.t3focus-switch-row[role="switch"]');
        const typographySwitch = switches[4];
        check(switches.length === 5 && typographySwitch.textContent === "Persian typography", "missing fifth switch");
        check(typographySwitch.previousElementSibling.matches(".t3focus-divider"), "typography divider missing");
        const track = typographySwitch.querySelector(".t3focus-switch").getBoundingClientRect();
        check(track.width === 32 && track.height === 20, "typography track must match the other switches");
        typographySwitch.click();
        check(typographyCalls.at(-1) === "disable", "typography toggle must disable the runtime");
        typographySwitch.click();
        check(typographyCalls.at(-1) === "enable", "typography toggle must enable the runtime");
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        check(popover.hidden && document.activeElement === trigger, "Escape must return focus");
        trigger.click();
        document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
        check(popover.hidden, "outside press must close popover");
        document.documentElement.lang = "fa";
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        check(document.querySelector('[data-t3focus-control="rail-card"]').dir === "rtl", "lang observer must update rail direction");
        check(document.querySelector('[data-t3focus-control="read-btn"]').textContent === "خوندمش", "lang observer must translate inline controls");
        check(document.querySelector('[data-t3focus-control="mark-all-read"]').textContent === "همه رو خونده کن", "lang observer must translate mark all");
        document.documentElement.lang = "en";
        document.querySelector('[data-t3f-rail-card]').remove();
        await new Promise(r => setTimeout(r, 50));
        check(document.querySelector('[data-thread-details-card]').nextElementSibling?.dataset.t3fRailCard === "true", "removed rail must reanchor");
        const rail = document.querySelector('aside[data-thread-details-panel]');
        rail.style.display = "none";
        trigger.click();
        await new Promise(r => setTimeout(r, 50));
        check(!document.querySelector('[data-t3focus-control="fallback-actions"]').hidden, "collapsed rail must reveal fallback actions");
        rail.style.display = "";
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        await new Promise(r => setTimeout(r, 50));
        await api.handleToggleWork(); api.syncNow();
        for (const kind of ${JSON.stringify(work)}) check(height(kind) > 0, kind + " did not return");
        for (const id of ["silent-message", "silent-meta", "zwsp-read-message", "zwsp-unread-message", "zwnj-only-message", "orphan-meta"]) {
          check(height(id) > 0 && buttonCount(id) === 0, id + " got a read button with Hide work off");
        }
        await api.handleMarkAllRead(); api.syncNow();
        state = api.getSnapshotState();
        check(state.readCount === 7 && state.unreadCount === 0, "mark-all included silent turns");
        const saved = JSON.parse(localStorage.getItem(T3FocusCore.getThreadReadStorageKey(state.threadId)));
        check(Object.keys(saved.readIds).length === 7 && saved.readThrough.messageKeys.length === 7, "saved silent turn as read");
        check(pill.hidden && getComputedStyle(pill).display === "none", "header pill must disappear at zero");
        check(typographyCalls.includes("sync"), "typography must sync before reply measurements");
        // Verify real CSS collapse + dimming on long read messages and no fake collapse on short ones.
        await new Promise(r => setTimeout(r, 200));
        const collapsedFaH = textRectH("long-fa-message");
        const collapsedEnH = textRectH("long-en-message");
        const collapsedImgH = textRectH("tall-image-message");
        check(collapsedFaH > 20 && collapsedFaH <= 60 && collapsedFaH < fullLongFaH / 2, "long-fa did not collapse to ~2 lines: " + collapsedFaH);
        check(collapsedEnH > 20 && collapsedEnH <= 60 && collapsedEnH < fullLongEnH / 2, "long-en did not collapse to ~2 lines: " + collapsedEnH);
        check(collapsedImgH > 20 && collapsedImgH <= 60 && collapsedImgH < fullTallImgH / 2, "tall-image did not collapse: " + collapsedImgH);
        // S1 invariant: borderline two-paragraph reply is never clipped without an Expand button.
        const twoPHost = byId("two-p-message").querySelector('[data-thread-find-text="true"]');
        check(twoPHost.scrollHeight <= twoPHost.clientHeight + 1 || collapseBtn("two-p-meta") !== null, "S1: two-p was clipped without an Expand button");
        check(parseFloat(textStyle("long-fa-message").opacity) < 0.75, "collapsed read reply must stay dimmed: " + textStyle("long-fa-message").opacity);
        check(textStyle("long-fa-message").maskImage !== "none" || textStyle("long-fa-message").webkitMaskImage !== "none", "collapsed overflowing reply must have bottom fade mask");
        check(collapseBtn("long-fa-meta")?.textContent === "Expand", "long-fa must show Expand button");
        check(collapseBtn("long-en-meta")?.textContent === "Expand", "long-en must show Expand button");
        check(collapseBtn("tall-image-meta")?.textContent === "Expand", "tall-image must show Expand button");
        check(collapseBtn("fa-meta") === null && textStyle("fa-message").maskImage === "none", "short read reply must not get fade or Expand button");
        check(collapseBtn("en-meta") === null && parseFloat(textStyle("en-message").opacity) < 0.75, "short read reply stays dimmed without Expand");
        // S2 regression: keyboard focus entering a clipped trailing link expands the collapsed reply and prevents internal scroll.
        const longFaHost = byId("long-fa-message").querySelector('[data-thread-find-text="true"]');
        document.getElementById("long-fa-link").focus();
        check(textRectH("long-fa-message") >= fullLongFaH - 2, "S2: focusing hidden trailing link must expand collapsed reply");
        check(longFaHost.scrollTop === 0, "S2: expanding on focus must leave scrollTop at 0: " + longFaHost.scrollTop);
        check(collapseBtn("long-fa-meta")?.textContent === "Collapse", "S2: button must switch to Collapse after focus-expand");
        check(byId("long-fa-message").querySelector('[data-timeline-row-kind="message"]').dataset.t3focusRead === "true", "S2: focus-expand must preserve read state");
        collapseBtn("long-fa-meta").click();
        check(textRectH("long-fa-message") <= 60, "re-collapse after S2 focus-expand");
        // Clicking an inline link in the visible preview must not expand; clicking preview text expands to full height & full opacity.
        document.getElementById("long-en-link").click();
        check(textRectH("long-en-message") <= 60, "link click inside collapsed preview must not expand");
        byId("long-fa-message").querySelector('[data-thread-find-text="true"] p').click();
        await new Promise(r => setTimeout(r, 200));
        check(textRectH("long-fa-message") >= fullLongFaH - 2, "clicking collapsed preview must restore full height");
        check(parseFloat(textStyle("long-fa-message").opacity) > 0.95, "expanded read message restores full opacity: " + textStyle("long-fa-message").opacity);
        check(collapseBtn("long-fa-meta")?.textContent === "Collapse" && collapseBtn("long-fa-meta").getAttribute("aria-expanded") === "true", "expanded button must show Collapse");
        // Clicking Collapse folds it back cleanly.
        collapseBtn("long-fa-meta").click();
        await new Promise(r => setTimeout(r, 200));
        check(textRectH("long-fa-message") <= 60 && collapseBtn("long-fa-meta")?.textContent === "Expand", "Collapse button must fold message back");
        check(parseFloat(textStyle("long-fa-message").opacity) < 0.75, "re-collapsed read reply must dim again");
        // Toggling collapseRead off expands all read replies while keeping dimming on.
        await api.saveSettings({ ...api.getSnapshotState().settings, collapseRead: false }); api.syncNow();
        await new Promise(r => setTimeout(r, 200));
        check(textRectH("long-fa-message") >= fullLongFaH - 2 && textRectH("long-en-message") >= fullLongEnH - 2, "collapseRead=false must expand all read replies");
        check(collapseBtn("long-fa-meta") === null && parseFloat(textStyle("long-fa-message").opacity) < 0.75, "collapseRead=false removes button but keeps dimming");
        await api.saveSettings({ ...api.getSnapshotState().settings, collapseRead: true }); api.syncNow();
        check(textRectH("long-fa-message") <= 60 && collapseBtn("long-fa-meta")?.textContent === "Expand", "collapseRead=true re-collapses long read replies");
        await api.handleToggleWork(); api.syncNow();
        const stream = byId("stream-message").querySelector('[data-thread-find-text="true"]');
        stream.appendChild(document.createTextNode(""));
        stream.firstChild.data = "پاسخ";
        // MutationObserver must restore a reply that gains text without a child-list mutation.
        await new Promise(r => setTimeout(r, 100));
        check(height("stream-message") > 0 && buttonCount("stream-message") === 1, "streaming reply stayed hidden");
        check(api.getSnapshotState().unreadCount === 1, "streaming reply not counted");
        // A completed reply becoming zero-width silent must lose both its button and cached unread entry.
        stream.textContent = "\\u200B\\n";
        await new Promise(r => setTimeout(r, 100));
        api.syncNow();
        check(height("stream-message") === 0 && buttonCount("stream-message") === 0, "stale button after zero-width silent final");
        check(api.getSnapshotState().unreadCount === 0, "stale unread after zero-width silent final");
        const silent = byId("silent-message");
        silent.remove();
        api.syncNow();
        check(buttonCount("silent-meta") === 0, "timestamp revived an unmounted silent reply's read button");
        check(api.getSnapshotState().unreadCount === 0, "timestamp revived an unmounted silent reply's unread entry");
        check(height("silent-meta") === 0, "timestamp-only silent metadata leaves a gap after unmount");
        await api.handleMarkAllRead();
        const afterUnmount = JSON.parse(localStorage.getItem(T3FocusCore.getThreadReadStorageKey(state.threadId)));
        check(!afterUnmount.readIds["id:silent"] && !afterUnmount.readThrough.messageKeys.includes("id:silent"), "mark-all saved the unmounted silent reply");
        silent.querySelector('[data-thread-find-text="true"]').textContent = "Real reply";
        document.querySelector(".messages-timeline-scroll").append(silent, byId("silent-meta"));
        api.syncNow();
        check(buttonCount("silent-meta") === 1 && height("silent-meta") > 0, "remounted real reply stayed empty");
        check(api.getSnapshotState().unreadCount === 1, "remounted real reply not counted as unread");
        // Resolving a pending approval into a completed work entry hides it and updates hidden work count.
        const pendingApprovalNode = byId("pending-approval-work").querySelector('[data-v2-item-type="approval_request"]');
        pendingApprovalNode.querySelector('[data-approval-detail]').remove();
        pendingApprovalNode.setAttribute("data-work-entry-id", "resolved-1");
        await new Promise(r => setTimeout(r, 100));
        check(height("pending-approval-work") === 0, "resolved approval failed to hide");
        check(document.querySelector('[data-t3focus-control="work-count"]').textContent === "13", "resolved approval failed to update work count");

        document.querySelector('[data-sidebar-row="local:layout-fixture"]').removeAttribute("aria-current");
        document.querySelector('[data-sidebar-row="local:incoming"]').setAttribute("aria-current", "page");
        history.pushState(null, "", "/local/incoming");
        await new Promise(r => requestAnimationFrame(r));
        check(pill.hidden && api.getSnapshotState().unreadCount === 0, "outgoing replies leaked into the incoming thread's unread count");
        await api.handleMarkAllRead();
        const incomingKey = T3FocusCore.getThreadReadStorageKey("local/incoming");
        check(localStorage.getItem(incomingKey) === null, "mark-all saved outgoing replies");
        const outgoingTimeline = document.querySelector(".messages-timeline-scroll");
        const incomingTimeline = outgoingTimeline.cloneNode(false);
        incomingTimeline.innerHTML = ${JSON.stringify(frame(message("b1", "Reply in B"), "incoming-message"))};
        outgoingTimeline.replaceWith(incomingTimeline);
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        check(!pill.hidden && pill.textContent === "1", "incoming reply was not counted after the timeline swapped");
        await api.handleMarkAllRead();
        const incoming = JSON.parse(localStorage.getItem(incomingKey));
        check(incoming.readThrough.messageKeys.join(",") === "id:b1", "mark-all failed to save only the incoming reply");
        byId("result").textContent = "PASS";
      } catch (error) { document.getElementById("result").textContent = "FAIL: " + error.message; }
    });</script>`;
  const server = createServer((request, response) => {
    if (new URL(request.url, "http://localhost").pathname === "/local/layout-fixture") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(html);
    } else {
      response.writeHead(404).end();
    }
  });
  t.after(() => server.close());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { stdout, stderr } = await promisify(execFile)(chrome, [...headlessArgs,
    `--user-data-dir=${path.join(task, "profile")}`, "--virtual-time-budget=3000",
    "--dump-dom", `http://127.0.0.1:${server.address().port}/local/layout-fixture`,
  ], { encoding: "utf8", windowsHide: true, timeout: 30000, maxBuffer: 4 * 1024 * 1024 });
  const verdict = stdout.match(/<pre id="result">([^<]*)<\/pre>/)?.[1];
  assert.equal(verdict, "PASS", verdict || stderr);
});

test("headless Chromium reads the committed React thread through the isolated-world bridge on a reused timeline", { timeout: 20000 }, async (t) => {
  const chrome = chromeExecutable();
  const task = fs.mkdtempSync(path.join(os.tmpdir(), "t3focus-timeline-"));
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "../../browser/manifest.json"), "utf8"));
  const html = `<!doctype html><meta charset="utf-8">
    <aside><div data-sidebar-row="local:a" aria-current="page">Shared title</div>
    <div data-sidebar-row="local:b">Shared title</div></aside>
    <main data-chat-column><header data-chat-header><div><nav aria-label="Thread breadcrumb">
      <h2>Shared title</h2></nav></div></header>
    <div class="messages-timeline-scroll"></div></main>
    <script>window.verifySwitch = ${verifyReusedTimeline.toString()};</script>`;
  const server = createServer((request, response) => {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(html);
  });
  t.after(() => server.close());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  const browser = spawn(chrome, [...headlessArgs, `--user-data-dir=${path.join(task, "profile")}`,
    "--remote-debugging-pipe", "about:blank",
  ], { windowsHide: true, stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  const closed = new Promise((resolve) => browser.once("close", resolve));
  t.after(async () => {
    browser.kill();
    await closed;
  });
  const events = new EventEmitter();
  const send = connect(browser, ({ method, params }) => events.emit(method, params));
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const cdp = (method, params) => send(method, params, sessionId);
  const evaluate = async (expression, contextId) => {
    const response = await cdp("Runtime.evaluate", { expression, contextId, awaitPromise: true, returnByValue: true });
    assert.ok(!response.exceptionDetails, response.exceptionDetails?.exception?.description);
    return response.result.value;
  };

  let isolatedContext;
  events.on("Runtime.executionContextCreated", ({ context }) => {
    if (context.name === "Dio Mode fixture") isolatedContext = context.id;
  });
  await cdp("Runtime.enable");
  await cdp("Page.enable");
  for (const { world, js } of manifest.content_scripts) {
    const isolated = world === "ISOLATED";
    // DevTools creates the same window/DOM separation. Only the extension ID is needed to enable the bridge.
    const runtimeId = isolated ? 'globalThis.chrome = { runtime: { id: "fixture" } };\n' : "";
    await cdp("Page.addScriptToEvaluateOnNewDocument", {
      source: runtimeId + js.map((file) => source(path.basename(file))).join("\n"),
      ...(isolated && { worldName: "Dio Mode fixture" }),
    });
  }
  const loaded = once(events, "Page.loadEventFired");
  const navigation = await cdp("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/local/a` });
  assert.equal(navigation.errorText, undefined);
  await loaded;
  assert.ok(isolatedContext, "Dio Mode must have its own script world");
  assert.equal(await evaluate("typeof T3FocusCore"), "undefined");
  const result = await evaluate("verifySwitch()");
  assert.equal(await evaluate('typeof T3FocusTimelineKey', isolatedContext), "undefined");
  assert.equal(await evaluate('Object.keys(document.querySelector(".messages-timeline-scroll")).includes("__reactFiber$fixture")', isolatedContext), false);
  assert.deepEqual(result, {
    sameScroller: true,
    threadIdAttributes: 0,
    whileAStillRenders: 0,
    bCount: 1,
    markedB: ["id:b1"],
    returnedACount: 2,
    markedA: ["id:a1", "id:late-a"],
  });
});

async function verifyReusedTimeline() {
  const scroller = document.querySelector(".messages-timeline-scroll");
  const root = { current: null };
  function timeline(id) {
    const hostRoot = { stateNode: root };
    hostRoot.child = { return: hostRoot, memoizedProps: { displayThreadKey: "local:" + id } };
    return hostRoot;
  }
  const a = timeline("a");
  const b = timeline("b");
  a.child.alternate = b.child;
  b.child.alternate = a.child;
  // React can leave the host node pointing at the old fiber when the other tree commits.
  scroller.__reactFiber$fixture = { return: a.child };
  const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const unread = () => {
    const pill = document.querySelector('[data-t3focus-control="unread-pill"]');
    return pill?.hidden ? 0 : Number(pill?.textContent);
  };
  const markAll = async (id) => {
    document.querySelector('[data-t3focus-control="mark-all-read"]').click();
    await settle();
    return JSON.parse(localStorage.getItem("t3f:read:local/" + id))?.readThrough?.messageKeys || [];
  };
  const route = id => {
    history.pushState(null, "", "/local/" + id);
    document.querySelector("[data-sidebar-row][aria-current]").removeAttribute("aria-current");
    document.querySelector(`[data-sidebar-row="local:${id}"]`).setAttribute("aria-current", "page");
  };
  const render = (tree, reply) => {
    root.current = tree;
    scroller.innerHTML = `<div class="messages-timeline-row-frame"><div data-timeline-root>
      <div data-timeline-row-kind="message" data-message-role="assistant" data-message-id="${reply}">
        <div data-thread-find-text="true">Reply ${reply}</div>
      </div></div></div>`;
    return settle();
  };

  await render(a, "a1");
  if (unread() !== 1) throw new Error("A must begin with one unread reply");
  route("b");
  await render(a, "late-a");
  const whileAStillRenders = unread();
  await routeBackToA();
  route("b");
  await render(b, "b1");
  const bCount = unread();
  const markedB = await markAll("b");
  await routeBackToA();
  return {
    sameScroller: scroller === document.querySelector(".messages-timeline-scroll"),
    threadIdAttributes: document.querySelectorAll("[data-thread-id], [data-t3-thread-id]").length,
    whileAStillRenders,
    bCount,
    markedB,
    returnedACount: unread(),
    markedA: await markAll("a"),
  };

  async function routeBackToA() {
    route("a");
    await render(a, "late-a");
  }
}

function connect(browser, onEvent) {
  let nextId = 0;
  let pending = "";
  const commands = new Map();
  browser.stdio[4].setEncoding("utf8").on("data", (chunk) => {
    pending += chunk;
    let end;
    while ((end = pending.indexOf("\0")) !== -1) {
      const message = JSON.parse(pending.slice(0, end));
      pending = pending.slice(end + 1);
      const command = commands.get(message.id);
      if (command) {
        commands.delete(message.id);
        if (message.error) command.reject(new Error(message.error.message));
        else command.resolve(message.result);
      } else {
        onEvent(message);
      }
    }
  });
  const fail = (error) => {
    for (const { reject } of commands.values()) reject(error);
    commands.clear();
  };
  browser.on("error", fail);
  browser.on("exit", (code) => fail(new Error("Chromium exited: " + code)));
  browser.stdio[3].on("error", fail);
  return (method, params, sessionId) => new Promise((resolve, reject) => {
    const id = ++nextId;
    commands.set(id, { resolve, reject });
    browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0");
  });
}
