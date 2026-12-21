const test = require("node:test");
const assert = require("node:assert/strict");
const { threadStatus, groupStatus } = require("../../runtime/focus/sidebar-state.js");

const running = { runtime: { status: "running" } };
const standby = { runtime: { status: "idle" } };
const before = "2026-01-03T08:30:00Z";
const after = "2026-01-03T09:30:00Z";
const done = {
  environmentId: "local", id: "patch", lastVisitedAt: before,
  latestRun: { status: "completed", completedAt: after },
};

test("distinguish attention, activity, background evidence and connection state", () => {
  for (const [thread, status] of [
    [{ ...running, hasPendingApprovals: true }, "approval"],
    [{ pendingSubagentRequest: "user_input" }, "input"],
    [{ pendingSubagentRequest: "approval" }, "approval"],
    [{ pendingGuestMessageCount: 1 }, "request"],
    [{ ...running, goal: { status: "active" } }, "goal"],
    [{ runtime: { status: "preparing" } }, "preparing"],
    [{ remoteWorking: true }, "working"],
    [{ ...running, blockedOnThreadWait: true }, "background"],
    [{ ...standby, runningSubagentCount: 2 }, "background"],
    [{ ...standby, pendingBackgroundTasks: [{ kind: "command" }] }, "background"],
    [standby, "standby"],
    [{ ...running, connectionPhase: "offline" }, "offline"],
    [{ ...standby, connectionPhase: "reconnecting" }, "reconnecting"],
  ]) assert.equal(threadStatus(thread), status);

  const action = { ...standby, hasPendingUserInput: true, pendingBackgroundTasks: [{ needsUserAction: true }] };
  assert.equal(threadStatus(action), "action");
  assert.equal(threadStatus({ ...action, source: { pendingRuntimeRequest: { kind: "user_input" } } }), "input");
});

test("groups take the most urgent member independent of order", () => {
  const members = [
    {}, standby, { ...standby, runningSubagentCount: 1 }, running,
    { runtime: { status: "failed", lastErrorClass: "usage_limit" } },
    { runtime: { status: "failed" } }, { wokeAt: after }, done,
    { hasPendingUserInput: true, pendingBackgroundTasks: [{ needsUserAction: true }] },
  ];
  for (const status of ["action", "done", "woke", "failed", "limited", "working", "background", "standby", "idle"]) {
    assert.equal(groupStatus(members), status);
    assert.equal(groupStatus([...members].reverse()), status);
    members.pop();
  }
  assert.equal(groupStatus([{ ...done, lastVisitedAt: after }], { "local:patch": before }), "idle");
  for (const override of [{ lastVisitedAt: null }, { source: { latestRunQuiet: true } },
    { settledOverride: "settled" }, { latestRun: { ...done.latestRun, status: "cancelled" } }]) {
    assert.equal(groupStatus([{ ...done, ...override }]), "idle");
  }
  assert.equal(threadStatus({ ...done, latestRun: { status: "failed", completedAt: after },
    runtime: { status: "failed" }, lastVisitedAt: after }), "idle");
});

test("collapsed groups use a local visit only when the server omitted it", () => {
  const complete = { ...done, lastVisitedAt: "2026-03-09", latestRun: { status: "completed", completedAt: "2026-03-10" } };
  const local = { "local:patch": "2026-03-11" };
  assert.equal(groupStatus([running, complete], local), "done");
  assert.equal(groupStatus([running, { ...complete, lastVisitedAt: undefined }], local), "working");
  assert.equal(groupStatus([{ ...complete, lastVisitedAt: null }], { "local:patch": before }), "idle");
  assert.equal(groupStatus([{ ...complete, lastVisitedAt: "invalid" }], local), "done");
  assert.equal(groupStatus([{ ...complete, lastVisitedAt: "invalid", latestRun: { completedAt: "invalid" } }]), "idle");

  const failed = { ...complete, runtime: { status: "failed" }, latestRun: { status: "failed", startedAt: "2026-03-10" } };
  const woke = { ...complete, wokeAt: "2026-03-10" };
  for (const [member, status] of [[failed, "failed"], [woke, "woke"]]) {
    assert.equal(groupStatus([member], local), status);
    assert.equal(groupStatus([{ ...member, lastVisitedAt: null }], local), status);
    assert.equal(groupStatus([{ ...member, lastVisitedAt: undefined }], local), "idle");
  }
});
