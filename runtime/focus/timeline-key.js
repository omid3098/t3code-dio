(function () {
  "use strict";

  function committedProps(node, matches) {
    const fiberProperty = Object.keys(node).find((key) => key.startsWith("__reactFiber$"));
    if (!fiberProperty) return null;
    let fiber = node[fiberProperty];
    while (fiber && !matches(fiber.memoizedProps)) {
      fiber = fiber.return;
    }
    if (!fiber) return null;

    // React can keep the DOM node pointing at an older fiber. Follow the committed tree.
    const path = [];
    while (fiber.return) {
      path.push(fiber);
      fiber = fiber.return;
    }
    let current = fiber.stateNode?.current;
    while (current && path.length) {
      const expected = path.pop();
      current = current.child;
      while (current && current !== expected && current !== expected.alternate) current = current.sibling;
    }
    return current?.memoizedProps ?? null;
  }

  function getRenderedTimelineKey(scroller) {
    const props = committedProps(scroller, props => typeof props?.displayThreadKey === "string");
    return props?.displayThreadKey ?? null;
  }

  // Share one visit snapshot across all the rows in a synchronous refresh.
  let visits;
  function localVisits() {
    if (visits) return visits;
    queueMicrotask(() => { visits = null; });
    try {
      let raw = localStorage.getItem("t3code:ui-state:v1");
      if (!raw) {
        const key = Object.keys(localStorage).filter(key => /^t3code:renderer-state:v\d+$/.test(key))
          .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))[0];
        if (key) raw = localStorage.getItem(key);
      }
      visits = JSON.parse(raw)?.threadLastVisitedAtById ?? {};
    } catch {
      visits = {};
    }
    return visits;
  }

  function getSidebarStatus(row) {
    const state = globalThis.T3DioSidebarState;
    if (!state) return null;
    if (row.matches('button[data-sidebar-row^="group:"][aria-expanded="false"]')) {
      const { outline } = committedProps(row, props => Array.isArray(props?.outline?.members)) ?? {};
      return outline?.members?.length ? state.groupStatus(outline.members, localVisits()) : null;
    }
    if (!row.matches('div[data-sidebar-row][data-testid^="sidebar-row-"]')) return null;
    const props = committedProps(row, props => props?.thread && props.variant);
    if (!props?.thread) return null;
    return state.threadStatus(props.thread, localVisits(), props.wokeAt);
  }

  function getSidebarGroupSummary(row) {
    const state = globalThis.T3DioSidebarState;
    if (!state?.summarizeGroup || !row?.matches?.('button[data-sidebar-row^="group:"][aria-expanded="false"]')) return null;
    if (/^group:(?:snoozed|settled):/.test(row.dataset?.sidebarRow) ||
        row.closest?.('[data-sidebar-section="snoozed"],[data-sidebar-section="settled"]')) return null;
    const { outline } = committedProps(row, props => Array.isArray(props?.outline?.members)) ?? {};
    return outline?.members?.length ? state.summarizeGroup(outline.members, localVisits()) : null;
  }

  // Only statuses and aggregate group summaries cross worlds. Never expose thread objects or visit history.
  globalThis.T3DioSidebarStatus = getSidebarStatus;
  document.addEventListener("t3dio:request-sidebar-status", ({ target }) => {
    if (!target.matches?.("[data-sidebar-row]")) return;
    const status = getSidebarStatus(target);
    if (status) target.dispatchEvent(new CustomEvent("t3dio:sidebar-status", { detail: status }));
  }, true);

  globalThis.T3DioSidebarGroupSummary = getSidebarGroupSummary;
  document.addEventListener("t3dio:request-sidebar-group", ({ target }) => {
    if (!target?.matches?.('button[data-sidebar-row^="group:"][aria-expanded="false"]')) return;
    const summary = getSidebarGroupSummary(target);
    if (summary) target.dispatchEvent(new CustomEvent("t3dio:sidebar-group", { detail: JSON.stringify(summary) }));
  }, true);

  globalThis.T3FocusTimelineKey = getRenderedTimelineKey;
  document.addEventListener("t3focus:request-timeline-key", ({ target }) => {
    if (!target.matches?.(".messages-timeline-scroll")) return;
    const key = getRenderedTimelineKey(target);
    if (key) target.dispatchEvent(new CustomEvent("t3focus:timeline-key", { detail: key }));
  }, true);
})();
