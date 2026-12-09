import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * How browsers sign in to the WebUI: one-time pairing codes (default), a
 * username and password from the environment, or none at all for a Host that
 * only an authenticating proxy (SSO) can reach.
 */
export type WebUiAuth = { mode: "pairing" } | { mode: "password"; username: string; password: string } | { mode: "open" };

const MIN_PASSWORD_LENGTH = 8;

function invalidAuth(message: string): never {
  throw Object.assign(new Error(message), { errorCode: "INVALID_ARGUMENT" });
}

function resolveWebUiAuth(args: CliArgs, env: NodeJS.ProcessEnv): WebUiAuth {
  const mode = String(args["webui-auth"] ?? env.PI_HOST_WEBUI_AUTH ?? "").trim().toLowerCase();
  const username = String(args["webui-username"] ?? env.PI_HOST_WEBUI_USERNAME ?? "").trim();
  const passwordFile = args["webui-password-file"] ?? env.PI_HOST_WEBUI_PASSWORD_FILE;
  let password = env.PI_HOST_WEBUI_PASSWORD ?? "";
  if (typeof passwordFile === "string" && passwordFile) {
    try {
      password = readFileSync(passwordFile, "utf8").replace(/\r?\n$/, "");
    } catch {
      invalidAuth("PI_HOST_WEBUI_PASSWORD_FILE is not readable");
    }
  }
  if (off(mode) || mode === "none") return { mode: "open" };
  if (mode && mode !== "pairing" && mode !== "password" && mode !== "on" && mode !== "true" && mode !== "1") {
    invalidAuth(`invalid WebUI auth mode ${mode}; use pairing, password or off`);
  }
  if (mode === "pairing") return { mode: "pairing" };
  if (!username && !password) {
    if (mode === "password") invalidAuth("PI_HOST_WEBUI_USERNAME and PI_HOST_WEBUI_PASSWORD are required for password sign-in");
    return { mode: "pairing" };
  }
  if (!username || !password) invalidAuth("set both PI_HOST_WEBUI_USERNAME and PI_HOST_WEBUI_PASSWORD (or PI_HOST_WEBUI_PASSWORD_FILE)");
  if (password.length < MIN_PASSWORD_LENGTH) invalidAuth(`PI_HOST_WEBUI_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters`);
  if (username.length > 256 || password.length > 1024) invalidAuth("WebUI username or password is too long");
  return { mode: "password", username, password };
}

export type PiHostConfig = {
  dataDir: string;
  /** Loopback bind address; `pi-host` refuses anything else. */
  host: string;
  /** `0` picks a free port and prints it. */
  port: number;
  hostCoreBinary: string;
  sidecarEntry: string;
  /** The Node executable used for the sidecar; defaults to this process's. */
  nodeBinary: string;
  /** Print a fresh single-use pairing token at start and exit once it is consumed or expired. */
  pair: boolean;
  pairingLifetimeMs: number;
  /** Where the folder picker may browse; defaults to the user's home. */
  browseRoot: string;
  logLevel: "info" | "warn" | "error";
  /** Opt-in LAN WebUI listener; browsers always pair with a one-time code. */
  webui: { host: string; port: number; trustedOrigins: string[]; settings: boolean; remoteHosts: boolean; auth: WebUiAuth } | null;
  /** Project roots registered at start so the WebUI can list them. */
  projects: string[];
  /** Register every direct subdirectory of this folder as a project at start. */
  projectsRoot: string | null;
};

const DEFAULT_PORT = 0;
const DEFAULT_WEBUI_PORT = 8080;

function list(value: unknown): string[] {
  if (typeof value !== "string") return [];
  return value.split(",").map((entry) => entry.trim()).filter(Boolean);
}

function flag(value: unknown): boolean {
  return value === true || value === "true" || value === "1";
}
function off(value: unknown): boolean {
  return value === false || value === "false" || value === "0" || value === "off";
}
const DEFAULT_PAIRING_LIFETIME_MS = 10 * 60 * 1000;

function here(): string {
  return dirname(fileURLToPath(import.meta.url));
}

/** Locations the bundle and a source checkout keep host-core in, first hit wins. */
export function hostCoreCandidates(root = here()): string[] {
  const exe = process.platform === "win32" ? ".exe" : "";
  return [
    process.env.PI_HOST_CORE_BIN ?? "",
    process.env.PI_DESKTOP_HOST_BIN ?? "",
    join(root, `bin/pi-desktop-host-core${exe}`),
    join(root, `../bin/pi-desktop-host-core${exe}`),
    join(root, `../../../target/release/pi-desktop-host-core${exe}`),
    join(root, `../../../target/debug/pi-desktop-host-core${exe}`),
  ].filter(Boolean);
}

export function sidecarCandidates(root = here()): string[] {
  return [
    process.env.PI_HOST_SIDECAR ?? "",
    join(root, "agent-runtime/sidecar.js"),
    join(root, "../agent-runtime/sidecar.js"),
    join(root, "../../../packages/agent-runtime/dist-bundle/sidecar.js"),
    join(root, "../../../packages/agent-runtime/dist/sidecar.js"),
  ].filter(Boolean);
}

function firstExisting(candidates: string[], what: string): string {
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return resolve(candidate);
  }
  throw Object.assign(new Error(`${what} not found; tried ${candidates.join(", ")}`), { errorCode: "HOST_BOOTSTRAP_FAILED" });
}

export type CliArgs = Record<string, string | boolean>;

export function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (!arg.startsWith("--")) continue;
    const eq = arg.indexOf("=");
    if (eq > 0) {
      args[arg.slice(2, eq)] = arg.slice(eq + 1);
      continue;
    }
    const next = argv[index + 1];
    if (next !== undefined && !next.startsWith("--")) {
      args[arg.slice(2)] = next;
      index += 1;
    } else {
      args[arg.slice(2)] = true;
    }
  }
  return args;
}

export function resolveConfig(args: CliArgs, env: NodeJS.ProcessEnv = process.env): PiHostConfig {
  const dataDir = resolve(String(args["data-dir"] ?? env.PI_DESKTOP_DATA_DIR ?? join(homedir(), ".pi-desktop")));
  const port = Number(args.port ?? env.PI_HOST_PORT ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw Object.assign(new Error(`invalid port ${String(args.port ?? env.PI_HOST_PORT)}`), { errorCode: "INVALID_ARGUMENT" });
  }
  const level = String(args["log-level"] ?? env.PI_HOST_LOG_LEVEL ?? "info");
  return {
    dataDir,
    host: String(args.host ?? env.PI_HOST_BIND ?? "127.0.0.1"),
    port,
    hostCoreBinary: args["host-core"] ? resolve(String(args["host-core"])) : firstExisting(hostCoreCandidates(), "host-core binary"),
    sidecarEntry: args.sidecar ? resolve(String(args.sidecar)) : firstExisting(sidecarCandidates(), "agent sidecar entry"),
    nodeBinary: String(args.node ?? env.PI_HOST_NODE ?? process.execPath),
    pair: args.pair === true || args.pair === "true",
    pairingLifetimeMs: Number(args["pairing-lifetime-ms"] ?? DEFAULT_PAIRING_LIFETIME_MS),
    browseRoot: resolve(String(args["browse-root"] ?? env.PI_HOST_BROWSE_ROOT ?? homedir())),
    logLevel: level === "warn" || level === "error" ? level : "info",
    webui: resolveWebUi(args, env),
    projects: list(args.project ?? env.PI_HOST_PROJECTS).map((path) => resolve(path)),
    projectsRoot: args["projects-root"] || env.PI_HOST_PROJECTS_ROOT ? resolve(String(args["projects-root"] ?? env.PI_HOST_PROJECTS_ROOT)) : null,
  };
}

function resolveWebUi(args: CliArgs, env: NodeJS.ProcessEnv): PiHostConfig["webui"] {
  if (!flag(args.webui ?? env.PI_HOST_WEBUI)) return null;
  const port = Number(args["webui-port"] ?? env.PI_HOST_WEBUI_PORT ?? DEFAULT_WEBUI_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw Object.assign(new Error(`invalid WebUI port ${String(args["webui-port"] ?? env.PI_HOST_WEBUI_PORT)}`), { errorCode: "INVALID_ARGUMENT" });
  }
  return {
    host: String(args["webui-host"] ?? env.PI_HOST_WEBUI_BIND ?? "127.0.0.1"),
    port,
    trustedOrigins: list(args["webui-origin"] ?? env.PI_HOST_WEBUI_ORIGINS),
    // Browser Settings are on unless the owner turns them off for this Host.
    settings: !off(args["webui-settings"] ?? env.PI_HOST_WEBUI_SETTINGS),
    // Desktop Remote Hosts through the WebUI port (HTTPS or loopback only).
    remoteHosts: !off(args["webui-remote-hosts"] ?? env.PI_HOST_WEBUI_REMOTE_HOSTS),
    auth: resolveWebUiAuth(args, env),
  };
}
