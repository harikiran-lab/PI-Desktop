#!/usr/bin/env node
/**
 * Headless LAN WebUI: a real pi-host (host-core + agent sidecar) serving the
 * WebUI with no Electron, driven over HTTP the way the browser page does. Only
 * the model is a loopback fixture.
 *
 * Covers: ready/pairing output, pairing, a foreign Host refused, a trusted
 * origin admitted, projects registered from --projects-root, provider import,
 * session creation, a chat turn whose Bash call needs browser approval, the
 * tool running once in the project, the transcript, and `pi-host webui-code`.
 * Browser Settings: a port-mapped IP Host admitted with no origin list, a
 * provider added and made the default through `/v1/settings` (its key refused
 * over plain HTTP), agent behavior saved, and that provider serving the turn.
 * Remote Hosts: an RACP upgrade on the WebUI port refused for a LAN Host,
 * paired over loopback with a Settings token, listing the browser's session;
 * `pi-host remote-pair` prints a token.
 * Skills and subagents: a global skill and a subagent created in Settings are
 * stored under the Host user's home, a shipped subagent is switched off, and
 * the next turn's system prompt offers the skill.
 *
 * Uses `apps/pi-host/dist/cli.js` by default, or the bundle in
 * PI_HOST_E2E_BUNDLE. Build first: `pnpm --filter "@pi-desktop/pi-host..." build`,
 * `pnpm --filter @pi-desktop/agent-runtime bundle`, `cargo build -p host-core`.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { connect } from "node:net";

import { RacpClient, wsClientTransport } from "../packages/racp/dist/index.js";

const repo = resolve(fileURLToPath(new URL("..", import.meta.url)));
const bundle = process.env.PI_HOST_E2E_BUNDLE;
const cli = bundle ? join(bundle, "pi-host.js") : join(repo, "apps/pi-host/dist/cli.js");
const hostCore = process.env.PI_HOST_CORE_BINARY ?? join(repo, "target/debug/pi-desktop-host-core");
const root = await mkdtemp(join(tmpdir(), "pi-headless-webui-"));
const dataDir = join(root, "data");
const workspace = join(root, "workspace");
const project = join(workspace, "project");
await mkdir(dataDir, { mode: 0o700 });
await mkdir(project, { recursive: true });
await writeFile(join(project, "README.md"), "headless webui fixture\n");
const dnsFixture = fileURLToPath(new URL("./e2e/remote-mvp-dns.mjs", import.meta.url));
const home = join(root, "home");
await mkdir(home, { mode: 0o700 });
// The agent's global skills and subagents live under the user's home: keep the
// run's own home so the developer's real ~/.agents is never read or written.
const env = { ...process.env, HOME: home, USERPROFILE: home, NODE_OPTIONS: `--import=${dnsFixture}`, HTTP_PROXY: "", HTTPS_PROXY: "", ALL_PROXY: "", NO_PROXY: "*", PI_HOST_CORE_BIN: hostCore };

let calls = 0;
let fixtureFailure;
const requestedModels = [];
const systemPrompts = [];
const model = createServer(async (req, res) => {
  try {
    let body = "";
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body);
    calls++;
    requestedModels.push(input.model);
    systemPrompts.push(JSON.stringify(input.messages.filter((message) => message.role === "system" || message.role === "developer")));
    const frame = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({
      id: `webui-${calls}`, object: "chat.completion.chunk", created: 1, model: input.model,
      choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`);
    res.writeHead(200, { "content-type": "text/event-stream" });
    if (calls === 1) {
      frame({ role: "assistant", tool_calls: [{ index: 0, id: "webui-tool-1", type: "function", function: {
        name: "Bash", arguments: JSON.stringify({ command: "printf 'headless-webui\\n' >> WEBUI.txt" }),
      } }] });
      frame({}, "tool_calls");
    } else {
      assert.ok(input.messages.some((message) => message.role === "tool"), "model receives the Bash result");
      frame({ role: "assistant", content: "HEADLESS_WEBUI_OK" });
      frame({}, "stop");
    }
    res.end("data: [DONE]\n\n");
  } catch (error) { fixtureFailure = error; if (!res.headersSent) res.writeHead(500); res.end(); }
});
model.listen(0, "127.0.0.1");
await once(model, "listening");

const TRUSTED = "http://pi-box.test:8080";
let child;
let hostLog = "";

function waitLines(stream, prefixes, timeout = 60_000) {
  return new Promise((resolveLines, reject) => {
    let output = "";
    const found = {};
    const timer = setTimeout(() => reject(new Error(`deadline waiting for ${prefixes.join(", ")}`)), timeout);
    stream.on("data", (chunk) => {
      output += chunk;
      let newline;
      while ((newline = output.indexOf("\n")) >= 0) {
        const line = output.slice(0, newline);
        output = output.slice(newline + 1);
        for (const prefix of prefixes) if (line.startsWith(`${prefix} `)) found[prefix] = JSON.parse(line.slice(prefix.length + 1));
      }
      if (prefixes.every((prefix) => found[prefix])) { clearTimeout(timer); resolveLines(found); }
    });
  });
}

async function run(args, input) {
  const proc = spawn(process.execPath, [cli, ...args], { cwd: dataDir, env, stdio: ["pipe", "pipe", "pipe"] });
  let output = "";
  proc.stdout.on("data", (chunk) => { output += chunk; });
  proc.stderr.resume();
  proc.stdin.end(input ?? "");
  const [code] = await once(proc, "exit");
  return { code, output };
}

/** Raw request so Host can be set, as a port mapping or proxy would. */
/** First response line of a raw RACP-WS upgrade sent with the given Host header. */
function rawUpgrade(port, host) {
  return new Promise((resolveUpgrade, reject) => {
    const socket = connect({ host: "127.0.0.1", port });
    let text = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => { text += chunk; if (text.includes("\r\n")) socket.destroy(); });
    socket.on("error", reject);
    socket.on("close", () => resolveUpgrade(text.split("\r\n")[0]));
    socket.on("connect", () => socket.write([
      "GET /v1/racp/ws HTTP/1.1", `Host: ${host}`, "Connection: Upgrade", "Upgrade: websocket", "Sec-WebSocket-Version: 13",
      "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", "Sec-WebSocket-Protocol: racp.v1", "Authorization: Bearer ppt1.refused", "", "",
    ].join("\r\n")));
  });
}

function raw(port, { method = "GET", path, host, origin, headers = {}, body }) {
  return new Promise((resolveRaw, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, method, path, headers: { Host: host, ...(origin ? { Origin: origin } : {}), ...headers } }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { text += chunk; });
      response.on("end", () => resolveRaw({ status: response.statusCode, headers: response.headers, body: /json/.test(response.headers["content-type"] ?? "") ? JSON.parse(text) : text }));
    });
    req.on("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

function browser(origin) {
  let cookie = "";
  let csrf = "";
  let keys = 0;
  const call = async (method, path, body) => {
    const headers = { Accept: "application/json", Origin: origin };
    if (cookie) headers.Cookie = cookie;
    if (method === "POST") {
      headers["Content-Type"] = "application/json";
      headers["Idempotency-Key"] = `e2e-key-${Date.now()}-${++keys}`;
      if (csrf) headers["X-CSRF-Token"] = csrf;
    }
    const response = await fetch(`${origin}${path}`, { method, headers, body: method === "POST" ? JSON.stringify(body ?? {}) : undefined });
    const set = response.headers.getSetCookie()[0];
    if (set) cookie = set.split(";")[0];
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  return {
    call,
    credentials: () => ({ cookie, csrf }),
    async pair(code) {
      const paired = await call("POST", "/pair", { code, label: "e2e" });
      csrf = (await call("GET", "/v1/me")).body?.csrf ?? "";
      return paired;
    },
  };
}

async function until(read, predicate, label, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await read();
    if (predicate(value)) return value;
    if (Date.now() > deadline) throw new Error(`deadline: ${label}: ${JSON.stringify(value).slice(0, 800)}`);
    await new Promise((done) => setTimeout(done, 250));
  }
}

try {
  child = spawn(process.execPath, [cli, "--data-dir", dataDir, "--port", "0", "--webui", "--webui-port", "0",
    "--webui-origin", TRUSTED, "--projects-root", workspace, "--log-level", "warn"], { cwd: dataDir, env, stdio: ["ignore", "pipe", "pipe"] });
  child.stderr.on("data", (chunk) => { hostLog = (hostLog + chunk).slice(-12_000); });
  const ready = await waitLines(child.stdout, ["PI_HOST_READY", "PI_HOST_WEBUI_READY", "PI_HOST_WEBUI_PAIRING_CODE"]);
  const { port, origin } = ready.PI_HOST_WEBUI_READY;
  assert.match(ready.PI_HOST_WEBUI_PAIRING_CODE.code, /^[0-9]{6}$/);

  // Nothing is readable before pairing; foreign Hosts are refused; the trusted origin is served.
  const phone = browser(origin);
  assert.equal((await phone.call("GET", "/v1/projects")).status, 401);
  assert.equal((await raw(port, { path: "/", host: "evil.test" })).body.code, "FORBIDDEN_ORIGIN");
  assert.equal((await raw(port, { path: "/", host: new URL(TRUSTED).host })).status, 200);
  assert.equal((await phone.pair("000000")).status, 403);
  assert.deepEqual((await phone.pair(ready.PI_HOST_WEBUI_PAIRING_CODE.code)).body, { state: "paired" });

  // A fresh code comes from the running Host over its owner-only admin socket.
  const reissued = await run(["webui-code", "--data-dir", dataDir]);
  assert.equal(reissued.code, 0);
  assert.match(reissued.output, /^PI_HOST_WEBUI_PAIRING_CODE \{"code":"[0-9]{6}"/);

  const projects = (await phone.call("GET", "/v1/projects?q=")).body.items;
  const listed = projects.find((item) => item.label === "project");
  assert.ok(listed, "--projects-root registered the workspace folder");

  const imported = await run(["provider-import", "--data-dir", dataDir], JSON.stringify({ version: 1, providers: [{ sourceId: "webui-fixture", input: {
    name: "WebUI fixture", vendorKey: "openai", type: "native", protocol: "openai", authKind: "none",
    baseUrl: `http://remote-mvp.test:${model.address().port}/v1`, apiStyle: "chat_completions", defaultModelId: "webui-fixture",
    models: [{ id: "webui-fixture", contextWindow: 32768, maxTokens: 2048, thinkingLevels: [], defaultThinkingLevel: null }],
    supportsReasoning: false, supportedThinkingLevels: [],
  } }], defaultModel: { sourceId: "webui-fixture", modelId: "webui-fixture" } }));
  assert.equal(imported.code, 0, imported.output);

  // Browser Settings: the API is offered, a port-mapped IP Host needs no origin list.
  assert.equal((await raw(port, { path: "/", host: "10.20.30.40:8080" })).status, 200);
  const me = (await phone.call("GET", "/v1/me")).body;
  assert.equal(me.settings.transport, "loopback");
  const overview = (await phone.call("GET", "/v1/settings")).body;
  assert.ok("defaultMode" in overview.general, "agent behavior fields listed");
  assert.ok(overview.shells.length > 0, "command shells listed");
  assert.equal((await phone.call("POST", "/v1/settings/general", { infiniteProviderRetry: true })).status, 200);
  assert.equal((await phone.call("GET", "/v1/settings")).body.general.infiniteProviderRetry, true);

  // A typed key over plain HTTP to a LAN name is refused before host-core sees it.
  const { cookie, csrf } = phone.credentials();
  const plainKey = await raw(port, {
    method: "POST", path: "/v1/settings/providers", host: new URL(TRUSTED).host, origin: TRUSTED,
    headers: { Cookie: cookie, "X-CSRF-Token": csrf, "Content-Type": "application/json" },
    body: { preset: "openai", apiKey: "sk-e2e", models: [{ id: "gpt-e2e" }] },
  });
  assert.equal(plainKey.body.code, "INSECURE_TRANSPORT");

  // Add the fixture through Settings and make it the default the session uses.
  const added = await phone.call("POST", "/v1/settings/providers", {
    preset: "custom", name: "Settings fixture", baseUrl: `http://remote-mvp.test:${model.address().port}/v1`,
    apiStyle: "chat_completions", noKey: true, models: [{ id: "settings-fixture", contextWindow: 32768, maxTokens: 2048 }],
  });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  const providerId = added.body.provider.id;
  assert.equal((await phone.call("POST", "/v1/settings/default-model", { providerId, modelId: "settings-fixture" })).status, 200);
  const listedProviders = (await phone.call("GET", "/v1/settings/providers")).body;
  assert.equal(listedProviders.defaultModel.providerId, providerId);
  assert.ok(listedProviders.providers.some((row) => row.name === "WebUI fixture"), "the providers file still imports");

  // Skills and subagents: stored where the headless launch reads them.
  assert.equal(overview.agents, true);
  const skill = await phone.call("POST", "/v1/settings/skills", { name: "Release notes", description: "WEBUI_SKILL_MARKER writes release notes", body: "# Release notes\n\nList the changes.\n" });
  assert.equal(skill.status, 200, JSON.stringify(skill.body));
  assert.ok((await phone.call("GET", "/v1/settings/skills")).body.skills.some((row) => row.id === skill.body.skill.id));
  const subagent = await phone.call("POST", "/v1/settings/subagents", { name: "webui-reviewer", description: "Reviews diffs", body: "Review the diff.", tools: ["Read", "Grep"] });
  assert.equal(subagent.status, 200, JSON.stringify(subagent.body));
  const subagentList = (await phone.call("GET", "/v1/settings/subagents")).body;
  assert.ok(subagentList.subagents.some((row) => row.name === "webui-reviewer"));
  assert.ok(subagentList.builtins.length > 0, "shipped subagents listed");
  const builtin = subagentList.builtins[0].name;
  assert.equal((await phone.call("POST", `/v1/settings/subagents/builtins/${builtin}`, { enabled: false })).status, 200);
  assert.equal((await phone.call("GET", "/v1/settings/subagents")).body.builtins.find((row) => row.name === builtin).enabled, false);
  assert.equal((await phone.call("POST", "/v1/settings/subagents", { name: "x", description: "y", body: "z", tools: ["NotATool"] })).status, 400);

  const created = await phone.call("POST", "/v1/sessions", { projectId: listed.id });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const sessionId = created.body.id;
  const models = (await phone.call("GET", `/v1/sessions/${sessionId}/models`)).body;
  assert.ok(models.items.some((item) => item.modelId === "webui-fixture"), "imported model is offered");
  assert.ok(models.items.some((item) => item.modelId === "settings-fixture"), "model added in Settings is offered");

  const sent = await phone.call("POST", `/v1/sessions/${sessionId}/turns`, { text: "Create the marker file.", queue: false });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));

  const waiting = await until(() => phone.call("GET", `/v1/sessions/${sessionId}`), (view) => view.body?.toolApproval, "tool approval offered");
  const { requestId, turnId } = waiting.body.toolApproval;
  const approved = await phone.call("POST", `/v1/sessions/${sessionId}/tool-approvals/${requestId}`, { turnId, decision: "allow-once" });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));

  const done = await until(() => phone.call("GET", `/v1/sessions/${sessionId}`),
    (view) => view.body?.activeTurnId === null && JSON.stringify(view.body.messages).includes("HEADLESS_WEBUI_OK"), "turn completed");
  assert.ok(done);
  assert.equal(fixtureFailure, undefined);
  assert.equal(calls, 2, "no model request replay");
  assert.deepEqual(requestedModels, ["settings-fixture", "settings-fixture"], "the default chosen in Settings served the turn");
  assert.ok(systemPrompts[0].includes("WEBUI_SKILL_MARKER"), "the skill created in Settings is offered to the turn");
  assert.equal(await readFile(join(project, "WEBUI.txt"), "utf8"), "headless-webui\n", "Bash ran once in the project");

  // Desktop Remote Hosts through the WebUI port: refused over plain LAN HTTP,
  // paired over loopback with a token from Settings, and the browser's
  // conversation is listed over RACP. `pi-host remote-pair` mints one too.
  assert.equal(await rawUpgrade(port, "10.20.30.40:8080"), "HTTP/1.1 403 Forbidden");
  assert.equal((await phone.call("GET", "/v1/settings")).body.remoteHosts.available, true);
  const minted = await phone.call("POST", "/v1/settings/remote-pairing", {});
  assert.equal(minted.status, 200, JSON.stringify(minted.body));
  const racpUrl = `ws://127.0.0.1:${port}${minted.body.path}`;
  const pairing = new RacpClient({ transport: wsClientTransport({ url: racpUrl, token: minted.body.token }), client: { name: "webui-e2e", version: "0.0.0" }, requestTimeoutMs: 30_000 });
  await pairing.connect();
  const device = await pairing.request("connection/pair", { deviceLabel: "e2e desktop" });
  await pairing.close();
  assert.ok(device.deviceToken.startsWith("pdt1."), "pairing through the WebUI port mints a device token");
  const desktop = new RacpClient({ transport: wsClientTransport({ url: racpUrl, token: device.deviceToken }), client: { name: "webui-e2e", version: "0.0.0" }, requestTimeoutMs: 30_000 });
  await desktop.connect();
  const remoteSessions = await desktop.request("session/list");
  await desktop.close();
  assert.ok(remoteSessions.sessions.some((session) => session.id === sessionId), "Remote Host lists the browser conversation");
  const cliPairing = await run(["remote-pair", "--data-dir", dataDir]);
  assert.equal(cliPairing.code, 0, cliPairing.output);
  assert.match(cliPairing.output, /^PI_HOST_PAIRING_TOKEN \{"token":"ppt1\./m);

  assert.equal((await phone.call("POST", "/v1/logout")).status, 200);
  assert.equal((await phone.call("GET", "/v1/me")).status, 401);
  console.log("PASS headless WebUI: ready/pairing output, pairing, origin checks, webui-code, projects root, provider import, browser Settings (provider, default model, behavior, plain-HTTP key refusal, skills, subagents), Remote Hosts through the WebUI port, session, approval, Bash once, transcript, logout");
} catch (error) {
  console.error(error);
  console.error(hostLog);
  if (fixtureFailure) console.error(fixtureFailure);
  process.exitCode = 1;
} finally {
  if (child && child.exitCode === null) {
    const exited = once(child, "exit");
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
    await exited;
    clearTimeout(timer);
  }
  model.closeAllConnections();
  await new Promise((done) => model.close(done));
  await rm(root, { recursive: true, force: true });
}
