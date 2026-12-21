const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

test("toolbar action sends toggle to the clicked tab and tolerates unsupported tabs", async () => {
  let clicked;
  const calls = [];
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../../browser/background.js"), "utf8"), {
    chrome: {
      action: { onClicked: { addListener(fn) { clicked = fn; } } },
      tabs: { async sendMessage(id, message) {
        calls.push([id, message.type]);
        if (id === 9) throw new Error("Receiving end does not exist");
      } },
    },
  });
  await clicked({ id: 7 });
  await assert.doesNotReject(clicked({ id: 9 }));
  await clicked({});
  assert.deepEqual(calls, [[7, "t3f:toggle-popover"], [9, "t3f:toggle-popover"]]);
});

test("Chrome manifest grants loopback-only access and points to the shared runtime", () => {
  const manifest = require("../../browser/manifest.json");
  const matches = ["http://localhost:3773/*", "http://127.0.0.1:3773/*"];
  assert.equal(manifest.name, "Dio Mode");
  assert.equal(manifest.action.default_popup, undefined);
  assert.equal(manifest.background.service_worker, "background.js");
  assert.deepEqual(manifest.host_permissions, matches);
  assert.deepEqual(manifest.content_scripts, [
    { matches, js: ["focus/sidebar-state.js", "focus/timeline-key.js"], world: "MAIN", run_at: "document_start" },
    {
      matches, js: ["focus/core.js", "focus/sidebar.js", "focus/focus.js"], world: "ISOLATED",
      css: ["fonts/vazirmatn.css", "focus/focus.css", "focus/sidebar.css"], run_at: "document_start",
    },
  ]);
  assert.deepEqual(manifest.web_accessible_resources[0].resources, ["fonts/Vazirmatn.woff2"]);
  assert.deepEqual(manifest.web_accessible_resources[0].matches, matches);
});

test("public Focus sources and binary assets contain no private address or machine paths", () => {
  const root = path.resolve(__dirname, "../..");
  const octet = "(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[0-9]{1,2})";
  const privateIpv4 = new RegExp(
    String.raw`(?<![\w.])(?:10\.${octet}|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.${octet}\.${octet}(?!\w|\.\d)`
  );
  const machinePath = /(?:\b[A-Z]:[\\/]+|[\\/](?:Users|home)[\\/]+)[\w.-]/i;
  const utf16 = new TextDecoder("utf-16le");
  for (const directory of ["browser", "runtime/focus", "runtime/fonts", "tests/focus"]) {
    for (const entry of fs.readdirSync(path.join(root, directory), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = path.join(entry.parentPath, entry.name);
      const contents = fs.readFileSync(file);
      for (const value of [contents.toString(), utf16.decode(contents), utf16.decode(contents.subarray(1))]) {
        assert.equal(privateIpv4.test(value), false, path.relative(root, file));
        assert.equal(machinePath.test(value), false, path.relative(root, file));
      }
    }
  }
});
