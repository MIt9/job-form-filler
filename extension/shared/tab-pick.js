// Chooses which tab a URL-substring match should focus. Pure function (also loaded by tests).
// Rules: ignore extension/internal pages (e.g. the chrome-extension://.../park.html tab an automation
// tool leaves behind), prefer the active tab of the last-focused window, then any active tab, then the
// most recently opened tab (highest id). Returns {tab, count} where count = usable candidates.
var jffPickBestTab = function (candidates, lastFocusedWindowId) {
  const usable = (candidates || []).filter((t) => t && !/^(chrome-extension|about|chrome|edge|devtools):/i.test(t.url || ""));
  if (!usable.length) return { tab: null, count: 0 };
  const tab =
    usable.find((t) => t.active && t.windowId === lastFocusedWindowId) ||
    usable.find((t) => t.active) ||
    usable.reduce((best, t) => (t.id > best.id ? t : best));
  return { tab, count: usable.length };
};

// Default target when the caller gave neither tabId nor a pinned tab (TODO-2026-11-17 #7): the NEWEST usable
// tab that actually holds a form (highest id), not just whichever tab has OS focus; the active tab is only
// the fallback. `formTabIds` = ids of tabs a probe found a form in. Pure function (also loaded by tests).
var jffChooseDefaultTab = function (tabs, formTabIds, activeTab) {
  const ids = new Set(formTabIds || []);
  const withForm = (tabs || []).filter((t) => t && ids.has(t.id) && !/^(chrome-extension|about|chrome|edge|devtools):/i.test(t.url || ""));
  if (withForm.length) return withForm.reduce((best, t) => (t.id > best.id ? t : best));
  return activeTab || null;
};
if (typeof module !== "undefined" && module.exports) module.exports = { jffPickBestTab, jffChooseDefaultTab };
