(function () {
  "use strict";

  function getRenderedTimelineKey(scroller) {
    const fiberProperty = Object.keys(scroller).find((key) => key.startsWith("__reactFiber$"));
    if (!fiberProperty) return null;
    let fiber = scroller[fiberProperty];
    while (fiber && typeof fiber.memoizedProps?.displayThreadKey !== "string") {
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
    return current?.memoizedProps?.displayThreadKey ?? null;
  }

  globalThis.T3FocusTimelineKey = getRenderedTimelineKey;
  document.addEventListener("t3focus:request-timeline-key", ({ target }) => {
    if (!target.matches?.(".messages-timeline-scroll")) return;
    const key = getRenderedTimelineKey(target);
    if (key) target.dispatchEvent(new CustomEvent("t3focus:timeline-key", { detail: key }));
  }, true);
})();
