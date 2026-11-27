const assert = require("assert");

// Use a dedicated port so this never collides with a real running bridge-server.
process.env.BRIDGE_PORT = "8766";
process.env.JFF_EXTENSION_IDS = "devid";
const { startBridgeServer, commandTimeoutMs } = require("../server/bridge-server");

console.log("▶ Testing POST /api/command (generic bridge proxy used by mcp-server.js)...");

(async () => {
  const { server } = startBridgeServer();

  try {
    const res = await fetch("http://127.0.0.1:8766/api/command", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command: "GET_ACTIVE_FORM", payload: {} })
    });
    const data = await res.json();

    // No extension connected in this test process, so the route must relay
    // sendToExtension's real error (proving IPC wiring works) instead of 404ing.
    assert.strictEqual(res.status, 500, "Should relay sendToExtension's rejection as HTTP 500");
    assert(
      /No active Chrome Extension connected/.test(data.error),
      "Should surface the real 'extension not connected' error, not a routing 404"
    );

    console.log("✔ /api/command tests passed!");

    // A web page must never reach the bridge (it serves personal data and drives the browser).
    const evil = await fetch("http://127.0.0.1:8766/api/status", { headers: { Origin: "https://evil.example" } });
    assert.strictEqual(evil.status, 403, "Web-page origins must be rejected");
    const status = (origin) => fetch("http://127.0.0.1:8766/api/status", { headers: { Origin: origin } });
    const store = await status("chrome-extension://mldoeaodmjbjmkpnchkhaahpaphoffei");
    assert.strictEqual(store.status, 200, "Web Store extension must be allowed");
    assert.strictEqual(store.headers.get("access-control-allow-origin"), "chrome-extension://mldoeaodmjbjmkpnchkhaahpaphoffei");
    const info = await store.json();
    assert.strictEqual(info.version, require("../package.json").version, "Status reports the real version");
    assert("resumeRepoPath" in info, "Status exposes the resume folder so the MCP server can detect a mismatched bridge");
    assert.strictEqual((await status("chrome-extension://devid")).status, 200, "JFF_EXTENSION_IDS adds an unpacked dev ID");
    assert.strictEqual((await status("chrome-extension://someotherextension")).status, 403, "Other extensions must be rejected");
    console.log("✔ Origin restriction tests passed!");

    // Test open_job_url and focus_tab tool calls and bridge routing
    const { callTool } = require("../server/mcp-server");

    await assert.rejects(
      () => callTool("open_job_url", { url: "chrome://settings" }),
      /Only http: and https: URLs are allowed/
    );
    await assert.rejects(
      () => callTool("open_job_url", { url: "file:///etc/passwd" }),
      /Only http: and https: URLs are allowed/
    );
    await assert.rejects(
      () => callTool("open_job_url", { url: "javascript:alert(1)" }),
      /Only http: and https: URLs are allowed/
    );
    await assert.rejects(
      () => callTool("focus_tab", {}),
      /Either tabId or urlSubstring must be provided/
    );

    // Relay to bridge (IPC wiring check)
    await assert.rejects(
      () => callTool("open_job_url", { url: "https://jobs.lever.co/example/123" }),
      /No active Chrome Extension connected/
    );
    await assert.rejects(
      () => callTool("focus_tab", { urlSubstring: "lever.co" }),
      /No active Chrome Extension connected/
    );

    // Test dedicated HTTP routes
    const openRes = await fetch("http://127.0.0.1:8766/api/open-job-url", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://jobs.lever.co/example/123" })
    });
    assert.strictEqual(openRes.status, 500);

    const focusRes = await fetch("http://127.0.0.1:8766/api/focus-tab", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ urlSubstring: "lever.co" })
    });
    assert.strictEqual(focusRes.status, 500);

    console.log("✔ open_job_url and focus_tab validation and bridge routing tests passed!");

    assert(commandTimeoutMs("AUTOFILL_STATIC") >= 45000, "AUTOFILL_STATIC needs >15s timeout");
    assert(commandTimeoutMs("FILL_FORM") >= 45000, "FILL_FORM needs >15s timeout");
    assert(commandTimeoutMs("INJECT_AI_ANSWERS") >= 45000, "INJECT_AI_ANSWERS needs >15s timeout");
    assert.strictEqual(commandTimeoutMs("OPEN_JOB_URL"), 20000);
    assert.strictEqual(commandTimeoutMs("GET_ACTIVE_FORM"), 15000);
    console.log("✔ Command timeout policy tests passed!");
  } finally {
    server.close();
  }
})();
