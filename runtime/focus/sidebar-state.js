(function () {
  "use strict";

  const BUCKET_ORDER = [
    "attention", "failed", "limited", "done", "running", "woke", "connection", "standby", "idle",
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
  const LEAF_TO_BUCKET = {
    approval: "attention",
    input: "attention",
    action: "attention",
    request: "attention",
    failed: "failed",
    limited: "limited",
    done: "done",
    working: "running",
    goal: "running",
    preparing: "running",
    background: "running",
    woke: "woke",
    offline: "connection",
    reconnecting: "connection",
    connecting: "connection",
    standby: "standby",
    idle: "idle",
  };

  function threadStatus(thread, visits = {}, wokeAt = thread.wokeAt) {
    const { runtime, latestRun, pendingSubagentRequest, connectionPhase } = thread;
    const tasks = thread.pendingBackgroundTasks ?? [];
    if (thread.hasPendingApprovals || pendingSubagentRequest === "approval") return "approval";
    if (thread.hasPendingUserInput || pendingSubagentRequest === "user_input") {
      const explicit = pendingSubagentRequest === "user_input" || thread.source?.pendingRuntimeRequest?.kind === "user_input";
      return !explicit && tasks.some(task => task.needsUserAction) ? "action" : "input";
    }
    if (thread.pendingGuestMessageCount > 0) return "request";

    const status = runtime?.status;
    const active = ["queued", "preparing", "starting", "running", "waiting"].includes(status);
    if (active || status === "idle") {
      if (["connecting", "reconnecting"].includes(connectionPhase)) return connectionPhase;
      if (["offline", "available", "error", "unsupported"].includes(connectionPhase)) return "offline";
    }
    if (status === "idle" || (status === "running" && thread.blockedOnThreadWait)) {
      return thread.blockedOnThreadWait || thread.runningSubagentCount > 0 || tasks.some(task => !task.needsUserAction)
        ? "background" : "standby";
    }
    if (status === "preparing") return "preparing";
    if (active || thread.remoteWorking) return thread.goal?.status === "active" ? "goal" : "working";

    // An explicit null from T3 clears the visit. Only an omitted field falls back to local state.
    const rawVisited = thread.lastVisitedAt === undefined
      ? visits[thread.environmentId + ":" + thread.id] : thread.lastVisitedAt;
    const visited = rawVisited ? Date.parse(rawVisited) : NaN;
    if (status === "failed") {
      if (runtime.lastErrorClass === "usage_limit") return "limited";
      if (latestRun?.status !== "failed" ||
          !(Date.parse(latestRun.completedAt ?? latestRun.startedAt ?? latestRun.requestedAt) <= visited)) return "failed";
    }
    if (thread.settledOverride === "settled") return "idle";
    const wake = Date.parse(wokeAt ?? thread.snoozedUntil);
    if (wake <= Date.now() && (Number.isNaN(visited) || wake > visited)) return "woke";
    const completed = Date.parse(latestRun?.completedAt);
    if (rawVisited && !Number.isNaN(completed) && (Number.isNaN(visited) || completed > visited) && !thread.source?.latestRunQuiet &&
        !["cancelled", "interrupted", "failed", "rolled_back"].includes(latestRun.status)) return "done";
    return "idle";
  }

  function summarizeGroup(members, visits = {}) {
    if (!Array.isArray(members) || members.length === 0) {
      return { total: 0, status: "idle", counts: {}, leaves: {} };
    }
    const rawBuckets = Object.create(null);
    const rawLeaves = Object.create(null);
    for (const member of members) {
      const leaf = threadStatus(member, visits);
      const bucket = LEAF_TO_BUCKET[leaf] ?? "idle";
      rawLeaves[leaf] = (rawLeaves[leaf] ?? 0) + 1;
      rawBuckets[bucket] = (rawBuckets[bucket] ?? 0) + 1;
    }
    const counts = {};
    for (const bucket of BUCKET_ORDER) {
      if (rawBuckets[bucket]) counts[bucket] = rawBuckets[bucket];
    }
    const leaves = {};
    for (const leaf of LEAF_ORDER) {
      if (rawLeaves[leaf]) leaves[leaf] = rawLeaves[leaf];
    }
    const status = Object.keys(counts)[0] ?? "idle";
    return { total: members.length, status, counts, leaves };
  }

  function groupStatus(members, visits) {
    return Object.keys(summarizeGroup(members, visits).leaves)[0] ?? "idle";
  }

  const api = { threadStatus, groupStatus, summarizeGroup };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else globalThis.T3DioSidebarState = api;
})();
