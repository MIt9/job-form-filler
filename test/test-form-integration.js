const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");

// Runs the REAL content.js + form-helpers.js inside jsdom and talks to it with the same messages the
// background script sends, so scoping, file-input choice, option groups, form state, settle/refill and
// submission detection are tested end to end (not as isolated helpers).
const ext = path.join(__dirname, "..", "extension");
const read = (p) => fs.readFileSync(path.join(ext, p), "utf8");

function load(html, url = "https://example.com/apply", extraStore = {}) {
  const dom = new JSDOM(html, { runScripts: "outside-only", url, pretendToBeVisual: true });
  const w = dom.window;
  let listener = null;
  w.chrome = {
    runtime: { onMessage: { addListener: (fn) => { listener = fn; } }, sendMessage: (m, cb) => cb && cb({}) },
    storage: {
      local: {
        // A stored resume so attachResumeFile works; callback and promise styles are both used by content.js.
        get: (k, cb) => {
          const res = { resumeFile: { base64: "eA==", fileName: "resume.pdf", mimeType: "application/pdf" }, ...extraStore };
          return cb ? cb(res) : Promise.resolve(res);
        }
      }
    }
  };
  w.structuredClone = structuredClone; // jsdom lacks it; withLocale needs it
  // jsdom lacks innerText and CSS.escape.
  Object.defineProperty(w.HTMLElement.prototype, "innerText", {
    get() { return this.textContent; },
    set(v) { this.textContent = v; }
  });
  // jsdom has no DataTransfer and a read-only input.files: minimal stand-ins so attaching a file is observable.
  Object.defineProperty(w.HTMLInputElement.prototype, "files", {
    configurable: true,
    get() { return this.__files || { length: 0 }; },
    set(v) { this.__files = v; }
  });
  w.DataTransfer = class { constructor() { this._f = []; this.items = { add: (f) => this._f.push(f) }; } get files() { return this._f; } };
  w.CSS = w.CSS || {};
  w.CSS.escape = w.CSS.escape || ((s) => String(s).replace(/[^\w-]/g, "\\$&"));
  w.eval(read("shared/default-profile.js"));
  w.eval(read("content/form-helpers.js"));
  w.eval(read("content/content.js"));
  const send = (msg) => new Promise((resolve) => { listener(msg, {}, resolve); });
  return { w, document: w.document, send, close: () => w.close() };
}

(async () => {
  console.log("▶ Testing form scoping, file inputs, option groups, form state, settle/refill, submission...");

  // 1) Only the application form is scanned: login form in the header, footer form and country search are noise.
  {
    const p = load(`<body>
      <header><form action="/login"><input type="email" aria-label="Email address without domain" id="full_email"><input type="password" name="pw"><button>Log in</button></form></header>
      <main><form>
        <label for="fn">First name*</label><input id="fn" name="first_name">
        <label for="em">Email*</label><input id="em" type="email" name="email">
        <div class="iti__dropdown-content"><input id="iti-0__search-input" type="search" placeholder="Search"></div>
        <label for="cv">Resume/CV</label><input id="cv" type="file" accept=".pdf,.doc,.docx">
        <button type="submit">Submit application</button>
      </form></main>
      <footer><form><input aria-label="Email address without domain" name="footer_email"><button>Log in</button></form></footer>
    </body>`);
    const { fields } = await p.send({ action: "GET_FORM_STATE", maxValueLength: 50, includeEmpty: true });
    const labels = fields.map((f) => f.label);
    assert(labels.includes("First name") && labels.includes("Email"), `application fields present, got ${JSON.stringify(labels)}`);
    assert(!labels.some((l) => /without domain|search/i.test(l)), `noise must be excluded, got ${JSON.stringify(labels)}`);
    assert.strictEqual(fields.find((f) => f.label === "First name").required, true); // no required attr, but the label carries a "*" marker
    p.close();
  }

  // 1b) A page with NO application form but an embedded video player (video.js caption settings) and a
  //     "set alert" checkbox: the player's Color/Opacity/Font selects must not show up as form fields.
  {
    const p = load(`<body><main><h1>Senior Software Developer</h1>
      <label><input type="checkbox" name="alert"> Set alert for similar jobs</label></main>
      <div class="video-js vjs-big-play-centered"><div class="vjs-text-track-settings">
        <label>Color</label><select class="vjs-color" id="vjs_select_671"><option>White</option><option>Black</option></select>
        <label>Font Family</label><select id="vjs_select_755"><option>Casual</option><option>Script</option></select>
      </div></div></body>`);
    const { fields } = await p.send({ action: "GET_FORM_STATE", maxValueLength: 50, includeEmpty: true });
    const labels = fields.map((f) => f.label);
    assert(!labels.some((l) => /^(color|font family|opacity)$/i.test(l)), `video player settings must be excluded, got ${JSON.stringify(labels)}`);
    p.close();
  }

  // 1c) LinkedIn Easy Apply modal (TODO-2026-11-17 #1): the opener opens a dialog; fields inside it are scanned,
  //     "Next" advances inside the modal, the final "Submit application" is refused.
  {
    const p = load(`<body>
      <main><h1>Senior Software Engineer</h1><p>We are hiring a senior engineer...</p></main>
      <div id="easy-modal" role="dialog" aria-modal="true">
        <h2>Easy Apply</h2>
        <label for="fn">First name</label><input id="fn" name="first_name">
        <label for="ln">Last name</label><input id="ln" name="last_name">
        <label for="em">Email</label><input id="em" type="email" name="email">
        <button type="button" id="next">Next</button>
        <button type="submit" id="sub">Submit application</button>
      </div>
      <label><input type="checkbox" name="alert">Set alert for similar jobs</label>
    </body>`, "https://www.linkedin.com/jobs/123456/senior-software-engineer");
    const { fields } = await p.send({ action: "GET_FORM_STATE", maxValueLength: 50, includeEmpty: true });
    const labels = fields.map((f) => f.label);
    assert(labels.includes("First name") && labels.includes("Email") && labels.includes("Last name"), `modal fields scanned, got ${JSON.stringify(labels)}`);
    assert(!labels.some((l) => /alert/i.test(l)), `page chrome must not leak into the scan, got ${JSON.stringify(labels)}`);
    const next = await p.send({ action: "CLICK_BUTTON", text: "Next" });
    assert.strictEqual(next.success, true, `Next must advance inside the modal: ${JSON.stringify(next)}`);
    assert.strictEqual((await p.send({ action: "CLICK_BUTTON", text: "Submit application" })).denied, true, "final Submit must stay refused");
    p.close();
  }

  // 1d) Country autofill: an English form gets the canonical English country name; localized spellings
  //     never win there (TODO-2026-11-17 #2).
  {
    const p = load(`<body><form>
      <input id="fn" name="first_name"><label for="em">Email</label><input id="em" type="email" name="email">
      <label for="country">Country</label><input id="country" role="combobox" aria-controls="country-list" aria-expanded="false">
      <div id="country-list" role="listbox">
        <div role="option">Ukraina</div><div role="option">Ukraine</div><div role="option">United States</div>
      </div>
      <button type="submit">Submit</button>
    </form></body>`, "https://www.linkedin.com/jobs/123456/senior-software-engineer");
    const report = await p.send({ action: "AUTOFILL_STATIC", candidateData: { personal: { firstName: "Dmytro", email: "d@example.com", country: "Ukraine" }, localized: { en: { personal: { country: "Ukraina" } } } } });
    const state = (await p.send({ action: "GET_FORM_STATE", maxValueLength: 50, includeEmpty: true })).fields;
    const countryField = state.find((f) => /countr/i.test(f.label));
    assert(countryField && countryField.value === "Ukraine", `English form must get canonical country, got ${JSON.stringify(countryField && countryField.value)} (report: ${JSON.stringify(report)})`);
    p.close();
  }

  // 2) File inputs: "Photo" never becomes the resume; a generic "Attach" is judged by its surrounding question.
  {
    const p = load(`<body><form>
      <div><label for="ph">Photo</label><input id="ph" type="file" accept="image/jpeg,image/png"></div>
      <div><label for="rs">Resume</label><input id="rs" type="file" accept=".pdf,.doc,.docx"></div>
      <div><h4>Resume/CV</h4><button type="button">Attach</button><input id="at" type="file"></div>
      <div><label for="vd">Upload video</label><input id="vd" type="file" accept="video/*"></div>
      <input name="a"><input name="b"><button type="submit">Apply</button>
    </form></body>`);
    const fields = await p.send({ action: "SCAN_FIELDS" });
    const byId = Object.fromEntries(fields.filter((f) => f.type === "file").map((f) => [f.id, f.classification]));
    assert.strictEqual(byId.ph.key, "otherFile", "photo input must not be the resume");
    assert.strictEqual(byId.vd.key, "otherFile", "video input must not be the resume");
    assert.strictEqual(byId.rs.key, "resumeFile");
    assert.strictEqual(byId.rs.fileClass.passed, true);
    assert.strictEqual(byId.at.key, "resumeFile", "generic Attach under a 'Resume/CV' heading is a resume input");
    p.close();

    // Only a photo input on the page: autofill attaches nothing and reports why.
    const q = load(`<body><form><label for="ph">Photo</label><input id="ph" type="file" accept="image/*">
      <label for="n">First name</label><input id="n" name="first_name"><label for="e">Email</label><input id="e" name="email"><button type="submit">Apply</button></form></body>`);
    await q.send({ action: "AUTOFILL_STATIC", candidateData: { personal: { firstName: "Dmytro", email: "d@example.com" } } });
    assert.strictEqual(q.document.getElementById("ph").files.length, 0, "no file attached to the photo input");
    assert.strictEqual(q.document.getElementById("n").value, "Dmytro");
    q.close();

    // "attached" is checked again at the end: an input the page resets after the change event is reported.
    const resumeForm = `<body><form><label for="n">First name</label><input id="n" name="first_name">
      <label for="e">Email</label><input id="e" name="email"><label for="rs">Resume</label><input id="rs" type="file" accept=".pdf"></form></body>`;
    const data = { personal: { firstName: "Dmytro", email: "d@example.com" } };
    const kept = load(resumeForm);
    const keptReport = await kept.send({ action: "AUTOFILL_STATIC", candidateData: data });
    assert.strictEqual(keptReport.resume, "attached");
    assert.strictEqual(keptReport.resumeInputCheck.inputs, 1);
    assert.strictEqual(keptReport.resumeInputCheck.withFile, 1);
    assert.strictEqual(keptReport.resumeNote, undefined);
    kept.close();

    const reset = load(resumeForm);
    reset.document.getElementById("rs").addEventListener("change", (e) => { e.target.__files = null; });
    const resetReport = await reset.send({ action: "AUTOFILL_STATIC", candidateData: data });
    assert.strictEqual(resetReport.resume, "attached", "the existing resume status keeps its meaning");
    assert.strictEqual(resetReport.resumeInputCheck.inputs, 1);
    assert.strictEqual(resetReport.resumeInputCheck.withFile, 0);
    assert.match(resetReport.resumeNote, /input\.files is empty/);
    reset.close();
  }

  // 3) Option labels and groups: one checkbox-group, readable radio options, fill by option text (commas inside labels).
  {
    const p = load(`<body><form>
      <fieldset><legend>In my previous roles I successfully...</legend>
        <label><input type="checkbox" name="exp" value="on"> Led a fully remote, distributed engineering team</label>
        <label><input type="checkbox" name="exp" value="on"> Set the technical direction</label>
        <div><input type="checkbox" id="c3" name="exp" value="on"><label for="c3">Kept writing code</label></div>
      </fieldset>
      <fieldset><legend>I like to be interviewed by</legend>
        <div><input type="radio" id="r1" name="by" value="on"><span>an AI</span></div>
        <div><input type="radio" id="r2" name="by" value="on"><span>real people</span></div>
      </fieldset>
      <input name="x"><button type="submit">Submit</button>
    </form></body>`);
    const fields = await p.send({ action: "SCAN_FIELDS" });
    const cb = fields.find((f) => f.type === "checkbox-group");
    assert(cb, "checkboxes sharing a fieldset become one checkbox-group");
    assert.strictEqual(JSON.stringify(cb.options.map((o) => o.label)), JSON.stringify(["Led a fully remote, distributed engineering team", "Set the technical direction", "Kept writing code"]));
    assert.strictEqual(fields.filter((f) => f.type === "checkbox-group").length, 1);
    const radio = fields.find((f) => f.type === "radio-group");
    assert.strictEqual(JSON.stringify(radio.options.map((o) => o.label)), JSON.stringify(["an AI", "real people"]), "radio options are not on");

    const res = await p.send({
      action: "INJECT_AI_ANSWERS",
      answers: {
        [cb.label]: "Led a fully remote, distributed engineering team\nKept writing code",
        [radio.label]: "real people"
      }
    });
    assert.strictEqual(res.aiFilledCount, 2, JSON.stringify(res));
    const state = (await p.send({ action: "GET_FORM_STATE", maxValueLength: 200, includeEmpty: true })).fields;
    assert.strictEqual(state.find((f) => f.type === "checkbox-group").value, "Led a fully remote, distributed engineering team, Kept writing code");
    assert.strictEqual(state.find((f) => f.type === "radio-group").value, "real people");
    assert.strictEqual(p.document.getElementById("c3").checked, true);
    assert.strictEqual(p.document.querySelectorAll("input[name=exp]:checked").length, 2);
    p.close();
  }

  // 4) Settle + refill: wait while the page "parses the resume", then restore a field the page wiped.
  {
    const p = load(`<body><div id="busy">Parsing your resume. Autofilling key fields...</div><form>
      <label for="n">First name</label><input id="n" name="first_name">
      <label for="e">Email</label><input id="e" type="email" name="email">
      <label for="p">Phone</label><input id="p" type="tel" name="phone">
      <button type="submit">Submit</button></form></body>`);
    const w = p.w;
    w.setTimeout(() => p.document.getElementById("busy").remove(), 600);
    // Simulate Ashby wiping the email shortly after it was filled (once).
    let wiped = false;
    p.document.getElementById("e").addEventListener("input", () => {
      if (wiped || !p.document.getElementById("e").value) return;
      wiped = true;
      w.setTimeout(() => { p.document.getElementById("e").value = ""; }, 200);
    });
    const t0 = Date.now();
    const report = await p.send({ action: "AUTOFILL_STATIC", candidateData: { personal: { firstName: "Dmytro", email: "d@example.com", phone: "+380971234567" } } });
    assert(Date.now() - t0 >= 500, `must wait for the parsing state to clear (took ${Date.now() - t0} ms)`);
    assert.strictEqual(p.document.getElementById("n").value, "Dmytro");
    assert.strictEqual(p.document.getElementById("e").value, "d@example.com", "wiped field is restored");
    assert(report.refilled.some((l) => /email/i.test(l)), `refilled must list Email, got ${JSON.stringify(report.refilled)}`);
    assert(Array.isArray(report.filled) && report.filled.length >= 2);
    p.close();
  }

  // 6) Resume attaches to EVERY confidently identified resume input (Ashby: "Autofill from resume" dropzone AND the
  //    required "Resume" field), never to Photo/Video.
  {
    const p = load(`<body><form>
      <div><label for="az">Autofill from resume</label><input id="az" type="file"></div>
      <label for="n">Name</label><input id="n" name="name">
      <label for="e">Email</label><input id="e" type="email" name="email">
      <div><label for="rs">Resume</label><input id="rs" type="file" required></div>
      <div><label for="ph">Photo</label><input id="ph" type="file" accept="image/*"></div>
      <button type="submit">Submit Application</button></form></body>`);
    await p.send({ action: "AUTOFILL_STATIC", candidateData: { personal: { firstName: "Dmytro", lastName: "Bilukha", email: "d@example.com" } } });
    const len = (id) => p.document.getElementById(id).files.length;
    assert.strictEqual(len("az"), 1, "autofill dropzone gets the resume");
    assert.strictEqual(len("rs"), 1, "the required Resume field also gets the resume");
    assert.strictEqual(len("ph"), 0, "photo input stays empty");
    const state = (await p.send({ action: "GET_FORM_STATE", maxValueLength: 60, includeEmpty: true })).fields;
    assert.strictEqual(state.find((f) => f.label === "Resume").filled, true);
    p.close();
  }

  // 6a) Resume input already holding a file: kept by plain autofill; replaced only by a fresh explicit attach_resume
  //     with a different name; the same name is not re-attached.
  {
    const page = `<body><form><label for="rs">Resume</label><input id="rs" type="file"></form></body>`;
    const cand = { personal: { firstName: "Ann", lastName: "Doe", email: "a@example.com" } };
    const old = { name: "old.pdf" };
    const run = async (store, held, marked = true) => {
      const p = load(page, undefined, store);
      const input = p.document.getElementById("rs");
      if (held) input.__files = [held];
      if (held && marked) input.setAttribute("data-autofill-highlight", "1"); // set by the tool's own earlier attach
      await p.send({ action: "AUTOFILL_STATIC", candidateData: cand });
      const name = input.files[0]?.name;
      p.close();
      return { name, same: input.files[0] === held };
    };
    const fresh = { resumeFile: { base64: "eA==", fileName: "new.pdf", mimeType: "application/pdf", savedAt: Date.now() } };
    assert.strictEqual((await run(fresh, old)).name, "new.pdf", "explicit new resume replaces a different attached file");
    assert.strictEqual((await run(fresh, old, false)).name, "old.pdf", "user-held file (no marker) is never replaced");
    const same = { name: "new.pdf" };
    assert.strictEqual((await run(fresh, same)).same, true, "same file name is left alone");
    assert.strictEqual((await run({}, old)).name, "old.pdf", "no explicit attach keeps the existing file");
    const stale = { resumeFile: { ...fresh.resumeFile, savedAt: Date.now() - 2 * 60 * 60 * 1000 } };
    assert.strictEqual((await run(stale, old)).name, "old.pdf", "stale stored resume never overwrites");
  }

  // 6b) A separate "Cover letter" FILE input (Ashby): empty until attach_cover_letter stored a fresh file; a stale or
  //     missing one is reported with the reason and never attached; the resume input is not touched by it.
  {
    const page = `<body><form>
      <label for="n">Name</label><input id="n" name="name">
      <div><label for="rs">Resume</label><input id="rs" type="file" required></div>
      <div><label for="cl">Cover letter</label><input id="cl" type="file" required></div>
      <button type="submit">Submit Application</button></form></body>`;
    const cand = { personal: { firstName: "Dmytro", lastName: "Bilukha", email: "d@example.com" } };
    const cl = { base64: "eA==", fileName: "cover-letter.pdf", mimeType: "application/pdf" };
    const fresh = load(page, undefined, { coverLetterFile: { ...cl, savedAt: Date.now() } });
    const r1 = await fresh.send({ action: "AUTOFILL_STATIC", candidateData: cand });
    assert.strictEqual(fresh.document.getElementById("cl").files.length, 1, "fresh cover letter attached");
    assert.strictEqual(fresh.document.getElementById("cl").files[0].name, "cover-letter.pdf");
    assert.strictEqual(fresh.document.getElementById("rs").files[0].name, "resume.pdf", "resume input keeps the resume");
    assert.strictEqual(r1.coverLetter, "attached");
    fresh.close();
    for (const [name, store] of [["none stored", {}], ["stale", { coverLetterFile: { ...cl, savedAt: Date.now() - 2 * 60 * 60 * 1000 } }]]) {
      const q = load(page, undefined, store);
      const r2 = await q.send({ action: "AUTOFILL_STATIC", candidateData: cand });
      assert.strictEqual(q.document.getElementById("cl").files.length, 0, `${name}: nothing attached`);
      assert.match(r2.coverLetter.failed, /attach_cover_letter/, name);
      assert.strictEqual(q.document.getElementById("rs").files.length, 1, `${name}: resume still attached`);
      q.close();
    }
  }

  // 5) Submission detection: URL patterns (Teamtailor /connect/dashboard, Recruitee /applied) and page text.
  {
    const neutral = load("<body><h1>Senior Engineer</h1><form><input name='a'><input name='b'><input name='c'></form></body>", "https://x.example/jobs/1/apply");
    assert.strictEqual((await neutral.send({ action: "GET_SUBMISSION_STATUS" })).isSubmitted, false);
    const byUrl = await neutral.send({ action: "GET_SUBMISSION_STATUS", tabUrl: "https://x.teamtailor.com/connect/dashboard" });
    assert.strictEqual(byUrl.isSubmitted, true);
    assert.strictEqual(byUrl.matchedBy, "url");
    for (const u of ["https://x.recruitee.com/o/pm/applied", "https://x.applytojob.com/apply/confirm/AbC?source=LILI", "https://x.com/jobs/thank-you"]) {
      assert.strictEqual((await neutral.send({ action: "GET_SUBMISSION_STATUS", tabUrl: u })).matchedBy, "url", u);
    }
    assert.strictEqual((await neutral.send({ action: "GET_SUBMISSION_STATUS", tabUrl: "https://x.com/success-stories" })).isSubmitted, false, "no false positive on /success-stories");
    neutral.close();

    const text = load("<body><h1>Frontend Engineer</h1><p>Success</p><p>Your application was successfully submitted. We'll contact you if there are next steps.</p></body>");
    const byText = await text.send({ action: "GET_SUBMISSION_STATUS" });
    assert.strictEqual(byText.isSubmitted, true);
    assert.strictEqual(byText.matchedBy, "text");
    text.close();
  }

  // 1f) intl-tel-input (Recruitee): the widget shows +376 -> autofill selects +380 (Ukraine) in its list.
  {
    const mk = () => load(`<body><form>
      <label for="fn">First name</label><input id="fn" name="first_name">
      <label for="em">Email</label><input id="em" type="email" name="email">
      <div class="iti">
        <button type="button" class="iti__selected-country"><span class="iti__selected-dial-code">+376</span></button>
        <ul class="iti__country-list"><li data-dial-code="376">Andorra +376</li><li data-dial-code="380" id="ua">Ukraine +380</li></ul>
        <label for="ph">Phone</label><input id="ph" type="tel" name="phone">
      </div></form></body>`);
    const data = { personal: { firstName: "D", email: "d@example.com", phone: "+380 50 123 4567", phoneCountryCode: "+380", country: "Ukraine" } };
    let p = mk();
    p.document.getElementById("ua").addEventListener("click", () => { p.document.querySelector(".iti__selected-dial-code").textContent = "+380"; });
    await p.send({ action: "AUTOFILL_STATIC", candidateData: data });
    assert.strictEqual(p.document.querySelector(".iti__selected-dial-code").textContent, "+380", "dial code picked from the widget list");
    p.close();
    // list click does not take: fall back to the full +380 number in the tel input
    p = mk();
    await p.send({ action: "AUTOFILL_STATIC", candidateData: data });
    assert(/^\+380\d+$/.test(p.document.getElementById("ph").value), `full number fallback, got ${p.document.getElementById("ph").value}`);
    p.close();
  }

  // 1g) englishLevel picks the closest option; a typed text field with a stale value is overwritten, not "failed";
  //     work authorization is left to the human while the location is "Other"; pre-ticked boxes are flagged;
  //     the variant's saved-resume card is clicked.
  {
    const p = load(`<body><div role="dialog" aria-modal="true"><form>
      <label for="fn">First name</label><input id="fn" name="first_name">
      <label for="em">Email</label><input id="em" type="email" name="email">
      <label for="el">What is your English proficiency?</label>
      <select id="el" name="english"><option value="">Select</option><option>Basic</option><option>Intermediate</option><option>Upper-Intermediate</option><option>Fluent</option></select>
      <label for="loc">Primary work location</label>
      <select id="loc" name="loc"><option value="">Select</option><option selected>Other</option><option>Ukraine</option></select>
      <label for="wa">Are you authorized to work in the selected location?</label>
      <select id="wa" name="wa"><option value="">Select</option><option>Yes</option><option>No</option></select>
      <label for="country">Country</label><input id="country" name="country" value="Ukraina">
      <label><input type="checkbox" id="follow" name="follow" checked> Follow company</label>
      <div class="card" id="card-a">resume-dmytro-bilukha.pdf</div>
      <div class="card" id="card-b">Dmytro-Bilukha-Lead.pdf</div>
    </form></div></body>`);
    let clicked = null;
    for (const c of p.document.querySelectorAll(".card")) c.addEventListener("click", () => { clicked = c.id; });
    const report = await p.send({ action: "AUTOFILL_STATIC", activeProfileKey: "lead", candidateData: {
      personal: { firstName: "D", email: "d@example.com" }, work: { englishLevel: "Upper-Intermediate (B2)" }, legal: { authorizedToWork: true },
      profiles: { lead: { title: "Lead", resumeFileName: "Dmytro-Bilukha-Lead.pdf" } }
    } });
    assert.strictEqual(p.document.getElementById("el").value, "Upper-Intermediate", "closest English level, not the first substring");
    assert.strictEqual(p.document.getElementById("wa").value, "", "authorization not auto-answered while location is Other");
    assert(report.needsHumanDecision.some((x) => /authorized/i.test(x.label)), `needsHumanDecision: ${JSON.stringify(report.needsHumanDecision)}`);
    assert.strictEqual(clicked, "card-b", "saved resume card named by resumeFileName is clicked");
    const state = (await p.send({ action: "GET_FORM_STATE", maxValueLength: 50, includeEmpty: true })).fields;
    assert.strictEqual(state.find((f) => /follow/i.test(f.label)).needsHumanDecision, true, "pre-ticked checkbox flagged");
    const fill = await p.send({ action: "INJECT_AI_ANSWERS", answers: { Country: "Ukraine", country: "Ukraine" } });
    assert.deepStrictEqual(Array.from(fill.failed), [], `overwriting a stale value must not fail: ${JSON.stringify(fill)}`);
    assert.strictEqual(p.document.getElementById("country").value, "Ukraine");
    p.close();
  }

  // 1e) Salary (TODO-2026-11-17 #3): per-profile value, number inputs get ONLY a number in the label's unit.
  {
    const html = `<body><form>
      <label for="fn">First name</label><input id="fn" name="first_name">
      <label for="em">Email</label><input id="em" type="email" name="email">
      <label for="sa">Expected annual salary (USD)</label><input id="sa" type="number" name="salary_annual">
      <label for="sm">Expected monthly salary</label><input id="sm" type="number" name="salary_monthly">
      <label for="st">Salary expectation</label><input id="st" type="text" name="salary_text">
    </form></body>`;
    const data = {
      personal: { firstName: "D", email: "d@example.com" },
      work: { salaryExpectation: "$3,500 per month (B2B contractor)" },
      profiles: { lead: { title: "Lead", salaryExpectation: "$5,000 per month (B2B contractor)" }, ic: { title: "IC" } }
    };
    const run = async (profileKey) => {
      const p = load(html);
      const report = await p.send({ action: "AUTOFILL_STATIC", candidateData: data, activeProfileKey: profileKey });
      const v = (id) => p.document.getElementById(id).value;
      const out = { annual: v("sa"), monthly: v("sm"), text: v("st"), report };
      p.close();
      return out;
    };
    let r = await run("ic"); // no own salary -> global $3,500/month
    assert.strictEqual(r.annual, "42000", `annual number = monthly*12, got ${r.annual}`);
    assert.strictEqual(r.monthly, "3500");
    assert.strictEqual(r.text, "$3,500 per month (B2B contractor)");
    r = await run("lead"); // own $5,000/month
    assert.strictEqual(r.annual, "60000", `lead annual, got ${r.annual}`);
    assert.strictEqual(r.monthly, "5000");
    assert(r.text.startsWith("$5,000"), `lead text, got ${r.text}`);
    assert(r.report.filled.some((f) => f.key === "salary"), "reported as filled only after read-back");
  }

  // 1h) PeopleForce contenteditable rich-text div: currentValue & isFilled read back the written text.
  {
    const p = load(`<body><form>
      <label for="fn">First name</label><input id="fn" name="first_name">
      <label for="cl">Cover letter</label><div id="cl" contenteditable="true" role="textbox"></div>
    </form></body>`);
    const q = await p.send({ action: "GET_JOB_AND_QUESTIONS" });
    const clField = q.questions.find((x) => /cover letter/i.test(x.label));
    assert(clField, "contenteditable field must be detected");
    const fill = await p.send({ action: "INJECT_AI_ANSWERS", answers: { [clField.fieldId]: "Hello PeopleForce!" } });
    assert.strictEqual(fill.applied.length, 1);
    assert.strictEqual(fill.applied[0].readBackValue, "Hello PeopleForce!", "readBackValue reads contenteditable text");
    const state = (await p.send({ action: "GET_FORM_STATE", maxValueLength: 100, includeEmpty: true })).fields;
    const clState = state.find((f) => f.fieldId === clField.fieldId);
    assert.strictEqual(clState.filled, true, "contenteditable must report filled: true");
    assert.strictEqual(clState.value, "Hello PeopleForce!", "get_form_state must return contenteditable text");
    p.close();
  }

  // 1i) Ashby Yes/No toggle-button pairs matched by textContent ("Yes" / "No") without data-option/value/aria-label.
  {
    const p = load(`<body><form>
      <div class="ashby-application-form-question">
        <label>Do you have experience with GraphQL?</label>
        <input type="checkbox" style="display:none">
        <div><button type="button" id="btn-yes">Yes</button><button type="button" id="btn-no">No</button></div>
      </div>
    </form></body>`);
    let yesClicks = 0;
    p.document.getElementById("btn-yes").addEventListener("click", () => yesClicks++);
    const q = await p.send({ action: "GET_JOB_AND_QUESTIONS" });
    const toggleQ = q.questions.find((x) => x.type === "toggle-checkbox-pair");
    assert(toggleQ, "Ashby Yes/No toggle pair must be detected by textContent");
    const fill = await p.send({ action: "INJECT_AI_ANSWERS", answers: { [toggleQ.fieldId]: "Yes" } });
    assert.strictEqual(fill.aiFilledCount, 1);
    assert.strictEqual(yesClicks, 1, "Yes toggle button must be clicked");
    p.close();
  }

  console.log("✔ Form integration tests passed!");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
