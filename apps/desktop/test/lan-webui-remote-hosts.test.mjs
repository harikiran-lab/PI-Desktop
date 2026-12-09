import assert from "node:assert/strict";
import test from "node:test";
import { connect } from "node:net";
import { request } from "node:http";
import { register } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
register(pathToFileURL(join(here, "helpers/ts-import-hooks.mjs")));
const { createLanServer } = await import("../../../packages/lan-webui/src/server.ts");
const { createLanSettings } = await import("../../../packages/lan-webui/src/settings.ts");

const handler = { handle: async () => ({}), subscribe: () => () => {}, mayReveal: async () => false };
const TOKEN = "ppt1.remote-pairing-token-for-tests";

/** A raw WebSocket upgrade; resolves to the first response line, or "closed" when the socket ends silently. */
function upgrade(port, { host, path = "/v1/racp/ws", origin }) {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port });
    let text = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      text += chunk;
      if (text.includes("\r\n")) socket.destroy();
    });
    socket.on("error", () => undefined);
    socket.on("close", () => resolve(text ? text.split("\r\n")[0] : "closed"));
    socket.on("connect", () => {
      socket.write([
        `GET ${path} HTTP/1.1`, `Host: ${host}`, "Connection: Upgrade", "Upgrade: websocket",
        "Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", "Sec-WebSocket-Protocol: racp.v1",
        "Authorization: Bearer ppt1.example",
        ...(origin ? [`Origin: ${origin}`] : []), "", "",
      ].join("\r\n"));
    });
    setTimeout(() => { socket.destroy(); reject(new Error("upgrade timed out")); }, 3000).unref();
  });
}

function send(port, { method = "GET", path, host, cookie, csrf, body }) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, method, path, headers: {
      Host: host, ...(cookie ? { Cookie: cookie } : {}), ...(csrf ? { "X-CSRF-Token": csrf } : {}), ...(body ? { "Content-Type": "application/json" } : {}),
    } }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { text += chunk; });
      response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, json: () => JSON.parse(text) }));
    });
    req.on("error", reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

async function setup(t, { forward = true, pairing = true } = {}) {
  const forwarded = [];
  const minted = [];
  const host = { call: async (method) => (method === "settings.get" ? {} : method === "commandShells.list" ? { choices: [] } : {}) };
  const settings = createLanSettings({
    getHost: () => host,
    instructions: { read: async () => ({ path: "/x", content: "" }), write: async () => undefined },
    ...(pairing ? { remotePairing: async () => { minted.push(TOKEN); return { token: TOKEN, expiresAt: "2030-01-01T00:00:00.000Z" }; } } : {}),
  });
  const server = createLanServer({
    handler, settings, acceptAddressHosts: true, trustedOrigins: ["https://pi.example.com"],
    assets: new Map([["/index.html", { type: "text/html", body: "<p>ok</p>" }]]),
    ...(forward ? { racpUpgrade: (request, socket) => {
      forwarded.push({ url: request.url, host: request.headers.host, authorization: request.headers.authorization });
      socket.end("HTTP/1.1 101 Switching Protocols\r\n\r\n");
    } } : {}),
  });
  const { port } = await server.start("127.0.0.1", 0);
  t.after(() => server.stop());
  const pair = async (hostHeader) => {
    const response = await send(port, { method: "POST", path: "/pair", host: hostHeader, body: { code: server.issueCode().value, label: "test" } });
    const cookie = response.headers["set-cookie"][0].split(";")[0];
    const me = (await send(port, { path: "/v1/me", host: hostHeader, cookie })).json();
    return { cookie, csrf: me.csrf, host: hostHeader };
  };
  const call = (session, method, path, body) => send(port, { method, path, body, host: session.host, cookie: session.cookie, csrf: method === "POST" ? session.csrf : undefined });
  return { port, forwarded, minted, pair, call };
}

test("without a forwarder an upgrade is an ordinary unauthenticated request, as on Desktop", async (t) => {
  const { port, forwarded } = await setup(t, { forward: false });
  assert.equal(await upgrade(port, { host: "localhost:8080" }), "HTTP/1.1 401 Unauthorized");
  assert.equal(forwarded.length, 0);
});

test("Remote Host upgrades pass only over HTTPS or loopback, never plain LAN HTTP", async (t) => {
  const { port, forwarded } = await setup(t);
  assert.equal(await upgrade(port, { host: "192.168.1.5:8080" }), "HTTP/1.1 403 Forbidden");
  assert.equal(await upgrade(port, { host: "rebind.evil.example" }), "HTTP/1.1 403 Forbidden");
  assert.equal(await upgrade(port, { host: "localhost:8080", origin: "http://evil.example" }), "HTTP/1.1 403 Forbidden");
  assert.equal(await upgrade(port, { host: "localhost:8080", path: "/v1/events" }), "HTTP/1.1 404 Not Found");
  assert.equal(forwarded.length, 0);

  assert.equal(await upgrade(port, { host: "localhost:8080" }), "HTTP/1.1 101 Switching Protocols");
  assert.equal(await upgrade(port, { host: "127.0.0.1:18080" }), "HTTP/1.1 101 Switching Protocols");
  assert.equal(await upgrade(port, { host: "pi.example.com" }), "HTTP/1.1 101 Switching Protocols");
  assert.deepEqual(forwarded.map((entry) => entry.host), ["localhost:8080", "127.0.0.1:18080", "pi.example.com"]);
  // The bearer credential is passed through untouched for the RACP listener to check.
  assert.equal(forwarded[0].authorization, "Bearer ppt1.example");
});

test("a pairing token is minted only over HTTPS or loopback", async (t) => {
  const { pair, call, minted } = await setup(t);
  const plain = await pair("192.168.1.5:8080");
  assert.deepEqual((await call(plain, "GET", "/v1/settings")).json().remoteHosts, { available: true, path: "/v1/racp/ws" });
  const refused = await call(plain, "POST", "/v1/settings/remote-pairing", {});
  assert.equal(refused.status, 403);
  assert.equal(refused.json().code, "INSECURE_TRANSPORT");
  assert.equal(minted.length, 0);

  const local = await pair("localhost:8080");
  const issued = (await call(local, "POST", "/v1/settings/remote-pairing", {})).json();
  assert.deepEqual(issued, { token: TOKEN, expiresAt: "2030-01-01T00:00:00.000Z", path: "/v1/racp/ws" });
  assert.equal(minted.length, 1);
});

test("a Host without Remote Hosts reports it and has no pairing route", async (t) => {
  const { pair, call } = await setup(t, { pairing: false });
  const local = await pair("localhost:8080");
  assert.equal((await call(local, "GET", "/v1/settings")).json().remoteHosts.available, false);
  assert.equal((await call(local, "POST", "/v1/settings/remote-pairing", {})).json().code, "NOT_FOUND");
});
