import assert from "node:assert/strict";
import test from "node:test";
import { request } from "node:http";
import { register } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
register(pathToFileURL(join(here, "helpers/ts-import-hooks.mjs")));
const { createLanServer } = await import("../../../packages/lan-webui/src/server.ts");
const { createLanSettings } = await import("../../../packages/lan-webui/src/settings.ts");

const handler = { handle: async () => ({}), subscribe: () => () => {}, mayReveal: async () => false };
const BUILTINS = [{ name: "explorer", description: "Reads code" }, { name: "fixer", description: "Fixes code" }];

function send(port, { method = "GET", path = "/", body, cookie, csrf }) {
  return new Promise((resolve, reject) => {
    const headers = {
      Host: `127.0.0.1:${port}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(csrf ? { "X-CSRF-Token": csrf } : {}),
    };
    const req = request({ host: "127.0.0.1", port, method, path, headers }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { text += chunk; });
      response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, json: () => JSON.parse(text) }));
    });
    req.on("error", reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

/** An in-memory host-core answering the `skills.*` and `agents.*` RPCs. */
function fakeHost() {
  const skills = new Map();
  const subagents = new Map();
  const disabled = new Set();
  const calls = [];
  const now = "2026-12-09T00:00:00Z";
  const skillRow = ({ body, ...row }) => ({ ...row, source: "user", sizeBytes: body.length, updatedAt: now });
  const subagentRow = ({ body, ...row }) => ({ ...row, updatedAt: now });
  return {
    calls,
    skills,
    subagents,
    disabled,
    async call(method, params = {}) {
      calls.push([method, params]);
      switch (method) {
        case "settings.get": return {};
        case "skills.list": return { skills: [...skills.values()].map(skillRow) };
        case "skills.read": { const row = skills.get(params.id); return row ? { skill: skillRow(row), body: row.body } : { skill: null, body: null }; }
        case "skills.create": {
          const id = params.skill.name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
          if (skills.has(id)) throw Object.assign(new Error("skill already exists"), { errorCode: "SKILL_EXISTS" });
          skills.set(id, { id, ...params.skill });
          return { skill: skillRow(skills.get(id)) };
        }
        case "skills.update": skills.set(params.id, { ...skills.get(params.id), ...params.skill }); return { skill: skillRow(skills.get(params.id)) };
        case "skills.setEnabled": skills.get(params.id).enabled = params.enabled; return { skill: skillRow(skills.get(params.id)) };
        case "skills.remove": return { ok: skills.delete(params.id) };
        case "agents.list": return { subagents: [...subagents.values()].map(subagentRow) };
        case "agents.disabledBuiltins": return { disabled: [...disabled] };
        case "agents.read": { const row = subagents.get(params.id); return row ? { subagent: subagentRow(row), body: row.body } : { subagent: null, body: null }; }
        case "agents.create": {
          if (params.subagent.body.includes("INVALID")) throw Object.assign(new Error("bad document"), { errorCode: "SUBAGENT_INVALID" });
          const id = params.subagent.name;
          subagents.set(id, { id, ...params.subagent });
          return { subagent: subagentRow(subagents.get(id)) };
        }
        case "agents.update": subagents.set(params.id, { ...subagents.get(params.id), ...params.subagent }); return { subagent: subagentRow(subagents.get(params.id)) };
        case "agents.setEnabled": subagents.get(params.id).enabled = params.enabled; return { subagent: subagentRow(subagents.get(params.id)) };
        case "agents.remove": return { ok: subagents.delete(params.id) };
        case "agents.setBuiltinEnabled": if (params.enabled) disabled.delete(params.id); else disabled.add(params.id); return { ok: true };
        default: throw new Error(`unexpected ${method}`);
      }
    },
  };
}

async function setup(t, { agents = true } = {}) {
  const host = fakeHost();
  let changes = 0;
  const api = createLanSettings({
    getHost: () => host,
    providersChanged: () => { changes += 1; },
    version: "9.9.9",
    ...(agents ? { agents: { builtinSubagents: () => BUILTINS } } : {}),
  });
  const server = createLanServer({ handler, acceptAddressHosts: true, settings: api, assets: new Map([["/index.html", { type: "text/html", body: "ok" }]]) });
  const { port } = await server.start("127.0.0.1", 0);
  t.after(() => server.stop());
  const paired = await send(port, { method: "POST", path: "/pair", body: { code: server.issueCode().value, label: "test" } });
  assert.equal(paired.status, 200);
  const cookie = paired.headers["set-cookie"][0].split(";")[0];
  const csrf = (await send(port, { path: "/v1/me", cookie })).json().csrf;
  const call = (method, path, body) => send(port, { method, path, body, cookie, csrf: method === "POST" ? csrf : undefined });
  return { host, call, changes: () => changes };
}

test("without the agents option there are no skill or subagent routes (Desktop)", async (t) => {
  const { host, call } = await setup(t, { agents: false });
  assert.equal((await call("GET", "/v1/settings")).json().agents, false);
  assert.equal((await call("GET", "/v1/settings/skills")).status, 404);
  assert.equal((await call("POST", "/v1/settings/subagents", { name: "x", description: "y", body: "z" })).status, 404);
  assert.equal(host.calls.some(([method]) => method.startsWith("skills.") || method.startsWith("agents.")), false);
});

test("skills: create, read, edit, switch off and delete map to host-core's global skill RPCs", async (t) => {
  const { host, call, changes } = await setup(t);
  assert.equal((await call("GET", "/v1/settings")).json().agents, true);
  const created = await call("POST", "/v1/settings/skills", { name: "Release notes", description: "Writes notes", body: "# Steps\n" });
  assert.equal(created.status, 200);
  const { skill } = created.json();
  assert.equal(skill.enabled, true);
  assert.deepEqual(host.calls.at(-1), ["skills.create", { skill: { name: "Release notes", description: "Writes notes", body: "# Steps\n", level: "global", enabled: true } }]);
  assert.equal((await call("GET", "/v1/settings/skills")).json().skills.length, 1);
  assert.equal((await call("GET", `/v1/settings/skills/${skill.id}`)).json().body, "# Steps\n");

  await call("POST", `/v1/settings/skills/${skill.id}`, { body: "# Changed\n", enabled: false });
  assert.deepEqual(host.calls.slice(-2).map(([method]) => method), ["skills.update", "skills.setEnabled"]);
  assert.equal(host.skills.get(skill.id).body, "# Changed\n");
  assert.equal(host.skills.get(skill.id).enabled, false);

  assert.equal((await call("POST", `/v1/settings/skills/${skill.id}/delete`)).status, 200);
  assert.equal(host.skills.size, 0);
  assert.equal((await call("POST", `/v1/settings/skills/${skill.id}/delete`)).status, 404);
  assert.equal((await call("GET", `/v1/settings/skills/${skill.id}`)).status, 404);
  assert.equal(changes(), 3);
});

test("skills: bad input is refused before host-core, a duplicate is a conflict", async (t) => {
  const { host, call } = await setup(t);
  const before = host.calls.length;
  for (const body of [{ description: "no name", body: "x" }, { name: "No body" }, { name: "Blank", body: "   " }, { name: "a\u0007b", body: "x" }, { name: "x".repeat(121), body: "x" }, { name: "Big", body: "x".repeat(128 * 1024 + 1) }]) {
    assert.equal((await call("POST", "/v1/settings/skills", body)).status, 400, JSON.stringify(body).slice(0, 40));
  }
  assert.equal((await call("POST", "/v1/settings/skills/..%2Fetc", { enabled: false })).status, 400);
  assert.equal((await call("POST", "/v1/settings/skills/abc", {})).status, 400);
  assert.equal(host.calls.length, before);
  assert.equal((await call("POST", "/v1/settings/skills", { name: "Dup", body: "x" })).status, 200);
  assert.equal((await call("POST", "/v1/settings/skills", { name: "Dup", body: "x" })).status, 409);
});

test("subagents: tools, inherit, model pin, thinking and token cap reach agents.* as host-core expects", async (t) => {
  const { host, call } = await setup(t);
  const list = (await call("GET", "/v1/settings/subagents")).json();
  assert.ok(list.tools.includes("Read"));
  assert.deepEqual(list.builtins, BUILTINS.map((builtin) => ({ ...builtin, enabled: true })));

  const created = await call("POST", "/v1/settings/subagents", { name: "reviewer", description: "Reviews diffs", body: "Review carefully.", tools: ["Read", "Read"], inheritTools: true, model: "openai/gpt-4.1", thinkingLevel: "high", maxTokens: 4000 });
  assert.equal(created.status, 200);
  const sent = host.calls.at(-1)[1].subagent;
  assert.deepEqual(sent.tools, ["inherit", "Read"]);
  assert.equal(sent.model, "openai/gpt-4.1");
  assert.equal(sent.maxTokens, 4000);
  const { subagent } = created.json();
  assert.equal(subagent.inheritTools, true);
  assert.deepEqual(subagent.tools, ["Read"]);

  await call("POST", "/v1/settings/subagents/reviewer", { model: "", maxTokens: null, enabled: false });
  assert.equal(host.subagents.get("reviewer").model, "");
  assert.equal(host.subagents.get("reviewer").maxTokens, 0);
  assert.equal(host.subagents.get("reviewer").enabled, false);
  assert.equal((await call("GET", "/v1/settings/subagents/reviewer")).json().body, "Review carefully.");
  assert.equal((await call("POST", "/v1/settings/subagents/reviewer/delete")).status, 200);
  assert.equal(host.subagents.size, 0);
});

test("subagents: unknown tools, bad pins and caps are refused; host-core's refusal is a 400", async (t) => {
  const { host, call } = await setup(t);
  const base = { name: "r", description: "d", body: "b" };
  const before = host.calls.length;
  for (const extra of [{ tools: ["rm-rf"] }, { tools: [] }, { tools: "Read" }, { model: "no-slash" }, { model: "a/b c" }, { thinkingLevel: "ultra" }, { maxTokens: -1 }, { maxTokens: 200_001 }, { maxTokens: 1.5 }, { inheritTools: "yes", tools: ["Read"] }]) {
    assert.equal((await call("POST", "/v1/settings/subagents", { ...base, ...extra })).status, 400, JSON.stringify(extra));
  }
  assert.equal((await call("POST", "/v1/settings/subagents", { name: "r", body: "b" })).status, 400);
  assert.equal(host.calls.length, before);
  assert.equal((await call("POST", "/v1/settings/subagents", { ...base, body: "INVALID" })).status, 400);
});

test("subagents: shipped subagents switch through agents.setBuiltinEnabled; unknown names are 404", async (t) => {
  const { host, call } = await setup(t);
  assert.equal((await call("POST", "/v1/settings/subagents/builtins/fixer", { enabled: false })).status, 200);
  assert.deepEqual(host.calls.at(-1), ["agents.setBuiltinEnabled", { id: "fixer", enabled: false }]);
  const builtins = (await call("GET", "/v1/settings/subagents")).json().builtins;
  assert.equal(builtins.find((builtin) => builtin.name === "fixer").enabled, false);
  assert.equal((await call("POST", "/v1/settings/subagents/builtins/explore", { enabled: false })).status, 404);
  assert.equal((await call("POST", "/v1/settings/subagents/builtins/fixer", { enabled: "no" })).status, 400);
});
