"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");

const html = `<body><form class="search"><input name="q"></form>
<a id="open" href="#apply">Відгукнутися<span> на вакансію</span></a>
<form id="replied-id" class="replied" style="display:none"><textarea name="reply"></textarea>
<input type="file" name="cv"><button id="send" type="submit">Відправити</button></form></body>`;

function load(markup = html) {
  const w = new JSDOM(markup,{ runScripts: "outside-only", url: "https://jobs.dou.ua/companies/x/vacancies/1/", pretendToBeVisual: true }).window;
  let listener;
  w.chrome = { runtime: { onMessage: { addListener(fn) { listener = fn; } }, sendMessage: (_m, cb) => cb && cb({}) }, storage: { local: { get: (_k, cb) => (cb ? cb({}) : Promise.resolve({})) } } };
  Object.defineProperty(w.HTMLElement.prototype, "innerText", { get() { return this.textContent; } });
  w.CSS = { escape: (s) => String(s).replace(/[^\w-]/g, "\\$&") };
  for (const f of ["shared/default-profile.js", "content/form-helpers.js", "content/content.js"])
    w.eval(fs.readFileSync(path.join(__dirname, "../extension", f), "utf8"));
  return { w, send: (m) => new Promise((r) => listener(m, {}, r)) };
}

(async () => {
  const { w, send } = load();
  const d = w.document;
  let submits = 0;
  d.getElementById("send").addEventListener("click", () => submits++);
  d.getElementById("open").addEventListener("click", (e) => { e.preventDefault(); d.getElementById("replied-id").style.display = "block"; });
  const denied = await send({ action: "CLICK_BUTTON", text: "Відправити" });
  assert.strictEqual(denied.success, false);
  assert.strictEqual(submits, 0, "submit must never be clicked");
  const r = await send({ action: "CLICK_BUTTON", text: "Відгукнутися на вакансію" });
  assert.strictEqual(r.success, true);
  assert.strictEqual(r.formClosed, false);
  const form = await send({ action: "GET_JOB_AND_QUESTIONS" });
  assert.ok((form.questions || []).some((q) => q.label === "reply"), "textarea visible after opening");
  assert.strictEqual(submits, 0);
  w.close();

  // External DOU redirect link (dou.ua/goto/vacancy/?id=...)
  const gotoDom = new JSDOM(
    `<body><a id="goto" href="https://jobs.dou.ua/goto/vacancy/?id=12345">Відгукнутися на вакансію</a></body>`,
    { runScripts: "outside-only", url: "https://jobs.dou.ua/companies/x/vacancies/2/", pretendToBeVisual: true }
  ).window;
  let gotoListener;
  gotoDom.chrome = { runtime: { onMessage: { addListener(fn) { gotoListener = fn; } }, sendMessage: (_m, cb) => cb && cb({}) }, storage: { local: { get: (_k, cb) => (cb ? cb({}) : Promise.resolve({})) } } };
  Object.defineProperty(gotoDom.HTMLElement.prototype, "innerText", { get() { return this.textContent; } });
  gotoDom.CSS = { escape: (s) => String(s).replace(/[^\w-]/g, "\\$&") };
  for (const f of ["shared/default-profile.js", "content/form-helpers.js", "content/content.js"])
    gotoDom.eval(fs.readFileSync(path.join(__dirname, "../extension", f), "utf8"));
  let gotoClicks = 0;
  gotoDom.document.getElementById("goto").addEventListener("click", (e) => { e.preventDefault(); gotoClicks++; });
  const gotoRes = await new Promise((r) => gotoListener({ action: "CLICK_BUTTON", text: "Відгукнутися на вакансію" }, {}, r));
  assert.strictEqual(gotoRes.success, true);
  assert.strictEqual(gotoRes.clicked, true);
  assert.strictEqual(gotoRes.externalRedirect, true);
  assert.strictEqual(gotoClicks, 1, "external goto/vacancy link must be clicked");
  gotoDom.close();

  // DOU's real shape: split-span opener text, form toggled by the __hidden class, short label requested
  for (const attrs of ['id="relogin-link" href="#apply"', 'id="reply-btn-id"']) {
    const p = load(`<head><style>.__hidden{display:none}</style></head><body>
<div class="reply"><a ${attrs}>Відгукнутися<span class="m-hide"> на вакансію</span></a></div>
<form id="replied-id" class="replied __hidden"><div class="textarea"><textarea name="reply"></textarea></div>
<div class="file_upload"><input type="file" name="cv"></div><a class="replied-btn send">Надіслати</a></form></body>`);
    let opens = 0, sends = 0;
    p.w.document.querySelector(".reply a").addEventListener("click", (e) => {
      e.preventDefault(); opens++; p.w.document.getElementById("replied-id").classList.remove("__hidden");
    });
    p.w.document.querySelector(".send").addEventListener("click", () => sends++);
    const res = await p.send({ action: "CLICK_BUTTON", text: "Відгукнутися" });
    assert.strictEqual(res.success, true, attrs);
    assert.strictEqual(opens, 1);
    const opened = await p.send({ action: "GET_JOB_AND_QUESTIONS" });
    assert.ok((opened.questions || []).some((q) => q.label === "reply"), "comment textarea detected");
    assert.strictEqual(sends, 0, "send must never be clicked");
    p.w.close();
  }

  console.log("ok dou opener");
})().catch((e) => { console.error(e); process.exit(1); });
