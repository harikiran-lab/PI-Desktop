import assert from "node:assert/strict";
import test from "node:test";
import { request } from "node:http";
import { register } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
register(pathToFileURL(join(here, "helpers/ts-import-hooks.mjs")));
const { createLanServer } = await import("../../../packages/lan-webui/src/server.ts");

const handler = { handle: async () => ({}), subscribe: () => () => {}, mayReveal: async () => false };

function send(port, { method = "GET", path, host, origin, cookie, csrf, body }) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, method, path, headers: {
      Host: host ?? `127.0.0.1:${port}`, ...(origin ? { Origin: origin } : {}), ...(cookie ? { Cookie: cookie } : {}),
      ...(csrf ? { "X-CSRF-Token": csrf } : {}), ...(body ? { "Content-Type": "application/json" } : {}),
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

async function setup(t, access, now) {
  const server = createLanServer({
    handler, access, acceptAddressHosts: true, ...(now ? { now } : {}),
    assets: new Map([["/index.html", { type: "text/html", body: "<p>ok</p>" }]]),
  });
  const { port } = await server.start("127.0.0.1", 0);
  t.after(() => server.stop());
  return { port, server };
}

const password = { mode: "password", verify: (user, pass) => user === "hari" && pass === "correct horse" };

test("Desktop keeps pairing only: no /auth and no /login", async (t) => {
  const { port } = await setup(t, undefined);
  assert.equal((await send(port, { path: "/auth" })).status, 404);
  assert.equal((await send(port, { method: "POST", path: "/login", body: { username: "hari", password: "correct horse" } })).status, 404);
});

test("password sign-in issues a device cookie; a wrong password does not", async (t) => {
  const { port } = await setup(t, password);
  assert.deepEqual((await send(port, { path: "/auth" })).json(), { mode: "password" });
  assert.equal((await send(port, { path: "/v1/me" })).status, 401);
  const wrong = await send(port, { method: "POST", path: "/login", body: { username: "hari", password: "nope" } });
  assert.equal(wrong.status, 403);
  assert.equal(wrong.json().code, "LOGIN_FAILED");
  assert.equal(wrong.headers["set-cookie"], undefined);
  const ok = await send(port, { method: "POST", path: "/login", body: { username: "hari", password: "correct horse", label: "Laptop" } });
  assert.equal(ok.status, 200);
  const cookie = ok.headers["set-cookie"][0].split(";")[0];
  const me = (await send(port, { path: "/v1/me", cookie })).json();
  assert.equal(me.auth, "password");
  assert.equal(me.label, "Laptop");
  // Signing out ends the device; the cookie no longer works.
  assert.equal((await send(port, { method: "POST", path: "/v1/logout", cookie, csrf: me.csrf, body: {} })).status, 200);
  assert.equal((await send(port, { path: "/v1/me", cookie })).status, 401);
});

test("repeated failures lock sign-in for the window, then it reopens", async (t) => {
  let time = 1_000_000;
  const { port } = await setup(t, password, () => time);
  for (let i = 0; i < 5; i += 1) assert.equal((await send(port, { method: "POST", path: "/login", body: { username: "x", password: "y" } })).status, 403);
  const locked = await send(port, { method: "POST", path: "/login", body: { username: "hari", password: "correct horse" } });
  assert.equal(locked.status, 429);
  assert.equal(locked.json().code, "RATE_LIMITED");
  time += 61_000;
  assert.equal((await send(port, { method: "POST", path: "/login", body: { username: "hari", password: "correct horse" } })).status, 200);
});

test("a full device list drops the least recently active sign-in", async (t) => {
  let time = 1_000_000;
  const { port } = await setup(t, password, () => time);
  const cookies = [];
  for (let i = 0; i < 17; i += 1) {
    time += 1000;
    const response = await send(port, { method: "POST", path: "/login", body: { username: "hari", password: "correct horse" } });
    assert.equal(response.status, 200);
    cookies.push(response.headers["set-cookie"][0].split(";")[0]);
  }
  assert.equal((await send(port, { path: "/v1/me", cookie: cookies[0] })).status, 401);
  assert.equal((await send(port, { path: "/v1/me", cookie: cookies[16] })).status, 200);
});

test("open access needs no sign-in but keeps the Host and CSRF guards", async (t) => {
  const { port } = await setup(t, { mode: "open" });
  assert.deepEqual((await send(port, { path: "/auth" })).json(), { mode: "open" });
  const me = await send(port, { path: "/v1/me" });
  assert.equal(me.status, 200);
  assert.equal(me.json().auth, "open");
  assert.equal(me.headers["set-cookie"], undefined);
  assert.equal((await send(port, { path: "/v1/me", host: "rebind.evil.example" })).json().code, "FORBIDDEN_ORIGIN");
  assert.equal((await send(port, { method: "POST", path: "/v1/logout", body: {} })).json().code, "CSRF");
  assert.equal((await send(port, { method: "POST", path: "/v1/logout", csrf: me.json().csrf, body: {} })).status, 200);
  assert.equal((await send(port, { path: "/v1/me" })).status, 200, "open access cannot be signed out");
  assert.equal((await send(port, { method: "POST", path: "/login", body: { username: "a", password: "b" } })).status, 404);
});
