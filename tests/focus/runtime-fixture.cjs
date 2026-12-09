const fs = require("node:fs");
const path = require("node:path");

const focusDir = path.resolve(__dirname, "../../runtime/focus");

function source(file) {
  return fs.readFileSync(path.join(focusDir, file), "utf8");
}

function instrumentFocus() {
  // Keep the controller's imperative test access confined to fixture evaluation.
  return source("focus.js").replace(/\n  init\(\);/, `
  globalThis.__t3focusContent = {
    syncNow, getSnapshotState, saveSettings, saveThreadReadState,
    handleToggleWork, handleToggleRead, handleToggleExpand, handleMarkAllRead,
    handleClearThreadRead,
  };
  init();`);
}

module.exports = { source, instrumentFocus };
