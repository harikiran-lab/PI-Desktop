import assert from "node:assert/strict";
import test from "node:test";
import { browser, createLanServer, desktop } from "./helpers/lan-webui-fixture.mjs";

async function setup(t) {
  const fake = desktop();
  const server = createLanServer({ handler: fake.workspace, assets: new Map([["/index.html", { type: "text/html", body: "<p>ok</p>" }]]) });
  const { port } = await server.start("127.0.0.1", 0);
  t.after(async () => {
    await server.stop();
    fake.workspace.dispose();
  });
  const phone = browser(`http://127.0.0.1:${port}`);
  const { value: code } = server.issueCode();
  assert.equal((await phone.request("POST", "/pair", { code, label: "phone" })).status, 200);
  await phone.signIn();
  return { ...fake, phone };
}

const retrying = (attempt, error) => ({
  type: "status",
  status: { sessionId: "s-a1", isRunning: true, pendingToolConfirmations: 0, activity: { phase: "retrying", since: 1, attempt, retryDelayMs: 4000, ...(error ? { error } : {}) } },
});

test("a provider retry wait is shown while the turn runs, then cleared", async (t) => {
  const { phone, workspace } = await setup(t);
  const view = async () => (await phone.request("GET", "/v1/sessions/s-a1")).body;
  assert.equal((await view()).activity, null);

  workspace.ingest({ sessionId: "s-a1", event: retrying(3, { code: "NETWORK_ERROR", message: "Connection error.", networkCode: "ECONNREFUSED", providerStatus: 0 }) });
  assert.deepEqual((await view()).activity, {
    phase: "retrying", attempt: 3, retryDelayMs: 4000, error: { code: "NETWORK_ERROR", message: "Connection error." },
  });

  // Another quiet phase replaces it; the model answering or the turn ending clears it.
  workspace.ingest({ sessionId: "s-a1", event: { type: "status", status: { sessionId: "s-a1", isRunning: true, pendingToolConfirmations: 0, activity: { phase: "waiting-model", since: 2 } } } });
  assert.equal((await view()).activity, null);
  workspace.ingest({ sessionId: "s-a1", event: retrying(4) });
  assert.deepEqual((await view()).activity, { phase: "retrying", attempt: 4, retryDelayMs: 4000 });
  workspace.ingest({ sessionId: "s-a1", event: { type: "agent_end", messageIds: [] } });
  assert.equal((await view()).activity, null);

  // A subagent's retry belongs to its tool row, not the conversation.
  workspace.ingest({ sessionId: "s-a1", parentToolCallId: "t1", event: retrying(1) });
  assert.equal((await view()).activity, null);
});

test("a failed reply carries its error code and a bounded message, never its details", async (t) => {
  const { phone, recorded } = await setup(t);
  recorded.set("s-a1", [
    { id: "u9", role: "user", content: "hello" },
    {
      id: "a9", role: "assistant", content: "", status: "error",
      error: { code: "NETWORK_ERROR", message: `Connection error. ${"x".repeat(2000)}`, details: { route: "direct", baseUrl: "http://10.0.0.5:8080/v1" } },
    },
  ]);
  const items = (await phone.request("GET", "/v1/sessions/s-a1")).body.messages.items;
  const failed = items.find((item) => item.id === "a9");
  assert.equal(failed.role, "assistant");
  assert.equal(failed.text, "");
  assert.equal(failed.error.code, "NETWORK_ERROR");
  assert.ok(failed.error.message.startsWith("Connection error."));
  assert.ok(failed.error.message.length <= 601);
  assert.equal(JSON.stringify(items).includes("10.0.0.5"), false);
  // A reply that succeeded has no error field.
  assert.equal("error" in items.find((item) => item.id === "m2"), false);
});
