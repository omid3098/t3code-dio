(function () {
  "use strict";

  const priority = {
    idle: 0, standby: 1, background: 2, working: 3, goal: 3, preparing: 3,
    connecting: 4, reconnecting: 4, offline: 4, limited: 5, failed: 6, woke: 7, done: 8,
    approval: 9, input: 9, action: 9, request: 9,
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

  function groupStatus(members, visits) {
    let best = "idle";
    for (const member of members) {
      const status = threadStatus(member, visits);
      if (priority[status] > priority[best]) best = status;
    }
    return best;
  }

  const api = { threadStatus, groupStatus };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else globalThis.T3DioSidebarState = api;
})();
