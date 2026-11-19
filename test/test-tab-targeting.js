const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { jffChooseDefaultTab } = require("../extension/shared/tab-pick.js");

// TODO-2026-11-17 #7: list_tabs / use_tab / clear_tab, default = newest tab with a form, tabId/url in answers.
// Runs the REAL background.js in a vm with a mocked chrome.* API.

// pure default-tab rule
{
  const tabs = [{ id: 1, url: "https://a.com/x" }, { id: 5, url: "https://b.com/y" }, { id: 9, url: "chrome-extension://z/p.html" }];
  assert.strictEqual(jffChooseDefaultTab(tabs, [1, 5, 9], { id: 1 }).id, 5, "newest form tab, ignoring extension pages");
  assert.deepStrictEqual(jffChooseDefaultTab(tabs, [], { id: 1 }), { id: 1 }, "no form anywhere -> active tab");
  assert.strictEqual(jffChooseDefaultTab([], [], null), null);
}

const ext = path.join(__dirname, "..", "extension");
const TABS = [
  { id: 1, windowId: 1, url: "https://boards.greenhouse.io/a/jobs/1", title: "GH", active: true, form: true },
  { id: 2, windowId: 1, url: "https://jobs.ashbyhq.com/b/2", title: "Ashby", active: false, form: true, openerTabId: 1 },
  { id: 3, windowId: 1, url: "https://mail.example.org/inbox", title: "Mail", active: false, form: true },
  { id: 4, windowId: 1, url: "https://example.com/blog", title: "Blog", active: false, form: false }
];
const store = {};
const sent = [];
const sentTo = [];
const ctx = {
  console, URL, setTimeout, clearTimeout, setInterval: () => 0, Promise,
  fetch: () => Promise.reject(new Error("no bridge")),
  WebSocket: Object.assign(function () { return { addEventListener() {}, close() {} }; }, { OPEN: 1 }),
  importScripts: (f) => vm.runInContext(fs.readFileSync(path.join(ext, "background", f), "utf8"), ctx),
  chrome: {
    runtime: { lastError: null, onMessage: { addListener() {} }, onStartup: { addListener() {} }, onInstalled: { addListener() {} } },
    alarms: { create() {}, onAlarm: { addListener() {} } },
    windows: { onRemoved: { addListener() {} }, get: async () => null },
    storage: { local: {
      get: async (k) => (typeof k === "string" ? { [k]: store[k] } : Object.fromEntries((k || []).map((x) => [x, store[x]]))),
      set: async (o) => Object.assign(store, o),
      remove: async (k) => { delete store[k]; }
    } },
    permissions: { contains: async ({ origins }) => !origins[0].includes("mail.example.org") },
    tabs: {
      onRemoved: { addListener() {} }, onCreated: { addListener() {} }, onActivated: { addListener() {} },
      get: async (id) => { const t = TABS.find((x) => x.id === id); if (!t) throw new Error("no tab"); return t; },
      query: async (q) => (q && q.active ? TABS.filter((t) => t.active) : TABS),
      update: async (id) => TABS.find((t) => t.id === id),
      sendMessage: (tabId, msg, opts, cb) => {
        if (typeof opts === "function") cb = opts;
        const t = TABS.find((x) => x.id === tabId);
        sentTo.push({ tabId, action: msg.action });
        const res = msg.action === "PING" ? { pong: true }
          : msg.action === "HAS_FORM" ? { hasForm: t.form }
          : msg.action === "GET_FORM_STATE" ? { fields: [{ label: "from-" + t.id }] } : {};
        cb(res);
      }
    },
    scripting: { executeScript: async () => {} },
    webNavigation: { getAllFrames: async () => [{ frameId: 0 }] }
  }
};
ctx.self = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(ext, "shared/default-profile.js"), "utf8"), ctx);
vm.runInContext(fs.readFileSync(path.join(ext, "background/background.js"), "utf8"), ctx);
vm.runInContext("ws = { readyState: 1, send: (m) => __sent.push(JSON.parse(m)) }", Object.assign(ctx, { __sent: sent }));

let rid = 0;
async function call(command, payload = {}) {
  const requestId = ++rid;
  sent.length = 0;
  await vm.runInContext("handleBridgeMessage", ctx)({ command, requestId, payload });
  return sent.find((s) => s.requestId === requestId).response;
}

(async () => {
  console.log("▶ Testing tab targeting (list_tabs / use_tab / clear_tab)...");

  // list_tabs: no mail tab (host not allowed), hasForm + openerTabId reported
  const list = (await call("LIST_TABS")).data;
  assert.strictEqual(JSON.stringify(list.tabs.map((t) => t.tabId)), "[1,2,4]");
  assert.strictEqual(list.tabs.find((t) => t.tabId === 2).hasForm, true);
  assert.strictEqual(list.tabs.find((t) => t.tabId === 4).hasForm, false);
  assert.strictEqual(list.tabs.find((t) => t.tabId === 2).openerTabId, 1);
  assert.ok(!sentTo.some((s) => s.tabId === 3), "the disallowed tab is never probed");

  // default: the focused tab wins when it holds a form (1) ...
  let r = await call("GET_FORM_STATE");
  assert.strictEqual(r.data.fields[0].label, "from-1");
  // ... otherwise the newest tab with a form
  TABS[0].form = false;
  r = await call("GET_FORM_STATE");
  assert.strictEqual(r.data.fields[0].label, "from-2");
  TABS[0].form = true;

  // explicit tabId wins regardless of focus; answers carry tabId + tabUrl
  r = await call("GET_FORM_STATE", { tabId: 1 });
  assert.strictEqual(r.data.fields[0].label, "from-1");
  r = await call("CLICK_BUTTON", { text: "Next", tabId: 1 });
  assert.strictEqual(r.data.tabId, 1);
  assert.strictEqual(r.data.tabUrl, TABS[0].url);

  // use_tab pins; clear_tab unpins
  r = await call("USE_TAB", { urlContains: "greenhouse" });
  assert.strictEqual(r.data.tabId, 1);
  r = await call("GET_FORM_STATE");
  assert.strictEqual(r.data.fields[0].label, "from-1");
  r = await call("USE_TAB", { tabId: 3 });
  assert.ok(r.error, "a tab on a non-allowed host cannot be pinned");
  r = await call("CLEAR_TAB");
  assert.strictEqual(r.data.pinned, false);
  r = await call("GET_FORM_STATE");
  assert.strictEqual(r.data.fields[0].label, "from-1");
  assert.strictEqual(r.data.tabId, 1, "get_form_state names its tab");

  console.log("✅ tab targeting OK");
})().catch((e) => { console.error(e); process.exit(1); });
