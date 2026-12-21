const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { EventEmitter, once } = require("node:events");
const { createServer } = require("node:http");
const { source } = require("./runtime-fixture.cjs");

function chromeExecutable() {
  const chromeRoot = process.env.ProgramW6432 || process.env.ProgramFiles;
  const edgeRoot = process.env["ProgramFiles(x86)"];
  const chrome = [process.env.CHROME_PATH,
    chromeRoot && path.join(chromeRoot, "Google", "Chrome", "Application", "chrome.exe"),
    edgeRoot && path.join(edgeRoot, "Microsoft", "Edge", "Application", "msedge.exe"),
    "/usr/bin/chromium", "/usr/bin/google-chrome",
  ].find((file) => file && fs.existsSync(file));
  assert.ok(chrome, "Install Chromium or set CHROME_PATH for the layout regression");
  return chrome;
}

const headlessArgs = ["--headless=new", "--no-sandbox", "--disable-gpu",
  "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-background-networking"];

async function loadExtensionPage(t, html) {
  const chrome = chromeExecutable();
  const task = fs.mkdtempSync(path.join(os.tmpdir(), "t3focus-timeline-"));
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "../../browser/manifest.json"), "utf8"));
  const server = createServer((request, response) => {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(html);
  });
  t.after(() => server.close());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  const browser = spawn(chrome, [...headlessArgs, `--user-data-dir=${path.join(task, "profile")}`,
    "--remote-debugging-pipe", "about:blank",
  ], { windowsHide: true, stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  const closed = new Promise((resolve) => browser.once("close", resolve));
  t.after(async () => {
    browser.kill();
    await closed;
  });
  const events = new EventEmitter();
  const send = connect(browser, ({ method, params }) => events.emit(method, params));
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const cdp = (method, params) => send(method, params, sessionId);
  const evaluate = async (expression, contextId) => {
    const response = await cdp("Runtime.evaluate", { expression, contextId, awaitPromise: true, returnByValue: true });
    assert.ok(!response.exceptionDetails, response.exceptionDetails?.exception?.description);
    return response.result.value;
  };

  let isolatedContext;
  events.on("Runtime.executionContextCreated", ({ context }) => {
    if (context.name === "Dio Mode fixture") isolatedContext = context.id;
  });
  await cdp("Runtime.enable");
  await cdp("Page.enable");
  for (const { world, js } of manifest.content_scripts) {
    const isolated = world === "ISOLATED";
    // DevTools creates the same window/DOM separation. Only the extension ID is needed to enable the bridge.
    const runtimeId = isolated ? 'globalThis.chrome = { runtime: { id: "fixture" } };\n' : "";
    await cdp("Page.addScriptToEvaluateOnNewDocument", {
      source: runtimeId + js.map((file) => source(path.basename(file))).join("\n"),
      ...(isolated && { worldName: "Dio Mode fixture" }),
    });
  }
  const loaded = once(events, "Page.loadEventFired");
  const navigation = await cdp("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/local/a` });
  assert.equal(navigation.errorText, undefined);
  await loaded;
  assert.ok(isolatedContext, "Dio Mode must have its own script world");
  assert.equal(await evaluate("typeof T3FocusCore"), "undefined");
  return { evaluate, cdp, isolatedContext };
}

function connect(browser, onEvent) {
  let nextId = 0;
  let pending = "";
  const commands = new Map();
  browser.stdio[4].setEncoding("utf8").on("data", (chunk) => {
    pending += chunk;
    let end;
    while ((end = pending.indexOf("\0")) !== -1) {
      const message = JSON.parse(pending.slice(0, end));
      pending = pending.slice(end + 1);
      const command = commands.get(message.id);
      if (command) {
        commands.delete(message.id);
        if (message.error) command.reject(new Error(message.error.message));
        else command.resolve(message.result);
      } else {
        onEvent(message);
      }
    }
  });
  const fail = (error) => {
    for (const { reject } of commands.values()) reject(error);
    commands.clear();
  };
  browser.on("error", fail);
  browser.on("exit", (code) => fail(new Error("Chromium exited: " + code)));
  browser.stdio[3].on("error", fail);
  return (method, params, sessionId) => new Promise((resolve, reject) => {
    const id = ++nextId;
    commands.set(id, { resolve, reject });
    browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0");
  });
}

module.exports = { chromeExecutable, headlessArgs, loadExtensionPage };
