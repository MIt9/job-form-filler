const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { JSDOM } = require("jsdom");

// submit_application: popup opt-in off = refused, on = exactly one click, refusal cases.
// Runs the REAL content.js in jsdom and the REAL background.js in a vm.
const ext = path.join(__dirname, "..", "extension");
const read = (p) => fs.readFileSync(path.join(ext, p), "utf8");

function load(html, { allowed = true, url = "https://example.com/apply" } = {}) {
  const w = new JSDOM(html, { runScripts: "outside-only", url, pretendToBeVisual: true }).window;
  const store = allowed === null ? {} : { jff_allowSubmit: allowed };
  let listener;
  w.chrome = {
    runtime: { onMessage: { addListener: (fn) => { listener = fn; } }, sendMessage: (m, cb) => cb && cb({}) },
    storage: { local: { get: (k, cb) => (cb ? cb({ ...store }) : Promise.resolve({ ...store })) } }
  };
  Object.defineProperty(w.HTMLElement.prototype, "innerText", { get() { return this.textContent; }, set(v) { this.textContent = v; } });
  w.CSS = { escape: (s) => String(s).replace(/[^\w-]/g, "\\$&") };
  w.PointerEvent = w.PointerEvent || w.MouseEvent;
  for (const f of ["shared/default-profile.js", "content/form-helpers.js", "content/content.js"]) w.eval(read(f));
  const clicks = [];
  w.document.addEventListener("click", (e) => { clicks.push(e.target.id); e.preventDefault(); });
  const send = (action) => new Promise((resolve) => { listener({ action, tabUrl: url }, {}, resolve); });
  const sendRaw = (msg, cb) => listener(msg, {}, cb);
  return { w, clicks, send, sendRaw };
}

const form = (extra = "", button = '<button id="go" type="submit">Submit application</button>') =>
  `<body><form><label for="n">Name</label><input id="n" required value="Jane">
  <label for="m">Message</label><textarea id="m">Hello</textarea>${extra}${button}</form></body>`;

async function refused(html, pattern, opts) {
  const p = load(html, opts);
  const r = await p.send("SUBMIT_CLICK");
  assert.strictEqual(r.clicked, false, `${pattern}: ${JSON.stringify(r)}`);
  assert.match([r.reason, ...(r.problems || [])].join(" | "), pattern);
  assert.deepStrictEqual(p.clicks, [], `${pattern}: nothing clicked`);
  p.w.close();
}

async function contentTests() {
  await refused(form(), /checkbox/, { allowed: false });
  await refused(form(), /checkbox/, { allowed: null }); // key absent: default off
  await refused(form(), /checkbox/, { allowed: "true" });

  // on: clicks once; a second call never clicks again
  const p = load(form());
  assert.strictEqual((await p.send("SUBMIT_CHECK")).count, 1);
  assert.deepStrictEqual(p.clicks, [], "check never clicks");
  const [a, b] = await Promise.all([p.send("SUBMIT_CLICK"), p.send("SUBMIT_CLICK")]);
  assert.deepStrictEqual([a.clicked, b.clicked].sort(), [false, true]);
  assert.strictEqual((await p.send("SUBMIT_CLICK")).clicked, false);
  assert.deepStrictEqual(p.clicks, ["go"]);
  p.w.close();

  await refused(form('<div class="g-recaptcha"></div>'), /CAPTCHA/);
  await refused(form('<iframe src="https://challenges.cloudflare.com/x"></iframe>'), /CAPTCHA/);
  await refused(form('<label for="c">City</label><input id="c" required>'), /City/);
  await refused(form('<label for="c">City *</label><input id="c">'), /City/);
  await refused(form('<input type="email" value="nope" name="email">'), /invalid/i);
  await refused(form('<div role="alert">Please fix the errors</div>'), /Please fix/);
  await refused(form('<input name="z" aria-invalid="true" value="1">'), /marked invalid/);
  await refused(form('<label for="cv">Resume</label><input id="cv" type="file" required>'), /resume is not attached/i);
  await refused(form('<label for="cv">Resume *</label><input id="cv" type="file">'), /resume is not attached/i);
  await refused(form("", '<button type="submit">Submit application</button><button type="button">Send application</button>'), /ambiguous/);
  await refused(form("", '<button type="submit" disabled>Submit application</button>'), /disabled/);
  for (const label of ["Delete application", "Withdraw", "Pay", "Next"]) {
    await refused(form("", `<button type="submit">${label}</button>`), /No final submit/);
  }
  await refused(form("", '<button type="submit" aria-label="Withdraw application">Submit</button>'), /No final submit/);
  await refused('<body><form><input name="q"><button type="submit">Apply</button></form></body>', /No final submit/);

  // native forms: DOU, Djinni, Ashby (no <form>), LinkedIn Easy Apply modal
  const cases = [
    ['<body><form id="replied-id" class="replied"><textarea name="reply">Hi</textarea><input type="file" name="cv"><button id="go" type="submit">Відправити</button></form></body>', "https://jobs.dou.ua/companies/x/vacancies/1/"],
    [`<body><form id="apply_form"><textarea name="message">${"x".repeat(60)}</textarea><button id="job_apply" name="job_apply" type="submit">Надіслати відгук</button></form></body>`, "https://djinni.co/jobs/1-x/"],
    ['<body><div class="ashby-application-form-container"><label for="n">Name</label><input id="n" value="J"><label for="e">Email</label><input id="e" value="j@x.io"><button id="go">Submit Application</button></div></body>', "https://jobs.ashbyhq.com/a/1"],
    ['<body><div role="dialog" class="jobs-easy-apply-modal"><input type="checkbox" id="follow"><footer><button id="go" type="button" aria-label="Submit application">Submit application</button></footer></div></body>', "https://www.linkedin.com/jobs/view/1/"]
  ];
  for (const [html, url] of cases) {
    const c = load(html, { url });
    const r = await c.send("SUBMIT_CLICK");
    assert.strictEqual(r.clicked, true, `${url}: ${JSON.stringify(r)}`);
    assert.strictEqual(c.clicks.length, 1, url);
    c.w.close();
  }
  await refused('<body><form id="apply_form"><textarea name="message">short</textarea><button type="submit">Надіслати відгук</button></form></body>', /50 characters/, { url: "https://djinni.co/jobs/1-x/" });
  await refused('<body><form style="display:none"><textarea></textarea><button type="submit">Відправити</button></form></body>', /No final submit/, { url: "https://jobs.dou.ua/companies/x/vacancies/1/" });

  // click_button stays refused with the checkbox on
  const n = load(form());
  const nav = await new Promise((resolve) => { n.sendRaw({ action: "CLICK_BUTTON", text: "Submit application" }, resolve); });
  assert.strictEqual(nav.denied, true);
  assert.deepStrictEqual(n.clicks, []);
  n.w.close();
}

async function backgroundTests() {
  const store = {};
  const sent = [];
  const clicks = [];
  let frameCheck = { captcha: false, count: 1, labels: ["submit application"], problems: [], status: { isSubmitted: false } };
  let after = { isSubmitted: true, matchedBy: "text" };
  const tab = { id: 1, windowId: 1, url: "https://example.com/apply", active: true };
  const ctx = {
    console, URL, Promise, clearTimeout, setInterval: () => 0,
    setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 5)),
    fetch: () => Promise.reject(new Error("no bridge")),
    WebSocket: Object.assign(function () { return {}; }, { OPEN: 1 }),
    importScripts: (f) => vm.runInContext(fs.readFileSync(path.join(ext, "background", f), "utf8"), ctx),
    chrome: {
      runtime: { lastError: null, onMessage: { addListener() {} }, onStartup: { addListener() {} }, onInstalled: { addListener() {} } },
      alarms: { create() {}, onAlarm: { addListener() {} } },
      windows: { onRemoved: { addListener() {} } },
      storage: { local: { get: async (k) => ({ [k]: store[k] }), set: async (o) => Object.assign(store, o), remove: async (k) => { delete store[k]; } } },
      permissions: { contains: async () => true },
      tabs: {
        onRemoved: { addListener() {} }, onCreated: { addListener() {} }, onActivated: { addListener() {} },
        get: async (id) => { if (id !== 1) throw new Error("no tab"); return tab; },
        query: async () => [tab],
        sendMessage: (id, msg, opts, cb) => {
          if (typeof opts === "function") cb = opts;
          if (msg.action === "SUBMIT_CLICK") clicks.push(opts.frameId);
          cb(msg.action === "PING" ? { pong: true } : msg.action === "HAS_FORM" ? { hasForm: true }
            : msg.action === "SUBMIT_CHECK" ? frameCheck : msg.action === "SUBMIT_CLICK" ? { clicked: true } : after);
        }
      },
      scripting: { executeScript: async () => {} },
      webNavigation: { getAllFrames: async () => [{ frameId: 0 }] }
    }
  };
  ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext(read("shared/default-profile.js"), ctx);
  vm.runInContext(read("background/background.js"), ctx);
  vm.runInContext("ws = { readyState: 1, send: (m) => __sent.push(JSON.parse(m)) }", Object.assign(ctx, { __sent: sent }));
  let rid = 0;
  const call = async (payload) => {
    const requestId = ++rid;
    await vm.runInContext("handleBridgeMessage", ctx)({ command: "SUBMIT_FORM", requestId, payload });
    return sent.find((s) => s.requestId === requestId).response;
  };

  assert.match((await call({ tabId: 1 })).error, /Allow submitting without me/);
  assert.deepStrictEqual(clicks, [], "off: no click");
  store.jff_allowSubmit = true;
  assert.match((await call({})).error, /explicit target/);
  assert.match((await call({ tabId: 99 })).error, /not available/, "a closed tab never falls back to another one");
  frameCheck = { ...frameCheck, captcha: true };
  assert.strictEqual((await call({ tabId: 1 })).data.clicked, false);
  frameCheck = { ...frameCheck, captcha: false, count: 2 };
  assert.match((await call({ tabId: 1 })).data.reason, /ambiguous/);
  assert.deepStrictEqual(clicks, [], "refusals: no click");

  frameCheck = { ...frameCheck, count: 1 };
  let r = (await call({ tabId: 1 })).data;
  assert.strictEqual(r.status, "confirmed");
  assert.deepStrictEqual(clicks, [0], "one click");
  after = { isSubmitted: false, headline: "Apply" };
  ctx.Date = class extends Date { static now() { return (this.t = (this.t || 0) + 4000); } };
  r = (await call({ tabId: 1 })).data;
  assert.strictEqual(r.status, "unverified");
  assert.strictEqual(r.submission.headline, "Apply");
  assert.deepStrictEqual(clicks, [0, 0], "unverified is not retried");

  const { callTool, TOOLS } = require("../server/mcp-server.js");
  assert.ok(TOOLS.some((t) => t.name === "submit_application"));
  const realFetch = global.fetch;
  let posts = 0;
  global.fetch = async () => { posts++; throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }); };
  await assert.rejects(callTool("submit_application", { tabId: 1 }), /Do not retry/);
  global.fetch = realFetch;
  assert.strictEqual(posts, 1, "a possibly delivered submit is never re-sent");
}

(async () => {
  console.log("▶ Testing submit_application (opt-in, single click, refusals)...");
  await contentTests();
  await backgroundTests();
  console.log("✔ submit_application tests passed!");
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
