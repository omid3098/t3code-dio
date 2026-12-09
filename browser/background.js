"use strict";

chrome.action.onClicked.addListener(async (tab) => {
  if (!Number.isInteger(tab.id)) return;
  try {
    await chrome.tabs.sendMessage(tab.id, { type: "t3f:toggle-popover" });
  } catch {
    // Tabs without Dio Mode's content script have nothing to open.
  }
});
