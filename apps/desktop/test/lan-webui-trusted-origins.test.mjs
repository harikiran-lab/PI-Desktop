import assert from "node:assert/strict";
import test from "node:test";
import { request } from "node:http";
import { register } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
register(pathToFileURL(join(here, "helpers/ts-import-hooks.mjs")));
const { createLanServer, parseLanTrustedOrigin } = await import("../../../packages/lan-webui/src/server.ts");

const handler = { handle: async () => ({}), subscribe: () => () => {}, mayReveal: async () => false };

/** Raw request: fetch() cannot set Host, which is what a port mapping or proxy changes. */
function send(port, { method = "GET", path = "/", host, origin, body }) {
  return new Promise((resolve, reject) => {
    const headers = { Host: host, ...(origin ? { Origin: origin } : {}), ...(body ? { "Content-Type": "application/json" } : {}) };
    const req = request({ host: "127.0.0.1", port, method, path, headers }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { text += chunk; });
      response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body: text }));
    });
    req.on("error", reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

async function setup(t, trustedOrigins) {
  const server = createLanServer({ handler, trustedOrigins, assets: new Map([["/index.html", { type: "text/html", body: "<p>ok</p>" }]]) });
  const { port } = await server.start("127.0.0.1", 0);
  t.after(() => server.stop());
  return { server, port };
}

test("trusted origins accept only a bare http(s) origin", () => {
  assert.deepEqual(parseLanTrustedOrigin("https://pi.example.com"), { origin: "https://pi.example.com", host: "pi.example.com", secure: true });
  assert.deepEqual(parseLanTrustedOrigin("http://nas.local:8080/"), { origin: "http://nas.local:8080", host: "nas.local:8080", secure: false });
  for (const bad of ["pi.example.com", "ftp://pi.example.com", "https://pi.example.com/app", "https://u:p@pi.example.com", "https://pi.example.com/?x=1", "https://pi.example.com/#x", "*"]) {
    assert.throws(() => parseLanTrustedOrigin(bad), /INVALID_ORIGIN/, bad);
  }
});

test("a server refuses to start from an invalid trusted origin", () => {
  assert.throws(() => createLanServer({ handler, assets: new Map(), trustedOrigins: ["https://pi.example.com/path"] }), /INVALID_ORIGIN/);
});

test("a trusted origin's Host is admitted; other Hosts and mismatched Origins stay forbidden", async (t) => {
  const { port } = await setup(t, ["http://nas.local:8080", "https://pi.example.com"]);
  assert.equal((await send(port, { host: "nas.local:8080" })).status, 200);
  assert.equal((await send(port, { host: "nas.local:8080", origin: "http://nas.local:8080" })).status, 200);
  assert.equal((await send(port, { host: "pi.example.com", origin: "https://pi.example.com" })).status, 200);
  // The bound address keeps working.
  assert.equal((await send(port, { host: `127.0.0.1:${port}` })).status, 200);
  // A trusted Host with another trusted origin's Origin, a downgraded scheme or a stranger is refused.
  assert.equal(JSON.parse((await send(port, { host: "nas.local:8080", origin: "https://pi.example.com" })).body).code, "FORBIDDEN_ORIGIN");
  assert.equal(JSON.parse((await send(port, { host: "pi.example.com", origin: "http://pi.example.com" })).body).code, "FORBIDDEN_ORIGIN");
  assert.equal(JSON.parse((await send(port, { host: "evil.example" })).body).code, "FORBIDDEN_ORIGIN");
  assert.equal(JSON.parse((await send(port, { host: "nas.local" })).body).code, "FORBIDDEN_ORIGIN");
});

test("pairing still requires the code, and the cookie is Secure only through an https origin", async (t) => {
  const { server, port } = await setup(t, ["http://nas.local:8080", "https://pi.example.com"]);
  const unpaired = await send(port, { method: "POST", path: "/pair", host: "pi.example.com", origin: "https://pi.example.com", body: { code: "000000", label: "x" } });
  assert.equal(unpaired.status, 403);
  assert.equal((await send(port, { path: "/v1/me", host: "pi.example.com" })).status, 401);

  const secure = await send(port, { method: "POST", path: "/pair", host: "pi.example.com", origin: "https://pi.example.com", body: { code: server.issueCode().value, label: "laptop" } });
  assert.equal(secure.status, 200);
  assert.match(secure.headers["set-cookie"][0], /; Secure$/);
  assert.match(secure.headers["set-cookie"][0], /HttpOnly; SameSite=Strict/);

  const plain = await send(port, { method: "POST", path: "/pair", host: "nas.local:8080", origin: "http://nas.local:8080", body: { code: server.issueCode().value, label: "phone" } });
  assert.equal(plain.status, 200);
  assert.doesNotMatch(plain.headers["set-cookie"][0], /Secure/);
});
