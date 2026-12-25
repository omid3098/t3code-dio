const test = require("node:test");
const assert = require("node:assert/strict");
const { threadStatus, groupStatus, summarizeGroup } = require("../../runtime/focus/sidebar-state.js");

const running = { runtime: { status: "running" } };
const standby = { runtime: { status: "idle" } };
const before = "2026-01-03T08:30:00Z";
const after = "2026-01-03T09:30:00Z";
const done = {
  environmentId: "local", id: "patch", lastVisitedAt: before,
  latestRun: { status: "completed", completedAt: after },
};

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
  approval: "attention", input: "attention", action: "attention", request: "attention",
  failed: "failed",
  limited: "limited",
  done: "done",
  working: "running", goal: "running", preparing: "running", background: "running",
  woke: "woke",
  offline: "connection", reconnecting: "connection", connecting: "connection",
  standby: "standby",
  idle: "idle",
};
const LEAF_FIXTURES = {
  approval: { ...running, hasPendingApprovals: true },
  input: { pendingSubagentRequest: "user_input" },
  action: { hasPendingUserInput: true, pendingBackgroundTasks: [{ needsUserAction: true }] },
  request: { pendingGuestMessageCount: 1 },
  failed: { runtime: { status: "failed" } },
  limited: { runtime: { status: "failed", lastErrorClass: "usage_limit" } },
  done,
  working: running,
  goal: { ...running, goal: { status: "active" } },
  preparing: { runtime: { status: "preparing" } },
  background: { ...standby, runningSubagentCount: 1 },
  woke: { wokeAt: after },
  offline: { ...running, connectionPhase: "offline" },
  reconnecting: { ...standby, connectionPhase: "reconnecting" },
  connecting: { ...running, connectionPhase: "connecting" },
  standby,
  idle: {},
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
    {}, standby, { ...running, connectionPhase: "offline" }, { wokeAt: after },
    { ...standby, runningSubagentCount: 1 }, running, done,
    { runtime: { status: "failed", lastErrorClass: "usage_limit" } },
    { runtime: { status: "failed" } },
    { hasPendingUserInput: true, pendingBackgroundTasks: [{ needsUserAction: true }] },
  ];
  for (const status of ["action", "failed", "limited", "done", "working", "background", "woke", "offline", "standby", "idle"]) {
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

test("summarizeGroup exhaustively maps all 17 leaves to the 9 canonical buckets", () => {
  assert.equal(LEAF_ORDER.length, 17);
  assert.equal(BUCKET_ORDER.length, 9);
  for (const leaf of LEAF_ORDER) {
    const fixture = LEAF_FIXTURES[leaf];
    const bucket = LEAF_TO_BUCKET[leaf];
    assert.equal(threadStatus(fixture), leaf);
    assert.deepEqual(summarizeGroup([fixture]), {
      total: 1,
      status: bucket,
      counts: { [bucket]: 1 },
      leaves: { [leaf]: 1 },
    });
  }

  const allReversed = [...LEAF_ORDER].reverse().map(leaf => LEAF_FIXTURES[leaf]);
  const summary = summarizeGroup(allReversed);
  assert.equal(summary.total, 17);
  assert.equal(summary.status, "attention");
  assert.deepEqual(Object.keys(summary.counts), BUCKET_ORDER);
  assert.deepEqual(Object.keys(summary.leaves), LEAF_ORDER);
  assert.deepEqual(summary.counts, {
    attention: 4, failed: 1, limited: 1, done: 1, running: 4, woke: 1, connection: 3, standby: 1, idle: 1,
  });
  assert.deepEqual(summary.leaves, Object.fromEntries(LEAF_ORDER.map(leaf => [leaf, 1])));
});

test("summarizeGroup omits zero counts, preserves canonical key order, and matches schema", () => {
  const members = [
    LEAF_FIXTURES.idle, LEAF_FIXTURES.working, LEAF_FIXTURES.background, LEAF_FIXTURES.done,
    LEAF_FIXTURES.working, LEAF_FIXTURES.approval, LEAF_FIXTURES.idle, LEAF_FIXTURES.working,
    LEAF_FIXTURES.done,
  ];
  const summary = summarizeGroup(members);
  assert.deepEqual(Object.keys(summary), ["total", "status", "counts", "leaves"]);
  assert.deepEqual(Object.keys(summary.counts), ["attention", "done", "running", "idle"]);
  assert.deepEqual(Object.keys(summary.leaves), ["approval", "done", "working", "background", "idle"]);
  assert.deepEqual(summary, {
    total: 9,
    status: "attention",
    counts: { attention: 1, done: 2, running: 4, idle: 2 },
    leaves: { approval: 1, done: 2, working: 3, background: 1, idle: 2 },
  });
  assert.equal(
    JSON.stringify(summary),
    '{"total":9,"status":"attention","counts":{"attention":1,"done":2,"running":4,"idle":2},"leaves":{"approval":1,"done":2,"working":3,"background":1,"idle":2}}',
  );
});

test("summarizeGroup is strictly order-invariant across multi-bucket and same-bucket permutations", () => {
  const cases = [
    ["attention ties", ["approval", "input", "action", "request"]],
    ["running ties", ["working", "goal", "preparing", "background"]],
    ["connection ties", ["offline", "reconnecting", "connecting"]],
    ["multi-bucket mix", ["approval", "failed", "limited", "done", "working", "background", "woke", "offline", "standby", "idle"]],
  ];
  for (const [label, expectedLeaves] of cases) {
    const canonical = expectedLeaves.map(leaf => LEAF_FIXTURES[leaf]);
    const baseline = JSON.stringify(summarizeGroup(canonical));
    const permutations = [
      [...canonical].reverse(),
      [...canonical.slice(1), canonical[0]],
      [...canonical.slice(2), ...canonical.slice(0, 2)],
      canonical.filter((_, i) => i % 2 === 1).concat(canonical.filter((_, i) => i % 2 === 0)),
    ];
    for (const perm of permutations) {
      const result = summarizeGroup(perm);
      assert.equal(JSON.stringify(result), baseline, label);
      assert.deepEqual(Object.keys(result.leaves), expectedLeaves, label);
      assert.equal(groupStatus(perm), expectedLeaves[0], label);
    }
  }
});

test("summarizeGroup handles empty, invalid, and all-idle groups", () => {
  const empty = { total: 0, status: "idle", counts: {}, leaves: {} };
  assert.deepEqual(summarizeGroup([]), empty);
  assert.deepEqual(summarizeGroup(null), empty);
  assert.deepEqual(summarizeGroup(undefined), empty);
  assert.equal(groupStatus([]), "idle");

  assert.deepEqual(summarizeGroup([{}, {}, {}]), {
    total: 3, status: "idle", counts: { idle: 3 }, leaves: { idle: 3 },
  });

  const complete = { ...done, lastVisitedAt: undefined, latestRun: { status: "completed", completedAt: "2026-03-10" } };
  assert.deepEqual(summarizeGroup([complete, {}], { "local:patch": "2026-03-11" }), {
    total: 2, status: "idle", counts: { idle: 2 }, leaves: { idle: 2 },
  });
});

test("summarizeGroup aggregates pure-background and mixed running members with exact leaves", () => {
  const bg = LEAF_FIXTURES.background;
  const work = LEAF_FIXTURES.working;

  const pureBg = summarizeGroup([bg, bg]);
  assert.deepEqual(pureBg, {
    total: 2, status: "running", counts: { running: 2 }, leaves: { background: 2 },
  });
  assert.equal(groupStatus([bg, bg]), "background");

  const pureBgWithIdle = summarizeGroup([{}, bg, bg]);
  assert.deepEqual(pureBgWithIdle, {
    total: 3, status: "running", counts: { running: 2, idle: 1 }, leaves: { background: 2, idle: 1 },
  });

  const mixed = summarizeGroup([bg, work]);
  assert.deepEqual(mixed, {
    total: 2, status: "running", counts: { running: 2 }, leaves: { working: 1, background: 1 },
  });
  assert.deepEqual(Object.keys(mixed.leaves), ["working", "background"]);
  assert.equal(JSON.stringify(mixed), JSON.stringify(summarizeGroup([work, bg])));
  assert.equal(groupStatus([bg, work]), "working");
});

test("summarizeGroup preserves standby counts when mixed and promotes standby only when salient buckets are empty", () => {
  assert.deepEqual(summarizeGroup([standby, standby]), {
    total: 2, status: "standby", counts: { standby: 2 }, leaves: { standby: 2 },
  });
  assert.deepEqual(summarizeGroup([{}, standby, {}]), {
    total: 3, status: "standby", counts: { standby: 1, idle: 2 }, leaves: { standby: 1, idle: 2 },
  });

  const salientLeaves = LEAF_ORDER.filter(leaf => leaf !== "standby" && leaf !== "idle");
  for (const leaf of salientLeaves) {
    const bucket = LEAF_TO_BUCKET[leaf];
    const summary = summarizeGroup([standby, LEAF_FIXTURES[leaf], {}]);
    assert.equal(summary.status, bucket, leaf);
    assert.equal(summary.counts.standby, 1, leaf);
    assert.equal(summary.leaves.standby, 1, leaf);
    assert.deepEqual(Object.keys(summary.counts), [bucket, "standby", "idle"], leaf);
  }
});

test("groupStatus always agrees with summarizeGroup status across all leaf pairs and visits", () => {
  assert.equal(LEAF_TO_BUCKET[groupStatus([])], summarizeGroup([]).status);
  for (const a of LEAF_ORDER) {
    for (const b of LEAF_ORDER) {
      const pair = [LEAF_FIXTURES[a], LEAF_FIXTURES[b]];
      const reversed = [LEAF_FIXTURES[b], LEAF_FIXTURES[a]];
      const summary = summarizeGroup(pair);
      assert.equal(LEAF_TO_BUCKET[groupStatus(pair)], summary.status, `${a}+${b}`);
      assert.equal(JSON.stringify(summary), JSON.stringify(summarizeGroup(reversed)), `${a}+${b}`);
    }
  }

  const visits = { "local:patch": "2026-03-11" };
  const visitedDone = { ...done, lastVisitedAt: undefined, latestRun: { status: "completed", completedAt: "2026-03-10" } };
  const visitedFailed = { ...visitedDone, runtime: { status: "failed" }, latestRun: { status: "failed", startedAt: "2026-03-10" } };
  const unvisitedDone = { ...done, lastVisitedAt: "2026-03-09", latestRun: { status: "completed", completedAt: "2026-03-10" } };
  for (const members of [
    [visitedDone, LEAF_FIXTURES.working],
    [visitedFailed, LEAF_FIXTURES.limited],
    [visitedFailed, unvisitedDone, LEAF_FIXTURES.background],
    [visitedDone, standby],
  ]) {
    const summary = summarizeGroup(members, visits);
    assert.equal(LEAF_TO_BUCKET[groupStatus(members, visits)], summary.status);
    assert.equal(JSON.stringify(summary), JSON.stringify(summarizeGroup([...members].reverse(), visits)));
  }
});
