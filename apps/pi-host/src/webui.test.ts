import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { resolveConfig } from "./config.js";
import { projectCandidates, registerProjects } from "./projects.js";
import { HEADLESS_PAIRING_META, loadWebUiAssets, resolveWebUiAssetsDir } from "./webui.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pi-host-webui-"));
  dirs.push(dir);
  return dir;
}
const base = { "host-core": "/bin/hc", sidecar: "/s.js" };
const silent = Object.assign(() => undefined, { child: () => () => undefined });

describe("webui config", () => {
  it("is off unless asked for, and defaults to loopback:8080 with no extra origins", () => {
    expect(resolveConfig(base, {}).webui).toBeNull();
    expect(resolveConfig({ ...base, webui: true }, {}).webui).toEqual({ host: "127.0.0.1", port: 8080, trustedOrigins: [], settings: true, remoteHosts: true });
    expect(resolveConfig(base, { PI_HOST_WEBUI: "1" }).webui).not.toBeNull();
    expect(resolveConfig(base, { PI_HOST_WEBUI: "0" }).webui).toBeNull();
  });

  it("reads bind, port and comma-separated origins from flags or env", () => {
    const config = resolveConfig({ ...base, webui: true, "webui-host": "0.0.0.0", "webui-port": "9000", "webui-origin": "https://pi.example.com, http://nas.local:9000" }, {});
    expect(config.webui).toEqual({ host: "0.0.0.0", port: 9000, trustedOrigins: ["https://pi.example.com", "http://nas.local:9000"], settings: true, remoteHosts: true });
    const env = resolveConfig(base, { PI_HOST_WEBUI: "true", PI_HOST_WEBUI_BIND: "0.0.0.0", PI_HOST_WEBUI_PORT: "8081", PI_HOST_WEBUI_ORIGINS: "http://a.local:8081" });
    expect(env.webui).toEqual({ host: "0.0.0.0", port: 8081, trustedOrigins: ["http://a.local:8081"], settings: true, remoteHosts: true });
    expect(() => resolveConfig({ ...base, webui: true, "webui-port": "-1" }, {})).toThrow(/invalid WebUI port/);
  });

  it("serves browser Settings unless the owner turns them off", () => {
    expect(resolveConfig({ ...base, webui: true, "webui-settings": "off" }, {}).webui?.settings).toBe(false);
    expect(resolveConfig(base, { PI_HOST_WEBUI: "1", PI_HOST_WEBUI_SETTINGS: "0" }).webui?.settings).toBe(false);
    expect(resolveConfig(base, { PI_HOST_WEBUI: "1", PI_HOST_WEBUI_SETTINGS: "1" }).webui?.settings).toBe(true);
  });

  it("accepts Desktop Remote Hosts on the WebUI port unless the owner turns them off", () => {
    expect(resolveConfig({ ...base, webui: true, "webui-remote-hosts": "off" }, {}).webui?.remoteHosts).toBe(false);
    expect(resolveConfig(base, { PI_HOST_WEBUI: "1", PI_HOST_WEBUI_REMOTE_HOSTS: "false" }).webui?.remoteHosts).toBe(false);
    expect(resolveConfig(base, { PI_HOST_WEBUI: "1" }).webui?.remoteHosts).toBe(true);
  });

  it("resolves project lists and the projects root", () => {
    const config = resolveConfig({ ...base, project: "/w/a,/w/b", "projects-root": "/workspace" }, {});
    expect(config.projects).toEqual(["/w/a", "/w/b"]);
    expect(config.projectsRoot).toBe("/workspace");
    expect(resolveConfig(base, { PI_HOST_PROJECTS_ROOT: "/workspace" }).projectsRoot).toBe("/workspace");
    expect(resolveConfig(base, {}).projectsRoot).toBeNull();
  });
});

describe("projects", () => {
  it("lists visible direct subfolders of the root after explicit projects", async () => {
    const root = await tempDir();
    await mkdir(join(root, "app"));
    await mkdir(join(root, ".cache"));
    await writeFile(join(root, "notes.txt"), "x");
    expect(await projectCandidates(["/explicit"], root)).toEqual(["/explicit", join(root, "app")]);
    expect(await projectCandidates([], null)).toEqual([]);
  });

  it("registers canonical directories and skips what is missing or not a folder", async () => {
    const root = await tempDir();
    await mkdir(join(root, "real"));
    await symlink(join(root, "real"), join(root, "link"));
    await writeFile(join(root, "file"), "x");
    const calls: Array<[string, unknown]> = [];
    const host = { call: async (method: string, params?: Record<string, unknown>) => { calls.push([method, params]); return {}; } };
    const count = await registerProjects(host, [join(root, "link"), join(root, "missing"), join(root, "file")], silent);
    expect(count).toBe(1);
    expect(calls).toEqual([["projects.create", { path: join(root, "real") }]]);
  });
});

describe("assets", () => {
  it("loads every page asset from the assembled directory", async () => {
    const dir = resolveWebUiAssetsDir([join(import.meta.dirname, "../dist-webui")]);
    const assets = await loadWebUiAssets(dir);
    expect(assets.get("/index.html")?.type).toMatch(/^text\/html/);
    // The pairing screen points to the Host log, not Desktop Settings.
    expect(String(assets.get("/index.html")?.body)).toContain(`${HEADLESS_PAIRING_META}\n  </head>`);
    expect(typeof assets.get("/app.js")?.body).toBe("string");
    expect(assets.get("/mascot-dark.gif")?.body).toBeInstanceOf(Buffer);
    expect(typeof assets.get("/settings.js")?.body).toBe("string");
    expect(assets.size).toBe(16);
    expect(typeof assets.get("/settings-agents.js")?.body).toBe("string");
  });

  it("fails startup when the assets are missing", async () => {
    const empty = await tempDir();
    expect(() => resolveWebUiAssetsDir([empty])).toThrow(/assets not found/);
    await writeFile(join(empty, "index.html"), "<p>");
    await expect(loadWebUiAssets(empty)).rejects.toThrow();
  });
});
