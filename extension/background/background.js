/**
 * Job Form Filler - Background Service Worker
 * Manages WebSocket bridge connection and routes commands between Local Bridge and Content Scripts.
 */

importScripts("../shared/default-profile.js"); // mergeProfile, PROFILE_FIELDS
importScripts("../shared/tab-pick.js"); // jffPickBestTab, jffChooseDefaultTab

const BRIDGE_WS_URL = "ws://127.0.0.1:8765/ws";
const BRIDGE_HTTP_URL = "http://127.0.0.1:8765/api";

let ws = null;
let isConnected = false;
let isConnecting = false;
let lastOpenedTabId = null;

// use_tab pin (TODO-2026-11-17 #7): kept in storage.session-like local storage so a service-worker restart
// does not lose it. Cleared by clear_tab or when the tab closes.
const PINNED_TAB_KEY = "jff_pinnedTabId";
// storage.session survives a service-worker restart but not a browser restart (Chrome reuses tab ids then).
const pinStore = () => chrome.storage.session || chrome.storage.local;
const getPinnedTabId = async () => (await pinStore().get(PINNED_TAB_KEY))[PINNED_TAB_KEY] ?? null;
const setPinnedTabId = (id) => (id == null ? pinStore().remove(PINNED_TAB_KEY) : pinStore().set({ [PINNED_TAB_KEY]: id }));
chrome.tabs.onRemoved.addListener(async (id) => { if ((await getPinnedTabId()) === id) await setPinnedTabId(null); });

// opener of tabs opened by a click on a page (DOU goto -> ATS): onCreated is the only place openerTabId is reliable.
const openerOf = new Map();
chrome.tabs.onCreated.addListener((tab) => { if (tab.openerTabId != null) openerOf.set(tab.id, tab.openerTabId); });
chrome.tabs.onRemoved.addListener((id) => openerOf.delete(id));

const isWebUrl = (u) => /^https?:\/\//i.test(u || "");
async function hasHostAccess(url) {
  try { return await chrome.permissions.contains({ origins: [`${new URL(url).origin}/*`] }); } catch (e) { return false; }
}
// Probes every frame of a tab (embedded Greenhouse/Lever/Workable forms live in iframes) without injecting
// anything: a tab without the content script or host permission simply answers "no". 400 ms cap per tab.
async function probeHasForm(tabId) {
  let frameIds = [0];
  try {
    const frames = await chrome.webNavigation?.getAllFrames?.({ tabId });
    if (frames?.length) frameIds = frames.map((f) => f.frameId);
  } catch (e) {}
  const one = (frameId) => new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 400);
    try {
      chrome.tabs.sendMessage(tabId, { action: "HAS_FORM" }, { frameId }, (res) => {
        clearTimeout(timer);
        resolve(!chrome.runtime.lastError && !!res?.hasForm);
      });
    } catch (e) { clearTimeout(timer); resolve(false); }
  });
  return (await Promise.all(frameIds.map(one))).some(Boolean);
}
// Only tabs on hosts the user granted are listed or read (mail, bank... stay invisible). Probed in parallel.
async function listAccessibleTabs() {
  const all = (await chrome.tabs.query({})).filter((t) => isWebUrl(t.url));
  const rows = await Promise.all(all.map(async (t) => {
    if (!(await hasHostAccess(t.url))) return null;
    let host = "";
    try { host = new URL(t.url).host; } catch (e) {}
    return { tabId: t.id, windowId: t.windowId, url: t.url, title: t.title || "", host, hasAccess: true, hasForm: await probeHasForm(t.id), openerTabId: t.openerTabId ?? openerOf.get(t.id) ?? null, active: !!t.active };
  }));
  return rows.filter(Boolean);
}

// open_job_url tabs live in a dedicated window so they don't clutter the user's own window.
// The window opens unfocused; "Find tab" in the popup (or focus_tab) brings it forward.
const JFF_WINDOW_KEY = "jff_windowId";
async function openInJffWindow(url) {
  const { [JFF_WINDOW_KEY]: winId } = await chrome.storage.local.get(JFF_WINDOW_KEY);
  if (winId != null && (await chrome.windows.get(winId).catch(() => null))) {
    // Same URL already open (maybe half-filled): reuse it instead of a fresh, empty copy.
    const bare = (u) => String(u || "").split("#")[0];
    const same = (await chrome.tabs.query({ windowId: winId })).find((t) => bare(t.url) === bare(url));
    if (same) return { ...(await chrome.tabs.update(same.id, { active: true })), reused: true };
    return chrome.tabs.create({ windowId: winId, url, active: true });
  }
  const w = await chrome.windows.create({ url, focused: false, state: "normal", left: 40, top: 40, width: 1280, height: 900 });
  await chrome.storage.local.set({ [JFF_WINDOW_KEY]: w.id });
  return w.tabs[0];
}
// Window ids restart with the browser, so a stored id may point at one of the user's windows.
const forgetJffWindow = () => chrome.storage.local.remove(JFF_WINDOW_KEY);
chrome.windows.onRemoved.addListener(async (id) => {
  const { [JFF_WINDOW_KEY]: winId } = await chrome.storage.local.get(JFF_WINDOW_KEY);
  if (id === winId) await forgetJffWindow();
});
chrome.runtime.onStartup.addListener(forgetJffWindow);
chrome.runtime.onInstalled.addListener(forgetJffWindow);

function isValidHttpUrl(urlString) {
  if (!urlString || typeof urlString !== "string") return false;
  try {
    const parsed = new URL(urlString.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function waitForTabComplete(tabId, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let timer = null;
    let finished = false;

    const cleanup = () => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
    };

    const done = () => {
      cleanup();
      resolve();
    };

    const onUpdated = (updatedId, changeInfo) => {
      if (updatedId === tabId && changeInfo.status === "complete") {
        done();
      }
    };

    const onRemoved = (removedId) => {
      if (removedId === tabId) {
        done();
      }
    };

    timer = setTimeout(done, timeoutMs);

    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);

    chrome.tabs.get(tabId).then((tab) => {
      if (tab && tab.status === "complete") {
        done();
      }
    }).catch(() => {
      done();
    });
  });
}

// Check if Bridge HTTP server is alive before opening WebSocket (prevents ERR_CONNECTION_REFUSED spam)
async function isServerAlive() {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    const res = await fetch(`${BRIDGE_HTTP_URL}/status`, {
      cache: "no-store",
      signal: controller.signal
    });
    clearTimeout(timer);
    return res.ok;
  } catch (e) {
    return false;
  }
}

// Connect to Local Bridge WebSocket
async function connectBridge() {
  if (isConnecting || (ws && ws.readyState === WebSocket.OPEN)) {
    return;
  }

  isConnecting = true;

  const alive = await isServerAlive();
  if (!alive) {
    isConnecting = false;
    if (isConnected) {
      isConnected = false;
      chrome.storage.local.set({ bridgeConnected: false });
      broadcastStatus(false);
    }
    return;
  }

  try {
    if (ws) {
      try {
        ws.close();
      } catch (e) {}
      ws = null;
    }

    ws = new WebSocket(BRIDGE_WS_URL);

    ws.onopen = () => {
      console.log("[JFF Background] Connected to Local Bridge WebSocket");
      isConnected = true;
      isConnecting = false;
      chrome.storage.local.set({ bridgeConnected: true });
      broadcastStatus(true);
      syncProfilesFromBridge();
      // Send periodic ping to keep SW alive (MV3 kills idle workers after ~30s)
      startWsPing();
    };

    ws.onmessage = async (event) => {
      try {
        const message = JSON.parse(event.data);
        handleBridgeMessage(message);
      } catch (err) {
        console.error("[JFF Background] Error parsing WS message:", err);
      }
    };

    ws.onclose = () => {
      isConnected = false;
      isConnecting = false;
      chrome.storage.local.set({ bridgeConnected: false });
      broadcastStatus(false);
      ws = null;
    };

    ws.onerror = () => {
      isConnected = false;
      isConnecting = false;
      chrome.storage.local.set({ bridgeConnected: false });
      broadcastStatus(false);
    };
  } catch (err) {
    isConnected = false;
    isConnecting = false;
  }
}

// Keep MV3 Service Worker alive: ping WS every 20s
let wsPingInterval = null;
function startWsPing() {
  if (wsPingInterval) clearInterval(wsPingInterval);
  wsPingInterval = setInterval(() => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      try { ws.send(JSON.stringify({ type: "ping" })); } catch (e) {}
    } else {
      clearInterval(wsPingInterval);
      wsPingInterval = null;
    }
  }, 20000);
}

// Broadcast connection status to popup
function broadcastStatus(connected) {
  chrome.runtime.sendMessage({ action: "BRIDGE_STATUS", connected }).catch(() => {});
}

// Fetch optional role variants from the bridge (RESUME_REPO_PATH). Personal data is never
// synced from the bridge: the popup-edited `candidateData` in storage is the single source of truth.
async function syncProfilesFromBridge() {
  try {
    const res = await fetch(`${BRIDGE_HTTP_URL}/profiles`);
    if (res.ok) {
      const data = await res.json();
      if (data && data.profiles) {
        const bridgeProfiles = {};
        Object.values(data.profiles).forEach(({ id, title, summary }) => {
          bridgeProfiles[id] = { id, title, summary };
        });
        chrome.storage.local.set({ bridgeProfiles });
        console.log("[JFF Background] Synced profiles from bridge successfully");
      }
    }
  } catch (err) {
    console.log("[JFF Background] Local bridge profile sync skipped:", err.message);
  }
}

// Helper: Ensure content script is injected even on pre-existing tabs
async function ensureContentScriptInjected(tab) {
  if (!tab || !tab.id) return false;

  const url = tab.url || "";
  if (url.startsWith("chrome://") || url.startsWith("edge://") || url.startsWith("chrome-extension://") || url.startsWith("view-source:") || url.startsWith("about:")) {
    throw new Error("Target tab is a browser system page where scripts cannot run.");
  }

  const isAlive = await new Promise((resolve) => {
    chrome.tabs.sendMessage(tab.id, { action: "PING" }, (res) => {
      if (chrome.runtime.lastError || !res?.pong) {
        resolve(false);
      } else {
        resolve(true);
      }
    });
  });

  if (isAlive) return true;

  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      files: ["shared/default-profile.js", "content/form-helpers.js", "content/content.js"]
    });

    try {
      await chrome.scripting.insertCSS({
        target: { tabId: tab.id, allFrames: true },
        files: ["content/content.css"]
      });
    } catch (cssErr) {}

    await new Promise((r) => setTimeout(r, 200));
    return true;
  } catch (err) {
    let origin = "this site";
    try { origin = new URL(url).origin; } catch (e) {}
    throw new Error(
      "Failed to inject content script: " + err.message +
        ` (no host permission for ${origin}. Open the tab, click the extension icon, press 'Allow this site' (or enable 'Work on any website' in Settings), then reload the tab)`
    );
  }
}

// Broadcast to all frames in the active tab (handles iframe embedded ATS)
async function broadcastToAllFrames(tab, message, withFrameId = false) {
  await ensureContentScriptInjected(tab);

  let frameIds = [0];
  try {
    if (chrome.webNavigation && chrome.webNavigation.getAllFrames) {
      const frames = await chrome.webNavigation.getAllFrames({ tabId: tab.id });
      if (frames && frames.length > 0) {
        // Main frame (0) first: callers fall back to results[0], which must not be an about:blank iframe.
        frameIds = frames.map((f) => f.frameId).sort((a, b) => a - b);
      }
    }
  } catch (e) {}

  const settled = await Promise.allSettled(
    frameIds.map((frameId) => {
      return new Promise((resolve, reject) => {
        chrome.tabs.sendMessage(tab.id, message, { frameId }, (res) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
          } else {
            resolve(res);
          }
        });
      });
    })
  );

  return settled
    .map((s, i) => {
      if (s.status !== "fulfilled" || !s.value) return null;
      return withFrameId ? { ...s.value, frameId: frameIds[i] } : s.value;
    })
    .filter(Boolean);
}

// submit_application: probe every frame, click in exactly one, once. Never retried.
// Only popup.js writes ALLOW_SUBMIT_KEY; no bridge command can.
const ALLOW_SUBMIT_KEY = "jff_allowSubmit";
const SUBMIT_CONFIRM_WAIT_MS = 10000;
async function submitForm(tab) {
  const check = async () => broadcastToAllFrames(tab, { action: "SUBMIT_CHECK", tabUrl: tab.url || "" }, true);
  const frames = await check();
  const refuse = (reason, extra = {}) => ({ clicked: false, status: "refused", reason, ...extra });
  if (!frames.length) return refuse("No response from the page");
  const failed = frames.find((f) => f.error);
  if (failed) return refuse(`Could not check the form: ${failed.error}`);
  if (frames.some((f) => f.captcha)) return refuse("CAPTCHA present: the user must handle it");
  if (frames.some((f) => f.submitClicked)) return refuse("Submit was already clicked on this page; never retried. Use get_submission_status.");
  const done = frames.find((f) => f.status?.alreadyApplied || f.status?.matchedBy === "url");
  if (done) return refuse("The page already reports a submitted application", { submission: done.status });
  const count = frames.reduce((n, f) => n + f.count, 0);
  const labels = frames.flatMap((f) => f.labels);
  if (count !== 1) return refuse(count ? "Submit button is ambiguous" : "No final submit button found (is the form open?)", { buttons: labels });
  const target = frames.find((f) => f.count === 1);
  if (target.problems.length) return refuse("The form is not ready", { problems: target.problems });

  const click = await new Promise((resolve) => {
    chrome.tabs.sendMessage(tab.id, { action: "SUBMIT_CLICK", tabUrl: tab.url || "" }, { frameId: target.frameId }, (res) => {
      // No reply (page navigated away): the click may have happened, so never send it again.
      resolve(chrome.runtime.lastError || !res ? { clicked: "unknown", reason: chrome.runtime.lastError?.message } : res);
    });
  });
  if (click.clicked === false) return refuse(click.reason, { problems: click.problems });

  let submission = null;
  let confirmed = false;
  for (const end = Date.now() + SUBMIT_CONFIRM_WAIT_MS; !confirmed && Date.now() < end; ) {
    await new Promise((r) => setTimeout(r, 1000));
    try {
      tab = await chrome.tabs.get(tab.id);
      const results = await broadcastToAllFrames(tab, { action: "GET_SUBMISSION_STATUS", tabUrl: tab.url || "" });
      submission = results.find((r) => r.isSubmitted) || results[0] || submission;
    } catch (e) {
      submission = { isSubmitted: false, url: tab.url, error: e.message };
    }
    // Success text that was already on the page before the click proves nothing.
    confirmed = !!submission?.isSubmitted && (!frames.some((f) => f.status?.isSubmitted) || submission.matchedBy === "url");
  }
  const out = { clicked: click.clicked, button: labels[0], status: confirmed ? "confirmed" : "unverified", submission };
  if (!confirmed) {
    try {
      const after = await check();
      out.pageShows = { captcha: after.some((f) => f.captcha), problems: after.flatMap((f) => f.problems || []) };
    } catch (e) {}
  }
  return out;
}


// Handle incoming commands from AGY / Claude Code via Bridge
async function handleBridgeMessage(message) {
  const { command, requestId, payload } = message;

  const p = message.payload || {};
  // Every tab-targeted answer says which tab it was applied to (object answers only; arrays stay arrays).
  let targetTab = null;
  const sendBridgeResponse = (rid, r) => {
    const d = r && r.data;
    if (targetTab && d && typeof d === "object" && !Array.isArray(d) && d.tabId == null) {
      r = { ...r, data: { ...d, tabId: targetTab.id, tabUrl: targetTab.url } };
    }
    return sendBridgeResponseRaw(rid, r);
  };
  // Resolve target tab: explicit tabId wins; otherwise fall back to the OS-active tab.
  // Order: explicit tabId > use_tab pin > newest tab holding a form > OS-active tab.
  let activeTab = null;
  const TAB_FREE = ["GET_PROFILE", "SET_PROFILE", "OPEN_JOB_URL", "FOCUS_TAB", "CHECK_ACCESS", "LIST_TABS", "USE_TAB", "CLEAR_TAB", "ATTACH_RESUME", "ATTACH_COVER_LETTER", "GET_GRANTED_HOSTS"];
  if (p.tabId != null) {
    try { activeTab = await chrome.tabs.get(Number(p.tabId)); } catch (e) { activeTab = null; }
  }
  if (!activeTab && !TAB_FREE.includes(command)) {
    const pinned = await getPinnedTabId();
    if (pinned != null) {
      try {
        activeTab = await chrome.tabs.get(pinned);
        if (!isWebUrl(activeTab.url) || !(await hasHostAccess(activeTab.url))) { activeTab = null; await setPinnedTabId(null); }
      } catch (e) { await setPinnedTabId(null); }
    }
  }
  if (!activeTab && !TAB_FREE.includes(command)) {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const active = tab || (await chrome.tabs.query({ active: true, currentWindow: true }))[0] || null;
    // The focused tab wins when it is readable and holds a form (any frame); only otherwise the newest form tab.
    if (active && isWebUrl(active.url) && (await hasHostAccess(active.url)) && (await probeHasForm(active.id))) {
      activeTab = active;
    } else {
      const accessible = await listAccessibleTabs();
      activeTab = jffChooseDefaultTab(accessible.map((t) => ({ id: t.tabId, url: t.url })), accessible.filter((t) => t.hasForm).map((t) => t.tabId), active);
      if (activeTab && activeTab !== active) { try { activeTab = await chrome.tabs.get(activeTab.id); } catch (e) { activeTab = active; } }
    }
  }
  if (!TAB_FREE.includes(command)) targetTab = activeTab;
  // Profile and tab navigation commands don't need a pre-existing active tab.
  if (!activeTab?.id && !TAB_FREE.includes(command)) {
    let hint = "No active tab found in Chrome";
    try {
      const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      const t = tabs && tabs[0];
      if (t) hint = `No usable active tab. Active tab: id=${t.id} url=${t.url || "?"}.`;
    } catch (e) {}
    if (lastOpenedTabId != null) hint += ` Last tab opened via open_job_url: ${lastOpenedTabId}. Pass tabId to target it.`;
    sendBridgeResponse(requestId, { error: hint });
    return;
  }

  try {
    if (command === "OPEN_JOB_URL") {
      const { url } = payload || {};
      if (!isValidHttpUrl(url)) {
        sendBridgeResponse(requestId, {
          error: `Invalid URL: Only http and https URLs are allowed (got "${url}")`
        });
        return;
      }

      const cleanUrl = url.trim();
      let tab = null;
      if (payload.reuseHost) {
        // Reuse only tabs in the dedicated JFF window, and never navigate one that holds a form
        // (a half-filled application of another company on the same ATS host would be lost).
        const bare = (u) => String(u || "").split("#")[0];
        let host = "";
        try { host = new URL(cleanUrl).host; } catch (e) {}
        const { [JFF_WINDOW_KEY]: winId } = await chrome.storage.local.get(JFF_WINDOW_KEY);
        const mine = winId != null ? await chrome.tabs.query({ windowId: winId }) : [];
        const sameHost = mine.filter((t) => { try { return isWebUrl(t.url) && new URL(t.url).host === host; } catch (e) { return false; } });
        const exact = sameHost.find((t) => bare(t.url) === bare(cleanUrl));
        if (exact) {
          tab = { ...(await chrome.tabs.update(exact.id, { active: true })), reused: true };
        } else {
          for (const t of sameHost.sort((x, y) => y.id - x.id)) {
            if (await probeHasForm(t.id)) continue;
            tab = { ...(await chrome.tabs.update(t.id, { url: cleanUrl, active: true })), reused: false };
            break;
          }
        }
      }
      if (!tab) tab = await openInJffWindow(cleanUrl);

      if (!tab.reused) await waitForTabComplete(tab.id, 15000);
      lastOpenedTabId = tab.id;

      let finalUrl = tab.url || cleanUrl;
      try {
        const updated = await chrome.tabs.get(tab.id);
        if (updated?.url) finalUrl = updated.url;
      } catch (e) {}

      sendBridgeResponse(requestId, {
        success: true,
        data: {
          tabId: tab.id,
          windowId: tab.windowId,
          url: finalUrl,
          reused: !!tab.reused
        }
      });
    } else if (command === "LIST_TABS") {
      sendBridgeResponse(requestId, { success: true, data: { tabs: await listAccessibleTabs(), pinnedTabId: await getPinnedTabId() } });
      return;
    } else if (command === "USE_TAB") {
      const { tabId, urlContains } = payload || {};
      let target = null;
      if (tabId != null) {
        try { target = await chrome.tabs.get(Number(tabId)); } catch (e) {}
      } else if (urlContains) {
        const needle = String(urlContains).toLowerCase();
        const hits = (await listAccessibleTabs()).filter((t) => t.url.toLowerCase().includes(needle));
        const best = hits.length ? hits.reduce((b, t) => (t.tabId > b.tabId ? t : b)) : null;
        if (best) target = await chrome.tabs.get(best.tabId).catch(() => null);
      } else {
        sendBridgeResponse(requestId, { error: "Either tabId or urlContains must be provided" });
        return;
      }
      if (!target || !isWebUrl(target.url) || !(await hasHostAccess(target.url))) {
        sendBridgeResponse(requestId, { error: "No accessible tab found (it must be an http(s) tab on a host the extension was allowed). Call list_tabs." });
        return;
      }
      await setPinnedTabId(target.id);
      sendBridgeResponse(requestId, { success: true, data: { pinned: true, tabId: target.id, url: target.url, title: target.title || "" } });
      return;
    } else if (command === "CLEAR_TAB") {
      await setPinnedTabId(null);
      sendBridgeResponse(requestId, { success: true, data: { pinned: false } });
      return;
    } else if (command === "CHECK_ACCESS") {
      const { url } = payload || {};
      let host = "";
      try { host = new URL(url).host; } catch (e) { host = String(url || ""); }
      let hasAccess = false;
      try {
        hasAccess = await chrome.permissions.contains({ origins: [`${new URL(url).origin}/*`] });
      } catch (e) { hasAccess = false; }
      const data = { hasAccess, host, url };
      if (!hasAccess) data.fix = `Open a tab on ${host}, click the extension icon and press 'Allow this site' (Chrome shows a permission prompt), then reload the tab.`;
      sendBridgeResponse(requestId, { success: true, data });
      return;
    } else if (command === "FOCUS_TAB") {
      const { tabId, urlSubstring } = payload || {};
      if (tabId == null && !urlSubstring) {
        sendBridgeResponse(requestId, { error: "Either tabId or urlSubstring must be provided" });
        return;
      }

      let target = null;
      let matchCount = 1;
      const numericId = tabId != null ? Number(tabId) : null;
      if (numericId != null && !Number.isNaN(numericId)) {
        try {
          const tab = await chrome.tabs.get(numericId);
          if (tab && (!urlSubstring || (tab.url && tab.url.includes(urlSubstring)))) {
            target = tab;
          }
        } catch (e) {}
      }

      if (!target && urlSubstring && typeof urlSubstring === "string") {
        const tabs = await chrome.tabs.query({});
        // ITEM D FIX: Use pickBestTab to select from candidates (prefers non-extension tabs, active window, highest ID)
        const candidates = tabs.filter(
          (t) =>
            (t.url && (t.url.includes(urlSubstring) || t.url.toLowerCase().includes(urlSubstring.toLowerCase()))) ||
            (t.pendingUrl && (t.pendingUrl.includes(urlSubstring) || t.pendingUrl.toLowerCase().includes(urlSubstring.toLowerCase())))
        );
        let lastFocusedWindowId = null;
        try {
          lastFocusedWindowId = (await chrome.windows.getLastFocused()).id;
        } catch (e) {}
        const picked = jffPickBestTab(candidates, lastFocusedWindowId);
        target = picked.tab;
        matchCount = picked.count;
      }

      if (!target) {
        sendBridgeResponse(requestId, {
          error: `No tab found matching ${tabId != null ? `tabId=${tabId}` : ""}${tabId != null && urlSubstring ? " and " : ""}${urlSubstring ? `urlSubstring="${urlSubstring}"` : ""}`
        });
        return;
      }

      const updatedTab = await chrome.tabs.update(target.id, { active: true });
      if (target.windowId) {
        try {
          await chrome.windows.update(target.windowId, { focused: true });
        } catch (e) {}
      }

      sendBridgeResponse(requestId, {
        success: true,
        data: {
          tabId: updatedTab?.id ?? target.id,
          windowId: updatedTab?.windowId ?? target.windowId,
          url: updatedTab?.url ?? target.url,
          title: updatedTab?.title ?? target.title,
          candidates: matchCount
        }
      });
    } else if (command === "GET_ACTIVE_FORM") {
      const results = await broadcastToAllFrames(activeTab, { action: "GET_JOB_AND_QUESTIONS", full: !!payload?.full });
      if (!results || results.length === 0) {
        sendBridgeResponse(requestId, { success: true, data: { questions: [], totalFieldsCount: 0 } });
      } else if (results.some((r) => r.formClosed !== undefined || r.notAVacancyPage)) {
        // Djinni: the content script returns its own shape (formClosed / fields / alreadyApplied / salaryFitHint / notAVacancyPage).
        // The generic merge below would drop those keys, so pass that frame's result through unchanged.
        const djinni = results.find((r) => r.formClosed !== undefined || r.notAVacancyPage);
        sendBridgeResponse(requestId, { success: true, data: { platform: "Djinni", ...djinni, url: activeTab.url } });
      } else {
        const merged = {
          platform: results.find((r) => r.platform && r.platform !== "Generic Job Board")?.platform || results[0].platform,
          company: results.find((r) => r.company && r.company !== "Www")?.company || results[0].company,
          jobTitle: results.find((r) => r.jobTitle)?.jobTitle || activeTab.title,
          jobDescription: results.find((r) => r.jobDescription)?.jobDescription || "",
          language: (results.find((r) => r.questions?.length) || results[0]).language,
          questions: results.flatMap((r) => r.questions || []),
          totalFieldsCount: results.reduce((acc, r) => acc + (r.totalFieldsCount || 0), 0),
          staticFilledCount: results.reduce((acc, r) => acc + (r.staticFilledCount || 0), 0),
          url: activeTab.url
        };
        sendBridgeResponse(requestId, { success: true, data: merged });
      }
    } else if (command === "AUTOFILL_STATIC") {
      const res = await chrome.storage.local.get(["candidateData", "activeProfileKey"]);
      const results = await broadcastToAllFrames(activeTab, {
        action: "AUTOFILL_STATIC",
        candidateData: res.candidateData,
        activeProfileKey: payload?.profileKey || res.activeProfileKey || null
      });
      const pick = (k) => results.flatMap((r) => r[k] || []);
      sendBridgeResponse(requestId, {
        success: true,
        data: {
          filledCount: results.reduce((acc, r) => acc + (r.filledCount || 0), 0),
          filled: pick("filled"),
          missingProfile: pick("missingProfile"),
          failed: pick("failed"),
          refilled: pick("refilled"),
          needsHumanDecision: pick("needsHumanDecision"),
          coverLetter: results.map((r) => r.coverLetter).find(Boolean),
          resume: (await chrome.storage.local.get("resumeFile")).resumeFile?.base64 ? "attached" : "failed(no resume uploaded)"
        }
      });
    } else if (command === "ATTACH_RESUME") {
      const { base64, fileName, mimeType } = payload || {};
      await chrome.storage.local.set({ resumeFile: { base64, fileName, mimeType, savedAt: Date.now() } });
      sendBridgeResponse(requestId, { success: true, data: { attached: true, fileName } });
      return;
    } else if (command === "ATTACH_COVER_LETTER") {
      // One cover letter file for the application in progress; content.js ignores it after an hour.
      if (payload?.clear) {
        await chrome.storage.local.remove("coverLetterFile");
        sendBridgeResponse(requestId, { success: true, data: { cleared: true } });
        return;
      }
      const { base64, fileName, mimeType } = payload || {};
      await chrome.storage.local.set({ coverLetterFile: { base64, fileName, mimeType, savedAt: Date.now() } });
      sendBridgeResponse(requestId, { success: true, data: { attached: true, fileName } });
      return;
    } else if (command === "GET_GRANTED_HOSTS") {
      try {
        const perms = await chrome.permissions.getAll();
        sendBridgeResponse(requestId, { success: true, data: { origins: perms.origins || [] } });
      } catch (e) {
        sendBridgeResponse(requestId, { success: true, data: { origins: [] } });
      }
      return;
    } else if (command === "GET_PROFILE") {
      // Profile lives in the extension (edited in the popup); MCP reads it from here.
      const res = await chrome.storage.local.get(["candidateData", "activeProfileKey", "resumeFile"]);
      sendBridgeResponse(requestId, {
        success: true,
        data: {
          candidateData: res.candidateData || null,
          activeProfileKey: res.activeProfileKey || null,
          resumeFileName: res.resumeFile?.fileName || null
        }
      });
    } else if (command === "SET_PROFILE") {
      // AI agent (via MCP) fills the profile. mergeProfile whitelists editor paths and keeps
      // existing values unless overwrite, reporting them as conflicts for the agent to confirm.
      const res = await chrome.storage.local.get("candidateData");
      const { data, changed, conflicts, ignored } = mergeProfile(res.candidateData, payload?.patch, !!payload?.overwrite);
      if (changed.length) await chrome.storage.local.set({ candidateData: data });
      sendBridgeResponse(requestId, { success: true, data: { changed, conflicts, ignored } });
    } else if (command === "SCAN_FIELDS") {
      const results = await broadcastToAllFrames(activeTab, { action: "SCAN_FIELDS" });
      sendBridgeResponse(requestId, { success: true, data: results.flat() });
    } else if (command === "GET_FORM_STATE") {
      const results = await broadcastToAllFrames(activeTab, {
        action: "GET_FORM_STATE",
        maxValueLength: payload?.maxValueLength || 120,
        includeEmpty: payload?.includeEmpty !== false
      });
      sendBridgeResponse(requestId, { success: true, data: { fields: results.flatMap((r) => r.fields || []) } });
    } else if (command === "CLICK_BUTTON") {
      const results = await broadcastToAllFrames(activeTab, {
        action: "CLICK_BUTTON",
        text: payload.text
      });
      // A frame refusing a matching button wins; a frame merely not knowing the label (e.g. a Djinni-only label
      // in an about:blank iframe) must not hide the main frame's answer.
      const result = results.find((r) => r && r.success) ||
        results.find((r) => r && r.denied && /looks like a final/.test(r.reason || "")) ||
        results[0] || { success: false, reason: "No response from content script" };
      let formState = null;
      try {
        const fsr = await broadcastToAllFrames(activeTab, { action: "GET_FORM_STATE", maxValueLength: 120, includeEmpty: true });
        formState = fsr.flatMap((r) => r.fields || []);
      } catch (e) {}
      sendBridgeResponse(requestId, { success: true, data: { ...result, formState } });

    } else if (command === "SUBMIT_FORM") {
      if ((await chrome.storage.local.get(ALLOW_SUBMIT_KEY))[ALLOW_SUBMIT_KEY] !== true) {
        sendBridgeResponse(requestId, { error: 'Submitting is disabled. Only the user can enable it: tick "Allow submitting without me" in the Job Form Filler popup.' });
        return;
      }
      // A final submit never falls back to a guessed tab (e.g. when the requested one was closed).
      const wanted = p.tabId ?? (await getPinnedTabId());
      if (wanted == null || Number(wanted) !== activeTab.id) {
        sendBridgeResponse(requestId, { error: wanted == null ? "submit_application needs an explicit target: pass tabId or call use_tab first (see list_tabs)." : `Tab ${wanted} is not available; nothing was clicked. Call list_tabs.` });
        return;
      }
      sendBridgeResponse(requestId, { success: true, data: await submitForm(activeTab) });
    } else if (command === "GET_SUBMISSION_STATUS") {
      const results = await broadcastToAllFrames(activeTab, { action: "GET_SUBMISSION_STATUS", tabUrl: activeTab.url || "" });
      const status = results.find((r) => r.isSubmitted) || results[0] || { isSubmitted: false };
      sendBridgeResponse(requestId, { success: true, data: status });
    } else if (command === "FILL_FORM") {
      const results = await broadcastToAllFrames(activeTab, {
        action: "INJECT_AI_ANSWERS",
        answers: payload.answers,
        dryRun: !!payload.dryRun
      });
      const filled = results.flatMap((r) => r.filled || []);
      sendBridgeResponse(requestId, {
        success: true,
        data: {
          aiFilledCount: filled.length,
          failed: results.flatMap((r) => r.failed || []),
          applied: results.flatMap((r) => r.applied || []),
          didYouMean: Object.assign({}, ...results.map((r) => r.didYouMean || {})),
          // A key missing from every frame was never matched to a field.
          notFound: Object.keys(payload.answers || {}).filter(
            (ref) => !filled.includes(ref) && results.every((r) => (r.notFound || []).includes(ref))
          )
        }
      });
    } else {
      sendBridgeResponse(requestId, { error: `Unknown command: ${command}` });
    }
  } catch (err) {
    sendBridgeResponse(requestId, { error: err.message });
  }
}

// Send reply back to bridge
function sendBridgeResponseRaw(requestId, data) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ requestId, response: data }));
  }
}

// Alarms to keep SW alive and reconnect if bridge drops (min chrome alarm = 0.5min in some versions, use 0.4)
chrome.alarms.create("checkBridgeAlarm", { periodInMinutes: 0.4 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "checkBridgeAlarm") {
    if (!isConnected || !ws || ws.readyState !== WebSocket.OPEN) {
      connectBridge();
    }
  }
});

// Reconnect when tabs change or popup opens
chrome.tabs.onActivated.addListener((activeInfo) => {
  if (!isConnected) connectBridge();
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === "CHECK_BRIDGE") {
    connectBridge();
    sendResponse({ connected: isConnected });
  } else if (msg.action === "RETRY_BRIDGE") {
    connectBridge();
    sendResponse({ status: "Connecting..." });
  } else if (msg.action === "FETCH_RESUME_BLOB") {
    const profileKey = msg.profileKey || "";
    fetch(`http://127.0.0.1:8765/api/resume-pdf?profile=${encodeURIComponent(profileKey)}&format=base64`)
      .then((res) => res.json())
      .then((data) => sendResponse(data))
      .catch((err) => sendResponse({ error: err.message }));
    return true; // Keep message channel open for async response
  }
});

// Start bridge connection on worker start
connectBridge();
