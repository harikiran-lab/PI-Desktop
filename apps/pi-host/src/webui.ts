import { createHash, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { AgentHost, Principal } from "@pi-desktop/agent-host";
import type { RuntimeService } from "@pi-desktop/host-runtime";
import {
  createLanServer,
  createLanSettings,
  createLanStateStore,
  createLanWorkspace,
  getLanOrganization,
  type LanAccess,
  type LanAsset,
  type LanBridge,
  type LanHost,
  type LanSavedState,
} from "@pi-desktop/lan-webui";
import type { AgentEventEnvelope, PendingInteractiveRequests, ToolPermissionRequest } from "@pi-desktop/shared";

import type { HostLogger } from "./logger.js";
import { forwardRacpUpgrade } from "./racp-forward.js";
import type { WebUiAuth } from "./config.js";

/** The owner principal for edge operations the Host performs on its own behalf. */
const WEBUI_OWNER: Principal = { subject: "pi-host-webui", roles: ["owner"], pairedDevice: true };
const MAX_PENDING_INTERACTIVE = 50;

/** Internal operation names; the workspace treats them as opaque channel ids. */
const CHANNELS = {
  sessionCreate: "webui.session.create",
  sessionConfigure: "webui.session.configure",
  sessionRename: "webui.session.rename",
  projectGroupRename: "webui.project.group.rename",
  agentAbort: "webui.agent.abort",
  toolResolvePermission: "webui.tool.resolvePermission",
} as const;

/** File name → content type of every page asset, as the Desktop serves them. */
const ASSET_TYPES: ReadonlyArray<readonly [string, string]> = [
  ["index.html", "text/html; charset=utf-8"],
  ["app.js", "text/javascript; charset=utf-8"],
  ["locale.js", "text/javascript; charset=utf-8"],
  ["kit.js", "text/javascript; charset=utf-8"],
  ["markdown.js", "text/javascript; charset=utf-8"],
  ["model-picker.js", "text/javascript; charset=utf-8"],
  ["attachments.js", "text/javascript; charset=utf-8"],
  ["rail.js", "text/javascript; charset=utf-8"],
  ["compose.js", "text/javascript; charset=utf-8"],
  ["settings.js", "text/javascript; charset=utf-8"],
  ["settings-agents.js", "text/javascript; charset=utf-8"],
  ["styles.css", "text/css; charset=utf-8"],
  ["logo.png", "image/png"],
  ["mascot-dark.gif", "image/gif"],
  ["mascot-light.gif", "image/gif"],
  ["mascot-still-dark.png", "image/png"],
  ["mascot-still-light.png", "image/png"],
];

/** Where the bundle and a source checkout keep the page assets, first hit wins. */
export function webUiAssetCandidates(root = dirname(fileURLToPath(import.meta.url))): string[] {
  return [
    process.env.PI_HOST_WEBUI_ASSETS ?? "",
    join(root, "webui"),
    join(root, "../webui"),
    join(root, "../dist-webui"),
  ].filter(Boolean);
}

/** Read every page asset once; a missing file fails startup instead of serving a broken page. */
/**
 * Marks the page as served by a headless Host, so the pairing screen points
 * to the Host's log and `pi-host webui-code` instead of Desktop's Settings.
 */
export const HEADLESS_PAIRING_META = '<meta name="pi-pairing" content="host-log" />';
/** The PI logo as the tab icon; browsers that still ask for /favicon.ico get the same file. */
export const HEADLESS_ICON_LINK = '<link rel="icon" type="image/png" href="/logo.png" />';

export async function loadWebUiAssets(dir: string): Promise<ReadonlyMap<string, LanAsset>> {
  const assets = new Map<string, LanAsset>();
  for (const [name, type] of ASSET_TYPES) {
    const body = await readFile(join(dir, name));
    let text = type.startsWith("image/") ? null : body.toString("utf8");
    if (name === "index.html" && text !== null) {
      if (!text.includes("</head>")) throw Object.assign(new Error("LAN WebUI index.html has no </head>"), { errorCode: "HOST_BOOTSTRAP_FAILED" });
      text = text.replace("</head>", `    ${HEADLESS_PAIRING_META}\n    ${HEADLESS_ICON_LINK}\n  </head>`);
    }
    assets.set(`/${name}`, { type, body: text ?? body });
  }
  const logo = assets.get("/logo.png");
  if (logo) assets.set("/favicon.ico", logo);
  return assets;
}

export function resolveWebUiAssetsDir(candidates = webUiAssetCandidates()): string {
  for (const candidate of candidates) {
    if (existsSync(join(candidate, "index.html"))) return resolve(candidate);
  }
  throw Object.assign(new Error(`LAN WebUI assets not found; tried ${candidates.join(", ")}`), { errorCode: "HOST_BOOTSTRAP_FAILED" });
}

export type PiHostWebUiOptions = {
  dataDir: string;
  host: string;
  port: number;
  trustedOrigins: readonly string[];
  /** Serve the browser Settings API; off with `--webui-settings off`. */
  settings?: boolean;
  /** Browser sign-in; pairing codes when absent. */
  auth?: WebUiAuth;
  /**
   * Let Desktop Remote Hosts reach the loopback RACP listener through this
   * port (HTTPS or loopback only); off with `--webui-remote-hosts off`.
   */
  remoteHosts?: { racpPort: number; issuePairingToken(): Promise<{ token: string; expiresAt: string }> };
  /** The global AGENTS.md; defaults to the agent runtime's path. */
  globalInstructionsPath?: string;
  assetsDir: string;
  getHost(): LanHost | null;
  getSidecar(): { call(method: string, params?: Record<string, unknown>): Promise<unknown> } | null;
  agentHost: AgentHost;
  runtime: RuntimeService;
  listPendingTools(sessionId: string): Promise<Array<ToolPermissionRequest & { createdAt?: string; expiresAt?: string }>>;
  log: HostLogger;
};

export type PiHostWebUi = {
  origin: string;
  /** Pairing codes are printed only in `pairing` mode. */
  authMode: WebUiAuth["mode"];
  address: { host: string; port: number };
  issueCode(): { value: string; expiresAt: number };
  ingest(envelope: AgentEventEnvelope): void;
  stop(): Promise<void>;
};

/** Compare fixed-length digests so neither length nor content leaks through timing. */
function sameCredential(expected: string, supplied: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();
  return timingSafeEqual(digest(expected), digest(supplied));
}

export function webUiAccess(auth: WebUiAuth): LanAccess | undefined {
  if (auth.mode === "open") return { mode: "open" };
  if (auth.mode !== "password") return undefined;
  const { username, password } = auth;
  // Both are checked every time, so a wrong username costs the same as a wrong password.
  return { mode: "password", verify: (user, pass) => [sameCredential(username, user), sameCredential(password, pass)].every(Boolean) };
}

/** The subagents the agent runtime ships, for their on/off switch in Settings. */
async function shippedSubagents(log: HostLogger): Promise<Array<{ name: string; description: string }>> {
  try {
    const { loadSubagentDefinitions } = await import("@pi-desktop/agent-runtime");
    const { builtins } = await loadSubagentDefinitions(null, { userDocuments: [] });
    return builtins.map(({ name, description }) => ({ name, description }));
  } catch (error) {
    log("warn", "builtin subagents unavailable", { error: String(error) });
    return [];
  }
}

/** The global AGENTS.md every session reads, as Desktop's Instructions page edits it. */
async function globalInstructions(path?: string) {
  const file = path ?? (await import("@pi-desktop/agent-runtime")).globalInstructionPath();
  return {
    async read() {
      try {
        return { path: file, content: await readFile(file, "utf8") };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return { path: file, content: "" };
        throw error;
      }
    },
    async write(content: string) {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content, "utf8");
    },
  };
}

/** Serialize mutations per session, as Desktop's session operations do. */
function sessionOperations() {
  const tails = new Map<string, Promise<void>>();
  return async (sessionId: string): Promise<() => void> => {
    const id = sessionId.trim();
    const previous = tails.get(id) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((done) => {
      release = done;
    });
    const tail = previous.then(() => current);
    tails.set(id, tail);
    await previous;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      release();
      if (tails.get(id) === tail) tails.delete(id);
    };
  };
}

function requireHost(getHost: () => LanHost | null): LanHost {
  const host = getHost();
  if (!host) throw Object.assign(new Error("host unavailable"), { errorCode: "HOST_UNAVAILABLE" });
  return host;
}

/**
 * Serve the LAN WebUI from the headless Host. The edge, pairing and browser
 * workspace are the shared `@pi-desktop/lan-webui` implementation; this module
 * only supplies the Host-side operations Desktop would answer over IPC.
 */
export async function startPiHostWebUi(options: PiHostWebUiOptions): Promise<PiHostWebUi> {
  const { agentHost, runtime, log } = options;
  const acquireSessionOperation = sessionOperations();
  const assets = await loadWebUiAssets(options.assetsDir);

  const bridge: LanBridge = {
    agentHost,
    queue: {
      list: (sessionId) => agentHost.queueEntries(sessionId).map((entry) => ({
        id: entry.turn.id,
        content: entry.content,
        ...(entry.attachments ? { attachments: entry.attachments } : {}),
      })),
      async remove(turnId) {
        await agentHost.cancelTurn(WEBUI_OWNER, turnId);
      },
    },
    async pendingInteractiveRequests(sessionId): Promise<PendingInteractiveRequests> {
      const asks = agentHost.pendingInputRequests(sessionId).slice(0, MAX_PENDING_INTERACTIVE).map((entry) => entry.original);
      const pending = await options.listPendingTools(sessionId);
      return {
        asks,
        permissions: pending.slice(0, MAX_PENDING_INTERACTIVE).map(({ createdAt: _createdAt, expiresAt: _expiresAt, ...request }) => request),
      };
    },
  };

  async function invoke(channel: string, args: unknown[]): Promise<unknown> {
    const host = requireHost(options.getHost);
    switch (channel) {
      case CHANNELS.sessionCreate: {
        const input = (args[0] ?? {}) as { projectPath?: string };
        return host.call("session.create", { ...(input.projectPath ? { projectPath: input.projectPath } : {}), mode: "agent" });
      }
      case CHANNELS.sessionConfigure: {
        const [id, config] = args as [string, Record<string, unknown>];
        const result = await host.call("session.configure", { id, ...config });
        await options.getSidecar()?.call("agent.invalidateCacheWarming", { sessionId: id }).catch(() => undefined);
        return result;
      }
      case CHANNELS.sessionRename: {
        const [id, title] = args as [string, string];
        return host.call("session.rename", { id, title });
      }
      case CHANNELS.projectGroupRename: {
        const { groupId, name } = (args[0] ?? {}) as { groupId?: string; name?: string };
        return host.call("project.group.rename", { groupId, name });
      }
      case CHANNELS.agentAbort: {
        const { sessionId, turnId } = (args[0] ?? {}) as { sessionId: string; turnId?: string };
        // Prompt admission holds the same operation until the sidecar accepted the turn.
        const release = await acquireSessionOperation(sessionId);
        try {
          if (turnId && runtime.activeTurnId(sessionId) !== turnId) return { ok: false, aborted: false };
          await runtime.abort(sessionId, turnId);
          return { ok: true, aborted: true };
        } finally {
          release();
        }
      }
      case CHANNELS.toolResolvePermission: {
        const resolution = (args[0] ?? {}) as { requestId: string; decision: string };
        const resolved = await host.call("permissions.resolve", resolution);
        const decision = resolution.decision;
        try {
          agentHost.settleApprovalExternally(resolution.requestId, {
            ...(decision === "allow-once" || decision === "allow-session" || decision === "deny" ? { decision } : {}),
          });
        } catch (error) {
          log("warn", "agent host settle failed", { error: String(error) });
        }
        return resolved;
      }
      default:
        throw Object.assign(new Error(`unknown WebUI operation ${channel}`), { errorCode: "NOT_FOUND" });
    }
  }

  const organization = getLanOrganization(options.dataDir);
  const workspace = createLanWorkspace({
    dataDir: options.dataDir,
    log: (level, message) => log(level, message),
    getHost: options.getHost,
    getBridge: () => bridge,
    invoke,
    channels: CHANNELS,
    acquireSessionOperation,
    // No discovery cache on a headless Host: list the configured models only.
    readCachedModels: async () => [],
    activeTurns: runtime.activeTurnsView(),
    isTurnDispatchable: (sessionId, turnId) => runtime.isTurnDispatchable(sessionId, turnId),
    organization,
    notifyDesktop: () => undefined,
  });

  // The shipped subagents are fixed for this build; their switch lives in host-core.
  const builtinSubagents = options.settings === false ? [] : await shippedSubagents(log);
  const settings = options.settings === false ? undefined : createLanSettings({
    getHost: options.getHost,
    instructions: await globalInstructions(options.globalInstructionsPath),
    async providersChanged(providerId) {
      await options.getSidecar()?.call("agent.invalidateCacheWarming", providerId ? { providerId } : {}).catch(() => undefined);
    },
    ...(options.remoteHosts ? { remotePairing: options.remoteHosts.issuePairingToken } : {}),
    agents: { builtinSubagents: () => builtinSubagents },
  });

  const store = createLanStateStore(options.dataDir);
  let saved: LanSavedState;
  try {
    saved = store.read();
  } catch (error) {
    // A damaged pairing file is never silently replaced: browsers must pair again
    // only after the owner removes it.
    workspace.dispose();
    throw Object.assign(new Error(`LAN WebUI state is unreadable: ${String(error)}`), { errorCode: "HOST_BOOTSTRAP_FAILED" });
  }
  const sameBinding = saved.binding?.address === options.host && saved.binding.port === options.port;
  const devices = saved.enabled && sameBinding ? saved.devices : [];
  const save = (state: LanSavedState) => {
    store.write(state);
    saved = state;
  };
  const auth: WebUiAuth = options.auth ?? { mode: "pairing" };
  const access = webUiAccess(auth);
  const server = createLanServer({
    handler: workspace,
    assets,
    trustedOrigins: options.trustedOrigins,
    ...(access ? { access } : {}),
    // A container is reached through a port mapping: answer its IP and localhost.
    acceptAddressHosts: true,
    ...(settings ? { settings } : {}),
    ...(options.remoteHosts ? { racpUpgrade: forwardRacpUpgrade(options.remoteHosts.racpPort, log) } : {}),
    pairings: { devices, save: (next) => save({ ...saved, devices: next }) },
  });
  let bound: { address: string; port: number };
  try {
    bound = await server.start(options.host, options.port);
    save({ enabled: true, binding: bound, devices });
  } catch (error) {
    await server.stop();
    workspace.dispose();
    throw error;
  }
  log("info", "lan webui started", { host: bound.address, port: bound.port, trustedOrigins: options.trustedOrigins.length, auth: auth.mode });
  if (auth.mode === "open") {
    log("warn", "lan webui sign-in is off: anyone who reaches this port has full access; expose it only through an authenticating proxy");
  }

  return {
    origin: server.origin() ?? `http://${bound.address}:${bound.port}`,
    address: { host: bound.address, port: bound.port },
    authMode: auth.mode,
    issueCode: () => server.issueCode(),
    ingest(envelope) {
      try {
        workspace.ingest(envelope);
      } catch (error) {
        log("warn", "lan webui ingest failed", { error: String(error) });
      }
    },
    async stop() {
      try {
        await server.stop();
      } finally {
        workspace.dispose();
      }
    },
  };
}
