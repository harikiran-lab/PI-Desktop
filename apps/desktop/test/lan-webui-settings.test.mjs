import assert from "node:assert/strict";
import test from "node:test";
import { request } from "node:http";
import { register } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
register(pathToFileURL(join(here, "helpers/ts-import-hooks.mjs")));
const { createLanServer, isLanAddressHost, isLanLoopbackHost } = await import("../../../packages/lan-webui/src/server.ts");
const { createLanSettings } = await import("../../../packages/lan-webui/src/settings.ts");

const handler = { handle: async () => ({}), subscribe: () => () => {}, mayReveal: async () => false };
const SECRET = "sk-test-secret-value";

/** Raw request: fetch() cannot set Host, which is what a port mapping changes. */
function send(port, { method = "GET", path = "/", host, origin, body, cookie, csrf }) {
  return new Promise((resolve, reject) => {
    const headers = {
      Host: host ?? `127.0.0.1:${port}`,
      ...(origin ? { Origin: origin } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(csrf ? { "X-CSRF-Token": csrf } : {}),
    };
    const req = request({ host: "127.0.0.1", port, method, path, headers }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { text += chunk; });
      response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body: text, json: () => JSON.parse(text) }));
    });
    req.on("error", reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

/** An in-memory host-core answering the provider and settings RPCs the settings API uses. */
function fakeHost() {
  const providers = new Map();
  const secrets = new Map();
  let settings = { defaultMode: "agent", theme: "dark" };
  const calls = [];
  let next = 0;
  const publicRow = (row) => ({ ...row, hasSecret: secrets.has(row.id) });
  const host = {
    calls,
    secrets,
    providers,
    get settings() { return settings; },
    async call(method, params = {}) {
      calls.push([method, params]);
      switch (method) {
        case "settings.get": return { ...settings };
        case "settings.set": settings = { ...settings, ...params }; return { ok: true };
        case "commandShells.list": return { configuredId: null, effective: null, fallback: false, choices: [{ id: "bash", label: "Bash", dialect: "posix", available: true, isDefault: true }] };
        case "providers.list": return { providers: [...providers.values()].map(publicRow) };
        case "providers.get": return { provider: providers.has(params.id) ? publicRow(providers.get(params.id)) : null };
        case "providers.create": {
          const id = `00000000-0000-4000-8000-${String(++next).padStart(12, "0")}`;
          const { secretValue, ...rest } = params;
          providers.set(id, { id, enabled: true, supportsReasoning: false, supportedThinkingLevels: [], ...rest });
          if (secretValue) secrets.set(id, secretValue);
          return { provider: publicRow(providers.get(id)) };
        }
        case "providers.update": {
          const { id, secretValue, ...rest } = params;
          providers.set(id, { ...providers.get(id), ...rest });
          if (secretValue) secrets.set(id, secretValue);
          return { provider: publicRow(providers.get(id)) };
        }
        case "providers.delete": providers.delete(params.id); secrets.delete(params.id); return { ok: true };
        case "providers.testConnection": return { ok: secrets.has(params.id) };
        default: throw new Error(`unexpected ${method}`);
      }
    },
  };
  return host;
}

async function setup(t, { settings = true, trustedOrigins = [], acceptAddressHosts = true } = {}) {
  const host = fakeHost();
  let instructions = "";
  const invalidated = [];
  const api = settings ? createLanSettings({
    getHost: () => host,
    instructions: { read: async () => ({ path: "/x/AGENTS.md", content: instructions }), write: async (content) => { instructions = content; } },
    providersChanged: (id) => { invalidated.push(id); },
    version: "9.9.9",
  }) : undefined;
  const server = createLanServer({
    handler, trustedOrigins, acceptAddressHosts,
    ...(api ? { settings: api } : {}),
    assets: new Map([["/index.html", { type: "text/html", body: "<p>ok</p>" }]]),
  });
  const { port } = await server.start("127.0.0.1", 0);
  t.after(() => server.stop());
  const pair = async (hostHeader = `127.0.0.1:${port}`, origin) => {
    const response = await send(port, { method: "POST", path: "/pair", host: hostHeader, origin, body: { code: server.issueCode().value, label: "test" } });
    assert.equal(response.status, 200);
    const cookie = response.headers["set-cookie"][0].split(";")[0];
    const me = (await send(port, { path: "/v1/me", host: hostHeader, cookie })).json();
    return { cookie, csrf: me.csrf, me, host: hostHeader, origin };
  };
  const call = (session, method, path, body) => send(port, { method, path, body, host: session.host, origin: session.origin, cookie: session.cookie, csrf: method === "POST" ? session.csrf : undefined });
  return { port, host, server, pair, call, invalidated, instructions: () => instructions };
}

const openai = { preset: "openai", apiKey: SECRET, models: [{ id: "gpt-4.1", contextWindow: 1047576, maxTokens: 32768 }] };

test("address hosts: IP literals and localhost, never DNS names", () => {
  for (const ok of ["192.168.1.5:8080", "10.0.0.2", "[::1]:8080", "localhost:9000", "127.0.0.1:1"]) assert.equal(isLanAddressHost(ok), true, ok);
  for (const bad of ["nas.local:8080", "evil.example", "192.168.1.5.nip.io:8080", "", "[zz]:1", "localhost.evil.com"]) assert.equal(isLanAddressHost(bad), false, bad);
  for (const ok of ["localhost:8080", "127.0.0.1:8080", "127.4.5.6", "[::1]:8080"]) assert.equal(isLanLoopbackHost(ok), true, ok);
  for (const bad of ["192.168.1.5:8080", "[::2]:1", "localhost.evil.com"]) assert.equal(isLanLoopbackHost(bad), false, bad);
});

test("a listener without the option keeps answering its bound address only (Desktop)", async (t) => {
  const { port } = await setup(t, { acceptAddressHosts: false, settings: false });
  assert.equal((await send(port, { host: "192.168.1.5:8080" })).json().code, "FORBIDDEN_ORIGIN");
  assert.equal((await send(port, { host: "localhost:8080" })).json().code, "FORBIDDEN_ORIGIN");
});

test("with address hosts, a port-mapped IP or localhost is admitted and a DNS name is not", async (t) => {
  const { port } = await setup(t);
  assert.equal((await send(port, { host: "192.168.1.5:8080" })).status, 200);
  assert.equal((await send(port, { host: "192.168.1.5:8080", origin: "http://192.168.1.5:8080" })).status, 200);
  assert.equal((await send(port, { host: "localhost:3000", origin: "http://localhost:3000" })).status, 200);
  assert.equal((await send(port, { host: "192.168.1.5:8080", origin: "http://evil.example" })).json().code, "FORBIDDEN_ORIGIN");
  assert.equal((await send(port, { host: "192.168.1.5:8080", origin: "https://192.168.1.5:8080" })).json().code, "FORBIDDEN_ORIGIN");
  assert.equal((await send(port, { host: "rebind.evil.example:8080" })).json().code, "FORBIDDEN_ORIGIN");
});

test("without a settings handler there is no settings surface (Desktop)", async (t) => {
  const { pair, call } = await setup(t, { settings: false });
  const session = await pair();
  assert.equal("settings" in session.me, false);
  assert.equal((await call(session, "GET", "/v1/settings")).json().code, "NOT_FOUND");
});

test("settings need a paired device and a CSRF token", async (t) => {
  const { port, pair, host } = await setup(t);
  assert.equal((await send(port, { path: "/v1/settings" })).status, 401);
  const session = await pair();
  const forged = await send(port, { method: "POST", path: "/v1/settings/general", cookie: session.cookie, body: { codemodeEnabled: true } });
  assert.equal(forged.json().code, "CSRF");
  assert.equal(host.calls.some(([method]) => method === "settings.set"), false);
});

test("/v1/me reports the transport the key rule uses", async (t) => {
  const { pair } = await setup(t, { trustedOrigins: ["https://pi.example.com"] });
  assert.equal((await pair("192.168.1.5:8080")).me.settings.transport, "plain");
  assert.equal((await pair("localhost:8080")).me.settings.transport, "loopback");
  assert.equal((await pair("pi.example.com", "https://pi.example.com")).me.settings.transport, "secure");
});

test("an API key is refused over plain LAN HTTP and accepted over loopback or HTTPS", async (t) => {
  const { pair, call, host } = await setup(t, { trustedOrigins: ["https://pi.example.com"] });
  const plain = await pair("192.168.1.5:8080");
  const refused = await call(plain, "POST", "/v1/settings/providers", openai);
  assert.equal(refused.status, 403);
  assert.equal(refused.json().code, "INSECURE_TRANSPORT");
  assert.equal(host.providers.size, 0);

  const local = await pair("localhost:8080");
  const created = await call(local, "POST", "/v1/settings/providers", openai);
  assert.equal(created.status, 200);
  const id = created.json().provider.id;
  assert.equal(host.secrets.get(id), SECRET);
  const row = host.providers.get(id);
  assert.equal(row.vendorKey, "openai");
  assert.equal(row.baseUrl, "https://api.openai.com/v1");
  assert.equal(row.authKind, "api_key_and_base_url");
  assert.deepEqual(row.models.map((model) => model.id), ["gpt-4.1"]);

  // Plain HTTP may still edit everything but the key.
  assert.equal((await call(plain, "POST", `/v1/settings/providers/${id}`, { name: "Work" })).status, 200);
  assert.equal((await call(plain, "POST", `/v1/settings/providers/${id}/key`, { apiKey: "sk-new" })).json().code, "INSECURE_TRANSPORT");

  const secure = await pair("pi.example.com", "https://pi.example.com");
  assert.equal((await call(secure, "POST", `/v1/settings/providers/${id}/key`, { apiKey: "sk-rotated" })).status, 200);
  assert.equal(host.secrets.get(id), "sk-rotated");
});

test("keys and header values never reach the browser", async (t) => {
  const { pair, call } = await setup(t);
  const session = await pair("localhost:8080");
  await call(session, "POST", "/v1/settings/providers", { ...openai, preset: "custom", name: "Proxy", baseUrl: "https://llm.example.com/v1", apiStyle: "chat_completions", headers: { "X-Org": "org-secret" } });
  const listed = await call(session, "GET", "/v1/settings/providers");
  assert.equal(listed.status, 200);
  assert.doesNotMatch(listed.body, /sk-test-secret-value|org-secret/);
  const [row] = listed.json().providers;
  assert.equal(row.hasKey, true);
  assert.deepEqual(row.headerNames, ["X-Org"]);
});

test("the first provider becomes the default, and deleting it moves the default on", async (t) => {
  const { pair, call, host, invalidated } = await setup(t);
  const session = await pair("localhost:8080");
  const first = (await call(session, "POST", "/v1/settings/providers", openai)).json().provider.id;
  assert.equal(host.settings.defaultProviderId, first);
  assert.equal(host.settings.defaultModelId, "gpt-4.1");
  const second = (await call(session, "POST", "/v1/settings/providers", { preset: "anthropic", apiKey: SECRET, models: [{ id: "claude-x" }] })).json().provider.id;
  assert.equal(host.settings.defaultProviderId, first, "an existing default is kept");

  assert.equal((await call(session, "POST", "/v1/settings/default-model", { providerId: second, modelId: "nope" })).json().code, "INVALID_ARGUMENT");
  assert.equal((await call(session, "POST", "/v1/settings/default-model", { providerId: second, modelId: "claude-x" })).status, 200);
  assert.equal(host.settings.defaultProviderId, second);

  assert.equal((await call(session, "POST", `/v1/settings/providers/${second}/delete`, {})).status, 200);
  assert.equal(host.settings.defaultProviderId, first);
  assert.ok(invalidated.includes(second));
});

test("an edit keeps stored model fields the browser does not show", async (t) => {
  const { pair, call, host } = await setup(t);
  const session = await pair("localhost:8080");
  const id = (await call(session, "POST", "/v1/settings/providers", openai)).json().provider.id;
  host.providers.get(id).models[0].supportsImages = true;
  await call(session, "POST", `/v1/settings/providers/${id}`, { models: [{ id: "gpt-4.1", reasoning: true }, { id: "gpt-5" }] });
  const [kept, added] = host.providers.get(id).models;
  assert.equal(kept.supportsImages, true);
  assert.deepEqual(kept.thinkingLevels, ["off", "low", "medium", "high"]);
  assert.equal(added.contextWindow, 128000);
});

test("plugin-owned rows cannot be edited or deleted", async (t) => {
  const { pair, call, host } = await setup(t);
  const session = await pair("localhost:8080");
  const id = (await call(session, "POST", "/v1/settings/providers", openai)).json().provider.id;
  host.providers.get(id).ownerPluginId = "acme.plugin";
  assert.equal((await call(session, "POST", `/v1/settings/providers/${id}`, { name: "x" })).json().code, "PLUGIN_OWNED");
  assert.equal((await call(session, "POST", `/v1/settings/providers/${id}/delete`, {})).json().code, "PLUGIN_OWNED");
  assert.equal(host.providers.has(id), true);
});

test("invalid provider input is rejected before host-core sees it", async (t) => {
  const { pair, call, host } = await setup(t);
  const session = await pair("localhost:8080");
  for (const body of [
    { ...openai, preset: "nope" },
    { ...openai, models: [] },
    { ...openai, models: [{ id: "a" }, { id: "A" }] },
    { ...openai, models: [{ id: "a", contextWindow: -1 }] },
    { ...openai, preset: "custom", baseUrl: "file:///etc/passwd", apiStyle: "chat_completions" },
    { ...openai, preset: "custom", baseUrl: "https://u:p@x.example", apiStyle: "chat_completions" },
    { ...openai, preset: "custom", baseUrl: "https://x.example", apiStyle: "bogus" },
    { ...openai, headers: { Authorization: "Bearer x" } },
    { ...openai, apiKey: undefined },
  ]) {
    assert.equal((await call(session, "POST", "/v1/settings/providers", body)).json().code, "INVALID_ARGUMENT", JSON.stringify(body));
  }
  assert.equal(host.calls.some(([method]) => method === "providers.create"), false);
});

test("agent behavior writes only listed fields with valid values", async (t) => {
  const { pair, call, host } = await setup(t);
  const session = await pair("192.168.1.5:8080");
  const overview = (await call(session, "GET", "/v1/settings")).json();
  assert.equal(overview.version, "9.9.9");
  assert.deepEqual(overview.permissionModes, ["ask", "accept-edits", "auto"]);
  assert.equal(overview.general.defaultMode, "agent");
  assert.equal("theme" in overview.general, false);

  assert.equal((await call(session, "POST", "/v1/settings/general", { codemodeEnabled: true, defaultPermissionMode: "auto" })).status, 200);
  assert.equal(host.settings.codemodeEnabled, true);
  assert.equal(host.settings.defaultPermissionMode, "auto");
  for (const body of [{ theme: "light" }, { defaultPermissionMode: "inherit" }, { defaultMode: "evil" }, { codemodeEnabled: "yes" }, { scheduledTasksEnabled: false }, {}]) {
    assert.equal((await call(session, "POST", "/v1/settings/general", body)).json().code, "INVALID_ARGUMENT", JSON.stringify(body));
  }
  assert.equal(host.settings.theme, "dark");
});

test("global instructions round-trip", async (t) => {
  const { pair, call, instructions } = await setup(t);
  const session = await pair("192.168.1.5:8080");
  assert.equal((await call(session, "POST", "/v1/settings/instructions", { content: "Be terse." })).status, 200);
  assert.equal(instructions(), "Be terse.");
  assert.equal((await call(session, "GET", "/v1/settings/instructions")).json().content, "Be terse.");
});
