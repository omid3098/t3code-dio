(function () {
  "use strict";

  const ROW = 'li[data-thread-item] div[data-sidebar-row]:is([data-testid="sidebar-row-card"],[data-testid="sidebar-row-outline"],[data-testid="sidebar-row-folder"],[data-testid="sidebar-row-slim"])';
  const GROUP = 'button[data-sidebar-row^="group:"][aria-expanded]';
  const TARGET = ROW + "," + GROUP;
  const MARK = "[data-t3dio-status]";
  const INDICATOR = "[data-t3dio-indicator]";
  const STATUS_SLOT = "span.relative.shrink-0 > span.tabular-nums";
  const BUCKET_ORDER = [
    "attention", "failed", "limited", "done", "running", "woke", "connection", "standby", "idle",
  ];
  const SALIENT_BUCKETS = [
    "attention", "failed", "limited", "done", "running", "woke", "connection",
  ];
  const LEAF_ORDER = [
    "approval", "input", "action", "request",
    "failed",
    "limited",
    "done",
    "working", "goal", "preparing", "background",
    "woke",
    "offline", "reconnecting", "connecting",
    "standby",
    "idle",
  ];
  const BUCKET_SET = new Set(BUCKET_ORDER);
  const LEAF_SET = new Set(LEAF_ORDER);
  const attention = ["approval", "input", "action", "request"];
  const running = ["working", "preparing", "goal"];
  const labels = {
    approval: "Approval", input: "Input", action: "Needs you", request: "Request",
    done: "Done", woke: "Woke", failed: "Failed", limited: "Limited",
    working: "Working", preparing: "Setting up", goal: "Goal",
    background: "Background", standby: "Standby",
    connecting: "Connecting", reconnecting: "Reconnecting", offline: "Offline",
  };
  const names = new Map(Object.entries(labels).map(([key, label]) => [label, key]));
  names.set("Waiting", "standby");
  const rowLabels = new WeakMap();
  const groupKeys = new WeakMap();

  const icons = {
    attention: "M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2M8 5v3.5M8 11v.1",
    done: "M3 8l3.3 3.3L13 4.7",
    woke: "M8 3a5.5 5.5 0 1 0 0 11A5.5 5.5 0 0 0 8 3M8 5.5v3l2 1.2M2 4l2-2m8 0 2 2",
    failed: "M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2M6 6l4 4m0-4-4 4",
    limited: "M2.5 12a6 6 0 1 1 11 0M8 9l3-3M8 9v.1",
    running: "M8 2a6 6 0 1 1-6 6",
    background: "M1.5 5 8 2l6.5 3L8 8zM2 8l6 3 6-3M2 11l6 3 6-3",
    standby: "M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2M6.5 6v4m3-4v4",
    connection: "M2 5q6-5 12 0M4 8q4-3 8 0M6 11q2-1.6 4 0M8 13.5v.1",
  };

  function element(tag) {
    const node = tag === "span" ? document.createElement(tag)
      : document.createElementNS("http://www.w3.org/2000/svg", tag);
    node.setAttribute("data-t3dio-ui", "true");
    node.setAttribute("data-t3focus-ui", "true");
    node.setAttribute("data-thread-find-ignore", "true");
    return node;
  }

  function iconSvg(kind) {
    const svg = element("svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    const path = element("path");
    path.setAttribute("d", icons[kind] ?? icons.connection);
    svg.append(path);
    return svg;
  }

  function indicator(status, kind) {
    const chip = element("span");
    chip.dataset.t3dioIndicator = kind;
    chip.dir = "ltr";
    chip.title = labels[status];
    chip.setAttribute("role", "img");
    chip.setAttribute("aria-label", labels[status]);
    const label = element("span");
    label.textContent = kind === "attention" ? "Needs you" : labels[status];
    chip.append(iconSvg(kind), label);
    return chip;
  }

  function groupPill(kind, slotNum, text, { solo = false, withPlus = false } = {}) {
    const pill = element("span");
    pill.dataset.t3dioPill = kind;
    pill.dataset.t3dioSlot = slotNum;
    pill.setAttribute("aria-hidden", "true");
    const value = element("span");
    value.className = solo ? "t3dio-pill-label" : "t3dio-pill-count";
    value.textContent = text;
    pill.append(iconSvg(kind), value);
    if (withPlus) {
      const plus = element("span");
      plus.className = "t3dio-pill-plus";
      plus.textContent = "+";
      pill.append(plus);
    }
    return pill;
  }

  function overflowPill(kind, count) {
    const pill = element("span");
    pill.dataset.t3dioPill = "overflow";
    pill.dataset.t3dioOverflow = kind;
    pill.setAttribute("aria-hidden", "true");
    pill.textContent = "+" + count;
    return pill;
  }

  function sanitizeCounts(raw, order, allow) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    for (const key of Object.keys(raw)) {
      if (!allow.has(key)) return null;
      const value = raw[key];
      if (!Number.isSafeInteger(value) || value <= 0) return null;
    }
    const clean = {};
    for (const key of order) {
      if (Object.hasOwn(raw, key)) clean[key] = raw[key];
    }
    return clean;
  }

  function leafBucket(leaf) {
    if (attention.includes(leaf)) return "attention";
    if (running.includes(leaf) || leaf === "background") return "running";
    if (leaf === "offline" || leaf === "reconnecting" || leaf === "connecting") return "connection";
    return leaf;
  }

  function sanitizeGroupSummary(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    if (!Number.isSafeInteger(raw.total) || raw.total < 0) return null;
    if (typeof raw.status !== "string" || !BUCKET_SET.has(raw.status)) return null;
    const counts = sanitizeCounts(raw.counts, BUCKET_ORDER, BUCKET_SET);
    const leaves = sanitizeCounts(raw.leaves, LEAF_ORDER, LEAF_SET);
    if (!counts || !leaves) return null;
    const derived = {};
    let totalFromLeaves = 0;
    for (const [leaf, n] of Object.entries(leaves)) {
      const bucket = leafBucket(leaf);
      derived[bucket] = (derived[bucket] ?? 0) + n;
      totalFromLeaves += n;
    }
    if (totalFromLeaves !== raw.total) return null;
    const countKeys = Object.keys(counts);
    if (countKeys.length !== Object.keys(derived).length) return null;
    for (const key of countKeys) {
      if (counts[key] !== derived[key]) return null;
    }
    if ((countKeys[0] ?? "idle") !== raw.status) return null;
    return { total: raw.total, status: raw.status, counts, leaves };
  }

  function readGroupSummary(row) {
    let raw;
    if (typeof globalThis.T3DioSidebarGroupSummary === "function") {
      raw = globalThis.T3DioSidebarGroupSummary(row);
    } else {
      const receive = event => { raw = event.detail; };
      row.addEventListener("t3dio:sidebar-group", receive);
      row.dispatchEvent(new CustomEvent("t3dio:request-sidebar-group"));
      row.removeEventListener("t3dio:sidebar-group", receive);
      if (typeof raw === "string") {
        try { raw = JSON.parse(raw); } catch { return null; }
      }
    }
    return sanitizeGroupSummary(raw);
  }

  function readStatus(row) {
    if (globalThis.T3DioSidebarStatus) return globalThis.T3DioSidebarStatus(row);
    let status;
    const receive = event => { status = event.detail; };
    row.addEventListener("t3dio:sidebar-status", receive);
    row.dispatchEvent(new CustomEvent("t3dio:request-sidebar-status"));
    row.removeEventListener("t3dio:sidebar-status", receive);
    return status;
  }

  function originalLabel(row) {
    const saved = rowLabels.get(row);
    return saved && row.ariaLabel === saved.replacement ? saved.original : row.ariaLabel;
  }

  function rowTitle(row) {
    const titleSpan = row.querySelector("span.text-start");
    return (titleSpan?.firstChild?.textContent || titleSpan?.textContent)?.trim();
  }

  function accessibleStatus(row) {
    const title = rowTitle(row);
    const aria = originalLabel(row);
    if (title && aria?.startsWith(title + ", ")) return aria.slice(title.length + 2).split(", ")[0];
  }

  // T3's role=button has an explicit accessible name, which takes precedence
  // over the chip. Change only the status field and never undo a new React label.
  function syncLabel(row, status) {
    const original = originalLabel(row);
    let replacement = original;
    if (status === "standby" || status === "background") {
      const title = rowTitle(row);
      const prefix = title + ", ";
      if (title && original?.startsWith(prefix)) {
        replacement = prefix + original.slice(prefix.length).replace(/^Waiting(?=, |$)/, labels[status]);
      }
    }
    if (replacement !== original) rowLabels.set(row, { original, replacement });
    else rowLabels.delete(row);
    if (row.ariaLabel !== replacement) row.ariaLabel = replacement;
  }

  function nativeStatus(row, slot) {
    const text = slot.querySelector(".sr-only")?.textContent ?? slot.textContent;
    const label = text.trim().replace(/\s*\d.*$/, "");
    if (names.has(label)) return names.get(label);
    // Outline rows only show an icon. T3 includes its name after the full title.
    return names.get(accessibleStatus(row));
  }

  function timeSlot(row) {
    const right = row.querySelector(STATUS_SLOT);
    if (right && (right.textContent.trim() || right.querySelector("svg"))) return right;
    // Custom layouts can leave an empty slot beside the actions and move time to another line.
    return row.querySelector(`span.tabular-nums.truncate:not(${STATUS_SLOT}, [data-t3dio-ui] *)`) ?? right;
  }

  function clear(row) {
    syncLabel(row);
    groupKeys.delete(row);
    if (row.hasAttribute("data-t3dio-status")) row.removeAttribute("data-t3dio-status");
    row.querySelector(INDICATOR)?.remove();
  }

  function refreshGroup(row, slot, summary) {
    if (summary.total === 0 || summary.status === "idle") return clear(row);
    const salient = SALIENT_BUCKETS.filter(bucket => summary.counts[bucket] > 0);
    if (!salient.length && !summary.counts.standby) return clear(row);

    const pureBackground = salient.length === 1 && salient[0] === "running" &&
      summary.leaves.background === summary.counts.running;
    const expectedStatus = !salient.length ? "standby" : pureBackground ? "background" : salient[0];
    const summaryKey = JSON.stringify(summary);
    const existing = row.querySelector(INDICATOR);
    if (existing?.dataset.t3dioIndicator === "group" &&
        existing.nextElementSibling === slot &&
        row.dataset.t3dioStatus === expectedStatus &&
        groupKeys.get(row) === summaryKey) return;

    const solo = summary.total === 1 && salient.length <= 1;
    const bucketsAttr = salient.length <= 1 ? "1" : salient.length === 2 ? "2" : salient.length === 3 ? "3" : "4+";
    const parts = [];
    for (const leaf of LEAF_ORDER) {
      const count = summary.leaves[leaf];
      if (count) parts.push(count + " " + (leaf === "idle" ? "Idle" : labels[leaf]));
    }
    const totalText = summary.total + (summary.total === 1 ? " thread" : " threads");

    const wrapper = element("span");
    wrapper.dataset.t3dioIndicator = "group";
    wrapper.dataset.t3dioBuckets = bucketsAttr;
    wrapper.dataset.t3dioTotal = solo ? "1" : "many";
    wrapper.dir = "ltr";
    wrapper.title = parts.join(" \u00b7 ") + " (" + totalText + ")";

    if (solo) {
      const onlyLeaf = LEAF_ORDER.find(leaf => leaf !== "idle" && summary.leaves[leaf] > 0);
      const soloText = salient[0] === "attention" ? "Needs you" : (labels[onlyLeaf] ?? labels[expectedStatus] ?? "");
      wrapper.append(groupPill(expectedStatus, "1", soloText, { solo: true }));
    } else if (salient.length <= 1) {
      const bucket = salient[0] ?? "standby";
      wrapper.append(groupPill(expectedStatus, "1", String(summary.counts[bucket])));
    } else if (salient.length === 2) {
      const [b1, b2] = salient;
      wrapper.append(
        groupPill(b1, "1", String(summary.counts[b1]), { withPlus: true }),
        groupPill(b2, "2", String(summary.counts[b2])),
      );
    } else if (salient.length === 3) {
      const [b1, b2, b3] = salient;
      const c2 = summary.counts[b2];
      const c3 = summary.counts[b3];
      wrapper.append(
        groupPill(b1, "1", String(summary.counts[b1]), { withPlus: true }),
        groupPill(b2, "2", String(c2)),
        groupPill(b3, "3", String(c3)),
        overflowPill("after-1", c2 + c3),
      );
    } else {
      const [b1, b2] = salient;
      let remAfter2 = 0;
      for (let i = 2; i < salient.length; i++) remAfter2 += summary.counts[salient[i]];
      const remAfter1 = summary.counts[b2] + remAfter2;
      wrapper.append(
        groupPill(b1, "1", String(summary.counts[b1]), { withPlus: true }),
        groupPill(b2, "2", String(summary.counts[b2])),
        overflowPill("after-2", remAfter2),
        overflowPill("after-1", remAfter1),
      );
    }

    const srOnly = element("span");
    srOnly.className = "t3dio-sr-only";
    srOnly.textContent = parts.join(", ") + ", " + totalText;
    wrapper.append(srOnly);

    existing?.remove();
    if (row.dataset.t3dioStatus !== expectedStatus) row.dataset.t3dioStatus = expectedStatus;
    slot.before(wrapper);
    groupKeys.set(row, summaryKey);
  }

  function refresh(row) {
    const group = row.matches(GROUP);
    if (row.closest('[data-sidebar-section="snoozed"],[data-sidebar-section="settled"]') ||
        (group && /^group:(?:snoozed|settled):/.test(row.dataset.sidebarRow))) return clear(row);
    if (!row.matches(TARGET) || (group && row.ariaExpanded !== "false")) return clear(row);
    const slot = group ? row.querySelector(":scope > span.tabular-nums:last-child") : timeSlot(row);
    if (!slot) return clear(row);

    if (group) {
      const summary = readGroupSummary(row);
      if (summary) return refreshGroup(row, slot, summary);
      groupKeys.delete(row);
    }

    let status = "idle";
    if (!group && !slot.querySelector("svg")) {
      // T3 clears the live status before it persists a visit. Never resurrect it from storage.
      if (slot.textContent.trim() === "Pending" || accessibleStatus(row) === "Pending") return clear(row);
    } else {
      const native = nativeStatus(row, slot);
      // Group counts and "Waiting" are lossy projections and need the underlying state.
      status = (!group && native && native !== "standby") ? native : readStatus(row) ?? native;
      if (!group && native === "standby" && status !== "background") status = "standby";
      if (status === "standby" && row.querySelector('[role="img"][aria-label*="subagent" i]')) status = "background";
      if (!Object.hasOwn(labels, status)) return clear(row);
    }

    const kind = attention.includes(status) ? "attention" : running.includes(status) ? "running" : status;
    if (!group) syncLabel(row, status);
    let chip = row.querySelector(INDICATOR);
    if (row.dataset.t3dioStatus !== kind) row.dataset.t3dioStatus = kind;
    if (chip && (chip.dataset.t3dioIndicator === "group" || chip.title !== labels[status])) {
      chip.remove();
      chip = null;
    }
    if (status === "idle") return;
    if (!chip) chip = indicator(status, kind);
    if (chip.nextElementSibling !== slot) slot.before(chip);
    const elapsed = kind === "running" || status === "background" || status === "standby"
      ? slot.querySelector('span[aria-hidden="true"]')?.textContent : null;
    const clock = chip.querySelector(".t3dio-elapsed");
    if (elapsed) {
      const time = clock ?? element("span");
      if (!clock) {
        time.className = "t3dio-elapsed";
        chip.append(time);
      }
      if (time.textContent !== elapsed) time.textContent = elapsed;
    } else clock?.remove();
  }

  const dirty = new Set();
  let observer, frame, timer;
  function schedule(row) {
    dirty.add(row);
    frame ??= requestAnimationFrame(() => {
      frame = null;
      for (const row of dirty) if (row.isConnected) refresh(row);
      dirty.clear();
    });
  }

  function isDioUiOnly(record) {
    if (record.type !== "childList") return false;
    if (!record.addedNodes.length && !record.removedNodes.length) return false;
    for (const node of record.addedNodes) {
      if (node.nodeType !== 1 || !node.hasAttribute("data-t3dio-ui")) return false;
    }
    for (const node of record.removedNodes) {
      if (node.nodeType !== 1 || !node.hasAttribute("data-t3dio-ui")) return false;
    }
    return true;
  }

  function observe(records) {
    for (const record of records) {
      if (isDioUiOnly(record)) continue;
      const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
      if (!target || target.closest("[data-t3dio-ui]")) continue;
      const row = target.closest(TARGET + "," + MARK);
      if (row) schedule(row);
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1 || node.hasAttribute("data-t3dio-ui")) continue;
        if (node.matches(TARGET)) schedule(node);
        node.querySelectorAll(TARGET).forEach(schedule);
      }
    }
  }

  function setEnabled(enabled) {
    if (!!observer === enabled) return;
    if (!enabled) {
      observer.disconnect();
      observer = null;
      clearInterval(timer);
      cancelAnimationFrame(frame);
      frame = null;
      dirty.clear();
      document.querySelectorAll(MARK).forEach(clear);
      document.querySelectorAll(GROUP).forEach(row => groupKeys.delete(row));
      return;
    }
    document.querySelectorAll(TARGET).forEach(refresh);
    observer = new MutationObserver(observe);
    // MV3 document_start can run before the root element exists.
    observer.observe(document, {
      subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ["data-sidebar-row", "data-testid", "aria-expanded", "aria-label", "aria-current"],
    });
    // A group member or a waiting thread can change without a native DOM mutation.
    timer = setInterval(() => {
      if (!document.hidden) document.querySelectorAll(GROUP + '[aria-expanded="false"]:not([data-sidebar-row^="group:snoozed:"],[data-sidebar-row^="group:settled:"]),[data-t3dio-status="standby"],[data-t3dio-status="background"]').forEach(schedule);
    }, 1500);
  }

  globalThis.T3DioSidebar = { setEnabled };
})();
