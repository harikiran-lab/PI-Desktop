import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { isIP, type Socket } from "node:net";
import { RACP_WS_PATH, type LanDevice } from "@pi-desktop/shared";
import { isLanMultipartContentType, MAX_MULTIPART_BYTES, readLanAttachmentPrompt, readRequestBytes, UPLOAD_MESSAGE_ID } from "./multipart.js";
import { LanError, type LanChange, type LanRequest } from "./ports.js";
import type { LanSettingsHandler, LanTransport } from "./settings.js";
import { LABEL_MAX, MAX_DEVICES, type LanPairedDevice } from "./state.js";

export type LanAsset = { type: string; body: string | Uint8Array };
export type LanAccess =
  | { mode: "password"; verify(username: string, password: string): boolean }
  | { mode: "open" };
export type LanServerHandler = {
  handle(request: LanRequest, key: string | null): Promise<unknown>;
  subscribe(listener: (change: LanChange) => void): () => void;
  mayReveal(sessionId: string): Promise<boolean>;
};

const CODE_TTL_MS = 5 * 60_000;
const CODE_ATTEMPTS = 5;
/** Failed logins allowed per window before every login is refused for the rest of it. */
const LOGIN_ATTEMPTS = 5;
const LOGIN_WINDOW_MS = 60_000;
const COOKIE_TTL_SECONDS = 30 * 24 * 60 * 60;
const MAX_BODY = 300 * 1024;
const MAX_IDEMPOTENT = 200;
const MAX_CONCURRENT_UPLOADS = 2;
const HEARTBEAT_MS = 25_000;
const SESSION_COOKIE = "pi_lan";
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

type Device = LanPairedDevice & {
  toolApprovals: boolean;
  streams: Set<ServerResponse>;
  idempotent: Map<string, { fingerprint: string; result: Promise<unknown> }>;
};

const secret = () => randomBytes(32).toString("base64url");
const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
// An open page keeps its CSRF token across restart without persisting a second secret.
const csrfFor = (token: string) => createHmac("sha256", token).update("pi-lan-csrf-v1").digest("base64url");
const liveDevice = (paired: LanPairedDevice): Device => ({
  ...paired,
  toolApprovals: paired.toolApprovals ?? true,
  streams: new Set(),
  idempotent: new Map(),
});

const sameSecret = (a: string, b: string) => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

function cookies(request: IncomingMessage): Map<string, string> {
  const result = new Map<string, string>();
  for (const part of (request.headers.cookie ?? "").split(";")) {
    const index = part.indexOf("=");
    if (index > 0) result.set(part.slice(0, index).trim(), part.slice(index + 1).trim());
  }
  return result;
}

function cookie(name: string, value: string, maxAgeSeconds: number, secure: boolean): string {
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`;
}

/**
 * An extra browser origin the listener answers, for a host reached through a
 * port mapping or a TLS reverse proxy. Only a bare `http(s)://host[:port]`
 * is accepted; anything with a path, query, fragment or credentials is a
 * configuration error, never a broader match.
 */
export function parseLanTrustedOrigin(value: string): { origin: string; host: string; secure: boolean } {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new LanError(400, "INVALID_ORIGIN");
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password ||
    url.pathname !== "/" || url.search || url.hash || value.trim().replace(/\/$/, "") !== url.origin) {
    throw new LanError(400, "INVALID_ORIGIN");
  }
  return { origin: url.origin, host: url.host, secure: url.protocol === "https:" };
}

/** The hostname and port of a `Host` header, with IPv6 brackets kept. */
function splitHost(value: string): { name: string; port: string } | null {
  const match = /^(\[[0-9A-Fa-f:.]+\]|[^:[\]]+)(?::(\d{1,5}))?$/.exec(value);
  return match ? { name: match[1]!.toLowerCase(), port: match[2] ?? "" } : null;
}
const bare = (name: string) => name.replace(/^\[|\]$/g, "");

/**
 * Whether a `Host` names this machine by address rather than by a DNS name:
 * an IP literal or `localhost`. A DNS-rebinding page can only make a browser
 * send the attacker's own hostname, so these names cannot be rebound.
 */
export function isLanAddressHost(value: string): boolean {
  const parts = splitHost(value);
  return Boolean(parts && (parts.name === "localhost" || isIP(bare(parts.name)) !== 0));
}

/** Loopback by name or address: `localhost`, `127.0.0.0/8` or `::1`. */
export function isLanLoopbackHost(value: string): boolean {
  const parts = splitHost(value);
  if (!parts) return false;
  const name = bare(parts.name);
  return name === "localhost" || name === "::1" || (isIP(name) === 4 && name.startsWith("127."));
}

function sendJson(response: ServerResponse, status: number, body: unknown, headers: Record<string, string | string[]> = {}) {
  if (response.headersSent) return;
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...headers,
  });
  response.end(JSON.stringify(body));
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const bytes = await readRequestBytes(request, MAX_BODY);
  if (!bytes.length) return {};
  if (!String(request.headers["content-type"] ?? "").startsWith("application/json")) {
    throw new LanError(415, "UNSUPPORTED_MEDIA_TYPE");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new LanError(400, "INVALID_ARGUMENT");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new LanError(400, "INVALID_ARGUMENT");
  return parsed as Record<string, unknown>;
}

/**
 * Plain-HTTP LAN listener for the browser companion. It owns pairing, device
 * credentials and the event stream; every data operation goes through the
 * workspace handler, which checks that resources belong to the local catalog.
 */
export function createLanServer(options: {
  handler: LanServerHandler;
  assets: ReadonlyMap<string, LanAsset>;
  onChange?: () => void;
  now?: () => number;
  pairings?: { devices: readonly LanPairedDevice[]; save: (devices: LanPairedDevice[]) => void };
  /** Origins besides the bound `http://address:port`; see `parseLanTrustedOrigin`. */
  trustedOrigins?: readonly string[];
  /**
   * Also answer `http://<ip>:<port>` and `http://localhost:<port>` for any
   * port, so a container reached through a port mapping needs no origin list.
   * Off for Desktop, which answers its bound address only.
   */
  acceptAddressHosts?: boolean;
  /** The browser Settings API (`/v1/settings/*`). Absent: no settings routes. */
  settings?: LanSettingsHandler;
  /**
   * Hand an RACP-WS upgrade on `/v1/racp/ws` to the Host, so a Desktop
   * Remote Host can reach it through this port. Admitted only over a
   * trusted `https://` origin (TLS proxy) or a loopback Host (SSH tunnel,
   * local port mapping): the bearer token must never cross plain LAN HTTP
   * (security §5.1). Absent: every upgrade is refused, as before.
   */
  racpUpgrade?: (request: IncomingMessage, socket: Socket, head: Buffer) => void;
  /**
   * How a browser gets in. Absent (Desktop): one-time pairing codes only.
   * `password`: a login form checked by `verify`. `open`: no sign-in at all,
   * for a Host reachable only through an authenticating proxy (SSO).
   */
  access?: LanAccess;
}) {
  const now = options.now ?? Date.now;
  const trusted = (options.trustedOrigins ?? []).map(parseLanTrustedOrigin);
  /** The origin each admitted request matched; decides the cookie's `Secure`. */
  const matchedOrigin = new WeakMap<IncomingMessage, { origin: string; secure: boolean }>();
  let server: Server | null = null;
  let host = "";
  let uploadsInFlight = 0;
  let code: { value: string; expiresAt: number; attempts: number } | null = null;
  let loginFailures: { count: number; since: number } = { count: 0, since: 0 };
  // Open access: every admitted request acts as this one in-memory device.
  const openToken = options.access?.mode === "open" ? secret() : null;
  const openDevice: Device | null = openToken
    ? liveDevice({ id: "open", label: "Open access", lastActiveAt: now(), tokenHash: tokenHash(openToken), expiresAt: Number.MAX_SAFE_INTEGER })
    : null;
  const devices = new Map<string, Device>();
  for (const paired of options.pairings?.devices ?? []) {
    if (paired.expiresAt > now()) devices.set(paired.id, liveDevice(paired));
  }
  const sockets = new Set<Socket>();
  let unsubscribe: (() => void) | null = null;
  let heartbeat: ReturnType<typeof setInterval> | null = null;

  const changed = () => options.onChange?.();

  const deviceFor = (request: IncomingMessage): { device: Device; token: string } | null => {
    if (openDevice && openToken) return { device: openDevice, token: openToken };
    const token = cookies(request).get(SESSION_COOKIE);
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    pruneExpired();
    const hash = tokenHash(token);
    for (const device of devices.values()) {
      if (sameSecret(device.tokenHash, hash)) return { device, token };
    }
    return null;
  };

  function requireDevice(device: Device) {
    if (device === openDevice) return;
    if (devices.get(device.id) !== device || device.expiresAt <= now()) throw new LanError(401, "UNAUTHORIZED");
  }

  /**
   * DNS rebinding and cross-site request guard; not a TLS check. The Host
   * header picks one expected origin (the bound address, or a configured
   * trusted origin), and a browser Origin, when sent, must equal it exactly.
   */
  const sameOrigin = (request: IncomingMessage) => {
    const requested = request.headers.host;
    const expected = requested === host
      ? { origin: `http://${host}`, secure: false }
      : trusted.find((candidate) => candidate.host === requested)
        ?? (options.acceptAddressHosts && requested && isLanAddressHost(requested) ? { origin: `http://${requested}`, secure: false } : undefined);
    if (!requested || !expected) return false;
    const origin = request.headers.origin;
    if (origin !== undefined && origin !== expected.origin) return false;
    matchedOrigin.set(request, expected);
    return true;
  };
  const secureCookie = (request: IncomingMessage) => matchedOrigin.get(request)?.secure === true;
  const transport = (request: IncomingMessage): LanTransport =>
    secureCookie(request) ? "secure" : isLanLoopbackHost(request.headers.host ?? "") ? "loopback" : "plain";

  /** Devices that may hold event streams: the paired ones, plus open access. */
  const listening = (): Device[] => (openDevice ? [...devices.values(), openDevice] : [...devices.values()]);

  function closeStreams(device: Device) {
    for (const stream of device.streams) stream.end();
    device.streams.clear();
  }

  function pruneExpired() {
    const time = now();
    for (const device of devices.values()) {
      if (device.expiresAt > time) continue;
      devices.delete(device.id);
      closeStreams(device);
    }
  }

  function saveDevices(next: Iterable<LanPairedDevice>) {
    options.pairings?.save(Array.from(next, ({ id, label, lastActiveAt, tokenHash, expiresAt, toolApprovals }) => (
      { id, label, lastActiveAt, tokenHash, expiresAt, toolApprovals }
    )));
  }

  function removeDevice(device: Device) {
    saveDevices([...devices.values()].filter(({ id }) => id !== device.id));
    devices.delete(device.id);
    closeStreams(device);
    changed();
  }

  function expireCode() {
    if (code && code.expiresAt <= now()) code = null;
  }

  async function pair(request: IncomingMessage, response: ServerResponse) {
    const body = await readBody(request);
    expireCode();
    const supplied = typeof body.code === "string" ? body.code.trim() : "";
    const label = (typeof body.label === "string" ? body.label.trim() : "").slice(0, LABEL_MAX) || "Browser";
    if (!code) throw new LanError(403, "PAIRING_CLOSED");
    if (!sameSecret(code.value, supplied)) {
      code.attempts += 1;
      if (code.attempts >= CODE_ATTEMPTS) {
        code = null;
        changed();
      }
      throw new LanError(403, "PAIRING_FAILED");
    }
    pruneExpired();
    if (devices.size >= MAX_DEVICES) throw new LanError(429, "RATE_LIMITED");
    // Save before consuming the code or issuing the cookie, without an async gap.
    issueDevice(request, response, label, () => {
      code = null;
    });
  }

  function issueDevice(request: IncomingMessage, response: ServerResponse, label: string, beforeSet: () => void = () => undefined) {
    const token = secret();
    const lastActiveAt = now();
    const device = liveDevice({
      id: randomUUID(), label, lastActiveAt, tokenHash: tokenHash(token), expiresAt: lastActiveAt + COOKIE_TTL_SECONDS * 1000,
    });
    saveDevices([...devices.values(), device]);
    beforeSet();
    devices.set(device.id, device);
    changed();
    sendJson(response, 200, { state: "paired" }, { "Set-Cookie": cookie(SESSION_COOKIE, token, COOKIE_TTL_SECONDS, secureCookie(request)) });
  }

  /**
   * Username and password sign-in. Failures are counted for the whole Host,
   * not per address (a proxy hides addresses), and lock every login for the
   * rest of the window. A full device list drops the least recently active
   * sign-in instead of refusing, since each browser signs in on its own.
   */
  async function login(request: IncomingMessage, response: ServerResponse) {
    const access = options.access;
    if (access?.mode !== "password") throw new LanError(404, "NOT_FOUND");
    const body = await readBody(request);
    const time = now();
    if (time - loginFailures.since >= LOGIN_WINDOW_MS) loginFailures = { count: 0, since: time };
    if (loginFailures.count >= LOGIN_ATTEMPTS) throw new LanError(429, "RATE_LIMITED");
    const username = typeof body.username === "string" ? body.username : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (username.length > 256 || password.length > 1024 || !access.verify(username, password)) {
      loginFailures.count += 1;
      throw new LanError(403, "LOGIN_FAILED");
    }
    const label = (typeof body.label === "string" ? body.label.trim() : "").slice(0, LABEL_MAX) || "Browser";
    pruneExpired();
    while (devices.size >= MAX_DEVICES) {
      const oldest = [...devices.values()].sort((a, b) => a.lastActiveAt - b.lastActiveAt)[0];
      if (!oldest) break;
      removeDevice(oldest);
    }
    issueDevice(request, response, label);
  }

  function events(device: Device, request: IncomingMessage, response: ServerResponse, sessionFilter: string | null) {
    response.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
      "X-Content-Type-Options": "nosniff",
    });
    response.write(": open\n\n");
    device.streams.add(response);
    const remove = () => device.streams.delete(response);
    request.on("close", remove);
    response.on("close", remove);
    (response as ServerResponse & { lanSession?: string | null }).lanSession = sessionFilter;
  }

  async function broadcast(change: LanChange) {
    if (!listening().some((device) => device.streams.size)) return;
    const reveal = change.sessionId && await options.handler.mayReveal(change.sessionId).catch(() => false);
    pruneExpired();
    const data = reveal ? { sessionId: change.sessionId } : {};
    for (const device of listening()) {
      for (const stream of device.streams) {
        const filter = (stream as ServerResponse & { lanSession?: string | null }).lanSession ?? null;
        if (filter && change.sessionId !== filter) continue;
        if (filter && !reveal) continue;
        stream.write(`event: change\ndata: ${JSON.stringify(data)}\n\n`);
      }
    }
  }

  async function api(request: IncomingMessage, response: ServerResponse, url: URL) {
    const paired = deviceFor(request);
    if (!paired) throw new LanError(401, "UNAUTHORIZED");
    const { device, token } = paired;
    device.lastActiveAt = now();
    const method = request.method === "POST" ? "POST" : "GET";
    if (url.pathname === "/v1/me" && method === "GET") {
      // Compatibility metadata for already-open browser tabs; not per-device grants.
      const access = { deviceId: device.id, projectScope: "all-local", temporary: true, chat: true, organize: true };
      return sendJson(response, 200, {
        csrf: csrfFor(token), access, label: device.label,
        ...(options.access ? { auth: options.access.mode } : {}),
        ...(options.settings ? { settings: { transport: transport(request) } } : {}),
      });
    }
    if (method === "POST") {
      const csrf = String(request.headers["x-csrf-token"] ?? "");
      if (!sameSecret(csrfFor(token), csrf)) throw new LanError(403, "CSRF");
    }
    if (url.pathname === "/v1/logout" && method === "POST") {
      if (device === openDevice) return sendJson(response, 200, { ok: true });
      removeDevice(device);
      return sendJson(response, 200, { ok: true }, { "Set-Cookie": cookie(SESSION_COOKIE, "", 0, secureCookie(request)) });
    }
    if (method === "GET" && url.pathname === "/v1/events") return events(device, request, response, null);
    if (url.pathname === "/v1/settings" || url.pathname.startsWith("/v1/settings/")) {
      if (!options.settings) throw new LanError(404, "NOT_FOUND");
      const body = method === "POST" ? await readBody(request) : {};
      requireDevice(device);
      const value = await options.settings.handle({ method, path: url.pathname, body, transport: transport(request) });
      requireDevice(device);
      return sendJson(response, 200, value);
    }
    const sessionEvents = /^\/v1\/sessions\/([^/]+)\/events$/.exec(url.pathname);
    if (method === "GET" && sessionEvents) {
      const sessionId = decodeURIComponent(sessionEvents[1]!);
      if (!(await options.handler.mayReveal(sessionId))) throw new LanError(404, "NOT_FOUND");
      requireDevice(device);
      return events(device, request, response, sessionId);
    }
    const rawKey = request.headers["idempotency-key"];
    const key = typeof rawKey === "string" && /^[A-Za-z0-9_-]{8,80}$/.test(rawKey) ? rawKey : null;
    const contentType = request.headers["content-type"] ?? "";
    const multipart = method === "POST" && isLanMultipartContentType(contentType);
    if (multipart) {
      if (!/^\/v1\/sessions\/[^/]+\/turns$/.test(url.pathname)) throw new LanError(415, "UNSUPPORTED_MEDIA_TYPE");
      if (!key || !UPLOAD_MESSAGE_ID.test(key)) throw new LanError(400, "INVALID_ARGUMENT");
      if (uploadsInFlight >= MAX_CONCURRENT_UPLOADS) throw new LanError(429, "UPLOAD_BUSY");
      uploadsInFlight++;
    }
    try {
      const upload = multipart ? await readLanAttachmentPrompt(request, contentType) : null;
      const body = upload?.body ?? (method === "POST" ? await readBody(request) : {});
      requireDevice(device);
      const lanRequest: LanRequest = {
        method, path: url.pathname, query: url.searchParams, body, deviceId: device.id,
        ...(upload ? { files: upload.files } : {}),
        requireActive() {
          requireDevice(device);
          if (response.destroyed) throw new LanError(409, "UPLOAD_CANCELED");
        },
        canApproveTools() {
          requireDevice(device);
          return device.toolApprovals && !response.destroyed;
        },
      };
      const result = method === "POST" && key
        ? idempotentMutation(device, lanRequest, key, upload?.fingerprint)
        : options.handler.handle(lanRequest, null);
      const value = await result;
      requireDevice(device);
      sendJson(response, 200, value);
    } finally {
      if (multipart) uploadsInFlight--;
    }
  }

  function idempotentMutation(device: Device, request: LanRequest, key: string, uploadFingerprint?: string) {
    const cacheKey = `${request.path}:${key}`;
    const remembered = device.idempotent.get(cacheKey);
    const fingerprint = uploadFingerprint !== undefined
      ? `upload:${uploadFingerprint}`
      : `json:${createHash("sha256").update(JSON.stringify(request.body)).digest("base64url")}`;
    if (remembered) {
      if (remembered.fingerprint !== fingerprint) throw new LanError(409, "CONFLICT");
      return remembered.result;
    }
    const result = options.handler.handle(request, key);
    device.idempotent.set(cacheKey, { fingerprint, result });
    result.catch(() => {
      if (device.idempotent.get(cacheKey)?.result === result) device.idempotent.delete(cacheKey);
    });
    while (device.idempotent.size > MAX_IDEMPOTENT) {
      const oldest = device.idempotent.keys().next().value;
      if (oldest === undefined) break;
      device.idempotent.delete(oldest);
    }
    return result;
  }

  async function route(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? "/", `http://${host || "localhost"}`);
    if (request.method !== "GET" && request.method !== "POST") throw new LanError(405, "METHOD_NOT_ALLOWED");
    if (!sameOrigin(request)) throw new LanError(403, "FORBIDDEN_ORIGIN");
    if (request.method === "GET") {
      const asset = options.assets.get(url.pathname === "/" ? "/index.html" : url.pathname);
      if (asset) {
        response.writeHead(200, {
          "Content-Type": asset.type,
          "Cache-Control": "no-cache",
          "Content-Security-Policy": CSP,
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
        });
        response.end(asset.body);
        return;
      }
    }
    if (url.pathname === "/pair" && request.method === "POST") return pair(request, response);
    if (url.pathname === "/login" && request.method === "POST") return login(request, response);
    // Which sign-in screen to show; Desktop (no access option) keeps pairing only.
    if (url.pathname === "/auth" && request.method === "GET" && options.access) return sendJson(response, 200, { mode: options.access.mode });
    // Older pages poll this route after pairing. It only checks the live cookie now.
    if (url.pathname === "/pair/status" && request.method === "GET") {
      if (!deviceFor(request)) throw new LanError(401, "UNAUTHORIZED");
      return sendJson(response, 200, { state: "paired" });
    }
    if (url.pathname.startsWith("/v1/")) return api(request, response, url);
    throw new LanError(404, "NOT_FOUND");
  }

  function upgrade(request: IncomingMessage, socket: Socket, head: Buffer) {
    const refuse = (status: number, reason: string) => {
      socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    let path: string;
    try {
      path = new URL(request.url ?? "/", "http://localhost").pathname;
    } catch {
      return refuse(400, "Bad Request");
    }
    if (!options.racpUpgrade || path !== RACP_WS_PATH) return refuse(404, "Not Found");
    if (!sameOrigin(request)) return refuse(403, "Forbidden");
    if (transport(request) === "plain") return refuse(403, "Forbidden");
    options.racpUpgrade(request, socket, head);
  }

  return {
    async start(address: string, port: number): Promise<{ address: string; port: number }> {
      if (server) throw new LanError(409, "ALREADY_RUNNING");
      const next = createServer((request, response) => {
        route(request, response).catch((error: unknown) => {
          const safe = error instanceof LanError ? error : new LanError(500, "FAILED");
          if (response.destroyed) return;
          const length = Number(request.headers["content-length"]);
          const bound = isLanMultipartContentType(request.headers["content-type"] ?? "") ? MAX_MULTIPART_BYTES : MAX_BODY;
          // Node discards a bounded unread body after the response. Closing
          // first can turn a valid 401/403 into EPIPE for a client still writing.
          const canDrain = request.complete || (Number.isSafeInteger(length) && length >= 0 && length <= bound);
          sendJson(response, safe.status, { code: safe.code }, canDrain ? {} : { Connection: "close" });
        });
      });
      // Without a forwarder, Node keeps its default and drops every upgrade.
      if (options.racpUpgrade) next.on("upgrade", (request: IncomingMessage, socket: Socket, head: Buffer) => upgrade(request, socket, head));
      next.headersTimeout = 15_000;
      next.requestTimeout = 60_000;
      next.on("connection", (socket) => {
        sockets.add(socket);
        socket.on("close", () => sockets.delete(socket));
      });
      await new Promise<void>((resolve, reject) => {
        next.once("error", reject);
        next.listen(port, address, () => {
          next.off("error", reject);
          resolve();
        });
      });
      const bound = next.address();
      const boundPort = typeof bound === "object" && bound ? bound.port : port;
      server = next;
      host = `${address}:${boundPort}`;
      unsubscribe = options.handler.subscribe((change) => void broadcast(change));
      heartbeat = setInterval(() => {
        pruneExpired();
        for (const device of listening()) for (const stream of device.streams) stream.write(": ping\n\n");
      }, HEARTBEAT_MS);
      heartbeat.unref?.();
      return { address, port: boundPort };
    },

    /** Close the listener and discard runtime state; the service owns durable intent. */
    async stop(): Promise<void> {
      const current = server;
      server = null;
      unsubscribe?.();
      unsubscribe = null;
      if (heartbeat) clearInterval(heartbeat);
      heartbeat = null;
      for (const device of listening()) closeStreams(device);
      devices.clear();
      code = null;
      host = "";
      if (!current) return;
      const closed = new Promise<void>((resolve) => current.close(() => resolve()));
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      await closed;
    },

    running: () => server !== null,
    origin: () => (host ? `http://${host}` : null),

    issueCode(): { value: string; expiresAt: number } {
      if (!server) throw new LanError(409, "NOT_RUNNING");
      code = { value: String(randomInt(0, 1_000_000)).padStart(6, "0"), expiresAt: now() + CODE_TTL_MS, attempts: 0 };
      changed();
      return { value: code.value, expiresAt: code.expiresAt };
    },

    code(): { value: string; expiresAt: number } | null {
      expireCode();
      return code ? { value: code.value, expiresAt: code.expiresAt } : null;
    },

    devices(): LanDevice[] {
      pruneExpired();
      return [...devices.values()].map(({ id, label, lastActiveAt, toolApprovals }) => ({ id, label, lastActiveAt, toolApprovals }));
    },

    setToolApprovals(id: string, enabled: boolean): void {
      pruneExpired();
      const device = devices.get(id);
      if (!device) throw new LanError(404, "NOT_FOUND");
      if (device.toolApprovals === enabled) return;
      saveDevices([...devices.values()].map((entry) => entry === device ? { ...entry, toolApprovals: enabled } : entry));
      device.toolApprovals = enabled;
      changed();
      void broadcast({});
    },

    revoke(id: string): void {
      const device = devices.get(id);
      if (!device) return;
      removeDevice(device);
    },
  };
}

export type LanServer = ReturnType<typeof createLanServer>;
